#!/usr/bin/env python3
"""Prepare a host updater unit; never start/restart containers or services."""
import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sqlite3
import sys
from urllib.parse import urlparse


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', required=True, help='Image repository without a tag')
    parser.add_argument('--root', required=True)
    parser.add_argument('--stack', help='Compose directory; defaults to root')
    parser.add_argument('--role', choices=['worker', 'central'], required=True)
    parser.add_argument('--api-url', required=True, help='Worker localhost URL or central public TLS hostname with local published port')
    args = parser.parse_args()
    os.umask(0o077)
    root = Path(args.root).resolve()
    stack = Path(args.stack or args.root).resolve()
    if not (root / 'installation.sqlite').is_file():
        raise ValueError('Existing installation required')
    with sqlite3.connect('file:' + str(root / 'installation.sqlite') + '?mode=ro', uri=True) as db:
        identity = json.loads(db.execute("SELECT data FROM records WHERE scope='installation' AND id='self'").fetchone()[0])
    if identity['role'] != args.role:
        raise ValueError('Installation role does not match')
    if len(str(root / 'private' / 'updates' / 'control.sock').encode()) >= 104:
        raise ValueError('Installation path too long for a Unix socket')
    for name in ('.env', 'compose.yaml'):
        if not (stack / name).is_file():
            raise ValueError('Existing stack .env and compose.yaml required')
    user = pwd.getpwuid(os.getuid())
    if os.getuid() == 0:
        raise ValueError('Als Docker-Benutzer ausführen, nicht mit sudo (damit docker login erhalten bleibt).')
    url = urlparse(args.api_url)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment or url.path not in ('', '/'):
        raise ValueError('Invalid local API URL')
    if args.role == 'central' and url.scheme != 'https':
        raise ValueError('Central requires TLS')
    docker = shutil.which('docker')
    if not docker:
        raise ValueError('Docker CLI not found')
    service = args.role if args.role == 'worker' else 'central'
    base = [docker, 'compose', '--env-file', str(stack / '.env'), '-f', str(stack / 'compose.yaml')]
    container = subprocess.check_output([*base, 'ps', '-a', '-q', service], text=True, cwd=stack).strip()
    if not container or '\n' in container:
        raise ValueError('Exactly one existing application container required')
    metadata = json.loads(subprocess.check_output([docker, 'inspect', container], text=True))[0]
    project = metadata['Config']['Labels']['com.docker.compose.project']
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project):
        raise ValueError('Invalid Compose project')
    unit_name = 'ardai-update-' + project + '-' + service + '.service'
    target = Path(user.pw_dir) / '.local/share/ardai-updater' / (project + '-' + service)
    if target == root or root in target.parents:
        raise ValueError('Host service must be outside the application volume')
    private = target
    target.mkdir(parents=True, mode=0o700, exist_ok=True)
    resolved = json.loads(subprocess.check_output([*base, 'config', '--format', 'json'], text=True, cwd=stack))
    def literal(value):
        if isinstance(value, str):
            return value.replace('$', '$$')
        if isinstance(value, dict):
            return {key: literal(item) for key, item in value.items()}
        if isinstance(value, list):
            return [literal(item) for item in value]
        return value
    (target / 'compose.json').write_text(json.dumps(literal(resolved), indent=2))
    os.chmod(target / 'compose.json', 0o600)
    if not (target / 'image.json').exists():
        (target / 'image.json').write_text(json.dumps({'services': {service: {'image': metadata['Config']['Image']}}}))
        os.chmod(target / 'image.json', 0o600)
    # Unit files may quote paths; reject systemd specifier/escape ambiguities.
    for value in (str(root), str(stack), str(target), user.pw_name, user.pw_dir, sys.executable):
        if any(c in value for c in '\n\r"\\%'):
            raise ValueError('Unsupported path for systemd unit')
    daemon = target / 'daemon.py'
    if daemon.resolve() != Path(__file__).with_name('daemon.py').resolve():
        shutil.copyfile(Path(__file__).with_name('daemon.py'), daemon)
    os.chmod(daemon, 0o700)
    config = private / 'config.json'
    config.write_text(json.dumps({'root': str(root), 'host_dir': str(target), 'stack': str(stack), 'role': args.role, 'project': project, 'repository': args.repository, 'home': user.pw_dir, 'path': os.environ['PATH'], 'docker': docker, 'docker_config': os.environ.get('DOCKER_CONFIG', str(Path(user.pw_dir) / '.docker')), 'api_url': args.api_url, 'api_host': urlparse(identity['publicUrl']).netloc if args.role == 'central' else 'localhost:' + str(identity.get('port', 4711))}, indent=2) + '\n')
    os.chmod(config, 0o600)
    unit_name = 'ardai-update-' + project + '-' + service + '.service'
    unit = private / unit_name
    unit.write_text(f'''[Unit]
Description=ardai stable updater ({project}/{service})
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
Type=simple
User={user.pw_name}
Group={user.pw_gid}
SupplementaryGroups=docker
Environment="HOME={user.pw_dir}"
WorkingDirectory={stack}
ExecStart="{sys.executable}" "{daemon}" --config "{config}"
Restart=on-failure
RestartSec=5
UMask=0077
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
''')
    os.chmod(unit, 0o644)
    print('Vorbereitet. Als nächste Befehle ausführen:')
    print(f'sudo install -m 0644 "{unit}" "/etc/systemd/system/{unit_name}"')
    print('sudo systemctl daemon-reload')
    print(f'sudo systemctl enable --now "{unit_name}"')
    print(f'systemctl status "{unit_name}" --no-pager')
    print('Host-Konfiguration:', target)
    print('Keine Anwendungscontainer wurden verändert.')


if __name__ == '__main__':
    main()
