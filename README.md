# Web2Figma · Figma 本机中转

这个工具有三个用处：

1. 把网页导出的页面写进 Figma；
2. 让电脑上的 AI 助手（Claude、Codex、WorkBuddy 等）直接在 Figma 里改图、拼页面；
3. 把 vibe coding 项目的网页组件库同步成 Figma 组件库，再用这些组件的实例还原页面，支持深色和移动端，代码改了可以原位更新（第八节）。

全部在本机运行，只用 127.0.0.1 的 38765 端口，不联网。前两项不需要安装 Node.js 或 Python；第三项和「从网页导出页面」需要 Python。

## 一、准备

- Windows 10 或 11。
- **Figma 桌面版**，从 figma.com/downloads 下载安装并登录。网页版 Figma 不能安装开发插件，一定要用桌面版。
- 对目标 Figma 文件有编辑权限。

## 二、解压

1. 如果压缩包是从微信、邮件或网盘下载的，先在 `Web2Figma_v1.1.zip` 上右键 →「属性」。如果下方有「解除锁定」，勾选后点「确定」，再进行下一步。
2. 右键压缩包 →「全部解压缩」，解压到一个固定位置，比如 `D:\Web2Figma`。不要直接在压缩包里双击打开文件。
3. 解压后文件夹里应该有：

| 名称 | 用途 |
| --- | --- |
| `start-relay.cmd` | 双击启动本机中转（第六节） |
| `relay.ps1` | 中转服务本体，由 `start-relay.cmd` 调用 |
| `figma-plugin` | Figma 插件，第三节导入里面的 `manifest.json` |
| `pages` | 页面文件统一存放在这里，文件名用网页的实际名称；工具包里默认是空的（第五节） |
| `tools` | AI 助手用的命令行客户端、插件源码、网页导出工具和 W2F 组件库工具 |
| `docs` | 发给写代码 AI 的 W2F 开发规范、组件清单模板和格式校验（第八节） |
| `README.md` | 本说明 |
| `AI_GUIDE.md` | 给 AI 助手看的协作说明 |

插件导入后，Figma 会记住这个文件夹的位置，所以之后不要再移动或改名。如果移动了，按第七节重新导入。

## 三、在 Figma 里安装插件（只需一次）

1. 打开 Figma 桌面版，进入**任意一个设计文件**。开发插件菜单在文件里才会出现，在首页的文件列表里看不到。
2. 点左上角的 Figma 图标打开主菜单，依次选：
   - 英文界面：**Plugins → Development → Import plugin from manifest…**
   - 中文界面：**插件 → 开发 → 从清单导入插件…**

   也可以在画布空白处点右键，找到同样的菜单；或者按 `Ctrl + K` 打开搜索框，输入 `Import plugin from manifest`。
3. 在弹出的文件选择窗口里，进入解压后的文件夹，打开 `figma-plugin`，选中 `manifest.json`，点「打开」。
4. 右下角会提示插件已添加。再打开 Plugins → Development，列表里会出现「Web2Figma」。

**菜单里没有 Development / 开发：** 多半是用了网页版，换成桌面版就行。如果桌面版也没有，可能是公司 Figma 管理员关闭了开发插件，需要找管理员开通。

## 四、运行插件

在目标文件里依次点 Plugins → Development → 「Web2Figma」，会弹出一个小窗口：

- **绿点「已连接，等待任务」**：本机中转已经在运行，AI 助手发来的任务会自动执行。
- **灰点「未连接本机中转」**：还没启动中转。这时不影响第五节的「导入页面文件」。

运行插件时，小窗口要一直开着。可以把它拖到屏幕角落，但不要关掉。

## 五、直接导入页面（不需要 AI 助手）

页面文件是网页导出流程生成的 json（做法见 AI_GUIDE.md「从网页导出新页面」），也可以是别人导出后发给你的。工具包里不带页面文件。

**存放约定：** 页面文件统一放在 `pages` 文件夹里，AI 助手也会从这里读取。文件名用网页的实际名称，中文也可以，不用改成英文，比如 `首页.json`、`资源库.json`。

1. 运行插件。
2. 在小窗口里点「导入页面文件…」，到 `pages` 文件夹里选一个或多个 json（按住 Ctrl 可以多选）。
3. 画板会依次生成在当前页面，自动排在已有内容右侧，不会重叠。如果页面文件里指定了目标节点，而当前 Figma 文件里有这个节点，画板会放在它旁边。

第八节生成的 `组件库.json` 和页面文件也用这个按钮导入。多选时组件库会自动排在最前面，因为页面要用组件库里的组件。

## 六、配合 AI 助手自动写入

1. 双击 `start-relay.cmd`。出现「Web2Figma · 本机中转已启动」的黑色窗口后，保持它打开。如果 Windows 提示「已保护你的电脑」，点「更多信息」→「仍要运行」。
2. 在 Figma 里运行插件，确认小窗口亮绿点。
3. 让 AI 助手打开这个文件夹，并告诉它：「Figma 中转已就绪，请先读 AI_GUIDE.md」。

黑色窗口和插件小窗口都要保持打开。关掉其中任何一个，任务都会留在队列里，重新打开后继续执行。

执行任务时，Figma 窗口不要最小化，也尽量不要长时间放在其他窗口后面。窗口在后台一段时间后，系统会把插件限制成大约每分钟只运行一步，几秒能完成的导入会拖到好几分钟。命令行客户端发现插件心跳变慢时会提示。

## 七、更新与重新安装

- **更新插件：** 用新版本的文件覆盖同一文件夹里的旧文件，在 Figma 里关掉插件小窗口、重新运行插件即可，不需要重新导入。插件代码在运行时就已加载，不重新运行不会用上新版本。
- **从旧版本升级（插件 id 变更）：** 本版插件 id 已改为 `w2f-local-relay`，Figma 会把它当成一个新插件。先进入 Plugins → Development → Manage plugins in development（管理开发中的插件），删掉旧的「Web2Figma」，再按第三节重新导入一次。
- **文件夹移动或改名后：** 进入 Plugins → Development → Manage plugins in development（管理开发中的插件），删除旧的「Web2Figma」，再按第三节重新导入。

## 八、vibe coding 项目：组件库同步到 Figma（W2F）

### 能做什么

- 把项目里的网页组件库变成 Figma 组件库：
  - 设计变量变成 Figma 变量，带 Light / Dark 两套值；
  - 字体规范、阴影变成文字样式和阴影样式；
  - 每个组件变成变体组，文字、图标、可选部分变成组件属性。
- 把项目里的页面还原成 Figma 画板，画板里尽量都是组件的实例。每个页面按声明的尺寸（比如桌面、移动端）各生成一个 Light 画板和一个 Dark 画板。
- 代码改了以后重新导入组件库是**原位更新**：组件节点不变，已经导入的页面里的实例自动跟着变，不用重新导入页面。
- 自动检查和对比：
  - 网页有没有按约定写；
  - 页面里有多少是组件实例；
  - Figma 画板和网页逐块对比，生成带截图的报告。

### 准备

1. 安装 Python 3.10 或更新版本，再安装依赖：

   ```powershell
   pip install playwright pillow numpy jsonschema
   python -m playwright install chromium
   ```

2. 开始 vibe coding 时，把 `docs\W2F组件开发规范.md` 发给写代码的 AI，让它按规范开发。它会在项目根目录建 `w2f\manifest.json`（组件清单，模板是 `docs\w2f-manifest.template.json`）和组件库展示页 `/w2f/library`。
3. 把项目的开发服务器跑起来，比如 `npm run dev`，记下地址，下面以 `http://localhost:5173` 为例。
4. 启动本机中转，在 Figma 里运行插件（第六节）。建议每个项目用一个单独的 Figma 页面。

### 使用步骤

在 Web2Figma 文件夹里执行，`<项目目录>` 是 vibe coding 项目的根目录：

```powershell
# 1. 检查网页是否符合约定，有错误先让写代码的 AI 改
python tools\w2f_check.py <项目目录> --url http://localhost:5173

# 2. 生成组件库文件和页面文件，放在 pages\<项目名>\ 下
python tools\w2f.py all <项目目录> --url http://localhost:5173

# 3. 导入 Figma：插件窗口「导入页面文件…」多选 pages\<项目名>\ 里的所有 json；或者用命令行，先组件库再页面
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 import pages\<项目名>\组件库.json
powershell -NoProfile -ExecutionPolicy Bypass -File tools\relay_client.ps1 import pages\<项目名>\首页.json

# 4. 对比 Figma 和网页，生成报告 pages\<项目名>\report\index.html
python tools\w2f.py verify <项目目录> --url http://localhost:5173
```

`w2f.py` 也可以分开执行：`library` 只生成组件库，`pages` 只生成页面（`--page 首页` 只生成一个页面，`--viewport desktop` 只要一个尺寸）。

**代码改了以后：** 改了组件或设计变量，重新运行 `w2f.py library` 并导入 `组件库.json` 即可，页面会自动跟着变；改了页面本身，再运行 `w2f.py pages` 并导入对应的页面文件，画板会在原位置替换。

### Figma 里会看到什么

- **Section「组件库 · <项目名>」：**
  - 设计变量面板，每个颜色都有 Light / Dark 色块；
  - 按分组排列的组件变体组和 Icon 组件集；
  - 容器（Card、Dialog 这类里面能放任意内容的，只做成普通画板）；
  - 浅色和深色两份预览；
  - 已废弃的组件放在最后。
- **Section「页面 · <项目名>」：** 每个页面一行，依次是各尺寸的 Light、Dark 画板。Dark 画板是 Light 画板的副本，只是把变量模式切到了 Dark。
- **变量和样式：** 文件里多一个变量集「W2F Tokens · <项目名>」，以及以 `typography/`、`shadow/` 开头的文字和阴影样式。

### 注意事项

- 只从网页同步到 Figma。在 Figma 里手动改了组件库，下次导入会被覆盖；需要改的话，改代码再导入。
- 清单里删掉的组件、变体、变量、样式不会被删除，只会标成「⚠ 已废弃」，以免页面里还在用的实例失效。
- 组件的图层结构变了（多了或少了图层）时，组件会替换内部图层，页面实例上直接改过的图标颜色、图片可能还原不对，导入提示里会写明，这时把页面重新导入一遍。
- 导入和 `verify` 期间，Figma 窗口要放在前台（见第六节）。
- 生成的文件都在 `pages\<项目名>\` 里，可以随时重新生成，不需要提交到版本库。

## 常见问题

- **插件一直显示「未连接本机中转」：** 确认黑色窗口还开着，而且窗口里没有提示端口被占用。同一台电脑只开一个中转窗口。
- **提示缺少字体：** 没有 Microsoft YaHei 的电脑会自动改用 PingFang SC 或 Noto Sans SC，完成提示里会写明。
- **多出来的 `queue`、`running`、`results` 文件夹和 `status.json`：** 第一次启动中转时自动生成，不要删除，也不需要手动处理。`queue` 放等待执行的任务，`running` 放插件正在执行的任务，`results` 放执行结果；`status.json` 是插件每 3 秒写一次的心跳，记录当前打开的文件和页面。中转重启时，`running` 里没做完的任务会自动放回 `queue`。关掉中转后，如果不需要保留任务和结果，可以把它们删掉，下次启动会重新生成。
- **导入很慢、命令行提示超时或「plugin last beat … ago」：** Figma 窗口被最小化或在后台。把 Figma 放到前台后会恢复正常速度；超时的任务还在执行，结果之后仍会写进 `results`。
- **导入页面时提示「当前页面没有组件库」或「组件库里缺少组件」：** 先在同一个 Figma 页面里导入这个项目的 `组件库.json`；缺组件时重新运行 `w2f.py library` 再导入。
- **`w2f.py verify` 报「需检查」：** 打开报告 `pages\<项目名>\report\index.html`，差异图里红框就是 Figma 和网页不一样的地方。常见原因是网页本身的布局问题、某个颜色没用设计变量（报告里的「深色风险」），或者页面在组件上加了改外观的样式。
