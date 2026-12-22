/** Saved friends find each other, add each other back and ask to connect, over a local mock relay. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ContactStore } from '../../src/app/contacts.mjs';
import { FriendLines } from '../../src/signal/friends.mjs';
import { generateShareCode, normalizeShareCode } from '../../src/signal/code.mjs';
import { hostSession, joinSession } from '../../src/signal/client.mjs';
import { loadOrCreateIdentity } from '../../src/crypto/identity.mjs';
import { cleanupTransport } from '../../src/transport/peer.mjs';
import { mockRelay } from './mock-relay.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(10); }
  throw new Error(`timed out waiting for: ${what}`);
}
const once = (em, event) => new Promise((r) => em.once(event, r));

function device(t, relay, name, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-friend-'));
  const id = loadOrCreateIdentity(dir);
  const contacts = new ContactStore(dir);
  const lines = new FriendLines({ identity: id.keypair, contacts, relays: [relay.url],
    describe: () => ({ name, platform: 'linux', version: '1.6.0' }), ...opts,
    timing: { announceMs: 20, resendMs: 100, ringMs: 1500, ...opts.timing } });
  t.after(async () => { await lines.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { name, id, key: id.pub.toString('base64'), contacts, lines };
}
const meet = (a, b) => { a.contacts.seen(b.key, { session: true }); b.contacts.seen(a.key, { session: true }); };
async function friends(t, opts = {}) {
  const relay = await mockRelay();
  t.after(() => relay.close());
  const a = device(t, relay, 'NIC-PC', opts.a), b = device(t, relay, 'LEO-PC', opts.b);
  meet(a, b);
  a.contacts.add(b.key, { nickname: 'Leo' });
  b.contacts.add(a.key, { nickname: 'Nic' });
  a.lines.start(); b.lines.start();
  await until(() => a.lines.presenceOf(b.key) === 'online' && b.lines.presenceOf(a.key) === 'online', 'both online');
  return { relay, a, b };
}

test.after(() => cleanupTransport());

test('saving someone lets them add you back, and they stay invisible until they do', async (t) => {
  const relay = await mockRelay();
  t.after(() => relay.close());
  const a = device(t, relay, 'NIC-PC'), b = device(t, relay, 'LEO-PC');
  meet(a, b);
  a.lines.start(); b.lines.start();
  await until(() => a.lines.connected && b.lines.connected, 'relays');
  const added = once(b.lines, 'added-you');
  a.contacts.add(b.key, { nickname: 'Leo' });
  a.lines.greet(b.key);
  assert.equal(await added, a.key);
  assert.deepEqual([b.contacts.get(a.key).addedYou, b.contacts.get(a.key).name], [true, 'NIC-PC']);
  await wait(150);
  assert.equal(a.lines.presenceOf(b.key), 'offline', 'b has not saved a, so a learns nothing');
  assert.equal(a.contacts.get(b.key).addedYou, false);

  b.contacts.add(a.key);
  b.lines.greet(a.key);
  await until(() => a.lines.presenceOf(b.key) === 'online' && a.contacts.get(b.key).addedYou, 'mutual');
});

test('someone added while offline hears about it when they come online', async (t) => {
  const relay = await mockRelay();
  t.after(() => relay.close());
  const a = device(t, relay, 'NIC-PC', { timing: { pollMs: 100 } }), b = device(t, relay, 'LEO-PC');
  meet(a, b);
  a.contacts.add(b.key);
  a.lines.start();
  a.lines.watch(true);
  await until(() => a.lines.connected, 'relay');
  await wait(150);
  const added = once(b.lines, 'added-you');
  b.lines.start();
  assert.equal(await added, a.key);
  a.lines.watch(false);
});

test('a request rings, is accepted once, and hands over the session code', async (t) => {
  const { a, b } = await friends(t);
  let rings = 0;
  b.lines.on('incoming', () => rings++);
  const accepted = once(a.lines, 'accepted');
  const id = a.lines.call(b.key, 'view');
  const inc = await until(() => b.lines.incoming, 'incoming');
  await until(() => a.lines.outgoing?.ringing, 'ringing');
  await wait(300);
  assert.equal(rings, 1, 'repeats do not ring again');
  const code = generateShareCode();
  assert.throws(() => b.lines.answer(inc.id, true), /code is required/);
  b.lines.answer(inc.id, true, code);
  const got = await accepted;
  assert.deepEqual([got.id, got.publicKey, got.want, got.code], [id, b.key, 'view', normalizeShareCode(code)]);
  await until(() => b.lines.answers.size === 0, 'the accept stops repeating');
});

test('offering my own screen carries my code; the friend answers without one', async (t) => {
  const { a, b } = await friends(t);
  const accepted = once(a.lines, 'accepted');
  const code = generateShareCode();
  a.lines.call(b.key, 'show', code);
  const inc = await until(() => b.lines.incoming, 'incoming');
  assert.equal(normalizeShareCode(b.lines.answer(inc.id, true).code), normalizeShareCode(code));
  assert.equal((await accepted).want, 'show');
});

test('declined, busy, unanswered and cancelled requests all end on both sides', async (t) => {
  let busy = false;
  const { a, b } = await friends(t, { b: { isBusy: () => busy } });
  let ended = once(a.lines, 'outgoing-ended');
  a.lines.call(b.key, 'view');
  b.lines.answer((await until(() => b.lines.incoming, 'incoming')).id, false);
  assert.equal((await ended).reason, 'declined');

  ended = once(a.lines, 'outgoing-ended');
  let gone = once(b.lines, 'incoming-ended');
  a.lines.call(b.key, 'view');
  assert.equal((await ended).reason, 'no-answer');
  await gone;

  gone = once(b.lines, 'incoming-ended');
  a.lines.call(b.key, 'view');
  await until(() => b.lines.incoming, 'incoming');
  a.lines.cancelCall();
  await gone;

  busy = true;
  ended = once(a.lines, 'outgoing-ended');
  a.lines.call(b.key, 'view');
  assert.equal((await ended).reason, 'busy');
  assert.equal(b.lines.incoming, null);
});

test('blocked and unsaved people cannot ring, and a replayed request does nothing', async (t) => {
  const { relay, a, b } = await friends(t);
  const from = relay.events.length;
  a.lines.call(b.key, 'view');
  b.lines.answer((await until(() => b.lines.incoming, 'incoming')).id, false);
  await until(() => !a.lines.outgoing, 'ended');
  let rings = 0;
  b.lines.on('incoming', () => rings++);
  for (const ev of relay.events.slice(from)) relay.deliver({ ...ev, id: `${ev.id.slice(1)}0` });   // new id, same content
  await wait(150);
  assert.equal(rings, 0, 'replay');

  b.contacts.block(a.key);
  b.lines.sync();
  a.lines.call(b.key, 'view');
  await wait(400);
  assert.equal(rings, 0, 'blocked');
  a.lines.cancelCall();
  b.contacts.remove(a.key);
  b.contacts.seen(a.key);                       // back to merely "recent"
  b.lines.sync();
  a.lines.call(b.key, 'view');
  await wait(400);
  assert.equal(rings, 0, 'not saved');
});

test('leaving says goodbye; a live stream shows as busy and drops every relay connection', async (t) => {
  const { relay, a, b } = await friends(t);
  assert.equal(relay.connections, 2, 'one connection per device and relay, however many friends');
  await b.lines.pause();
  await until(() => a.lines.presenceOf(b.key) === 'busy', 'busy');
  await until(() => relay.connections === 1, 'no sockets beside a stream');
  b.lines.resume();
  await until(() => a.lines.presenceOf(b.key) === 'online', 'back');
  await b.lines.stop();
  await until(() => a.lines.presenceOf(b.key) === 'offline', 'gone');
});

test('a session with a friend is refused when the other device is not the saved one', async (t) => {
  const relay = await mockRelay();
  t.after(() => relay.close());
  const host = device(t, relay, 'IMPOSTOR'), viewer = device(t, relay, 'NIC-PC'), real = device(t, relay, 'LEO-PC');
  const run = async (expectedKey) => {
    const code = generateShareCode();
    const stop = new AbortController();
    const hosting = hostSession({ code, identity: host.id.keypair, nostrRelays: [relay.url], signal: stop.signal, onConsentRequest: async () => true });
    hosting.catch(() => {});
    try {
      const s = await joinSession({ code, identity: viewer.id.keypair, nostrRelays: [relay.url], expectedKey, sessionTimeoutMs: 20_000 });
      s.close();
      (await hosting).close();
      return 'connected';
    } finally { stop.abort(); }
  };
  await assert.rejects(run(real.id.pub), /not the device you saved/);
  assert.equal(await run(host.id.pub), 'connected');
});

test('reconnecting with the same invitation is not held up by the previous attempt', async (t) => {
  const relay = await mockRelay({ replay: true });
  t.after(() => relay.close());
  const h = device(t, relay, 'HOST'), v = device(t, relay, 'VIEWER');
  const code = generateShareCode(), spentPartners = new Set();
  const pair = async () => {
    const opts = { code, nostrRelays: [relay.url], sessionTimeoutMs: 20_000 };
    const t0 = Date.now();
    const [a, b] = await Promise.all([
      hostSession({ ...opts, identity: h.id.keypair, spentPartners, onConsentRequest: async () => true }),
      joinSession({ ...opts, identity: v.id.keypair })]);
    const ms = Date.now() - t0;
    b.close(); a.close();
    return ms;
  };
  await pair();
  const again = await pair();
  assert.ok(again < 3000, `took ${again} ms`);
});
