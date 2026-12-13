# Bidi 浏览器控制

用 WebDriver BiDi 直连 Firefox 的 DSH 浏览器插件。它不经过 geckodriver，也不把 Marionette 当数据通道：数据面只有一条 `ws://127.0.0.1:<debugPort>/session`，Marionette 只在客户端异常退出、BiDi 会话变成孤儿时用于清理。

兼容 DSH 0.3.0-rc.1 及之后的 0.3.x（`package.json` 的 `engines.dsh` 声明 `^0.3.0-rc.1`）。

## 能做什么

**标准工具（`bidi_*`）**：启动/状态/关闭、页列表与开关、导航（含前进后退刷新）、快照（带稳定 ref）、正文、查找、点击、填表、按键、悬停、滚动、脚本执行、等待、截图（视口/全页/元素）、文件上传、文件下载、页面内容监视、页面活动、cookie 读写删、网络请求与控制台消息、对话框、视口、页租约。

**组合工具（`web_*`）**：把常用多步操作压成一次调用。

| 工具 | 一次完成 |
| --- | --- |
| `web_open` | 新开/复用页面 → 导航 → 等待 → 可选快照/正文 |
| `web_act` | 批量 fill/click/press/scroll/wait/upload，可按 uid 或可见文本定位 |
| `web_read` | 标题、URL、正文，可选链接摘要 |
| `web_find` | 按文本/role 找 ref |
| `web_capture` | 截图并落盘 |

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
| `toolsProfile` | `core` | `core` 少注册一半工具以省 token；`full` 全量 |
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
- **快照 ref 依附页面**：导航后 ref 失效，会提示重新 `bidi_snapshot`；`web_act` 用文本定位时会自动重快照重试一次。
- **跨域 iframe、closed shadow root** 不在快照范围内；同源 iframe 后续再补。
- **文件对话框**：插件的上传不打开系统选择框；如果页面把选择框做在跨域 iframe 或原生插件里，只能得到「找不到文件输入框」的错误。下载目录在运行时设置失败（Firefox < 149）时，配置的目录仍会通过 profile 预置生效，但需要重启浏览器。
- **沙箱不是内核边界**：门禁按调用会话的策略检查路径，与内置文件工具一致；它不隔离浏览器进程本身的文件访问。
- **登录态**：默认 profile 是全新的，不共享日常浏览器 cookie；要共用登录态，可把 `profilePath` 指向已登录的 profile，但前提是那个 profile 没有被另一个 Firefox 占用。

## 安装

用 **Plugins → Add plugin** 选择本地目录安装，或由 agent 调 `plugin_manager install_bundle`。安装后新会话可见工具；浏览器配置页在插件详情里。
