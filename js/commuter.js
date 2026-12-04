import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, dbPath, escapeHtml, formatTime } from "./firebase-init.js";
import {
  initNotifications,
  enableNotifications,
  getNotificationStatus,
  sendTransitNotification
} from "./notify.js";

const badgeEl = document.getElementById("connection-badge");
const clockEl = document.getElementById("clock-display");
const notifyBtn = document.getElementById("notify-btn");
const alertBannerEl = document.getElementById("service-alert-banner");
const alertTitleEl = document.getElementById("service-alert-title");
const alertTextEl = document.getElementById("service-alert-text");
const alertTimeEl = document.getElementById("service-alert-time");
const telemetryStripEl = document.getElementById("telemetry-strip");
const telemetryNoteEl = document.getElementById("telemetry-sync-note");
const baysGridEl = document.getElementById("bays-grid");
const filterTabsEl = document.getElementById("filter-tabs");

// Dynamically insert En Route section right after the Live Terminal Bays section
let enRouteGridEl = document.getElementById("en-route-grid");
if (!enRouteGridEl && baysGridEl) {
  const enRouteSection = document.createElement("section");
  enRouteSection.className = "section";
  enRouteSection.innerHTML = `
    <div class="section-header">
      <h2>Buses Currently En Route</h2>
      <span class="hint-text">Live progress & traffic-synced highway ETA</span>
    </div>
    <div id="en-route-grid" class="grid-bays">
      <div class="card hint-text">No buses currently en route.</div>
    </div>
  `;
  const baysSection = baysGridEl.closest("section");
  if (baysSection) {
    baysSection.insertAdjacentElement("afterend", enRouteSection);
  }
  enRouteGridEl = document.getElementById("en-route-grid");
}

let state = {
  bays: {},
  routes: {},
  vehicles: {},
  en_route: {},
  serviceAlert: null,
  filter: "all"
};

let prevBays = {};
let prevEnRouteIds = new Set();
let hasLoadedBays = false;
let hasLoadedEnRoute = false;
let hasLoadedAlert = false;
let lastAlertTimestamp = 0;

function updateClock() {
  clockEl.textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}
setInterval(updateClock, 1000);
updateClock();

function syncNotifyButton() {
  if (!notifyBtn) return;
  const status = getNotificationStatus();
  if (status === "granted") {
    notifyBtn.textContent = "Alerts On";
    notifyBtn.classList.add("btn-alerts-on");
  } else if (status === "denied") {
    notifyBtn.textContent = "In-App Alerts Only";
    notifyBtn.classList.remove("btn-alerts-on");
  } else {
    notifyBtn.textContent = "Enable Alerts";
    notifyBtn.classList.remove("btn-alerts-on");
  }
}

initNotifications().then(syncNotifyButton);

if (notifyBtn) {
  notifyBtn.addEventListener("click", async () => {
    await enableNotifications();
    syncNotifyButton();
  });
}

filterTabsEl.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-tab");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  document.querySelectorAll(".filter-tab").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  renderBays();
  renderEnRoute();
});

function getRouteOriginTerminal(routeId, route = {}) {
  if (route.direction === "northbound" || routeId === "batangas_to_calamba") {
    return "batangas";
  }
  return "calamba";
}

function getStandbyQueue(terminal) {
  const assignedIds = new Set(
    Object.values(state.bays || {})
      .map((b) => b.vehicleId)
      .filter(Boolean)
  );
  const enRouteIds = new Set(
    Object.values(state.en_route || {})
      .map((t) => t.vehicleId)
      .filter(Boolean)
  );

  return Object.entries(state.vehicles || {})
    .filter(([id, v]) => {
      if (assignedIds.has(id) || enRouteIds.has(id)) return false;
      if (v.fleetStatus === "EN_ROUTE") return false;
      return (v.terminal || "calamba") === terminal;
    })
    .sort(([, a], [, b]) => Number(a.queueOrder ?? 999999) - Number(b.queueOrder ?? 999999));
}

function renderServiceAlert() {
  if (!alertBannerEl) return;
  const alert = state.serviceAlert;
  if (!alert || !alert.active || !alert.message) {
    alertBannerEl.classList.add("hidden");
    return;
  }

  const level = alert.level || "info";
  const titles = {
    info: "Terminal Advisory",
    warning: "Service Warning",
    urgent: "Urgent Terminal Alert"
  };

  alertBannerEl.className = `alert-banner alert-${level}`;
  alertTitleEl.textContent = titles[level] || "Terminal Advisory";
  alertTextEl.textContent = alert.message;
  alertTimeEl.textContent = alert.updatedAt ? formatTime(alert.updatedAt) : "";
}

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

function getTripProgressMetrics(trip, route) {
  const anchorTime = Number(trip.progressUpdatedAt || trip.departedAt);
  const anchorRemainingMins = Number(
    trip.liveRemainingMinutes ?? trip.etaMinutesAtDeparture ?? route?.etaMinutes ?? 60
  );
  const anchorProgress = Math.max(0, Math.min(1, Number(trip.progressPct ?? 0)));

  const elapsedSinceAnchorMs = Math.max(0, Date.now() - anchorTime);
  const totalAnchorMs = anchorRemainingMins * 60 * 1000;
  const remainingMs = totalAnchorMs - elapsedSinceAnchorMs;

  if (remainingMs <= 0) {
    return {
      pct: 100,
      text: "Arriving at Destination Terminal (100%)"
    };
  }

  const intervalRatio = totalAnchorMs > 0 ? Math.min(1, elapsedSinceAnchorMs / totalAnchorMs) : 1;
  const liveProgress = Math.min(0.99, anchorProgress + (1 - anchorProgress) * intervalRatio);
  const pct = Math.round(liveProgress * 100);

  const distKm = Number(route?.distanceKm || 0);
  const kmText = distKm > 0 ? ` (${(liveProgress * distKm).toFixed(1)} / ${distKm} km)` : "";

  const totalSec = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const syncedTag =
    trip.progressUpdatedAt && trip.progressUpdatedAt > trip.departedAt ? " | Traffic Synced" : "";

  return {
    pct,
    text: `En Route ${pct}%${kmText} | Est. Arrival in ${mins}m ${String(secs).padStart(2, "0")}s${syncedTag}`
  };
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
      const vehicle = bay.vehicleId ? state.vehicles[bay.vehicleId] : null;
      const capacity = Number(vehicle?.capacity || 45);
      const occupied = vehicle ? Math.max(0, Math.min(capacity, Number(bay.occupiedSeats ?? 0))) : 0;
      const seatsLeft = Math.max(0, capacity - occupied);
      const pct = vehicle && capacity > 0 ? Math.round((occupied / capacity) * 100) : 0;
      const barClass = pct >= 95 ? "full" : pct >= 70 ? "warn" : "";
      const status = bay.status || "QUEUED";
      const statusLabel = status.replace(/_/g, " ");
      const isOutOfService = status === "OUT_OF_SERVICE";

      const originTerminal = getRouteOriginTerminal(bay.routeId, route);
      const standby = getStandbyQueue(originTerminal);
      const nextBusLabel = standby.length
        ? `${standby[0][1].unitLabel} (+${standby.length - 1} waiting)`
        : "Waiting for incoming bus";

      let seatHeadline = `<span class="seat-big">${seatsLeft}</span><span class="hint-text"> seats available</span>`;
      let seatSub = `${occupied} / ${capacity} occupied (${pct}%)`;
      if (isOutOfService) {
        seatHeadline = `<span class="seat-big">Closed</span><span class="hint-text"> temporarily out of service</span>`;
        seatSub = "Maintenance / Hold";
      } else if (!vehicle) {
        seatHeadline = `<span class="seat-big">Awaiting Bus</span>`;
        seatSub = "Next incoming unit will auto-dock";
      }

      return `
        <article class="card ${isOutOfService ? "card-oos" : ""}" data-bay-id="${escapeHtml(bayId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(bay.name || bayId)}</div>
              <div class="card-sub">${escapeHtml(route.name || "Unassigned Route")}</div>
            </div>
            <span class="pill status-${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>
          </div>

          <div class="seat-stats">
            <div>${seatHeadline}</div>
            <div class="hint-text">${seatSub}</div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${barClass}" style="width: ${isOutOfService || !vehicle ? 0 : pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Assigned Bus</span>
              <strong>${vehicle ? `${escapeHtml(vehicle.unitLabel)} (${escapeHtml(vehicle.plateNumber || "--")})` : "Awaiting Incoming Unit"}</strong>
            </div>
            <div>
              <span>Next in Queue</span>
              <strong>${escapeHtml(nextBusLabel)}</strong>
            </div>
            <div>
              <span>Highway ETA</span>
              <strong>${route.etaMinutes ?? "--"} mins</strong>
            </div>
            <div>
              <span>Destination Weather</span>
              <strong>${route.weatherTempC ?? "--"}&deg;C, ${escapeHtml(route.weatherLabel || "--")}</strong>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderEnRoute() {
  if (!enRouteGridEl) return;

  const entries = Object.entries(state.en_route || {})
    .filter(([, trip]) => {
      if (state.filter === "all") return true;
      return trip.routeId === state.filter;
    })
    .sort(([, a], [, b]) => (b.departedAt || 0) - (a.departedAt || 0));

  if (!entries.length) {
    enRouteGridEl.innerHTML = `<div class="card hint-text">No buses currently en route for this filter.</div>`;
    return;
  }

  enRouteGridEl.innerHTML = entries
    .map(([tripId, trip]) => {
      const route = state.routes[trip.routeId] || {};
      const metrics = getTripProgressMetrics(trip, route);
      return `
        <article class="card" data-trip-id="${escapeHtml(tripId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(trip.vehicleLabel || "Bus")}</div>
              <div class="card-sub">${escapeHtml(trip.routeName || route.name || "Route")} (from ${escapeHtml(trip.bayName || "Bay")})</div>
            </div>
            <span class="pill status-DEPARTED">EN ROUTE</span>
          </div>

          <div class="progress-track" style="margin-bottom: 10px;">
            <div class="progress-fill" data-progress-trip="${escapeHtml(tripId)}" style="width: ${metrics.pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Departed</span>
              <strong>${formatTime(trip.departedAt)}</strong>
            </div>
            <div>
              <span>Passengers Onboard</span>
              <strong>${trip.passengers ?? 0} / ${trip.capacity ?? 45}</strong>
            </div>
          </div>

          <div class="countdown-box" data-countdown-trip="${escapeHtml(tripId)}">${escapeHtml(metrics.text)}</div>
        </article>
      `;
    })
    .join("");
}

function checkBayNotifications(nextBays) {
  for (const [bayId, bay] of Object.entries(nextBays)) {
    const prev = prevBays[bayId];
    if (!prev) continue;

    if (state.filter !== "all" && bay.routeId !== state.filter) continue;

    const bayName = bay.name || bayId;
    const routeName = state.routes[bay.routeId]?.name || "Route";
    const vehicle = state.vehicles[bay.vehicleId] || {};
    const capacity = Number(vehicle.capacity || 45);
    const prevLeft = Math.max(0, capacity - Number(prev.occupiedSeats ?? 0));
    const nextLeft = Math.max(0, capacity - Number(bay.occupiedSeats ?? 0));

    if (prev.status !== bay.status) {
      if (bay.status === "BOARDING") {
        sendTransitNotification({
          title: `${bayName} Now Boarding`,
          body: `${routeName} (${vehicle.unitLabel || "Bus"}) - ${nextLeft} seats available.`,
          tag: `bay-status-${bayId}`,
          level: "info"
        });
      } else if (bay.status === "FULL") {
        sendTransitNotification({
          title: `${bayName} is Now Full`,
          body: `${routeName} has reached full seating capacity.`,
          tag: `bay-status-${bayId}`,
          level: "warning"
        });
      } else if (bay.status === "OUT_OF_SERVICE") {
        sendTransitNotification({
          title: `${bayName} Out of Service`,
          body: `${bayName} (${routeName}) is temporarily unavailable.`,
          tag: `bay-status-${bayId}`,
          level: "urgent"
        });
      }
      continue;
    }

    if (bay.status === "BOARDING" && prevLeft > 5 && nextLeft <= 5 && nextLeft > 0) {
      sendTransitNotification({
        title: `Low Seats on ${bayName}`,
        body: `Only ${nextLeft} seat${nextLeft === 1 ? "" : "s"} left for ${routeName} (${vehicle.unitLabel || "Bus"}).`,
        tag: `bay-seats-${bayId}`,
        level: "warning"
      });
    }
  }
}

function checkEnRouteNotifications(nextEnRoute) {
  const nextIds = new Set(Object.keys(nextEnRoute));
  for (const [tripId, trip] of Object.entries(nextEnRoute)) {
    if (prevEnRouteIds.has(tripId)) continue;
    if (state.filter !== "all" && trip.routeId !== state.filter) continue;

    sendTransitNotification({
      title: `${trip.vehicleLabel || "Bus"} Departed ${trip.bayName || ""}`.trim(),
      body: `${trip.routeName || "Route"} is now en route. Est. highway ETA: ${trip.etaMinutesAtDeparture || "--"} mins.`,
      tag: `trip-depart-${tripId}`,
      level: "info"
    });
  }
  prevEnRouteIds = nextIds;
}

// Tick en-route countdowns and progress bars every second
setInterval(() => {
  document.querySelectorAll("[data-countdown-trip]").forEach((el) => {
    const tripId = el.dataset.countdownTrip;
    const trip = state.en_route[tripId];
    if (!trip) return;
    const route = state.routes[trip.routeId];
    const metrics = getTripProgressMetrics(trip, route);
    el.textContent = metrics.text;

    const bar = document.querySelector(`[data-progress-trip="${tripId}"]`);
    if (bar) bar.style.width = `${metrics.pct}%`;
  });
}, 1000);

// Live Firebase Listeners
onValue(
  ref(db, dbPath("bays")),
  (snap) => {
    badgeEl.textContent = "LIVE";
    badgeEl.className = "pill pill-live";
    const nextBays = snap.val() || {};
    if (hasLoadedBays) {
      checkBayNotifications(nextBays);
    }
    prevBays = nextBays;
    hasLoadedBays = true;
    state.bays = nextBays;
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
  renderEnRoute();
});

onValue(ref(db, dbPath("vehicles")), (snap) => {
  state.vehicles = snap.val() || {};
  renderBays();
});

onValue(ref(db, dbPath("en_route")), (snap) => {
  const nextEnRoute = snap.val() || {};
  if (hasLoadedEnRoute) {
    checkEnRouteNotifications(nextEnRoute);
  } else {
    prevEnRouteIds = new Set(Object.keys(nextEnRoute));
  }
  hasLoadedEnRoute = true;
  state.en_route = nextEnRoute;
  renderEnRoute();
  renderBays();
});

onValue(ref(db, dbPath("service_alert")), (snap) => {
  const alertData = snap.val();
  state.serviceAlert = alertData;
  renderServiceAlert();

  if (
    hasLoadedAlert &&
    alertData &&
    alertData.active &&
    alertData.message &&
    alertData.updatedAt !== lastAlertTimestamp
  ) {
    const titles = {
      info: "Terminal Advisory",
      warning: "Service Warning",
      urgent: "Urgent Terminal Alert"
    };
    sendTransitNotification({
      title: titles[alertData.level] || "Terminal Advisory",
      body: alertData.message,
      tag: "arriversed-service-alert",
      level: alertData.level || "warning"
    });
  }

  if (alertData?.updatedAt) {
    lastAlertTimestamp = alertData.updatedAt;
  }
  hasLoadedAlert = true;
});