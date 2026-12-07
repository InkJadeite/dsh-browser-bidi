// settings-smoke.mjs — real-Firefox check for the settings-page actions:
// detection, headed launch, the restart guard, and the switch back to headless.
// Run with `node scripts/settings-smoke.mjs`; it opens visible windows briefly.
import { readConfig } from '../config.mjs';
import { BrowserManager } from '../src/browser.mjs';
import { detectFirefox } from '../src/install.mjs';

const config = readConfig({});
const found = detectFirefox(config);
if (!found.path) throw new Error('no Firefox installation found');
config.firefoxPath = found.path;

const browser = new BrowserManager({ getConfig: () => config, logger: null });
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const runningAtStart = await browser.isRunning();
if (runningAtStart) {
  console.log('port already owned by another instance; closing it first');
  await browser.close({ browser: true });
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

const headed = await browser.launchMode({ headless: false });
check('launch headed', headed.ok === true && headed.headless === false, JSON.stringify(headed).slice(0, 120));

const withoutRestart = await browser.launchMode({ headless: true });
check('refuses to switch mode without restart',
  withoutRestart.ok === false && withoutRestart.needsRestart === true,
  JSON.stringify(withoutRestart).slice(0, 120));

const restarted = await browser.launchMode({ headless: true, restart: true });
check('restart switches to headless', restarted.ok === true && restarted.headless === true, JSON.stringify(restarted).slice(0, 120));

const page = await browser.newPage({ url: 'about:blank' });
check('session usable after switch', Boolean(page.pageId), page.pageId);

await browser.close({ browser: true });
const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
