"""Turn extracted data.json + images into Figma plugin data (prune, flatten, auto layout, z-order).
usage: python3 build.py <extract_out_dir> <plugin_dir> <frame_name> <target_node_id>
As a module: reset(data); out_tree = transform(data['tree']) (used by w2f_build.py).
"""
import json, os, sys, base64, copy, re, hashlib

HERE = os.path.dirname(os.path.abspath(__file__))


def plugin_slug(name, width):
    """ASCII-safe plugin id derived from the page name: w2f-web-import-<slug>-<width>."""
    s = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
    if not s:
        s = hashlib.md5(name.encode('utf-8')).hexdigest()[:8]
    return 'w2f-web-import-%s-%d' % (s, width)


TOL = 0.75
images = {}
PAGE_W = PAGE_H = 0
stats = {'al': 0, 'al_fail': 0, 'flatten': 0, 'pruned': 0}
KEEP_IDS = False  # w2f_build sets this to keep extractor node ids ('i') in the output


def reset(data, keep_ids=False, keep_fonts=False):
    """Prepare module state for one data.json (images, page size, counters, font table).
    keep_fonts: several captures go into one file (one per viewport), so they share one font table."""
    global images, PAGE_W, PAGE_H, KEEP_IDS
    images = data.get('images', {})
    PAGE_W, PAGE_H = data['page']['w'], data['page']['h']
    KEEP_IDS = keep_ids
    stats.update({'al': 0, 'al_fail': 0, 'flatten': 0, 'pruned': 0})
    if not keep_fonts:
        fonts.clear()
        font_idx.clear()


def kids(n):
    return n.get('children') or []


def box(n):
    """layout box used by the parent: for text the line box."""
    if n['kind'] == 'text':
        return n['x'], n['y'], n['w'], n['h']
    return n['x'], n['y'], n['w'], n['h']


def has_visuals(n):
    return bool(n.get('fills') or n.get('stroke') or n.get('effects') or n.get('bgImage') or n.get('tileImage'))


# ---------- 0. svg normalisation ----------


def norm_svg(svg):
    """Bake preserveAspectRatio (meet/slice) into the viewBox so Figma's importer can stretch safely."""
    m = re.match(r'<svg\b([^>]*)>', svg)
    if not m:
        return svg
    head = m.group(1)
    def attr(name):
        a = re.search(r'\s' + name + r'="([^"]*)"', head)
        return a.group(1) if a else None
    try:
        W = float(attr('width')); H = float(attr('height'))
    except (TypeError, ValueError):
        return svg
    vb = attr('viewBox')
    if not vb:
        return svg
    try:
        vx, vy, vw, vh = [float(v) for v in re.split(r'[\s,]+', vb.strip())]
    except ValueError:
        return svg
    par = (attr('preserveAspectRatio') or 'xMidYMid meet').strip()
    if par.startswith('none') or vw <= 0 or vh <= 0 or W <= 0 or H <= 0:
        return svg
    if abs((W / H) / (vw / vh) - 1) < 0.004:
        return svg
    parts = par.split()
    align = parts[0]
    slice_ = len(parts) > 1 and parts[1] == 'slice'
    sc = max(W / vw, H / vh) if slice_ else min(W / vw, H / vh)
    nvw, nvh = W / sc, H / sc
    fx = 0 if 'xMin' in align else (1 if 'xMax' in align else 0.5)
    fy = 0 if 'YMin' in align else (1 if 'YMax' in align else 0.5)
    nvx = vx - (nvw - vw) * fx
    nvy = vy - (nvh - vh) * fy
    new_head = re.sub(r'\sviewBox="[^"]*"', ' viewBox="%.4f %.4f %.4f %.4f"' % (nvx, nvy, nvw, nvh), head)
    new_head = re.sub(r'\spreserveAspectRatio="[^"]*"', '', new_head) + ' preserveAspectRatio="none"'
    return svg[:m.start(1)] + new_head + svg[m.end(1):]


def strip_attrs(svg):
    return re.sub(r'\s(?:aria-hidden|data-[\w-]+|focusable)="[^"]*"', '', svg)


# ---------- 1. images ----------
def apply_images(n):
    if n['kind'] == 'image':
        res = images.get(n.get('image'))
        if not res:
            return None
        if n.get('rot'):
            pass
        else:
            ox, oy = res.get('off', (0, 0))
            rr = res.get('rect') or {}
            if rr.get('full') and not (ox or oy) and (abs(rr['w'] - rr['full']['w']) > 0.5 or abs(rr['h'] - rr['full']['h']) > 0.5):
                # capture was cut at the page edge: map the image onto the visible part only
                n['x'], n['y'], n['w'], n['h'] = round(rr['x'], 2), round(rr['y'], 2), round(rr['w'], 2), round(rr['h'], 2)
            if ox or oy or res.get('file', '').endswith('.png') and n.get('image') and False:
                pass
            if ox or oy:
                n['x'] = round(res['rect']['x'] + ox / 2, 2)
                n['y'] = round(res['rect']['y'] + oy / 2, 2)
                n['w'] = round(res['pw'] / 2, 2)
                n['h'] = round(res['ph'] / 2, 2)
    if n.get('tileImage'):
        res = images.get(n['tileImage'])
        if res:
            n['fills'] = (n.get('fills') or []) + [{'type': 'IMAGE', 'ref': n['tileImage'], 'tile': round(res['rect']['w'] / res['pw'], 4)}]
        n.pop('tileImage', None)
    if n.get('bgImage'):
        res = images.get(n['bgImage'])
        if res:
            n['fills'] = [{'type': 'IMAGE', 'ref': n['bgImage']}]
        n.pop('bgImage', None)
    if n['kind'] == 'svg' and not n.get('svg'):
        return None
    if n['kind'] == 'svg':
        n['svg'] = strip_attrs(norm_svg(n['svg']))
    if n['kind'] == 'pattern':
        for m in n.get('motifs') or []:
            if m.get('svg'):
                m['svg'] = strip_attrs(norm_svg(m['svg']))
    out = []
    for c in kids(n):
        r = apply_images(c)
        if r is not None:
            out.append(r)
    n['children'] = out
    return n


# ---------- 2. prune ----------
def outside(n):
    x, y, w, h = n['x'], n['y'], n['w'], n['h']
    return x + w <= 0.5 or y + h <= 0.5 or x >= PAGE_W - 0.5 or y >= PAGE_H - 0.5


def prune(n, root=False):
    out = []
    for c in kids(n):
        r = prune(c)
        if r is not None:
            out.append(r)
    n['children'] = out
    if root:
        return n
    if n.get('w2f') or n.get('w2fSpec'):
        return n
    k = n['kind']
    if k == 'frame':
        if outside(n) and not out:
            stats['pruned'] += 1
            return None
        if not out and not has_visuals(n):
            stats['pruned'] += 1
            return None
        if (n['w'] < 0.05 or n['h'] < 0.05) and n.get('clip'):
            stats['pruned'] += 1
            return None
    elif k in ('text', 'svg', 'image'):
        if outside(n):
            stats['pruned'] += 1
            return None
        if k != 'text' and (n['w'] < 0.3 or n['h'] < 0.3):
            return None
    return n


# ---------- 3. flatten ----------
def same_box(a, b, tol=1.0):
    ax, ay, aw, ah = box(a)
    bx, by, bw, bh = box(b)
    return abs(ax - bx) <= tol and abs(ay - by) <= tol and abs(aw - bw) <= tol and abs(ah - bh) <= tol


def flatten(n, parent_flex=False):
    is_flex = 'flex' in (n.get('css') or {}).get('display', '')
    n['children'] = [flatten(c, is_flex) for c in kids(n)]
    k = n['kind']
    if k != 'frame' or n.get('id') == 0:
        return n
    if n.get('w2f') or n.get('w2fSpec'):
        return n
    ch = n['children']
    if len(ch) != 1 or has_visuals(n) or n.get('rot') or n.get('pseudo'):
        return n
    c = ch[0]
    if c.get('rot'):
        return n
    pos = (n.get('css') or {}).get('position', 'static')
    cpos = (c.get('css') or {}).get('position', 'static')
    if n.get('clip'):
        cx, cy, cw, chh = box(c)
        if cx < n['x'] - 0.5 or cy < n['y'] - 0.5 or cx + cw > n['x'] + n['w'] + 0.5 or cy + chh > n['y'] + n['h'] + 0.5:
            return n
    if not same_box(n, c):
        # keep wrappers that define a flow box different from their content
        if parent_flex or cpos in ('absolute', 'fixed'):
            return n
        if c['kind'] == 'text':
            return n
        return n
    op = n.get('opacity', 1) * c.get('opacity', 1)
    if op < 1:
        c['opacity'] = round(op, 4)
    # adopt the wrapper's css position (flow vs absolute) for parent layout purposes
    cc = dict(c.get('css') or {})
    ncss = n.get('css') or {}
    # in-flow either way: a relative/sticky child keeps its position and z-index (it decides the paint order)
    keep_pos = ncss.get('position', 'static') in ('static', 'relative') and cc.get('position') in ('relative', 'sticky')
    for key in ('position', 'zIndex', 'flexGrow', 'margin', 'alignSelf'):
        if key in ncss and not (keep_pos and key in ('position', 'zIndex')):
            cc[key] = ncss[key]
    if c['kind'] == 'frame' and n.get('css'):
        # keep the inner element's own layout props
        pass
    c['css'] = cc
    if c['kind'] != 'text' and (not c.get('name') or c['name'] in ('span', 'div', 'svg', 'icon')) and n.get('name'):
        c['name'] = n['name'] if c['kind'] == 'frame' else c['name']
    if c['kind'] == 'svg' and n.get('icon') and not str(c.get('name', '')).startswith('icon/'):
        c['name'] = 'icon/' + n['icon']
    for key in ('w2fSlot', 'w2fIcon'):
        if n.get(key) and not c.get(key):
            c[key] = n[key]
    stats['flatten'] += 1
    return c


# ---------- 4. stacking order ----------
def positioned_inside(n, depth=0):
    """a positioned descendant (z-index auto) reached through plain, non-stacking boxes: in CSS it paints in the
    parent's positioned layer, above earlier positioned siblings of this box"""
    for c in kids(n):
        css = c.get('css') or {}
        if css.get('position', 'static') in ('absolute', 'fixed', 'relative', 'sticky'):
            if str(css.get('zIndex', 'auto')) in ('auto', '0'):
                return True
            continue
        if css.get('stacking') or depth >= 6:
            continue
        if positioned_inside(c, depth + 1):
            return True
    return False


def zkey(c, idx, parent_flex):
    css = c.get('css') or {}
    pos = css.get('position', 'static')
    z = css.get('zIndex', 'auto')
    try:
        zi = int(z)
    except (TypeError, ValueError):
        zi = None
    positioned = pos in ('absolute', 'fixed', 'relative', 'sticky')
    if not positioned and not css.get('stacking') and c['kind'] == 'frame' and not has_visuals(c) and positioned_inside(c):
        return (2, 0, idx)  # e.g. a plain <li> around a relative link that must stay above an absolute highlight
    if positioned or css.get('stacking') or (zi is not None and parent_flex):
        if zi is not None and zi < 0:
            return (0, zi, idx)
        if zi is not None and zi > 0:
            return (3, zi, idx)
        return (2, 0, idx)
    return (1, 0, idx)


def is_abs(c):
    return (c.get('css') or {}).get('position') in ('absolute', 'fixed') or c['kind'] == 'pattern'


# ---------- 5. auto layout ----------
def near(a, b, t=TOL):
    return abs(a - b) <= t


def infer_layout(n):
    css = n.get('css') or {}
    if n.get('id') == 0 or n['kind'] != 'frame':
        return None
    flow = [c for c in kids(n) if not is_abs(c)]
    if not flow:
        return None
    disp = css.get('display', 'block')
    if 'flex' in disp:
        fd = css.get('flexDirection', 'row')
        if fd.endswith('reverse'):
            return None
        if css.get('flexWrap', 'nowrap') != 'nowrap':
            # accept a wrapping row only when everything sits on a single line
            fl = [c for c in kids(n) if not is_abs(c)]
            if fd != 'row' or not fl:
                return None
            top = max(box(c)[1] for c in fl); bot = min(box(c)[1] + box(c)[3] for c in fl)
            if top >= bot:
                return None
        D = 'H' if fd == 'row' else 'V'
        jc = css.get('justifyContent', 'normal')
        ai = css.get('alignItems', 'normal')
        gap_css = css.get('columnGap', 0) if D == 'H' else css.get('rowGap', 0)
    elif len(flow) == 1 and disp in ('block', 'inline-block', 'flow-root', 'list-item', 'inline', 'table-cell') and flow[0]['kind'] in ('text', 'svg', 'image', 'frame'):
        D = 'H'
        ta = css.get('textAlign', 'start')
        jc = 'center' if ta in ('center', '-webkit-center') else ('flex-end' if ta in ('right', 'end') else 'flex-start')
        ai = 'flex-start'
        gap_css = 0
        if flow[0]['kind'] == 'text' and not flow[0].get('single'):
            return None
        if flow[0]['kind'] == 'frame' and (flow[0].get('css') or {}).get('display', '') in ('block', 'flex', 'grid', 'list-item', 'table'):
            # block child fills width; only accept when it really does
            pass
    else:
        return None
    for c in flow:
        # margins are already reflected in the measured geometry (uniform gaps are checked below)
        if c.get('rot'):
            return None
    pad = css.get('pad', [0, 0, 0, 0])
    bd = css.get('border', [0, 0, 0, 0])
    P = [pad[i] + bd[i] for i in range(4)]  # t r b l
    X0, Y0, Wn, Hn = n['x'], n['y'], n['w'], n['h']
    if D == 'H':
        ms, me, cs_, ce = P[3], P[1], P[0], P[2]
        main_len, cross_len = Wn, Hn
        def mstart(c): return box(c)[0] - X0
        def msize(c): return box(c)[2]
        def cstart(c): return box(c)[1] - Y0
        def csize(c): return box(c)[3]
    else:
        ms, me, cs_, ce = P[0], P[2], P[3], P[1]
        main_len, cross_len = Hn, Wn
        def mstart(c): return box(c)[1] - Y0
        def msize(c): return box(c)[3]
        def cstart(c): return box(c)[0] - X0
        def csize(c): return box(c)[2]
    # monotonic + uniform gap
    for a, b in zip(flow, flow[1:]):
        if mstart(b) < mstart(a) + msize(a) - TOL:
            return None
    gaps = [mstart(b) - (mstart(a) + msize(a)) for a, b in zip(flow, flow[1:])]
    if gaps:
        g = sum(gaps) / len(gaps)
        if any(abs(x - g) > TOL for x in gaps):
            return None
        gap = round(g, 2)
    else:
        gap = gap_css
    total = sum(msize(c) for c in flow) + gap * (len(flow) - 1)
    first, last = mstart(flow[0]), mstart(flow[-1]) + msize(flow[-1])
    inner_s, inner_e = ms, main_len - me
    jmap = {'center': 'CENTER', 'flex-end': 'MAX', 'end': 'MAX', 'right': 'MAX', 'space-between': 'SPACE_BETWEEN',
            'flex-start': 'MIN', 'start': 'MIN', 'left': 'MIN', 'normal': 'MIN'}
    cands = [jmap.get(jc, 'MIN'), 'MIN', 'CENTER', 'MAX', 'SPACE_BETWEEN']
    hug_main = css.get('hugW') if D == 'H' else css.get('hugH')
    hug_cross = css.get('hugH') if D == 'H' else css.get('hugW')
    primary = None
    pad_s, pad_e = ms, me
    for cand in cands:
        if cand == 'MIN' and near(first, inner_s):
            primary = cand; break
        if cand == 'MAX' and near(last, inner_e):
            primary = cand; break
        if cand == 'CENTER' and near((first + last) / 2, (inner_s + inner_e) / 2):
            primary = cand; break
        if cand == 'SPACE_BETWEEN' and len(flow) >= 2 and near(first, inner_s) and near(last, inner_e):
            primary = cand; break
    if primary is None:
        if hug_main or len(flow) == 1:
            primary = 'MIN'
            pad_s, pad_e = round(first, 2), round(main_len - last, 2)
            if pad_s < -TOL or pad_e < -TOL:
                return None
        else:
            return None
    # cross axis
    amap = {'center': 'CENTER', 'flex-end': 'MAX', 'end': 'MAX', 'flex-start': 'MIN', 'start': 'MIN', 'baseline': 'MIN', 'normal': 'STRETCH', 'stretch': 'STRETCH'}
    declared = amap.get(ai, 'MIN')
    inner_cs, inner_ce = cs_, cross_len - ce
    inner_cross = inner_ce - inner_cs
    stretch = set()

    def fits(al, cs0, ce0):
        st = set()
        ic = (cross_len - ce0) - cs0
        for c in flow:
            s, z = cstart(c), csize(c)
            if al == 'STRETCH':
                # multi-line text spanning the column fills it too (re-wraps when an instance is resized)
                if near(s, cs0) and near(z, ic) and (c['kind'] in ('frame', 'image', 'svg') or (c['kind'] == 'text' and not c.get('single'))):
                    st.add(id(c)); continue
                if near(s, cs0):
                    continue
                return None
            if al == 'MIN' and near(s, cs0):
                continue
            if al == 'MAX' and near(s + z, cross_len - ce0):
                continue
            if al == 'CENTER' and near(s + z / 2, cs0 + ic / 2):
                continue
            return None
        return st
    counter = None
    pad_cs, pad_ce = cs_, ce
    for al in [declared, 'MIN', 'CENTER', 'MAX']:
        r = fits(al, cs_, ce)
        if r is not None:
            counter = al; stretch = r; break
    if counter is None:
        # infer cross padding when all children share an edge/center
        starts = [cstart(c) for c in flow]; ends = [cstart(c) + csize(c) for c in flow]
        centers = [cstart(c) + csize(c) / 2 for c in flow]
        if all(near(s, starts[0]) for s in starts) and (hug_cross or len(flow) == 1):
            counter = 'MIN'; pad_cs = round(starts[0], 2); pad_ce = round(cross_len - max(ends), 2)
        elif all(near(c, centers[0]) for c in centers):
            counter = 'CENTER'
            half = cross_len / 2
            off = centers[0] - half
            if off >= 0:
                pad_cs, pad_ce = round(2 * off, 2), 0
            else:
                pad_cs, pad_ce = 0, round(-2 * off, 2)
        else:
            return None
    if counter == 'STRETCH':
        counter = 'MIN'
    # sizing
    main_needed = pad_s + total + pad_e
    sizing_main = 'AUTO' if (hug_main and primary != 'SPACE_BETWEEN' and near(main_needed, main_len)) else 'FIXED'
    cross_max = max(csize(c) for c in flow)
    sizing_cross = 'AUTO' if (hug_cross and near(pad_cs + cross_max + pad_ce, cross_len)) else 'FIXED'
    if D == 'H':
        padding = {'t': pad_cs, 'r': pad_e, 'b': pad_ce, 'l': pad_s}
    else:
        padding = {'t': pad_s, 'r': pad_ce, 'b': pad_e, 'l': pad_cs}
    # a child that sticks out of the box (e.g. a block image inside an inline link) needs a negative padding,
    # which auto layout does not have: keep absolute positions instead of pulling the child inside
    if any(v < -TOL for v in padding.values()):
        return None
    for k in padding:
        padding[k] = round(max(0, padding[k]), 2)
    lay = {'mode': 'HORIZONTAL' if D == 'H' else 'VERTICAL', 'gap': gap, 'pad': padding,
           'primary': primary, 'counter': counter, 'sizeMain': sizing_main, 'sizeCross': sizing_cross}
    # child sizing
    for c in flow:
        sh, sv = 'FIXED', 'FIXED'
        cl = c.get('layout')
        if c['kind'] == 'text':
            # a one-line truncating text that is exactly as wide as its content hugs it (a longer
            # text set through a component property then grows instead of wrapping in a fixed box)
            hugging = c.get('maxLines') == 1 and abs(c['w'] - (c.get('rect') or {}).get('w', -99)) < 1.0
            if c.get('single') or hugging:
                sh, sv = 'HUG', 'HUG'
            else:
                sh, sv = 'FIXED', 'HUG'
        elif cl:
            ch_main_hug = cl['sizeMain'] == 'AUTO'
            ch_cross_hug = cl['sizeCross'] == 'AUTO'
            if cl['mode'] == 'HORIZONTAL':
                sh = 'HUG' if ch_main_hug else 'FIXED'; sv = 'HUG' if ch_cross_hug else 'FIXED'
            else:
                sv = 'HUG' if ch_main_hug else 'FIXED'; sh = 'HUG' if ch_cross_hug else 'FIXED'
        if id(c) in stretch:
            if D == 'H':
                sv = 'FILL'
            else:
                sh = 'FILL'
        grow = (c.get('css') or {}).get('flexGrow', 0)
        # a growing item that left free space was capped (max-width etc.): keep its measured size
        capped = (main_len - pad_s - pad_e - total) > 1.0
        if grow and not capped and sizing_main == 'FIXED' and 'flex' in disp:
            if D == 'H':
                sh = 'FILL'
            else:
                sv = 'FILL'
        c['sizing'] = {'h': sh, 'v': sv}
    # a hugging axis cannot contain children that fill it (Figma rejects the circular sizing)
    fill_h = any((c.get('sizing') or {}).get('h') == 'FILL' for c in flow)
    fill_v = any((c.get('sizing') or {}).get('v') == 'FILL' for c in flow)
    # with a child filling the main axis Figma drops the space-between spacing to 0: use the measured gap instead
    if lay['primary'] == 'SPACE_BETWEEN' and (fill_h if D == 'H' else fill_v):
        lay['primary'] = 'MIN'
    if (fill_h if D == 'H' else fill_v):
        lay['sizeMain'] = 'FIXED'
    if (fill_v if D == 'H' else fill_h):
        lay['sizeCross'] = 'FIXED'
    return lay


def layout_pass(n):
    for c in kids(n):
        layout_pass(c)
    if n['kind'] == 'frame':
        lay = infer_layout(n)
        if lay:
            n['layout'] = lay
            stats['al'] += 1
        elif 'flex' in (n.get('css') or {}).get('display', ''):
            stats['al_fail'] += 1


def overlap(a, b):
    ax, ay, aw, ah = vis_box(a); bx, by, bw, bh = vis_box(b)
    return ax < bx + bw - 0.5 and bx < ax + aw - 0.5 and ay < by + bh - 0.5 and by < ay + ah - 0.5


def vis_box(n):
    if n['kind'] == 'text':
        return n['rect']['x'], n['rect']['y'], n['rect']['w'], n['rect']['h']
    if n.get('rot'):
        r = n['rot']; w, h = n['w'], n['h']
        hw = (abs(r['a']) * w + abs(r['c']) * h) / 2; hh = (abs(r['b']) * w + abs(r['d']) * h) / 2
        return r['cx'] - hw, r['cy'] - hh, 2 * hw, 2 * hh
    return n['x'], n['y'], n['w'], n['h']


def topo(items, must):
    """items: list in DOM order; must(i, j) -> True if i must be before j. Kahn with DOM-order priority."""
    import heapq
    N = len(items)
    succ = [[] for _ in range(N)]; indeg = [0] * N
    for i in range(N):
        for j in range(N):
            if i != j and must(i, j):
                succ[i].append(j); indeg[j] += 1
    heap = [i for i in range(N) if indeg[i] == 0]
    heapq.heapify(heap)
    out = []
    while heap:
        i = heapq.heappop(heap); out.append(i)
        for j in succ[i]:
            indeg[j] -= 1
            if indeg[j] == 0:
                heapq.heappush(heap, j)
    return out if len(out) == N else None


def order_pass(n):
    ch = kids(n)
    flex = 'flex' in (n.get('css') or {}).get('display', '') or 'grid' in (n.get('css') or {}).get('display', '')
    keys = [zkey(c, i, flex) for i, c in enumerate(ch)]
    al = bool(n.get('layout'))
    def must(i, j):
        if al and not is_abs(ch[i]) and not is_abs(ch[j]):
            return i < j
        if keys[i] < keys[j] and overlap(ch[i], ch[j]):
            return True
        return False
    order = topo(ch, must) if len(ch) <= 400 else None
    if order is None:
        keyed = sorted(zip(keys, range(len(ch))))
        order = [i for _, i in keyed]
        if al:
            flow_dom = [i for i in range(len(ch)) if not is_abs(ch[i])]
            if [i for i in order if not is_abs(ch[i])] != flow_dom:
                fk = min(keys[i] for i in flow_dom)
                order = [i for i in order if is_abs(ch[i]) and keys[i] < fk] + flow_dom + [i for i in order if is_abs(ch[i]) and keys[i] >= fk]
    n['children'] = [ch[i] for i in order]
    for c in n['children']:
        order_pass(c)


# ---------- 6. emit ----------
def rgb(c):
    return {'r': c['r'], 'g': c['g'], 'b': c['b']}


def paint(f):
    if f['type'] == 'SOLID':
        return {'type': 'SOLID', 'color': rgb(f['color']), 'opacity': f['color']['a']}
    if f['type'] == 'GRADIENT_LINEAR':
        return {'type': 'GRADIENT_LINEAR', 'gradientTransform': f['transform'],
                'gradientStops': [{'position': s['position'], 'color': s['color']} for s in f['stops']]}
    if f['type'] == 'IMAGE':
        if f.get('tile'):
            return {'type': 'IMAGE', 'ref': f['ref'], 'scaleMode': 'TILE', 'scalingFactor': f['tile']}
        return {'type': 'IMAGE', 'ref': f['ref'], 'scaleMode': 'FILL'}
    return None


def effect(e):
    t = e['type']
    if t in ('DROP_SHADOW', 'INNER_SHADOW'):
        out = {'type': t, 'color': e['color'], 'offset': {'x': e['x'], 'y': e['y']}, 'radius': e['blur'],
               'spread': e.get('spread', 0), 'visible': True, 'blendMode': 'NORMAL'}
        if t == 'DROP_SHADOW':
            out['showShadowBehindNode'] = False
        return out
    if t in ('BACKGROUND_BLUR', 'LAYER_BLUR'):
        return {'type': t, 'radius': round(e['blur'] * 2, 2), 'visible': True}
    return None


fonts = []
font_idx = {}


def font_ref(fams):
    key = '|'.join(fams)
    if key not in font_idx:
        font_idx[key] = len(fonts)
        fonts.append(fams)
    return font_idx[key]


def emit(n, parent_layout=False):
    k = n['kind']
    o = {'n': n.get('name') or '', 'x': n['x'], 'y': n['y'], 'w': max(0.01, n['w']), 'h': max(0.01, n['h'])}
    if KEEP_IDS:
        o['i'] = n['id']
    for src_key, dst_key in (('w2f', 'w2f'), ('w2fSlot', 'slot'), ('w2fIcon', 'icon'), ('w2fSpec', 'spec')):
        if n.get(src_key):
            o[dst_key] = n[src_key]
    if n.get('opacity') is not None and n['opacity'] < 1:
        o['o'] = n['opacity']
    if n.get('rot'):
        o['rt'] = n['rot']
    if parent_layout:
        if is_abs(n):
            o['ab'] = 1
        elif n.get('sizing'):
            o['sz'] = n['sizing']
    if k == 'text':
        o.update({'t': 'T', 'tx': n['text'], 'ff': font_ref(n['font']['families']), 'fw': n['font']['weight'],
                  'it': 1 if n['font'].get('italic') else 0, 'fs': n['font']['size'], 'lh': n['lh'], 'ls': n.get('ls', 0),
                  'col': n['color'], 'al': n.get('align', 'L')})
        if n.get('single'):
            o['single'] = 1; o['anchor'] = n['anchor']
        if n.get('maxLines'):
            o['ml'] = n['maxLines']
        if n.get('deco'):
            o['deco'] = n['deco']
        if n.get('segs'):
            o['sg'] = [{'s': g['s'], 'e': g['e'], 'ff': font_ref(g['font']['families']), 'fw': g['font']['weight'], 'it': 1 if g['font'].get('italic') else 0,
                        'fs': g['font']['size'], 'col': g['color'], 'ls': g.get('ls', 0), 'deco': g.get('deco')} for g in n['segs']]
        ef = [effect(e) for e in n.get('effects') or []]
        if ef:
            o['e'] = [e for e in ef if e]
        if not o['n']:
            del o['n']
        return o
    if k == 'svg':
        o.update({'t': 'S', 'svg': n['svg']})
        return o
    if k == 'image':
        o.update({'t': 'I', 'img': n['image']})
        r = n.get('radius') or [0, 0, 0, 0]
        if any(r):
            o['r'] = r
        ef = [effect(e) for e in n.get('effects') or []]
        if any(ef):
            o['e'] = [e for e in ef if e]
        return o
    if k == 'pattern':
        o.update({'t': 'P', 'tile': n['tile'], 'px': n['phaseX'], 'py': n['phaseY'],
                  'motifs': [{'x': m['x'], 'y': m['y'], 'w': m['w'], 'h': m['h'], 'svg': m['svg'], 'n': m['item']} for m in n['motifs'] if m.get('svg')]})
        if n.get('opacity', 1) < 1:
            o['o'] = n['opacity']
        return o
    # frame
    o['t'] = 'F'
    fills = [paint(f) for f in n.get('fills') or []]
    fills = [f for f in fills if f]
    if fills:
        o['f'] = fills
    if n.get('stroke'):
        s = n['stroke']
        o['s'] = {'c': rgb(s['color']), 'o': s['color']['a'], 'w': s['weights'], 'd': s.get('dashed')}
    r = n.get('radius') or [0, 0, 0, 0]
    if any(r):
        o['r'] = r
    ef = [effect(e) for e in n.get('effects') or []]
    ef = [e for e in ef if e]
    if ef:
        o['e'] = ef
    if n.get('clip'):
        o['c'] = 1
    if n.get('layout'):
        o['l'] = n['layout']
    ch = [emit(c, bool(n.get('layout'))) for c in kids(n)]
    if ch:
        o['ch'] = ch
    return o


def count(o, acc):
    acc[o.get('t')] = acc.get(o.get('t'), 0) + 1
    for c in o.get('ch', []):
        count(c, acc)
    return acc


def name_icons(n, label=None):
    nm = n.get('name') or ''
    if ' · ' in nm:
        label = nm.split(' · ', 1)[1]
    if n['kind'] == 'svg' and (nm == 'svg' or nm.startswith('svg.')) and label:
        n['name'] = 'icon/' + label[:12]
    for c in kids(n):
        name_icons(c, label)


def transform(tree):
    """data.json tree -> plugin tree (images, prune, flatten, icon names, auto layout, z-order, emit)."""
    tree = apply_images(tree)
    tree = prune(tree, root=True)
    tree = flatten(tree)
    name_icons(tree)
    layout_pass(tree)
    order_pass(tree)
    return emit(tree)


def used_images(o, used=None):
    used = set() if used is None else used
    if o.get('t') == 'I':
        used.add(o['img'])
    for f in o.get('f', []) or []:
        if f.get('type') == 'IMAGE':
            used.add(f['ref'])
    for c in o.get('ch', []):
        used_images(c, used)
    return used


def image_payload(used, src):
    out = {}
    for iid in sorted(used):
        res = images[iid]
        out[iid] = base64.b64encode(open(os.path.join(src, 'images', res['file']), 'rb').read()).decode()
    return out


def main():
    SRC, DST = sys.argv[1], sys.argv[2]
    FRAME_NAME = sys.argv[3] if len(sys.argv) > 3 else '首页'
    TARGET = sys.argv[4] if len(sys.argv) > 4 else ''
    os.makedirs(DST, exist_ok=True)
    data = json.load(open(os.path.join(SRC, 'data.json'), encoding='utf-8'))
    reset(data)
    PAGE_W = data['page']['w']
    PLUGIN_ID = sys.argv[5] if len(sys.argv) > 5 else plugin_slug(FRAME_NAME, PAGE_W)
    out_tree = transform(data['tree'])
    out_tree['n'] = FRAME_NAME
    out_tree['c'] = 1
    img_payload = image_payload(used_images(out_tree), SRC)
    payload = {'version': 1, 'target': TARGET, 'frameName': FRAME_NAME, 'page': {'w': PAGE_W, 'h': data['page']['h'], 'url': data['page']['url']},
               'fonts': fonts, 'tree': out_tree, 'images': img_payload}
    json.dump(payload, open(os.path.join(DST, 'payload.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    runtime = open(os.path.join(HERE, 'plugin_runtime.js'), encoding='utf-8').read()
    code = ('const PAYLOAD = ' + json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + ';\n' + runtime
            + '\n(async () => { const r = await w2fBuild(PAYLOAD); figma.closePlugin(r.message); })();\n')
    open(os.path.join(DST, 'code.js'), 'w', encoding='utf-8').write(code)
    manifest = {
        'name': '网页导入 · ' + FRAME_NAME,
        'id': PLUGIN_ID,
        'api': '1.0.0',
        'main': 'code.js',
        'editorType': ['figma'],
        'documentAccess': 'dynamic-page',
        'networkAccess': {'allowedDomains': ['none']},
    }
    json.dump(manifest, open(os.path.join(DST, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print('stats', stats, 'nodes', count(out_tree, {}), 'images', len(img_payload),
          'code.js %.1f MB' % (os.path.getsize(os.path.join(DST, 'code.js')) / 1e6))


if __name__ == '__main__':
    main()
