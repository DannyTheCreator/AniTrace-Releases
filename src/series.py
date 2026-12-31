"""Public Bangumi details. The local view never waits for a network request."""
import json,os,re,time,threading
from concurrent.futures import Future
import bangumi
from app_paths import cache_dir
from detail_archive import FILENAME, Index, STAFF, animation_studio

CACHE=cache_dir('series')
ARCHIVE=Index(bangumi.ROOT/'data'/FILENAME)
PARTS=('subject','characters','subjects','persons')
WEEK=86400*7
inflight={}
request_lock=threading.Lock()

def person_studio(people):
    return animation_studio((p.get('role'),p['name']) for p in people)

def decode(part,obj):
    if part=='subject':
        info,studios={},[]
        for field in obj.get('infobox') or []:
            key,value=field.get('key'),field.get('value')
            if key=='动画制作':
                values=value if isinstance(value,list) else [value]
                studios.extend((key,x.get('v') if isinstance(x,dict) else x) for x in values)
            elif isinstance(value,str):info[key]=value
        if studios:info['动画制作']=animation_studio(studios)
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
        return (any(data.get(k) for k in ('score','summary','cn','original','officialSite','staff','pic','eps','animationStudio'))
                and type(score) in (float,int) and 0<=score<=10
                and all(type(data.get(k,0)) is int and data.get(k,0)>=0 for k in ('votes','eps'))
                and data.get('eps',0)<=99999 and type(data.get('epsConfirmed',False)) is bool
                and all(isinstance(data.get(k,''),str) for k in ('summary','cn','original','pic','officialSite','animationStudio'))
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
        with path.open('rb') as stream:
            stamp=os.fstat(stream.fileno()).st_mtime
            raw=stream.read()
        data=json.loads(raw)
        if valid(key,part,data):return data,stamp
    except (OSError,ValueError,RecursionError):
        pass
    return None,0

def catalog_summary(info):
    fields = ('id', 'cn', 'original', 'eps', 'epsConfirmed', 'score', 'votes', 'pic', 'summary', 'tags')
    summary = {k:info[k] for k in fields if k in info}
    studio = animation_studio(info.get('staff', []))
    if studio:
        summary['animationStudio'] = studio
    return summary

def catalog_subjects(catalog):
    """Reuse validated list fields without opening thousands of unchanged files."""
    index = CACHE / '.catalog-v1.json'
    try:
        saved = json.loads(index.read_bytes())
        if not isinstance(saved, dict):
            saved = {}
    except (OSError, ValueError, RecursionError):
        saved = {}
    current = {}
    for root, suffixes in ((bangumi.INFO, ('.json',)), (CACHE, ('-subject.json', '-persons.json'))):
        try:
            entries = os.scandir(root)
        except OSError:
            continue
        with entries:
            for entry in entries:
                suffix = next((s for s in suffixes if entry.name.endswith(s)), None)
                if not suffix:
                    continue
                key = entry.name.removesuffix(suffix)
                if key not in catalog:
                    continue
                try:
                    if not entry.is_file(follow_symlinks=False):
                        continue
                    meta = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                # Windows supplies these fields with the directory listing.
                token = [meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns]
                people = suffix == '-persons.json'
                if suffix == '-subject.json':
                    # Keep existing rows marked as including tags. Rebuild older
                    # rows that skipped them when genres and a studio were known.
                    token.append(True)
                row = saved.get(entry.name)
                if not (isinstance(row, list) and len(row) == 2 and row[0] == token
                        and (isinstance(row[1], str) if people else valid(key, 'subject', row[1]))):
                    info, _ = cached(root / entry.name, key, 'persons' if people else 'subject')
                    if info is None:
                        continue
                    row = [token, person_studio(info) if people else catalog_summary(info)]
                current[entry.name] = row
                if people:
                    if row[1]:yield key, meta.st_mtime, dict(personStudio=row[1])
                else:
                    yield key, meta.st_mtime, row[1]
    if current != saved:
        save(index, current)

def save(path,data):
    try:
        bangumi.write(path,json.dumps(data,ensure_ascii=False).encode())
    except OSError:
        # Full or read-only disk: the response is still useful for this visit.
        pass

def needs_episode_check(subject,known_eps):
    # Pre-1.2 files mixed regular episodes and specials in a single field.
    return bool(known_eps and subject and subject.get('eps') and subject['eps']!=known_eps
                and 'epsConfirmed' not in subject)

def local(key,*,known_eps=None,only=None):
    """Read each tab independently, preferring even expired good files to the snapshot."""
    if not re.fullmatch(r'[0-9]+',key) or only is not None and only not in PARTS:raise ValueError()
    archive=None
    parts={}
    fresh=[]
    archived=[]
    for part in PARTS:
        if only is not None and part!=only:continue
        saved,stamp=cached(CACHE/f'{key}-{part}.json',key,part)
        if saved is not None:
            parts[part]=saved
            if time.time()-stamp<WEEK and not (part=='subject' and needs_episode_check(saved,known_eps)):
                fresh.append(part)
        else:
            if archive is None:archive=ARCHIVE.get(key)
            if archive.get(part) and valid(key,part,archive[part]):
                parts[part]=archive[part]
                archived.append(part)
        if part=='subject':
            # The old basic cache lacks staff. It must not suppress a full refresh.
            basic,updated=cached(bangumi.INFO/f'{key}.json',key,part)
            if basic and updated>stamp:
                subject=parts.setdefault(part,dict(id=key))
                subject.update({k:v for k,v in basic.items() if v and k not in ('staff','tags','eps','epsConfirmed')})
                if basic.get('eps') and (basic.get('epsConfirmed') or not subject.get('eps')):
                    subject.update(eps=basic['eps'],epsConfirmed=basic.get('epsConfirmed',False))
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

def get(k,part,*,need_site=False,fresh_only=False,known_eps=None):
    if not re.fullmatch(r'[0-9]+',k) or part not in PARTS:raise ValueError()
    path=CACHE/f'{k}-{part}.json'
    saved,stamp=cached(path,k,part)
    if (saved is not None and time.time()-stamp<WEEK and (not need_site or 'officialSite' in saved)
            and not (part=='subject' and needs_episode_check(saved,known_eps))):
        return saved
    try:
        return fetch(k,part,path)
    except (OSError,ValueError) as exc:
        # An archive without a homepage is not evidence that no homepage exists.
        if need_site and isinstance(exc,ValueError):raise OSError('Invalid Bangumi response') from exc
        if fresh_only or need_site:raise
        if saved is not None:return saved
        fallback=local(k,only=part)['parts'].get(part)
        if fallback is not None:return fallback
        raise
