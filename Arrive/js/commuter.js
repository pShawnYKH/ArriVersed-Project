import { mode, watch } from './db.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = o => Object.entries(o || {}).map(([id, v]) => ({ id, ...v }));
const S = { routes: {}, vehicles: {}, bays: {} };
let filter = 'all';

const badge = $('connection-badge');
badge.textContent = mode === 'firebase' ? 'Live · Firebase' : 'Local demo mode';
badge.className = 'pill ' + (mode === 'firebase' ? 'pill-online' : 'pill-offline');
setInterval(() => { $('clock-display').textContent = new Date().toLocaleTimeString(); }, 1000);

function renderTelemetry() {
  const rs = arr(S.routes);
  const last = Math.max(0, ...rs.map(r => r.updatedAt || 0));
  $('telemetry-sync-note').textContent = last ? 'Updated ' + new Date(last).toLocaleTimeString() : 'Waiting for a dispatcher to sync telemetry...';
  $('telemetry-strip').innerHTML = rs.map(r => `<div class="card"><h3>${esc(r.name)}</h3>
    <div class="big" style="margin:8px 0">${r.etaMins != null ? r.etaMins + ' min' : '--'}</div>
    <div class="hint-text">${r.etaMins == null ? 'No travel time yet' : (r.delayMins ? 'Includes about ' + r.delayMins + ' min traffic delay' : 'Roads moving normally') + (r.etaLive ? '' : ' (estimate)')}</div>
    <div>Destination: ${r.temp != null ? r.temp + '°C, ' : ''}${esc(r.weather || 'weather unavailable')}</div></div>`).join('') || '<div class="card">No routes yet.</div>';
}

function renderTabs() {
  const tabs = [{ id: 'all', name: 'All Routes' }, ...arr(S.routes).map(r => ({ id: r.id, name: r.name }))];
  if (!tabs.some(t => t.id === filter)) filter = 'all';
  $('filter-tabs').innerHTML = tabs.map(t => `<button class="btn btn-sm filter-tab ${t.id === filter ? 'active' : ''}" data-filter="${esc(t.id)}">${esc(t.name)}</button>`).join('');
}

function renderBays() {
  const bays = arr(S.bays).filter(b => filter === 'all' || b.routeId === filter).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  $('bays-grid').innerHTML = bays.map(b => {
    const v = S.vehicles[b.vehicleId], r = S.routes[b.routeId], cap = v ? +v.capacity : 0, occ = b.occupied || 0;
    const left = Math.max(cap - occ, 0), pct = cap ? Math.round(occ / cap * 100) : 0;
    const st = b.status || 'QUEUED', dep = st === 'DEPARTED';
    return `<div class="card ${st === 'FULL' ? 'is-full' : ''}">
      <div class="row between"><h3>${esc(b.name)}</h3><span class="pill status-${esc(st)}">${esc(st)}</span></div>
      <div class="hint-text">${r ? esc(r.name) : 'No route assigned'}</div>
      <div>${v ? esc(v.unit) + ' · ' + esc(v.plate) : 'Waiting for a vehicle'}</div>
      <div>Waiting in queue: <b>${b.waiting || 0}</b> commuter(s)</div>
      <div class="seat-bar"><i style="width:${pct}%"></i></div>
      ${dep ? `<div><span class="big cd" data-t="${(b.departedAt || 0) + ((r && r.etaMins) || 0) * 60000}">--</span> <span class="hint-text">until arrival</span></div><div class="hint-text">${occ} on board</div>`
            : `<div><span class="big">${v ? left : '--'}</span> <span class="hint-text">seats left (${occ} of ${cap || '--'} taken)</span></div>`}
    </div>`;
  }).join('') || '<div class="card">No bays match this route.</div>';
  tick();
}

function tick() {
  document.querySelectorAll('.cd').forEach(e => {
    const s = Math.max(0, Math.round((e.dataset.t - Date.now()) / 1000));
    e.textContent = s ? Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : 'Arrived';
  });
}
setInterval(tick, 1000);

$('filter-tabs').addEventListener('click', e => {
  if (!e.target.dataset.filter) return;
  filter = e.target.dataset.filter; renderTabs(); renderBays();
});
['routes', 'vehicles', 'bays'].forEach(k => watch(k, v => {
  S[k] = v || {};
  if (k === 'routes') { renderTabs(); renderTelemetry(); }
  renderBays();
}));
