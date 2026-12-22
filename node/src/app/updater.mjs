/**
 * In-app updates.
 *
 * Every release carries update.json: the version, the files and their SHA-256,
 * signed with the project's Ed25519 release key. The matching public key is
 * built into the app, so a tampered download, mirror or GitHub release cannot
 * install anything. The app only ever moves to a NEWER version, never installs
 * without a click, and never during a session.
 *
 * Installing:
 *   Windows installer  runs the new Setup silently; it restarts the app
 *   Windows portable   the new exe is placed next to the old one and started
 *   Fedora/Debian      the system package manager, through pkexec and a small
 *                      root helper that verifies the signature again itself
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { configDir } from '../crypto/identity.mjs';

const REPO = 'https://github.com/Nicholasvoador/penguin-stream';
export const RELEASE_PUBLIC_KEY = 'MCowBQYDK2VwAyEATW9iccuoZ2Mm3YT+cw0eS9O9ixu9OEClXAtR974zhWE=';
const CONTEXT = 'penguin-stream update v1\n';
const MAX_MANIFEST = 64 * 1024;
const MAX_PACKAGE = 1024 ** 3;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export function isNewer(a, b) {
  if (!VERSION_RE.test(a) || !VERSION_RE.test(b)) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export function signManifest(manifest, privateKey) {
  const text = JSON.stringify(manifest);
  return JSON.stringify({ manifest: text, signature: crypto.sign(null, Buffer.from(CONTEXT + text), privateKey).toString('base64') });
}

/** Returns the manifest, or throws unless it is well formed and signed by the release key. */
export function verifyManifest(signed, publicKey = RELEASE_PUBLIC_KEY) {
  if (typeof signed !== 'string' || signed.length > MAX_MANIFEST) throw new Error('the update information is damaged');
  let text, signature;
  try { ({ manifest: text, signature } = JSON.parse(signed)); } catch { throw new Error('the update information is damaged'); }
  if (typeof text !== 'string' || typeof signature !== 'string') throw new Error('the update information is damaged');
  const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, Buffer.from(CONTEXT + text), key, Buffer.from(signature, 'base64'))) {
    throw new Error('the update is not signed by Penguin Stream - not installing it');
  }
  const m = JSON.parse(text);
  if (m.schema !== 1 || !VERSION_RE.test(m.version) || m.files === null || typeof m.files !== 'object') throw new Error('the update information is damaged');
  for (const f of Object.values(m.files)) {
    if (!/^[A-Za-z0-9][\w.+-]{1,120}$/.test(f?.name) || !/^[0-9a-f]{64}$/.test(f.sha256)
      || !Number.isInteger(f.size) || f.size <= 0 || f.size > MAX_PACKAGE) throw new Error('the update information is damaged');
  }
  return m;
}

/** "fedora45", "ubuntu24.04", "debian13": the package built for this exact system. */
export function linuxTarget(osRelease) {
  const get = (k) => new RegExp(`^${k}="?([^"\\n]*)"?$`, 'm').exec(osRelease)?.[1] ?? '';
  const id = get('ID'), version = get('VERSION_ID');
  return ['fedora', 'ubuntu', 'debian'].includes(id) && /^[\d.]+$/.test(version) ? `${id}${version}` : null;
}

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * @typedef {object} Shell what the desktop app provides
 * @property {boolean} packaged
 * @property {string} [portableFile] Windows portable: the exe the user started
 * @property {string} [helper] Linux: path of the installed root helper
 * @property {(o: {relaunch: boolean}) => void} quit
 *
 * Emits 'change' with state(). status: idle | checking | current | available |
 * downloading | installing | error
 */
export class Updater extends EventEmitter {
  constructor({ version, shell, isBusy = () => false, baseUrl = REPO, publicKey = RELEASE_PUBLIC_KEY,
    dir = path.join(configDir(), 'updates'), platform = process.platform, spawnFn = spawn,
    osRelease = () => fs.readFileSync('/etc/os-release', 'utf8') }) {
    super();
    Object.assign(this, { version, shell, isBusy, baseUrl, publicKey, dir, platform, spawnFn, osRelease });
    this.found = null;          // { manifest, signed, file }
    this.status = 'idle';
    this.error = null;
    this.progress = 0;
    this.checkedAt = null;
  }

  state() {
    const m = this.found?.manifest;
    return {
      status: this.status, current: this.version, version: m?.version ?? null, notes: m?.notes ?? '',
      url: `${this.baseUrl}/releases/${m ? `tag/v${m.version}` : 'latest'}`,
      // No package for this system (or a source checkout): show the page instead.
      canInstall: Boolean(this.found?.file) && this.shell?.packaged === true && !this.#blocker(),
      reason: this.found ? this.#blocker() : null,
      progress: this.progress, error: this.error, checkedAt: this.checkedAt,
    };
  }

  #set(status, extra = {}) {
    Object.assign(this, { status, error: null }, extra);
    this.emit('change', this.state());
  }

  /** Which file of a release fits this installation. */
  target() {
    if (this.platform === 'win32') return this.shell?.portableFile ? 'windows-portable' : 'windows-setup';
    if (this.platform !== 'linux') return null;
    try { return linuxTarget(this.osRelease()); } catch { return null; }
  }

  #blocker() {
    if (!this.shell?.packaged) return 'This copy runs from source: update it with git.';
    if (!this.found?.file) return 'There is no package for this system in the release. Open the download page instead.';
    if (this.platform === 'linux' && !(this.shell.helper && fs.existsSync(this.shell.helper))) {
      return 'This copy was not installed from a package. Open the download page instead.';
    }
    return null;
  }

  async check() {
    if (['checking', 'downloading', 'installing'].includes(this.status)) return this.state();
    this.#set('checking');
    try {
      const res = await fetch(`${this.baseUrl}/releases/latest/download/update.json`, { signal: AbortSignal.timeout(20_000) });
      // Releases before 1.6.0 have no update.json: nothing newer to offer.
      if (res.status === 404) { this.found = null; this.#set('current', { checkedAt: Date.now() }); return this.state(); }
      if (!res.ok) throw new Error(`the update server answered ${res.status}`);
      const signed = await res.text();
      const manifest = verifyManifest(signed, this.publicKey);
      const newer = isNewer(manifest.version, this.version);
      this.found = newer ? { manifest, signed, file: manifest.files[this.target()] ?? null } : null;
      this.#set(newer ? 'available' : 'current', { checkedAt: Date.now() });
    } catch (err) {
      const offline = err.name === 'TimeoutError' || err.message === 'fetch failed';
      this.#set('error', { error: offline ? 'could not reach the update server' : err.message });
      this.emit('change', this.state());
    }
    return this.state();
  }

  /** Downloads, verifies and installs the update found by check(). */
  async install() {
    if (this.status === 'downloading' || this.status === 'installing') return;
    if (!this.found) throw new Error('no update to install');
    const blocked = this.#blocker();
    if (blocked) throw new Error(blocked);
    if (this.isBusy()) throw new Error('finish the current session first');
    try {
      const file = await this.#download();
      if (this.isBusy()) throw new Error('a session started while downloading - try again when it ends');
      this.#set('installing');
      await this.#run(file);
    } catch (err) {
      this.#set('error', { error: err.message });
      this.emit('change', this.state());
      throw err;
    }
  }

  async #download() {
    const { manifest, signed, file } = this.found;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const dest = path.join(this.dir, file.name);
    fs.writeFileSync(path.join(this.dir, 'update.json'), signed, { mode: 0o600 });
    if (fs.existsSync(dest) && fs.statSync(dest).size === file.size && await sha256File(dest) === file.sha256) return dest;
    this.#set('downloading', { progress: 0 });
    const res = await fetch(`${this.baseUrl}/releases/download/v${manifest.version}/${file.name}`);
    if (!res.ok || !res.body) throw new Error(`the download failed (${res.status})`);
    const part = `${dest}.part`;
    const hash = crypto.createHash('sha256');
    const out = await fs.promises.open(part, 'w', 0o600);
    let got = 0;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (got > file.size) throw new Error('the download is larger than announced');
        hash.update(chunk);
        await out.write(chunk);
        const pct = Math.floor((100 * got) / file.size);
        if (pct !== this.progress) { this.progress = pct; this.emit('change', this.state()); }
      }
    } finally { await out.close(); }
    if (got !== file.size || hash.digest('hex') !== file.sha256) {
      fs.rmSync(part, { force: true });
      throw new Error('the download is incomplete or damaged - try again');
    }
    fs.renameSync(part, dest);
    return dest;
  }

  async #run(file) {
    if (this.platform === 'win32') {
      if (this.shell.portableFile) {
        const next = path.join(path.dirname(this.shell.portableFile), path.basename(file));
        fs.copyFileSync(file, next);
        await this.#start(next, []);
      } else {
        // The same switches electron-builder's own updater uses.
        await this.#start(file, ['--updated', '/S', '--force-run']);
      }
      this.shell.quit({ relaunch: false });
      return;
    }
    const { code, output } = await new Promise((resolve, reject) => {
      const child = this.spawnFn('pkexec', [this.shell.helper, file, path.join(this.dir, 'update.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      const keep = (d) => { text = (text + d).slice(-4000); };
      child.stdout?.on('data', keep);
      child.stderr?.on('data', keep);
      child.once('error', () => reject(new Error('the system has no pkexec: install the package by hand from the download page')));
      child.once('close', (c) => resolve({ code: c, output: text }));
    });
    if (code === 126 || code === 127) throw new Error('the update was not authorised');
    if (code !== 0) throw new Error(`the package manager could not install it: ${output.trim().split('\n').at(-1)?.slice(0, 200) || `code ${code}`}`);
    this.shell.quit({ relaunch: true });
  }

  /** Starts a program that outlives this one; rejects if it cannot start. */
  #start(cmd, args) {
    return new Promise((resolve, reject) => {
      const child = this.spawnFn(cmd, args, { detached: true, stdio: 'ignore' });
      child.once('error', (e) => reject(new Error(`could not start the installer: ${e.message}`)));
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }

  /** After an update (or on any start): downloaded installers are no longer needed. */
  cleanup() {
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/**
 * Runs as ROOT, started by packaging/linux/ps-update through pkexec. Trusts
 * nothing it is given: the arguments come from the user's session. The package
 * is copied out of the user's reach first, then checked against a manifest
 * signed by the release key, and only a newer Penguin Stream is accepted.
 */
export async function installAsRoot([pkg, manifestFile], { version, publicKey = RELEASE_PUBLIC_KEY, tmp = '/var/tmp',
  osRelease = fs.readFileSync('/etc/os-release', 'utf8'), run = runInherit } = {}) {
  const manifest = verifyManifest(fs.readFileSync(manifestFile, 'utf8'), publicKey);
  if (!isNewer(manifest.version, version)) throw new Error(`version ${manifest.version} is not newer than ${version}`);
  const file = manifest.files[linuxTarget(osRelease)];
  if (!file) throw new Error('the release has no package for this system');
  const dir = fs.mkdtempSync(path.join(tmp, 'penguin-stream-update-'));
  try {
    const copy = path.join(dir, file.name);
    fs.copyFileSync(pkg, copy);
    if (fs.statSync(copy).size !== file.size || await sha256File(copy) !== file.sha256) throw new Error('the package does not match the signed release');
    const [cmd, args] = file.name.endsWith('.rpm') ? ['dnf', ['install', '-y', copy]]
      : ['apt-get', ['install', '-y', '--no-install-recommends', copy]];
    if (cmd === 'apt-get') fs.chmodSync(dir, 0o755);     // apt reads local packages as the user _apt
    const code = await run(cmd, args);
    if (code !== 0) throw new Error(`${cmd} failed with code ${code}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const runInherit = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'inherit',
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', HOME: os.userInfo().homedir, DEBIAN_FRONTEND: 'noninteractive' } });
  child.once('error', reject);
  child.once('close', resolve);
});
