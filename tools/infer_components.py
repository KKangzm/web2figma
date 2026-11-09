"""W2F 组件提炼：从任意网页的采集结果（extract.capture 的 data.json）里找出组件。

由 tools/w2f.py site 调用：
  analyze()   找候选组件、组内差异（属性、变体、可选部分、嵌套）、设计变量 → candidates.json + 对照页
  annotate()  按确认结果在图层树上补上和 vibe coding 项目一样的 W2F 标记，并生成清单；
              之后直接交给 w2f_build 生成组件库文件和页面文件，不再访问网站。

规则（docs 里的方案第 10 节）：
  1. 按结构分组：层级和类名一样就算同一种结构，不看文字、图片和尺寸；
  2. 两组结构只差几个直接子元素时合并，差的子元素算可选部分；
  3. 一层包一层、每层只有一个子元素的，只留有视觉样式的那一层；
  4. 成员里包含多个其他组件成员的，算排版容器，去掉；
  5. 九成以上都在另一个组件里面的，算那个组件的部件；在外面也单独出现够多次的，算嵌套组件；
  6. 组内：成员之间不同的文字 → 文字属性，图片 → 图片插槽，SVG → 图标插槽；样式稳定地不同 → 变体。
"""
import collections, hashlib, html, json, os, re

from PIL import Image

MIN_COUNT = 3
INTERACTIVE = {'a', 'button', 'input', 'select', 'textarea', 'label', 'summary'}
MAX_SUBTREE = 80        # bigger subtrees are page sections, not components
MAX_VARIANTS = 4
PART_SHARE = 0.9        # inside another candidate this often -> part of it
UTILITY = re.compile(r'^(d-|flex|row$|col|container|clearfix|wrapper|wrap$|inner|content$|body$|main$|item$|box$|block$|'
                      r'text-|p[xytrbl]?-\d|m[xytrbl]?-\d|w-|h-|align-|justify-|order-|g-\d|gap-|position-|overflow|bg-|'
                      r'border|rounded|shadow|font-|fw-|fs-|lh-|frame$|span$|div$|a$|li$|ul$|p$|section$|mb-|mt-|me-|ms-)')
UI_LIBS = [(re.compile(r'^(ant|el|arco|n|v|chakra|mui|Mui)-?(btn|button)'), 'Button'), (re.compile(r'(input|select|textarea)'), 'Input'),
           (re.compile(r'(tag|badge|chip|label)'), 'Tag'), (re.compile(r'(tab)'), 'Tab'), (re.compile(r'(card)'), 'Card'),
           (re.compile(r'(menu|nav|sidebar)'), 'NavItem'), (re.compile(r'(avatar)'), 'Avatar')]


def _h(s):
    return hashlib.sha1(s.encode('utf-8') if isinstance(s, str) else s).hexdigest()[:12]


def kids(n):
    return n.get('children') or []


def nm(n):
    s = re.sub(r'#[\w-]+', '', n.get('name') or '').split(' · ')[0]
    return s or n.get('kind', '')


def sig(n, depth=0):
    k = n['kind']
    if k == 'text':
        return 'T'
    if k == 'image':
        return 'I'
    if k == 'svg':
        return 'S'
    if k != 'frame':
        return k
    if depth > 12:
        return nm(n) + '(…)'
    return '%s(%s)' % (nm(n), ','.join(sig(c, depth + 1) for c in kids(n)))


def has_vis(n):
    return bool(n.get('fills') or n.get('stroke') or n.get('effects'))


def size(n):
    return 1 + sum(size(c) for c in kids(n))


def is_subseq(small, big):
    it = iter(big)
    return all(any(x == y for y in it) for x in small)


def align_children(rep_sigs, member):
    """member's children placed on the representative's child slots (None where an optional child is missing)."""
    ks = kids(member)
    out, j = [], 0
    for s in rep_sigs:
        if j < len(ks) and sig(ks[j]) == s:
            out.append(ks[j])
            j += 1
        else:
            out.append(None)
    return out if j == len(ks) else None


def style_of(n):
    k = n['kind']
    if k == 'text':
        f = n.get('font') or {}
        return ('T', f.get('size'), f.get('weight'), (f.get('families') or [''])[0], json.dumps(n.get('color'), sort_keys=True), n.get('deco'))
    if k == 'frame':
        fills = [(x.get('type'), json.dumps(x.get('color'), sort_keys=True)) for x in n.get('fills') or []]
        return ('F', json.dumps(fills), json.dumps(n.get('stroke'), sort_keys=True), json.dumps(n.get('radius')),
                json.dumps(n.get('effects'), sort_keys=True), n.get('opacity', 1))
    return (k[:1], json.dumps(n.get('radius')), n.get('opacity', 1))


def pascal(s):
    parts = [p for p in re.split(r'[^A-Za-z0-9]+', s) if p]
    out = ''.join(p[:1].upper() + p[1:] for p in parts)
    return out if out and out[0].isalpha() else ('C' + out if out else '')


def camel(s):
    p = pascal(s)
    return p[:1].lower() + p[1:] if p else ''


class Cand:
    def __init__(self, members, rep_sigs, root_name):
        self.members = members          # nodes
        self.rep_sigs = rep_sigs        # child signatures of the full structure
        self.root_name = root_name
        self.align = {}                 # member id -> aligned children
        self.id = ''
        self.vis = any(has_vis(m) for m in members)
        self.rep = next((m for m in members if [sig(c) for c in kids(m)] == rep_sigs), members[0])
        self.nested = {}                # path -> nested Cand
        self.slots = []                 # [{key, path, type, optional, name, component?}]
        self.variants = []              # [{key, name, members, rep}]
        self.member_variant = {}


class Analyzer:
    def __init__(self, data, cap_dir, min_count=MIN_COUNT):
        self.data, self.cap_dir, self.min_count = data, cap_dir, min_count
        self.W = data['page']['w']
        self.node, self.parent = {}, {}
        self._index(data['tree'], None)
        self.images = data.get('images') or {}
        self._img_cache = {}

    def _index(self, n, p):
        self.node[n['id']] = n
        self.parent[n['id']] = p
        for c in kids(n):
            self._index(c, n['id'])

    def ancestors(self, nid):
        p = self.parent.get(nid)
        while p is not None:
            yield p
            p = self.parent.get(p)

    def img_hash(self, ref):
        if ref not in self._img_cache:
            res = self.images.get(ref)
            try:
                self._img_cache[ref] = _h(open(os.path.join(self.cap_dir, 'images', res['file']), 'rb').read()) if res else 'none'
            except OSError:
                self._img_cache[ref] = 'missing:' + ref
        return self._img_cache[ref]

    def content(self, n):
        k = n['kind']
        if k == 'text':
            return n.get('text', '')
        if k == 'image':
            return self.img_hash(n.get('image'))
        if k == 'svg':
            return _h(n.get('svg') or '')
        if k == 'frame' and n.get('bgImage'):
            return self.img_hash(n['bgImage'])
        return None

    # ---------------------------------------------------------- candidates
    def eligible(self, n):
        return (n['kind'] == 'frame' and n.get('id') != 0 and n['w'] >= 1 and n['h'] >= 1 and n['w'] < 0.9 * self.W
                and (kids(n) or has_vis(n)) and size(n) <= MAX_SUBTREE and not n.get('pseudo'))

    def find(self):
        groups = collections.defaultdict(list)
        for n in self.node.values():
            if self.eligible(n):
                groups[sig(n)].append(n)
        # merge structures that only differ by a few optional direct children
        by_root = collections.defaultdict(list)
        for s, ms in groups.items():
            by_root[nm(ms[0])].append([sig(c) for c in kids(ms[0])])
        cands = []
        for root, sig_lists in by_root.items():
            sig_lists.sort(key=lambda l: -len(l))
            merged = []  # [(rep_sigs, members)]
            for sl in sig_lists:
                members = groups['%s(%s)' % (root, ','.join(sl))]
                home = next((g for g in merged if len(g[0]) - len(sl) <= 2 and is_subseq(sl, g[0])), None)
                if home is not None:
                    home[1].extend(members)
                else:
                    merged.append((sl, list(members)))
            for rep_sigs, members in merged:
                if self.trivial(members[0]):
                    continue
                if len(members) >= self.min_count:
                    c = Cand(members, rep_sigs, root)
                    for m in members:
                        c.align[m['id']] = align_children(rep_sigs, m)
                    cands.append(c)
        cands = self.collapse_chains(cands)
        cands = self.drop_containers(cands)
        cands = self.parts_and_nesting(cands)
        cands.sort(key=lambda c: (-len(c.members) * size(c.rep), c.root_name, sig(c.rep)))
        for i, c in enumerate(cands):
            c.id = 'c%02d' % (i + 1)
        return cands

    def trivial(self, n):
        """an unstyled wrapper around one image, icon or text is content of its parent, not a component"""
        if has_vis(n) or (n.get('tag') or '') in INTERACTIVE:
            return False
        inner = list(self.flatten(n))[1:]
        leaves = [x for x in inner if x['kind'] != 'frame']
        return len(leaves) <= 1 and not any(has_vis(x) for x in inner if x['kind'] == 'frame')

    def collapse_chains(self, cands):
        """A -> B when every member of A has exactly one child and that child is a member of B: keep one level."""
        owner = {}
        for c in cands:
            for m in c.members:
                owner[m['id']] = c
        child_of = {}
        for c in cands:
            targets = set()
            for m in c.members:
                ks = kids(m)
                if len(ks) != 1 or ks[0]['id'] not in owner:
                    targets = None
                    break
                targets.add(id(owner[ks[0]['id']]))
            if targets and len(targets) == 1:
                child_of[id(c)] = owner[kids(c.members[0])[0]['id']]
        has_parent = {id(v) for v in child_of.values()}
        keep = []
        for c in cands:
            if id(c) in has_parent and any(child_of.get(id(p)) is c for p in cands):
                continue  # handled from the top of its chain
            chain = [c]
            while id(chain[-1]) in child_of:
                chain.append(child_of[id(chain[-1])])
            if len(chain) == 1:
                keep.append(c)
                continue
            pick = next((i for i, x in enumerate(chain) if x.vis), 0)
            if not kids(chain[pick].rep) and pick > 0:
                pick -= 1  # a styled leaf (e.g. a background-image box): its parent holds it as content
            keep.append(chain[pick])
        return keep

    def drop_containers(self, cands):
        """a candidate whose members hold several members of one other candidate is a list or grid, not a component."""
        owner = {}
        for c in cands:
            for m in c.members:
                owner[m['id']] = id(c)
        keep = []
        for c in cands:
            heavy = 0
            for m in c.members:
                cnt = collections.Counter(owner[nid] for nid in self.descendants(m) if nid in owner and owner[nid] != id(c))
                if cnt and cnt.most_common(1)[0][1] >= 2:
                    heavy += 1
            if heavy * 2 < len(c.members):
                keep.append(c)
        return keep

    def descendants(self, n):
        for c in kids(n):
            yield c['id']
            yield from self.descendants(c)

    def parts_and_nesting(self, cands):
        member_of = {}
        for c in cands:
            for m in c.members:
                member_of[m['id']] = c
        keep = list(cands)
        for b in sorted(cands, key=lambda c: size(c.rep)):
            inside = collections.Counter()
            for m in b.members:
                for a in self.ancestors(m['id']):
                    if a in member_of and member_of[a] is not b and member_of[a] in keep:
                        inside[id(member_of[a])] += 1
                        break
            if not inside:
                continue
            host_id, n_in = inside.most_common(1)[0]
            outside = len(b.members) - sum(inside.values())
            if n_in >= PART_SHARE * len(b.members) and outside < self.min_count:
                keep.remove(b)
                for m in b.members:
                    member_of.pop(m['id'], None)
        return keep

    # ---------------------------------------------------------- inside a candidate
    def at(self, c, m, path):
        if not path:
            return m
        al = c.align.get(m['id'])
        n = al[path[0]] if al else None
        for i in path[1:]:
            if n is None:
                return None
            ks = kids(n)
            n = ks[i] if i < len(ks) else None
        return n

    def paths(self, c):
        out = []

        def walk(n, path):
            for i, ch in enumerate(kids(n)):
                p = path + (i,)
                out.append(p)
                walk(ch, p)
        walk(c.rep, ())
        return out

    def analyse(self, cands):
        member_of = {}
        for c in cands:
            for m in c.members:
                member_of[m['id']] = c
        # nested components: a path whose node is a member of one other candidate in every member that has it
        for c in cands:
            for p in self.paths(c):
                if any(p[:len(q)] == q for q in c.nested):
                    continue
                present = [n for n in (self.at(c, m, p) for m in c.members) if n is not None]
                owners = {id(member_of[n['id']]) if n['id'] in member_of else None for n in present}
                if present and len(owners) == 1 and None not in owners and member_of[present[0]['id']] is not c:
                    c.nested[p] = member_of[present[0]['id']]
        # a candidate member inside another candidate's member but not on a nested slot is just a part of it
        nested_nodes = set()
        for c in cands:
            for p in c.nested:
                for m in c.members:
                    n = self.at(c, m, p)
                    if n is not None:
                        nested_nodes.add(n['id'])
        all_members = {m['id'] for c in cands for m in c.members}
        for c in cands:
            own = {m['id'] for m in c.members}
            keep = []
            for m in c.members:
                inside = any(a in all_members and a not in own for a in self.ancestors(m['id']))
                if not inside or m['id'] in nested_nodes:
                    keep.append(m)
            c.members = keep
        used = {id(n) for c in cands for n in c.nested.values()}
        cands = [c for c in cands if len(c.members) >= self.min_count or (id(c) in used and c.members)]
        alive = {id(c) for c in cands}
        for c in cands:
            c.nested = {p: n for p, n in c.nested.items() if id(n) in alive}
            c.rep = next((m for m in c.members if [sig(k) for k in kids(m)] == c.rep_sigs), c.members[0])
            self.find_slots(c)
            self.find_variants(c)
        return cands

    def find_slots(self, c):
        names = collections.Counter()
        texts, imgs, icons = [], [], []
        skip = list(c.nested)
        for p in self.paths(c):
            if any(p[:len(q)] == q and p != q for q in skip):
                continue
            if p in c.nested:
                continue
            nodes = [self.at(c, m, p) for m in c.members]
            present = [n for n in nodes if n is not None]
            if not present:
                continue
            kind = present[0]['kind']
            values = {self.content(n) for n in present} - {None}
            if len(values) < 2:  # members without the image (lazy or blocked) keep the component's default
                continue
            if kind == 'text':
                texts.append(p)
            elif kind == 'image' or (kind == 'frame' and present[0].get('bgImage')):
                imgs.append(p)
            elif kind == 'svg':
                icons.append(p)
        slots = []
        for i, p in enumerate(texts):
            nm_ = 'label' if len(texts) == 1 else ('title' if i == 0 else 'description' if i == 1 else 'text%d' % (i + 1))
            slots.append({'path': p, 'type': 'text', 'name': nm_})
        for i, p in enumerate(imgs):
            slots.append({'path': p, 'type': 'image', 'name': 'image' if i == 0 else 'image%d' % (i + 1)})
        for i, p in enumerate(icons):
            slots.append({'path': p, 'type': 'icon', 'name': 'icon' if i == 0 else 'icon%d' % (i + 1)})
        for p, nc in c.nested.items():
            slots.append({'path': p, 'type': 'instance', 'name': camel(nc.root_name) or 'part', 'component': nc})
        # optional direct children
        for i in range(len(c.rep_sigs)):
            if all((c.align.get(m['id']) or [None] * len(c.rep_sigs))[i] is not None for m in c.members):
                continue
            inner = [s for s in slots if s['path'][0] == i]
            if inner:
                for s in inner:
                    s['optional'] = True
                continue
            ch = kids(c.rep)[i]
            flat = list(self.flatten(ch))
            # text parts keep a text property; anything else (an image, an icon, a purely visual box such as a
            # selection marker) only needs the show/hide switch, which an optional image slot gives
            typ = 'text' if any(x['kind'] == 'text' for x in flat) else 'image'
            slots.append({'path': (i,), 'type': typ, 'name': 'part%d' % (i + 1), 'optional': True})
        used = collections.Counter()
        for s in slots:
            base = s['name']
            used[base] += 1
            if used[base] > 1:
                s['name'] = '%s%d' % (base, used[base])
            s['key'] = 's%d' % (len(c.slots) + 1)
            c.slots.append(s)

    def flatten(self, n):
        yield n
        for ch in kids(n):
            yield from self.flatten(ch)

    def find_variants(self, c):
        optional = {i for i in range(len(c.rep_sigs))
                    if not all((c.align.get(m['id']) or [None] * len(c.rep_sigs))[i] is not None for m in c.members)}
        paths = [()] + [p for p in self.paths(c) if p[0] not in optional and not any(p[:len(q)] == q for q in c.nested)]

        def fp(m):
            return tuple(style_of(self.at(c, m, p)) if self.at(c, m, p) is not None else None for p in paths)
        clusters = collections.OrderedDict()
        for m in c.members:
            clusters.setdefault(fp(m), []).append(m)
        ordered = sorted(clusters.values(), key=lambda ms: -len(ms))
        main, extra = ordered[:MAX_VARIANTS], ordered[MAX_VARIANTS:]
        for ms in extra:          # rare looks go to the most common variant (overrides or plain layers in the page)
            main[0].extend(ms)
        for i, ms in enumerate(main):
            full = next((m for m in ms if all(x is not None for x in (c.align.get(m['id']) or []))), ms[0])
            v = {'key': 'v%d' % (i + 1), 'name': 'default' if i == 0 else 'v%d' % (i + 1), 'members': ms, 'rep': full}
            c.variants.append(v)
            for m in ms:
                c.member_variant[m['id']] = v

    # ---------------------------------------------------------- names
    def suggest(self, c, taken):
        cls = [x for x in c.root_name.split('.')[1:] if x]
        tag = c.root_name.split('.')[0]
        name = ''
        for cl in cls + [nm(x).split('.')[-1] for x in self.flatten(c.rep) if x['kind'] == 'frame'][1:4]:
            for rx, label in UI_LIBS:
                if rx.search(cl) and not UTILITY.match(cl):
                    name = pascal(cl) if label in ('Card', 'NavItem', 'Tab') else label
                    break
            if name:
                break
            if cl and not UTILITY.match(cl):
                name = pascal(cl)
                break
        if not name:
            name = {'button': 'Button', 'a': 'Link', 'li': 'ListItem', 'label': 'Label', 'h1': 'Heading', 'h2': 'Heading', 'h3': 'Heading',
                    'h4': 'Heading', 'input': 'Input', 'img': 'Image'}.get(tag, 'Block')
        base, i = name, 2
        while name in taken:
            name = '%s%d' % (base, i)
            i += 1
        taken.add(name)
        return name


# ================================================================ tokens
def css_color(c):
    if not c:
        return ''
    r, g, b = (round(c[k] * 255) for k in ('r', 'g', 'b'))
    a = c.get('a', 1)
    return 'rgb(%d, %d, %d)' % (r, g, b) if a >= 0.999 else 'rgba(%d, %d, %d, %s)' % (r, g, b, '%g' % a)


def synth_colors(tree):
    """node colours in the format of window.__w2fColors, for captures made without it."""
    out = {}

    def walk(n):
        if n['kind'] == 'text':
            out[str(n['id'])] = {'fg': css_color(n.get('color'))}
        elif n['kind'] == 'frame':
            f = next((x for x in n.get('fills') or [] if x.get('type') == 'SOLID'), None)
            out[str(n['id'])] = {'bg': css_color(f['color']) if f else 'rgba(0, 0, 0, 0)',
                                 'bd': css_color((n.get('stroke') or {}).get('color')) or None, 'fg': '', 'sh': 'none'}
        for c in kids(n):
            walk(c)
    walk(tree)
    return out


def var_name(css_var):
    s = re.sub(r'[^a-z0-9]+', '-', css_var.lower().lstrip('-')).strip('-')
    return s or 'var'


def find_tokens(data, colors, root_vars, min_uses=3):
    """colours, radii, shadows, text styles used often enough to be design variables."""
    use = collections.defaultdict(collections.Counter)  # colour -> role counts
    ids = {}

    def walk(n):
        ids[str(n['id'])] = n
        for c in kids(n):
            walk(c)
    walk(data['tree'])
    for nid, col in colors.items():
        n = ids.get(nid)
        if not n:
            continue
        if n['kind'] == 'text':
            if col.get('fg'):
                use[col['fg']]['text'] += 1
        elif n['kind'] == 'frame':
            if col.get('bg') and col['bg'] not in ('rgba(0, 0, 0, 0)', 'transparent') and n.get('fills'):
                use[col['bg']]['bg'] += 1
            if col.get('bd') and n.get('stroke'):
                use[col['bd']]['border'] += 1
    named = {}
    for v, info in (root_vars or {}).items():
        if info.get('color'):
            named.setdefault(info['color'], var_name(v))
    colors_out, counters = [], collections.Counter()
    for value, roles in sorted(use.items(), key=lambda kv: -sum(kv[1].values())):
        total = sum(roles.values())
        if total < min_uses or len(colors_out) >= 32:
            continue
        role = roles.most_common(1)[0][0]
        if value in named:
            name = named[value]
        else:
            counters[role] += 1
            name = '%s/%d' % (role, counters[role])
        colors_out.append({'name': name, 'value': value, 'uses': total, 'roles': dict(roles)})
    radius = collections.Counter()
    shadows = collections.Counter()
    typo = collections.Counter()
    for nid, n in ids.items():
        if n['kind'] == 'frame':
            r = (n.get('css') or {}).get('radius')
            if r and r.endswith('px') and r not in ('0px',) and any(n.get('radius') or []):  # % radii cannot be a Figma variable
                radius[r] += 1
            sh = (colors.get(nid) or {}).get('sh')
            if sh and sh != 'none' and n.get('effects'):
                shadows[sh] += 1
        elif n['kind'] == 'text':
            f = n.get('font') or {}
            typo[(tuple(f.get('families') or []), f.get('size'), f.get('weight'), n.get('lh'))] += 1
    radius_out = [{'name': '%d' % (i + 1), 'value': v, 'uses': k}
                  for i, (v, k) in enumerate(sorted(((v, k) for v, k in radius.items() if k >= min_uses), key=lambda x: float(re.sub(r'[^\d.]', '', x[0]) or 0)))]
    shadow_out = [{'name': '%d' % (i + 1), 'value': v, 'uses': k} for i, (v, k) in enumerate(shadows.most_common(8)) if k >= min_uses]
    typo_out = []
    for (fams, sz, wt, lh), k in typo.most_common():
        if k < max(5, min_uses) or len(typo_out) >= 16 or not sz:
            continue
        typo_out.append({'name': '%g-%d' % (sz, int(wt or 400)), 'families': list(fams), 'size': sz, 'weight': int(wt or 400), 'lh': lh, 'uses': k})
    seen = collections.Counter()
    for t in typo_out:  # same size/weight with another line height or family
        seen[t['name']] += 1
        if seen[t['name']] > 1:
            t['name'] = '%s-%d' % (t['name'], seen[t['name']])
    return {'colors': colors_out, 'radius': radius_out, 'shadows': shadow_out, 'typography': typo_out}


# ================================================================ candidates.json + preview
def analyze(data, cap_dir, out_dir, min_count=MIN_COUNT, root_vars=None, stack=None, page_name='首页', url=''):
    an = Analyzer(data, cap_dir, min_count)
    cands = an.analyse(an.find())
    colors = ((data.get('w2f') or {}).get('colors') or {}).get('light') or synth_colors(data['tree'])
    tokens = find_tokens(data, colors, root_vars)
    thumbs_dir = os.path.join(out_dir, 'candidates')
    os.makedirs(thumbs_dir, exist_ok=True)
    ref = None
    Image.MAX_IMAGE_PIXELS = None
    for fn in ('reference_1x.png', 'reference.png'):  # the stitched 1x shot keeps all text; the single full-page shot may not
        try:
            ref = Image.open(os.path.join(cap_dir, fn)).convert('RGB')
            break
        except OSError:
            pass
    scale = ref.width / data['page']['w'] if ref else 1
    taken = set()
    out = []
    for c in cands:
        name = an.suggest(c, taken)
        entry = {'id': c.id, 'name': name, 'suggested': name, 'include': True, 'count': len(c.members),
                 'selector': c.root_name, 'size': [round(c.rep['w']), round(c.rep['h'])],
                 'variants': [], 'slots': [], 'nestedIn': [], 'uses': sorted({s['component'].id for s in c.slots if s['type'] == 'instance'})}
        for v in c.variants:
            th = []
            for k, m in enumerate(v['members'][:3]):
                if ref is not None:
                    box = [int(m['x'] * scale), int(m['y'] * scale), int((m['x'] + m['w']) * scale), int((m['y'] + m['h']) * scale)]
                    im = ref.crop(box)
                    if im.width > 640:
                        im = im.resize((640, max(1, int(im.height * 640 / im.width))), Image.LANCZOS)
                    fn = '%s-%s-%d.png' % (c.id, v['key'], k)
                    im.save(os.path.join(thumbs_dir, fn))
                    th.append('candidates/' + fn)
            entry['variants'].append({'key': v['key'], 'name': v['name'], 'count': len(v['members']), 'thumbs': th})
        for s in c.slots:
            samples = []
            if s['type'] == 'text':
                for m in c.members:
                    n = an.at(c, m, s['path'])
                    if n is not None and n.get('text') and n['text'] not in samples:
                        samples.append(n['text'][:40])
                    if len(samples) >= 4:
                        break
            e = {'key': s['key'], 'name': s['name'], 'type': s['type'], 'optional': bool(s.get('optional')), 'samples': samples}
            if s['type'] == 'instance':
                e['component'] = s['component'].id
            entry['slots'].append(e)
        out.append(entry)
    for e in out:
        for o in out:
            if e['id'] in o['uses']:
                e['nestedIn'].append(o['id'])
    keep_decisions(os.path.join(out_dir, 'candidates.json'), out, tokens)
    result = {'version': 1, 'url': url, 'page': {'name': page_name, 'w': data['page']['w'], 'h': data['page']['h']},
              'minCount': min_count, 'stack': stack, 'tokens': tokens, 'candidates': out}
    json.dump(result, open(os.path.join(out_dir, 'candidates.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    open(os.path.join(out_dir, 'candidates.html'), 'w', encoding='utf-8').write(render(result))
    return result


def keep_decisions(path, cands, tokens):
    """analysing again must not lose what was confirmed: names, include flags, variant and slot names (same id and
    selector), token names (same value)."""
    try:
        old = json.load(open(path, encoding='utf-8'))
    except (OSError, ValueError):
        return
    prev = {(c['id'], c['selector']): c for c in old.get('candidates', [])}
    for c in cands:
        o = prev.get((c['id'], c['selector']))
        if not o:
            continue
        c['name'], c['include'] = o.get('name', c['name']), o.get('include', True)
        vn = {v['key']: v.get('name') for v in o.get('variants', [])}
        for v in c['variants']:
            v['name'] = vn.get(v['key']) or v['name']
        sn = {(s['key'], s['type']): s.get('name') for s in o.get('slots', [])}
        for s in c['slots']:
            s['name'] = sn.get((s['key'], s['type'])) or s['name']
    for group in ('colors', 'radius', 'shadows', 'typography'):
        named = {t.get('value', t['name']): t['name'] for t in (old.get('tokens') or {}).get(group, [])}
        for t in tokens.get(group, []):
            t['name'] = named.get(t.get('value', t['name']), t['name'])


def render(r):
    e = html.escape
    o = ['<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
         '<title>候选组件</title><style>:root{--bg:#f6f7f9;--card:#fff;--ink:#111827;--muted:#6b7280;--line:#e5e7eb}',
         '@media (prefers-color-scheme: dark){:root{--bg:#0b0d12;--card:#151821;--ink:#e5e7eb;--muted:#9ca3af;--line:#2a2f3d}}',
         'body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}',
         'main{max-width:1200px;margin:0 auto;padding:24px 16px}.muted{color:var(--muted)}section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0}',
         '.thumbs{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}.thumbs img{max-width:100%;border:1px solid var(--line)}',
         'table{border-collapse:collapse}td,th{border-bottom:1px solid var(--line);padding:4px 8px;text-align:left}.sw{display:inline-block;width:14px;height:14px;border:1px solid var(--line);vertical-align:middle}',
         '</style></head><body><main>',
         '<h1>候选组件 · %s</h1><div class="muted">%s · 至少出现 %d 次 · 编辑同目录的 candidates.json 确认名称和取舍，再运行 w2f.py site build</div>'
         % (e(r['page']['name']), e(r['url']), r['minCount'])]
    for c in r['candidates']:
        o.append('<section><h2>%s · %s <span class="muted">（建议名 %s，%d 处，%s，%d×%d）</span></h2>'
                 % (e(c['id']), e(c['name']), e(c['suggested']), c['count'], e(c['selector']), c['size'][0], c['size'][1]))
        if c['slots']:
            o.append('<table><tr><th>插槽</th><th>类型</th><th>可选</th><th>示例</th></tr>')
            for s in c['slots']:
                o.append('<tr><td>%s</td><td>%s%s</td><td>%s</td><td>%s</td></tr>' % (
                    e(s['name']), e(s['type']), (' → ' + e(s['component'])) if s.get('component') else '', '是' if s['optional'] else '',
                    e(' / '.join(s['samples']))))
            o.append('</table>')
        if c['nestedIn']:
            o.append('<div class="muted">嵌套在：%s</div>' % e('、'.join(c['nestedIn'])))
        for v in c['variants']:
            o.append('<div><b>变体 %s</b>（%s，%d 处）</div><div class="thumbs">%s</div>' % (
                e(v['key']), e(v['name']), v['count'], ''.join('<img src="%s" alt="">' % e(t) for t in v['thumbs'])))
        o.append('</section>')
    t = r['tokens']
    o.append('<section><h2>设计变量</h2><table><tr><th>颜色</th><th>值</th><th>用到</th></tr>')
    for c in t['colors']:
        o.append('<tr><td>%s</td><td><span class="sw" style="background:%s"></span> %s</td><td>%d</td></tr>' % (e(c['name']), e(c['value']), e(c['value']), c['uses']))
    o.append('</table><p class="muted">圆角：%s<br>阴影：%d 种<br>文字样式：%s</p></section></main></body></html>' % (
        e('、'.join('%s=%s' % (x['name'], x['value']) for x in t['radius'])), len(t['shadows']),
        e('、'.join(x['name'] for x in t['typography']))))
    return '\n'.join(o)


# ================================================================ apply the decisions
def annotate(data, cap_dir, decided, project, page_name):
    """W2F markers on the captured tree (as if the site had them) + a manifest for w2f_build."""
    an = Analyzer(data, cap_dir, decided.get('minCount', MIN_COUNT))
    cands = an.analyse(an.find())
    by_id = {c.id: c for c in cands}
    dec = {c['id']: c for c in decided['candidates']}
    include = {cid for cid, d in dec.items() if d.get('include', True) and cid in by_id}
    names = {cid: pascal(dec[cid]['name']) or by_id[cid].root_name for cid in include}
    comps = []
    icon_names = {}
    for cid in [c.id for c in cands if c.id in include]:
        c, d = by_id[cid], dec[cid]
        vnames = {v['key']: re.sub(r'[^A-Za-z0-9._-]+', '-', v.get('name') or v['key']).strip('-') or v['key'] for v in d.get('variants', [])}
        snames = {s['key']: camel(s.get('name') or s['key']) or s['key'] for s in d.get('slots', [])}
        multi = len(c.variants) > 1
        axes = {'variant': [vnames.get(v['key'], v['key']) for v in c.variants]} if multi else {}
        slots_m, uses = {}, []
        for s in c.slots:
            if s['type'] == 'instance':
                if s['component'].id not in include:
                    continue
                uses.append(names[s['component'].id])
            nm_ = snames.get(s['key'], s['name'])
            spec = {'type': s['type']}
            if s.get('optional'):
                spec['optional'] = True
            if s['type'] == 'instance':
                spec['component'] = names[s['component'].id]
            slots_m[nm_] = spec
            s['final'] = nm_
        comps.append({'name': names[cid], 'kind': 'component', 'group': 'Inferred', 'description': '网页上出现 %d 处（%s）' % (len(c.members), c.root_name),
                      'axes': axes, 'specimens': 'all', 'slots': slots_m, 'uses': sorted(set(uses))} if multi else
                     {'name': names[cid], 'kind': 'component', 'group': 'Inferred', 'description': '网页上出现 %d 处（%s）' % (len(c.members), c.root_name),
                      'slots': slots_m, 'uses': sorted(set(uses))})
        for m in c.members:
            v = c.member_variant[m['id']]
            vv = 'variant=' + vnames.get(v['key'], v['key']) if multi else ''
            m['w2f'] = {'c': names[cid], 'v': vv}
            if m is v['rep']:
                m['w2fSpec'] = names[cid] + ('/' + vv if vv else '')
            for s in c.slots:
                if 'final' not in s:
                    continue
                n = an.at(c, m, s['path'])
                if n is None:
                    continue
                n['w2fSlot'] = s['final']
                if s['type'] == 'icon':
                    key = _h(n.get('svg') or '')
                    n['w2fIcon'] = icon_names.setdefault(key, 'icon-%s' % key[:6])
    tokens = {'color': {}, 'radius': {}, 'shadow': {}, 'typography': {}}
    light = {}
    tk = decided.get('tokens') or {}
    for t in tk.get('colors', []):
        tokens['color'][t['name']] = {'css': '--w2f-c'}
        light['color/' + t['name']] = t['value']
    for t in tk.get('radius', []):
        tokens['radius'][t['name']] = {'css': '--w2f-r'}
        light['radius/' + t['name']] = t['value']
    for t in tk.get('shadows', []):
        tokens['shadow'][t['name']] = {'css': '--w2f-s'}
        light['shadow/' + t['name']] = t['value']
    for t in tk.get('typography', []):
        tokens['typography'][t['name']] = {'fontFamily': '--a', 'fontSize': '--b', 'fontWeight': '--c', 'lineHeight': '--d'}
        k = 'typography/' + t['name']
        light[k + '.fontFamily'] = ', '.join('"%s"' % f for f in t['families'])
        light[k + '.fontSize'] = '%spx' % t['size']
        light[k + '.fontWeight'] = str(t['weight'])
        light[k + '.lineHeight'] = '%spx' % t['lh']
    colors = ((data.get('w2f') or {}).get('colors') or {}).get('light') or synth_colors(data['tree'])
    data['w2f'] = {'tokens': {'light': light, 'dark': dict(light)}, 'colors': {'light': colors, 'dark': colors}}
    W, H = data['page']['w'], data['page']['h']
    manifest = {'w2f': 1, 'version': '0.1.0', 'project': {'name': project, 'stack': decided.get('stack') or {}},
                'viewports': {'desktop': {'width': W, 'height': 1080}}, 'themes': {'default': 'light', 'dark': {'method': 'media'}},
                'fonts': [], 'icons': {'library': 'none'}, 'tokens': tokens, 'library': {'path': '/'}, 'components': comps,
                'pages': [{'name': page_name, 'path': '/', 'viewports': ['desktop'], 'themes': ['light']}]}
    return manifest
