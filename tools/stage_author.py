"""Stage the creator homepage (创作者主页) of 一口汽水, expanded to its full content height."""
import os

AUTHOR = '一口汽水'
# 这个全局对象由目标网页自身的脚本定义，不是本项目的命名，不能跟着改名，否则阶段脚本会直接失效。
# 如果目标网页以后改了接口名，用环境变量 W2F_CRAFT_API 覆盖，例如 W2F_CRAFT_API=window.XXX。
CRAFT_API = os.environ.get('W2F_CRAFT_API') or 'window.YDLCraft'

async def stage(pg):
    pg.set_default_timeout(10000)
    await pg.evaluate("(n) => " + CRAFT_API + ".openPersonalHomepage(n)", AUTHOR)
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
