"""Stage the 3D场景 page: keep the seeded 森林湖畔场景 conversation on screen and fill the history rail
with several more scenes generated through the page's own auto flow."""
PROMPTS = ['夕阳下的古风小镇', '山间的中式庭院', '山谷中的中世纪城堡', '一片雪山下的森林，远处有湖泊', '霓虹闪烁的未来街区',
           '阳光下的现代都市', '沙漠中的绿洲小镇', '海边的渔村码头', '雪地里的木屋营地', '火山脚下的遗迹',
           '樱花盛开的山谷', '秋天的枫林小径', '草原上的风车农场', '峡谷中的吊桥', '湖心小岛的灯塔']

async def rail_state(pg):
    return await pg.evaluate("""() => { const g = document.getElementById('a2dSceneGrid');
      return [g.querySelectorAll('.a2d-cell:not(.is-generating)').length, g.querySelectorAll('.a2d-cell.is-generating').length]; }""")

async def stage(pg, prompts=PROMPTS):
    pg.set_default_timeout(15000)
    await pg.wait_for_timeout(2500)
    await pg.click('#a2dSceneMode'); await pg.wait_for_timeout(300)
    await pg.click('#a2dSceneModeMenu [data-execution="auto"]'); await pg.wait_for_timeout(300)
    for text in prompts:
        done0, _ = await rail_state(pg)
        await pg.click('#a2dSceneNew'); await pg.wait_for_timeout(400)
        await pg.fill('#a2dScenePrompt', text)
        await pg.click('#a2dSceneSend')
        for i in range(70):
            await pg.wait_for_timeout(1000)
            done, pending = await rail_state(pg)
            if done > done0 and pending == 0:
                break
        print('stage: scene', text, 'cells', done, 'after', i + 1, 's', flush=True)
    await pg.click('#a2dSceneMode'); await pg.wait_for_timeout(300)
    await pg.click('#a2dSceneModeMenu [data-execution="ask"]'); await pg.wait_for_timeout(300)
    await pg.click('#a2dSceneHistoryBtn'); await pg.wait_for_timeout(500)
    await pg.locator('#a2dSceneHistoryList .a2d-scene-conversation', has_text='森林湖畔场景').first.click()
    await pg.wait_for_timeout(4000)
    await pg.evaluate("() => document.activeElement && document.activeElement.blur()")
    print('stage: rail', await rail_state(pg), flush=True)
