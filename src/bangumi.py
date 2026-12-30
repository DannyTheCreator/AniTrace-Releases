import json, re, time, threading
from email.utils import parsedate_to_datetime
from html import unescape
from http.client import HTTPException, HTTPSConnection, IncompleteRead, RemoteDisconnected
from math import ceil
from queue import Empty, Full, LifoQueue
from urllib.error import HTTPError
from urllib.request import Request, getproxies, urlopen
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor

from app_info import APP_ID, USER_AGENT
from app_paths import BUNDLE as ROOT, cache_dir
import cache_management
INFO=cache_dir('bgm')
COVERS=cache_dir('covers')
UA=f'{USER_AGENT} (local anime library)'
API_UA=f'DannyTheCreator/{USER_AGENT} (https://github.com/DannyTheCreator/{APP_ID}-Releases)'
SLOTS=threading.BoundedSemaphore(3)
locks=[threading.Lock() for _ in range(97)]
cooldown=0
cooldown_lock=threading.Lock()
image_connections=LifoQueue(maxsize=8)

def write(path,content):
    tmp=path.with_suffix('.%s.tmp'%threading.get_ident())
    tmp.write_bytes(content)
    tmp.replace(path)

def read_limited(response,limit):
    length=getattr(response,'length',None)
    if length is not None and length>limit:raise ValueError('Too large')
    data=response.read(limit+1)
    if len(data)>limit:raise ValueError('Too large')
    if length is not None and len(data)<length:raise IncompleteRead(data,length-len(data))
    return data

def read_cdn(url,timeout,limit):
    """Reuse TLS only for Bangumi cover images. Each socket has one reader at a time."""
    connection=None
    while True:
        try:stamp,connection=image_connections.get_nowait()
        except Empty:break
        image_connections.task_done()
        if time.monotonic()-stamp<15 and connection.sock is not None:break
        connection.close()
        connection=None
    reused=connection is not None
    if not reused:connection=HTTPSConnection('lain.bgm.tv',timeout=timeout)
    try:
        if reused:
            connection.timeout=timeout
            connection.sock.settimeout(timeout)
        connection.request('GET',url.removeprefix('https://lain.bgm.tv'),headers={'User-Agent':UA})
        with connection.getresponse() as response:
            if 300<=response.status<400:return None  # Use the usual redirect handling.
            if response.status!=200:
                raise HTTPError(url,response.status,response.reason,response.headers,None)
            data=read_limited(response,limit)
            if not response.will_close:
                try:
                    image_connections.put_nowait((time.monotonic(),connection))
                    connection=None
                except Full:pass
            return data
    except (RemoteDisconnected,BrokenPipeError,ConnectionResetError):
        if not reused:raise
        return None  # Stale keep-alive socket. Reopen once via urllib.
    finally:
        if connection is not None:connection.close()

def read_url(url,timeout=9,limit=4000000):
    if url.startswith('https://lain.bgm.tv/') and not getproxies().get('https'):
        data=read_cdn(url,timeout,limit)
        if data is not None:return data
    agent=API_UA if urlsplit(url).hostname=='api.bgm.tv' else UA
    with urlopen(Request(url,headers={'User-Agent':agent}),timeout=timeout) as resp:
        return read_limited(resp,limit)

def retry_delay():
    return max(0,ceil(cooldown-time.monotonic()))

def read_api(path,timeout=8):
    """Rate limits apply to api.bgm.tv, not to unrelated image or feed hosts."""
    global cooldown
    if retry_delay():raise OSError('Bangumi is rate limited')
    if not SLOTS.acquire(timeout=2):raise TimeoutError('Bangumi is busy')
    try:
        if retry_delay():
            raise OSError('Bangumi is rate limited')
        try:
            return read_url('https://api.bgm.tv/'+path,timeout=timeout)
        except HTTPError as exc:
            header=(exc.headers or {}).get('Retry-After','').strip()
            if exc.code==429 or (exc.code==503 and header):
                try:
                    wait=int(header) if header.isdigit() else parsedate_to_datetime(header).timestamp()-time.time()
                except (TypeError,ValueError,OverflowError,OSError):
                    wait=60
                with cooldown_lock:
                    cooldown=max(cooldown,time.monotonic()+max(1,min(wait,86400)))
            raise
        except HTTPException as exc:
            raise OSError('Interrupted Bangumi response') from exc
    finally:
        SLOTS.release()

def basic(s):
    url=(s.get('images') or {}).get('large','').replace('http:','https:')
    if urlsplit(url).hostname!='lain.bgm.tv':url=''
    return dict(id=str(s['id']),pic=url.replace('/pic/cover/l/','/r/400/pic/cover/l/'),score=(s.get('rating') or {}).get('score',0),
        votes=(s.get('rating') or {}).get('total',0),summary=s.get('summary','')[:1600],
        cn=unescape(s.get('name_cn') or '').strip(),original=unescape(s.get('name') or '').strip(),
        # total_episodes can include specials. Only an explicit episode count
        # can correct a previously known season length.
        eps=s.get('eps') or s.get('total_episodes') or 0,epsConfirmed=bool(s.get('eps')),platform=s.get('platform',''))

def meta(key,*,known_eps=None):
    import series
    if not re.fullmatch(r'\d+',key):return {}
    file=INFO/(key+'.json')
    with locks[int(key)%len(locks)]:
        old,stamp=series.cached(file,key,'subject')
        if old and time.time()-stamp<86400*5:
            full,updated=series.cached(series.CACHE/f'{key}-subject.json',key,'subject')
            current=full if full and updated>=stamp else old
            if not series.needs_episode_check(current,known_eps):return current
        try:
            # The list, expanded card, details and artwork lookup all need the
            # very same v0 subject. Share the request and its result.
            return series.get(key,'subject',fresh_only=True,known_eps=known_eps)
        except HTTPError as exc:
            if exc.code not in (404,500,502,503,504) or retry_delay():
                return old or {}
        except OSError:
            # A second path on the same host won't fix DNS, TLS or a timeout.
            return old or {}
        except ValueError:
            pass
        try:
            s=json.loads(read_api('subject/'+key+'?responseGroup=small',timeout=7))
            if str(s.get('id'))==key and s.get('type')==2:
                out=basic(s)
                if series.valid(key,'subject',out):
                    series.save(file,out)
                    return out
        except (OSError,ValueError,KeyError,TypeError,AttributeError):
            pass
        return old or {}

def valid_image(data):
    return ((data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'))
            or data.startswith(b'\x89PNG\r\n\x1a\n')
            or (data.startswith(b'RIFF') and data[8:12]==b'WEBP'
                and int.from_bytes(data[4:8],'little')+8==len(data)))

def cached_image(path,limit=4_000_000):
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size>limit:return
        data=path.read_bytes()
        if valid_image(data):return data
    except FileNotFoundError:
        pass  # A concurrent cache clear won the race.

def image(key,url):
    if not key.isdigit():return
    path=COVERS/(key+'.jpg')
    cached=cached_image(path)
    if cached:return cached
    if not url or not url.startswith('https://lain.bgm.tv/'):return
    data=read_url(url,timeout=7)
    if valid_image(data):
        cache_management.write_image(path,data)
        return data

def preload():
    days=json.loads((ROOT/'data/calendar.json').read_text(encoding='utf8'))
    catalog=json.loads((ROOT/'data/catalog.json').read_text(encoding='utf8'))
    picks=['400602','420628','411427','415779','419846','390980','217021','424372','407332','397808','424379','426239','442523','362255','374648','289102','416534']
    def load(row):
        key,url=row
        try:
            if not url:url=meta(key).get('pic','')
            image(key,url)
        except Exception as e: print(key,str(e)[:90],flush=True)
    jobs=[(str(a['id']),basic(a)['pic']) for d in days for a in d['items'] if a.get('images')]
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(load,[(k,'') for k in picks[:3]]+jobs+[(k,'') for k in picks[3:]]))
    print('cached',len(list(COVERS.glob('*.jpg'))),flush=True)

if __name__=='__main__':preload()
