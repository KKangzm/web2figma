# Web2Figma 使用指南

[返回首页](../README.md) · [English](guide.en.md)

[安装](#setup) · [页面导入](#import) · [网页采集](#capture) · [本机中转](#relay) · [组件同步](#library) · [网页分析](#site) · [常见问题](#faq)

<a id="setup"></a>

## 安装与更新

使用 Windows 10 或 11、Figma 桌面版和可编辑的设计文件。推荐克隆完整仓库或解压 GitHub 的源码包到固定、可信且可写的目录，例如 `D:\web2figma`。如果下载被系统拦截，先核实来源与文件内容。不要直接在压缩包里运行。

| 文件或目录 | 用途 |
| --- | --- |
| [figma-plugin](../figma-plugin/) | 从这里导入 `manifest.json` |
| [start-relay.cmd](../start-relay.cmd) 和 [relay.ps1](../relay.ps1) | 启动与运行本机中转 |
| [pages](../pages/) | 存放自己的页面文件和生成结果，默认无页面 |
| [tools](../tools/) | 客户端、网页导出、插件源码与 W2F 工具 |
| [docs](./) | 示例、组件规范、模板和校验规则 |
| [SKILL.md](../SKILL.md) 和 [AI_GUIDE.md](../AI_GUIDE.md) | 助手入口和操作说明 |

仓库内的 `web2figma.zip` 只包含基础 Skill、插件、中转和部分工具。以下示例以完整仓库为准。所有 PowerShell 命令均在仓库根目录执行。

1. 在设计文件里打开 **插件 → 开发 → 从清单导入插件…**，或按 `Ctrl + K` 搜索 `Import plugin from manifest`。选择 [manifest.json](../figma-plugin/manifest.json)。
2. 通过 **插件 → 开发 → web2figma** 运行，保持窗口打开。灰点表示只能手动导入，绿点表示中转已连接。
3. 同路径更新后关闭并重开插件。移动目录、改名或从旧插件 ID 升级时，先在 **Plugins → Development → Manage plugins in development** 移除旧条目，再从新位置导入。当前 ID 为 `w2f-local-relay`。

<a id="import"></a>

## 导入已有页面

点击「导入页面文件…」，选择 [cover.json](cover.json) 或 `pages` 中的页面文件。按住 Ctrl 可多选。只导入可信 JSON，插件也能执行脚本任务。普通页面文件包含 `frameName`、`tree`、`fonts`、`images`。导入前核对 `target`，它可以改变目标页面或放置位置。

普通画板默认向右排列。W2F 组件库和页面要放在同一 Figma 页面，多选时插件先处理组件库。使用真实页面名，例如 `首页.json`。

<a id="capture"></a>

## 从网页或本地 HTML 生成页面

在 Python 虚拟环境中安装依赖。建议使用 Python 3.10+，以下命令同时满足后面的 W2F 流程。若只采集普通网页，可省略 `jsonschema`。

```powershell
python -m pip install playwright pillow numpy jsonschema
python -m playwright install chromium
```

将网址换成有权访问的页面。采集器会使用独立的 Chromium，不继承登录状态。先检查 `FX_STAGE`，只使用审阅过的预操作脚本。每次使用新的输出目录，采集器会清空其 images 子目录。逐条执行，失败时停止。

```powershell
$run = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
python tools/extract.py "https://example.com" "$run/raw" 1440 900
python tools/build.py "$run/raw" "$run/build" "Home"
[IO.File]::Copy("$run/build/payload.json", "$PWD/pages/Home.json", $false)
```

同名文件已存在时，最后一步会停止。换一个文件名后再复制。将 `pages/Home.json` [导入插件](#import)，核对文字、图片和布局，复杂效果可能被栅格化。本地 HTML 可将网址换成 `([uri](Resolve-Path -LiteralPath "./index.html").Path).AbsoluteUri`。需要开发服务器的项目请使用实际服务地址。

<a id="relay"></a>

## 通过本机中转操作

双击 `start-relay.cmd`，并只在目标文件中运行一个插件实例。中转使用 `127.0.0.1:38765`，不需要 API 密钥。确保只有可信程序可以写入中转目录。AI 助手应使用同一目录。先检查状态。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 status
```

确认 `connected` 为 true、`busy` 为 false，文件、页面与 pageId 都正确，再运行只读检查，查看选区或前 50 个顶层节点。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 script scripts/inspect.js
```

每次只提交一个任务，核对结果中的 `ok` 和 `errors`。执行时保持 Figma 在前台，中转和插件窗口都要打开。中断后可能仍有排队任务，重试前核对任务 ID 和结果。用完关闭中转和插件。更多操作见[动作参考](../references/actions.md)。

<a id="library"></a>

## 从项目同步组件库

使用完整仓库和 Python 3.10+。先按[采集步骤](#capture)安装依赖。按 [W2F 组件开发规范](W2F组件开发规范.md)准备 `w2f/manifest.json`（[模板](w2f-manifest.template.json)）和 `/w2f/library` 组件展示页。启动开发服务器和[中转](#relay)。每个项目建议使用独立的 Figma 页面。

将示例路径和地址换成自己的值。先处理检查错误，再生成文件。

```powershell
$project = 'D:\Projects\shop'
$url = 'http://localhost:5173'
python tools/w2f_check.py $project --url $url
python tools/w2f.py all $project --url $url
```

在 `pages/<项目名>/` 找到 `组件库.json` 和页面 JSON。用插件多选导入，或按以下顺序分别执行命令。请使用实际项目名、页面名，每步确认成功再继续。最后一条命令会导出 Figma 画板与网页对比。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 import "pages/shop/组件库.json"
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 import "pages/shop/Home.json"
python tools/w2f.py verify $project --url $url
```

打开输出目录中的 `report/index.html` 查看截图差异和实例覆盖率。生成文件可重建，无需提交。

- **组件库**。检查变量集 `W2F Tokens · <项目名>`、`typography/` 和 `shadow/` 样式、组件变体、图标及浅深色预览。文字、图标和可选内容可成为组件属性。任意内容容器可能保留为普通画板。
- **页面**。按清单中的桌面、移动端等尺寸排列 Light / Dark 画板。深色画板切换变量模式。可用 `pages` 子命令的 `--page Home` 和 `--viewport desktop` 缩小范围。
- **更新**。修改组件或变量后执行 `python tools/w2f.py library $project --url $url`，重新导入组件库以更新实例。修改页面后执行 `python tools/w2f.py pages $project --url $url` 并重新导入页面，已有 W2F 画板会在原位替换。
- **限制**。同步是单向的，Figma 里的手工修改可能被覆盖。清单中移除的项目会标记为已废弃。层级发生变化时，图片或图标覆盖可能丢失，请检查导入提示，必要时重新导入对应页面。

<a id="site"></a>

## 从现有网站提炼组件

没有项目清单也能使用。先安装[采集依赖](#capture)，对允许采集的页面执行以下命令。默认分析浅色页面的一个尺寸，视口为 1920 × 1080。

```powershell
python tools/w2f.py site analyze --url https://example.com --name example --page-name Home
```

1. 在 `pages/example/candidates.html` 查看缩略图。默认寻找至少重复 3 次的结构，并过滤部分布局容器。文字、图片、可选区、嵌套实例和变体均为推断结果。常用色、圆角、阴影和字体可提炼为变量。
2. 在 `candidates.json` 确认英文 `name`、`include`、变体、插槽和变量名。简单网页可能没有候选组件。需要预操作时，采集阶段可传入带 `async def stage(pg)` 的可信 `--stage` 脚本。要调整阈值，可运行 `python tools/w2f.py site analyze --name example --reuse --min-count 4`，复用已有采集数据和取舍。
3. 执行下方第一条命令，在同一个 Figma 页面先导入 `组件库.json`，再导入 `Home.json`。保持插件和中转在线，再执行第二条命令。

```powershell
python tools/w2f.py site build --name example
python tools/w2f.py site verify --name example
```

生成和对比复用已采集的数据，报告在 `pages/example/report/index.html`。请人工检查 `::before`、`::after` 的背景图片和图标文字，它们可能缺失。边框三角形可能变成方块。

<a id="faq"></a>

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到「开发」或移动后打不开插件 | 在桌面版设计文件内按[安装与更新](#setup)重新导入。若菜单缺失，请核对组织权限。 |
| 一直显示「未连接本机中转」 | 检查中转窗口、端口 38765 和目录。只运行一个中转和一个插件实例。 |
| 缺少字体 | 查看完成提示中的替代字体，检查换行和文本宽度。中文可检查 Microsoft YaHei、PingFang SC 和 Noto Sans SC。 |
| 出现新文件夹 | `queue`、`running`、`results` 分别存放等待、执行中和已完成的任务。`status.json` 记录心跳。运行中不要删除，重启时未完成的任务可能重新排队。 |
| 导入慢、超时或提示 plugin last beat | 将 Figma 放到前台，检查 `results`，避免重复提交仍在执行的任务。 |
| 找不到组件库或缺少组件 | 确认页面相同，重新生成并先导入对应的 `组件库.json`。 |
| verify 报「需检查」 | 打开报告查看红框，检查布局、未绑定变量的颜色以及覆盖组件外观的样式。 |
