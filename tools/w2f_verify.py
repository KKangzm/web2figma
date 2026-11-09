"""W2F 验证：从 Figma 导出项目的页面画板，和网页同尺寸、同主题的截图逐块对比，生成报告。

由 tools/w2f.py verify 调用。需要中转在运行、Figma 插件在线、开发服务器在运行。
报告写到 <输出目录>/report/index.html（同目录下有 report.json 和对比图）。
"""
import asyncio, base64, html, io, json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import relay_client  # noqa: E402

# A tile is a noticeable difference when either test fires (calibrated on clean frames vs. planted errors):
#  - solid: pixels that still differ by > PIXEL_DIFF after a 1px shift tolerance and a 5x5 opening (thin
#    glyph-edge differences between Figma's and Chrome's text rendering disappear, solid areas stay) > SOLID_AREA
#  - broad: mean difference of the tile at 1/SCALE (again with a 1px shift tolerance) > BROAD_MEAN, which
#    catches a slightly wrong colour over a large area
TILE = 64
SCALE = 4
PIXEL_DIFF = 40
SOLID_AREA = 100
BROAD_MEAN = 14

EXPORT_JS = r"""
const PROJECT = %s;
const section = figma.currentPage.children.find(n => n.type === 'SECTION'
  && n.getSharedPluginData('w2f', 'project') === PROJECT && n.getSharedPluginData('w2f', 'kind') === 'pages');
if (!section) throw new Error('当前 Figma 页面没有「页面 · ' + PROJECT + '」，先导入页面文件');
const frames = [];
for (const f of section.children.filter(n => n.type === 'FRAME' && n.getSharedPluginData('w2f', 'page'))) {
  const inst = f.findAll(n => n.type === 'INSTANCE');
  const top = inst.filter(n => { for (let p = n.parent; p && p !== f; p = p.parent) if (p.type === 'INSTANCE') return false; return true; });
  frames.push({ key: f.getSharedPluginData('w2f', 'page'), name: f.name, w: f.width, h: f.height, instances: top.length,
    png: figma.base64Encode(await f.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } })) });
}
return { frames, file: figma.root.name, page: figma.currentPage.name };
"""


def export_frames(project, timeout=900):
    st = relay_client.status(ROOT)
    if not st.get('connected'):
        raise SystemExit('Figma 插件不在线（%s）：先双击 start-relay.cmd，再在 Figma 里运行 Web2Figma 插件' % st.get('reason', ''))
    jid = relay_client.submit(ROOT, {'type': 'script', 'title': 'W2F 验证：导出页面画板', 'code': EXPORT_JS % json.dumps(project)})
    print('已请 Figma 导出画板（任务 %s）…' % jid, flush=True)
    res = relay_client.wait(ROOT, jid, timeout=timeout)
    if not res.get('ok'):
        raise SystemExit('Figma 导出失败：%s' % res.get('message'))
    return res['value']


async def web_shots(base_url, manifest, wanted):
    """wanted: [(key, page path, viewport dict, theme, height)] -> {key: PIL image}"""
    from playwright.async_api import async_playwright
    from PIL import Image
    sys.path.insert(0, HERE)
    from w2f import capture_url, apply_theme
    out = {}
    dark_cfg = manifest['themes']['dark']
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for key, path, vp, theme, h in wanted:
            opts = {'is_mobile': True, 'has_touch': True} if vp.get('mobile') else {}
            ctx = await b.new_context(viewport={'width': vp['width'], 'height': int(round(h))}, device_scale_factor=1, **opts)
            await ctx.add_init_script('window.__W2F_CAPTURE__ = true;')
            pg = await ctx.new_page()
            if dark_cfg.get('method') == 'media':
                await pg.emulate_media(color_scheme='dark' if theme == 'dark' else 'light')
            await pg.goto(capture_url(base_url, path), wait_until='networkidle')
            await apply_theme(pg, dark_cfg, theme == 'dark')
            await pg.wait_for_timeout(400)
            out[key] = Image.open(io.BytesIO(await pg.screenshot())).convert('RGB')
            await ctx.close()
        await b.close()
    return out


def _tolerant(a, b, shift=1):
    import numpy as np
    H, W = a.shape[:2]
    pb = np.pad(b, ((shift, shift), (shift, shift), (0, 0)), mode='edge')
    best = None
    for dy in range(-shift, shift + 1):
        for dx in range(-shift, shift + 1):
            d = np.abs(a - pb[shift + dy:shift + dy + H, shift + dx:shift + dx + W]).max(axis=2)
            best = d if best is None else np.minimum(best, d)
    return best


def compare(fig, web):
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter
    if web.size != fig.size:
        web = web.resize(fig.size, Image.LANCZOS)
    a, b = np.asarray(fig, dtype=np.int16), np.asarray(web, dtype=np.int16)
    full = _tolerant(a, b)
    mask = Image.fromarray(((full > PIXEL_DIFF) * 255).astype(np.uint8))
    solid = np.asarray(mask.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))) > 0
    sm = (max(1, fig.width // SCALE), max(1, fig.height // SCALE))
    small = _tolerant(np.asarray(fig.resize(sm, Image.BOX), dtype=np.int16), np.asarray(web.resize(sm, Image.BOX), dtype=np.int16))
    tiles, t = [], TILE // SCALE
    for y in range(0, fig.height, TILE):
        for x in range(0, fig.width, TILE):
            area = int(solid[y:y + TILE, x:x + TILE].sum())
            mean = float(small[y // SCALE:y // SCALE + t, x // SCALE:x // SCALE + t].mean())
            tiles.append({'solid': area, 'broad': round(mean, 1), 'box': [x, y, min(x + TILE, fig.width), min(y + TILE, fig.height)],
                          'bad': area > SOLID_AREA or mean > BROAD_MEAN})
    bad = [tl for tl in tiles if tl['bad']]
    worst = sorted(tiles, key=lambda tl: (-(tl['solid'] / SOLID_AREA + tl['broad'] / BROAD_MEAN)))[:5]
    heat = Image.fromarray(np.clip(full * 4, 0, 255).astype(np.uint8)).convert('RGB')
    dr = ImageDraw.Draw(heat)
    for tl in bad:
        dr.rectangle(tl['box'], outline=(255, 64, 64), width=2)
    return {'mean': round(float(full.mean()), 2), 'tiles': len(tiles), 'noticeable': len(bad), 'worst': worst}, web, heat


def run(manifest, out_dir, base_url, timeout=900, references=None):
    """references: {frame key: image path}; those frames are compared with a saved screenshot instead of the live site"""
    t0 = time.time()
    project = manifest['project']['name']
    exported = export_frames(project, timeout)
    from PIL import Image
    pages = {p['name']: p for p in manifest['pages']}
    page_reports = {}
    for name in pages:
        path = os.path.join(out_dir, safe(name) + '.json')
        if os.path.exists(path):
            page_reports[name] = json.load(open(path, encoding='utf-8')).get('report') or {}
    frames, wanted, webs = [], [], {}
    for i, f in enumerate(exported['frames']):
        name, vpn, theme = f['key'].split('|')
        if name not in pages or vpn not in manifest['viewports']:
            continue
        frames.append((i, f, name, vpn, theme))
        if references and f['key'] in references:
            Image.MAX_IMAGE_PIXELS = None
            webs[f['key']] = Image.open(references[f['key']]).convert('RGB').resize((int(round(f['w'])), int(round(f['h']))), Image.LANCZOS)
        else:
            wanted.append((f['key'], pages[name]['path'], manifest['viewports'][vpn], theme, f['h']))
    if wanted:
        print('截取网页 %d 张（同尺寸、同主题）…' % len(wanted), flush=True)
        webs.update(asyncio.run(web_shots(base_url, manifest, wanted)))
    rep_dir = os.path.join(out_dir, 'report')
    os.makedirs(rep_dir, exist_ok=True)
    rows = []
    for i, f, name, vpn, theme in frames:
        fig = Image.open(io.BytesIO(base64.b64decode(f['png']))).convert('RGB')
        stats, web, heat = compare(fig, webs[f['key']])
        stem = 'f%d' % i
        fig.save(os.path.join(rep_dir, stem + '-figma.png'))
        web.save(os.path.join(rep_dir, stem + '-web.png'))
        heat.save(os.path.join(rep_dir, stem + '-diff.png'))
        pr = page_reports.get(name) or {}
        fr = next((x for x in pr.get('frames', []) if x.get('viewport') == vpn), {})
        ok = stats['noticeable'] == 0
        rows.append({'key': f['key'], 'page': name, 'viewport': vpn, 'theme': theme, 'w': f['w'], 'h': f['h'], 'instancesInFigma': f['instances'],
                     'coverage': fr.get('coverage'), 'plain': fr.get('plain', []), 'darkIssues': fr.get('darkIssues', []),
                     'overrides': [x for x in pr.get('overrides', []) if x.get('viewport') == vpn],
                     'fallbacks': [x for x in pr.get('fallbacks', []) if x.get('viewport') == vpn],
                     'pixels': stats, 'pass': ok, 'images': {k: stem + '-' + k + '.png' for k in ('figma', 'web', 'diff')}})
    report = {'project': project, 'file': exported.get('file'), 'figmaPage': exported.get('page'), 'url': base_url or '采集时保存的网页截图',
              'time': time.strftime('%Y-%m-%d %H:%M:%S'), 'frames': rows,
              'method': {'tile': TILE, 'scale': SCALE, 'pixel': PIXEL_DIFF, 'solid': SOLID_AREA, 'broad': BROAD_MEAN}}
    json.dump(report, open(os.path.join(rep_dir, 'report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    open(os.path.join(rep_dir, 'index.html'), 'w', encoding='utf-8').write(render_html(report))
    print('用时 %.0f 秒，报告：%s' % (time.time() - t0, os.path.join(rep_dir, 'index.html')))
    return report


def safe(s):
    import re
    return re.sub(r'[\\/:*?"<>|]', '_', s).strip() or 'page'


def render_html(r):
    e = html.escape
    out = ['<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
           '<title>W2F 验证报告</title><style>',
           ':root{--bg:#f6f7f9;--card:#fff;--ink:#111827;--muted:#6b7280;--line:#e5e7eb;--ok:#15803d;--warn:#b45309}',
           '@media (prefers-color-scheme: dark){:root{--bg:#0b0d12;--card:#151821;--ink:#e5e7eb;--muted:#9ca3af;--line:#2a2f3d;--ok:#4ade80;--warn:#fbbf24}}',
           'body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}',
           'main{max-width:1400px;margin:0 auto;padding:24px 16px}h1{font-size:24px;margin:0 0 4px}.muted{color:var(--muted)}',
           'table{border-collapse:collapse;width:100%;background:var(--card);margin:16px 0}th,td{border-bottom:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}',
           '.ok{color:var(--ok);font-weight:700}.warn{color:var(--warn);font-weight:700}section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0}',
           '.imgs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.imgs img{width:100%;border:1px solid var(--line)}',
           'ul{margin:4px 0;padding-left:20px}</style></head><body><main>',
           '<h1>W2F 验证报告 · %s</h1>' % e(r['project']),
           '<div class="muted">Figma 文件「%s」页面「%s」 · 网页 %s · %s</div>' % (e(r['file'] or ''), e(r['figmaPage'] or ''), e(r['url']), e(r['time'])),
           '<div class="muted">像素对比：按 %dpx 分块，允许 1 像素错位。一块里成片（≥5×5）差异超过 %d 的像素多于 %d 个，或者缩小到 1/%d 后平均差异超过 %d（0–255），算明显差异；'
           'Figma 和浏览器渲染文字的细微差别不会计入。差异图里红框是明显差异块。</div>'
           % (r['method']['tile'], r['method']['pixel'], r['method']['solid'], r['method']['scale'], r['method']['broad']),
           '<table><tr><th>画板</th><th>实例覆盖率</th><th>Figma 实例</th><th>明显差异块</th><th>整页平均差异</th><th>深色风险</th><th>退回</th><th>结论</th></tr>']
    for x in r['frames']:
        cov = '%.0f%%' % (x['coverage'] * 100) if x['coverage'] is not None else '—'
        out.append('<tr><td>%s</td><td>%s</td><td>%d</td><td>%d / %d</td><td>%.2f</td><td>%d</td><td>%d</td><td class="%s">%s</td></tr>' % (
            e('%s · %s · %s' % (x['page'], x['viewport'], x['theme'])), cov, x['instancesInFigma'], x['pixels']['noticeable'], x['pixels']['tiles'],
            x['pixels']['mean'], len(x['darkIssues']), len(x['fallbacks']), 'ok' if x['pass'] else 'warn', '通过' if x['pass'] else '需检查'))
    out.append('</table>')
    for x in r['frames']:
        out.append('<section><h2>%s</h2>' % e('%s · %s · %s（%dx%d）' % (x['page'], x['viewport'], x['theme'], x['w'], x['h'])))
        lists = [('没用组件的样式元素', x['plain']), ('深色画板里会出错的颜色', x['darkIssues']),
                 ('覆盖项', ['%s：%s' % (o['component'], '、'.join(o['override'])) for o in x['overrides']]),
                 ('退回普通图层', ['%s：%s' % (o['component'], o['reason']) for o in x['fallbacks']]),
                 ('差异最大的块', ['(%d, %d) 成片差异 %d 像素，平均差异 %.1f%s' % (w['box'][0], w['box'][1], w['solid'], w['broad'], '（明显）' if w['bad'] else '')
                             for w in x['pixels']['worst'] if w['solid'] or w['broad'] > 1])]
        for title, items in lists:
            if items:
                out.append('<div><b>%s</b><ul>%s</ul></div>' % (title, ''.join('<li>%s</li>' % e(str(i)) for i in items)))
        out.append('<div class="imgs"><div><div class="muted">Figma</div><img src="%s" alt="Figma"></div><div><div class="muted">网页</div><img src="%s" alt="网页"></div>'
                   '<div><div class="muted">差异（放大 4 倍）</div><img src="%s" alt="差异"></div></div></section>'
                   % (x['images']['figma'], x['images']['web'], x['images']['diff']))
    out.append('</main></body></html>')
    return '\n'.join(out)
