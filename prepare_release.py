"""Build the Windows release from the exact, reviewed source ZIP. Never uploads anything."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

from app_info import APP_NAME, VERSION, WINDOWS_PACKAGE
from build_windows import BUILD, DATA, PUBLIC, ROOT, SDK_SHA256

LABEL = f'{APP_NAME}-{VERSION}'
SOURCE_ZIP = f'{LABEL}-源码.zip'
EXE = WINDOWS_PACKAGE + '.exe'
ZIP = WINDOWS_PACKAGE + '.zip'
ATTACHMENTS = (EXE, ZIP, 'SHA256SUMS.txt')

# Do not recurse through the checkout. Untracked files, local tests, editor data
# and user profiles must never enter a distribution just because they exist.
FILES = (
    '.gitattributes .gitignore .github/workflows/windows.yml AGENTS.md BUILD.md NOTICE.md README.md '
    'requirements-build.txt 启动放課後.cmd 后台运行放課後.pyw '
    'app_info.py app_paths.py art_preload.py bangumi.py build_windows.py cache_management.py '
    'catalog.py desktop.py detail_archive.py dmhy.py hero_art.py posters.py preload.py '
    'prepare_release.py releases.py scene_art.py season_index.py series.py server.py '
    'windows/Window.cs windows/version.txt windows/放課後.ico windows/使用说明.txt'
)
TESTS = (
    '__init__.py check.py test_art_preload.py test_bangumi.js test_bangumi.py test_cache_management.py '
    'test_demo.py test_discovery.js test_distribution.py test_dmhy.py test_downloads.js '
    'test_inspector_motion.js test_motion.js test_originals.py test_preferences.js test_release.py '
    'test_scene_art.py test_schedule.js test_share.js test_tray.py'
)
SOURCES = sorted(FILES.split() + [f'{folder}/{name}'
                 for folder, names in [('data', DATA), ('public', PUBLIC), ('tests', TESTS)]
                 for name in names.split()])


def check_git_files():
    if not (ROOT / '.git').exists():
        return  # An extracted source ZIP also supports rebuilding.
    output = subprocess.check_output(
        ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=ROOT)
    paths = {p for p in output.decode('utf8').split('\0') if p and (ROOT / p).is_file()}
    if paths != set(SOURCES):
        raise RuntimeError(f'请核对 Git 文件与发布清单的差异 {sorted(paths ^ set(SOURCES))}')


def source_bytes(root, name):
    path = root
    for part in Path(name).parts:
        path = path / part
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f'发布清单不接受链接 {name}')
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f'缺少源文件 {name}')
    return path.read_bytes()


def make_source_zip(destination, root=ROOT):
    with zipfile.ZipFile(destination, 'x', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in SOURCES:
            archive.writestr(f'{LABEL}/{name}', source_bytes(root, name))


def check_source_zip(archive, root=ROOT):
    if archive.namelist() != [f'{LABEL}/{name}' for name in SOURCES]:
        raise ValueError('源码包清单不匹配')
    for name in SOURCES:
        if archive.read(f'{LABEL}/{name}') != source_bytes(root, name):
            raise ValueError(f'构建期间文件发生变化，请重新打包 {name}')


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_windows(dist, source):
    sums = ''.join(f'{sha256(dist / name)}  {name}\n' for name in (EXE, ZIP))
    if (dist / 'SHA256SUMS.txt').read_bytes() != sums.encode('utf8'):
        raise ValueError('发布文件与 SHA256SUMS.txt 不一致')
    with zipfile.ZipFile(dist / ZIP) as archive:
        if sorted(archive.namelist()) != sorted([EXE, '使用说明.txt', 'licenses.txt']):
            raise ValueError('Windows 压缩包清单不匹配')
        for name, path in [(EXE, dist / EXE), ('licenses.txt', source / 'build/licenses.txt')]:
            if archive.read(name) != path.read_bytes():
                raise ValueError(f'Windows 压缩包内容不匹配 {name}')
        if archive.read('使用说明.txt').decode('utf-8-sig') != (source / 'windows/使用说明.txt').read_text('utf8'):
            raise ValueError('Windows 使用说明不匹配')


def copy_verified(source, target):
    """Replace each output only after writing and checking its full contents."""
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, suffix='.tmp', delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        shutil.copyfile(source, staged)
        if sha256(staged) != sha256(source):
            raise OSError(f'复制校验失败 {target}')
        staged.replace(target)
    finally:
        staged.unlink(missing_ok=True)


def publish_local(dist, archive, output, workspace=None):
    for name in ATTACHMENTS:
        copy_verified(dist / name, output / name)
    copy_verified(archive, output / SOURCE_ZIP)
    if workspace is not None:
        github = workspace / 'GitHub' / LABEL
        copy_verified(archive, github / SOURCE_ZIP)
        for name in ATTACHMENTS:
            copy_verified(dist / name, github / '发布附件' / name)
        copy_verified(dist / EXE, workspace / '给别人用' / f'{APP_NAME}.exe')


def main():
    parser = argparse.ArgumentParser(description='从干净源码构建并自检放課後，只生成本机文件。')
    parser.add_argument('--workspace', action='store_true', help='同步整理工作区的 GitHub 版与单文件 EXE')
    args = parser.parse_args()
    workspace = ROOT.parent.parent if args.workspace else None
    if workspace and (ROOT.parent.name != 'GitHub' or not (workspace / f'{APP_NAME}开发.code-workspace').is_file()):
        parser.error('未找到放課後开发工作区。独立仓库请省略 --workspace。')
    check_git_files()
    BUILD.mkdir(exist_ok=True)
    env = dict(os.environ, PYTHONUTF8='1')
    env.pop('PYTHONPATH', None)
    with tempfile.TemporaryDirectory(dir=BUILD, prefix='release-') as folder:
        stage = Path(folder)
        archive = stage / SOURCE_ZIP
        print(f'准备 {LABEL}，共 {len(SOURCES)} 个源码和资源文件。', flush=True)
        make_source_zip(archive)
        with zipfile.ZipFile(archive) as package:
            check_source_zip(package)
            package.extractall(stage)
        source = stage / LABEL
        dist = source / 'dist'
        sdk = BUILD / 'webview2.zip'
        if sdk.is_file() and sha256(sdk) == SDK_SHA256:
            copy_verified(sdk, source / 'build/webview2.zip')
        for script in ('tests/check.py', 'build_windows.py'):
            subprocess.run([sys.executable, '-B', '-X', 'utf8', script], cwd=source, env=env, check=True)
        if not sdk.exists():
            copy_verified(source / 'build/webview2.zip', sdk)
        print('正在自检桌面窗口、空收藏、保存、刷新与重新打开…', flush=True)
        subprocess.run([dist / EXE, '--self-test'], cwd=dist, env=env, check=True, timeout=180)
        check_windows(dist, source)
        with zipfile.ZipFile(archive) as package:
            check_source_zip(package, source)
            check_source_zip(package)
        publish_local(dist, archive, ROOT / 'dist', workspace)
    print(f'已通过检查，构建结果保存在 {ROOT / "dist"}')
    if workspace:
        print(f'给朋友只需发送 {workspace / "给别人用" / (APP_NAME + ".exe")}')
        print(f'GitHub 文件准备在 {workspace / "GitHub" / LABEL}，尚未上传。')


if __name__ == '__main__':
    main()
