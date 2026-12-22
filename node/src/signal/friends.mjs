/**
 * Keeps in touch with saved friends: who is online, "may I see your screen",
 * "do you want to see mine", and "I added you".
 *
 * All friends share ONE small set of relay connections (a session listener
 * uses six per code; that would not scale to a list of people). Messages are
 * sealed per pair (see pair.mjs), so relays and other friends cannot read them.
 *
 * Rules enforced here, not in the UI:
 *   - only saved friends learn that this device is online, or can ring it
 *   - someone met but not saved can only have "they added you" shown
 *   - blocked devices are not listened to at all
 *   - a request never opens anything by itself: the server acts on 'accepted'
 *     or on the user's answer, and the session then checks the device's key
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import { cleanName } from '../app/contacts.mjs';
import { NostrChannel, relayList } from './nostr.mjs';
import { normalizeShareCode } from './code.mjs';
import { PairLine, PAIR_KIND, PAIR_MAX_SKEW_MS } from './pair.mjs';

const TIMING = {
  pollMs: 60_000,           // "are you there" while the friends list is on screen
  onlineMs: 150_000,        // heard within this long: online
  busyMs: 4 * 3600_000,     // "in a session" holds until they say otherwise
  ringMs: 45_000,           // how long a request waits for an answer
  resendMs: 3000,           // relays are lossy: repeat until acknowledged
  announceMs: 800,          // let several relays connect before speaking
  topicCheckMs: 5 * 60_000, // topics change at midnight UTC
  seenWriteMs: 10 * 60_000, // do not rewrite the contacts file for every hello
};
const RELAYS = 4;
const ID_RE = /^[A-Za-z0-9_-]{12,40}$/;

const validCode = (code) => { try { return typeof code === 'string' ? normalizeShareCode(code) : null; } catch { return null; } };

/**
 * Emits:
 *   'change'                                presence, requests or contacts changed
 *   'added-you' (publicKey)                 they saved this device (first time heard)
 *   'incoming' ({ id, publicKey, want })    a friend asks; answer with answer()
 *   'incoming-ended' ({ id, publicKey, reason })
 *   'accepted' ({ id, publicKey, want, code })   our request was accepted
 *   'outgoing-ended' ({ id, publicKey, reason }) declined | busy | no-answer | cancelled
 *
 * want: 'view' = the asker wants to see the other screen, 'show' = the asker
 * wants to show their own.
 */
export class FriendLines extends EventEmitter {
  constructor({ identity, contacts, describe = () => ({}), isBusy = () => false, relays = relayList(),
    makeChannel = (opts) => new NostrChannel(opts), timing = {} }) {
    super();
    this.identity = identity;
    this.contacts = contacts;
    this.describe = describe;
    this.isBusy = isBusy;
    this.relays = relays;
    this.makeChannel = makeChannel;
    this.timing = { ...TIMING, ...timing };
    this.lines = new Map();      // publicKey -> PairLine
    this.byTopic = new Map();    // topic -> publicKey
    this.presence = new Map();   // publicKey -> { at, busy }
    this.nonces = new Map();     // message nonce -> when seen
    this.channel = null;
    this.connected = 0;          // relays currently connected
    this.running = false;
    this.paused = false;
    this.watching = false;
    this.outgoing = null;        // { id, publicKey, want, code, ringing, timer, resend }
    this.incoming = null;        // { id, publicKey, want, code, timer }
    this.answers = new Map();    // call id -> resend timer of an 'accept'
  }

  /* ----------------------------- lifecycle ----------------------------- */

  start() {
    if (this.running) return;
    this.running = true;
    this.topicTimer = setInterval(() => this.sync(), this.timing.topicCheckMs);
    this.topicTimer.unref?.();
    this.sync();
  }

  /** Says goodbye to friends who think we are online, then disconnects. */
  async stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.topicTimer);
    this.#endCalls('cancelled');
    await this.#leave({ t: 'bye' });
    this.presence.clear();
    this.emit('change');
  }

  /**
   * A live stream is running: no relay sockets, pings or timers beside it
   * (measured in 1.5.0: even an idle listener costs latency).
   */
  async pause() {
    if (this.paused) return;
    this.paused = true;
    this.#endCalls('cancelled');
    if (this.running) await this.#leave(this.#hello(false, true));
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.sync();
  }

  /** Follow the contacts file: called after every add, block or removal. */
  sync() {
    if (!this.running || this.paused) return;
    const wanted = new Set(this.contacts.list()
      .filter((c) => c.status === 'friend' || (c.status === 'recent' && !c.dismissed)).map((c) => c.publicKey));
    for (const key of [...this.lines.keys()]) {
      if (!wanted.has(key)) { this.lines.delete(key); this.presence.delete(key); }
    }
    for (const key of wanted) {
      if (this.lines.has(key)) continue;
      try { this.lines.set(key, new PairLine(this.identity, Buffer.from(key, 'base64'))); } catch { /* unusable key */ }
    }
    if (this.incoming && !this.lines.has(this.incoming.publicKey)) this.#endIncoming('cancelled');
    if (this.outgoing && !this.lines.has(this.outgoing.publicKey)) this.cancelCall();

    this.byTopic.clear();
    for (const [key, line] of this.lines) for (const topic of line.currentTopics()) this.byTopic.set(topic, key);
    const topics = [...this.byTopic.keys()].sort();
    if (!topics.length) { this.#disconnect(); return; }
    if (this.channel) { this.channel.setTopics(topics); return; }

    const channel = this.makeChannel({ topics, kind: PAIR_KIND, relays: this.relays, redundancy: RELAYS });
    this.channel = channel;
    channel.on('relay-error', () => { /* one relay of several; the count below tells the story */ });
    channel.on('data', (content, topic) => { if (this.channel === channel) this.#onData(content, topic); });
    channel.on('relays', (n) => {
      if (this.channel !== channel) return;
      const more = n > this.connected;
      this.connected = n;
      if (more) this.#announceSoon();
      this.emit('change');
    });
    channel.start();
  }

  #disconnect() {
    clearTimeout(this.announceTimer);
    this.announceTimer = null;
    const channel = this.channel;
    this.channel = null;
    this.connected = 0;
    channel?.close();
  }

  async #leave(msg) {
    const online = this.contacts.list('friend').filter((c) => this.presenceOf(c.publicKey) !== 'offline');
    await Promise.race([
      Promise.allSettled(online.map((c) => this.#send(c.publicKey, msg))),
      new Promise((r) => setTimeout(r, 400).unref?.()),
    ]);
    this.#disconnect();
  }

  /* ------------------------------ presence ------------------------------ */

  /** The friends list is on screen: keep "online" fresh. Otherwise stay quiet and only answer. */
  watch(on) {
    if (this.watching === on) return;
    this.watching = on;
    clearInterval(this.pollTimer);
    if (!on) return;
    this.#announceSoon();
    this.pollTimer = setInterval(() => { this.#announce(); this.emit('change'); }, this.timing.pollMs);
    this.pollTimer.unref?.();
  }

  /** @returns {'online'|'busy'|'offline'} */
  presenceOf(publicKey) {
    const p = this.presence.get(publicKey);
    if (!p) return 'offline';
    const age = Date.now() - p.at;
    if (p.busy) return age < this.timing.busyMs ? 'busy' : 'offline';
    return age < this.timing.onlineMs ? 'online' : 'offline';
  }

  #hello(ask, busy = this.isBusy()) {
    const me = this.describe();
    return { t: 'hi', ask, busy, name: me.name, platform: me.platform, version: me.version };
  }

  #announceSoon() {
    if (this.announceTimer || !this.channel) return;
    this.announceTimer = setTimeout(() => { this.announceTimer = null; this.#announce(); }, this.timing.announceMs);
    this.announceTimer.unref?.();
  }

  #announce() {
    if (!this.channel || !this.connected) return;
    for (const c of this.contacts.list('friend')) void this.#send(c.publicKey, this.#hello(true));
  }

  /** Just saved someone: tell them at once, so they can add this device back. */
  greet(publicKey) {
    this.sync();
    void this.#send(publicKey, this.#hello(true));
  }

  /* ------------------------------ requests ------------------------------ */

  /** Asks a friend to connect. want 'show' carries the code of the session we will host. */
  call(publicKey, want, code = null) {
    if (want !== 'view' && want !== 'show') throw new Error('want must be view or show');
    if (want === 'show' && !validCode(code)) throw new Error('a session code is required');
    if (this.contacts.get(publicKey)?.status !== 'friend') throw new Error('only saved friends can be asked');
    if (this.outgoing) throw new Error('you are already asking someone');
    if (!this.channel || !this.connected) throw new Error('not connected to the internet relays yet - try again in a moment');
    const out = { id: crypto.randomBytes(12).toString('base64url'), publicKey, want, code, ringing: false };
    this.outgoing = out;
    const ask = () => void this.#send(publicKey, { t: 'call', id: out.id, want, ...(code ? { code } : {}) });
    ask();
    out.resend = setInterval(ask, this.timing.resendMs);
    out.timer = setTimeout(() => { void this.#send(publicKey, { t: 'cancel', id: out.id }); this.#endOutgoing('no-answer'); },
      this.timing.ringMs);
    out.resend.unref?.();
    out.timer.unref?.();
    this.emit('change');
    return out.id;
  }

  cancelCall() {
    const out = this.outgoing;
    if (!out) return;
    void this.#send(out.publicKey, { t: 'cancel', id: out.id });
    this.#endOutgoing('cancelled');
  }

  /**
   * Answers the request on screen. For 'view' an accept carries the code of
   * the session this device is about to host.
   * @returns {{publicKey: string, want: string, code: string|null}} the request that was answered
   */
  answer(id, accept, code = null) {
    const inc = this.incoming;
    if (!inc || inc.id !== id) throw new Error('that request is no longer waiting');
    if (accept && inc.want === 'view' && !validCode(code)) throw new Error('a session code is required');
    clearTimeout(inc.timer);
    this.incoming = null;
    if (accept) {
      const say = () => this.#send(inc.publicKey, { t: 'accept', id, ...(inc.want === 'view' ? { code } : {}) });
      void say();
      let left = 8;
      const timer = setInterval(() => { if (left-- > 0) void say(); else this.#stopAnswer(id); }, this.timing.resendMs);
      timer.unref?.();
      this.answers.set(id, timer);
    } else {
      void this.#send(inc.publicKey, { t: 'decline', id });
    }
    this.emit('change');
    return { publicKey: inc.publicKey, want: inc.want, code: inc.code };
  }

  #stopAnswer(id) {
    clearInterval(this.answers.get(id));
    this.answers.delete(id);
  }

  #endOutgoing(reason) {
    const out = this.outgoing;
    if (!out) return;
    clearTimeout(out.timer);
    clearInterval(out.resend);
    this.outgoing = null;
    this.emit('outgoing-ended', { id: out.id, publicKey: out.publicKey, reason });
    this.emit('change');
  }

  #endIncoming(reason) {
    const inc = this.incoming;
    if (!inc) return;
    clearTimeout(inc.timer);
    this.incoming = null;
    this.emit('incoming-ended', { id: inc.id, publicKey: inc.publicKey, reason });
    this.emit('change');
  }

  #endCalls(reason) {
    if (this.outgoing) void this.#send(this.outgoing.publicKey, { t: 'cancel', id: this.outgoing.id });
    this.#endOutgoing(reason);
    this.#endIncoming(reason);
    for (const id of [...this.answers.keys()]) this.#stopAnswer(id);
  }

  /* ------------------------------ messages ------------------------------ */

  async #send(publicKey, msg) {
    const line = this.lines.get(publicKey);
    if (!line || !this.channel) return 0;
    try { return await this.channel.send(line.seal(msg), line.topic()); } catch { return 0; }
  }

  /** The same message arrives through several relays, and a relay may replay it: act once. */
  #isRepeat(nonce) {
    if (this.nonces.has(nonce)) return true;
    const now = Date.now();
    this.nonces.set(nonce, now);
    if (this.nonces.size > 2000) {
      for (const [n, at] of this.nonces) if (now - at > 2 * PAIR_MAX_SKEW_MS) this.nonces.delete(n);
    }
    return false;
  }

  #onData(content, topic) {
    const publicKey = this.byTopic.get(topic);
    const msg = this.lines.get(publicKey)?.open(content);
    if (!msg || this.#isRepeat(msg.n)) return;
    const contact = this.contacts.get(publicKey);
    if (!contact || contact.status === 'blocked') return;
    const friend = contact.status === 'friend';

    if (msg.t === 'hi') {
      this.#learn(contact, msg);
      if (!friend) return;                       // not saved here: they do not get to know we are online
      this.presence.set(publicKey, { at: Date.now(), busy: msg.busy === true });
      if (msg.ask === true) void this.#send(publicKey, this.#hello(false));
      this.emit('change');
      return;
    }
    if (!friend) return;
    if (msg.t === 'bye') { this.presence.delete(publicKey); this.emit('change'); return; }
    if (typeof msg.id !== 'string' || !ID_RE.test(msg.id)) return;

    const out = this.outgoing?.id === msg.id && this.outgoing.publicKey === publicKey ? this.outgoing : null;
    switch (msg.t) {
      case 'call': this.#onCall(publicKey, msg); break;
      case 'cancel':
        if (this.incoming?.id === msg.id && this.incoming.publicKey === publicKey) this.#endIncoming('cancelled');
        break;
      case 'ring':
        if (out && !out.ringing) { out.ringing = true; clearInterval(out.resend); this.emit('change'); }
        break;
      case 'accept': {
        void this.#send(publicKey, { t: 'ok', id: msg.id });   // repeats are answered too: ours may have been lost
        if (!out) break;
        const code = out.want === 'view' ? validCode(msg.code) : out.code;
        if (!code) { this.#endOutgoing('declined'); break; }
        clearTimeout(out.timer);
        clearInterval(out.resend);
        this.outgoing = null;
        this.emit('accepted', { id: out.id, publicKey, want: out.want, code });
        this.emit('change');
        break;
      }
      case 'decline': if (out) this.#endOutgoing('declined'); break;
      case 'busy': if (out) this.#endOutgoing('busy'); break;
      case 'ok': this.#stopAnswer(msg.id); break;
      default: break;                            // from a newer version: ignore
    }
  }

  #onCall(publicKey, msg) {
    if (msg.want !== 'view' && msg.want !== 'show') return;
    const code = msg.want === 'show' ? validCode(msg.code) : null;
    if (msg.want === 'show' && !code) return;
    if (this.answers.has(msg.id)) return;        // already accepted; the accept is being repeated
    if (this.incoming?.id === msg.id && this.incoming.publicKey === publicKey) {
      void this.#send(publicKey, { t: 'ring', id: msg.id });
      return;
    }
    if (this.incoming || this.isBusy()) { void this.#send(publicKey, { t: 'busy', id: msg.id }); return; }
    const inc = { id: msg.id, publicKey, want: msg.want, code };
    // The asker cancels on its own timeout; this one covers a lost cancel.
    inc.timer = setTimeout(() => this.#endIncoming('no-answer'), this.timing.ringMs + 5000);
    inc.timer.unref?.();
    this.incoming = inc;
    void this.#send(publicKey, { t: 'ring', id: msg.id });
    this.emit('incoming', { id: inc.id, publicKey, want: inc.want });
    this.emit('change');
  }

  /** Saying hi means they saved this device; keep what they say about themselves up to date. */
  #learn(contact, msg) {
    const info = { name: cleanName(msg.name), platform: cleanName(msg.platform, 16), version: cleanName(msg.version, 20) };
    const changed = ['name', 'platform', 'version'].some((k) => info[k] && info[k] !== contact[k]);
    const stale = Date.now() - Date.parse(contact.lastSeen ?? 0) > this.timing.seenWriteMs;
    if (!changed && !stale && contact.addedYou) return;
    try { this.contacts.seen(contact.publicKey, { ...info, addedYou: true }); } catch { return; }
    if (!contact.addedYou) { this.emit('added-you', contact.publicKey); this.emit('change'); }
  }
}
