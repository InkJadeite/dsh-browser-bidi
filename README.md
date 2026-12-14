# dsh-browser-bidi

**给 DeepSeek Harness 的浏览器插件：打开一个 Firefox，让 agent 自己去看、去点、去填表。**

不用 geckodriver，也不套 Playwright。插件通过 WebDriver BiDi 和 Firefox 说话，
页面、标签页、截图、上传下载都是现成的工具，模型可以一步步自己操作。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20Web%20GUI-6f42c1.svg)](#)
[![firefox](https://img.shields.io/badge/Firefox-WebDriver%20BiDi-ff7139.svg)](https://firefox-source-docs.mozilla.org/remote/)

> English readers: see [README_en.md](./README_en.md).

---

## 这是什么

装好之后，DSH 里会多出一组浏览器工具。agent 可以自己启动 Firefox、打开网页、读正文，
按快照里的 `ref` 点击和填表；也可以把「开页 → 导航 → 等加载 → 截图」这样的常用流程
压成一次 `web_*` 调用，少来回几轮。

页面重画导致 `stale ref` 失效时，动作前会自动找回原来的位置；点击、填表也可以直接用
CSS 选择器或看得见的文字定位，不一定需要快照。另有 `bidi_find`（在页面里找元素）、
`bidi_state`（一句话说清页面现状）、`bidi_doctor`（自检），以及等待页面稳定、纯延时等待、
穿透同源 iframe、带 `frameId`/JPEG/缩放的截图。

带页面的工具大多不用写 `pageId`：默认用最近操作的那个页面，只有一个页面时就直接用它。

几个比较实用的点：

| 能力 | 说明 |
| --- | --- |
| 页面与标签页 | 新开、切换、关闭、前进后退刷新，都在一套工具里 |
| 快照定位 | 把页面压成带 `ref` 的结构；页面重画后按类型和文字自动找回 |
| 按文字/选择器定位 | `bidi_find` 和 click/fill 都吃 CSS 选择器、可见文字，快照漏掉的可点区域也能覆盖 |
| 页面状态摘要 | `bidi_state` 一次给出焦点、弹窗、加载中、遮罩、滚动位置，常可不用截图 |
| 自检 | `bidi_doctor` 查端口、会话、每页往返、挂着的弹窗和下载状态 |
| 上传 / 下载 | 直接走协议，不弹系统文件框；落盘前过 DSH 文件沙箱 |
| 页面变化监视 | 给页面或某个选择器建基线，之后问「变了没」「等它变」 |
| 组合工具 | `web_open` / `web_follow` / `web_act` / `web_read` / `web_find` / `web_capture` |
| 多 agent | 页租约把同一页面分给不同 agent，避免互相踩 |

工具分 `bidi_*` 和 `web_*` 两组。默认 `core` 档只注册常用的一部分（含 find / state /
doctor / press / hover / scroll / dialog），想全量就在设置里切 `full`。

> 这个版本适配 **DSH 0.3.0-rc.1 及之后的 0.3.x**（`engines.dsh` 声明 `^0.3.0-rc.1`）；
> 要跑在 0.2.x 上，请装 0.3.0 及更早的发布。Node.js 版本跟随你跑的 DSH。

## 安装

**前置条件**：一台装了 Firefox 的机器。没有也行，插件设置页里有「安装 / 定位浏览器」。

1. 把插件装进 DSH。挑一种方式：

   ```bash
   # 从 GitHub 源码装（需要本机有 git）
   dsh plugin --profile desktop add github:InkJadeite/dsh-browser-bidi

   # 从本地目录装（适合改代码）
   dsh plugin --profile desktop add G:/path/to/dsh-browser-bidi
   ```

   也可以打开 **Plugins → Add plugin**，直接选插件目录。

2. 装完重启一次 DSH，让 Host 一侧加载配置。

3. 打开 **Plugins → Bidi 浏览器控制**，点开 `browser-bidi` 插件行进入配置页。第一次用建议点一下
   「安装 / 定位浏览器」，确认 `firefoxPath` 指向真实的 Firefox；再按需要切
   「执行时默认模式」（无头更快，有头方便接管）。

4. 随便让 agent 开个网页试试。默认会在第一次浏览器调用时自动拉起 Firefox，
   配置和 profile 都放在 `~/.dsh/browser-bidi-profile`，不碰你日常用的浏览器。

> 如果工具调用提示端口没开，多半是 `autoLaunch` 被关了，或者 Firefox 路径不对。
> 配置页顶部的「运行状态」会直接告诉你现在有没有在跑、是无头还是有头。

## 侧栏实时画面

装好 `dsh-better-sidebar` 时，右侧栏的「+」和引导页里会多一个 **浏览器** 页；
只装官方右侧栏时，也能在右侧栏里打开。两套宿主共用同一个面板：

- 实时画面，带网址栏、后退/前进/刷新
- 浏览器标签页：面板里有自己的标签条，点「+」新开、点「×」关闭，切换不丢画面
- **手动接管**开关：打开后，画面上的点击、滚轮和键盘输入会直接操作页面
- **引用元素**：点一下画面里的元素，把它作为引用标签放进当前输入框，标签带页面标题和元素名
- 动作之后给一行页面变化摘要（地址/标题/新弹窗），不展开页面结构
- 画面上的鼠标移动**从不转发**，所以在面板里悬停不会改页面的悬停状态；
  模型的悬停和你的指针各走各的

侧栏默认提供**隔离启动（无头）**：没有浏览器主窗口，模型的悬停 / 点击不会
被真实鼠标或窗口焦点抢走。需要看真实窗口时点「打开可见窗口」，但要注意——
有头窗口里的物理鼠标会覆盖模型的悬停状态，这时手动接管请仍然用侧栏面板。

![右侧栏实时画面与引用元素](./docs/preview.png)

## 技术简介

插件只做一件事：让模型能安全地操作一个真实的浏览器。

- **一条控制连接**：插件启动 Firefox 后建立一条连接，页面操作都走它。
- **异常时收尾**：浏览器或客户端异常退出时，清理残留会话。
- **调用统一过一遍**：每次操作都会经过页面租约、分发、缓存和可选记录，
  页面跳转或标题变化会附在结果里。
- **文件写入受沙箱约束**：上传只读本地文件，下载和截图落盘前按当前会话的 DSH
  文件策略检查，和内置文件工具用同一套拒绝标记。

更细的行为、配置字段和已知限制写在 [docs/DETAIL.md](./docs/DETAIL.md) 里。

## Todo

- **Jev 判断中间层暂不放出**：judge 的 HTTP 决策协议（execute / skip / rewrite）
  已经在中间层里跑通，但还没有稳定的 Jev 端点和成型的决策契约，所以设置页里
  暂时不展示 `judgeType` / `judgeUrl` / `judgeTimeoutMs`。等端点、出错回退和
  端到端测试都定下来，再把这组配置重新露出来并补文档。

## License

[MIT](./LICENSE)
