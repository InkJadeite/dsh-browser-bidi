// index.mjs — DSH Host plugin for dsh-browser-bidi.
// Registers bidi_* / web_* tools; every call crosses the middleware in
// src/pipeline.mjs. The optional System One judge has two host entry points:
// the tools/pre-execute safety guard and the middleware's post-call hints.
import { Config, readConfig } from './config.mjs';
import { BrowserManager } from './src/browser.mjs';
import { createGuardHook } from './src/decisions.mjs';
import { FileGate } from './src/files.mjs';
import { LeaseStore } from './src/leases.mjs';
import { createJudge } from './src/judge.mjs';
import { LiveController } from './src/live.mjs';
import { Pipeline } from './src/pipeline.mjs';
import { installPtcToolFilter } from './src/ptc-mode.mjs';
import { registerRoutes } from './src/routes.mjs';
import { CORE_TOOL_NAMES, standardTools } from './src/tools-standard.mjs';
import { compositeTools } from './src/tools-composite.mjs';

export const name = 'browser-bidi';
export const inject = ['tools'];
export { Config };

/**
 * @param ctx cordis plugin context (`tools` injected).
 * @param config schemastery-validated Config (volatile fields are accessors).
 */
export function apply(ctx, config) {
  const getConfig = () => readConfig(config);
  const logger = ctx.logger;
  const resolveKey = async (name) => {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : null;
    if (typeof credentials?.resolve === 'function') {
      const hit = await credentials.resolve(name);
      return hit?.value || '';
    }
    return process.env[name] || '';
  };
  const judge = createJudge({ getConfig, logger, resolveKey });
  const browser = new BrowserManager({ getConfig, logger, judge });
  const sessionPreset = (exec) => {
    const session = exec?.agent?.session;
    if (!session) return null;
    const presets = typeof ctx.get === 'function' ? ctx.get('permissionPresets') : null;
    return typeof presets?.current === 'function' ? presets.current(session) : null;
  };
  ctx.on('tools/pre-execute', createGuardHook({ judge, browser, logger, sessionPreset }));
  const leases = new LeaseStore({ getConfig });
  const gate = new FileGate({ ctx, logger });
  const pipeline = new Pipeline({ getConfig, judge, browser, leases, gate, logger });
  const live = new LiveController({ browser, getConfig, logger });

  const composites = compositeTools();
  const allTools = [...standardTools(), ...composites];
  for (const def of allTools) {
    const required = def.parameters?.required;
    if (Array.isArray(required)) def.parameters.required = required.filter((name) => name !== 'pageId');
  }
  const profile = getConfig().toolsProfile;
  let registered = 0;
  for (const def of allTools) {
    const isComposite = def.name.startsWith('web_');
    if (profile === 'core' && !isComposite && !CORE_TOOL_NAMES.has(def.name)) continue;
    try {
      ctx.effect(() => ctx.tools.register({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        output: def.output,
        isConcurrencySafe: def.isConcurrencySafe,
        execute: (args, exec) => pipeline.run(def, args, exec),
      }), `browser-bidi: tool ${def.name}`);
      registered += 1;
    } catch (error) {
      logger?.warn?.(`[browser-bidi] tool ${def.name} registration failed: ${error.message}`);
    }
  }

  // PTC Agents (`run_code` root) should orchestrate bidi_* inside the program
  // themselves; hide the composite shortcuts from those Agents only. Native
  // Agents, including older hosts without scoped restrictions, keep them.
  const disposePtcFilter = installPtcToolFilter({
    ctx, names: composites.map((def) => def.name), logger,
  });
  ctx.effect(() => disposePtcFilter, 'browser-bidi: PTC composite filter');

  // This bundle ships its own configuration page, so opt out of the schema-
  // generated page. Optional: the plugin still works when Settings is absent.
  try {
    const pluginFiber = ctx.fiber;
    ctx.inject(['settings'], (settingsCtx) => {
      try {
        settingsCtx.effect(
          () => settingsCtx.settings.configure({ auto: false }, pluginFiber),
          'browser-bidi: settings page policy',
        );
      } catch (error) {
        logger?.debug?.(`[browser-bidi] settings policy skipped: ${error.message}`);
      }
    });
  } catch (error) {
    logger?.debug?.(`[browser-bidi] settings injection skipped: ${error.message}`);
  }

  // The settings page's browser buttons need a host endpoint: launching a
  // window and installing Firefox are not tool calls. Routes exist only where
  // a web server does (Desktop / `dsh web`); a CLI simply skips them.
  try {
    const injectOptional = ctx.inject;
    if (typeof injectOptional === 'function') {
      injectOptional(['webServer', 'connection'], (host) => {
        try {
          registerRoutes({ ctx, host, browser, live, getConfig, logger });
        } catch (error) {
          logger?.warn?.(`[browser-bidi] settings routes unavailable: ${error.message}`);
        }
      });
    }
  } catch (error) {
    logger?.debug?.(`[browser-bidi] settings routes skipped: ${error.message}`);
  }

  // Unloading the plugin detaches the session but never kills a Firefox the
  // user might still be using; bidi_close { browser: true } does that explicitly.
  ctx.effect(() => () => { void browser.close({ browser: false }); }, 'browser-bidi: detach session');

  logger?.info?.(`[browser-bidi] ready: ${registered} tools (profile=${profile}, judge=${getConfig().judgeType})`);
  return { toolCount: registered };
}
