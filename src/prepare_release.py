"""Build locally by default. Preparing a new GitHub snapshot is a separate offline action."""
import argparse
import hashlib
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

from app_info import APP_NAME, VERSION, WINDOWS_PACKAGE
from build_windows import BUILD, DATA, PUBLIC, ROOT as APP_ROOT, build_environment

ROOT = APP_ROOT.parent

LABEL = f'{APP_NAME}-{VERSION}'
SOURCE_ZIP = f'{LABEL}-源码.zip'
EXE = WINDOWS_PACKAGE + '.exe'
ZIP = WINDOWS_PACKAGE + '.zip'
ATTACHMENTS = (EXE, ZIP, 'SHA256SUMS.txt')
DEVELOPMENT = Path('本地版') / '项目开发'
TRIAL = DEVELOPMENT / '试用包' / f'{APP_NAME}-本地试用.exe'
WORKSPACE_FILE = DEVELOPMENT / f'{APP_NAME}开发.code-workspace'

# Do not recurse through the checkout. Untracked files, local tests, editor data
# and user profiles must never enter a distribution just because they exist.
REPOSITORY_FILES = (
    '.gitattributes .gitignore .github/workflows/windows.yml README.md '
    'docs/README.md docs/tracking.md docs/artwork.md docs/privacy.md '
    'docs/assets/wordmark.svg docs/assets/download.svg docs/assets/portable.svg '
    'docs/assets/home.jpg docs/assets/schedule.jpg docs/assets/tags.jpg docs/assets/progress.jpg '
    'docs/assets/library.jpg docs/assets/stats.jpg'
)
FILES = (
    'AGENTS.md BUILD.md NOTICE.md README.md '
    'requirements-build.txt 启动放課後.cmd 后台运行放課後.pyw '
    'app_info.py app_paths.py art_preload.py bangumi.py build_windows.py cache_management.py '
    'catalog.py desktop.py detail_archive.py dmhy.py hero_art.py posters.py preload.py '
    'prepare_release.py releases.py scene_art.py season_index.py series.py server.py '
    'windows_tray.py windows/version.txt windows/放課後.ico windows/使用说明.txt'
)
TESTS = (
    '__init__.py check.py test_art_preload.py test_bangumi.js test_bangumi.py test_cache_management.py '
    'test_demo.py test_discovery.js test_distribution.py test_dmhy.py test_downloads.js '
    'test_inspector_motion.js test_motion.js test_originals.py test_preferences.js test_release.py '
    'test_scene_art.py test_schedule.js test_share.js test_tray.py'
)
SOURCES = sorted(
    REPOSITORY_FILES.split() + [f'src/{name}' for name in FILES.split()] +
    [f'src/{folder}/{name}' for folder, names in [('data', DATA), ('public', PUBLIC), ('tests', TESTS)]
     for name in names.split()]
)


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


def new_snapshot_path(workspace):
    target = workspace / 'GitHub' / LABEL
    if target.exists() or target.is_symlink():
        raise FileExistsError(f'{target} 已存在，原快照已保留。日常试用请使用 --workspace。')
    return target


def save_outputs(dist, archive, output, workspace=None, *, prepare_github=False):
    """Keep a trial build, a standalone build and a release snapshot separate."""
    if prepare_github:
        target = new_snapshot_path(workspace)
        target.parent.mkdir(exist_ok=True)
        # Finish the entire set before the version directory becomes visible.
        with tempfile.TemporaryDirectory(dir=target.parent, prefix='.prepare-') as tmp:
            stage = Path(tmp) / LABEL
            copy_verified(archive, stage / SOURCE_ZIP)
            for name in ATTACHMENTS:
                copy_verified(dist / name, stage / '发布附件' / name)
            stage.rename(new_snapshot_path(workspace))
        return target
    if workspace is not None:
        copy_verified(dist / EXE, workspace / TRIAL)
        return workspace / TRIAL
    for name in ATTACHMENTS:
        copy_verified(dist / name, output / name)
    copy_verified(archive, output / SOURCE_ZIP)
    return output


def main(argv=None):
    parser = argparse.ArgumentParser(description='构建并自检放課後。默认输出到 dist，所有模式均在本机完成。', allow_abbrev=False)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--workspace', action='store_true', help='日常打包，仅更新工作区的本地试用 EXE')
    modes.add_argument('--prepare-github', action='store_true', help='发布前整理新版本快照，保留已有版本，不上传')
    args = parser.parse_args(argv)
    workspace = ROOT.parents[2] if args.workspace or args.prepare_github else None
    if workspace and (ROOT != workspace / DEVELOPMENT / '源码' or not (workspace / WORKSPACE_FILE).is_file()):
        parser.error('未找到放課後开发工作区。独立仓库请直接运行 prepare_release.py。')
    if args.prepare_github:
        try:
            new_snapshot_path(workspace)
        except FileExistsError as exc:
            parser.error(str(exc))
    check_git_files()
    env = build_environment(BUILD)
    env['PYTHONUTF8'] = '1'
    env.pop('PYTHONPATH', None)
    with tempfile.TemporaryDirectory(dir=BUILD, prefix='release-') as folder:
        stage = Path(folder)
        archive = stage / SOURCE_ZIP
        print(f'准备 {LABEL}，共 {len(SOURCES)} 个源码和资源文件。', flush=True)
        make_source_zip(archive)
        with zipfile.ZipFile(archive) as package:
            check_source_zip(package)
            package.extractall(stage)
        snapshot = stage / LABEL
        source = snapshot / 'src'
        dist = source / 'dist'
        trial_args = ['--workspace', str(ROOT)] if args.workspace else []
        for command in (['tests/check.py'], ['build_windows.py', *trial_args]):
            subprocess.run([sys.executable, '-B', '-X', 'utf8', *command], cwd=source, env=env, check=True)
        print('正在自检黄猫托盘、Chrome 首页、空收藏、保存与重新打开…', flush=True)
        subprocess.run([dist / EXE, '--self-test'], cwd=dist, env=env, check=True, timeout=180)
        check_windows(dist, source)
        with zipfile.ZipFile(archive) as package:
            check_source_zip(package, snapshot)
            check_source_zip(package)
        saved = save_outputs(dist, archive, APP_ROOT / 'dist', workspace, prepare_github=args.prepare_github)
    print(f'自检通过，已保存到 {saved}')
    if args.workspace:
        print('试用 EXE 的资料保存在「本地版/桌面资料/AniTrace」。日常追番请打开黄猫快捷方式。')
    elif args.prepare_github:
        print('已在本机准备新版本快照。尚未上传，EXE 位于该版本的「发布附件」目录。')


if __name__ == '__main__':
    main()
