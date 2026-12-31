"""Offline checks for the source package and the local HTTP interface."""
from http.client import HTTPConnection
import gzip
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import app_info
import build_windows
import server


class ReleaseTest(unittest.TestCase):
    def test_detail_tags_endpoint_serves_the_bundled_index(self):
        http = self.enterContext(server.LocalServer(('127.0.0.1', 0), server.Handler))
        thread = threading.Thread(target=http.serve_forever, args=(.05,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        client = HTTPConnection('127.0.0.1', http.server_port, timeout=5)
        self.addCleanup(client.close)
        client.request('GET', '/api/detail-tags')
        response = client.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('Content-Encoding'), 'gzip')
        self.assertEqual(gzip.decompress(response.read()), (server.DATA/'detail_tags.json').read_bytes())

    def test_official_visual_index(self):
        visuals = server.hero_art.ART
        self.assertIn('hero_art.json', build_windows.DATA.split())
        self.assertEqual(len({entry['sha256'] for entry in visuals.values()}), len(visuals))
        for key, entry in visuals.items():
            with self.subTest(key=key):
                self.assertTrue(key.isdecimal() and key in server.CAT)
                self.assertRegex(entry['sha256'], r'^[0-9a-f]{64}$')
                for ref in ('url', 'page'):
                    url = urlsplit(entry[ref])
                    self.assertEqual(url.scheme, 'https')
                    self.assertIsNone(url.username)
                    self.assertTrue(url.hostname and '.' in url.hostname)
                    self.assertNotIn(url.hostname, ('lain.bgm.tv', 'api.bgm.tv'))
                self.assertGreaterEqual(entry['w'], 900)
                self.assertGreaterEqual(entry['h'], 720)
                self.assertIsInstance(entry.get('tile', False), bool)
                for field in ('page', 'url'):
                    self.assertFalse(server.scene_art.Visuals.still(entry[field]))
                for axis in ('x', 'y'):
                    self.assertIn(entry[axis], range(101))
                for axis in ('tileX', 'tileY'):
                    if axis in entry:
                        self.assertTrue(entry.get('tile'))
                        self.assertIn(entry[axis], range(101))
                if 'tileWidth' in entry:
                    self.assertTrue(entry.get('tile'))
                    self.assertIn(entry['tileWidth'], range(55, 101))
                left, top, w, h = entry.get('crop', [0, 0, 100, 100])
                self.assertTrue(0 <= left < left+w <= 100)
                self.assertTrue(0 <= top < top+h <= 100)
                self.assertGreater(entry.get('frame', 134), 0)

    def test_desktop_brand_matches_web(self):
        root = server.ROOT
        name = app_info.APP_NAME
        self.assertEqual(name, '放課後')
        self.assertIn('APP_NAME as TITLE', (root / 'desktop.py').read_text('utf-8'))
        self.assertIn('APP_NAME', (root / 'windows_tray.py').read_text('utf-8'))
        self.assertIn(f"'ProductName','{name}'", (root / 'windows/version.txt').read_text('utf-8'))
        self.assertIn(f'aria-label="{name} 首页"', (root / 'public/index.html').read_text('utf-8'))
        self.assertIn(f'aria-label="{name}"', (root / 'public/logo.svg').read_text('utf-8'))
        icon = build_windows.ICON.read_bytes()
        self.assertEqual(icon[:4], b'\x00\x00\x01\x00')
        count = int.from_bytes(icon[4:6], 'little')
        sizes = {icon[6 + 16*i] or 256 for i in range(count)}
        self.assertTrue({16, 32, 48, 256} <= sizes)

    def test_release_names_and_version(self):
        root = server.ROOT
        name, version = app_info.APP_NAME, app_info.VERSION
        package = f'{name}-{version}-win-x64'
        self.assertEqual(build_windows.NAME, package)
        self.assertEqual(build_windows.ICON.name, f'{name}.ico')
        launcher = f'启动{name}.cmd'
        self.assertTrue((root / launcher).is_file())
        for doc in ('README.md', 'BUILD.md', 'AGENTS.md'):
            with self.subTest(doc=doc):
                self.assertIn(launcher, (root / doc).read_text('utf-8'))
        metadata = (root / 'windows/version.txt').read_text('utf-8')
        self.assertIn(f"'OriginalFilename','{package}.exe'", metadata)
        self.assertIn(f"'ProductVersion','{version}'", metadata)
        self.assertIn(f"filevers=({version.replace('.', ',')},0)", metadata)
        self.assertTrue((root / 'windows/使用说明.txt').read_text('utf-8').startswith(f'{name} {version}'))
        workflow = (root.parent / '.github/workflows/windows.yml').read_text('utf-8')
        self.assertIn(f'--title "{name} $GITHUB_REF_NAME"', workflow)
        for ext in ('exe', 'zip'):
            self.assertIn(f'src/dist/{name}-*-win-x64.{ext}', workflow)

    def test_optional_local_banners(self):
        sample = {'400602': {'id': '400602', 'pic': ''}}
        def has_banner():
            return json.loads(gzip.decompress(server.catalog_response()))[0].get('banner', False)

        with tempfile.TemporaryDirectory() as folder, patch.multiple(
                server, ART=Path(folder), CAT=sample, NEXT_CHECK=float('inf')):
            self.assertFalse(has_banner())
            image = server.ART / '400602.jpg'
            image.write_bytes(b'')
            self.assertFalse(has_banner())
            image.write_bytes(b'local art')
            self.assertTrue(has_banner())
            with patch.dict(server.OLD_BANNERS, {'400602': server.sha256(b'local art').hexdigest()}):
                self.assertFalse(has_banner())
                self.assertEqual(image.read_bytes(), b'local art')
                image.write_bytes(b'replacement poster')
                self.assertTrue(has_banner())
            self.assertNotIn('banner', sample['400602'])
            with image.open('wb') as f:
                f.truncate(10_000_001)
            self.assertFalse(has_banner())

    def test_calendar_cache_is_separate(self):
        self.assertNotEqual(server.CALENDAR, server.DATA / 'calendar.json')
        snapshot = (server.DATA / 'calendar.json').read_bytes()
        with tempfile.TemporaryDirectory() as folder:
            cache = Path(folder) / 'calendar_cache.json'
            with patch.multiple(server, NEXT_CHECK=0, CALENDAR=cache, HISTORY=Path(folder)/'history.json',
                                CAT={}), patch.object(server.bangumi, 'read_url', return_value=snapshot):
                server.refresh_calendar()
                self.assertEqual(cache.read_bytes(), snapshot)
                self.assertTrue(server.CAT)

    def test_calendar_endpoint_waits_for_the_background_refresh_and_does_not_fetch_twice(self):
        fresh=(server.DATA/'calendar.json').read_bytes()
        started,finish=threading.Event(),threading.Event()
        def fetch(*args,**kwargs):
            started.set()
            if not finish.wait(5):raise TimeoutError
            return fresh
        with tempfile.TemporaryDirectory() as folder, patch.multiple(
                server,CALENDAR=Path(folder)/'today',HISTORY=Path(folder)/'archive',NEXT_CHECK=0,CAT={}), \
                patch.object(server.bangumi,'read_api',side_effect=fetch) as network:
            initial=json.loads(gzip.decompress(server.catalog_response()))
            self.assertEqual(initial,[])
            self.assertTrue(started.wait(3))
            finish.set()
            for _ in range(2):
                response=json.loads(gzip.decompress(server.calendar_response()))
                self.assertEqual({a['day'] for a in response['items']},set(range(1,8)))
                self.assertGreater(response['retryAfter'],86000)
            network.assert_called_once()

    def test_download_requires_local_page_and_valid_client(self):
        import desktop
        http = self.enterContext(server.LocalServer(('127.0.0.1', 0), server.Handler))
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        origin = f'http://127.0.0.1:{http.server_port}'
        magnet = 'magnet:?xt=urn:btih:' + 'b' * 40 + '&dn=A+%26+B'
        valid = dict(client='qbittorrent', magnet=magnet)

        def request(body=valid, **headers):
            client = HTTPConnection('127.0.0.1', http.server_port, timeout=5)
            headers.setdefault('Content-Type', 'application/json')
            try:
                client.request('POST' if body else 'GET', '/api/download', json.dumps(body) if body else None, headers)
                response = client.getresponse()
                return response.status, json.loads(response.read())
            finally:
                client.close()

        with patch.object(desktop, 'find_download_client', return_value=Path('qbittorrent.exe')) as find, \
                patch.object(desktop.subprocess, 'Popen') as launch:
            self.assertEqual(request(None)[0], 404)
            self.assertEqual(request()[0], 403)
            for headers in ({'Origin':'https://example.org'}, {'Host':'example.org'},
                            {'Sec-Fetch-Site':'cross-site'}, {'Content-Type':'text/plain'}):
                self.assertEqual(request(**{'Origin':origin, **headers})[0], 403)
            for item in (dict(valid, path='some.exe'), dict(valid, magnet='file:///test'),
                         dict(valid, magnet=magnet+'&dn='+'x'*33000), dict(valid, client=None), [valid]):
                self.assertEqual(request(item, Origin=origin)[0], 400)
            find.assert_not_called()
            launch.assert_not_called()
            self.assertEqual(request(Origin=origin), (200, {'opened':True}))
            find.assert_called_once_with('qbittorrent')
            launch.assert_called_once()
            launch.side_effect = OSError('private path')
            self.assertEqual(request(Origin=origin), (500, {}))
            find.return_value = None
            self.assertEqual(request(dict(valid, client='thunder'), Origin=origin), (404, {'missing':True}))
            self.assertEqual(launch.call_count, 2)

    def test_local_library(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server, 'DB', Path(folder)/'test.db'), \
                server.LocalServer(('127.0.0.1', 0), server.Handler) as http:
            thread = threading.Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                def request(path, body=None, *, mime=None, **headers):
                    client = HTTPConnection('127.0.0.1', http.server_port, timeout=5)
                    try:
                        if body is None:
                            client.request('GET', path, headers=headers)
                        else:
                            headers['Content-Type'] = 'application/json'
                            client.request('POST', path, json.dumps(body), headers)
                        response = client.getresponse()
                        if mime:
                            self.assertEqual(response.getheader('Content-Type'), mime, path)
                        return response.status, response.read()
                    finally:
                        client.close()

                self.assertIn('<title>放課後'.encode(), request('/')[1])
                with patch.multiple(server, DESKTOP=True, PROFILE_LABEL='本地版/桌面资料/AniTrace'):
                    self.assertIn('data-desktop="本地版/桌面资料/AniTrace"'.encode(), request('/')[1])
                self.assertNotIn(b'data-desktop=', request('/')[1])
                self.assertEqual(request('/api/ping'), (200, b'{"app":"anitrace"}'))
                with patch.object(server,'NEXT_CHECK',float('inf')):
                    status,body=request('/api/calendar')
                    self.assertEqual(status,200)
                    self.assertEqual({a['day'] for a in json.loads(gzip.decompress(body))['items']},set(range(1,8)))
                    self.assertEqual(request('/api/calendar',Host='elsewhere.test')[0],403)
                types = {'.html':'text/html', '.css':'text/css', '.js':'application/javascript',
                         '.svg':'image/svg+xml', '':'text/plain'}
                for asset in build_windows.PUBLIC.split():
                    file = server.PUBLIC / asset
                    self.assertEqual(request('/' + asset, mime=types[file.suffix]), (200, file.read_bytes()))
                self.assertEqual(request('/browse?year=2025&tag=test'), request('/'))
                self.assertEqual(request('/movies'), request('/'))
                self.assertEqual(request('/api/library'), (200, b'{}'))
                self.assertEqual(request('/api/library', Host='example.org')[0], 403)
                self.assertEqual(request('/data/user.db')[0], 404)
                with patch.object(server, 'ART', Path(folder)):
                    for name in ['400602.jpg','unknown.jpg','123456789012.jpg']:
                        (server.ART / name).write_bytes(b'local art')
                    self.assertEqual(request('/art/400602.jpg'), (200, b'local art'))
                    for path in ('unknown.jpg','123456789012.jpg','../400602.jpg','%2e%2e/400602.jpg','test.db'):
                        self.assertEqual(request('/art/' + path)[0], 404)
                self.assertEqual(request('/api/releases/invalid?id=400602')[0],404)
                self.assertEqual(request('/api/releases/dmhy?id=400602&q='+'a'*101)[0],400)
                with patch.object(server.releases,'search',return_value=[]) as search:
                    self.assertEqual(request('/api/releases/dmhy?id=400602&q=Test+A%26B&refresh=1'),(200,b'[]'))
                    search.assert_called_once_with('dmhy',server.CAT['400602'],'Test A&B',refresh=True)
                failure=server.releases.SourceError(TimeoutError(),ValueError())
                with patch.object(server.releases,'search',side_effect=failure):
                    status,payload=request('/api/releases/dmhy?id=400602')
                    self.assertEqual(status,502)
                    self.assertEqual(json.loads(payload),{'direct':'timeout','mirror':'format'})
                entry = {'400602': {'status': 'watch', 'progress': 3}}
                self.assertEqual(request('/api/library', entry, Origin='https://example.org')[0], 403)
                self.assertEqual(request('/api/library'), (200, b'{}'))
                self.assertEqual(request('/api/library', entry)[0], 200)
                self.assertEqual(json.loads(request('/api/library')[1])['400602']['progress'], 3)
                updates={'changes':{'400602':None},'expected':{'400602':None}}
                status,body=request('/api/library',updates)
                self.assertEqual(status,409)
                self.assertEqual(json.loads(body)['400602']['progress'],3)
                self.assertEqual(request('/api/library',{'changes':entry})[0],400)
                self.assertEqual(request('/api/library/import',entry,Origin='https://example.org')[0],403)
                backup={'400602':None,'420628':dict(status='wish')}
                status,body=request('/api/library/import',backup)
                self.assertEqual(status,200)
                self.assertEqual(json.loads(body)['imported'],['420628'])
                self.assertEqual(json.loads(body)['records']['400602']['progress'],3)
                with patch.object(server,'DB',Path(folder)):
                    self.assertEqual(request('/api/library')[0],500)
                    self.assertEqual(request('/api/library',entry)[0],500)
                item = dict(server.CAT['400602'])
                with patch.dict(server.CAT,{'400602':item}):
                    item.pop('day',None)
                    old = item['title']
                    with patch.object(server.bangumi,'meta',return_value=dict(id='400602',cn='更新译名')):
                        meta = json.loads(request('/api/bgm/400602')[1])
                    self.assertEqual(meta['title'],'更新译名')
                    self.assertIn(old,meta['aliases'])
                    with patch.object(server.series,'get',return_value=dict(id='400602',cn='详情译名')):
                        detail = json.loads(request('/api/series/400602/subject')[1])
                    self.assertEqual(detail['title'],'详情译名')
                    self.assertIn('更新译名',detail['aliases'])
                    self.assertEqual(json.loads(request('/api/library')[1])['400602']['progress'],3)
            finally:
                http.shutdown()
                thread.join()
