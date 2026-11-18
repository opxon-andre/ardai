#!/usr/bin/env python3
"""Build a local, dependency-free VSIX (no publication or installation)."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from xml.etree import ElementTree as ET

root = Path(__file__).resolve().parents[1]
package = json.loads((root / 'package.json').read_text())
ns = 'http://schemas.microsoft.com/developer/vsx-schema/2011'
ET.register_namespace('', ns)
def node(parent, name, attrs=None, text=None):
    item = ET.SubElement(parent, '{' + ns + '}' + name, attrs or {})
    if text is not None:
        item.text = text
    return item
manifest = ET.Element('{' + ns + '}PackageManifest', {'Version': '2.0.0'})
metadata = node(manifest, 'Metadata')
node(metadata, 'Identity', {'Language': 'de-DE', 'Id': package['name'], 'Version': package['version'], 'Publisher': package['publisher']})
node(metadata, 'DisplayName', text=package['displayName'])
node(metadata, 'Description', {'{http://www.w3.org/XML/1998/namespace}space': 'preserve'}, package['description'])
node(metadata, 'Tags', text='ardai,orchestrator,native')
node(metadata, 'Categories', text=','.join(package['categories']))
properties = node(metadata, 'Properties')
for key, value in [('Engine', package['engines']['vscode']), ('ExtensionKind', ','.join(package['extensionKind'])), ('LocalizedLanguages', 'de')]:
    node(properties, 'Property', {'Id': 'Microsoft.VisualStudio.Code.' + key, 'Value': value})
installation = node(manifest, 'Installation')
node(installation, 'InstallationTarget', {'Id': 'Microsoft.VisualStudio.Code'})
node(manifest, 'Dependencies')
assets = node(manifest, 'Assets')
node(assets, 'Asset', {'Type': 'Microsoft.VisualStudio.Code.Manifest', 'Path': 'extension/package.json', 'Addressable': 'true'})
node(assets, 'Asset', {'Type': 'Microsoft.VisualStudio.Services.Content.Details', 'Path': 'extension/README.md', 'Addressable': 'true'})
node(assets, 'Asset', {'Type': 'Microsoft.VisualStudio.Services.Content.License', 'Path': 'extension/LICENSE', 'Addressable': 'true'})
content_types = '''<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="json" ContentType="application/json"/>
<Default Extension="cjs" ContentType="application/javascript"/>
<Default Extension="svg" ContentType="image/svg+xml"/>
<Default Extension="md" ContentType="text/markdown"/>
<Default Extension="vsixmanifest" ContentType="text/xml"/>
<Override PartName="/extension/LICENSE" ContentType="text/plain"/>
</Types>'''
files = [root / name for name in ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']]
files += sorted((root / 'src').glob('*.cjs')) + sorted((root / 'media').glob('*.svg'))
for file in files:
    if not file.is_file():
        raise SystemExit('Missing package file: ' + str(file))
out = root / 'dist' / (package['name'] + '-' + package['version'] + '.vsix')
out.parent.mkdir(exist_ok=True)
with ZipFile(out, 'w', ZIP_DEFLATED) as archive:
    archive.writestr('extension.vsixmanifest', ET.tostring(manifest, encoding='utf-8', xml_declaration=True))
    archive.writestr('[Content_Types].xml', content_types)
    for file in files:
        archive.write(file, 'extension/' + file.relative_to(root).as_posix())
print(out)
