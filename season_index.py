"""Match public seasonal listings to our catalog. Only rebuilding needs bs4."""
from collections import defaultdict, Counter
from pathlib import Path
from datetime import date
import json,re,unicodedata,time,sys
from urllib.parse import urlencode
from bs4 import BeautifulSoup
from bangumi import read_url,write

DATA=Path(__file__).resolve().parent/'data'
CACHE=DATA/'season_sources'
CACHE.mkdir(exist_ok=True)
def load(f):return json.loads((DATA/f).read_text(encoding='utf8'))
def norm(s):return re.sub(r'[\W_]+','',unicodedata.normalize('NFKC',s).lower())

def fetch():
    y=date.today().year
    for year in range(y,y-10,-1):
        for i in range(4):
            code=f'{year}{3*i+1:02}'
            urls={'m':'https://mikanani.me/Home/BangumiCoverFlowByDayOfWeek?'+urlencode(dict(year=year,seasonStr='冬春夏秋'[i]))}
            if code>='201910':urls['y']='https://yuc.wiki/'+code+'/'
            for source,url in urls.items():
                path=CACHE/(source+code+'.html')
                if path.exists() and ('--refresh' not in sys.argv or year<y):continue
                try:
                    raw=read_url(url,timeout=15)
                    if (b'an-text' if source=='m' else b'title_jp') in raw:write(path,raw)
                except OSError:print('Unavailable',url)
                time.sleep(.8)

def build():
    mikan={}
    for x in load('source.json')['items']:
        ids={s['site']:str(s['id']) for s in x['sites'] if s.get('id')}
        if 'bangumi' in ids and 'mikan' in ids:mikan[ids['bangumi']]=ids['mikan']
    m_ids=defaultdict(dict)
    m_names=defaultdict(dict)
    y_names=defaultdict(set)
    m_pics=defaultdict(dict)
    y_pics=defaultdict(dict)
    for file in CACHE.glob('[ym]2?????.html'):
        doc=BeautifulSoup(file.read_text(encoding='utf8'),'html.parser')
        key=file.stem[1:]
        if file.stem[0]=='y':
            for p in doc.select('[class*="title_jp"],[class*="title_cn"]'):
                t=norm(p.get_text(strip=True))
                if t:y_names[key].add(t)
                img=p.find_previous('img',attrs={'width':'180px'})
                if t and img and img.get('data-src','').startswith('https://i0.hdslb.com/bfs/'):
                    y_pics[key][t]=img['data-src']
        else:
            for a in doc.select('a.an-text[href*="/Bangumi/"]'):
                section=a.find_parent(attrs={'data-dayofweek':True})
                if section is None:continue
                d=int(section['data-dayofweek'])
                day=(d or 7) if d<7 else 0
                code=a['href'].split('/')[-1]
                poster=section.find('span',attrs={'data-bangumiid':code})
                if poster and poster.get('data-src','').startswith('/images/Bangumi/'):
                    m_pics[key][code]='https://mikanani.me'+poster['data-src']
                m_ids[key][code]=day
                m_names[key][norm(a.get_text(strip=True))]=day
    catalog={a['id']:a for a in load('catalog.json')+load('extra.json')}
    for day in load('calendar.json'):
        for a in day['items']:
            stamp=a['air_date']
            catalog.setdefault(str(a['id']),dict(title=a.get('name_cn') or a['name'],jp=a['name'],aliases=[],
                year=int(stamp[:4]),q=(int(stamp[5:7])-1)//3,type='TV'))
    out={}
    fallback={}
    for k,a in catalog.items():
        if a['year']<2017:continue
        key=f"{a['year']}{3*a['q']+1:02}"
        names={norm(t) for t in [a['title'],a['jp'],*a['aliases']] if t}
        exact=m_ids[key].get(mikan.get(k,''))
        if exact is None:exact=next((m_names[key][s] for s in sorted(names) if s in m_names[key]),None)
        hit=bool(y_names[key]&names)
        m_url=m_pics[key].get(mikan.get(k,''))
        y_urls={y_pics[key][s] for s in names if s in y_pics[key]}
        urls=([m_url] if m_url else [])+(list(y_urls) if len(y_urls)==1 else [])
        if urls:fallback[k]=urls
        if hit or exact is not None or k in mikan:
            out[k]=dict(yuc=hit,mikan=exact is not None,mday=exact or 0,mid=mikan.get(k,''))
    write(DATA/'season_index.json',json.dumps(out,separators=(',',':')).encode())
    write(DATA/'season_covers.json',json.dumps(fallback,separators=(',',':')).encode())
    print('Yuc',sum(bool(x) for x in y_names.values()),'Mikan',sum(bool(x) for x in m_ids.values()),Counter((val['mikan'],val['yuc']) for val in out.values()))
    for year in (2017,2019,2023,2026):
        print(year,[(sum(a['year']==year and a['q']==q and out.get(k,{}).get('mikan',False) for k,a in catalog.items()),sum(a['year']==year and a['q']==q and out.get(k,{}).get('yuc',False) for k,a in catalog.items())) for q in range(4)])

if __name__=='__main__':
    if '--fetch' in sys.argv:fetch()
    build()
