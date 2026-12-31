"""放課後, a single-user local anime shelf. Python 3.11+."""
import time
import datetime
import gzip
import json
import os
import re
import sqlite3
import stat
from contextlib import contextmanager, closing
import threading
import webbrowser
import sys
from functools import lru_cache
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from app_info import APP_ID, APP_NAME, PUBLIC_ASSETS
from app_paths import BUNDLE as ROOT, DATA as USER_DATA, HOME, DESKTOP, PROFILE_LABEL
from urllib.error import HTTPError
from urllib.parse import urlsplit, parse_qs
import bangumi, releases, series, posters, preload, hero_art, scene_art
import cache_management

PUBLIC = ROOT / 'public'
STATIC_PATHS = {'/'+name for name in PUBLIC_ASSETS.split()} | {'/licenses.txt'}
# The bundle has fixed types. Avoid loading the Windows MIME registry on first page load.
STATIC_TYPES = {'.html':'text/html', '.css':'text/css', '.js':'application/javascript', '.svg':'image/svg+xml'}
ART = HOME / 'public' / 'art'
DATA = ROOT / 'data'
DB = USER_DATA / 'user.db'
PORT = 18756 if DESKTOP else int(os.environ.get('ANITRACE_PORT', '8756'))
PING = {'app': APP_ID.lower()}
CAT = {a['id']: a for a in json.loads((DATA/'catalog.json').read_text(encoding='utf8'))}

def apply_names(item,cn,original):
    title = cn or original
    if not title:return
    jp = original or item['jp']
    names = [*item['aliases'],item['title'],item['jp']]
    aliases = list(dict.fromkeys(n for n in names if n and n not in (title,jp)))
    item.update(title=title,jp=jp,aliases=aliases)

def merge_studio(item,info):
    studio=info.get('animationStudio') or series.animation_studio(info.get('staff',[]))
    if studio:item['animationStudio']=studio
    elif info.get('personStudio'):item.setdefault('animationStudio',info['personStudio'])
    # A title with catalog genres can also match a Bangumi tag such as 漫画改.
    if info is not item and info.get('tags'):
        item['subjectTags']=info['tags']

def merge(item,info):
    if 'id' in info and str(info['id'])!=item['id']:return
    apply_names(item,info.get('cn'),info.get('original'))
    merge_studio(item,info)
    if info.get('eps') and (not item.get('eps') or info.get('epsConfirmed') is True):
        item['eps']=info['eps']
    for k in ['score','votes','pic','summary']:
        if info.get(k):item[k]=info[k]

def add_calendar(days,catalog=None):
    if catalog is None:catalog=CAT
    for day in days:
        for obj in day['items']:
            key=str(obj['id'])
            date=obj.get('air_date') or ''
            if not re.fullmatch(r'[1-9][0-9]*',key) or datetime.date.fromisoformat(date).isoformat()!=date:
                raise ValueError('Invalid calendar item')
            info=bangumi.basic(obj)
            a=catalog.setdefault(key,dict(id=key,title=info['cn'] or info['original'],jp=info['original'],aliases=[],
                year=int(date[:4]),q=(int(date[5:7])-1)//3,date=date,end='',type='TV',eps=0,score=0,tags=[],pic='',studio='',related=[]))
            a['day']=day['weekday']['id']
            merge(a,info)

CALENDAR=USER_DATA/('calendar.json' if DESKTOP else 'calendar_cache.json')
HISTORY=USER_DATA/'calendar_archive.json'

def calendar_days(raw):
    """Validate the entire response before removing a single existing air day."""
    days=json.loads(raw)
    if (not isinstance(days,list) or len(days)!=7
            or any(type(d['weekday']['id']) is not int or not isinstance(d['items'],list) for d in days)
            or {d['weekday']['id'] for d in days}!=set(range(1,8))):
        raise ValueError('Invalid calendar')
    preview={}
    add_calendar(days,preview)
    if not preview or any(not series.valid(k,'subject',dict(a,cn=a['title'])) for k,a in preview.items()):
        raise ValueError('Invalid calendar items')
    return days

def calendar_cache(path):
    try:
        return calendar_days(path.read_bytes()),path.stat().st_mtime+86400
    except (OSError,ValueError,KeyError,TypeError,AttributeError,RecursionError):
        return None,0

def valid_history_item(a):
    if not (isinstance(a,dict) and isinstance(a.get('id'),str) and a['id'].isdecimal()
            and all(isinstance(a.get(k),str) for k in ('title','jp','type','date','pic'))
            and all(isinstance(a.get(k),list) for k in ('aliases','tags','related'))
            and all(isinstance(v,str) for k in ('aliases','tags') for v in a[k])
            and all(isinstance(a.get(k,''),str) for k in ('studio','animationStudio'))
            and isinstance(a.get('subjectTags',[]),list)
            and all(isinstance(v,str) for v in a.get('subjectTags',[]))
            and type(a.get('year')) is int and type(a.get('q')) is int and 0<=a['q']<=3
            and type(a.get('eps')) is int and a['eps']>=0):
        return False
    try:return datetime.date.fromisoformat(a['date']).isoformat()==a['date']
    except ValueError:return False

def calendar_history(*,recover=False):
    try:raw=HISTORY.read_bytes()
    except FileNotFoundError:return {}
    try:rows=json.loads(raw)
    except (ValueError,RecursionError):rows=None
    valid=[a for a in rows if valid_history_item(a)] if isinstance(rows,list) else []
    if recover and (not isinstance(rows,list) or len(valid)!=len(rows)):
        # Keep the original bytes for recovery before rebuilding a damaged archive.
        with HISTORY.with_suffix(f'.{time.time_ns()}.bak').open('xb') as backup:
            backup.write(raw)
    return {a['id']:a for a in valid}

try:
    for key,a in calendar_history().items():
        a.pop('day',None)
        CAT.setdefault(key,a)
except OSError:
    pass
cached_days,NEXT_CHECK=calendar_cache(CALENDAR)
if not cached_days:add_calendar(json.loads((DATA/'calendar.json').read_bytes()))

if (DATA/'extra.json').exists():
    for a in json.loads((DATA/'extra.json').read_text(encoding='utf8')):
        old=CAT.setdefault(a['id'],a)
        merge(old,a)
        old['type']=a['type']

def apply_titles(catalog,titles):
    for key,(cn,original) in titles.items():
        if key in catalog:apply_names(catalog[key],cn,original)

def apply_cached_subjects(catalog, calendar_stamp, days):
    airing = {str(obj['id']):obj for day in days for obj in day['items']}
    updated = {}
    for key, stamp, info in series.catalog_subjects(catalog):
        item = catalog[key]
        # A newer basic rating has no credits. Person links only supply credits
        # and their timestamps must not suppress a subject's ratings or tags.
        if 'personStudio' in info or stamp < updated.get(key, 0):
            merge_studio(item, info)
            continue
        if key in airing and stamp < calendar_stamp:
            # The calendar often has ratings but no episode count. A confirmed
            # detail can still correct an old count from the bundled catalog.
            obj = airing[key]
            rating = obj.get('rating') or {}
            info = info.copy()
            if rating.get('score'):info.pop('score', None)
            if rating.get('total'):info.pop('votes', None)
            if obj.get('eps'):info.pop('eps', None)
        merge(item, info)
        updated[key] = stamp

apply_titles(CAT,json.loads((DATA/'bangumi_titles.json').read_bytes()))
if cached_days:add_calendar(cached_days)
apply_cached_subjects(CAT, NEXT_CHECK - 86400, cached_days or [])
season_sources=json.loads((DATA/'season_index.json').read_text(encoding='utf8'))
posters.apply(CAT)
for source in posters.THUMBS.glob('*.source'):
    if source.stem in CAT and posters.local(source.stem).is_file():
        try:CAT[source.stem]['coverSource']=source.read_text(encoding='utf8')
        except (OSError,UnicodeError):pass
for a in CAT.values():
    a.update(season_sources.get(a['id'],{}))
    if a['id'] in series.ARCHIVE.studios:
        merge_studio(a,dict(personStudio=series.ARCHIVE.studios[a['id']]))
    if a['id'] in preload.SOURCES and not a['pic'].startswith('https://lain.bgm.tv/'):
        a['coverSource']=preload.source_label(a['id'])
    if a['type']=='剧场版':
        a['year'],a['q']=int(a['date'][:4]),(int(a['date'][5:7])-1)//3
    if not a['pic'] and a['id'].isdigit():a['pic']='https://api.bgm.tv/v0/subjects/'+a['id']+'/image?type=common'
CAL_LOCK=threading.Lock()
CAT_LOCK=threading.Lock()

def refresh_calendar():
    global NEXT_CHECK
    with CAL_LOCK:
        if time.time()>=NEXT_CHECK:
            NEXT_CHECK=time.time()+3600
            try:
                raw=bangumi.read_api('calendar',timeout=5)
                days=calendar_days(raw)
                with CAT_LOCK:
                    before=[dict(a) for a in CAT.values() if a.get('day')]
                old=calendar_history(recover=True)
                old.update((a['id'],a) for a in before)
                for a in old.values():a.pop('day',None)
                bangumi.write(HISTORY,json.dumps(list(old.values()),ensure_ascii=False).encode())
                bangumi.write(CALENDAR,raw)
                with CAT_LOCK:
                    for a in before:CAT[a['id']].pop('day',None)
                    old_size=len(CAT)
                    add_calendar(days)
                if len(CAT)!=old_size:auto_covers.hd.wake.set()
                NEXT_CHECK=time.time()+86400
            except (OSError,ValueError,KeyError,TypeError,AttributeError,RecursionError):
                pass

def json_bytes(value):
    """Compact UTF-8 for local responses, preserving escaped surrogates in old records."""
    return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode('utf8','backslashreplace')

def calendar_response():
    # Join the background refresh here, never on the critical catalog request.
    refresh_calendar()
    with CAT_LOCK:
        items=[a.copy() for a in CAT.values() if a.get('day')]
        delay=int(min(86400,max(1,NEXT_CHECK-time.time()+1)))
    return gzip.compress(json_bytes(dict(items=items,retryAfter=delay)),2)

auto_covers=preload.Preloader(CAT,refresh_calendar,settings=USER_DATA/'cache_settings.json')

# Legacy stills, scenery and a poster for another season. A replacement at the
# same path is a different file and remains eligible as a custom banner.
OLD_BANNERS={
    '400602':'1cc136c9c5d673f061a73d9bf83ae9dab4b78e5ba994bd5cd3840cb36ee543dd',
    '420628':'8dd2ff6f0488983f2d8af5af3ebfb33f8c0f8650f5a39c14aa48e85181b399ec',
    '567896':'7a60e5ae30f6734b112e685ec316b0586b5c9863fc74201ee5c5eae92b7cb330',
    '568244':'5488f80b0d0660281cb852460bdec0a8e869baa053c596a186258a898e7957d8',
}

@lru_cache(maxsize=32)
def banner_digest(file,identity):
    return sha256(file.read_bytes()).hexdigest()

def local_banner(file):
    try:
        if file.stem not in CAT or not re.fullmatch(r'[0-9]+\.jpg',file.name):return False
        meta=file.lstat()
        if not stat.S_ISREG(meta.st_mode) or not 0 < meta.st_size <= 10_000_000:return False
        excluded=OLD_BANNERS.get(file.stem)
        return not excluded or banner_digest(file,(meta.st_ino,meta.st_size,meta.st_mtime_ns))!=excluded
    except OSError:
        return False

def local_artwork(key):
    """Return only local display hints, including files collected after page load."""
    root = posters.ORIGINALS
    result = scene_art.catalog_entry(root / (key + '.scene')) or {}
    if not key.isdecimal():
        return result
    entry = hero_art.ART.get(key)
    if hero_art.matches_scene(entry,result):
        result['cachedKeyArt']=True
    # The image routes validate the bytes. Avoid reading multi-megabyte
    # posters here just to report whether a cached copy is available.
    files=[(root/(key+'.jpg'),'cachedOriginal',posters.ORIGINAL_LIMIT)]
    if entry:
        files.extend((path,'cachedKeyArt',hero_art.LIMIT) for path in hero_art.local_paths(key,entry))
    for path,field,limit in files:
        if field in result:continue
        try:
            if cache_management.image_file(path,limit):
                result[field] = True
        except OSError:
            continue
    return result

def cached_images(root,suffixes=('.jpg',)):
    # A missing or inaccessible cache must not prevent loading the library.
    try:
        for name,info in cache_management.image_entries(root,suffixes):
            if info.st_size:yield name,info
    except OSError:
        return

@lru_cache(maxsize=1)
def detail_tags_response():
    return gzip.compress((DATA/'detail_tags.json').read_bytes(), compresslevel=3)

def catalog_response():
    # Never put a remote calendar request on the critical path of a page load.
    if time.time()>=NEXT_CHECK and not CAL_LOCK.locked():
        threading.Thread(target=refresh_calendar,daemon=True).start()
    auto_covers.hd.refresh_index()
    reviewed=hero_art.ART
    with CAT_LOCK:
        rows=[a.copy() for a in CAT.values()]
    thumbs={name[:-4] for name,_ in cached_images(posters.THUMBS)}
    full={name[:-4] for name,_ in cached_images(bangumi.COVERS)}
    originals,visuals,scenes=set(),set(),{}
    for name,info in cached_images(posters.ORIGINALS,('.jpg','.hero','.scene')):
        key,_,suffix=name.rpartition('.')
        if suffix=='jpg' and info.st_size<=posters.ORIGINAL_LIMIT:originals.add(key)
        elif suffix=='hero' and info.st_size<=hero_art.LIMIT:visuals.add(key)
        elif suffix=='scene' and key in CAT:
            scenes[key]=scene_art.catalog_entry(posters.ORIGINALS/name,info)
    art={p.stem for p in ART.glob('*.jpg') if local_banner(p)}
    for a in rows:
        key=a['id']
        if key in art:a['banner']=True
        if key in originals:a['cachedOriginal']=True
        if key in scenes:a.update(scenes[key])
        if key in scene_art.SITES:a['hasOfficialSite']=True
        if key in reviewed:
            entry=reviewed[key]
            a['keyArt']=dict(version=entry['sha256'][:16], x=entry['x'], y=entry['y'],
                             frame=hero_art.frame_width(entry),
                             cached=key in visuals or hero_art.versioned_stem(key,entry) in visuals
                             or hero_art.matches_scene(entry,a))
            for field in ('crop','tileX','tileY','tileWidth'):
                if field in entry:a['keyArt'][field]=entry[field]
            if entry.get('shelfOnly'):a['keyArt']['shelfOnly']=True
            if entry.get('tile'):a['keyArt']['tile']=True
        if a['pic'].startswith('https://lain.bgm.tv/'):
            a['cachedThumb']=key in thumbs and key not in full
        else:
            a['cachedThumb']=key in thumbs or key in full
    return gzip.compress(json_bytes(rows),2)

@contextmanager
def database():
    with closing(sqlite3.connect(DB, timeout=8)) as conn, conn:
        conn.execute('CREATE TABLE IF NOT EXISTS library (id TEXT PRIMARY KEY, record TEXT NOT NULL)')
        yield conn

def read_library(conn):
    return {key:json.loads(value) for key,value in conn.execute('SELECT id,record FROM library')}

def library():
    with database() as conn:
        return read_library(conn)

def num(value, limit):
    if type(value) is not int or not 0 <= value <= limit:
        raise ValueError
    return value

def normalize(key,value,previous=None,*,restoring=False):
    if key not in CAT or not isinstance(value,dict) or value.get('status') not in ['wish','watch','done']:
        raise ValueError
    date = value.get('date','')
    if date: date = datetime.date.fromisoformat(date).isoformat()
    note = value.get('note','')
    if not isinstance(note,str) or len(note)>2000: raise ValueError
    # A corrected episode total must not make an existing note or rating uneditable.
    limit=99999 if restoring else max(CAT[key]['eps'] or 99999,(previous or {}).get('progress',0))
    return dict(status=value['status'], progress=num(value.get('progress',0),limit),
                score=num(value.get('score',0),10),date=date or '',note=note,
                updated=num(value.get('updated',0),10**14))

class LibraryConflict(Exception):
    """The affected records changed in a different window."""

def update(changes,*,expected=None,add_only=False,restoring=False):
    if not isinstance(changes,dict): raise ValueError
    if expected is not None and (not isinstance(expected,dict) or expected.keys()!=changes.keys()):
        raise ValueError
    with database() as conn:
        # Compare, merge and take the response snapshot under the same write lock.
        conn.execute('BEGIN IMMEDIATE')
        saved=read_library(conn)
        if expected is not None and any(saved.get(k)!=v for k,v in expected.items()):
            raise LibraryConflict(saved)
        imported=[]
        invalid=0
        for key, value in changes.items():
            if add_only and (key in saved or key not in CAT):
                continue
            if value is None and not add_only:
                conn.execute('DELETE FROM library WHERE id=?',(key,))
                saved.pop(key,None)
            else:
                try:
                    record=normalize(key,value,saved.get(key),restoring=add_only or restoring)
                    raw=json.dumps(record,ensure_ascii=False)
                    conn.execute('INSERT OR REPLACE INTO library VALUES (?,?)',(key,raw))
                except (TypeError,ValueError):
                    if not add_only:raise
                    invalid+=1
                    continue
                saved[key]=record
                if add_only:imported.append(key)
        if add_only:return dict(records=saved,imported=imported,invalid=invalid)
        return saved

def cover(key):
    if key not in CAT:return
    a=CAT[key]
    if not a['pic'].startswith('https://lain.bgm.tv/') and not a.get('day'):
        cached=bangumi.image(key,'')
        if cached:return cached
        merge(a,bangumi.meta(key))
    return posters.cover(key,a['pic'])

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def json_reply(self,value,**options):
        return self.reply(json_bytes(value),**options)

    def image_reply(self,data):
        if not data:return self.reply(b'{}',code=404)
        mime='image/webp' if data.startswith(b'RIFF') else 'image/png' if data.startswith(b'\x89PNG') else 'image/jpeg'
        return self.reply(data,mime)

    def reply(self,data,mime='application/json',code=200,compressed=False,retry_after=0,direct_error=None):
        self.send_response(code)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','public,max-age=86400' if mime.startswith('image/') else 'no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        if mime=='text/html':self.send_header('X-Frame-Options','DENY')
        if retry_after:self.send_header('Retry-After',str(retry_after))
        if direct_error:self.send_header('X-DMHy-Direct-Error',direct_error)
        if compressed:self.send_header('Content-Encoding','gzip')
        self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass

    @cache_management.image_request
    def do_GET(self):
        if self.headers.get('Host') != '127.0.0.1:'+str(self.server.server_port):
            return self.reply(b'{}',code=403)
        request=urlsplit(self.path)
        path=request.path
        if path.startswith('/api/series/'):
            parts=path.split('/')
            if (len(parts)!=5 or parts[3] not in CAT or not parts[3].isdecimal()
                    or parts[4] not in (*series.PARTS,'local')):
                return self.reply(b'{}',code=404)
            key,part=parts[3:]
            if part=='local':
                return self.json_reply(series.local(key,known_eps=CAT[key].get('eps')))
            try:
                live=parse_qs(request.query).get('live')==['1']
                info=series.get(key,part,fresh_only=live,known_eps=CAT[key].get('eps'))
                if part=='subject':
                    a=CAT[key]
                    with CAT_LOCK:
                        merge(a,info)
                        info=dict(info,title=a['title'],jp=a['jp'],aliases=a['aliases'])
                elif part=='persons':
                    with CAT_LOCK:
                        merge_studio(CAT[key],dict(personStudio=series.person_studio(info)))
                return self.json_reply(info)
            except (OSError,ValueError) as exc:
                if isinstance(exc,HTTPError) and exc.code in (400,401,403,404,410):
                    return self.reply(b'{"unavailable":true}',code=exc.code)
                wait=bangumi.retry_delay()
                return self.reply(b'{}',code=503 if wait else 502,retry_after=wait)
        if path.startswith('/api/bgm/'):
            key=path.split('/')[-1]
            if key not in CAT:return self.reply(b'{}',code=404)
            a=CAT[key]
            if not a.get('day') and key.isdecimal():
                local=parse_qs(request.query).get('local')==['1']
                info={} if local else bangumi.meta(key,known_eps=a.get('eps'))
                if info:merge(a,info)
                else:
                    # Keep offline values out of the mutable live catalog.
                    fallback=series.local(key,only='subject')['parts'].get('subject',{})
                    a={**fallback,**{k:v for k,v in a.items() if v or k not in fallback}}
            metadata={k:a.get(k) for k in ['title','jp','aliases','score','votes','summary','pic','eps']}
            metadata.update({k:a[k] for k in ('animationStudio','subjectTags') if a.get(k)})
            return self.json_reply(metadata)
        if path.startswith('/api/releases/'):
            site=path.split('/')[-1]
            args=parse_qs(request.query)
            key=args.get('id',[''])[0]
            if key not in CAT or site not in releases.SITES:return self.reply(b'{}',code=404)
            try:
                term=args.get('q',[''])[0].strip()
                if len(term)>100:return self.reply(b'{"direct":"query"}',code=400)
                rows=releases.search(site,CAT[key],term,refresh=args.get('refresh')==['1'])
                return self.json_reply(rows,direct_error=getattr(rows,'direct_error',None))
            except releases.SourceError as exc:
                return self.json_reply(exc.errors,code=502)
            except releases.FEED_ERRORS as exc:
                return self.json_reply({'direct':releases.error_code(exc)},code=502)
            except Exception as exc:
                return self.json_reply({'direct':'internal','kind':type(exc).__name__},code=502)
        if path=='/api/catalog':return self.reply(catalog_response(),compressed=True)
        if path=='/api/detail-tags':return self.reply(detail_tags_response(),compressed=True)
        if path=='/api/calendar':return self.reply(calendar_response(),compressed=True)
        if path=='/api/library':
            try:return self.json_reply(library())
            except (sqlite3.Error,OSError,ValueError):
                return self.reply(b'{}',code=500)
        if path=='/api/ping':return self.json_reply(PING)
        if path=='/api/cache':
            try:
                usage=parse_qs(request.query).get('usage')==['1']
                result=cache_management.manage(auto_covers) if usage else auto_covers.snapshot()
                return self.json_reply(result)
            except OSError:
                return self.reply(b'{}',code=500)
        if path.startswith('/art/'):
            match=re.fullmatch(r'/art/([0-9]+)\.jpg',path)
            if match:
                try:
                    file=ART/(match[1]+'.jpg')
                    if local_banner(file):
                        return self.reply(file.read_bytes(),'image/jpeg')
                except OSError:pass
            return self.reply(b'{}',code=404)
        if path.startswith('/thumb/'):
            key=path[7:]
            if key not in CAT or (not key.isdigit() and key not in preload.SOURCES and key not in preload.SEASON):
                return self.reply(b'{}',code=404)
            try:
                if key in preload.SOURCES or not key.isdigit() or CAT[key]['pic'].startswith('https://api.bgm.tv/'):
                    data=preload.preview(CAT[key])
                else:
                    data=posters.thumbnail(key,CAT[key]['pic'])
            except OSError:
                data=None
            return self.image_reply(data)
        if path.startswith('/api/artwork/'):
            key=path.removeprefix('/api/artwork/')
            if key not in CAT or not re.fullmatch(r'[A-Za-z0-9-]+',key):
                return self.reply(b'{}',code=404)
            return self.json_reply(local_artwork(key))
        if path.startswith(('/api/scene/', '/scene/')):
            lookup=path.startswith('/api/')
            key=path.removeprefix('/api/scene/' if lookup else '/scene/')
            if key not in CAT or not re.fullmatch(r'[A-Za-z0-9-]+',key):
                return self.reply(b'{}',code=404)
            args=parse_qs(request.query)
            if not lookup:
                return self.image_reply(scene_art.cached(key,args.get('v',[''])[0]))
            if self.headers.get('Sec-Fetch-Site','same-origin') not in ('same-origin','none'):
                return self.reply(b'{}',code=403)
            if args.get('preload')==['1'] and auto_covers.hd.suspended():
                return self.reply(b'{"paused":true}')
            info=auto_covers.hd.lookup(CAT[key])
            if info:auto_covers.hd.note_cached(key,'.scene')
            return self.json_reply(info)
        if path.startswith('/keyart/'):
            key=path[8:]
            if key not in CAT or key not in hero_art.ART:return self.reply(b'{}',code=404)
            args=parse_qs(request.query)
            cached=args.get('cached')==['1']
            data=hero_art.get(key,cached=cached,version=args.get('v',[''])[0])
            if data and not cached:auto_covers.hd.note_cached(key,'.hero')
            return self.image_reply(data)
        if path.startswith('/original/'):
            key=path[10:]
            if key not in CAT or not key.isdigit():return self.reply(b'{}',code=404)
            try:
                cached=parse_qs(request.query).get('cached')==['1']
                data=posters.cached_original(key) if cached else posters.cover(key,CAT[key]['pic'],original=True)
            except (OSError,ValueError): data=None
            if data and not cached:auto_covers.hd.note_cached(key,'.jpg',data)
            return self.image_reply(data)
        if path.startswith('/cover/'):
            try: data=cover(path[7:])
            except (OSError,ValueError,TimeoutError): data=None
            return self.image_reply(data)
        if path in ['/','/season','/schedule','/browse','/movies','/library','/stats'] or re.fullmatch(r'/anime/[a-zA-Z0-9-]+/?',path): path='/index.html'
        if path in STATIC_PATHS:
            file=PUBLIC/path[1:]
            if file.is_file():
                content=file.read_bytes()
                if path=='/index.html' and DESKTOP:
                    content=content.replace(b'<html ', f'<html data-desktop="{PROFILE_LABEL}" '.encode(), 1)
                return self.reply(content,STATIC_TYPES.get(file.suffix,'text/plain'))
        self.reply(b'{}',code=404)

    def do_POST(self):
        host='127.0.0.1:'+str(self.server.server_port)
        download=self.path=='/api/download'
        origin=self.headers.get('Origin')
        if (self.path not in ('/api/library','/api/library/import','/api/cache','/api/download')
                or self.headers.get('Host')!=host or self.headers.get('Content-Type')!='application/json'
                or (download or origin is not None) and origin!='http://'+host
                or download and self.headers.get('Sec-Fetch-Site','same-origin')!='same-origin'):
            return self.reply(b'{}',code=403)
        try:
            cache=self.path=='/api/cache'
            n=num(int(self.headers['Content-Length']),1024 if cache else 32768 if download else 32_000_000)
            body=json.loads(self.rfile.read(n))
            if not isinstance(body,dict):raise ValueError
            if download:
                from desktop import open_download_client
                if body.keys()!={'client','magnet'} or body['client'] not in ('thunder','qbittorrent'):raise ValueError
                try:open_download_client(body['client'],body['magnet'])
                except FileNotFoundError:return self.reply(b'{"missing":true}',code=404)
                return self.reply(b'{"opened":true}')
            if cache:saved=cache_management.manage(auto_covers,body)
            elif self.path=='/api/library/import':saved=update(body,add_only=True)
            elif 'changes' in body:
                if not isinstance(body.get('expected'),dict):raise ValueError
                saved=update(body['changes'],expected=body['expected'],restoring=body.get('restore') is True)
            else:saved=update(body)  # Older clients sent a plain map of records.
        except LibraryConflict as conflict:
            return self.json_reply(conflict.args[0],code=409)
        except (ValueError,TypeError,KeyError):
            return self.reply(b'{}',code=400)
        except (OSError,sqlite3.Error):
            return self.reply(b'{}',code=500)
        self.json_reply(saved)

class LocalServer(ThreadingHTTPServer):
    request_queue_size=32
    # On Windows SO_REUSEADDR permits a second live listener on the same
    # address. A second launcher must reach the existing-instance check.
    allow_reuse_address=os.name!='nt'

def source_server():
    """Bind once for the source launchers, or reuse a verified running instance."""
    address=('127.0.0.1',PORT)
    try:
        return LocalServer(address,Handler)
    except OSError as error:
        try:
            with closing(HTTPConnection(*address, timeout=2)) as client:
                client.request('GET', '/api/ping')
                response=client.getresponse()
                if response.status == 200 and json.loads(response.read(256)) == PING:
                    return None
        except (HTTPException, OSError, ValueError):
            pass
        raise RuntimeError(f'无法使用本机端口 {PORT}，请检查端口占用。') from error

if __name__=='__main__':
    http=source_server()
    url=f'http://127.0.0.1:{http.server_port if http else PORT}/'
    if http is None:
        if '--open' in sys.argv:webbrowser.open(url)
    else:
        with http:
            print(APP_NAME,url,flush=True)
            auto_covers.start()
            try:
                if '--open' in sys.argv:webbrowser.open(url)
                http.serve_forever()
            except KeyboardInterrupt:pass
            finally:auto_covers.close()
