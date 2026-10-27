# 给 AI 助手（Claude / Codex / WorkBuddy 等）：通过本机中转操作 Figma

本文件夹（Web2Figma）是一个本地任务队列。用户在 Windows 上运行 `start-relay.cmd`（PowerShell 服务，127.0.0.1:38765），并在 Figma 桌面版里打开「Web2Figma」插件。插件每秒向服务领取一次任务，在当前打开的 Figma 文件里执行，再把结果写回本文件夹。

你不需要访问网络，也不需要 Figma 账号，只要能读写本文件夹、能执行 PowerShell 就够了。如果有 Python，也可以用 `tools/relay_client.py`，功能相同，但参数顺序不同，见文件开头的 usage。Codex 等带沙箱的工具，请把本文件夹设为工作目录，确保能写入 `queue` 文件夹。

## 常用命令（在本文件夹里执行）

```powershell
# 检查插件是否在线（connected 为 true 才能提交任务）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 status

# 导入页面：-Target 是放置参考节点（可省略），-Title 会显示在 Figma 的插件窗口里（省略时用文件名）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 import pages\首页.json -Target 123:456

# 在 Figma 里执行脚本：figma 可直接使用，return 的值写回结果
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 script my_script.js -Title "调整卡片"
```

**页面文件统一存放在 `pages` 里**，读取页面文件时到这里找。文件名用网页的实际名称，中文也可以，不要强制改成英文，比如 `pages\首页.json`、`pages\资源库.json`。工具包里 `pages` 默认是空的，找不到用户说的页面时先问用户，不要自己猜。

命令会一直等到结果出现，把结果 JSON 打印出来；成功时退出码为 0。默认最多等 300 秒，可以用 `-Timeout` 修改。

## 任务格式（不用客户端时，自己写文件也可以）

把任务写成 `queue/<id>.json`。先写成 `.tmp` 文件再改名，避免中转读到半个文件；`id` 只能用字母、数字、`-` 和 `_`。结果会出现在 `results/<id>.json`，字段 `ok` 表示是否成功。

- **`{"id":"…","type":"import","payload":{…页面文件内容…},"target":"123:456","title":"…"}`**：生成页面画板。目标节点是 Section 就放进去；是画板，就放在它所在最外层画板右侧；是页面就放在页面上；找不到，就放在当前页面已有内容右侧。新画板不会和已有画板重叠。结果里有 `frameId`、坐标、实际使用的字体和错误列表。
- **`{"id":"…","type":"script","code":"…","title":"…"}`**：代码在插件里作为 async 函数执行，`return` 的值以 JSON 写回 `value`。

`status.json` 是插件每 3 秒写一次的心跳，里面有当前文件名、页面名和页面 ID。隔几秒读两次，`ts` 有变化就说明在线。

## 在 Figma 里改图、拼页面的注意事项

- **改文字：** 先对 `t.getRangeAllFontNames(0, t.characters.length)` 返回的每种字体执行 `await figma.loadFontAsync(…)`，再设置 `t.characters`。
- **换图片：** 优先复用文件里已有图层的 `fills[0].imageHash`；新图片用 `figma.createImage(figma.base64Decode(base64))` 创建，支持 PNG 和 JPG。
- **检查效果：** 用 `await node.exportAsync({format:'PNG', constraint:{type:'SCALE', value:0.5}})` 导出，再用 `figma.base64Encode` 返回预览，自己确认后再交付。刚设置完图片填充就导出，可能得到空白图，建议放到下一个任务里导出。
- **返回值：** 不要返回同时带 `id` 和 `type` 键的普通对象，会被当成图层，只保留 id/type/name/坐标。需要的话把键名换掉，比如 `nid`、`kind`。
- **样式规范：** 拼新页面时，只复制和改写已有画板里的图层，不新增颜色、字号、圆角或阴影。示例见 `tools/build_asset_center.js`，资产中心就是用它基于「资源库」画板拼出来的。

## 从网页导出新页面

`tools` 里的 `extract.py`、`extract.js`、`build.py`、`stage_*.py` 是导出流程，原本运行在 Linux 沙箱里，依赖 Python、Playwright Chromium 和网页源文件。在 Windows 上使用要自己装好这些依赖；`stage_role.py` 里的素材目录 `MATERIALS` 默认是本机 `materials` 文件夹，也可以用环境变量 `W2F_MATERIALS` 指定。只是在 Figma 里改图、拼页面的话，不需要这些工具。

流程分两步：先用 `python tools\extract.py <网址> <输出目录>` 渲染网页、提取图层树和图片；需要先操作页面时，用环境变量 `FX_STAGE` 指定一个 `stage_*.py`。再用 `python tools\build.py <输出目录> <生成目录> <画板名>` 生成 `payload.json`，它就是可以导入的页面文件。`<画板名>` 用网页的实际名称；生成后把 `payload.json` 复制到 `pages`，按同一个名称命名，比如 `pages\首页.json`。

## 修改插件

插件源文件是 `tools/plugin_runtime.js`、`tools/relay_main.js` 和 `tools/ui.html`。改完后在本文件夹执行 `python tools\make_relay.py tools\plugin_runtime.js tools figma-plugin`，重新生成 `figma-plugin` 里的 `code.js`、`ui.html` 和 `manifest.json`，不要直接改 `figma-plugin` 里的文件。用户在 Figma 里重新运行插件即可，不需要重新导入。

想先离线检查，可以用 Node 在模拟的 Figma API 里跑一个任务：先设置环境变量 `RELAY_JOB` 指向任务文件，再执行 `node tools\mock_figma.js figma-plugin\code.js <输出.json>`。它会打印任务结果和 `problems` 列表，列表为空说明插件调用 Figma API 的方式没有问题。
