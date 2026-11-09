"""W2F 导入工具：把 vibe coding 项目的组件库（和页面）做成可以导入 Figma 的文件。

usage:
  python tools/w2f.py library|pages|all|verify <项目目录> --url http://localhost:5173 [--viewport desktop] [--page 首页] [--out <输出目录>]

  library：采集组件库展示页，生成 <输出目录>/组件库.json（默认输出目录 pages/<项目名>）。
  生成后在 Figma 插件里「导入页面文件…」选这个文件，或用 tools/relay_client.ps1 import 发给插件。
"""
import argparse, asyncio, json, os, re, sys, tempfile, time
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import w2f_check  # noqa: E402
from detect_stack import detect_source  # noqa: E402
from extract import capture  # noqa: E402
from w2f_build import PROBE_JS, probe_spec, build_library, build_page  # noqa: E402


def capture_url(base, path):
    u = urlsplit(base.rstrip('/') + path)
    q = parse_qsl(u.query, keep_blank_values=True) + [('w2f', 'capture')]
    return urlunsplit((u.scheme, u.netloc, u.path, urlencode(q), u.fragment))


async def apply_theme(pg, cfg, dark):
    method = cfg.get('method')
    if method == 'media':
        await pg.emulate_media(color_scheme='dark' if dark else 'light')
    elif method == 'class':
        await pg.evaluate("([s, v, on]) => document.querySelectorAll(s).forEach(e => e.classList.toggle(v, on))",
                          [cfg['selector'], cfg['value'], dark])
    elif method == 'attribute':
        await pg.evaluate("([s, n, v, on]) => document.querySelectorAll(s).forEach(e => on ? e.setAttribute(n, v) : e.removeAttribute(n))",
                          [cfg['selector'], cfg['name'], cfg['value'], dark])
    await pg.wait_for_timeout(100)


def forced_states(manifest):
    """[(specimen key, pseudo class)] for every specimen whose state is an interaction state."""
    out = []
    for c in manifest['components']:
        pseudo = set(c.get('pseudo') or [])
        if not pseudo:
            continue
        for v in w2f_check.specimens_of(c):
            if v.get('state') in pseudo:
                out.append((w2f_check.spec_key(c, v), v['state']))
    return out


async def capture_library(manifest, url, viewport, work):
    vp = manifest['viewports'][viewport]
    forced = forced_states(manifest)
    keep = {}

    async def stage(pg):
        # interaction states (hover, focus-within…) are forced through the DevTools protocol;
        # the session stays open until the capture ends, so the states hold through extraction
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send('DOM.enable')
        await cdp.send('CSS.enable')
        doc = await cdp.send('DOM.getDocument', {'depth': 0})
        n = 0
        for key, pseudo in forced:
            sel = '[data-w2f-specimen="%s"] [data-w2f]' % key.replace('"', '\\"')
            r = await cdp.send('DOM.querySelector', {'nodeId': doc['root']['nodeId'], 'selector': sel})
            if r.get('nodeId'):
                await cdp.send('CSS.forcePseudoState', {'nodeId': r['nodeId'], 'forcedPseudoClasses': [pseudo]})
                n += 1
        keep['cdp'] = cdp
        print('stage: forced %d/%d interaction states' % (n, len(forced)), flush=True)

    async def after(pg, data):
        await theme_pass(pg, data, manifest, viewport)

    return await capture(capture_url(url, manifest['library']['path']), work, vp['width'], vp['height'],
                         stage=stage, after=after, init_scripts=['window.__W2F_CAPTURE__ = true;'], context_opts=context_opts(manifest, vp))


ROOT_BG_JS = """() => { const h = getComputedStyle(document.documentElement).backgroundColor, b = getComputedStyle(document.body).backgroundColor;
  return { bg: h !== 'rgba(0, 0, 0, 0)' ? h : b }; }"""


async def theme_pass(pg, data, manifest, viewport):
    """token values and every node's colours in light and dark (for variable binding by colour pair)."""
    dark_cfg = manifest['themes']['dark']
    spec = probe_spec(manifest)
    tokens, colors = {}, {}
    for theme in ('light', 'dark'):
        await apply_theme(pg, dark_cfg, theme == 'dark')
        tokens[theme] = await pg.evaluate(PROBE_JS, spec)
        colors[theme] = await pg.evaluate('() => window.__w2fColors()')
        colors[theme]['0'] = await pg.evaluate(ROOT_BG_JS)  # node 0 = the page itself
    await apply_theme(pg, dark_cfg, False)
    data['w2f'] = {'tokens': tokens, 'colors': colors, 'viewport': viewport}


def context_opts(manifest, vp):
    opts = {'is_mobile': True, 'has_touch': True} if vp.get('mobile') else {}
    if manifest['themes']['dark'].get('method') == 'media':
        opts['color_scheme'] = 'light'
    return opts


async def capture_page(manifest, url, page, viewport, work):
    vp = manifest['viewports'][viewport]

    async def stage(pg):
        # a tall viewport, like a full-page screenshot: fixed overlays (dialogs) then cover the whole page
        h = await pg.evaluate('document.documentElement.scrollHeight')
        if h > vp['height']:
            await pg.set_viewport_size({'width': vp['width'], 'height': h})
            await pg.wait_for_timeout(500)
        await pg.evaluate('() => { window.__fxPageH = innerHeight; }')

    async def after(pg, data):
        await theme_pass(pg, data, manifest, viewport)

    return await capture(capture_url(url, page['path']), work, vp['width'], vp['height'],
                         stage=stage, after=after, init_scripts=['window.__W2F_CAPTURE__ = true;'], context_opts=context_opts(manifest, vp))


def load_checked(project):
    path = os.path.join(project, 'w2f', 'manifest.json')
    m = json.load(open(path, encoding='utf-8'))
    rep = w2f_check.Report()
    w2f_check.check_schema(m, rep)
    if not rep.count('error'):
        w2f_check.check_semantics(m, rep)
    for it in rep.items:
        if it['level'] == 'error':
            print('✗ [%s] %s %s' % (it['area'], it['msg'], it['where']))
    if rep.count('error'):
        raise SystemExit('清单有 %d 个错误，先修正（python tools/w2f_check.py %s）' % (rep.count('error'), project))
    return m


def cmd_library(a):
    t0 = time.time()
    m = load_checked(a.project)
    name = m['project']['name']
    viewports = [a.viewport] if a.viewport else list(m['viewports'])
    for v in viewports:
        if v not in m['viewports']:
            raise SystemExit('清单里没有尺寸 %s' % v)
    stack = detect_source(a.project) or m['project']['stack']
    captures = []
    for v in viewports:
        work = os.path.join(a.work or os.path.join(tempfile.gettempdir(), 'w2f', name), 'library-' + v)
        os.makedirs(work, exist_ok=True)
        print('采集组件库展示页（%s，%dpx）…' % (v, m['viewports'][v]['width']), flush=True)
        captures.append(({'name': v, **m['viewports'][v]}, asyncio.run(capture_library(m, a.url, v, work)), work))
    payload, stats, warnings = build_library(m, captures, stack=stack)
    out = a.out or os.path.join(ROOT, 'pages', name)
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, '组件库.json')
    json.dump(payload, open(path, 'w', encoding='utf-8'), ensure_ascii=False)
    for w in warnings:
        print('! ' + w)
    print('技术栈：%s' % json.dumps(stack, ensure_ascii=False))
    print('组件 %(components)d 个，变体 %(variants)d 个，组件属性 %(properties)d 个，容器 %(containers)d 个，图标 %(icons)d 个' % stats)
    print('设计变量：颜色 %(colors)d，数值 %(floats)d，文字样式 %(textStyles)d，阴影样式 %(effectStyles)d' % stats['tokens'])
    print('变量绑定：%s；插槽：%s' % (json.dumps(stats['bound'], ensure_ascii=False), json.dumps(stats['slots'], ensure_ascii=False)))
    if len(stats['viewports']) > 1:
        print('尺寸：%s；不同尺寸下外观不同、加了 viewport 变体的组件：%s' % ('、'.join(stats['viewports']), '、'.join(stats['responsive']) or '没有'))
    print('已生成 %s（%.1f MB，用时 %.0f 秒）' % (path, os.path.getsize(path) / 1e6, time.time() - t0))
    return 0


def safe_name(s):
    return re.sub(r'[\\/:*?"<>|]', '_', s).strip() or 'page'


def cmd_pages(a):
    t0 = time.time()
    m = load_checked(a.project)
    name = m['project']['name']
    out = a.out or os.path.join(ROOT, 'pages', name)
    lib_path = os.path.join(out, '组件库.json')
    if not os.path.exists(lib_path):
        raise SystemExit('还没有组件库文件 %s，先运行：python tools/w2f.py library %s --url %s' % (lib_path, a.project, a.url))
    lib = json.load(open(lib_path, encoding='utf-8'))
    if lib.get('manifestVersion') != m.get('version'):
        print('! 组件库文件是按清单 %s 生成的，当前清单是 %s，建议先重新生成组件库' % (lib.get('manifestVersion'), m.get('version')))
    pages = [p for p in m['pages'] if (not a.page or p['name'] in a.page) and (not a.viewport or a.viewport in p['viewports'])]
    if not pages:
        raise SystemExit('清单里没有符合条件的页面（--page %s，--viewport %s）' % (a.page, a.viewport))
    work_root = a.work or os.path.join(tempfile.gettempdir(), 'w2f', name)
    for i, p in enumerate(pages):
        captures = []
        for v in p['viewports']:
            if a.viewport and v != a.viewport:
                continue
            vp = {'name': v, **m['viewports'][v]}
            work = os.path.join(work_root, 'page-%d-%s' % (i, v))
            os.makedirs(work, exist_ok=True)
            print('\n采集页面「%s」（%s，%dpx）…' % (p['name'], v, vp['width']), flush=True)
            captures.append((vp, asyncio.run(capture_page(m, a.url, p, v, work)), work))
        payload, rep = build_page(m, captures, lib, p)
        path = os.path.join(out, safe_name(p['name']) + '.json')
        json.dump(payload, open(path, 'w', encoding='utf-8'), ensure_ascii=False)
        for fr in rep['frames']:
            print('[%s] 实例覆盖率 %.0f%%：实例 %d 个 %s' % (fr['viewport'], fr['coverage'] * 100, fr['instances'], json.dumps(fr['byComponent'], ensure_ascii=False)))
            for x in fr['plain']:
                print('  没用组件的样式元素：' + x)
            for x in fr['darkIssues']:
                print('  深色画板里会出错（颜色在深色下会变，但没绑定变量）：' + x)
        for x in rep['overrides']:
            print('  覆盖项：[%s] %s %s' % (x['viewport'], x['component'], ','.join(x['override'])))
        for x in rep['fallbacks']:
            print('  退回普通图层：[%s] %s（%s）' % (x['viewport'], x['component'], x['reason']))
        if rep.get('newIcons'):
            print('  组件库里还没有的图标（导入时会加进 Icon 组件集）：' + '、'.join(rep['newIcons']))
        for w in sorted(set(rep['warnings'])):
            print('  ! ' + w)
        print('已生成 %s（%d 个尺寸 × 主题 %s，%.1f MB）' % (path, len(payload['frames']), '/'.join(p.get('themes') or ['light', 'dark']), os.path.getsize(path) / 1e6))
    print('\n用时 %.0f 秒' % (time.time() - t0))
    return 0


def cmd_verify(a):
    import w2f_verify
    m = load_checked(a.project)
    out = a.out or os.path.join(ROOT, 'pages', m['project']['name'])
    r = w2f_verify.run(m, out, a.url, timeout=a.timeout)
    bad = [x for x in r['frames'] if not x['pass']]
    for x in r['frames']:
        cov = '%.0f%%' % (x['coverage'] * 100) if x['coverage'] is not None else '—'
        print('%s %-28s 覆盖率 %-4s 明显差异块 %d/%d  整页平均差异 %.2f  深色风险 %d  退回 %d' % (
            '✓' if x['pass'] else '!', '%s · %s · %s' % (x['page'], x['viewport'], x['theme']), cov,
            x['pixels']['noticeable'], x['pixels']['tiles'], x['pixels']['mean'], len(x['darkIssues']), len(x['fallbacks'])))
    print('画板 %d 个，通过 %d 个' % (len(r['frames']), len(r['frames']) - len(bad)))
    return 1 if bad else 0


def cmd_all(a):
    cmd_library(a)
    a.page = None
    return cmd_pages(a)


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser(description='W2F 导入工具')
    sub = ap.add_subparsers(dest='cmd', required=True)
    for cmd, helptext in (('library', '生成组件库文件'), ('pages', '生成页面文件（需要先有组件库文件）'), ('all', '组件库和所有页面'),
                          ('verify', '从 Figma 导出页面画板，和网页逐块对比，生成报告')):
        p = sub.add_parser(cmd, help=helptext)
        p.add_argument('project', help='vibe coding 项目目录（含 w2f/manifest.json）')
        p.add_argument('--url', required=True, help='开发服务器地址')
        p.add_argument('--viewport', help='用哪个尺寸采集，默认清单里的第一个')
        p.add_argument('--out', help='输出目录，默认 pages/<项目名>')
        p.add_argument('--work', help='采集的临时目录')
        if cmd == 'verify':
            p.add_argument('--timeout', type=int, default=900, help='等 Figma 导出的最长秒数')
        if cmd == 'pages':
            p.add_argument('--page', action='append', help='只生成这个页面（可重复），默认清单里的所有页面')
        # --viewport: library 默认采集清单里的所有尺寸，pages 默认采集每个页面声明的所有尺寸
    a = ap.parse_args()
    return {'library': cmd_library, 'pages': cmd_pages, 'all': cmd_all, 'verify': cmd_verify}[a.cmd](a)


if __name__ == '__main__':
    sys.exit(main())
