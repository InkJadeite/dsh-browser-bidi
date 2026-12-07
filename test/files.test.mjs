// Unit tests for the file-policy gate: the plugin's own writes must follow the
// calling session's DSH sandbox policy, and uploads must resolve to real files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileGate } from '../src/files.mjs';

const silent = { debug() {}, warn() {} };

function gateFor(mode, { workspaceRoot, additionalWritableRoots = [], fs = null } = {}) {
  const policy = workspaceRoot === undefined ? null : {
    mode, workspaceRoot, additionalWritableRoots,
  };
  const ctx = {
    get(name) {
      if (name === 'sandboxPolicy') return policy ? { resolve: () => policy } : undefined;
      if (name === 'fs') return fs;
      return undefined;
    },
  };
  return new FileGate({ ctx, logger: silent });
}

test('danger-full-access creates the folder anywhere', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const outside = path.join(base, 'anywhere', 'downloads');
  const result = await gateFor('danger-full-access', { workspaceRoot: path.join(base, 'workspace') })
    .assertWritableDir(outside);
  assert.equal(result.mode, 'danger-full-access');
});

test('read-only refuses every save with the sandbox marker', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  await assert.rejects(
    () => gateFor('read-only', { workspaceRoot: base }).assertWritableDir(path.join(base, 'downloads')),
    /\[sandbox: file access denied under read-only mode\]/,
  );
});

test('workspace-write allows the workspace and refuses an outside folder', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = path.join(base, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const gate = gateFor('workspace-write', { workspaceRoot: workspace });
  const inside = await gate.assertWritableDir(path.join(workspace, 'shots'));
  assert.equal(inside.mode, 'workspace-write');
  // The home directory is neither the workspace nor a temporary root.
  const outside = path.join(os.homedir(), '.bidi-sandbox-denied-test');
  await assert.rejects(() => gate.assertWritableDir(outside), /\[sandbox: file access denied under workspace-write mode\]/);
});

test('workspace-write honours an additional writable root', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = path.join(base, 'workspace');
  const extra = path.join(base, 'extra');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(extra, { recursive: true });
  const gate = gateFor('workspace-write', { workspaceRoot: workspace, additionalWritableRoots: [extra] });
  const result = await gate.assertWritableDir(path.join(extra, 'downloads'));
  assert.equal(result.mode, 'workspace-write');
});

test('workspace-write uses the filesystem containment check when available', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = path.join(base, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const fs = {
    resolve: async (value) => ({ targetKey: path.resolve(value), displayPath: value }),
    contains: (parent, child) => child.targetKey.startsWith(parent.targetKey + path.sep),
  };
  const gate = gateFor('workspace-write', { workspaceRoot: workspace, fs });
  const inside = await gate.assertWritableDir(path.join(workspace, 'a', 'b'));
  assert.equal(inside.path, path.join(workspace, 'a', 'b'));
});

test('an unmounted policy service leaves file saves unconfined', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const result = await gateFor('workspace-write').assertWritableDir(path.join(base, 'x'));
  assert.equal(result.mode, 'unconfined');
});

test('uploads require existing regular files', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const gate = gateFor('danger-full-access', { workspaceRoot: base });
  const file = path.join(base, 'upload.txt');
  writeFileSync(file, 'hello', 'utf8');
  const resolved = await gate.assertUploadFiles([file]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].size, 5);
  assert.equal(resolved[0].path, file);

  await assert.rejects(() => gate.assertUploadFiles([path.join(base, 'missing.txt')]), /not found/);
  await assert.rejects(() => gate.assertUploadFiles([base]), /not a regular file/);
  await assert.rejects(() => gate.assertUploadFiles([]), /at least one file/);
});

test('relative upload paths resolve against the session working directory', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'bidi-gate-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const file = path.join(base, 'relative.txt');
  writeFileSync(file, 'x', 'utf8');
  const gate = gateFor('danger-full-access', { workspaceRoot: base });
  const exec = { agent: { session: { header: { cwd: base } } } };
  const resolved = await gate.assertUploadFiles(['relative.txt'], exec);
  assert.equal(resolved[0].path, file);
});
