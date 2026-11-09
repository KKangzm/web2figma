# W2F 组件开发规范

> 给负责开发这个项目界面的 AI。
> 这个项目会用 Web2Figma 把网页的组件库和页面导入 Figma：组件库生成 Figma 组件，页面用这些组件的实例还原。导入工具只能识别符合本规范的代码。
> 规范中的“必须”是硬性要求，“建议”可以按项目情况取舍。

## 1. 开工前

1. **识别技术栈。** 读 `package.json`、`tailwind.config.*`、`components.json`、`vite.config.*` / `next.config.*` 和全局 CSS，确定框架、样式方案、UI 库和图标库，写进清单的 `project.stack`。第 7 节的示例按技术栈选用；没有对应示例时按第 6 节自己实现，生成的 DOM 属性必须一样。
2. **建立组件清单。** 在项目根目录新建 `w2f/` 文件夹，把 Web2Figma 提供的 `w2f-manifest.template.json` 复制为 `w2f/manifest.json`，填写项目信息。字段说明见第 14 节。
3. **先建设计变量和组件库，再写页面。**

## 2. 总规则

1. 页面必须只用组件库里的组件。需要新样式或新组件时，先加进组件库和清单，再在页面里使用。
2. 颜色、圆角、间距、阴影、字体必须使用设计变量，不能在组件和页面里写死数值。
3. 每个组件实例的最外层元素必须带 `data-w2f` 和 `data-w2f-v`。文字、图片、图标、嵌套组件的位置必须带 `data-w2f-slot`（第 6 节）。这些属性要在组件代码里统一实现，不要在页面里手写。
4. 在组件外层加 className 时，只能加布局类的（第 10 节），不能改颜色、字号、圆角、内边距等视觉样式。
5. 必须支持深色模式，并且只用清单里声明的方式切换（第 4 节）。
6. 必须提供组件库展示页 `/w2f/library`，展示清单里的每个样本（第 8 节）。
7. 必须支持采集模式 `?w2f=capture`（第 9 节）。
8. 组件、变体、属性、设计变量一律用英文命名，与代码保持一致。页面名称用页面的实际名称，可以是中文。
9. 改了组件、设计变量或页面，必须同步更新清单和展示页，并升级 `version`（第 12 节）。
10. 交付前按第 13 节的清单逐项自检。

## 3. 设计变量

- 所有设计变量都定义为 CSS 变量，放在 `:root`（浅色），深色的值放在深色主题的选择器里。
- 清单的 `tokens` 里登记每个变量的名称和对应的 CSS 变量名，不需要写取值，导入时会从页面上读。
- 分类和命名：

  | 分类 | 清单里的名称 | CSS 变量 |
  | --- | --- | --- |
  | 颜色 | `color/<语义名>`，比如 `color/primary`、`color/bg/surface`、`color/text/muted` | `--color-primary`、`--color-bg-surface` |
  | 圆角 | `radius/<名>`，比如 `radius/md` | `--radius-md` |
  | 间距 | `spacing/<名>`，比如 `spacing/4` | `--spacing-4` |
  | 阴影 | `shadow/<名>`，比如 `shadow/card` | `--shadow-card` |
  | 文字 | `typography/<名>`，比如 `typography/body` | 字体、字号、字重、行高四个变量，或一个工具类 |

- 颜色按用途命名，不按色值命名：用 `color/text/muted`，不用 `color/gray-500`。
- **Tailwind：** 主题颜色、圆角等要引用这些 CSS 变量（v4 写在 `@theme` 里，v3 在 config 里用 `var(--…)`）。不要用任意值写法，比如 `bg-[#4f46e5]`、`rounded-[7px]`。
  - Tailwind v4 的 `shadow-card` 这类阴影工具类会在构建时把阴影值写死，深色模式里覆盖 `--shadow-card` 不会生效。阴影要写成 `shadow-(--shadow-card)`，直接引用变量。
  - v4 的 `@theme` 要写成 `@theme static`，否则没用到的变量不会输出到 `:root`，导入工具读不到。

## 4. 深色模式

在清单 `themes.dark` 里声明切换方式，三选一：

| 方式 | 清单写法 | 含义 |
| --- | --- | --- |
| 类名 | `{ "method": "class", "selector": "html", "value": "dark" }` | 给 `<html>` 加上 `class="dark"` |
| 属性 | `{ "method": "attribute", "selector": "html", "name": "data-theme", "value": "dark" }` | 给 `<html>` 加上 `data-theme="dark"` |
| 系统设置 | `{ "method": "media" }` | 跟随 `prefers-color-scheme` |

导入工具会用声明的方式切换。切换后，所有组件和页面必须正确显示深色，不能有只适配了浅色的地方。

## 5. 组件

### 5.1 两类组件

| 类型 | 清单 `kind` | 适用 | 在 Figma 里 |
| --- | --- | --- | --- |
| 普通组件 | `component` | 内部结构固定：Button、Input、Badge、Avatar、Tabs、ToolCard | 组件和变体组 |
| 容器 | `container` | 里面可以放任意内容：Card、Dialog、Panel、Section | 绑定变量的普通画板 |

能做成普通组件的尽量做成普通组件。比如“卡片外壳 + 固定的内容排布”应该做成 `ToolCard`，不要只给一个通用 `Card` 让页面往里塞内容。

### 5.2 变体与状态

- 变体维度（`axes`）对应组件里影响外观的参数，比如 `variant`、`size`，名称和取值都与代码里的参数一致。
- 有状态的组件，加一个 `state` 维度，第一个值必须是 `default`。
  - `disabled`、`loading`、`selected`、`error`、`open` 这类由参数控制的状态，组件要能直接用参数渲染出来。
  - `hover`、`focus`、`focus-visible`、`active` 这类交互状态，写进 `pseudo` 列表。展示页只渲染默认状态的元素，导入工具会强制显示交互状态。
- 只影响有没有某个部分的参数（比如有没有图标），不要做成变体，做成可选插槽（5.3）。
- `specimens` 列出要生成的组合。组合少时可以写 `"all"`；组合多时只列出真正会用到的。不要让变体数量随维度相乘失控。

### 5.3 插槽

在清单 `slots` 里声明，组件里对应元素带 `data-w2f-slot="<名称>"`：

| 类型 | 用途 | 要求 |
| --- | --- | --- |
| `text` | 可替换的文字 | 元素里只放文字，不嵌套其他元素；需要富文本的地方不要声明成插槽。输入框的文字插槽直接放在 `<input>` / `<textarea>` 上：有值取值，没值取 placeholder |
| `image` | 可替换的图片 | 用 `<img>`，或带背景图的元素，尺寸固定 |
| `icon` | 可替换的图标 | 图标元素同时带 `data-w2f-icon="<图标名>"` |
| `instance` | 嵌套的其他组件 | 写明 `"component": "Avatar"`；元素本身就是那个组件的最外层 |

插槽加 `"optional": true` 表示可以没有。没有时元素不渲染，不要用隐藏的方式保留。

### 5.4 嵌套

组件里用到其他组件，就在 `uses` 里列出，并且直接使用那个组件，不要复制它的样式。

### 5.5 图标

- 全项目只用清单 `icons.library` 里声明的一个图标库。
- 图标不需要登记在 `components` 里，也不需要 `data-w2f`。只要每个图标元素都带 `data-w2f-icon="<图标名>"`，导入工具就会按实际用到的图标，自动生成 Figma 里的「Icon」组件集。
- 建议所有图标都通过一个统一的图标组件渲染，在那里加 `data-w2f-icon`（见第 7 节 React 示例）。

### 5.6 命名

- 组件名用 PascalCase，和代码里的组件名完全一致，比如 `Button`、`ToolCard`。
- 用 `group` 分组（比如 `Actions`、`Forms`、`Navigation`、`Data Display`），Figma 组件库按分组排列。
- 不要重命名已有组件。确实要改名时，新增一个组件，旧的标成 `"deprecated": true`。

## 6. DOM 标记

| 属性 | 放在哪 | 值 |
| --- | --- | --- |
| `data-w2f` | 每个组件实例（包括容器）的最外层元素 | 组件名，比如 `Button` |
| `data-w2f-v` | 同一个元素 | 所有变体维度的当前值，按清单顺序，`维度=值` 用逗号连接，不加空格：`variant=primary,size=md,state=default`。没有变体维度的组件不加这个属性 |
| `data-w2f-slot` | 插槽元素 | 插槽名，比如 `label` |
| `data-w2f-icon` | 任何图标元素，不管在不在组件里 | 图标名，和图标库里的名称一致，比如 `plus`、`chevron-right` |
| `data-w2f-specimen` | 展示页里每个样本外面的包裹层 | `<组件名>/<data-w2f-v 的内容>`，比如 `Button/variant=primary,size=md,state=hover`；没有变体维度的组件只写组件名，比如 `ToolCard` |

要求：

- 每个组件必须只有一个最外层元素（React 不要用 Fragment 作为外层，Vue 不要用多个根节点）。
- 标记属性在生产环境也保留。它们不影响样式和功能。
- `data-w2f-v` 里的值必须是清单里声明过的值。

## 7. 各技术栈的实现示例

### React / Next.js（含 shadcn/ui）

```tsx
// src/lib/w2f.ts
export function w2f(name: string, v?: Record<string, string | undefined>) {
  const attrs: Record<string, string> = { 'data-w2f': name };
  if (v) attrs['data-w2f-v'] = Object.entries(v).map(([k, x]) => `${k}=${x}`).join(',');
  return attrs;
}

// src/components/ui/button.tsx
export function Button({ variant = 'primary', size = 'md', disabled, loading, icon, children, className }: ButtonProps) {
  const state = disabled ? 'disabled' : loading ? 'loading' : 'default';
  return (
    <button
      {...w2f('Button', { variant, size, state })}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled}
    >
      {icon && <Icon name={icon} data-w2f-slot="icon" />}
      <span data-w2f-slot="label">{children}</span>
    </button>
  );
}

// src/components/ui/icon.tsx：所有图标都通过这个组件渲染
export function Icon({ name, ...rest }: { name: string } & React.SVGProps<SVGSVGElement>) {
  const C = icons[toPascal(name)];          // lucide-react 的图标表
  return <C data-w2f-icon={name} {...rest} />;
}
```

用 shadcn/ui 时，`cva` 里的 `variants` 就是清单的 `axes`，名称和取值保持一致。

### Vue / Nuxt

```vue
<script setup lang="ts">
const props = withDefaults(defineProps<{ variant?: 'primary' | 'outline'; size?: 'sm' | 'md'; disabled?: boolean }>(),
  { variant: 'primary', size: 'md' })
const w2fV = computed(() => `variant=${props.variant},size=${props.size},state=${props.disabled ? 'disabled' : 'default'}`)
</script>

<template>
  <button data-w2f="Button" :data-w2f-v="w2fV" :class="[base, variants[variant], sizes[size]]" :disabled="disabled">
    <span data-w2f-slot="label"><slot /></span>
  </button>
</template>
```

### Svelte / SvelteKit

```svelte
<script lang="ts">
  export let variant: 'primary' | 'outline' = 'primary';
  export let size: 'sm' | 'md' = 'md';
  export let disabled = false;
  $: w2fV = `variant=${variant},size=${size},state=${disabled ? 'disabled' : 'default'}`;
</script>

<button data-w2f="Button" data-w2f-v={w2fV} class="btn btn-{variant} btn-{size}" {disabled}>
  <span data-w2f-slot="label"><slot /></span>
</button>
```

### 原生 HTML / 模板引擎

直接在模板里写属性：

```html
<button data-w2f="Button" data-w2f-v="variant=primary,size=md,state=default" class="btn btn-primary btn-md">
  <span data-w2f-slot="label">新建</span>
</button>
```

## 8. 组件库展示页 `/w2f/library`

- 路径写在清单 `library.path`，默认 `/w2f/library`。
- 页面内容必须由清单生成：在代码里引入 `w2f/manifest.json`，遍历组件和 `specimens` 渲染。不要手写一份样本列表，避免和清单不一致。
- 每个样本外面包一层 `<div data-w2f-specimen="…">`，里面只放这一个组件实例。
  - 包裹层不能有影响组件的样式（内边距、背景、边框、缩放）。
  - 样本的名称、说明文字放在包裹层外面。
- 插槽用清单里的 `default` 内容。可选插槽渲染“有”的状态；“没有”的状态如果外观差别大，单独列一个样本。
- 交互状态（`pseudo` 里的状态）：每种状态单独渲染一个默认状态的实例，`data-w2f-specimen` 写上对应的 state，比如 `state=hover`。
- 容器类组件也要展示，放默认的示例内容。
- 展示页要在清单声明的每种尺寸下都能正常显示，并支持深色模式切换。
- 按 `group` 分区展示，方便人看，导入工具不依赖这里的排版。

## 9. 采集模式

导入工具采集页面时，会在网址后加 `?w2f=capture`，并在页面脚本运行前设置 `window.__W2F_CAPTURE__ = true`。两者任一成立，页面就必须：

1. 关闭所有动画、过渡、自动播放、轮播（停在第一张）。
2. 所有图片立即加载，不用懒加载，不显示骨架屏和加载动画。
3. 使用固定的示例数据：不随机、不依赖当前时间、不依赖登录状态。建议把示例数据放在项目里，比如 `src/w2f/fixtures/`。
4. 不显示 Cookie 提示、客服浮窗、广告、引导弹窗。
5. 需要操作才能看到的状态（弹窗、展开的菜单、下拉框），支持用网址参数直接打开，比如 `/settings?w2f=capture&w2f-state=dialog-open`，并在清单 `pages` 里登记这条路径。
6. 图片用项目里的本地资源或稳定的地址，不要依赖有防盗链、防爬限制的外部图片。

## 10. 页面开发

- 页面由组件拼成。页面自己的布局元素（区块、栅格、分栏）不需要打标记，但样式同样只能用设计变量。
- 给组件外层加的 className 只能是布局类：

  | 允许（Tailwind 举例） | 不允许 |
  | --- | --- |
  | 外边距 `m-*`；宽高 `w-*`、`h-*`、`min-*`、`max-*`；弹性和网格项 `flex-1`、`grow`、`shrink`、`basis-*`、`self-*`、`col-span-*`、`row-span-*`、`order-*`；定位 `absolute`、`relative`、`top-*`、`left-*`；响应式显示隐藏 `hidden`、`md:block` | 颜色 `bg-*`、`text-*`；字体 `font-*`；边框 `border-*`；圆角 `rounded-*`；阴影 `shadow-*`、`ring-*`；内边距 `p-*`；透明度 `opacity-*`；行内 `style` 改视觉样式 |

  不用 Tailwind 的项目同理：只能改元素在父级里的位置和尺寸，不能改它自己的外观。
- 某个组件在页面上需要不同的外观时，给组件加一个变体，不要在页面上覆盖样式。
- 布局类只用来摆放组件，不要无意中把组件拉变形。常见的坑：在纵向排列的容器（比如移动端改成 `flex-col` 的行）里给组件加 `flex-1`，会把它的高度压成内容高度。需要时用响应式前缀取消，比如 `flex-1 max-md:flex-none`。Figma 会按网页的实际尺寸还原组件，所以网页变形了，Figma 里也会跟着变形。
- 每个要导入的页面都登记在清单 `pages` 里。`name` 用页面的实际名称，会成为 Figma 画板名。

## 11. 多尺寸（桌面 / 移动端）

- 在清单 `viewports` 里声明支持的尺寸，比如 `desktop`（1440 宽）和 `mobile`（390 宽）。页面在 `pages[].viewports` 里写要导入哪些尺寸。
- 组件在不同尺寸下的差异，用 CSS 媒体查询或容器查询实现，组件名和变体不变。
- 如果某个组件在移动端完全是另一种东西（比如桌面顶部导航和移动端底部标签栏），就做成两个组件（`NavBar`、`MobileTabBar`），页面上用响应式显示隐藏切换。

## 12. 修改与版本

- `version` 用语义化版本号：
  - 只改样式、不改清单结构时，升修订号；
  - 新增组件、变体、插槽时，升次版本号；
  - 删除或重命名时，升主版本号。
- 删除组件或变体值之前，先标 `"deprecated": true`，至少保留一个版本。Figma 里已经用到它的地方会被标出来，而不是直接坏掉。
- 每次修改后，检查展示页、清单和代码三者一致。

## 13. 交付前自检

能拿到 Web2Figma 工具包时，先运行检查工具，它会自动检查下面大部分项目：

```powershell
# 在 Web2Figma 文件夹里执行；<项目目录> 是这个项目的根目录，--url 是开发服务器地址
python tools\w2f_check.py <项目目录> --url http://localhost:5173
```

有错误时退出码为 1，按提示修改后重新运行，直到没有错误。警告也要逐条看，确认是有意为之。

清单可以加一行 `"$schema"` 指向 Web2Figma 的 `docs/w2f-manifest.schema.json`，编辑器会直接提示格式错误。

- [ ] `w2f/manifest.json` 是合法 JSON，字段符合第 14 节。
- [ ] `project.stack` 和实际技术栈一致。
- [ ] 页面和展示页里出现的每个 `data-w2f` 组件名都在清单里，反过来清单里的每个组件都在展示页里。
- [ ] 每个 `data-w2f-v` 包含该组件所有维度，取值都已在清单声明。
- [ ] 每个插槽元素都带 `data-w2f-slot`，文字插槽里只有文字。
- [ ] 每个图标都带 `data-w2f-icon`。
- [ ] 组件和页面代码里没有写死的颜色（`#xxxxxx`、`rgb(…)`）、没有 Tailwind 任意值（`[…]`）。设计变量定义处除外。
- [ ] 组件外层没有不允许的 className 和行内样式。
- [ ] `/w2f/library` 能打开，每个样本都有 `data-w2f-specimen`。
- [ ] 按清单声明的方式切到深色，展示页和所有页面显示正常。
- [ ] 在清单声明的每种尺寸下，展示页和页面显示正常。
- [ ] 带 `?w2f=capture` 打开时，没有动画、没有懒加载、没有弹窗，内容每次都一样。
- [ ] 清单 `pages` 列出了所有要导入的页面和状态。
- [ ] 修改过的话，`version` 已升级。

## 14. 清单字段说明

模板见 `w2f-manifest.template.json`。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `w2f` | 是 | 规范版本，目前是 `1` |
| `version` | 是 | 组件库版本，语义化版本号 |
| `project.name` | 是 | 项目英文名，用作 Figma 里 Section 和变量集的名称 |
| `project.stack` | 是 | `framework`、`styling`、`uiLibrary`、`icons`，没有的填 `"none"` |
| `viewports` | 是 | 尺寸表，键是名称（`desktop`、`mobile`），值是 `width`、`height`，移动端加 `"mobile": true` |
| `themes.default` | 是 | 默认主题，`"light"` |
| `themes.dark` | 是 | 深色切换方式，见第 4 节 |
| `fonts` | 是 | 用到的字体名称列表。Figma 需要设计师本机装有这些字体 |
| `icons.library` | 是 | 图标库名称，比如 `lucide`；没有图标填 `"none"` |
| `tokens` | 是 | 按分类（`color`、`radius`、`spacing`、`shadow`、`typography`）登记，见第 3 节。每项写 `css`（CSS 变量名），`typography` 每项写 `fontFamily`、`fontSize`、`fontWeight`、`lineHeight` 四个 CSS 变量 |
| `library.path` | 是 | 展示页路径，默认 `/w2f/library` |
| `components[].name` | 是 | 组件名，与代码一致 |
| `components[].kind` | 是 | `component` 或 `container` |
| `components[].group` | 是 | 分组名 |
| `components[].description` | 建议 | 一句话说明，会写进 Figma 组件说明 |
| `components[].axes` | 否 | 变体维度：`{ "variant": ["primary", "outline"], "size": ["sm", "md"] }` |
| `components[].pseudo` | 否 | 交互状态列表，可选 `hover`、`focus`、`focus-visible`、`focus-within`、`active`。这些值也要出现在 `axes.state` 里。输入框这类外层包着 `<input>` 的组件，聚焦状态用 `focus-within` |
| `components[].specimens` | 有 `axes` 时必填 | `"all"`，或组合列表 `[{ "variant": "primary", "size": "md", "state": "default" }]` |
| `components[].slots` | 否 | 插槽：`{ "label": { "type": "text", "default": "Button" }, "icon": { "type": "icon", "optional": true, "default": "plus" } }` |
| `components[].uses` | 否 | 用到的其他组件名 |
| `components[].deprecated` | 否 | `true` 表示已废弃 |
| `pages[].name` | 是 | 页面实际名称，作为 Figma 画板名 |
| `pages[].path` | 是 | 页面路径，可以带状态参数 |
| `pages[].viewports` | 是 | 要导入的尺寸，取自 `viewports` 的键 |
| `pages[].themes` | 否 | 默认 `["light", "dark"]` |
