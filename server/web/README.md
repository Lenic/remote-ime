# server/web

服务端提供的网页：macOS 客户端的候选条，和用浏览器打开的设置页。都没有打包这一步，仓库里的文件原样发给浏览器。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 现行：候选条；设置页的登录、配置、用户词库、应用、网站和终端、备份到 R2、导出和导入 |
| 本文职责 | 网页的文件怎么分、浏览器怎么加载、怎么改 |
| 细节去向 | 设置页的接口和设计选择见[架构方案](../../docs/architecture.md) 3.3，安全见 7.1 |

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

## 目录

- [1. 文件](#1-文件)
- [2. 不打包，浏览器怎么跑起来](#2-不打包浏览器怎么跑起来)
- [3. 怎么改设置页](#3-怎么改设置页)
- [4. 候选条](#4-候选条)
- [5. 加一套皮肤](#5-加一套皮肤)

## 1. 文件

```text
server/web/
├── settings.html      设置页的外壳：标题、样式、一行 <script type="module">
├── settings/
│   ├── app.js         入口：没登录显示登录框，登录了显示配置
│   ├── api.js         和服务端说话：每个接口一个函数
│   ├── login.js       登录框
│   ├── config.js      配置页：有哪些配置、怎么分组、怎么说明
│   ├── apps.js        应用和网站的中英状态、终端名单
│   ├── words.js       用户词库：查、删、恢复
│   ├── cloud.js       备份到 R2、和别的电脑合并词库
│   ├── transfer.js    导出和导入
│   ├── fields.js      输入控件：开关、几选一（按钮、下拉框）、多选、文字、数字
│   └── style.css      样式，深色模式换一套颜色
├── bar.html           候选条，里面带着“简洁”皮肤
├── bar-render.js      候选条的画法
└── skins/
    ├── macos.css      照 macOS 27 自带的输入法
    └── glass.css      液态玻璃，叠在 macos.css 上面
```

## 2. 不打包，浏览器怎么跑起来

平时要打包，主要为了两件事：把 JSX、TypeScript 翻译成浏览器认得的 JS，和把 `node_modules` 里的包找出来、合成一个文件。这里两件都不需要：

- **不用翻译**：页面直接写浏览器认得的 JS。JSX 换成 htm，它用的是 JS 自带的模板字符串：`` html`<button onClick=${save}>保存</button>` `` 在浏览器里现场解析，效果和 JSX 一样。
- **不用找包**：浏览器本来就认 `import`，只是它只认地址，不认包名。`import … from 'preact'` 不行，`import … from '../vendor/preact-htm.js'` 可以。

打开 `http://127.0.0.1:17321/web/settings.html` 后：

1. 浏览器读到 `<script type="module" src="settings/app.js">`，去取 `app.js`。
2. `app.js` 开头 `import` 了 `../vendor/preact-htm.js`、`./api.js`、`./apps.js`、`./config.js`、`./login.js`，浏览器接着去取，取到的文件里再有 `import` 就再取，每个文件只取一次。
3. 全取到了才开始执行，最后两行去掉 `settings.html` 里那句“没有加载完整”，再用 `render(…, document.body)` 把页面画出来。

**`vendor/preact-htm.js` 在哪**：仓库里没有这个文件。它是 npm 的 `htm` 包里现成的 `preact/standalone.module.js`，Preact、它的 hooks 和 htm 合在一起，13 KB。`pnpm install` 装好后，服务端（`server/src/net/web.ts`）把这个地址对应到 `node_modules` 里的那个文件。不从外面的 CDN 取，断网也能用。

代价：

- **写错属性名没人提醒**：模板是字符串，TypeScript 查不到里面。所以有一个测试用真的 Chrome 把页面点一遍（`server/test/web/settings-page.test.ts`）。
- **Preact 的版本跟着 `htm` 包走**：合在里面的是 2022 年发 `htm` 3.1.1 时的 Preact 10，不能单独升级。这个页面只用到 `useState`、`useEffect`、`useLayoutEffect`、`useRef`，够用；哪天要用新功能，再单独装 `preact`，在 `settings.html` 里加一段 `<script type="importmap">` 告诉浏览器包名对应哪个地址（内容安全策略也要放行这一段）。
- **文件多了会慢**：每个文件一次请求。现在一共 12 个，又在本机，感觉不到。

## 3. 怎么改设置页

改完存盘，刷新浏览器就能看到，不用重启服务端（服务端每次请求都重读文件）。出错了看浏览器的控制台，行号就是源文件的行号。更新代码以后要重启服务端：旧的服务端会发出新页面，却没有新页面要的文件和接口，这时页面上会写着要重启。

- **改说明文字、换顺序、挪分组**：只改 `settings/config.js`。
- **加一项已有类型的配置**：先在 `server/src/net/config.ts` 加默认值和检查（这个要重启服务端），再在 `settings/config.js` 里加一个控件，例如：

  ```js
  <${Toggle} label="中英文之间自动加空格" ...${item('autoSpace')} />
  ```

  `item('autoSpace')` 给出现在的值、默认值和怎么存，“已保存”“恢复默认”和出错提示控件自己会显示。
- **加一种新控件**：写在 `settings/fields.js`，外面套上 `Row`。
- **加一个新文件**：还要写进 `server/src/net/web.ts` 的 `WEB_FILES`，服务端只提供名单里的文件（这个要重启服务端）。忘了的话测试会报。

和 React 写法不同的地方：组件写成 `<${Toggle} … />`，结束标签写 `<//>`；属性值用 `${…}`，前面没有等号后的花括号；展开写 `...${props}`；`class` 就写 `class`；输入框的 `onChange` 是浏览器原生的，按回车或离开输入框才触发，每打一个字触发的是 `onInput`。

## 4. 候选条

`bar.html` 和 `bar-render.js`：macOS 客户端在浮动面板的 WKWebView 里加载一次后常驻，外壳把 `seg.state` 里的候选交给页面的 `remoteIme.render` 画，页面自己不连服务端。地址是 `http://127.0.0.1:17321/web/bar.html`。画法在 `bar-render.js`（纯函数，测试在 `server/test/net/web.test.ts`）；`bar-render.d.ts` 是给测试用的类型。

和设置页不同，候选条的文件（`bar.html`、`bar-render.js`、`skins/`）服务端启动时就读好了，改完要重启 `pnpm server`；客户端重连后发现页面变了，会自己重新加载。这样更新代码后、重启之前，发出去的仍是完整的旧页面。

候选条不用 Preact：它只画一行字，要快，也没有状态要管。

## 5. 加一套皮肤

`bar.html` 只管排法（横排、竖排、段和候选分两行），颜色、圆角、间距、字重都在 `skins/<名字>.css` 里。加一套要动四处，都不碰客户端：

1. 写 `skins/<名字>.css`，照着 `macos.css` 改最省事。要画的有：`.box` 外框，`.bar` 一排候选（竖排时加 `.vertical`），`.cand` 一个候选（高亮时加 `.hl`），`.n` 序号，`.t` 候选的字，`.page` 页码，`.seg` 终端里的段，`.caret` 段里的光标。
2. 在 `bar.html` 里加一行 `<link>`。
3. 在 `server/src/net/config.ts` 的 `BAR_SKINS` 里加上名字。
4. 在 `settings/config.js` 的“候选条的皮肤”里加上中文名。

后三处漏了哪处，测试会报。加完、改完都是重启服务端就能看到，客户端会自己换上新页面。

“简洁”没有单独的文件，写在 `bar.html` 里：别的皮肤取不到时用它兜底，候选条不会变成光秃秃的字。

**底下垫系统玻璃的皮肤**（`glass.css`）写法不一样：`bar.html` 里的 `<link>` 多写一个 `data-glass-over="macos"`，意思是叠在 `macos.css` 上面用，自己只写不同的地方：底色只能半透明，边框和阴影不画。客户端说能垫玻璃（`render` 的 `glass`）时才启用，不能就只用底下那套。玻璃的圆角取 `.box` 的 `border-radius`。玻璃会自己换深浅，所以颜色用 `light-dark(浅色, 深色)` 写，不用 `@media`。

写的时候注意：

- **浅色、深色都要有**：用 `@media (prefers-color-scheme: dark)`，或者用系统色。
- **阴影不能伸出 16 像素**：四边只留了这么多空白，再远会被面板边缘裁掉（测试会量）。
- **移动高亮时大小不能变**：高亮要加粗的话，照 `macos.css` 里 `.t::after` 的办法先占好宽度。
- **不加动画**：候选条要出得快、不晃眼。
