<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img src="docs/images/banner.png" width="100%" alt="Web2Figma">
  </picture>
</h1>

<p align="center"><strong>把网页变成可编辑的 Figma 画板，用 AI 批量改图层，或从代码同步组件库。</strong></p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp;&nbsp; / &nbsp;&nbsp;
  <a href="#start">快速开始</a> · <a href="#ai">连接 AI</a> · <a href="docs/guide.md">完整指南</a>
</p>

## 你想做什么？

| 任务 | 从这里开始 | 需要什么 |
| --- | --- | --- |
| 导入现成页面，编辑文字和图片 | [试用封面样例](#start) | Figma 桌面版和插件 |
| 把网址或本地 HTML 转成画板 | [生成页面文件](docs/guide.md#capture) | Python 和 Chromium |
| 检查选区、复制画板、批量改图 | [连接 AI 助手](#ai) | 本机中转和可访问本地文件的助手 |
| 从代码同步组件、变量和浅深色页面 | [同步项目组件库](docs/guide.md#library) | 完整仓库、Python 和项目清单 |
| 从已有网页提炼重复组件 | [分析网站](docs/guide.md#site) | 完整仓库、Python 和人工确认 |

<a id="start"></a>

## 快速开始

在 **Windows 10 / 11** 上打开 Figma 桌面版，进入一个有编辑权限的设计文件。第一次试用只需插件和示例文件，无需启动中转、安装 Node.js 或 Python。

1. **获取完整仓库**。在 GitHub 选择 **Code → Download ZIP**，解压到固定目录，或用 Git 克隆。仓库内的 `web2figma.zip` 是精简包，不含本页示例和 W2F 组件工具。
2. **安装插件**。在设计文件中选择 **插件 → 开发 → 从清单导入插件…**，打开 [figma-plugin/manifest.json](figma-plugin/manifest.json)。
3. **导入封面**。运行 **插件 → 开发 → web2figma**，点击「导入页面文件…」，选择 [docs/cover.json](docs/cover.json)。灰色的中转状态不影响手动导入。

画布上会出现 **Web2Figma · Cover**。双击 `Title` 改成你的项目名，再移动 `Illustration`。这张简化版封面包含 7 个独立图层，插画本身是位图。

> 只导入可信文件。插件也能执行带脚本的任务 JSON。普通页面每次导入都会新建画板，建议先在空白页试用。

<a id="ai"></a>

## 连接 AI 助手

双击 `start-relay.cmd`，只在目标文件中运行一个插件实例。等绿点显示「已连接，等待任务」后，让助手打开同一个目录，加载 [SKILL.md](SKILL.md)，然后试试这句话。

> 使用 $web2figma，先确认当前文件和页面，再列出选中画板里的文字图层及其 ID。只读，不修改设计稿。

核对结果后，可以继续说「复制选中的封面，把副本的标题改成 Studio，保留原画板」。保持中转和插件窗口开启，执行时将 Figma 放在前台。用完关闭两者。

## 继续使用

- [安装、迁移和常见问题](docs/guide.md#faq) · [命令与用法](docs/guide.md#relay) · [AI 协作指南](AI_GUIDE.md)
- [W2F 组件开发规范](docs/W2F组件开发规范.md) · [清单模板](docs/w2f-manifest.template.json) · [校验规则](docs/w2f-manifest.schema.json)

组件库从代码单向同步到 Figma。重新导入可能覆盖手动修改，更新前请先阅读[同步注意事项](docs/guide.md#library)。
