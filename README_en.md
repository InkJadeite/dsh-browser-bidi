# dsh-browser-bidi

**A browser plugin for DeepSeek Harness: open a real Firefox and let the agent look at pages, click, and fill in forms itself.**

No geckodriver, no Playwright wrapper. The plugin talks to Firefox over WebDriver BiDi,
and turns pages, tabs, screenshots, uploads and downloads into plain tools the model can
use step by step.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20Web%20GUI-6f42c1.svg)](#)
[![firefox](https://img.shields.io/badge/Firefox-WebDriver%20BiDi-ff7139.svg)](https://firefox-source-docs.mozilla.org/remote/)

> 中文读者请看 [README.md](./README.md).

---

## What it is

After install, DSH gains a set of browser tools. The agent can start Firefox, open a page,
read its text, and click or fill fields using the `ref` from a snapshot. A common flow such
as open page → navigate → wait → screenshot can also be folded into a single `web_*` call,
so there are fewer round trips.

If a re-render makes a `ref` stale, it is relocated before the action runs. Click and fill
also accept a CSS selector or visible text, so you don't always need a snapshot. There is
`bidi_find` (search the whole page), `bidi_state` (a short summary of what the page looks
like now) and `bidi_doctor` (self-check), plus waits for a steady DOM, plain delays,
same-origin iframe traversal, and screenshots with `frameId`, JPEG quality and downscaling.

Most page tools don't need a `pageId`: they use the page you touched last, or the only page
if there is just one.

Highlights:

| Capability | What it does |
| --- | --- |
| Pages and tabs | Open, switch, close, go back/forward, reload — all as tools |
| Snapshots | Turns the page into a `ref` tree; after a re-render the ref finds its spot again by role/text |
| Selector/text targeting | `bidi_find`, and click/fill take CSS selectors or visible text (covers clickable areas a snapshot may miss) |
| Page state | `bidi_state` reports focus, dialogs, loading, overlays and scroll in one call — often enough without a screenshot |
| Self-check | `bidi_doctor` checks the port, session, per-page round trips, pending dialogs and downloads |
| Upload / download | Straight through the protocol, no native file dialogs; writes pass the DSH file sandbox |
| Page watches | Baseline a page or a selector, then ask "did it change?" or "wait until it changes" |
| Composite tools | `web_open` / `web_follow` / `web_act` / `web_read` / `web_find` / `web_capture` |
| Multiple agents | Page leases give one page to one agent so they don't step on each other |

Tools come in two groups, `bidi_*` and `web_*`. The default `core` profile registers the
common subset, including find / state / doctor / press / hover / scroll / dialog; switch to
`full` in the settings page for everything.

> This release targets **DSH 0.3.0-rc.1 and later 0.3.x** (`engines.dsh` declares
> `^0.3.0-rc.1`); install 0.3.0 or older to run it on 0.2.x. The Node.js version
> follows the DSH build it runs in.

## Install

**Prerequisite:** a machine with Firefox. If it is missing, the settings page has an
"Install / locate browser" button.

1. Install the plugin into DSH. Pick one:

   ```bash
   # From the GitHub source (requires git)
   dsh plugin --profile desktop add github:InkJadeite/dsh-browser-bidi

   # From a local checkout (handy while editing)
   dsh plugin --profile desktop add /path/to/dsh-browser-bidi
   ```

   You can also use **Plugins → Add plugin** and pick the folder.

2. Restart DSH once so the Host side loads its configuration.

3. Open **Plugins → Bidi browser control** and click the `browser-bidi` plugin row to
   reach its settings. On first run, click "Install / locate browser" to make sure
   `firefoxPath` points at a real Firefox, and choose the default run mode (headless is
   faster, headed is easier to take over).

4. Ask the agent to open a page. Firefox is launched on the first browser call by default;
   its dedicated profile lives in `~/.dsh/browser-bidi-profile`, separate from your daily
   browser.

> If a tool call says the port is closed, `autoLaunch` is probably off or the Firefox path
> is wrong. The status line at the top of the settings page says whether a browser is
> running and in which mode.

## Sidebar live view

With `dsh-better-sidebar` installed, the right sidebar gains a **Browser** page
in its `+` menu and guide; it can also be opened from the official right sidebar.
Both hosts render the same panel:

- Live view with an address bar, back / forward / reload
- Browser tabs inside the panel: `+` opens one, `×` closes one, switching keeps the view
- A **manual takeover** switch: with it on, clicks, wheels and keys on the frame operate the page directly
- **Reference element**: click an element in the frame to add a reference to the current
  input box; it carries the page title and the element name
- A one-line page-change summary after actions (URL, title, new dialogs); no page tree
- Pointer movement over the frame is **never forwarded**, so hovering the panel
  does not change the page's hover; model hover and your pointer stay separate

The panel starts **isolated (headless)** by default: there is no browser main
window, so a real mouse or window focus cannot steal the model's hover state.
Use **Open visible window** when you want the real window — the physical mouse
there can override the model's hover, so keep using the panel for takeover.

![Right sidebar live view and element reference](./docs/preview.png)

## How it works

The plugin does one job: let the model operate a real browser safely.

- **One control connection.** After launching Firefox, the plugin opens one connection
  and all page operations go through it.
- **Cleanup on failure.** If the browser or client exits badly, the leftover session is
  closed.
- **One pass per call.** Every action crosses page leases, dispatch, caching and optional
  tracing; a URL or title change is attached to the result.
- **Writes respect the sandbox.** Uploads only read local files; downloads and screenshot
  saves are checked against the current session's DSH file policy and return the same
  denial marker as the built-in file tools.

More detail on behavior, configuration fields and known limits is in
[docs/DETAIL.md](./docs/DETAIL.md).

## Todo

- **Keep the Jev judgment layer hidden for now.** The judge HTTP decision protocol
  (execute / skip / rewrite) already runs in the middleware, but there is no stable Jev
  endpoint or settled decision contract yet, so the settings page does not expose
  `judgeType` / `judgeUrl` / `judgeTimeoutMs`. Once the endpoint, failure fallback and
  end-to-end tests are settled, the fields will come back with proper documentation.

## License

[MIT](./LICENSE)
