# dsh-browser-bidi

**A DeepSeek Harness browser plugin: open a Firefox and let the agent look at pages, click and fill forms.**

No geckodriver, no Playwright wrapper. The plugin talks to Firefox over WebDriver BiDi,
and turns pages, tabs, screenshots, uploads and downloads into tools the model can use
step by step.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20Web%20GUI-6f42c1.svg)](#)
[![firefox](https://img.shields.io/badge/Firefox-WebDriver%20BiDi-ff7139.svg)](https://firefox-source-docs.mozilla.org/remote/)

> 中文读者请看 [README.md](./README.md).

---

## What it is

After install, DSH gains a set of browser tools. The agent can start Firefox, open a page,
read its text, click and fill forms. A common flow such as open page → navigate → wait →
screenshot can also be folded into a single `web_*` call, saving round trips. Under PTC those `web_*` composite tools are hidden from that Agent's bindings; the model orchestrates `bidi_*` directly inside its `run_code` program instead.

When the page changes, actions find their place again. Click and fill can target a CSS
selector or visible text, so a snapshot is not always needed. There is also a self-check,
steady-DOM waits, same-origin iframe traversal and screenshots.

| Capability | What it does |
| --- | --- |
| Pages and tabs | The agent can open, switch, close, go back/forward and reload |
| Snapshot targeting | Snapshots carry page references; after a re-render the target is found again by role and text |
| Text/selector targeting | CSS selectors and visible text, including clickable areas a snapshot may miss |
| Page summary | `bidi_state` gives focus, dialogs, loading, overlays and scroll without a screenshot |
| Page text | `bidi_text` / `web_read` return Markdown by default (`[meta]` + `[page]` header; headings, lists, links, code blocks, tables); `format:"text"` falls back to plain `innerText` |
| Self-check | Checks the port, session, per-page round trips, pending dialogs and downloads |
| Upload / download | Straight through the protocol, no native file dialogs |
| Page watches | Ask whether a page or selector changed, or wait until it does |
| Composite tools | Multi-step wrappers visible only to native Agents; hidden under PTC so programs orchestrate `bidi_*` directly |
| Batch navigation | `web_act` stops on navigation, a new tab or a dialog by default and returns `next`; `stopOnNavigation: false` waits for the destination and continues the remaining steps (dialogs still stop) |
| Multiple sessions | Page leases share one page across sessions without stepping on each other |

Tools come in two groups, `bidi_*` and `web_*`. The default `core` profile registers the
common tools; PTC Agents see only the `bidi_*` program bindings while native Agents keep the full direct tool set.

## Install

Targets DSH `0.4.0-alpha.1` and later: `engines.dsh` is `^0.4.0-alpha.1`. The settings page registers as its own "Bidi browser control" section through the official `settings.section` slot and also through `plugins.bundle.config` (keyed by package name `dsh-browser-bidi`), so the same page appears in the top-level Plugins page under "Bidi browser control → Settings", like the Codex subscription plugin. It follows the DSH settings panel styling: switch rows keep text left and control right, text/select fields use the official SettingsValueField arrangement (label above, control below), and select options such as tool profile and page lease mode are localized. When no Firefox is found, an "Install Firefox" section carries its own description, button and progress in one card; the launch button stays disabled with a visible reason until Firefox is available. PTC detection uses the Agent-scoped `tools.getAll(agent)` / `tools.restrict` APIs; older hosts without scoped restrictions keep every tool visible instead of failing to load.

**Prerequisite:** a machine with Firefox, or the plugin can install one for you.

1. Install the plugin into DSH. Pick one:

   ```bash
   # From the GitHub source
   dsh plugin --profile desktop add github:InkJadeite/dsh-browser-bidi

   # From a local folder
   dsh plugin --profile desktop add G:/path/to/dsh-browser-bidi
   ```

   You can also open **Plugins → Add plugin** and enter a package name or pick a local
   folder.

2. Restart DSH once.

3. Open **Plugins → Bidi browser control** and click the `browser-bidi` row to reach its
   settings. On first use, set **Install / locate browser** and **Default run mode**.

4. Ask the agent to open a page. Firefox starts on the first browser call; its config and
   profile stay separate from your daily browser.

> If a tool call says the port is closed, `autoLaunch` is probably off or the Firefox path
> is wrong.

## Sidebar live view

The right sidebar's `+` menu and guide gain a **Browser** page.

- Live view with an address bar, back / forward / reload
- Browser tabs inside the panel: `+` opens one, `×` closes one, switching keeps the view
- A **manual takeover** switch: with it on, clicks, wheels and keys on the frame operate the page directly
- **Reference element**: click an element in the frame to add a reference to the current
  input box; it carries the page title and the element name
- A one-line page-change summary after actions (URL, title, new dialogs); no page tree
- Pointer movement over the frame is **never forwarded**, so hovering the panel does not
  change the page's hover; model hover and your pointer stay separate

The panel starts **without a window** by default: there is no browser main window, so a
real mouse or window focus cannot steal the model's hover state. Use **Open visible
window** when you want the real window — the physical mouse there can override the model's
hover, so keep using the panel for takeover.

![Right sidebar live view and element reference](./docs/preview.png)

## How it works

**One control connection.** After launching Firefox, the plugin opens one connection and
all page operations go through it.

**Cleanup on failure.** If the browser or client exits badly, the leftover session is closed.

**One pass per call.** Every action crosses page leases, dispatch, change notices and optional
tracing; a URL or title change is attached to the result, and a failed call reports it too.

**Writes respect the sandbox.** Uploads only read local files; downloads and screenshot
saves are checked against the current session's DSH file policy and return the same denial
marker as the built-in file tools.

More detail on behavior, configuration fields and known limits is in
[docs/DETAIL.md](./docs/DETAIL.md).

## Decision model (optional)

`judgeType: systemone` wires a System One decision endpoint into the middleware. It answers
typed questions only (yes/no, pick one, rate) and never generates text — what to write is
still the main model's job. The default is `none`, which behaves exactly as if the layer did
not exist.

When on, it is used in seven places: a guard on sensitive operations (a confident "no"
refuses; an unsure answer asks the user through the host's `tools/pre-execute` approval
seam), target relocation for stale refs, verification-wall detection (telling a wall that
blocks the page from a widget that merely lives in the DOM), `web_act` batch verification,
a repetition hint, `web_find` candidate pruning and `web_fill_fields` field matching. The
questions and the abstain rules live in `src/decisions.mjs`.
The guard follows the session's permission preset: under **Full access**, sensitive
operations proceed directly; under **Auto review** (experimental), the host's per-call
reviewer owns the decision — allowed calls run, denied calls go to the user for approval;
only the other presets keep the "confident no refuses, unsure asks" flow.

Open **Decision model (System One, optional)** on the plugin settings page. The provider-key
field is a dropdown of credential references used by the configured model providers (for
example `SILICONFLOW_API_KEY`, `OPENCODE_GO_API_KEY`), plus a custom-reference option for
any name or for leaving the key empty. The Host resolves the value through DSH's credential
store (`ctx.credentials.resolve`); the page only sees the reference name and whether it is
set, never the key. Editing `cordis.patch.yml` directly also works.

## License

[MIT](./LICENSE)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
