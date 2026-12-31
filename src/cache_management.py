"""Manage only downloaded artwork, never the catalog, library or local banners."""
from contextvars import ContextVar
from functools import wraps
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import threading


# Never hold a lock during network I/O. A request started before a clear can
# still display its response, but cannot put the removed file back on disk.
_lock = threading.Lock()
_generation = {}
_request_generation = ContextVar('image_generation', default=None)


def image_request(func):
    @wraps(func)
    def guarded(*args, **kwargs):
        token = _request_generation.set(_generation)
        try:
            return func(*args, **kwargs)
        finally:
            _request_generation.reset(token)
    return guarded


def _is_link(info):
    # Also exclude Windows junctions on Python versions without is_junction().
    return (stat.S_ISLNK(info.st_mode) or
            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _check_directory(root):
    # Retain the data/ check when an extra cache/ level is present.
    parents = (root.parent.parent, root.parent) if root.parent.name == 'cache' else (root.parent,)
    for path in (*parents, root):
        info = path.lstat()
        if _is_link(info) or not stat.S_ISDIR(info.st_mode):
            raise OSError('Unsafe cache directory')


def _write(path, data):
    _check_directory(path.parent)
    fd, name = tempfile.mkstemp(dir=path.parent, suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as tmp:
            tmp.write(data)
        os.replace(name, path)
    except OSError:
        Path(name).unlink(missing_ok=True)
        raise


def write_image(path, data):
    with _lock:
        started = _request_generation.get()
        if started is not None and started.get(path.parent, 0) != _generation.get(path.parent, 0):
            return False
        _write(path, data)
        return True


def mark_checked(path):
    """Refresh a validated image's age without overwriting it or undoing a clear."""
    with _lock:
        _check_directory(path.parent)
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and not _is_link(info):
            os.utime(path)


def initialize_desktop_profile(data):
    """New desktop users opt into bulk downloads. Preserve older profiles as-is."""
    if (data / 'user.db').exists():
        return
    try:
        with (data / 'cache_settings.json').open('x', encoding='utf-8') as settings:
            json.dump({'paused': True, 'hd': True}, settings)
    except FileExistsError:
        pass


def preferences(settings):
    defaults = dict(paused=False, hd=True)
    if not settings:
        return defaults
    try:
        value = json.loads(settings.read_bytes())
        if isinstance(value, dict):
            return dict(paused=value.get('paused') is not False, hd=value.get('hd', True) is True)
    except FileNotFoundError:
        return defaults
    except (OSError, ValueError):
        pass
    # Don't trigger a large download when the preference is unreadable.
    return dict(paused=True, hd=True)


def paused(settings):
    return preferences(settings)['paused']


def image_file(path, limit):
    """Check a regular file's type and size without following symlinks."""
    info = path.lstat()
    return stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit


def image_entries(root, suffixes=('.jpg',)):
    """Reuse directory metadata for regular image files at the top level only."""
    try:
        _check_directory(root)
        entries = os.scandir(root)
    except FileNotFoundError:
        return
    with entries:
        for entry in entries:
            if not entry.name.endswith(suffixes):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if stat.S_ISREG(info.st_mode) and not _is_link(info):
                yield entry.name, info


def images(root, suffixes=('.jpg',)):
    for name, info in image_entries(root, suffixes):
        yield root / name, info.st_size


def _remove(path, size, deleted, thumbnail_item):
    try:
        path.unlink()
    except FileNotFoundError:
        return True
    except OSError:
        deleted['failed'] += 1
        return False
    deleted['count'] += 1
    deleted['bytes'] += size
    if thumbnail_item is not None:
        source = path.with_suffix('.source')
        try:
            info = source.lstat()
            if stat.S_ISREG(info.st_mode) and not _is_link(info):
                source.unlink()
                thumbnail_item.pop('coverSource', None)
        except FileNotFoundError:
            pass
        except OSError:
            deleted['failed'] += 1
    return True


def image_key(path):
    """A reviewed replacement can coexist with the previous <id>.hero."""
    if path.suffix == '.hero':
        versioned = re.fullmatch(r'([0-9]+)\.[0-9a-f]{16}', path.stem)
        if versioned:
            return versioned[1]
    return path.stem


def _scan(worker, files, clear=None):
    usage = {}
    available = set()
    deleted = dict(count=0, bytes=0, failed=0)
    for group, items in files.items():
        usage[group] = totals = dict(count=0, bytes=0)
        for path, size in items:
            key = image_key(path)
            if key not in worker.catalog or (group != 'thumbs' and path.suffix != '.scene' and not key.isdecimal()):
                continue
            if clear in (group, 'all'):
                item = worker.catalog[key] if group == 'thumbs' else None
                if _remove(path, size, deleted, item):
                    continue
            totals['count'] += 1
            totals['bytes'] += size
            if size and group != 'originals':
                available.add(key)
    result = dict(worker.snapshot(available), usage=usage)
    if clear:
        result['deleted'] = deleted
    return result


def manage(worker, command=None):
    """Read a disk inventory, or apply one validated command and report it."""
    import bangumi
    import posters
    global _generation
    folders = dict(thumbs=posters.THUMBS, covers=bangumi.COVERS, originals=posters.ORIGINALS)
    clear = None
    if command is not None:
        if (isinstance(command, dict) and set(command) == {'action','hd'}
                and command['action'] == 'quality' and type(command['hd']) is bool):
            # This also runs at page load. Avoid rescanning the cache or waking
            # an active worker when the effective setting has not changed.
            with _lock:
                enabled = command['hd']
                if worker.hd.enabled != enabled:
                    if worker.settings:
                        settings = dict(paused=worker.paused.is_set(), hd=enabled)
                        _write(worker.settings, json.dumps(settings).encode())
                    worker.hd.enabled = enabled
                    worker.hd.wake.set()
            return {'hd': enabled}
        if command in ({'action': 'pause'}, {'action': 'resume'}):
            pause = command['action'] == 'pause'
        elif (isinstance(command, dict) and set(command) == {'action', 'scope'}
              and command['action'] == 'clear' and command['scope'] in (*folders, 'all')):
            clear = command['scope']
            pause = True
        else:
            raise ValueError('Invalid cache command')
    with _lock:
        # Check all directories before changing settings or deleting any files.
        # Finish enumerating before removing files from those directories.
        # An official billboard and a Bangumi poster can both exist for one work.
        files = {group: list(images(root, ('.jpg', '.hero', '.scene') if group == 'originals' else ('.jpg',)))
                 for group, root in folders.items()}
        if command is not None:
            if worker.settings:
                _write(worker.settings, json.dumps(dict(paused=pause,hd=worker.hd.enabled)).encode())
            worker.set_paused(pause)
            if clear:
                # Replace the snapshot rather than changing in-flight requests'
                # view. Clearing one size leaves downloads of other sizes intact.
                _generation = {root: _generation.get(root, 0) + int(clear in (group, 'all'))
                               for group, root in folders.items()}
                if clear in ('originals', 'all'):
                    worker.hd.reset()
        return _scan(worker, files, clear)
