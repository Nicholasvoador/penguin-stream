#!/usr/bin/env node
/**
 * Release signing.
 *   scripts/release-manifest.mjs new-key   create the release key (once, ever)
 *   scripts/release-manifest.mjs           dist/ -> dist/update.json + SHA256SUMS.txt
 *
 * Run it LAST, right before uploading: any rebuild afterwards invalidates it.
 * The private key lives outside the repo (PENGUIN_RELEASE_KEY, default
 * ~/.config/penguin-stream-release/ed25519.pem). Lose it and installed copies
 * can no longer update themselves; leak it and someone else can update them.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_PUBLIC_KEY, sha256File, signManifest, verifyManifest } from '../node/src/app/updater.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const KEY = process.env.PENGUIN_RELEASE_KEY || path.join(os.homedir(), '.config', 'penguin-stream-release', 'ed25519.pem');

if (process.argv[2] === 'new-key') {
  if (fs.existsSync(KEY)) throw new Error(`${KEY} already exists - refusing to replace the release key`);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(KEY), { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  process.exit(0);
}

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const files = {};
const sums = [];
const esc = version.replaceAll('.', '\\.');
for (const name of fs.readdirSync(DIST).sort()) {
  const target = new RegExp(`^PenguinStream-${esc}-Setup\\.exe$`).test(name) ? 'windows-setup'
    : new RegExp(`^PenguinStream-${esc}-Portable\\.exe$`).test(name) ? 'windows-portable'
      : new RegExp(`^penguin-stream-${esc}-\\d+\\.fc(\\d+)\\.x86_64\\.rpm$`).exec(name)?.[1]?.replace(/^/, 'fedora')
        ?? new RegExp(`^penguin-stream_${esc}\\.((?:ubuntu|debian)[\\d.]+)_amd64\\.deb$`).exec(name)?.[1];
  if (!target) continue;
  const file = path.join(DIST, name);
  files[target] = { name, size: fs.statSync(file).size, sha256: await sha256File(file) };
  sums.push(`${files[target].sha256}  ${name}`);
}
if (!Object.keys(files).length) throw new Error(`no ${version} packages in dist/`);

// What the app shows: the introduction of this version's CHANGELOG entry.
const entry = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').split(/^## /m).find((s) => s.startsWith(`${version} `));
if (!entry) throw new Error(`CHANGELOG.md has no entry for ${version}`);
const notes = entry.split('\n').slice(1).join('\n').split(/^### /m)[0].trim().replace(/\s+/g, ' ').replace(/[*`]/g, '').slice(0, 600);

const signed = signManifest({ schema: 1, version, published: new Date().toISOString(), notes, files }, fs.readFileSync(KEY, 'utf8'));
verifyManifest(signed, RELEASE_PUBLIC_KEY);      // the key must be the one the app ships with
fs.writeFileSync(path.join(DIST, 'update.json'), signed);
fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.log(`signed update.json for ${version}: ${Object.keys(files).join(', ')}`);
