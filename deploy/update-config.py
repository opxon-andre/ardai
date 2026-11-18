#!/usr/bin/env python3
"""Merge stack defaults without replacing existing secrets or operator settings."""
import argparse
import datetime
import os
from pathlib import Path
import re
import shutil


def prepare(root, template, project, source, image):
    root, template = Path(root).resolve(), Path(template).resolve()
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project):
        raise ValueError('Ungültiger bestehender Compose-Projektname')
    if not (root / 'installation.sqlite').is_file():
        raise ValueError('Vorhandene Installation erforderlich; dieses Skript initialisiert nichts')
    for name in ['.env', 'compose.yaml']:
        if not (root / name).is_file() or (root / name).is_symlink():
            raise ValueError('Vorhandene reguläre .env und compose.yaml erforderlich')
    existing = (root / '.env').read_text()
    pattern = re.compile(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=')
    keys = {m.group(1) for line in existing.splitlines() if (m := pattern.match(line))}
    defaults = template / '.env'
    if not defaults.is_file():
        defaults = template / '.env.example'
    additions = [line for line in defaults.read_text().splitlines()
                 if (m := pattern.match(line)) and m.group(1) not in keys]
    overrides = {'ARDAI_ROOT': str(root), 'ARDAI_SOURCE_DIR': str(Path(source).resolve()), 'ARDAI_IMAGE': image}
    for value in overrides.values():
        if re.search(r'[\r\n"\\$`]', value):
            raise ValueError('Nicht unterstützter Wert im Dateipfad oder Imagenamen')
    lines = [line for line in [*existing.splitlines(), *additions]
             if not ((m := pattern.match(line)) and m.group(1) in overrides)]
    merged = '\n'.join([*lines, '', '# Gezieltes Anwendungsupdate; bestehende Einstellungen bleiben erhalten.',
                        *(f'{key}="{value}"' for key, value in overrides.items())]) + '\n'
    compose = (template / 'compose.yaml').read_text()
    if not compose.startswith('name: '):
        raise ValueError('Stack-Vorlage ohne expliziten Compose-Projektnamen')
    compose = re.sub(r'^name: [^\n]+', 'name: ' + project, compose, count=1)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    backup = root / 'private' / 'deployment-backups' / stamp
    backup.mkdir(parents=True, mode=0o700)
    for name in ['.env', 'compose.yaml']:
        shutil.copyfile(root / name, backup / name)
        os.chmod(backup / name, 0o600)
    for name, content in [('.env', merged), ('compose.yaml', compose)]:
        temp = root / (name + '.update-' + stamp)
        try:
            with temp.open('x') as handle:
                os.chmod(temp, 0o600)
                handle.write(content)
            temp.replace(root / name)
        finally:
            temp.unlink(missing_ok=True)
    return backup


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['root', 'template', 'project', 'source', 'image']:
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    print(prepare(args.root, args.template, args.project, args.source, args.image))
