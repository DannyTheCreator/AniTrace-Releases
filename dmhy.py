"""Resolve DMHY's RSS host over HTTPS when local DNS has no usable answer."""
import ipaddress
import json
import os
import socket
import ssl
import threading
import time
from concurrent.futures import Future
from contextlib import closing
from http.client import HTTPSConnection, HTTPException
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

from bangumi import UA

HOST = 'share.dmhy.org'
RSS_PATH = '/topics/rss/rss.xml'
RSS = f'https://{HOST}{RSS_PATH}?'
# Only this fixed public name is sent to the resolver, never a search term.
DNS_PATH = f'/resolve?name={HOST}&type=A&edns_client_subnet=0.0.0.0%2F0'
_lock = threading.Lock()
_cache = (0, ())
_pending = None


def _public_addresses(doc):
    if (not isinstance(doc, dict) or doc.get('Status') != 0 or doc.get('TC')
            or not isinstance(doc.get('Answer'), list)):
        raise ValueError('No DNS answers')
    addresses = []
    ttl = 300
    for record in doc['Answer']:
        if not isinstance(record, dict) or record.get('type') != 1:
            continue
        if str(record.get('name', '')).lower().rstrip('.') != HOST:
            continue
        try:
            address = ipaddress.IPv4Address(str(record.get('data', '')))
        except ipaddress.AddressValueError:
            continue
        if not address.is_global or address.is_multicast or address.is_reserved:
            continue
        seconds = record.get('TTL', 0)
        ttl = min(ttl, seconds if type(seconds) is int else 0)
        if str(address) not in addresses:
            addresses.append(str(address))
    if not addresses:
        raise ValueError('No public DMHY address')
    return max(ttl, 0), tuple(addresses[:3])


def _resolve():
    global _cache, _pending
    with _lock:
        expires, addresses = _cache
        if time.monotonic() < expires:
            return addresses
        # Concurrent searches share this single hostname lookup, including failures.
        joining = _pending is not None
        if not joining:
            _pending = Future()
        pending = _pending
    if joining:
        return pending.result(timeout=6)
    try:
        with closing(HTTPSConnection('dns.google', timeout=6)) as dns:
            dns.request('GET', DNS_PATH, headers={'User-Agent': UA, 'Accept': 'application/dns-json'})
            with dns.getresponse() as response:
                if response.status != 200:
                    raise ValueError('DNS service unavailable')
                raw = response.read(65537)
                if len(raw) > 65536:
                    raise ValueError('Oversized DNS answer')
        ttl, addresses = _public_addresses(json.loads(raw))
        with _lock:
            _cache = time.monotonic() + ttl, addresses
        pending.set_result(addresses)
        return addresses
    except Exception as exc:
        pending.set_exception(exc)
        raise
    finally:
        with _lock:
            _pending = None


def _rss_at(address, url, timeout, limit):
    # Connect just this socket to the resolved address. The HTTP Host, SNI
    # and certificate check all use the official hostname.
    context = ssl.create_default_context()
    with closing(HTTPSConnection(HOST, timeout=timeout, context=context)) as http:
        with socket.create_connection((address, 443), timeout=timeout) as raw:
            http.sock = context.wrap_socket(raw, server_hostname=HOST)
            http.request('GET', RSS_PATH + '?' + urlsplit(url).query,
                         headers={'User-Agent': UA, 'Accept': 'application/rss+xml, application/xml'})
            with http.getresponse() as response:
                if response.status != 200:
                    raise HTTPError(url, response.status, response.reason, response.headers, None)
                body = response.read(limit + 1)
                if len(body) > limit:
                    raise ValueError('Oversized RSS response')
                return body


def retry_dns(url, limit):
    if not url.startswith(RSS):
        raise ValueError('Unexpected RSS URL')
    proxies = getproxies()
    if os.environ.get('ANITRACE_DMHY_DOH') == '0' or (
            (proxies.get('https') or proxies.get('all')) and not proxy_bypass(HOST)):
        raise socket.gaierror('Custom DNS disabled or proxy in use')
    deadline = time.monotonic() + 12
    try:
        addresses = _resolve()
    except (OSError, HTTPException, ValueError) as exc:
        raise socket.gaierror('Could not resolve DMHY') from exc
    for i, address in enumerate(addresses):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('DMHY connection timed out')
        try:
            return _rss_at(address, url, min(5, remaining), limit)
        except HTTPError:
            raise
        except (OSError, HTTPException):
            if i + 1 == len(addresses):
                raise
