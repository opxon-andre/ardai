"""Opt-in real Docker/Compose test; registry responses alone are replaced locally."""
import importlib.util
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.request
import urllib.error
import uuid

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('updater', REPO / 'deploy/updater/daemon.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
IMAGE = os.environ.get('ARDAI_TEST_UPDATE_IMAGE', 'registry.example.org/ardai:2026.11.17-r6')
DIGEST = m.REPOSITORY + '@sha256:' + 'a' * 64


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, **kwargs).strip()


def wait(fn, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            result = fn()
            if result:
                return result
        except Exception:
            pass
        time.sleep(.15)
    raise RuntimeError('Container update test timed out')


class LocalRegistry(m.Updater):
    def image(self, ref):
        item = super().image(IMAGE if ref in (DIGEST, m.REPOSITORY + ':stable') else ref)
        if ref in (DIGEST, m.REPOSITORY + ':stable'):
            item['digests'] = [DIGEST]
        return item

    def docker(self, *args):
        if args[0] == 'pull':
            return ''
        return super().docker(*args)

    def install(self, candidate):
        # Compose cannot reference a synthetic registry digest. Keep every other
        # production update operation and use a local immutable image ID alias.
        original = self.select_image
        self.select_image = lambda ref: original(IMAGE if ref == DIGEST else ref)
        try:
            return super().install(candidate)
        finally:
            self.select_image = original

    def healthy(self, expected_id, timeout=90):
        if self.config.get('fail_new') and expected_id == self.image(IMAGE)['id']:
            raise m.UpdateError('Injected failed candidate health')
        return super().healthy(expected_id, timeout)


class RealRegistry(m.Updater):
    def healthy(self, expected_id, timeout=90):
        if self.config.get('fail_new') and expected_id == self.image(IMAGE)['id']:
            raise m.UpdateError('Injected failed candidate health')
        return super().healthy(expected_id, timeout)


def main():
    project = 'ardai-updater-test-' + uuid.uuid4().hex[:10]
    old_image = 'ardai-updater-test:' + project
    holder = run('docker', 'create', '--name', project + '-image', IMAGE)
    try:
        run('docker', 'commit', '--change', 'LABEL org.opencontainers.image.version=acceptance-old', holder, old_image)
    finally:
        run('docker', 'rm', holder)
    with tempfile.TemporaryDirectory(prefix='ardai-update-container-') as folder:
        root = Path(folder) / 'data'
        root.mkdir()
        root.chmod(0o700)
        subprocess.run(['node', '--input-type=module', '-e', "import {InstallationStore} from './lib/distributed/store.mjs';import {initializeWorker} from './lib/distributed/registry.mjs';const s=new InstallationStore(process.argv[1]);initializeWorker(s);s.put('test-marker','keep',{value:42});s.close();", str(root)], cwd=REPO, check=True, stdout=subprocess.DEVNULL)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        (root / '.env').write_text('ARDAI_IMAGE=' + old_image + '\nKEEP_SETTING=yes\n')
        (root / 'compose.yaml').write_text(json.dumps({'name': project, 'services': {'worker': {'image': '${ARDAI_IMAGE}', 'init': True, 'user': str(os.getuid()) + ':' + str(os.getgid()), 'command': ['distributed', 'serve', '--root', str(root)], 'ports': [f'127.0.0.1:{port}:4711'], 'volumes': [f'{root}:{root}']}}}))
        compose = ['docker', 'compose', '--project-name', project, '--env-file', str(root / '.env'), '-f', str(root / 'compose.yaml')]
        updater = None
        server = None
        backups = []
        try:
            run(*compose, 'up', '-d', '--no-build', '--pull', 'never', 'worker')
            def token():
                with sqlite3.connect(root / 'installation.sqlite') as db:
                    return json.loads(db.execute("SELECT data FROM records WHERE scope='private' AND id='ui-token'").fetchone()[0])['value']
            def api(action=None, body=None):
                url = f'http://127.0.0.1:{port}/api/distributed' + ('-update-' + action if action else '')
                req = urllib.request.Request(url, data=json.dumps(body).encode() if action else None, headers={'X-Orchestrator-Token': token(), 'Host': 'localhost:4711', 'Content-Type': 'application/json'})
                try:
                    with urllib.request.urlopen(req, timeout=4) as response:
                        return json.load(response)
                except urllib.error.HTTPError as error:
                    raise RuntimeError(error.read().decode()) from None
            before = wait(lambda: api())
            identity = json.loads(sqlite3.connect(root / 'installation.sqlite').execute("SELECT data FROM records WHERE scope='installation' AND id='self'").fetchone()[0])
            for fail in (False, True):
                if fail:
                    m.set_image(root / '.env', old_image)
                    run(*compose, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'worker')
                    wait(lambda: api())
                host = Path(folder) / 'host'
                host.mkdir(exist_ok=True)
                (host / 'compose.json').write_text((root / 'compose.yaml').read_text().replace('${ARDAI_IMAGE}',old_image))
                m.write_json(host / 'image.json', {'services': {'worker': {'image': old_image}}})
                updater_type = RealRegistry if os.environ.get('ARDAI_TEST_REAL_REGISTRY') == '1' else LocalRegistry
                updater = updater_type(dict(root=str(root),host_dir=str(host), role='worker', project=project, home=os.environ['HOME'], api_url=f'http://localhost:{port}', api_host='localhost:4711', health_timeout=20, fail_new=fail))
                endpoint = updater.endpoint
                endpoint.unlink(missing_ok=True)
                server = m.Server(str(endpoint), m.Handler)
                endpoint.chmod(0o600)
                server.updater = updater
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                api('check', {})
                wait(lambda: updater.state.get('available') and updater.state.get('phase') == 'idle' and not updater.thread.is_alive())
                if updater.state['phase'] != 'idle':
                    raise RuntimeError('check failed')
                api('install', {'digest': updater.state['available']['digest']})
                wait(lambda: updater.state.get('result') in ('updated', 'rolled_back', 'failed'), timeout=60)
                if updater.state['result'] != ('rolled_back' if fail else 'updated'):
                    raise RuntimeError('wrong update outcome: ' + str(updater.public()))
                after = wait(lambda: api())
                assert not after['paused'] and not after['updateMaintenance']
                assert 'KEEP_SETTING=yes' in (root / '.env').read_text()
                with sqlite3.connect(root / 'installation.sqlite') as db:
                    assert json.loads(db.execute("SELECT data FROM records WHERE scope='installation' AND id='self'").fetchone()[0]) == identity
                    assert json.loads(db.execute("SELECT data FROM records WHERE scope='test-marker' AND id='keep'").fetchone()[0])['value'] == 42
                backups.append(updater.state['rollback'])
                print('Real isolated container flow passed:', updater.state['result'])
                server.shutdown()
                server.server_close()
                server = None
        finally:
            if server:
                server.shutdown()
                server.server_close()
            if updater and updater.thread:
                updater.thread.join(timeout=5)
            subprocess.run([*compose, 'down', '--timeout', '5'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for image in backups + [old_image]:
                subprocess.run(['docker', 'image', 'rm', image], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
