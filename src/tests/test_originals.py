"""Exercise the local image routes against temporary caches, without network I/O."""
import gzip
from hashlib import sha256
from http.client import HTTPConnection, IncompleteRead
from io import BytesIO
from queue import LifoQueue
from ssl import SSLEOFError, SSLCertVerificationError
from urllib.error import HTTPError, URLError
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import bangumi
import cache_management
import hero_art
import posters
import preload
import server


class OriginalsTest(unittest.TestCase):
    tail = 'ab/cd/123_a.jpg'
    jpeg = b'\xff\xd8original\xff\xd9'

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(posters, THUMBS=root/'thumbs', ORIGINALS=root/'originals',
                                         retry_after={}, cooldown=0))
        self.enterContext(patch.object(bangumi, 'COVERS', root/'covers'))
        for folder in (posters.THUMBS, bangumi.COVERS, posters.ORIGINALS):
            folder.mkdir()
        self.original = posters.ORIGINALS/'123.jpg'
        self.cover = bangumi.COVERS/'123.jpg'
        self.thumb = posters.THUMBS/'123.jpg'
        self.item = dict(id='123', year=preload.date.today().year, pic=posters.RESIZED+self.tail)
        catalog = {'123': self.item}
        self.worker = preload.Preloader(catalog, lambda: None)
        self.enterContext(patch.multiple(server, CAT=catalog, auto_covers=self.worker, USER_DATA=root,
                                         ART=root/'art', NEXT_CHECK=float('inf')))
        self.read_url = bangumi.read_url
        self.fetch = self.enterContext(patch.object(bangumi, 'read_url', return_value=self.jpeg))
        self.http = self.enterContext(server.LocalServer(('127.0.0.1', 0), server.Handler))
        thread = threading.Thread(target=self.http.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.http.shutdown)

    def get(self, path):
        client = HTTPConnection('127.0.0.1', self.http.server_port, timeout=4)
        try:
            client.request('GET', path)
            response = client.getresponse()
            return response.status, response.headers.get_content_type(), response.read()
        finally:
            client.close()

    def install_visual(self):
        data = b'\x89PNG\r\n\x1a\nkey visual'
        spec = dict(page='https://studio.example/series/', url='https://studio.example/art.png',
                    w=2400, h=1500, x=70, y=34, crop=[23, 0, 77, 100], sha256=sha256(data).hexdigest())
        self.enterContext(patch.multiple(hero_art, ART={'123': spec}, retry_after={}))
        fetch = self.enterContext(patch.object(hero_art, 'download', return_value=data))
        return posters.ORIGINALS/'123.hero', fetch, spec

    def test_official_visual_is_versioned_and_separate_from_the_poster(self):
        path, fetch, spec = self.install_visual()
        self.original.write_bytes(self.jpeg)

        def catalog():
            return json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]

        meta = catalog()['keyArt']
        self.assertEqual(meta, dict(version=spec['sha256'][:16], x=70, y=34, frame=193,
                                    cached=False, crop=[23, 0, 77, 100]))
        spec['shelfOnly'] = True
        self.assertEqual(catalog()['keyArt'], {**meta, 'shelfOnly': True})
        spec['tile'] = True
        self.assertEqual(catalog()['keyArt'], {**meta, 'shelfOnly': True, 'tile': True})
        self.assertNotIn('keyArt', self.item)
        endpoint = '/keyart/123?v=' + meta['version']
        self.assertEqual(self.get(endpoint+'&cached=1')[0], 404)
        fetch.assert_not_called()
        for url in (endpoint, endpoint+'&cached=1', endpoint):
            self.assertEqual(self.get(url), (200, 'image/png', fetch.return_value))
        fetch.assert_called_once_with(spec['url'])
        self.assertEqual(path.read_bytes(), fetch.return_value)
        self.assertEqual(self.get('/original/123')[2], self.jpeg)
        self.assertTrue(catalog()['keyArt']['cached'])
        result = cache_management.manage(self.worker, dict(action='clear', scope='covers'))
        self.assertEqual(result['usage']['originals']['count'], 2)
        result = cache_management.manage(self.worker, dict(action='clear', scope='originals'))
        self.assertEqual(result['deleted']['count'], 2)
        self.assertFalse(path.exists())
        self.assertFalse(catalog()['keyArt']['cached'])
        self.assertEqual(self.get(endpoint+'&cached=1')[0], 404)
        self.fetch.assert_not_called()
        fetch.assert_called_once()

    def test_catalog_accepts_reviewed_update_and_rejects_requests_for_old_version(self):
        path, fetch, spec = self.install_visual()
        index = path.parent.parent/'hero_art.json'
        self.enterContext(patch.multiple(hero_art, INDEX=index, _stamp=None))
        old = spec['sha256'][:16]
        new = fetch.return_value = b'\x89PNG\r\n\x1a\nupdated'
        updated = dict(spec, sha256=sha256(new).hexdigest(), shelfOnly=True)
        index.write_text(json.dumps({'123':updated}))
        row = json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]
        self.assertTrue(row['keyArt']['shelfOnly'])
        self.assertEqual(row['keyArt']['version'],updated['sha256'][:16])
        self.assertTrue(self.worker.hd.wake.is_set())
        self.assertEqual(self.get('/keyart/123?v='+old)[0],404)
        fetch.assert_not_called()
        self.assertEqual(self.get('/keyart/123?v='+row['keyArt']['version'])[2],new)
        self.assertEqual(path.read_bytes(),new)

    def test_crop_controls_frame_width_and_exposes_independent_tile_position(self):
        _, fetch, spec = self.install_visual()
        spec.update(w=1920, h=1080, crop=[61, 0, 39, 100], tile=True, tileX=0, tileY=63, tileWidth=75)
        row = json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]
        self.assertEqual(row['keyArt']['frame'], 134)
        self.assertEqual(row['keyArt']['tileX'], 0)
        self.assertEqual(row['keyArt']['tileY'], 63)
        self.assertEqual(row['keyArt']['tileWidth'], 75)
        self.assertEqual(row['keyArt']['y'], 34)
        spec['frame'] = 126
        self.assertEqual(hero_art.frame_width(spec), 126)
        fetch.assert_not_called()

    def test_preloaded_version_can_coexist_with_an_older_file_and_clear_normally(self):
        path, fetch, spec = self.install_visual()
        path.write_bytes(b'previous version')
        prefix = spec['sha256'][:16]
        new = path.with_name('123.'+prefix+'.hero')
        user_file = path.with_name('123.notes.hero')
        user_file.write_bytes(b'unrelated')
        new.write_bytes(fetch.return_value)
        self.assertTrue(server.local_artwork('123')['cachedKeyArt'])
        self.assertEqual(self.get('/keyart/123?v='+prefix+'&cached=1')[2], fetch.return_value)
        self.assertEqual(path.read_bytes(), b'previous version')
        new.write_bytes(b'changed')
        self.assertEqual(self.get('/keyart/123?v='+prefix+'&cached=1')[0], 404)
        fetch.assert_not_called()
        cleared = cache_management.manage(self.worker, dict(action='clear', scope='originals'))
        self.assertEqual(cleared['deleted']['count'], 2)
        self.assertEqual(user_file.read_bytes(), b'unrelated')

    def test_damaged_version_does_not_mask_an_identical_reviewed_copy_offline(self):
        path, fetch, spec = self.install_visual()
        prefix = spec['sha256'][:16]
        replacement = path.with_name('123.'+prefix+'.hero')
        path.write_bytes(fetch.return_value)
        for data in (b'', self.jpeg):
            replacement.write_bytes(data)
            self.assertTrue(server.local_artwork('123')['cachedKeyArt'])
            self.assertEqual(self.get('/keyart/123?v='+prefix+'&cached=1')[2], fetch.return_value)
            self.assertEqual(replacement.read_bytes(), data)
        path.write_bytes(b'wrong season')
        self.assertEqual(self.get('/keyart/123?cached=1')[0], 404)
        fetch.assert_not_called()

    def test_catalog_ignores_empty_files_and_oversized_visuals(self):
        path, fetch, spec = self.install_visual()
        for file in (self.original, self.thumb, path):
            file.write_bytes(b'')
        def catalog():
            return json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]
        row = catalog()
        self.assertFalse(row.get('cachedOriginal'))
        self.assertFalse(row['cachedThumb'])
        self.assertFalse(row['keyArt']['cached'])
        path.write_bytes(fetch.return_value)
        self.original.write_bytes(self.jpeg)
        self.thumb.write_bytes(self.jpeg)
        with patch.object(hero_art,'LIMIT',1),patch.object(posters,'ORIGINAL_LIMIT',1):
            row = catalog()
            self.assertFalse(row.get('cachedOriginal'))
            self.assertFalse(row['keyArt']['cached'])
        row = catalog()
        self.assertTrue(row['keyArt']['cached'])
        self.assertTrue(row['cachedOriginal'])
        self.assertTrue(row['cachedThumb'])
        fetch.assert_not_called()

    def test_unreadable_image_cache_does_not_block_the_catalog(self):
        with patch.object(cache_management,'image_entries',side_effect=PermissionError):
            row = json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]
        self.assertEqual(row['id'],'123')
        self.assertFalse(row['cachedThumb'])
        self.assertFalse(row.get('cachedOriginal'))

    def test_exact_scene_bytes_serve_as_reviewed_art_offline(self):
        from tests.test_scene_art import jpeg
        path, fetch, spec = self.install_visual()
        data = jpeg(2400,1500)
        spec['sha256'] = sha256(data).hexdigest()
        scene = path.with_suffix('.scene')
        scene.write_bytes(json.dumps(spec).encode()+b'\n'+data)
        row = json.loads(gzip.decompress(self.get('/api/catalog')[2]))[0]
        self.assertTrue(row['keyArt']['cached'])
        self.assertTrue(server.local_artwork('123')['cachedKeyArt'])
        self.assertEqual(self.get('/keyart/123?cached=1')[2], data)
        self.assertFalse(path.exists())
        scene.write_bytes(json.dumps(spec).encode()+b'\n'+jpeg(2200,1500))
        self.assertEqual(self.get('/keyart/123?cached=1')[0], 404)
        fetch.assert_not_called()

    def test_official_visual_never_takes_a_url_from_the_client(self):
        _, fetch, spec = self.install_visual()
        for url in ('/keyart/999', '/keyart/123/../123', '/keyart/123.jpg',
                    '/keyart/%2e%2e/123', '/keyart/?url=https://example.net/pic'):
            self.assertEqual(self.get(url)[0], 404)
        fetch.assert_not_called()
        self.assertEqual(self.get('/keyart/123?url=https://example.net/pic')[0], 200)
        fetch.assert_called_once_with(spec['url'])

    def test_official_download_retries_only_a_truncated_transfer_once(self):
        def response(body, length):
            stream = BytesIO(body)
            stream.length = length
            return stream

        url = 'https://studio.example/art.jpg'
        with patch.object(hero_art, 'build_opener') as build, patch.object(hero_art, 'LIMIT', 6):
            fetch = build.return_value.open
            fetch.side_effect = [response(b'abc', 6), response(b'abcdef', 6)]
            self.assertEqual(hero_art.download(url), b'abcdef')
            self.assertEqual(fetch.call_count, 2)
            fetch.reset_mock()
            fetch.side_effect = [response(b'abc', 6), response(b'abcde', 6)]
            with self.assertRaises(IncompleteRead):
                hero_art.download(url)
            self.assertEqual(fetch.call_count, 2)
            for length in (7, None):
                fetch.reset_mock()
                fetch.side_effect = [response(b'abcdefg', length)]
                with self.assertRaises(ValueError):
                    hero_art.download(url)
                self.assertEqual(fetch.call_count, 1)
            fetch.reset_mock()
            for invalid in ('http://studio.example/art', 'https://name@studio.example/art',
                            'https://studio.example:1234/art', '/local/art'):
                with self.assertRaises(ValueError):
                    hero_art.download(invalid)
            fetch.assert_not_called()

    def test_official_download_retries_transient_tls_eof_but_never_rejected_requests(self):
        url='https://studio.example/art.jpg'
        with patch.object(hero_art,'build_opener') as build:
            fetch=build.return_value.open
            stream=BytesIO(self.jpeg)
            stream.length=None
            fetch.side_effect=[URLError(SSLEOFError()),stream]
            self.assertEqual(hero_art.download(url),self.jpeg)
            self.assertEqual(fetch.call_count,2)
            for error in (HTTPError(url,429,'limit',{},None),URLError(SSLCertVerificationError())):
                fetch.reset_mock()
                fetch.side_effect=error
                with self.assertRaises(URLError):
                    hero_art.download(url)
                fetch.assert_called_once()

    def test_cover_connections_reuse_only_complete_responses_and_honor_proxies(self):
        url=posters.SMALL+self.tail
        def response(length):
            stream=BytesIO(self.jpeg)
            stream.length=length
            stream.status=200
            stream.will_close=False
            return stream
        connections=LifoQueue(1)
        with patch.object(bangumi,'image_connections',connections), \
                patch.object(bangumi,'HTTPSConnection') as connect, \
                patch.object(bangumi,'getproxies',return_value={}) as proxies, \
                patch.object(bangumi,'urlopen',return_value=response(len(self.jpeg))) as urllib:
            connection=connect.return_value
            connection.getresponse.side_effect=[response(len(self.jpeg)),response(len(self.jpeg)+1)]
            self.assertEqual(self.read_url(url),self.jpeg)
            with self.assertRaises(IncompleteRead):
                self.read_url(url)
            connect.assert_called_once_with('lain.bgm.tv',timeout=9)
            connection.close.assert_called_once()
            self.assertTrue(connections.empty())
            proxies.return_value={'https':'http://example.invalid:8080'}
            self.assertEqual(self.read_url(url),self.jpeg)
            urllib.assert_called_once()
            connect.assert_called_once()

    def test_official_visual_validates_cached_and_downloaded_bytes(self):
        path, fetch, _ = self.install_visual()
        # A resized image, or a new season replacing a site's /main.png, is
        # still an image but must not be mistaken for the reviewed original.
        path.write_bytes(self.jpeg)
        self.assertEqual(self.get('/keyart/123?cached=1')[0], 404)
        fetch.assert_not_called()
        fetch.side_effect = [self.jpeg, fetch.return_value]
        for _ in range(2):
            self.assertEqual(self.get('/keyart/123')[0], 404)
        fetch.assert_called_once()
        self.assertEqual(path.read_bytes(), self.jpeg)
        hero_art.retry_after.clear()
        self.assertEqual(self.get('/keyart/123')[0], 200)
        self.assertEqual(path.read_bytes(), fetch.return_value)

    def test_clear_while_official_visual_is_loading(self):
        path, fetch, _ = self.install_visual()
        def during_fetch(url):
            cache_management.manage(self.worker, dict(action='clear', scope='originals'))
            return fetch.return_value
        fetch.side_effect = during_fetch
        self.assertEqual(self.get('/keyart/123'), (200, 'image/png', fetch.return_value))
        self.assertFalse(path.exists())

    def test_original_is_unscaled_and_has_its_own_cache(self):
        self.cover.write_bytes(b'\xff\xd8400px\xff\xd9')
        self.thumb.write_bytes(b'\xff\xd8thumb\xff\xd9')

        def cached():
            rows = json.loads(gzip.decompress(self.get('/api/catalog')[2]))
            return rows[0].get('cachedOriginal', False)

        self.assertFalse(cached())
        for _ in range(2):
            self.assertEqual(self.get('/original/123'), (200, 'image/jpeg', self.jpeg))
        self.fetch.assert_called_once_with(posters.ORIGINAL+self.tail, timeout=10, limit=12_000_000)
        self.assertEqual(self.original.read_bytes(), self.jpeg)
        self.assertTrue(cached())
        cache_management.manage(self.worker, dict(action='clear', scope='originals'))
        self.assertFalse(cached())
        self.assertEqual(self.get('/cover/123?bgm=1')[2], b'\xff\xd8400px\xff\xd9')
        self.assertEqual(self.get('/thumb/123')[2], b'\xff\xd8thumb\xff\xd9')
        self.assertEqual(self.get('/original/123')[2], self.jpeg)
        self.assertEqual(self.fetch.call_count, 2)
        cache_management.manage(self.worker, dict(action='clear', scope='covers'))
        self.assertTrue(cached())
        self.assertFalse(self.cover.exists())
        self.assertEqual(self.get('/original/123')[2], self.jpeg)
        self.assertEqual(self.fetch.call_count, 2)

    def test_api_only_thumbnails_are_cached_locally(self):
        self.item['pic'] = 'https://api.bgm.tv/v0/subjects/123/image?type=common'
        with patch.object(preload, 'fetch', return_value=self.jpeg) as fetch, \
                patch.object(posters, 'cached_preview', wraps=posters.cached_preview) as cached:
            for _ in range(2):
                self.assertEqual(self.get('/thumb/123'), (200, 'image/jpeg', self.jpeg))
            fetch.assert_called_once_with(self.item['pic'], 10, 1_500_000)
            self.assertEqual(cached.call_count, 2)
        self.assertEqual(self.thumb.read_bytes(), self.jpeg)
        self.assertFalse(self.original.exists())
        self.assertFalse(self.cover.exists())

    def test_original_for_share_never_fills_cache(self):
        path = '/original/123?cached=1'
        self.assertEqual(self.get(path)[0], 404)
        self.original.write_bytes(b'invalid')
        self.assertEqual(self.get(path)[0], 404)
        self.original.write_bytes(self.jpeg)
        self.assertEqual(self.get(path), (200, 'image/jpeg', self.jpeg))
        self.fetch.assert_not_called()

    def test_valid_sources_and_mime(self):
        api = 'https://api.bgm.tv/v0/subjects/123/image?type='
        cdn = posters.ORIGINAL+self.tail
        for source, expected, mime, data in [
            (cdn, cdn, 'image/jpeg', self.jpeg),
            (posters.SMALL+self.tail, cdn, 'image/png', b'\x89PNG\r\n\x1a\nimage'),
            (api+'common', api+'large', 'image/webp', b'RIFF\x08\x00\x00\x00WEBPVP8 '),
        ]:
            with self.subTest(source=source):
                self.item['pic'] = source
                self.fetch.reset_mock()
                self.fetch.return_value = data
                for _ in range(2):
                    self.assertEqual(self.get('/original/123'), (200, mime, data))
                self.fetch.assert_called_once_with(expected, timeout=10, limit=12_000_000)
                self.assertFalse(self.cover.exists())
                self.assertFalse(self.thumb.exists())
                self.original.unlink()

    def test_invalid_addresses_do_not_fetch(self):
        for path in ('/original/999', '/original/../123', '/original/123.jpg',
                     '/original/123/extra', '/original/%2e%2e%2f123'):
            self.assertEqual(self.get(path)[0], 404)
        for url in ('', 'https://example.org/'+self.tail, 'https://lain.bgm.tv.example.org/'+self.tail,
                    posters.RESIZED+self.tail+'?size=1', posters.ORIGINAL+'../'+self.tail,
                    'https://api.bgm.tv/v0/subjects/124/image?type=common'):
            self.item['pic'] = url
            self.assertEqual(self.get('/original/123')[0], 404)
        self.fetch.assert_not_called()

    def test_failure_does_not_poison_standard_cover_or_retry_immediately(self):
        self.fetch.side_effect = [TimeoutError(), b'\xff\xd8400px\xff\xd9']
        for _ in range(2):
            self.assertEqual(self.get('/original/123')[0], 404)
        self.assertEqual(self.get('/cover/123'), (200, 'image/jpeg', b'\xff\xd8400px\xff\xd9'))
        self.assertEqual([call.args[0] for call in self.fetch.call_args_list],
                         [posters.ORIGINAL+self.tail, self.item['pic']])
        self.assertFalse(self.original.exists())

    def test_interrupted_download_does_not_cache_a_partial_image(self):
        self.fetch.side_effect = IncompleteRead(b'\xff\xd8truncated')
        for path in ('/original/123', '/thumb/123'):
            for _ in range(2):
                self.assertEqual(self.get(path)[0], 404)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertFalse(self.original.exists())
        self.assertFalse(self.thumb.exists())

    def test_invalid_payload_is_not_cached(self):
        for payload in (b'<html>error</html>', b'\xff\xd8truncated', b'RIFFxxxxWAVE', b'\x89PNGbad'):
            with self.subTest(payload=payload):
                posters.retry_after.clear()
                self.fetch.return_value = payload
                self.assertEqual(self.get('/original/123')[0], 404)
                self.assertFalse(self.original.exists())

    def test_damaged_previews_recover_without_losing_a_valid_cover(self):
        self.thumb.write_bytes(b'<html>CDN error</html>')
        self.cover.write_bytes(self.jpeg)
        self.assertEqual(self.get('/thumb/123'),(200,'image/jpeg',self.jpeg))
        self.fetch.assert_not_called()
        self.cover.write_bytes(b'\xff\xd8truncated')
        self.assertEqual(self.get('/thumb/123'),(200,'image/jpeg',self.jpeg))
        self.assertEqual(self.thumb.read_bytes(),self.jpeg)
        self.assertEqual(self.get('/cover/123'),(200,'image/jpeg',self.jpeg))
        self.assertEqual(self.cover.read_bytes(),self.jpeg)
        self.assertEqual(self.fetch.call_count,2)

    def test_damaged_local_original_is_refetched(self):
        for broken in (b'', b'\xff\xd8truncated', b'<html>not an image</html>'):
            with self.subTest(broken=broken):
                self.original.write_bytes(broken)
                self.fetch.reset_mock()
                self.assertEqual(self.get('/original/123'), (200, 'image/jpeg', self.jpeg))
                self.assertEqual(self.original.read_bytes(), self.jpeg)
                self.fetch.assert_called_once()

    def test_clear_while_original_is_loading(self):
        def during_fetch(*args, **kwargs):
            cache_management.manage(self.worker, dict(action='clear', scope=scope))
            return self.jpeg
        self.fetch.side_effect = during_fetch
        for scope in ('originals', 'covers'):
            with self.subTest(scope=scope):
                self.assertEqual(self.get('/original/123'), (200, 'image/jpeg', self.jpeg))
                self.assertEqual(self.original.exists(), scope == 'covers')
