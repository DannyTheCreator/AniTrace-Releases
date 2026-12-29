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
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from app_info import APP_ID, APP_NAME
from app_paths import BUNDLE as ROOT, DATA as USER_DATA, HOME, DESKTOP
from urllib.error import HTTPError
from urllib.parse import urlsplit, parse_qs
import bangumi, releases, series, posters, preload, hero_art, scene_art
import cache_management
import mimetypes

PUBLIC = ROOT / 'public'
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

def merge(item,info):
    if 'id' in info and str(info['id'])!=item['id']:return
    apply_names(item,info.get('cn'),info.get('original'))
    if info.get('eps') and not item.get('eps'):
        item['eps']=info['eps']
    for k in ['score','votes','pic','summary']:
        if info.get(k):item[k]=info[k]

def add_calendar(days,catalog=None):
    if catalog is None:catalog=CAT
    for day in days:
        for obj in day['items']:
            key=str(obj['id'])
            date=obj.get('air_date') or ''
            if not key.isdigit() or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',date):continue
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
    if (not isinstance(days,list) or len(days)!=7 or {d['weekday']['id'] for d in days}!=set(range(1,8))
            or any(not isinstance(d['items'],list) for d in days)):
        raise ValueError('Invalid calendar')
    preview={}
    add_calendar(days,preview)
    if not preview or any(not series.valid(k,'subject',dict(a,cn=a['title'])) for k,a in preview.items()):
        raise ValueError('Invalid calendar items')
    return days

def calendar_cache(path):
    try:
        return calendar_days(path.read_bytes()),path.stat().st_mtime+86400
    except (OSError,ValueError,KeyError,TypeError,AttributeError):
        return None,0

try:
    history=json.loads(HISTORY.read_bytes())
    for a in history:
        if (isinstance(a,dict) and isinstance(a.get('id'),str)
                and {'title','jp','aliases','type','date','year','q','pic','tags','related','eps'}<=a.keys()):
            CAT.setdefault(a['id'],a)
except (OSError,ValueError,TypeError):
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

apply_titles(CAT,json.loads((DATA/'bangumi_titles.json').read_bytes()))
if cached_days:add_calendar(cached_days)
meta_dates={}
for file in bangumi.INFO.glob('*.json'):
    if file.stem in CAT:
        info,stamp=series.cached(file,file.stem,'subject')
        if info:
            merge(CAT[file.stem],info)
            meta_dates[file.stem]=stamp
for file in series.CACHE.glob('*-subject.json'):
    key=file.name.removesuffix('-subject.json')
    if key not in CAT:continue
    info,stamp=series.cached(file,key,'subject')
    if info and (CAT[key].get('day') or stamp>=meta_dates.get(key,0)):
        merge(CAT[key],info)
season_sources=json.loads((DATA/'season_index.json').read_text(encoding='utf8'))
posters.apply(CAT)
for source in posters.THUMBS.glob('*.source'):
    if source.stem in CAT and posters.local(source.stem).is_file():
        CAT[source.stem]['coverSource']=source.read_text(encoding='utf8')
for a in CAT.values():
    a.update(season_sources.get(a['id'],{}))
    if a['id'] in preload.SOURCES and not a['pic'].startswith('https://lain.bgm.tv/'):
        a['coverSource']=preload.source_label(a['id'])
    if a['type']=='剧场版':
        a['year'],a['q']=int(a['date'][:4]),(int(a['date'][5:7])-1)//3
    if not a['pic'] and a['id'].isdigit():a['pic']='https://api.bgm.tv/v0/subjects/'+a['id']+'/image?type=common'
CAL_LOCK=threading.Lock()

def refresh_calendar():
    global NEXT_CHECK
    with CAL_LOCK:
        if time.time()>=NEXT_CHECK:
            NEXT_CHECK=time.time()+3600
            try:
                raw=bangumi.read_api('calendar',timeout=5)
                days=calendar_days(raw)
                before=[dict(a) for a in CAT.values() if a.get('day')]
                history=json.loads(HISTORY.read_text(encoding='utf8')) if HISTORY.exists() else []
                old={a['id']:a for a in history+before}
                for a in old.values():a.pop('day',None)
                bangumi.write(HISTORY,json.dumps(list(old.values()),ensure_ascii=False).encode())
                bangumi.write(CALENDAR,raw)
                for a in before:CAT[a['id']].pop('day',None)
                old_size=len(CAT)
                add_calendar(days)
                if len(CAT)!=old_size:auto_covers.hd.wake.set()
                NEXT_CHECK=time.time()+86400
            except (OSError,ValueError,KeyError,TypeError,AttributeError):
                pass

auto_covers=preload.Preloader(CAT,refresh_calendar,settings=USER_DATA/'cache_settings.json')

def local_banner(file):
    try:
        return (file.stem in CAT and re.fullmatch(r'[0-9]+\.jpg',file.name)
                and not file.is_symlink() and file.is_file() and 0 < file.stat().st_size <= 10_000_000)
    except OSError:
        return False

def local_artwork(key):
    """Return only local display hints, including files collected after page load."""
    root = posters.ORIGINALS
    result = scene_art.catalog_entry(root / (key + '.scene')) or {}
    if not key.isdecimal():
        return result
    # The image routes validate the bytes. Avoid reading multi-megabyte
    # posters here just to report whether a cached copy is available.
    for suffix, field, limit in (('.jpg', 'cachedOriginal', posters.ORIGINAL_LIMIT),
                                 ('.hero', 'cachedKeyArt', hero_art.LIMIT)):
        if suffix == '.hero' and key not in hero_art.ART:
            continue
        try:
            info = (root / (key + suffix)).lstat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit:
            result[field] = True
    return result

def catalog_response():
    # Never put a remote calendar request on the critical path of a page load.
    if time.time()>=NEXT_CHECK and not CAL_LOCK.locked():
        threading.Thread(target=refresh_calendar,daemon=True).start()
    auto_covers.hd.refresh_index()
    reviewed=hero_art.ART
    rows=[a.copy() for a in CAT.values()]
    thumbs={p.stem for p in posters.THUMBS.glob('*.jpg')}
    full={p.stem for p in bangumi.COVERS.glob('*.jpg')}
    originals={p.stem for p in posters.ORIGINALS.glob('*.jpg')}
    visuals={p.stem for p in posters.ORIGINALS.glob('*.hero')}
    scenes={p.stem:scene_art.catalog_entry(p) for p in posters.ORIGINALS.glob('*.scene') if p.stem in CAT}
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
                             frame=entry.get('frame',193 if entry['w']>=entry['h'] else 134),
                             cached=key in visuals)
            if 'crop' in entry:a['keyArt']['crop']=entry['crop']
            if entry.get('shelfOnly'):a['keyArt']['shelfOnly']=True
            if entry.get('tile'):a['keyArt']['tile']=True
        if a['pic'].startswith('https://lain.bgm.tv/'):
            a['cachedThumb']=key in thumbs and key not in full
        else:
            a['cachedThumb']=key in thumbs or key in full
    return gzip.compress(json.dumps(rows,ensure_ascii=False,separators=(',',':')).encode(),2)

@contextmanager
def database():
    with closing(sqlite3.connect(DB, timeout=8)) as conn, conn:
        conn.execute('CREATE TABLE IF NOT EXISTS library (id TEXT PRIMARY KEY, record TEXT NOT NULL)')
        yield conn

def library():
    with database() as conn:
        return {key:json.loads(value) for key,value in conn.execute('SELECT id,record FROM library')}

def num(value, limit):
    if type(value) is not int or not 0 <= value <= limit:
        raise ValueError
    return value

def normalize(key, value):
    if key not in CAT or not isinstance(value,dict) or value.get('status') not in ['wish','watch','done']:
        raise ValueError
    date = value.get('date','')
    if date: date = datetime.date.fromisoformat(date).isoformat()
    note = value.get('note','')
    if not isinstance(note,str) or len(note)>2000: raise ValueError
    return dict(status=value['status'], progress=num(value.get('progress',0),CAT[key]['eps'] or 99999),
                score=num(value.get('score',0),10),date=date or '',note=note,
                updated=num(value.get('updated',0),10**14))

def update(changes):
    if not isinstance(changes,dict): raise ValueError
    with database() as conn:
        for key, value in changes.items():
            if value is None:
                conn.execute('DELETE FROM library WHERE id=?',(key,))
            else:
                conn.execute('INSERT OR REPLACE INTO library VALUES (?,?)',(key,json.dumps(normalize(key,value),ensure_ascii=False)))
    return library()

def cover(key):
    if key not in CAT:return
    a=CAT[key]
    if (bangumi.COVERS/(key+'.jpg')).exists():return bangumi.image(key,'')
    if not a['pic'].startswith('https://lain.bgm.tv/') and not a.get('day'):
        merge(a,bangumi.meta(key))
    return posters.cover(key,a['pic'])

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def image_reply(self,data):
        if not data:return self.reply(b'{}',code=404)
        mime='image/webp' if data.startswith(b'RIFF') else 'image/png' if data.startswith(b'\x89PNG') else 'image/jpeg'
        return self.reply(data,mime)

    def reply(self,data,mime='application/json',code=200,compressed=False,retry_after=0):
        self.send_response(code)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','public,max-age=86400' if mime.startswith('image/') else 'no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        if retry_after:self.send_header('Retry-After',str(retry_after))
        if compressed:self.send_header('Content-Encoding','gzip')
        self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass

    @cache_management.image_request
    def do_GET(self):
        if self.headers.get('Host') != '127.0.0.1:'+str(self.server.server_port):
            return self.reply(b'{}',code=403)
        path=urlsplit(self.path).path
        if path.startswith('/api/series/'):
            parts=path.split('/')
            if (len(parts)!=5 or parts[3] not in CAT or not parts[3].isdecimal()
                    or parts[4] not in (*series.PARTS,'local')):
                return self.reply(b'{}',code=404)
            key,part=parts[3:]
            if part=='local':
                return self.reply(json.dumps(series.local(key),ensure_ascii=False).encode())
            try:
                live=parse_qs(urlsplit(self.path).query).get('live')==['1']
                info=series.get(key,part,fresh_only=live)
                if part=='subject':
                    a=CAT[key]
                    merge(a,info)
                    info=dict(info,title=a['title'],jp=a['jp'],aliases=a['aliases'])
                return self.reply(json.dumps(info,ensure_ascii=False).encode())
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
                local=parse_qs(urlsplit(self.path).query).get('local')==['1']
                info={} if local else bangumi.meta(key)
                if info:merge(a,info)
                else:
                    # Keep offline values out of the mutable live catalog.
                    fallback=series.local(key)['parts'].get('subject',{})
                    a={**fallback,**{k:v for k,v in a.items() if v or k not in fallback}}
            return self.reply(json.dumps({k:a.get(k) for k in ['title','jp','aliases','score','votes','summary','pic','eps']},ensure_ascii=False).encode())
        if path.startswith('/api/releases/'):
            site=path.split('/')[-1]
            args=parse_qs(urlsplit(self.path).query)
            key=args.get('id',[''])[0]
            if key not in CAT or site not in releases.SITES:return self.reply(b'{}',code=404)
            try:
                term=args.get('q',[''])[0].strip()
                if len(term)>100:return self.reply(b'{"direct":"query"}',code=400)
                rows=releases.search(site,CAT[key],term,refresh=args.get('refresh')==['1'])
                return self.reply(json.dumps(rows,ensure_ascii=False).encode())
            except releases.SourceError as exc:
                return self.reply(json.dumps(exc.errors).encode(),code=502)
            except releases.FEED_ERRORS as exc:
                return self.reply(json.dumps({'direct':releases.error_code(exc)}).encode(),code=502)
            except Exception as exc:
                return self.reply(json.dumps({'direct':'internal','kind':type(exc).__name__}).encode(),code=502)
        if path=='/api/catalog':return self.reply(catalog_response(),compressed=True)
        if path=='/api/library':return self.reply(json.dumps(library()).encode())
        if path=='/api/ping':return self.reply(json.dumps(PING,separators=(',',':')).encode())
        if path=='/api/cache':
            try:
                usage=parse_qs(urlsplit(self.path).query).get('usage')==['1']
                result=cache_management.manage(auto_covers) if usage else auto_covers.snapshot()
                return self.reply(json.dumps(result).encode())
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
                    data=posters.local(key).read_bytes() if preload.download(CAT[key]) else None
                else:
                    data=posters.thumbnail(key,CAT[key]['pic'])
            except OSError:
                data=None
            return self.image_reply(data)
        if path.startswith('/api/artwork/'):
            key=path.removeprefix('/api/artwork/')
            if key not in CAT or not re.fullmatch(r'[A-Za-z0-9-]+',key):
                return self.reply(b'{}',code=404)
            return self.reply(json.dumps(local_artwork(key)).encode())
        if path.startswith(('/api/scene/', '/scene/')):
            lookup=path.startswith('/api/')
            key=path.removeprefix('/api/scene/' if lookup else '/scene/')
            if key not in CAT or not re.fullmatch(r'[A-Za-z0-9-]+',key):
                return self.reply(b'{}',code=404)
            args=parse_qs(urlsplit(self.path).query)
            if not lookup:
                return self.image_reply(scene_art.cached(key,args.get('v',[''])[0]))
            if self.headers.get('Sec-Fetch-Site','same-origin') not in ('same-origin','none'):
                return self.reply(b'{}',code=403)
            if args.get('preload')==['1'] and auto_covers.hd.suspended():
                return self.reply(b'{"paused":true}')
            info=auto_covers.hd.lookup(CAT[key])
            if info:auto_covers.hd.note_cached(key,'.scene')
            return self.reply(json.dumps(info).encode())
        if path.startswith('/keyart/'):
            key=path[8:]
            if key not in CAT or key not in hero_art.ART:return self.reply(b'{}',code=404)
            args=parse_qs(urlsplit(self.path).query)
            cached=args.get('cached')==['1']
            data=hero_art.get(key,cached=cached,version=args.get('v',[''])[0])
            if data and not cached:auto_covers.hd.note_cached(key,'.hero')
            return self.image_reply(data)
        if path.startswith('/original/'):
            key=path[10:]
            if key not in CAT or not key.isdigit():return self.reply(b'{}',code=404)
            try:
                cached=parse_qs(urlsplit(self.path).query).get('cached')==['1']
                data=posters.cached_original(key) if cached else posters.cover(key,CAT[key]['pic'],original=True)
            except (OSError,ValueError): data=None
            if data and not cached:auto_covers.hd.note_cached(key,'.jpg',data)
            return self.image_reply(data)
        if path.startswith('/cover/'):
            try: data=cover(path[7:])
            except (OSError,ValueError,TimeoutError): data=None
            return self.image_reply(data)
        if path in ['/','/season','/schedule','/browse','/movies','/library','/stats'] or re.fullmatch(r'/anime/[a-zA-Z0-9-]+/?',path): path='/index.html'
        if path in ['/index.html','/app.js','/downloads.js','/icons.js','/style.css','/extra.css',
                    '/motion.js','/motion.css',
                    '/preferences.js','/preferences.css','/schedule.css','/share.js','/share.css',
                    '/discovery.js','/discovery.css','/crops.js','/showcase.js','/showcase.css','/logo.svg','/lucide-LICENSE','/licenses.txt']:
            file=PUBLIC/path[1:]
            if file.is_file():
                mime={'.js':'application/javascript','.svg':'image/svg+xml'}.get(file.suffix,mimetypes.guess_type(file)[0] or 'text/plain')
                content=file.read_bytes()
                if path=='/index.html' and DESKTOP:
                    content=content.replace(b'<html ', b'<html data-desktop ')
                return self.reply(content,mime)
        self.reply(b'{}',code=404)

    def do_POST(self):
        host='127.0.0.1:'+str(self.server.server_port)
        if self.path not in ('/api/library','/api/cache') or self.headers.get('Host')!=host or self.headers.get('Origin','http://'+host)!='http://'+host or self.headers.get('Content-Type')!='application/json':
            return self.reply(b'{}',code=403)
        try:
            cache=self.path=='/api/cache'
            n=num(int(self.headers['Content-Length']),1024 if cache else 32_000_000)
            body=json.loads(self.rfile.read(n))
            if not isinstance(body,dict):raise ValueError
            saved=cache_management.manage(auto_covers,body) if cache else update(body)
        except (ValueError,TypeError,KeyError):
            return self.reply(b'{}',code=400)
        except OSError:
            return self.reply(b'{}',code=500)
        self.reply(json.dumps(saved).encode())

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
