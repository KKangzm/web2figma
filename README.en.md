<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img src="docs/images/banner.png" width="100%" alt="Web2Figma">
  </picture>
</h1>

<p align="center"><strong>Turn web pages into editable Figma frames, batch-edit layers with AI, or sync components from code.</strong></p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp;&nbsp; / &nbsp;&nbsp;
  <a href="#start">Quick start</a> · <a href="#ai">Connect AI</a> · <a href="docs/guide.en.md">Full guide</a>
</p>

## What do you want to do?

| Task | Start here | Requirements |
| --- | --- | --- |
| Import a page and edit its text and images | [Try the sample cover](#start) | Figma desktop and the plugin |
| Turn a URL or local HTML into a frame | [Capture a page](docs/guide.en.md#capture) | Python and Chromium |
| Inspect selections, duplicate frames or edit layers in bulk | [Connect an AI assistant](#ai) | Local relay and an assistant with local file access |
| Sync components, variables and light/dark layouts from code | [Sync a project library](docs/guide.en.md#library) | Full repository, Python and a project manifest |
| Find reusable components on an existing site | [Analyze a site](docs/guide.en.md#site) | Full repository, Python and manual review |

<a id="start"></a>

## Quick start

On **Windows 10 or 11**, open an editable design file in Figma desktop. The sample only needs the plugin and the example file. You can leave the relay off and skip Node.js and Python.

1. **Get the full repository.** Choose **Code → Download ZIP** on GitHub and extract to a permanent folder, or clone the repository. The smaller `web2figma.zip` inside it omits the sample and W2F component tools.
2. **Install the plugin.** In the design file, choose **Plugins → Development → Import plugin from manifest…** and open [figma-plugin/manifest.json](figma-plugin/manifest.json).
3. **Import the cover.** Run **Plugins → Development → web2figma**. Click **导入页面文件…** (Import page files) and select [docs/cover.json](docs/cover.json). A gray relay indicator is fine for manual imports.

Look for **Web2Figma · Cover** on the canvas. Double-click `Title` to rename the project and move `Illustration`. This simplified cover has seven separate layers, including one bitmap illustration.

> Import trusted files only. The plugin can also execute script jobs supplied as JSON. Each ordinary page import creates a new frame. Try it on an empty page first.

<a id="ai"></a>

## Connect an AI assistant

Double-click `start-relay.cmd` and run one plugin instance in the target file. When the green indicator reads **已连接，等待任务** (connected and ready), open the same folder in your assistant, load [SKILL.md](SKILL.md) and try this prompt.

> Use $web2figma to confirm the current file and page, then list the text layers and their IDs inside the selected frame. Keep the design unchanged.

After checking the result, try “Duplicate the selected cover and change the title on the copy to Studio. Keep the original intact.” Leave the relay and plugin open, keep Figma in the foreground during jobs and close both tools when done.

## Further reading

- [Setup, moving the plugin and troubleshooting](docs/guide.en.md#faq) · [Commands and usage](docs/guide.en.md#relay) · [AI guide in Chinese](AI_GUIDE.md)
- [W2F component spec in Chinese](docs/W2F组件开发规范.md) · [Manifest template](docs/w2f-manifest.template.json) · [Validation schema](docs/w2f-manifest.schema.json)

Component updates flow from code to Figma. Reimporting can overwrite manual changes. Review the [sync precautions](docs/guide.en.md#library) before updating.
