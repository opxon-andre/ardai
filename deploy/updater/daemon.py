#!/usr/bin/env python3
"""Host-side, single-stack stable updater. No TCP listener or arbitrary commands."""
import argparse
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import socketserver
import sqlite3
import ssl
import subprocess
import threading
import time
import uuid
from urllib.parse import urlparse

REPOSITORY = 'registry.example.org/ardai'
BUSY = {'checking', 'pulling', 'draining', 'stopping', 'backup', 'replacing', 'verifying', 'finishing', 'rolling_back'}


def write_json(file, data):
    temp = file.with_suffix('.new')
    with temp.open('w') as handle:
        os.chmod(temp, 0o600)
        json.dump(data, handle)
        handle.flush()
        os.fsync(handle.fileno())
    temp.replace(file)


def set_image(file, image):
    if not re.fullmatch(r'[a-zA-Z0-9_./:@-]+', image):
        raise ValueError('Invalid image reference')
    source = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(source) as handle:
        lines = [line for line in handle.read().splitlines() if not re.match(r'^\s*(?:export\s+)?ARDAI_IMAGE\s*=', line)]
    temp = file.with_name('.env.update-' + uuid.uuid4().hex)
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(descriptor, 'w') as handle:
            handle.write('\n'.join([*lines, 'ARDAI_IMAGE=' + image, '']))
            handle.flush()
            os.fsync(handle.fileno())
        temp.replace(file)
    finally:
        temp.unlink(missing_ok=True)


class UpdateError(Exception):
    pass


class Updater:
    def __init__(self, config):
        self.config = config
        self.repository = config.get('repository', REPOSITORY)
        self.root = Path(config['root']).resolve()
        self.stack = Path(config.get('stack', config['root'])).resolve()
        self.role = config['role']
        if self.role not in ('worker', 'central'):
            raise ValueError('Invalid role')
        self.service = 'worker' if self.role == 'worker' else 'central'
        self.host_dir = Path(config['host_dir']).resolve()
        if self.host_dir == self.root or self.root in self.host_dir.parents:
            raise ValueError('Host updater configuration must be outside the application volume')
        self.private = self.host_dir / 'state'
        self.private.mkdir(parents=True, exist_ok=True, mode=0o700)
        control = self.root / 'private' / 'updates'
        control.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.endpoint = control / 'control.sock'
        self.override = self.host_dir / 'image.json'
        self.file = self.private / 'status.json'
        self.state = json.loads(self.file.read_text()) if self.file.exists() else {'phase': 'idle'}
        self.lock = threading.Lock()
        self.env = {**os.environ, 'HOME': config['home'], 'PATH': config.get('path', os.environ['PATH']), 'DOCKER_CONFIG': config.get('docker_config', str(Path(config['home']) / '.docker'))}
        self.compose = [config.get('docker', 'docker'), 'compose', '--project-name', config['project'], '--project-directory', str(self.stack), '-f', str(self.host_dir / 'compose.json'), '-f', str(self.override)]
        self.thread = None

    def command(self, args, timeout=900):
        # Never return Docker output (may contain authentication or local configuration).
        result = subprocess.run(args, cwd=self.stack, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        if result.returncode:
            raise UpdateError('Docker-Befehl fehlgeschlagen. Docker-Anmeldung, Registry und Stack auf dem Host prüfen.')
        return result.stdout.decode()

    def docker(self, *args):
        return self.command([self.config.get('docker', 'docker'), *args])

    def save(self, phase=None, **fields):
        state = {**self.state, **fields, **({'phase': phase} if phase else {}), 'updatedAt': int(time.time() * 1000)}
        write_json(self.file, state)
        self.state = state

    def container(self):
        ids = self.command([*self.compose, 'ps', '-a', '-q', self.service]).split()
        if len(ids) != 1:
            raise UpdateError('Genau ein bestehender Anwendungscontainer erforderlich.')
        item = json.loads(self.docker('inspect', ids[0]))[0]
        if item['Config']['Labels'].get('com.docker.compose.project') != self.config['project']:
            raise UpdateError('Compose-Projekt stimmt nicht überein.')
        return item

    def image(self, ref):
        data = json.loads(self.docker('image', 'inspect', ref))[0]
        labels = data.get('Config', {}).get('Labels') or {}
        return {'id': data['Id'], 'version': labels.get('org.opencontainers.image.version', 'unbekannt'), 'revision': labels.get('org.opencontainers.image.revision', ''), 'protocol': labels.get('io.opxon.ardai.update.protocol'), 'schema': labels.get('io.opxon.ardai.state.schema'), 'digests': data.get('RepoDigests', [])}

    def public(self):
        keys = ('phase', 'message', 'installed', 'available', 'jobId', 'updatedAt', 'backup', 'result')
        return {'enabled': True, 'channel': 'stable', **{k: self.state[k] for k in keys if k in self.state}}

    def request(self, action, digest=None):
        if action not in ('check', 'install'):
            raise UpdateError('Nur stable-Prüfung und stable-Installation erlaubt.')
        with self.lock:
            if self.state.get('jobId') or self.state.get('phase') in BUSY or self.thread and self.thread.is_alive():
                raise UpdateError('Ein Update-Vorgang läuft bereits.')
            available = self.state.get('available')
            if action == 'install' and (not available or digest != available['digest'] or not re.fullmatch(re.escape(self.repository) + r'@sha256:[a-f0-9]{64}', str(digest))):
                raise UpdateError('Zuerst stable prüfen und genau den angebotenen Stand installieren.')
            if action == 'install' and self.state.get('installed', {}).get('id') == available['id']:
                raise UpdateError('Dieser Stand ist bereits installiert.')
            self.save('checking' if action == 'check' else 'pulling', message='Stable wird geprüft.' if action == 'check' else 'Update wird vorbereitet.', result=None)
            self.thread = threading.Thread(target=self.work, args=(action, available), daemon=True)
            self.thread.start()
            return self.public()

    def work(self, action, available):
        try:
            if action == 'check':
                current = self.container()
                installed = self.image(current['Image'])
                self.docker('pull', self.repository + ':stable')
                candidate = self.image(self.repository + ':stable')
                if candidate['protocol'] != '1' or candidate['schema'] != '1' or candidate['version'] in ('unbekannt', 'development', 'latest', 'stable'):
                    raise UpdateError('Stable unterstützt dieses sichere Update-Protokoll bzw. Zustandsformat nicht.')
                digest = next((d for d in candidate['digests'] if re.fullmatch(re.escape(self.repository) + r'@sha256:[a-f0-9]{64}', d)), None)
                if not digest:
                    raise UpdateError('Stable besitzt keinen eindeutigen Registry-Digest.')
                self.save('idle', installed={k: installed[k] for k in ('id', 'version', 'revision')}, available={**{k: candidate[k] for k in ('id', 'version', 'revision')}, 'digest': digest}, message='Stable ist bereits installiert.' if installed['id'] == candidate['id'] else 'Stable-Update verfügbar.')
            else:
                self.install(available)
        except Exception as error:
            if action == 'install' and self.state.get('jobId'):
                try:
                    self.recover()
                    if self.state.get('result') == 'rolled_back':
                        return
                except Exception:
                    self.save('recovery_required', message='Automatische Wiederherstellung fehlgeschlagen. Host-Anleitung und private Sicherung verwenden.', result='failed')
                    return
            if action == 'check':
                self.state['available'] = None
            self.save('failed', message=str(error) if isinstance(error, UpdateError) else 'Update fehlgeschlagen. Host-Dienst prüfen.', result='failed')

    def select_image(self, reference):
        write_json(self.override, {'services': {self.service: {'image': reference}}})
        set_image(self.stack / '.env', reference)

    def record(self, scope, key):
        with sqlite3.connect('file:' + str(self.root / 'installation.sqlite') + '?mode=ro', uri=True) as db:
            row = db.execute('SELECT data FROM records WHERE scope=? AND id=?', (scope, key)).fetchone()
            return json.loads(row[0]) if row else None

    def api(self, action=None, body=None):
        token = self.record('private', 'ui-token')['value']
        url = urlparse(self.config['api_url'])
        port = url.port or (443 if url.scheme == 'https' else 80)
        if url.scheme == 'https':
            context = ssl.create_default_context(cafile=str(self.root / 'tls' / 'ca.crt'))
            connection = http.client.HTTPSConnection(url.hostname, port, context=context, timeout=10)
            connection.connect = lambda: setattr(connection, 'sock', context.wrap_socket(socket.create_connection(('127.0.0.1', port), timeout=10), server_hostname=url.hostname))
        else:
            connection = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        try:
            connection.request('POST' if action else 'GET', '/api/distributed' + ('-update-' + action if action else ''), json.dumps(body) if action else None, {'X-Orchestrator-Token': token, 'Content-Type': 'application/json', 'Host': self.config.get('api_host', url.netloc)})
            response = connection.getresponse()
            data = json.loads(response.read())
            if response.status != 200 or data.get('ok') is False:
                raise UpdateError('Anwendung bestätigt Update-Vorbereitung oder Gesundheitsprüfung nicht.')
            return data
        finally:
            connection.close()

    def healthy(self, expected_id, timeout=90):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                data = self.api()
                container = self.container()
                if data['role'] == self.role and (self.role != 'central' or data.get('connected')) and container['Image'] == expected_id and container['State']['Running']:
                    return data
            except Exception:
                pass
            time.sleep(1)
        raise UpdateError('Neue Anwendung besteht die Gesundheitsprüfung nicht.')

    def install(self, candidate):
        # Pin the checked digest: a later stable promotion cannot change this job.
        self.docker('pull', candidate['digest'])
        if self.image(candidate['digest'])['id'] != candidate['id']:
            raise UpdateError('Geprüftes Image stimmt nicht mit dem Download überein.')
        old = self.container()
        if not old['State']['Running']:
            raise UpdateError('Die bisherige Anwendung muss vor dem Update laufen.')
        job = str(uuid.uuid4())
        backup = self.private / job
        backup.mkdir(mode=0o700)
        for name in ('.env', 'compose.yaml'):
            shutil.copyfile(self.stack / name, backup / name)
            os.chmod(backup / name, 0o600)
        rollback = 'ardai-rollback:' + job
        self.docker('image', 'tag', old['Image'], rollback)
        self.save('draining', jobId=job, backup=str(backup), rollback=rollback, previousId=old['Image'], candidate=candidate, stopped=False, message='Neue Starts pausiert; laufende Aufgaben dürfen fertig werden.')
        self.api('prepare', {'jobId': job})
        end = time.monotonic() + self.config.get('drain_timeout', 86400)
        while True:
            data = self.api()
            if data.get('updateMaintenance', {}).get('jobId') != job:
                raise UpdateError('Update-Sperre wurde verändert.')
            if data.get('updateReady'):
                break
            if time.monotonic() > end:
                raise UpdateError('Aufgaben sind noch aktiv. Update ohne Abbruch der Aufgaben beendet.')
            time.sleep(1)
        # Stop first: snapshot includes all acknowledged broker messages.
        self.save('stopping', stopped=True, message='Anwendung wird für die Sicherung angehalten.')
        self.command([*self.compose, 'stop', '--timeout', '60', self.service])
        self.save('backup', message='Konsistenter Aufgabenstand wird gesichert.')
        with sqlite3.connect(self.root / 'installation.sqlite') as source, sqlite3.connect(backup / 'installation.sqlite') as target:
            source.backup(target)
        os.chmod(backup / 'installation.sqlite', 0o600)
        self.save('replacing', message='Geprüftes Stable-Image wird gestartet.')
        self.select_image(candidate['digest'])
        self.command([*self.compose, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', self.service])
        self.save('verifying', message='Neue Version wird geprüft; Aufgabenstarts bleiben gesperrt.')
        self.healthy(candidate['id'], self.config.get('health_timeout', 90))
        self.save('finishing', message='Gesundheitsprüfung bestanden; Update-Sperre wird aufgehoben.')
        self.api('finish', {'jobId': job})
        self.save('complete', installed={k: candidate[k] for k in ('id', 'version', 'revision')}, message='Stable-Update erfolgreich. Der vorherige Pausenzustand bleibt erhalten.', result='updated', jobId=None)

    def recover(self):
        job = self.state.get('jobId')
        if not job:
            return
        maintenance = self.record('installation-maintenance', 'update')
        if self.state['phase'] == 'finishing' and not maintenance:
            # Completion may have succeeded before a host-service restart. Do not
            # restart jobs that may already be running on the accepted image.
            self.save('complete', message='Update abgeschlossen.', result='updated', installed={k: self.state['candidate'][k] for k in ('id', 'version', 'revision')}, jobId=None)
            return
        if self.state.get('stopped'):
            self.save('rolling_back', message='Neue Version nicht bestätigt; vorheriges Image wird wiederhergestellt.')
            self.select_image(self.state['rollback'])
            self.command([*self.compose, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', self.service])
            self.healthy(self.state['previousId'], self.config.get('health_timeout', 90))
        if maintenance and maintenance.get('jobId') == job:
            self.api('finish', {'jobId': job})
        self.save('failed', message='Update beendet; bisherige Version und Pausenzustand wiederhergestellt.', result='rolled_back', jobId=None)

    def startup(self):
        if self.state.get('jobId'):
            try:
                self.recover()
            except Exception:
                self.save('recovery_required', message='Unterbrochenes Update benötigt Wiederherstellung auf dem Host.', result='failed')
        elif self.state.get('phase') in BUSY:
            self.save('failed', message='Prüfung wurde unterbrochen. Erneut prüfen.')


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        try:
            raw = self.rfile.readline(8193)
            if len(raw) > 8192:
                raise UpdateError('Anfrage zu groß.')
            request = json.loads(raw)
            if request.get('action') == 'status':
                result = self.server.updater.public()
            else:
                result = self.server.updater.request(request.get('action'), request.get('digest'))
            response = {'ok': True, 'data': result}
        except Exception as error:
            response = {'ok': False, 'message': str(error) if isinstance(error, UpdateError) else 'Ungültige Update-Anfrage.'}
        self.wfile.write(json.dumps(response).encode() + b'\n')


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    updater = Updater(json.loads(Path(args.config).read_text()))
    lock = (updater.private / 'service.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    updater.startup()
    endpoint = updater.endpoint
    endpoint.unlink(missing_ok=True)
    with Server(str(endpoint), Handler) as server:
        os.chmod(endpoint, 0o600)
        server.updater = updater
        server.serve_forever()


if __name__ == '__main__':
    main()
