"""Public Bangumi details. The local view never waits for a network request."""
import json,re,time,threading
from concurrent.futures import Future
import bangumi
from app_paths import cache_dir
from detail_archive import FILENAME, Index, STAFF

CACHE=cache_dir('series')
ARCHIVE=Index(bangumi.ROOT/'data'/FILENAME)
PARTS=('subject','characters','subjects','persons')
WEEK=86400*7
inflight={}
request_lock=threading.Lock()

def decode(part,obj):
    if part=='subject':
        info={f.get('key'):f.get('value') for f in obj.get('infobox') or [] if isinstance(f.get('value'),str)}
        return dict(**bangumi.basic(obj),officialSite=info.get('官方网站','').strip(),
                    staff=[[k,info[k]] for k in STAFF if info.get(k)],
                    tags=[t['name'] for t in obj.get('tags') or [] if t.get('name')][:8])
    if not isinstance(obj,list):raise ValueError('Expected a list of '+part)
    if part=='characters':
        return [dict(name=x['name'],photo=(x.get('images') or {}).get('small',''),role=x.get('relation',''),
                     cast='、'.join(y['name'] for y in x.get('actors') or [])) for x in obj[:40]]
    if part=='subjects':
        return [str(x['id']) for x in obj if x.get('type')==2]
    return [dict(role=x.get('relation',''),name=x['name']) for x in obj[:60]]

def valid(key,part,data):
    """Check the shape used by the UI, including older cache files."""
    if part=='subject':
        if not isinstance(data,dict) or str(data.get('id'))!=key:return False
        score=data.get('score',0)
        return (any(data.get(k) for k in ('score','summary','cn','original','officialSite','staff','pic','eps'))
                and type(score) in (float,int) and 0<=score<=10
                and all(type(data.get(k,0)) is int and data.get(k,0)>=0 for k in ('votes','eps'))
                and all(isinstance(data.get(k,''),str) for k in ('summary','cn','original','pic','officialSite'))
                and isinstance(data.get('staff',[]),list)
                and all(isinstance(pair,list) and len(pair)==2 and all(isinstance(s,str) for s in pair)
                        for pair in data.get('staff',[]))
                and isinstance(data.get('tags',[]),list) and all(isinstance(s,str) for s in data.get('tags',[])))
    if not isinstance(data,list):return False
    if part=='subjects':return all(isinstance(s,str) and s.isdecimal() for s in data)
    return all(isinstance(row,dict) and isinstance(row.get('name'),str)
               and all(isinstance(row.get(k,''),str) for k in ('photo','role','cast')) for row in data)

def cached(path,key,part):
    try:
        stamp=path.stat().st_mtime
        data=json.loads(path.read_bytes())
        if valid(key,part,data):return data,stamp
    except (OSError,ValueError,RecursionError):
        pass
    return None,0

def save(path,data):
    try:
        bangumi.write(path,json.dumps(data,ensure_ascii=False).encode())
    except OSError:
        # Full or read-only disk: the response is still useful for this visit.
        pass

def local(key):
    """Read each tab independently, preferring even expired good files to the snapshot."""
    if not re.fullmatch(r'[0-9]+',key):raise ValueError()
    archive=ARCHIVE.get(key)
    parts={}
    fresh=[]
    archived=[]
    for part in PARTS:
        saved,stamp=cached(CACHE/f'{key}-{part}.json',key,part)
        if saved is not None:
            parts[part]=saved
            if time.time()-stamp<WEEK:fresh.append(part)
        elif archive.get(part) and valid(key,part,archive[part]):
            parts[part]=archive[part]
            archived.append(part)
        if part=='subject':
            # The old basic cache lacks staff. It must not suppress a full refresh.
            basic,updated=cached(bangumi.INFO/f'{key}.json',key,part)
            if basic and updated>stamp:
                subject=parts.setdefault(part,dict(id=key))
                subject.update({k:v for k,v in basic.items() if v and k not in ('staff','tags')})
    return dict(parts=parts,fresh=fresh,archived=archived,date=ARCHIVE.date)

def fetch(key,part,path):
    # Share failures as well as successes. A queued caller must not start
    # another eight-second timeout after the first caller's request fails.
    with request_lock:
        pending=inflight.get(path)
        if pending is None:
            owner=inflight[path]=Future()
    if pending is not None:return pending.result()
    try:
        url='v0/subjects/'+key+('' if part=='subject' else '/'+part)
        try:
            obj=json.loads(bangumi.read_api(url))
            if part=='subject' and (not isinstance(obj,dict) or str(obj.get('id'))!=key or obj.get('type')!=2):
                raise ValueError('Wrong Bangumi subject')
            parsed=decode(part,obj)
            if not valid(key,part,parsed):raise ValueError('Malformed Bangumi detail')
        except (ValueError,KeyError,TypeError,AttributeError,RecursionError) as exc:
            raise ValueError('Invalid Bangumi response') from exc
        save(path,parsed)
        owner.set_result(parsed)
        return parsed
    except BaseException as exc:
        owner.set_exception(exc)
        raise
    finally:
        with request_lock:
            del inflight[path]

def get(k,part,*,need_site=False,fresh_only=False):
    if not re.fullmatch(r'[0-9]+',k) or part not in PARTS:raise ValueError()
    path=CACHE/f'{k}-{part}.json'
    saved,stamp=cached(path,k,part)
    if saved is not None and time.time()-stamp<WEEK and (not need_site or 'officialSite' in saved):
        return saved
    try:
        return fetch(k,part,path)
    except (OSError,ValueError) as exc:
        # An archive without a homepage is not evidence that no homepage exists.
        if need_site and isinstance(exc,ValueError):raise OSError('Invalid Bangumi response') from exc
        if fresh_only or need_site:raise
        if saved is not None:return saved
        fallback=local(k)['parts'].get(part)
        if fallback is not None:return fallback
        raise
