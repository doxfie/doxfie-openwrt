"""Prepare a DoxfieVPN release with frozen, signed OpenWrt package repositories."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
BASE = 'https://master.dl.sourceforge.net/project/openwrt-passwall-build'
KEY = '52802b143489214e13b78f96599a147a638205cc22d9dd6d71229504e38ddc00'
FEEDS = {'passwall_packages': ['xray-core'], 'passwall2': ['luci-app-passwall2', 'luci-i18n-passwall2-ru']}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def download(url, dest):
    subprocess.run(['curl', '--disable', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                    '--retry', '2', '--connect-timeout', '8', '--max-time', '120',
                    '--max-filesize', '67108864', '-o', dest, url], check=True)


def latest(repo, dest):
    download('https://api.github.com/repos/' + repo + '/releases/latest', dest)
    release = json.loads(dest.read_bytes())
    if release['draft'] or release['prerelease']:
        raise ValueError('Not a stable release')
    return release['tag_name'].removeprefix('v')


def check_versions(versions, tags):
    xray, pw, ru = versions
    if not re.fullmatch(r'\d+\.\d+\.\d+-r\d+', pw) or ru.split('-r')[0] != pw.split('-r')[0]:
        raise ValueError(f'PassWall2 / translation mismatch: {pw} / {ru}')
    if tags and (xray.split('-r')[0], pw.replace('-r', '-')) != tags:
        raise ValueError(f'OpenWrt packages {xray}, {pw} do not match stable releases {tags}')


def prepare(apk, folder, branch, arch, version, out, tags):
    prefix = f'{branch}-{arch}-'
    records = []
    checked_dir = folder / arch
    checked_dir.mkdir()
    for feed, packages in FEEDS.items():
        url = f'{BASE}/releases/packages-{branch}/{arch}/{feed}'
        index = folder / (feed + '.adb')
        download(url + '/packages.adb', index)
        run = [apk, '--keys-dir', folder / 'keys']
        subprocess.run(run + ['verify', index], check=True)
        dump = subprocess.check_output([apk, 'adbdump', index], text=True)
        shutil.copyfile(index, out / (prefix + index.name))
        for name in packages:
            blocks = [b for b in dump.split('\n  - name: ') if b.startswith(name + '\n')]
            if len(blocks) != 1:
                raise ValueError(f'Expected exactly one {name} in {url}')
            fields = dict(re.findall(r'^    ([a-z-]+): (\S+)$', blocks[0], re.M))
            number = fields['version']
            if not re.fullmatch(r'\d+\.\d+\.\d+(?:-r\d+)?', number) or fields['arch'] not in (arch, 'noarch'):
                raise ValueError(f'Invalid {name} version or architecture')
            if tags and name == 'xray-core' and number.split('-r')[0] != tags[0]:
                raise ValueError(f'{arch}: signed feed has Xray {number}, waiting for {tags[0]}')
            filename = f'{name}-{number}.apk'
            dest = folder / filename
            download(url + '/' + filename, dest)
            # Validate the package against the signed index, even for unsigned individual APKs.
            subprocess.run(run + ['--network=no', '--no-cache', '--repositories-file', '/dev/null',
                                  '--arch', arch, '-X', index, 'fetch', '-o', checked_dir, name], check=True)
            checked = checked_dir / filename
            if digest(checked) != digest(dest) or dest.stat().st_size != int(fields['file-size']):
                raise ValueError(f'Invalid asset: {filename}')
            shutil.copyfile(checked, out / (prefix + filename))
            # APK's installed database identifies v3 packages by the first 20 bytes
            # of the signed index digest. A feed can rebuild a version in place.
            identity = 'Q1' + base64.b64encode(bytes.fromhex(fields['hashes'])[:20]).decode()
            records.append([branch, arch, name, number, version, digest(index), digest(checked),
                            str(checked.stat().st_size), str(int(fields['installed-size'])), identity])
    return records


def manifest(out, version, branch, versions, notes):
    bundle = out / f'luci-app-doxfie-{version}.apk'
    changes = [f'Компоненты релиза: Xray {versions[0]}, PassWall2 {versions[1]}. '
               'При обновлении компонентов возможен краткий перерыв связи.']
    if notes:
        changes.extend(line.strip() for line in notes.read_text(encoding='utf-8').splitlines() if line.strip())
    result = dict(version=version, min_openwrt=branch, sha256=digest(bundle), changes=changes,
                  url=f'https://github.com/doxfie/doxfie-openwrt/releases/download/v{version}/{bundle.name}')
    releases = ROOT / 'releases'
    channel = json.loads((releases / 'latest.json').read_bytes())
    prior = channel
    if 'managed_release' in prior:
        prior = json.loads((releases / ('v' + prior['managed_release']) / 'latest.json').read_bytes())
    result['history'] = []
    for item in [prior, *prior.get('history', [])]:
        if item['version'] == version:
            continue
        result['history'].append({k: item[k] for k in ('version', 'changes')})
        if len(json.dumps(result, ensure_ascii=False).encode()) > 32000:
            result['history'].pop()
            break
    data = json.dumps(result, ensure_ascii=False) + '\n'
    if len(data.encode()) > 32768:
        raise ValueError('Release notes exceed the router manifest limit')
    (out / 'latest.json').write_text(data, encoding='utf-8')
    # Older updaters must continue to see the last panel-only release.
    channel['managed_release'] = version
    pointer = json.dumps(channel, ensure_ascii=False) + '\n'
    if len(pointer.encode()) > 32768:
        raise ValueError('Bridge manifest exceeds the router limit')
    (out / 'channel.json').write_text(pointer, encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('architectures', nargs='+')
    parser.add_argument('--branch', default='25.12')
    parser.add_argument('--previous', type=Path, help='components.lock from the previous release')
    parser.add_argument('--notes', type=Path, help='Release notes, one change per line')
    parser.add_argument('--feed-only', action='store_true', help='prepare a test snapshot without upstream tag checks')
    args = parser.parse_args()
    makefile = (ROOT / 'luci-app-doxfie/Makefile').read_text()
    fields = dict(re.findall(r'^PKG_(VERSION|RELEASE):=(\S+)$', makefile, re.M))
    version = fields['VERSION'] + '-r' + fields['RELEASE']
    if not re.fullmatch(r'\d+\.\d+', args.branch) or not re.fullmatch(r'\d+\.\d+\.\d+-r\d+', version):
        parser.error('Invalid branch or release version')
    if args.output.exists():
        parser.error('Use a new output directory')
    if not args.feed_only:
        channel = json.loads((ROOT / 'releases/latest.json').read_bytes())
        last = channel.get('managed_release', channel['version'])
        if subprocess.check_output([args.apk, 'version', '-t', version, last], text=True).strip() != '>':
            parser.error('Increase the DoxfieVPN release version first')
        if not args.previous:
            args.previous = ROOT / 'releases' / ('v' + last) / 'components.lock'
        if not args.previous.is_file():
            parser.error('Missing archived components.lock for rollback. See COMPONENTS.md')
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        out = folder / 'release'
        out.mkdir()
        (folder / 'keys').mkdir()
        key = folder / 'keys/passwall.pub'
        download(BASE + '/apk.pub', key)
        if digest(key) != KEY:
            raise ValueError('PassWall signing key changed. Verify it before building.')
        shutil.copyfile(key, out / 'passwall.pub')
        tags = None if args.feed_only else (latest('XTLS/Xray-core', folder / 'xray.json'),
                                            latest('Openwrt-Passwall/openwrt-passwall2', folder / 'pw.json'))
        lines = []
        versions = None
        for arch in sorted(set(args.architectures)):
            if not re.fullmatch(r'[a-z0-9_][a-z0-9_.-]*', arch):
                parser.error('Invalid architecture')
            records = prepare(args.apk.resolve(), folder, args.branch, arch, version, out, tags)
            current = tuple(r[3] for r in records)
            print(arch, current, flush=True)
            check_versions(current, tags)
            if versions and versions != current:
                raise ValueError('Different versions across architectures')
            versions = current
            lines.extend(' '.join(r) for r in records)
        if args.previous:
            # Keep one signed source per older version for offline recovery.
            seen = {tuple(row[:4] + row[-1:]) for row in map(str.split, lines)}
            for line in args.previous.read_text().splitlines():
                row = line.split()
                if (len(row) != 10 or row[4] == version or
                        not re.fullmatch(r'\d+\.\d+\.\d+-r\d+', row[4]) or
                        not re.fullmatch(r'\d+\.\d+\.\d+(?:-r\d+)?', row[3]) or
                        not all(re.fullmatch('[a-f0-9]{64}', value) for value in row[5:7]) or
                        not all(value.isdecimal() for value in row[7:9]) or
                        not re.fullmatch(r'Q1[A-Za-z0-9+/]{27}=', row[9])):
                    raise ValueError('Invalid previous release')
                key = tuple(row[:4] + row[-1:])
                if key not in seen:
                    lines.append(line)
                    seen.add(key)
        lock = out / 'components.lock'
        lock.write_text('\n'.join(lines) + '\n')
        subprocess.run(['sh', ROOT / 'build-apk.sh', args.apk.resolve(), out],
                       env={**os.environ, 'DOXFIE_COMPONENT_LOCK': str(lock)}, check=True)
        if not args.feed_only:
            manifest(out, version, args.branch, versions, args.notes)
        shutil.copytree(out, args.output)
        print('Test snapshot' if args.feed_only else 'Release candidate', args.output)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
