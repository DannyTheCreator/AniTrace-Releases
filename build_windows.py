"""Build a Windows x64 single-file release from an explicit public resource list."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import urllib.request
import zipfile

from app_info import APP_NAME, WINDOWS_PACKAGE as NAME, WINDOW_HOST

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / 'build'
SDK = BUILD / 'webview2'
SDK_VERSION = '1.0.3537.50'
SDK_SHA256 = '5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa'
ICON = ROOT / 'windows' / f'{APP_NAME}.ico'
DATA = ('catalog.json bangumi_titles.json bangumi_details.jsonl calendar.json cover_sources.json extra.json '
        'hero_art.json official_sites.json posters.json season_covers.json season_index.json')
PUBLIC = ('index.html app.js discovery.js crops.js showcase.js downloads.js icons.js preferences.js share.js '
          'motion.js motion.css '
          'style.css extra.css discovery.css showcase.css preferences.css schedule.css share.css logo.svg lucide-LICENSE')


def window_files():
    archive = BUILD / 'webview2.zip'
    if not archive.is_file():
        url = f'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{SDK_VERSION}/microsoft.web.webview2.{SDK_VERSION}.nupkg'
        download = archive.with_suffix('.tmp')
        try:
            urllib.request.urlretrieve(url, download)
            if hashlib.sha256(download.read_bytes()).hexdigest() != SDK_SHA256:
                raise ValueError('Unexpected WebView2 SDK checksum')
            download.replace(archive)
        finally:
            download.unlink(missing_ok=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SDK_SHA256:
        raise ValueError('Unexpected WebView2 SDK checksum')
    with zipfile.ZipFile(archive) as package:
        package.extractall(SDK)
    libs = [SDK/'lib/net462'/f'Microsoft.Web.WebView2.{name}.dll' for name in ('Core','WinForms')]
    host = BUILD / WINDOW_HOST
    compiler = Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    subprocess.run([compiler, '/nologo', '/target:winexe', '/platform:x64', '/codepage:65001',
                    '/optimize+', f'/win32icon:{ICON}', f'/out:{host}',
                    *[f'/reference:{lib}' for lib in libs], r'windows\Window.cs'], check=True)
    return [host, *libs, SDK/'build/native/x64/WebView2Loader.dll']


def notices():
    path = BUILD/'licenses.txt'
    pyinstaller = next(Path(sys.prefix).glob('Lib/site-packages/pyinstaller-*.dist-info/licenses/COPYING.txt'))
    files = [ROOT/'NOTICE.md', Path(sys.base_prefix)/'LICENSE.txt', pyinstaller, SDK/'LICENSE.txt', SDK/'NOTICE.txt',
             ROOT/'public/lucide-LICENSE']
    path.write_text('\n\n'.join(p.read_text(encoding='utf-8-sig') for p in files), encoding='utf-8')
    return path


def verify_assets(exe, assets):
    from PyInstaller.archive.readers import CArchiveReader

    archive = CArchiveReader(str(exe))
    entries = {key.replace('\\', '/'): key for key in archive.toc}
    expected = {dest + '/' + path.name: path for path, dest in assets}
    actual = {name for name in entries if name.startswith(('public/', 'data/', 'window/'))}
    private = {name for name in entries if name.lower().endswith(
        ('.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite3', '.log', '.bak', '.jpg', '.jpeg', '.webp',
         '.png', '.source', '.scene', '.hero', '.key', '.pem', '.pfx', '.p12'))}
    if actual != expected.keys() or private:
        raise RuntimeError(f'Unexpected archive contents: {(actual ^ expected.keys()) | private}')
    for name, path in expected.items():
        if archive.extract(entries[name]) != path.read_bytes():
            raise RuntimeError(f'Packaged file does not match build input: {name}')


def main():
    os.chdir(ROOT)
    BUILD.mkdir(exist_ok=True)
    assets = [(p, 'window') for p in window_files()]
    assets += [(ROOT/'data'/n, 'data') for n in DATA.split()]
    assets += [(ROOT/'public'/n, 'public') for n in PUBLIC.split()]
    assets.append((notices(), 'public'))
    args = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--noupx', '--onefile', '--windowed',
            '--name', NAME, '--icon', str(ICON), '--version-file', str(ROOT/'windows/version.txt'),
            '--specpath', str(BUILD), '--workpath', str(BUILD/'work'), '--distpath', str(ROOT/'dist')]
    for source, destination in assets:
        args.extend(['--add-data', f'{source};{destination}'])
    subprocess.run([*args, str(ROOT/'desktop.py')], check=True)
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
