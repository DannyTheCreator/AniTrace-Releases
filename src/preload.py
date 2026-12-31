"""Preload recent thumbnails and collect high-resolution artwork across the catalog."""
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from datetime import date
from functools import cache
from urllib.error import HTTPError
from urllib.parse import urlsplit
import json
import logging
import threading
import time
import shutil

import bangumi
import art_preload
import cache_management
import posters

sessions = threading.local()
PROVIDERS = {'lain.bgm.tv':'Bangumi','cdn.myanimelist.net':'MyAnimeList',
             'static.wixstatic.com':'Argflix','media2.firstshowing.net':'FirstShowing',
             'u.livechart.me':'LiveChart','mikanani.me':'蜜柑','i0.hdslb.com':'Yuc',
             'cdn.anime-planet.com':'Anime-Planet','image.tmdb.org':'TMDB',
             'www.mbs.jp':'MBS','www.asahi.co.jp':'朝日放送'}
SOURCES = {k:v for k,v in json.loads((posters.DATA/'cover_sources.json').read_bytes()).items()
           if urlsplit(v).scheme=='https' and urlsplit(v).hostname in PROVIDERS}
SEASON = json.loads((posters.DATA/'season_covers.json').read_bytes())

def supplement(a):
    key=a['id']
    for url in SEASON.get(key,[]):
        parsed=urlsplit(url)
        if parsed.scheme!='https' or parsed.hostname not in {'mikanani.me','i0.hdslb.com'}:
            continue
        try:
            data=store_image(key,url)
            if data:
                label=PROVIDERS[parsed.hostname]
                if cache_management.write_image(posters.THUMBS/(key+'.source'),label.encode()):
                    a['coverSource']=label
                return data
        except (OSError,ValueError):
            continue

def source_label(key):
    return PROVIDERS[urlsplit(SOURCES[key]).hostname]

@cache
def session_class():
    """Load the optional HTTP client only when a thumbnail needs downloading."""
    try:
        from requests import Session
        return Session
    except ImportError:
        return None

def fetch(url, timeout, limit):
    """Reuse connections within each worker. The standard library works on its own too."""
    session = session_class()
    if session is None:
        return bangumi.read_url(url, timeout=timeout, limit=limit)
    if not hasattr(sessions,'client'):
        sessions.client = session()
        sessions.client.headers['User-Agent'] = bangumi.UA
    with sessions.client.get(url,timeout=timeout,stream=True) as r:
        if r.status_code != 200:
            raise HTTPError(url,r.status_code,r.reason,r.headers,None)
        data = r.raw.read(limit+1,decode_content=True)
        if len(data)>limit:
            raise ValueError('Oversized image')
        return data

def targets(catalog, year):
    return [x for x in list(catalog.values()) if year-9 <= x['year'] <= year]

def available():
    return {name[:-4] for root in (posters.THUMBS,bangumi.COVERS)
            for name,info in cache_management.image_entries(root) if info.st_size}

def store_image(key,url):
    data=fetch(url,10,1_500_000)
    if posters.valid_image(data):
        cache_management.write_image(posters.THUMBS/(key+'.jpg'),data)
        return data

def preview(a):
    """Return the verified bytes directly so the image route need not reopen the file."""
    key=a['id']
    if not key.isdigit() and key not in SOURCES and key not in SEASON:
        return
    cached=posters.cached_preview(key)
    if cached or posters.cooldown>time.monotonic():
        return cached
    try:
        if key in SOURCES and not a['pic'].startswith('https://lain.bgm.tv/'):
            return store_image(key,SOURCES[key])
        if not key.isdigit():
            return supplement(a)
        url=a['pic']
        if url.startswith((posters.RESIZED,posters.ORIGINAL)):
            data=posters.thumbnail(key,url,timeout=10,reader=fetch)
            if data or posters.cooldown>time.monotonic():
                return data
            # An outdated CDN path may still have a valid current image on Bangumi.
        # Some titles have an ID but no URL in the index.
        return store_image(key,'https://api.bgm.tv/v0/subjects/'+key+'/image?type=common')
    except HTTPError as exc:
        posters.rate_limit(exc)
        if exc.code in (404,410):
            return supplement(a)
    except Exception as exc:
        logging.debug('Cover %s: %s',key,exc)

def download(a):
    return bool(preview(a))

class Preloader:
    def __init__(self,catalog,refresh,settings=None):
        self.catalog=catalog
        self.refresh=refresh
        self.settings=settings
        self.status={'phase':'checking','total':0,'cached':0,'missingId':0,'year':date.today().year}
        self.stop=threading.Event()
        self.paused=threading.Event()
        self.wake=threading.Event()
        config = cache_management.preferences(settings)
        if config['paused']:
            self.paused.set()
        self.hd = art_preload.ArtworkPreloader(catalog, SOURCES, self.paused, self.stop, config['hd'])

    def set_paused(self,paused):
        if paused:
            self.paused.set()
        else:
            self.paused.clear()
        self.wake.set()
        self.hd.wake.set()

    def _progress(self,cached):
        year=date.today().year
        rows=targets(self.catalog,year)
        missing=[a for a in rows if a['id'] not in cached]
        jobs=[a for a in missing if a['id'].isdigit() or a['id'] in SOURCES or a['id'] in SEASON]
        return dict(year=year,total=len(rows),cached=len(rows)-len(missing),
                    missingId=len(missing)-len(jobs)),jobs

    def snapshot(self,cached=None):
        result=dict(self.status,paused=self.paused.is_set(),hd=self.hd.snapshot())
        if cached is None and result['paused']:
            # Browsing still downloads covers while the preload thread sleeps.
            cached=available()
        if cached is not None:
            result.update(self._progress(cached)[0])
        if result['paused']:
            result['phase']='paused'
            result.pop('next',None)
        elif self.wake.is_set():
            result['phase']='checking'
            result.pop('next',None)
        return result

    def inventory(self):
        progress,jobs=self._progress(available())
        self.status=dict(progress,phase='checking')
        return sorted(jobs,key=lambda a:(a['id'] not in SOURCES,-a['year'],-a['q'],-posters.priority(a)))

    @cache_management.image_request
    def _download(self,item):
        return not self.paused.is_set() and download(item)

    def batch(self):
        jobs=self.inventory()
        self.status['phase']='running'
        if not jobs:
            return
        failures=i=0
        active=set()
        # Up to 8 new requests per second, 6 in flight. Reserve 2 slots for the UI.
        with ThreadPoolExecutor(max_workers=6,thread_name_prefix='poster') as pool:
            while i<len(jobs) or active:
                if self.stop.is_set() or self.paused.is_set() or posters.cooldown>time.monotonic() or failures>=12:
                    break
                if i<len(jobs) and len(active)<6:
                    if i%40==0 and shutil.disk_usage(posters.THUMBS).free<256*1024**2:
                        self.status['phase']='disk'
                        return
                    active.add(pool.submit(self._download,jobs[i]))
                    i+=1
                    self.stop.wait(.125)
                else:
                    done,active=wait(active,return_when=FIRST_COMPLETED)
                    for task in done:
                        ok=task.result()
                        if ok:
                            self.status['cached']+=1
                        failures=0 if ok else failures+1

    def run(self):
        retry=0
        while not self.stop.is_set():
            self.wake.clear()
            try:
                if not self.paused.is_set():
                    self.refresh()
                    self.batch()
                phase=self.status['phase']
                pending=self.inventory()
                if self.paused.is_set():
                    retry=0
                    delay=86400
                elif phase=='disk':
                    self.status['phase']='disk'
                    delay=1800
                elif pending:
                    self.status['phase']='retry'
                    delay=max(min(120*2**min(9,retry),6*3600),posters.cooldown-time.monotonic())
                    retry+=1
                else:
                    self.status['phase']='idle'
                    retry=0
                    delay=86400
            except Exception:
                logging.exception('Automatic poster preload')
                self.status['phase']='retry'
                delay=300
            self.status['next']=int(time.time()+delay)
            # Wake immediately on a setting change. Keep stop.set() compatible
            # with the existing desktop and server shutdown paths.
            deadline=time.monotonic()+delay
            while not self.stop.is_set() and time.monotonic()<deadline:
                if self.wake.wait(min(1,deadline-time.monotonic())):
                    break

    def start(self):
        thread=threading.Thread(target=self.run,name='cover-preload',daemon=True)
        self.art_thread=threading.Thread(target=self.hd.run,name='artwork-preload',daemon=True)
        thread.start()
        self.art_thread.start()
        return thread

    def close(self):
        self.stop.set()
        self.wake.set()
        self.hd.wake.set()
        if hasattr(self,'art_thread'):
            self.art_thread.join(timeout=1)
        try:
            self.hd.flush()
        except OSError:
            logging.exception('Saving artwork progress')
