"""Reviewed visuals for the home carousel and shelves, indexed by Bangumi subject.

The checked-in index contains sources and framing only. Never let a web
request specify a remote URL or share the poster cache entry with key art.
"""
from hashlib import sha256
from http.client import HTTPException, IncompleteRead
import json
import logging
import re
import stat
import threading
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

import cache_management
import posters
import scene_art
from app_info import USER_AGENT


INDEX = posters.DATA / 'hero_art.json'
INDEX_LIMIT = 8_000_000
ART = {}
_index_lock = threading.Lock()
_stamp = None
LIMIT = 24_000_000
slots = threading.BoundedSemaphore(2)
locks = [threading.Lock() for _ in range(67)]
retry_after = {}


def validate_index(entries, catalog):
    """Check the complete local snapshot before making any changes visible."""
    if not isinstance(entries, dict) or not entries:
        raise ValueError('Empty artwork index')
    digests = set()
    for key, entry in entries.items():
        if not key.isdecimal() or (catalog is not None and key not in catalog) or not isinstance(entry, dict):
            raise ValueError('Invalid artwork ID')
        digest = entry['sha256']
        if not re.fullmatch('[0-9a-f]{64}', digest) or digest in digests:
            raise ValueError('Invalid or duplicate artwork digest')
        digests.add(digest)
        for field in ('url', 'page'):
            if not isinstance(entry[field], str) or scene_art.origin(entry[field]) in ('lain.bgm.tv', 'api.bgm.tv'):
                raise ValueError('Invalid artwork source')
            if entry.get('tile') and scene_art.Visuals.still(entry[field]):
                raise ValueError('A still is not a reviewed poster')
        crop = entry.get('crop', [0, 0, 100, 100])
        if (not isinstance(crop, list) or len(crop) != 4
                or any(type(n) is not int for n in (*crop, entry['x'], entry['y'], entry['w'],
                                                    entry['h'], entry.get('frame', 134)))
                or entry['w'] < 900 or entry['h'] < 720 or entry.get('frame', 134) <= 0
                or not 0 <= entry['x'] <= 100 or not 0 <= entry['y'] <= 100
                or type(entry.get('shelfOnly', False)) is not bool
                or type(entry.get('tile', False)) is not bool):
            raise ValueError('Invalid artwork dimensions')
        x, y, w, h = crop
        if not (0 <= x < x+w <= 100 and 0 <= y < y+h <= 100):
            raise ValueError('Invalid artwork crop')


def refresh_index(catalog):
    """Read only the bundled index. A failed or partial edit keeps the last good version."""
    global ART, _stamp
    with _index_lock:
        try:
            meta = INDEX.lstat()
            token = (meta.st_ino, meta.st_size, meta.st_mtime_ns)
            if token == _stamp or not stat.S_ISREG(meta.st_mode) or meta.st_size > INDEX_LIMIT:
                return set()
            with INDEX.open('rb') as src:
                raw = src.read(INDEX_LIMIT + 1)
            after = INDEX.lstat()
            if len(raw) != meta.st_size or token != (after.st_ino, after.st_size, after.st_mtime_ns):
                return set()
            entries = json.loads(raw)
            validate_index(entries, catalog)
        except OSError:
            return set()
        except (KeyError, TypeError, ValueError, RecursionError) as exc:
            _stamp = token
            logging.warning('Keeping previous artwork index: %s', exc)
            return set()
        changed = {key for key in ART.keys() | entries.keys() if ART.get(key) != entries.get(key)}
        for key in changed:
            retry_after.pop(key, None)
        ART, _stamp = entries, token
        return changed


refresh_index(None)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        # Only the final, reviewed HTTPS URL in the bundled index is permitted.
        return None


def download(url):
    target = urlsplit(url)
    if (target.scheme != 'https' or not target.hostname or target.username is not None
            or target.port not in (None, 443)):
        raise ValueError('Unexpected key art source')
    request = Request(url, headers={'User-Agent': f'{USER_AGENT} (official artwork)'})
    opener = build_opener(NoRedirect)
    # A bounded HTTPResponse.read() can return a truncated body without
    # raising. Retry a broken transfer once, never a rejected or changed image.
    for attempt in range(2):
        try:
            with opener.open(request, timeout=10) as response:
                length = response.length
                if length is not None and length > LIMIT:
                    raise ValueError('Key art is too large')
                data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError('Key art is too large')
                if length is not None and len(data) < length:
                    raise IncompleteRead(data, length - len(data))
                return data
        except IncompleteRead:
            if attempt:
                raise


def matches(data, entry):
    # A site reusing the same filename for its next season, a thumbnail,
    # or a partial response must never silently replace a reviewed visual.
    return (0 < len(data) <= LIMIT and posters.valid_image(data)
            and sha256(data).hexdigest() == entry['sha256'])


def get(key, *, cached=False, version=''):
    if not key.isdecimal():
        return
    path = posters.ORIGINALS / (key + '.hero')
    with locks[int(key) % len(locks)]:
        info = ART.get(key)
        if not info or (version and version != info['sha256'][:16]):
            return
        try:
            if not path.is_symlink() and path.is_file() and path.stat().st_size <= LIMIT:
                data = path.read_bytes()
                if matches(data, info) and ART.get(key) == info:
                    return data
        except OSError:
            pass
        if cached or retry_after.get(key, 0) > time.monotonic():
            return
        try:
            with slots:
                data = download(info['url'])
            if matches(data, info):
                # An old in-flight response must not overwrite a replacement.
                with _index_lock:
                    if ART.get(key) != info:
                        return
                    try:
                        cache_management.write_image(path, data)
                    except OSError:
                        pass  # A full disk need not prevent display.
                    return data
        except (HTTPException, OSError, ValueError):
            pass
        with _index_lock:
            if ART.get(key) == info:
                retry_after[key] = time.monotonic() + 90
