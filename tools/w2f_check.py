"""W2F 约定检查：组件清单、源码、运行中的网页是否符合 docs/W2F组件开发规范.md。

usage:
  python tools/w2f_check.py <项目目录 | manifest.json> [--url http://localhost:5173] [--json report.json]

  项目目录：读取 <目录>/w2f/manifest.json，并扫描源码。
  --url：打开运行中的网站，检查组件库展示页和清单里的每个页面（需要 Playwright Chromium）。
退出码：有错误时为 1，只有警告或全部通过时为 0。
"""
import argparse, itertools, json, os, re, sys
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from detect_stack import detect_source as detect_stack  # noqa: E402
SCHEMA = os.path.join(os.path.dirname(HERE), 'docs', 'w2f-manifest.schema.json')
STYLE_KEYS = ['backgroundColor', 'color', 'borderTopColor', 'borderTopWidth', 'borderTopLeftRadius',
              'paddingTop', 'paddingLeft', 'fontSize', 'fontWeight', 'boxShadow', 'opacity']
# 组件外层不允许的 className（改外观的工具类），见开发规范第 10 节
FORBIDDEN_CLASS = re.compile(r'^(?:[\w-]+:)*-?(?:bg|text|font|border|rounded|shadow|ring|outline|opacity|leading|tracking|'
                             r'decoration|fill|stroke|p|px|py|pt|pr|pb|pl|ps|pe)(?:-|$)')


class Report:
    def __init__(self):
        self.items = []

    def add(self, level, area, msg, where=''):
        self.items.append({'level': level, 'area': area, 'msg': msg, 'where': where})

    def error(self, area, msg, where=''): self.add('error', area, msg, where)
    def warn(self, area, msg, where=''): self.add('warn', area, msg, where)
    def info(self, area, msg, where=''): self.add('info', area, msg, where)

    def count(self, level):
        return sum(1 for i in self.items if i['level'] == level)


# ---------------------------------------------------------------- manifest
def axes_of(c):
    return c.get('axes') or {}


def vstr(v, order):
    return ','.join('%s=%s' % (k, v[k]) for k in order if k in v)


def parse_v(s):
    out = []
    for part in (s or '').split(','):
        if not part:
            continue
        k, _, val = part.partition('=')
        out.append((k, val))
    return out


def specimens_of(c):
    ax = axes_of(c)
    if not ax:
        return [{}]
    if c.get('specimens') == 'all':
        keys = list(ax)
        return [dict(zip(keys, combo)) for combo in itertools.product(*(ax[k] for k in keys))]
    return list(c.get('specimens') or [])


def spec_key(c, v):
    order = list(axes_of(c))
    return c['name'] + ('/' + vstr(v, order) if order else '')


def check_schema(m, rep):
    try:
        import jsonschema
    except ImportError:
        rep.warn('清单', '没有安装 jsonschema，跳过格式校验（pip install jsonschema）')
        return
    schema = json.load(open(SCHEMA, encoding='utf-8'))
    v = jsonschema.Draft202012Validator(schema)
    for e in sorted(v.iter_errors(m), key=lambda e: list(e.absolute_path)):
        path = '/'.join(str(p) for p in e.absolute_path) or '(根)'
        rep.error('清单格式', e.message, path)


def check_semantics(m, rep):
    comps = m.get('components') or []
    byname = {}
    for c in comps:
        if c.get('name') in byname:
            rep.error('清单', '组件名重复：' + c.get('name', '?'))
        byname[c.get('name')] = c
    for c in comps:
        n, ax = c.get('name', '?'), axes_of(c)
        if 'state' in ax and ax['state'][0] != 'default':
            rep.error('清单', 'state 维度的第一个值必须是 default', n)
        for p in c.get('pseudo') or []:
            if p not in ax.get('state', []):
                rep.error('清单', '交互状态 %s 没有出现在 axes.state 里' % p, n)
        if ax:
            seen = set()
            for s in specimens_of(c):
                if set(s) != set(ax):
                    rep.error('清单', '样本必须写全所有维度：%s' % json.dumps(s, ensure_ascii=False), n)
                    continue
                for k, val in s.items():
                    if val not in ax[k]:
                        rep.error('清单', '样本里的 %s=%s 没有在 axes 里声明' % (k, val), n)
                key = spec_key(c, s)
                if key in seen:
                    rep.error('清单', '样本重复：' + key, n)
                seen.add(key)
        elif c.get('specimens') not in (None, 'all'):
            rep.warn('清单', '没有变体维度的组件不需要 specimens', n)
        for u in c.get('uses') or []:
            if u not in byname:
                rep.error('清单', 'uses 里的组件不存在：' + u, n)
            elif byname[u].get('deprecated') and not c.get('deprecated'):
                rep.warn('清单', '用到了已废弃的组件：' + u, n)
        for sn, s in (c.get('slots') or {}).items():
            if s.get('type') == 'instance':
                sc = s.get('component')
                if sc not in byname:
                    rep.error('清单', '插槽 %s 引用的组件不存在：%s' % (sn, sc), n)
                elif sc not in (c.get('uses') or []):
                    rep.error('清单', '插槽 %s 用到的组件 %s 要写进 uses' % (sn, sc), n)
        if c.get('kind') == 'container' and c.get('pseudo'):
            rep.warn('清单', '容器类组件不会生成 Figma 组件，交互状态没有用处', n)
    # dependency cycles
    state = {}

    def visit(n, stack):
        if state.get(n) == 1:
            rep.error('清单', '组件之间循环依赖：' + ' → '.join(stack + [n]))
            return
        if state.get(n) == 2 or n not in byname:
            return
        state[n] = 1
        for u in byname[n].get('uses') or []:
            visit(u, stack + [n])
        state[n] = 2
    for n in byname:
        visit(n, [])
    vps = m.get('viewports') or {}
    names = set()
    for p in m.get('pages') or []:
        if p.get('name') in names:
            rep.error('清单', '页面名称重复：' + p.get('name', '?'))
        names.add(p.get('name'))
        for v in p.get('viewports') or []:
            if v not in vps:
                rep.error('清单', '页面用到的尺寸没有在 viewports 里声明：' + v, p.get('name', '?'))
    css = {}
    for group, items in (m.get('tokens') or {}).items():
        for tn, t in items.items():
            for field, var in (t.items() if group == 'typography' else [('css', t.get('css'))]):
                if field == 'description' or not var:
                    continue
                if group != 'typography' and var in css:
                    rep.warn('清单', '%s 和 %s 用了同一个 CSS 变量 %s' % (css[var], group + '/' + tn, var))
                css.setdefault(var, group + '/' + tn)


def token_vars(m):
    """[(token name, css var, group)] for every css variable the manifest references."""
    out = []
    for group, items in (m.get('tokens') or {}).items():
        for tn, t in items.items():
            if group == 'typography':
                for field, var in t.items():
                    if field != 'description':
                        out.append(('%s/%s.%s' % (group, tn, field), var, group))
            else:
                out.append(('%s/%s' % (group, tn), t['css'], group))
    return out


# ---------------------------------------------------------------- source
SRC_EXT = ('.tsx', '.jsx', '.ts', '.js', '.mjs', '.vue', '.svelte', '.css', '.scss', '.less', '.html', '.astro')
SKIP_DIRS = {'node_modules', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.output', '.git', 'public', 'w2f', 'coverage'}
HEX = re.compile(r'(?<![\w&/#-])#[0-9a-fA-F]{3,8}\b(?![\w-])')
FUNC = re.compile(r'\b(rgba?|hsla?|oklch|oklab|lab|lch|color)\(')
ARBITRARY = re.compile(r'(?<![\w-])(?:[a-z0-9-]+:)*-?[a-z][a-z0-9-]*-\[[^\]\s]+\]')
VAR_DEF = re.compile(r'^\s*--[\w-]+\s*:')


def check_source(project, m, rep):
    detected = detect_stack(project)
    declared = (m.get('project') or {}).get('stack') or {}
    if detected is None:
        rep.warn('技术栈', '项目目录里没有 package.json，跳过技术栈识别', project)
    else:
        rep.info('技术栈', '识别结果：' + json.dumps(detected, ensure_ascii=False))
        for k in ('framework', 'styling', 'uiLibrary'):
            if detected[k] != 'none' and declared.get(k) and detected[k] != declared[k]:
                rep.warn('技术栈', '清单写的 %s=%s，实际识别为 %s' % (k, declared[k], detected[k]))
        if detected['icons'] != 'none' and declared.get('icons') not in (detected['icons'],):
            rep.warn('技术栈', '清单写的 icons=%s，实际识别为 %s' % (declared.get('icons'), detected['icons']))
    vars_ = [v for _, v, _ in token_vars(m)]
    defs = re.compile(r'(%s)\s*:' % '|'.join(re.escape(v) for v in vars_)) if vars_ else None
    found = {'hex': 0, 'func': 0, 'arb': 0}
    for root, dirs, files in os.walk(project):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith('.')]
        for f in files:
            if not f.endswith(SRC_EXT) or f.endswith('.d.ts'):
                continue
            path = os.path.join(root, f)
            rel = os.path.relpath(path, project).replace('\\', '/')
            if rel.split('/')[0] not in ('src', 'app', 'components', 'pages', 'layouts', 'lib', 'styles') and '/' in rel:
                continue
            if '/' not in rel and f.endswith(('.ts', '.js', '.mjs')):
                continue  # vite.config.ts and friends
            try:
                text = open(path, encoding='utf-8').read()
            except UnicodeDecodeError:
                continue
            for n, line in enumerate(text.split('\n'), 1):
                if VAR_DEF.match(line) or line.strip().startswith(('//', '*', '/*')):
                    continue
                if defs and defs.search(line):
                    continue
                for kind, rx, msg in (('hex', HEX, '写死的颜色'), ('func', FUNC, '写死的颜色函数'),
                                      ('arb', ARBITRARY, 'Tailwind 任意值')):
                    mm = rx.search(line)
                    if mm and not (kind == 'hex' and re.search(r'url\(|href=|#[0-9]+\b', line[max(0, mm.start() - 8):mm.end()])):
                        found[kind] += 1
                        rep.warn('源码', '%s：%s' % (msg, mm.group(0)), '%s:%d' % (rel, n))
    if not any(found.values()):
        rep.info('源码', '没有发现写死的颜色和 Tailwind 任意值')


# ---------------------------------------------------------------- browser
DOM_JS = r"""
() => {
  const where = el => {
    const parts = [];
    for (let e = el, i = 0; e && e.nodeType === 1 && i < 4; i++, e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.dataset && e.dataset.w2f) s += '[' + e.dataset.w2f + ']';
      else if (e.id) s += '#' + e.id;
      else if (typeof e.className === 'string' && e.className.trim()) s += '.' + e.className.trim().split(/\s+/)[0];
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const KEYS = %KEYS%;
  const comps = [...document.querySelectorAll('[data-w2f]')];
  const idx = new Map(comps.map((e, i) => [e, i]));
  const ownerOf = el => { const start = el.hasAttribute('data-w2f') ? el.parentElement : el; const o = start && start.closest('[data-w2f]'); return o ? idx.get(o) : -1; };
  const out = { comps: [], slots: [], specimens: [], unmarkedSvgs: [], svgCount: 0, iconCount: 0, anim: 0, lazy: 0, broken: [] };
  comps.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const style = {}; for (const k of KEYS) style[k] = cs[k];
    const spec = el.closest('[data-w2f-specimen]');
    out.comps.push({ i, name: el.dataset.w2f, v: el.getAttribute('data-w2f-v'), where: where(el), style,
      cls: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      hasText: !!(el.textContent || '').trim() || !!el.querySelector('input, textarea'),
      transition: cs.transitionDuration, inLibrary: !!spec, visible: el.getClientRects().length > 0 });
  });
  for (const el of document.querySelectorAll('[data-w2f-slot]')) {
    const cs = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    out.slots.push({ owner: ownerOf(el), name: el.dataset.w2fSlot, tag, where: where(el),
      childElements: el.children.length, formControl: tag === 'input' || tag === 'textarea',
      icon: el.getAttribute('data-w2f-icon'), image: tag === 'img' || (cs.backgroundImage && cs.backgroundImage !== 'none'),
      inst: el.getAttribute('data-w2f'), text: (el.value || el.placeholder || el.textContent || '').trim().slice(0, 24) });
  }
  for (const w of document.querySelectorAll('[data-w2f-specimen]')) {
    const cs = getComputedStyle(w);
    const roots = [...w.querySelectorAll('[data-w2f]')].filter(e => { const p = e.parentElement && e.parentElement.closest('[data-w2f]'); return !p || !w.contains(p); });
    out.specimens.push({ key: w.getAttribute('data-w2f-specimen'), where: where(w),
      roots: roots.map(e => ({ i: idx.get(e), name: e.dataset.w2f, v: e.getAttribute('data-w2f-v') })),
      wrap: { padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat).some(x => x > 0),
              border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(parseFloat).some(x => x > 0) && cs.borderTopStyle !== 'none',
              bg: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent',
              bgImage: cs.backgroundImage !== 'none', transform: cs.transform !== 'none' } });
  }
  out.iconCount = document.querySelectorAll('[data-w2f-icon]').length;
  for (const s of document.querySelectorAll('svg')) {
    if (s.parentElement && s.parentElement.closest('svg')) continue;
    out.svgCount++;
    if (!s.closest('[data-w2f-icon]') && s.getClientRects().length) out.unmarkedSvgs.push(where(s));
  }
  out.anim = document.getAnimations().filter(a => a.playState === 'running').length;
  out.lazy = document.querySelectorAll('img[loading="lazy"]').length;
  out.broken = [...document.images].filter(i => i.complete && i.naturalWidth === 0 && i.getClientRects().length).map(i => i.currentSrc || i.src).slice(0, 5);
  return out;
}
""".replace('%KEYS%', json.dumps(STYLE_KEYS))

TOKENS_JS = r"""(vars) => { const cs = getComputedStyle(document.documentElement); const o = {}; for (const v of vars) o[v] = cs.getPropertyValue(v).trim(); return o; }"""


def capture_url(base, path):
    u = urlsplit(base.rstrip('/') + path)
    q = parse_qsl(u.query, keep_blank_values=True)
    q.append(('w2f', 'capture'))
    return urlunsplit((u.scheme, u.netloc, u.path, urlencode(q), u.fragment))


def apply_theme(page, cfg, dark):
    method = cfg.get('method')
    if method == 'media':
        page.emulate_media(color_scheme='dark' if dark else 'light')
    elif method == 'class':
        page.evaluate("([s, v, on]) => document.querySelectorAll(s).forEach(e => e.classList.toggle(v, on))",
                      [cfg['selector'], cfg['value'], dark])
    elif method == 'attribute':
        page.evaluate("([s, n, v, on]) => document.querySelectorAll(s).forEach(e => on ? e.setAttribute(n, v) : e.removeAttribute(n))",
                      [cfg['selector'], cfg['name'], cfg['value'], dark])
    page.wait_for_timeout(150)


def check_dom(dom, m, rep, area):
    byname = {c['name']: c for c in m.get('components') or []}
    slots_by_owner = {}
    for s in dom['slots']:
        if s['owner'] < 0:
            rep.error(area, '插槽 %s 不在任何组件里' % s['name'], s['where'])
            continue
        slots_by_owner.setdefault(s['owner'], []).append(s)
    for c in dom['comps']:
        spec = byname.get(c['name'])
        if not spec:
            rep.error(area, '清单里没有这个组件：' + c['name'], c['where'])
            continue
        if spec.get('deprecated'):
            rep.warn(area, '用到了已废弃的组件：' + c['name'], c['where'])
        ax = axes_of(spec)
        if ax:
            if not c['v']:
                rep.error(area, '%s 缺少 data-w2f-v' % c['name'], c['where'])
            else:
                pairs = parse_v(c['v'])
                keys = [k for k, _ in pairs]
                if set(keys) != set(ax):
                    rep.error(area, '%s 的 data-w2f-v 维度不对：%s（应为 %s）' % (c['name'], c['v'], ','.join(ax)), c['where'])
                elif keys != list(ax):
                    rep.warn(area, '%s 的 data-w2f-v 没有按清单顺序：%s' % (c['name'], c['v']), c['where'])
                for k, val in pairs:
                    if k in ax and val not in ax[k]:
                        rep.error(area, '%s 的 %s=%s 没有在清单里声明' % (c['name'], k, val), c['where'])
        elif c['v']:
            rep.warn(area, '%s 没有变体维度，不需要 data-w2f-v' % c['name'], c['where'])
        declared = spec.get('slots') or {}
        found = {}
        for s in slots_by_owner.get(c['i'], []):
            found.setdefault(s['name'], []).append(s)
            d = declared.get(s['name'])
            if not d:
                rep.error(area, '%s 里有清单没声明的插槽：%s' % (c['name'], s['name']), s['where'])
                continue
            t = d.get('type')
            if t == 'text' and s['childElements'] and not s['formControl']:
                rep.error(area, '文字插槽 %s.%s 里不能嵌套元素' % (c['name'], s['name']), s['where'])
            if t == 'icon' and not s['icon']:
                rep.error(area, '图标插槽 %s.%s 缺少 data-w2f-icon' % (c['name'], s['name']), s['where'])
            if t == 'image' and not s['image']:
                rep.error(area, '图片插槽 %s.%s 必须是 <img> 或带背景图' % (c['name'], s['name']), s['where'])
            if t == 'instance' and s['inst'] != d.get('component'):
                rep.error(area, '插槽 %s.%s 应该直接是 %s 组件' % (c['name'], s['name'], d.get('component')), s['where'])
        for sn, d in declared.items():
            n = len(found.get(sn, []))
            if n == 0 and not d.get('optional') and spec.get('kind') == 'component':
                rep.error(area, '%s 缺少必需的插槽 %s' % (c['name'], sn), c['where'])
            if n > 1:
                rep.error(area, '%s 里插槽 %s 出现了 %d 次' % (c['name'], sn, n), c['where'])
    if dom['unmarkedSvgs']:
        rep.warn(area, '%d 个 svg 没有 data-w2f-icon（插画可以忽略）' % len(dom['unmarkedSvgs']), '；'.join(dom['unmarkedSvgs'][:3]))
    if dom['anim']:
        rep.warn(area, '采集模式下仍有 %d 个动画在播放' % dom['anim'])
    if dom['lazy']:
        rep.warn(area, '采集模式下仍有 %d 张懒加载图片' % dom['lazy'])
    for b in dom['broken']:
        rep.error(area, '图片加载失败', b)
    moving = [c for c in dom['comps'] if any(float(x.strip()[:-1] or 0) > 0 for x in c['transition'].split(',') if x.strip().endswith('s'))]
    if moving:
        rep.warn(area, '采集模式下仍有 %d 个组件带过渡动画' % len(moving), moving[0]['where'])


def norm_v(spec, v):
    """variant string with pseudo states folded to default (what the element itself reports)."""
    pairs = dict(parse_v(v))
    if pairs.get('state') in (spec.get('pseudo') or []):
        pairs['state'] = 'default'
    return vstr(pairs, list(axes_of(spec)))


def check_site(url, m, rep):
    from playwright.sync_api import sync_playwright
    byname = {c['name']: c for c in m.get('components') or []}
    vps = m.get('viewports') or {}
    dark_cfg = (m.get('themes') or {}).get('dark') or {}
    tvars = token_vars(m)
    lib_path = (m.get('library') or {}).get('path', '/w2f/library')
    expected = {}
    for c in m.get('components') or []:
        for s in specimens_of(c):
            expected[spec_key(c, s)] = c
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for vp_name, vp in vps.items():
            ctx = browser.new_context(viewport={'width': vp['width'], 'height': vp['height']},
                                      is_mobile=bool(vp.get('mobile')), has_touch=bool(vp.get('mobile')))
            ctx.add_init_script('window.__W2F_CAPTURE__ = true;')
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)

            def open_(path):
                errors.clear()
                if dark_cfg.get('method') == 'media':
                    page.emulate_media(color_scheme='light')
                resp = page.goto(capture_url(url, path), wait_until='networkidle')
                page.wait_for_timeout(300)
                return resp

            # ---- library
            area = '展示页 · %s' % vp_name
            resp = open_(lib_path)
            if not resp or resp.status >= 400:
                rep.error(area, '打不开组件库展示页（HTTP %s）' % (resp.status if resp else '?'), lib_path)
                ctx.close()
                continue
            dom = page.evaluate(DOM_JS)
            check_dom(dom, m, rep, area)
            for e in errors:
                rep.warn(area, '页面报错：' + e[:160])
            got = {}
            for s in dom['specimens']:
                got.setdefault(s['key'], []).append(s)
            for key in expected:
                if key not in got:
                    rep.error(area, '展示页缺少样本：' + key)
            lib_styles = {}
            for key, lst in got.items():
                if len(lst) > 1:
                    rep.error(area, '样本重复：' + key, lst[0]['where'])
                s = lst[0]
                spec = expected.get(key)
                if not spec:
                    rep.error(area, '清单里没有这个样本：' + key, s['where'])
                    continue
                if len(s['roots']) != 1:
                    rep.error(area, '样本包裹层里应该正好有 1 个组件，实际 %d 个' % len(s['roots']), s['where'])
                    continue
                r = s['roots'][0]
                if r['name'] != spec['name']:
                    rep.error(area, '样本 %s 里的组件是 %s' % (key, r['name']), s['where'])
                    continue
                want = norm_v(spec, key.partition('/')[2])
                if axes_of(spec) and norm_v(spec, r['v']) != want:
                    rep.error(area, '样本 %s 里组件的 data-w2f-v 是 %s，应为 %s' % (key, r['v'], want), s['where'])
                bad = [k for k, on in s['wrap'].items() if on]
                if bad:
                    rep.error(area, '样本包裹层不能带样式：' + ','.join(bad), s['where'])
                state = dict(parse_v(key.partition('/')[2])).get('state')
                if state not in (spec.get('pseudo') or []):
                    lib_styles[(spec['name'], norm_v(spec, r['v']))] = dom['comps'][r['i']]
            rep.info(area, '样本 %d 个，组件实例 %d 个，图标 %d 个' % (len(dom['specimens']), len(dom['comps']), dom['iconCount']))
            # ---- tokens light / dark
            names = [v for _, v, _ in tvars]
            light = page.evaluate(TOKENS_JS, names)
            apply_theme(page, dark_cfg, True)
            dark = page.evaluate(TOKENS_JS, names)
            apply_theme(page, dark_cfg, False)
            undefined = [tn for tn, v, _ in tvars if not light.get(v)]
            for tn in undefined:
                rep.error(area, '设计变量在页面上没有定义：%s' % tn)
            colors = [(tn, v) for tn, v, g in tvars if g in ('color', 'shadow')]
            changed = [tn for tn, v in colors if light.get(v) != dark.get(v)]
            if colors and not changed:
                rep.error(area, '切换到深色后，颜色变量都没有变化，深色切换可能无效')
            same = [tn for tn, v in colors if light.get(v) == dark.get(v)]
            if same:
                rep.info(area, '深色下不变的颜色变量：' + '、'.join(same))
            # ---- pages
            for pg in m.get('pages') or []:
                if vp_name not in pg.get('viewports', []):
                    continue
                parea = '页面「%s」· %s' % (pg['name'], vp_name)
                resp = open_(pg['path'])
                if not resp or resp.status >= 400:
                    rep.error(parea, '打不开页面（HTTP %s）' % (resp.status if resp else '?'), pg['path'])
                    continue
                dom = page.evaluate(DOM_JS)
                check_dom(dom, m, rep, parea)
                for e in errors:
                    rep.warn(parea, '页面报错：' + e[:160])
                n_dev = n_missing = 0
                for c in dom['comps']:
                    spec = byname.get(c['name'])
                    if not spec or spec.get('kind') != 'component' or c['inLibrary'] or not c['visible']:
                        continue
                    key = (c['name'], norm_v(spec, c['v']))
                    ref = lib_styles.get(key)
                    if ref is None:
                        n_missing += 1
                        rep.warn(parea, '页面用到的变体没有样本：%s/%s' % key, c['where'])
                        continue
                    rs, ps = ref['style'], c['style']
                    keys = [k for k in STYLE_KEYS
                            if not (k == 'color' and not (c['hasText'] or ref['hasText']))
                            and not (k == 'borderTopColor' and rs['borderTopWidth'] == ps['borderTopWidth'] == '0px')]
                    diff = ['%s: %s → %s' % (k, rs[k], ps[k]) for k in keys if rs[k] != ps[k]]
                    if diff:
                        n_dev += 1
                        rep.warn(parea, '%s 的样式和组件库样本不一致（%s）' % (c['name'], '；'.join(diff[:3])), c['where'])
                    extra = [x for x in c['cls'] if x not in ref['cls'] and FORBIDDEN_CLASS.match(x)]
                    if extra:
                        rep.warn(parea, '%s 外层用了改外观的 className：%s（只允许布局类）' % (c['name'], ' '.join(extra)), c['where'])
                themes = pg.get('themes') or ['light', 'dark']
                if 'dark' in themes:
                    apply_theme(page, dark_cfg, True)
                    page.wait_for_timeout(100)
                    for e in errors:
                        rep.warn(parea, '深色下页面报错：' + e[:160])
                rep.info(parea, '组件实例 %d 个，样式偏离 %d 个，缺少样本 %d 个' % (
                    sum(1 for c in dom['comps'] if c['visible']), n_dev, n_missing))
            ctx.close()
        browser.close()


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description='W2F 约定检查')
    ap.add_argument('target', help='vibe coding 项目目录，或 manifest.json 路径')
    ap.add_argument('--url', help='运行中的网站地址，比如 http://localhost:5173')
    ap.add_argument('--json', help='把完整结果写入 JSON 文件')
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    if os.path.isdir(a.target):
        project, manifest_path = a.target, os.path.join(a.target, 'w2f', 'manifest.json')
    else:
        manifest_path = a.target
        d = os.path.dirname(os.path.abspath(manifest_path))
        project = os.path.dirname(d) if os.path.basename(d) == 'w2f' else None
    rep = Report()
    try:
        m = json.load(open(manifest_path, encoding='utf-8'))
    except FileNotFoundError:
        print('找不到清单：' + manifest_path)
        return 1
    except json.JSONDecodeError as e:
        print('清单不是合法的 JSON：%s' % e)
        return 1
    check_schema(m, rep)
    if rep.count('error') == 0:
        check_semantics(m, rep)
    if project:
        check_source(project, m, rep)
    if a.url:
        if rep.count('error'):
            rep.warn('网页', '清单有错误，先修正清单再检查网页')
        else:
            check_site(a.url, m, rep)
    icon = {'error': '✗', 'warn': '!', 'info': '·'}
    for level in ('error', 'warn', 'info'):
        groups = {}
        for it in rep.items:
            if it['level'] == level:
                groups.setdefault((it['area'], it['msg']), []).append(it['where'])
        for (area, msg), wheres in groups.items():
            more = '（共 %d 处）' % len(wheres) if len(wheres) > 1 else ''
            print('%s [%s] %s%s%s' % (icon[level], area, msg, more, ('  @ ' + wheres[0]) if wheres[0] else ''))
    print('\n错误 %d，警告 %d' % (rep.count('error'), rep.count('warn')))
    if a.json:
        json.dump({'manifest': manifest_path, 'errors': rep.count('error'), 'warnings': rep.count('warn'), 'items': rep.items},
                  open(a.json, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return 1 if rep.count('error') else 0


if __name__ == '__main__':
    sys.exit(main())
