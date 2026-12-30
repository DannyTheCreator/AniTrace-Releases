"""Build a Windows x64 single-file release from an explicit public resource list."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import zipfile

from app_info import APP_NAME, WINDOWS_PACKAGE as NAME

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / 'build'
ICON = ROOT / 'windows' / f'{APP_NAME}.ico'
DATA = ('catalog.json bangumi_titles.json bangumi_details.jsonl calendar.json cover_sources.json extra.json '
        'hero_art.json official_sites.json posters.json season_covers.json season_index.json')
PUBLIC = ('index.html app.js discovery.js crops.js showcase.js downloads.js icons.js preferences.js share.js '
          'motion.js motion.css '
          'style.css extra.css discovery.css showcase.css preferences.css schedule.css share.css logo.svg lucide-LICENSE')


def build_environment(build):
    """Keep temporary files and PyInstaller's cache local to the child processes."""
    tmp = build / 'tmp'
    tmp.mkdir(parents=True, exist_ok=True)
    return dict(os.environ, TEMP=str(tmp), TMP=str(tmp), TMPDIR=str(tmp), PYINSTALLER_CONFIG_DIR=str(build))


def notices():
    path = BUILD/'licenses.txt'
    pyinstaller = next(Path(sys.prefix).glob('Lib/site-packages/pyinstaller-*.dist-info/licenses/COPYING.txt'))
    files = [ROOT/'NOTICE.md', Path(sys.base_prefix)/'LICENSE.txt', pyinstaller,
             Path(sys.prefix)/'Lib/site-packages/win32/license.txt',
             ROOT/'public/lucide-LICENSE']
    path.write_text('\n\n'.join(p.read_text(encoding='utf-8-sig') for p in files), encoding='utf-8')
    return path


def verify_assets(exe, assets):
    from PyInstaller.archive.readers import CArchiveReader

    archive = CArchiveReader(str(exe))
    entries = {key.replace('\\', '/'): key for key in archive.toc}
    expected = {dest + '/' + path.name: path for path, dest in assets}
    actual = {name for name in entries if name.startswith(('public/', 'data/', 'windows/', 'window/'))}
    private = {name for name in entries if name.lower().endswith(
        ('.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite3', '.log', '.bak', '.jpg', '.jpeg', '.webp',
         '.png', '.source', '.scene', '.hero', '.key', '.pem', '.pfx', '.p12'))}
    if actual != expected.keys() or private:
        raise RuntimeError(f'Unexpected archive contents: {(actual ^ expected.keys()) | private}')
    for name, path in expected.items():
        if archive.extract(entries[name]) != path.read_bytes():
            raise RuntimeError(f'Packaged file does not match build input: {name}')


def build_options(argv):
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('--workspace', type=Path, help='仅供本地试用构建传入原始源码目录')
    options = parser.parse_args(argv)
    if options.workspace:
        # Only the local trial may embed a path outside its disposable build stage.
        env = build_environment(options.workspace.resolve() / 'build')
        return env, ['--runtime-tmpdir', env['TEMP']]
    return build_environment(BUILD), []


def main(argv=None):
    env, runtime_args = build_options(argv)
    os.chdir(ROOT)
    BUILD.mkdir(exist_ok=True)
    assets = [(ICON, 'windows')]
    assets += [(ROOT/'data'/n, 'data') for n in DATA.split()]
    assets += [(ROOT/'public'/n, 'public') for n in PUBLIC.split()]
    assets.append((notices(), 'public'))
    args = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--noupx', '--onefile', '--windowed',
            '--name', NAME, '--icon', str(ICON), '--version-file', str(ROOT/'windows/version.txt'),
            '--specpath', str(BUILD), '--workpath', str(BUILD/'work'), '--distpath', str(ROOT/'dist'),
            *runtime_args]
    for source, destination in assets:
        args.extend(['--add-data', f'{source};{destination}'])
    subprocess.run([*args, str(ROOT/'desktop.py')], env=env, check=True)
    exe = ROOT/'dist'/(NAME+'.exe')
    verify_assets(exe, assets)
    with zipfile.ZipFile(exe.with_suffix('.zip'), 'w', compression=zipfile.ZIP_DEFLATED) as release:
        release.write(exe, exe.name)
        release.writestr('使用说明.txt', (ROOT/'windows/使用说明.txt').read_text(encoding='utf8').encode('utf-8-sig'))
        release.write(BUILD/'licenses.txt', 'licenses.txt')
    sums = ''.join(f'{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n'
                   for p in (exe, exe.with_suffix('.zip')))
    (exe.parent/'SHA256SUMS.txt').write_text(sums, encoding='utf-8', newline='\n')
    print(sums)


if __name__ == '__main__':
    main()
