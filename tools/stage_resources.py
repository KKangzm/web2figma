"""Stage the 资源库 page (#resources) expanded to its full height so the sticky selection bar sits at the end."""
async def stage(pg):
    await pg.wait_for_timeout(1500)
    vh = 1080
    for _ in range(4):
        H = await pg.evaluate("document.documentElement.scrollHeight")
        if H <= vh + 1:
            break
        vh = H
        await pg.set_viewport_size({'width': 1920, 'height': vh})
        await pg.wait_for_timeout(1200)
    await pg.evaluate("() => { if (document.activeElement) document.activeElement.blur(); window.__fxPageH = innerHeight; }")
    print('stage: resources height', vh, flush=True)
