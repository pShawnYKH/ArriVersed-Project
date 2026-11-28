import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, dbPath, escapeHtml, formatTime } from "./firebase-init.js";

const badgeEl = document.getElementById("connection-badge");
const clockEl = document.getElementById("clock-display");
const telemetryStripEl = document.getElementById("telemetry-strip");
const telemetryNoteEl = document.getElementById("telemetry-sync-note");
const baysGridEl = document.getElementById("bays-grid");
const filterTabsEl = document.getElementById("filter-tabs");

let state = {
  bays: {},
  routes: {},
  vehicles: {},
  filter: "all"
};

function updateClock() {
  clockEl.textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}
setInterval(updateClock, 1000);
updateClock();

filterTabsEl.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-tab");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  document.querySelectorAll(".filter-tab").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  renderBays();
});

function renderTelemetry() {
  const routeEntries = Object.entries(state.routes || {});
  if (!routeEntries.length) {
    telemetryStripEl.innerHTML = `<div class="telemetry-card">No routes configured yet.</div>`;
    return;
  }

  let latestSync = 0;
  telemetryStripEl.innerHTML = routeEntries
    .map(([, r]) => {
      if (r.lastSynced && r.lastSynced > latestSync) latestSync = r.lastSynced;
      const delayText = r.trafficDelayMinutes > 0
        ? `+${r.trafficDelayMinutes} min delay`
        : "Clear flow";
      return `
        <div class="telemetry-card">
          <h3>${escapeHtml(r.name)}</h3>
          <div class="telemetry-metrics">
            <div><span class="hint-text">Highway ETA:</span> <strong>${r.etaMinutes ?? "--"} mins</strong> (${escapeHtml(delayText)})</div>
            <div><span class="hint-text">Dest. Weather:</span> <strong>${r.weatherTempC ?? "--"}&deg;C</strong>, ${escapeHtml(r.weatherLabel ?? "Unknown")}</div>
          </div>
        </div>
      `;
    })
    .join("");

  telemetryNoteEl.textContent = latestSync
    ? `Telemetry synced at ${formatTime(latestSync)}`
    : "Telemetry not yet synced";
}

function getCountdownText(bay, route) {
  if (bay.status !== "DEPARTED" || !bay.departedAt) return "";
  const etaMins = Number(bay.etaMinutesAtDeparture || route?.etaMinutes || 60);
  const arrivalMs = bay.departedAt + etaMins * 60 * 1000;
  const remainingMs = arrivalMs - Date.now();

  if (remainingMs <= 0) {
    return "Arrived at Destination";
  }

  const totalSec = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `En Route - Est. Arrival in ${mins}m ${String(secs).padStart(2, "0")}s`;
}

function renderBays() {
  const bayEntries = Object.entries(state.bays || {}).filter(([, bay]) => {
    if (state.filter === "all") return true;
    return bay.routeId === state.filter;
  });

  if (!bayEntries.length) {
    baysGridEl.innerHTML = `<div class="card">No active bays for this route filter.</div>`;
    return;
  }

  baysGridEl.innerHTML = bayEntries
    .map(([bayId, bay]) => {
      const route = state.routes[bay.routeId] || {};
      const vehicle = state.vehicles[bay.vehicleId] || {};
      const capacity = Number(vehicle.capacity || 45);
      const occupied = Math.max(0, Math.min(capacity, Number(bay.occupiedSeats ?? 0)));
      const seatsLeft = Math.max(0, capacity - occupied);
      const pct = capacity > 0 ? Math.round((occupied / capacity) * 100) : 0;
      const barClass = pct >= 95 ? "full" : pct >= 70 ? "warn" : "";
      const status = bay.status || "QUEUED";
      const countdown = getCountdownText(bay, route);

      return `
        <article class="card" data-bay-id="${escapeHtml(bayId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(bay.name || bayId)}</div>
              <div class="card-sub">${escapeHtml(route.name || "Unassigned Route")}</div>
            </div>
            <span class="pill status-${escapeHtml(status)}">${escapeHtml(status)}</span>
          </div>

          <div class="seat-stats">
            <div>
              <span class="seat-big">${seatsLeft}</span>
              <span class="hint-text"> seats available</span>
            </div>
            <div class="hint-text">${occupied} / ${capacity} occupied (${pct}%)</div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${barClass}" style="width: ${pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Assigned Bus</span>
              <strong>${escapeHtml(vehicle.unitLabel || "Unassigned")} (${escapeHtml(vehicle.plateNumber || "--")})</strong>
            </div>
            <div>
              <span>Highway ETA</span>
              <strong>${route.etaMinutes ?? "--"} mins</strong>
            </div>
            <div>
              <span>Destination Weather</span>
              <strong>${route.weatherTempC ?? "--"}&deg;C, ${escapeHtml(route.weatherLabel || "--")}</strong>
            </div>
            <div>
              <span>Last Updated</span>
              <strong>${formatTime(bay.lastUpdated)}</strong>
            </div>
          </div>

          ${countdown ? `<div class="countdown-box" data-countdown-bay="${escapeHtml(bayId)}">${escapeHtml(countdown)}</div>` : ""}
        </article>
      `;
    })
    .join("");
}

// Tick departed bus countdowns every second without re-rendering full DOM
setInterval(() => {
  document.querySelectorAll("[data-countdown-bay]").forEach((el) => {
    const bayId = el.dataset.countdownBay;
    const bay = state.bays[bayId];
    if (!bay) return;
    const route = state.routes[bay.routeId];
    el.textContent = getCountdownText(bay, route);
  });
}, 1000);

// Live Firebase Listeners
onValue(
  ref(db, dbPath("bays")),
  (snap) => {
    badgeEl.textContent = "LIVE";
    badgeEl.className = "pill pill-live";
    state.bays = snap.val() || {};
    renderBays();
  },
  (err) => {
    badgeEl.textContent = "ERROR";
    badgeEl.className = "pill pill-offline";
    baysGridEl.innerHTML = `<div class="card error-text">Database error: ${escapeHtml(err.message)}</div>`;
  }
);

onValue(ref(db, dbPath("routes")), (snap) => {
  state.routes = snap.val() || {};
  renderTelemetry();
  renderBays();
});

onValue(ref(db, dbPath("vehicles")), (snap) => {
  state.vehicles = snap.val() || {};
  renderBays();
});