/** In-app updates: only signed, newer, undamaged packages are ever installed. */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { RELEASE_PUBLIC_KEY, Updater, installAsRoot, isNewer, linuxTarget, signManifest, verifyManifest } from '../../src/app/updater.mjs';

const keys = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
};
const K = keys();
const FEDORA = 'NAME="Fedora Linux"\nID=fedora\nVERSION_ID=45\n';
const pkg = crypto.randomBytes(300_000);
const entry = (name, data = pkg) => ({ name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') });
const manifest = (extra = {}) => ({ schema: 1, version: '9.0.0', notes: 'New things', files: {
  fedora45: entry('penguin-stream-9.0.0-1.fc45.x86_64.rpm'), 'ubuntu24.04': entry('penguin-stream_9.0.0.ubuntu24.04_amd64.deb'),
  'windows-setup': entry('PenguinStream-9.0.0-Setup.exe'), 'windows-portable': entry('PenguinStream-9.0.0-Portable.exe') }, ...extra });

const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-update-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

/** A stand-in for GitHub's release downloads. */
async function release(t, signed, body = pkg) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/releases/latest/download/update.json') return signed ? res.end(signed) : res.writeHead(404).end();
    return res.end(body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return { url: `http://127.0.0.1:${srv.address().port}`, seen };
}

function updater(t, url, { platform = 'linux', shell = {}, exit = 0, ...opts } = {}) {
  const dir = tmp(t);
  const helper = path.join(dir, 'ps-update');
  fs.writeFileSync(helper, '');
  const ran = [], quits = [];
  const spawnFn = (cmd, args) => {
    ran.push([cmd, ...args]);
    const child = Object.assign(new EventEmitter(), { unref() {}, stdout: new EventEmitter(), stderr: new EventEmitter() });
    setImmediate(() => { child.emit('spawn'); child.emit('close', exit); });
    return child;
  };
  const u = new Updater({ version: '1.6.0', baseUrl: url, publicKey: K.pub, dir: path.join(dir, 'dl'), platform, spawnFn, osRelease: () => FEDORA,
    shell: { packaged: true, helper, quit: (o) => quits.push(o), ...shell }, ...opts });
  return { u, ran, quits, dir, helper };
}

test('versions compare as numbers, and only strictly newer ones count', () => {
  assert.equal(isNewer('1.10.0', '1.9.9'), true);
  assert.equal(isNewer('1.6.0', '1.6.0'), false);
  assert.equal(isNewer('1.5.9', '1.6.0'), false);
  assert.equal(isNewer('9.0.0-beta', '1.6.0'), false);
});

test('the package is matched to the exact system', () => {
  assert.equal(linuxTarget(FEDORA), 'fedora45');
  assert.equal(linuxTarget('ID=ubuntu\nVERSION_ID="24.04"\n'), 'ubuntu24.04');
  assert.equal(linuxTarget('ID=arch\n'), null);
  assert.equal(linuxTarget('ID=linuxmint\nID_LIKE=ubuntu\nVERSION_ID="22"\n'), null);
});

test('a manifest must be signed by the release key and unchanged', () => {
  const signed = signManifest(manifest(), K.privateKey);
  assert.equal(verifyManifest(signed, K.pub).version, '9.0.0');
  assert.throws(() => verifyManifest(signManifest(manifest(), keys().privateKey), K.pub), /not signed/);
  assert.throws(() => verifyManifest(signed.replace('9.0.0', '9.0.1'), K.pub), /not signed/);
  assert.throws(() => verifyManifest('{}', K.pub), /damaged/);
  assert.throws(() => verifyManifest(signManifest(manifest({ files: { fedora45: { ...entry('x.rpm'), name: '../../evil.rpm' } } }), K.privateKey), K.pub), /damaged/);
  assert.equal(crypto.createPublicKey({ key: Buffer.from(RELEASE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519',
    'the app ships with a real release key');
});

test('Fedora: check, download, verify, install through pkexec, restart', async (t) => {
  const rel = await release(t, signManifest(manifest(), K.privateKey));
  const { u, ran, quits, dir, helper } = updater(t, rel.url);
  const st = await u.check();
  assert.deepEqual([st.status, st.version, st.canInstall, st.notes], ['available', '9.0.0', true, 'New things']);
  assert.equal(rel.seen.length, 1, 'nothing is downloaded before the user clicks');
  const seen = [];
  u.on('change', (s) => seen.push(s.status));
  await u.install();
  const file = path.join(dir, 'dl', 'penguin-stream-9.0.0-1.fc45.x86_64.rpm');
  assert.deepEqual(ran, [['pkexec', helper, file, path.join(dir, 'dl', 'update.json')]]);
  assert.ok(fs.readFileSync(file).equals(pkg));
  assert.deepEqual(quits, [{ relaunch: true }]);
  assert.ok(seen.includes('downloading') && seen.at(-1) === 'installing');
});

test('Windows: the installer runs silently and restarts the app; the portable exe is replaced side by side', async (t) => {
  const rel = await release(t, signManifest(manifest(), K.privateKey));
  const setup = updater(t, rel.url, { platform: 'win32' });
  await setup.u.check();
  await setup.u.install();
  assert.deepEqual(setup.ran[0].slice(1), ['--updated', '/S', '--force-run']);
  assert.deepEqual(setup.quits, [{ relaunch: false }]);
  const where = tmp(t);
  const portable = updater(t, rel.url, { platform: 'win32', shell: { portableFile: path.join(where, 'PenguinStream-1.6.0-Portable.exe') } });
  await portable.u.check();
  await portable.u.install();
  assert.deepEqual(portable.ran[0], [path.join(where, 'PenguinStream-9.0.0-Portable.exe')]);
  assert.ok(fs.existsSync(portable.ran[0][0]));
});

test('damaged or swapped downloads, foreign signatures and refused passwords never install', async (t) => {
  const signed = signManifest(manifest(), K.privateKey);
  for (const body of [pkg.subarray(0, 1000), Buffer.concat([pkg, pkg]), crypto.randomBytes(pkg.length)]) {
    const { u, ran, quits } = updater(t, (await release(t, signed, body)).url);
    await u.check();
    await assert.rejects(u.install(), /damaged|larger/);
    assert.deepEqual([ran, quits, u.state().status], [[], [], 'error']);
  }
  const forged = updater(t, (await release(t, signManifest(manifest(), keys().privateKey))).url);
  assert.match((await forged.u.check()).error, /not signed/);
  await assert.rejects(forged.u.install(), /no update/);
  const denied = updater(t, (await release(t, signed)).url, { exit: 126 });
  await denied.u.check();
  await assert.rejects(denied.u.install(), /not authorised/);
  assert.deepEqual(denied.quits, [], 'the app keeps running');
});

test('nothing to do: same version, older releases without update information, offline', async (t) => {
  const same = updater(t, (await release(t, signManifest(manifest({ version: '1.6.0' }), K.privateKey))).url);
  assert.equal((await same.u.check()).status, 'current');
  assert.equal((await updater(t, (await release(t, null)).url).u.check()).status, 'current');
  assert.match((await updater(t, 'http://127.0.0.1:1').u.check()).error, /could not reach/);
});

test('never during a session, from source, or on a system without a package', async (t) => {
  const { url } = await release(t, signManifest(manifest(), K.privateKey));
  const busy = updater(t, url, { isBusy: () => true });
  await busy.u.check();
  await assert.rejects(busy.u.install(), /finish the current session/);
  const source = updater(t, url, { shell: { packaged: false } });
  assert.equal((await source.u.check()).canInstall, false);
  const arch = updater(t, url, { osRelease: () => 'ID=arch\n' });
  const st = await arch.u.check();
  assert.deepEqual([st.canInstall, st.status], [false, 'available']);
  assert.match(st.reason, /no package for this system/);
});

test('the root helper checks everything again by itself', async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'p.rpm'), info = path.join(dir, 'update.json');
  fs.writeFileSync(file, pkg);
  fs.writeFileSync(info, signManifest(manifest(), K.privateKey));
  const ran = [];
  const go = (o = {}) => installAsRoot([file, info], { version: '1.6.0', publicKey: K.pub, tmp: dir, osRelease: FEDORA,
    run: async (cmd, args) => { ran.push([cmd, ...args]); assert.ok(fs.readFileSync(args.at(-1)).equals(pkg)); return 0; }, ...o });
  await go();
  assert.deepEqual(ran[0].slice(0, 3), ['dnf', 'install', '-y']);
  assert.notEqual(ran[0].at(-1), file, 'installs its own copy, which the user cannot swap');
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('penguin-stream-update-')).length, 0, 'cleans up');
  await assert.rejects(go({ version: '9.0.0' }), /not newer/);
  await assert.rejects(go({ publicKey: keys().pub }), /not signed/);
  fs.writeFileSync(file, 'something else');
  await assert.rejects(go(), /does not match/);
  assert.equal(ran.length, 1);
});
