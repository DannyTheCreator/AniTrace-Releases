"""Keep packaged resources separate from per-user files, including caches."""
import os
import sys
from pathlib import Path
from app_info import APP_ID

BUNDLE = Path(__file__).resolve().parent
DESKTOP = getattr(sys, 'frozen', False)
HOME = Path(os.environ['LOCALAPPDATA']) / APP_ID if DESKTOP else BUNDLE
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
