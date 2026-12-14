# dsh-browser-bidi

**A browser plugin for DeepSeek Harness: launch a real Firefox and let the agent actually look, click, and type.**

No geckodriver, no Playwright wrapper. The plugin talks to Firefox over WebDriver BiDi,
exposes pages, tabs, screenshots, uploads and downloads as ordinary tools, and lets the
model drive the browser step by step.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20Web%20GUI-6f42c1.svg)](#)
[![firefox](https://img.shields.io/badge/Firefox-WebDriver%20BiDi-ff7139.svg)](https://firefox-source-docs.mozilla.org/remote/)

> 中文读者请看 [README.md](./README.md)。

---

## What it is

Once installed, DSH gains a set of browser tools. The agent can start Firefox, open a
page, read its text, click or fill fields by the stable `ref` from a snapshot, or fold a
common flow such as open → navigate → wait → screenshot into a single `web_*` call.

A re-rendered `ref` is relocated automatically before an action, and
click/fill accept a CSS selector or visible text directly, so a framework re-render no
longer forces a fresh snapshot. `bidi_find` (DOM-wide search), `bidi_state` (focus,
dialogs, loading, overlays) and `bidi_doctor` (self-check) cover the rest, plus
DOM-stability waits, plain delays, same-origin iframe traversal, and screenshots with a
`frameId`, JPEG quality or PNG downscaling.

Highlights:

| Capability | What it does |
| --- | --- |
| Pages and tabs | Open, switch, close, go back/forward, reload — all as tools |
| Snapshots | A `ref` tree; detached refs are relocated by role/text after a re-render |
| Selector/text targeting | `bidi_find`, and click/fill accept CSS selectors or visible text (covers clickable divs a snapshot omits) |
| Page state | `bidi_state` reports focus, dialogs, loading, overlays and scroll in one call |
| Self-check | `bidi_doctor` checks the port, session, per-page round-trip, pending dialogs and downloads |
| Upload / download | Protocol primitives instead of native file dialogs; writes pass the DSH file sandbox |
| Page watches | Baseline a page or a selector, then ask "did it change?" or "wait for a change" |
| Composite tools | `web_open` / `web_follow` / `web_act` / `web_read` / `web_find` / `web_capture` |
| Multiple agents | Page leases hand one page to one agent and keep others out |

Tools come in two groups, `bidi_*` and `web_*`. The default `core` profile registers the
common subset, now including find / state / doctor / press / hover / scroll / dialog; switch to
`full` in the settings page for everything.

> This release targets **DSH 0.3.0-rc.1 and later 0.3.x** (`engines.dsh` declares
> `^0.3.0-rc.1`); install 0.3.0 or older to run it on 0.2.x. The Node.js requirement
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

2. Restart DSH once so the Host half loads its configuration schema.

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

## How it works

The plugin does one job: translate DSH tool calls into WebDriver BiDi commands.

- **One WebSocket data plane.** Firefox starts with `--remote-debugging-port`; the plugin
  connects to `ws://127.0.0.1:<debugPort>/session` and every page operation goes through
  that connection.
- **Marionette only cleans up.** It is used when the client exits abnormally and leaves an
  orphan BiDi session, not as the regular data channel.
- **A middleware pass per call.** Every tool call crosses lease checks, dispatch, caching
  and an optional JSONL trace; URL or title changes surface as `pageChanged`.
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
