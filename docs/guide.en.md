# Web2Figma user guide

[Back to README](../README.en.md) · [简体中文](guide.md)

[Setup](#setup) · [Import](#import) · [Capture](#capture) · [Relay](#relay) · [Library sync](#library) · [Site analysis](#site) · [Troubleshooting](#faq)

<a id="setup"></a>

## Install and update

Use Windows 10 or 11, Figma desktop and an editable design file. Clone the repository or extract the GitHub source archive to a permanent, trusted, writable folder such as `D:\web2figma`. If Windows blocks the download, verify its source and contents first. Extract before running anything.

| File or folder | Purpose |
| --- | --- |
| [figma-plugin](../figma-plugin/) | Contains the plugin manifest |
| [start-relay.cmd](../start-relay.cmd) and [relay.ps1](../relay.ps1) | Launch and run the local relay |
| [pages](../pages/) | Your page files and generated results, initially empty |
| [tools](../tools/) | Clients, capture tools, plugin sources and W2F tools |
| [docs](./) | Sample, component spec, template and schema |
| [SKILL.md](../SKILL.md) and [AI_GUIDE.md](../AI_GUIDE.md) | Assistant instructions in Chinese |

The bundled `web2figma.zip` contains the core skill, plugin, relay and a subset of the tools. The examples below assume the complete repository. Run all PowerShell commands from its root.

1. Inside a design file, choose **Plugins → Development → Import plugin from manifest…** or press `Ctrl + K` and search for `Import plugin from manifest`. Select [manifest.json](../figma-plugin/manifest.json).
2. Run **Plugins → Development → web2figma** and leave its window open. Gray means manual import is available. Green means the relay is connected.
3. After updating in place, close and reopen the plugin. If you moved or renamed the folder or upgraded from an older plugin ID, remove the old entry under **Plugins → Development → Manage plugins in development** and import from the new location. The current ID is `w2f-local-relay`.

<a id="import"></a>

## Import existing pages

Click **导入页面文件…** (Import page files) and pick [cover.json](cover.json) or your files under `pages`. Hold Ctrl to select several. Use trusted JSON only, as the plugin also runs script jobs. Ordinary page payloads include `frameName`, `tree`, `fonts` and `images`. Check `target` before importing because it can change the destination page or placement.

Ordinary frames appear to the right by default. Keep a W2F library and its pages on the same Figma page. The plugin imports the library first in a multi-selection. Use actual page names such as `首页.json`.

<a id="capture"></a>

## Capture a URL or local HTML

Install the dependencies in a virtual environment. Python 3.10+ is recommended for the complete workflow including W2F. For basic capture, you can omit `jsonschema`.

```powershell
python -m pip install playwright pillow numpy jsonschema
python -m playwright install chromium
```

Replace the URL with a page you are allowed to access. Capture uses an independent Chromium session without your existing login. Check `FX_STAGE` and use only reviewed staging scripts. Use a fresh output folder each time because capture clears its images subfolder. Run one command at a time and stop on failure.

```powershell
$run = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
python tools/extract.py "https://example.com" "$run/raw" 1440 900
python tools/build.py "$run/raw" "$run/build" "Home"
[IO.File]::Copy("$run/build/payload.json", "$PWD/pages/Home.json", $false)
```

The copy refuses to overwrite an existing file. Choose another filename if needed. [Import](#import) `pages/Home.json` and check text, images and layout. Complex effects may be rasterized. For local HTML, replace the URL with `([uri](Resolve-Path -LiteralPath "./index.html").Path).AbsoluteUri`. Use the actual development URL if the page needs a server.

<a id="relay"></a>

## Use the local relay

Double-click `start-relay.cmd` and run a single plugin instance in the target file. The relay uses `127.0.0.1:38765` and needs no API key. Only trusted programs should be able to write to the relay folder. Point the assistant at that same folder. Start with a status check.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 status
```

Confirm that `connected` is true, `busy` is false and the file, page and pageId match. This read-only check lists the selection or up to 50 top-level nodes.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 script scripts/inspect.js
```

Submit one job at a time and inspect `ok` and `errors` in the result. Keep Figma in the foreground with both windows open. Jobs can remain queued across interruptions, so check job IDs and results before retrying. Close the relay and plugin when done. See the [action reference in Chinese](../references/actions.md).

<a id="library"></a>

## Sync a project library

Use the full repository and Python 3.10+. Install the [capture dependencies](#capture). Follow the [W2F spec in Chinese](W2F组件开发规范.md) to create `w2f/manifest.json` from the [template](w2f-manifest.template.json) and a component gallery at `/w2f/library`. Start your development server and the [relay](#relay). Give each project its own Figma page.

Replace the example folder and URL. Fix any check errors before generating files.

```powershell
$project = 'D:\Projects\shop'
$url = 'http://localhost:5173'
python tools/w2f_check.py $project --url $url
python tools/w2f.py all $project --url $url
```

Find `组件库.json` and the page JSON files under `pages/<project>/`. Import them together in the plugin or use the first two commands below in order. Replace the folder and filenames with the generated names and confirm each result. The last command compares exported Figma frames against the web page.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 import "pages/shop/组件库.json"
powershell -NoProfile -ExecutionPolicy Bypass -File tools/relay_client.ps1 import "pages/shop/Home.json"
python tools/w2f.py verify $project --url $url
```

Open `report/index.html` in the output folder to inspect visual differences and instance coverage. Generated files can be rebuilt and do not need to be committed.

- **Library.** Look for `W2F Tokens · <project>`, `typography/` and `shadow/` styles, variants, icons and light/dark previews. Text, icons and optional content can become component properties. Free-form containers may remain plain frames.
- **Pages.** Look for Light and Dark frames for each declared viewport, such as desktop and mobile. Dark frames switch variable modes. Narrow the `pages` command with `--page Home` or `--viewport desktop`.
- **Updates.** After component or token changes, run `python tools/w2f.py library $project --url $url` and reimport the library to refresh instances. For page changes, run `python tools/w2f.py pages $project --url $url` and reimport the pages. Existing W2F frames are replaced in place.
- **Limits.** Sync goes one way. Manual Figma changes can be overwritten. Removed entries are marked deprecated. Layer structure changes can reset image or icon overrides. Check import messages and reimport affected pages if needed.

<a id="site"></a>

## Find components on an existing site

This workflow needs no project manifest. Install the [capture dependencies](#capture) and analyze a page you have permission to capture. The default is a single light layout with a 1920 × 1080 viewport.

```powershell
python tools/w2f.py site analyze --url https://example.com --name example --page-name Home
```

1. Review thumbnails in `pages/example/candidates.html`. The default threshold is three occurrences, with some layout wrappers filtered out. Text, images, optional parts, nested instances and variants are inferred. Common colors, radii, shadows and type styles can become tokens.
2. In `candidates.json` review each English `name`, `include` flag, variant, slot and token name. Simple sites may yield no candidates. For pre-capture interactions, pass a trusted `--stage` script defining `async def stage(pg)`. To change the threshold, run `python tools/w2f.py site analyze --name example --reuse --min-count 4` to reuse the capture and previous decisions.
3. Run the first command below. Import `组件库.json` and then `Home.json` on the same Figma page. With the plugin and relay connected, run the second command.

```powershell
python tools/w2f.py site build --name example
python tools/w2f.py site verify --name example
```

Build and verification use the saved capture. Open `pages/example/report/index.html`. Check background images and icon text in `::before` and `::after` manually, as they may be missing. CSS border triangles can become squares.

<a id="faq"></a>

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Missing Development menu or a moved plugin | Open a design file in the desktop app and follow [setup](#setup) again. Check organization permissions if the menu is missing. |
| 未连接本机中转 (disconnected) | Check the relay window, port 38765 and folder. Run one relay and one plugin instance. |
| Missing fonts | Check the substitutions in the completion message, wrapping and text width. For Chinese, check Microsoft YaHei, PingFang SC and Noto Sans SC. |
| New runtime files | `queue`, `running` and `results` hold pending, active and finished jobs. `status.json` holds the heartbeat. Leave them in place while running. A restart can requeue unfinished jobs. |
| Slow imports, timeout or plugin last beat warning | Bring Figma to the foreground and check `results` before retrying. A timed-out job may still be running. |
| Missing library or component | Make sure you are on the same page. Regenerate and import the corresponding `组件库.json` first. |
| verify reports 需检查 (review needed) | Inspect red boxes in the report. Check layout, unbound colors and styles overriding the component. |
