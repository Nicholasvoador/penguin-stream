/**
 * The private line between two devices that saved each other.
 *
 * Both sides already know the other's permanent X25519 key (authenticated by
 * an earlier Noise session), so both can compute the same Diffie-Hellman
 * secret without exchanging anything. From it come:
 *   - a sealing key: only these two devices can read or write on the line
 *   - a topic per UTC day: where they meet on the public Nostr relays. It
 *     changes daily, so a relay cannot follow the pair over time by its topic
 *
 * Nothing here depends on an IP address or an invitation, which is what keeps
 * a saved friend reachable when those change.
 *
 * The line only carries small messages ("are you there", "may I connect").
 * A session itself still runs its own full Noise handshake with fresh keys, so
 * this static secret never protects any video, audio or input.
 */

import crypto from 'node:crypto';

import { publicFromRaw } from '../crypto/noise.mjs';
import { openSignal, sealSignal } from './code.mjs';

/** Ephemeral event kind for every friend line (relays forward, never store). */
export const PAIR_KIND = 24871;
const DAY_MS = 86_400_000;
/** Messages older or newer than this are ignored (replays, very wrong clocks). */
export const PAIR_MAX_SKEW_MS = 10 * 60_000;

export const dayOf = (ms = Date.now()) => Math.floor(ms / DAY_MS);

export class PairLine {
  /**
   * @param {{privateKey: object, pub: Buffer}} identity this device's keypair
   * @param {Buffer} remotePub the friend's raw 32-byte public key
   */
  constructor(identity, remotePub) {
    const mine = Buffer.from(identity.pub);
    const theirs = Buffer.from(remotePub);
    if (theirs.length !== 32) throw new Error('invalid public key');
    if (mine.equals(theirs)) throw new Error('that is this device');
    const shared = crypto.diffieHellman({ privateKey: identity.privateKey, publicKey: publicFromRaw(theirs) });
    // A low-order public key gives an all-zero secret anyone could compute.
    if (shared.every((b) => b === 0)) throw new Error('invalid public key');
    const first = Buffer.compare(mine, theirs) < 0;
    const okm = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from('penguin-stream friend line v1'),
      Buffer.concat(first ? [mine, theirs] : [theirs, mine]), 64));
    this.remotePub = theirs;
    this.key = okm.subarray(0, 32);
    this.topicKey = okm.subarray(32);
    // Both ends share one key, so each message says which end wrote it: an
    // echo or a reflected copy of our own message is never taken for theirs.
    this.side = first ? 'a' : 'b';
  }

  topic(day = dayOf()) {
    return crypto.createHmac('sha256', this.topicKey).update(`topic ${day}`).digest('hex').slice(0, 40);
  }

  /** Today's topic plus both neighbours: clocks and midnight never split a pair. */
  topics(now = Date.now()) {
    const d = dayOf(now);
    return [this.topic(d - 1), this.topic(d), this.topic(d + 1)];
  }

  /** Topics worth listening on right now: just today's, except around midnight UTC. */
  currentTopics(now = Date.now()) {
    const slack = 2 * PAIR_MAX_SKEW_MS;
    return [...new Set([now - slack, now, now + slack].map(dayOf))].map((d) => this.topic(d));
  }

  seal(msg, now = Date.now()) {
    return sealSignal(this.key, { ...msg, v: 1, side: this.side, ts: now, n: crypto.randomBytes(9).toString('base64url') });
  }

  /** @returns {object|null} the message, or null if it is not a fresh one from the friend */
  open(payload, now = Date.now()) {
    let msg;
    try { msg = openSignal(this.key, payload); } catch { return null; }
    if (!msg || msg.v !== 1 || typeof msg.t !== 'string' || typeof msg.n !== 'string') return null;
    if (msg.side !== (this.side === 'a' ? 'b' : 'a')) return null;
    if (!Number.isFinite(msg.ts) || Math.abs(now - msg.ts) > PAIR_MAX_SKEW_MS) return null;
    return msg;
  }
}
