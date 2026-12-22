/**
 * The friends list end to end, with two complete copies of the app: each its
 * own process, config folder, UI server and media engine (synthetic picture,
 * offscreen window). They only share a local mock relay.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { findMediaBinary } from '../../src/media/engine.mjs';
import { mockRelay } from './mock-relay.mjs';

const SERVER = fileURLToPath(new URL('../../src/ui/server.mjs', import.meta.url));
const skip = findMediaBinary() ? false : 'ps-media not built';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(40); }
  throw new Error(`timed out waiting for: ${what}`);
}

async function app(name, relayUrl) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `ps-friends-${name}-`));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { startUi } = await import(${JSON.stringify(SERVER)});
    const ui = await startUi({ port: 0, open: false, quiet: true, friendWaitMs: 4000 });
    console.log(JSON.stringify({ port: ui.port, token: ui.token }));`],
  { env: { ...process.env, PENGUIN_STREAM_HOME: home, PENGUIN_NOSTR_RELAYS: relayUrl, PENGUIN_NOSTR: '1', PENGUIN_RENDEZVOUS: '',
    SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const { port, token } = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0])); });
    child.once('exit', (c) => reject(new Error(`${name} exited with ${c}`)));
  });
  const call = async (p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${p}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };
  await call('settings', { source: 'synthetic', noStun: true, audio: false, fps: 30, resolution: '540', displayName: name });
  const a = { name, call, state: () => call('state'), friend: (action, extra = {}) => call('friends', { action, ...extra }),
    contact: async (n) => (await call('state')).friends.list.find((c) => c.name === n || c.deviceName === n),
    signal: (sig) => child.kill(sig),
    file: () => JSON.parse(fs.readFileSync(path.join(home, 'contacts.json'), 'utf8')),
    close: async () => {
      child.removeAllListeners('exit');
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await Promise.race([gone, wait(4000).then(() => child.kill('SIGKILL'))]);
      fs.rmSync(home, { recursive: true, force: true });
    } };
  return a;
}
const mode = (a, m) => until(async () => (await a.state()).mode === m, `${a.name} ${m}`);
const watching = (a) => until(async () => { const s = await a.state(); return s.mode === 'viewing' && s.stats.framesShown > 5; }, `${a.name} sees video`);

let relay, nic, leo;
test.before(async () => {
  if (skip) return;
  relay = await mockRelay();
  [nic, leo] = await Promise.all([app('NIC-PC', relay.url), app('LEO-PC', relay.url)]);
});
test.after(async () => { await Promise.all([nic?.close(), leo?.close()]); await relay?.close(); });

test('after a first session both sides are offered to save the other, and one adding prompts the other', { skip, timeout: 60_000 }, async () => {
  await leo.call('host', { allowInput: true });
  const code = await until(async () => (await leo.state()).code, 'invitation');
  await nic.call('connect', { code });
  await until(async () => (await leo.state()).pendingConsent, 'words prompt for a stranger');
  await leo.call('consent', { approve: true });
  await watching(nic);
  const prompt = await until(async () => (await nic.state()).friends.savePrompt, 'offer to save');
  assert.equal(prompt.name, 'LEO-PC');
  await nic.friend('save', { id: prompt.id, nickname: 'Leo' });
  assert.equal((await nic.state()).friends.savePrompt, null);
  const back = await until(async () => { const c = await leo.contact('NIC-PC'); return c?.addedYou && c; }, 'leo hears he was added');
  assert.equal(back.status, 'recent', 'being added never saves anyone by itself');
  await nic.call('stop', {});
  await leo.call('stop', {});
  assert.equal((await leo.state()).friends.savePrompt.id, back.id, 'the offer stays until it is answered');
  await leo.friend('save', { id: back.id, nickname: 'Nic' });
  await until(async () => (await nic.contact('Leo'))?.presence === 'online' && (await leo.contact('Nic'))?.presence === 'online', 'both online');
});

test('asking a friend to connect: they accept once, no words, and only their device gets in', { skip, timeout: 60_000 }, async () => {
  const id = (await nic.contact('Leo')).id;
  const remembered = (await nic.state()).lastInvitation;
  await nic.friend('connect', { id });
  const req = await until(async () => (await leo.state()).friends.incoming, 'request');
  assert.deepEqual([req.name, req.want], ['Nic', 'view']);
  await leo.friend('answer', { requestId: req.requestId, accept: true, allowInput: false });
  await watching(nic);
  const [n, l] = [await nic.state(), await leo.state()];
  assert.equal(l.mode, 'hosting-live');
  assert.equal(l.pendingConsent, null);
  assert.equal(l.permissions.kbm, false, 'what the friend may control is chosen when accepting');
  assert.deepEqual([n.friends.session.name, l.friends.session.name], ['Leo', 'Nic']);
  assert.equal(n.lastInvitation, remembered, 'the one-time code does not replace the remembered invitation');
  await nic.call('stop', {});
  await mode(leo, 'idle');   // nobody came back: the arranged share ends by itself
});

test('offering to show my screen works the other way round', { skip, timeout: 60_000 }, async () => {
  await until(async () => (await nic.contact('Leo'))?.presence === 'online', 'online again');
  await nic.friend('show', { id: (await nic.contact('Leo')).id });
  const req = await until(async () => (await leo.state()).friends.incoming, 'request');
  assert.equal(req.want, 'show');
  await leo.friend('answer', { requestId: req.requestId, accept: true });
  await watching(leo);
  assert.equal((await nic.state()).mode, 'hosting-live');
  await leo.call('stop', {});
  await nic.call('stop', {});
});

test('declining tells the friend; a blocked friend can no longer ask', { skip, timeout: 60_000 }, async () => {
  await until(async () => (await nic.contact('Leo'))?.presence === 'online', 'online again');
  const id = (await nic.contact('Leo')).id;
  await nic.friend('connect', { id });
  const req = await until(async () => (await leo.state()).friends.incoming, 'request');
  await leo.friend('answer', { requestId: req.requestId, accept: false });
  await until(async () => !(await nic.state()).friends.outgoing, 'declined');
  assert.equal((await leo.state()).mode, 'idle');
  await leo.friend('block', { id: (await leo.contact('Nic')).id });
  await nic.friend('connect', { id });
  await wait(800);
  assert.equal((await leo.state()).friends.incoming, null);
  await nic.friend('cancel');
});

test('a dead connection is noticed within seconds, and the viewer comes back by itself', { skip, timeout: 90_000 }, async (t) => {
  await leo.friend('remove', { id: (await leo.contact('Nic')).id });      // strangers again: the ordinary invitation path
  await leo.call('host', { allowInput: true });
  await nic.call('connect', { code: await until(async () => (await leo.state()).code, 'invitation') });
  await until(async () => (await leo.state()).pendingConsent, 'prompt');
  await leo.call('consent', { approve: true });
  await watching(nic);
  await wait(2500);                       // a few pings, so both sides know the other answers
  nic.signal('SIGSTOP');                  // frozen, not closed: exactly silence, as when the network dies
  const t0 = Date.now();
  try { await mode(leo, 'hosting-waiting'); } finally { nic.signal('SIGCONT'); }
  const noticed = Date.now() - t0;
  assert.ok(noticed > 3500 && noticed < 8000, `noticed after ${noticed} ms`);
  const t1 = Date.now();
  await until(async () => (await leo.state()).mode === 'hosting-live', 'reconnected without anyone clicking');
  await watching(nic);
  t.diagnostic(`noticed after ${noticed} ms, back ${Date.now() - t1} ms after the network returned`);
  await nic.call('stop', {});
  await leo.call('stop', {});
});

test('nicknames and keys are on disk, and logs do not hold session codes', { skip }, async () => {
  const c = nic.file().contacts[0];
  assert.deepEqual([c.nickname, c.name, c.status, c.addedYou], ['Leo', 'LEO-PC', 'friend', true]);
  const log = (await nic.call('logs')).text;
  assert.match(log, /Leo accepted/);
  assert.doesNotMatch(log, /([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}/);
});
