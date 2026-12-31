import json, gzip, tempfile, unittest
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch
import server, releases, posters, bangumi
import series
import preload
import catalog
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

class DemoTest(unittest.TestCase):
    def test_local_json_preserves_unicode_and_legacy_escapes(self):
        record={'note':'看完了！\n"好看" 🎬 \ud800'}
        data=server.json_bytes(record)
        self.assertIn('看完了'.encode(),data)
        self.assertEqual(json.loads(data),record)

    def test_bangumi_title_index(self):
        subjects = [
            dict(type=2,id=1,name=' Original ',name_cn=' 中文名 '),
            dict(type=2,id=2,name='Original only',name_cn=''),
            dict(type=1,id=3,name='Book'),
            dict(type=2,id=4,name='Outside catalog'),
        ]
        titles = catalog.title_index(map(json.dumps,subjects),{'1','2','3'})
        self.assertEqual(titles,{'1':['中文名','Original'],'2':['','Original only']})
        item = dict(id='1',title='旧译',jp='旧原名',aliases=['别名','中文名','旧译'])
        server.apply_titles({'1':item},titles)
        self.assertEqual((item['title'],item['jp']),('中文名','Original'))
        self.assertEqual(item['aliases'],['别名','旧译','旧原名'])

    def test_name_updates(self):
        item = dict(id='9',title='旧译',jp='旧原名',aliases=[])
        server.merge(item,bangumi.basic(dict(id=8,name_cn='别的作品')))
        server.merge(item,{})
        self.assertEqual(item['title'],'旧译')
        subject = series.decode('subject',dict(id=9,name_cn=' ',name='A &amp; B'))
        server.merge(item,subject)
        self.assertEqual(item['title'],'A & B')
        with patch.object(server,'CAT',{'9':item}):
            server.add_calendar([dict(weekday=dict(id=2),items=[
                dict(id=9,name='A &amp; B',name_cn='新译',air_date='2026-12-01')])])
        self.assertEqual((item['id'],item['title'],item['jp']),('9','新译','A & B'))
        self.assertEqual(item['aliases'],['旧译','旧原名'])
        server.merge(item,dict(id='9',cn='旧缓存中文名'))
        self.assertEqual(item['jp'],'A & B')
        self.assertIn('新译',item['aliases'])

    def test_catalog(self):
        with patch.object(server,'NEXT_CHECK',float('inf')):
            rows=json.loads(gzip.decompress(server.catalog_response()))
        self.assertTrue(all(not a['pic'] or a['pic'].startswith(('https://api.bgm.tv/','https://lain.bgm.tv/')) for a in rows))
        self.assertEqual({a['day'] for a in rows if a.get('day')},set(range(1,8)))
        self.assertEqual(len(rows),len({a['id'] for a in rows}))
        self.assertTrue(any(a['type']=='OVA' and a['year']==2026 for a in rows))
        self.assertGreater(sum(a['type']=='剧场版' for a in rows),1800)

    def test_movie_dates(self):
        film=server.CAT['544626']
        self.assertEqual((film['date'],film['year'],film['q']),('2026-01-30',2026,0))
        for a in server.CAT.values():
            if a['type']=='剧场版':
                self.assertEqual((a['year'],a['q']),(int(a['date'][:4]),(int(a['date'][5:7])-1)//3))

    def test_season_coverage(self):
        for source,start in [('mikan',(2017,0)),('yuc',(2019,3))]:
            covered={(a['year'],a['q']) for a in server.CAT.values() if a.get(source)}
            self.assertTrue({(y,q) for y in range(2017,2027) for q in range(4) if (y,q)>=start} <= covered)

    def test_detail(self):
        a=server.CAT['393010']
        self.assertEqual(a['aid'],'152677')
        self.assertTrue(a['yuc'] and a['mikan'])
        fixture=[dict(name='主人公',actors=[dict(name='声优')],images=None)]
        self.assertEqual(series.decode('characters',fixture)[0]['cast'],'声优')
        self.assertEqual(series.decode('subjects',[dict(id=325727,type=2),dict(id=99,type=1)]),['325727'])

    def test_poster_index(self):
        existing=posters.RESIZED+'ab/cd/504054_original.jpg'
        catalog={'504054':dict(pic=existing),'528831':dict(pic='')}
        posters.apply(catalog)
        self.assertEqual(catalog['504054']['pic'],existing)
        self.assertTrue(catalog['528831']['pic'].startswith(posters.RESIZED))

    def test_card_cache(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(posters,'THUMBS',Path(folder)), \
             patch.object(bangumi,'COVERS',Path(folder)/'full'), patch.object(bangumi,'read_url') as download:
            download.return_value=b'\xff\xd8sample\xff\xd9'
            url=posters.RESIZED+'ab/cd/999999_A.jpg'
            for _ in range(2):
                self.assertEqual(posters.thumbnail('999999',url),download.return_value)
            self.assertIsNone(posters.thumbnail('999998','https://example.com/image.jpg'))
            self.assertIsNone(posters.thumbnail('../999999',url))
            download.assert_called_once_with(posters.SMALL+'ab/cd/999999_A.jpg',timeout=4,limit=600_000)

    def test_card_upgrades_cached_thumbnail_and_reuses_cover(self):
        item=dict(id='123',pic=posters.RESIZED+'aa/bb/123_a.jpg')
        with tempfile.TemporaryDirectory() as folder, patch.object(posters,'THUMBS',Path(folder)), \
             patch.object(bangumi,'COVERS',Path(folder)/'full'), patch.object(bangumi,'read_url') as download, \
             patch.multiple(server,CAT={'123':item},NEXT_CHECK=float('inf')):
            def needs_preview():
                return json.loads(gzip.decompress(server.catalog_response()))[0]['cachedThumb']
            bangumi.COVERS.mkdir()
            self.assertFalse(needs_preview())
            thumb=posters.THUMBS/'123.jpg'
            thumb.write_bytes(b'\xff\xd8small\xff\xd9')
            self.assertTrue(needs_preview())
            download.return_value=b'\xff\xd8large\xff\xd9'
            self.assertEqual(server.cover('123'),download.return_value)
            self.assertFalse(needs_preview())
            self.assertEqual(server.cover('123'),download.return_value)
            download.assert_called_once_with(item['pic'],timeout=7)
            self.assertEqual(thumb.read_bytes(),b'\xff\xd8small\xff\xd9')

    def test_cover_failure_keeps_thumbnail(self):
        url=posters.RESIZED+'aa/bb/123_a.jpg'
        with tempfile.TemporaryDirectory() as folder, patch.object(posters,'THUMBS',Path(folder)), \
             patch.object(bangumi,'COVERS',Path(folder)/'full'), patch.object(posters,'retry_after',{}), \
             patch.object(bangumi,'read_url',side_effect=OSError('offline')) as download:
            (posters.THUMBS/'123.jpg').write_bytes(b'\xff\xd8small\xff\xd9')
            for _ in range(2):
                self.assertIsNone(posters.cover('123',url))
                self.assertEqual(posters.thumbnail('123',url),b'\xff\xd8small\xff\xd9')
            download.assert_called_once()

    def test_confirmed_episode_counts_and_history_survive_metadata_corrections(self):
        a=dict(id='42',title='测试',jp='',aliases=[],eps=1)
        server.merge(a,bangumi.basic(dict(id=42,eps=0,total_episodes=13)))
        self.assertEqual(a['eps'],1)
        server.merge(a,bangumi.basic(dict(id=42,eps=11,total_episodes=13)))
        self.assertEqual(a['eps'],11)
        with tempfile.TemporaryDirectory() as folder, patch.multiple(server,CAT={'42':a},DB=Path(folder)/'db'):
            record=dict(status='done',progress=11,note='旧笔记')
            server.update({'42':record})
            server.merge(a,bangumi.basic(dict(id=42,eps=10)))
            self.assertEqual(a['eps'],10)
            updated=server.update({'42':dict(record,note='新笔记',score=9)})
            self.assertEqual(updated['42']['progress'],11)
            with self.assertRaises(ValueError):
                server.update({'42':dict(record,progress=12)})
            server.update({'42':None})
            self.assertEqual(server.update(updated,expected={'42':None},restoring=True),updated)
            server.update({'42':None})
            self.assertEqual(server.update(updated,add_only=True)['records'],updated)
            with self.assertRaises(ValueError):
                server.normalize('42',dict(record,progress=100000),restoring=True)

    def test_records(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server,'DB',Path(folder)/'test.db'):
            server.update({'400602':dict(status='watch',progress=7,score=8,note='测试')})
            self.assertEqual(server.library()['400602']['progress'],7)
            with self.assertRaises(ValueError):
                server.update({'400602':None,'420628':dict(status='drop')})
            self.assertEqual(server.library()['400602']['note'],'测试')
            server.update({'400602':None})
            self.assertFalse(server.library())

    def test_import_keeps_saved_notes_and_reports_only_new_valid_records(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server,'DB',Path(folder)/'test.db'):
            original=server.update({'400602':dict(status='watch',progress=1,note='本机随手记')})
            backup={'400602':dict(status='wish',note='旧记录'),'420628':dict(status='done',score=8),
                    '411427':None,'415779':dict(status='watch',score=11),'missing':dict(status='wish')}
            saved=server.update(backup,add_only=True)
            self.assertEqual(saved['imported'],['420628'])
            self.assertEqual(saved['invalid'],2)
            self.assertEqual(saved['records']['400602'],original['400602'])
            self.assertEqual(saved['records'],server.library())
            self.assertFalse(server.update(backup,add_only=True)['imported'])
            server.update({'420628':None},expected={'420628':saved['records']['420628']})
            self.assertEqual(server.library(),original)

    def test_concurrent_imports_have_only_one_winner(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server,'DB',Path(folder)/'test.db'):
            def load(note):
                return server.update({'400602':dict(status='watch',note=note)},add_only=True)
            with ThreadPoolExecutor(max_workers=2) as workers:
                results=list(workers.map(load,['甲','乙']))
            self.assertEqual(sum(len(row['imported']) for row in results),1)
            self.assertEqual(results[0]['records'],results[1]['records'])
            self.assertEqual(server.library(),results[0]['records'])

    def test_stale_edit_or_undo_never_partially_changes_the_library(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server,'DB',Path(folder)/'test.db'):
            original=server.update({'400602':dict(status='watch',progress=1),'420628':dict(status='wish')})
            latest=server.update({'420628':dict(status='watch',note='新笔记')})
            with self.assertRaises(server.LibraryConflict):
                server.update({'400602':None,'420628':None},expected=original)
            self.assertEqual(server.library(),latest)
            with self.assertRaises(ValueError):
                server.update({'400602':None},expected={})
            # An edit to an unrelated record does not block this one.
            result=server.update({'400602':None},expected={'400602':original['400602']})
            self.assertEqual(result,{'420628':latest['420628']})

    def test_ten_year_cache(self):
        source=server.CAT['393010']
        year=preload.date.today().year
        catalog={str(y):dict(source,year=y,id=str(y)) for y in range(year-10,year+2)}
        self.assertEqual([a['year'] for a in preload.targets(catalog,year)],list(range(year-9,year+1)))
        with patch.object(preload,'available',return_value={str(y) for y in range(year-9,year)}):
            runner=preload.Preloader(catalog,lambda:None)
            self.assertEqual([a['id'] for a in runner.inventory()],[str(year)])
            self.assertEqual(runner.status['cached'],9)

    def test_thumbnail_http_client_is_optional_and_reused_per_worker(self):
        self.addCleanup(preload.session_class.cache_clear)
        preload.session_class.cache_clear()
        url='https://studio.example/thumb.jpg'
        with patch.dict(sys.modules,{'requests':None}), patch.object(bangumi,'read_url',return_value=b'old') as read:
            self.assertEqual(preload.fetch(url,3,10),b'old')
            read.assert_called_once_with(url,timeout=3,limit=10)
        preload.session_class.cache_clear()
        client=MagicMock()
        response=client.Session.return_value.get.return_value.__enter__.return_value
        response.status_code=200
        response.raw.read.return_value=b'image'
        with patch.dict(sys.modules,{'requests':client}), patch.object(preload,'sessions',threading.local()):
            for _ in range(2):
                self.assertEqual(preload.fetch(url,3,10),b'image')
            client.Session.assert_called_once()
            with ThreadPoolExecutor(max_workers=1) as pool:
                self.assertEqual(pool.submit(preload.fetch,url,3,10).result(),b'image')
            self.assertEqual(client.Session.call_count,2)

    def test_missing_cover_fallback(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(posters,'THUMBS',Path(folder)), \
             patch.object(bangumi,'COVERS',Path(folder)/'full'), patch.object(preload,'fetch') as call:
            a=dict(id='359059',pic='')
            call.side_effect=[HTTPError('',404,'missing',{},None),b'\xff\xd8source\xff\xd9']
            self.assertTrue(preload.download(a))
            self.assertEqual(a['coverSource'],'蜜柑')
            self.assertTrue(preload.download(a))
            self.assertEqual(call.call_count,2)

    def test_preload_resumes(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(posters,'THUMBS',Path(folder)), \
             patch.object(bangumi,'COVERS',Path(folder)/'full'), patch.object(preload,'fetch') as call:
            call.return_value=b'\xff\xd8cache\xff\xd9'
            year=preload.date.today().year
            catalog={'123':dict(server.CAT['393010'],id='123',year=year,pic=posters.RESIZED+'aa/bb/123_a.jpg')}
            runner=preload.Preloader(catalog,lambda:None)
            runner.batch()
            self.assertEqual(runner.status['cached'],1)
            preload.Preloader(catalog,lambda:None).batch()
            call.assert_called_once()

    def test_downloads(self):
        self.assertFalse(releases.clean_magnet('javascript:alert(1)'))
        self.assertFalse(releases.clean_magnet('magnet:?xt=urn:btih:bad'))
        h='a'*40
        raw=f'<rss xmlns:nyaa="https://nyaa.si/xmlns/"><channel><item><title>Sample</title><nyaa:infoHash>{h}</nyaa:infoHash></item></channel></rss>'
        rows=list(releases.parse('nyaa',raw.encode()))
        self.assertIn(h,releases.clean_magnet(rows[0][1]))
        out=list(releases.parse('garden',json.dumps({'resources':[dict(title='Sample',magnet=rows[0][1])]})))
        self.assertEqual(out[0][1],rows[0][1])
        self.assertEqual(set(releases.SITES),{'dmhy','mikan','nyaa','garden'})
        with self.assertRaises(ValueError):
            releases.search('go',{'title':'Sample'})

    def test_dmhy_and_mikan_search(self):
        title='测试 A&B + 01'
        h='00'*20
        dmhy=f"""<rss><channel><item>
          <title><![CDATA[测试 A&B]]></title><pubDate>Tue, 15 Dec 2026 03:18:13 +0800</pubDate>
          <enclosure length="1" url="magnet:?xt=urn:btih:{'A'*32}&amp;tr=udp://tracker.example.org" />
          </item><item><title>Bad</title><enclosure url="javascript:bad"/></item></channel></rss>"""
        mikan=f"""<rss><channel><item><title>测试 A&amp;B</title>
          <link>https://mikanani.me/Home/Episode/{h}</link>
          <torrent xmlns="https://mikanani.me/0.1/"><contentLength>1048576</contentLength>
          <pubDate>2026-12-15T03:18:00</pubDate></torrent>
          </item><item><title>Bad</title><link>https://example.org/Home/Episode/{h}</link></item>
          </channel></rss>"""
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url',side_effect=[dmhy.encode(),mikan.encode()]) as read:
            d,=releases.search('dmhy',{'title':title})
            m,=releases.search('mikan',{'title':'Other'},title)
            self.assertEqual([d],releases.search('dmhy',{'title':title}))
            self.assertEqual(read.call_count,2)
            urls=[urlsplit(call.args[0]) for call in read.call_args_list]
            self.assertEqual([url.hostname for url in urls],['share.dmhy.org','mikanani.me'])
            self.assertEqual(urls[0].path,'/topics/rss/rss.xml')
            self.assertEqual(parse_qs(urls[0].query),{'keyword':[title],'sort_id':['2']})
            self.assertEqual(parse_qs(urls[1].query),{'searchstr':[title]})
        for row in (d,m):
            self.assertEqual(row['title'],'测试 A&B')
            self.assertEqual(row['date'],'2026-12-15')
            self.assertEqual(row['magnet'].split('&')[0],'magnet:?xt=urn:btih:'+h)
            self.assertNotIn('torrent',row)
        self.assertIn('&tr=',d['magnet'])
        self.assertEqual((d['size'],m['size']),('','1 MiB'))

    def test_release_dates_are_consistent_across_midnight(self):
        for date in ('2026-12-16T00:20:00','2026-12-15T16:20:00.000Z',
                     'Tue, 15 Dec 2026 16:20:00 -0000','Wed, 16 Dec 2026 00:20:00 +0800'):
            self.assertEqual(releases.release_date(date),'2026-12-16')
        for bad in (None,{},'not a date','9999-12-31T23:59:59Z'):
            self.assertEqual(releases.release_date(bad),'')
        for bad in ('9'*9000,'²',True):
            self.assertEqual(releases.format_size(bad),'')

    def test_dmhy_mirror_only_on_failure(self):
        item={'title':'Sample'}
        result=dict(provider='dmhy',title='Example',magnet='magnet:?xt=urn:btih:'+'a'*40)
        other=dict(result,provider='mikan',magnet='magnet:?xt=urn:btih:'+'b'*40)
        mirror=json.dumps({'resources':[result,other]}).encode()
        empty=b'<rss><channel/></rss>'
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url') as read, \
             patch.object(releases.time,'monotonic',return_value=100) as clock:
            read.side_effect=[OSError('DNS'),mirror,empty]
            row,=releases.search('dmhy',item,'A & B')
            self.assertEqual(row['mirror'],'garden')
            backup=urlsplit(read.call_args.args[0])
            self.assertEqual(backup.hostname,'api.animes.garden')
            self.assertEqual(parse_qs(backup.query)['provider'],['dmhy'])
            self.assertEqual(parse_qs(backup.query)['search'],['A & B'])
            self.assertEqual(releases.search('dmhy',item,'A & B'),[row])
            self.assertEqual(read.call_count,2)
            clock.return_value=191
            self.assertEqual(releases.search('dmhy',item,'A & B'),[])
            self.assertEqual(read.call_count,3)

    def test_dmhy_empty_mirror_is_a_successful_query(self):
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url') as read:
            read.side_effect=[b'<html/>',b'{"status":"OK","resources":[]}']
            rows=releases.search('dmhy',{'title':'Sample'})
            self.assertEqual(rows,[])
            self.assertEqual(rows.direct_error,'format')
            self.assertEqual(releases.search('dmhy',{'title':'Sample'}).direct_error,'format')
            self.assertEqual(read.call_count,2)

    def test_dmhy_retry_bypasses_the_mirror_cache(self):
        item={'title':'Sample'}
        mirror=json.dumps({'resources':[dict(title='Mirror',provider='dmhy',magnet='magnet:?xt=urn:btih:'+'a'*40)]}).encode()
        fresh=f'<rss><channel><item><title>Fresh</title><enclosure url="magnet:?xt=urn:btih:{"b"*40}"/></item></channel></rss>'
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url',side_effect=[TimeoutError(),mirror,fresh.encode()]) as read:
            self.assertEqual(releases.search('dmhy',item)[0]['directError'],'timeout')
            self.assertEqual(releases.search('dmhy',item,refresh=True)[0]['title'],'Fresh')
            row,=releases.search('dmhy',item)
            self.assertNotIn('mirror',row)
            self.assertEqual(row['title'],'Fresh')
            self.assertEqual(read.call_count,3)

    def test_dmhy_unavailable_is_not_an_empty_result(self):
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url') as read, \
             patch.object(releases.dmhy,'retry_dns',side_effect=releases.socket.gaierror(11004,'DNS')):
            read.side_effect=[releases.URLError(releases.socket.gaierror(11004,'DNS')),TimeoutError()]
            with self.assertRaises(releases.SourceError) as result:
                releases.search('dmhy',{'title':'Sample'})
            self.assertEqual(result.exception.errors,{'direct':'dns','mirror':'timeout'})
            self.assertFalse(releases.CACHE)

    def test_garden_preserves_dmhy_provenance(self):
        rows=[dict(provider=src,title=src,magnet='magnet:?xt=urn:btih:'+key*40)
              for src,key in [('dmhy','a'),('mikan','a'),('moe','b')]]
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url',return_value=json.dumps({'resources':rows}).encode()):
            hits=releases.search('garden',{'title':'尼古喵喵'})
            self.assertEqual(len(hits),2)
            self.assertEqual([r.get('provider') for r in hits],['dmhy',None])
            self.assertEqual(hits[0]['title'],'dmhy')

    def test_garden_bad_metadata_does_not_hide_good_links(self):
        good=dict(title='Sample',magnet='magnet:?xt=urn:btih:'+'1'*40,provider='dmhy',
                  createdAt=12345,size={},fansub={'name':['invalid']})
        body=json.dumps({'resources':[None,{},dict(good,title=''),dict(good,magnet=None),good]}).encode()
        with patch.object(releases,'read_url',return_value=body):
            row,=releases.fetch_rows('garden','https://example.org')
            self.assertEqual((row['date'],row['group'],row['size']),('','',''))
            self.assertEqual(row['provider'],'dmhy')
        for doc in ({'resources':{}},{'status':'error','resources':[]},[]):
            with self.assertRaises(ValueError):
                list(releases.parse('garden',json.dumps(doc)))

    def test_mikan_enclosure_and_rss_validation(self):
        h='ab'*20
        feed=f"""<rss><channel><item><title>Sample</title>
          <enclosure length="1073741824" url="https://mikanani.me/Download/20261215/{h}.torrent"/>
          </item></channel></rss>"""
        with patch.object(releases,'CACHE',{}), patch.object(releases,'read_url',return_value=feed.encode()) as read:
            row,=releases.search('mikan',{'title':'Sample'})
            read.assert_called_once()
        self.assertIn(h,row['magnet'])
        self.assertEqual(row['torrent'],f'https://mikanani.me/Download/20261215/{h}.torrent')
        self.assertEqual(row['size'],'1.00 GiB')
        for site in ('mikan','dmhy','nyaa'):
            for invalid in (b'<html/>', b'<!DOCTYPE rss><rss><channel/></rss>'):
                with self.assertRaises(ValueError):
                    list(releases.parse(site,invalid))

    def test_mikan_torrent_must_match_episode(self):
        h='ab'*20
        link=f'https://mikanani.me/Download/{h}.torrent'
        for url in (link+'?token=discard',link.replace(h,'c'*40),link.replace('https:','http:'),
                    link.replace('.me/','.me.evil.example/'),link.replace('/Download/','/redirect/')):
            feed=f"""<rss><channel><item><title>Sample</title>
              <link>https://mikanani.me/Home/Episode/{h.upper()}</link>
              <enclosure url="{url}"/></item></channel></rss>"""
            with self.subTest(url=url), patch.object(releases,'read_url',return_value=feed.encode()):
                row,=releases.fetch_rows('mikan','https://example.org')
                self.assertIn(h,row['magnet'])
                self.assertEqual(row.get('torrent'),link if url.startswith(link+'?') else None)

    def test_nyaa_torrent_merges_only_valid_downloads(self):
        h='a'*40
        link='https://nyaa.si/download/123.torrent'
        def item(url):
            return f"""<item><title>Sample</title><infoHash>{h}</infoHash>
              <guid>https://nyaa.si/view/123</guid><link>{url}</link></item>"""
        def fetch(*urls):
            feed='<rss><channel>'+''.join(item(url) for url in urls)+'</channel></rss>'
            with patch.object(releases,'read_url',return_value=feed.encode()):
                row,=releases.fetch_rows('nyaa','https://example.org')
                return row
        magnet='magnet:?xt=urn:btih:'+h
        self.assertEqual(fetch(magnet,link)['torrent'],link)
        self.assertEqual(fetch(link,magnet)['torrent'],link)
        for url in (magnet,link.replace('123','456'),link.replace('https:','http:'),
                    link.replace('nyaa.si','nyaa.si@evil.example'),link+'/extra',link+'?next=bad'):
            with self.subTest(url=url):
                self.assertNotIn('torrent',fetch(url))

if __name__=='__main__':unittest.main()
