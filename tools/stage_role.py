"""Stage the 角色模型 page: generate the preview image and then the 3D model through the real UI,
and fill the history rail with the other role assets as earlier generations."""
PROMPT = '玩偶鼠少年，Q版三头身男孩穿灰白色小老鼠连体服，圆耳朵兜帽与粉色内耳，浅蓝色衣身和软底短靴，A-Pose 站姿，正面朝向镜头，分件清晰便于骨骼绑定，透明背景'
import base64, io, os
from PIL import Image

# earlier generations in the rail: clean character renders from the project materials (user found the
# cropped role-*.webp library thumbnails too ugly, 2026-10-27)
MATERIALS = '/sessions/laughing-focused-allen/mnt/网页品牌ArtBible/游点灵_工程与资料/'
ROLE_SOURCES = [
    'output/clean-release/artbible-20260925-181442/游点灵_ArtBible/live-site/v2/asset-studio/assets/img/lib/char.png',
    'output/clean-release/artbible-font-check-20261012-220111-085609/游点灵_ArtBible/live-site/mobile/assets/mascot-robot.webp',
    'output/example-image-refinement/generated/character-star-moon-mage.png',
    'output/example-image-refinement/generated/character-dawn-swordsman.png',
    'output/example-image-refinement/generated/character-forest-guardian.png',
    'output/example-image-refinement/generated/character-sky-mecha.png',
    'output/clean-release/artbible-20260925-181442/游点灵_ArtBible/live-site/v2/asset-studio/assets/img/lib/avatar.png',
]


def thumb_url(path, S=240):
    im = Image.open(path).convert('RGBA')
    bb = im.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    if bb:
        im = im.crop(bb)
    im.thumbnail((int(S * 0.84), int(S * 0.84)), Image.LANCZOS)
    c = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    c.alpha_composite(im, ((S - im.width) // 2, (S - im.height) // 2 + 4))
    buf = io.BytesIO(); c.save(buf, 'PNG', optimize=True)
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


FILL_JS = r"""
(urls) => {
  const grid = document.getElementById('a2dGalGrid');
  const cells = [...grid.querySelectorAll('.a2d-cell')];
  const model = cells.find(c => c.dataset.pack === 'mod-3d') || cells[0];
  const preview = cells.find(c => c.dataset.pack === 'mod-prev') || cells[1] || cells[0];
  const add = (tpl, src) => { const c = tpl.cloneNode(true); c.classList.remove('on', 'fresh'); c.querySelector('img.im').src = src; grid.appendChild(c); };
  grid.style.gridAutoRows = 'max-content';
  // each earlier generation leaves its 3D model and the preview image it came from, newest first
  for (const u of urls) { add(model, u); add(preview, u); }
  cells.forEach(c => c.classList.remove('fresh'));
  return grid.querySelectorAll('.a2d-cell').length;
}
"""

async def wait_has(pg, label):
    for i in range(60):
        await pg.wait_for_timeout(1000)
        cls = await pg.evaluate("document.getElementById('a2dCanvas').className")
        busy = await pg.evaluate("document.getElementById('a2dGen').classList.contains('loading')")
        if 'has' in cls.split() and not busy:
            print('stage:', label, 'after', i + 1, 's', flush=True)
            return
    print('stage:', label, 'timeout', flush=True)

async def stage(pg):
    pg.set_default_timeout(15000)
    await pg.fill('#a2dPrompt', PROMPT)
    await pg.wait_for_timeout(300)
    await pg.click('#a2dGen')
    await wait_has(pg, 'preview')
    await pg.wait_for_timeout(800)
    await pg.click('#a2dGenModel')
    await wait_has(pg, 'model')
    # let model-viewer finish loading and settle its first frames
    for i in range(30):
        ok = await pg.evaluate("() => { const mv = document.querySelector('#a2d3D model-viewer'); return !!(mv && mv.loaded); }")
        if ok: break
        await pg.wait_for_timeout(1000)
    await pg.wait_for_timeout(2500)
    n = await pg.evaluate(FILL_JS, [thumb_url(os.path.join(MATERIALS, p)) for p in ROLE_SOURCES])
    await pg.evaluate("""async () => {
      document.querySelectorAll('#a2dGalGrid img').forEach(i => { i.loading = 'eager'; });
      await Promise.race([Promise.all([...document.querySelectorAll('#a2dGalGrid img')].map(i => i.decode().catch(() => {}))), new Promise(r => setTimeout(r, 6000))]);
      if (document.activeElement) document.activeElement.blur();
    }""")
    await pg.wait_for_timeout(1000)
    print('stage: role rail cells', n, flush=True)
