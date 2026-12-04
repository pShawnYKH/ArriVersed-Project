import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, dbPath, escapeHtml, formatTime } from "./firebase-init.js";
import {
  initNotifications,
  enableNotifications,
  getNotificationStatus,
  sendTransitNotification,
  showQuickToast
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
const enRouteGridEl = document.getElementById("en-route-grid");
const filterTabsEl = document.getElementById("filter-tabs");

const STORAGE_BAYS = "arriversed_watch_bays";
const STORAGE_TRIPS = "arriversed_watch_trips";

function loadSet(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "[]");
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function saveSet(key, setObj) {
  try {
    localStorage.setItem(key, JSON.stringify([...setObj]));
  } catch {
    // Ignore storage quota errors
  }
}

const watchedBays = loadSet(STORAGE_BAYS);
const watchedTrips = loadSet(STORAGE_TRIPS);

let state = {
  bays: {},
  routes: {},
  vehicles: {},
  en_route: {},
  serviceAlert: null,
  filter: "all"
};

let prevBays = {};
let prevEnRoute = {};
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
  const watchCount = watchedBays.size + watchedTrips.size;

  if (status === "granted") {
    notifyBtn.textContent = watchCount > 0 ? `Alerts On (${watchCount})` : "Alerts On";
    notifyBtn.classList.add("btn-alerts-on");
  } else if (status === "denied") {
    notifyBtn.textContent = watchCount > 0 ? `In-App (${watchCount})` : "In-App Alerts";
    notifyBtn.classList.remove("btn-alerts-on");
  } else {
    notifyBtn.textContent = watchCount > 0 ? `Enable Alerts (${watchCount})` : "Turn On Alerts";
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

// Per-Bay subscription click handler
baysGridEl.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-watch-bay]");
  if (!btn) return;
  const bayId = btn.dataset.watchBay;
  const bay = state.bays[bayId] || {};
  const bayName = bay.name || bayId;

  if (watchedBays.has(bayId)) {
    watchedBays.delete(bayId);
    saveSet(STORAGE_BAYS, watchedBays);
    showQuickToast(`Stopped Following ${bayName}`, "You will no longer get alerts for this bay.", "info");
  } else {
    watchedBays.add(bayId);
    saveSet(STORAGE_BAYS, watchedBays);
    await enableNotifications({ silentWelcome: true });
    showQuickToast(
      `Following ${bayName}`,
      "We will notify you when this bay boards, gets low on seats, or departs.",
      "boarding"
    );
  }
  syncNotifyButton();
  renderBays();
});

// Per-Trip subscription click handler
if (enRouteGridEl) {
  enRouteGridEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-watch-trip]");
    if (!btn) return;
    const tripId = btn.dataset.watchTrip;
    const trip = state.en_route[tripId] || {};
    const label = trip.vehicleLabel || "this bus";

    if (watchedTrips.has(tripId)) {
      watchedTrips.delete(tripId);
      saveSet(STORAGE_TRIPS, watchedTrips);
      showQuickToast("Tracking Off", `Stopped alerts for ${label}.`, "info");
    } else {
      watchedTrips.add(tripId);
      saveSet(STORAGE_TRIPS, watchedTrips);
      await enableNotifications({ silentWelcome: true });
      showQuickToast(
        `Tracking ${label}`,
        "We will notify you when this bus reaches its destination terminal.",
        "info"
      );
    }
    syncNotifyButton();
    renderEnRoute();
  });
}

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
    info: "Terminal Notice",
    warning: "Travel Advisory",
    urgent: "Urgent Notice"
  };

  alertBannerEl.className = `alert-banner alert-${level}`;
  alertTitleEl.textContent = titles[level] || "Terminal Notice";
  alertTextEl.textContent = alert.message;
  alertTimeEl.textContent = alert.updatedAt ? formatTime(alert.updatedAt) : "";
}

function renderTelemetry() {
  const routeEntries = Object.entries(state.routes || {});
  if (!routeEntries.length) {
    telemetryStripEl.innerHTML = `<div class="telemetry-card hint-text">No routes available.</div>`;
    return;
  }

  let latestSync = 0;
  telemetryStripEl.innerHTML = routeEntries
    .map(([, r]) => {
      if (r.lastSynced && r.lastSynced > latestSync) latestSync = r.lastSynced;
      const delayText = r.trafficDelayMinutes > 0
        ? `+${r.trafficDelayMinutes}m traffic`
        : "Light traffic";
      return `
        <div class="telemetry-card">
          <div class="telemetry-top">
            <h3>${escapeHtml(r.name)}</h3>
            <span class="eta-chip">${r.etaMinutes ?? "--"} min</span>
          </div>
          <div class="telemetry-metrics">
            <span class="hint-text">${escapeHtml(delayText)}</span>
            <span class="hint-text">${r.weatherTempC ?? "--"}&deg;C &middot; ${escapeHtml(r.weatherLabel ?? "Checking")}</span>
          </div>
        </div>
      `;
    })
    .join("");

  telemetryNoteEl.textContent = latestSync
    ? `Updated ${formatTime(latestSync)}`
    : "Not refreshed yet";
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
      text: "Arriving at destination terminal"
    };
  }

  const intervalRatio = totalAnchorMs > 0 ? Math.min(1, elapsedSinceAnchorMs / totalAnchorMs) : 1;
  const liveProgress = Math.min(0.99, anchorProgress + (1 - anchorProgress) * intervalRatio);
  const pct = Math.round(liveProgress * 100);

  const distKm = Number(route?.distanceKm || 0);
  const kmText = distKm > 0 ? ` (${(liveProgress * distKm).toFixed(1)} km)` : "";

  const totalSec = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const syncedTag =
    trip.progressUpdatedAt && trip.progressUpdatedAt > trip.departedAt ? " | Live traffic" : "";

  return {
    pct,
    text: `${pct}% of trip${kmText} | ~${mins}m ${String(secs).padStart(2, "0")}s left${syncedTag}`
  };
}

function formatStatusLabel(status) {
  const labels = {
    BOARDING: "Boarding",
    QUEUED: "Standby",
    FULL: "Full",
    DEPARTED: "On the Road",
    OUT_OF_SERVICE: "Closed"
  };
  return labels[status] || status.replace(/_/g, " ");
}

function renderBays() {
  const bayEntries = Object.entries(state.bays || {}).filter(([, bay]) => {
    if (state.filter === "all") return true;
    return bay.routeId === state.filter;
  });

  if (!bayEntries.length) {
    baysGridEl.innerHTML = `<div class="card hint-text">No loading bays for this route.</div>`;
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
      const isOutOfService = status === "OUT_OF_SERVICE";
      const isWatching = watchedBays.has(bayId);

      const originTerminal = getRouteOriginTerminal(bay.routeId, route);
      const standby = getStandbyQueue(originTerminal);
      const nextBusLabel = standby.length
        ? `${standby[0][1].unitLabel}${standby.length > 1 ? ` (+${standby.length - 1})` : ""}`
        : "Waiting for incoming bus";

      let seatHeadline = `<span class="seat-big">${seatsLeft}</span><span class="hint-text"> seats open</span>`;
      let seatSub = `${occupied} of ${capacity} seated`;
      if (isOutOfService) {
        seatHeadline = `<span class="seat-big">Closed</span>`;
        seatSub = "Temporarily unavailable";
      } else if (!vehicle) {
        seatHeadline = `<span class="seat-big">No Bus Yet</span>`;
        seatSub = "Next incoming unit will pull in";
      }

      return `
        <article class="card ${isOutOfService ? "card-oos" : ""}" data-bay-id="${escapeHtml(bayId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(bay.name || bayId)}</div>
              <div class="card-sub">${escapeHtml(route.name || "Unassigned Route")}</div>
            </div>
            <div class="card-header-right">
              <span class="pill status-${escapeHtml(status)}">${escapeHtml(formatStatusLabel(status))}</span>
              <button
                type="button"
                class="btn btn-sm btn-watch ${isWatching ? "is-watching" : ""}"
                data-watch-bay="${escapeHtml(bayId)}"
              >
                ${isWatching ? "Following" : "Notify me"}
              </button>
            </div>
          </div>

          <div class="seat-stats">
            <div>${seatHeadline}</div>
            <div class="hint-text mono">${seatSub}</div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${barClass}" style="width: ${isOutOfService || !vehicle ? 0 : pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Bus Assigned</span>
              <strong>${
                vehicle
                  ? `${escapeHtml(vehicle.unitLabel)} <span class="plate-tag">${escapeHtml(vehicle.plateNumber || "--")}</span>`
                  : "Waiting for bus"
              }</strong>
            </div>
            <div>
              <span>Next Bus</span>
              <strong>${escapeHtml(nextBusLabel)}</strong>
            </div>
            <div>
              <span>Est. Travel Time</span>
              <strong class="mono">${route.etaMinutes ?? "--"} min</strong>
            </div>
            <div>
              <span>At Destination</span>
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
    enRouteGridEl.innerHTML = `<div class="card hint-text">No buses currently on the road.</div>`;
    return;
  }

  enRouteGridEl.innerHTML = entries
    .map(([tripId, trip]) => {
      const route = state.routes[trip.routeId] || {};
      const metrics = getTripProgressMetrics(trip, route);
      const isTracking = watchedTrips.has(tripId);

      return `
        <article class="card" data-trip-id="${escapeHtml(tripId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(trip.vehicleLabel || "Bus")}</div>
              <div class="card-sub">${escapeHtml(trip.routeName || route.name || "Route")} &middot; Left ${escapeHtml(trip.bayName || "Bay")}</div>
            </div>
            <div class="card-header-right">
              <span class="pill status-DEPARTED">On Road</span>
              <button
                type="button"
                class="btn btn-sm btn-watch ${isTracking ? "is-watching" : ""}"
                data-watch-trip="${escapeHtml(tripId)}"
              >
                ${isTracking ? "Tracking" : "Track alerts"}
              </button>
            </div>
          </div>

          <div class="progress-track" style="margin-bottom: 12px;">
            <div class="progress-fill enroute" data-progress-trip="${escapeHtml(tripId)}" style="width: ${metrics.pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Departed</span>
              <strong class="mono">${formatTime(trip.departedAt)}</strong>
            </div>
            <div>
              <span>Passengers</span>
              <strong class="mono">${trip.passengers ?? 0} / ${trip.capacity ?? 45}</strong>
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

    // Only alert for bays the commuter explicitly subscribed to
    if (!watchedBays.has(bayId)) continue;

    const bayName = bay.name || bayId;
    const routeName = state.routes[bay.routeId]?.name || "Route";
    const vehicle = state.vehicles[bay.vehicleId] || {};
    const capacity = Number(vehicle.capacity || 45);
    const prevLeft = Math.max(0, capacity - Number(prev.occupiedSeats ?? 0));
    const nextLeft = Math.max(0, capacity - Number(bay.occupiedSeats ?? 0));

    if (prev.status !== bay.status) {
      if (bay.status === "BOARDING") {
        sendTransitNotification({
          title: `${bayName} is Boarding`,
          body: `${vehicle.unitLabel || "Bus"} (${routeName}) has ${nextLeft} open seats.`,
          tag: `bay-status-${bayId}`,
          level: "boarding"
        });
      } else if (bay.status === "FULL") {
        sendTransitNotification({
          title: `${bayName} is Full`,
          body: `${vehicle.unitLabel || "Bus"} for ${routeName} has no seats left.`,
          tag: `bay-status-${bayId}`,
          level: "warning"
        });
      } else if (bay.status === "OUT_OF_SERVICE") {
        sendTransitNotification({
          title: `${bayName} Closed`,
          body: `${bayName} (${routeName}) is temporarily out of service.`,
          tag: `bay-status-${bayId}`,
          level: "urgent"
        });
      }
      continue;
    }

    if (bay.status === "BOARDING" && prevLeft > 5 && nextLeft <= 5 && nextLeft > 0) {
      sendTransitNotification({
        title: `Only ${nextLeft} Seat${nextLeft === 1 ? "" : "s"} Left on ${bayName}`,
        body: `${vehicle.unitLabel || "Bus"} (${routeName}) is almost full.`,
        tag: `bay-seats-${bayId}`,
        level: "warning"
      });
    }
  }
}

function checkEnRouteNotifications(nextEnRoute) {
  // 1. Newly departed buses (notify if commuter was watching that bay)
  for (const [tripId, trip] of Object.entries(nextEnRoute)) {
    if (prevEnRoute[tripId]) continue;
    if (!watchedBays.has(trip.bayId)) continue;

    // Automatically track the bus that just left their watched bay
    watchedTrips.add(tripId);
    saveSet(STORAGE_TRIPS, watchedTrips);
    syncNotifyButton();

    sendTransitNotification({
      title: `${trip.vehicleLabel || "Bus"} Left ${trip.bayName || "Bay"}`,
      body: `Now heading to ${trip.routeName || "destination"}. Est. ${trip.etaMinutesAtDeparture || "--"} min. Auto-tracking enabled.`,
      tag: `trip-depart-${tripId}`,
      level: "info"
    });
  }

  // 2. Arrived buses (trip removed from en_route while commuter was tracking it)
  for (const [tripId, oldTrip] of Object.entries(prevEnRoute)) {
    if (nextEnRoute[tripId]) continue;
    if (!watchedTrips.has(tripId)) continue;

    watchedTrips.delete(tripId);
    saveSet(STORAGE_TRIPS, watchedTrips);
    syncNotifyButton();

    sendTransitNotification({
      title: `${oldTrip.vehicleLabel || "Bus"} Arrived`,
      body: `Completed trip on ${oldTrip.routeName || "route"}.`,
      tag: `trip-arrive-${tripId}`,
      level: "boarding"
    });
  }

  prevEnRoute = nextEnRoute;
}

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
    badgeEl.textContent = "Live";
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
    badgeEl.textContent = "Offline";
    badgeEl.className = "pill pill-offline";
    baysGridEl.innerHTML = `<div class="card error-text">Unable to load live data: ${escapeHtml(err.message)}</div>`;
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
    prevEnRoute = nextEnRoute;
    // Clean up stale watched trip IDs no longer on the road
    let pruned = false;
    for (const id of [...watchedTrips]) {
      if (!nextEnRoute[id]) {
        watchedTrips.delete(id);
        pruned = true;
      }
    }
    if (pruned) {
      saveSet(STORAGE_TRIPS, watchedTrips);
      syncNotifyButton();
    }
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
      info: "Terminal Notice",
      warning: "Travel Advisory",
      urgent: "Urgent Notice"
    };
    sendTransitNotification({
      title: titles[alertData.level] || "Terminal Notice",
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