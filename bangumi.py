import json, re, time, threading
from email.utils import parsedate_to_datetime
from html import unescape
from http.client import HTTPException
from math import ceil
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor

from app_info import APP_ID, USER_AGENT
from app_paths import BUNDLE as ROOT, cache_dir
import cache_management
INFO=cache_dir('bgm')
COVERS=cache_dir('covers')
UA=f'{USER_AGENT} (local anime library)'
API_UA=f'DannyTheCreator/{USER_AGENT} (https://github.com/DannyTheCreator/{APP_ID})'
SLOTS=threading.BoundedSemaphore(3)
locks=[threading.Lock() for _ in range(97)]
cooldown=0
cooldown_lock=threading.Lock()

def write(path,content):
    tmp=path.with_suffix('.%s.tmp'%threading.get_ident())
    tmp.write_bytes(content)
    tmp.replace(path)

def read_url(url,timeout=9,limit=4000000):
    agent=API_UA if urlsplit(url).hostname=='api.bgm.tv' else UA
    with urlopen(Request(url,headers={'User-Agent':agent}),timeout=timeout) as resp:
        data=resp.read(limit+1)
        if len(data)>limit: raise ValueError('Too large')
        return data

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
        eps=s.get('eps') or s.get('total_episodes') or 0,platform=s.get('platform',''))

def meta(key):
    import series
    if not re.fullmatch(r'\d+',key):return {}
    file=INFO/(key+'.json')
    with locks[int(key)%len(locks)]:
        old,stamp=series.cached(file,key,'subject')
        if old and time.time()-stamp<86400*5:
            full,updated=series.cached(series.CACHE/f'{key}-subject.json',key,'subject')
            return full if full and updated>=stamp else old
        try:
            # The list, expanded card, details and artwork lookup all need the
            # very same v0 subject. Share the request and its result.
            return series.get(key,'subject',fresh_only=True)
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

def image(key,url):
    if not key.isdigit():return
    path=COVERS/(key+'.jpg')
    if path.exists():return path.read_bytes()
    if not url or urlsplit(url).hostname!='lain.bgm.tv':return
    data=read_url(url,timeout=7)
    if data.startswith((b'\xff\xd8',b'\x89PNG',b'RIFF')):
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
