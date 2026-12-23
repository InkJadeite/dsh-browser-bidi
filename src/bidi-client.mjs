// bidi-client.mjs — minimal WebDriver BiDi client over the browser's remote
// agent WebSocket. One session per browser; events are re-emitted to the
// BrowserManager. A Marionette side channel is used only to clear an orphaned
// BiDi session left by a killed client.
import net from 'node:net';
import { EventEmitter } from 'node:events';

const BASE_EVENTS = [
  'log.entryAdded',
  'network.beforeRequestSent',
  'network.responseCompleted',
  'browsingContext.userPromptOpened',
  'browsingContext.userPromptClosed',
  'browsingContext.contextCreated',
  'browsingContext.contextDestroyed',
];

/** Extra events used by the activity feed and the file features. */
const EXTRA_EVENTS = [
  'browsingContext.navigationStarted',
  'browsingContext.load',
  'browsingContext.downloadWillBegin',
  'browsingContext.downloadEnd',
];

const SUBSCRIBE_EVENTS = [...BASE_EVENTS, ...EXTRA_EVENTS];

/** Error carrying the BiDi error code, when one was answered. */
export class BiDiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BiDiError';
    this.code = code;
  }
}

/** Thin JSON-RPC client for one BiDi session. */
export class BiDiClient extends EventEmitter {
  #ws = null;
  #nextId = 0;
  #pending = new Map();
  #closed = false;

  constructor({ url, timeoutMs = 20000 }) {
    super();
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.capabilities = null;
  }

  get connected() {
    return this.#ws !== null && this.#ws.readyState === 1 && !this.#closed;
  }

  /** Open the socket and create the session. */
  async open() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.#ws = ws;
      const timer = setTimeout(() => reject(new BiDiError(`BiDi connect timed out: ${this.url}`, 'TIMEOUT')), this.timeoutMs);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new BiDiError(`BiDi connect failed: ${this.url}`, 'CONNECT')); }, { once: true });
      ws.addEventListener('message', (event) => this.#onMessage(event.data));
      ws.addEventListener('close', () => { this.#closed = true; this.#failAll(new BiDiError('BiDi connection closed', 'CLOSED')); this.emit('close'); });
    });
    let session;
    try {
      // Keep page dialogs open while the agent inspects state or handles them
      // explicitly; Firefox's default would dismiss the prompt on the next command.
      session = await this.send('session.new', {
        capabilities: { alwaysMatch: { unhandledPromptBehavior: 'ignore' } },
      });
    } catch (error) {
      if (!/capabilit|unhandled|invalid argument|unknown/i.test(String(error.message))) throw error;
      session = await this.send('session.new', { capabilities: {} });
    }
    this.capabilities = session?.capabilities ?? {};
    try {
      await this.send('session.subscribe', { events: SUBSCRIBE_EVENTS });
    } catch (error) {
      // A browser older than one of the extra events rejects the whole list;
      // keep the core streams rather than losing all event capture.
      this.emit('warn', `session.subscribe failed (${error.message}); retrying the base events`);
      try {
        await this.send('session.subscribe', { events: BASE_EVENTS });
      } catch (retryError) {
        this.emit('warn', `session.subscribe failed: ${retryError.message}`);
      }
    }
    return this.capabilities;
  }

  #onMessage(data) {
    let message;
    try { message = JSON.parse(typeof data === 'string' ? data : String(data)); } catch { return; }
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const detail = message.error.message || JSON.stringify(message.error) || 'BiDi error';
        pending.reject(new BiDiError(`${detail}${message.error.error ? ` (${message.error.error})` : ''}`, message.error.error));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method) this.emit('event', { method: message.method, params: message.params || {} });
  }

  #failAll(error) {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  /** Send one command and await its result. */
  send(method, params = {}) {
    if (!this.#ws || this.#ws.readyState !== 1) {
      return Promise.reject(new BiDiError('BiDi connection is not open', 'CLOSED'));
    }
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new BiDiError(`${method} timed out after ${this.timeoutMs}ms`, 'TIMEOUT'));
      }, this.timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** End the session (best effort) and close the socket. */
  async close() {
    this.#closed = true;
    try { await this.send('session.end', {}); } catch { /* already gone */ }
    try { this.#ws?.close(); } catch { /* ignore */ }
    this.#ws = null;
  }
}

/** Read one length-prefixed Marionette packet. */
function readMarionettePacket(buffer) {
  const colon = buffer.indexOf(0x3a);
  if (colon < 0) return null;
  const length = Number(buffer.subarray(0, colon).toString('utf8'));
  if (!Number.isInteger(length) || length < 0) return { error: 'bad-length' };
  if (buffer.length < colon + 1 + length) return null;
  const body = buffer.subarray(colon + 1, colon + 1 + length).toString('utf8');
  return { body, rest: buffer.subarray(colon + 1 + length) };
}

/** Best-effort: delete a stale WebDriver session through Marionette. */
export function clearMarionetteSession(port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let buffer = Buffer.alloc(0);
    let sent = false;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('error', () => done(false));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const packet = readMarionettePacket(buffer);
        if (!packet || packet.error) break;
        buffer = packet.rest;
        const text = packet.body;
        if (!sent && text.includes('marionetteProtocol')) {
          const command = JSON.stringify({ id: 1, name: 'WebDriver:DeleteSession', parameters: {} });
          socket.write(`${Buffer.byteLength(command)}:${command}`);
          sent = true;
          continue;
        }
        if (text.includes('"id":1')) done(true);
      }
    });
  });
}
