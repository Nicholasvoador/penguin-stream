/* penguin-stream local UI. No framework, no network dependencies. */

const token = new URLSearchParams(location.hash.slice(1)).get('token') || sessionStorage.getItem('ps-ui-token') || '';
if (token) sessionStorage.setItem('ps-ui-token', token);
history.replaceState(null, '', location.pathname);
const $ = (id) => document.getElementById(id);

async function api(path, body, method) {
  const res = await fetch(`/api/${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || `request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(text, error = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast${error ? ' error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 7000 : 3500);
}

/* ------------------------------ navigation ------------------------------ */

const TITLES = {
  home: 'Home', connect: 'Connect', hosting: 'Sharing your screen', viewing: 'Remote desktop',
  settings: 'Settings', friends: 'Friends', network: 'Network', log: 'Activity',
};
let page = 'home';
let lastState = null;

function sessionPage(state = lastState) {
  if (!state) return null;
  if (state.mode.startsWith('hosting')) return 'hosting';
  if (state.mode === 'connecting' || state.mode === 'reconnecting' || state.mode === 'viewing') return 'viewing';
  return null;
}

function go(name) {
  if (name === 'session') name = sessionPage() || 'home';
  // While a session runs, "Home" and "Connect" lead back to it.
  if ((name === 'home' || name === 'connect') && sessionPage()) name = sessionPage();
  page = name;
  for (const el of document.querySelectorAll('.page')) el.classList.toggle('active', el.id === `page-${name}`);
  const navKey = name === 'hosting' || name === 'viewing' ? 'session' : name === 'connect' ? 'home' : name;
  for (const b of document.querySelectorAll('.nav-item')) b.classList.toggle('active', b.dataset.page === navKey);
  $('page-title').textContent = TITLES[name] || '';
  if (name === 'network' && !netResult) runNetcheck();
  if (name === 'log') loadLogFile();
  watchFriends();
}
for (const b of document.querySelectorAll('.nav-item')) b.onclick = () => go(b.dataset.page);
$('net-mini').onclick = () => go('network');

/* ------------------------------ settings ------------------------------ */

let settings = null;
let saveTimer;

function applySettingsToForm(s) {
  renderProfiles(s);
  renderResolution(s.resolution);
  for (const el of document.querySelectorAll('[data-setting]')) {
    if (el.id === 'opt-resolution' || el.id === 'opt-monitor') continue;  // handled by their renderers
    const v = s[el.dataset.setting];
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else if (el.tagName === 'SELECT') {
      const want = String(v ?? '');
      if (![...el.options].some((o) => o.value === want)) el.add(new Option(want, want));
      el.value = want;
    } else el.value = v ?? '';
  }
  const r = s.relay;
  setRelayMode(r.mode);
  $('relay-cf-key').value = r.cfKeyId || '';
  $('relay-url').value = r.url || '';
  $('relay-turn').value = r.turn || '';
  $('relay-turn-user').value = r.turnUser || '';
  $('relay-cf-token').placeholder = r.cfTokenSet ? '•••••••• saved' : '';
  $('relay-turn-password').placeholder = r.turnPasswordSet ? '•••••••• saved' : '';
}

function readSetting(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.dataset.type === 'int') return Number(el.value);
  return el.value.trim();
}

async function saveSettings(patch) {
  try {
    settings = await api('settings', patch);
    // Changing a stream setting by hand means we are no longer on a preset.
    if (PROFILE_KEYS.some((k) => k in patch) && !('profile' in patch)) markCustomProfile();
    $('settings-saved').textContent = 'Saved ✓';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { $('settings-saved').textContent = 'Saved automatically'; }, 1600);
  } catch (e) { toast(`Could not save settings: ${e.message}`, true); }
}

for (const el of document.querySelectorAll('[data-setting]')) {
  if (el.id === 'opt-resolution') continue;  // has its own handler (custom sizes)
  const handler = () => saveSettings({ [el.dataset.setting]: readSetting(el) });
  el.addEventListener(el.tagName === 'INPUT' && el.type !== 'checkbox' ? 'change' : 'input', handler);
}

/* ------------------------------ profiles ------------------------------ */

const PROFILE_KEYS = ['fps', 'bitrate', 'resolution', 'encoder', 'lowLatency', 'adaptiveBitrate', 'audio', 'forceRelay'];

function allProfiles(s = settings) {
  return [...(s?.builtinProfiles || []), ...(s?.profiles || [])];
}

function profileMatches(p, s) {
  return PROFILE_KEYS.every((k) => p.values[k] === undefined || p.values[k] === s[k]);
}

function renderProfiles(s) {
  const sel = $('opt-profile');
  sel.textContent = '';
  const list = allProfiles(s);
  const current = list.find((p) => p.id === s.profile && profileMatches(p, s));
  for (const p of list) sel.add(new Option(p.builtin ? p.name : `★ ${p.name}`, p.id));
  if (!current) sel.add(new Option('Custom (your changes)', 'custom'));
  sel.value = current ? current.id : 'custom';
  $('profile-hint').textContent = current?.hint || (current ? 'Your saved profile.' : 'Settings changed by hand. Save them as a profile in Settings to reuse them.');

  const box = $('profile-list');
  box.textContent = '';
  for (const p of list) {
    const row = document.createElement('div');
    row.className = `profile-row${current?.id === p.id ? ' active' : ''}`;
    const text = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = p.name;
    const sub = document.createElement('small');
    const v = p.values;
    sub.textContent = [resolutionLabel(v.resolution), v.fps && `${v.fps} fps`, v.bitrate && `${v.bitrate / 1000} Mbps`,
      v.adaptiveBitrate === false ? 'fixed bitrate' : null].filter(Boolean).join(' · ');
    text.append(name, sub);
    const actions = document.createElement('div');
    const use = document.createElement('button');
    use.className = 'btn';
    use.type = 'button';
    use.textContent = current?.id === p.id ? 'In use' : 'Use';
    use.disabled = current?.id === p.id;
    use.onclick = () => applyProfile(p.id);
    actions.append(use);
    if (!p.builtin) {
      const del = document.createElement('button');
      del.className = 'btn ghost';
      del.type = 'button';
      del.textContent = 'Delete';
      del.onclick = async () => {
        try { settings = await api('profile', { action: 'delete', id: p.id }); applySettingsToForm(settings); }
        catch (e) { toast(e.message, true); }
      };
      actions.append(del);
    }
    row.append(text, actions);
    box.append(row);
  }
}

function markCustomProfile() { if (settings) renderProfiles(settings); }

async function applyProfile(id) {
  try {
    settings = await api('profile', { action: 'apply', id });
    applySettingsToForm(settings);
    const p = allProfiles().find((x) => x.id === id);
    toast(`Profile “${p?.name || id}” applied${lastState?.mode === 'hosting-live' ? ' (bitrate changed live; resolution and fps apply on the next share)' : ''}`);
  } catch (e) { toast(e.message, true); }
}

$('opt-profile').onchange = () => { const id = $('opt-profile').value; if (id !== 'custom') applyProfile(id); };
$('profile-save').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('profile-name').value.trim();
  if (!name) { $('profile-name').focus(); return; }
  try {
    settings = await api('profile', { action: 'save', name });
    applySettingsToForm(settings);
    $('profile-name').value = '';
    toast(`Saved “${name}”`);
  } catch (err) { toast(err.message, true); }
};

/* ------------------------------ resolution ------------------------------ */

function resolutionLabel(res) {
  if (!res) return null;
  if (res === 'native') return 'native resolution';
  if (/^\d+x\d+$/.test(res)) return res.replace('x', '×');
  return `${res}p`;
}

function renderResolution(res) {
  const sel = $('opt-resolution');
  const custom = /^\d+x\d+$/.test(res || '');
  for (const o of [...sel.options]) if (o.dataset.custom) o.remove();
  if (custom) {
    const o = new Option(`${res.replace('x', '×')} (custom)`, res);
    o.dataset.custom = '1';
    sel.add(o, sel.options[sel.options.length - 1]);
  }
  sel.value = res || '1080';
  $('custom-res').hidden = true;
}

$('opt-resolution').onchange = () => {
  const v = $('opt-resolution').value;
  if (v === 'custom') {
    $('custom-res').hidden = false;
    $('res-w').focus();
    return;
  }
  $('custom-res').hidden = true;
  saveSettings({ resolution: v }).then(() => renderResolution(settings.resolution));
};
$('res-apply').onclick = async () => {
  const w = parseInt($('res-w').value, 10), h = parseInt($('res-h').value, 10);
  if (!(w >= 320 && w <= 7680 && h >= 240 && h <= 4320)) { toast('Use a width of 320–7680 and a height of 240–4320', true); return; }
  await saveSettings({ resolution: `${w}x${h}` });
  renderResolution(settings.resolution);
};

/* ------------------------------ monitors ------------------------------ */

let monitors = [];
async function loadMonitors() {
  try { monitors = (await api('monitors')).monitors || []; } catch { monitors = []; }
  const sel = $('opt-monitor');
  sel.textContent = '';
  const primary = monitors.find((m) => m.primary);
  sel.add(new Option(primary ? `Main monitor (${primary.label})` : 'Main monitor', 'primary'));
  for (const m of monitors) sel.add(new Option(`${m.label}${m.primary ? ' — main' : ''}`, m.id));
  sel.add(new Option('Let me choose each time', 'all'));
  const want = settings?.monitor || 'primary';
  sel.value = [...sel.options].some((o) => o.value === want) ? want : 'primary';
  describeMonitor();
}
function describeMonitor() {
  const v = $('opt-monitor').value;
  const wayland = lastState?.platform === 'linux';
  $('monitor-hint').textContent = v === 'all'
    ? (wayland ? 'Your desktop asks which screen to share every time.' : 'The main monitor is shared.')
    : wayland ? 'Only this monitor is streamed. The first time, confirm the screen in the system prompt; it is remembered after that.'
      : 'Only this monitor is streamed.';
}
$('opt-monitor').addEventListener('input', describeMonitor);
$('opt-monitor').addEventListener('focus', () => { if (!lastState?.mode?.startsWith('hosting')) loadMonitors(); });

/* relay */
let relayMode = 'none';
function setRelayMode(mode) {
  relayMode = mode || 'none';
  for (const b of $('relay-mode').querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === relayMode);
  for (const p of document.querySelectorAll('.relay-pane')) p.classList.toggle('active', p.dataset.pane === relayMode);
}
for (const b of $('relay-mode').querySelectorAll('button')) b.onclick = () => setRelayMode(b.dataset.mode);

$('relay-save').onclick = async () => {
  const relay = { mode: relayMode };
  if (relayMode === 'cloudflare') {
    relay.cfKeyId = $('relay-cf-key').value.trim();
    if ($('relay-cf-token').value) relay.cfToken = $('relay-cf-token').value.trim();
  } else if (relayMode === 'url') {
    relay.url = $('relay-url').value.trim();
  } else if (relayMode === 'manual') {
    relay.turn = $('relay-turn').value.trim();
    relay.turnUser = $('relay-turn-user').value.trim();
    if ($('relay-turn-password').value) relay.turnPassword = $('relay-turn-password').value;
  }
  const btn = $('relay-save');
  btn.disabled = true;
  $('relay-result').textContent = relayMode === 'none' ? '' : 'Testing relay…';
  try {
    settings = await api('settings', { relay });
    applySettingsToForm(settings);
    $('relay-cf-token').value = '';
    $('relay-turn-password').value = '';
    const r = await runNetcheck();
    if (relayMode === 'none') $('relay-result').textContent = 'Relay off.';
    else if (r?.relay?.ok) $('relay-result').textContent = `✓ Relay works (${r.relay.server}, ${r.relay.rttMs} ms)`;
    else $('relay-result').textContent = `✗ ${r?.relay?.error || 'relay test failed'}`;
  } catch (e) {
    $('relay-result').textContent = `✗ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
};

/* ------------------------------ network check ------------------------------ */

let netResult = null;
let netRunning = null;
function renderNet(r) {
  const mini = $('net-mini');
  mini.className = `net-mini ${r.verdict.level}`;
  mini.querySelector('span').textContent = r.verdict.level === 'good' ? 'Network ready'
    : r.verdict.level === 'ok' ? 'Network: limited' : 'Network: needs relay';
  const v = $('net-verdict');
  v.className = `verdict ${r.verdict.level}`;
  v.textContent = r.verdict.text;
  $('net-v4').textContent = r.v4.ok ? `${r.v4.publicAddress} · ${r.v4.rttMs} ms` : 'unavailable';
  $('net-nat').textContent = !r.v4.ok ? '—' : !r.v4.natted ? 'None (public IP)'
    : r.v4.mapping === 'endpoint-independent' ? 'Endpoint-independent ✓' : r.v4.mapping === 'symmetric' ? 'Symmetric (strict)' : 'Unknown';
  $('net-v6').textContent = r.v6.ok ? 'Available ✓' : 'Not available';
  $('net-relay').textContent = !r.relay.configured ? 'Not configured'
    : r.relay.ok ? `${r.relay.name} ✓ ${r.relay.rttMs} ms` : `${r.relay.name}: failed`;
}
function runNetcheck() {
  if (netRunning) return netRunning;
  $('netcheck-run').disabled = true;
  $('net-verdict').textContent = 'Checking…';
  netRunning = api('netcheck', {})
    .then((r) => { netResult = r; renderNet(r); return r; })
    .catch((e) => { $('net-verdict').textContent = `Check failed: ${e.message}`; return null; })
    .finally(() => { netRunning = null; $('netcheck-run').disabled = false; });
  return netRunning;
}
$('netcheck-run').onclick = () => runNetcheck();

/* ------------------------------ rendering ------------------------------ */

function renderSasWords(el, phrase) {
  el.textContent = '';
  for (const word of String(phrase || '').split(/\s+/).filter(Boolean)) {
    const span = document.createElement('span');
    span.className = 'word';
    span.textContent = word;
    el.appendChild(span);
  }
}

function routeBadge(el, t) {
  el.textContent = '';
  const span = document.createElement('span');
  span.className = `badge${t.relayed ? ' relayed' : ''}`;
  span.textContent = t.relayed ? 'Relayed' : t.localType === 'host' && t.remoteType === 'host' ? 'Direct · LAN' : 'Direct P2P';
  el.appendChild(span);
}

const rate = { host: null, viewer: null };
function renderMetrics(prefix, state) {
  const t = state.transport?.connected !== false ? state.transport : null;
  const live = { ...(state.stats?.transport || {}), ...(t || {}) };
  const s = state.stats || {};
  const cfg = state.mediaConfig;
  if (!t && !cfg && !s.framesSent && !s.framesShown) { $(`${prefix}-metrics`).hidden = true; return; }
  $(`${prefix}-metrics`).hidden = false;

  if (live.connected || t) routeBadge($(`${prefix}-metric-route`), live);
  const rtt = s.transport?.rttMs ?? t?.rttMs;
  $(`${prefix}-metric-rtt`).textContent = Number.isFinite(rtt) ? `${Math.round(rtt)} ms` : '—';
  $(`${prefix}-metric-video`).textContent = cfg
    ? `${cfg.width}×${cfg.height}${s.fps ? ` · ${Math.round(s.fps)} fps` : ''}` : '—';

  const bytes = prefix === 'host' ? s.bytesSent : s.bytesReceived;
  const now = performance.now();
  const prev = rate[prefix];
  if (Number.isFinite(bytes)) {
    if (prev && bytes >= prev.bytes && now - prev.t > 500) {
      const mbps = ((bytes - prev.bytes) * 8) / ((now - prev.t) / 1000) / 1e6;
      $(`${prefix}-metric-rate`).textContent = `${mbps.toFixed(1)} Mbps`;
      rate[prefix] = { bytes, t: now };
    } else if (!prev || bytes < prev.bytes) rate[prefix] = { bytes, t: now };
  }
  $(`${prefix}-metric-frames`).textContent = prefix === 'host'
    ? `${s.framesSent ?? 0}${s.dropped ? ` · ${s.dropped} skipped` : ''}`
    : `${s.framesShown ?? 0}${s.lost ? ` · ${s.lost} lost` : ''}`;
  renderLatency(prefix, s.latency, cfg);
}

/* ------------------------------ latency panel ------------------------------ */

const STAGES = [
  { key: 'captureMs', label: 'Capture', cls: 's-cap' },
  { key: 'encodeMs', label: 'Encode', cls: 's-enc' },
  { key: 'networkMs', label: 'Network', cls: 's-net' },
  { key: 'decodeMs', label: 'Decode', cls: 's-dec' },
  { key: 'displayMs', label: 'Display', cls: 's-dis' },
];
const fmt = (v) => (Number.isFinite(v) ? (v < 10 ? v.toFixed(1) : Math.round(v)) : '—');

function renderLatency(prefix, lat, cfg) {
  const card = $(`${prefix}-latency`);
  if (!lat) { card.hidden = true; return; }
  card.hidden = false;
  // The host sees the viewer's report (network + totals) when available.
  const view = prefix === 'host' ? {
    captureMs: lat.captureMs, encodeMs: lat.encodeMs,
    networkMs: lat.viewer?.networkMs, totalMs: lat.viewer?.totalMs,
  } : lat;
  const total = $(`${prefix}-latency-total`);
  if (Number.isFinite(view.totalMs)) {
    const t = view.totalMs;
    total.textContent = `${fmt(t)} ms capture → screen`;
    total.className = `hint-inline lat-total ${t < 40 ? 'good' : t < 80 ? 'ok' : 'bad'}`;
  } else {
    total.textContent = prefix === 'viewer' && !lat.synced ? 'syncing clocks…' : 'measuring…';
    total.className = 'hint-inline';
  }
  const bar = $(`${prefix}-lat-bar`);
  const legend = $(`${prefix}-lat-legend`);
  bar.textContent = '';
  legend.textContent = '';
  const parts = STAGES.map((st) => ({ ...st, v: view[st.key] })).filter((p) => Number.isFinite(p.v));
  const sum = parts.reduce((a, p) => a + Math.max(p.v, 0.2), 0) || 1;
  for (const p of parts) {
    const seg = document.createElement('i');
    seg.className = p.cls;
    seg.style.flexGrow = String(Math.max(p.v, 0.2) / sum);
    seg.title = `${p.label}: ${fmt(p.v)} ms`;
    bar.append(seg);
    const item = document.createElement('span');
    const dot = document.createElement('i');
    dot.className = p.cls;
    item.append(dot, `${p.label} ${fmt(p.v)} ms`);
    legend.append(item);
  }
  const extra = document.createElement('span');
  extra.className = 'muted';
  const bits = [];
  if (prefix === 'viewer' && Number.isFinite(lat.rttMs)) bits.push(`ping ${fmt(lat.rttMs)} ms`);
  if (prefix === 'host' && Number.isFinite(lat.queueKb)) bits.push(`send queue ${lat.queueKb} KB`);
  if (Number.isFinite(lat.targetKbps)) bits.push(`encoder ${(lat.targetKbps / 1000).toFixed(1)} Mbps`);
  if (cfg?.sourceWidth && cfg.sourceWidth !== cfg.width) bits.push(`scaled from ${cfg.sourceWidth}×${cfg.sourceHeight}`);
  extra.textContent = bits.join(' · ');
  legend.append(extra);

  const tips = $(`${prefix}-lat-tips`);
  tips.textContent = '';
  for (const tip of (prefix === 'viewer' ? lat.tips : []) || []) {
    const li = document.createElement('li');
    li.className = tip.level;
    li.textContent = tip.text;
    tips.append(li);
  }
  // Live bitrate slider follows the setting unless the user is dragging it.
  const slider = $(`${prefix}-bitrate`);
  if (document.activeElement !== slider) {
    const kbps = prefix === 'host' ? (settings?.bitrate ?? 15000) : (lat.targetKbps ?? settings?.bitrate ?? 15000);
    slider.value = String(kbps);
    $(`${prefix}-bitrate-val`).textContent = `${(kbps / 1000).toFixed(0)} Mbps`;
  }
  if (prefix === 'host') $('host-adaptive').checked = settings?.adaptiveBitrate !== false;
}

for (const prefix of ['host', 'viewer']) {
  const slider = $(`${prefix}-bitrate`);
  slider.oninput = () => { $(`${prefix}-bitrate-val`).textContent = `${(Number(slider.value) / 1000).toFixed(0)} Mbps`; };
  slider.onchange = async () => {
    const kbps = Number(slider.value);
    try {
      await api('stream', { bitrate: kbps });
      if (prefix === 'host') await saveSettings({ bitrate: kbps });
      toast(prefix === 'host' ? `Bitrate set to ${kbps / 1000} Mbps` : `Asked the host for ${kbps / 1000} Mbps`);
    } catch (e) { toast(e.message, true); }
  };
}
$('host-adaptive').onchange = async () => {
  const on = $('host-adaptive').checked;
  try { await api('stream', { adaptive: on }); await saveSettings({ adaptiveBitrate: on }); } catch (e) { toast(e.message, true); }
};

const VIGEM_URL = 'https://github.com/nefarius/ViGEmBus/releases/latest';
function statusLines(el, parts) {
  el.textContent = '';
  for (const part of parts.filter(Boolean)) {
    const line = document.createElement('div');
    if (part.warn) line.className = 'warn';
    line.textContent = part.text;
    if (part.link) {
      const a = document.createElement('a');
      a.href = part.link;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = part.linkText || part.link;
      line.append(' ', a);
    }
    el.appendChild(line);
  }
}

function renderInput(state) {
  const perm = state.permissions || { kbm: false, pad: false };
  $('live-allow-kbm').checked = perm.kbm;
  $('live-allow-pad').checked = perm.pad;
  const st = state.inputStatus;
  const hostParts = [];
  if (st) {
    if (perm.kbm && !st.kbmReady) {
      hostParts.push({ warn: true, text: 'Keyboard & mouse cannot be controlled on this machine right now ' +
        '(on Wayland, allow "remote control" in the screen-sharing prompt; restart sharing to be asked again).' });
    }
    if (perm.pad && !st.padReady) {
      const vigem = /vigem/i.test(st.padError || '');
      hostParts.push({ warn: true, text: `Controllers unavailable: ${st.padError || 'unknown reason'}`,
        link: vigem ? VIGEM_URL : undefined, linkText: vigem ? 'Install ViGEmBus' : undefined });
    } else if (perm.pad && st.pads) {
      hostParts.push({ text: `${st.pads} virtual controller${st.pads === 1 ? '' : 's'} connected (${st.padBackend})` });
    }
  }
  if (state.remoteViewer) {
    hostParts.push({ text: `Viewer is sending: keyboard & mouse ${state.remoteViewer.kbm ? 'on' : 'off'}, ` +
      `controllers ${state.remoteViewer.pad ? `on (${state.remoteViewer.pads})` : 'off'}` });
  }
  statusLines($('host-input-status'), hostParts);

  const vs = state.viewerState;
  $('live-send-kbm').checked = vs ? vs.kbm : $('view-send-kbm').checked;
  $('live-send-pad').checked = vs ? vs.pad : $('view-send-pad').checked;
  $('live-capture').checked = vs ? vs.capture : false;
  $('live-overlay').checked = vs ? vs.overlay === true : settings?.overlay === true;
  $('live-capture').disabled = !(vs ? vs.kbm : true);
  $('viewer-pad-count').textContent = vs && vs.pads ? `(${vs.pads} connected)` : '';
  const hp = state.hostPermissions;
  const viewerParts = [];
  if (hp) {
    const kbm = hp.kbm ? (hp.kbmReady ? 'allowed' : 'allowed, but unavailable on the host') : 'not allowed by the host';
    const pad = hp.pad ? (hp.padReady ? 'allowed' : `allowed, but unavailable on the host (${hp.padError || 'unknown'})`)
      : 'not allowed by the host';
    viewerParts.push({ text: `Keyboard & mouse: ${kbm}`, warn: !hp.kbm || !hp.kbmReady });
    viewerParts.push({ text: `Controllers: ${pad}`, warn: hp.pad && !hp.padReady });
  }
  statusLines($('viewer-input-status'), viewerParts);
}

function setPill(text, cls = '') {
  const p = $('status-pill');
  p.className = `pill ${cls}`;
  p.querySelector('span').textContent = text;
}

function setSteps(current) {
  const order = ['invite', 'verify', 'live'];
  const idx = order.indexOf(current);
  for (const el of $('host-steps').querySelectorAll('.step')) {
    const i = order.indexOf(el.dataset.step);
    el.className = `step${i < idx ? ' done' : i === idx ? ' current' : ''}`;
  }
}

function renderDevices(state) {
  const kv = $('this-device');
  kv.textContent = '';
  const rows = [['Name', state.identity.label], ['Fingerprint', state.identity.fingerprint],
    ['System', state.platform === 'win32' ? 'Windows' : state.platform === 'linux' ? 'Linux' : state.platform],
    ['Version', state.version || '—']];
  for (const [k, v] of rows) {
    const a = document.createElement('div'); a.className = 'k'; a.textContent = k;
    const b = document.createElement('div'); b.className = 'v'; b.textContent = v;
    kv.append(a, b);
  }
}

function render(state, statsOnly = false) {
  const before = sessionPage();
  lastState = state;
  $('device').textContent = `${state.identity.label} · ${state.identity.fingerprint}`;
  if (state.version) $('version').textContent = `v${state.version}`;
  renderInput(state);
  if (!statsOnly) { renderDevices(state); renderFriends(state); renderUpdate(state.update); }

  const sp = sessionPage(state);
  $('nav-session').hidden = !sp;
  if (sp && sp !== before) go(sp);                                   // session started
  if (!sp && before && (page === 'hosting' || page === 'viewing')) { // session ended
    rate.host = rate.viewer = null;
    go('home');
  }

  switch (state.mode) {
    case 'hosting-waiting':
    case 'hosting-consent':
    case 'hosting-live': {
      $('code-display').textContent = state.code || 'Preparing invitation…';
      const s = $('host-status');
      const remoteLive = state.mode === 'hosting-live' && state.remote?.live;
      $('remote-live').hidden = !remoteLive;
      $('host-steps').hidden = Boolean(remoteLive);
      $('host-stop').textContent = remoteLive ? 'End remote session' : 'Stop sharing';
      if (remoteLive) {
        const r = state.remote.live;
        const t = state.transport || state.stats?.transport;
        $('remote-live-text').textContent = `Someone connected with this PC's access code (device ${r.fingerprint}). ` +
          'They can see and control this PC. End the session if you did not expect it, and make a new code.';
        $('remote-live-since').textContent = `since ${new Date(r.since).toLocaleTimeString()}`;
        s.textContent = t?.relayed ? 'Remote access — streaming through a relay' : 'Remote access — streaming directly peer-to-peer';
        s.className = 'status-banner live';
        setPill('Remote access live', 'live');
        $('invite-card').hidden = true;
        $('page-title').textContent = 'Remote access';
        renderMetrics('host', state);
      } else if (state.mode === 'hosting-live') {
        const t = state.transport || state.stats?.transport;
        const who = state.friends?.session ? `Live with ${state.friends.session.name}` : 'Live';
        s.textContent = `${who} — streaming ${t?.relayed ? 'through your relay' : 'directly peer-to-peer'}`;
        $('host-steps').hidden = state.friends?.arranged === true;
        s.className = 'status-banner live';
        setSteps('live');
        setPill('Sharing live', 'live');
        $('invite-card').hidden = true;
        renderMetrics('host', state);
      } else {
        const arranged = state.friends?.arranged;
        s.textContent = state.mode === 'hosting-consent' ? 'Someone is asking to connect — compare the words.'
          : arranged ? `Waiting for ${state.friends.session?.name ?? 'your friend'} to connect…` : 'Waiting for someone to connect…';
        $('host-steps').hidden = arranged === true;
        s.className = 'status-banner';
        setSteps(state.mode === 'hosting-consent' ? 'verify' : 'invite');
        setPill(state.mode === 'hosting-consent' ? 'Approval needed' : 'Waiting for viewer', 'wait');
        $('invite-card').hidden = arranged === true;
        $('host-metrics').hidden = true;
      }
      break;
    }
    case 'connecting':
    case 'reconnecting':
    case 'viewing': {
      // Access codes: holding the code is the permission, nobody compares words.
      if (state.sas && !state.viewerAccess && !state.friends?.arranged) { $('viewer-sas').hidden = false; renderSasWords($('viewer-sas-words'), state.sas); }
      else $('viewer-sas').hidden = true;
      const s = $('viewer-status');
      if (state.mode === 'reconnecting') {
        const r = state.reconnect;
        s.textContent = `Connection lost${r?.reason ? ` (${r.reason})` : ''} — reconnecting automatically${r?.attempt > 1 ? ` (attempt ${r.attempt})` : ''}…`;
        s.className = 'status-banner warn';
        setPill('Reconnecting…', 'wait');
        $('viewer-metrics').hidden = true;
      } else if (state.mode === 'viewing') {
        const t = state.stats?.transport?.connected ? state.stats.transport : state.transport;
        s.textContent = `${state.viewerAccess ? 'Connected to your PC' : state.friends?.session ? `Connected to ${state.friends.session.name}` : 'Connected'} ${t?.relayed ? 'through a relay' : 'directly peer-to-peer'}`;
        s.className = 'status-banner live';
        setPill('Connected', 'live');
        renderMetrics('viewer', state);
      } else if (state.viewerAccess || state.friends?.arranged) {
        s.textContent = `Finding ${state.viewerAccess ? 'your PC' : state.friends.session?.name ?? 'your friend'} and securing the connection…`;
        s.className = 'status-banner';
        setPill('Connecting…', 'wait');
        $('viewer-metrics').hidden = true;
      } else {
        s.textContent = state.sas ? 'Read the four words below to the host — they approve you when the words match.'
          : 'Finding the host and securing the connection…';
        s.className = 'status-banner';
        setPill(state.sas ? 'Waiting for approval' : 'Connecting…', 'wait');
        $('viewer-metrics').hidden = true;
      }
      break;
    }
    default:
      setPill('Ready');
  }

  $('reconnect-last').hidden = !state.lastInvitation || state.mode !== 'idle';
  const lastIsAccess = looksLikeAccessCode(state.lastInvitation || '');
  $('btn-reconnect-last').textContent = lastIsAccess ? 'Connect to your PC' : 'Reconnect to the last host';
  $('reconnect-last-hint').textContent = lastIsAccess ? 'Uses the access code you saved on this device.'
    : 'Uses the invitation that worked last time. The host keeps the same one unless they make a new code.';
  renderRemote(state);

  if (state.pendingConsent) showConsent(state.pendingConsent);
  else $('consent-overlay').hidden = true;
}

function showConsent(req) {
  $('consent-fp').textContent = req.fingerprint;
  $('consent-trusted').textContent = req.trusted ? `Yes — ${req.label}` : 'No — first time';
  routeBadge($('consent-transport'), req.transport || {});
  renderSasWords($('consent-sas'), req.sas);
  $('consent-overlay').hidden = false;
}

async function refresh() {
  try { render(await api('state')); } catch { /* server restarting */ }
}

/* ------------------------------ actions ------------------------------ */

function sessionOptions() {
  const s = settings || {};
  return {
    fps: s.fps, bitrate: s.bitrate, encoder: s.encoder || undefined, source: s.source || undefined,
    resolution: s.resolution, monitor: s.monitor, adaptiveBitrate: s.adaptiveBitrate !== false,
    lowLatency: s.lowLatency !== false, audio: s.audio === true,
  };
}

$('btn-host').onclick = async () => {
  try {
    await api('host', {
      ...sessionOptions(),
      allowInput: $('host-allow-kbm').checked,
      allowGamepad: $('host-allow-pad').checked,
    });
    refresh();
  } catch (e) { toast(e.message, true); }
};

$('btn-connect-mode').onclick = () => { go('connect'); $('code-input').focus(); };
for (const b of document.querySelectorAll('[data-back]')) b.onclick = () => go('home');
for (const b of document.querySelectorAll('[data-stop]')) {
  b.onclick = async () => { await api('stop', {}).catch(() => {}); refresh(); };
}

async function connectTo(code) {
  try {
    await api('connect', {
      code, ...sessionOptions(), overlay: settings?.overlay === true,
      sendKbm: $('view-send-kbm').checked,
      sendPad: $('view-send-pad').checked,
    });
    refresh();
  } catch (err) { toast(err.message, true); }
}
$('btn-reconnect-last').onclick = () => { if (lastState?.lastInvitation) connectTo(lastState.lastInvitation); };

$('new-code').onclick = async () => {
  if (!confirm('Make a new invitation code?\n\nThe current code stops working. Only do this if it reached someone it should not have — your friend will need the new code.')) return;
  try {
    await api('new-code', {});
    $('copy-status').textContent = 'New code created — send it to your friend';
    refresh();
  } catch (e) { toast(e.message, true); }
};

/** "PA-" + 32 code characters, however it was typed. */
function looksLikeAccessCode(text) {
  const raw = String(text).split(/[@#]/)[0].toUpperCase().replace(/[^0-9A-Z]/g, '');
  return raw.length === 34 && raw.startsWith('PA');
}
$('code-input').addEventListener('input', () => {
  $('remember-row').hidden = !looksLikeAccessCode($('code-input').value);
});

$('connect-form').onsubmit = async (e) => {
  e.preventDefault();
  const code = $('code-input').value.trim();
  if (!code) { $('code-input').focus(); return; }
  try {
    await api('connect', {
      code, ...sessionOptions(), overlay: settings?.overlay === true,
      sendKbm: $('view-send-kbm').checked,
      sendPad: $('view-send-pad').checked,
      remember: looksLikeAccessCode(code) && $('code-remember').checked,
    });
    $('code-input').value = '';
    $('remember-row').hidden = true;
    $('code-remember').checked = false;
    refresh();
  } catch (err) { toast(err.message, true); }
};

/* ------------------------------ updates ------------------------------ */

let updateLater = null;      // version the user said "Later" to (until the app restarts)
function renderUpdate(u) {
  if (!u) return;
  const working = u.status === 'downloading' || u.status === 'installing';
  const failed = u.status === 'error' && u.version;
  $('update-card').hidden = !(working || ((u.status === 'available' || failed) && updateLater !== u.version));
  $('update-title').textContent = u.status === 'downloading' ? `Downloading ${u.version}… ${u.progress}%`
    : u.status === 'installing' ? `Installing ${u.version}… the app restarts by itself`
      : failed ? `Could not update to ${u.version}` : `Penguin Stream ${u.version} is available`;
  $('update-notes').textContent = failed ? u.error : u.reason ?? u.notes;
  $('update-progress').hidden = u.status !== 'downloading';
  $('update-progress').value = u.progress;
  $('update-install').hidden = working || !u.canInstall;
  $('update-install').textContent = failed ? 'Try again' : 'Update now';
  $('update-page').href = u.url;
  $('update-page').textContent = u.canInstall ? "What's new" : 'Open download page';
  $('update-later').hidden = working;
  $('update-check').disabled = working || u.status === 'checking';
  $('update-status').textContent = u.status === 'checking' ? 'Checking…' : u.version ? `${u.version} is available`
    : u.status === 'error' ? `Check failed: ${u.error}` : u.status === 'current' ? `${u.current} is the latest version` : `Version ${u.current}`;
}
$('update-check').onclick = async () => {
  updateLater = null;
  try { renderUpdate(await api('update', { action: 'check' })); } catch (e) { toast(e.message, true); }
};
$('update-install').onclick = async () => {
  if (lastState && lastState.mode !== 'idle') { toast('Finish the current session first, then update.', true); return; }
  try { renderUpdate(await api('update', { action: 'install' })); } catch (e) { toast(e.message, true); }
};
$('update-later').onclick = () => { updateLater = lastState?.update?.version ?? null; $('update-card').hidden = true; };

/* ------------------------------ friends ------------------------------ */

const friendAction = (action, extra = {}) => api('friends', { action, ...extra });
const attempt = async (fn) => { try { await fn(); } catch (e) { toast(e.message, true); } refresh(); };

/** Asks the app to keep "online" fresh only while a list of friends is on screen. */
let watched = null;
function watchFriends() {
  const on = (page === 'friends' || page === 'home') && document.visibilityState === 'visible'
    && Boolean(lastState?.friends?.list.some((f) => f.status === 'friend'));
  if (on === watched) return;
  watched = on;
  friendAction('watch', { on }).catch(() => { watched = null; });
}
document.addEventListener('visibilitychange', watchFriends);

function ago(iso) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(min)) return 'never';
  if (min < 2) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const button = (text, cls, onclick, title = '') => {
  const b = el('button', `btn ${cls}`, text);
  b.type = 'button';
  b.title = title;
  b.onclick = onclick;
  return b;
};

function friendRow(f, idle, { compact = false } = {}) {
  const li = el('li', `friend ${f.presence ?? ''}`);
  const dot = el('i', 'dot');
  const text = el('div', 'friend-text');
  const why = f.tooOld ? 'Needs Penguin Stream 1.6 or newer on their side'
    : !f.addedYou ? 'Has not added you back yet' : null;
  const seen = f.presence === 'online' ? 'Online' : f.presence === 'busy' ? 'In a session' : `Last seen ${ago(f.lastSeen)}`;
  text.append(el('b', '', f.name), el('small', '', why ?? [seen, f.nickname && f.deviceName !== f.nickname ? f.deviceName : null].filter(Boolean).join(' · ')));
  const actions = el('div', 'friend-actions');
  const can = idle && !why;
  const connect = button('Ask to connect', f.presence === 'online' ? 'primary' : '',
    () => attempt(() => friendAction('connect', { id: f.id })), why ?? 'See and control their screen, once they accept');
  const show = button('Show my screen', '', () => attempt(() => friendAction('show', { id: f.id })), why ?? 'They see your screen, once they accept');
  connect.disabled = show.disabled = !can;
  actions.append(connect, show);
  if (!compact) actions.append(button('Edit', 'ghost', () => openEdit(f)));
  li.append(dot, text, actions);
  return li;
}

const PRESENCE_ORDER = { online: 0, busy: 1, offline: 2 };
let friendsKey = '';
let promptFor = null;
function renderFriends(state) {
  const f = state.friends || { list: [] };
  const idle = state.mode === 'idle' && !f.outgoing;

  // Someone new: offer to save them. Keep what the user is typing.
  const p = f.savePrompt;
  $('save-prompt').hidden = !p;
  if (p && promptFor !== p.id) {
    promptFor = p.id;
    const added = f.list.find((x) => x.id === p.id)?.addedYou;
    $('save-prompt-title').textContent = added ? `${p.name} added you as a friend` : `Save ${p.name} as a friend?`;
    $('save-prompt-sub').textContent = added ? 'Add them back and you can reach each other any time.' : 'Next time you connect with one click, no invitation needed.';
    $('save-prompt-yes').textContent = added ? 'Add back' : 'Save';
    $('save-prompt-name').value = '';
    $('save-prompt-name').placeholder = `Nickname (${p.name})`;
  }
  if (!p) promptFor = null;

  const out = f.outgoing;
  $('calling').hidden = !out;
  if (out) {
    $('calling-title').textContent = out.ringing ? `Waiting for ${out.name} to accept…` : `Calling ${out.name}…`;
    $('calling-sub').textContent = out.want === 'view' ? 'You asked to see their screen' : 'You offered to show your screen';
  }

  const inc = f.incoming;
  if (inc && $('request-overlay').dataset.id !== inc.requestId) {
    $('request-overlay').dataset.id = inc.requestId;
    const view = inc.want === 'view';
    $('request-title').textContent = view ? `${inc.name} wants to connect to your screen` : `${inc.name} wants to show you their screen`;
    $('request-text').textContent = view ? 'They will see everything on the shared monitor.' : 'Their screen opens in a new window.';
    $('request-allow').hidden = !view;
    $('request-kbm').checked = settings?.allowInput !== false;
    $('request-pad').checked = settings?.allowGamepad !== false;
    document.title = `${inc.name} is asking — Penguin Stream`;
  }
  $('request-overlay').hidden = !inc;
  if (!inc) { delete $('request-overlay').dataset.id; document.title = 'Penguin Stream'; }

  // The lists are rebuilt only when something in them changed.
  const key = JSON.stringify([f.list, f.enabled, f.connected, idle, Math.floor(Date.now() / 60000)]);
  if (key === friendsKey) return;
  friendsKey = key;
  const mine = f.list.filter((x) => x.status === 'friend')
    .sort((x, y) => PRESENCE_ORDER[x.presence] - PRESENCE_ORDER[y.presence] || x.name.localeCompare(y.name));
  const recent = f.list.filter((x) => x.status === 'recent').sort((x, y) => Date.parse(y.lastSeen) - Date.parse(x.lastSeen));
  const blocked = f.list.filter((x) => x.status === 'blocked');
  const online = mine.filter((x) => x.presence === 'online').length;

  $('friends-count').hidden = !online;
  $('friends-count').textContent = String(online);
  $('friends-status').textContent = !mine.length ? '' : !f.enabled ? 'You appear offline' : !f.connected ? 'Connecting…' : `${online} online`;
  $('friends-empty').hidden = mine.length > 0;
  $('friend-list').replaceChildren(...mine.map((x) => friendRow(x, idle && f.enabled)));
  $('home-friends').hidden = !mine.length;
  $('home-friend-list').replaceChildren(...mine.slice(0, 4).map((x) => friendRow(x, idle && f.enabled, { compact: true })));

  $('recent-card').hidden = !recent.length;
  $('recent-list').replaceChildren(...recent.map((x) => {
    const li = el('li', 'friend');
    const text = el('div', 'friend-text');
    text.append(el('b', '', x.name), el('small', '', `${x.addedYou ? 'Added you · ' : ''}Last connected ${ago(x.lastSession ?? x.lastSeen)}`));
    const actions = el('div', 'friend-actions');
    actions.append(button(x.addedYou ? 'Add back' : 'Save', x.addedYou ? 'primary' : '', () => openEdit(x)),
      button('Remove', 'ghost', () => attempt(() => friendAction('remove', { id: x.id }))));
    li.append(text, actions);
    return li;
  }));
  $('blocked-card').hidden = !blocked.length;
  $('blocked-list').replaceChildren(...blocked.map((x) => {
    const li = el('li', 'friend');
    const text = el('div', 'friend-text');
    text.append(el('b', '', x.name), el('small', '', x.id));
    li.append(text, button('Unblock', '', () => attempt(() => friendAction('remove', { id: x.id }))));
    return li;
  }));
  $('friends-login-row').hidden = state.remote?.startAtLogin === null || state.remote?.startAtLogin === undefined;
  $('friends-login').checked = state.remote?.startAtLogin === true;
  watchFriends();
}

$('home-friends-all').onclick = () => go('friends');
$('save-prompt').onsubmit = (e) => {
  e.preventDefault();
  const id = promptFor, nickname = $('save-prompt-name').value.trim();
  void attempt(async () => { await friendAction('save', { id, nickname }); toast('Saved. Find them under Friends.'); });
};
$('save-prompt-no').onclick = () => attempt(() => friendAction('dismiss', { id: promptFor }));
$('calling-cancel').onclick = () => attempt(() => friendAction('cancel'));

const answerRequest = (accept) => attempt(() => friendAction('answer', { requestId: $('request-overlay').dataset.id, accept,
  allowInput: $('request-kbm').checked, allowGamepad: $('request-pad').checked }));
$('request-accept').onclick = () => answerRequest(true);
$('request-decline').onclick = () => answerRequest(false);

let editing = null;
function openEdit(f) {
  editing = f;
  const friend = f.status === 'friend';
  $('edit-title').textContent = friend ? `Edit ${f.name}` : `Save ${f.name}`;
  $('edit-name').value = f.nickname || '';
  $('edit-name').placeholder = f.deviceName || 'Nickname';
  const others = (lastState?.friends?.list ?? []).filter((x) => x.status === 'recent');
  $('edit-device-row').hidden = !friend || !others.length;
  $('edit-device').replaceChildren(new Option('No, same device', ''), ...others.map((x) => new Option(`${x.name} · ${x.id}`, x.id)));
  $('edit-info').textContent = `Device ${f.id}${f.version ? ` · Penguin Stream ${f.version}` : ''}`;
  $('edit-remove').hidden = !friend;
  $('edit-overlay').hidden = false;
  $('edit-name').focus();
}
const closeEdit = () => { editing = null; $('edit-overlay').hidden = true; };
$('edit-cancel').onclick = closeEdit;
$('edit-form').onsubmit = (e) => {
  e.preventDefault();
  const f = editing, nickname = $('edit-name').value.trim(), moved = $('edit-device').value;
  closeEdit();
  void attempt(async () => {
    if (f.status !== 'friend') { await friendAction('save', { id: f.id, nickname }); return; }
    await friendAction('rename', { id: f.id, nickname });
    if (moved) await friendAction('replace', { id: f.id, with: moved });
  });
};
$('edit-remove').onclick = () => {
  const f = editing;
  if (!confirm(`Remove ${f.name} from your friends?`)) return;
  closeEdit();
  void attempt(() => friendAction('remove', { id: f.id }));
};
$('edit-block').onclick = () => {
  const f = editing;
  if (!confirm(`Block ${f.name}? They can no longer connect or ask to.`)) return;
  closeEdit();
  void attempt(() => friendAction('block', { id: f.id }));
};
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && editing) closeEdit(); });
$('friends-login').onchange = async () => {
  const box = $('friends-login');
  try { await remoteAction('start-at-login', { on: box.checked }); if (box.checked && !settings.keepRunning && !lastState?.remote?.enabled) { $('opt-keep-running').checked = true; await saveSettings({ keepRunning: true }); } }
  catch (e) { box.checked = !box.checked; toast(e.message, true); }
};

/* ------------------------------ remote access ------------------------------ */

let remoteCode = null;     // fetched only when needed; never part of the broadcast state
let remoteShown = false;
const MASKED = 'PA-••••-••••-••••-••••-••••-••••-••••-••••';

function renderRemote(state) {
  const r = state.remote || { enabled: false };
  $('remote-toggle').checked = r.enabled;
  $('remote-details').hidden = !r.enabled;
  if (!r.enabled) {
    $('remote-hint').textContent = 'Off — nobody can connect without you';
    remoteCode = null;
    remoteShown = false;
    return;
  }
  $('remote-hint').textContent = r.status === 'live' ? 'In use right now' : 'On';
  const st = $('remote-status');
  if (r.status === 'live') {
    st.textContent = `Someone is using this PC right now (device ${r.live?.fingerprint ?? '?'}).`;
    st.className = 'status-banner warn';
  } else if (r.status === 'paused') {
    st.textContent = 'Paused while this PC is in another session — it listens again as soon as that ends.';
    st.className = 'status-banner';
  } else if (r.status === 'ready') {
    st.textContent = r.relays === null ? 'Ready — waiting for your access code'
      : `Ready — reachable from anywhere (${r.relays} relay${r.relays === 1 ? '' : 's'} listening)`;
    st.className = 'status-banner live';
  } else {
    st.textContent = `Connecting to the internet relays…${r.lastError ? ` (last problem: ${r.lastError})` : ''}`;
    st.className = 'status-banner';
  }
  $('remote-code').textContent = remoteShown && remoteCode ? remoteCode : MASKED;
  $('remote-show').textContent = remoteShown ? 'Hide' : 'Show';
  $('remote-setup').hidden = !r.needsSetup;
  $('remote-login-row').hidden = r.startAtLogin === null;
  $('remote-login').checked = r.startAtLogin === true;
  $('remote-awake').checked = r.keepAwake !== false;
}

const remoteAction = (action, extra = {}) => api('remote-access', { action, ...extra });
async function getRemoteCode() {
  if (!remoteCode) remoteCode = (await api('remote-access')).code;
  return remoteCode;
}

$('remote-toggle').onchange = async () => {
  const el = $('remote-toggle');
  if (el.checked) {
    if (!confirm('Turn on remote access?\n\nAnyone who has this PC\'s access code can see and control it — without anyone here clicking Allow. ' +
      'Keep the code private, like a password, and use it on your own devices only.\n\nYou can turn it off or make a new code at any time.')) {
      el.checked = false;
      return;
    }
    try { remoteCode = (await remoteAction('enable')).code; toast('Remote access is on. Copy the access code to your other device.'); }
    catch (e) { el.checked = false; toast(e.message, true); }
  } else {
    if (lastState?.remote?.live && !confirm('Someone is connected right now. Turn off remote access and end their session?')) {
      el.checked = true;
      return;
    }
    try { await remoteAction('disable'); remoteCode = null; remoteShown = false; toast('Remote access is off'); }
    catch (e) { el.checked = true; toast(e.message, true); }
  }
  refresh();
};
$('remote-show').onclick = async () => {
  remoteShown = !remoteShown;
  if (remoteShown) { try { await getRemoteCode(); } catch (e) { remoteShown = false; toast(e.message, true); } }
  if (lastState) renderRemote(lastState);
};
$('remote-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(await getRemoteCode());
    $('remote-copy-status').textContent = '✓ Copied — paste it into Penguin Stream on your other device';
  } catch (e) {
    $('remote-copy-status').textContent = `Could not copy: ${e.message}. Click Show and copy it by hand.`;
  }
  setTimeout(() => { $('remote-copy-status').textContent = ''; }, 5000);
};
$('remote-new').onclick = async () => {
  if (!confirm('Make a new access code?\n\nThe current code stops working immediately, and a session using it ends. ' +
    'Your other devices will need the new code.')) return;
  try {
    remoteCode = (await remoteAction('new-code')).code;
    $('remote-copy-status').textContent = 'New code created — the old one no longer works';
    refresh();
  } catch (e) { toast(e.message, true); }
};
$('remote-prepare').onclick = async () => {
  const btn = $('remote-prepare');
  btn.disabled = true;
  $('remote-prepare-status').textContent = 'Look for the permission prompt on this screen…';
  try {
    await remoteAction('prepare');
    $('remote-prepare-status').textContent = '✓ Saved — remote sessions now start without a prompt';
  } catch (e) {
    $('remote-prepare-status').textContent = `✗ ${e.message}`;
  } finally {
    btn.disabled = false;
    refresh();
  }
};
$('remote-login').onchange = async () => {
  const el = $('remote-login');
  try { await remoteAction('start-at-login', { on: el.checked }); }
  catch (e) { el.checked = !el.checked; toast(e.message, true); }
};
$('remote-end').onclick = async () => {
  try { await remoteAction('end-session'); } catch (e) { toast(e.message, true); }
  refresh();
};
$('remote-off-live').onclick = async () => {
  if (!confirm('Turn off remote access? The current session ends and the access code stops working until you turn it on again.')) return;
  try { await remoteAction('disable'); remoteCode = null; remoteShown = false; } catch (e) { toast(e.message, true); }
  refresh();
};

const livePermissions = async () => {
  try { await api('permissions', { kbm: $('live-allow-kbm').checked, pad: $('live-allow-pad').checked }); }
  catch (e) { toast(e.message, true); refresh(); }
};
$('live-allow-kbm').onchange = livePermissions;
$('live-allow-pad').onchange = livePermissions;

const liveViewerInput = async (key, el) => {
  try { await api('viewer-input', { [key]: el.checked }); }
  catch (e) { toast(e.message, true); refresh(); }
};
$('live-send-kbm').onchange = () => liveViewerInput('kbm', $('live-send-kbm'));
$('live-send-pad').onchange = () => liveViewerInput('pad', $('live-send-pad'));
$('live-capture').onchange = () => liveViewerInput('capture', $('live-capture'));
$('live-overlay').onchange = () => liveViewerInput('overlay', $('live-overlay'));

/* ------------------------------ troubleshooting log ------------------------------ */

async function loadLogFile() {
  try {
    const r = await api('logs');
    $('log-path').textContent = r.path;
    const el = $('logfile');
    el.textContent = r.text || '(empty)';
    el.scrollTop = el.scrollHeight;
  } catch (e) { $('logfile').textContent = `Could not read the log: ${e.message}`; }
}
$('log-refresh').onclick = loadLogFile;
$('log-open').onclick = async () => {
  try { const r = await api('logs/open', {}); $('diag-status').textContent = `Opened ${r.dir}`; }
  catch (e) { toast(e.message, true); }
};
$('diag-save').onclick = async () => {
  const btn = $('diag-save');
  btn.disabled = true;
  $('diag-status').textContent = 'Collecting…';
  try {
    const r = await api('diagnostics', {});
    $('diag-status').textContent = `✓ Saved ${r.path}`;
    loadLogFile();
  } catch (e) { $('diag-status').textContent = `✗ ${e.message}`; }
  finally { btn.disabled = false; }
};

$('copy-invitation').onclick = async () => {
  const invitation = lastState?.code;
  if (!invitation) return;
  try {
    await navigator.clipboard.writeText(invitation);
    $('copy-status').textContent = '✓ Copied — send it privately';
  } catch {
    $('copy-status').textContent = 'Select the invitation and copy it manually';
  }
  setTimeout(() => { $('copy-status').textContent = ''; }, 4000);
};

// 1.4.0 hid the prompt first and swallowed every error, so clicking Allow
// after the request had expired looked like it worked while nothing happened.
async function answerConsent(approve) {
  const buttons = [$('consent-allow'), $('consent-deny')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await api('consent', { approve });
    $('consent-overlay').hidden = true;
  } catch (e) {
    $('consent-overlay').hidden = true;
    toast(/nothing awaiting/.test(e.message)
      ? 'That request expired or was cancelled. Ask them to connect again - your invitation still works.'
      : `Could not ${approve ? 'allow' : 'refuse'} the connection: ${e.message}`, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}
$('consent-allow').onclick = () => answerConsent(true);
$('consent-deny').onclick = () => answerConsent(false);

/* ------------------------------ live updates ------------------------------ */

function connectWs() {
  const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`);
  ws.onmessage = (ev) => {
    const { type, data } = JSON.parse(ev.data);
    if (type === 'state') render(data);
    else if (type === 'consent') showConsent(data);
    else if (type === 'notice') toast(data, true);
    else if (type === 'update') { if (lastState) lastState.update = data; renderUpdate(data); }
    else if (type === 'stats' && lastState) { lastState.stats = data; render(lastState, true); }
    else if (type === 'log') {
      const el = $('log');
      el.textContent += `${new Date().toTimeString().slice(0, 8)}  ${data}\n`;
      if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-40000);
      el.scrollTop = el.scrollHeight;
      if (/^(error|host failed|connect failed)/.test(data)) toast(data.replace(/^[a-z ]+: /, ''), true);
    }
  };
  ws.onclose = () => setTimeout(connectWs, 1500);
}

(async () => {
  try { settings = await api('settings'); applySettingsToForm(settings); } catch (e) { toast(e.message, true); }
  go('home');
  connectWs();
  await refresh();
  await loadMonitors();
  runNetcheck();
})();
