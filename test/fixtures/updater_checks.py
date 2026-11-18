import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import http.server
import ssl
import subprocess
import threading
import unittest
import contextlib
import io
import types
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('updater', Path(__file__).resolve().parents[2] / 'deploy/updater/daemon.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
REPO = m.REPOSITORY
DIGEST = REPO + '@sha256:' + 'a' * 64
CANDIDATE = dict(id='sha256:new', version='2026.11.17-r5', revision='content', digest=DIGEST)


class Fake(m.Updater):
    def __init__(self, root, role='worker'):
        with sqlite3.connect(root / 'installation.sqlite') as db:
            db.execute('CREATE TABLE records(scope TEXT,id TEXT,data TEXT)')
            db.execute('INSERT INTO records VALUES(?,?,?)', ('task', 'keep', '{"state":"done"}'))
        (root / '.env').write_text('CUSTOM=keep\nARDAI_IMAGE=old:stable\n')
        (root / 'compose.yaml').write_text('services: {}')
        super().__init__(dict(root=str(root), host_dir=str(root.parent / 'host'), role=role, project='my-existing-project', home=str(root), api_url='http://localhost:4711'))
        self.calls = []
        self.current = 'sha256:old'
        self.running = True
        self.gate = None
        self.fail_new = False
        self.schema = '1'
        self.drained = False
        self.fail_stop = False

    def command(self, args, timeout=900):
        self.calls.append(args)
        if 'stop' in args:
            if self.fail_stop:
                raise m.UpdateError('stop failed')
            self.running = False
        if 'up' in args:
            self.current = 'sha256:old' if 'ardai-rollback:' in (self.root / '.env').read_text() else 'sha256:new'
            self.running = True
        return ''

    def docker(self, *args):
        self.calls.append(list(args))
        return ''

    def container(self):
        return {'Image': self.current, 'State': {'Running': self.running}}

    def image(self, ref):
        return dict(id='sha256:old' if ref == 'sha256:old' else 'sha256:new', version='2026.11.17-r5', revision='content', protocol='1', schema=self.schema, digests=[DIGEST])

    def api(self, action=None, body=None):
        if action == 'prepare':
            self.gate = body
        if action == 'finish':
            self.gate = None
        if not action and self.gate:
            self.drained = True
        return dict(role=self.role, updateMaintenance=self.gate or {}, updateReady=True)

    def record(self, scope, key):
        return self.gate

    def healthy(self, expected_id, timeout=90):
        if self.fail_new and expected_id == 'sha256:new':
            raise m.UpdateError('candidate failed')
        if not self.running or self.current != expected_id:
            raise m.UpdateError('wrong image')
        return {}


class Updates(unittest.TestCase):
    def fixture(self, role='worker'):
        tmp = tempfile.TemporaryDirectory(prefix='ardai-host-updater-')
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / 'data'
        root.mkdir()
        return Fake(root, role)

    def test_worker_and_central_install_pin_digest_preserve_settings_and_backup_before_start(self):
        for role in ('worker', 'central'):
            u = self.fixture(role)
            u.install(CANDIDATE)
            self.assertEqual(u.state['phase'], 'complete')
            self.assertEqual(u.state['installed']['id'], 'sha256:new')
            self.assertIsNone(u.gate)
            self.assertTrue(u.drained)
            self.assertIn('CUSTOM=keep', (u.root / '.env').read_text())
            self.assertIn(DIGEST, (u.root / '.env').read_text())
            backup = Path(u.state['backup'])
            with sqlite3.connect(backup / 'installation.sqlite') as db:
                self.assertEqual(db.execute('SELECT data FROM records').fetchone()[0], '{"state":"done"}')
            self.assertEqual(os.stat(backup / 'installation.sqlite').st_mode & 0o777, 0o600)
            self.assertEqual(u.calls[0], ['pull', DIGEST], 'never pull the moving stable tag during install')
            for call in u.calls:
                self.assertNotIn('mosquitto', call)
                if 'up' in call:
                    self.assertIn('--no-deps', call)
                    self.assertEqual(call[-1], role)
                    self.assertIn('never', call)

    def test_failed_health_rolls_back_image_keeps_new_messages_and_releases_maintenance(self):
        u = self.fixture()
        u.fail_new = True
        u.work('install', CANDIDATE)
        self.assertEqual(u.state['result'], 'rolled_back')
        self.assertEqual(u.current, 'sha256:old')
        self.assertIsNone(u.gate)
        self.assertIn('ardai-rollback:', (u.root / '.env').read_text())
        self.assertIn('CUSTOM=keep', (u.root / '.env').read_text())

    def test_restart_mid_update_recovers_previous_container(self):
        u = self.fixture()
        u.gate = {'jobId': 'job'}
        u.save('replacing', jobId='job', rollback='ardai-rollback:job', previousId='sha256:old', candidate=CANDIDATE, stopped=True)
        u.current = 'sha256:new'
        u.startup()
        self.assertEqual(u.current, 'sha256:old')
        self.assertEqual(u.state['result'], 'rolled_back')
        self.assertIsNone(u.gate)

    def test_restart_after_finish_does_not_interrupt_jobs_that_may_have_started(self):
        u = self.fixture()
        u.current = 'sha256:new'
        u.save('finishing', jobId='job', candidate=CANDIDATE, stopped=True)
        u.startup()
        self.assertEqual(u.state['result'], 'updated')
        self.assertEqual(u.calls, [])

    def test_stable_check_rejects_schema_changes_and_custom_targets(self):
        u = self.fixture()
        u.work('check', None)
        self.assertEqual(u.state['available']['digest'], DIGEST)
        self.assertEqual(u.state['phase'], 'idle')
        for target in ('latest', REPO + ':latest', 'evil/image:stable', None):
            with self.assertRaises(m.UpdateError):
                u.request('install', target)
        with self.assertRaises(m.UpdateError):
            u.request('shell')
        u.schema = '2'
        u.work('check', None)
        self.assertEqual(u.state['phase'], 'failed')
        self.assertIsNone(u.state['available'], 'failed checks invalidate old offers')

    def test_failed_stop_recovers_without_force_killing_agents(self):
        u = self.fixture()
        u.fail_stop = True
        u.work('install', CANDIDATE)
        self.assertEqual(u.state['result'], 'rolled_back')
        self.assertIsNone(u.gate)
        self.assertFalse(any('kill' in call for call in u.calls))

    def test_recovery_required_blocks_new_requests(self):
        u = self.fixture()
        u.save('recovery_required', jobId='job')
        with self.assertRaises(m.UpdateError):
            u.request('check')


    def test_env_update_rejects_symlinks_and_does_not_follow_a_predictable_temp_file(self):
        u = self.fixture()
        secret = u.host_dir / 'keep-private'
        secret.write_text('untouched')
        (u.root / '.env.update-new').symlink_to(secret)
        m.set_image(u.root / '.env', DIGEST)
        self.assertEqual(secret.read_text(), 'untouched')
        (u.root / '.env').unlink()
        (u.root / '.env').symlink_to(secret)
        with self.assertRaises(OSError):
            m.set_image(u.root / '.env', DIGEST)
        self.assertEqual(secret.read_text(), 'untouched')

    def test_host_configuration_must_be_outside_application_mount(self):
        u = self.fixture()
        self.assertNotIn(str(u.root / 'compose.yaml'), u.compose)
        self.assertIn(str(u.host_dir / 'compose.json'), u.compose)
        with self.assertRaises(ValueError):
            m.Updater({**u.config, 'host_dir': str(u.root / 'unsafe')})

    def test_installer_freezes_compose_outside_volume_and_only_prints_activation_commands(self):
        u = self.fixture()
        with sqlite3.connect(u.root / 'installation.sqlite') as db:
            db.execute('INSERT INTO records VALUES(?,?,?)', ('installation', 'self', '{"role":"worker","port":4711}'))
        install_spec = importlib.util.spec_from_file_location('installer', Path(__file__).resolve().parents[2] / 'deploy/updater/install.py')
        installer = importlib.util.module_from_spec(install_spec)
        install_spec.loader.exec_module(installer)
        home = u.root.parent / 'host-home'
        user = types.SimpleNamespace(pw_name='andre', pw_gid=1000, pw_dir=str(home))
        calls = []
        def command(args, **kwargs):
            calls.append(args)
            if 'inspect' in args:
                return json.dumps([{'Config': {'Image':'old:stable','Labels':{'com.docker.compose.project':'existing'}}}])
            if 'config' in args:
                return json.dumps({'services': {'worker': {'image':'old:stable','environment':{'LITERAL':'$keep'}}}})
            return 'container-id'
        with patch.object(installer.pwd, 'getpwuid', return_value=user), patch.object(installer.shutil, 'which', return_value='/usr/bin/docker'), patch.object(installer.subprocess, 'check_output', side_effect=command), patch('sys.argv',['install.py','--repository', REPO, '--root',str(u.root),'--role','worker','--api-url','http://localhost:7777']), contextlib.redirect_stdout(io.StringIO()):
            installer.main()
        host = home / '.local/share/ardai-updater/existing-worker'
        config = json.loads((host / 'config.json').read_text())
        self.assertEqual(config['api_host'], 'localhost:4711', 'published and internal API ports differ')
        self.assertEqual(json.loads((host / 'compose.json').read_text())['services']['worker']['environment']['LITERAL'], '$$keep')
        self.assertTrue((host / 'daemon.py').is_file())
        self.assertTrue((host / 'ardai-update-existing-worker.service').is_file())
        self.assertFalse(any('up' in call or 'stop' in call for call in calls))
        self.assertFalse((u.root / 'update-service').exists())


    def test_central_tls_checks_internal_certificate_name_and_sends_public_host(self):
        u = self.fixture()
        tls = u.root / 'tls'
        tls.mkdir()
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(tls/'server.key'),'-out',str(tls/'ca.crt'),'-days','1','-subj','/CN=central-host.example.org','-addext','subjectAltName=DNS:central-host.example.org'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        with sqlite3.connect(u.root / 'installation.sqlite') as db:
            db.execute('INSERT INTO records VALUES(?,?,?)', ('private','ui-token','{"value":"test-ui-token"}'))
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.headers.get('Host') != 'ardai.example.org' or self.headers.get('X-Orchestrator-Token') != 'test-ui-token':
                    self.send_response(403)
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"role":"central","connected":true}')
            def log_message(self, *args):
                pass
        server = http.server.HTTPServer(('127.0.0.1',0),Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(str(tls/'ca.crt'),str(tls/'server.key'))
        server.socket = context.wrap_socket(server.socket,server_side=True)
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            updater = m.Updater({**u.config,'role':'central','api_url':f'https://central-host.example.org:{server.server_port}','api_host':'ardai.example.org'})
            self.assertTrue(updater.api()['connected'])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
