# Bidi 浏览器控制

用 WebDriver BiDi 直连 Firefox 的 DSH 浏览器插件。它不经过 geckodriver，也不把 Marionette 当数据通道：数据面只有一条 `ws://127.0.0.1:<debugPort>/session`，Marionette 只在客户端异常退出、BiDi 会话变成孤儿时用于清理。

兼容 DSH 0.3.0-rc.1 及之后的 0.3.x（`package.json` 的 `engines.dsh` 声明 `^0.3.0-rc.1`）。

## 能做什么

**标准工具（`bidi_*`）**：启动/状态/关闭、页列表与开关、导航（含前进后退刷新）、快照（带 ref）、正文、按文本/角色/选择器查找、点击、填表、按键、悬停、滚动、脚本执行、等待（条件/纯延时/DOM 静默）、截图（视口/全页/区域/元素，可压缩）、页面状态摘要、自检、文件上传、文件下载、页面内容监视、页面活动、cookie 读写删、网络请求与控制台消息、对话框、视口、页租约。

**组合工具（`web_*`）**：把常用多步操作压成一次调用。

带页面的工具都可以省略 `pageId`：默认用模型最后触碰的页，只有一个页时直接用它；
多页且没有“最后触碰”记录时会明确报错，而不是猜。`bidi_wait` 只做 `ms` 纯延时
时连页面都不需要。

| 工具 | 一次完成 |
| --- | --- |
| `web_open` | 新开/复用页面 → 导航 → 等待 → 可选快照/正文 |
| `web_follow` | 按文本/选择器真实点击链接 → 等导航或新 tab → 返回目标页 |
| `web_act` | 批量 fill/click/hover/press/scroll/select/check/wait/sleep/assert/upload/screenshot/eval，可按 uid、选择器或可见文本定位 |
| `web_read` | 标题、URL、正文（可含折叠内容），可选链接摘要 |
| `web_find` | 按文本/role/选择器找 ref |
| `web_capture` | 截图并落盘 |

这些 `web_*` 是可选封装：非 PTC 模式下能少几轮调用；PTC 模式可以直接在代码里
串联 `bidi_*`，不必经过它们。

## 定位、重试与事件

快照里的 `[eN]` 不是易失的 DOM 节点句柄的全部：每个 ref 在页面里还存了 role、可访问名、CSS 路径和最后一次的包围盒。动作前的解析顺序是：

1. `uid` 仍挂在当前文档上 → 直接使用；
2. `uid` 指向的节点被框架重渲染替换（`isConnected === false`）→ 按角色 + 名称在同一文档里重定位，保留原 uid；
3. 页面里已经没有这个 uid（期间又做过快照）→ 宿主按缓存里同一 uid 的 CSS 路径/role+文本再找一次；
4. `selector` + `index`，或 `text` + `role`（DOM 全量查找，包含同源 iframe 与 open shadow root）。

只给 uid 且跨文档时会返回 `document-changed` 并拒绝执行——导航后旧 ref 不会被误点成新页面的同号元素；同时给了 selector/text 时会跳过旧 uid、按新目标查找。每个文档有一个随机 token，uid 编号在同一文档内单调递增，不复用。

click / fill / press / hover / screenshot 与 `web_act` 的每一步都接受 `expectName` / `expectRole`：定位完成后先校验目标角色和名称，不匹配直接报 `target mismatch`，不会继续点击或输入。它只能确认“解析到的元素”，不能替代业务断言；结果是否正确用 `web_act` 的 `assert` 或 `bidi_state` 验证。

点击走真实指针序列：`scrollIntoView` → `pointerMove` → 20ms 停顿 → `pointerDown` → `delayMs` → `pointerUp`。`pointer: "touch"` 发送 `pointerType: "touch"` 的真实指针序列，但**不会**修改 UA、`navigator.maxTouchPoints` 或让页面进入移动端布局；需要移动端视口请配合 `bidi_viewport`。

`waitAfter: "stable"`（`web_act` 里 fill/click 默认开启）用 MutationObserver 等 200ms 无变更；`bidi_wait` 支持 `ms` 纯延时与 `stable` 静默等待。`bidi_state` 汇总 `readyState`、焦点、可见对话框、加载指示器、覆盖视口中心的浮层和滚动位置；`bidi_doctor` 检查端口、会话、每页一次 `1+1` 往返、挂起对话框与下载状态。

## 跳转、弹窗、新 tab 与下载

跳转被视为**阻断变化**：`bidi_click` 默认在点击后短暂等待同页导航或新顶层页面，结果带 `navigation.navigated`、`navigation.newPageId`、`url`、`title`；`web_follow` 直接把这次点击翻译成“跟随链接”，返回目标页而不是旧页。没有导航迹象时约 120–250ms 就返回；检测到导航才等到 900ms（可用 `navigationTimeoutMs` 调整，`waitForNavigation: false` 完全关闭）。`web_act` 的某一步触发导航、新 tab 或弹窗时，会停止剩余步骤并返回 `stopped: { reason: "navigation" | "newPage" | "dialog", at, ... }` 与 `next: { action, pageId, hint }`——这是正常的文档边界，不是失败；下一批从 `next.pageId` 开始。继续在旧文档上执行才会点到错误目标。

变化回执分三类：

- **导航**：同页 URL/title 变化由中间层附 `pageChanged`；新 tab 由 `navigation.newPageId` / `stopped` 返回。
- **弹窗**：`browsingContext.userPromptOpened` 进入活动缓冲，并作为 `changes: [{kind:"dialog", ...}]` 附在结果上；弹窗会阻塞页面，模型应调 `bidi_dialog`。`web_act` 遇到弹窗直接停止。
- **下载**：开始/结束作为非阻断的 `changes: [{kind:"download", status, text, url}]` 附在结果上，`web_act` 的 `downloads` 也会累积；需要等落盘用 `bidi_download action=wait`。

内容变化但如果 URL/title 不变（纯 SPA 重渲染）不会自动阻断，也不在 `changes` 里；用 `bidi_watch`、`bidi_state` 或 `bidi_text` 观察。

## 页面文本与截图

- `bidi_text` 默认读 `innerText`，会跳过折叠/`display:none` 的内容；`includeHidden: true` 克隆 body、移除 script/style 后读克隆体，能拿到折叠中的工作经历等文本（返回 `source` 说明来源）。
- 快照不再为可交互元素重复输出子文本：`[e1] link "首页"` 之后不会再跟一行 `text "首页"`。非交互容器下的文本仍然保留，用于理解结构。多个内联文本片段会以空格连接，例如 `[e34] link "预览 下载 重命名 编辑 删除"`，不再拆成五行。
- `bidi_eval_script` 默认 `awaitPromise: true`；同步或异步抛出的异常会带上消息、调用栈和表达式片段，不再折叠成 `null`。
- 截图返回 `frameId`、`capturedAt`、`format`、`width`/`height`。`format: "jpeg"` 配合 `quality` 可显著压体积。PNG 支持 `scale`（0–1）、`maxWidth`、`maxHeight`，在 Node 侧解码后用盒式滤波降采样再编码，不依赖第三方库；JPEG 与降采样同时请求时会返回 PNG（JPEG 无法在本地解码），并在 `note` 中说明。截图默认先等 DOM 静默 120ms；`waitStable: false` 可关闭。

## 同源 iframe 与 shadow DOM

快照、按文本/选择器查找会进入同源 iframe 和 open shadow root；元素坐标会沿 `frameElement` 链累加，换算成顶层视口坐标后交给指针事件，因此在 iframe 内的点击/填表/下拉可用。跨域 iframe 只显示 `[cross-origin]` 占位，不进入；closed shadow root 无法遍历。

## 文件上传与下载

浏览器里的「文件选择框」不是 DOM，BiDi 也点不到系统对话框。这两类操作分别走协议原语：

- **上传**（`bidi_upload`，或 `web_act` 的 `upload` 步）：直接把本地文件塞进页面的 `<input type="file">`（BiDi `input.setFiles`），**不打开系统选择框**，所以它们能触发页面自己的 `change` 事件。定位顺序是：快照 uid（输入框本身或它附近的按钮/标签）→ CSS 选择器（输入框或包含它的容器）→ 按钮/标签的可见文本 → 页面上唯一的文件输入框。快照会把隐藏的文件输入框也列出来（带 `[hidden]`），常见的「点按钮才出现选择框」的页面可以直接定位到那个隐藏 input。
- **下载**（`bidi_download`）：用 Bidi `browser.setDownloadBehavior` 指定保存目录、禁止下载或恢复默认；`bidi_download action=wait` 等到下载结束并返回 `filepath`（传 `since` 可只看该时间点之后完成的）。启动时还会把下载目录写进 profile 的 `user.js`，即使浏览器版本不支持运行时命令也仍然落到配置的目录。

两条路径都**受 DSH 文件沙箱约束**：下载目录和截图目录在写入前按调用会话的策略解析——`read-only` 直接拒绝，`workspace-write` 只允许会话工作区、声明的额外可写目录与系统临时目录，`danger-full-access` 不限制。拒绝时返回与内置文件工具相同的 `[sandbox: file access denied under <mode> mode]` 标记。上传只读取本地文件，沙箱不限制读取，但仍会校验路径存在且是普通文件，避免把错误路径交给浏览器。

**下载目录**默认 `~/.dsh/browser-bidi-output/downloads`，由 `downloadPath` 配置；`allowDownloads` 可整体禁止下载。截图默认仍落在 `~/.dsh/browser-bidi-output/`。

## 页面变化提醒

- `bidi_events`：最近的页面活动流水（导航开始、加载完成、对话框、下载开始/结束、页创建/销毁），可按页、类型、时间过滤。它让 agent 在操作间隔里知道「页面自己跳走了」或「下载完成了」。
- `bidi_watch`：给页面（或某个 CSS 选择器）建一个内容基线，之后 `check` 返回是否变化及变化前后的标题/URL/文本摘要，`wait` 会阻塞到下一次变化，`list`/`remove`/`clear` 管理监视项。
- 任何带 `pageId` 的工具调用，如果期间 URL 或标题发生变化（重定向、客户端跳转），结果里会多一个 `pageChanged: { from, to }`。

## 侧栏实时画面

插件在右侧栏注册一个「浏览器」页：装了 `dsh-better-sidebar` 时走它的
`registerTab`，否则走官方 `sidebarRightTabs` 的原生类型；两条路共用同一个面板。

Host 侧新增三条路由，和设置页路由一样由 `connection` 鉴权：

| 路由 | 作用 |
| --- | --- |
| `GET /dsh-browser-bidi/live/state` | 运行状态、页面列表、当前页、视口尺寸；顺带读一次 `document.title` / `location.href`，所以纯点击造成的标题变化也能看到 |
| `GET /dsh-browser-bidi/live/frame` | 捕获当前视口的一帧 JPEG（不落盘），并发请求会合并，120ms 内复用上一帧 |
| `POST /dsh-browser-bidi/live/action` | `launch` / `new` / `close` / `navigate` / `back` / `forward` / `reload` / `click` / `wheel` / `key` / `type` / `element` |

画面按约 850ms 轮询，只在页签可见且浏览器已运行时拉帧。地址栏只接受 HTTP(S)，
没写 scheme 会补 `https://`；导航、后退/前进/刷新、点击、滚轮、按键和文本输入
都走这里，不依赖模型的工具调用。浏览器标签页就是页面本身：`new` 新开一页，
`close` 关一页，面板用标签条切换；`pageId` 省略时服务端用最后触碰的页面，
只有手动切到别的标签才需要带上。

**引用元素**：点「引用元素」后，下一次画面点击走 `element`，返回
`{tag, role, name, text, selector, title, url}`。客户端把它作为 `bidi-element`
引用 chip 插进当前会话输入框；chip 标签带页面标题和元素名，发送时由注册的
codec 展开成“页面 + 元素 + 选择器”的纯文本。没有会话输入框时退回剪贴板。

**页面变化摘要**：动作前后各取一次 URL/标题/可见 dialog 标签，返回
`pageDiff`，例如 `{title:{from,to}, dialogs:{added:["预览版说明"]}}`。
它故意只给原始字符串和扁平数组，不转 Markdown、不展开节点树；需要结构时
继续用 `bidi_state` / `bidi_snapshot`。

**接管与 hover 的边界**：面板只转发显式的点击、滚轮和键盘，画面上的鼠标移动
从不转发。因此人在面板里划过画面不会改页面 hover，模型的 `bidi_hover` 也不会
被面板抢走。默认从面板启动的是**无窗口（无头）实例**；有头窗口里的物理鼠标会产生
自己的 `mousemove` 并覆盖模型的 hover，这是浏览器主窗口本身的输入，面板无法
屏蔽——需要真实窗口时显式点「打开可见窗口」，输入仍建议走面板。

## 中间层

每次工具调用都经过 `src/pipeline.mjs`：租约检查 → 分发 → 缓存/轨迹。被标记为可缓存的只读结果在 5 秒内可复用；轨迹默认只记工具名、页、耗时，不记原始参数，设置 `traceFile` 后以 JSONL 追加。

## 配置

在 **Plugins → Bidi 浏览器控制** 打开插件详情，再点开 `browser-bidi` 插件行进入配置页；所有字段都是实时（volatile）字段，保存即写入 profile 的补丁层。

## 配置页里的浏览器按钮

配置页顶部有一个「浏览器」区块，读的是插件自己的 Host 路由（`/dsh-browser-bidi/status|launch|install|install-status`，由 `connection` 服务鉴权，只对已登录的 DSH 页面开放）：

- **执行时默认模式**：`无头（后台）` / `有头（可见）`，写的就是 `headless` 字段，下一次启动生效。
- **自动启动**：`autoLaunch` 打开时，任意需要浏览器的工具调用都会先拉起 Firefox（按 `headless` 决定有没有窗口）；关掉时普通工具会明确提示端口未开，而 `bidi_launch` 仍然可以直接启动，不受开关影响。
- **以有头方式打开浏览器**：立即以可见窗口启动（或复用已在有头模式运行的实例）。当前实例在无头模式运行时不会直接杀掉，而是先提示，第二次点击「重启为有头模式」才关闭并重启——避免把 agent 正在操作的页面顺手关掉。
- **安装 / 定位浏览器**：先查已配置路径和常见安装位置（Developer Edition、Release、ESR、按用户安装）；找不到时依次尝试 `winget`（`Mozilla.Firefox`）与官方安装包下载并静默安装（`/S`，会弹系统授权框）。成功后自动把 `firefoxPath` 写进配置。
- **刷新**：重新读运行状态与安装结果。

安装过程是后台任务，按钮下方显示阶段与百分比；`installerUrl` 可指向镜像，留空则用 Mozilla 官方地址。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `firefoxPath` | Developer Edition 路径 | Firefox 可执行文件 |
| `profilePath` | `~/.dsh/browser-bidi-profile` | 专用 profile；同一 profile 不能被两个 Firefox 进程同时使用 |
| `debugPort` | 9223 | BiDi 端口，`--remote-debugging-port` |
| `marionettePort` | 2845 | 只用于清理孤儿会话 |
| `headless` | true | 无头运行（配置页用「执行时默认模式」切换） |
| `autoLaunch` | true | 首次浏览器调用时自动启动；`bidi_launch` 不受此开关影响，总是主动启动 |
| `toolsProfile` | `core` | `core` 注册常用子集（含 find/state/doctor 与交互动作），`full` 全量 |
| `leaseMode` | `warn` | `off`/`warn`/`enforce` |
| `allowScript` | true | 允许 `bidi_eval_script` |
| `allowCookieWrite` | true | 允许写 cookie |
| `downloadPath` | `~/.dsh/browser-bidi-output/downloads` | 下载目录；写入前受沙箱约束 |
| `allowDownloads` | true | 是否允许浏览器保存下载 |
| `traceFile` | 空 | JSONL 轨迹路径 |
| `installerUrl` | 空 | 安装包镜像地址；留空用 Mozilla 官方地址 |

也可以用 `cordis.patch.yml` 的 `config:` 直接写同样的字段。

## 限制

- **一个浏览器一个 BiDi 会话**：多子代理要并行时，用租约把页分给不同 agent，或给每个 agent 配独立的插件实例/浏览器。
- **没有标签组、打印、录制**：Firefox 的 BiDi 目前没有这些能力；不支持的调用会明确报错，不会假装成功。
- **快照 ref 依附文档**：导航/刷新后旧 ref 失效并报 `document-changed`；同一文档内的重渲染会按 role/文本自动重定位。
- **跨域 iframe、closed shadow root** 不在快照/查找范围内；同源 iframe 与 open shadow root 已支持。
- **触控只是指针类型**：`pointer: "touch"` 发真实 touch 指针事件，不改 UA、`maxTouchPoints` 或响应式断点。
- **文件对话框**：插件的上传不打开系统选择框；如果页面把选择框做在跨域 iframe 或原生插件里，只能得到「找不到文件输入框」的错误。下载目录在运行时设置失败（Firefox < 149）时，配置的目录仍会通过 profile 预置生效，但需要重启浏览器。
- **沙箱不是内核边界**：门禁按调用会话的策略检查路径，与内置文件工具一致；它不隔离浏览器进程本身的文件访问。
- **登录态**：默认 profile 是全新的，不共享日常浏览器 cookie；要共用登录态，可把 `profilePath` 指向已登录的 profile，但前提是那个 profile 没有被另一个 Firefox 占用。
- **有头窗口的物理输入**：有头模式下，真实鼠标在主窗口里的移动会改变页面 hover，可能覆盖模型刚做的 `bidi_hover`；侧栏只保证自己不转发 hover，不能屏蔽主窗口。需要模型独占指针时用无窗口实例。

## 安装

用 **Plugins → Add plugin** 选择本地目录安装，或由 agent 调 `plugin_manager install_bundle`。安装后新会话可见工具；浏览器配置页在插件详情里。
