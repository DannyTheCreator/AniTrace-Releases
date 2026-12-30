"""Find a subject's key visual for the expanded shelf, independently of carousel picks."""
from concurrent.futures import CancelledError
from contextlib import nullcontext
from functools import lru_cache, partial
from hashlib import sha256
from html.parser import HTMLParser
from http.client import HTTPException, HTTPSConnection
from io import BytesIO
import ipaddress
import json
from math import ceil
import re
import socket
import ssl
import threading
import time
import unicodedata
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urljoin, urlsplit

from app_info import USER_AGENT
import cache_management
import posters
import series


SITES = json.loads((posters.DATA / 'official_sites.json').read_bytes())
MAX_IMAGE = 12_000_000
MAX_PAGE = 1_500_000
MAX_HEADER = 8192
WEEK = 7 * 86400
RETRY = 6 * 3600
# Verified decorative assets with ambiguous filenames. An updated image at
# the same URL remains eligible, as do other shows' social previews.
REJECTED_LAYERS = {
    '43a19d24c921a40d0b44e0d45c1dc3c788e82a73d7e443378aaa397ad6ee0701',  # 211068 cutout
    '236743487ddf92bfb6d94ab0a53674bf1d9e603bc309d943a6803879de21bbb2',  # 536270 star field
    '4a0f2bd5e72a999a0c712e2669e577373552290024f5640fd97505dca900129b',  # 708167 overlay
    '42fb05dbf7824990aceca6eef5fff727e8714c05a9a83ba18ec61ce729f2c4fe',  # 464593 title card
    '87f329b0696722d832f13c55c9101c7b52b55f0e39947f1d313a519a54cf219f',  # 504591 logo
    '656abec93ef7561445650f01f1fde8ea50a8bf736f1a1d13128fd8115cba90c7',  # 390794 scenery
    '14a5b14117e37da4e9bb292643f367e8668214884d09a94f6a207a06f0ecf90a',  # 418512 video still
    '8d62b7119d4dd79694bb16b108c6fbfb3bc995993d4709dc3a66e2b73d79b8bb',  # 389571 side layer
    '25817cdc8c3619fe12b468a80e7cd1bba8649504b988b90ce369da52638a3c83',  # 334495 blank main.jpg
    '51d7d3c6539dd917f50c2657b38f759aad0ffaffe530fc105489c062c0bcd637',  # 220631 third-season ad
    '06a4bc808f4d12b062fa5f0a678be6060bade11fe05a404ea4b141cd7cb71d34',  # 708167 separate layer
    '2900c2f9c10c10896d39d647d80b876f288741d9bdbb0884d3583d923e33a273',  # 326859 separate layer
    '2d62571164680aa424be602f8de5a739f942d7667bfd299b352871ff377c3f5c',  # 480545 separate layer
    'b0ec8331fde0cc194bc7ebdc8dd813642b86156072f054bb89ebb1c596953a22',  # 516227 separate layer
    '220390fbb574e937cc740cd59c9c434848cc1fe0ff74f337ee57dfe19e265535',  # 529078 sequel announcement
    '69eb5eb19c7318c0ad76e0cfe5a189ae79bcc8fd72bd40a734bf74700e21af54',  # 545695 empty background
    '95d57f5e533f2aa57dcfe4a14a34c4621c36c0ef746497dacc47ea4cfc8f3843',  # 459725 sequel announcement
    '416d0a122d72d2a50c79c3bafcfe4cd1a106d7fbcdd8ceff36c65c90ed0f5811',  # 468115 separate layer
    '2ec16b15f9c852fe0493d943669b2c30a8f5637b6fbba2b8c36e1c06f0cb6edf',  # 435926 watermarked sample
    'fcca8d532638b60fab5467f469fa064c1bc36aa34b7550a5230fa74d71a631a0',  # 384672 separate layer
    'c86c00f497cf9d45f99080b21ad8cd969fa114de419a0ae0647a1da71ac561ca',  # 425992 separate layer
    'aa238adb682adb2dfa9b847511036da9bc22e5c6ed6d3fbbba3ba8ff1e076edb',  # 394260 season 3
    'f3581f3d822d705d3d5a54c4006c63d5fe6268ad74d6f456ce5581b9199a5ba2',  # 365297 separate layer
    '98048712475dd89aaeb2ea08dd024295a4777b49b5c538df8d7d0c1355ffcd1b',  # 339694 cast advertisement
    '54c2fa0bfb2e02e0e7d932207560cd2fb6a025b5807acbd82ef6250fd78a9536',  # 305390 separate layer
    '88c9a2011f04dd9cb50d27158c53e515dcce96b11b2ad54449e265fa4569df04',  # 328140 separate layer
    '3a16835b2be83a95af8aab7ab0434c2b77dadd323eb06dd359d5d217568f6dce',  # 243787 separate layer
    '0c74f6faac8b14e6afcef833fe0311d3f532a7a1f8a53417b754b49cb1a6ed1e',  # 255667 separate layer
    '7099c642a366aeb66e9397e10538b885a1290ae2c031e4a02e858ca4ce0b7429',  # 240366 separate layer
    '520f588d07cb3d9fe45c9c181cec0a3b1e4405f908a5b44ba948b849528c4573',  # 173303 separate layer
    '4ccbfb35e107e012854d84b8646e18cdd1a17ff3e13a11f29632191311c71da2',  # 133608 ad collage
    '5e47c5156e58759fa72fe239dfd2cc68c5e255e8977710bd0bdf38871d2ce17b',  # 127979 separate layer
    '840b3dd54c255fdcadf8ddc35b45e6e7a3351c636bae784d4c18f34e288838b6',  # 133962 notice
    'ae67fae3575caffcf3b52141ebe873f846bda120d34b28429aecd65d8b2432f7',  # 141187 separate layer
    'edd871950dcea6a2890ecd2857953fa67747ae8761c5c310ad3fb20b7a973ef8',  # 4421 site menu
    '6433423760d9e2491c57fd7bb2b4f2aa0e303f8dd6437d9a052978915c8e5c1d',  # 293618 episode preview
    'ef167dc7c729c97555ffb0c99d5a22b307d2860a54b50c65c5d4c327cece3b6b',  # 1027 franchise logo
    '2492fd2aae7786e211977980e3edd3b9cf891e87eed06e1e50a5001f44e4eb4c',  # 118783 repeating pattern
    '79faefcf5e271b668d465277180b3d80cc4846810e8b482bde8fad306db3e235',  # 455355 schedule
    '9518ef3119467385846a1e9108242cd1533f96c310641db0965334d3bb308a49',  # 582598 broadcast announcement
    '89c60343a7b481903c6042dd22eba1e095860ef510891c48d42a08aa50c72ae0',  # 558088 menu cutout
    '4c8c58b7a527a08e0666463ea379e9d978149dd35e61782db246eca2b8496441',  # 617123 eye detail
}
# A franchise may serve the current season's poster from several old pages.
# Restrict only verified files, not URLs or the whole franchise domain.
VISUAL_OWNERS = {
    '8cc60b5ec5a5e11271f527c75803c59af14d5d94df0990917ea9a4742a3caf7d': '46213',  # Anohana movie
    'a6a832e9bfc850a10759aa52d3c5916e77d4b4d0fa140fbc7f072a79f3eb124c': '54942',  # DOG DAYS, season 3
    'a8f93e59d248de4611df30e9813914e1a8b9e08ecc2d499cb22c51ad2c1759fb': '199392',
    '975e479c0ae665baeaa654273118035fed9f5224fc95d351a41a729eb58397c5': '242391',
    '3584edf6fe5de2468ba1de7544a270e69470ea63edb2bf17c2efc091a5818f1e': '170772',
    '3e46255133875b114b162fea2092613e526b851f1fa2526a778a7ca2eadd324f': '251009',
    'd47dcb451bdf41961b64d948693a9de30d8269a93575102d305399dc7f0f83bf': 'tmdbtv-286359',
    '870645e1b3574cb4918aae08508bd81012945d38c2ee2defcfcba385bb61fe82': '278815',
    '55d9f7a368176858bb39d5e33737e96c7e23710663a6e7e41babbdc4f908c1ee': '270060',
    '609991fa1ed6a1dc1626c6304737c9b341c66d5443d7f6c5091e032e89119ad0': '410936',
    'd71ee61c40d5299339e4118d392d6c8d8d8061026fdf20ced1007383af60985a': '501958',
    '32fd2ce4d5866875613e0a9c23b20cb9f92c49fe7e2ceec16f5a6debbeb4c6fc': '494044',
    'ef88db584f03ea7c41cc78de5e2cc56414fda3ff5534000b64919ccf7fd87d4e': '359527',
    '8ecfe76b4539605405bcba338a652c4b38707d51cbeaafc2c17b687587122971': '338150',
    'b1be52023b3b326f36167b2277b923be7cf59e2516d6bcbbb09e1c2c230913ff': '487209',
    '9c2a84f8fb7f54fbd2da0e1f954b790a7dfdab0fd5058f0c38323bfa10e0b6df': '425936',
    'ca2c4bcc26b8bc10cf19e6f3afda4b69fcb213ce2de509afbe6f14f215418e2e': '532772',  # not 476412
    'e6ebfb3ef24c70afd129b75bf61f4f103f6b2ab3ad57ab408d6d14729ec1a616': '443446',  # not 325808
    '280e6969bb4fd5b5a53c3b7bbf54ba8a4c9454e4ca0d4a8b6c7e1ae47d173cfe': '481865',  # not 379456
    'f085eb9e6ecfa08bf09d2373e88362413d3119688eaa4aa4d2e7e4699580fec3': '418484',  # not 341168
    '1a2f3cde9505086933414ef2f2878bb048a3d3841823a5d54a64d92425065f06': '302228',  # not 279219
    '858b77a0060a127caf97c87e4617b7967240d4544f790520899098e8badb5a8a': '452627',  # not 277518
    'ba1aa756fc8a0fdf460b948b0454209ec934b5f88eb18469a0b0c5bdb9017a19': '242216',  # not 183878
    '175316c17cdb582c3c222e57ebe3395a198057242e1272bff0e471b09f5a0808': '228625',  # not 100205
    '5bf117eb29844c8ccee25acd6247249e5bb987c4df112fd0169d8115c8062296': '530725',  # not 1600
    '014dda95d0f2e42726cdc66511098b5709fd5651267b25379bcc6a01bcdd44a6': '343996',  # not 304150
    '0015a5c4eca4c3ecc036dce16ff177df35b0d94fa2499fb87c7392897714bd55': '637802',  # not 489820
    'f87fc99e9419cd3e62a4ede46d8274d54419217dc122f5d4e110b8be112a0eb3': '510788',  # not 510789
    'fd3452fdd3a217d585b1ca1a430ac1b59b3984afa16d6286b69ac98c579ce287': '442523',  # season 2, second cour
    '069cdb833ab0eeb42af391eef097b9e4876ca120f5657f177880876e1f58ef19': '399820',  # season 2, first cour
    '4c1051d0ea365a4cf8b168da8135ebec177585c8ebc1505f6082c7ef29ce0f76': '192906',  # Berserk, second season
}
slots = threading.BoundedSemaphore(2)
background_slots = threading.BoundedSemaphore(7)
background_subject = threading.BoundedSemaphore(2)
background_hosts = {}
locks = [threading.Lock() for _ in range(127)]
retry_after = {}
temporary = set()


class LegacyTimeout(TimeoutError):
    """An old HTTP listing has never been confirmed to work over HTTPS."""


def origin(url):
    parsed = urlsplit(url)
    host = parsed.hostname or ''
    if (parsed.scheme != 'https' or parsed.username is not None or parsed.port not in (None, 443)
            or not re.fullmatch(r'(?:[a-z0-9-]+\.)+[a-z]{2,}', host)
            or len(url) > 2048 or '\\' in url or any(ord(c) < 32 for c in url)):
        raise ValueError('Invalid official URL')
    return host


def public_socket(host):
    # Connect to the validated address, keeping the original hostname for TLS and Host.
    for *_, addr in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM):
        ip = ipaddress.ip_address(addr[0])
        if not ip.is_global or ip.is_multicast or ip.is_reserved:
            continue
        try:
            return socket.create_connection((str(ip), 443), timeout=6)
        except OSError:
            continue
    raise OSError('No public address')


def fetch(url, limit, etag=''):
    host = origin(url)
    parsed = urlsplit(url)
    path = quote(parsed.path or '/', safe="/%:@!$&'()*+,;=-._~")
    if parsed.query:
        path += '?' + quote(parsed.query, safe="/%?:@!$&'()*+,;=-._~")
    context = ssl.create_default_context()
    conn = HTTPSConnection(host, timeout=6, context=context)
    headers = {'User-Agent': f'{USER_AGENT} (official artwork)'}
    if etag:
        headers['If-None-Match'] = etag
    try:
        with public_socket(host) as raw:
            conn.sock = context.wrap_socket(raw, server_hostname=host)
        conn.request('GET', path, headers=headers)
        with conn.getresponse() as response:
            if response.status == 304 and etag:
                return None, etag
            # Do not follow redirects, execute scripts or load other page resources.
            if response.status == 429 or response.status >= 500:
                raise OSError('Official site temporarily unavailable')
            if response.status != 200 or (response.length or 0) > limit:
                raise ValueError('Unexpected response')
            length = response.length
            body = response.read(limit + 1)
            if len(body) > limit or (length is not None and len(body) != length):
                raise ValueError('Incomplete or oversized response')
            return body, (response.getheader('ETag') or '')[:256]
    finally:
        conn.close()


def dimensions(data):
    """Read the encoded dimensions without decompressing arbitrary images."""
    if not posters.valid_image(data):
        raise ValueError('Invalid image')
    if data.startswith(b'\x89PNG') and data[12:16] == b'IHDR' and data[-8:-4] == b'IEND':
        return int.from_bytes(data[16:20]), int.from_bytes(data[20:24])
    if data.startswith(b'RIFF') and int.from_bytes(data[4:8], 'little') + 8 == len(data):
        kind = data[12:16]
        if kind == b'VP8X' and len(data) >= 30 and not data[20] & 2:
            return tuple(1 + int.from_bytes(data[i:i+3], 'little') for i in (24, 27))
        if kind == b'VP8 ' and data[23:26] == b'\x9d\x01\x2a':
            return tuple(int.from_bytes(data[i:i+2], 'little') & 0x3fff for i in (26, 28))
        if kind == b'VP8L' and data[20:21] == b'\x2f':
            size = int.from_bytes(data[21:25], 'little')
            return (size & 0x3fff) + 1, ((size >> 14) & 0x3fff) + 1
    if data.startswith(b'\xff\xd8'):
        i = 2
        while i + 9 < len(data) and data[i] == 0xff:
            if data[i+1] == 0xff:
                i += 1
                continue
            size = int.from_bytes(data[i+2:i+4])
            if size < 2 or i + 2 + size > len(data):
                break
            if data[i+1] in (0xc0, 0xc1, 0xc2):
                return int.from_bytes(data[i+7:i+9]), int.from_bytes(data[i+5:i+7])
            i += 2 + size
    raise ValueError('Unknown image dimensions')


def normalized(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', text).casefold())


def belongs_to(key, digest):
    return digest not in REJECTED_LAYERS and VISUAL_OWNERS.get(digest, key) == key


class Visuals(HTMLParser):
    """Only consider main visuals on the matching show's own origin."""
    VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())
    # The same exclusion applies to discovery, the reviewed index and disk
    # caches. A "key visual" label must not override an episode or trailer.
    STILL = re.compile(
        r'(?:^|[/_.@\s-])(?:stories|story|episodes?|ep|scenes?|stills?|screen[_-]?(?:shots?|caps?)|'
        r'captures?|caps?|cuts?|shots?|clips?|footage|previews?|trailers?|titspot|pv|op|ed|sample|synopsis|'
        r'video[_-]?(?:thumb(?:nail)?s?|stills?)|s\d{1,3}e\d{1,4}|'
        r'goods|merch|products?|benefits?|bonus)(?:\d+)?(?=$|[/_.@\s-])|'
        r'場面(?:カット|写真|画像|写)|先行カット|あらすじ|'
        r'第\s*[0-9０-９一二三四五六七八九十百]+\s*[話话集]|先行(?:場面|映像)|'
        r'予告(?:編|映像)?|本編映像|特典|グッズ|剧照|劇照|截图|截圖|正片片段|先行图|先行圖', re.I)
    POSTER = re.compile(
        r'(?:(?:key|main)[_\s-]?(?:visual|art)|(?:^|[/_.\s-])posters?(?=$|\d|[/_.@\s-])|'
        r'キービジュアル|メイン(?:ビジュアル|ヴィジュアル)|本ビジュアル|ポスター|主视觉|主視覺|海报|海報)', re.I)
    KV = re.compile(r'(?:^|[/_.\s-])kv(?=$|\d|[/_.@\s-])', re.I)
    WIDE = re.compile(r'(?:^|[/_.\s-])(?:wide|landscape|horizontal|16[x_-]9)(?=$|\d|[/_.@\s-])|[横橫](?:版|型|長|向)', re.I)
    LAYER = re.compile(
        r'(?:^|[/_.\s-])(?:bg|background|backdrop|overlay|effect|deco(?:ration)?|particle|'
        r'grad(?:ient)?|star|btn|button|logo|icon|badge|txt|text|ttl|title|copy|catchcopy|'
        r'shadow|blank|placeholder|dummy|spacer|bnr|warning|thm|thum(?:b(?:nail)?)?|'
        r'(?:visual|kv|mv|fv|vs)(?:[-_]?|\d+)(?:layer|parts)|catch\d+|cha?r[-_]?\d+|'
        r'caption|credits?|date|year|onair|chara(?:cter)?[-_](?:item|part|layer))\d*(?=$|[/_.@\s-])',
        re.I)

    @classmethod
    def decorative(cls, url):
        # Keep the host and query out of asset classification. A theatrical
        # release can legitimately use /movie/ as its root directory.
        path = urlsplit(url).path
        name = path.rsplit('/', 1)[-1]
        if re.search(r'/(?:movie|video)/(?:dance|music)[_-]mv[._-]|/popup/(?:webp/)?news[_-]\d{8}\.', path, re.I):
            return True
        if re.search(r'/(?:movie|video)/mv[-_](?:op|ed)(?:[-_.])', path, re.I):
            return True
        # A stand-alone slogan can be called catch.webp. A complete visual
        # with its slogan printed on it can be called kv03_catch.jpg.
        if re.fullmatch(r'(?:catch|tagline)(?:[-_]?\d+)?(?:[-_](?:pc|sp))?\.\w+', name, re.I):
            return True
        if re.fullmatch(r'(?:mv|kv|fv)\d*_p\d+\.(?:png|webp)', name, re.I):
            return True
        if re.fullmatch(r'(?:kv|fv|mv)[_-](?:moni|monitor)[_-][a-z0-9]+\.\w+', name, re.I):
            return True
        # Some sites split one illustration into separately animated planes.
        if re.search(r'(?:^|[_-])(?:(?:key|main)[_-]?)?(?:visual|kv|fv|mv)\d*[_-]'
                     r'(?:back|middle|front|flont|left|right)\.\w+$', name, re.I):
            return True
        return cls.LAYER.search(name) or re.search(r'(?:^|[_.-])chara(?:cter)?\d*[_.-]', name, re.I)

    def __init__(self, page):
        super().__init__()
        self.page = page
        self.host = origin(page)
        self.in_title = False
        self.title = ''
        self.links = {}
        self.parents = []
        self.social = {}

    @staticmethod
    def asset_path(src):
        try:
            parsed = urlsplit(src)
            path = unquote(parsed.path)
        except ValueError:
            return ''
        # These are the title of the Babylonia TV series and the Prime
        # Video image CDN, not episode seven or a promotional video folder.
        if parsed.hostname == 'anime.fate-go.us':
            path = path.removeprefix('/ep7-tv/')
        if parsed.hostname == 'm.media-amazon.com':
            path = path.removeprefix('/images/S/pv-target-images/')
        # Some CDNs split the first bytes of an asset UUID into directories.
        # A matching /f7/ed/56/f7ed56... prefix is not an ending-credits label.
        return re.sub(r'/([\da-f]{2})/([\da-f]{2})/([\da-f]{2})/(?=\1\2\3[\da-f]{2}-)', '/', path, flags=re.I)

    @classmethod
    def still(cls, url):
        parsed = urlsplit(url)
        host = parsed.hostname or ''
        path = cls.asset_path(url)
        return bool(host.endswith(('.ytimg.com', '.youtube.com', '.youtube-nocookie.com'))
                    or host in ('youtube.com', 'youtu.be', 'ytimg.com', 'youtube-nocookie.com')
                    or (host.endswith('.b-ch.com') and path.startswith('/ttl2/'))
                    or cls.STILL.search(path)
                    or re.search(r'/(?:videos?|watch)/.*\.(?:png|jpe?g|webp)$', path, re.I)
                    or re.search(r'(?:^|&)(?:partId|episode(?:Id)?|ep|sceneId)=', unquote(parsed.query), re.I))

    def handle_starttag(self, tag, attrs):
        if tag == 'title':
            # Inline SVG icons can contain a series of their own <title>s.
            self.in_title = not self.title and not any(p[0] == 'svg' for p in self.parents)
            return
        fields = {k:v or '' for k,v in attrs}
        # A <picture> often gives the background and the finished illustration
        # indistinguishable filenames. The enclosing element identifies the layer.
        role = fields.get('class', '') + ' ' + fields.get('id', '')
        skip = (self.parents and self.parents[-1][1]) or tag in ('button', 'video') or bool(self.LAYER.search(role))
        # Staged scenery and linked videos often use the same "mv" or
        # "visual" names as posters. The parent identifies the actual use.
        if (self.STILL.search(role) or 'data-youtube' in fields or 'data-video-id' in fields
                or re.search(r'(?:^|[\s_-])(?:youtube|video|player)(?:$|[\s_-])', role, re.I)):
            skip = True
        if tag == 'a':
            try:
                skip = skip or self.still(fields.get('href', ''))
            except ValueError:
                skip = True
        picture = self.parents[-1][2] if self.parents and self.parents[-1][0] == 'picture' else ''
        if tag not in self.VOID:
            if len(self.parents) >= 256:
                raise ValueError('Excessive HTML nesting')
            self.parents.append((tag, skip, role))
        if skip:
            return
        if tag == 'meta':
            # A generic sharing card may be a still, logo or broadcast notice.
            # Accept it only when the site identifies this image as artwork.
            prop = fields.get('property', '').lower()
            value = fields.get('content', '')
            if prop in ('og:image', 'og:image:url'):
                self.social.pop(value, None)
                self.social[value] = ''
            elif prop == 'og:image:alt' and self.social:
                self.social[next(reversed(self.social))] = value
            return
        if tag not in ('img', 'source'):
            return
        if fields.get('alt', '').strip() in ('背景', 'ロゴ', '放送日時', 'タイトル', '装飾'):
            return
        # A desktop picture may keep a 480px placeholder in src and supply the
        # full poster only in srcset. Prefer its largest labelled variant.
        srcset = fields.get('data-srcset') or fields.get('srcset', '')
        variants = []
        for part in srcset.split(','):
            match = re.fullmatch(r'\s*(\S+)\s+(\d{1,5}(?:\.\d{1,2})?)([wx])\s*', part)
            if match:
                amount = float(match[2])
                if (match[3] == 'w' and amount >= 900) or (match[3] == 'x' and amount > 1):
                    variants.append((amount, match[1]))
        if variants:
            self.picture_link(max(variants)[1], fields, role, picture, 2)
        url = fields.get('data-src') or fields.get('src') or srcset.split(' ')[0]
        self.picture_link(url, fields, role, picture, int(tag == 'img'))

    def picture_link(self, url, fields, role, picture, bonus):
        # A hostname or a cache-busting query is not evidence of a key visual.
        label = ' '.join((self.asset_path(url), role, picture, fields.get('alt', ''),
                          fields.get('aria-label', ''), fields.get('title', ''))).lower()
        if self.STILL.search(label):
            return
        if re.search(r'logo|button|banner|(?:^|/)(?:bnr|thumb(?:nail)?s?/|news/|chara|goods/|sp/)|_sp\b', label):
            return
        poster = self.POSTER.search(label)
        if poster or self.KV.search(label) or re.search(
                r'visual|ビジュアル|(?:^|[/_. -])(?:mv|fv)(?:\d|[/_. -])|(?:^|/)main\d*\.', label):
            priority = 6 if poster else 4
            w, h = fields.get('width', ''), fields.get('height', '')
            sized = re.fullmatch(r'[0-9]{1,5}', w) and re.fullmatch(r'[0-9]{1,5}', h)
            if self.WIDE.search(label) or (sized and int(w) >= 900 and int(h) >= 720 and int(w) > int(h)):
                priority += 3
            elif re.search(r'(?:^|[/_. -])(?:pc|desktop)(?:$|[/_. -])', label):
                priority += 1
            if re.search(r'teaser|ティザー', label):
                priority = 2
            # First-view sections can list dates and logos before the actual
            # main image, with the same numeric filename pattern for all three.
            if re.search(r'(?:^|[\s_-])(?:fv|kv|mv)[_-]+main(?:$|[\s_-])', role, re.I):
                priority += 2
            elif re.search(r'アニメ化決定|(?:放送|配信)(?:日|開始|決定)', fields.get('alt', '')):
                priority = 1
            self.add(url, priority + bonus)

    def handle_endtag(self, tag):
        if tag == 'title':
            self.in_title = False
        elif tag not in self.VOID:
            for i in range(len(self.parents)-1, -1, -1):
                if self.parents[i][0] == tag:
                    del self.parents[i:]
                    break

    def handle_data(self, text):
        if self.in_title:
            self.title += text

    def add(self, src, priority):
        try:
            url = urljoin(self.page, src).split('#')[0]
            if (origin(url) == self.host and not self.decorative(url) and not self.still(url)
                    and re.search(r'\.(?:jpe?g|png|webp)$', urlsplit(url).path, re.I)):
                self.links[url] = max(priority, self.links.get(url, 0))
        except ValueError:
            pass

    def candidates(self, item):
        if self.still(self.page):
            return []
        title = normalized(self.title)
        name = normalized(item.get('jp') or item['title'])
        if len(name) < 3 or name not in title:
            return []
        # An older show's root page can now promote a sequel.
        if re.search(re.escape(name) + r'(?:第?\d+期|season\d|第\d+シーズン|\d+(?:st|nd|rd|th)season|特別編集版)', title):
            return []
        quoted = [normalized(t) for t in re.findall(r'[「『]([^」』]+)[」』]', self.title)]
        if name not in quoted and any(re.fullmatch(re.escape(name)+r'(?:[2-9]|[1-9]\d)(?:さつめ)?', t) for t in quoted):
            return []
        # A film's homepage may now advertise a sequel with an added subtitle,
        # even if the entire original title is still present in the page title.
        if item.get('type') == '剧场版' or name.startswith(('映画', '劇場版')):
            if name not in quoted and any(t.startswith(name) for t in quoted):
                return []
        for src, alt in self.social.items():
            label = self.asset_path(src) + ' ' + alt
            if (self.POSTER.search(label) or self.KV.search(label)) and not self.STILL.search(label):
                self.add(src, 1)
        links = sorted(self.links, key=self.links.get, reverse=True)
        # A TV series' homepage may now put its theatrical release first.
        # Only filter image paths, never a legitimate movie entry or hostname.
        if item.get('type') in ('TV', 'ONA'):
            links = [url for url in links if not re.search(
                r'(?:^|[/_.-])(?:movie|cinema|theatrical)\d*(?=[/_.-])', urlsplit(url).path, re.I)]
        return links[:2]


def quality(w, h):
    # Prefer enough pixels across BOTH axes for the right-hand frame.
    return min(w, h * 1.4)


def high_resolution(w, h):
    return w >= 900 and h >= 720 and w*h <= 40_000_000 and .48 <= w/h <= 3


def sparse_layer(data):
    """Check transparency once at intake, after the size and pixel bounds."""
    if data.startswith(b'\x89PNG'):
        if len(data) < 1024:  # Empty high-resolution spacers can be a few hundred bytes.
            return True
        if data[25] not in (3, 4, 6) and b'tRNS' not in data[:4096]:
            return False
    elif not data.startswith(b'RIFF') or data[12:16] == b'VP8 ':
        return False
    try:
        # Optional in source installations. The browser also checks the displayed pixels.
        from PIL import Image
    except ImportError:
        return False
    try:
        with Image.open(BytesIO(data), formats=('PNG', 'WEBP')) as image:
            if image.width * image.height > 40_000_000 or getattr(image, 'is_animated', False):
                return True
            if 'A' in image.getbands():
                alpha = image.getchannel('A')
            elif 'transparency' in image.info:
                alpha = image.convert('RGBA').getchannel('A')
            else:
                return False
            return sum(alpha.histogram()[:32]) > image.width * image.height * .8
    except (OSError, SyntaxError, ValueError):
        return True


def existing_quality(key, previous):
    if previous:
        return quality(previous['w'], previous['h'])
    try:
        poster = posters.cached_original(key)
        if poster:
            return quality(*dimensions(poster))
    except (OSError, ValueError):
        pass
    return 0


def background_host(url):
    # Only known catalog subjects reach discovery. Keep independent sites
    # moving when an old domain is slow, with one background request per host.
    return background_hosts.setdefault(origin(url), threading.Lock())


def background_fetch(url, *args, cancelled=None):
    with background_host(url):
        if cancelled and cancelled():
            raise CancelledError
        return fetch(url, *args)


def candidates(page, item, *, background=False, cancelled=None):
    parser = Visuals(page)
    if parser.host == 'web.archive.org' and urlsplit(page).path.startswith('/web/*/'):
        # This is a search listing, not a snapshot of the show's homepage.
        return []
    read = partial(background_fetch, cancelled=cancelled) if background else fetch
    parser.feed(read(page, MAX_PAGE)[0].decode('utf-8', 'replace'))
    parser.close()
    return parser.candidates(item)


def discover(item, previous, alternate='', *, background=False, cancelled=None):
    key = item['id']
    page = SITES.get(key)
    links = []
    interrupted = False
    if page:
        try:
            links = candidates(page, item, background=background, cancelled=cancelled)
        except (HTTPException, OSError):
            interrupted = True
        except (AssertionError, ValueError):
            # An old official page can move or stop advertising this season.
            pass
    if not links and key.isdecimal():
        # Reserve one of the three Bangumi API slots for the detail view.
        with background_subject if background else nullcontext():
            if cancelled and cancelled():
                raise CancelledError
            current = series.get(key, 'subject', need_site=True).get('officialSite')
        # Older subject records often predate a site's move to TLS. Try the
        # same host and path over HTTPS, never fetch plaintext or follow redirects.
        legacy = bool(current and current[:7].lower() == 'http://')
        if legacy:
            current = 'https://' + current[7:]
            origin(current)
        if current and current != page:
            page = current
            try:
                links = candidates(page, item, background=background, cancelled=cancelled)
            except TimeoutError as exc:
                if legacy and not previous and not interrupted:
                    raise LegacyTimeout from exc
                raise
            except (socket.gaierror, ConnectionRefusedError, ssl.SSLError):
                # A guessed HTTPS endpoint may no longer exist. Keep the
                # normal short retry when revisiting a previously valid site.
                if not legacy or previous:
                    raise
    if not links and alternate:
        # Only the application's reviewed cover index can supply this alternative.
        page = alternate
        links = [alternate]
    if not links:
        if interrupted:
            raise OSError('Official page temporarily unavailable')
        return
    minimum = existing_quality(key, previous)
    read = partial(background_fetch, cancelled=cancelled) if background else fetch
    for url in links:
        try:
            etag = previous.get('etag', '') if previous and previous['url'] == url else ''
            data, tag = read(url, MAX_IMAGE, etag)
            if data is None:
                return previous, None
            w, h = dimensions(data)
            if not high_resolution(w, h):
                continue
            if quality(w, h) < minimum or sparse_layer(data):
                continue
            info = dict(page=page, url=url, w=w, h=h, etag=tag, sha256=sha256(data).hexdigest())
            if belongs_to(key, info['sha256']):
                return info, data
        except (HTTPException, OSError):
            interrupted = True
        except ValueError:
            continue
    if interrupted:
        raise OSError('Image download interrupted')


def read(path, *, header_only=False):
    """A single atomic .scene file keeps the source record and the original bytes together."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_IMAGE + MAX_HEADER:
            return
        with path.open('rb') as file:
            meta = json.loads(file.readline(MAX_HEADER))
            if (not isinstance(meta, dict) or not isinstance(meta.get('url'), str)
                    or not isinstance(meta.get('page'), str)
                    or Visuals.still(meta['url']) or Visuals.still(meta['page'])
                    or not re.fullmatch('[0-9a-f]{64}', meta.get('sha256', ''))
                    or not belongs_to(path.stem, meta['sha256'])
                    or (meta.get('page') != meta['url'] and Visuals.decorative(meta['url']))
                    or not isinstance(meta.get('etag', ''), str)
                    or not all(type(meta.get(k)) is int and meta[k] > 0 for k in ('w', 'h'))):
                return
            if header_only:
                return meta
            data = file.read(MAX_IMAGE + 1)
        if (len(data) <= MAX_IMAGE and sha256(data).hexdigest() == meta['sha256']
                and dimensions(data) == (meta['w'], meta['h'])):
            return meta, data
    except (OSError, ValueError, TypeError):
        pass


def describe(info):
    result = dict(version=info['sha256'][:16], w=info['w'], h=info['h'])
    # Only the reviewed cover fallback uses the image itself as the page.
    # A site's key visual can have a different composition from the poster.
    if info.get('page') and info['page'] == info['url']:
        result['poster'] = True
    return result


@lru_cache(maxsize=4096)
def _catalog_header(path, identity):
    # The catalog only needs metadata. Reuse it while the exact file is present.
    # Never retain an unsuccessful read, e.g. a file being replaced on Windows.
    info = read(path, header_only=True)
    if not info:
        raise ValueError('Unavailable image header')
    return info


def catalog_entry(path, file_info=None):
    """A fresh image needs only its local URL when the user opens the shelf."""
    try:
        stat = file_info if file_info is not None else path.lstat()
        check_at = stat.st_mtime + WEEK
        info = _catalog_header(path, (stat.st_ino, stat.st_size, stat.st_ctime_ns, stat.st_mtime_ns))
        return dict(sceneArt=describe(info), nextSceneCheck=ceil(check_at * 1000))
    except (OSError, ValueError):
        return {}


def cached(key, version):
    record = read(posters.ORIGINALS / (key + '.scene'))
    if record and describe(record[0])['version'] == version:
        return record[1]


def refresh(item, *, alternate='', background=False, cancelled=None):
    """Check at most weekly on success. A failed refresh never removes a working image."""
    key = item['id']
    path = posters.ORIGINALS / (key + '.scene')
    with locks[hash(key) % len(locks)]:
        record = read(path)
        previous = record[0] if record else None
        try:
            if previous and time.time() - path.stat().st_mtime < WEEK:
                return describe(previous)
            if retry_after.get(key, 0) > time.monotonic():
                return describe(previous) if previous else {}
            with background_slots if background else slots:
                if cancelled and cancelled():
                    raise CancelledError
                temporary.discard(key)
                retry_after.pop(key, None)
                result = discover(item, previous, alternate, background=background, cancelled=cancelled)
            if result:
                info, image = result
                if info == previous:
                    # An unchanged response should not rewrite megabytes, or recreate a cleared file.
                    cache_management.mark_checked(path)
                else:
                    header = json.dumps(info, ensure_ascii=False).encode() + b'\n'
                    if len(header) > MAX_HEADER or not cache_management.write_image(path, header + image):
                        return {}
                return describe(info)
        except (HTTPException, OSError) as exc:
            # Allow a short outage to recover sooner than a missing visual.
            if isinstance(exc, HTTPError):
                posters.rate_limit(exc)
            if not isinstance(exc, HTTPError) or exc.code not in (404, 410):
                temporary.add(key)
                retry_after[key] = time.monotonic() + (RETRY if isinstance(exc, LegacyTimeout) else 120)
                return describe(previous) if previous else {}
        except (AssertionError, ValueError, TypeError, KeyError):
            pass
        retry_after[key] = time.monotonic() + RETRY
        return describe(previous) if previous else {}
