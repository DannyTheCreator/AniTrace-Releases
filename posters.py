"""Bangumi cover index, local card cache and optional prewarming."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import date
from http.client import HTTPException
import json
import math
import re
import threading
import time
from urllib.error import HTTPError

import bangumi
import cache_management
from app_paths import cache_dir

DATA = bangumi.ROOT / 'data'
INDEX = DATA / 'posters.json'
THUMBS = cache_dir('thumbs')
ORIGINALS = cache_dir('originals')
ORIGINAL_LIMIT = 12_000_000
ORIGINAL = 'https://lain.bgm.tv/pic/cover/l/'
RESIZED = 'https://lain.bgm.tv/r/400/pic/cover/l/'
SMALL = 'https://lain.bgm.tv/pic/cover/c/'
SUFFIX = re.compile(r'[0-9a-f]{2}/[0-9a-f]{2}/\d+(?:_[a-zA-Z0-9]+)?\.jpg')
slots = threading.BoundedSemaphore(8)
original_slots = threading.BoundedSemaphore(3)
locks = [threading.Lock() for _ in range(127)]
original_locks = [threading.Lock() for _ in range(127)]
retry_after = {}
original_missing = set()
cooldown = 0

def build(raw):
    catalog = {x['id'] for x in json.loads((DATA / 'catalog.json').read_bytes())}
    paths = {}
    for a in json.loads(raw)['subjects']:
        key, url = str(a['id']), a.get('poster') or ''
        tail = url.removeprefix(ORIGINAL)
        if key in catalog and url.startswith(ORIGINAL) and SUFFIX.fullmatch(tail):
            paths[key] = tail
    if not paths:
        raise ValueError('Empty poster index')
    bangumi.write(INDEX, json.dumps(paths, separators=(',', ':')).encode())
    print('Indexed', len(paths), flush=True)

def apply(catalog):
    if not INDEX.exists():
        return
    for key, tail in json.loads(INDEX.read_bytes()).items():
        if key in catalog and not catalog[key].get('pic','').startswith('https://lain.bgm.tv/') and SUFFIX.fullmatch(tail):
            catalog[key]['pic'] = RESIZED + tail

def local(key):
    thumb = THUMBS / (key + '.jpg')
    return thumb if thumb.exists() else bangumi.COVERS / (key + '.jpg')

def rate_limit(err):
    global cooldown
    if err.code == 429:
        wait = err.headers.get('Retry-After','')
        cooldown = time.monotonic() + (int(wait) if wait.isdigit() else 120)

def original_url(key, url):
    """Only request unscaled artwork from the catalog's Bangumi cover paths."""
    if not key.isdigit():
        return
    for prefix in (RESIZED, ORIGINAL, SMALL):
        if url.startswith(prefix) and SUFFIX.fullmatch(url[len(prefix):]):
            return ORIGINAL + url[len(prefix):]
    if url == f'https://api.bgm.tv/v0/subjects/{key}/image?type=common':
        return url.replace('?type=common', '?type=large')

def valid_image(data):
    return ((data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'))
            or data.startswith(b'\x89PNG\r\n\x1a\n')
            or (data.startswith(b'RIFF') and data[8:12] == b'WEBP'))

def cached_original(key):
    if not key.isdigit():
        return
    path = ORIGINALS / (key + '.jpg')
    try:
        if not path.is_symlink() and path.is_file() and path.stat().st_size <= ORIGINAL_LIMIT:
            data = path.read_bytes()
            if valid_image(data):
                return data
    except FileNotFoundError:
        # A clear may have finished between the directory check and the read.
        pass

def cover(key, url, *, original=False, improve=None):
    """A changed original URL can be checked against the last good file before replacing it."""
    if not key.isdigit():
        return
    # A slow original must not hold up the corresponding preview.
    retry_key = ('original' if original else 'cover', key)
    pool = original_locks if original else locks
    with pool[int(key) % len(pool)]:
        path = (ORIGINALS if original else bangumi.COVERS) / (key + '.jpg')
        if original:
            previous = cached_original(key)
            if previous and improve is None:
                return previous
            url = original_url(key, url)
            if not url:
                return
        elif path.is_file():
            return path.read_bytes()
        if retry_after.get(retry_key, 0) > time.monotonic():
            return
        try:
            with (original_slots if original else nullcontext()), slots:
                if cooldown > time.monotonic():
                    return
                if original:
                    original_missing.discard(key)
                    data = bangumi.read_url(url, timeout=10, limit=ORIGINAL_LIMIT)
                    if not valid_image(data):
                        raise ValueError('Invalid cover image')
                    if previous and not improve(previous, data):
                        return previous
                    cache_management.write_image(path, data)
                else:
                    data = bangumi.image(key, url)
            if data:
                return data
        except HTTPError as err:
            if original and err.code in (404, 410):
                original_missing.add(key)
            rate_limit(err)
        except (HTTPException, OSError, ValueError):
            pass
        retry_after[retry_key] = time.monotonic() + 120

def thumbnail(key, url, timeout=4, reader=None):
    if not key.isdigit():
        return
    path = local(key)
    if path.is_file():
        return path.read_bytes()
    with locks[int(key) % len(locks)]:
        path = local(key)
        if path.exists():
            return path.read_bytes()
        tail = url.removeprefix(RESIZED).removeprefix(ORIGINAL)
        if not SUFFIX.fullmatch(tail) or max(retry_after.get(key, 0), cooldown) > time.monotonic():
            return
        try:
            with slots:
                if cooldown > time.monotonic():
                    return
                data = (reader or bangumi.read_url)(SMALL + tail, timeout=timeout, limit=600_000)
            if data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'):
                cache_management.write_image(THUMBS / (key + '.jpg'), data)
                return data
        except HTTPError as err:
            rate_limit(err)
        except (HTTPException, OSError, ValueError):
            pass
        retry_after[key] = time.monotonic() + 120

def priority(a):
    return (40*bool(a.get('yuc')) + 35*bool(a.get('mikan')) + 6*bool(a.get('mid'))
            + 4*a['score'] + 6*math.log1p(a.get('votes') or 0) + min(8,len(a['related']))
            + min(4,len(a['tags'])) + 3*(a['type']=='TV'))

def warm(first, count):
    from server import CAT
    apply(CAT)
    groups = {}
    for a in CAT.values():
        if a['year'] < date.today().year - 9 or not a['id'].isdigit() or not a['pic'].startswith(RESIZED):
            continue
        quarter = f"{a['year']}-{a['q']*3+1:02}"
        if quarter == first or a.get('mikan') or a.get('yuc') or (a.get('votes') or 0) >= 150 or a.get('mid'):
            groups.setdefault(quarter, []).append(a)
    jobs = []
    for season in sorted(groups, reverse=True):
        rows = sorted(groups[season], key=lambda a:(-priority(a),-int(a['date'].replace('-','')),a['id']))
        if season == first:
            jobs[:0] = rows
        else:
            jobs.extend(rows[:count])
    jobs = [a for a in jobs if not local(a['id']).exists()]
    print('Missing', len(jobs), flush=True)
    def one(a):
        result = thumbnail(a['id'],a['pic'],timeout=12)
        time.sleep(.25)
        return bool(result)
    hits = failures = 0
    with ThreadPoolExecutor(3) as pool:
        for i in range(0,len(jobs),3):
            if cooldown > time.monotonic() or failures >= 6:
                print('Pausing after rate limit or repeated failures', flush=True)
                break
            for ok in pool.map(one, jobs[i:i+3]):
                hits += ok
                failures = 0 if ok else failures + 1
            if i % 30 == 0:
                print('Cached',hits,'of',min(i+3,len(jobs)),flush=True)
    print('Added',hits,flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--index', action='store_true', help='Refresh the Bangumi image URL index from bgmd')
    parser.add_argument('--warm', type=int, help='Number of top covers per quarter to cache')
    parser.add_argument('--season', help='Cache all matched entries in YYYY-MM, e.g. 2025-07')
    args = parser.parse_args()
    if args.index:
        build(bangumi.read_url('https://unpkg.com/bgmd@0/dist/index.json', timeout=35, limit=16_000_000))
    if args.warm is not None or args.season:
        warm(args.season, max(0,args.warm or 0))
