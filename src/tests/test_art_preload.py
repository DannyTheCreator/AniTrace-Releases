"""End-to-end offline checks of artwork collection in a private temporary profile."""
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import art_preload
import bangumi
import cache_management
import hero_art
import posters
import preload
import scene_art
import series
from tests.test_scene_art import jpeg


def item(key, year=2003):
    return dict(id=str(key), title='番剧测试', jp='作品テスト', year=year, q=0, score=0,
                tags=[], type='TV', related=[], pic=posters.RESIZED+f'aa/bb/{key}_p.jpg')


def reviewed(data):
    w, h = scene_art.dimensions(data)
    return dict(page='https://studio.example/', url='https://studio.example/kv.jpg',
                w=w, h=h, x=50, y=30, shelfOnly=True, sha256=sha256(data).hexdigest())


class CollectionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.settings = self.root/'cache_settings.json'
        self.enterContext(patch.multiple(posters, THUMBS=self.root/'thumbs', ORIGINALS=self.root/'originals',
                                         retry_after={}, original_missing=set(), cooldown=0))
        self.enterContext(patch.object(bangumi, 'COVERS', self.root/'covers'))
        self.enterContext(patch.object(series, 'CACHE', self.root/'series'))
        for folder in (posters.THUMBS, posters.ORIGINALS, bangumi.COVERS, series.CACHE):
            folder.mkdir()
        self.enterContext(patch.multiple(scene_art, SITES={}, retry_after={}, temporary=set()))
        self.index = self.root/'hero_art.json'
        self.enterContext(patch.multiple(hero_art, INDEX=self.index, ART={}, retry_after={}, _stamp=None))
        self.enterContext(patch.object(art_preload, 'INTERVAL', 0))
        self.enterContext(patch.object(art_preload.shutil, 'disk_usage', return_value=SimpleNamespace(free=10**11)))
        self.fetch = self.enterContext(patch.object(scene_art, 'fetch', side_effect=AssertionError('unexpected site')))
        self.hero = self.enterContext(patch.object(hero_art, 'download', side_effect=AssertionError('unexpected key art')))
        self.get = self.enterContext(patch.object(bangumi, 'read_url', return_value=jpeg()))
        self.subject = self.enterContext(patch.object(series, 'get', return_value={}))
        self.enterContext(patch.object(preload, 'fetch', side_effect=AssertionError('unexpected thumbnail')))
        self.catalog = {'101':item(101)}
        self.worker = self.new_worker()
        self.hd = self.worker.hd

    def new_worker(self):
        return preload.Preloader(self.catalog, lambda:None, self.settings)

    def test_two_independent_originals_can_load_concurrently(self):
        self.catalog['102'] = item(102)
        barrier = threading.Barrier(2, timeout=4)
        def download(*args, **kwargs):
            barrier.wait()
            return jpeg()
        self.get.side_effect = download
        self.assertEqual(self.hd.batch()[0], 'idle')
        self.assertEqual(self.hd.snapshot()['cached'], 2)

    def test_slow_sites_can_overlap_and_leave_the_foreground_free(self):
        # Use distinct lock stripes so the test doesn't depend on hash randomization.
        keys = {}
        for i in range(101, 200):
            keys.setdefault(hash(str(i)) % len(scene_art.locks), str(i))
            if len(keys) == 8:
                break
        *background, live = keys.values()
        self.catalog.update({k:item(k) for k in background})
        for k in background:
            scene_art.SITES[k] = f'https://site{k}.example/show/'
        scene_art.SITES[live] = scene_art.SITES[background[0]]+'live/'
        occupied, release = threading.Event(), threading.Event()
        active = set()
        lock = threading.Lock()
        def serve(url, limit, *args):
            if limit == scene_art.MAX_PAGE:
                if not url.endswith('/live/'):
                    with lock:
                        active.add(url)
                        if len(active) == 7:
                            occupied.set()
                    release.wait(5)
                return '<title>作品テスト</title><img src="/visual1.jpg">'.encode(), ''
            return jpeg(), ''
        self.fetch.side_effect = serve
        worker = threading.Thread(target=self.hd.batch)
        worker.start()
        try:
            self.assertTrue(occupied.wait(3))
            self.assertTrue(self.hd.lookup(item(live)))
            self.assertTrue(worker.is_alive())
        finally:
            release.set()
            worker.join(timeout=3)
        self.assertFalse(worker.is_alive())
        self.assertEqual(self.hd.snapshot()['cached'], 7)
        self.get.assert_not_called()

    def test_two_background_subject_slots_and_one_request_per_official_host(self):
        site = 'https://studio.example/'
        other = next(str(i) for i in range(102,200)
                     if hash(str(i))%len(scene_art.locks) != hash('101')%len(scene_art.locks))
        self.catalog[other] = item(other)
        self.get.return_value = jpeg(480,678)
        locked = []
        barrier = threading.Barrier(2, timeout=4)
        def subject(*args, **kwargs):
            barrier.wait()
            extra = scene_art.background_subject.acquire(blocking=False)
            if extra:
                scene_art.background_subject.release()
            locked.append(not extra)
            barrier.wait()
            return {'officialSite':site}
        def serve(*args):
            locked.append(scene_art.background_host(site+'another/path').locked())
            return b'<title>No match</title>', ''
        self.subject.side_effect = subject
        self.fetch.side_effect = serve
        self.hd.batch()
        self.assertEqual(locked, [True]*4)

    def test_pause_or_stop_after_page_skips_remaining_requests_until_resume(self):
        scene_art.SITES['101'] = 'https://studio.example/'
        page = '<title>作品テスト</title><img src="mv1.jpg">'.encode()
        for event, content in [(self.hd.paused,page), (self.hd.stop,b'<title>no candidates</title>')]:
            def interrupt(*args):
                event.set()
                return content, ''
            self.fetch.reset_mock()
            self.fetch.side_effect = interrupt
            self.hd.batch()
            self.fetch.assert_called_once()
            self.subject.assert_not_called()
            self.get.assert_not_called()
            self.assertFalse(self.hd.records)
            self.assertFalse(scene_art.retry_after)
            event.clear()
        self.fetch.side_effect = [(page,''),(jpeg(),'')]
        self.hd.batch()
        self.assertEqual(self.hd.snapshot()['cached'],1)

    def test_new_reviewed_visual_has_priority_over_an_existing_full_poster(self):
        self.hd.batch()
        self.hd.flush()
        photo = jpeg(1800,2600)
        hero_art.ART['101'] = dict(url='https://studio.example/kv.jpg',
                                   sha256=sha256(photo).hexdigest(),w=1800,h=2600)
        self.hero.side_effect = None
        self.hero.return_value = photo
        self.catalog['102'] = item(102,2020)
        resumed = self.new_worker().hd
        self.assertEqual(resumed.inventory()[0]['id'], '101')
        resumed.batch()
        self.assertEqual((posters.ORIGINALS/'101.hero').read_bytes(),photo)
        self.assertEqual((posters.ORIGINALS/'101.jpg').read_bytes(),jpeg())
        self.assertEqual(resumed.snapshot()['cached'],2)

    def test_running_worker_discovers_new_index_without_browser_or_restart(self):
        self.catalog['102'] = item(102)
        self.hd.batch()
        self.get.reset_mock()
        arrived = threading.Event()
        image = jpeg(1920,1080)
        def load(url):
            arrived.set()
            return image
        self.hero.side_effect = load
        self.hd.index_check = 0
        self.index.write_text(json.dumps({'101':reviewed(image)}))
        thread = threading.Thread(target=self.hd.run)
        thread.start()
        try:
            self.hd.wake.set()
            self.assertTrue(arrived.wait(5))
        finally:
            self.hd.stop.set()
            self.hd.wake.set()
            thread.join(timeout=4)
        self.assertFalse(thread.is_alive())
        self.get.assert_not_called()
        self.hero.assert_called_once()
        self.assertEqual((posters.ORIGINALS/'101.hero').read_bytes(), image)
        self.assertEqual(self.new_worker().hd.inventory(), [])

    def test_index_replacement_and_removal_preserve_the_original_and_unrelated_work(self):
        self.catalog['102'] = item(102)
        self.hd.batch()
        original = posters.ORIGINALS/'101.jpg'
        path = posters.ORIGINALS/'101.hero'
        before = self.hd.records['102']
        self.hero.side_effect = None
        for width in (1920, 2000):
            image = self.hero.return_value = jpeg(width,1080)
            self.index.write_text(json.dumps({'101':reviewed(image)}))
            hero_art.retry_after.update({'101':float('inf'), '102':float('inf')})
            self.assertEqual(self.hd.refresh_index(), {'101'})
            self.assertTrue(self.hd.wake.is_set())
            self.assertEqual(set(hero_art.retry_after), {'102'})
            self.hd.wake.clear()
            self.hd.batch()
            self.assertEqual(path.read_bytes(), image)
            self.assertEqual(original.read_bytes(), jpeg())
            self.assertEqual(self.hd.records['102'], before)
            self.assertEqual(self.hd.refresh_index(), set())
        self.assertEqual(self.hero.call_count, 2)
        self.index.write_text(json.dumps({'102':reviewed(jpeg(1440,1000))}))
        self.assertEqual(self.hd.refresh_index(), {'101','102'})
        self.hd.paused.set()
        self.hd.batch()
        self.assertEqual(self.hero.call_count, 2)
        self.assertTrue(self.hd.records['101'][2].startswith('.jpg:'))
        self.assertEqual(path.read_bytes(), image)

    def test_bad_or_partial_index_never_displaces_a_known_good_one(self):
        spec = reviewed(jpeg())
        self.index.write_text(json.dumps({'101':spec}))
        self.assertEqual(self.hd.refresh_index(), {'101'})
        self.hd.wake.clear()
        for value in ('{', '{}', json.dumps({'999':spec}), *(
                json.dumps({'101':{**spec, **change}}) for change in (
                    dict(url='http://studio.example/image.jpg'), dict(page='https://127.0.0.1/'),
                    dict(sha256='bad'), dict(crop=[10,0,95,100]), dict(shelfOnly='false'),
                    dict(tile='false'), dict(tile=True,url='https://studio.example/titspot/kv.jpg'),
                    dict(tile=True,page='https://studio.example/view?partId=123'), dict(h=200),
                    dict(tile=False,url='https://studio.example/titspot/kv.jpg'),
                    dict(page='https://studio.example/story/2/'), dict(url='https://i.ytimg.com/vi/abc/cover.jpg'),
                    dict(tileY=35), dict(tile=True,tileX=-1), dict(tile=True,tileY=106),
                    dict(tile=True,tileX=True), dict(tileWidth=80), dict(tile=True,tileWidth=54),
                    dict(tile=True,tileWidth=101), dict(tile=True,tileWidth=77.0)))):
            with self.subTest(index=value), self.assertLogs(level='WARNING'):
                self.index.write_text(value)
                self.assertEqual(self.hd.refresh_index(), set())
                self.assertEqual(hero_art.ART, {'101':spec})
                self.assertFalse(self.hd.wake.is_set())
        with patch.object(hero_art, 'INDEX_LIMIT', 1):
            self.index.write_text(json.dumps({'101':reviewed(jpeg(2200,1080))}))
            self.assertEqual(self.hd.refresh_index(), set())
        self.assertEqual(hero_art.ART, {'101':spec})
        self.assertEqual(self.hd.refresh_index(), {'101'})
        self.hero.assert_not_called()

    def test_reviewed_scene_counts_as_collected_only_while_its_version_matches(self):
        path = posters.ORIGINALS/'101.scene'
        data = jpeg(1920,1080)
        entry = reviewed(data)
        self.index.write_text(json.dumps({'101':entry}))
        self.hd.refresh_index()
        path.write_bytes(json.dumps(entry).encode()+b'\n'+data)
        self.assertEqual(self.hd.inventory(), [])
        self.assertEqual(self.hd.records['101'][0], 'hd')
        self.assertEqual(self.hd.records['101'][2], art_preload.current_file('101'))
        self.assertFalse((posters.ORIGINALS/'101.hero').exists())
        self.hero.assert_not_called()
        self.index.write_text(json.dumps({'101':reviewed(jpeg(1921,1080))}))
        self.hd.refresh_index()
        self.assertEqual(self.hd.inventory(), [self.catalog['101']])

    def test_preloaded_replacement_wins_over_a_previous_visual(self):
        data = jpeg(1920,1080)
        entry = reviewed(data)
        self.index.write_text(json.dumps({'101':entry}))
        self.hd.refresh_index()
        old = posters.ORIGINALS/'101.hero'
        old.write_bytes(jpeg(1280,720))
        replacement = posters.ORIGINALS/('101.'+entry['sha256'][:16]+'.hero')
        replacement.write_bytes(data)
        self.assertEqual(self.hd.inventory(), [])
        self.assertEqual(self.hd.records['101'][2], art_preload.stamp(replacement))
        self.assertEqual(art_preload.current_file('101'), art_preload.stamp(replacement))
        self.assertEqual(old.read_bytes(), jpeg(1280,720))
        self.hero.assert_not_called()

    def test_download_from_previous_index_cannot_write_over_its_successor(self):
        first, next_image = jpeg(1920,1080), jpeg(2200,1080)
        hero_art.ART['101'] = reviewed(first)
        def replace(_):
            self.index.write_text(json.dumps({'101':reviewed(next_image)}))
            self.hd.refresh_index()
            return first
        self.hero.side_effect = replace
        self.assertIsNone(hero_art.get('101'))
        self.assertNotIn('101',hero_art.retry_after)
        self.assertFalse((posters.ORIGINALS/'101.hero').exists())
        self.hero.side_effect = None
        self.hero.return_value = next_image
        self.assertEqual(hero_art.get('101'),next_image)

    def test_unavailable_replacement_keeps_the_poster_and_schedules_retry(self):
        self.hd.batch()
        hero_art.ART['101'] = reviewed(jpeg(1900,1080))
        self.hero.side_effect = TimeoutError()
        self.hd.batch()
        self.assertEqual(self.hd.snapshot()['cached'],1)
        self.assertEqual((posters.ORIGINALS/'101.jpg').read_bytes(),jpeg())
        self.assert_retry_window()

    def test_only_a_changed_index_bypasses_a_persisted_missing_file_retry(self):
        self.get.side_effect = HTTPError('',404,'not found',{},None)
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.new_worker().hd.inventory(), [])
        hero_art.ART['101'] = reviewed(jpeg(1920,1080))
        self.hero.side_effect = TimeoutError()
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.hd.snapshot()['retry'], 1)
        self.assertEqual(self.new_worker().hd.inventory(), [])
        hero_art.ART['101'] = reviewed(jpeg(2000,1080))
        self.assertEqual(self.new_worker().hd.inventory(), [self.catalog['101']])

    def test_changed_original_cannot_downgrade_an_hd_poster(self):
        self.assertFalse(art_preload.upgrade(jpeg(900,1440), jpeg(1600,690)))
        self.assertTrue(art_preload.upgrade(jpeg(900,1440), jpeg(1600,1200)))

    def test_foreground_image_is_counted_only_after_valid_high_resolution_download(self):
        self.hd.loaded = True
        self.hd.records['101'] = ['retry',10,'']
        self.hd.failures['101'] = 2
        path = posters.ORIGINALS/'101.jpg'
        self.hd.note_cached('101','.jpg',jpeg())
        path.write_bytes(jpeg(480,678))
        self.hd.note_cached('101','.jpg',path.read_bytes())
        self.assertEqual(self.hd.snapshot()['retry'],1)
        path.write_bytes(jpeg())
        self.hd.note_cached('101','.jpg',path.read_bytes())
        self.assertEqual(self.hd.snapshot()['cached'],1)
        self.assertEqual(self.hd.snapshot()['checked'],1)
        self.assertNotIn('101',self.hd.failures)
        self.assertEqual(self.hd.records['101'][3],art_preload.source(self.catalog['101']))
        self.hd.reset()
        self.hd.note_cached('101','.jpg',jpeg())
        self.assertEqual(self.hd.snapshot()['checked'],0)

    def test_late_failure_cannot_undo_a_foreground_success(self):
        self.hd.loaded = True
        self.hd.records['101'] = ['missing',0,'']
        def overlap(*args):
            (posters.ORIGINALS/'101.jpg').write_bytes(jpeg())
            self.hd.note_cached('101','.jpg',jpeg())
            return 'retry'
        with patch.object(self.hd,'collect',side_effect=overlap):
            self.assertEqual(self.hd.process(self.catalog['101']),'hd')
        self.assertEqual(self.hd.snapshot()['cached'],1)
        self.assertEqual(self.hd.snapshot()['retry'],0)

    def test_transparent_overlay_threshold_matches_the_expanded_view(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow is optional')
        image_data = b'\x89PNG' + bytes(21) + b'\x06' + bytes(1100)
        with patch.object(Image, 'open') as reader:
            image = reader.return_value.__enter__.return_value
            image.width = image.height = 100
            image.is_animated = False
            image.getbands.return_value = ('R','G','B','A')
            hist = image.getchannel.return_value.histogram
            hist.return_value = [0]*31 + [8001,1999] + [0]*223
            self.assertTrue(scene_art.sparse_layer(image_data))
            hist.return_value = [0]*31 + [8000,2000] + [0]*223
            self.assertFalse(scene_art.sparse_layer(image_data))

    def test_inventory_reuses_unchanged_headers_and_rechecks_a_replaced_file(self):
        path = posters.ORIGINALS/'101.scene'
        photo = jpeg()
        path.write_bytes(json.dumps(reviewed(photo)).encode()+b'\n'+photo)
        self.assertEqual(self.hd.inventory(), [])
        with patch.object(scene_art,'read',wraps=scene_art.read) as read:
            self.assertEqual(self.hd.inventory(), [])
            read.assert_not_called()
            path.write_bytes(b'incomplete')
            self.assertEqual(self.hd.inventory(), [self.catalog['101']])
            self.assertEqual(self.hd.snapshot()['cached'],0)
            read.assert_called_once_with(path,header_only=True)

    def test_old_checkpoint_just_before_weekly_boundary_waits_only_a_fraction(self):
        scene_art.SITES['101'] = 'https://studio.example/'
        page = '<title>作品テスト</title><img src="/visual1.jpg">'.encode()
        self.fetch.side_effect = [(page,''),(jpeg(),'"first"')]
        self.hd.batch()
        path = posters.ORIGINALS/'101.scene'
        os.utime(path, (1000.75,1000.75))
        deadline = 1000 + scene_art.WEEK
        self.hd.records['101'] = ['hd',deadline,art_preload.stamp(path)]
        with patch.object(time,'time',return_value=deadline+.5):
            self.assertEqual(self.hd.inventory(), [])
            self.assertEqual(self.hd.records['101'][1],deadline+1)
            self.assertEqual(scene_art.catalog_entry(path)['nextSceneCheck'],deadline*1000+750)
        with patch.object(time,'time',return_value=deadline+1):
            self.assertEqual(self.hd.inventory(), [self.catalog['101']])

    def test_every_year_and_more_than_three_without_browser_then_resume_and_add(self):
        self.catalog.update({str(i):item(i,y) for i,y in enumerate([1943,1971,1999,2025,2027],102)})
        current = item(107,date.today().year)
        current['q'] = (date.today().month-1)//3
        self.catalog['107'] = current
        self.assertEqual(self.hd.inventory()[0]['id'], '107')
        self.assertEqual(self.hd.batch()[0], 'idle')
        self.assertEqual(self.get.call_count, 7)
        self.assertEqual(self.worker.snapshot()['hd']['cached'], 7)
        self.assertEqual(self.hd.snapshot()['checked'], 7)
        self.assertEqual(len(list(posters.ORIGINALS.glob('*.jpg'))), 7)
        self.hd.flush()
        self.get.reset_mock()
        next_worker = self.new_worker()
        self.assertEqual(next_worker.hd.inventory(), [])
        self.catalog['108'] = item(108, 1987)
        next_worker.hd.batch()
        self.get.assert_called_once()
        self.assertEqual(next_worker.hd.snapshot()['cached'], 8)
        self.subject.assert_not_called()

    def test_worker_starts_from_local_service_with_no_http_or_visible_shelf(self):
        download = threading.Event()
        def source(*args, **kwargs):
            download.set()
            return jpeg()
        self.get.side_effect = source
        thread = self.worker.start()
        try:
            self.worker.hd.wake.set()
            self.assertTrue(download.wait(4))
        finally:
            self.worker.close()
            thread.join(timeout=3)
        self.assertFalse(self.worker.art_thread.is_alive())
        self.assertFalse(thread.is_alive())
        self.assertTrue((posters.ORIGINALS/'101.jpg').is_file())
        self.assertEqual(self.new_worker().hd.inventory(), [])

    def test_changed_catalog_original_url_upgrades_low_and_high_resolution_posters(self):
        self.catalog['102'] = item(102)
        self.get.side_effect = lambda url, **kw: jpeg(480,678) if '/101_' in url else jpeg(1200,1600)
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.hd.snapshot()['cached'],1)
        self.assertEqual(self.new_worker().hd.inventory(),[])

        self.get.reset_mock()
        self.get.side_effect = None
        self.get.return_value = jpeg(1800,2500)
        for key, row in self.catalog.items():
            row['pic'] = posters.RESIZED+f'cc/dd/{key}_v2.jpg'
        with patch.object(time,'time',return_value=time.time()+8*86400):
            resumed = self.new_worker().hd
            resumed.batch()
            resumed.flush()
            self.assertEqual(resumed.snapshot()['cached'],2)
            self.assertEqual(self.new_worker().hd.inventory(),[])
        self.assertCountEqual([call.args[0] for call in self.get.call_args_list],
                              [posters.ORIGINAL+f'cc/dd/{key}_v2.jpg' for key in self.catalog])
        for key in self.catalog:
            self.assertEqual(posters.cached_original(key),jpeg(1800,2500))

    def test_original_refresh_respects_cache_quality_and_existing_cooldown(self):
        path = posters.ORIGINALS/'101.jpg'
        old, new = jpeg(1600,2100), jpeg(1200,1700)
        path.write_bytes(old)
        self.get.return_value = new
        changed = posters.RESIZED+'aa/bb/101_v2.jpg'
        self.assertEqual(posters.cover('101',changed,original=True),old)
        self.get.assert_not_called()
        compared = []
        def reject(previous, candidate):
            compared.append((previous,candidate))
            return False
        self.assertEqual(posters.cover('101',changed,original=True,improve=reject),old)
        self.assertEqual(compared,[(old,new)])
        self.assertEqual(path.read_bytes(),old)
        self.get.reset_mock()
        posters.cooldown = time.monotonic()+120
        self.assertIsNone(posters.cover('101',changed,original=True,improve=reject))
        self.get.assert_not_called()
        self.assertEqual(path.read_bytes(),old)

    def test_original_missing_marker_tracks_only_the_last_real_download(self):
        path = posters.ORIGINALS/'101.jpg'
        path.write_bytes(jpeg(480,678))
        url = self.catalog['101']['pic']
        def refresh():
            return posters.cover('101',url,original=True,improve=lambda old,new:True)
        for error in (HTTPError('',404,'gone',{},None), HTTPError('',410,'gone',{},None),
                      TimeoutError(), HTTPError('',503,'unavailable',{},None)):
            posters.retry_after.clear()
            self.get.side_effect = error
            self.assertIsNone(refresh())
            self.assertEqual('101' in posters.original_missing, getattr(error,'code',None) in (404,410))
            self.assertEqual(path.read_bytes(),jpeg(480,678))
        self.get.side_effect = None
        posters.original_missing.add('101')
        posters.retry_after.clear()
        self.assertEqual(refresh(),jpeg())
        self.assertNotIn('101',posters.original_missing)
        self.assertEqual(path.read_bytes(),jpeg())

    def test_reviewed_art_and_official_site_are_not_duplicated_by_originals(self):
        self.catalog['102'] = item(102)
        hero_art.ART['101'] = dict(url='https://studio.example/kv.jpg',
                                  sha256=sha256(jpeg()).hexdigest(),w=1200,h=1200)
        self.hero.side_effect = None
        self.hero.return_value = jpeg()
        scene_art.SITES['102'] = 'https://official.example/'
        page = '<title>作品テスト</title><img src="/visual1.jpg">'.encode()
        self.fetch.side_effect = [(page,''),(jpeg(),'"first"')]
        self.hd.batch()
        self.assertTrue((posters.ORIGINALS/'101.hero').is_file())
        path = posters.ORIGINALS/'102.scene'
        self.assertEqual(scene_art.read(path)[0]['w'], 1200)
        self.assertEqual(self.hd.snapshot()['cached'], 2)
        self.get.assert_not_called()
        self.hd.batch()
        self.assertEqual(self.fetch.call_count, 2)
        os.utime(path,(1,1))
        self.fetch.side_effect = [(page,''),(jpeg(1920,1080),'"second"')]
        self.hd.batch()
        self.assertEqual(scene_art.read(path)[0]['w'], 1920)
        self.assertEqual(self.fetch.call_args.args[2], '"first"')
        self.hero.assert_called_once()

    def test_low_resolution_goes_on_to_look_for_a_visual_and_absence_is_remembered(self):
        self.catalog.update({'mal1':item('mal1'), '102':item(102)})
        self.get.return_value = jpeg(480,678)
        self.subject.side_effect = lambda k,*a,**kw: {'officialSite':'https://studio.example/'} if k=='101' else {}
        page = '<title>作品テスト</title><img src="mv1.jpg">'.encode()
        self.fetch.side_effect = [(page,''),(jpeg(),'')]
        self.hd.batch()
        self.hd.flush()
        stats = self.hd.snapshot()
        self.assertEqual((stats['checked'],stats['cached'],stats['missing']), (3,1,2))
        self.assertEqual(self.new_worker().hd.inventory(), [])
        self.assertEqual(self.subject.call_count, 2)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(self.get.call_count, 2)
        (posters.ORIGINALS/'102.jpg').write_bytes(jpeg(2000,2300)+b'\xff\xd9')
        other = self.new_worker().hd
        self.assertEqual(other.inventory(), [])
        self.assertEqual(other.snapshot()['cached'], 2)

    def test_non_numeric_titles_use_reviewed_supplements(self):
        self.catalog.clear()
        key = 'tmdbmovie-44'
        self.catalog[key] = item(key)
        self.hd.sources = {key:'https://image.tmdb.org/t/p/w185/title.jpg'}
        self.fetch.side_effect = [(jpeg(),'')]
        self.hd.batch()
        self.assertEqual(self.fetch.call_args.args[0], 'https://image.tmdb.org/t/p/original/title.jpg')
        meta = scene_art.catalog_entry(posters.ORIGINALS / (key + '.scene'))['sceneArt']
        self.assertTrue(meta['poster'])
        self.assertEqual(self.hd.snapshot()['cached'], 1)
        self.get.assert_not_called()

    def test_pause_resume_mode_and_clearing_progress(self):
        manage = lambda command: cache_management.manage(self.worker, command)
        manage({'action':'pause'})
        self.hd.batch()
        self.get.assert_not_called()
        manage({'action':'quality','hd':False})
        manage({'action':'resume'})
        self.assertEqual(self.new_worker().snapshot()['hd']['phase'], 'disabled')
        self.assertFalse(self.new_worker().paused.is_set())
        for bad in [0,1,'true',None]:
            with self.assertRaises(ValueError):
                manage({'action':'quality','hd':bad})
        manage({'action':'quality','hd':True})
        self.hd.wake.clear()
        self.hd.batch()
        self.hd.flush()
        checkpoint = posters.ORIGINALS/art_preload.CHECKPOINT
        self.assertTrue(checkpoint.exists())
        self.assertEqual(manage({'action':'clear','scope':'thumbs'})['hd']['cached'],1)
        result = manage({'action':'clear','scope':'originals'})
        self.assertEqual(result['hd']['checked'],0)
        self.assertEqual(result['hd']['phase'],'paused')
        self.assertFalse(checkpoint.exists())
        self.assertEqual(result['deleted']['count'],1)
        self.assertFalse((posters.ORIGINALS/'101.jpg').exists())
        manage({'action':'quality','hd':True})
        self.assertTrue(self.new_worker().paused.is_set())

    def test_clear_mid_download_cannot_restore_progress_or_image(self):
        def clear(*args, **kwargs):
            cache_management.manage(self.worker,dict(action='clear',scope='all'))
            return jpeg()
        self.get.side_effect = clear
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.hd.snapshot()['checked'],0)
        self.assertFalse(list(posters.ORIGINALS.iterdir()))

    def test_interrupted_small_poster_still_needs_the_official_lookup_after_restart(self):
        for key, action in [('111','pause'), ('112','disable'), ('113','stop')]:
            with self.subTest(action=action):
                self.catalog = {key:item(key)}
                worker = self.new_worker()
                def interrupt(*args, **kwargs):
                    if action == 'stop':
                        worker.stop.set()
                    elif action == 'pause':
                        cache_management.manage(worker, {'action':'pause'})
                    else:
                        cache_management.manage(worker, {'action':'quality','hd':False})
                    return jpeg(480,678)

                self.subject.reset_mock()
                self.get.side_effect = interrupt
                worker.hd.batch()
                worker.hd.flush()
                self.subject.assert_not_called()
                if action == 'pause':
                    cache_management.manage(worker, {'action':'resume'})
                elif action == 'disable':
                    cache_management.manage(worker, {'action':'quality','hd':True})

                resumed = self.new_worker().hd
                self.assertEqual(resumed.inventory(), [self.catalog[key]])
                self.get.side_effect = None
                self.get.return_value = jpeg(480,678)
                self.subject.return_value = {'officialSite':'https://studio.example/'}
                page = '<title>作品テスト</title><img src="mv1.jpg">'.encode()
                self.fetch.side_effect = [(page,''),(jpeg(),'')]
                resumed.batch()
                self.assertTrue((posters.ORIGINALS/(key+'.scene')).is_file())
                self.assertEqual(resumed.snapshot()['cached'],1)

    def assert_retry_window(self, minimum=120):
        """A cold start observes the same backoff without waiting in real time."""
        self.hd.flush()
        now = time.time()
        with patch.object(time, 'time', return_value=now+minimum-10):
            self.assertEqual(self.new_worker().hd.inventory(), [])
        with patch.object(time, 'time', return_value=now+1800):
            self.assertEqual(self.new_worker().hd.inventory(), [self.catalog['101']])

    def test_temporary_error_on_indexed_site_is_not_a_week_long_miss(self):
        site = scene_art.SITES['101'] = 'https://studio.example/'
        self.subject.return_value = {'officialSite':site}
        self.fetch.side_effect = TimeoutError()
        self.get.return_value = jpeg(480,678)
        self.hd.batch()
        self.assertEqual(self.hd.snapshot()['missing'],0)
        self.assertEqual(self.hd.snapshot()['retry'],1)
        self.assert_retry_window()

    def test_unconfirmed_https_upgrade_timeout_waits_six_hours_across_restart(self):
        self.subject.return_value = {'officialSite':'http://studio.example/old/'}
        self.fetch.side_effect = TimeoutError()
        self.get.return_value = jpeg(480,678)
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.hd.snapshot()['retry'],1)
        self.assertEqual(self.fetch.call_args.args[0], 'https://studio.example/old/')
        now = time.time()
        with patch.object(time, 'time', return_value=now+6*3600-10):
            self.assertEqual(self.new_worker().hd.inventory(), [])
        with patch.object(time, 'time', return_value=now+6*3600+10):
            self.assertEqual(self.new_worker().hd.inventory(), [self.catalog['101']])

    def test_legacy_site_timeout_does_not_delay_an_unrelated_poster_retry(self):
        self.subject.return_value = {'officialSite':'http://studio.example/'}
        self.fetch.side_effect = TimeoutError()
        self.get.side_effect = TimeoutError()
        self.hd.batch()
        self.assertEqual(self.hd.snapshot()['retry'],1)
        self.assert_retry_window()

    def test_temporary_update_failure_preserves_old_scene_and_retries_soon(self):
        scene_art.SITES['101'] = 'https://studio.example/'
        page = '<title>作品テスト</title><img src="/visual1.jpg">'.encode()
        self.fetch.side_effect = [(page,''),(jpeg(),'"first"')]
        self.hd.batch()
        path = posters.ORIGINALS/'101.scene'
        old = path.read_bytes()
        os.utime(path,(1,1))
        self.fetch.side_effect = [(page,''),TimeoutError()]
        self.hd.batch()
        self.assertEqual(path.read_bytes(),old)
        self.assertEqual(scene_art.read(path)[1],jpeg())
        self.assert_retry_window()

    def test_rate_limit_on_last_item_defers_it_until_after_retry_after(self):
        self.get.side_effect = HTTPError('',429,'retry',{'Retry-After':'600'},None)
        phase, delay = self.hd.batch()
        self.assertEqual(phase,'retry')
        self.assertGreaterEqual(delay,595)
        self.assertEqual(self.hd.snapshot()['retry'],1)
        self.assert_retry_window(minimum=600)

    def test_permanent_404_without_other_artwork_is_a_miss(self):
        self.get.side_effect = HTTPError('',404,'not found',{},None)
        self.subject.return_value = {}
        self.hd.batch()
        self.hd.flush()
        self.assertEqual(self.hd.snapshot()['missing'],1)
        self.assertEqual(self.hd.snapshot()['retry'],0)
        self.assertFalse((posters.ORIGINALS/'101.jpg').exists())
        with patch.object(time, 'time', return_value=time.time()+86400):
            self.assertEqual(self.new_worker().hd.inventory(), [])

    def test_consecutive_network_errors_back_off_and_keep_unvisited_titles(self):
        self.catalog.update({str(k):item(k) for k in range(102,126)})
        self.get.side_effect = TimeoutError()
        self.subject.side_effect = TimeoutError()
        phase, delay = self.hd.batch()
        self.assertEqual(phase,'retry')
        self.assertGreaterEqual(delay,119)
        self.hd.flush()
        visited = set(self.hd.records)
        self.assertGreaterEqual(len(visited),6)
        self.assertEqual(self.hd.snapshot()['retry'],len(visited))
        pending = {a['id'] for a in self.new_worker().hd.inventory()}
        self.assertEqual(pending,set(self.catalog)-visited)

    def test_slow_success_in_flight_prevents_unnecessary_global_backoff(self):
        self.catalog.update({str(k):item(k) for k in range(102,108)})
        slow = '107'
        wait = art_preload.wait
        def complete(active, **kwargs):
            # Report the six fast failures before the slower successful transfer,
            # independently of thread scheduling on the test host.
            quick = {task for task,key in active.items() if key != slow}
            return wait(quick or active)
        def download(url, **kwargs):
            if slow not in url:
                raise TimeoutError()
            return jpeg()
        self.get.side_effect = download
        self.subject.side_effect = TimeoutError()
        with patch.object(art_preload, 'wait', side_effect=complete):
            self.assertEqual(self.hd.batch()[0], 'idle')
        self.assertEqual(self.hd.snapshot()['retry'],6)
        self.assertEqual(self.hd.snapshot()['cached'],1)

    def test_due_retry_can_recover_while_the_first_catalog_pass_is_still_running(self):
        self.catalog.update({str(k):item(k) for k in range(102,125)})
        visits = []
        now = [10_000]
        def transfer(entry, changed):
            visits.append(entry['id'])
            now[0] += 30
            return 'retry' if len(visits) == 1 else 'missing'
        with patch.object(art_preload,'WORKERS',1), patch.object(time,'time',side_effect=lambda:now[0]), \
                patch.object(self.hd,'collect',side_effect=transfer):
            self.assertEqual(self.hd.batch()[0], 'idle')
        self.assertEqual(visits[0],'101')
        self.assertEqual(visits[art_preload.RECHECK_EVERY],'101')
        self.assertEqual(len(visits),len(self.catalog)+1)
        self.assertEqual(self.hd.snapshot()['checked'],len(self.catalog))
        self.assertEqual(self.hd.snapshot()['retry'],0)
        self.assertNotIn('101',self.hd.failures)

    def test_individual_retry_delays_grow_survive_restart_and_reset_after_success(self):
        now = [10_000]
        with patch.object(time,'time',side_effect=lambda:now[0]), \
                patch.object(self.hd,'collect',return_value='retry') as request:
            for delay in [120,240,480,960,1920,3840,7680,15360,21600,21600]:
                self.hd.batch()
                self.hd.flush()
                self.assertEqual(self.hd.records['101'][1],now[0]+delay)
                now[0] += delay-1
                self.assertEqual(self.new_worker().hd.inventory(),[])
                now[0] += 1
            request.return_value = 'missing'
            self.hd.batch()
            self.assertEqual(self.hd.records['101'][:2],['missing',now[0]+scene_art.WEEK])
            self.assertFalse(self.hd.failures)

    def test_retry_backlog_leaves_room_for_new_titles(self):
        self.catalog.update({str(k):item(k) for k in range(102,125)})
        self.hd.loaded = True
        self.hd.records = {str(k):['retry',0,''] for k in range(101,111)}
        visits = []
        def transfer(entry, changed):
            visits.append(entry['id'])
            return 'missing'
        with patch.object(art_preload,'WORKERS',1), patch.object(self.hd,'collect',side_effect=transfer):
            self.hd.batch()
        self.assertIn('111',visits[:2])
        self.assertIn('101',visits[:2])
        self.assertCountEqual(visits,self.catalog)

    def test_disk_reserve_and_rate_limit_leave_unvisited_items_pending(self):
        self.catalog['102'] = item(102)
        art_preload.shutil.disk_usage.return_value.free = 1024
        self.assertEqual(self.hd.batch()[0], 'disk')
        self.get.assert_not_called()
        art_preload.shutil.disk_usage.return_value.free = 10**11
        self.get.side_effect = HTTPError('',429,'retry',{'Retry-After':'250'},None)
        phase, delay = self.hd.batch()
        self.assertEqual(phase, 'retry')
        self.assertGreater(delay, 245)
        self.get.assert_called()
        attempted = set(self.hd.records)
        self.assertEqual(self.hd.snapshot()['retry'],len(attempted))
        self.assertEqual(self.hd.snapshot()['checked'],len(attempted))
        pending = {a['id'] for a in self.hd.inventory()}
        self.assertEqual(pending,set(self.catalog)-attempted)
        self.assertGreater(posters.cooldown, time.monotonic())

    def test_invalid_checkpoint_does_not_prevent_recovery_from_cached_file(self):
        path = posters.ORIGINALS/art_preload.CHECKPOINT
        path.write_bytes(b'incomplete')
        (posters.ORIGINALS/'101.jpg').write_bytes(jpeg())
        self.hd.batch()
        self.hd.flush()
        self.get.assert_not_called()
        self.assertEqual(json.loads(path.read_bytes())['101'][0], 'hd')

    def test_legacy_checkpoint_does_not_reinstate_a_date_layer(self):
        scene = posters.ORIGINALS/'101.scene'
        photo = jpeg(2080,828)
        meta = dict(page='https://studio.example/', url='https://studio.example/mainvisual/txt_year.png',
                    w=2080, h=828, sha256=sha256(photo).hexdigest())
        scene.write_bytes(json.dumps(meta).encode()+b'\n'+photo)
        stat = scene.stat()
        mark = f'.scene:{stat.st_size}:{stat.st_mtime_ns}:'
        rows = {'101':['hd', int(time.time()+scene_art.WEEK), mark]}
        (posters.ORIGINALS/art_preload.CHECKPOINT).write_text(json.dumps(rows))
        self.assertEqual(self.hd.inventory(), [self.catalog['101']])
        self.assertEqual(self.hd.snapshot()['cached'],0)
        self.assertFalse(scene_art.catalog_entry(scene))
        self.assertFalse(art_preload.current_file('101'))
        poster = posters.ORIGINALS/'101.jpg'
        poster.write_bytes(jpeg(1448,2048))
        self.assertEqual(self.hd.inventory(), [])
        self.assertEqual(self.hd.snapshot()['cached'],1)
        self.assertEqual(art_preload.current_file('101'),art_preload.stamp(poster))
        self.assertEqual(self.hd.records['101'][2],art_preload.stamp(poster))
        self.fetch.assert_not_called()
        self.get.assert_not_called()
