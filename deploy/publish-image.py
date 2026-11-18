#!/usr/bin/env python3
"""Build and publish one shared central/worker image; stable promotion is explicit."""
import argparse
import hashlib
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', required=True, help='Image repository without a tag')
    parser.add_argument('--version', required=True)
    parser.add_argument('--stable', action='store_true', help='Promote the tested release to stable as well as latest')
    parser.add_argument('--build-only', action='store_true', help='Build for acceptance tests without publishing')
    args = parser.parse_args()
    if not re.fullmatch(r'\d{4}\.\d{2}\.\d{2}-r[1-9][0-9]*', args.version):
        raise ValueError('Use an immutable version such as 2026.11.17-r5')
    reference = args.repository + ':' + args.version
    exists = subprocess.run(['docker', 'manifest', 'inspect', reference], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if not args.build_only and exists.returncode == 0:
        raise ValueError('Release tag already exists; choose a new version')
    if not args.build_only and b'no such manifest' not in exists.stderr and b'manifest unknown' not in exists.stderr:
        raise ValueError('Cannot verify registry access. Run docker login for the configured registry first.')
    # Content revision includes uncommitted source, unlike a misleading Git HEAD.
    digest = hashlib.sha256()
    files = [ROOT / p for p in ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'config.json', 'brand.json', 'orchestrator.mjs', 'LICENSE', 'AGENT_PROTOCOL.md']]
    files.extend(ROOT / 'deploy/updater' / name for name in ['daemon.py','install.py','README.md','FIRST_UPDATE.md'])
    for directory in ['lib', 'assets', 'hooks', 'docker']:
        files.extend(p for p in (ROOT / directory).rglob('*') if p.is_file())
    for file in sorted(files):
        digest.update(str(file.relative_to(ROOT)).encode() + b'\0' + file.read_bytes() + b'\0')
    values = {}
    worker_env = ROOT / 'deploy' / 'worker' / '.env'
    if not worker_env.is_file():
        worker_env = worker_env.with_name('.env.example')
    for line in worker_env.read_text().splitlines():
        if '=' in line and not line.startswith('#'):
            k, v = line.split('=', 1)
            values[k] = v
    build = ['docker', 'build', '--tag', reference, '--build-arg', 'ARDAI_VERSION=' + args.version, '--build-arg', 'ARDAI_REVISION=sha256:' + digest.hexdigest()]
    for key in ('NODE_IMAGE', 'DOCKER_CLI_IMAGE', 'CODEX_VERSION', 'CLAUDE_CODE_VERSION'):
        build.extend(['--build-arg', key + '=' + values[key]])
    run(*build, '.')
    run('docker', 'run', '--rm', '--entrypoint', 'node', reference, '/opt/ardai/orchestrator.mjs', 'distributed', '--help')
    run('docker', 'run', '--rm', reference, 'distributed', 'package', '--kind', 'container', '--layout', 'flat', '--out', '/tmp/ardai-package-smoke', '--name', 'Pakettest')
    if args.build_only:
        print('Built for acceptance:', reference)
        return
    run('docker', 'push', reference)
    for tag in ['latest', *(['stable'] if args.stable else [])]:
        run('docker', 'tag', reference, args.repository + ':' + tag)
        run('docker', 'push', args.repository + ':' + tag)
    print('Published:', reference, '(central and worker use the same image)')


if __name__ == '__main__':
    main()
