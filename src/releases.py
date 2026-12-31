"""Search the public release feeds on demand. Never execute a download."""
import base64, re, json, time, threading, socket
from datetime import datetime, timedelta, timezone
from urllib.error import HTTPError, URLError
from http.client import HTTPException
import xml.etree.ElementTree as xml
from urllib.parse import urlencode, parse_qs, urlsplit
from email.utils import parsedate_to_datetime
from bangumi import read_url
import dmhy

CACHE={}
CACHE_LOCK=threading.Lock()
SLOTS=threading.BoundedSemaphore(6)
FEED_ERRORS=(OSError,ValueError,xml.ParseError,HTTPException)
DISPLAY_ZONE=timezone(timedelta(hours=8))

def error_code(exc):
    if isinstance(exc,HTTPError):return 'http_'+str(exc.code)
    if isinstance(exc,URLError):exc=exc.reason
    if isinstance(exc,socket.gaierror):return 'dns'
    if isinstance(exc,TimeoutError):return 'timeout'
    if isinstance(exc,(ValueError,xml.ParseError)):return 'format'
    return 'connection'

class SourceError(Exception):
    def __init__(self,direct,mirror):
        self.errors={'direct':error_code(direct),'mirror':error_code(mirror)}
        super().__init__(self.errors)

class MirrorRows(list):
    """Preserve the reason for switching sources even when the mirror is empty."""
    def __init__(self,rows,direct):
        super().__init__(rows)
        self.direct_error=error_code(direct)
        for row in self:
            row.update(mirror='garden',directError=self.direct_error)

SITES={
    'dmhy':dmhy.RSS,
    'mikan':'https://mikanani.me/RSS/Search?',
    'nyaa':'https://nyaa.si/?',
    'garden':'https://api.animes.garden/resources?',
}

def clean_magnet(url):
    if not isinstance(url,str) or not url.startswith('magnet:?'):return ''
    args=parse_qs(urlsplit(url).query)
    xt=next((t for t in args.get('xt',[]) if re.fullmatch(r'urn:btih:(?:[0-9a-f]{40}|[a-z2-7]{32})',t,re.I|re.ASCII)),None)
    if not xt:return ''
    # DMHY uses Base32 for the same info hash other feeds express in hex.
    info_hash=xt.split(':')[-1]
    if len(info_hash)==32:
        info_hash=base64.b32decode(info_hash.upper()).hex()
    pairs=[('xt','urn:btih:'+info_hash.lower())]
    if args.get('dn'):pairs.append(('dn',args['dn'][0][:280]))
    pairs.extend(('tr',t) for t in args.get('tr',[])[:6] if t.startswith(('https://','http://','udp://')) and len(t)<350)
    return 'magnet:?'+urlencode(pairs,safe=':')

def format_size(size):
    if isinstance(size,bool) or len(str(size))>32:return ''
    if not str(size).isdigit():return size or ''
    if not str(size).isascii() or len(str(size))>18:return ''
    if int(size)<=1:return ''  # DMHY uses length="1" when the size is unknown.
    m=int(size)/1048576
    return f'{m:.0f} MiB' if m<1024 else f'{m/1024:.2f} GiB'

def release_date(value):
    """Mikan's local timestamps, ISO UTC and RFC 2822 feeds share a display date."""
    if not isinstance(value,str) or not value:return ''
    try:
        try:
            stamp=datetime.fromisoformat(value)
            if stamp.tzinfo is None:stamp=stamp.replace(tzinfo=DISPLAY_ZONE)
        except ValueError:
            stamp=parsedate_to_datetime(value)
            if stamp.tzinfo is None:stamp=stamp.replace(tzinfo=timezone.utc)
        return stamp.astimezone(DISPLAY_ZONE).date().isoformat()
    except (TypeError,ValueError,OverflowError):
        return ''

def mikan_links(item,enclosure):
    # Both URLs carry the BTIH. A conflicting enclosure must not override the episode.
    episode=re.fullmatch(r'https?://mikanani\.me/Home/Episode/([0-9a-f]{40})/?(?:[?#].*)?',
                         item.findtext('link','').strip(),re.I|re.ASCII)
    torrent=re.fullmatch(r'(https?://mikanani\.me/Download/(?:[0-9]{8}/)?([0-9a-f]{40})\.torrent)(?:[?#].*)?',
                         enclosure.get('url','').strip(),re.I|re.ASCII)
    info_hash=episode[1] if episode else ''
    if torrent:
        info_hash=info_hash or torrent[2]
        if torrent[1].startswith('https://') and torrent[2].lower()==info_hash.lower():
            return info_hash,torrent[1]
    return info_hash,''

def nyaa_torrent(item):
    link=item.findtext('link','').strip()
    torrent=re.fullmatch(r'https://nyaa\.si/download/([0-9]+)\.torrent',link)
    guid=item.findtext('guid','').strip()
    if torrent and (not guid or guid=='https://nyaa.si/view/'+torrent[1]):return link
    return ''

def parse(site,body,provider=None):
    if site=='garden':
        doc=json.loads(body)
        if not isinstance(doc,dict) or not isinstance(doc.get('resources'),list) or doc.get('status','OK')!='OK':
            raise ValueError('Invalid AnimeGarden response')
        for it in doc['resources']:
            if not isinstance(it,dict) or not isinstance(it.get('title'),str) or not it['title'].strip():continue
            if provider and it.get('provider')!=provider:continue
            group=it.get('fansub') or ''
            if isinstance(group,dict):group=group.get('name','')
            date=it.get('date') or it.get('createdAt') or ''
            size=it.get('size')
            yield (it['title'].strip(),it.get('magnet'),format_size(size) if isinstance(size,(str,int)) else '',
                   release_date(date),group if isinstance(group,str) else '',it.get('provider'),'')
        return
    if site not in SITES or b'<!DOCTYPE' in body.upper():raise ValueError()
    root=xml.fromstring(body)
    if root.tag!='rss' or root.find('channel') is None:raise ValueError()
    for it in root.findall('./channel/item'):
        title=it.findtext('title','').strip()
        if not title:continue
        enclosure=it.find('enclosure')
        attrs=enclosure.attrib if enclosure is not None else {}
        torrent=''
        if site=='mikan':
            info_hash,torrent=mikan_links(it,attrs)
            if not info_hash:continue
            uri='magnet:?'+urlencode({'xt':'urn:btih:'+info_hash,'dn':title})
            size=format_size(attrs.get('length') or it.findtext('{*}torrent/{*}contentLength'))
            date=release_date(it.findtext('{*}torrent/{*}pubDate') or it.findtext('pubDate',''))
        else:
            if site=='dmhy':
                uri=attrs.get('url','')
                size=format_size(attrs.get('length'))
            else:
                torrent=nyaa_torrent(it)
                uri='magnet:?'+urlencode({'xt':'urn:btih:'+it.findtext('{*}infoHash',''),'dn':title,'tr':'http://nyaa.tracker.wf:7777/announce'})
                size=it.findtext('{*}size','')
            date=release_date(it.findtext('pubDate'))
        yield title,uri,size,date,'',site,torrent

def fetch_rows(site,url,provider=None):
    limit=9000000
    with SLOTS:
        try:
            body=read_url(url,timeout=8 if site=='dmhy' else 16,limit=limit)
        except OSError as exc:
            if site!='dmhy' or error_code(exc)!='dns':raise
            body=dmhy.retry_dns(url,limit)
    releases={}
    for title,uri,size,date,group,origin,torrent in parse(site,body,provider):
        magnet=clean_magnet(uri)
        if not magnet: continue
        key=magnet.split('&')[0]
        row=dict(title=title[:480],magnet=magnet,group=group,size=size,date=date)
        if torrent:row['torrent']=torrent
        if site=='garden' and origin=='dmhy':row['provider']='dmhy'
        if key in releases:
            # Keep DMHY's own title and metadata when another index lists the same hash.
            previous=releases[key]
            if previous.get('provider')=='dmhy' or not row.get('provider'):
                row,previous=previous,row
            for field in ('size','date','group','torrent'):
                if not row.get(field) and previous.get(field):row[field]=previous[field]
            if '&tr=' not in row['magnet'] and '&tr=' in previous['magnet']:
                row['magnet']=previous['magnet']
        releases[key]=row
    return sorted(releases.values(),key=lambda x:x['date'],reverse=True)

def search(site,a,custom='',refresh=False):
    if site not in SITES or len(custom)>100: raise ValueError()
    if site=='nyaa':
        term=custom or a.get('roman') or a['title']
        args=dict(page='rss',q=term,c='1_0',f=0)
    elif site=='dmhy':
        args=dict(keyword=custom or a['title'],sort_id=2)
    elif site=='mikan':
        args=dict(searchstr=custom or a['title'])
    else:args=dict(search=custom or a['title'],type='动画',pageSize=80)
    url=SITES[site]+urlencode(args)
    with CACHE_LOCK:
        cached=CACHE.get(url)
        if not refresh and cached and time.monotonic()<cached[0]:return cached[1]
    mirrored=False
    try:
        out=fetch_rows(site,url)
    except FEED_ERRORS as direct:
        if site!='dmhy':raise
        # A valid empty RSS feed is authoritative. Only fall back on a failed request.
        mirror=SITES['garden']+urlencode(dict(search=args['keyword'],type='动画',pageSize=80,provider='dmhy'))
        try:
            out=fetch_rows('garden',mirror,provider='dmhy')
        except FEED_ERRORS as secondary:
            raise SourceError(direct,secondary) from secondary
        out=MirrorRows(out,direct)
        mirrored=True
    with CACHE_LOCK:
        # A slow fallback must not replace a successful direct retry for the same title.
        latest=CACHE.get(url)
        now=time.monotonic()
        if mirrored and latest is not cached and latest and now<latest[0]:
            return latest[1]
        if url not in CACHE and len(CACHE)>=36:CACHE.pop(next(iter(CACHE)))
        CACHE[url]=(now+(90 if mirrored else 600),out)
    return out
