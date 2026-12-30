"""Offline coverage for the official RSS connection. No public DNS or downloads."""
import json
import socket
import unittest
from concurrent.futures import Future, ThreadPoolExecutor
from threading import Event
from unittest.mock import MagicMock, patch
from urllib.error import URLError, HTTPError
from urllib.parse import urlencode

import dmhy
import releases


class OriginTests(unittest.TestCase):
    def setUp(self):
        self.url = dmhy.RSS + urlencode({'keyword':'尼古喵喵', 'sort_id':2})
        self.record = dict(name='share.dmhy.org.', type=1, data='8.8.4.4', TTL=41)
        self.feed = b'<rss><channel><item><title>Example</title><enclosure url="magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"/></item></channel></rss>'
        self.enterContext(patch.object(releases, 'CACHE', {}))
        self.enterContext(patch.object(dmhy, '_cache', (0, ())))
        self.enterContext(patch.dict(dmhy.os.environ, ANITRACE_DMHY_DOH='1'))
        self.enterContext(patch.object(dmhy, 'getproxies', return_value={}))

    def test_official_rss_after_system_dns_error(self):
        with patch.object(releases, 'read_url', side_effect=URLError(socket.gaierror(11004, 'DNS'))) as normal, \
             patch.object(dmhy, '_resolve', return_value=('8.8.4.4','8.8.8.8')), \
             patch.object(dmhy, '_rss_at', side_effect=[TimeoutError(), self.feed]) as direct:
            rows = releases.search('dmhy', {'title':'尼古喵喵'})
            self.assertEqual(len(rows),1)
            self.assertNotIn('mirror', rows[0])
            self.assertEqual([c.args[0] for c in direct.call_args_list], ['8.8.4.4','8.8.8.8'])
            self.assertEqual(direct.call_args.args[1], self.url)
            normal.assert_called_once()
            self.assertEqual(normal.call_args.args[0], self.url)

    def test_dns_answer_scope_and_ttl(self):
        bad = [None, {}, dict(self.record, name='other.example.'), dict(self.record, type=5)]
        bad += [dict(self.record, data=x) for x in ('0.0.0.0','127.0.0.1','10.0.0.1',
                '169.254.1.1','192.168.1.1','224.0.0.1','::1','not-an-IP')]
        for doc in (None, {}, {'Status':2,'Answer':[self.record]},
                    {'Status':0,'TC':True,'Answer':[self.record]}, {'Status':0,'Answer':bad}):
            with self.assertRaises(ValueError):
                dmhy._public_addresses(doc)
        self.assertEqual(dmhy._public_addresses({'Status':0,'Answer':bad+[self.record]*2}),
                         (41, ('8.8.4.4',)))
        self.assertEqual(dmhy._public_addresses({'Status':0,'Answer':[dict(self.record, TTL=9999)]})[0],300)

    def test_overlapping_dns_failures_share_one_lookup_but_can_retry(self):
        started, joined = Event(), Event()

        class ObservedFuture(Future):
            def result(self, timeout=None):
                joined.set()
                return super().result(timeout=timeout)

        def unavailable(*args, **kwargs):
            started.set()
            self.assertTrue(joined.wait(3))
            raise TimeoutError('DNS unavailable')

        with patch.object(dmhy, 'Future', ObservedFuture), \
             patch.object(dmhy, 'HTTPSConnection', side_effect=unavailable) as dns, \
             ThreadPoolExecutor(1) as pool:
            first = pool.submit(dmhy._resolve)
            self.assertTrue(started.wait(3))
            with self.assertRaisesRegex(TimeoutError, 'DNS unavailable'):
                dmhy._resolve()
            with self.assertRaisesRegex(TimeoutError, 'DNS unavailable'):
                first.result(timeout=3)
            dns.assert_called_once()
            dns.side_effect = None
            response = dns.return_value.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps(dict(Status=0, Answer=[self.record])).encode()
            self.assertEqual(dmhy._resolve(), ('8.8.4.4',))
            self.assertEqual(dns.call_count, 2)

    def test_late_mirror_cannot_replace_a_direct_retry(self):
        started, finish = Event(), Event()
        item = {'title':'Example'}

        def source(url, **kwargs):
            if url.startswith(dmhy.RSS):
                if not started.is_set():
                    raise TimeoutError()
                return self.feed
            started.set()
            self.assertTrue(finish.wait(3))
            return json.dumps({'resources':[dict(title='Mirror', provider='dmhy',
                                magnet='magnet:?xt=urn:btih:'+'b'*40)]}).encode()

        with patch.object(releases, 'read_url', side_effect=source) as read, ThreadPoolExecutor(1) as pool:
            first = pool.submit(releases.search, 'dmhy', item)
            self.assertTrue(started.wait(3))
            fresh = releases.search('dmhy', item, refresh=True)
            finish.set()
            self.assertEqual(fresh[0]['title'], 'Example')
            self.assertEqual(first.result(timeout=3), fresh)
            self.assertEqual(releases.search('dmhy', item), fresh)
            self.assertEqual(read.call_count, 3)

    def test_resolver_never_receives_search_terms(self):
        with patch.object(dmhy,'HTTPSConnection') as dns, patch.object(dmhy.time,'monotonic',return_value=100) as clock:
            response = dns.return_value.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps(dict(Status=0, Answer=[self.record])).encode()
            self.assertEqual(dmhy._resolve(), ('8.8.4.4',))
            clock.return_value = 140
            self.assertEqual(dmhy._resolve(), ('8.8.4.4',))
            dns.assert_called_once()
            self.assertEqual(dns.call_args.args[0],'dns.google')
            method, target = dns.return_value.request.call_args.args
            self.assertEqual(method,'GET')
            self.assertIn('name=share.dmhy.org&type=A',target)
            self.assertNotIn('keyword',target)
            clock.return_value = 142
            dmhy._resolve()
            self.assertEqual(dns.call_count,2)

    def test_tls_uses_original_host_and_limits_body(self):
        context = MagicMock()
        with patch.object(dmhy,'HTTPSConnection') as factory, \
             patch.object(dmhy.ssl,'create_default_context',return_value=context), \
             patch.object(socket,'create_connection') as raw:
            http = factory.return_value
            response = http.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = self.feed
            self.assertEqual(dmhy._rss_at('8.8.4.4',self.url,3,1024),self.feed)
            raw.assert_called_once_with(('8.8.4.4',443), timeout=3)
            self.assertEqual(factory.call_args.args[0],dmhy.HOST)
            self.assertEqual(context.wrap_socket.call_args.kwargs['server_hostname'],dmhy.HOST)
            self.assertEqual(http.request.call_args.args, ('GET',self.url.removeprefix('https://'+dmhy.HOST)))
            with self.assertRaises(ValueError):
                dmhy._rss_at('8.8.4.4',self.url,3,10)
            response.status = 302
            with self.assertRaises(HTTPError):
                dmhy._rss_at('8.8.4.4',self.url,3,1024)

    def test_no_proxy_bypass_or_unrelated_requests(self):
        with patch.object(dmhy,'_resolve') as resolve:
            with self.assertRaises(ValueError):
                dmhy.retry_dns('https://example.org/',1000)
            with patch.object(dmhy,'getproxies',return_value={'https':'http://proxy.example.org'}), \
                 patch.object(dmhy,'proxy_bypass',return_value=False), self.assertRaises(socket.gaierror):
                dmhy.retry_dns(self.url,1000)
            with patch.dict(dmhy.os.environ,ANITRACE_DMHY_DOH='0'), self.assertRaises(socket.gaierror):
                dmhy.retry_dns(self.url,1000)
            with patch.object(releases,'read_url',side_effect=URLError(socket.gaierror())), self.assertRaises(URLError):
                releases.search('garden',{'title':'Sample'})
            resolve.assert_not_called()
