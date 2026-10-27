"""Stage the creator homepage (创作者主页) of 一口汽水, expanded to its full content height."""
AUTHOR = '一口汽水'

async def stage(pg):
    pg.set_default_timeout(10000)
    await pg.evaluate("(n) => window.YDLCraft.openPersonalHomepage(n)", AUTHOR)
    await pg.wait_for_timeout(1500)
    vh = 1080
    for _ in range(4):
        extra = await pg.evaluate("""() => { const b = document.querySelector('#craft-personal-dialog .craft-dialog-body');
          return b ? Math.ceil(b.scrollHeight - b.clientHeight) : 0; }""")
        if extra <= 1:
            break
        vh += extra
        await pg.set_viewport_size({'width': 1920, 'height': vh})
        await pg.wait_for_timeout(1200)
    # the profile page covers the discover feed; drop the hidden feed so it doesn't end up under the frame
    await pg.evaluate("""() => {
      const main = document.getElementById('main'); if (main) main.style.setProperty('display', 'none', 'important');
      if (document.activeElement) document.activeElement.blur();
      window.__fxPageH = innerHeight;
    }""")
    await pg.wait_for_timeout(800)
    print('stage: author page height', vh, flush=True)
