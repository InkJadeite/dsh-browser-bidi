// client.js — browser half of dsh-browser-bidi.
// Registers the plugin's own configuration page as a Settings section
// (`settings.section`) and saves through the shared `configForms` service,
// which writes the profile patch. The browser buttons talk to this plugin's
// host routes (src/routes.mjs).
const SETTINGS_CSS = `.dsh-bb-page { display: flex; flex-direction: column; gap: 28px; width: 100%; min-width: 0; padding: 8px 0; box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
.dsh-bb-page *, .dsh-bb-page *::before, .dsh-bb-page *::after { box-sizing: border-box; }
.dsh-bb-title { margin: 0 0 -4px; font-size: 18px; line-height: 28px; font-weight: 500; }
.dsh-bb-section { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.dsh-bb-sectionTitle { margin: 0; font-size: 13px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsh-bb-card { min-width: 0; padding: 0 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); }
.dsh-bb-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 16px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); min-width: 0; }
.dsh-bb-row--stack { flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 8px; }
.dsh-bb-row:last-child { border-bottom: none; }
.dsh-bb-row > .dsh-bb-rowText { flex: 1; min-width: 0; }
.dsh-bb-rowText { margin: 0; font-size: 14px; line-height: 22px; font-weight: 400; color: var(--dsw-alias-label-primary); }
.dsh-bb-desc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-bb-value { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsh-bb-hint { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.dsh-bb-input, .dsh-bb-select { width: 100%; min-width: 0; height: 36px; padding: 0 12px; font-family: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-module-platform); border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); }
.dsh-bb-input::placeholder { color: var(--dsw-alias-label-tertiary); }
.dsh-bb-input:focus-visible, .dsh-bb-select:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.dsh-bb-input:disabled, .dsh-bb-select:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.dsh-bb-buttons { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.dsh-bb-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 36px; padding: 0 14px; font-family: inherit; font-size: 14px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary); background: transparent; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); cursor: pointer; white-space: nowrap; }
.dsh-bb-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-bb-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.dsh-bb-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.dsh-bb-btnPrimary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-color: transparent; }
.dsh-bb-btnPrimary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dsh-bb-switchWrap { display: inline-flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.dsh-bb-switchLabel { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dsh-bb-switch { position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l3); cursor: pointer; transition: background 0.12s ease; }
.dsh-bb-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.dsh-bb-switch:disabled { cursor: default; opacity: 0.5; }
.dsh-bb-switch:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
.dsh-bb-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb); transition: transform 0.12s ease; }
.dsh-bb-switch[aria-checked='true'] .dsh-bb-thumb { background: var(--dsw-alias-label-primary-foreground); transform: translateX(16px); }
.dsh-bb-notice { margin: 0; padding: 10px 12px; border-radius: 10px; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-bb-noticeError { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.dsh-bb-noticeOk { color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dsh-bb-foot { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
@media (max-width: 600px) {
  .dsh-bb-row { gap: 8px; }
}
`;

window.__ModuleLoader__.load({
  id: 'dsh-browser-bidi',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'browserBidiSettings';
    const ENTRY_ID = 'browser-bidi';
    const PACKAGE_NAME = 'dsh-browser-bidi';
    const API = '/dsh-browser-bidi';

    const zh = {
      title: 'Bidi 浏览器控制',
      intro: '这些值实时生效：连接参数在下次连接时使用，租约设置在下一次工具调用时生效。上传、下载与截图落盘都受 DSH 文件沙箱约束。',
      browserSection: '浏览器',
      runStatus: '运行状态',
      notRunning: '未运行',
      runningHeaded: '运行中 · 有头',
      runningHeadless: '运行中 · 无头',
      runningUnknown: '运行中 · 模式未知（外部实例）',
      checking: '检查中…',
      refresh: '刷新',
      launchHeaded: '以有头方式打开浏览器',
      relaunchHeaded: '重启为有头模式',
      installBrowser: '安装 / 定位浏览器',
      installHint: '点击后先查找已安装的 Firefox；找不到时通过 winget 或官方安装包安装（会弹出系统授权框）。装好后路径会自动填回上方「Firefox 路径」。',
      execMode: '执行时默认模式',
      modeHeadless: '无头（后台，更快）',
      modeHeaded: '有头（可见，可接管）',
      firefoxPath: 'Firefox 路径',
      profilePath: 'Profile 路径（留空用 ~/.dsh/browser-bidi-profile）',
      debugPort: 'BiDi 调试端口',
      marionettePort: 'Marionette 端口（仅孤儿会话清理）',
      autoLaunch: '首次调用时自动启动 Firefox',
      toolsProfile: '工具档位（core 更省 token）',
      leaseMode: '页租约模式',
      allowScript: '允许执行页面脚本',
      allowCookieWrite: '允许写 cookie',
      downloadPath: '下载目录（留空用 ~/.dsh/browser-bidi-output/downloads；受沙箱约束）',
      allowDownloads: '允许浏览器保存下载文件',
      traceFile: '调用轨迹文件（可选，JSONL）',
      installerUrl: '安装包地址（留空用 Mozilla 官方地址）',
      toolsProfileCore: '精简（core）· 只注册常用工具，省 token',
      toolsProfileFull: '完整（full）· 注册全部工具',
      leaseModeOff: '关闭 · 不检查页租约',
      leaseModeWarn: '只提醒 · 他人占用时在结果里附警告',
      leaseModeEnforce: '强制 · 他人占用时拒绝操作',
      installSection: '安装 Firefox',
      installRowTitle: '没有找到可用的 Firefox',
      installButton: '定位 / 安装',
      launchNeedsFirefox: '还没有可用的 Firefox：先在下面「安装 Firefox」里定位或安装，再启动浏览器。',
      judgeSection: '决策模型（System One，可选）',
      judgeHint: '关闭时不会请求任何决策端点。打开后用于敏感操作守门、失效引用重定位、人机验证识别、批量验收、打转提示与字段匹配；这里只保存凭据引用名，不保存密钥值。',
      judgeType: '启用决策模型',
      judgeOff: '关闭（none）',
      judgeSystemOne: 'System One（systemone）',
      judgeUrl: '端点地址（System One 兼容）',
      judgeModel: '模型名',
      judgeApiKeyEnv: '供应商密钥（凭据引用）',
      judgeTimeoutMs: '单次超时（毫秒）',
      judgeMinConfidence: '最低置信度（0.5–0.99）',
      judgeKeyNone: '不使用密钥（端点免鉴权）',
      judgeKeyCustom: '自定义凭据引用…',
      judgeKeyCustomPlaceholder: '例如 OPENAI_API_KEY 或自定义变量名',
      judgeKeyHint: '从已配置的供应商密钥中选择，或自定义任意凭据引用。密钥值不会离开 Host。',
        judgeKeyMissing: '未配置',
        saving: '保存中…',
        saved: '已保存',
        refused: '被拒绝（可能被上层配置覆盖）',
        unavailable: 'Host 尚未提供此插件的配置表单。',
        draft: '有未保存的修改',
      launchFailed: '启动失败：',
      installFailed: '安装失败：',
      restartConfirm: '当前浏览器已在另一种模式下运行，重启会关闭它并丢失未保存的页面。',
      requestFailed: '请求失败：',
      panelTitle: '浏览器',
      panelDesc: '实时画面、网址栏和手动接管',
      panelEmpty: '浏览器还没启动。',
      panelStarting: '启动中…',
      panelLaunchIsolated: '无窗口启动',
      panelLaunchHeaded: '打开可见窗口',
      panelHeadedWarn: '浏览器窗口里的真实鼠标会盖住模型的悬停；要接管请用这个面板。',
      panelPick: '引用元素',
      panelPicking: '点选元素中…',
      panelPickHint: '点一下画面里的元素，就加进当前输入框。',
      panelPickInserted: '已加进输入框。',
      panelPickCopied: '输入框用不了，元素信息已复制。',
      panelPickNoInput: '当前会话没有可用的输入框。',
      panelPageDiff: '页面变化：',
      panelContentChanged: '内容已变化',
      panelNewTab: '新建标签页',
      panelCloseTab: '关闭标签页',
      tagLink: '链接',
      tagButton: '按钮',
      tagInput: '输入框',
      tagSelect: '下拉框',
      tagImage: '图片',
      tagHeading: '标题',
      tagParagraph: '段落',
      tagItem: '列表项',
      tagPage: '页面',
      tagArea: '区域',
      tagForm: '表单',
      tagTable: '表格',
      tagIcon: '图标',
      tagBlock: '区块',
      tagText: '文字',
      panelTakeover: '手动接管',
      panelTakeoverOff: '仅观看',
      panelTakeoverOn: '接管中',
      panelHint: '点一下画面就能打字；鼠标移动不会传给页面，模型的 hover 不会抢你的指针。',
      panelAddress: '网址',
      panelGo: '前往',
      panelBack: '后退',
      panelForward: '前进',
      panelReload: '刷新',
      panelPages: '页面',
      panelNoPage: '还没有页面。输入网址后点「前往」。',
      panelNoFrame: '等待画面…',
      panelFrameError: '拿不到画面。',
      panelStateError: '拿不到页面状态：',
      panelActionError: '操作失败：',
      panelStatusHeadless: '运行中 · 无窗口',
      panelStatusHeaded: '运行中 · 有头',
      panelStatusStopped: '未运行',
      panelSending: '处理中…',
      panelUntitled: '（无标题）',
    };
    const en = {
      title: 'Bidi browser control',
      intro: 'Values apply live: connection settings on the next connect, lease settings on the next tool call. Uploads, downloads and screenshot saves follow the DSH file sandbox.',
      browserSection: 'Browser',
      runStatus: 'Status',
      notRunning: 'Not running',
      runningHeaded: 'Running · headed',
      runningHeadless: 'Running · headless',
      runningUnknown: 'Running · mode unknown (external)',
      checking: 'Checking…',
      refresh: 'Refresh',
      launchHeaded: 'Open browser (headed)',
      relaunchHeaded: 'Restart headed',
      installBrowser: 'Install / locate browser',
      installHint: 'Looks for an installed Firefox first, then installs one via winget or the official installer (may prompt for elevation). A successful install fills "Firefox path" above.',
      execMode: 'Default mode for runs',
      modeHeadless: 'Headless (background, faster)',
      modeHeaded: 'Headed (visible, hand-over)',
      firefoxPath: 'Firefox path',
      profilePath: 'Profile path (empty uses ~/.dsh/browser-bidi-profile)',
      debugPort: 'BiDi debug port',
      marionettePort: 'Marionette port (orphan cleanup only)',
      autoLaunch: 'Auto-launch Firefox on first call',
      toolsProfile: 'Tool profile (core saves tokens)',
      leaseMode: 'Page lease mode',
      allowScript: 'Allow page script execution',
      allowCookieWrite: 'Allow cookie writes',
      downloadPath: 'Download folder (empty uses ~/.dsh/browser-bidi-output/downloads; sandbox applies)',
      allowDownloads: 'Allow the browser to save downloads',
      traceFile: 'Trace file (optional JSONL)',
      installerUrl: 'Installer URL (empty uses Mozilla)',
      toolsProfileCore: 'Core · register common tools only (fewer tokens)',
      toolsProfileFull: 'Full · register every tool',
      leaseModeOff: 'Off · no page lease checks',
      leaseModeWarn: 'Warn · attach a warning when another owner holds the page',
      leaseModeEnforce: 'Enforce · refuse actions while another owner holds the page',
      installSection: 'Install Firefox',
      installRowTitle: 'No usable Firefox found',
      installButton: 'Locate / install',
      launchNeedsFirefox: 'No usable Firefox yet: locate or install it under "Install Firefox" below before launching.',
      judgeSection: 'Decision model (System One, optional)',
      judgeHint: 'When off, no decision requests are sent. When on, it drives the sensitive-operation guard, stale-ref relocation, verification-wall detection, batch verification, repetition hints and field matching. Only the credential reference name is stored here, never the key value.',
      judgeType: 'Enable decision model',
      judgeOff: 'Off (none)',
      judgeSystemOne: 'System One (systemone)',
      judgeUrl: 'Endpoint URL (System One compatible)',
      judgeModel: 'Model name',
      judgeApiKeyEnv: 'Provider key (credential reference)',
      judgeTimeoutMs: 'Timeout per call (ms)',
      judgeMinConfidence: 'Minimum confidence (0.5–0.99)',
      judgeKeyNone: 'No key (endpoint needs no auth)',
      judgeKeyCustom: 'Custom credential reference…',
      judgeKeyCustomPlaceholder: 'e.g. OPENAI_API_KEY or a custom variable name',
      judgeKeyHint: 'Pick a configured provider key or type any credential reference. Key values never leave the Host.',
        judgeKeyMissing: 'not configured',
        saving: 'Saving…',
        saved: 'Saved',
        refused: 'Refused (a higher layer may override it)',
        unavailable: 'The Host does not serve a configuration form for this plugin yet.',
        draft: 'Unsaved changes',
      launchFailed: 'Launch failed: ',
      installFailed: 'Install failed: ',
      restartConfirm: 'The browser is running in the other mode. Restarting closes it and any unsaved pages.',
      requestFailed: 'Request failed: ',
      panelTitle: 'Browser',
      panelDesc: 'Live view, address bar and manual takeover',
      panelEmpty: 'The browser is not running.',
      panelStarting: 'Starting…',
      panelLaunchIsolated: 'Start without a window',
      panelLaunchHeaded: 'Open visible window',
      panelHeadedWarn: "A real mouse in the browser window can cover the model's hover; use this panel to take over.",
      panelPick: 'Reference element',
      panelPicking: 'Picking an element…',
      panelPickHint: 'Click an element in the view to add it to the input box.',
      panelPickInserted: 'Added to the input box.',
      panelPickCopied: 'No input box here; the element info was copied.',
      panelPickNoInput: 'This session has no usable input box.',
      panelPageDiff: 'Page changed: ',
      panelContentChanged: 'content changed',
      panelNewTab: 'New tab',
      panelCloseTab: 'Close tab',
      tagLink: 'link',
      tagButton: 'button',
      tagInput: 'input',
      tagSelect: 'select',
      tagImage: 'image',
      tagHeading: 'heading',
      tagParagraph: 'paragraph',
      tagItem: 'list item',
      tagPage: 'page',
      tagArea: 'area',
      tagForm: 'form',
      tagTable: 'table',
      tagIcon: 'icon',
      tagBlock: 'block',
      tagText: 'text',
      panelTakeover: 'Take over',
      panelTakeoverOff: 'View only',
      panelTakeoverOn: 'Takeover',
      panelHint: 'Click the view to type; mouse movement is never sent to the page, so model hovers never fight your pointer.',
      panelAddress: 'Address',
      panelGo: 'Go',
      panelBack: 'Back',
      panelForward: 'Forward',
      panelReload: 'Reload',
      panelPages: 'Page',
      panelNoPage: 'No page yet. Enter an address and press Go.',
      panelNoFrame: 'Waiting for the view…',
      panelFrameError: 'Could not get the view.',
      panelStateError: 'Could not get the page state: ',
      panelActionError: 'Action failed: ',
      panelStatusHeadless: 'Running · no window',
      panelStatusHeaded: 'Running · headed',
      panelStatusStopped: 'Not running',
      panelSending: 'Working…',
      panelUntitled: '(untitled)',
    };

    const FIELDS = [
      { key: 'firefoxPath', type: 'text' },
      { key: 'installerUrl', type: 'text' },
      { key: 'profilePath', type: 'text' },
      { key: 'debugPort', type: 'number' },
      { key: 'marionettePort', type: 'number' },
      { key: 'autoLaunch', type: 'bool' },
      { key: 'toolsProfile', type: 'select', options: ['core', 'full'], optionLabels: { core: 'toolsProfileCore', full: 'toolsProfileFull' } },
      { key: 'leaseMode', type: 'select', options: ['off', 'warn', 'enforce'], optionLabels: { off: 'leaseModeOff', warn: 'leaseModeWarn', enforce: 'leaseModeEnforce' } },
      { key: 'allowScript', type: 'bool' },
      { key: 'allowCookieWrite', type: 'bool' },
      { key: 'downloadPath', type: 'text' },
      { key: 'allowDownloads', type: 'bool' },
      { key: 'traceFile', type: 'text' },
    ];
    const JUDGE_FIELDS = [
      { key: 'judgeType', type: 'judgeType' },
      { key: 'judgeUrl', type: 'text' },
      { key: 'judgeModel', type: 'text' },
      { key: 'judgeApiKeyEnv', type: 'key' },
      { key: 'judgeTimeoutMs', type: 'number' },
      { key: 'judgeMinConfidence', type: 'number' },
    ];

    const S = {
      panel: {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
      },
      toolbar: {
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
        padding: '6px 8px', borderBottom: '1px solid var(--dsw-alias-border-l3)',
      },
      tabStrip: {
        display: 'flex', alignItems: 'flex-end', gap: 4, padding: '4px 8px 0',
        borderBottom: '1px solid var(--dsw-alias-border-l3)',
        overflowX: 'auto', overflowY: 'hidden',
      },
      tab: {
        display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto',
        maxWidth: 200, padding: '4px 8px', borderRadius: '8px 8px 0 0',
        border: '1px solid var(--dsw-alias-border-l3)', borderBottom: 'none',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', fontSize: 12,
      },
      tabActive: {
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
      },
      tabTitle: {
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 150,
      },
      tabClose: {
        font: 'inherit', fontSize: 12, lineHeight: 1, padding: 0, width: 16, height: 16,
        border: 'none', borderRadius: 4, background: 'transparent',
        color: 'var(--dsw-alias-label-caption)', cursor: 'pointer',
      },
      tabAdd: {
        font: 'inherit', fontSize: 14, lineHeight: 1, padding: '2px 8px', marginBottom: 3,
        border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 6,
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer',
      },
      iconBtn: {
        font: 'inherit', fontSize: 14, lineHeight: 1, width: 28, height: 28, padding: 0,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)', cursor: 'pointer',
      },
      takeoverBtn: {
        font: 'inherit', fontSize: 12, lineHeight: 1, height: 28, padding: '0 10px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', whiteSpace: 'nowrap',
      },
      takeoverOn: {
        border: '1px solid var(--dsw-alias-button-primary-fill)',
        background: 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-inverted)',
      },
      panelInput: {
        font: 'inherit', fontSize: 12, height: 28, padding: '0 8px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3)',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
        minWidth: 80, flex: '1 1 120px', boxSizing: 'border-box',
      },
      view: {
        flex: 1, minHeight: 120, overflow: 'auto', position: 'relative',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'var(--dsw-alias-bg-layer-2)', outline: 'none',
      },
      frame: {
        display: 'block', maxWidth: '100%', maxHeight: '100%',
        width: 'auto', height: 'auto', margin: 'auto', userSelect: 'none',
      },
      panelFooter: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        padding: '4px 8px', borderTop: '1px solid var(--dsw-alias-border-l3)',
        fontSize: 11, color: 'var(--dsw-alias-label-caption)', minHeight: 24,
      },
      panelEmptyBox: {
        flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: 10, padding: 20, textAlign: 'center',
        fontSize: 12, color: 'var(--dsw-alias-label-secondary)',
      },
    };

    /** One JSON request against this plugin's host routes. */
    async function api(path, init) {
      const options = { method: 'GET', ...init };
      options.headers = { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) };
      const response = await fetch(API + path, options);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    }

    function useForm(form) {
      const [snap, setSnap] = React.useState(form.getSnapshot());
      React.useEffect(() => form.subscribe(() => setSnap(form.getSnapshot())), [form]);
      return snap;
    }

    const SPECIAL_KEYS = {
      Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape',
      Delete: 'Delete', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
      ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Home: 'Home', End: 'End',
      PageUp: 'PageUp', PageDown: 'PageDown',
    };

    function GlobeIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.2, 'aria-hidden': true,
        style: { display: 'block' },
      },
        h('circle', { cx: 8, cy: 8, r: 5.6 }),
        h('path', { d: 'M2.6 8h10.8M8 2.4c2.4 2.4 2.4 8.8 0 11.2M8 2.4c-2.4 2.4-2.4 8.8 0 11.2' }));
    }

    const PAGE_POLL_MS = 2200;
    const FRAME_POLL_MS = 850;
    const ELEMENT_SOURCE = 'bidi-element';

    function tagLabel(tag, t) {
      const key = {
        a: 'tagLink', button: 'tagButton', input: 'tagInput', textarea: 'tagInput',
        select: 'tagSelect', img: 'tagImage', h1: 'tagHeading', h2: 'tagHeading',
        h3: 'tagHeading', h4: 'tagHeading', h5: 'tagHeading', h6: 'tagHeading',
        p: 'tagParagraph', li: 'tagItem', body: 'tagPage', html: 'tagPage',
        main: 'tagArea', nav: 'tagArea', form: 'tagForm', table: 'tagTable',
        path: 'tagIcon', svg: 'tagIcon', g: 'tagIcon', use: 'tagIcon',
        circle: 'tagIcon', rect: 'tagIcon', div: 'tagBlock', span: 'tagText',
      }[String(tag || '').toLowerCase()];
      return key && typeof t === 'function' ? t(key) : (tag || 'element');
    }

    function elementLabel(element, t) {
      const tag = (element && element.tag) || 'element';
      const name = String((element && (element.name || element.text)) || '')
        .replace(/\s+/g, ' ').trim().slice(0, 40);
      const label = tagLabel(tag, t);
      const core = tag === 'body' || tag === 'html'
        ? label
        : (name ? `${label} "${name}"` : label);
      let where = String((element && element.title) || '').replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!where && element && element.url) {
        try { where = new URL(element.url).host; } catch { where = ''; }
      }
      return where ? `${where} · ${core}` : core;
    }

    function elementModelText(element) {
      const lines = [`[浏览器元素] <${(element && element.tag) || '?'}>`];
      if (element && element.role) lines.push(`role: ${element.role}`);
      if (element && element.name) lines.push(`name: ${element.name}`);
      if (element && element.text) lines.push(`text: ${element.text}`);
      if (element && element.selector) lines.push(`selector: ${element.selector}`);
      if (element && element.title) lines.push(`pageTitle: ${element.title}`);
      if (element && element.url) lines.push(`page: ${element.url}`);
      return lines.join('\n');
    }

    function elementFromRef(ref) {
      try { return JSON.parse(String(ref)); } catch { return { tag: String(ref) }; }
    }

    function diffLines(diff, t) {
      const parts = [];
      if (diff.url) parts.push(diff.url.to);
      if (diff.title) parts.push(diff.title.to);
      if (diff.dialogs && diff.dialogs.added && diff.dialogs.added.length) {
        parts.push(`+${diff.dialogs.added.join(' / ')}`);
      }
      if (diff.dialogs && diff.dialogs.removed && diff.dialogs.removed.length) {
        parts.push(`-${diff.dialogs.removed.join(' / ')}`);
      }
      if (diff.content && t) parts.push(t('panelContentChanged'));
      return parts.join(' · ');
    }

    /**
     * Add one browser element as a reference chip. DSH exposes this through
     * `sessions.scope(sessionId)` + the `slash/input-insert-reference`
     * scoped event; the source registered in apply() supplies the model text.
     */
    function insertElementReference(ctx, scope, element, t) {
      const sessionId = scope && scope.sessionId;
      if (!ctx || !sessionId) return { ok: false, message: 'no session scope' };
      const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : null;
      const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : null;
      if (!sessions || typeof sessions.scope !== 'function' || !conversation || !conversation.input) {
        return { ok: false, message: 'conversation service unavailable' };
      }
      const actx = sessions.scope(sessionId);
      if (!actx) return { ok: false, message: 'session scope unavailable' };
      let input;
      try { input = conversation.input.for(actx); } catch (error) {
        return { ok: false, message: String(error && error.message ? error.message : error) };
      }
      const before = input.state.getSnapshot();
      if (before.phase !== 'plain' && before.phase !== 'claimed') {
        return { ok: false, message: 'composer is busy' };
      }
      const chipExtra = (before.occurrences || [])
        .reduce((total, item) => total + Math.max(1, item.length || 1) - 1, 0);
      const detectEnd = input.projection && input.projection.detectText
        ? input.projection.detectText.length
        : Math.max(0, before.draft.length - chipExtra);
      const ref = JSON.stringify(element);
      actx.emit('slash/input-insert-reference', {
        reference: {
          source: ELEMENT_SOURCE,
          ref,
          label: elementLabel(element, t),
          clipboardText: elementLabel(element, t),
        },
        span: { draftRev: before.draftRev, start: detectEnd, end: detectEnd },
      });
      const after = input.state.getSnapshot();
      if (after.draftRev === before.draftRev) return { ok: false, message: 'composer refused insertion' };
      try { input.focus(); } catch { /* focus is cosmetic */ }
      return { ok: true };
    }

    /**
     * Live browser view in the right sidebar. The screenshot is polled from
     * this plugin's Host routes; takeover forwards only explicit clicks,
     * wheels and keys. Pointer movement is deliberately not forwarded, so a
     * model `bidi_hover` and the human's local mouse cannot fight.
     */
    function BrowserPanel(props) {
      const t = props.t;
      const visible = props.visible !== false;
      const [snap, setSnap] = React.useState(null);
      const [pageId, setPageId] = React.useState(null);
      const [frame, setFrame] = React.useState({ src: null, w: 0, h: 0, at: 0 });
      const [takeover, setTakeover] = React.useState(false);
      const [picking, setPicking] = React.useState(false);
      const [address, setAddress] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [notice, setNotice] = React.useState(null);
      const viewRef = React.useRef(null);
      const imgRef = React.useRef(null);
      const addressRef = React.useRef(null);
      const manualPage = React.useRef(false);
      const inflight = React.useRef(false);
      const typeBuffer = React.useRef('');
      const typeTimer = React.useRef(null);
      const lastWheel = React.useRef(0);
      const pageIdRef = React.useRef(null);
      const activePageIdRef = React.useRef(null);
      const frameRef = React.useRef(frame);
      const actRef = React.useRef(null);
      pageIdRef.current = pageId;
      activePageIdRef.current = snap && snap.activePageId;
      frameRef.current = frame;

      const activePage = React.useMemo(() => {
        const pages = (snap && snap.pages) || [];
        return pages.find((page) => page.id === pageId) || null;
      }, [snap, pageId]);
      const activeUrl = activePage ? activePage.url : '';
      const capturable = Boolean(activePage && activePage.url && !/^about:/i.test(activePage.url));

      const act = async (action, payload) => {
        setBusy(action);
        setNotice(null);
        try {
          const targetPage = pageIdRef.current && pageIdRef.current !== activePageIdRef.current
            ? pageIdRef.current
            : undefined;
          const data = await api('/live/action', {
            method: 'POST',
            body: JSON.stringify({ action, ...(targetPage ? { pageId: targetPage } : {}), ...(payload || {}) }),
          });
          if (data.state) setSnap(data.state);
          if (action === 'navigate' && data.result && data.result.pageId) {
            manualPage.current = true;
            setPageId(data.result.pageId);
          }
          if (data.pageDiff) {
            const text = diffLines(data.pageDiff, t);
            if (text) setNotice({ kind: 'diff', text: t('panelPageDiff') + text });
          }
          return data;
        } catch (error) {
          setNotice({ kind: 'action', text: t('panelActionError') + String(error && error.message ? error.message : error) });
          return null;
        } finally {
          setBusy('');
        }
      };
      actRef.current = act;

      React.useEffect(() => {
        if (!visible) return undefined;
        let cancelled = false;
        const load = async () => {
          try {
            const data = await api('/live/state');
            if (cancelled) return;
            setSnap(data);
            setPageId((previous) => {
              const pages = data.pages || [];
              if (manualPage.current && previous && pages.some((page) => page.id === previous)) return previous;
              return data.activePageId || (pages[0] ? pages[0].id : null);
            });
          } catch (error) {
            if (cancelled) return;
            setSnap((previous) => ({
              ...(previous || {}),
              ok: false, running: false,
              error: t('panelStateError') + String(error && error.message ? error.message : error),
            }));
          }
        };
        void load();
        const timer = setInterval(() => { void load(); }, PAGE_POLL_MS);
        return () => { cancelled = true; clearInterval(timer); };
      }, [visible, t]);

      React.useEffect(() => {
        const input = addressRef.current;
        if (!input || document.activeElement === input) return;
        if (activeUrl) setAddress(activeUrl);
      }, [activeUrl]);

      React.useEffect(() => {
        setFrame({ src: null, w: 0, h: 0, at: 0 });
      }, [pageId]);

      React.useEffect(() => {
        if (!visible || !snap || !snap.running || !capturable) return undefined;
        let cancelled = false;
        const tick = () => {
          if (cancelled || inflight.current) return;
          inflight.current = true;
          const targetPage = pageIdRef.current && pageIdRef.current !== activePageIdRef.current
            ? pageIdRef.current
            : '';
          const query = `t=${Date.now()}&quality=0.62${targetPage ? `&pageId=${encodeURIComponent(targetPage)}` : ''}`;
          const url = `${API}/live/frame?${query}`;
          const image = new Image();
          image.onload = () => {
            inflight.current = false;
            if (cancelled) return;
            setFrame({ src: url, w: image.naturalWidth, h: image.naturalHeight, at: Date.now() });
            setNotice((current) => (current && current.kind === 'frame' ? null : current));
          };
          image.onerror = () => {
            inflight.current = false;
            if (cancelled) return;
            setNotice({ kind: 'frame', text: t('panelFrameError') });
          };
          image.src = url;
        };
        tick();
        const timer = setInterval(tick, FRAME_POLL_MS);
        return () => {
          cancelled = true;
          inflight.current = false;
          clearInterval(timer);
        };
      }, [visible, pageId, snap && snap.running, capturable, t]);

      const flushType = () => {
        if (typeTimer.current) {
          clearTimeout(typeTimer.current);
          typeTimer.current = null;
        }
        const text = typeBuffer.current;
        typeBuffer.current = '';
        if (text) void actRef.current('type', { text });
      };

      React.useEffect(() => () => {
        if (typeTimer.current) clearTimeout(typeTimer.current);
      }, []);

      React.useEffect(() => {
        const element = viewRef.current;
        if (!element || !takeover || !visible) return undefined;
        const onWheel = (event) => {
          const img = imgRef.current;
          const current = frameRef.current;
          if (!img || !current.w) return;
          event.preventDefault();
          const now = Date.now();
          if (now - lastWheel.current < 60) return;
          lastWheel.current = now;
          const rect = img.getBoundingClientRect();
          const x = (event.clientX - rect.left) * current.w / Math.max(1, rect.width);
          const y = (event.clientY - rect.top) * current.h / Math.max(1, rect.height);
          void actRef.current('wheel', { x, y, dx: event.deltaX, dy: event.deltaY });
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
      }, [takeover, visible]);

      const pointOf = (event) => {
        const img = imgRef.current;
        const current = frame;
        if (!img || !current.w || !current.h) return null;
        const rect = img.getBoundingClientRect();
        const x = (event.clientX - rect.left) * current.w / Math.max(1, rect.width);
        const y = (event.clientY - rect.top) * current.h / Math.max(1, rect.height);
        if (x < 0 || y < 0 || x > current.w || y > current.h) return null;
        return { x, y };
      };

      const pickElement = async (point) => {
        setPicking(false);
        const data = await act('element', point);
        const element = data && data.result && data.result.element;
        if (!element) return;
        const outcome = insertElementReference(props.ctx, props.scope, element, t);
        if (outcome.ok) {
          setNotice({ kind: 'ok', text: t('panelPickInserted') });
          return;
        }
        let copied = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(elementModelText(element));
            copied = true;
          }
        } catch { /* clipboard may be unavailable */ }
        setNotice({
          kind: 'action',
          text: copied ? t('panelPickCopied') : `${t('panelPickNoInput')} ${outcome.message || ''}`.trim(),
        });
      };

      const onClick = (event) => {
        if (!takeover && !picking) return;
        const point = pointOf(event);
        if (!point) return;
        event.preventDefault();
        viewRef.current?.focus();
        if (picking) {
          void pickElement(point);
          return;
        }
        void act('click', {
          ...point,
          button: event.button === 2 ? 'right' : 'left',
          clickCount: event.detail >= 2 ? 2 : 1,
        });
      };

      const onKeyDown = (event) => {
        if (!takeover || event.isComposing) return;
        if (event.ctrlKey || event.metaKey || event.altKey) {
          if (event.key.length === 1) {
            event.preventDefault();
            flushType();
            const modifiers = [
              event.ctrlKey ? 'ctrl' : '',
              event.metaKey ? 'meta' : '',
              event.altKey ? 'alt' : '',
            ].filter(Boolean);
            void act('key', { key: [...modifiers, event.key].join('+') });
          }
          return;
        }
        const special = SPECIAL_KEYS[event.key];
        if (special) {
          event.preventDefault();
          flushType();
          void act('key', { key: special });
          return;
        }
        if (event.key.length === 1) {
          event.preventDefault();
          typeBuffer.current += event.key;
          if (!typeTimer.current) {
            typeTimer.current = setTimeout(() => {
              typeTimer.current = null;
              flushType();
            }, 80);
          }
        }
      };

      const newTab = async () => {
        const data = await act('new', {});
        if (data && data.result && data.result.pageId) {
          manualPage.current = true;
          setPageId(data.result.pageId);
        }
      };

      const closeTab = async (id) => {
        const data = await act('close', { pageId: id });
        if (data) {
          setPageId((previous) => (previous === id ? null : previous));
        }
      };

      const go = async () => {
        const url = address.trim();
        if (!url) return;
        if (!snap || !snap.running) {
          const started = await act('launch', { isolated: true });
          if (!started) return;
        }
        await act('navigate', { url });
      };

      const statusText = !snap
        ? t('checking')
        : (snap.running
          ? (snap.headless === false ? t('panelStatusHeaded') : t('panelStatusHeadless'))
          : t('panelStatusStopped'));
      const pages = (snap && snap.pages) || [];
      const noticeText = notice && notice.text
        ? notice.text
        : (busy ? `${t('panelSending')} ${busy}` : null);
      const hintText = picking
        ? t('panelPickHint')
        : (snap && snap.running && snap.headless === false
          ? t('panelHeadedWarn')
          : (takeover ? t('panelHint') : t('panelTakeoverOff')));

      return h('div', { style: S.panel },
        h('div', { style: S.toolbar },
          h('button', {
            type: 'button', style: S.iconBtn, title: t('panelBack'), 'aria-label': t('panelBack'),
            disabled: Boolean(busy) || !pages.length,
            onClick: () => act('back'),
          }, '‹'),
          h('button', {
            type: 'button', style: S.iconBtn, title: t('panelForward'), 'aria-label': t('panelForward'),
            disabled: Boolean(busy) || !pages.length,
            onClick: () => act('forward'),
          }, '›'),
          h('button', {
            type: 'button', style: S.iconBtn, title: t('panelReload'), 'aria-label': t('panelReload'),
            disabled: Boolean(busy) || !pages.length,
            onClick: () => act('reload'),
          }, '↻'),
          h('input', {
            ref: addressRef, style: S.panelInput, value: address,
            placeholder: t('panelAddress'), 'aria-label': t('panelAddress'),
            onChange: (event) => setAddress(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void go();
              }
            },
          }),
          h('button', {
            type: 'button', style: S.iconBtn, title: t('panelGo'), 'aria-label': t('panelGo'),
            disabled: Boolean(busy),
            onClick: () => { void go(); },
          }, '➜'),
          h('button', {
            type: 'button', 'aria-pressed': takeover,
            style: takeover ? { ...S.takeoverBtn, ...S.takeoverOn } : S.takeoverBtn,
            title: t('panelTakeover'),
            onClick: () => {
              setTakeover((value) => {
                if (!value) setTimeout(() => viewRef.current?.focus(), 0);
                return !value;
              });
            },
          }, takeover ? t('panelTakeoverOn') : t('panelTakeoverOff')),
          h('button', {
            type: 'button', 'aria-pressed': picking,
            style: picking ? { ...S.takeoverBtn, ...S.takeoverOn } : S.takeoverBtn,
            title: t('panelPickHint'),
            disabled: !capturable || Boolean(busy),
            onClick: () => setPicking((value) => !value),
          }, picking ? t('panelPicking') : t('panelPick'))),

        pages.length > 0 && h('div', { style: S.tabStrip },
          ...pages.map((page) => h('div', {
            key: page.id,
            style: page.id === pageId ? { ...S.tab, ...S.tabActive } : S.tab,
            title: page.title || page.url || t('panelUntitled'),
            onClick: () => {
              manualPage.current = true;
              setPageId(page.id);
            },
          },
            h('span', { style: S.tabTitle }, page.title || page.url || t('panelUntitled')),
            h('button', {
              type: 'button', style: S.tabClose, title: t('panelCloseTab'), 'aria-label': t('panelCloseTab'),
              onClick: (event) => { event.stopPropagation(); void closeTab(page.id); },
            }, '×'))),
          h('button', {
            type: 'button', style: S.tabAdd, title: t('panelNewTab'), 'aria-label': t('panelNewTab'),
            onClick: () => { void newTab(); },
          }, '+')),

        (snap && snap.running && capturable && frame.src)
          ? h('div', {
            ref: viewRef, tabIndex: 0,
            style: { ...S.view, cursor: (takeover || picking) ? 'crosshair' : 'default' },
            onPointerDown: () => viewRef.current?.focus(),
            onClick,
            onContextMenu: (event) => { if (takeover || picking) event.preventDefault(); },
            onKeyDown,
          }, h('img', {
            ref: imgRef, src: frame.src, alt: '',
            draggable: false, style: S.frame,
          }))
          : h('div', { style: S.panelEmptyBox },
            h('div', null, snap && snap.running
              ? (capturable ? t('panelNoFrame') : t('panelNoPage'))
              : t('panelEmpty')),
            (!snap || !snap.running) && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, width: 'min(260px, 100%)' } },
              h('button', {
                type: 'button', style: { ...S.button, width: '100%', borderColor: 'var(--dsw-alias-button-primary-fill)' },
                disabled: Boolean(busy),
                onClick: () => { void act('launch', { isolated: true }); },
              }, busy === 'launch' ? t('panelStarting') : t('panelLaunchIsolated')),
              h('button', {
                type: 'button', style: { ...S.button, width: '100%' },
                disabled: Boolean(busy),
                onClick: () => { void act('launch', { headed: true }); },
              }, t('panelLaunchHeaded')))),

        h('div', { style: S.panelFooter },
          h('span', { style: notice && (notice.kind === 'error' || notice.kind === 'action') ? S.error : S.hint },
            noticeText || hintText),
          h('span', null, `${statusText}${frame.at ? ` · ${new Date(frame.at).toLocaleTimeString()}` : ''}`)));
    }

    function SettingsPage(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => zh[key] ?? key;
      const form = props.form;
      const formRef = React.useRef(form);
      formRef.current = form;
      const snap = useForm(formRef.current);
      const [draft, setDraft] = React.useState({});
      const [busy, setBusy] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [browserState, setBrowserState] = React.useState(null);
      const [install, setInstall] = React.useState(null);
      const [pendingRestart, setPendingRestart] = React.useState(false);
      const [checking, setChecking] = React.useState(true);
      const [customKey, setCustomKey] = React.useState(false);

      const refresh = React.useCallback(async () => {
        setChecking(true);
        try {
          const data = await api('/status');
          setBrowserState(data);
          if (data.install) setInstall(data.install);
        } catch (error) {
          setBrowserState({ ok: false, error: String(error && error.message ? error.message : error) });
        } finally {
          setChecking(false);
        }
      }, []);

      React.useEffect(() => { void refresh(); }, [refresh]);

      const startHeaded = async (restart) => {
        setBusy('launch');
        setNotice(null);
        setPendingRestart(false);
        try {
          const data = await api('/launch', { method: 'POST', body: JSON.stringify({ headed: true, restart }) });
          if (data.needsRestart) {
            setPendingRestart(true);
            setNotice({ ok: true, kind: 'notice', text: t('restartConfirm') });
          } else {
            setNotice({ ok: true, kind: 'notice', text: `${t('runStatus')} · ${data.headless ? t('runningHeadless') : t('runningHeaded')}` });
            await refresh();
          }
        } catch (error) {
          setNotice({ ok: false, kind: 'notice', text: t('launchFailed') + String(error && error.message ? error.message : error) });
        } finally {
          setBusy(null);
        }
      };

      const startInstall = async () => {
        setBusy('install');
        setNotice(null);
        try {
          const data = await api('/install', { method: 'POST', body: '{}' });
          setInstall(data.install);
        } catch (error) {
          setNotice({ ok: false, kind: 'notice', text: t('installFailed') + String(error && error.message ? error.message : error) });
        } finally {
          setBusy(null);
        }
      };

      React.useEffect(() => {
        if (!install || install.phase === 'done' || install.phase === 'idle') return;
        const timer = setInterval(() => {
          void api('/install-status').then((data) => setInstall(data.install)).catch(() => {});
        }, 1000);
        return () => clearInterval(timer);
      }, [install?.phase]);

      // A successful install fills the Firefox path, so the tools use it at once.
      const appliedPath = React.useRef(null);
      React.useEffect(() => {
        if (!install?.ok || !install.path || appliedPath.current === install.path) return;
        appliedPath.current = install.path;
        void form.set('firefoxPath', install.path).catch(() => {});
        void refresh();
      }, [install?.ok, install?.path]);

      React.useEffect(() => {
        if (snap.status !== 'ready' || !snap.value) return;
        setDraft({});
        setCustomKey(false);
      }, [snap.revision, snap.status]);

      const value = snap.value || {};
      const current = (key) => (Object.hasOwn(draft, key) ? draft[key] : value[key]);
      const set = async (key, next) => {
        setBusy(key);
        setNotice(null);
        try {
          const accepted = await form.set(key, next);
          setNotice(accepted ? { ok: true, key } : { ok: false, key });
          if (accepted) setDraft((prev) => { const copy = { ...prev }; delete copy[key]; return copy; });
        } catch (error) {
          setNotice({ ok: false, key, message: String(error && error.message ? error.message : error) });
        } finally {
          setBusy(null);
        }
      };

      const statusText = (() => {
        if (checking && !browserState) return t('checking');
        if (!browserState) return t('checking');
        if (browserState.error) return browserState.error;
        if (!browserState.running) return t('notRunning');
        if (browserState.headless === true) return t('runningHeadless');
        if (browserState.headless === false) return t('runningHeaded');
        return t('runningUnknown');
      })();

      const installText = install && install.phase !== 'idle'
        ? `${install.message || install.phase}${install.percent ? ` · ${install.percent}%` : ''}${install.path ? ` · ${install.path}` : ''}`
        : null;

      const providerKeys = Array.isArray(browserState?.judge?.providerKeys)
        ? browserState.judge.providerKeys : [];
      const refOptions = new Set(providerKeys.map((item) => item.ref));

      // Text/select fields stack like the official SettingsValueField (label above, control below);
      // switch fields stay as an official SettingsRow (text left, control right).
      const row = (key, control, extra) => h('div', { className: 'dsh-bb-row dsh-bb-row--stack', key, ...(extra || {}) },
        h('label', { className: 'dsh-bb-rowText', htmlFor: `bidi-${key}` }, t(key)),
        control);

      const renderField = (field) => {
        const id = `bidi-${field.key}`;
        const disabled = !snap.writable || busy === field.key;
        if (field.type === 'bool') {
          const checked = Boolean(current(field.key));
          return h('div', { className: 'dsh-bb-row', key: field.key, role: 'group', 'aria-label': t(field.key) },
            h('label', { className: 'dsh-bb-rowText' }, t(field.key)),
            h('button', {
              id, type: 'button', role: 'switch', className: 'dsh-bb-switch',
              'aria-checked': checked, 'aria-label': t(field.key), disabled,
              onClick: () => set(field.key, !checked),
            }, h('span', { className: 'dsh-bb-thumb' })));
        }
        if (field.type === 'select' || field.type === 'judgeType') {
          const options = field.options || ['none', 'systemone'];
          const optionLabel = (option) => (field.type === 'judgeType'
            ? t(option === 'systemone' ? 'judgeSystemOne' : 'judgeOff')
            : t(field.optionLabels?.[option] || option));
          return row(field.key, h('select', {
            id, className: 'dsh-bb-select',
            value: String(current(field.key) ?? ''), disabled,
            onChange: (event) => set(field.key, event.target.value),
          }, ...options.map((option) => h('option', { key: option, value: option }, optionLabel(option)))), { role: 'group', 'aria-label': t(field.key) });
        }
        if (field.type === 'key') {
          const currentRef = String(current('judgeApiKeyEnv') ?? '');
          const isCustom = customKey || (currentRef !== '' && !refOptions.has(currentRef));
          const selectValue = isCustom ? '__custom__' : currentRef;
          const edited = Object.hasOwn(draft, 'judgeApiKeyEnv');
          const options = [h('option', { key: '__none__', value: '' }, t('judgeKeyNone'))];
          for (const item of providerKeys) {
            const names = (item.providers || []).map((provider) => provider.name || provider.id).join(', ');
            const missing = item.configured ? '' : ` (${t('judgeKeyMissing')})`;
            options.push(h('option', { key: item.ref, value: item.ref },
              `${item.ref}${names ? ` · ${names}` : ''}${missing}`));
          }
          options.push(h('option', { key: '__custom__', value: '__custom__' }, t('judgeKeyCustom')));
          return h('div', { className: 'dsh-bb-row dsh-bb-row--stack', key: field.key },
            h('label', { className: 'dsh-bb-rowText', htmlFor: id }, t(field.key)),
            h('select', {
              id, className: 'dsh-bb-select', value: selectValue,
              disabled: !snap.writable || busy === 'judgeApiKeyEnv',
              onChange: (event) => {
                const next = event.target.value;
                if (next === '__custom__') {
                  setCustomKey(true);
                  return;
                }
                setCustomKey(false);
                setDraft((prev) => { const copy = { ...prev }; delete copy.judgeApiKeyEnv; return copy; });
                set('judgeApiKeyEnv', next);
              },
            }, ...options),
            isCustom && h('input', {
              id: 'bidi-judgeApiKeyEnv-custom', className: 'dsh-bb-input', type: 'text',
              value: edited ? draft.judgeApiKeyEnv : currentRef,
              placeholder: t('judgeKeyCustomPlaceholder'),
              disabled: !snap.writable || busy === 'judgeApiKeyEnv',
              onChange: (event) => setDraft((prev) => ({ ...prev, judgeApiKeyEnv: event.target.value })),
              onBlur: () => {
                if (edited) set('judgeApiKeyEnv', String(draft.judgeApiKeyEnv ?? '').trim());
              },
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              },
            }),
            h('p', { className: 'dsh-bb-hint' }, t('judgeKeyHint')));
        }
        const edited = Object.hasOwn(draft, field.key);
        return row(field.key, h('input', {
          id, className: 'dsh-bb-input',
          type: field.type === 'number' ? 'number' : 'text',
          value: edited ? draft[field.key] : (current(field.key) ?? ''),
          disabled,
          onChange: (event) => setDraft((prev) => ({ ...prev, [field.key]: event.target.value })),
          onBlur: () => {
            if (edited) set(field.key, field.type === 'number' ? Number(draft[field.key]) : draft[field.key]);
          },
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          },
        }));
      };

      const installBusy = busy === 'install';
      const installNeeded = Boolean(browserState?.installNeeded);
      const noFirefox = Boolean(browserState) && (installNeeded || browserState.firefoxExists === false && !browserState.detectedPath);

      return h('div', { className: 'dsh-bb-page' },
        h('style', null, SETTINGS_CSS),
        h('h2', { className: 'dsh-bb-title' }, t('title')),
        h('p', { className: 'dsh-bb-desc' }, t('intro')),
        snap.status === 'unavailable' && h('div', { className: 'dsh-bb-notice dsh-bb-noticeError', role: 'alert' }, t('unavailable')),

        h('section', { className: 'dsh-bb-section' },
          h('h3', { className: 'dsh-bb-sectionTitle' }, t('browserSection')),
          h('div', { className: 'dsh-bb-card' },
            h('div', { className: 'dsh-bb-row' },
              h('span', { className: 'dsh-bb-rowText' }, t('runStatus')),
              h('span', { className: 'dsh-bb-value' }, statusText)),
            h('div', { className: 'dsh-bb-row dsh-bb-row--stack', role: 'group', 'aria-label': t('execMode') },
              h('label', { className: 'dsh-bb-rowText', htmlFor: 'bidi-mode' }, t('execMode')),
              h('select', {
                id: 'bidi-mode', className: 'dsh-bb-select',
                value: current('headless') === false ? 'headed' : 'headless',
                disabled: !snap.writable || busy === 'headless',
                onChange: (event) => set('headless', event.target.value === 'headless'),
              },
                h('option', { value: 'headless' }, t('modeHeadless')),
                h('option', { value: 'headed' }, t('modeHeaded')))),
            h('div', { className: 'dsh-bb-row' },
              h('div', { className: 'dsh-bb-buttons' },
                h('button', {
                  type: 'button', className: 'dsh-bb-btn', disabled: Boolean(busy) || noFirefox,
                  title: noFirefox ? t('launchNeedsFirefox') : undefined,
                  onClick: () => startHeaded(false),
                }, busy === 'launch' ? t('checking') : t('launchHeaded')),
                pendingRestart && h('button', {
                  type: 'button', className: 'dsh-bb-btn', disabled: Boolean(busy),
                  onClick: () => startHeaded(true),
                }, t('relaunchHeaded')),
                h('button', {
                  type: 'button', className: 'dsh-bb-btn', disabled: Boolean(busy) || checking,
                  onClick: () => { void refresh(); },
                }, t('refresh')))),
            noFirefox && h('div', { className: 'dsh-bb-row dsh-bb-row--stack' },
              h('p', { className: 'dsh-bb-hint', role: 'note' }, t('launchNeedsFirefox'))),
            ...FIELDS.map(renderField))),

        noFirefox && h('section', { className: 'dsh-bb-section' },
          h('h3', { className: 'dsh-bb-sectionTitle' }, t('installSection')),
          h('div', { className: 'dsh-bb-card' },
            h('div', { className: 'dsh-bb-row' },
              h('div', { className: 'dsh-bb-rowText' }, t('installRowTitle')),
              h('button', {
                type: 'button', className: 'dsh-bb-btn dsh-bb-btnPrimary', disabled: Boolean(busy),
                onClick: startInstall, 'aria-busy': installBusy,
              }, installBusy ? t('checking') : t('installButton'))),
            h('div', { className: 'dsh-bb-row dsh-bb-row--stack' },
              h('p', { className: 'dsh-bb-hint' }, t('installHint'))),
            installText ? h('div', { className: 'dsh-bb-row dsh-bb-row--stack' },
              h('div', { className: install.ok === false ? 'dsh-bb-notice dsh-bb-noticeError' : 'dsh-bb-hint' }, installText)) : null)),

        h('section', { className: 'dsh-bb-section' },
          h('h3', { className: 'dsh-bb-sectionTitle' }, t('judgeSection')),
          h('div', { className: 'dsh-bb-card' },
            h('div', { className: 'dsh-bb-row dsh-bb-row--stack' },
              h('p', { className: 'dsh-bb-hint' }, t('judgeHint'))),
            ...JUDGE_FIELDS.map(renderField))),

        notice
          ? h('div', { role: 'status', className: 'dsh-bb-notice ' + (notice.kind === 'notice'
            ? (notice.ok ? 'dsh-bb-noticeOk' : 'dsh-bb-noticeError')
            : 'dsh-bb-hint') }, notice.ok
            ? (notice.text || `${t('saved')} · ${notice.key}`)
            : (notice.message
              ? `${t('refused')} · ${notice.key} — ${notice.message}`
              : notice.text || `${t('refused')} · ${notice.key}`))
          : null,
        busy && busy !== 'launch' && busy !== 'install'
          ? h('div', { role: 'status', className: 'dsh-bb-hint' }, `${t('saving')} ${busy}`)
          : null,
        Object.keys(draft).length ? h('div', { className: 'dsh-bb-hint' }, t('draft')) : null,
      );
    }

    function BidiGlyph(props) {
      const size = (props && props.size) || 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
      h('circle', { cx: 12, cy: 12, r: 8.5 }),
      h('path', { d: 'M3.5 12h17M12 3.5c2.6 2.4 4 5.2 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.2-4-8.5s1.4-6.1 4-8.5z' }));
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'browser-bidi: dictionaries');
        const t = ctx.locale.bind(NS);
        const form = ctx.configForms.get(ENTRY_ID);
        if (form) {
          ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section', id: ENTRY_ID, order: 44,
            label: () => t('title'),
            locale: NS,
          }, (props) => h(SettingsPage, { ...props, form }))), 'browser-bidi: settings section');
          ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
            name: 'settings.section.icon', id: ENTRY_ID, order: 44,
            label: () => t('title'),
          }, BidiGlyph)), 'browser-bidi: settings icon');
          // The Plugins page (top-level) shows bundle settings in its detail pane under the 设置 tab.
          // Mirrors how the Codex subscription plugin registers both surfaces with the same page.
          ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config', key: PACKAGE_NAME,
            locale: NS,
          }, (props) => h(SettingsPage, { ...props, form }))), 'browser-bidi: plugins page settings');
        }

        // A reference chip needs a registered source with a codec, otherwise
        // sending a draft that contains it is rejected. The source has no
        // @-menu candidates; the panel inserts it programmatically.
        ctx.inject(['inputTriggers'], (triggerCtx) => {
          const triggers = triggerCtx.get('inputTriggers') || triggerCtx.inputTriggers;
          if (!triggers || typeof triggers.registerSource !== 'function') return;
          triggerCtx.effect(() => triggers.registerSource({
            trigger: '@',
            name: ELEMENT_SOURCE,
            order: 90,
            showGroupTitle: false,
            candidates: async () => [],
            onPick: () => undefined,
            codec: {
              clipboardText: (ref) => elementLabel(elementFromRef(ref), t),
              serialize: async (ref) => elementModelText(elementFromRef(ref)),
            },
          }), 'browser-bidi: element reference source');
        });

        // The sidebar tab has two doors, same as dsh-ide-git: better-sidebar
        // owns the native right column when it is loaded, and a host without
        // it gets the official `sidebarRightTabs` seats directly. Registering
        // both would draw the panel twice, so a late better-sidebar takes the
        // native seats down and a full unload puts them back.
        const NATIVE_ID = 'dsh-browser-bidi:browser';
        const NATIVE_KIND = 'browser-bidi';
        let nativeFiber = null;
        let hostedByBetterSidebar = false;

        const hostNatively = () => {
          if (nativeFiber !== null) return;
          nativeFiber = ctx.inject(['sidebarRightTabs', 'slots'], (nativeCtx) => {
            const tabs = nativeCtx.get('sidebarRightTabs');
            const slots = nativeCtx.get('slots');
            if (!tabs || typeof tabs.register !== 'function') return;
            if (!slots || typeof slots.inject !== 'function') return;
            nativeCtx.effect(() => {
              const offType = tabs.register({
                id: NATIVE_ID,
                kind: NATIVE_KIND,
                title: () => t('panelTitle'),
                keepMounted: true,
                guide: [{
                  id: 'browser-bidi',
                  order: 40,
                  title: () => t('panelTitle'),
                  description: () => t('panelDesc'),
                  icon: (iconProps) => h(GlobeIcon, { size: (iconProps && iconProps.size) || 16 }),
                }],
              });
              const offBody = slots.inject('sidebar.right.pane.tab', () => slots.register({
                name: 'sidebar.right.pane.tab',
                key: NATIVE_ID,
              }, (tabProps) => h(BrowserPanel, { ...tabProps, t })));
              return () => {
                try { offBody() } catch { /* already gone */ }
                try { offType() } catch { /* already gone */ }
              };
            }, 'browser-bidi: native sidebar tab');
          });
        };

        ctx.inject(['betterSidebar'], (tabCtx) => {
          const betterSidebar = tabCtx.get('betterSidebar') || tabCtx.betterSidebar;
          if (!betterSidebar || typeof betterSidebar.registerTab !== 'function') return;
          hostedByBetterSidebar = true;
          if (nativeFiber !== null) {
            try { nativeFiber.dispose?.(); } catch { /* already gone */ }
            nativeFiber = null;
          }
          tabCtx.effect(() => {
            const off = betterSidebar.registerTab({
              id: NATIVE_ID,
              title: () => t('panelTitle'),
              description: () => t('panelDesc'),
              icon: (size) => h(GlobeIcon, { size: size || 16 }),
              order: 40,
              single: true,
              component: (tabProps) => h(BrowserPanel, {
                visible: tabProps.visible,
                ctx: tabProps.ctx,
                scope: tabProps.scope,
                t,
              }),
            });
            return () => {
              try { off() } catch { /* already gone */ }
              hostedByBetterSidebar = false;
              hostNatively();
            };
          }, 'browser-bidi: sidebar tab');
        });

        if (!hostedByBetterSidebar) hostNatively();
      },
    };
  },
});
