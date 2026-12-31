"""Offline simulations of official-site discovery and updates for the expanded shelf."""
from concurrent.futures import ThreadPoolExecutor
import gzip
from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import ssl
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import build_windows
import cache_management
import catalog
import posters
import preload
import scene_art
import series
import server


def jpeg(w=1200, h=1200):
    # Only marker segments are needed to exercise the header reader.
    return (b'\xff\xd8\xff\xe0\x00\x04ab\xff\xc2\x00\x0b\x08'
            + h.to_bytes(2) + w.to_bytes(2) + b'\x01\x01\x11\x00\xff\xd9')


class SourceTest(unittest.TestCase):
    def test_build_sites_matches_catalog_ids_and_rejects_ambiguous_seasons(self):
        def show(key, site, provider='bangumi'):
            return dict(sites=[dict(site=provider, id=key)], officialSite=site)
        items = [show(1, 'https://a.example'), show(2, 'https://a.example/'),
                 show(3, 'https://b.example/season/'), show(4, 'http://c.example'),
                 show(5, 'https://e.example', 'mal'), show(6, 'https://unknown.example/')]
        self.assertEqual(catalog.official_sites(items, {'1','2','3','4','mal5'}),
                         {'3':'https://b.example/season/', 'mal5':'https://e.example/'})
        self.assertIn('official_sites.json', build_windows.DATA.split())
        self.assertEqual(scene_art.SITES['622288'], 'https://fxkurumi-info.com/')
        for key, url in scene_art.SITES.items():
            self.assertIn(key, server.CAT)
            self.assertTrue(scene_art.origin(url))

    def test_same_origin_and_title_required(self):
        for char in ['\\', *map(chr, range(32))]:
            with self.subTest(char=char), self.assertRaises(ValueError):
                scene_art.origin('https://studio.example/kv'+char+'.jpg')
        for url in ('http://studio.example/', 'https://u@studio.example/', 'https://127.0.0.1/',
                    'https://localhost/', 'https://studio.example:8443/', 'https://studio.example\\@local/'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                scene_art.origin(url)
        for address in ('127.0.0.1', '192.168.0.1', '::1', '169.254.169.254', 'ff02::1'):
            with patch('socket.getaddrinfo', return_value=[(0, 0, 0, '', (address, 443))]), \
                    patch('socket.create_connection') as connect:
                with self.assertRaises(OSError):
                    scene_art.public_socket('studio.example')
                connect.assert_not_called()
        parser = scene_art.Visuals('https://studio.example/season2/')
        parser.feed('''<title>TVアニメ「作品テスト 第２期」公式サイト</title>
            <img src="//other.example/visual.jpg"><img src="http://studio.example/kv1.jpg">
            <img src="main_logo.png"><img src="main-thumb.jpg"><img src="chara/visual.jpg">
            <img src="assets/mv02.jpg"><meta property="og:image" content="/ogp.png">''')
        self.assertFalse(parser.candidates(dict(jp='作品テスト')))
        self.assertFalse(parser.candidates(dict(jp='別の作品')))
        self.assertEqual(parser.candidates(dict(jp='作品テスト 第2期')),
                         ['https://studio.example/season2/assets/mv02.jpg'])

    def test_choose_wide_poster_before_unlabelled_visuals_and_teasers(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img src="visual.jpg"><img src="teaser-kv.jpg">
            <picture class="key-visual"><img src="release.jpg"></picture>
            <img src="official_poster_wide.webp">
            <img src="promo.jpg" alt="メインビジュアル">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'official_poster_wide.webp',page+'release.jpg'])

    def test_episode_stills_do_not_count_as_posters(self):
        page = 'https://visual.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <meta property="og:image" content="/ogp.jpg">
            <img src="shot.jpg?file=keyvisual">
            <img src="/story/visual_01.jpg"><img src="/episode/02/kv.jpg">
            <img src="/art/kv_ep04_CAP009.jpg"><img src="/titspot/kv.jpg">
            <img src="/assets/%73tills/mv.jpg"><img src="/kv.jpg?partId=995">
            <img src="/main.jpg" alt="第４話 先行場面カット">
            <div class="p-story"><picture><img src="mv01.jpg"></picture></div>
            <img src="poster_real.jpg" alt="公式ポスター">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')), [page+'poster_real.jpg'])

    def test_social_preview_requires_a_poster_label(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <meta property="og:image" content="/share.jpg">
            <meta property="og:image:alt" content="TVアニメ 作品テスト 横版ポスター">
            <meta property="og:image" content="/video/poster-trailer.jpg">
            <meta property="og:image" content="/unlabelled.jpg">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')), [page+'share.jpg'])

    def test_desktop_source_uses_the_large_poster_without_episode_art_or_player_images(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img src="teaser.jpg" alt="ティザービジュアル">
            <img src="poster.jpg" width="1300" height="1950">
            <picture class="keyvisual">
                <source srcset="kv_pc.jpg 640w, kv_pc_2x.jpg 2400w, kv_pc_mid.jpg 1024w">
                <img src="tiny.jpg" alt="背景">
            </picture>
            <img data-src="art.jpg" width="2000" height="1125" alt="主视觉">
            <div class="p-video"><img src="kv_wide.jpg"></div>
            <div data-youtube="id"><img src="poster_wide.png"></div>
            <a href="//youtu.be/video-id"><img src="poster_16x9.jpg"></a>
            <a href="/episode/01"><img src="poster_landscape.jpg"></a>
            <video><source srcset="poster_wide.webp 2400w"></video>
            <img src="key_art_wide.jpg" aria-label="第十二話 先行カット">
            <img src="wide_poster.jpg" title="剧情截图">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')), [page+'art.jpg', page+'kv_pc_2x.jpg'])

    def test_no_video_stills_even_on_a_matching_title_page(self):
        for path in ('/titspot/series.jpg', '/s01e03/visual.jpg', '/video/kv.jpg', '/main_pv2.jpg',
                     '/PV/screen_cap_01.png', '/episode01/key-visual.webp', '/%73tory/poster.jpg',
                     '/keyvisual.jpg?episodeId=4', '/先行場面カット/kv.jpg', '/海报_第２话.jpg'):
            with self.subTest(path=path):
                self.assertTrue(scene_art.Visuals.still('https://studio.example'+path))
        self.assertTrue(scene_art.Visuals.still('https://i.ytimg.com/vi/test/maxresdefault.jpg'))
        self.assertTrue(scene_art.Visuals.still('https://image2.b-ch.com/ttl2/8023/8023001a.jpg'))
        self.assertFalse(scene_art.Visuals.still('https://image2.b-ch.com/fix/5558h.png'))
        for url in ('https://linkvod.myjcom.jp/video/sr00003533?type=series',
                    'https://anime.fate-go.us/ep7-tv/assets/kv.jpg',
                    'https://m.media-amazon.com/images/S/pv-target-images/cover.jpg'):
            with self.subTest(url=url):
                self.assertFalse(scene_art.Visuals.still(url))
        parser = scene_art.Visuals('https://studio.example/episodes/2/')
        parser.feed('<title>作品テスト</title><img src="/images/kv.jpg">')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')), [])

    def test_uuid_directories_are_not_ending_credits(self):
        url = 'https://studio.example/v4/f7/ed/56/f7ed56f1-57d4-ccff-319d-03aac3faab48/cover.jpg'
        self.assertFalse(scene_art.Visuals.still(url))
        self.assertTrue(scene_art.Visuals.still(url.replace('f7ed56f1', 'abc12345')))
        self.assertTrue(scene_art.Visuals.still(url.replace('cover.jpg', 'ed/visual.jpg')))
        self.assertTrue(scene_art.Visuals.still(url+'?partId=124'))

    def test_supported_image_headers(self):
        self.assertEqual(scene_art.dimensions(jpeg()), (1200, 1200))
        png = (b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'+(1800).to_bytes(4)
               +(2010).to_bytes(4)+b'IEND\xaeB\x60\x82')
        self.assertEqual(scene_art.dimensions(png), (1800, 2010))
        for kind, payload in [
            (b'VP8X', b'\0'*4+(1599).to_bytes(3, 'little')+(899).to_bytes(3, 'little')),
            (b'VP8 ', b'\0'*3+b'\x9d\x01\x2a'+(1600).to_bytes(2, 'little')+(900).to_bytes(2, 'little')),
            (b'VP8L', b'\x2f'+((899 << 14) + 1599).to_bytes(4, 'little')),
        ]:
            data = b'WEBP'+kind+len(payload).to_bytes(4, 'little')+payload
            image = b'RIFF'+len(data).to_bytes(4, 'little')+data
            self.assertEqual(scene_art.dimensions(image), (1600, 900))
        for bad in [b'html', jpeg()[:-1], b'\xff\xd8\xff\xd9', png[:-4], image[:-1]]:
            with self.assertRaises(ValueError):
                scene_art.dimensions(bad)

    def test_layered_visual_uses_complete_illustration_not_first_background(self):
        # The two JPEGs on this page have identical dimensions and generic names.
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title><meta property="og:image" content="/ogp.jpg">
            <section class="p-kv" data-kv-current="2">
              <div class="p-kv__bg"><div><picture>
                <source srcset="main_visual01_pc.webp"><img src="main_visual01_pc.jpg">
              </picture></div><img src="main_visual02_pc.png"></div>
              <div class="p-kv__character">
                <div class="p-kv__character-item"><img src="main_visual03_pc.png"></div>
                <div class="p-kv__character-img"><picture>
                  <source srcset="main_visual02_sp.jpg"><img src="main_visual02_pc.jpg">
                </picture></div>
              </div>
              <div class="p-kv__star"><img src="main_visual07_pc.png"></div>
              <button><img src="visual_change_btn_icon.png"></button>
            </section>''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'main_visual02_pc.jpg'])

    def test_rejects_decorative_visuals_without_losing_the_next_picture(self):
        parser = scene_art.Visuals('https://studio.example/')
        parser.feed('''<title>作品テスト</title>
            <meta property="og:image" content="/kv_bg.jpg">
            <img src="visual-bg02.png"><img src="visual_btn.png">
            <picture id="MAIN-background"><source srcset="kv01.webp"/></picture>
            <div class="mv__effect"><br><img src="mv01.png"></div>
            <img class="visual__overlay" src="kv02.webp">
            <div class="main-visual"><picture><img src="visual01.jpg"></picture></div>''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         ['https://studio.example/visual01.jpg'])

    def test_layer_prefixes_and_movie_promotions_on_a_tv_site(self):
        page = 'https://movie.studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img src="img_kv_back.jpg"><img src="re_visual_left.png">
            <img src="re_visual_right.png"><img src="gridman_movie_visual.jpg">
            <img src="mugenjyohen_movie/assets/kv_7_1.jpg">
            <img src="kv-cinema2.webp"><img src="tv/visual01.jpg?movie=2">''')
        for kind in ('TV','ONA'):
            self.assertEqual(parser.candidates(dict(jp='作品テスト',type=kind)),
                             [page+'tv/visual01.jpg?movie=2'])
        self.assertEqual(parser.candidates(dict(jp='作品テスト',type='剧场版')),
                         [page+'gridman_movie_visual.jpg', page+'mugenjyohen_movie/assets/kv_7_1.jpg'])

    def test_sharing_a_homepage_does_not_allow_another_seasons_art(self):
        for digest, owner in scene_art.VISUAL_OWNERS.items():
            with self.subTest(owner=owner):
                self.assertIn(owner,server.CAT)
                self.assertRegex(digest, r'^[0-9a-f]{64}$')
                self.assertTrue(scene_art.belongs_to(owner,digest))
                self.assertFalse(scene_art.belongs_to('unrelated',digest))
        for earlier in ('10278','23681'):
            self.assertFalse(scene_art.belongs_to(earlier,
                'a6a832e9bfc850a10759aa52d3c5916e77d4b4d0fa140fbc7f072a79f3eb124c'))

    def test_old_movie_images_only_belong_to_the_correct_entry(self):
        for tv, film, digest in (
                ('218712','410936','609991fa1ed6a1dc1626c6304737c9b341c66d5443d7f6c5091e032e89119ad0'),
                ('245665','501958','d71ee61c40d5299339e4118d392d6c8d8d8061026fdf20ced1007383af60985a'),
                ('437502','494044','32fd2ce4d5866875613e0a9c23b20cb9f92c49fe7e2ceec16f5a6debbeb4c6fc')):
            self.assertFalse(scene_art.belongs_to(tv,digest))
            self.assertTrue(scene_art.belongs_to(film,digest))

    def test_mainvisual_folder_can_also_contain_dates_and_titles(self):
        parser = scene_art.Visuals('https://studio.example/')
        parser.feed('''<title>作品テスト</title>
            <img data-src="/mainvisual/txt_year.png" alt="2027.01">
            <img src="/mainvisual/txt_prod.png"><img src="/mainvisual/ttl.png">
            <div class="mv__onair"><img src="/visual/01.png"></div>
            <img src="/visual/visual3_title.png">
            <div class="visualLayer -visual1_cA"><img src="visual1_cA.png"></div>
            <img src="vs2_chara.png" alt="キービジュアル"><img src="visual_1.jpg" alt="背景">
            <img src="/mainvisual/visual.png?year=2027">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         ['https://studio.example/mainvisual/visual.png?year=2027'])

    def test_placeholders_and_video_thumbnails_do_not_displace_the_real_visual(self):
        page = 'https://studio.example/'
        for name in ('fv_kv01_blank.png', 'visual-placeholder.webp', 'mv_dummy02.jpg',
                     'kv.SPACER.png', 'mv-thum_16.jpg', 'visual_thumb.jpg', 'kv-thumbnail3.webp'):
            with self.subTest(name=name):
                parser = scene_art.Visuals(page)
                parser.feed(f'''<title>作品テスト</title>
                    <meta property="og:image" content="/{name}">
                    <picture><source srcset="{name}"><img src="{name}"></picture>
                    <img src="visual01.jpg">''')
                self.assertEqual(parser.candidates(dict(jp='作品テスト')), [page+'visual01.jpg'])

    def test_placeholder_class_scope_and_short_thumbnail_token_boundaries(self):
        page = 'https://blank.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <div class="p-kv__placeholder"><picture><img src="visual01.jpg"></picture></div>
            <div class="movie-thum"><img src="mv02.jpg"></div>
            <img class="kv__blank" src="kv03.png">
            <img src="/thumbnail/visual04.jpg"><img src="/thumbs/kv05.webp">
            <section class="blanket"><img src="visual_blanket.jpg?mode=blank"></section>
            <img src="kv_thumbelina.webp">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'visual_blanket.jpg?mode=blank', page+'kv_thumbelina.webp'])

    def test_standalone_slogan_is_not_a_completed_visual_with_a_slogan(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img class="p-Fv__catch-2" src="/fv/catch.webp">
            <img src="/fv/tagline_1_pc.png">
            <img src="/fv/kv03_catch.jpg"><img src="/fv/kv04.jpg">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'fv/kv03_catch.jpg', page+'fv/kv04.jpg'])

    def test_promo_video_and_sequel_news_are_not_main_visuals(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img class="fit" src="./assets/movie/dance-mv.webp">
            <source srcset="/images/fv/popup/webp/news_20240624.webp">
            <img alt="三幕決定" src="/images/fv/popup/news_20240624.jpg">
            <img src="/images/fv/fv_003_pc.png"><img src="/movie/kv.jpg">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'images/fv/fv_003_pc.png', page+'movie/kv.jpg'])

    def test_shared_movie_site_does_not_use_a_later_subtitled_film(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>『映画 ギヴン 海へ』公式サイト｜2024/9/20公開</title>
            <img src="main_kv.jpg">''')
        self.assertFalse(parser.candidates(dict(jp='映画 ギヴン',type='剧场版')))
        self.assertEqual(parser.candidates(dict(jp='映画 ギヴン 海へ',type='剧场版')),
                         [page+'main_kv.jpg'])

    def test_unmarked_sequel_numbers_and_special_edits_only_match_the_new_release(self):
        page = 'https://studio.example/'
        for title, name, sequel in [('TVアニメ『神達に拾われた男２』','神達に拾われた男','神達に拾われた男2'),
                                    ('「作品テスト 4さつめ」公式','作品テスト','作品テスト 4さつめ'),
                                    ('「作品テスト」特別編集版','作品テスト','作品テスト 特別編集版')]:
            with self.subTest(title=title):
                parser = scene_art.Visuals(page)
                parser.feed(f'<title>{title}</title><img src="kv.jpg">')
                self.assertFalse(parser.candidates(dict(jp=name)))
                self.assertTrue(parser.candidates(dict(jp=sequel)))

    def test_genuine_double_feature_can_share_art_and_svg_titles_do_not_affect_matching(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>同時上映『映画 作品テスト』『劇場版 別作品』</title>
            <svg><title>映画 作品テスト 第2期</title></svg><img src="visual.jpg">''')
        for name in ('映画 作品テスト','劇場版 別作品'):
            self.assertEqual(parser.candidates(dict(jp=name,type='剧场版')), [page+'visual.jpg'])

    def test_shared_social_preview_is_only_valid_for_its_reviewed_season(self):
        digest = '9c2a84f8fb7f54fbd2da0e1f954b790a7dfdab0fd5058f0c38323bfa10e0b6df'
        self.assertTrue(scene_art.belongs_to('425936',digest))
        for key in ('303551','334921','382137'):
            self.assertFalse(scene_art.belongs_to(key,digest))
            self.assertTrue(scene_art.belongs_to(key,sha256(jpeg()).hexdigest()))

    def test_archive_listing_is_not_an_official_artwork_page(self):
        with patch.object(scene_art,'fetch') as fetch:
            self.assertEqual(scene_art.candidates('https://web.archive.org/web/*/old.example/',dict(jp='作品テスト')),[])
        fetch.assert_not_called()

    def test_animated_scene_characters_and_video_links_do_not_hide_complete_visuals(self):
        page = 'https://studio.example/'
        self.assertFalse(scene_art.Visuals.decorative(page+'visual1_layer-o.png'))
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img class="scene scene--visual1 js-preload" src="visual_09_1.jpg">
            <a href="https://www.youtube.com/embed/video"><img src="movie/mv-ln.jpg"></a>
            <div class="thm"><img src="mv01.jpg"></div>
            <p class="fv__vs2Layer --domina"><picture><img src="visual/vs2_domina.png"></picture></p>
            <img src="assets/images/2024_mv_char01.png"><img src="kv_char_1.png">
            <img src="2024_mv_catch01.png"><img src="mv_bnr@2x.png">
            <div class="kvParts"><img src="kv_reiki.png"><img src="kv_door.png"></div>
            <img src="kv_moni_t.png"><img src="kv_moni_u.png">
            <img src="top-visual/chr6.png"><img src="assets/movie/mv-ed-msc.jpg">
            <img src="assets/movie/mv-op.jpg">
            <img src="keyvisual_back.jpg"><img src="keyvisual_middle.png">
            <img src="keyvisual_flont.png"><img src="keyvisual_front.png">
            <img src="visual/mv3_p1.png"><img src="visual/mv3_p2.png">
            <img src="visual/mv2.jpg"><img src="kv03_catch.jpg">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'visual/mv2.jpg', page+'kv03_catch.jpg'])

    def test_main_visual_precedes_the_numbered_release_date_and_logo(self):
        page = 'https://studio.example/'
        parser = scene_art.Visuals(page)
        parser.feed('''<title>作品テスト</title>
            <img src="img_fv_03.png" alt="TVアニメ化決定！2025年放送">
            <img src="img_fv_02.png" alt="作品テスト">
            <img class="fv__main" src="img_fv_01.jpg">
            <img class="fv__main next" src="img_fv_02.jpg">''')
        self.assertEqual(parser.candidates(dict(jp='作品テスト')),
                         [page+'img_fv_01.jpg', page+'img_fv_02.jpg'])


class SceneTest(unittest.TestCase):
    title = 'FX戦士くるみちゃん'
    url = 'https://fxkurumi-info.com/assets/img/top/visual/visual1.jpg'
    page = ('''<title>TVアニメ「FX戦士くるみちゃん」公式サイト</title>
            <meta property="og:image" content="/og.jpg">
            <source srcset="./assets/img/top/visual/visual1.webp" type="image/webp">
            <img src="./assets/img/top/visual/visual1.jpg" alt="ビジュアル">''').encode()

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(posters, 'ORIGINALS', self.root))
        self.enterContext(patch.object(scene_art, 'retry_after', {}))
        self.enterContext(patch.object(series, 'CACHE', self.root))
        self.enterContext(patch.object(series.bangumi, 'read_url', side_effect=OSError('offline')))
        self.item = dict(id='622288', pic='', jp=self.title, year=2026)
        self.catalog = {'622288': self.item}
        self.worker = preload.Preloader(self.catalog, lambda:None)
        self.enterContext(patch.multiple(server, CAT=self.catalog, auto_covers=self.worker, NEXT_CHECK=float('inf')))
        self.fetch = self.enterContext(patch.object(scene_art, 'fetch', side_effect=self.source))
        self.path = self.root/'622288.scene'
        self.image = jpeg()

    def source(self, url, limit, etag=''):
        if url == 'https://fxkurumi-info.com/':
            return self.page, ''
        return self.image, '"test"'

    def expire(self):
        os.utime(self.path, (1, 1))

    def test_stored_episode_still_is_ignored_without_removing_the_file(self):
        digest = sha256(self.image).hexdigest()
        for source in ('page', 'url'):
            with self.subTest(source=source):
                meta = dict(page='https://studio.example/', url=self.url,
                            w=1200, h=1200, sha256=digest)
                meta[source] = 'https://studio.example/titspot/kv.jpg'
                record = json.dumps(meta).encode()+b'\n'+self.image
                self.path.write_bytes(record)
                self.assertEqual(scene_art.catalog_entry(self.path), {})
                self.assertIsNone(scene_art.cached('622288', digest[:16]))
                self.assertEqual(self.path.read_bytes(), record)
        self.fetch.assert_not_called()

    def test_new_subject_uses_its_own_bangumi_site(self):
        data = dict(id=123, type=2, infobox=[{'key':'官方网站','value':'https://fxkurumi-info.com/'}])
        with patch.object(series.bangumi, 'read_url', return_value=json.dumps(data).encode()) as get:
            info = scene_art.refresh(dict(self.item, id='123'))
            self.assertEqual(info['w'], 1200)
            get.assert_called_once_with('https://api.bgm.tv/v0/subjects/123', timeout=8)

    def test_moved_site_uses_current_subject_and_still_checks_the_title(self):
        def moved(url, *args):
            if url == 'https://fxkurumi-info.com/':
                return b'<title>Different show</title>', ''
            if url == 'https://studio.example/new/':
                return self.page, ''
            return self.image, ''
        self.fetch.side_effect = moved
        with patch.object(series, 'get', return_value={'officialSite':'https://studio.example/new/'}):
            self.assertEqual(scene_art.refresh(self.item)['w'], 1200)
        meta, _ = scene_art.read(self.path)
        self.assertEqual(meta['url'], 'https://studio.example/new/assets/img/top/visual/visual1.jpg')

    def test_legacy_subject_site_only_uses_the_same_https_site(self):
        item = dict(self.item,id='123')
        with patch.dict(scene_art.SITES,{},clear=True), \
                patch.object(series,'get',return_value={'officialSite':'http://fxkurumi-info.com/'}):
            self.assertTrue(scene_art.refresh(item))
        self.assertEqual([call.args[0] for call in self.fetch.call_args_list],
                         ['https://fxkurumi-info.com/', self.url])
        meta = scene_art.read(self.root/'123.scene',header_only=True)
        self.assertEqual(meta['page'],'https://fxkurumi-info.com/')

    def test_failed_legacy_tls_probe_never_falls_back_to_http_or_another_host(self):
        self.fetch.side_effect = ssl.SSLCertVerificationError()
        with patch.dict(scene_art.SITES,{},clear=True), \
                patch.object(series,'get',return_value={'officialSite':'http://old.example/tv/show/'}):
            self.assertFalse(scene_art.refresh(dict(self.item,id='123')))
        self.fetch.assert_called_once_with('https://old.example/tv/show/',scene_art.MAX_PAGE)
        self.assertFalse((self.root/'123.scene').exists())

    def test_legacy_site_keeps_origin_and_title_checks(self):
        with patch.dict(scene_art.SITES,{},clear=True), patch.object(series,'get') as subject:
            for n, url in enumerate(('http://localhost/', 'http://127.0.0.1/',
                                     'http://u@host.example/', 'http://host.example:8080/'),1):
                subject.return_value = dict(officialSite=url)
                self.assertFalse(scene_art.refresh(dict(self.item,id=str(n))))
            self.fetch.assert_not_called()
            subject.return_value = dict(officialSite='http://studio.example/another/')
            self.fetch.side_effect = [(b'<title>Another series</title><img src="kv.jpg">','')]
            self.assertFalse(scene_art.refresh(dict(self.item,id='5')))
            self.fetch.assert_called_once()

    def test_concurrent_lookup_is_single_flight_and_checks_an_unchanged_image(self):
        with ThreadPoolExecutor(4) as executor:
            results = list(executor.map(scene_art.refresh, [self.item]*4))
        self.assertEqual(self.fetch.call_count, 2)
        self.assertTrue(all(r == results[0] for r in results))
        old, image = scene_art.read(self.path)
        self.assertEqual(old['url'], self.url)
        self.assertEqual(image, self.image)
        self.assertEqual(old['sha256'], sha256(self.image).hexdigest())
        self.expire()
        self.fetch.side_effect = [(self.page, ''), (None, '"test"')]
        self.assertEqual(scene_art.refresh(self.item), results[0])
        self.fetch.assert_called_with(self.url, scene_art.MAX_IMAGE, '"test"')
        self.assertEqual(scene_art.refresh(self.item), results[0])
        self.assertEqual(self.fetch.call_count, 4)

    def test_new_url_swaps_versions_only_after_validating_content(self):
        old = scene_art.refresh(self.item)
        for bad in (jpeg(480,678), jpeg(1000,1000), jpeg(1920,400), jpeg(9000,9000), b'partial'):
            self.expire()
            scene_art.retry_after.clear()
            self.image = bad
            self.assertEqual(scene_art.refresh(self.item), old)
            self.assertEqual(scene_art.cached('622288', old['version']), jpeg())
        self.expire()
        scene_art.retry_after.clear()
        self.page = self.page.replace(b'visual1', b'visual2')
        self.image = jpeg(1920,1080)
        new = scene_art.refresh(self.item)
        self.fetch.assert_called_with(self.url.replace('visual1','visual2'), scene_art.MAX_IMAGE, '')
        self.assertNotEqual(old['version'], new['version'])
        self.assertEqual(scene_art.cached('622288', new['version']), self.image)
        self.assertIsNone(scene_art.cached('622288', old['version']))
        self.expire()
        self.fetch.side_effect = TimeoutError()
        for _ in range(2):
            self.assertEqual(scene_art.refresh(self.item), new)
        self.assertEqual(scene_art.cached('622288', new['version']), self.image)

    def test_catalog_reuses_only_unchanged_positive_headers(self):
        info = scene_art.refresh(self.item)
        with patch.object(scene_art, 'read', wraps=scene_art.read) as read:
            first = scene_art.catalog_entry(self.path)
            self.assertEqual(first['sceneArt'], info)
            first['sceneArt'].clear()
            self.assertEqual(scene_art.catalog_entry(self.path)['sceneArt'], info)
            read.assert_called_once()
            self.expire()
            self.assertEqual(scene_art.catalog_entry(self.path)['nextSceneCheck'], (1+scene_art.WEEK)*1000)
            self.assertEqual(read.call_count, 2)
            self.path.unlink()
            self.assertEqual(scene_art.catalog_entry(self.path), {})
            self.path.write_bytes(b'incomplete')
            for _ in range(2):
                self.assertEqual(scene_art.catalog_entry(self.path), {})
            self.assertEqual(read.call_count, 4)

    def test_missing_and_invalid_sites_back_off_without_writing_a_photo(self):
        self.page = self.page.replace(self.title.encode(), b'other title')
        for _ in range(2):
            self.assertFalse(scene_art.refresh(self.item))
        self.fetch.assert_called_once()
        self.assertFalse(self.path.exists())

    def test_saved_high_resolution_poster_is_not_replaced_with_a_lower_resolution_scene(self):
        poster = self.root/'622288.jpg'
        poster.write_bytes(jpeg(1800, 2600))
        self.assertFalse(scene_art.refresh(self.item))
        self.assertFalse(self.path.exists())
        scene_art.retry_after.clear()
        poster.write_bytes(jpeg(480, 678))
        self.assertEqual(scene_art.refresh(self.item)['w'], 1200)
        self.assertEqual(poster.read_bytes(), jpeg(480, 678))

    def test_cached_background_is_skipped_immediately_even_if_larger_and_fresh(self):
        background = jpeg(2800, 3940)
        digest = sha256(background).hexdigest()
        meta = dict(url=self.url, w=2800, h=3940, sha256=digest)
        self.path.write_bytes(json.dumps(meta).encode()+b'\n'+background)
        with patch.object(scene_art, 'REJECTED_LAYERS', {digest}):
            self.assertFalse(scene_art.catalog_entry(self.path))
            self.assertIsNone(scene_art.cached('622288', digest[:16]))
            self.image = background
            self.assertFalse(scene_art.refresh(self.item))
            self.assertEqual(self.path.read_bytes().split(b'\n', 1)[1], background)
            scene_art.retry_after.clear()
            self.image = jpeg()
            info = scene_art.refresh(self.item)
            self.assertEqual(scene_art.cached('622288', info['version']), self.image)
            self.assertEqual(scene_art.catalog_entry(self.path)['sceneArt'], info)

    def test_cached_placeholders_and_movie_thumbnails_are_not_advertised(self):
        digest = sha256(self.image).hexdigest()
        for key, name in [('609175', 'fv_kv01_blank.png'), ('590353', 'mv-thum_16.jpg'),
                          ('389156', 'catch.webp'), ('449562', 'assets/movie/dance-mv.webp'),
                          ('350235', 'images/fv/popup/news_20240624.jpg')]:
            with self.subTest(key=key):
                path = self.root/(key+'.scene')
                meta = dict(page='https://studio.example/', url='https://studio.example/'+name,
                            w=1200, h=1200, sha256=digest)
                path.write_bytes(json.dumps(meta).encode()+b'\n'+self.image)
                self.assertFalse(scene_art.catalog_entry(path))
                self.assertIsNone(scene_art.cached(key, digest[:16]))
        self.fetch.assert_not_called()

    def test_verified_overlays_and_title_cards_are_ignored_even_on_a_fresh_cache(self):
        samples = [
            ('708167', 'kv_mera.CYBWNV9S.png', '4a0f2bd5e72a999a0c712e2669e577373552290024f5640fd97505dca900129b'),
            ('464593', 'ogpimg.webp', '42fb05dbf7824990aceca6eef5fff727e8714c05a9a83ba18ec61ce729f2c4fe'),
            ('504591', 'img_fv_02.png', '87f329b0696722d832f13c55c9101c7b52b55f0e39947f1d313a519a54cf219f'),
            ('334495', 'main.jpg', '25817cdc8c3619fe12b468a80e7cd1bba8649504b988b90ce369da52638a3c83'),
        ]
        for key, name, digest in samples:
            with self.subTest(key=key):
                self.assert_asset_replaced(key, name, digest)
        self.fetch.assert_not_called()

    def assert_asset_replaced(self, key, name, digest):
        path = self.root/(key+'.scene')
        self.assertIn(digest, scene_art.REJECTED_LAYERS)
        meta = dict(page='https://studio.example/', url='https://studio.example/'+name,
                    w=2576, h=1866, sha256=digest)
        # The catalog checks the recorded digest before reading the artwork.
        replacement = jpeg(2576, 1866)
        path.write_bytes(json.dumps(meta).encode()+b'\n'+replacement)
        self.assertFalse(scene_art.catalog_entry(path))
        meta['sha256'] = sha256(replacement).hexdigest()
        path.write_bytes(json.dumps(meta).encode()+b'\n'+replacement)
        self.assertTrue(scene_art.catalog_entry(path))
        self.assertEqual(scene_art.cached(key, meta['sha256'][:16]), replacement)

    def test_clear_during_download_prevents_repopulating_cache(self):
        @cache_management.image_request
        def lookup():
            return scene_art.refresh(self.item)
        def clear(url, *args):
            if url == self.url:
                cache_management.manage(self.worker, dict(action='clear', scope='originals'))
            return self.source(url, *args)
        self.fetch.side_effect = clear
        self.assertFalse(lookup())
        self.assertFalse(self.path.exists())

    def http_getter(self):
        http = self.enterContext(server.LocalServer(('127.0.0.1',0), server.Handler))
        thread = threading.Thread(target=http.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)
        def get(path, **headers):
            client = HTTPConnection('127.0.0.1', http.server_port, timeout=3)
            try:
                client.request('GET', path, headers=headers)
                response = client.getresponse()
                if path.startswith('/api/artwork/'):
                    self.assertEqual(response.getheader('Cache-Control'),'no-store')
                return response.status, response.read()
            finally:
                client.close()
        return get

    def test_local_artwork_sees_new_files_and_never_triggers_external_requests(self):
        get = self.http_getter()
        self.worker.set_paused(True)
        self.worker.hd.enabled = False
        endpoint = '/api/artwork/622288'
        for path in ('/api/artwork/', '/api/artwork/unknown', '/api/artwork/../622288',
                     '/api/artwork/%2e%2e%2f622288', endpoint+'/more'):
            self.assertEqual(get(path)[0],404)
        self.assertEqual(get(endpoint+'?url=https://example.com'),(200,b'{}'))
        self.assertEqual(get(endpoint+'?preload=1'),(200,b'{}'))
        original = self.path.with_suffix('.jpg')
        reviewed = self.path.with_suffix('.hero')
        original.write_bytes(b'')
        self.assertEqual(get(endpoint),(200,b'{}'))
        original.write_bytes(self.image)
        reviewed.write_bytes(self.image)
        meta = dict(page='https://studio.example/', url=self.url,
                    w=1200, h=1200, sha256=sha256(self.image).hexdigest())
        self.path.write_bytes(json.dumps(meta).encode()+b'\n'+self.image)
        self.expire()
        before = self.path.stat().st_mtime_ns
        with patch.dict(server.hero_art.ART,{'622288':meta}), \
                patch.object(server.hero_art,'get',side_effect=AssertionError('Unexpected key art')), \
                patch.object(posters,'cover',side_effect=AssertionError('Unexpected poster')), \
                patch.object(series,'get',side_effect=AssertionError('Unexpected subject')):
            status, body = get(endpoint)
            self.assertEqual(status,200)
            info = json.loads(body)
            self.assertEqual(info,dict(scene_art.catalog_entry(self.path),cachedOriginal=True,cachedKeyArt=True))
            self.assertEqual(info['sceneArt'],scene_art.describe(meta))
            self.assertLess(info['nextSceneCheck'],time.time()*1000)
            self.assertEqual(before,self.path.stat().st_mtime_ns)
            self.assertNotIn(b'https://',body)
            self.assertNotIn('cachedOriginal',self.item)
            original.unlink()
            reviewed.unlink()
            self.path.unlink()
            self.assertEqual(get(endpoint),(200,b'{}'))
        self.fetch.assert_not_called()

    def test_local_artwork_supports_supplementary_ids_and_ignores_old_placeholder(self):
        get = self.http_getter()
        key = 'tmdbtv-123-season-3'
        self.catalog[key] = dict(self.item,id=key)
        path = self.root/(key+'.scene')
        meta = dict(page='https://studio.example/', url='https://studio.example/fv_blank.png',
                    w=1200,h=1200,sha256=sha256(self.image).hexdigest())
        path.write_bytes(json.dumps(meta).encode()+b'\n'+self.image)
        self.assertEqual(get('/api/artwork/'+key),(200,b'{}'))
        meta['url'] = self.url
        path.write_bytes(json.dumps(meta).encode()+b'\n'+self.image)
        self.assertEqual(json.loads(get('/api/artwork/'+key)[1]),scene_art.catalog_entry(path))
        self.fetch.assert_not_called()

    def test_live_discovery_promotes_previous_miss_without_a_second_catalog_scan(self):
        get = self.http_getter()
        worker = self.worker.hd
        worker.loaded = True
        worker.records['622288'] = ['missing',int(time.time())+3600,'']
        self.assertEqual(worker.snapshot()['missing'],1)
        with patch.object(worker, 'inventory', side_effect=AssertionError('Unexpected disk scan')):
            response = json.loads(get('/api/scene/622288')[1])
            self.assertEqual(response['w'],1200)
            self.assertEqual(worker.snapshot()['cached'],1)
            self.assertEqual(worker.snapshot()['missing'],0)
            self.assertEqual(worker.snapshot()['checked'],1)
            get('/api/scene/622288')
            self.assertEqual(worker.dirty,1)
        worker.flush()
        self.assertEqual(preload.Preloader(self.catalog, lambda:None).hd.inventory(),[])

    def test_routes_catalog_cache_pause_and_clear(self):
        get = self.http_getter()
        def catalog_item():
            return json.loads(gzip.decompress(get('/api/catalog')[1]))[0]

        self.assertTrue(catalog_item()['hasOfficialSite'])
        self.assertNotIn('sceneArt', self.item)
        self.worker.set_paused(True)
        self.assertEqual(get('/api/scene/622288?preload=1')[0], 200)
        self.assertEqual(get('/api/scene/622288', **{'Sec-Fetch-Site':'cross-site'})[0], 403)
        for url in ('/api/scene/../622288','/scene/622288','/api/scene/999','/api/scene/?url=https://example.com'):
            self.assertEqual(get(url)[0], 404)
        self.fetch.assert_not_called()
        info = json.loads(get('/api/scene/622288?url=https://example.com')[1])
        self.assertEqual(catalog_item()['sceneArt'], info)
        self.assertGreater(catalog_item()['nextSceneCheck'], time.time() * 1000)
        self.expire()
        self.assertLess(catalog_item()['nextSceneCheck'], time.time() * 1000)
        self.assertNotIn('url', info)
        self.assertEqual(self.fetch.call_args_list[0].args[0], 'https://fxkurumi-info.com/')
        url = '/scene/622288?v='+info['version']
        self.assertEqual(get(url), (200, self.image))
        self.path.write_bytes(self.path.read_bytes()[:-5])
        self.assertEqual(get(url)[0], 404)
        self.assertEqual(json.loads(get('/api/scene/622288')[1]), info)
        self.assertEqual(get(url), (200, self.image))
        stats = cache_management.manage(self.worker)
        self.assertEqual(stats['usage']['originals']['count'], 1)
        cache_management.manage(self.worker, dict(action='clear', scope='originals'))
        self.assertFalse(self.path.exists())
        self.assertNotIn('sceneArt', catalog_item())
        self.assertEqual(get(url)[0], 404)
