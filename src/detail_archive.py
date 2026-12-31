"""Build and read the small, catalog-only subset of the official Bangumi Archive."""
from collections import defaultdict
from datetime import date
import json
from pathlib import Path
import re
import zipfile

# Anime positions from bangumi/common, subject_staffs.yml. Use the same display
# order as the live subject infobox when credits exist only as person links.
POSITIONS = {2: '导演', 1: '原作', 10: '系列构成', 8: '人物设定', 67: '动画制作', 6: '音乐',
             3: '脚本', 11: '美术监督', 13: '色彩设计', 17: '摄影监督', 44: '音响监督',
             28: '剪辑', 63: '制作'}
STAFF = tuple(POSITIONS.values())
ROLES = {1: '主角', 2: '配角', 3: '客串'}
FILENAME = 'bangumi_details.jsonl'


def animation_studio(credits):
    """Keep animation companies separate from the production committee (制作)."""
    return ' / '.join(dict.fromkeys(name.strip() for role, name in credits
                                     if role == '动画制作' and isinstance(name, str) and name.strip()))


class Index:
    """Keep byte offsets and animation credits for the catalog, not entire details."""
    def __init__(self, path):
        self.path = path
        self.offsets = {}
        self.studios = {}
        self.date = ''
        try:
            with path.open('rb') as stream:
                self.date = date.fromisoformat(json.loads(stream.readline())['date']).isoformat()
                offset = stream.tell()
                for line in stream:
                    try:
                        row = json.loads(line)
                        self.offsets[row['id']] = offset
                        studio = animation_studio(row.get('staff', [])) or animation_studio(row.get('persons', []))
                        if studio:
                            self.studios[row['id']] = studio
                    except (ValueError, KeyError, TypeError):
                        pass
                    offset += len(line)
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def get(self, key):
        if key not in self.offsets:
            return {}
        try:
            with self.path.open('rb') as stream:
                stream.seek(self.offsets[key])
                row = json.loads(stream.readline())
            if row['id'] == key:
                cast = [dict(name=name, role=role, cast=actor) for name, role, actor in row.pop('characters')]
                people = [dict(role=role, name=name) for role, name in row.pop('persons', [])]
                return dict(characters=cast, subjects=row.pop('subjects'), persons=people, subject=row)
        except (OSError, ValueError, KeyError, TypeError):
            pass
        return {}


def staff_list(infobox):
    # Only scalar fields, as in series.decode. Skip aliases and compound wiki syntax.
    info = {}
    for line in infobox.splitlines():
        if line.startswith('|'):
            key, _, value = line[1:].partition('=')
            value = value.strip()
            if value and not value.startswith('{'):
                info[key.strip()] = value
    return [[key, info[key]] for key in STAFF if key in info]


def records(archive, ids):
    def rows(name):
        with archive.open(name + '.jsonlines') as stream:
            for line in stream:
                yield json.loads(line)

    items = {}
    for obj in rows('subject'):
        key = str(obj['id'])
        if obj['type'] != 2 or key not in ids:
            continue
        items[key] = dict(id=key, score=obj['score'], votes=sum(obj['score_details'].values()),
                          summary=obj['summary'].strip()[:1600], staff=staff_list(obj['infobox']),
                          characters=[], subjects=[])
    if not items:
        raise ValueError('No matching Bangumi animations')
    related = defaultdict(list)
    for link in rows('subject-relations'):
        key, other = str(link['subject_id']), str(link['related_subject_id'])
        if key in items and other in items and key != other:
            related[key].append((link['order'], other))
    for key, links in related.items():
        items[key]['subjects'] = list(dict.fromkeys(other for _, other in sorted(links)))

    roles = defaultdict(list)
    for link in rows('subject-characters'):
        key = str(link['subject_id'])
        if key in items:
            roles[key].append((link['type'], link['order'], link['character_id']))
    # A character may have different actors across seasons or remakes.
    cast = {(key, cid): [] for key, links in roles.items() for _, _, cid in sorted(links)[:40]}
    for link in rows('person-characters'):
        pair = str(link['subject_id']), link['character_id']
        if pair in cast:
            cast[pair].append(link['person_id'])
    character_ids = {cid for _, cid in cast}
    actor_ids = {pid for people in cast.values() for pid in people}
    names = {r['id']: r['name'] for r in rows('character') if r['id'] in character_ids}
    credits = defaultdict(list)
    for link in rows('subject-persons'):
        key, position = str(link['subject_id']), link['position']
        if key in items and not items[key]['staff'] and position in POSITIONS:
            credits[key, position].append(link['person_id'])
            actor_ids.add(link['person_id'])
    actors = {r['id']: r['name'] for r in rows('person') if r['id'] in actor_ids}
    for key, item in items.items():
        if not item['staff']:
            item['persons'] = [[role, actors[p]] for position, role in POSITIONS.items()
                               for p in credits.get((key, position), ()) if actors.get(p)][:60]
    for key, links in roles.items():
        for role, _, cid in sorted(links)[:40]:
            if names.get(cid):
                people = dict.fromkeys(actors[p] for p in cast[key, cid] if actors.get(p))
                items[key]['characters'].append([names[cid], ROLES.get(role, ''), '、'.join(people)])
    return items


def build(path):
    import catalog
    match = re.fullmatch(r'dump-(\d{4}-\d{2}-\d{2})\.\d{6}Z\.zip', path.name)
    if not match:
        raise ValueError('Use the original dump-YYYY-MM-DD.hhmmssZ.zip filename')
    stamp = date.fromisoformat(match[1]).isoformat()
    ids = {a['id'] for a in catalog.read('catalog.json') + catalog.read('extra.json')}
    ids.update(str(a['id']) for day in catalog.read('calendar.json') for a in day['items'])
    with zipfile.ZipFile(path) as archive:
        items = records(archive, ids)
    output = catalog.ROOT / 'data' / FILENAME
    tmp = output.with_suffix('.tmp')
    with tmp.open('w', encoding='utf8', newline='\n') as stream:
        print(json.dumps(dict(date=stamp)), file=stream)
        for key in sorted(items, key=int):
            print(json.dumps(items[key], ensure_ascii=False, separators=(',', ':')), file=stream)
    tmp.replace(output)
    print(stamp, len(items), {k: sum(bool(a[k]) for a in items.values())
                             for k in ('score', 'summary', 'staff', 'characters', 'subjects')})


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    build(parser.parse_args().archive)
