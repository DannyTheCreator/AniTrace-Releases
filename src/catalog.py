"""Build the local catalog and enrich its tag index from Bangumi Archive."""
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

def matched_anime(items, database):
    """Use the same exact site IDs and precedence for the catalog and its tag index."""
    sites = [('mal','myanimelist.net'),('aniList','anilist.co'),('anidb','anidb.net')]
    prefixes = tuple('https://'+base+'/anime/' for _,base in sites)
    by_url = {u:a for a in database for u in a['sources'] if u.startswith(prefixes)}
    seen = set()
    for item in items:
        ids = {x['site']:str(x['id']) for x in item['sites'] if x.get('id')}
        urls = ['https://'+base+'/anime/'+ids[k] for k,base in sites if k in ids]
        a = next((by_url[u] for u in urls if u in by_url),{})
        key = subject_key(ids)
        if not key or key in seen or not item.get('begin') or 'hentai' in a.get('tags',[]): continue
        seen.add(key)
        yield key, item, ids, urls, a

GENRES = dict(zip('fantasy adventure romance mystery sports comedy action drama music historical magic school thriller horror mecha crime'.split(),
                  '奇幻 冒险 恋爱 悬疑 运动 喜剧 动作 剧情 音乐 历史 魔法 校园 惊悚 恐怖 机甲 犯罪'.split()))
GENRES.update({'science fiction':'科幻','slice of life':'日常','iyashikei':'治愈','sci-fi':'科幻','school life':'校园'})

def build():
    result, lookup = {}, {}
    for key,item,ids,urls,a in matched_anime(read('source.json')['items'], read('manami.json')['data']):
        date = dt.datetime.fromisoformat(item['begin'].replace('Z','+00:00')).astimezone(dt.timezone(dt.timedelta(hours=9))).date()
        season = a.get('animeSeason',{})
        year, q = date.year, (date.month-1)//3
        if item['type']!='movie' and season.get('season') in ('WINTER','SPRING','SUMMER','FALL') and season.get('year'):
            y, s = season['year'], ['WINTER','SPRING','SUMMER','FALL'].index(season['season'])
            if abs((year-y)*4+q-s)<=1: year,q=y,s
        title = item['titleTranslate'].get('zh-Hans') or [item['title']]
        for u in urls: lookup[u]=key
        result[key]=dict(id=key,title=title[0],jp=item['title'],aliases=list(dict.fromkeys(title[1:]+item['titleTranslate'].get('en',[])[:1]+[a.get('title','')])),
            year=year,q=q,date=str(date),end=item.get('end','')[:10],type={'web':'ONA','movie':'剧场版','tv':'TV','ova':'OVA'}[item['type']],
            eps=a.get('episodes',0),score=0,aid=ids.get('aniList',''),roman=a.get('title',''),
            tags=list(dict.fromkeys(v for k,v in GENRES.items() if k in a.get('tags',[]))),
            pic='',
            studio=' / '.join(a.get('studios',[])[:3]),related=a.get('relatedAnime',[]))
    for entry in result.values():
        entry['related']=list(dict.fromkeys(lookup[u] for u in entry['related'] if u in lookup and lookup[u]!=entry['id']))
    (ROOT/'data/catalog.json').write_text(json.dumps(list(result.values()),ensure_ascii=False,separators=(',',':')),encoding='utf8')
    print(len(result),Counter(a['type'] for a in result.values()))

# Exact labels, in picker order. Empty tuples are supplied by Bangumi only.
DETAIL_TAGS = {
    '原作来源': {
        '原创': ('original work',),
        '漫画改': ('based on a manga', 'based on a 4-koma manga', 'based on a webtoon'),
        '小说改': ('based on a novel', 'based on a light novel'),
        '轻小说改': ('based on a light novel',),
        '游戏改': ('based on a video game', 'based on a mobile game', 'based on an otome game',
                 'based on a visual novel', 'game adaptation'),
        '影视改': (),
        '动画改': (),
    },
    '受众': {
        '少年向': ('shounen',),
        '少女向': ('shoujo',),
        '青年向': ('seinen',),
        '女性向': ('josei',),
        '子供向': ('kids', 'kodomo'),
    },
    # Only the additional IDs need storing. The catalog already supplies the rest.
    '基础题材': dict.fromkeys(GENRES.values(), ()),
    '改编细分': {
        '手游改': ('based on a mobile game',),
        '视觉小说改': ('based on a visual novel',),
        '四格改': ('based on a 4-koma manga',),
        '绘本改': ('based on a picture book',),
        '网漫改': ('based on a webtoon',),
        '卡牌改': ('based on a card game',),
        '乙女游戏改': ('based on an otome game',),
    },
    '特色题材': {
        '机战': ('piloted robot',),
        '穿越': (),
        '武侠': ('wuxia',),
        '玄幻': (),
        '灵异': ('ghost stories',),
        '公路片': (),
        '同人': (),
        '乙女': (),
        '轮回': (),
        '寿命论': (),
        '太空': ('outer space', 'space travel'),
        '架空历史': ('alternate history',),
    },
    '风格氛围': {
        '萌系': ('moe',),
        '催泪': (),
        '致郁': (),
        '励志': (),
        '温馨': (),
        '黑暗': (),
        '电波': (),
        '意识流': (),
        '猎奇': (),
        '吐槽': (),
        '无厘头': ('nonsense-comedy',),
        '沙雕': (),
    },
    '世界设定': {
        '异世界': ('isekai', 'summoned into another world'),
        '转生': ('reincarnation',),
        '时间旅行': ('time travel', 'time-travel'),
        '时间循环': ('time loop',),
        '平行世界': ('parallel world', 'parallel universe', 'parallel worlds'),
        '虚拟世界': ('virtual world', 'virtual reality'),
        '末世': ('post-apocalyptic', 'post apocalypse', 'apocalyptic fiction'),
        '赛博朋克': ('cyberpunk',),
        '蒸汽朋克': ('steampunk',),
        '人工智能': ('artificial intelligence',),
        '反乌托邦': ('dystopian', 'dystopia'),
        '太空歌剧': ('space opera',),
    },
    '奇幻元素': {
        '超能力': ('super power', 'superpowers', 'psi-powers'),
        '魔法少女': ('magical girl', 'mahou shoujo'),
        '魔法学校': ('magic school',),
        '变身': ('henshin',),
        '妖怪': ('youkai',),
        '吸血鬼': ('vampire', 'vampires'),
        '精灵': ('elf',),
        '龙族': ('dragons', 'dragon'),
        '怪兽': ('kaiju', 'daikaijuu'),
        '地下城': ('dungeon',),
        '神话': ('mythology', 'japanese mythology', 'greek mythology'),
        '暗黑奇幻': ('dark fantasy',),
    },
    '故事看点': {
        '战斗': ('fighting', 'fighting-shounen', 'combat'),
        '热血': ('fighting-shounen', 'hard work and guts'),
        '推理': ('detective', 'detectives'),
        '智斗': ('battle of wits', 'mind games'),
        '心理': ('psychological', 'psychological drama'),
        '战争': ('war',),
        '军事': ('military',),
        '谍战': ('espionage',),
        '武术': ('martial arts',),
        '枪战': ('gunfights',),
        '生存': ('survival', 'struggle to survive'),
        '大逃杀': ('battle royale',),
    },
    '青春生活': {
        '青春': ('coming of age', 'coming-of-age', 'youth'),
        '社团': ('school club', 'school clubs', 'afterschool club', 'after school club'),
        '高中': ('high school', 'high school life'),
        '大学': ('college', 'university'),
        '职场': ('workplace', 'working life', 'work life'),
        '美食': ('gourmet',),
        '料理': ('cooking', 'food preparation'),
        '旅行': ('travel', 'traveling'),
        '乡村': ('rural', 'countryside'),
        '露营': ('camping',),
        '宠物': ('pets', 'pet'),
        '育儿': ('parenting', 'parenthood'),
    },
    '情感关系': {
        '友情': ('friendship',),
        '家庭': ('family', 'family life'),
        '初恋': ('first love',),
        '单恋': ('unrequited love',),
        '纯爱': (),
        '轻百合': (),
        '党争': (),
        '青梅竹马': ('childhood friends',),
        '三角恋': ('love triangle',),
        '恋爱喜剧': ('romantic comedy',),
        '百合': ('yuri', 'girls love', "girls' love"),
        'BL': ("boys' love", 'boys love', 'shounen ai', 'shounen-ai'),
        '后宫': ('female harem', 'harem'),
        '逆后宫': ('reverse harem', 'male harem'),
        '婚姻': ('marriage',),
    },
    '角色类型': {
        '群像': ('ensemble cast',),
        '女主角': ('female protagonist',),
        '男主角': ('male protagonist',),
        '动物主角': ('animal protagonists',),
        '超级英雄': ('superhero', 'superheroes', 'super hero'),
        '反英雄': ('anti-hero', 'antihero'),
        '傲娇': ('tsundere',),
        '中二病': ('chuunibyou',),
        '大小姐': ('ojou-sama',),
        '女仆': ('maid', 'maids'),
        '武士': ('samurai',),
        '忍者': ('ninja',),
    },
    '兴趣文化': {
        '偶像': ('idol', 'idols', 'idols (female)'),
        '乐队': ('band', 'bands', 'musical band'),
        '摇滚': ('rock music',),
        '古典音乐': ('classical music',),
        '舞蹈': ('dancing', 'dance'),
        '演艺圈': ('showbiz',),
        '绘画': ('drawing',),
        '摄影': ('photography',),
        '宅文化': ('otaku culture',),
        '角色扮演': ('cosplay', 'cosplaying'),
        '电子游戏': ('video games',),
        '卡牌对战': ('card games', 'card battle'),
    },
    '体育竞技': {
        '棒球': ('baseball', 'school baseball'),
        '足球': ('soccer', 'association football'),
        '篮球': ('basketball',),
        '排球': ('volleyball',),
        '网球': ('tennis',),
        '乒乓球': ('table tennis',),
        '游泳': ('swimming',),
        '滑冰': ('ice skating', 'ice-skating', 'figure skating'),
        '拳击': ('boxing',),
        '自行车': ('cycling', 'cycle sport', 'bicycling'),
        '赛车': ('motorsport', 'auto racing', 'formula racing', 'street racing'),
        '团队运动': ('team sports', 'team sport'),
    },
    '表现形式': {
        '泡面番': ('short episodes',),
        '短片': ('short movie', 'shorts'),
        '单元剧': ('episodic',),
        '短篇集': ('anthology', 'short story collection'),
        '总集篇': ('recap',),
        '全三维': ('full cgi',),
        '定格动画': ('stop motion', 'stop motion animation'),
        '水彩风': ('watercolour style',),
        'Q版': ('chibi', 'chibi style'),
        '搞笑': ('gag', 'gag humor', 'absurdist humour', 'surreal comedy'),
        '恶搞': ('parody',),
        '黑色幽默': ('black humour',),
    },
}

def detail_tags(items, database, catalog):
    groups = {name: {tag: [] for tag in labels} for name, labels in DETAIL_TAGS.items()}
    sports = {'sports', 'sport', 'team sports', 'team sport', 'combat sports', 'combat sport',
              'cycle sport', 'racing', 'auto racing', 'formula racing', 'street racing'}
    for key, item, _, _, anime in matched_anime(items, database):
        if key not in catalog:
            continue
        tags = set(anime.get('tags', []))
        # A detective in the cast alone does not imply a mystery plot.
        if 'mystery' not in tags:
            tags.difference_update(('detective', 'detectives'))
        # Discard one-off shorts, films and regular-length episodes.
        duration = anime.get('duration', {})
        if (item['type'] == 'movie' or anime.get('episodes') == 1 or
                (duration.get('unit') == 'SECONDS' and duration['value'] > 600)):
            tags.discard('short episodes')
        if 'original work' in tags and any(t.startswith('based on ') for t in tags):
            tags.discard('original work')
        for name, labels in DETAIL_TAGS.items():
            # Isolated scenes (e.g. a beach volleyball game) also receive sport tags.
            if name == '体育竞技' and tags.isdisjoint(sports):
                continue
            for tag, terms in labels.items():
                if not tags.isdisjoint(terms):
                    groups[name][tag].append(key)
    return groups

TAG_ALIASES = {
    '漫改': '漫画改', '轻改': '轻小说改', 'GAL改': '视觉小说改',
    '治愈系': '治愈', '短片集': '短篇集', '泡面': '泡面番',
    'GL': '百合', '耽美': 'BL', '乙女向': '乙女', '爱情': '恋爱', '萝卜': '机甲',
}
SOURCE_PARENT = {
    '轻小说改': '小说改', '四格改': '漫画改', '网漫改': '漫画改',
    '视觉小说改': '游戏改', '手游改': '游戏改', '乙女游戏改': '游戏改',
}

def add_bangumi_tags(groups, lines, catalog):
    """Merge exact anime IDs. Wiki categories take priority over inferred classifications."""
    by_title = {key: set() for key in catalog}
    by_tag = {}
    for labels in groups.values():
        for tag, keys in labels.items():
            by_tag[tag] = keys
            for key in keys:
                by_title[key].add(tag)
            keys.clear()
    sources = set(groups['原作来源']) - SOURCE_PARENT.keys()
    audiences = set(groups['受众'])
    featured = {}
    for line in lines:
        subject = json.loads(line)
        key = str(subject['id'])
        if subject['type'] != 2 or key not in catalog:
            continue
        names = [TAG_ALIASES.get(t, t) for t in subject.get('meta_tags') or []]
        public = set(names)
        public.update(SOURCE_PARENT[t] for t in public & SOURCE_PARENT.keys())
        # Keep wiki tags first, then frequent user tags. Do not bundle free-form text.
        popular = sorted(subject.get('tags') or [], key=lambda t: t['count'], reverse=True)
        names.extend(TAG_ALIASES.get(t['name'], t['name']) for t in popular if t['count'] >= 5)
        tags = by_title[key]
        tags.update(t for t in names if t in by_tag)
        if public & sources:
            tags.difference_update((sources - public) |
                                   {t for t, parent in SOURCE_PARENT.items() if parent not in public})
        if public & audiences:
            tags.difference_update(audiences - public)
        featured[key] = list(dict.fromkeys(names))
    for key, tags in sorted(by_title.items()):
        tags.update(SOURCE_PARENT[t] for t in tags & SOURCE_PARENT.keys())
        if (tags & sources) - {'原创'}:
            tags.discard('原创')
        if key in featured:
            featured[key] = [t for t in featured[key] if t in tags]
        for tag in tags.difference(catalog[key]):
            by_tag[tag].append(key)
    return {key: names for key, names in featured.items() if names}

def build_detail_tags(source, database, archive):
    catalog = {a['id']: a['tags'] for a in read('catalog.json')}
    groups = detail_tags(json.loads(source.read_bytes())['items'], json.loads(database.read_bytes())['data'], catalog)
    with zipfile.ZipFile(archive) as z, z.open('subject.jsonlines') as lines:
        featured = add_bangumi_tags(groups, lines, catalog)
    blocks, covered = [], set()
    for name, labels in groups.items():
        lines = []
        for tag, keys in labels.items():
            if not keys and name != '基础题材':
                raise ValueError(f'No matching anime for {tag}')
            covered.update(keys)
            values = json.dumps(sorted(keys), separators=(',', ':'))
            lines.append(f'    "{tag}": {values}')
        blocks.append(f'  "{name}": {{\n' + ',\n'.join(lines) + '\n  }')
    blocks.append('  "_aliases": ' + json.dumps(TAG_ALIASES, ensure_ascii=False))
    lines = [f'    "{key}": ' + json.dumps(names, ensure_ascii=False) for key, names in featured.items()]
    blocks.append('  "_bangumi": {\n' + ',\n'.join(lines) + '\n  }')
    (ROOT/'data/detail_tags.json').write_text('{\n' + ',\n'.join(blocks) + '\n}\n', encoding='utf8', newline='\n')
    print('Detail tags:', sum(map(len, groups.values())), 'Titles:', len(covered))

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
    parser.add_argument('--detail-tags', type=Path, nargs=3, metavar=('SOURCE', 'MANAMI', 'ARCHIVE'),
                        help='Index browse tags from bangumi-data, Anime Offline Database and a Bangumi Archive ZIP')
    args = parser.parse_args()
    if args.titles:
        build_titles(args.titles)
    elif args.official_sites:
        build_sites(args.official_sites)
    elif args.detail_tags:
        build_detail_tags(*args.detail_tags)
    else:
        build()
