# web2figma 直接调用

在包根目录运行。先用 python tools/relay_client.py status . 获取 file、pageId，确认只有目标插件在线。以下每行是一个独立请求，替换示例参数后将其中一行存为 request.json，执行以下命令。

```powershell
python scripts/run.py request.json
```

标准输出为 UTF-8 JSON。成功时读取 ok、jobId 和 value，失败时查看 message 或 status。任务 ID 也会发到标准错误。每次执行都会重新检查心跳，并在插件中复核文件名和页面 ID。同名文件仍可能混淆，保持单一插件实例。不要重放超时的写入。

## 读取与创建

```jsonl
{"action":"inspect","file":"商城","pageId":"0:1"}
{"action":"inspect","file":"商城","pageId":"0:1","id":"1:2","offset":0}
{"action":"frame","file":"商城","pageId":"0:1","name":"结算页","width":1440,"height":960}
{"action":"clone","file":"商城","pageId":"0:1","id":"1:2","name":"首页英文版"}
{"action":"preview","file":"商城","pageId":"0:1","id":"1:2","scale":0.5}
```

inspect 返回指定节点和直接子层，省略 id 从页面开始。每次最多 100 个，按 count 递增 offset，按 nid 下钻。可读文字、字体、字号、首个填充、尺寸和布局等摘要。混合字体或多重填充需要另写脚本。仅需当前选区时调用 scripts/inspect.js。

frame 创建空白画板，clone 复制当前页顶层画板，均放到右侧并拒绝同名。用返回的 nid 重新读取新画板，再编辑副本内的节点。preview 把 PNG 存到中转目录 results 下，value 是文件路径。可逐个导出并使用视觉工具核对实际渲染。

## 批量修改

```json
{"action":"edit","file":"商城","pageId":"0:1","apply":false,"changes":[
  {"id":"1:3","beforeName":"标题","beforeText":"首页","set":{"characters":"Home","name":"主标题"}},
  {"id":"1:4","beforeName":"按钮","set":{"fill":"#0066FF","cornerRadius":12,"x":32,"y":80}}
]}
```

一次 1 到 100 个不同节点。beforeName 必填，改文字时还要 beforeText。支持 name、characters、visible、x、y、cornerRadius、fill 或 imageHash。fill 用六位十六进制颜色，imageHash 用当前文件已有图片的 hash，两者均会替换全部填充。坐标相对父容器，自动布局可能重排。仅使用目标图层支持的属性。

apply 省略或为 false 只检查目标和参数。核对 targets 后在已授权范围内改为 true 执行，再读回并预览。锁定节点及其子层会被拒绝。预检不能预测所有 Figma 限制，执行失败可能部分生效。复杂改动用 SKILL.md 的 script 接口。

## 项目专用拼装

```json
{"action":"asset-center","file":"商城","pageId":"0:1"}
```

此请求直接执行 tools/build_asset_center.js。仅适用于原项目的六个顶层画板，名称分别以「资源库」「首页」「作者主页」「AI生图」「AI角色模型」「AI 3D场景」开头，统一后缀为「 · 1920 · 浅色」。需匹配原图层结构和素材，先检查名称唯一、图层完整、资源库右侧有空位。已有同名资产中心时停止。其他设计用 clone 后按实际图层修改。

## Tools

### 网页状态预处理

默认不设 FX_STAGE。以下示例在新目录提取，随后按 SKILL.md 的 build.py 流程生成页面。将 $url 设为实际资源库网址。用完恢复原变量。

```powershell
$run = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$previous = $env:FX_STAGE
try {
  $env:FX_STAGE = (Resolve-Path tools/stage_resources.py).Path
  python tools/extract.py $url "$run/raw" 1920 1080
  if ($LASTEXITCODE) { throw "提取失败" }
} finally { $env:FX_STAGE = $previous }
```

| tools 下的脚本 | 使用条件 |
|---|---|
| stage_resources.py | 展开资源库页面高度，按 1920 宽处理 |
| stage_author.py | 调用原站 window.YDLCraft 打开指定作者主页，可用 W2F_CRAFT_API 指向可信站点对象 |
| stage_gen.py | 操作原站示例和生成按钮，填充生图历史 |
| stage_role.py | 操作预览及模型生成按钮，W2F_MATERIALS 指定角色素材根目录 |
| stage_scene.py | 自动发送多条场景提示并切回指定会话 |

这些脚本依赖特定站点、元素和素材，包内不含原站或用户素材。后三个会触发网页操作，可能调用外部服务或消耗额度。只在用户明确指定并授权相应服务与操作时执行。普通站点可自写 async def stage(pg) 控制 Playwright 页面。

### 离线测试与重建

仅需模拟时无需启动中转。在全新临时目录中编译任务并交给 Node 模拟器。默认模拟文件为「26年下半年模版设计」，页面 ID 为 0:1，已有画板 ID 为 1:1，名称为 Existing。使用这些参数创建测试用 request.json。

```powershell
$testDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$prior = $env:RELAY_JOB
try {
  $env:RELAY_JOB = Join-Path $testDir.FullName "job.json"
  python scripts/run.py request.json --offline $env:RELAY_JOB
  if ($LASTEXITCODE) { throw "任务生成失败" }
  node tools/mock_figma.js figma-plugin/code.js "$testDir/out.json" FRAME
} finally { $env:RELAY_JOB = $prior }
```

检查 out.json 中 res.result.ok、value 和 problems。模拟器只覆盖部分 API，无法验证实际渲染。也可直接将 RELAY_JOB 指向可信的完整 import 或 script 任务。目标类型支持 FRAME、SECTION、PAGE、FRAME2、NESTED。仅运行可信代码。

修改插件时编辑 tools/plugin_runtime.js、tools/relay_main.js 和 tools/ui.html。以下命令分别重建插件和重新打包，都会更新对应产物。重建后重新打开插件。

```powershell
python tools/make_relay.py tools/plugin_runtime.js tools figma-plugin
python tools/package_skill.py
```
