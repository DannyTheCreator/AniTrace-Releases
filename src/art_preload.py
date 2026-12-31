"""Low-priority collection and rechecks for the entire local catalog."""
from collections import Counter, deque
from concurrent.futures import CancelledError, FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import date
from heapq import heapify, heappop, heappush
import json
import logging
from math import ceil
import shutil
import threading
import time

import cache_management
import hero_art
import posters
import scene_art


RESERVE = 2 * 1024**3
INTERVAL = 0.45
RETRY = 120
WORKERS = 8
RECHECK_EVERY = 8
INDEX_INTERVAL = 30
CHECKPOINT = '.art-preload.json'


def alternate(key, sources):
    """Larger renditions of reviewed cover paths for entries without a Bangumi ID."""
    if key.isdecimal():
        return ''
    url = sources.get(key, '')
    if url.startswith(posters.SMALL):
        return posters.ORIGINAL + url[len(posters.SMALL):]
    return url.replace('https://image.tmdb.org/t/p/w185/', 'https://image.tmdb.org/t/p/original/')


def sharp(data):
    if data:
        try:
            return scene_art.high_resolution(*scene_art.dimensions(data))
        except ValueError:
            pass
    return False


def upgrade(old, new):
    """Accept a changed source only if it is at least as useful as the old one."""
    try:
        size = scene_art.dimensions(new)
        if size[0] * size[1] > 40_000_000 or scene_art.sparse_layer(new):
            return False
    except ValueError:
        return False
    try:
        old_size = scene_art.dimensions(old)
        if scene_art.high_resolution(*old_size) and not scene_art.high_resolution(*size):
            return False
        return scene_art.quality(*size) >= scene_art.quality(*old_size)
    except ValueError:
        return True


def source(item):
    return posters.original_url(item['id'], item.get('pic', '')) or ''


def stamp(path, file_info=None):
    """Tie progress to the actual file and the reviewed artwork version."""
    key = cache_management.image_key(path)
    entry = hero_art.ART.get(key)
    if path.suffix == '.hero':
        if not entry or path.stem not in (key, hero_art.versioned_stem(key, entry)):
            return ''
    # Old checkpoints may count a background or a text layer as a finished
    # visual. Check the small source header before trusting that record.
    if path.suffix == '.scene' and not scene_art.catalog_entry(path, file_info):
        return ''
    stat = file_info if file_info is not None else path.stat()
    version = entry['sha256'][:16] if entry else ''
    return f'{path.suffix}:{stat.st_size}:{stat.st_mtime_ns}:{version}'


def cache_path(key, suffix):
    entry = hero_art.ART.get(key)
    if suffix == '.hero' and entry:
        scene = posters.ORIGINALS / (key + '.scene')
        if hero_art.matches_scene(entry, scene_art.catalog_entry(scene)):
            return scene
        return hero_art.local_path(key, entry)
    return posters.ORIGINALS / (key + suffix)


def current_file(key):
    for suffix in ('.hero', '.scene', '.jpg'):
        try:
            path = cache_path(key, suffix)
            if path.is_file() and not path.is_symlink():
                mark = stamp(path)
                if mark:
                    return mark
        except FileNotFoundError:
            continue  # A cache clear can race a scan.
    return ''


def record_stamp(key, mark):
    # An unavailable image also needs a version. A new source added while the
    # app was closed should override the saved wait for an older attempt.
    info = hero_art.ART.get(key)
    if not mark and info:
        return 'absent:' + info['sha256'][:16]
    return mark


def order(item, current):
    period = (item.get('year', 0), item.get('q', 0))
    return (period != current, item['id'] not in hero_art.ART,
            -period[0], -period[1], -int(item.get('votes') or 0), item['id'])


class ArtworkPreloader:
    """Staggered jobs with separate limits for posters, API calls and official sites."""
    def __init__(self, catalog, sources, paused, stop, enabled=True):
        self.catalog = catalog
        self.sources = sources
        self.paused = paused
        self.stop = stop
        self.enabled = enabled
        self.wake = threading.Event()
        self.lock = threading.Lock()
        self.flush_lock = threading.Lock()
        self.reviewed = threading.Lock()
        self.originals = threading.BoundedSemaphore(2)
        self.records = {}
        self.failures = {}
        self.loaded = False
        self.generation = 0
        self.index_check = 0
        self.recheck = set()
        self.status = dict(phase='checking')
        self.dirty = 0

    def refresh_index(self):
        self.index_check = time.monotonic() + INDEX_INTERVAL
        changed = hero_art.refresh_index(self.catalog)
        if changed:
            with self.lock:
                self.generation += 1
                self.recheck.update(changed)
                for key in changed:
                    self.failures.pop(key, None)
            self.wake.set()
        return changed

    def suspended(self):
        return self.stop.is_set() or self.paused.is_set() or not self.enabled

    def snapshot(self):
        with self.lock:
            counts = Counter(row[0] for row in self.records.values())
        state = dict(self.status, total=len(self.catalog), checked=sum(counts.values()),
                     cached=counts['hd'], missing=counts['missing'], retry=counts['retry'])
        if self.paused.is_set() or not self.enabled:
            state['phase'] = 'paused' if self.paused.is_set() else 'disabled'
            state.pop('next', None)
        return state

    def reset(self):
        # Called under the image cache lock. Never acquire that lock while holding self.lock.
        with self.lock:
            self.generation += 1
            self.records.clear()
            self.failures.clear()
            self.recheck.clear()
            self.loaded = True
            self.dirty = 0
            self.status = dict(phase='checking')
        state = posters.ORIGINALS / CHECKPOINT
        if state.is_file() and not state.is_symlink():
            state.unlink(missing_ok=True)

    def load(self):
        path = posters.ORIGINALS / CHECKPOINT
        try:
            if path.is_symlink() or path.stat().st_size > 8_000_000:
                return {}
            rows = json.loads(path.read_bytes())
            return {k:v for k,v in rows.items() if k in self.catalog and isinstance(v, list)
                    and len(v) in (3, 4) and v[0] in ('hd', 'missing', 'retry')
                    and type(v[1]) is int and all(isinstance(s, str) for s in v[2:])}
        except (AttributeError, OSError, ValueError, TypeError):
            return {}

    def flush(self):
        # The shutdown hook can overlap a periodic checkpoint.
        with self.flush_lock:
            self._flush()

    @cache_management.image_request
    def _flush(self):
        with self.lock:
            if not self.dirty:
                return
            records = self.records.copy()
            generation = self.generation
            pending = self.dirty
        data = json.dumps(records, separators=(',', ':')).encode()
        if cache_management.write_image(posters.ORIGINALS / CHECKPOINT, data):
            with self.lock:
                if generation == self.generation:
                    self.dirty = max(0, self.dirty-pending)

    def inventory(self):
        """Trust unchanged files. Reconcile new local files even after an interrupted run."""
        self.status = dict(phase='checking')
        with self.lock:
            generation = self.generation
            saved = self.records.copy() if self.loaded else None
            changed = self.recheck.copy()
        if saved is None:
            saved = self.load()
        now = time.time()
        files = {}
        for name, info in cache_management.image_entries(posters.ORIGINALS, ('.jpg', '.scene', '.hero')):
            path = posters.ORIGINALS / name
            key = cache_management.image_key(path)
            if key not in self.catalog:
                continue
            mark = stamp(path, info)
            if mark:
                local = files.setdefault(key, {})
                if path.suffix not in local or path.stem != key:
                    local[path.suffix] = mark
        rows = {}
        jobs = []
        for item in list(self.catalog.values()):
            key = item['id']
            local = files.get(key, {})
            mark = local.get('.hero') or local.get('.scene') or local.get('.jpg', '')
            if '.hero' in local and '.scene' in local:
                mark = current_file(key)
            row = None if key in changed else saved.get(key)
            if row and row[2] == record_stamp(key, mark) and (mark or row[0] != 'hd'):
                rows[key] = row
                # Old checkpoints rounded the weekly deadline down to a whole second.
                if mark.startswith('.scene:') and row[1] <= now < row[1]+1:
                    try:
                        expiry = (posters.ORIGINALS / (key + '.scene')).stat().st_mtime + scene_art.WEEK
                        if expiry > now:
                            rows[key] = [row[0], ceil(expiry), mark]
                    except FileNotFoundError:
                        rows.pop(key)
                if mark.startswith('.jpg:') and len(row) == 3:
                    rows[key] = [*row, source(item)]
            elif local:
                # A newly indexed, reviewed visual should be fetched even if
                # a previously collected ordinary poster is already sharp.
                try:
                    if key in hero_art.ART:
                        if ('.hero' in local or '.scene' in local) and hero_art.get(key, cached=True):
                            rows[key] = ['hd', ceil(now + scene_art.WEEK), mark]
                    elif '.scene' in local:
                        path = posters.ORIGINALS / (key + '.scene')
                        if scene_art.read(path):
                            rows[key] = ['hd', ceil(path.stat().st_mtime + scene_art.WEEK), mark]
                    elif sharp(posters.cached_original(key)):
                        rows[key] = ['hd', ceil(now + scene_art.WEEK), mark, source(item)]
                except OSError:
                    pass
            if key not in rows or rows[key][1] <= now:
                jobs.append(item)
        with self.lock:
            if generation != self.generation:
                return []
            # A foreground request may have filled a gap during this disk scan.
            if self.loaded:
                for key, row in self.records.items():
                    if row is not saved.get(key):
                        rows[key] = row
            if rows != saved:
                self.dirty += 1
            self.records = rows
            self.recheck.difference_update(changed)
            self.loaded = True
        # Use the same season across this scan even when it crosses midnight.
        today = date.today()
        current = (today.year, (today.month-1)//3)
        return sorted(jobs, key=lambda item: (item['id'] in rows, order(item, current)))

    def background_lookup(self, item):
        if not self.suspended() and posters.cooldown <= time.monotonic():
            return self.lookup(item, background=True)

    def collect(self, item, changed=False):
        key = item['id']
        entry = hero_art.ART.get(key)
        if entry:
            with self.reviewed, scene_art.background_host(entry['url']):
                if not self.suspended() and hero_art.get(key):
                    return 'hd'
        if self.suspended():
            return
        # Give an existing or indexed official visual the first opportunity to update.
        site = key in scene_art.SITES or (posters.ORIGINALS / (key + '.scene')).is_file()
        if site and self.background_lookup(item):
            return 'hd'
        if self.suspended():
            return
        original = None
        if key.isdecimal():
            # Keep one original-poster connection available for a live panel.
            with self.originals:
                if self.suspended():
                    return
                original = posters.cover(key, item.get('pic', ''), original=True,
                                         improve=upgrade if changed else None)
            if sharp(original):
                return 'hd'
        # An unscaled cover can still be tiny. Check the subject's current official site.
        if not site and self.background_lookup(item):
            return 'hd'
        if self.suspended():
            return
        if (key in scene_art.temporary or posters.cooldown > time.monotonic()
                or (key.isdecimal() and not original and key not in posters.original_missing)):
            return 'retry'
        return 'missing'

    def lookup(self, item, *, background=False):
        return scene_art.refresh(item, alternate=alternate(item['id'], self.sources),
                                 background=background, cancelled=self.suspended if background else None)

    def note_cached(self, key, suffix, data=None):
        """A foreground download can resolve a previous miss before the next full pass."""
        with self.lock:
            previous = self.records.get(key)
            if not previous or previous[0] == 'hd':
                return
        if suffix == '.jpg' and not sharp(data):
            return
        path = cache_path(key, suffix)
        try:
            mark = stamp(path)
            if not mark:
                return
            now = time.time()
            expiry = path.stat().st_mtime + scene_art.WEEK if suffix == '.scene' else now + scene_art.WEEK
        except OSError:
            return
        row = ['hd', ceil(expiry if expiry > now else now + RETRY), mark]
        if suffix == '.jpg':
            row.append(source(self.catalog[key]))
        with self.lock:
            if self.records.get(key) is not previous:
                return
            self.records[key] = row
            self.failures.pop(key, None)
            self.dirty += 1

    @cache_management.image_request
    def process(self, item):
        key = item['id']
        with self.lock:
            generation = self.generation
            previous = self.records.get(key, ())
            failures = self.failures.get(key, 1 if previous and previous[0] == 'retry' else 0)
        if self.suspended():
            return
        url = source(item)
        changed = len(previous) == 4 and previous[3] != url and bool(url)
        try:
            result = self.collect(item, changed)
            if not result:
                return
            mark = current_file(key)
            if result == 'hd' and not mark:
                result = 'retry'
        except CancelledError:
            # No checkpoint for a partially checked title. Resume at the last good file.
            return
        except Exception as exc:
            logging.debug('Artwork %s: %s', key, exc)
            result, mark = 'retry', ''
        # A temporary failure when refreshing an existing image still leaves
        # the old picture usable, but must not postpone its recheck by a week.
        pending_hero = hero_art.retry_after.get(key, 0) > time.monotonic()
        if pending_hero and result == 'missing':
            result = 'retry'
        transient = result == 'retry' or key in scene_art.temporary or pending_hero
        if transient:
            delay = min(RETRY * 2**failures, scene_art.RETRY)
            delay = max(delay, posters.cooldown - time.monotonic())
            # Don't keep probing an unconfirmed legacy site. A failed poster
            # download should still get its own earlier chance to recover.
            if key in scene_art.temporary and (mark or key in posters.original_missing):
                delay = max(delay, scene_art.retry_after.get(key, 0) - time.monotonic())
            if result == 'retry' and previous and previous[0] == 'hd' and previous[2] == mark:
                result = 'hd'
            due = ceil(time.time() + delay)
        elif mark.startswith('.scene:') and key not in hero_art.ART:
            try:
                checked = (posters.ORIGINALS / (key + '.scene')).stat().st_mtime
            except OSError:
                return
            now = time.time()
            expiry = checked + scene_art.WEEK
            due = ceil(expiry if expiry > now else now + scene_art.RETRY)
        else:
            due = ceil(time.time() + scene_art.WEEK)
        row = [result, due, record_stamp(key, mark)]
        if mark.startswith('.jpg:'):
            row.append(previous[3] if transient and changed else url)
        with self.lock:
            if generation != self.generation:
                return
            current = self.records.get(key)
            if result != 'hd' and current is not previous and current and current[0] == 'hd':
                return 'hd'
            if transient:
                self.failures[key] = min(8, failures+1)
            else:
                self.failures.pop(key, None)
            self.records[key] = row
            self.dirty += 1
        return result

    def batch(self):
        jobs = self.inventory()
        # A first pass can last hours. Interleave due retries without scanning
        # the whole disk again or blocking the first check of other titles.
        with self.lock:
            fresh = deque(a for a in jobs if a['id'] not in self.records)
            deadlines = [(row[1], key) for key, row in self.records.items()]
        heapify(deadlines)
        failures = sent = 0
        active = {}
        launch = 0
        with ThreadPoolExecutor(max_workers=WORKERS, thread_name_prefix='artwork') as pool:
            while True:
                if self.suspended() or self.wake.is_set():
                    break
                now = time.monotonic()
                if now >= self.index_check and self.refresh_index():
                    break
                if posters.cooldown > now or (failures >= 6 and not active):
                    return 'retry', max(RETRY, posters.cooldown - now)
                due = bool(deadlines) and deadlines[0][0] <= time.time()
                if not fresh and not due and not active:
                    break
                # Drain outstanding requests before assuming the network is down.
                # A slow successful transfer can outlive a burst of quick failures.
                ready = failures < 6 and (bool(fresh) or due) and len(active) < WORKERS
                if ready and now >= launch:
                    if shutil.disk_usage(posters.ORIGINALS).free < RESERVE:
                        return 'disk', 1800
                    if due and (not fresh or sent % RECHECK_EVERY == 0):
                        _, key = heappop(deadlines)
                        item = self.catalog[key]
                    else:
                        item = fresh.popleft()
                    self.status = dict(phase='running')
                    active[pool.submit(self.process, item)] = item['id']
                    sent += 1
                    launch = now + INTERVAL
                    continue
                if not active:
                    self.wake.wait(max(0, launch-now))
                    continue
                done, _ = wait(active, timeout=launch-now if ready else 1, return_when=FIRST_COMPLETED)
                for task in done:
                    key = active.pop(task)
                    result = task.result()
                    failures = failures + 1 if result == 'retry' else 0
                    with self.lock:
                        row = self.records.get(key)
                    if result and row:
                        heappush(deadlines, (row[1], key))
                if self.dirty >= 20:
                    self.flush()
        remaining = posters.cooldown - time.monotonic()
        if remaining > 0 or failures >= 6:
            return 'retry', max(RETRY, remaining)
        with self.lock:
            due = min((row[1] for row in self.records.values()), default=float('inf'))
        return 'idle', min(3600, max(30, due-time.time()))

    def run(self):
        # Let the initial browser report its quality and data-saving preference.
        self.wake.wait(2)
        while not self.stop.is_set():
            self.wake.clear()
            try:
                if self.paused.is_set() or not self.enabled:
                    if not self.loaded or self.recheck:
                        self.inventory()
                    phase, delay = 'paused', 3600
                else:
                    phase, delay = self.batch()
                self.flush()
            except Exception:
                logging.exception('Automatic artwork collection')
                phase, delay = 'retry', 300
            self.status = dict(phase=phase, next=int(time.time()+delay))
            deadline = time.monotonic()+delay
            while not self.stop.is_set() and time.monotonic() < deadline:
                if time.monotonic() >= self.index_check and self.refresh_index():
                    break
                if self.wake.wait(min(1, deadline-time.monotonic())):
                    break
