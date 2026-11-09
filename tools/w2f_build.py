"""W2F：组件库展示页的采集结果 → 组件库文件（页面文件格式 v2，kind = library）。

由 tools/w2f.py 调用；输入是 extract.capture() 写出的 data.json（带 data['w2f'] 里的设计变量取值和深浅两套颜色）。
节点上新增的字段（插件 plugin_runtime.js 读取）：
  slot          插槽名（同时作为 Figma 图层名）
  vb            变量绑定 {f 填充, s 描边, tc 文字颜色, ic 图标颜色, r 圆角, pt/pr/pb/pl 内边距, gap 间距, e 阴影样式}
  ts            文字样式名
  t: 'C'        组件实例 {comp, v, texts, imgs, icons, nested, has}
  t: 'IC'       图标实例 {icon, col}
"""
import copy, hashlib, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build as B  # noqa: E402

TRANSPARENT = ('rgba(0, 0, 0, 0)', 'transparent', '')


# ---------------------------------------------------------------- css helpers
def split_top(s, sep=','):
    out, depth, cur = [], 0, ''
    for ch in s or '':
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
        if ch == sep and depth == 0:
            if cur.strip():
                out.append(cur.strip())
            cur = ''
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def css_color(s):
    m = re.match(r'rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)', s or '')
    if not m:
        return None
    a = 1.0 if m.group(4) is None else (float(m.group(4)) / 100 if m.group(5) else float(m.group(4)))
    return {'r': round(float(m.group(1)) / 255, 4), 'g': round(float(m.group(2)) / 255, 4), 'b': round(float(m.group(3)) / 255, 4), 'a': round(a, 4)}


def shadow_layers(s):
    """computed box-shadow -> visible layers (Tailwind adds fully transparent placeholder layers)."""
    if not s or s == 'none':
        return []
    out = []
    for part in split_top(s):
        toks = split_top(part, ' ')
        col = next((t for t in toks if t.startswith('rgb')), None)
        c = css_color(col) if col else None
        if not c or c['a'] <= 0.002:
            continue
        lens = [float(t[:-2]) if t.endswith('px') else float(t) for t in toks if re.match(r'^-?[\d.]+(px)?$', t)]
        lens += [0] * (4 - len(lens))
        out.append({'color': c, 'x': lens[0], 'y': lens[1], 'blur': lens[2], 'spread': lens[3], 'inset': 'inset' in toks})
    return out


def shadow_key(s):
    return json.dumps(shadow_layers(s), sort_keys=True)


def px(s):
    try:
        return float(str(s).replace('px', ''))
    except ValueError:
        return None


def figma_effects(layers):
    return [{'type': 'INNER_SHADOW' if l['inset'] else 'DROP_SHADOW', 'color': l['color'], 'offset': {'x': l['x'], 'y': l['y']},
             'radius': l['blur'], 'spread': l['spread'], 'visible': True, 'blendMode': 'NORMAL'} for l in layers]


# ---------------------------------------------------------------- tokens
PROBE_PROP = {'color': 'color', 'shadow': 'box-shadow', 'radius': 'border-top-left-radius', 'spacing': 'width',
              'fontFamily': 'font-family', 'fontSize': 'font-size', 'fontWeight': 'font-weight', 'lineHeight': 'line-height',
              'letterSpacing': 'letter-spacing'}

PROBE_JS = r"""
(spec) => {
  const p = document.createElement('div');
  p.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;';
  document.body.appendChild(p);
  const out = {};
  for (const [key, prop, v] of spec) {
    p.style.setProperty(prop, 'var(' + v + ')');
    out[key] = getComputedStyle(p).getPropertyValue(prop).trim();
    p.style.removeProperty(prop);
  }
  p.remove();
  return out;
}
"""


def probe_spec(manifest):
    """[(key, css property, css var)] for every token value the page should resolve."""
    spec = []
    for group, items in (manifest.get('tokens') or {}).items():
        for name, t in items.items():
            if group == 'typography':
                for field, var in t.items():
                    if field in PROBE_PROP:
                        spec.append(('typography/%s.%s' % (name, field), PROBE_PROP[field], var))
            elif group in PROBE_PROP:
                spec.append(('%s/%s' % (group, name), PROBE_PROP[group], t['css']))
    return spec


class Tokens:
    def __init__(self, manifest, light, dark):
        self.light, self.dark = light, dark
        self.warnings = []
        self.color_pairs, self.color_light = {}, {}
        self.colors, self.floats, self.shadows, self.typography = [], [], [], []
        self.radius_by_css, self.spacing_by_px = {}, {}
        self.shadow_pairs = {}
        groups = manifest.get('tokens') or {}
        for name in groups.get('color', {}):
            key = 'color/' + name
            l, d = light.get(key, ''), dark.get(key, '')
            cl, cd = css_color(l), css_color(d)
            if not cl:
                self.warnings.append('颜色变量取不到值：' + key)
                continue
            self.colors.append({'name': key, 'light': cl, 'dark': cd or cl})
            self.color_pairs.setdefault((l, d), key)
            self.color_light.setdefault(l, []).append(key)
        dup = {}
        for name in groups.get('radius', {}):
            key = 'radius/' + name
            v = light.get(key, '')
            if px(v) is None:
                self.warnings.append('圆角变量取不到值：' + key)
                continue
            self.floats.append({'name': key, 'value': px(v)})
            dup.setdefault(v, []).append(key)
        self.radius_by_css = {v: ks[0] for v, ks in dup.items() if len(ks) == 1}
        dup = {}
        for name in groups.get('spacing', {}):
            key = 'spacing/' + name
            v = px(light.get(key, ''))
            if v is None:
                self.warnings.append('间距变量取不到值：' + key)
                continue
            self.floats.append({'name': key, 'value': v})
            dup.setdefault(v, []).append(key)
        self.spacing_by_px = {v: ks[0] for v, ks in dup.items() if len(ks) == 1}
        for name in groups.get('shadow', {}):
            key = 'shadow/' + name
            ll, dl = shadow_layers(light.get(key)), shadow_layers(dark.get(key))
            if not ll:
                self.warnings.append('阴影变量取不到值：' + key)
                continue
            if len(dl) != len(ll):
                self.warnings.append('阴影 %s 深浅两套层数不同，深色只用浅色的颜色' % key)
                dl = ll
            self.shadows.append({'name': key, 'light': ll, 'dark': dl})
            self.shadow_pairs.setdefault((shadow_key(light.get(key)), shadow_key(dark.get(key))), key)
        for name in groups.get('typography', {}):
            key = 'typography/' + name
            g = lambda f: light.get('%s.%s' % (key, f), '')
            fam = [f.strip().strip('"\'') for f in split_top(g('fontFamily'))]
            size, lh, weight = px(g('fontSize')), px(g('lineHeight')), g('fontWeight')
            if not fam or size is None:
                self.warnings.append('文字变量取不到值：' + key)
                continue
            self.typography.append({'name': key, 'families': fam, 'size': size, 'weight': int(float(weight or 400)),
                                    'lh': lh if lh is not None else round(size * 1.4, 2), 'ls': px(g('letterSpacing')) or 0})
        self.bound = {'color': 0, 'radius': 0, 'spacing': 0, 'shadow': 0, 'text': 0}
        self.mismatch = {}

    def color(self, l, d):
        if l in TRANSPARENT or l is None:
            return None
        if d is not None and (l, d) in self.color_pairs:
            return self.color_pairs[(l, d)]
        cands = self.color_light.get(l) or []
        if len(cands) == 1:
            if d is not None:
                # light value equals the variable but dark does not: the page does not follow the variable in dark mode
                self.mismatch.setdefault(cands[0], set()).add(d)
            return cands[0]
        return None

    def shadow(self, l, d):
        kl, kd = shadow_key(l), shadow_key(d)
        if (kl, kd) in self.shadow_pairs:
            return self.shadow_pairs[(kl, kd)]
        for (tl, td), name in self.shadow_pairs.items():
            if tl == kl:
                self.mismatch.setdefault(name, set()).add(d)
                return name
        return None

    def mismatch_warnings(self):
        return ['%s：浅色和变量一致，深色下却是 %s，网页的深色模式没有跟着变量走（Figma 里按变量处理）'
                % (k, '；'.join(sorted(v))[:120]) for k, v in sorted(self.mismatch.items())]

    def text_style(self, font, lh):
        fam0 = (font.get('families') or [''])[0].strip('"\'').lower()
        for t in self.typography:
            if (t['families'][0].lower() == fam0 and abs(t['size'] - font.get('size', 0)) < 0.01
                    and t['weight'] == int(font.get('weight', 400)) and abs(t['lh'] - lh) < 0.6):
                return t['name']
        return None


# ---------------------------------------------------------------- tree passes
def walk(o, fn, parent=None):
    fn(o, parent)
    for c in o.get('ch', []):
        walk(c, fn, o)


def bind_tree(o, ctx):
    """add vb (variable bindings) and ts (text style) using colours read in both themes."""
    tok, cl_all, cd_all, nodes = ctx['tokens'], ctx['light'], ctx['dark'], ctx['nodes']

    def one(n, parent):
        i = n.get('i')
        cl, cd = cl_all.get(str(i)), cd_all.get(str(i))
        vb = {}
        t = n.get('t')
        if t == 'F':
            if cl:
                fills = n.get('f') or []
                if len(fills) == 1 and fills[0].get('type') == 'SOLID':
                    v = tok.color(cl.get('bg'), (cd or {}).get('bg'))
                    if v:
                        vb['f'] = v
                if n.get('s') and cl.get('bd'):
                    v = tok.color(cl['bd'], (cd or {}).get('bd'))
                    if v:
                        vb['s'] = v
                if n.get('e'):
                    v = tok.shadow(cl.get('sh'), (cd or {}).get('sh'))
                    if v:
                        vb['e'] = v
            src = nodes.get(i) or {}
            if n.get('r') and len(set(n['r'])) == 1:
                v = tok.radius_by_css.get((src.get('css') or {}).get('radius'))
                if v:
                    vb['r'] = v
            L = n.get('l')
            if L:
                for k, side in (('pt', 't'), ('pr', 'r'), ('pb', 'b'), ('pl', 'l')):
                    v = tok.spacing_by_px.get(L['pad'][side])
                    if v:
                        vb[k] = v
                v = tok.spacing_by_px.get(L['gap']) if L['gap'] else None
                if v:
                    vb['gap'] = v
        elif t == 'T':
            if cl:
                v = tok.color(cl.get('fg'), (cd or {}).get('fg'))
                if v:
                    vb['tc'] = v
            src = nodes.get(i)
            if src and not n.get('sg'):
                ts = tok.text_style(src['font'], src['lh'])
                if ts:
                    n['ts'] = ts
                    tok.bound['text'] += 1
        elif t == 'IC' or (t == 'S' and n.get('icon')):
            if cl:
                v = tok.color(cl.get('fg'), (cd or {}).get('fg'))
                if v:
                    vb['ic'] = v
        if vb:
            n['vb'] = vb
            for k in vb:
                tok.bound['color' if k in ('f', 's', 'tc', 'ic') else 'shadow' if k == 'e' else 'radius' if k == 'r' else 'spacing'] += 1
    walk(o, one)


def strip_ids(o):
    o.pop('i', None)
    for c in o.get('ch', []):
        strip_ids(c)
    for nd in (o.get('nested') or {}).values():
        strip_ids(nd)


def norm_v(v, axes):
    pairs = dict(p.partition('=')[::2] for p in (v or '').split(',') if p)
    return ', '.join('%s=%s' % (k, pairs[k]) for k in axes if k in pairs)


class Library:
    def __init__(self, manifest, data, viewport):
        self.m = manifest
        self.data = data
        self.viewport = viewport
        self.comps = {c['name']: c for c in manifest['components']}
        self.icons = {}
        self.warnings = []
        w = data.get('w2f') or {}
        self.tokens = Tokens(manifest, (w.get('tokens') or {}).get('light') or {}, (w.get('tokens') or {}).get('dark') or {})
        self.warnings += self.tokens.warnings
        self.colors_l = (w.get('colors') or {}).get('light') or {}
        self.colors_d = (w.get('colors') or {}).get('dark') or {}
        self.nodes = {}
        self.slot_stats = {'text': 0, 'image': 0, 'icon': 0, 'instance': 0}

    def axes(self, name):
        return list((self.comps.get(name) or {}).get('axes') or {})

    def is_component(self, name):
        return (self.comps.get(name) or {}).get('kind') == 'component'

    # ---- text slots live on the text layer itself
    def resolve_slots(self, o, owner=None):
        slot_owner = owner
        own = o['w2f']['c'] if o.get('w2f') else owner
        slot = o.get('slot')
        if slot and slot_owner and o.get('t') == 'F':
            spec = ((self.comps.get(slot_owner) or {}).get('slots') or {}).get(slot) or {}
            if spec.get('type') == 'text':
                txt = self.first_text(o)
                if txt is not None:
                    txt['slot'] = slot
                    del o['slot']
        for c in o.get('ch', []):
            self.resolve_slots(c, own)

    def first_text(self, o):
        for c in o.get('ch', []):
            if c.get('t') == 'T':
                return c
            if c.get('w2f'):
                continue
            r = self.first_text(c)
            if r is not None:
                return r
        return None

    # ---- nested components -> instance nodes, icons -> icon instance nodes
    def convert(self, o, root=False):
        if not root and o.get('w2f') and self.is_component(o['w2f']['c']):
            return self.instance_or_fallback(o)
        if o.get('t') == 'S' and o.get('icon'):
            return self.to_icon(o)
        if o.get('w2f') and not root:
            o['n'] = o['w2f']['c'] + (' · ' + o['w2f']['v'] if o['w2f'].get('v') else '')
            o['cont'] = o['w2f']['c']
        o['ch'] = [self.convert(c) for c in o.get('ch', [])]
        if o.get('slot'):
            o['n'] = o['slot']
        return o

    def to_icon(self, o):
        name = o['icon']
        if name not in self.icons:
            self.icons[name] = {'name': name, 'svg': o['svg'], 'w': o['w'], 'h': o['h']}
        cl = self.colors_l.get(str(o.get('i'))) or {}
        d = {'t': 'IC', 'icon': name, 'n': o.get('slot') or name, 'x': o['x'], 'y': o['y'], 'w': o['w'], 'h': o['h'],
             'i': o.get('i'), 'col': css_color(cl.get('fg') or '') or None}
        for k in ('sz', 'ab', 'o', 'slot', 'vb'):
            if k in o:
                d[k] = o[k]
        return d

    def instance_or_fallback(self, o):
        return self.to_instance(o)

    def variant_key(self, name, v):
        return norm_v(v, self.axes(name))

    def to_instance(self, o):
        name = o['w2f']['c']
        spec = self.comps[name]
        d = {'t': 'C', 'comp': name, 'v': self.variant_key(name, o['w2f'].get('v')), 'n': o.get('slot') or name,
             'x': o['x'], 'y': o['y'], 'w': o['w'], 'h': o['h'], 'texts': {}, 'imgs': {}, 'icons': {}, 'nested': {}, 'has': {}}
        for k in ('sz', 'ab', 'o', 'slot'):
            if k in o:
                d[k] = o[k]
        slots = spec.get('slots') or {}
        found = set()

        def visit(n):
            for c in n.get('ch', []):
                s = c.get('slot')
                if s and s in slots:
                    found.add(s)
                    typ = slots[s]['type']
                    if typ == 'text':
                        t = c if c.get('t') == 'T' else self.first_text(c)
                        if t is not None:
                            d['texts'][s] = t['tx']
                            self.slot_stats['text'] += 1
                    elif typ == 'image':
                        ref = c.get('img') if c.get('t') == 'I' else next((f['ref'] for f in c.get('f') or [] if f.get('type') == 'IMAGE'), None)
                        if ref:
                            d['imgs'][s] = ref
                            self.slot_stats['image'] += 1
                    elif typ == 'icon':
                        ic = self.to_icon(c) if c.get('t') == 'S' else c
                        if ic.get('icon'):
                            d['icons'][s] = {'name': ic['icon'], 'col': ic.get('col'), 'i': ic.get('i')}
                            self.slot_stats['icon'] += 1
                    elif typ == 'instance' and c.get('w2f'):
                        d['nested'][s] = self.to_instance(c)
                        self.slot_stats['instance'] += 1
                    continue
                if c.get('w2f'):
                    continue
                visit(c)
        visit(o)
        for s, sd in slots.items():
            if sd.get('optional'):
                d['has'][s] = s in found
        d['i'] = o.get('i')
        return d

    def bind_instance_colors(self, o):
        """icon colours inside instance overrides (icons dict entries carry node ids)."""
        def one(n, parent):
            if n.get('t') == 'C':
                self.bind_overrides(n)
        walk(o, one)

    def bind_overrides(self, d):
        for s, ic in d['icons'].items():
            cl, cd = self.colors_l.get(str(ic.get('i'))) or {}, self.colors_d.get(str(ic.get('i'))) or {}
            v = self.tokens.color(cl.get('fg'), cd.get('fg'))
            if v:
                ic['vb'] = v
                self.tokens.bound['color'] += 1
            ic.pop('i', None)
        for nd in d['nested'].values():
            self.bind_overrides(nd)

    # ---- library
    def build(self):
        B.reset(self.data, keep_ids=True, keep_fonts=getattr(self, 'keep_fonts', False))
        orig = {}

        def index(n):
            orig[n['id']] = n
            for c in n.get('children') or []:
                index(c)
        index(self.data['tree'])
        out_tree = B.transform(self.data['tree'])
        self.nodes = orig
        specs = []

        def find(o):
            if o.get('spec'):
                specs.append(o)  # inferred sites: a specimen may contain another specimen, so keep looking
            for c in o.get('ch', []):
                find(c)
        find(out_tree)
        by_comp, containers = {}, {}
        for sp in specs:
            key = sp['spec']
            name, _, v = key.partition('/')
            root = self.first_root(sp)
            root = copy.deepcopy(root) if root is not None else None
            if root is None or root['w2f']['c'] != name or name not in self.comps:
                self.warnings.append('样本里找不到组件：' + key)
                continue
            for k in ('sz', 'ab'):
                root.pop(k, None)
            self.resolve_slots(root, None)
            tree = self.convert(root, root=True)
            ctx = {'tokens': self.tokens, 'light': self.colors_l, 'dark': self.colors_d, 'nodes': orig}
            bind_tree(tree, ctx)
            self.bind_instance_colors(tree)
            strip_ids(tree)
            tree['n'] = norm_v(v, self.axes(name)) or name
            entry = {'key': norm_v(v, self.axes(name)), 'tree': tree}
            (by_comp if self.is_component(name) else containers).setdefault(name, []).append(entry)
        components = []
        for name in self.order([n for n in self.comps if n in by_comp]):
            spec = self.comps[name]
            variants = by_comp[name]
            components.append({'name': name, 'group': spec.get('group', ''), 'description': spec.get('description', ''),
                               'axes': spec.get('axes') or {}, 'props': self.props(spec, variants), 'uses': spec.get('uses') or [],
                               'variants': variants})
        for name in self.comps:
            if self.comps[name].get('kind') == 'component' and name not in by_comp and not self.comps[name].get('deprecated'):
                self.warnings.append('展示页里没有组件 %s 的样本' % name)
        cont = [{'name': n, 'group': self.comps[n].get('group', ''), 'description': self.comps[n].get('description', ''),
                 'variants': containers[n]} for n in self.comps if n in containers]
        return components, cont

    def first_root(self, sp):
        if sp.get('w2f'):  # inferred sites: the specimen is the component itself
            return sp
        q = list(sp.get('ch', []))
        while q:
            n = q.pop(0)
            if n.get('w2f'):
                return n
            q.extend(n.get('ch', []))
        return None

    def order(self, names):
        out, seen = [], set()

        def visit(n):
            if n in seen or n not in names:
                return
            seen.add(n)
            for u in self.comps[n].get('uses') or []:
                visit(u)
            for s in (self.comps[n].get('slots') or {}).values():
                if s.get('component'):
                    visit(s['component'])
            out.append(n)
        for n in names:
            visit(n)
        return out

    def props(self, spec, variants):
        first = variants[0]['tree']
        texts, icons = {}, {}

        def look(n, parent):
            if n.get('slot') and n.get('t') == 'T':
                texts.setdefault(n['slot'], n['tx'])
            if n.get('slot') and n.get('t') == 'IC':
                icons.setdefault(n['slot'], n['icon'])
        walk(first, look)
        out = []
        axes = set(spec.get('axes') or {})
        for s, sd in (spec.get('slots') or {}).items():
            if s in axes:
                self.warnings.append('%s 的插槽 %s 和变体维度重名，没有生成属性' % (spec['name'], s))
                continue
            if sd['type'] == 'text':
                out.append({'name': s, 'type': 'TEXT', 'slot': s, 'default': texts.get(s, sd.get('default', ''))})
            if sd['type'] == 'icon':
                dflt = sd.get('default') or icons.get(s)
                if dflt:
                    out.append({'name': s, 'type': 'INSTANCE_SWAP', 'slot': s, 'default': dflt})
            if sd.get('optional'):
                out.append({'name': 'has' + s[:1].upper() + s[1:], 'type': 'BOOLEAN', 'slot': s, 'default': True})
        return out


def collect_images(o, used):
    if o.get('t') == 'I':
        used.add(o['img'])
    for f in o.get('f', []) or []:
        if f.get('type') == 'IMAGE':
            used.add(f['ref'])
    for f in ((o.get('ov') or {}).get('root') or {}).get('f') or []:
        if f.get('type') == 'IMAGE':
            used.add(f['ref'])
    if o.get('t') == 'C':
        used.update(o['imgs'].values())
        for nd in o['nested'].values():
            collect_images(nd, used)
    for c in o.get('ch', []):
        collect_images(c, used)
    return used


def prefix_imgs(o, p):
    """image ids are per capture; several captures (one per viewport) go into one file, so they get a prefix."""
    if o.get('t') == 'I':
        o['img'] = p + o['img']
    for f in (o.get('f') or []) + (((o.get('ov') or {}).get('root') or {}).get('f') or []):
        if f.get('type') == 'IMAGE' and not f['ref'].startswith(p):
            f['ref'] = p + f['ref']
    if o.get('t') == 'C':
        o['imgs'] = {k: p + v for k, v in o['imgs'].items()}
        for nd in o['nested'].values():
            prefix_imgs(nd, p)
    for c in o.get('ch', []):
        prefix_imgs(c, p)


def look_fp(n, root=False):
    """what a variant looks like, without its position and its container-dependent sizes."""
    t = n.get('t')
    d = {'t': t}
    sz = n.get('sz') or {}
    if t == 'F':
        for k in ('f', 's', 'r', 'e', 'o'):
            d[k] = n.get(k)
        L = n.get('l')
        d['l'] = [L['mode'], L['gap'], L['pad'], L['primary'], L['counter']] if L else None
        if not root and sz.get('h') not in ('FILL', 'HUG'):
            d['w'] = n['w']
        if root or sz.get('v') not in ('FILL', 'HUG'):
            d['h'] = n['h']
    elif t == 'T':
        for k in ('fs', 'fw', 'lh', 'col', 'tx'):
            d[k] = n.get(k)
    elif t == 'C':
        d['comp'], d['v'] = n['comp'], n['v']
    elif t == 'IC':
        d['icon'], d['w'], d['h'] = n['icon'], n['w'], n['h']
    else:
        d['w'], d['h'] = n['w'], n['h']
    d['ch'] = [look_fp(c) for c in n.get('ch', [])]
    return d


def build_library(manifest, captures, stack=None):
    """captures: [(viewport dict, data, capture dir)], the first viewport is the primary one."""
    per = []
    for i, (vp, data, src) in enumerate(captures):
        lib = Library(manifest, data, vp)
        lib.keep_fonts = i > 0
        components, containers = lib.build()
        used = set()
        for c in components + containers:
            for v in c['variants']:
                collect_images(v['tree'], used)
        imgs = B.image_payload(used, src)  # while this capture's images are loaded in build.py
        pre = vp['name'] + ':'
        for c in components + containers:
            for v in c['variants']:
                prefix_imgs(v['tree'], pre)
        per.append({'vp': vp, 'lib': lib, 'components': {c['name']: c for c in components}, 'order': [c['name'] for c in components],
                    'containers': containers, 'images': {pre + k: v for k, v in imgs.items()}})
    first = per[0]
    lib0, tok = first['lib'], first['lib'].tokens
    warnings = list(lib0.warnings)
    # tokens are taken from the primary viewport; a responsive token would need viewport modes in Figma
    for other in per[1:]:
        for key, val in other['lib'].tokens.light.items():
            if tok.light.get(key) != val:
                warnings.append('设计变量 %s 在 %s 下是 %s（%s 下是 %s），Figma 里按 %s 的值' % (key, other['vp']['name'], val, first['vp']['name'], tok.light.get(key), first['vp']['name']))
    components, responsive = [], []
    for name in first['order']:
        base = first['components'][name]
        spec = lib0.comps[name]
        pseudo = set(spec.get('pseudo') or [])
        differs = False
        for other in per[1:]:
            oc = other['components'].get(name)
            if not oc:
                warnings.append('%s 下的展示页里没有组件 %s' % (other['vp']['name'], name))
                continue
            ov = {v['key']: v['tree'] for v in oc['variants']}
            for v in base['variants']:
                state = dict(p.partition('=')[::2] for p in v['key'].split(', ') if p).get('state')
                if state in pseudo or v['key'] not in ov:
                    continue  # interaction states are not compared: touch screens have no hover
                if not approx(look_fp(v['tree'], True), look_fp(ov[v['key']], True)):
                    differs = True
                    break
            if differs:
                break
        entry = dict(base)
        if differs:
            responsive.append(name)
            entry['axes'] = dict(base['axes'] or {}, viewport=[x['vp']['name'] for x in per])
            entry['variants'] = []
            for x in per:
                for v in (x['components'].get(name) or {'variants': []})['variants']:
                    key = (v['key'] + ', ' if v['key'] else '') + 'viewport=' + x['vp']['name']
                    v['tree']['n'] = key
                    entry['variants'].append({'key': key, 'tree': v['tree']})
        components.append(entry)
    images = dict(first['images'])
    for x in per[1:]:
        for c in components:
            if c['name'] in responsive:
                for v in c['variants']:
                    used = collect_images(v['tree'], set())
                    images.update({k: x['images'][k] for k in used if k in x['images']})
    icons = {}
    for x in per:
        for k, v in x['lib'].icons.items():
            icons.setdefault(k, v)
    containers = first['containers']
    text_styles = [{'name': t['name'], 'ff': B.font_ref(t['families']), 'fw': t['weight'], 'fs': t['size'], 'lh': t['lh'], 'ls': t['ls']}
                   for t in tok.typography]
    effect_styles = [{'name': s['name'], 'light': figma_effects(s['light']), 'dark': figma_effects(s['dark'])} for s in tok.shadows]
    label_font = B.font_ref(['Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', 'Inter'])
    bg = first['lib'].data['page'].get('bg')
    page_bg = tok.color(css_color_to_str(bg), None) if bg else None
    used = set()
    for c in components + containers:
        for v in c['variants']:
            collect_images(v['tree'], used)
    vps = [x['vp'] for x in per]
    payload = {
        'version': 2, 'kind': 'library', 'project': manifest['project']['name'], 'manifestVersion': manifest.get('version', ''),
        'frameName': '组件库 · ' + manifest['project']['name'], 'stack': stack or manifest['project'].get('stack'),
        'viewport': vps[0], 'viewports': vps, 'fonts': B.fonts, 'labelFont': label_font, 'pageBg': page_bg,
        'tokens': {'colors': tok.colors, 'floats': tok.floats}, 'textStyles': text_styles, 'effectStyles': effect_styles,
        'icons': [icons[k] for k in sorted(icons)], 'components': components, 'containers': containers,
        'images': {k: v for k, v in images.items() if k in used},
    }
    stats = {
        'components': len(components), 'variants': sum(len(c['variants']) for c in components),
        'properties': sum(len(c['props']) for c in components), 'containers': len(containers), 'icons': len(icons),
        'tokens': {'colors': len(tok.colors), 'floats': len(tok.floats), 'textStyles': len(text_styles), 'effectStyles': len(effect_styles)},
        'bound': tok.bound, 'slots': lib0.slot_stats, 'images': len(used), 'viewports': [v['name'] for v in vps], 'responsive': responsive,
    }
    for x in per[1:]:
        warnings += x['lib'].warnings
    add_fingerprints(payload, manifest)
    return payload, stats, warnings + tok.mismatch_warnings()


def css_color_to_str(c):
    if not c:
        return ''
    r, g, b = (round(c[k] * 255) for k in ('r', 'g', 'b'))
    a = c.get('a', 1)
    return 'rgb(%d, %d, %d)' % (r, g, b) if a >= 0.999 else 'rgba(%d, %d, %d, %s)' % (r, g, b, ('%g' % a))


# ================================================================ pages (M2)
def approx(a, b, tol=0.6):
    """structural equality with tolerance for numbers (colour channels are 0..1, so they get a tighter one)."""
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            return False
        return all(approx(a[k], b[k], 0.012 if k in ('r', 'g', 'b', 'a') else tol) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(approx(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) <= tol
    return a == b


ROOT_KEYS = ('f', 's', 'r', 'e', 'o')


class PageBuilder(Library):
    """page tree -> instances of the library components; deviations become overrides or a fallback."""

    def __init__(self, manifest, data, viewport, lib_payload):
        super().__init__(manifest, data, viewport)
        self.lib_variants = {(c['name'], v['key']): v['tree'] for c in lib_payload['components'] for v in c['variants']}
        self.vp_comps = {c['name'] for c in lib_payload['components'] if 'viewport' in (c.get('axes') or {})}
        self.overrides, self.fallbacks = [], []

    def variant_key(self, name, v):
        k = norm_v(v, self.axes(name))
        if name in self.vp_comps:  # the component looks different per viewport: pick this viewport's variant
            k = (k + ', ' if k else '') + 'viewport=' + self.viewport['name']
        return k


    def lib_texts(self, tree):
        out = {}

        def look(n, parent):
            if n.get('t') == 'T' and n.get('slot'):
                out.setdefault(n['slot'], n)
        walk(tree, look)
        return out

    def own_texts(self, o):
        out = {}

        def visit(n):
            for c in n.get('ch', []):
                if c.get('w2f'):
                    continue
                if c.get('t') == 'T' and c.get('slot'):
                    out.setdefault(c['slot'], c)
                visit(c)
        visit(o)
        return out

    def compare(self, o, lib):
        """(ok, overrides, reason): the root look may be overridden on an instance, text size/weight may not."""
        ov = {}

        def look(n, k):
            v = n.get(k) or None
            if k == 'r' and v:
                v = [min(x, min(n['w'], n['h']) / 2) for x in v]
            return v
        diff = [k for k in ROOT_KEYS if not approx(look(o, k), look(lib, k))]
        if diff:
            ov['root'] = {k: o.get(k) for k in diff}
            vb = {k: v for k, v in (o.get('vb') or {}).items() if k in ('f', 's', 'e')}
            if vb:
                ov['root']['vb'] = vb
        lt = self.lib_texts(lib)
        for slot, t in self.own_texts(o).items():
            l = lt.get(slot)
            if l is None:
                continue
            if abs(t['fs'] - l['fs']) > 0.01 or t['fw'] != l['fw']:
                return False, None, '文字 %s 的字号或字重和组件不同（%s/%s → %s/%s）' % (slot, l['fs'], l['fw'], t['fs'], t['fw'])
            if not approx(t['col'], l['col']):
                if t.get('n') not in ('输入内容', '占位文字'):  # input value vs. placeholder differ by nature
                    ov.setdefault('report', []).append('文字颜色')
                ov.setdefault('tc', {})[slot] = t['col']
                if (t.get('vb') or {}).get('tc'):
                    ov.setdefault('tcv', {})[slot] = t['vb']['tc']
        return True, ov, ''

    def instance_or_fallback(self, o):
        comp = o['w2f']['c']
        key = self.variant_key(comp, o['w2f'].get('v'))
        where = comp + ('/' + key if key else '')
        lib = self.lib_variants.get((comp, key))
        if lib is None:
            self.fallbacks.append({'component': where, 'reason': '组件库里没有这个变体'})
            return self.as_frame(o)
        ok, ov, why = self.compare(o, lib)
        if not ok:
            self.fallbacks.append({'component': where, 'reason': why})
            return self.as_frame(o)
        d = self.to_instance(o)
        if ov:
            listed = sorted(k for k in ov.get('root', {}) if k != 'vb') + ov.pop('report', [])
            d['ov'] = ov
            if listed:
                self.overrides.append({'component': where, 'override': listed})
        return d

    def as_frame(self, o):
        o['n'] = '%s · %s（未用组件）' % (o['w2f']['c'], o['w2f'].get('v') or '')
        o['fb'] = 1
        o['ch'] = [self.convert(c) for c in o.get('ch', [])]
        return o


def page_report(tree, page_w):
    """instance coverage: instances (and container frames) vs. styled elements left as plain layers.
    The page itself and full-width layout bands (>= 90% of the page width) are page layout and not counted."""
    covered, loose, kinds = 0, [], {}

    def visit(n, root=False):
        nonlocal covered
        t = n.get('t')
        if t in ('C', 'IC'):
            covered += 1
            k = n.get('comp') or 'Icon'
            kinds[k] = kinds.get(k, 0) + 1
            return
        if n.get('cont'):
            covered += 1
            kinds[n['cont']] = kinds.get(n['cont'], 0) + 1
        elif not root and not n.get('fb'):
            styled = t in ('I', 'S') or (t == 'F' and (n.get('f') or n.get('s') or n.get('e')))
            if styled and n['w'] < 0.9 * page_w:
                loose.append('%s %s (%dx%d)' % (t, n.get('n') or '', n['w'], n['h']))
        for c in n.get('ch', []):
            visit(c)
    visit(tree, True)
    total = covered + len(loose)
    return {'coverage': round(covered / total, 4) if total else 1.0, 'instances': covered, 'byComponent': kinds, 'plain': loose}


def collect_requires(o, comps, icons):
    if o.get('t') == 'C':
        comps.add(o['comp'])
        icons.update(i['name'] for i in o['icons'].values())
        for nd in o['nested'].values():
            collect_requires(nd, comps, icons)
    if o.get('t') == 'IC':
        icons.add(o['icon'])
    for c in o.get('ch', []):
        collect_requires(c, comps, icons)


def dark_issues(tree, pb):
    """colours that change between the web's light and dark theme but are not bound to a variable:
    the Dark frame (the Light frame in Dark variable mode) would keep the light colour there."""
    out = []

    def chk(n, kind, prop, bound):
        i = n.get('i')
        if i is None or bound:
            return
        l = (pb.colors_l.get(str(i)) or {}).get(prop)
        d = (pb.colors_d.get(str(i)) or {}).get(prop)
        if l and d and l != d and l not in TRANSPARENT and (prop != 'sh' or shadow_key(l) != shadow_key(d)):
            out.append('%s「%s」：%s → %s' % (kind, (n.get('tx') or n.get('n') or '')[:16], l, d))

    def visit(n, parent):
        t, vb = n.get('t'), n.get('vb') or {}
        if t == 'F':
            if n.get('f') and len(n['f']) == 1 and n['f'][0].get('type') == 'SOLID':
                chk(n, '背景', 'bg', 'f' in vb)
            if n.get('s'):
                chk(n, '边框', 'bd', 's' in vb)
            if n.get('e'):
                chk(n, '阴影', 'sh', 'e' in vb)
        elif t == 'T' and not n.get('sg'):
            chk(n, '文字', 'fg', 'tc' in vb)
        elif t == 'IC':
            chk(n, '图标', 'fg', 'ic' in vb)
    walk(tree, visit)
    return out


def build_page(manifest, captures, lib_payload, page):
    """captures: [(viewport dict, data, capture dir)] for the viewports the page is listed with."""
    frames, images, comps, icons, icon_svgs = [], {}, set(), set(), {}
    summary = {'instances': 0, 'overrides': [], 'fallbacks': [], 'warnings': [], 'frames': []}
    for i, (vp, data, src) in enumerate(captures):
        pb = PageBuilder(manifest, data, vp, lib_payload)
        B.reset(data, keep_ids=True, keep_fonts=i > 0)
        orig = {}

        def index(n):
            orig[n['id']] = n
            for c in n.get('children') or []:
                index(c)
        index(data['tree'])
        out = B.transform(data['tree'])
        pb.nodes = orig
        pb.resolve_slots(out, None)
        # bindings first: instance roots keep theirs for overrides, icon svgs carry theirs into icon instances
        bind_tree(out, {'tokens': pb.tokens, 'light': pb.colors_l, 'dark': pb.colors_d, 'nodes': orig})
        tree = pb.convert(out, root=True)
        dark = dark_issues(tree, pb)
        pb.bind_instance_colors(tree)
        strip_ids(tree)
        tree['n'] = page['name']
        tree['c'] = 1
        collect_requires(tree, comps, icons)
        used = collect_images(tree, set())
        imgs = B.image_payload(used, src)
        pre = vp['name'] + ':'
        prefix_imgs(tree, pre)
        images.update({pre + k: v for k, v in imgs.items()})
        icon_svgs.update({k: v for k, v in pb.icons.items() if k not in icon_svgs})
        rep = page_report(tree, data['page']['w'])
        rep.update({'viewport': vp['name'], 'overrides': pb.overrides, 'fallbacks': pb.fallbacks, 'darkIssues': dark,
                    'warnings': pb.warnings + pb.tokens.mismatch_warnings()})
        frames.append({'viewport': vp['name'], 'themes': page.get('themes') or ['light', 'dark'],
                       'page': {'w': data['page']['w'], 'h': data['page']['h'], 'url': data['page']['url']}, 'tree': tree, 'report': rep})
        summary['instances'] += rep['instances']
        summary['overrides'] += [dict(x, viewport=vp['name']) for x in pb.overrides]
        summary['fallbacks'] += [dict(x, viewport=vp['name']) for x in pb.fallbacks]
        summary['warnings'] += rep['warnings']
        summary['frames'].append({k: rep[k] for k in ('viewport', 'coverage', 'instances', 'byComponent', 'plain', 'darkIssues')})
    summary['coverage'] = min(f['coverage'] for f in summary['frames'])
    lib_icons = {x['name'] for x in lib_payload['icons']}
    summary['newIcons'] = sorted(i for i in icons if i not in lib_icons)
    payload = {
        'version': 2, 'kind': 'page', 'project': manifest['project']['name'], 'manifestVersion': manifest.get('version', ''),
        'libraryVersion': lib_payload.get('manifestVersion', ''), 'frameName': page['name'], 'fonts': B.fonts,
        'requires': {'components': sorted(comps), 'icons': sorted(icons)},
        'icons': [icon_svgs[k] for k in sorted(icons) if k in icon_svgs],
        'frames': frames, 'report': summary, 'images': images,
    }
    return payload, summary


# ================================================================ fingerprints (M4)
def _h(s):
    return hashlib.sha1(s.encode('utf-8')).hexdigest()[:16]


def _norm(o, fonts, images, ox=0.0, oy=0.0):
    """a tree in a form that only changes when the look changes: positions relative to the parent,
    image ids replaced by their content, font table indexes replaced by the font names."""
    out = {}
    for k, v in o.items():
        if k in ('ch', 'nested'):
            continue
        if k in ('x', 'anchor'):
            out[k] = round(v - ox, 1)
        elif k == 'y':
            out[k] = round(v - oy, 1)
        elif k == 'rt':
            out[k] = dict(v, cx=round(v['cx'] - ox, 1), cy=round(v['cy'] - oy, 1))
        elif k == 'ff' and isinstance(v, int):
            out[k] = fonts[v] if v < len(fonts) else v
        elif k == 'sg':
            out[k] = [dict(g, ff=fonts[g['ff']] if isinstance(g.get('ff'), int) and g['ff'] < len(fonts) else g.get('ff')) for g in v]
        elif k == 'img':
            out[k] = _h(images.get(v, v))
        elif k == 'imgs':
            out[k] = {s: _h(images.get(r, r)) for s, r in v.items()}
        elif k == 'f':
            out[k] = [dict(f, ref=_h(images.get(f['ref'], f['ref']))) if f.get('type') == 'IMAGE' else f for f in v]
        else:
            out[k] = v
    if o.get('nested'):
        out['nested'] = {s: _norm(nd, fonts, images, o['x'], o['y']) for s, nd in o['nested'].items()}
    out['ch'] = [_norm(c, fonts, images, o['x'], o['y']) for c in o.get('ch', [])]
    return out


def look_hash(tree, fonts, images):
    return _h(json.dumps(_norm(tree, fonts, images, tree['x'], tree['y']), sort_keys=True, ensure_ascii=False))


def shape_of(o):
    """structure only: which layers exist and how they nest (an in-place update needs the same structure)."""
    d = [o.get('t'), o.get('n') or '', o.get('slot') or '']
    if o.get('t') == 'C':
        d.append(o['comp'])
    if o.get('t') == 'S':
        d.append(_h(o.get('svg', '')))
    if o.get('t') == 'T' and o.get('sg'):
        d.append('mixed')
    d.append([shape_of(c) for c in o.get('ch', [])])
    return d


def shape_hash(tree):
    return _h(json.dumps([shape_of(c) for c in tree.get('ch', [])], ensure_ascii=False))


def add_fingerprints(payload, manifest):
    fonts, images = payload['fonts'], payload['images']
    specs = {c['name']: c for c in manifest['components']}
    for c in payload['components']:
        if specs.get(c['name'], {}).get('deprecated'):
            c['deprecated'] = True
        for v in c['variants']:
            v['hash'] = look_hash(v['tree'], fonts, images)
            v['sig'] = shape_hash(v['tree'])
    for ic in payload['icons']:
        ic['hash'] = _h('%s|%s|%s' % (ic['svg'], ic['w'], ic['h']))
