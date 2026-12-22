/** Friends list storage and the private line between two saved devices. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { ContactStore, MAX_RECENT, cleanName } from '../../src/app/contacts.mjs';
import { PairLine, PAIR_MAX_SKEW_MS } from '../../src/signal/pair.mjs';
import { generateKeypair } from '../../src/crypto/noise.mjs';
import { TrustStore } from '../../src/crypto/identity.mjs';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-contacts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const key = () => crypto.randomBytes(32);

test('someone met in a session is recent until saved, and a nickname survives a restart', (t) => {
  const dir = tmp(t);
  const k = key();
  const s = new ContactStore(dir);
  assert.equal(s.seen(k, { name: 'LEO-PC', platform: 'win32', version: '1.6.0', session: true }).status, 'recent');
  s.add(k, { nickname: 'Leo' });
  const again = new ContactStore(dir).get(k);
  assert.equal(again.status, 'friend');
  assert.equal(ContactStore.displayName(again), 'Leo');
  assert.equal(again.name, 'LEO-PC');
  assert.ok(again.addedAt && again.lastSession);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'contacts.json')).mode & 0o077, 0);
});

test('details stay up to date, but never overwrite the nickname or what is already known', (t) => {
  const s = new ContactStore(tmp(t));
  const k = key();
  s.seen(k, { name: 'old-name', version: '1.6.0', session: true });
  s.add(k, { nickname: 'Leo' });
  const before = s.get(k).lastSession;
  const e = s.seen(k, { name: 'new-name', version: '1.7.0' });
  assert.deepEqual([e.nickname, e.name, e.version, e.status, e.lastSession], ['Leo', 'new-name', '1.7.0', 'friend', before]);
  assert.equal(s.seen(k, {}).name, 'new-name', 'missing details keep the known ones');
});

test('a damaged file falls back to the previous copy instead of losing everyone', (t) => {
  const dir = tmp(t);
  const k = key();
  const s = new ContactStore(dir);
  s.seen(k, { session: true });
  s.add(k, { nickname: 'Leo' });
  s.rename(k, 'Leo 2');                                   // the backup now holds "Leo"
  fs.writeFileSync(path.join(dir, 'contacts.json'), '{"contacts": [ {"publi');
  const r = new ContactStore(dir);
  assert.equal(r.recovered, 'backup');
  assert.equal(r.get(k).nickname, 'Leo');
  assert.ok(fs.existsSync(path.join(dir, 'contacts.json.damaged')));
  assert.equal(new ContactStore(dir).recovered, null, 'repaired on disk');
});

test('recent people are capped; friends and blocked devices are never pushed out', (t) => {
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const s = new ContactStore(tmp(t), { now: () => new Date(clock += 1000) });
  const friend = key(), blocked = key(), oldest = key();
  s.seen(friend); s.add(friend);
  s.seen(blocked); s.block(blocked);
  s.seen(oldest);
  for (let i = 0; i < MAX_RECENT; i++) s.seen(key());
  assert.equal(s.list('recent').length, MAX_RECENT);
  assert.equal(s.get(oldest), null);
  assert.equal(s.get(friend).status, 'friend');
  assert.equal(s.isBlocked(blocked), true);
});

test('a friend on a new device keeps the nickname; the old key is forgotten', (t) => {
  const s = new ContactStore(tmp(t));
  const old = key(), next = key();
  s.seen(old); s.add(old, { nickname: 'Leo' });
  s.seen(next, { name: 'LEO-NEW' });
  const e = s.replace(old, next);
  assert.deepEqual([e.nickname, e.status, e.name], ['Leo', 'friend', 'LEO-NEW']);
  assert.equal(s.get(old), null);
  assert.throws(() => s.replace(next, next), /same device/);
});

test('names from other people are plain one-line text', () => {
  assert.equal(cleanName('  Leo\n\tPC '), 'Leo PC');
  assert.equal(cleanName('evil\u202Egnp.exe\u0000'), 'evilgnp.exe');
  assert.equal([...cleanName('🐧'.repeat(99))].length, 40);
  assert.equal(cleanName({}), '');
});

test('devices approved in 1.5 and older show up as recent', (t) => {
  const dir = tmp(t);
  const k = key();
  new TrustStore(dir).trust(k, { label: 'paired viewer', role: 'client' });
  const s = new ContactStore(dir);
  assert.equal(s.get(k).status, 'recent');
  s.remove(k);
  assert.equal(new ContactStore(dir).get(k), null, 'imported once, not again after it was removed');
});

test('two devices compute the same line from their keys alone; a third cannot', () => {
  const [a, b, c] = [generateKeypair(), generateKeypair(), generateKeypair()];
  const ab = new PairLine(a, b.pub), ba = new PairLine(b, a.pub), cb = new PairLine(c, b.pub);
  assert.deepEqual(ab.topics(), ba.topics());
  assert.notEqual(ab.topic(), cb.topic());
  const sealed = ab.seal({ t: 'hi' });
  assert.equal(ba.open(sealed).t, 'hi');
  assert.equal(cb.open(sealed), null, 'another device cannot read it');
  assert.equal(ab.open(sealed), null, 'our own message reflected back is not theirs');
});

test('the meeting topic changes every day and neighbouring days overlap', () => {
  const [a, b] = [generateKeypair(), generateKeypair()];
  const line = new PairLine(a, b.pub);
  const day = 86_400_000, noon = 20_000 * day + day / 2;
  assert.notEqual(line.topic(20_000), line.topic(20_001));
  assert.ok(line.topics(noon).includes(line.topic(20_001)));
  assert.equal(line.topics(noon).filter((x) => line.topics(noon + day).includes(x)).length, 2);
});

test('stale messages and unusable keys are refused', () => {
  const [a, b] = [generateKeypair(), generateKeypair()];
  const ab = new PairLine(a, b.pub), ba = new PairLine(b, a.pub);
  const now = Date.now();
  assert.equal(ba.open(ab.seal({ t: 'call' }, now - PAIR_MAX_SKEW_MS - 1000), now), null);
  assert.throws(() => new PairLine(a, a.pub), /this device/);
  assert.throws(() => new PairLine(a, Buffer.alloc(32)));
});
