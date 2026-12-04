import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, dbPath, escapeHtml, formatTime } from "./firebase-init.js";
import {
  initNotifications,
  enableNotifications,
  getNotificationStatus,
  sendTransitNotification,
  showQuickToast
} from "./notify.js";
import { icons, getWeatherIcon } from "./icons.js";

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
const mapEl = document.getElementById("corridor-map");
const mapStyleBtn = document.getElementById("map-style-btn");
const mapResetBtn = document.getElementById("map-reset-btn");

const STORAGE_BAYS = "arriversed_watch_bays";
const STORAGE_TRIPS = "arriversed_watch_trips";

// Manually traced corridor: Calamba to Batangas City
const CALAMBA_TO_BATANGAS_PATH = [
  [14.185140857283617, 121.13634885537006],
  [14.185143377790308, 121.1366110091106],
  [14.185740561088526, 121.13657950048189],
  [14.186841137618881, 121.13659705989758],
  [14.187436300334227, 121.1366746056155],
  [14.188387078851115, 121.136976154733],
  [14.188969334451278, 121.13724172363132],
  [14.191611111771248, 121.13919173002239],
  [14.19224538395477, 121.13991284517388],
  [14.192211883973505, 121.14035542603123],
  [14.191978719233216, 121.140855344407],
  [14.192023652248475, 121.1412063833404],
  [14.19211915454382, 121.1414475737649],
  [14.192101814714201, 121.14165564732825],
  [14.191742583470877, 121.1419690874709],
  [14.190569251199117, 121.1424987646562],
  [14.189882020104264, 121.14271085999432],
  [14.189116589929313, 121.1428056477422],
  [14.188111069997593, 121.14277017388304],
  [14.185133610632118, 121.14264220942414],
  [14.18351105847643, 121.14258726068788],
  [14.179491278782118, 121.14282042029524],
  [14.17597106864778, 121.14303446971702],
  [14.170134781172257, 121.14276542509633],
  [14.166404578578392, 121.14340477517868],
  [14.163425487116333, 121.14361077895593],
  [14.160888545908078, 121.14365768728752],
  [14.157741902886695, 121.14394454465007],
  [14.151739969667723, 121.14521504587749],
  [14.146879776604694, 121.14626804179376],
  [14.14080241695651, 121.14692662539399],
  [14.13533724319904, 121.14542985635258],
  [14.130792107018642, 121.14224820540379],
  [14.12450239859932, 121.1366947961925],
  [14.120483800565504, 121.1341162905495],
  [14.112283395176728, 121.13028446230885],
  [14.109507628497365, 121.12938479891122],
  [14.105043666004061, 121.1288058398952],
  [14.102884170257145, 121.12891730399066],
  [14.098439731619711, 121.129954015886],
  [14.093881701792546, 121.13185329092555],
  [14.089828270768686, 121.1326664899413],
  [14.079534290722302, 121.13098627035512],
  [14.07522892437354, 121.13083818887849],
  [14.06904107804968, 121.13240374947983],
  [14.049757363923918, 121.14522423365473],
  [14.045026281442022, 121.14752724292288],
  [14.030046710091579, 121.15389625869],
  [14.023664146026533, 121.15486885444679],
  [13.994915558434766, 121.1547289371424],
  [13.97619482088998, 121.14928245938079],
  [13.926502677727903, 121.13036150431323],
  [13.919105761704753, 121.12737915706018],
  [13.900357649715747, 121.1262314931799],
  [13.883441264218774, 121.12791172614382],
  [13.87525268649166, 121.12669154246896],
  [13.865182368933723, 121.12252309834996],
  [13.859195356795748, 121.1212861376414],
  [13.831662714983906, 121.12071600140398],
  [13.812099374539025, 121.11159296803348],
  [13.803186900969136, 121.10385200444297],
  [13.798886906112514, 121.09807481373323],
  [13.797560035560828, 121.09396242176956],
  [13.797214632959255, 121.0761049850997],
  [13.797319026207587, 121.07224559474304],
  [13.797526379003004, 121.07099140156527],
  [13.79718287165892, 121.06820765796387],
  [13.796881838018933, 121.06505795293664],
  [13.796489402635101, 121.06448920879158],
  [13.79485256093815, 121.06357718980965],
  [13.794322700014854, 121.0630324210019],
  [13.790619327789484, 121.06112435453933],
  [13.790116460430184, 121.06205193454474],
  [13.789635543128092, 121.06193848891867]
];

// Separate return path: Batangas City to Calamba (replace with your traced return coordinates when ready)
const BATANGAS_TO_CALAMBA_PATH = [...CALAMBA_TO_BATANGAS_PATH].reverse();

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

// Leaflet Map State
let map = null;
let streetLayer = null;
let southboundLine = null;
let northboundLine = null;
let currentMapTheme = "street";
const busMarkers = new Map();

function syncMapRouteLines() {
  if (!map || typeof window.L === "undefined") return;

  if (southboundLine) {
    map.removeLayer(southboundLine);
    southboundLine = null;
  }
  if (northboundLine) {
    map.removeLayer(northboundLine);
    northboundLine = null;
  }

  const showSouth = state.filter === "all" || state.filter === "calamba_to_batangas";
  const showNorth = state.filter === "all" || state.filter === "batangas_to_calamba";

  if (showSouth) {
    southboundLine = window.L.polyline(CALAMBA_TO_BATANGAS_PATH, {
      color: "#2563eb",
      weight: 4,
      opacity: 0.88,
      lineJoin: "round"
    }).addTo(map);
  }

  if (showNorth && state.filter === "batangas_to_calamba") {
    northboundLine = window.L.polyline(BATANGAS_TO_CALAMBA_PATH, {
      color: "#10b981",
      weight: 4,
      opacity: 0.88,
      lineJoin: "round"
    }).addTo(map);
  }
}

function fitCorridorBounds() {
  if (!map) return;
  const activePts =
    state.filter === "batangas_to_calamba"
      ? BATANGAS_TO_CALAMBA_PATH
      : CALAMBA_TO_BATANGAS_PATH;
  if (!activePts.length) return;
  map.fitBounds(window.L.latLngBounds(activePts), { padding: [36, 36] });
}

function initCorridorMap() {
  if (!mapEl || typeof window.L === "undefined") return;

  map = window.L.map(mapEl, {
    zoomControl: true,
    scrollWheelZoom: false
  });

  streetLayer = window.L.tileLayer(
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19
    }
  ).addTo(map);

  syncMapRouteLines();

  const startPt = CALAMBA_TO_BATANGAS_PATH[0];
  const endPt = CALAMBA_TO_BATANGAS_PATH[CALAMBA_TO_BATANGAS_PATH.length - 1];

  const calambaIcon = window.L.divIcon({
    className: "",
    html: `<div class="av-terminal-pin">${icons.mapPin(12)}<span>Calamba Origin</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [64, 12]
  });

  const batangasIcon = window.L.divIcon({
    className: "",
    html: `<div class="av-terminal-pin">${icons.mapPin(12)}<span>Batangas Destination</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [86, 12]
  });

  window.L.marker(startPt, { icon: calambaIcon })
    .addTo(map)
    .bindPopup("<strong>Southbound Start</strong><br/>Calamba Corridor");

  window.L.marker(endPt, { icon: batangasIcon })
    .addTo(map)
    .bindPopup("<strong>Southbound End</strong><br/>Batangas City Corridor");

  fitCorridorBounds();

  if (mapStyleBtn) {
    mapStyleBtn.addEventListener("click", () => {
      if (currentMapTheme === "street") {
        mapEl.classList.add("map-dark-mode");
        currentMapTheme = "dark";
        mapStyleBtn.textContent = "Street Map";
      } else {
        mapEl.classList.remove("map-dark-mode");
        currentMapTheme = "street";
        mapStyleBtn.textContent = "Dark Map";
      }
    });
  }

  if (mapResetBtn) {
    mapResetBtn.addEventListener("click", () => {
      fitCorridorBounds();
    });
  }
}

function getPathForTrip(trip, route) {
  if (trip.routeId === "batangas_to_calamba" || route?.direction === "northbound") {
    return BATANGAS_TO_CALAMBA_PATH;
  }
  return CALAMBA_TO_BATANGAS_PATH;
}

function interpolateAlongPath(points, rawFraction) {
  const f = Math.max(0, Math.min(1, Number(rawFraction || 0)));
  if (!points.length) return [14.0, 121.12];
  if (f <= 0) return points[0];
  if (f >= 1) return points[points.length - 1];

  const segLengths = [];
  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const dLat = points[i + 1][0] - points[i][0];
    const dLng = points[i + 1][1] - points[i][1];
    const len = Math.hypot(dLat, dLng);
    segLengths.push(len);
    totalLen += len;
  }

  const targetDist = totalLen * f;
  let walked = 0;
  for (let i = 0; i < segLengths.length; i++) {
    if (walked + segLengths[i] >= targetDist) {
      const localRatio = segLengths[i] > 0 ? (targetDist - walked) / segLengths[i] : 0;
      const lat = points[i][0] + (points[i + 1][0] - points[i][0]) * localRatio;
      const lng = points[i][1] + (points[i + 1][1] - points[i][1]) * localRatio;
      return [lat, lng];
    }
    walked += segLengths[i];
  }

  return points[points.length - 1];
}

function getShortBusLabel(vehicleLabel = "Bus") {
  return vehicleLabel.split("(")[0].trim() || "Bus";
}

function buildBusPopupHtml(trip, route, metrics) {
  return `
    <div style="min-width: 185px;">
      <div class="inline-flex-gap" style="font-weight: 700; font-size: 0.88rem; margin-bottom: 2px;">
        ${icons.bus(14)}<span>${escapeHtml(trip.vehicleLabel || "Bus")}</span>
      </div>
      <div style="color: #93a1b5; margin-bottom: 6px;">${escapeHtml(trip.routeName || route?.name || "Route")}</div>
      <div><strong>Progress:</strong> ${metrics.pct}%</div>
      <div><strong>Passengers:</strong> ${trip.passengers ?? 0} / ${trip.capacity ?? 45}</div>
      <div style="margin-top: 4px; color: #7dd3fc;">${escapeHtml(metrics.text)}</div>
    </div>
  `;
}

function syncMapBusMarkers() {
  if (!map || typeof window.L === "undefined") return;

  const activeEntries = Object.entries(state.en_route || {}).filter(([, trip]) => {
    if (state.filter === "all") return true;
    return trip.routeId === state.filter;
  });

  const activeIds = new Set(activeEntries.map(([id]) => id));

  for (const [tripId, marker] of busMarkers.entries()) {
    if (!activeIds.has(tripId)) {
      map.removeLayer(marker);
      busMarkers.delete(tripId);
    }
  }

  for (const [tripId, trip] of activeEntries) {
    const route = state.routes[trip.routeId] || {};
    const metrics = getTripProgressMetrics(trip, route);
    const path = getPathForTrip(trip, route);
    const pos = interpolateAlongPath(path, metrics.progress);
    const popupHtml = buildBusPopupHtml(trip, route, metrics);

    if (busMarkers.has(tripId)) {
      const marker = busMarkers.get(tripId);
      marker.setLatLng(pos);
      if (marker.getPopup()) {
        marker.getPopup().setContent(popupHtml);
      }
    } else {
      const isNorth =
        trip.routeId === "batangas_to_calamba" || route?.direction === "northbound";
      const shortLabel = escapeHtml(getShortBusLabel(trip.vehicleLabel));
      const busIcon = window.L.divIcon({
        className: "",
        html: `<div class="av-bus-pin ${isNorth ? "northbound" : ""}">${icons.bus(13)}<span>${shortLabel}</span></div>`,
        iconSize: [0, 0],
        iconAnchor: [48, 12]
      });

      const marker = window.L.marker(pos, { icon: busIcon, zIndexOffset: 500 })
        .addTo(map)
        .bindPopup(popupHtml);
      busMarkers.set(tripId, marker);
    }
  }
}

initCorridorMap();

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
    notifyBtn.innerHTML = `${icons.bellActive(14)}<span>${watchCount > 0 ? `Alerts On (${watchCount})` : "Alerts On"}</span>`;
    notifyBtn.classList.add("btn-alerts-on");
  } else if (status === "denied") {
    notifyBtn.innerHTML = `${icons.bell(14)}<span>${watchCount > 0 ? `In-App (${watchCount})` : "In-App Alerts"}</span>`;
    notifyBtn.classList.remove("btn-alerts-on");
  } else {
    notifyBtn.innerHTML = `${icons.bell(14)}<span>${watchCount > 0 ? `Enable Alerts (${watchCount})` : "Turn On Alerts"}</span>`;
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
  syncMapRouteLines();
  fitCorridorBounds();
  syncMapBusMarkers();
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

// Per-Trip subscription and map-locate click handlers
if (enRouteGridEl) {
  enRouteGridEl.addEventListener("click", async (e) => {
    const locateBtn = e.target.closest("button[data-locate-trip]");
    if (locateBtn) {
      const tripId = locateBtn.dataset.locateTrip;
      const marker = busMarkers.get(tripId);
      if (map && marker) {
        document.getElementById("corridor-map-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
        map.flyTo(marker.getLatLng(), 13, { duration: 0.7 });
        marker.openPopup();
      }
      return;
    }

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
            <h3 class="inline-flex-gap">${icons.road(15)}<span>${escapeHtml(r.name)}</span></h3>
            <span class="eta-chip inline-flex-gap">${icons.clock(13)}<span>${r.etaMinutes ?? "--"} min</span></span>
          </div>
          <div class="telemetry-metrics">
            <span class="hint-text">${escapeHtml(delayText)}</span>
            <span class="hint-text inline-flex-gap">
              ${getWeatherIcon(r.weatherLabel, 16)}
              <span>${r.weatherTempC ?? "--"}&deg;C &middot; ${escapeHtml(r.weatherLabel ?? "Checking")}</span>
            </span>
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
      progress: 1,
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

  return {
    progress: liveProgress,
    pct,
    text: `${pct}% of trip${kmText} | ~${mins}m ${String(secs).padStart(2, "0")}s left`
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
                ${isWatching ? icons.bellActive(13) : icons.bell(13)}
                <span>${isWatching ? "Following" : "Notify me"}</span>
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
              <strong class="inline-flex-gap">
                ${icons.bus(14)}
                <span>${
                  vehicle
                    ? `${escapeHtml(vehicle.unitLabel)} <span class="plate-tag">${escapeHtml(vehicle.plateNumber || "--")}</span>`
                    : "Waiting for bus"
                }</span>
              </strong>
            </div>
            <div>
              <span>Next Bus</span>
              <strong class="inline-flex-gap">${icons.bus(14)}<span>${escapeHtml(nextBusLabel)}</span></strong>
            </div>
            <div>
              <span>Est. Travel Time</span>
              <strong class="mono inline-flex-gap">${icons.clock(14)}<span>${route.etaMinutes ?? "--"} min</span></strong>
            </div>
            <div>
              <span>At Destination</span>
              <strong class="inline-flex-gap">
                ${getWeatherIcon(route.weatherLabel, 15)}
                <span>${route.weatherTempC ?? "--"}&deg;C, ${escapeHtml(route.weatherLabel || "--")}</span>
              </strong>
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
              <div class="card-title inline-flex-gap">${icons.bus(16)}<span>${escapeHtml(trip.vehicleLabel || "Bus")}</span></div>
              <div class="card-sub">${escapeHtml(trip.routeName || route.name || "Route")} &middot; Left ${escapeHtml(trip.bayName || "Bay")}</div>
            </div>
            <div class="card-header-right">
              <span class="pill status-DEPARTED">On Road</span>
              <button
                type="button"
                class="btn btn-sm"
                data-locate-trip="${escapeHtml(tripId)}"
              >
                ${icons.mapPin(13)}
                <span>Show on map</span>
              </button>
              <button
                type="button"
                class="btn btn-sm btn-watch ${isTracking ? "is-watching" : ""}"
                data-watch-trip="${escapeHtml(tripId)}"
              >
                ${isTracking ? icons.bellActive(13) : icons.bell(13)}
                <span>${isTracking ? "Tracking" : "Track alerts"}</span>
              </button>
            </div>
          </div>

          <div class="progress-track" style="margin-bottom: 12px;">
            <div class="progress-fill enroute" data-progress-trip="${escapeHtml(tripId)}" style="width: ${metrics.pct}%"></div>
          </div>

          <div class="bay-meta">
            <div>
              <span>Departed</span>
              <strong class="mono inline-flex-gap">${icons.clock(14)}<span>${formatTime(trip.departedAt)}</span></strong>
            </div>
            <div>
              <span>Passengers</span>
              <strong class="mono inline-flex-gap">${icons.users(14)}<span>${trip.passengers ?? 0} / ${trip.capacity ?? 45}</span></strong>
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
  for (const [tripId, trip] of Object.entries(nextEnRoute)) {
    if (prevEnRoute[tripId]) continue;
    if (!watchedBays.has(trip.bayId)) continue;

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

// Tick en-route cards and live map markers every second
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

  syncMapBusMarkers();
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
  syncMapBusMarkers();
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
  syncMapBusMarkers();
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