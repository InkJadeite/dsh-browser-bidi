// client.js — browser half of dsh-browser-bidi.
// Registers the plugin's own configuration page into the Plugins page
// (`plugins.row.config`, keyed by the bundle's row) and saves through the
// shared `configForms` service, which writes the profile patch. The browser
// buttons talk to this plugin's host routes (src/routes.mjs).
window.__ModuleLoader__.load({
  id: 'dsh-browser-bidi',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'browserBidiSettings';
    const ENTRY_ID = 'browser-bidi';
    const ROW_KEY = 'dsh-browser-bidi#browser-bidi';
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
      installHint: '先查找已安装的 Firefox；找不到时通过 winget 或官方安装包安装（会弹出系统授权框）。',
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
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      refused: '被拒绝（可能被上层配置覆盖）',
      unavailable: 'Host 尚未提供此插件的配置表单。',
      readonly: '当前配置不可写。',
      revision: '版本',
      draft: '有未保存的修改',
      status: '状态',
      launchFailed: '启动失败：',
      installFailed: '安装失败：',
      restartConfirm: '当前浏览器已在另一种模式下运行，重启会关闭它并丢失未保存的页面。',
      requestFailed: '请求失败：',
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
      installHint: 'Looks for an installed Firefox first, then installs one via winget or the official installer (may prompt for elevation).',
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
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      refused: 'Refused (a higher layer may override it)',
      unavailable: 'The Host does not serve a configuration form for this plugin yet.',
      readonly: 'This configuration is read-only.',
      revision: 'Revision',
      draft: 'Unsaved changes',
      status: 'Status',
      launchFailed: 'Launch failed: ',
      installFailed: 'Install failed: ',
      restartConfirm: 'The browser is running in the other mode. Restarting closes it and any unsaved pages.',
      requestFailed: 'Request failed: ',
    };

    const FIELDS = [
      { key: 'firefoxPath', type: 'text' },
      { key: 'installerUrl', type: 'text' },
      { key: 'profilePath', type: 'text' },
      { key: 'debugPort', type: 'number' },
      { key: 'marionettePort', type: 'number' },
      { key: 'autoLaunch', type: 'bool' },
      { key: 'toolsProfile', type: 'select', options: ['core', 'full'] },
      { key: 'leaseMode', type: 'select', options: ['off', 'warn', 'enforce'] },
      { key: 'allowScript', type: 'bool' },
      { key: 'allowCookieWrite', type: 'bool' },
      { key: 'downloadPath', type: 'text' },
      { key: 'allowDownloads', type: 'bool' },
      { key: 'traceFile', type: 'text' },
    ];

    const S = {
      page: { padding: '16px 20px 28px', display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: 760 },
      title: { fontSize: 16, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      intro: { fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      section: { display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', borderRadius: 12, border: '1px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-2)' },
      sectionTitle: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      row: { display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) minmax(240px, 1.4fr)', gap: 12, alignItems: 'center' },
      label: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.4 },
      value: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' },
      hint: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-caption)' },
      buttons: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
      button: {
        font: 'inherit', fontSize: 13, padding: '6px 12px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
      },
      input: {
        font: 'inherit', fontSize: 13, padding: '6px 9px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3)',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
        width: '100%', boxSizing: 'border-box',
      },
      status: { fontSize: 12, color: 'var(--dsw-alias-label-caption)', minHeight: 18 },
      error: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
      ok: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary)' },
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

    function SettingsPage(props) {
      const t = props.t;
      const form = props.form;
      const snap = useForm(form);
      const [draft, setDraft] = React.useState({});
      const [busy, setBusy] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [browserState, setBrowserState] = React.useState(null);
      const [install, setInstall] = React.useState(null);
      const [pendingRestart, setPendingRestart] = React.useState(false);
      const [checking, setChecking] = React.useState(true);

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
            setNotice({ ok: true, text: t('restartConfirm') });
          } else {
            setNotice({ ok: true, text: `${t('runStatus')} · ${data.headless ? t('runningHeadless') : t('runningHeaded')}` });
            await refresh();
          }
        } catch (error) {
          setNotice({ ok: false, text: t('launchFailed') + String(error && error.message ? error.message : error) });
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
          setNotice({ ok: false, text: t('installFailed') + String(error && error.message ? error.message : error) });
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
      }, [snap.revision, snap.status]);

      if (snap.status === 'unavailable') {
        return h('div', { style: S.page }, h('div', { style: S.title }, t('title')), h('div', { style: S.error }, t('unavailable')));
      }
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

      return h('div', { style: S.page },
        h('div', { style: S.title }, t('title')),
        h('div', { style: S.intro }, t('intro')),
        h('div', { style: S.status },
          `${t('status')}: ${snap.status} · ${t('revision')} ${snap.revision ?? '-'} · ${snap.writable ? '' : t('readonly')}`),

        h('div', { style: S.section },
          h('div', { style: S.sectionTitle }, t('browserSection')),
          h('div', { style: S.row },
            h('span', { style: S.label }, t('runStatus')),
            h('span', { style: S.value }, statusText)),
          h('div', { style: S.row },
            h('label', { style: S.label, htmlFor: 'bidi-mode' }, t('execMode')),
            h('select', {
              id: 'bidi-mode', style: S.input,
              value: current('headless') === false ? 'headed' : 'headless',
              disabled: !snap.writable || busy === 'headless',
              onChange: (event) => set('headless', event.target.value === 'headless'),
            },
              h('option', { value: 'headless' }, t('modeHeadless')),
              h('option', { value: 'headed' }, t('modeHeaded')))),
          h('div', { style: S.row },
            h('span', { style: S.label }),
            h('div', { style: S.buttons },
              h('button', {
                type: 'button', style: S.button, disabled: Boolean(busy),
                onClick: () => startHeaded(false),
              }, busy === 'launch' ? t('checking') : t('launchHeaded')),
              pendingRestart && h('button', {
                type: 'button', style: S.button, disabled: Boolean(busy),
                onClick: () => startHeaded(true),
              }, t('relaunchHeaded')),
              h('button', {
                type: 'button', style: S.button, disabled: Boolean(busy),
                onClick: startInstall,
              }, busy === 'install' ? t('checking') : t('installBrowser')),
              h('button', {
                type: 'button', style: S.button, disabled: Boolean(busy) || checking,
                onClick: () => { void refresh(); },
              }, t('refresh')))),
          h('div', { style: S.hint }, t('installHint')),
          installText && h('div', { style: install.ok === false ? S.error : S.hint }, installText)),

        ...FIELDS.map((field) => {
          const label = h('label', { style: S.label, htmlFor: `bidi-${field.key}` }, t(field.key));
          if (field.type === 'bool') {
            return h('div', { style: S.row, key: field.key },
              label,
              h('input', {
                id: `bidi-${field.key}`, type: 'checkbox', checked: Boolean(current(field.key)),
                disabled: !snap.writable || busy === field.key,
                onChange: (event) => set(field.key, event.target.checked),
              }));
          }
          if (field.type === 'select') {
            return h('div', { style: S.row, key: field.key },
              label,
              h('select', {
                id: `bidi-${field.key}`, style: S.input,
                value: String(current(field.key) ?? ''), disabled: !snap.writable || busy === field.key,
                onChange: (event) => set(field.key, event.target.value),
              }, ...field.options.map((option) => h('option', { key: option, value: option }, option))));
          }
          const edited = Object.hasOwn(draft, field.key);
          return h('div', { style: S.row, key: field.key },
            label,
            h('input', {
              id: `bidi-${field.key}`, style: S.input,
              type: field.type === 'number' ? 'number' : 'text',
              value: edited ? draft[field.key] : (current(field.key) ?? ''),
              disabled: !snap.writable || busy === field.key,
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
        }),
        h('div', { style: S.status },
          notice
            ? (notice.ok
              ? h('span', { style: S.ok }, notice.text || `${t('saved')} · ${notice.key}`)
              : h('span', { style: S.error }, notice.message
                ? `${t('refused')} · ${notice.key} — ${notice.message}`
                : notice.text || `${t('refused')} · ${notice.key}`))
            : (busy && busy !== 'launch' && busy !== 'install' ? h('span', { style: S.status }, `${t('saving')} ${busy}`) : null)),
        Object.keys(draft).length && h('div', { style: S.status }, t('draft')),
      );
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'browser-bidi: dictionaries');
        const t = ctx.locale.bind(NS);
        const form = ctx.configForms.get(ENTRY_ID);
        if (!form) return;
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
        }, (props) => h(SettingsPage, { ...props, form, t: props.t || t }))), 'browser-bidi: settings page');
      },
    };
  },
});
