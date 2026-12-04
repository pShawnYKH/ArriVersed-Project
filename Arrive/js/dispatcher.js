import { watch, write, push, login, logout, onAuth, seedIfEmpty } from './db.js';
import { TOMTOM_KEY } from './firebase-config.js';
import { AIVisionCounter } from './aiVision.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = o => Object.entries(o || {}).map(([id, v]) => ({ id, ...v }));
const num = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true });
const safeId = s => s.trim().replace(/[^A-Za-z0-9_-]+/g, '_');
const S = { routes: {}, vehicles: {}, bays: {}, logs: {} };
const STATUSES = ['QUEUED', 'BOARDING', 'FULL', 'DEPARTED'];
let authed = false, syncing = false, counter = null, stable = null;
const lastOcc = {};   // must be declared before the first render

/* ---------- auth ---------- */
$('login-form').addEventListener('submit', async e => {
  e.preventDefault(); $('login-error').textContent = '';
  try { await login($('login-email').value.trim(), $('login-password').value); }
  catch (err) { $('login-error').textContent = err.message || 'Login failed.'; }
});
$('logout-btn').onclick = () => logout();
onAuth(async u => {
  authed = !!u;
  $('auth-section').classList.toggle('hidden', authed);
  $('dashboard-section').classList.toggle('hidden', !authed);
  $('logout-btn').classList.toggle('hidden', !authed);
  $('operator-email').classList.toggle('hidden', !authed);
  $('operator-email').textContent = u ? u.email : '';
  if (authed) { await seedIfEmpty(); syncTelemetry(); } else stopCam();
});

/* ---------- data ---------- */
[['routes', 'routes'], ['vehicles', 'vehicles'], ['bays', 'bays'], ['trip_logs', 'logs']].forEach(([p, k]) =>
  watch(p, v => { S[k] = v || {}; k === 'bays' ? renderBays() : render(); }));

function render() { renderBays(); renderVehicles(); renderRoutes(); renderLogs(); }

/* ---------- bays: seat override + status control ---------- */
const update = (id, patch) => write('bays/' + id, { ...S.bays[id], ...patch });

/* Returns '' when the move is allowed, otherwise the reason it is blocked. */
function why(b, to) {
  const v = S.vehicles[b.vehicleId], r = S.routes[b.routeId], from = b.status || 'QUEUED', occ = b.occupied || 0;
  if (from === to) return 'Already ' + to;
  if (from === 'DEPARTED') return to === 'QUEUED' ? '' : 'Departed bays can only be reset to QUEUED';
  if (to === 'QUEUED') return '';
  if (!v || !r) return 'Assign a route and a vehicle first';
  if (to === 'BOARDING') return occ >= +v.capacity ? 'Bay is full. Remove passengers first' : '';
  if (to === 'FULL') return from === 'BOARDING' ? '' : 'Start boarding first';
  if (to === 'DEPARTED') return from === 'QUEUED' ? 'Start boarding first' : '';
  return '';
}

/* Seat counter write. src: 'AI' | 'MANUAL' | 'SYSTEM'. Count is clamped to 0..capacity.
   BOARDING <-> FULL switches automatically. In 'People in view' mode a MANUAL edit locks the bay so the AI stops overwriting it
   (Resume AI unlocks). In 'Entry / Exit' mode counts are relative, so a manual edit is just a new baseline. */
function setOcc(id, n, src = 'SYSTEM') {
  const b = S.bays[id], v = b && S.vehicles[b.vehicleId];
  if (!v) return false;
  const cap = +v.capacity, o = Math.max(0, Math.min(Math.round(n), cap));
  let st = b.status || 'QUEUED';
  if (st !== 'DEPARTED') {            // after departure the status stays DEPARTED, only the count changes
    if (b.forcedFull || o >= cap) st = 'FULL';
    else if (o > 0 || st !== 'QUEUED') st = 'BOARDING';
  }
  update(id, { occupied: o, status: st, source: src === 'SYSTEM' ? (b.source || null) : src, updatedAt: Date.now(), manualLock: src === 'MANUAL' ? ($('ai-mode').value === 'count' ? true : null) : (b.manualLock || null) });
  if (st === 'DEPARTED' && b.logId) write('trip_logs/' + b.logId + '/passengers', o); // keep the departed trip log accurate
  return true;
}

/* Commuters waiting in line for this bay (not yet on the bus). Edited by the operator only. */
function setWaiting(id, n) {
  if (!S.bays[id] || !Number.isFinite(n)) return;
  return update(id, { waiting: Math.max(0, Math.min(Math.round(n), 999)), waitingUpdatedAt: Date.now() });
}

async function moveStatus(id, to) {
  const b = S.bays[id], e = why(b, to); if (e) return alert(e);
  const v = S.vehicles[b.vehicleId], r = S.routes[b.routeId], occ = b.occupied || 0;
  if (to === 'QUEUED') {
    if (occ && !confirm('Reset this bay and clear ' + occ + ' passenger(s)?')) return;
    return update(id, { status: 'QUEUED', occupied: 0, departedAt: null, forcedFull: null, manualLock: null, source: null, logId: null });
  }
  if (to === 'BOARDING') return update(id, { status: 'BOARDING', forcedFull: null });
  if (to === 'FULL') return update(id, { status: 'FULL', forcedFull: occ < +v.capacity ? true : null });
  if (to === 'DEPARTED') {
    if (!occ && !confirm('No passengers recorded. Depart anyway?')) return;
    const logId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await update(id, { status: 'DEPARTED', departedAt: Date.now(), logId });
    await write('trip_logs/' + logId, { time: Date.now(), bay: b.name, route: r.name, bus: v.unit + ' (' + v.plate + ')', passengers: occ, eta: r.etaMins ?? '', weather: r.weather || '' });
  }
}

function renderBays() {
  const grid = $('dispatcher-bays-grid'), act = document.activeElement, keep = {};
  grid.querySelectorAll('[data-id]').forEach(c => { keep[c.dataset.id] = { n: c.querySelector('.set-n')?.value, q: c.querySelector('.set-q')?.value }; });
  const focused = act && grid.contains(act) && act.matches('.set-n,.set-q') ? { id: act.closest('[data-id]').dataset.id, cls: act.className } : null;
  const bays = arr(S.bays).sort(num), sel = $('ai-bay-select'), cur = sel.value;
  sel.innerHTML = bays.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  if (cur && S.bays[cur]) sel.value = cur;
  const ro = '<option value="">None</option>' + arr(S.routes).map(r => `<option value="${esc(r.id)}"@@>${esc(r.name)}</option>`).join('');
  const vo = '<option value="">None</option>' + arr(S.vehicles).map(v => `<option value="${esc(v.id)}"@@>${esc(v.unit)} (${esc(v.plate)})</option>`).join('');
  const pick = (html, val) => html.replace(new RegExp(`value="${val}"@@`), `value="${val}" selected`).replace(/@@/g, '');
  $('dispatcher-bays-grid').innerHTML = bays.map(b => {
    const v = S.vehicles[b.vehicleId], cap = v ? +v.capacity : 0, occ = b.occupied || 0, st = b.status || 'QUEUED', dep = st === 'DEPARTED';
    const d = dep ? 'disabled' : '', ov = !v ? 'disabled' : '';
    return `<div class="card" data-id="${esc(b.id)}">
      <div class="row between"><h3>${esc(b.name)}</h3><span class="pill status-${esc(st)}">${esc(st)}</span></div>
      <div class="hint-text">Count source: ${esc(b.source || 'none yet')}${b.manualLock ? ' · MANUAL LOCK (AI paused)' : ''}${b.forcedFull ? ' · marked full by dispatcher' : ''}</div>
      <label>Route</label><select data-f="routeId" ${d}>${pick(ro, esc(b.routeId || ''))}</select>
      <label>Vehicle</label><select data-f="vehicleId" ${d}>${pick(vo, esc(b.vehicleId || ''))}</select>
      <div class="seat-bar"><i style="width:${cap ? Math.round(occ / cap * 100) : 0}%"></i></div>
      <div class="control-row"><button class="btn btn-sm" data-a="m" ${ov}>−1</button><b>${occ} / ${cap || '--'}</b><button class="btn btn-sm" data-a="p" ${ov}>+1</button>
        <input type="number" class="set-n" min="0" max="${cap || 0}" placeholder="exact" style="width:84px" ${ov} aria-label="Exact seats filled" />
        <button class="btn btn-sm" data-a="set" ${ov}>Set</button>
        ${b.manualLock ? '<button class="btn btn-sm btn-success" data-a="ai">Resume AI</button>' : ''}</div>
      <div class="control-row"><span class="hint-text">Waiting in queue</span><button class="btn btn-sm" data-a="qm">−1</button><b>${b.waiting || 0}</b><button class="btn btn-sm" data-a="qp">+1</button>
        <input type="number" class="set-q" min="0" max="999" placeholder="exact" style="width:84px" aria-label="Exact commuters waiting in queue" />
        <button class="btn btn-sm" data-a="qset">Set</button></div>
      <div class="control-row">${STATUSES.map(x => { const w = why(b, x); return `<button class="btn btn-sm ${x === st ? 'btn-primary' : ''}" data-s="${x}" ${x === st || w ? 'disabled' : ''} title="${esc(w)}">${x}</button>`; }).join('')}
        <button class="btn btn-sm btn-danger" data-a="delbay">Delete</button></div>
    </div>`;
  }).join('') || '<div class="card">No bays yet. Press + Add Bay.</div>';
  grid.querySelectorAll('[data-id]').forEach(c => {
    const id = c.dataset.id, k = keep[id], occ = S.bays[id].occupied || 0;
    if (k) { if (k.n) c.querySelector('.set-n').value = k.n; if (k.q) c.querySelector('.set-q').value = k.q; }
    if (id === sel.value && counter && counter.running) c.classList.add('ai-live');
    if (lastOcc[id] !== undefined && lastOcc[id] !== occ) c.classList.add('flash');   // visible change when the camera counts
    lastOcc[id] = occ;
  });
  if (focused) { const el = grid.querySelector(`[data-id="${focused.id}"] .${focused.cls.split(' ')[0]}`); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {} } }
  updateAiTarget();
}
$('dispatcher-bays-grid').addEventListener('click', e => {
  const a = e.target.dataset.a, s = e.target.dataset.s, card = e.target.closest('[data-id]'); if (!card || (!a && !s)) return;
  const id = card.dataset.id, b = S.bays[id], occ = b.occupied || 0;
  if (s) return moveStatus(id, s);
  if (a === 'p') setOcc(id, occ + 1, 'MANUAL');
  if (a === 'm') setOcc(id, occ - 1, 'MANUAL');
  if (a === 'set') { const n = card.querySelector('.set-n').value; if (n === '') return; setOcc(id, +n, 'MANUAL'); }
  if (a === 'qp') setWaiting(id, (b.waiting || 0) + 1);
  if (a === 'qm') setWaiting(id, (b.waiting || 0) - 1);
  if (a === 'qset') { const n = card.querySelector('.set-q').value; if (n !== '') setWaiting(id, +n); }
  if (a === 'ai') update(id, { manualLock: null }).then(applyStable);
  if (a === 'delbay' && confirm('Delete ' + b.name + '?')) write('bays/' + id, null);
});
$('dispatcher-bays-grid').addEventListener('change', e => {
  const f = e.target.dataset.f, card = e.target.closest('[data-id]'); if (!f || !card) return;
  const id = card.dataset.id; update(id, { [f]: e.target.value || null });
  if (f === 'vehicleId') setTimeout(() => { const v = S.vehicles[e.target.value]; if (v) setOcc(id, S.bays[id].occupied || 0); else update(id, { occupied: 0 }); }, 0);
});
$('add-bay-btn').onclick = () => {
  const n = Math.max(0, ...Object.keys(S.bays).map(k => parseInt(k.replace(/\D/g, ''), 10) || 0)) + 1;
  write('bays/bay_' + n, { name: 'Bay ' + n, occupied: 0, status: 'QUEUED' });
};

/* ---------- vehicles CRUD ---------- */
function renderVehicles() {
  $('vehicles-tbody').innerHTML = arr(S.vehicles).sort(num).map(v => `<tr><td>${esc(v.id)}</td><td>${esc(v.unit)}</td><td>${esc(v.plate)}</td><td>${esc(v.capacity)}</td>
    <td><button class="btn btn-sm" data-a="ev" data-id="${esc(v.id)}">Edit</button> <button class="btn btn-sm btn-danger" data-a="dv" data-id="${esc(v.id)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="5" class="hint-text">No vehicles yet. Add one above.</td></tr>';
}
$('vehicle-form').addEventListener('submit', async e => {
  e.preventDefault();
  const id = safeId($('veh-id').value), cap = Math.max(1, +$('veh-cap').value || 1);
  await write('vehicles/' + id, { unit: $('veh-unit').value.trim(), plate: $('veh-plate').value.trim(), capacity: cap });
  arr(S.bays).filter(b => b.vehicleId === id && b.status !== 'DEPARTED').forEach(b => setTimeout(() => setOcc(b.id, b.occupied || 0), 0));
  e.target.reset();
});
$('vehicles-tbody').addEventListener('click', async e => {
  const a = e.target.dataset.a, id = e.target.dataset.id; if (!a) return;
  const v = S.vehicles[id];
  if (a === 'ev') { $('veh-id').value = id; $('veh-unit').value = v.unit; $('veh-plate').value = v.plate; $('veh-cap').value = v.capacity; $('veh-unit').focus(); }
  if (a === 'dv' && confirm('Delete vehicle ' + id + '?')) {
    for (const b of arr(S.bays).filter(x => x.vehicleId === id)) await update(b.id, { vehicleId: null, ...(b.status === 'DEPARTED' ? {} : { occupied: 0, status: 'QUEUED' }) });
    await write('vehicles/' + id, null);
  }
});

/* ---------- routes CRUD ---------- */
function renderRoutes() {
  $('routes-tbody').innerHTML = arr(S.routes).sort(num).map(r => `<tr><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${r.etaMins != null ? r.etaMins + ' min' : '--'}</td><td>${r.temp != null ? r.temp + '°C ' : ''}${esc(r.weather || '--')}</td>
    <td><button class="btn btn-sm" data-a="er" data-id="${esc(r.id)}">Edit</button> <button class="btn btn-sm btn-danger" data-a="dr" data-id="${esc(r.id)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="5" class="hint-text">No routes yet.</td></tr>';
}
$('route-form').addEventListener('submit', async e => {
  e.preventDefault();
  const id = safeId($('route-id').value), f = k => +$(k).value;
  await write('routes/' + id, { ...(S.routes[id] || {}), name: $('route-name').value.trim(), olat: f('route-olat'), olng: f('route-olng'), dlat: f('route-dlat'), dlng: f('route-dlng') });
  syncTelemetry();
});
$('routes-tbody').addEventListener('click', async e => {
  const a = e.target.dataset.a, id = e.target.dataset.id; if (!a) return;
  const r = S.routes[id];
  if (a === 'er') { $('route-id').value = id; $('route-name').value = r.name; $('route-olat').value = r.olat; $('route-olng').value = r.olng; $('route-dlat').value = r.dlat; $('route-dlng').value = r.dlng; $('route-name').focus(); }
  if (a === 'dr' && confirm('Delete route ' + id + '?')) {
    for (const b of arr(S.bays).filter(x => x.routeId === id)) await update(b.id, { routeId: null });
    await write('routes/' + id, null);
  }
});

/* ---------- trip logs CRUD ---------- */
const toLocal = t => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
function renderLogs() {
  $('logs-tbody').innerHTML = arr(S.logs).sort((a, b) => b.time - a.time).map(l => `<tr><td>${new Date(l.time).toLocaleString()}</td><td>${esc(l.bay)}</td><td>${esc(l.route)}</td><td>${esc(l.bus)}</td><td>${esc(l.passengers)}</td><td>${esc(l.eta)}</td><td>${esc(l.weather)}</td>
    <td><button class="btn btn-sm" data-a="el" data-id="${esc(l.id)}">Edit</button> <button class="btn btn-sm btn-danger" data-a="dl" data-id="${esc(l.id)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="8" class="hint-text">No trip logs recorded yet.</td></tr>';
}
function resetLogForm() {
  $('log-form').reset(); $('log-id').value = ''; $('log-cancel').classList.add('hidden');
  $('log-form-title').textContent = 'Add Trip Log (manual entry)';
}
$('log-form').addEventListener('submit', async e => {
  e.preventDefault();
  const rec = {
    time: $('log-time').value ? new Date($('log-time').value).getTime() : Date.now(),
    bay: $('log-bay').value.trim(), route: $('log-route').value.trim(), bus: $('log-bus').value.trim(),
    passengers: Math.max(0, parseInt($('log-pax').value, 10) || 0),
    eta: $('log-eta').value === '' ? '' : +$('log-eta').value, weather: $('log-weather').value.trim()
  };
  const id = $('log-id').value;
  if (id) await write('trip_logs/' + id, rec); else await push('trip_logs', rec);
  resetLogForm();
});
$('log-cancel').onclick = resetLogForm;
$('logs-tbody').addEventListener('click', async e => {
  const a = e.target.dataset.a, id = e.target.dataset.id; if (!a) return;
  const l = S.logs[id];
  if (a === 'el' && l) {
    $('log-id').value = id; $('log-time').value = toLocal(l.time); $('log-bay').value = l.bay; $('log-route').value = l.route; $('log-bus').value = l.bus;
    $('log-pax').value = l.passengers; $('log-eta').value = l.eta; $('log-weather').value = l.weather;
    $('log-form-title').textContent = 'Edit Trip Log'; $('log-cancel').classList.remove('hidden'); $('log-bay').focus();
  }
  if (a === 'dl' && confirm('Delete this trip log record?')) await write('trip_logs/' + id, null);
});
$('export-csv-btn').onclick = () => {
  const rows = [['Departed At', 'Bay', 'Route', 'Bus', 'Passengers', 'ETA (mins)', 'Weather']].concat(arr(S.logs).sort((a, b) => a.time - b.time).map(l => [new Date(l.time).toISOString(), l.bay, l.route, l.bus, l.passengers, l.eta, l.weather]));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(c => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\n')], { type: 'text/csv' }));
  a.download = 'arriversed-trip-logs.csv'; a.click();
};

/* ---------- traffic and weather telemetry ---------- */
const hav = (a, b, c, d) => { const t = x => x * Math.PI / 180, h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const WX = c => c === 0 ? 'Clear' : c < 4 ? 'Partly cloudy' : c < 50 ? 'Foggy' : c < 70 ? 'Rain' : c < 90 ? 'Showers' : 'Thunderstorm';
async function syncTelemetry() {
  if (syncing || !authed) return; syncing = true;
  $('telemetry-status').textContent = 'Syncing traffic and weather...';
  for (const r of arr(S.routes)) {
    let eta = null, delay = 0, live = false, temp = null, weather = 'Unavailable';
    try {
      if (TOMTOM_KEY) {
        const s = (await (await fetch(`https://api.tomtom.com/routing/1/calculateRoute/${r.olat},${r.olng}:${r.dlat},${r.dlng}/json?traffic=true&key=${TOMTOM_KEY}`)).json()).routes[0].summary;
        eta = Math.round(s.travelTimeInSeconds / 60); delay = Math.round(s.trafficDelayInSeconds / 60); live = true;
      }
    } catch (err) {}
    if (eta === null) {
      const base = Math.round(hav(r.olat, r.olng, r.dlat, r.dlng) * 1.3 / 40 * 60), h = new Date().getHours();
      delay = (h >= 6 && h <= 9) || (h >= 16 && h <= 19) ? Math.round(base * 0.25) : 0; eta = base + delay;
    }
    try {
      const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${r.dlat}&longitude=${r.dlng}&current=temperature_2m,weather_code`)).json();
      temp = Math.round(j.current.temperature_2m); weather = WX(j.current.weather_code);
    } catch (err) {}
    await write('routes/' + r.id, { ...S.routes[r.id], etaMins: eta, delayMins: delay, etaLive: live, temp, weather, updatedAt: Date.now() });
  }
  syncing = false;
  $('telemetry-status').textContent = 'Last synced ' + new Date().toLocaleTimeString() + '. Auto-syncs every 5 minutes while console is open.';
}
$('sync-telemetry-btn').onclick = syncTelemetry;
setInterval(syncTelemetry, 300000);

/* ---------- AI webcam seat counter (see aiVision.js) ---------- */
const setAi = (t, cls) => { $('ai-status').textContent = t; $('ai-status').className = 'pill ' + cls; };
counter = new AIVisionCounter({
  videoEl: $('ai-video'),
  canvasEl: $('ai-canvas'),
  onStatus: t => setAi(t, /error/i.test(t) ? 'status-FULL' : counter.running ? 'status-BOARDING' : 'status-QUEUED'),
  onStableCount: n => { stable = n; $('ai-stable-count').textContent = n; applyStable(); },
  onCross: dir => applyCross(dir),
  onTally: (i, o) => {
    $('ai-in-count').textContent = i; $('ai-out-count').textContent = o;
    const net = i - o; $('ai-net-count').textContent = (net > 0 ? '+' : '') + net;
  },
  onStopped: () => { $('ai-start-btn').disabled = false; $('ai-stop-btn').disabled = true; stable = null; $('ai-stable-count').textContent = '--'; },
  onCount: n => { $('ai-live-count').textContent = $('ai-live-count-2').textContent = n === null ? '--' : n; }
});
function updateAiTarget() {
  const el = $('ai-target-info'), b = S.bays[$('ai-bay-select').value];
  if (!b) { el.className = 'error-text'; el.textContent = 'No target bay selected.'; return; }
  const v = S.vehicles[b.vehicleId], occ = b.occupied || 0;
  if (!v) { el.className = 'error-text'; el.textContent = b.name + ' has no vehicle assigned. Assign a vehicle on its bay card so passengers can be counted.'; return; }
  el.className = 'hint-text';
  el.innerHTML = 'Target: <b>' + esc(b.name) + '</b> · ' + esc(v.unit) + ' · <b>' + occ + ' / ' + esc(v.capacity) + '</b> on board · ' + esc(b.status || 'QUEUED');
}
function logAi(text, cls) {
  const box = $('ai-log'); if (box.querySelector('.hint-text')) box.innerHTML = '';
  const d = document.createElement('div'); d.className = 'log-' + cls;
  d.textContent = new Date().toLocaleTimeString() + '  ' + text;
  box.prepend(d); while (box.children.length > 30) box.lastChild.remove();
}
/* 'People in view' mode: the stable camera count becomes the bay's seat count. */
function applyStable() {
  if ($('ai-mode').value === 'line' || stable === null) return;
  const id = $('ai-bay-select').value, b = S.bays[id];
  if (!b) return;
  if ($('ai-autosync').value !== 'on') return;
  const v = S.vehicles[b.vehicleId];
  if (!v) return logAi('Count ' + stable + ' not applied: ' + b.name + ' has no vehicle assigned', 'warn');
  if (b.manualLock) return logAi('Count ' + stable + ' not applied: ' + b.name + ' is MANUAL LOCKED. Press Resume AI on the bay card', 'warn');
  if ((b.occupied || 0) === Math.min(stable, +v.capacity)) return;
  setOcc(id, stable, 'AI');
  logAi('Stable count ' + stable + '  →  ' + b.name + ': ' + Math.min(stable, +v.capacity) + ' / ' + v.capacity, 'in');
}
function applyMode() {
  const line = $('ai-mode').value === 'line';
  counter.setMode(line ? 'line' : 'count');
  $('ai-line-controls').classList.toggle('hidden', !line);
  $('ai-stable-box').classList.toggle('hidden', line);
  ['ai-tally-box', 'ai-tally-box-out', 'ai-tally-box-net'].forEach(x => $(x).classList.toggle('hidden', !line));
  $('ai-line-hint').classList.toggle('hidden', !line);
  if (!line) applyStable();
  updateAiTarget();
}
/* Entry / Exit mode: each crossing adds or removes one passenger from the selected bay, instantly, and says what happened. */
function applyCross(dir) {
  const id = $('ai-bay-select').value, tag = dir === 'in' ? 'IN +1' : 'OUT -1', b = S.bays[id];
  if (!b) return logAi(tag + ' ignored: no target bay', 'warn');
  if ($('ai-autosync').value !== 'on') return logAi(tag + ' (preview only, bay not changed)', 'warn');
  const v = S.vehicles[b.vehicleId], before = b.occupied || 0;
  if (!v) return logAi(tag + ' ignored: ' + b.name + ' has no vehicle assigned', 'warn');
  const cap = +v.capacity;
  if (dir === 'in' && before >= cap) return logAi('IN ignored: ' + b.name + ' is full (' + before + '/' + cap + ')', 'warn');
  if (dir === 'out' && before <= 0) return logAi('OUT ignored: ' + b.name + ' is already empty. If people boarding show as OUT, change "Which way is IN?"', 'warn');
  const after = before + (dir === 'in' ? 1 : -1);
  setOcc(id, after, 'AI');
  logAi(tag + '  →  ' + b.name + ': ' + after + ' / ' + cap, dir);
}
function stopCam() {
  if (counter) counter.stop();
  stable = null; $('ai-stable-count').textContent = '--';
  $('ai-start-btn').disabled = false; $('ai-stop-btn').disabled = true; renderBays();
}
$('ai-start-btn').onclick = async () => {
  if (!S.bays[$('ai-bay-select').value]) return setAi('Error: no target bay', 'status-FULL');
  $('ai-start-btn').disabled = true;
  try { await counter.start(); $('ai-stop-btn').disabled = false; renderBays(); }
  catch (err) { stopCam(); setAi('Error: ' + err.message, 'status-FULL'); }
};
$('ai-stop-btn').onclick = stopCam;
$('ai-direction').addEventListener('change', () => { counter.inDirection = $('ai-direction').value; counter.resetTracking(); });
function applyTravel() {
  const pct = +$('ai-travel').value || 25;
  counter.travel = pct / 100; $('ai-travel-label').textContent = pct + '%';
}
$('ai-travel').addEventListener('input', applyTravel);
$('ai-quality').addEventListener('change', () => counter.setQuality(+$('ai-quality').value));
$('ai-reset-tally').onclick = () => counter.resetTally();
$('ai-bay-select').addEventListener('change', () => { updateAiTarget(); applyStable(); });
$('ai-autosync').addEventListener('change', applyStable);
$('ai-mode').addEventListener('change', applyMode);
$('ai-test-in').onclick = () => applyCross('in');     // manual check that camera events reach the bay
$('ai-test-out').onclick = () => applyCross('out');
applyMode();   // set the panel up for the default mode (People in view)
applyTravel(); counter.setQuality(+$('ai-quality').value || 480);
