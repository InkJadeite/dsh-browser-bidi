# dsh-browser-bidi

**给 DeepSeek Harness 的浏览器插件：直接开一个 Firefox，让 agent 真的去看、去点、去填表。**

不折腾 geckodriver，也不套一层 Playwright。插件通过 WebDriver BiDi 和 Firefox 说话，
页面、标签页、截图、上传下载这些能力都是现成的工具，模型可以一步步自己操作。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20Web%20GUI-6f42c1.svg)](#)
[![firefox](https://img.shields.io/badge/Firefox-WebDriver%20BiDi-ff7139.svg)](https://firefox-source-docs.mozilla.org/remote/)

> English readers: see [README_en.md](./README_en.md).

---

## 这是什么

装好之后，DSH 里会多出一组浏览器工具。agent 可以自己启动 Firefox、打开网页、读正文、
按快照里的 `ref` 点击或填表，也可以把「开页 → 导航 → 等加载 → 截图」这类常用流程
压成一次 `web_*` 调用，少来回几轮。

页面重渲染导致的 `stale ref` 会在动作前自动重定位；点击/填表也可以直接用
CSS 选择器或可见文本定位，不再必须依赖快照。另有 `bidi_find`（DOM 级查找）、
`bidi_state`（弹窗/焦点/遮罩摘要）、`bidi_doctor`（自检）、DOM 稳定等待、纯延时等待、
同源 iframe 穿透，以及带 `frameId`/JPEG/缩放的截图。

几个比较实用的点：

| 能力 | 说明 |
| --- | --- |
| 页面与标签页 | 新开、切换、关闭、前进后退刷新，都在一套工具里 |
| 快照定位 | 把页面压成带 `ref` 的结构；重渲染后自动按 role/文本重定位 |
| 按文本/选择器定位 | `bidi_find` 与 click/fill 直接吃 CSS 选择器、可见文本，覆盖快照漏掉的 clickable div |
| 页面状态摘要 | `bidi_state` 一次给出焦点、弹窗、加载中、遮罩、滚动位置，常可替代截图 |
| 自检 | `bidi_doctor` 查端口、会话、每页往返、挂起对话框与下载状态 |
| 上传 / 下载 | 直接走协议原语，不弹系统文件框；落盘前过 DSH 文件沙箱 |
| 页面变化监视 | 给页面或某个选择器建基线，之后问「变了没」「等它变」 |
| 组合工具 | `web_open` / `web_follow` / `web_act` / `web_read` / `web_find` / `web_capture` |
| 多 agent | 页租约把同一页面分给不同 agent，避免互相踩 |

工具分 `bidi_*` 和 `web_*` 两组。默认 `core` 档位注册常用的一部分（含 find / state /
doctor / press / hover / scroll / dialog），想全量在设置里切 `full`。

> 这个版本适配 **DSH 0.3.0-rc.1 及之后的 0.3.x**（`engines.dsh` 声明 `^0.3.0-rc.1`）；要跑在 0.2.x 上请装 0.3.0 及更早的发布。Node.js 要求跟随所运行的 DSH 版本。

## 安装

**前置条件**：一台装了 Firefox 的机器。没有也行，插件设置页里有「安装 / 定位浏览器」。

1. 把插件装进 DSH。三种方式挑一种：

   ```bash
   # 从 GitHub 源码装（需要本机有 git）
   dsh plugin --profile desktop add github:InkJadeite/dsh-browser-bidi

   # 从本地目录装（适合改代码）
   dsh plugin --profile desktop add G:/path/to/dsh-browser-bidi
   ```

   也可以打开 **Plugins → Add plugin**，直接选插件目录。

2. 装完重启一次 DSH，让 Host 半体加载配置 schema。

3. 打开 **Plugins → Bidi 浏览器控制**，点开 `browser-bidi` 插件行进入配置页。第一次用建议点一下
   「安装 / 定位浏览器」，确认 `firefoxPath` 指向真实的 Firefox；再按需要切
   「执行时默认模式」（无头更快，有头方便接管）。

4. 随便让 agent 开个网页试试。默认会在第一次浏览器调用时自动拉起 Firefox，
   配置和 profile 都放在 `~/.dsh/browser-bidi-profile`，不碰你日常用的浏览器。

> 如果工具调用提示端口没开，多半是 `autoLaunch` 被关了，或者 Firefox 路径不对。
> 配置页顶部的「运行状态」会直接告诉你现在有没有在跑、是无头还是有头。

## 技术简介

插件只做一件事：把 DSH 的工具调用翻译成 WebDriver BiDi 命令。

- **一条 WebSocket 数据面**：Firefox 以 `--remote-debugging-port` 启动后，
  插件连上 `ws://127.0.0.1:<debugPort>/session`，之后所有页面操作都走这条连接。
- **Marionette 只负责收尾**：客户端异常退出、BiDi 会话变成孤儿时，用它清理，
  不当日常数据通道。
- **中间层统一过一遍**：每次工具调用都会经过租约检查、分发、缓存与可选的 JSONL 轨迹，
  页面跳转或标题变化会作为 `pageChanged` 附在结果里。
- **文件写入受沙箱约束**：上传只读本地文件，下载和截图落盘前按当前会话的 DSH
  文件策略检查，和内置文件工具用同一套拒绝标记。

更细的行为、配置字段和已知限制写在 [docs/DETAIL.md](./docs/DETAIL.md) 里。

## Todo

- **Jev 判断中间层暂不放出**：judge 的 HTTP 决策协议（execute / skip / rewrite）
  已经在中间层里跑通，但还没有稳定的 Jev 端点和成型的决策契约，所以设置页里
  暂时不展示 `judgeType` / `judgeUrl` / `judgeTimeoutMs`。等端点、错误回退和
  端到端测试都定下来，再把这组配置重新露出来并补文档。

## License

[MIT](./LICENSE)
