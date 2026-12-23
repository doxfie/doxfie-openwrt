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
    assert url.startswith(tool['BASE'] + '/'), url
    name = url.split('/')[-1]
    if name == 'apk.pub':
        shutil.copyfile(key, dest)
    else:
        if name == 'packages.adb':
            name = url.split('/')[-2] + '.adb'
        shutil.copyfile(snapshot / f'{branch}-{arch}-{name}', dest)
        if name == corrupt:
            dest.write_bytes(dest.read_bytes()[:50])


def build(output, should_pass):
    with patch.dict(tool['main'].__globals__, ROOT=root, download=mock_download):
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
    dump = ''.join(f'\n  - name: xray-core\n    version: {v}\n    arch: {a}\n'
                   for v, a in [('26.9.9-r1', arch), ('26.10.1-r10', arch),
                                ('26.10.1-r2', arch), ('27.1.1-r1', 'other')])
    assert tool['feed_package'](apk, dump, 'xray-core', arch)['version'] == '26.10.1-r10'
    for corrupt in ('passwall_packages.adb', 'passwall2.adb'):
        build(root / ('damaged-' + corrupt), False)
    corrupt = None
    out = root / 'valid'
    build(out, True)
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
