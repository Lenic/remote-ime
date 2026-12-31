# server/web

服务端提供的网页：macOS 客户端的候选条，和用浏览器打开的设置页、远程打字的网页。候选条的文件原样发给客户端；后两个用 React + TypeScript 和 shadcn/ui 写，由 Vite 打包，`pnpm server` 启动时自动做。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 现行：候选条；远程打字；设置页的登录、配置、用户词库、应用、网站和终端、备份到 R2、导出和导入 |
| 本文职责 | 网页的文件怎么分、设置页怎么构建、怎么改、怎么加 shadcn/ui 的组件 |
| 细节去向 | 设置页的接口和设计选择见[架构方案](../../docs/architecture.md) 3.3，远程打字见 3.4、3.5，安全见 7.1 |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-21 | 候选条 |
| 2026-12-22 | 设置页的登录和配置：写明不打包怎么加载、怎么改 |
| 2026-12-23 | 候选条的皮肤：加第 5 节 |
| 2026-12-23 | 候选条的文件改成服务端启动时读好，“简洁”并进 `bar.html`：改第 4、5 节 |
| 2026-12-23 | 设置页加应用、网站的中英状态和终端名单（`apps.js`） |
| 2026-12-23 | 设置页加用户词库（`words.js`）、导出和导入（`transfer.js`） |
| 2026-12-23 | 设置页加备份到 R2（`cloud.js`） |
| 2026-12-23 | 候选条加液态玻璃皮肤（`glass.css`）：第 5 节写叠在别的皮肤上的写法 |
| 2026-12-24 | 设置页从 Preact + htm 换成 React + TypeScript + Vite（Lenic 定，取代 2026-12-22 定的不打包）：第 1–3 节重写 |
| 2026-12-24 | 设置页用 shadcn/ui 重做、分成五个 Tab（Lenic 定）：改第 1–3 节，加第 6 节 |
| 2026-12-25 | 候选条限宽：第 4 节写外壳交哪几个数，第 5 节加 `.more` |
| 2026-12-27 | 候选条分成几块，中间画线：第 5 节加 `.fix`、`.rule` |
| 2026-12-29 | 设置页加整句小模型（`rerank.tsx`） |
| 2026-12-30 | 段太长时露出来的部分正好占满一行：改第 4 节“限宽” |
| 2026-12-30 | 第 1 节补上局域网连接的三个文件（`remote.tsx`、`roundtrip.tsx`、`measure.ts`） |
| 2026-12-31 | 加远程打字的网页（`typing.html`）：第 1、3 节 |
| 2026-12-31 | 远程打字：macOS 客户端接管按键时网页写明白（架构方案 3.5） |

## 目录

- [1. 文件](#1-文件)
- [2. 设置页怎么构建](#2-设置页怎么构建)
- [3. 怎么改设置页](#3-怎么改设置页)
- [4. 候选条](#4-候选条)
- [5. 加一套皮肤](#5-加一套皮肤)
- [6. shadcn/ui 的组件](#6-shadcnui-的组件)

## 1. 文件

```text
server/web/
├── settings.html      设置页的外壳，也是构建的入口
├── typing.html        远程打字的网页的外壳，另一个入口；和设置页共用 settings/ 里的样式和组件
├── settings/
│   ├── main.tsx       把页面画进外壳里
│   ├── app.tsx        没登录显示登录框，登录了显示设置；取数据、存数据
│   ├── tabs.tsx       有哪几个 Tab、每个 Tab 里放哪几块
│   ├── config.tsx     各项配置：显示、输入、按键、连接，怎么说明
│   ├── shuangpin.tsx  双拼方案：选内置的，或者写自己的布局
│   ├── rerank.tsx     整句小模型：最多等多久、占多少内存、花了多久
│   ├── remote.tsx     局域网连接的地址和证书指纹
│   ├── roundtrip.tsx  “量一下来回”：从这台设备打字，网络要多久
│   ├── measure.ts     怎么量、怎么把数字变成一句话
│   ├── apps.tsx       应用和网站的中英状态、始终用普通模式的应用
│   ├── words.tsx      用户词库：查、删、恢复
│   ├── cloud.tsx      备份到 R2、和别的电脑合并词库
│   ├── transfer.tsx   导出和导入
│   ├── login.tsx      登录框，两个页面共用
│   ├── typing.tsx     远程打字的网页：选设备的下拉框、收键的框
│   ├── typing-keys.ts 怎么把浏览器的按键写成键位表的写法
│   ├── typing-link.ts 和服务端的连接：登录了没有、断线重连
│   ├── fields.tsx     一行一行的控件：开关、几选一（按钮、下拉框）、多选、文字、数字
│   ├── section.tsx    一块设置的外壳，和各块共用的小东西
│   ├── page.ts        各块共用的类型
│   ├── api.ts         和服务端说话：每个接口一个函数
│   ├── style.css      颜色（浅色、深色各一套）和整页的底子
│   ├── shadcn.css     ui/ 里的组件要用的几个 Tailwind 变体
│   └── ui/            shadcn/ui 的组件，命令生成的，见第 6 节
├── components.json    shadcn/ui 的设置：生成的组件放哪、用哪套样子
├── vite.config.ts     设置页的构建和开发服务器
├── package.json       设置页的依赖：React、Base UI、Tailwind、Vite
├── dist/              构建出来的设置页，不进 git
├── bar.html           候选条，里面带着“简洁”皮肤
├── bar-render.js      候选条的画法
└── skins/
    ├── macos.css      照 macOS 27 自带的输入法
    └── glass.css      液态玻璃，叠在 macos.css 上面
```

## 2. 设置页怎么构建

浏览器不认 TypeScript 和 JSX，也找不到 `node_modules` 里的包，所以要先由 [Vite](https://vite.dev) 翻译、合成一个 JS 文件和一个 CSS 文件。

平时不用管它：`pnpm server` 启动时，设置页的源码变了就自动构建，没变就用上次的。

- **怎么算变了**：`server/web/` 下和设置页有关的文件、锁文件、公用的 TypeScript 设置合起来算一个哈希，构建结果放在 `dist/<哈希>/`。有这个目录就是构建过。
- **不耽误打字**：服务端先开始监听，再在另一个进程里构建，不到一秒；这时打开设置页会等它做完。
- **没构建成**：输入法照常能用。终端里和设置页的地址上都写着原因，改好了刷新页面就会重新构建，不用重启服务端。
- **构建好的一整套读进内存**：更新了代码、服务端还没重启时，照发启动时的那一套，不会新旧掺着发。
- **只发构建出来的文件**：名单就是 `dist/<哈希>/` 里有的，不按地址去读磁盘。

代码在 `server/src/net/settings-page.ts`。想单独构建一次看看有没有错，跑 `pnpm --filter @remote-ime/web build`，结果在 `dist/manual/`，服务端不用它。

服务端给设置页定了严格的内容安全策略（`server/src/net/web.ts` 的 `SETTINGS_HEADERS`）：只许加载服务端自己的脚本和样式文件，不许内联。`vite.config.ts` 里关掉了会产生内联内容的选项。写页面时注意：

- `<div style={{ width: 10 }}>` 可以，React 是用脚本设的；
- 往页面里塞 `<style>` 的库不行，会被拦下来，换用普通的 CSS 文件。shadcn/ui 底下的 Base UI 有这样一段，`main.tsx` 里的 `disableStyleElements` 关掉了它，样式写在 `style.css` 里。

## 3. 怎么改设置页

开两个终端：

```sh
pnpm server   # 终端 1：真的服务端，已经开着就不用再开
pnpm dev      # 终端 2：开发服务器
```

打开 `http://127.0.0.1:17322/web/settings.html`（远程打字是 `typing.html`；端口是 17322，不是平时的 17321），用服务端密码登录。改完存盘，页面马上跟着变，不用刷新，填了一半的内容多半也还在。改完想看正式的样子，重启 `pnpm server`。

- **改的是真的配置**：接口都转给正在跑的服务端，和平时的设置页一样。服务端换了端口的话，`REMOTE_IME_PORT=18000 pnpm dev`。
- **只在本机**：开发服务器只监听 127.0.0.1。服务端的登录、同源检查都没有放宽，别的网页照样进不来。
- **开发时没有内容安全策略**：热更新要用内联脚本。加了新的库，要在正式的页面里再看一遍，或者跑 `pnpm test`：它会用真的 Chrome 打开构建出来的页面，有东西被拦下就算失败。
- **查类型**：热更新和构建都只翻译、不查类型，提交前跑 `pnpm typecheck`。

常见的几种改动：

- **把一块挪到别的 Tab、给 Tab 改名**：只改 `settings/tabs.tsx` 里的 `TABS`，一个 Tab 一行。
- **改说明文字、换顺序**：改那一块所在的文件，配置都在 `settings/config.tsx`。
- **改大小、间距**：改 `className` 里的 [Tailwind 类名](https://tailwindcss.com/docs)，比如 `py-3`、`gap-2`。
- **换颜色**：只改 `settings/style.css` 开头的两套，浅色、深色各一套。
- **加一项已有类型的配置**：先在 `server/src/net/config.ts` 加类型、默认值和检查，重启服务端；再在 `settings/config.tsx` 里加一个控件，例如：

  ```tsx
  <Toggle label="中英文之间自动加空格" {...item('autoSpace')} />
  ```

  `item('autoSpace')` 给出现在的值、默认值和怎么存，“已保存”“恢复默认”和出错提示控件自己会显示。名字写错、控件和值的类型对不上，编辑器里马上标出来。数字用 `number('perPage')`，范围也一起带上。
- **加一种新控件**：写在 `settings/fields.tsx`，外面套上 `Row`；右边的东西尽量用 `ui/` 里现成的组件。
- **加一个新文件**：放进 `settings/`，谁用谁 `import`，不用登记。
- **加、改一个接口**：回的内容的类型写在 `server/src/net/api-types.ts`，服务端和页面用的是同一份，一边改了另一边没跟上，`pnpm typecheck` 会报。页面里只能从 `server/src/` 拿类型（`import type`），拿别的 ESLint 会报，免得把服务端的代码打包进网页。

输入框要注意：React 的 `onChange` 每打一个字就触发，和浏览器原生的 `change` 不一样。设置页改了就存，所以文字和数字框在 `onChange` 里只改草稿，按回车或离开输入框（`onBlur`）才存。用 `TextField`、`NumberField`，或者自己写格式的 `ParsedField`，就不用操心这个。

## 4. 候选条

`bar.html` 和 `bar-render.js`：macOS 客户端在浮动面板的 WKWebView 里加载一次后常驻，外壳把 `seg.state` 里的候选交给页面的 `remoteIme.render` 画，页面自己不连服务端。地址是 `http://127.0.0.1:17321/web/bar.html`。画法在 `bar-render.js`（纯函数，测试在 `server/test/net/web.test.ts`）；`bar-render.d.ts` 是给测试用的类型。

候选条的文件（`bar.html`、`bar-render.js`、`skins/`）不打包，服务端启动时就读好了，改完要重启 `pnpm server`；客户端重连后发现页面变了，会自己重新加载。这样更新代码后、重启之前，发出去的仍是完整的旧页面。

**限宽**：外壳在 `render` 里交 `maxChars`（一行最多几个汉字宽）、`maxWidth`（屏幕上最多放得下多宽）和 `minWidth`（打字时先别变窄）。段太长时只露光标附近、正好占满一行，候选太长时从中间省略，算法在 `bar-render.js`（`segmentWindow`、`splitUnits`、`capFor`、`shorten`），量宽度在 `bar.html` 的 `fit`。都不交（旧客户端）就不限。

候选条不用 React：它只画一行字，要快，也没有状态要管。

## 5. 加一套皮肤

`bar.html` 只管排法（横排、竖排、段和候选分两行），颜色、圆角、间距、字重都在 `skins/<名字>.css` 里。加一套要动四处，都不碰客户端：

1. 写 `skins/<名字>.css`，照着 `macos.css` 改最省事。要画的有：`.box` 外框，`.bar` 一排候选（竖排时加 `.vertical`），`.cand` 一个候选（高亮时加 `.hl`），`.fix` 一处可能转错的词（改上去时加 `.on`，框的颜色写在 `--applied` 里，不写就和字同色），`.n` 序号，`.t` 候选的字，`.page` 页码，`.rule` 段、候选、可能转错的词之间的分隔线（颜色写在 `--rule` 里），`.seg` 普通模式里的段，`.caret` 段里的光标，`.more` 段太长时两头的 `…`。
2. 在 `bar.html` 里加一行 `<link>`。
3. 在 `server/src/net/config.ts` 的 `BAR_SKINS` 里加上名字。
4. 在 `settings/config.tsx` 的“候选条的皮肤”里加上中文名。

后三处漏了哪处，测试会报。加完、改完都是重启服务端就能看到，客户端会自己换上新页面。

“简洁”没有单独的文件，写在 `bar.html` 里：别的皮肤取不到时用它兜底，候选条不会变成光秃秃的字。

**底下垫系统玻璃的皮肤**（`glass.css`）写法不一样：`bar.html` 里的 `<link>` 多写一个 `data-glass-over="macos"`，意思是叠在 `macos.css` 上面用，自己只写不同的地方：底色只能半透明，边框和阴影不画。客户端说能垫玻璃（`render` 的 `glass`）时才启用，不能就只用底下那套。玻璃的圆角取 `.box` 的 `border-radius`。玻璃会自己换深浅，所以颜色用 `light-dark(浅色, 深色)` 写，不用 `@media`。

写的时候注意：

- **浅色、深色都要有**：用 `@media (prefers-color-scheme: dark)`，或者用系统色。
- **阴影不能伸出 16 像素**：四边只留了这么多空白，再远会被面板边缘裁掉（测试会量）。
- **移动高亮时大小不能变**：高亮要加粗的话，照 `macos.css` 里 `.t::after` 的办法先占好宽度。
- **不加动画**：候选条要出得快、不晃眼。

## 6. shadcn/ui 的组件

[shadcn/ui](https://ui.shadcn.com) 不是装一个包，而是把组件的源码生成到自己的仓库里，在 `settings/ui/`，想怎么改都行。组件的行为（键盘操作、读屏、下拉框摆在哪）来自 [Base UI](https://base-ui.com) 这个包，样子是 shadcn 的 `nova` 那一套。

加一个组件，在 `server/web/` 下跑，再回仓库根目录排一次版：

```sh
pnpm dlx shadcn@latest add tooltip
pnpm lint:fix
```

- **放哪、用哪套样子**写在 `components.json` 里，命令自己会读。
- **风格**：生成的代码照样过 ESLint 和 Prettier，`pnpm lint:fix` 会改成这里的写法（import 的顺序也是）。
- **先不改 `ui/` 里的**：要改样子，优先在用它的地方加 `className`，或者改 `style.css` 里的颜色，以后重新生成组件时不会被盖掉。现在 `ui/` 里和生成出来的只差排版。
- **引用**：`ui/` 里的组件互相引用写 `@/ui/…`，就是 `settings/ui/…`；自己写的文件照旧写相对路径。
- **动画、滚动这类少数组件**还要 shadcn 自带的几条样式，`shadcn.css` 里只抄了现在用到的，缺了就从它开头写的那个文件里补。
- **图标**用 [lucide](https://lucide.dev/icons)：`import { ChevronRightIcon } from 'lucide-react'`，只有用到的才会打包进去。
- **试过再用**：`pnpm test` 会在真的安全策略下打开页面，新组件往页面里塞东西被拦下会报错，前提是测试里点到了它。图表（`chart`）要用内联样式，这里用不了。
