"""Offline cache checks. All writable paths belong to a temporary profile."""
from http.client import HTTPConnection
import json
from pathlib import Path
import stat
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from app_paths import cache_dir, desktop_profile
import bangumi
import cache_management
import posters
import preload
import server


class CacheLayoutTest(unittest.TestCase):
    def test_trial_profile_is_local_and_does_not_capture_self_tests_or_releases(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            dev = root / '本地版/项目开发'
            trial = dev / '试用包/放課後-本地试用.exe'
            trial.parent.mkdir(parents=True)
            appdata = root / 'AppData'
            normal = (appdata / 'AniTrace', '%LOCALAPPDATA%/AniTrace')
            self.assertEqual(desktop_profile(trial, appdata), normal)
            (dev / '放課後开发.code-workspace').touch()
            home, label = desktop_profile(trial, appdata)
            self.assertEqual(home, root / '本地版/桌面资料/AniTrace')
            self.assertEqual(label, '本地版/桌面资料/AniTrace')
            self.assertEqual(cache_dir('thumbs', home=home), home / 'data/cache/thumbs')
            isolated = root / 'temporary'
            self.assertEqual(desktop_profile(trial, isolated, self_test=True)[0], isolated / 'AniTrace')
            self.assertEqual(desktop_profile(trial.with_name('放課後-1.1.0-win-x64.exe'), appdata), normal)
            self.assertFalse(appdata.exists())

    def test_desktop_first_run_is_on_demand_and_respects_opt_in(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            settings = data / 'cache_settings.json'
            cache_management.initialize_desktop_profile(data)
            worker = preload.Preloader({}, lambda: None, settings=settings)
            self.assertTrue(worker.paused.is_set())
            self.assertTrue(worker.hd.suspended())
            self.assertTrue(worker.hd.enabled)
            for hd in (False, True):
                cache_management.manage(worker, {'action': 'quality', 'hd': hd})
                self.assertTrue(cache_management.paused(settings))
            # A second start must not overwrite an explicit choice, even before
            # the first SQLite connection has created a library.
            settings.write_text('{"paused":false,"hd":false}', encoding='utf8')
            cache_management.initialize_desktop_profile(data)
            self.assertEqual(cache_management.preferences(settings), dict(paused=False, hd=False))

    def test_upgrades_and_source_profiles_keep_their_existing_defaults(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            settings = data / 'cache_settings.json'
            self.assertFalse(cache_management.paused(settings))
            (data / 'user.db').write_bytes(b'keep')
            cache_management.initialize_desktop_profile(data)
            self.assertFalse(settings.exists())
            self.assertEqual((data / 'user.db').read_bytes(), b'keep')

    def test_new_profile_keeps_runtime_caches_together(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            for name in ('thumbs', 'covers', 'originals', 'bgm', 'series'):
                path = cache_dir(name, home=home)
                self.assertEqual(path, home / 'data' / 'cache' / name)
                self.assertTrue(path.is_dir())
            self.assertFalse((home / 'public').exists())

    def test_legacy_paths_and_new_paths_can_coexist(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            legacy = home / 'public' / 'bgm'
            legacy.mkdir(parents=True)
            (legacy / '123.jpg').write_bytes(b'old')
            self.assertEqual(cache_dir('covers', home=home), legacy)
            self.assertEqual(cache_dir('bgm', home=home), home / 'data/cache/bgm')
            for name in ('thumbs', 'originals', 'series'):
                old = home / 'data' / name
                old.mkdir()
                self.assertEqual(cache_dir(name, home=home), old)
                self.assertFalse((home / 'data' / 'cache' / name).exists())
            current = home / 'data/cache/covers'
            current.mkdir()
            (current / '123.jpg').write_bytes(b'new')
            self.assertEqual(cache_dir('covers', home=home), current)
            self.assertEqual((current / '123.jpg').read_bytes(), b'new')
            self.assertEqual((legacy / '123.jpg').read_bytes(), b'old')

    def test_new_layout_rejects_junctions_at_each_level(self):
        with tempfile.TemporaryDirectory() as folder:
            path = cache_dir('thumbs', home=Path(folder))
            lstat = Path.lstat
            for linked in (path, path.parent, path.parent.parent):
                def junction(candidate):
                    if candidate == linked:
                        return SimpleNamespace(st_mode=stat.S_IFDIR,
                                               st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
                    return lstat(candidate)
                with self.subTest(linked=linked), patch.object(Path, 'lstat', junction):
                    with self.assertRaises(OSError):
                        cache_management.write_image(path / '123.jpg', b'blocked')
            self.assertFalse((path / '123.jpg').exists())


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(posters, THUMBS=self.root/'thumbs',
                                         ORIGINALS=self.root/'originals', retry_after={}, cooldown=0))
        self.enterContext(patch.object(bangumi, 'COVERS', self.root/'covers'))
        for folder in (posters.THUMBS, bangumi.COVERS, posters.ORIGINALS):
            folder.mkdir()
        self.catalog = {'123': dict(server.CAT['393010'], id='123', year=preload.date.today().year,
                                    pic=posters.RESIZED+'aa/bb/123_a.jpg')}
        self.settings = self.root/'cache_settings.json'
        self.worker = preload.Preloader(self.catalog, lambda: None, settings=self.settings)
        self.enterContext(patch.multiple(server, auto_covers=self.worker, CAT=self.catalog,
                                         USER_DATA=self.root, DB=self.root/'user.db'))

    def test_clear_by_size_and_preserve_other_files(self):
        thumb = posters.THUMBS/'123.jpg'
        thumb.write_bytes(b'xyz')
        source = thumb.with_suffix('.source')
        source.write_bytes(b'provider')
        self.catalog['123']['coverSource'] = 'provider'
        cover = bangumi.COVERS/'123.jpg'
        cover.write_bytes(b'cover')
        original = posters.ORIGINALS/'123.jpg'
        original.write_bytes(b'original')
        protected = [server.DB, self.root/'backup.json', self.root/'123.jpg',
                     posters.THUMBS/'unknown.jpg', posters.THUMBS/'123.json',
                     bangumi.COVERS/'123.png', posters.ORIGINALS/'123.tmp']
        for file in protected:
            file.write_bytes(b'keep')
        result = cache_management.manage(self.worker)
        self.assertEqual(result['usage'], {'thumbs': {'count': 1, 'bytes': 3},
                                           'covers': {'count': 1, 'bytes': 5},
                                           'originals': {'count': 1, 'bytes': 8}})
        self.assertEqual(result['cached'], 1)
        self.assertFalse(self.settings.exists())
        for scope, file, size, cached in [('thumbs', thumb, 3, 1), ('covers', cover, 5, 0),
                                          ('all', original, 8, 0)]:
            result = cache_management.manage(self.worker, dict(action='clear', scope=scope))
            self.assertEqual(result['deleted'], dict(count=1, bytes=size, failed=0))
            self.assertEqual(result['cached'], cached)
            self.assertTrue(result['paused'])
            self.assertFalse(file.exists())
            self.assertFalse(source.exists())
            self.assertNotIn('coverSource', self.catalog['123'])
        for file in protected:
            self.assertEqual(file.read_bytes(), b'keep')

    def test_errors_are_reported(self):
        image = posters.THUMBS/'123.jpg'
        image.write_bytes(b'ab')
        clear = dict(action='clear', scope='all')
        with patch.object(self.worker, 'settings', self.root/'missing'/'settings.json'):
            with self.assertRaises(OSError):
                cache_management.manage(self.worker, clear)
        self.assertFalse(self.worker.paused.is_set())
        unlink = Path.unlink
        def deny_one(path, **kwargs):
            if path == image:
                raise PermissionError
            return unlink(path, **kwargs)
        with patch.object(Path, 'unlink', deny_one):
            result = cache_management.manage(self.worker, clear)
        self.assertEqual(result['deleted'], dict(count=0, bytes=0, failed=1))
        self.assertEqual(result['usage']['thumbs'], dict(count=1, bytes=2))
        self.assertEqual(image.read_bytes(), b'ab')

    def test_no_cleanup_through_directory_links(self):
        thumb = posters.THUMBS/'123.jpg'
        thumb.write_bytes(b'keep')
        lstat = Path.lstat
        def junction(path):
            if path == posters.ORIGINALS:
                return SimpleNamespace(st_mode=stat.S_IFDIR,
                                       st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
            return lstat(path)
        with patch.object(Path, 'lstat', junction), self.assertRaises(OSError):
            cache_management.manage(self.worker, dict(action='clear', scope='all'))
        self.assertFalse(self.settings.exists())
        self.assertEqual(thumb.read_bytes(), b'keep')

    def test_clear_during_preload_disallows_late_write(self):
        started, finish = threading.Event(), threading.Event()
        def fetch(*args, **kwargs):
            started.set()
            finish.wait(5)
            return b'\xff\xd8image\xff\xd9'
        with patch.object(preload, 'fetch', side_effect=fetch):
            thread = threading.Thread(target=self.worker.batch)
            thread.start()
            try:
                self.assertTrue(started.wait(3))
                cache_management.manage(self.worker, dict(action='clear', scope='all'))
            finally:
                finish.set()
                thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertFalse((posters.THUMBS/'123.jpg').exists())
            # Explicit viewing can still populate the cache while preloading is paused.
            self.assertTrue(preload.download(self.catalog['123']))
            self.assertEqual((posters.THUMBS/'123.jpg').read_bytes(), fetch())

    def test_pause_survives_restart_and_resume_wakes_worker(self):
        cache_management.manage(self.worker, {'action': 'pause'})
        refreshed = threading.Event()
        worker = preload.Preloader({}, refreshed.set, settings=self.settings)
        self.assertEqual(worker.snapshot()['phase'], 'paused')
        thread = worker.start()
        try:
            self.assertFalse(refreshed.wait(.1))
            result = cache_management.manage(worker, {'action': 'resume'})
            self.assertFalse(result['paused'])
            self.assertTrue(refreshed.wait(3))
            self.assertFalse(cache_management.paused(self.settings))
        finally:
            worker.stop.set()
            thread.join(3)
        self.assertFalse(thread.is_alive())

    def test_http_commands(self):
        image = posters.ORIGINALS/'123.jpg'
        image.write_bytes(b'original')
        http = self.enterContext(server.LocalServer(('127.0.0.1', 0), server.Handler))
        thread = threading.Thread(target=http.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)

        def request(body=None, query='', **headers):
            client = HTTPConnection('127.0.0.1', http.server_port, timeout=5)
            try:
                if body is None:
                    client.request('GET', '/api/cache'+query)
                else:
                    headers.setdefault('Content-Type', 'application/json')
                    payload = body if isinstance(body, bytes) else json.dumps(body)
                    client.request('POST', '/api/cache', payload, headers)
                response = client.getresponse()
                return response.status, json.load(response)
            finally:
                client.close()

        self.assertNotIn('usage', request()[1])
        self.assertEqual(request(query='?usage=1')[1]['usage']['originals']['bytes'], 8)
        clear = dict(action='clear', scope='originals')
        # These headers must be rejected before reading the request body.
        for headers in [{'Origin': 'https://example.org'}, {'Host': 'example.org'},
                        {'Content-Type': 'text/plain'}]:
            self.assertEqual(request(b'', **headers)[0], 403)
        self.assertEqual(request(b'', **{'Content-Length': '1025'})[0], 400)
        for invalid in [[], {}, dict(action='clear'), dict(clear, scope='../'),
                        dict(clear, scope=['all']), dict(clear, path='file')]:
            self.assertEqual(request(invalid)[0], 400)
        self.assertTrue(image.exists())
        self.assertFalse(self.settings.exists())
        self.assertEqual(request(clear)[1]['deleted'], dict(count=1, bytes=8, failed=0))
        self.assertEqual(request()[1]['phase'], 'paused')
        self.assertFalse(image.exists())
        self.assertFalse(request({'action': 'resume'})[1]['paused'])
