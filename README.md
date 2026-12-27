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
点击和填表；也可以把「开页 → 导航 → 等加载 → 截图」这样的常用流程
压成一次 `web_*` 调用，少来回几轮。PTC 模式下这些 `web_*` 批量工具会从该 Agent 的绑定里隐藏，由模型在 `run_code` 程序里直接编排 `bidi_*`。

页面变化时，动作会自动找回原来的位置；点击、填表也可以直接用 CSS 选择器或
可见文字定位，不一定需要快照。另有自检、等待页面稳定、同源 iframe 穿透、截图等功能。

| 能力 | 说明 |
| --- | --- |
| 页面与标签页 | agent 可以控制新开、切换、关闭、前进后退刷新 |
| 快照定位 | 快照带有页面引用；页面重画后能按类型和文本自动找回 |
| 按文字/选择器定位 | 支持 CSS 选择器、可见文字，快照漏掉的可点区域也能覆盖 |
| 页面状态摘要 | `bidi_state` 一次给出焦点、弹窗、加载中、遮罩、滚动位置，可脱离截图使用 |
| 页面正文 | `bidi_text` / `web_read` 默认返回 Markdown（`[meta]` + `[page]` 头，含标题、列表、链接、代码块、表格）；`format:"text"` 可退回纯 `innerText` |
| 自检 | 查端口、会话、每页往返、挂着的弹窗和下载状态 |
| 上传 / 下载 | 直接走协议，不弹系统文件框 |
| 页面变化监视 | 能够问页面或某个选择器「变了没」，也可「等它变」 |
| 组合工具 | 仅非 PTC Agent 可见的多步骤封装；PTC 下自动隐藏，改为直接编排 `bidi_*` |
| 批量导航 | `web_act` 默认遇到导航/新标签/弹窗即停止并返回 `next`；`stopOnNavigation: false` 时等待目标页加载后继续后续步骤（弹窗仍停） |
| 多会话支持 | 页租约把同一页面分给不同会话，避免互相踩 |
| 决策模型（可选） | 接一个 System One 端点做守门、重定位、验证识别和批量验收；默认关闭 |

工具分 `bidi_*` 和 `web_*` 两组。默认 `core` 档只注册常用工具；PTC Agent 只能看到 `bidi_*` 的程序内绑定，原生 Agent 仍可直接调用全部工具。

## 安装

面向 DSH `0.4.0-alpha.1` 及之后：`engines.dsh` 声明 `^0.4.0-alpha.1`。设置页通过官方 `settings.section` 插槽注册为「设置 → Bidi 浏览器控制」独立分区，同时通过 `plugins.bundle.config`（`key` 为包名 `dsh-browser-bidi`）出现在一级页面「插件 → Bidi 浏览器控制 → 设置」中，与 Codex 订阅等插件一致。样式按 DSH 设置面板排布：开关行左文右件，文本/下拉字段标题在上、控件在下（与官方 SettingsValueField 一致）；「工具档位」「页租约模式」等下拉选项全部本地化。没有检测到 Firefox 时会出现独立的「安装 Firefox」分区（说明、按钮与进度在同一卡片内），并禁用启动按钮、给出可见原因，直到 Firefox 可用。PTC 识别使用 Agent 作用域的 `tools.getAll(agent)` / `tools.restrict`；较旧宿主没有作用域限制接口时自动保持全量工具可见，不阻断加载。

**前置条件**：一台装了 Firefox 的机器，或者插件也能帮你安装。

1. 把插件装进 DSH。挑一种方式：

   ```bash
   # 从 GitHub 源码装
   dsh plugin --profile desktop add github:InkJadeite/dsh-browser-bidi

   # 从本地目录装
   dsh plugin --profile desktop add G:/path/to/dsh-browser-bidi
   ```

   也可以打开 **插件 → 添加插件**，填包名或选择本地目录。

2. 装完重启一次 DSH。

3. 打开 **插件 → Bidi 浏览器控制**，点开 `browser-bidi` 插件行进入配置页。第一次用之前推荐配置一下
   「安装 / 定位浏览器」，「执行时默认模式」。

4. 随便让 agent 开个网页试试。默认会在第一次浏览器调用时自动拉起 Firefox，
   配置和 profile 都独立，不碰你日常用的浏览器。o(*￣▽￣*)ブ

> 如果工具调用提示端口没开，多半是 `autoLaunch` 被关了，或者 Firefox 路径不对。

## 侧栏实时画面

装好后，右侧栏的「+」和引导页里会多一个 **浏览器** 页；

- 实时画面，带网址栏、后退/前进/刷新
- 浏览器标签页：面板里有自己的标签条，点「+」新开、点「×」关闭，切换不丢画面
- **手动接管**开关：打开后，画面上的点击、滚轮和键盘输入会直接操作页面
- **引用元素**：点一下画面里的元素，把它作为引用标签放进当前输入框，标签带页面标题和元素名
- 动作之后给一行页面变化摘要（地址/标题/新弹窗），不展开页面结构
- 画面上的鼠标移动**从不转发**，所以在面板里悬停不会改页面的悬停状态；
  模型的悬停和你的指针各走各的

侧栏默认提供**无窗口启动**：没有浏览器主窗口，模型的悬停 / 点击不会
被真实鼠标或窗口焦点抢走。需要看真实窗口时点「打开可见窗口」，但要注意——
浏览器窗口里的物理鼠标会覆盖模型的悬停状态，这时手动接管请仍然用侧栏面板。

![右侧栏实时画面与引用元素](./docs/preview.png)

## 技术简介

**一条控制连接**：插件启动 Firefox 后建立一条连接，页面操作都走它。

**异常时收尾**：浏览器或客户端异常退出时，清理残留会话。

**调用统一过一遍**：每次操作都会经过页面租约、守门、分发、变化回执和可选记录，
页面跳转或标题变化会附在结果里——工具报错时也附，免得模型拿失效的引用重试。

**文件写入受沙箱约束**：上传只读本地文件，下载和截图落盘前按当前会话的 DSH
  文件策略检查，和内置文件工具用同一套拒绝标记。

更细的行为、配置字段和已知限制写在 [docs/DETAIL.md](./docs/DETAIL.md) 里。

## 决策模型（可选）

`judgeType: systemone` 会把一个 System One 决策端点接进中间层。它只回答类型化问题
（是否 / 选哪个 / 几级），不生成文本——要写什么字仍然由主模型决定。默认 `none`，
行为与没有这一层时完全一致。

打开后用在七处：敏感操作守门（明确判否则拒绝，拿不准时经宿主 `tools/pre-execute`
向用户确认）、失效 ref 的目标重定位、
人机验证识别（区分"真的挡住页面"和"只是常驻在 DOM 里"）、`web_act` 批量验收、
打转提示、`web_find` 候选剪枝、`web_fill_fields` 字段匹配。问题措辞和弃权规则
写在 `src/decisions.mjs` 里，细节见 [docs/DETAIL.md](./docs/DETAIL.md#决策模型system-one)。
守门跟随会话的权限模式：**完全权限**下敏感操作直接放行；**自动审查**
（Auto review，实验性）下交给宿主的逐调用审查，允许的直接执行、被拒的由宿主
转交用户审批；其余模式才走"明确判否拒绝、拿不准询问"的流程。

在插件配置页的「决策模型（System One，可选）」区块里打开。供应商密钥一栏是下拉框：
列出当前已配置的模型供应商所引用的凭据名称（例如 `SILICONFLOW_API_KEY`、
`OPENCODE_GO_API_KEY`），也可以选「自定义凭据引用…」手填任意变量名或留空。
Host 通过 DSH 的凭据库 `ctx.credentials.resolve` 读取密钥值，页面只拿得到名称与
是否已配置，密钥本身不离开 Host；直接写 `cordis.patch.yml` 同样有效。

## License

[MIT](./LICENSE)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
