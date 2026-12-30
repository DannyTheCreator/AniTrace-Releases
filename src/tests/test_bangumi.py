"""Only use bundled data, synthetic responses and throwaway local caches."""
from concurrent.futures import ThreadPoolExecutor
from email.utils import formatdate
from http.client import HTTPConnection, IncompleteRead
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import bangumi
import build_windows
import detail_archive
import series
import server


KEY = '66393'


def subject(**changes):
    return json.dumps(dict(dict(id=int(KEY), type=2, name='ダーティペア', summary='在线简介',
                                rating=dict(total=51, score=6.9)), **changes)).encode()


class CatalogCacheTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for module, field in ((series, 'CACHE'), (bangumi, 'INFO')):
            folder = root / field
            folder.mkdir()
            self.enterContext(patch.object(module, field, folder))
        self.detail = series.CACHE / f'{KEY}-subject.json'
        self.basic = bangumi.INFO / f'{KEY}.json'
        self.index = series.CACHE / '.catalog-v1.json'
        self.item = dict(id=KEY, title='A', jp='A', aliases=[], day=4, eps=11, score=7, votes=42)

    def load(self, stamp=0, episodes=None):
        item = self.item.copy()
        entry = dict(id=KEY, eps=episodes, rating={'score':7,'total':42})
        server.apply_cached_subjects({KEY:item}, stamp, [{'items':[entry]}])
        return item

    def test_unchanged_subjects_are_not_opened_and_only_changed_files_are_read(self):
        series.save(self.basic, dict(id=KEY, summary='basic'))
        series.save(self.detail, dict(id=KEY, summary='detail', staff=[['担当','staff']]))
        os.utime(self.basic, (1,1))
        self.assertEqual(self.load()['summary'], 'detail')
        self.assertNotIn('staff', self.index.read_text(encoding='utf8'))
        with patch.object(series, 'cached', wraps=series.cached) as read:
            self.assertEqual(self.load()['summary'], 'detail')
            read.assert_not_called()
            series.save(self.detail, dict(id=KEY, summary='new'))
            self.assertEqual(self.load()['summary'], 'new')
            read.assert_called_once_with(self.detail, KEY, 'subject')
            self.detail.unlink()
            self.assertEqual(self.load()['summary'], 'basic')
            self.basic.unlink()
            self.assertNotIn('summary', self.load())

    def test_invalid_index_or_unwritable_cache_still_uses_valid_sources(self):
        series.save(self.detail, dict(id=KEY, summary='valid'))
        self.index.write_bytes(b'{')
        with patch.object(bangumi, 'write', side_effect=OSError()):
            self.assertEqual(self.load()['summary'], 'valid')
        self.assertEqual(self.load()['summary'], 'valid')
        rows = json.loads(self.index.read_bytes())
        rows[self.detail.name][1]['id'] = '000'
        series.save(self.index, rows)
        self.assertEqual(self.load()['summary'], 'valid')
        self.detail.write_bytes(b'{}')
        self.assertNotIn('summary', self.load())

    def test_newer_calendar_and_basic_cache_take_priority_over_older_subjects(self):
        series.save(self.detail, dict(id=KEY, score=5, votes=22, eps=8, epsConfirmed=True, summary='text'))
        os.utime(self.detail, (10,10))
        item = self.load(20, 11)
        self.assertEqual((item['score'], item['votes'], item['eps'], item['summary']), (7,42,11,'text'))
        self.assertEqual(self.load(5)['eps'], 8)
        self.assertEqual(self.load(20)['eps'], 8)
        series.save(self.basic, dict(id=KEY, score=8, eps=20))
        self.assertEqual(self.load(20)['score'], 8)
        self.assertEqual(self.load(20)['eps'], 11)


class ArchiveTest(unittest.TestCase):
    def test_offline_data_matches_bangumi_ids_and_package(self):
        self.assertIn(detail_archive.FILENAME, build_windows.DATA.split())
        self.assertTrue(series.ARCHIVE.offsets.keys() <= server.CAT.keys())
        self.assertGreater(len(series.ARCHIVE.offsets), 8000)
        self.assertEqual(server.CAT[KEY]['aid'], '4200')
        data = series.ARCHIVE.get(KEY)
        self.assertEqual(data['subject']['id'], KEY)
        self.assertTrue(data['subject']['summary'])
        self.assertGreater(data['subject']['score'], 0)
        self.assertIn(['导演', '谷田部勝義'], data['subject']['staff'])
        self.assertIn(('ケイ', '頓宮恭子'), [(c['name'], c['cast']) for c in data['characters']])
        self.assertIn('66390', data['subjects'])
        self.assertNotIn('officialSite', data['subject'])
        self.assertFalse(series.ARCHIVE.get('../user'))

    def test_archive_joins_actors_by_both_ids_and_filters_to_animation(self):
        rows = {
            'subject': [dict(id=n, type=typ, score=7.2, score_details={'3':2,'7':9},
                             summary=' 季度 ', infobox='|原作= 测试' if n == 1 else '')
                        for n, typ in [(1, 2), (2, 2), (3, 1), (4, 2)]],
            'subject-characters': [dict(subject_id=s, character_id=5, type=1, order=0) for s in (1, 2)],
            'person-characters': [dict(subject_id=s, character_id=5, person_id=p)
                                  for s, p in [(1, 8),(2, 9),(3, 8)]],
            'subject-persons': [dict(subject_id=2, position=2, person_id=9)],
            'character': [dict(id=5, name='角色')],
            'person': [dict(id=8, name='甲'), dict(id=9, name='乙')],
            'subject-relations': [dict(subject_id=1, related_subject_id=i, order=0) for i in (1, 2, 3, 4)]
        }
        class Fixture:
            def open(self, filename):
                return io.StringIO('\n'.join(map(json.dumps, rows[filename.removesuffix('.jsonlines')])))
        result = detail_archive.records(Fixture(), {'1','2','3'})
        self.assertEqual(set(result), {'1','2'})
        self.assertEqual(result['1']['votes'], 11)
        self.assertEqual(result['1']['subjects'], ['2'])
        self.assertEqual(result['1']['characters'], [['角色','主角','甲']])
        self.assertEqual(result['2']['characters'], [['角色','主角','乙']])
        self.assertEqual(result['2']['persons'], [['导演','乙']])


class DetailTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(series, 'CACHE', self.root))
        self.enterContext(patch.multiple(bangumi, INFO=self.root, cooldown=0))
        self.download = self.enterContext(patch.object(bangumi, 'read_url', side_effect=TimeoutError()))

    def test_first_open_offline_reads_locally_and_never_marks_a_snapshot_fresh(self):
        local = series.local(KEY)
        self.download.assert_not_called()
        self.assertFalse(local['fresh'])
        self.assertIn('subject', local['archived'])
        for part in ('subject','characters','subjects'):
            self.assertEqual(series.get(KEY, part), local['parts'][part])
        self.assertFalse(list(self.root.iterdir()))
        with self.assertRaises(TimeoutError):
            series.get(KEY,'subject',need_site=True)
        with self.assertRaises(TimeoutError):
            series.get(KEY,'characters',fresh_only=True)

    def test_legacy_episode_conflict_is_checked_on_demand_without_expiring_other_parts(self):
        legacy=dict(id=KEY,eps=11,summary='旧资料')
        series.save(self.root/f'{KEY}.json',legacy)
        series.save(self.root/f'{KEY}-subject.json',legacy)
        series.save(self.root/f'{KEY}-characters.json',[])
        self.assertIn('subject',series.local(KEY,known_eps=11)['fresh'])
        old=series.local(KEY,known_eps=1)
        self.assertEqual(old['fresh'],['characters'])
        self.assertEqual(old['parts']['subject']['summary'],'旧资料')
        self.download.assert_not_called()
        self.download.side_effect=[subject(eps=11,total_episodes=13)]
        current=bangumi.meta(KEY,known_eps=1)
        self.assertTrue(current['epsConfirmed'])
        self.assertEqual(current['eps'],11)
        self.assertIn('subject',series.local(KEY,known_eps=1)['fresh'])
        self.assertEqual(series.get(KEY,'subject',known_eps=1),current)
        self.download.assert_called_once()
        self.assertFalse(series.needs_episode_check(dict(eps=13,epsConfirmed=False),11))

    def test_corruption_and_expiry_are_isolated_by_part(self):
        bad = self.root/f'{KEY}-subject.json'
        bad.write_bytes(b'{"id":')
        stale = self.root/f'{KEY}-characters.json'
        cast = [dict(name='角色',cast='缓存声优')]
        series.save(stale, cast)
        os.utime(stale,(1,1))
        series.save(self.root/f'{KEY}-persons.json', [])
        series.save(self.root/f'{KEY}.json', dict(id='4200', summary='wrong'))
        view = series.local(KEY)
        self.assertNotEqual(view['parts']['subject']['summary'],'wrong')
        self.assertEqual(view['parts']['characters'],cast)
        self.assertEqual(view['fresh'],['persons'])
        self.assertIn('subject',view['archived'])
        self.assertEqual(series.get(KEY,'characters'),cast)
        self.assertEqual(stale.stat().st_mtime,1)
        self.download.side_effect = [subject()]
        self.assertEqual(series.get(KEY,'subject')['summary'],'在线简介')
        self.assertEqual(json.loads(bad.read_bytes())['id'], KEY)
        self.assertIn('subject',series.local(KEY)['fresh'])

    def test_bad_responses_do_not_replace_a_known_good_subject(self):
        path = self.root/f'{KEY}-subject.json'
        old = dict(id=KEY,summary='上次的简介')
        series.save(path,old)
        os.utime(path,(1,1))
        for response in (b'[]', b'{}', b'<html>', subject(id=4200), subject(type=1),
                         subject(rating={'score':'bad'}), subject(infobox=[None]), IncompleteRead(b'{')):
            self.download.side_effect = [response]
            self.assertEqual(series.get(KEY,'subject'),old)
            self.assertEqual(path.stat().st_mtime,1)
        for part in ('characters','subjects','persons'):
            self.download.side_effect = [b'{}']
            with self.assertRaises(ValueError):
                series.get(KEY,part,fresh_only=True)

    def test_legacy_basic_cache_supplements_but_does_not_replace_full_data(self):
        series.save(self.root/f'{KEY}.json',dict(id=KEY,score=7.2,votes=60,summary='更新的简介'))
        view = series.local(KEY)
        self.assertEqual(view['parts']['subject']['summary'], '更新的简介')
        self.assertTrue(view['parts']['subject']['staff'])
        self.assertNotIn('subject',view['fresh'])
        self.assertEqual(bangumi.meta(KEY)['score'],7.2)
        self.download.assert_not_called()

    def test_card_detail_and_artwork_share_live_response(self):
        self.download.side_effect = [subject(infobox=[dict(key='官方网站',value='https://example.org/')])]
        self.assertEqual(bangumi.meta(KEY)['summary'],'在线简介')
        self.assertEqual(series.get(KEY,'subject',need_site=True)['officialSite'],'https://example.org/')
        self.assertEqual(series.get(KEY,'subject',fresh_only=True)['score'],6.9)
        self.download.assert_called_once()

    def test_slow_refresh_never_blocks_local_reads_and_shares_failure(self):
        entered,finish,waiting = threading.Event(),threading.Event(),threading.Event()
        def slow(*args, **kwargs):
            entered.set()
            finish.wait(5)
            raise TimeoutError()
        self.download.side_effect = slow
        with ThreadPoolExecutor(3) as pool:
            first = pool.submit(series.get,KEY,'subject',need_site=True)
            self.assertTrue(entered.wait(2))
            future = series.inflight[self.root/f'{KEY}-subject.json']
            result = future.result
            def wait():
                waiting.set()
                return result()
            try:
                with patch.object(future,'result',side_effect=wait):
                    second = pool.submit(series.get,KEY,'subject')
                    self.assertTrue(waiting.wait(2))
                    local = pool.submit(series.local,KEY).result(timeout=2)
                    self.assertFalse(first.done())
            finally:
                finish.set()
            with self.assertRaises(TimeoutError):
                first.result()
            self.assertEqual(second.result(),local['parts']['subject'])
        self.download.assert_called_once()
        self.assertFalse(series.inflight)

    def test_disk_failure_does_not_hide_a_valid_network_result(self):
        self.download.side_effect = [subject()]
        with patch.object(bangumi,'write',side_effect=OSError('disk full')):
            self.assertEqual(series.get(KEY,'subject')['summary'],'在线简介')

    def test_throttle_respects_both_forms_of_retry_after_and_recovers(self):
        for header in ('90',formatdate(time.time()+90,usegmt=True)):
            bangumi.cooldown=0
            self.download.reset_mock()
            self.download.side_effect=[HTTPError('',429,'limit',{'Retry-After':header},None), b'[]']
            self.assertEqual(bangumi.meta(KEY),{})
            self.assertGreater(bangumi.retry_delay(),85)
            with self.assertRaises(OSError):
                series.get(KEY,'persons',fresh_only=True)
            self.download.assert_called_once()
            with patch.object(bangumi.time,'monotonic',return_value=bangumi.cooldown+1):
                self.assertEqual(bangumi.read_api('calendar'),b'[]')

    def test_metadata_skips_unhelpful_second_connection_but_handles_legacy_response(self):
        self.assertEqual(bangumi.meta(KEY),{})
        self.download.assert_called_once()
        self.download.side_effect=[HTTPError('',502,'bad gateway',{},None),subject()]
        self.assertEqual(bangumi.meta(KEY)['summary'],'在线简介')
        self.assertIn('/subject/'+KEY+'?responseGroup=small',self.download.call_args.args[0])

    def test_incomplete_calendar_never_clears_last_good_air_days(self):
        cache=self.root/'calendar.json'
        history=self.root/'history.json'
        good=(server.DATA/'calendar.json').read_bytes()
        cache.write_bytes(good)
        days=json.loads(good)
        days[-1]['items'].append({'id':1,'air_date':'2026-01-01','images':True})
        previous={KEY:dict(id=KEY,day=3)}
        with patch.multiple(server,CALENDAR=cache,HISTORY=history,CAT=previous,NEXT_CHECK=0):
            self.download.side_effect=[json.dumps(days).encode()]
            server.refresh_calendar()
            self.assertEqual(cache.read_bytes(),good)
            self.assertFalse(history.exists())
            self.assertEqual(previous[KEY]['day'],3)
            self.assertTrue(server.calendar_cache(cache)[0])
            cache.write_bytes(b'[')
            self.assertEqual(server.calendar_cache(cache),(None,0))

    def test_calendar_rejects_impossible_dates_and_wrong_ids_as_a_whole(self):
        good=(server.DATA/'calendar.json').read_bytes()
        for bad in (dict(air_date='2026-02-29'),dict(air_date='2026-13-01'),dict(id=-1)):
            with self.subTest(item=bad):
                days=json.loads(good)
                days[0]['items'][0].update(bad)
                with self.assertRaises(ValueError):
                    server.calendar_days(json.dumps(days))
        days=json.loads(good)
        days[0]['items'][0]['air_date']='2028-02-29'
        self.assertEqual(server.calendar_days(json.dumps(days)),days)
        days[0]['weekday']['id']=True
        with self.assertRaises(ValueError):
            server.calendar_days(json.dumps(days))

    def test_calendar_refresh_can_recover_a_broken_archive_without_losing_original_bytes(self):
        good=(server.DATA/'calendar.json').read_bytes()
        archived=dict(server.CAT[KEY],id='123456789',title='历史条目')
        fresh=dict(archived,id='123456788',day=7)
        for i,raw in enumerate([b'[',json.dumps([archived,None,dict(archived,id='3',tags=None)]).encode()]):
            path=self.root/f'history{i}.json'
            path.write_bytes(raw)
            with self.subTest(data=i),patch.multiple(server,HISTORY=path,CALENDAR=self.root/'week.json',
                                                    CAT={fresh['id']:fresh.copy()},NEXT_CHECK=0):
                self.download.side_effect=[good]
                server.refresh_calendar()
                self.assertEqual(server.CALENDAR.read_bytes(),good)
                self.assertEqual(next(self.root.glob(f'history{i}.*.bak')).read_bytes(),raw)
                self.assertNotIn('day',server.CAT[fresh['id']])
                recovered=server.calendar_history()
                self.assertIn(fresh['id'],recovered)
                self.assertNotIn('day',recovered[fresh['id']])
                if i:self.assertEqual(recovered[archived['id']]['title'],'历史条目')
                self.assertNotIn('3',recovered)

    def test_local_server_serves_snapshots_and_reports_refresh_errors(self):
        http = self.enterContext(server.LocalServer(('127.0.0.1',0),server.Handler))
        thread = threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        self.enterContext(patch.object(server,'CAT',{KEY:dict(id=KEY,title='标题',jp='原名',aliases=[],score=0)}))
        def request(path):
            client = HTTPConnection('127.0.0.1',http.server_port,timeout=3)
            try:
                client.request('GET',path)
                response=client.getresponse()
                return response.status,json.load(response),response.getheader('Retry-After')
            finally:
                client.close()
        prefix='/api/series/'+KEY+'/'
        self.assertEqual(request('/api/series/unknown/local')[0],404)
        self.assertEqual(request(prefix+'bad')[0],404)
        self.assertIn('subject',request(prefix+'local')[1]['parts'])
        self.assertGreater(request('/api/bgm/'+KEY+'?local=1')[1]['score'],0)
        self.download.assert_not_called()
        self.assertGreater(request('/api/bgm/'+KEY)[1]['score'],0)
        self.assertEqual(server.CAT[KEY]['score'],0)
        self.assertEqual(request(prefix+'characters?live=1')[0],502)
        self.download.side_effect=[HTTPError('',429,'limit',{'Retry-After':'65'},None)]
        status,_,wait=request(prefix+'subject?live=1')
        self.assertEqual(status,503)
        self.assertGreater(int(wait),60)
        self.assertEqual(request(prefix+'local')[0],200)
