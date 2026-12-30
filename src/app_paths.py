"""Keep packaged resources separate from per-user files, including caches."""
import os
import sys
from pathlib import Path
from app_info import APP_ID, APP_NAME


def desktop_profile(executable, appdata, *, self_test=False):
    """Return a storage root and a display path without exposing the Windows username."""
    dev = executable.parent.parent
    if (not self_test and executable.parent.name == '试用包'
            and executable.name == f'{APP_NAME}-本地试用.exe'
            and (dev / f'{APP_NAME}开发.code-workspace').is_file()):
        home = dev.parent / '桌面资料' / APP_ID
        return home, f'本地版/桌面资料/{APP_ID}'
    return appdata / APP_ID, f'%LOCALAPPDATA%/{APP_ID}'


BUNDLE = Path(__file__).resolve().parent
DESKTOP = getattr(sys, 'frozen', False)
HOME, PROFILE_LABEL = BUNDLE, ''
if DESKTOP:
    HOME, PROFILE_LABEL = desktop_profile(Path(sys.executable), Path(os.environ['LOCALAPPDATA']),
                                          self_test=sys.argv[1:] == ['--self-test'])
DATA = HOME / 'data'
DATA.mkdir(parents=True, exist_ok=True)

# Keys are the directory names used under data/cache for new profiles.
_LEGACY_CACHE = {
    'thumbs': 'data/thumbs',
    'covers': 'public/bgm',
    'originals': 'data/originals',
    'bgm': 'data/bgm',
    'series': 'data/series',
}


def cache_dir(name, *, home=HOME):
    """Reuse older profiles one category at a time, without moving files on import."""
    legacy = home / _LEGACY_CACHE[name]
    current = home / 'data' / 'cache' / name
    if not current.exists() and legacy.is_dir():
        return legacy
    current.mkdir(parents=True, exist_ok=True)
    return current
