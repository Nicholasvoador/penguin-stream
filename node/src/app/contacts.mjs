/**
 * Friends list: people this device connected to before.
 *
 * A friend's "address" is their device's permanent public key - the same key
 * the Noise handshake authenticates. It does not depend on an IP address, a
 * network or an invitation code, so a saved friend stays reachable when any of
 * those change (see signal/pair.mjs for how two saved devices find each other).
 *
 * Entries are 'friend' (saved by the user), 'recent' (met in a session, not
 * saved: offered in the UI and able to ask to be added) or 'blocked'.
 *
 * Names a peer reports about itself are untrusted text: they are cleaned here,
 * and the nickname the user typed always wins for display.
 */

import fs from 'node:fs';
import path from 'node:path';

import { configDir, fingerprint } from '../crypto/identity.mjs';

export const MAX_RECENT = 50;
export const MAX_FRIENDS = 500;
const STATUSES = ['friend', 'recent', 'blocked'];

/** One line of printable text: no control or direction-override characters. */
export function cleanName(value, max = 40) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFC').replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim();
  return [...text].slice(0, max).join('').trim();
}

/** Canonical base64 of a 32-byte public key, or null. */
export function contactKey(value) {
  const raw = Buffer.isBuffer(value) ? value : typeof value === 'string' ? Buffer.from(value, 'base64') : null;
  return raw && raw.length === 32 ? raw.toString('base64') : null;
}

const isoOrNull = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

function sanitizeEntry(e) {
  const publicKey = contactKey(e?.publicKey);
  if (!publicKey || !STATUSES.includes(e.status)) return null;
  return {
    publicKey,
    fingerprint: fingerprint(Buffer.from(publicKey, 'base64')),
    status: e.status,
    nickname: cleanName(e.nickname),
    name: cleanName(e.name),
    platform: cleanName(e.platform, 16),
    version: cleanName(e.version, 20),
    firstMet: isoOrNull(e.firstMet),
    addedAt: isoOrNull(e.addedAt),
    lastSeen: isoOrNull(e.lastSeen),
    lastSession: isoOrNull(e.lastSession),
    addedYou: e.addedYou === true,     // they saved this device too
    dismissed: e.dismissed === true,   // "Not now": do not offer to save again
  };
}

export class ContactStore {
  constructor(dir = configDir(), { now = () => new Date() } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'contacts.json');
    this.backup = `${this.file}.bak`;
    this.now = now;
    this.entries = new Map();
    this.recovered = null;   // 'backup' | 'damaged' when the main file was unreadable
    this.#load();
  }

  #read(file) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw?.contacts)) throw new Error('not a contacts file');
    const map = new Map();
    for (const e of raw.contacts) {
      const clean = sanitizeEntry(e);
      if (clean) map.set(clean.publicKey, clean);
    }
    return map;
  }

  #load() {
    const exists = fs.existsSync(this.file);
    try {
      if (exists) { this.entries = this.#read(this.file); return; }
    } catch { /* damaged: try the backup below */ }
    if (exists) {
      // Losing a friends list to one bad write is not acceptable: keep the
      // damaged file for inspection and carry on from the previous copy.
      try { fs.copyFileSync(this.file, `${this.file}.damaged`); } catch { /* best effort */ }
    }
    try {
      this.entries = this.#read(this.backup);
      this.recovered = 'backup';
      this.#save({ keepBackup: true });
      return;
    } catch { /* no usable backup either */ }
    if (exists) this.recovered = 'damaged';
    else this.#importPeers();
  }

  /** First run after an update from 1.5 or older: devices approved before become "recent". */
  #importPeers() {
    let peers;
    try { peers = JSON.parse(fs.readFileSync(path.join(this.dir, 'peers.json'), 'utf8')).peers; } catch { return; }
    if (!Array.isArray(peers)) return;
    for (const p of peers) {
      const clean = sanitizeEntry({ publicKey: p?.publicKey, status: 'recent', firstMet: p?.firstPaired,
        lastSeen: p?.lastSeen, lastSession: p?.lastSeen });
      if (clean) this.entries.set(clean.publicKey, clean);
    }
    if (this.entries.size) this.#save();
  }

  #save({ keepBackup = false } = {}) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({ version: 1, contacts: [...this.entries.values()] }, null, 2));
      fs.fsyncSync(fd);       // the rename must never land before the contents
    } finally { fs.closeSync(fd); }
    if (!keepBackup) {
      try { this.#read(this.file); fs.copyFileSync(this.file, this.backup); } catch { /* nothing good to keep yet */ }
    }
    fs.renameSync(tmp, this.file);
  }

  /** By public key (Buffer or base64) or by fingerprint. */
  get(id) {
    if (typeof id === 'string' && /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(id)) {
      return this.list().find((e) => e.fingerprint === id) ?? null;
    }
    const key = contactKey(id);
    const e = key ? this.entries.get(key) : null;
    return e ? { ...e } : null;
  }

  list(status = null) {
    const all = [...this.entries.values()].map((e) => ({ ...e }));
    return status ? all.filter((e) => e.status === status) : all;
  }

  isBlocked(id) { return this.get(id)?.status === 'blocked'; }

  /** What to call this device: nickname, else its own name, else its fingerprint. */
  static displayName(e) { return e?.nickname || e?.name || (e ? `Device ${e.fingerprint.slice(0, 9)}` : ''); }

  #require(id) {
    const e = this.get(id);
    if (!e) throw new Error('unknown contact');
    return e;
  }

  #put(entry) {
    const clean = sanitizeEntry(entry);
    if (!clean) throw new Error('invalid contact');
    this.entries.set(clean.publicKey, clean);
    this.#pruneRecent(clean.publicKey);
    this.#save();
    return { ...clean };
  }

  /** Oldest unsaved people go first. Friends and blocked devices are never pruned. */
  #pruneRecent(keep) {
    const recent = this.list('recent').filter((e) => e.publicKey !== keep)
      .sort((a, b) => Date.parse(a.lastSeen ?? 0) - Date.parse(b.lastSeen ?? 0));
    const limit = this.entries.get(keep)?.status === 'recent' ? MAX_RECENT - 1 : MAX_RECENT;
    while (recent.length > limit) this.entries.delete(recent.shift().publicKey);
  }

  /**
   * Records that this device was just in touch with us, and what it says about
   * itself. Empty details keep what is already known.
   * @param {{name?:string, platform?:string, version?:string, session?:boolean, addedYou?:boolean}} info
   */
  seen(id, info = {}) {
    const key = contactKey(id);
    if (!key) throw new Error('invalid contact');
    const t = this.now().toISOString();
    const e = this.entries.get(key) ?? { publicKey: key, status: 'recent', firstMet: t };
    return this.#put({
      ...e,
      name: cleanName(info.name) || e.name,
      platform: cleanName(info.platform, 16) || e.platform,
      version: cleanName(info.version, 20) || e.version,
      lastSeen: t,
      lastSession: info.session ? t : e.lastSession,
      addedYou: typeof info.addedYou === 'boolean' ? info.addedYou : e.addedYou,
    });
  }

  /** Saves someone as a friend (also un-blocks them: it is an explicit choice). */
  add(id, { nickname } = {}) {
    const e = this.#require(id);
    if (e.status !== 'friend' && this.list('friend').length >= MAX_FRIENDS) throw new Error('the friends list is full');
    return this.#put({ ...e, status: 'friend', dismissed: false, addedAt: e.addedAt ?? this.now().toISOString(),
      nickname: nickname === undefined ? e.nickname : cleanName(nickname) });
  }

  rename(id, nickname) { return this.#put({ ...this.#require(id), nickname: cleanName(nickname) }); }

  /** "Not now": they stay under Recent, but the prompt does not come back. */
  dismiss(id) { return this.#put({ ...this.#require(id), dismissed: true }); }

  block(id) { return this.#put({ ...this.#require(id), status: 'blocked' }); }

  /** Forgets a device completely. */
  remove(id) {
    const e = this.#require(id);
    this.entries.delete(e.publicKey);
    this.#save();
    return e;
  }

  /**
   * A friend reinstalled or got a new computer, so they have a new key: the
   * new device takes over the nickname and the old key is forgotten. Only on
   * the user's request - a new key is never linked to a friend automatically.
   */
  replace(oldId, newId) {
    const old = this.#require(oldId);
    const next = this.#require(newId);
    if (old.publicKey === next.publicKey) throw new Error('that is the same device');
    if (old.status !== 'friend') throw new Error('only a saved friend can move to a new device');
    this.entries.delete(old.publicKey);
    return this.#put({ ...next, status: 'friend', dismissed: false, nickname: old.nickname || old.name,
      addedAt: old.addedAt, firstMet: old.firstMet ?? next.firstMet });
  }
}
