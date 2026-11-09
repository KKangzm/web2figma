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

Figma 窗口最小化或长时间在后台时，插件会被限制成大约每分钟运行一步，任务会慢很多倍。客户端提示插件心跳过旧（warning: Figma plugin last beat …）时，先请用户把 Figma 窗口放到前台。超时不等于失败：任务还在执行，结果之后仍会写进 `results/`。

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

## vibe coding 项目的组件库（W2F）

把 vibe coding 项目的网页组件库同步成 Figma 组件库，再用组件实例还原页面。网页端约定见 `docs/W2F组件开发规范.md`，开始 vibe coding 时发给写代码的 AI。前提：

- 项目根目录有 `w2f/manifest.json`；
- 开发服务器在运行；
- 本机装了 Python 依赖：`pip install playwright pillow numpy jsonschema`，并执行 `python -m playwright install chromium`。

### 命令

```powershell
# 1. 检查是否符合约定：清单格式和逻辑、源码里写死的颜色、网页上的标记和样本、深色切换、采集模式。有错误先改
python tools\w2f_check.py <项目目录> --url http://localhost:5173 [--json 结果.json]

# 2. 生成文件，放在 pages\<项目名>\（--out 可改）
python tools\w2f.py library <项目目录> --url http://localhost:5173   # 组件库.json：设计变量、文字/阴影样式、图标、组件和变体
python tools\w2f.py pages   <项目目录> --url http://localhost:5173   # <页面名>.json：清单 pages 里的每个页面，需要先有组件库文件
python tools\w2f.py all     <项目目录> --url http://localhost:5173   # 两步一起
#    可选：--page 首页（只生成这个页面，可重复）  --viewport desktop（只采集这个尺寸）  --work <临时目录>

# 3. 导入 Figma：先组件库，再页面
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 import pages\<项目名>\组件库.json
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 import pages\<项目名>\首页.json

# 4. 验证：从 Figma 导出该项目所有页面画板，和网页同尺寸、同主题的截图逐块对比，生成 pages\<项目名>\report\index.html
python tools\w2f.py verify <项目目录> --url http://localhost:5173
```

`pages` 运行时会打印每个尺寸的：

- 实例覆盖率；
- 没用组件的样式元素；
- 覆盖项（页面在实例上改了背景、边框、圆角、阴影、透明度或文字颜色）；
- 退回普通图层的组件，并附原因（组件库里没有这个变体，或者文字字号、字重和组件不同）；
- 深色画板里会出错的颜色：深色下会变，但没绑定变量；
- 需要补进 Icon 组件集的图标。

`verify` 有画板「需检查」时退出码为 1。

### 导入后 Figma 里的结构

- **组件库：** Section「组件库 · <项目名>」，里面有：
  - 设计变量面板；
  - 按分组排列的变体组；
  - Icon 组件集，每个图标一个变体；
  - 容器（普通画板）；
  - Light / Dark 预览；
  - 已废弃区域。
- **变量和样式：** 变量集「W2F Tokens · <项目名>」（Light、Dark 两个模式），以及 `typography/*` 文字样式、`shadow/*` 阴影样式。阴影颜色也是变量，所以切到 Dark 会跟着变。
- **页面：** Section「页面 · <项目名>」，每个页面一行，依次是各尺寸的 Light、Dark 画板。Dark 画板是 Light 画板的副本，变量模式切到 Dark。
- **插件数据：** 节点、变量集和样式上都有共享插件数据（命名空间 `w2f`：`project`、`kind`、`component`、`variant`、`hash`、`page` 等）。插件靠它找到同一个项目的内容，不要手动删改。

### 导入结果里的字段

- **组件库：** `kind: 'library'`、`update`（是否原位更新），以及 `changes`：
  - `unchanged`：未变的变体数；
  - `updated`：原位更新的变体；
  - `restructured`：结构替换的变体；
  - `added`、`deprecated`、`revived`；
  - `icons`：改了图形的图标；
  - `tokens`：变量和样式的增改废。
- **页面：** `kind: 'page'`、`frameIds`、`coverage`、`instances`、`plain`、`overrides`、`fallbacks`、`addedIcons`、`frameReports`。
- **通用：** `errors`。

### 处理原则

- **组件库是原位更新。** 同一个项目再次导入组件库时，组件、变量、样式的节点和 ID 都保留：
  - 外观没变的变体跳过；
  - 外观变了的变体逐个图层原位同步，已经导入的页面里的实例自动跟着变，**不用重新导入页面**；
  - 结构变了的变体（图层增减）替换组件里的图层，组件节点保留，但页面实例上直接改过的覆盖项（图标颜色、图片）可能丢失。结果里 `restructured` 或 `icons` 不为空时，把用到这些组件的页面重新导入一遍。
- **不删除，只废弃。** 清单里删掉的组件、变体标成「⚠ 已废弃」，放到组件库末尾；变量和样式改名为「已废弃/…」。之后重新出现时会恢复原来的节点和 ID。
- **页面原位替换。** 同一个页面再次导入时，在原位置替换它的所有画板。画板上手动加的内容会丢失。
- **缺组件不生成。** 导入页面时缺组件会直接报错，不生成半成品；先导入组件库。
- **只从网页同步到 Figma。** 用户在 Figma 里手动改组件库，下次导入会被覆盖。要改外观，就改项目代码，再重新生成并导入。
- **多尺寸。** 清单里声明了多个尺寸时，`library` 会在每个尺寸下采集展示页，只有外观随尺寸变化的组件才加 `viewport` 变体；`pages` 按每个页面声明的尺寸各采集一次。
- **组件尺寸。** 网页拉伸或压扁了某个组件时（比如布局类改了它的宽高），Figma 实例按网页的实际尺寸还原。

### 其他网页：提炼组件（`w2f.py site`）

不是按规范写的网页，用 `site` 命令从页面结构里提炼组件，结果和 vibe coding 项目一样：组件库文件 + 页面文件，导入和原位更新都相同。

```powershell
python tools\w2f.py site analyze --url <网址> --name <英文名> [--page-name 首页] [--stage 预操作.py] [--width 1920] [--min-count 3]
python tools\w2f.py site analyze --name <英文名> --reuse     # 用上次采集的数据重新分析，不访问网站
python tools\w2f.py site build   --name <英文名>             # 按 candidates.json 生成 pages\<英文名>\组件库.json 和页面文件
python tools\w2f.py site verify  --name <英文名>             # 导入后和采集时保存的网页截图对比
```

**确认环节必须有，并由你主导：**

1. `analyze` 之后，看 `pages\<英文名>\candidates.html` 或 `candidates\*.png` 里每个候选组件的缩略图，判断它实际是什么。
2. 给用户列一张表：编号、建议的英文名（PascalCase）、出现次数、是什么、属性和变体的重命名、建议保留还是不要。
   - 只是空底板、杂乱拼凑的候选，建议不要。
   - 设计变量里一眼能看出用途的颜色，也建议改名，比如 `text/default`、`primary`。
3. 用户确认后，改 `candidates.json`：
   - `candidates[].name`：组件名；
   - `candidates[].include`：要不要；
   - `variants[].name`：变体值；
   - `slots[].name`：属性名，camelCase；
   - `tokens.*[].name`：变量名。

   不要改 `id` 和 `key`，`build` 靠它们对应分析结果。
4. 再运行 `site build`。

**几个要点：**

- **不要反复采集：** 网站只在 `analyze` 时访问一次，有防爬限制的网站反复采集可能被拦截。需要重新分析就用 `--reuse`，已确认的名称会保留。
- **预操作脚本：** `--stage` 指定一个含 `async def stage(pg)` 的脚本，在采集前操作网页，比如滚动触发懒加载、把图标字体转成图片。这种脚本是针对具体网站写的，放在 Web2Figma 文件夹外。
- **提炼规则：**
  - 结构相同、出现 `--min-count` 次以上的元素是候选；
  - 一层包一层的只留有视觉样式的一层；
  - 包含多个同类成员的是排版容器，排除；
  - 九成以上长在别的候选里面的算部件；在外面也单独出现够多次的算嵌套组件，成为实例插槽；
  - 组内不同的文字、图片、SVG 分别成为文字、图片、图标插槽；
  - 有的成员缺少的直接子元素是可选部分，生成显示/隐藏开关；
  - 稳定不同的样式成为变体，最多 4 个。
- **限制：**
  - 只采集一个尺寸的浅色页面；
  - 伪元素上的背景图片和图标文字还原不了；
  - CSS 用边框画的三角形会画成方块。

### 工具一览

| 文件 | 作用 |
| --- | --- |
| `tools/w2f.py` | 入口：`library` / `pages` / `all` / `verify`，以及其他网页的 `site analyze` / `build` / `verify` |
| `tools/infer_components.py` | 其他网页的组件提炼：候选组件、插槽、变体、嵌套、设计变量、确认用的对照页，以及按确认结果在图层树上补标记 |
| `tools/w2f_check.py` | 约定检查 |
| `tools/w2f_build.py` | 采集结果 → 组件库文件、页面文件：变量匹配、实例节点、覆盖和退回、指纹、报告 |
| `tools/w2f_verify.py` | `verify` 的实现：Figma 导出、网页截图、分块对比、HTML 报告 |
| `tools/detect_stack.py` | 技术栈识别：`python tools\detect_stack.py <项目目录>` 或 `--url <网址>` |
| `tools/extract.py`、`tools/extract.js` | 渲染网页并提取图层树，可以作为模块调用（`capture()`） |
| `tools/build.py` | 图层树后处理：裁剪、合并、自动布局、层级，可以作为模块调用（`transform()`） |
| `docs/w2f-manifest.schema.json` | 组件清单的格式校验，清单里写 `"$schema"` 指向它，编辑器会提示 |

## 修改插件

插件源文件是 `tools/plugin_runtime.js`、`tools/relay_main.js` 和 `tools/ui.html`。改完后在本文件夹执行 `python tools\make_relay.py tools\plugin_runtime.js tools figma-plugin`，重新生成 `figma-plugin` 里的 `code.js`、`ui.html` 和 `manifest.json`，不要直接改 `figma-plugin` 里的文件。

插件代码在运行时加载，所以要请用户在 Figma 里关掉插件小窗口、重新运行插件，新代码才会生效；不需要重新导入插件。

想先离线检查，可以用 Node 在模拟的 Figma API 里跑任务：先设置环境变量 `RELAY_JOB` 指向任务文件，再执行 `node tools\mock_figma.js figma-plugin\code.js <输出.json>`。

- **多个任务：** `RELAY_JOB` 里可以写多个任务文件，用英文逗号隔开，它们会在同一个模拟文件里依次执行，比如先导入组件库、再导入页面、再导入一次组件库。
- **结果：** 程序会打印任务结果和 `problems` 列表，列表为空说明插件调用 Figma API 的方式没有问题。
- **其他输出：** 输出目录里还会多一个 `<输出>.registry.json`，记录变量和样式。
- **模拟 API 的规则：** 组件、实例、组件属性、变量、样式相关的 API 都按 Figma 的规则检查，比如组件集里只能放组件、`clone()` 的副本放在页面上。改插件时如果发现模拟 API 和真实 Figma 行为不一致，要同时修改 `tools/mock_figma.js`。
