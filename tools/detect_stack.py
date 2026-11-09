"""技术栈识别：有源码时读配置文件，没有源码时读网页 DOM 特征。

usage:
  python tools/detect_stack.py <项目目录>
  python tools/detect_stack.py --url https://example.com
"""
import json, os, re, sys

FRAMEWORKS = [('next', 'next'), ('nuxt', 'nuxt'), ('@sveltejs/kit', 'sveltekit'), ('@angular/core', 'angular'),
              ('solid-js', 'solid'), ('react', 'react'), ('vue', 'vue'), ('svelte', 'svelte')]
UI_LIBS = [('antd', 'antd'), ('element-plus', 'element-plus'), ('@mui/material', 'mui'), ('@chakra-ui/react', 'chakra'),
           ('@arco-design/web-react', 'arco'), ('@arco-design/web-vue', 'arco'), ('naive-ui', 'naive-ui'), ('vuetify', 'vuetify')]
ICON_LIBS = [('lucide-react', 'lucide'), ('lucide-vue-next', 'lucide'), ('@lucide/vue', 'lucide'), ('lucide-svelte', 'lucide'),
             ('@lucide/svelte', 'lucide'), ('@iconify/react', 'iconify'), ('@iconify/vue', 'iconify'),
             ('@heroicons/react', 'heroicons'), ('@heroicons/vue', 'heroicons'), ('@tabler/icons-react', 'tabler'),
             ('@ant-design/icons', 'ant-design-icons'), ('@element-plus/icons-vue', 'element-plus-icons')]


def detect_source(project):
    """{framework, styling, uiLibrary, icons} from package.json and config files; None without package.json."""
    out = {'framework': 'none', 'styling': 'css', 'uiLibrary': 'none', 'icons': 'none'}
    pj = os.path.join(project, 'package.json')
    if not os.path.exists(pj):
        return None
    pkg = json.load(open(pj, encoding='utf-8'))
    deps = {}
    for k in ('dependencies', 'devDependencies'):
        deps.update(pkg.get(k) or {})
    for name, fw in FRAMEWORKS:
        if name in deps:
            out['framework'] = fw
            break
    if 'tailwindcss' in deps:
        major = re.search(r'\d+', deps['tailwindcss'])
        out['styling'] = 'tailwind-v%s' % (major.group(0) if major else '?')
    elif any(k in deps for k in ('styled-components', '@emotion/react', '@emotion/styled', '@vanilla-extract/css')):
        out['styling'] = 'css-in-js'
    elif any(k in deps for k in ('sass', 'less')):
        out['styling'] = 'css-preprocessor'
    if os.path.exists(os.path.join(project, 'components.json')):
        out['uiLibrary'] = 'shadcn'
    for name, ui in UI_LIBS:
        if name in deps:
            out['uiLibrary'] = ui
    for name, ic in ICON_LIBS:
        if name in deps:
            out['icons'] = ic
            break
    return out


# DOM fingerprints for a page we only have as a URL (site mode / fallback)
DOM_JS = r"""
() => {
  const has = s => { try { return !!document.querySelector(s); } catch (e) { return false; } };
  const cls = [...document.querySelectorAll('[class]')].slice(0, 4000).map(e => typeof e.className === 'string' ? e.className : '').join(' ');
  const count = re => (cls.match(re) || []).length;
  const out = { framework: 'none', styling: 'css', uiLibrary: 'none', icons: 'none', evidence: [] };
  const fw = [];
  if (has('#__next') || window.__NEXT_DATA__) fw.push('next');
  if (window.__NUXT__ || has('#__nuxt')) fw.push('nuxt');
  const anyEl = document.body && [...document.body.querySelectorAll('*')].slice(0, 300);
  if (anyEl && anyEl.some(e => Object.keys(e).some(k => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$')))) fw.push('react');
  if (document.querySelector('[data-v-app]') || [...document.querySelectorAll('*')].slice(0, 300).some(e => e.__vue_app__ || e.__vueParentComponent)
      || /\bdata-v-[0-9a-f]{6,}/.test(document.body.innerHTML.slice(0, 200000))) fw.push('vue');
  if (/\bsvelte-[a-z0-9]{4,}\b/.test(cls)) fw.push('svelte');
  if (has('[ng-version]')) fw.push('angular');
  out.framework = fw[0] || 'none';
  if (fw.length) out.evidence.push('framework: ' + fw.join(','));
  const tw = count(/(?:^|\s)(?:flex|grid|items-center|justify-between|px-\d|py-\d|text-(?:sm|xs|lg)|rounded(?:-\w+)?|gap-\d)(?=\s|$)/g);
  if (tw > 30) { out.styling = 'tailwind'; out.evidence.push('tailwind-like classes: ' + tw); }
  const libs = [['ant-', 'antd'], ['el-', 'element-plus'], ['Mui', 'mui'], ['chakra-', 'chakra'], ['arco-', 'arco'], ['n-', 'naive-ui'], ['v-btn', 'vuetify']];
  for (const [p, name] of libs) {
    const n = count(new RegExp('(?:^|\\s)' + p + '[\\w-]+', 'g'));
    if (n > 10) { out.uiLibrary = name; out.evidence.push(name + ' classes: ' + n); break; }
  }
  if (has('svg.lucide')) out.icons = 'lucide';
  else if (has('.fa, .fas, .far, .fab, [class*="fa-"]')) out.icons = 'font-awesome';
  else if (has('.iconfont')) out.icons = 'iconfont';
  else if (has('iconify-icon, .iconify')) out.icons = 'iconify';
  return out;
}
"""


async def detect_page(pg):
    return await pg.evaluate(DOM_JS)


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    if len(sys.argv) >= 3 and sys.argv[1] == '--url':
        import asyncio
        from playwright.async_api import async_playwright

        async def run():
            async with async_playwright() as p:
                b = await p.chromium.launch()
                pg = await b.new_page()
                await pg.goto(sys.argv[2], wait_until='networkidle')
                r = await detect_page(pg)
                await b.close()
                return r
        print(json.dumps(asyncio.run(run()), ensure_ascii=False, indent=1))
    elif len(sys.argv) >= 2:
        print(json.dumps(detect_source(sys.argv[1]), ensure_ascii=False, indent=1))
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
