import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  onValue,
  get,
  update,
  set,
  remove,
  push
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, auth, dbPath, escapeHtml, formatTime } from "./firebase-init.js";
import { syncAllRoutesTelemetry } from "./telemetry.js";
import { AIVisionCounter } from "./ai-vision.js";

// DOM Elements
const authSection = document.getElementById("auth-section");
const dashboardSection = document.getElementById("dashboard-section");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const operatorEmailEl = document.getElementById("operator-email");
const logoutBtn = document.getElementById("logout-btn");

const kpiTripsEl = document.getElementById("kpi-trips");
const kpiPassengersEl = document.getElementById("kpi-passengers");
const kpiLoadEl = document.getElementById("kpi-load");
const kpiActiveBaysEl = document.getElementById("kpi-active-bays");

const alertForm = document.getElementById("alert-form");
const alertLevelEl = document.getElementById("alert-level");
const alertMessageEl = document.getElementById("alert-message");
const alertClearBtn = document.getElementById("alert-clear-btn");
const alertCurrentStatusEl = document.getElementById("alert-current-status");

const baysGridEl = document.getElementById("dispatcher-bays-grid");
const enRouteListEl = document.getElementById("dispatcher-en-route-grid");
const syncTelemetryBtn = document.getElementById("sync-telemetry-btn");
const telemetryStatusEl = document.getElementById("telemetry-status");

const aiBaySelect = document.getElementById("ai-bay-select");
const aiAutoSync = document.getElementById("ai-autosync");
const aiStartBtn = document.getElementById("ai-start-btn");
const aiStopBtn = document.getElementById("ai-stop-btn");
const aiStatusEl = document.getElementById("ai-status");

const vehicleForm = document.getElementById("vehicle-form");
const vehiclesTbody = document.getElementById("vehicles-tbody");
const routeForm = document.getElementById("route-form");
const routesTbody = document.getElementById("routes-tbody");
const logsTbody = document.getElementById("logs-tbody");
const exportCsvBtn = document.getElementById("export-csv-btn");

let state = {
  bays: {},
  routes: {},
  vehicles: {},
  en_route: {},
  trip_logs: {},
  serviceAlert: null
};

let listenersAttached = false;
let telemetryTimer = null;
let autoArrivalTimer = null;
const completingTrips = new Set();

// Initialize Camera Counter
const aiCounter = new AIVisionCounter({
  videoEl: document.getElementById("ai-video"),
  canvasEl: document.getElementById("ai-canvas"),
  onStatus: (msg) => {
    aiStatusEl.textContent = msg;
  },
  onStableCount: async (count) => {
    if (aiAutoSync.value !== "on") return;
    const bayId = aiBaySelect.value;
    if (!bayId || !state.bays[bayId]) return;
    await setBaySeats(bayId, count);
  }
});

// Terminal & Fleet Rotation Helpers
function getRouteTerminals(routeId, route = {}) {
  if (route.direction === "northbound" || routeId === "batangas_to_calamba") {
    return { origin: "batangas", dest: "calamba" };
  }
  return { origin: "calamba", dest: "batangas" };
}

function formatTerminalName(code) {
  if (code === "batangas") return "Batangas City";
  if (code === "calamba") return "Calamba";
  if (code === "en_route") return "On Road";
  return code || "Calamba";
}

function formatStatusLabel(status) {
  const labels = {
    BOARDING: "Boarding",
    QUEUED: "Standby",
    FULL: "Full",
    DEPARTED: "On Road",
    OUT_OF_SERVICE: "Closed"
  };
  return labels[status] || status.replace(/_/g, " ");
}

function getStandbyQueue(terminal, excludeVehId = "") {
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
      if (id === excludeVehId) return false;
      if (assignedIds.has(id) || enRouteIds.has(id)) return false;
      if (v.fleetStatus === "EN_ROUTE") return false;
      return (v.terminal || "calamba") === terminal;
    })
    .sort(([, a], [, b]) => Number(a.queueOrder ?? 999999) - Number(b.queueOrder ?? 999999));
}

function getTripRemainingMs(trip, route) {
  const anchorTime = Number(trip.progressUpdatedAt || trip.departedAt);
  const anchorRemainingMins = Number(
    trip.liveRemainingMinutes ?? trip.etaMinutesAtDeparture ?? route?.etaMinutes ?? 60
  );
  const elapsedMs = Math.max(0, Date.now() - anchorTime);
  return anchorRemainingMins * 60 * 1000 - elapsedMs;
}

// Auth Handling
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.textContent = "";
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    loginError.textContent = `Sign in failed: ${err.message}`;
  }
});

logoutBtn.addEventListener("click", async () => {
  aiCounter.stop();
  if (telemetryTimer) clearInterval(telemetryTimer);
  if (autoArrivalTimer) clearInterval(autoArrivalTimer);
  await signOut(auth);
});

onAuthStateChanged(auth, (user) => {
  if (user) {
    authSection.classList.add("hidden");
    dashboardSection.classList.remove("hidden");
    operatorEmailEl.textContent = user.email;
    operatorEmailEl.classList.remove("hidden");
    logoutBtn.classList.remove("hidden");

    if (!listenersAttached) {
      attachListeners();
      listenersAttached = true;
    }

    if (telemetryTimer) clearInterval(telemetryTimer);
    telemetryTimer = setInterval(runTelemetrySync, 5 * 60 * 1000);

    if (autoArrivalTimer) clearInterval(autoArrivalTimer);
    autoArrivalTimer = setInterval(checkAutoArrivals, 10000);
  } else {
    authSection.classList.remove("hidden");
    dashboardSection.classList.add("hidden");
    operatorEmailEl.classList.add("hidden");
    logoutBtn.classList.add("hidden");
    aiCounter.stop();
  }
});

function attachListeners() {
  onValue(ref(db, dbPath("bays")), (snap) => {
    state.bays = snap.val() || {};
    renderBays();
    renderAiBayOptions();
    renderKpis();
  });

  onValue(ref(db, dbPath("routes")), (snap) => {
    state.routes = snap.val() || {};
    renderBays();
    renderEnRoutePanel();
    renderRoutesTable();
  });

  onValue(ref(db, dbPath("vehicles")), (snap) => {
    state.vehicles = snap.val() || {};
    renderBays();
    renderVehiclesTable();
  });

  onValue(ref(db, dbPath("en_route")), (snap) => {
    state.en_route = snap.val() || {};
    renderEnRoutePanel();
    renderBays();
    renderVehiclesTable();
  });

  onValue(ref(db, dbPath("trip_logs")), (snap) => {
    state.trip_logs = snap.val() || {};
    renderLogsTable();
    renderKpis();
  });

  onValue(ref(db, dbPath("service_alert")), (snap) => {
    state.serviceAlert = snap.val();
    renderAlertStatus();
  });
}

// Shift Summary KPIs
function renderKpis() {
  const logs = Object.values(state.trip_logs || {});
  const totalTrips = logs.length;
  const totalPassengers = logs.reduce((sum, l) => sum + Number(l.passengers || 0), 0);
  const totalCapacity = logs.reduce((sum, l) => sum + Number(l.capacity || 0), 0);
  const avgLoad = totalCapacity > 0 ? Math.round((totalPassengers / totalCapacity) * 100) : 0;

  const bays = Object.values(state.bays || {});
  const operationalBays = bays.filter((b) => b.status !== "OUT_OF_SERVICE").length;

  if (kpiTripsEl) kpiTripsEl.textContent = String(totalTrips);
  if (kpiPassengersEl) kpiPassengersEl.textContent = String(totalPassengers);
  if (kpiLoadEl) kpiLoadEl.textContent = `${avgLoad}%`;
  if (kpiActiveBaysEl) kpiActiveBaysEl.textContent = `${operationalBays} / ${bays.length}`;
}

// Passenger Advisory Controls
function renderAlertStatus() {
  if (!alertCurrentStatusEl) return;
  const alert = state.serviceAlert;
  if (alert && alert.active && alert.message) {
    alertCurrentStatusEl.textContent = `Live: "${alert.message}"`;
    if (alertMessageEl && document.activeElement !== alertMessageEl) {
      alertMessageEl.value = alert.message;
    }
    if (alertLevelEl && alert.level) {
      alertLevelEl.value = alert.level;
    }
  } else {
    alertCurrentStatusEl.textContent = "No active advisory";
  }
}

if (alertForm) {
  alertForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = alertMessageEl.value.trim();
    if (!message) return;

    await set(ref(db, dbPath("service_alert")), {
      active: true,
      level: alertLevelEl.value || "warning",
      message,
      updatedAt: Date.now(),
      updatedBy: auth.currentUser?.email || "dispatcher"
    });
  });
}

if (alertClearBtn) {
  alertClearBtn.addEventListener("click", async () => {
    await set(ref(db, dbPath("service_alert")), {
      active: false,
      level: "info",
      message: "",
      updatedAt: Date.now(),
      updatedBy: auth.currentUser?.email || "dispatcher"
    });
    if (alertMessageEl) alertMessageEl.value = "";
  });
}

// Seat Update Helper
async function setBaySeats(bayId, targetSeats) {
  const bay = state.bays[bayId];
  if (!bay || !bay.vehicleId) return;
  const vehicle = state.vehicles[bay.vehicleId] || {};
  const capacity = Number(vehicle.capacity || 45);
  const clamped = Math.max(0, Math.min(capacity, Number(targetSeats)));

  let nextStatus = bay.status || "BOARDING";
  if (nextStatus === "BOARDING" || nextStatus === "FULL") {
    nextStatus = clamped >= capacity ? "FULL" : "BOARDING";
  }

  await update(ref(db, dbPath(`bays/${bayId}`)), {
    occupiedSeats: clamped,
    status: nextStatus,
    lastUpdated: Date.now()
  });
}

// Render Bay Controls
function renderBays() {
  const bayEntries = Object.entries(state.bays || {});
  if (!bayEntries.length) {
    baysGridEl.innerHTML = `<div class="card hint-text">No loading bays configured.</div>`;
    return;
  }

  const routeOptions = (selected) =>
    Object.entries(state.routes)
      .map(
        ([id, r]) =>
          `<option value="${escapeHtml(id)}" ${id === selected ? "selected" : ""}>${escapeHtml(r.name)}</option>`
      )
      .join("");

  const vehicleOptions = (selected) => {
    const emptyOpt = `<option value="" ${!selected ? "selected" : ""}>Waiting for incoming bus</option>`;
    const items = Object.entries(state.vehicles)
      .map(
        ([id, v]) =>
          `<option value="${escapeHtml(id)}" ${id === selected ? "selected" : ""}>${escapeHtml(v.unitLabel)} (${escapeHtml(v.plateNumber)} | ${formatTerminalName(v.terminal)})</option>`
      )
      .join("");
    return emptyOpt + items;
  };

  baysGridEl.innerHTML = bayEntries
    .map(([bayId, bay]) => {
      const route = state.routes[bay.routeId] || {};
      const vehicle = bay.vehicleId ? state.vehicles[bay.vehicleId] : null;
      const capacity = Number(vehicle?.capacity || 45);
      const occupied = vehicle ? Number(bay.occupiedSeats ?? 0) : 0;
      const status = bay.status || "QUEUED";

      const { origin } = getRouteTerminals(bay.routeId, route);
      const standby = getStandbyQueue(origin);
      const queueText = standby.length
        ? `Queue: ${standby.map(([, v]) => v.unitLabel).join(", ")}`
        : `No standby buses at ${formatTerminalName(origin)}`;

      return `
        <div class="card" data-bay-id="${escapeHtml(bayId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(bay.name || bayId)}</div>
              <div class="card-sub mono">Updated ${formatTime(bay.lastUpdated)}</div>
            </div>
            <span class="pill status-${escapeHtml(status)}">${escapeHtml(formatStatusLabel(status))}</span>
          </div>

          <div class="form-grid">
            <div>
              <label>Route</label>
              <select class="bay-route-select" data-bay="${escapeHtml(bayId)}">
                ${routeOptions(bay.routeId)}
              </select>
            </div>
            <div>
              <label>Assigned Bus</label>
              <select class="bay-vehicle-select" data-bay="${escapeHtml(bayId)}">
                ${vehicleOptions(bay.vehicleId)}
              </select>
            </div>
          </div>

          <div class="hint-text" style="margin: 4px 0 12px;">${escapeHtml(queueText)}</div>

          <div class="seat-stats">
            <div><span class="seat-big">${occupied}</span><span class="hint-text"> / ${capacity} passengers</span></div>
            <div class="hint-text mono">${Math.max(0, capacity - occupied)} open</div>
          </div>

          <div class="control-row">
            <button class="btn btn-sm" data-action="dec" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>-1</button>
            <button class="btn btn-primary btn-sm" data-action="inc" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>+1 Passenger</button>
            <button class="btn btn-sm" data-action="reset-seats" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Clear Count</button>
          </div>

          <div class="control-row">
            <button class="btn btn-sm" data-action="status" data-status="QUEUED" data-bay="${escapeHtml(bayId)}">Standby</button>
            <button class="btn btn-success btn-sm" data-action="status" data-status="BOARDING" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Boarding</button>
            <button class="btn btn-warning btn-sm" data-action="status" data-status="FULL" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Full</button>
            <button class="btn btn-purple btn-sm" data-action="depart" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Dispatch Bus</button>
            <button class="btn btn-danger btn-sm" data-action="status" data-status="OUT_OF_SERVICE" data-bay="${escapeHtml(bayId)}">Close Bay</button>
          </div>
        </div>
      `;
    })
    .join("");
}

// Render En Route Monitor Panel
function renderEnRoutePanel() {
  if (!enRouteListEl) return;
  const entries = Object.entries(state.en_route || {}).sort(
    ([, a], [, b]) => (b.departedAt || 0) - (a.departedAt || 0)
  );

  if (!entries.length) {
    enRouteListEl.innerHTML = `<div class="card hint-text">No buses currently on the road. Click "Dispatch Bus" on any bay when a unit leaves.</div>`;
    return;
  }

  enRouteListEl.innerHTML = entries
    .map(([tripId, trip]) => {
      const route = state.routes[trip.routeId] || {};
      const remainingMs = getTripRemainingMs(trip, route);
      const minsLeft = Math.max(0, Math.ceil(remainingMs / 60000));
      const destLabel = formatTerminalName(trip.destTerminal);

      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(trip.vehicleLabel || "Bus")}</div>
              <div class="card-sub">${escapeHtml(trip.routeName || "Route")} &middot; Left ${formatTime(trip.departedAt)}</div>
            </div>
            <span class="pill status-DEPARTED">On Road</span>
          </div>
          <div class="hint-text" style="margin-bottom: 10px;">
            ~${minsLeft} min left to ${escapeHtml(destLabel)} &middot; ${trip.passengers ?? 0} passengers
          </div>
          <div class="control-row">
            <button class="btn btn-success btn-sm" data-arrive-trip="${escapeHtml(tripId)}">
              Confirm Arrival at ${escapeHtml(destLabel)}
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

// Complete an En Route trip and return bus to destination terminal queue
async function completeEnRouteTrip(tripId) {
  if (completingTrips.has(tripId)) return;
  const trip = state.en_route[tripId];
  if (!trip) return;

  completingTrips.add(tripId);
  try {
    const now = Date.now();
    const destTerminal = trip.destTerminal || "batangas";

    await remove(ref(db, dbPath(`en_route/${tripId}`)));

    if (!trip.vehicleId || !state.vehicles[trip.vehicleId]) return;

    const waitingBayEntry = Object.entries(state.bays || {}).find(([, b]) => {
      if (b.vehicleId || b.status === "OUT_OF_SERVICE") return false;
      const r = state.routes[b.routeId] || {};
      return getRouteTerminals(b.routeId, r).origin === destTerminal;
    });

    if (waitingBayEntry) {
      const [waitingBayId] = waitingBayEntry;
      await Promise.all([
        update(ref(db, dbPath(`vehicles/${trip.vehicleId}`)), {
          terminal: destTerminal,
          fleetStatus: "IN_BAY",
          queueOrder: now
        }),
        update(ref(db, dbPath(`bays/${waitingBayId}`)), {
          vehicleId: trip.vehicleId,
          status: "QUEUED",
          occupiedSeats: 0,
          lastUpdated: now
        })
      ]);
    } else {
      await update(ref(db, dbPath(`vehicles/${trip.vehicleId}`)), {
        terminal: destTerminal,
        fleetStatus: "STANDBY",
        queueOrder: now
      });
    }
  } finally {
    completingTrips.delete(tripId);
  }
}

async function checkAutoArrivals() {
  for (const [tripId, trip] of Object.entries(state.en_route || {})) {
    const route = state.routes[trip.routeId] || {};
    if (getTripRemainingMs(trip, route) <= 0) {
      await completeEnRouteTrip(tripId);
    }
  }
}

if (enRouteListEl) {
  enRouteListEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-arrive-trip]");
    if (!btn) return;
    btn.disabled = true;
    await completeEnRouteTrip(btn.dataset.arriveTrip);
  });
}

// Delegated Bay Events
baysGridEl.addEventListener("change", async (e) => {
  const bayId = e.target.dataset.bay;
  if (!bayId) return;
  const bay = state.bays[bayId] || {};

  if (e.target.classList.contains("bay-route-select")) {
    await update(ref(db, dbPath(`bays/${bayId}`)), {
      routeId: e.target.value,
      lastUpdated: Date.now()
    });
  } else if (e.target.classList.contains("bay-vehicle-select")) {
    const prevVehId = bay.vehicleId;
    const nextVehId = e.target.value;
    const route = state.routes[bay.routeId] || {};
    const { origin } = getRouteTerminals(bay.routeId, route);
    const ops = [
      update(ref(db, dbPath(`bays/${bayId}`)), {
        vehicleId: nextVehId,
        occupiedSeats: 0,
        lastUpdated: Date.now()
      })
    ];
    if (prevVehId && state.vehicles[prevVehId]) {
      ops.push(
        update(ref(db, dbPath(`vehicles/${prevVehId}`)), {
          fleetStatus: "STANDBY",
          terminal: origin
        })
      );
    }
    if (nextVehId && state.vehicles[nextVehId]) {
      ops.push(
        update(ref(db, dbPath(`vehicles/${nextVehId}`)), {
          fleetStatus: "IN_BAY",
          terminal: origin
        })
      );
    }
    await Promise.all(ops);
  }
});

baysGridEl.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const bayId = btn.dataset.bay;
  const action = btn.dataset.action;
  const bay = state.bays[bayId];
  if (!bay) return;

  if (action === "inc") {
    await setBaySeats(bayId, Number(bay.occupiedSeats ?? 0) + 1);
  } else if (action === "dec") {
    await setBaySeats(bayId, Number(bay.occupiedSeats ?? 0) - 1);
  } else if (action === "reset-seats") {
    await setBaySeats(bayId, 0);
  } else if (action === "status") {
    await update(ref(db, dbPath(`bays/${bayId}`)), {
      status: btn.dataset.status,
      departedAt: null,
      etaMinutesAtDeparture: null,
      lastUpdated: Date.now()
    });
  } else if (action === "depart") {
    if (!bay.vehicleId || !state.vehicles[bay.vehicleId]) {
      alert("Assign a bus to this bay before dispatching.");
      return;
    }

    const route = state.routes[bay.routeId] || {};
    const vehicle = state.vehicles[bay.vehicleId] || {};
    const { origin, dest } = getRouteTerminals(bay.routeId, route);
    const now = Date.now();
    const etaMins = Number(route.etaMinutes || 60);
    const vehicleLabel = `${vehicle.unitLabel || "Bus"} (${vehicle.plateNumber || "--"})`;

    await push(ref(db, dbPath("en_route")), {
      bayId,
      bayName: bay.name || bayId,
      routeId: bay.routeId || "",
      routeName: route.name || "Unknown Route",
      vehicleId: bay.vehicleId,
      vehicleLabel,
      passengers: Number(bay.occupiedSeats ?? 0),
      capacity: Number(vehicle.capacity || 45),
      originTerminal: origin,
      destTerminal: dest,
      departedAt: now,
      etaMinutesAtDeparture: etaMins,
      progressPct: 0,
      progressUpdatedAt: now,
      liveRemainingMinutes: etaMins,
      liveTotalEtaMinutes: etaMins
    });

    await push(ref(db, dbPath("trip_logs")), {
      departedAt: now,
      bayId,
      bayName: bay.name || bayId,
      routeId: bay.routeId || "",
      routeName: route.name || "Unknown Route",
      vehicleId: bay.vehicleId,
      vehicleLabel,
      passengers: Number(bay.occupiedSeats ?? 0),
      capacity: Number(vehicle.capacity || 45),
      etaMinutes: etaMins,
      weather: `${route.weatherTempC ?? "--"}C ${route.weatherLabel || ""}`.trim(),
      operatorEmail: auth.currentUser?.email || "dispatcher"
    });

    const standby = getStandbyQueue(origin, bay.vehicleId);
    const nextVehId = standby.length ? standby[0][0] : "";

    const updates = [
      update(ref(db, dbPath(`vehicles/${bay.vehicleId}`)), {
        fleetStatus: "EN_ROUTE",
        terminal: "en_route"
      }),
      update(ref(db, dbPath(`bays/${bayId}`)), {
        vehicleId: nextVehId,
        status: "QUEUED",
        occupiedSeats: 0,
        departedAt: null,
        etaMinutesAtDeparture: null,
        lastUpdated: now
      })
    ];

    if (nextVehId) {
      updates.push(
        update(ref(db, dbPath(`vehicles/${nextVehId}`)), {
          fleetStatus: "IN_BAY",
          terminal: origin
        })
      );
    }

    await Promise.all(updates);
  }
});

// Camera Controls
function renderAiBayOptions() {
  const currentVal = aiBaySelect.value;
  aiBaySelect.innerHTML = Object.entries(state.bays)
    .map(
      ([id, b]) =>
        `<option value="${escapeHtml(id)}" ${id === currentVal ? "selected" : ""}>${escapeHtml(b.name || id)}</option>`
    )
    .join("");
}

aiStartBtn.addEventListener("click", async () => {
  aiStartBtn.disabled = true;
  try {
    await aiCounter.start();
    aiStopBtn.disabled = false;
  } catch (err) {
    aiStatusEl.textContent = `Camera error: ${err.message}`;
    aiStartBtn.disabled = false;
  }
});

aiStopBtn.addEventListener("click", () => {
  aiCounter.stop();
  aiStartBtn.disabled = false;
  aiStopBtn.disabled = true;
});

// Progress-Weighted Live Traffic ETA Sync
async function syncEnRouteTripsEta() {
  const [routesSnap, tripsSnap] = await Promise.all([
    get(ref(db, dbPath("routes"))),
    get(ref(db, dbPath("en_route")))
  ]);

  const latestRoutes = routesSnap.val() || {};
  const latestTrips = tripsSnap.val() || {};
  const now = Date.now();
  const updates = [];

  for (const [tripId, trip] of Object.entries(latestTrips)) {
    if (!trip.departedAt) continue;
    const route = latestRoutes[trip.routeId];
    if (!route || !route.etaMinutes) continue;

    const prevUpdated = Number(trip.progressUpdatedAt || trip.departedAt);
    const prevRemaining = Number(
      trip.liveRemainingMinutes ?? trip.etaMinutesAtDeparture ?? route.etaMinutes
    );
    const prevProgress = Math.max(0, Math.min(1, Number(trip.progressPct ?? 0)));
    const elapsedMins = Math.max(0, (now - prevUpdated) / 60000);

    let newProgress = prevProgress;
    if (prevRemaining > 0) {
      const coveredOfRemaining = Math.min(1, elapsedMins / prevRemaining);
      newProgress = Math.min(1, prevProgress + (1 - prevProgress) * coveredOfRemaining);
    } else {
      newProgress = 1;
    }

    const newRouteEta = Number(route.etaMinutes);
    const newRemainingMins = Math.max(0, (1 - newProgress) * newRouteEta);

    updates.push(
      update(ref(db, dbPath(`en_route/${tripId}`)), {
        progressPct: Number(newProgress.toFixed(4)),
        progressUpdatedAt: now,
        liveRemainingMinutes: Number(newRemainingMins.toFixed(2)),
        liveTotalEtaMinutes: newRouteEta
      })
    );
  }

  if (updates.length) {
    await Promise.all(updates);
  }
}

async function runTelemetrySync() {
  syncTelemetryBtn.disabled = true;
  telemetryStatusEl.textContent = "Checking highway traffic and weather...";
  try {
    const notes = await syncAllRoutesTelemetry(state.routes);
    await syncEnRouteTripsEta();
    telemetryStatusEl.textContent = `Updated ${formatTime(Date.now())} (${notes.join(" | ")})`;
  } catch (err) {
    telemetryStatusEl.textContent = `Refresh failed: ${err.message}`;
  } finally {
    syncTelemetryBtn.disabled = false;
  }
}

syncTelemetryBtn.addEventListener("click", runTelemetrySync);

// Fleet CRUD
vehicleForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("veh-id").value.trim().replace(/\s+/g, "_");
  const existing = state.vehicles[id] || {};
  await set(ref(db, dbPath(`vehicles/${id}`)), {
    unitLabel: document.getElementById("veh-unit").value.trim(),
    plateNumber: document.getElementById("veh-plate").value.trim(),
    capacity: Number(document.getElementById("veh-cap").value),
    terminal: existing.terminal || "calamba",
    fleetStatus: existing.fleetStatus || "STANDBY",
    queueOrder: existing.queueOrder || Date.now()
  });
  vehicleForm.reset();
});

function renderVehiclesTable() {
  const entries = Object.entries(state.vehicles || {});
  vehiclesTbody.innerHTML = entries
    .map(
      ([id, v]) => `
        <tr>
          <td class="mono">${escapeHtml(id)}</td>
          <td>
            <div>${escapeHtml(v.unitLabel)}</div>
            <div class="hint-text">${escapeHtml(formatTerminalName(v.terminal))} &middot; ${escapeHtml((v.fleetStatus || "STANDBY").replace(/_/g, " "))}</div>
          </td>
          <td class="mono">${escapeHtml(v.plateNumber)}</td>
          <td class="mono">${v.capacity}</td>
          <td><button class="btn btn-danger btn-sm" data-del-veh="${escapeHtml(id)}">Remove</button></td>
        </tr>
      `
    )
    .join("");
}

vehiclesTbody.addEventListener("click", async (e) => {
  const id = e.target.dataset.delVeh;
  if (!id) return;
  if (confirm(`Remove bus ${id}?`)) {
    await remove(ref(db, dbPath(`vehicles/${id}`)));
  }
});

// Routes CRUD
routeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("route-id").value.trim().replace(/\s+/g, "_");
  const existing = state.routes[id] || {};
  await update(ref(db, dbPath(`routes/${id}`)), {
    ...existing,
    name: document.getElementById("route-name").value.trim(),
    originLat: Number(document.getElementById("route-olat").value),
    originLng: Number(document.getElementById("route-olng").value),
    destLat: Number(document.getElementById("route-dlat").value),
    destLng: Number(document.getElementById("route-dlng").value)
  });
  routeForm.reset();
});

function renderRoutesTable() {
  const entries = Object.entries(state.routes || {});
  routesTbody.innerHTML = entries
    .map(
      ([id, r]) => `
        <tr>
          <td class="mono">${escapeHtml(id)}</td>
          <td>${escapeHtml(r.name)}</td>
          <td class="mono">${r.etaMinutes ?? "--"} min</td>
          <td>${r.weatherTempC ?? "--"}&deg;C</td>
          <td><button class="btn btn-danger btn-sm" data-del-route="${escapeHtml(id)}">Remove</button></td>
        </tr>
      `
    )
    .join("");
}

routesTbody.addEventListener("click", async (e) => {
  const id = e.target.dataset.delRoute;
  if (!id) return;
  if (confirm(`Remove route ${id}?`)) {
    await remove(ref(db, dbPath(`routes/${id}`)));
  }
});

// Dispatch Log & CSV Download
function renderLogsTable() {
  const entries = Object.values(state.trip_logs || {}).sort(
    (a, b) => (b.departedAt || 0) - (a.departedAt || 0)
  );

  if (!entries.length) {
    logsTbody.innerHTML = `<tr><td colspan="7" class="hint-text">No trips dispatched yet.</td></tr>`;
    return;
  }

  logsTbody.innerHTML = entries
    .map(
      (log) => `
        <tr>
          <td class="mono">${new Date(log.departedAt).toLocaleString()}</td>
          <td>${escapeHtml(log.bayName)}</td>
          <td>${escapeHtml(log.routeName)}</td>
          <td>${escapeHtml(log.vehicleLabel)}</td>
          <td class="mono">${log.passengers} / ${log.capacity}</td>
          <td class="mono">${log.etaMinutes} min</td>
          <td>${escapeHtml(log.weather)}</td>
        </tr>
      `
    )
    .join("");
}

exportCsvBtn.addEventListener("click", () => {
  const entries = Object.values(state.trip_logs || {}).sort(
    (a, b) => (b.departedAt || 0) - (a.departedAt || 0)
  );
  if (!entries.length) {
    alert("No dispatched trips to export yet.");
    return;
  }

  const headers = [
    "Departed At",
    "Bay",
    "Route",
    "Bus",
    "Passengers",
    "Capacity",
    "ETA Minutes",
    "Weather",
    "Dispatcher"
  ];
  const rows = entries.map((l) => [
    new Date(l.departedAt).toISOString(),
    l.bayName,
    l.routeName,
    l.vehicleLabel,
    l.passengers,
    l.capacity,
    l.etaMinutes,
    l.weather,
    l.operatorEmail
  ]);

  const csv = [headers, ...rows]
    .map((r) => r.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `arriversed-dispatch-log-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});