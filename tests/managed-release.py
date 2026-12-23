"""Offline release checks. Pass the SDK apk and a build-managed.py --feed-only snapshot."""
from pathlib import Path
import json
import runpy
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

project = Path(__file__).resolve().parents[1]
tool = runpy.run_path(str(project / 'build-managed.py'))
apk, snapshot = (Path(arg).resolve() for arg in sys.argv[1:])
lock = (snapshot / 'components.lock').read_text().splitlines()
branch, arch = lock[0].split()[:2]
rows = [line.split() for line in lock if line.split()[:2] == [branch, arch]][:3]
xray, pw, ru = (r[3] for r in rows)
assert len(rows) == 3 and len(rows[0]) == 10


def mock_download(url, dest):
    name = url.split('/')[-1]
    if name == 'apk.pub':
        shutil.copyfile(key, dest)
    else:
        if name == 'packages.adb':
            name = url.split('/')[-2] + '.adb'
        shutil.copyfile(snapshot / f'{branch}-{arch}-{name}', dest)
        if corrupt and name == 'passwall2.adb':
            dest.write_bytes(dest.read_bytes()[:50])


def build(output, tags, should_pass):
    with patch.dict(tool['main'].__globals__, ROOT=root, download=mock_download,
                    latest=lambda repo, _: tags['Xray' not in repo]):
        with patch.object(sys, 'argv', ['build-managed.py', str(apk), str(output), arch, '--branch', branch]):
            try:
                tool['main']()
            except (ValueError, subprocess.CalledProcessError):
                if should_pass:
                    raise
                assert not output.exists()
                return
            assert should_pass


with tempfile.TemporaryDirectory() as work:
    root = Path(work)
    key = snapshot / 'passwall.pub'
    assert tool['digest'](key) == tool['KEY']
    shutil.copytree(project / 'luci-app-doxfie', root / 'luci-app-doxfie')
    shutil.copyfile(project / 'build-apk.sh', root / 'build-apk.sh')
    make = root / 'luci-app-doxfie/Makefile'
    make.write_text('PKG_VERSION:=99.0.1\nPKG_RELEASE:=1\nLUCI_DEPENDS:=+xray-core +luci-app-passwall2\n')
    releases = root / 'releases'
    base = rows[0][4]
    (releases / ('v' + base)).mkdir(parents=True)
    shutil.copyfile(snapshot / 'components.lock', releases / ('v' + base) / 'components.lock')
    (releases / 'latest.json').write_text(json.dumps(dict(version=base, changes=['Bridge'])))
    tags = (xray.split('-r')[0], pw.replace('-r', '-'))
    corrupt = False
    build(root / 'wrong-xray', ('0.0.0', tags[1]), False)
    build(root / 'wrong-passwall', (tags[0], '0.0.0-1'), False)
    corrupt = True
    build(root / 'damaged', tags, False)
    corrupt = False
    out = root / 'valid'
    build(out, tags, True)
    manifest = json.loads((out / 'latest.json').read_bytes())
    pointer = json.loads((out / 'channel.json').read_bytes())
    assert pointer['version'] == base
    assert pointer['managed_release'] == manifest['version'] == '99.0.1-r1'
    assert xray in manifest['changes'][0] and pw in manifest['changes'][0]
    bundle = out / 'luci-app-doxfie-99.0.1-r1.apk'
    assert manifest['sha256'] == tool['digest'](bundle)
    extracted = root / 'unpacked'
    extracted.mkdir()
    subprocess.run([apk, 'extract', '--allow-untrusted', '--no-chown', '--destination', extracted, bundle], check=True)
    assert (out / 'components.lock').read_bytes() == (extracted / 'usr/share/doxfie/components.lock').read_bytes()
    assert (extracted / 'usr/libexec/doxfie-components').is_file()
    print('Managed release tests passed')
