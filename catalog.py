"""Build a local catalog from bangumi-data and the Anime Offline Database."""
import json
import argparse
import zipfile
import datetime as dt
from pathlib import Path
from collections import Counter
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
def read(name):
    return json.loads((ROOT/'data'/name).read_text(encoding='utf8'))

def subject_key(ids):
    key = ids.get('bangumi') or next((k+ids[k] for k in ['mal','aniList','anidb','tmdb'] if k in ids),None)
    return key.replace('/','-') if key else None

def official_sites(items, catalog):
    """Match by catalog ID only. A shared franchise page can advertise another season."""
    pages = {}
    for item in items:
        ids = {s['site']:str(s['id']) for s in item['sites'] if s.get('id')}
        key = subject_key(ids)
        url = item.get('officialSite') or ''
        page = urlsplit(url)
        if (key in catalog and page.scheme == 'https' and page.hostname and
                page.username is None and page.port in (None, 443) and not page.query):
            pages[key] = page._replace(path=page.path or '/', fragment='').geturl()
    counts = Counter(v.rstrip('/') for v in pages.values())
    return {k:v for k,v in pages.items() if counts[v.rstrip('/')] == 1}

def build_sites(source):
    catalog = {a['id'] for a in read('catalog.json')}
    pages = official_sites(json.loads(source.read_bytes())['items'], catalog)
    if not pages:
        raise ValueError('No matching official sites')
    (ROOT/'data/official_sites.json').write_text(
        json.dumps(pages, ensure_ascii=False, sort_keys=True, indent=2)+'\n', encoding='utf8')
    print('Official sites:', len(pages))

def build():
    genres = dict(zip('fantasy adventure romance mystery sports comedy action drama music historical magic school thriller horror mecha crime'.split(),
                      '奇幻 冒险 恋爱 悬疑 运动 喜剧 动作 剧情 音乐 历史 魔法 校园 惊悚 恐怖 机甲 犯罪'.split()))
    genres.update({'science fiction':'科幻','slice of life':'日常','iyashikei':'治愈','sci-fi':'科幻','school life':'校园'})
    by_url = {u:a for a in read('manami.json')['data'] for u in a['sources'] if u.startswith(('https://myanimelist.net/anime/','https://anilist.co/anime/','https://anidb.net/anime/'))}
    result, lookup = {}, {}
    for item in read('source.json')['items']:
        ids = {x['site']:str(x['id']) for x in item['sites'] if x.get('id')}
        urls = ['https://'+base+'/anime/'+ids[k] for k,base in [('mal','myanimelist.net'),('aniList','anilist.co'),('anidb','anidb.net')] if k in ids]
        a = next((by_url[u] for u in urls if u in by_url),{})
        if set(a.get('tags',[])) & {'hentai'}: continue
        if not item.get('begin'): continue
        date = dt.datetime.fromisoformat(item['begin'].replace('Z','+00:00')).astimezone(dt.timezone(dt.timedelta(hours=9))).date()
        season = a.get('animeSeason',{})
        year, q = date.year, (date.month-1)//3
        if item['type']!='movie' and season.get('season') in ('WINTER','SPRING','SUMMER','FALL') and season.get('year'):
            y, s = season['year'], ['WINTER','SPRING','SUMMER','FALL'].index(season['season'])
            if abs((year-y)*4+q-s)<=1: year,q=y,s
        title = item['titleTranslate'].get('zh-Hans') or [item['title']]
        key = subject_key(ids)
        if not key: continue
        if key in result: continue
        for u in urls: lookup[u]=key
        result[key]=dict(id=key,title=title[0],jp=item['title'],aliases=list(dict.fromkeys(title[1:]+item['titleTranslate'].get('en',[])[:1]+[a.get('title','')])),
            year=year,q=q,date=str(date),end=item.get('end','')[:10],type={'web':'ONA','movie':'剧场版','tv':'TV','ova':'OVA'}[item['type']],
            eps=a.get('episodes',0),score=0,aid=ids.get('aniList',''),roman=a.get('title',''),
            tags=list(dict.fromkeys(v for k,v in genres.items() if k in a.get('tags',[]))),
            pic='',
            studio=' / '.join(a.get('studios',[])[:3]),related=a.get('relatedAnime',[]))
    for entry in result.values():
        entry['related']=list(dict.fromkeys(lookup[u] for u in entry['related'] if u in lookup and lookup[u]!=entry['id']))
    (ROOT/'data/catalog.json').write_text(json.dumps(list(result.values()),ensure_ascii=False,separators=(',',':')),encoding='utf8')
    print(len(result),Counter(a['type'] for a in result.values()))

def title_index(lines, ids):
    """Keep only animation names for exact Bangumi IDs in the public catalog."""
    titles = {}
    for line in lines:
        subject = json.loads(line)
        key = str(subject['id'])
        if subject['type'] != 2 or key not in ids:
            continue
        cn = (subject.get('name_cn') or '').strip()
        original = (subject.get('name') or '').strip()
        if cn or original:
            titles[key] = [cn, original]
    return titles

def build_titles(archive):
    ids = {a['id'] for a in read('catalog.json') + read('extra.json')}
    ids.update(str(a['id']) for d in read('calendar.json') for a in d['items'])
    with zipfile.ZipFile(archive) as z, z.open('subject.jsonlines') as lines:
        titles = title_index(lines, ids)
    if not titles:
        raise ValueError('No matching Bangumi animation titles')
    path = ROOT/'data/bangumi_titles.json'
    path.write_text(json.dumps(titles, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
    print('Bangumi titles:', len(titles), 'Chinese:', sum(bool(cn) for cn, _ in titles.values()))

if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--titles', type=Path, help='Index titles from an official Bangumi Archive ZIP')
    parser.add_argument('--official-sites', type=Path, help='Index unique official pages from bangumi-data dist/data.json')
    args = parser.parse_args()
    if args.titles:
        build_titles(args.titles)
    elif args.official_sites:
        build_sites(args.official_sites)
    else:
        build()
