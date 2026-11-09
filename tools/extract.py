"""Render the homepage, freeze it, extract the layer tree and rasterize image jobs.
usage: python3 extract.py <url> <outdir> [width] [height]
       optional page staging before the freeze: env FX_STAGE=<stage_*.py with async stage(pg)>
As a module: await capture(url, out, width, height, stage=..., after=...) (used by w2f.py).
"""
import asyncio, json, os, sys, base64, io, time, shutil
from playwright.async_api import async_playwright
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
DSF = 2

FREEZE_CSS = """
*, *::before, *::after { transition: none !important; caret-color: transparent !important; }
"""
ISO_CSS = """
%(h)s *, %(h)s *::before, %(h)s *::after { visibility: hidden !important; }
%(s)s [data-fx-on] * { visibility: visible !important; }
%(s)s [data-fx-on="bg"] *, %(s)s [data-fx-on="bg"]::before, %(s)s [data-fx-on="bg"]::after { visibility: hidden !important; }
""" % {
    # :is(#id, ...) borrows ID specificity so these outrank the site's own !important rules
    'h': ''.join(':is(#fx-h%d,html)' % i for i in range(6)),
    's': ''.join(':is(#fx-s%d,html)' % i for i in range(8)),
}

INIT_JS = r"""
(() => {
  const reg = window.__fxObservers = [];
  for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
    const Orig = window[name]; if (!Orig) continue;
    const Wrapped = function (...args) { const o = new Orig(...args); reg.push(o); return o; };
    Wrapped.prototype = Orig.prototype;
    window[name] = Wrapped;
  }
  const block = e => { if (window.__fxFrozen) e.stopImmediatePropagation(); };
  for (const t of ['resize', 'scroll', 'orientationchange']) { window.addEventListener(t, block, true); }
  document.addEventListener('scroll', block, true);
  for (const t of ['pause', 'play', 'playing', 'ended', 'timeupdate', 'waiting', 'seeking', 'seeked', 'ratechange', 'emptied', 'suspend', 'stalled', 'loadeddata', 'canplay', 'canplaythrough']) document.addEventListener(t, block, true);
  const mm = window.matchMedia.bind(window);
  window.matchMedia = q => {
    const m = mm(q);
    const add = m.addEventListener.bind(m);
    m.addEventListener = (t, fn, o) => add(t, ev => { if (!window.__fxFrozen) (fn.handleEvent ? fn.handleEvent(ev) : fn(ev)); }, o);
    const al = m.addListener.bind(m);
    m.addListener = fn => al(ev => { if (!window.__fxFrozen) fn(ev); });
    return m;
  };
  if (window.visualViewport) { const va = window.visualViewport.addEventListener.bind(window.visualViewport); window.visualViewport.addEventListener = (t, fn, o) => va(t, ev => { if (!window.__fxFrozen) (fn.handleEvent ? fn.handleEvent(ev) : fn(ev)); }, o); }
})();
"""

ISO_JS = r"""
([id, mode, rot]) => {
  const el = window.__fxEls.get(String(id));
  if (!el) return null;
  const touched = [];
  const touch = (e, props) => { touched.push([e, e.style.cssText]); for (const [k, v] of props) e.style.setProperty(k, v, 'important'); };
  const tprops = [['visibility', 'visible'], ['opacity', '1'], ['border-radius', '0']];
  if (rot) tprops.push(['transform', 'none']);
  if (mode === 'bg') tprops.push(['color', 'transparent'], ['text-shadow', 'none'], ['border-color', 'transparent'], ['box-shadow', 'none'], ['-webkit-text-fill-color', 'transparent']);
  touch(el, tprops);
  el.setAttribute('data-fx-on', mode);
  // inline !important beats any stylesheet rule: keep the page canvas transparent
  for (const root of [document.documentElement, document.body]) touch(root, [['background', 'transparent'], ['background-color', 'transparent'], ['background-image', 'none']]);
  let p = el.parentNode;
  while (p) {
    if (p.nodeType === 11) { p = p.host; continue; }
    if (p.nodeType !== 1) break;
    const cs = getComputedStyle(p);
    const props = [['opacity', '1'], ['filter', 'none'], ['border-radius', '0']];
    if (cs.transform !== 'none') {
      const m = cs.transform.match(/matrix\(([^)]+)\)/);
      if (m) { const v = m[1].split(',').map(Number); if (Math.abs(v[1]) > 0.002 || Math.abs(v[2]) > 0.002 || v[0] < 0 || v[3] < 0) props.push(['transform', 'none']); }
    }
    if (p !== document.documentElement && p !== document.body) touch(p, props);
    p = p.parentNode;
  }
  document.getElementById('fx-iso-style').media = 'all';
  window.__fxRestore = () => {
    document.getElementById('fx-iso-style').media = 'not all';
    el.removeAttribute('data-fx-on');
    for (const [e, css] of touched.reverse()) e.style.cssText = css;
  };
  const r = el.getBoundingClientRect();
  return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
}
"""

TILE_JS = r"""
([id, img, tw, th]) => {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:0;border:0;z-index:2147483647;width:' + tw + 'px;height:' + th + 'px;background-image:' + img + ';background-size:' + tw + 'px ' + th + 'px;background-repeat:no-repeat;background-position:0 0;background-color:transparent';
  document.body.appendChild(d);
  window.__fxEls.set(id, d);
}
"""

POSTER_JS = r"""
async ([src, w, h, fit, pos]) => {
  const img = new Image(); img.src = src; await img.decode();
  const nw = img.naturalWidth, nh = img.naturalHeight;
  let s = fit === 'contain' ? Math.min(w / nw, h / nh) : Math.max(w / nw, h / nh);
  const k = Math.min(2, Math.max(1 / s, 1));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d');
  const dw = nw * s * k, dh = nh * s * k;
  const pp = (pos || '50% 50%').split(' ');
  const frac = (t, free) => t.endsWith('%') ? parseFloat(t) / 100 * free : parseFloat(t) * k;
  const ox = frac(pp[0] || '50%', c.width - dw), oy = frac(pp[1] || '50%', c.height - dh);
  g.drawImage(img, ox, oy, dw, dh);
  return c.toDataURL('image/jpeg', 0.9);
}
"""


def save_image(png_bytes, name, OUT, trim=False):
    im = Image.open(io.BytesIO(png_bytes)).convert('RGBA')
    off = (0, 0)
    if trim:
        bb = im.getchannel('A').getbbox()
        if bb is None:
            return None
        im = im.crop(bb)
        off = (bb[0], bb[1])
    a = im.getchannel('A')
    lo, hi = a.getextrema()
    if lo < 250 and im.width > 8 and im.height > 8:
        inner = a.crop((2, 2, im.width - 2, im.height - 2))
        if inner.getextrema()[0] >= 250:
            # only anti-aliased edges are transparent: crop to opaque core and scale back
            import numpy as np
            arr = np.asarray(a)
            rows = np.where(arr[:, 2:-2].min(axis=1) >= 250)[0]
            cols = np.where(arr[rows[0]:rows[-1] + 1].min(axis=0) >= 250)[0] if len(rows) else []
            if len(rows) and len(cols):
                core = im.crop((int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1))
                im = core.resize(im.size, Image.LANCZOS)
                a = im.getchannel('A'); lo = 255
    if lo >= 250:
        path = os.path.join(OUT, 'images', name + '.jpg')
        im.convert('RGB').save(path, 'JPEG', quality=86, optimize=True, progressive=False)
    else:
        path = os.path.join(OUT, 'images', name + '.png')
        im.save(path, 'PNG', optimize=True)
    return {'file': os.path.basename(path), 'pw': im.width, 'ph': im.height, 'off': off}


async def capture(URL, OUT, W=1920, VH=1080, stage=None, after=None, init_scripts=(), context_opts=None):
    """Render URL, freeze it, extract the layer tree and rasterize image jobs into OUT (data.json + images/).
    stage(pg): async, runs after load and before the freeze (open states, fill demo content).
    after(pg, data): async, runs after all image jobs with the page still frozen; may add keys to data.
    """
    t0 = time.time()
    shutil.rmtree(os.path.join(OUT, 'images'), ignore_errors=True)
    os.makedirs(os.path.join(OUT, 'images'), exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': W, 'height': VH}, device_scale_factor=DSF, **(context_opts or {}))
        await ctx.add_init_script(INIT_JS)
        for s in init_scripts:
            await ctx.add_init_script(s)
        pg = await ctx.new_page()
        logs = []
        pg.on('pageerror', lambda e: logs.append('pageerror ' + str(e)))
        await pg.goto(URL, wait_until='networkidle')
        await pg.wait_for_timeout(2500)
        if stage:
            # optional page staging (fill demo content, open states) before freezing
            await stage(pg)
        await pg.evaluate("""async () => {
          document.querySelectorAll('img[loading="lazy"]').forEach(i => { i.loading = 'eager'; });
          await Promise.all([...document.images].filter(i => i.src).map(i => i.decode().catch(() => {})));
        }""")
        await pg.wait_for_timeout(2000)
        # freeze
        await pg.add_style_tag(content=FREEZE_CSS)
        await pg.evaluate('(css) => { const s = document.createElement("style"); s.id = "fx-iso-style"; s.media = "not all"; s.textContent = css; document.head.appendChild(s); }', ISO_CSS)
        await pg.evaluate("""() => {
          document.querySelectorAll('video').forEach(v => { try { v.pause(); } catch (e) {} });
          document.getAnimations().forEach(a => { try { a.pause(); } catch (e) {} });
          const maxId = setTimeout(() => {}, 0);
          for (let i = 0; i <= maxId + 50; i++) { clearTimeout(i); clearInterval(i); }
          window.requestAnimationFrame = () => 0;
          (window.__fxObservers || []).forEach(o => { try { o.disconnect(); } catch (e) {} });
          window.__fxFrozen = true;
          window.__fxObsCount = (window.__fxObservers || []).length;
          window.scrollTo(0, 0);
        }""")
        await pg.wait_for_timeout(500)
        await pg.screenshot(path=os.path.join(OUT, 'reference.png'), full_page=True)
        js = open(os.path.join(HERE, 'extract.js'), encoding='utf-8').read()
        data = await pg.evaluate(js)
        print('extracted in %.1fs, jobs=%d' % (time.time() - t0, len(data['jobs'])), flush=True)
        results = {}
        for job in data['jobs']:
            try:
                if job['mode'] == 'poster':
                    r = job['rect']
                    url = await pg.evaluate(POSTER_JS, [job['src'], r['w'], r['h'], job.get('fit') or 'cover', job.get('pos') or '50% 50%'])
                    raw = base64.b64decode(url.split(',', 1)[1])
                    path = os.path.join(OUT, 'images', job['id'] + '.jpg')
                    open(path, 'wb').write(raw)
                    im = Image.open(path)
                    results[job['id']] = {'file': os.path.basename(path), 'pw': im.width, 'ph': im.height, 'off': (0, 0), 'rect': r}
                    continue
                if job['mode'] == 'tile':
                    await pg.evaluate(TILE_JS, [job['id'], job['image'], job['tw'], job['th']])
                    rect = await pg.evaluate(ISO_JS, [job['id'], 'iso', False])
                    shot = await pg.screenshot(clip={'x': rect['x'], 'y': rect['y'], 'width': rect['w'], 'height': rect['h']}, full_page=True, omit_background=True)
                    await pg.evaluate('() => window.__fxRestore()')
                    await pg.evaluate('(id) => { const d = window.__fxEls.get(id); if (d) d.remove(); }', job['id'])
                    path = os.path.join(OUT, 'images', job['id'] + '.png')
                    Image.open(io.BytesIO(shot)).convert('RGBA').save(path, 'PNG', optimize=True)
                    im = Image.open(path)
                    results[job['id']] = {'file': os.path.basename(path), 'pw': im.width, 'ph': im.height, 'off': (0, 0), 'rect': rect, 'tile': True}
                    continue
                rect = await pg.evaluate(ISO_JS, [job['node'], job['mode'], bool(job.get('rot'))])
                if rect:
                    # keep the capture inside the page; the node is shrunk to the captured part later
                    pw_, ph_ = data['page']['w'], data['page']['h']
                    x0, y0 = max(0, rect['x']), max(0, rect['y'])
                    x1, y1 = min(pw_, rect['x'] + rect['w']), min(ph_, rect['y'] + rect['h'])
                    rect = {'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0, 'full': rect}
                if not rect or rect['w'] < 0.5 or rect['h'] < 0.5:
                    print('skip job', job['id'], rect, await pg.evaluate('(id) => { const e = window.__fxEls.get(String(id)); return e ? [e.isConnected, e.outerHTML.slice(0,200)] : null; }', job['node']), flush=True)
                    await pg.evaluate('() => window.__fxRestore && window.__fxRestore()')
                    continue
                shot = await pg.screenshot(clip={'x': rect['x'], 'y': rect['y'], 'width': rect['w'], 'height': rect['h']},
                                           full_page=True, omit_background=True)
                await pg.evaluate('() => window.__fxRestore()')
                res = save_image(shot, job['id'], OUT, trim=bool(job.get('trim')))
                if res:
                    res['rect'] = rect
                    results[job['id']] = res
            except Exception as e:
                print('job failed', job['id'], e, flush=True)
                try:
                    await pg.evaluate('() => window.__fxRestore && window.__fxRestore()')
                except Exception:
                    pass
        data['images'] = results
        data['logs'] = logs
        # verify page unchanged after jobs
        await pg.screenshot(path=os.path.join(OUT, 'reference_after.png'), full_page=True)
        if after:
            await after(pg, data)
        json.dump(data, open(os.path.join(OUT, 'data.json'), 'w', encoding='utf-8'), ensure_ascii=False)
        print('done in %.1fs' % (time.time() - t0), 'warnings:', data['warnings'][:30], logs[:5], flush=True)
        await b.close()
    return data


def main():
    url, out = sys.argv[1], sys.argv[2]
    w = int(sys.argv[3]) if len(sys.argv) > 3 else 1920
    vh = int(sys.argv[4]) if len(sys.argv) > 4 else 1080
    stage = None
    stage_file = os.environ.get('FX_STAGE')
    if stage_file:
        import importlib.util
        spec = importlib.util.spec_from_file_location('fx_stage', stage_file)
        mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
        stage = mod.stage
    asyncio.run(capture(url, out, w, vh, stage=stage))


if __name__ == '__main__':
    main()
