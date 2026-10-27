"""Stage the AIGC image page: generate one result from the 封面 example 「好大大鸭牌」 and fill the history rail."""
RESULT = 'assets/img/lib/cover.png'
FILL_JS = r"""
(result) => {
  const grid = document.getElementById('a2dGalGrid');
  const first = grid.querySelector('.a2d-cell.on') || grid.querySelector('.a2d-cell');
  // the demo draws one of four stock backgrounds; pin the result to the example's own 1:1 cover art
  const box = document.getElementById('a2dImg');
  if (box) box.style.backgroundImage = 'url(' + result + ')';
  first.querySelector('img.im').src = result;
  window.__a2dLastGenUrl = result;
  first.classList.remove('fresh');
  const ex = window.__a2dImageExamples.items;
  const byImg = key => ex.find(i => i.image && i.image.includes(key));
  const G = 'assets/img/generated/';
  const order = [
    ['character-star-moon-mage'], ['cover-animal-kitchen'], ['icon-starlight-gem'], ['background-sunny-bay', G + 'background-sunny-bay.jpg'],
    ['avatar-gummy-kitten'], ['promo-app-meow-match'], ['character-dawn-swordsman'], ['background-neon-street', G + 'background-neon-street.jpg'],
    ['icon-gold-reward'], ['cover-little-guardians'], ['avatar-cheerful-girl'], ['promo-app-ruins-explorer'],
    ['character-forest-guardian'], ['background-moonlit-forest', G + 'background-moonlit-forest.jpg'], ['icon-health-potion'], ['cover-meow-match'],
    ['avatar-silver-knight'], ['background-bamboo-courtyard', G + 'background-bamboo-courtyard.jpg'], ['character-sky-mecha'], ['promo-app-little-guardians'],
    ['icon-adventure-key'], ['avatar-pixel-hero']];
  // capture the scrolled-list state: keep rows at the cell height instead of letting the
  // fixed-height grid compress them (product CSS compresses rows once the rail overflows)
  grid.style.gridAutoRows = 'max-content';
  const cellH = first.getBoundingClientRect().height;
  const rowH = cellH + parseFloat(getComputedStyle(grid).rowGap || 0);
  const rows = Math.floor((grid.clientHeight - parseFloat(getComputedStyle(grid).paddingTop || 0)) / rowH) + 1;
  const target = rows * 2;
  let n = 0;
  for (const [key, override] of order) {
    if (grid.children.length >= target) break;
    const it = byImg(key); if (!it) continue;
    const c = first.cloneNode(true);
    c.classList.remove('on', 'fresh');
    c.dataset.cat = it.category; c.dataset.desc = it.description || it.title || '';
    // generated results are full-bleed thumbnails (the rail's contain rule is for .webp/.gif motion assets)
    let src = override || it.image;
    if (/\.webp$/.test(src)) src += '#result';
    c.querySelector('img.im').src = src;
    grid.appendChild(c); n++;
  }
  return [n, grid.children.length, Math.round(cellH), rows, grid.scrollHeight, grid.clientHeight];
}
"""

async def stage(pg):
    pg.set_default_timeout(10000)
    await pg.click('#a2dLibBtn'); await pg.wait_for_timeout(600)
    await pg.click('#a2dImageExampleTab0'); await pg.wait_for_timeout(500)
    await pg.click('#a2dLibList [data-image-example="0-3"]'); await pg.wait_for_timeout(800)
    await pg.click('#a2dGen')
    for i in range(30):
        await pg.wait_for_timeout(1000)
        cls = await pg.evaluate("document.getElementById('a2dCanvas').className")
        if 'has' in cls.split():
            break
    await pg.wait_for_timeout(1500)
    info = await pg.evaluate(FILL_JS, RESULT)
    await pg.evaluate("""async () => {
      document.querySelectorAll('#a2dGalGrid img').forEach(i => { i.loading = 'eager'; });
      const all = Promise.all([...document.querySelectorAll('#a2dGalGrid img')].map(i => i.decode().catch(() => {})));
      await Promise.race([all, new Promise(r => setTimeout(r, 6000))]);
    }""")
    await pg.wait_for_timeout(1500)
    print('stage: history', info, flush=True)
