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

const $ = (id) => document.getElementById(id);

const authSection = $("auth-section");
const dashboardSection = $("dashboard-section");
const loginForm = $("login-form");
const loginError = $("login-error");
const operatorEmailEl = $("operator-email");
const logoutBtn = $("logout-btn");

const kpiTripsEl = $("kpi-trips");
const kpiPassengersEl = $("kpi-passengers");
const kpiLoadEl = $("kpi-load");
const kpiActiveBaysEl = $("kpi-active-bays");

const alertForm = $("alert-form");
const alertLevelEl = $("alert-level");
const alertMessageEl = $("alert-message");
const alertClearBtn = $("alert-clear-btn");
const alertCurrentStatusEl = $("alert-current-status");

const baysGridEl = $("dispatcher-bays-grid");
const addBayBtn = $("add-bay-btn");
const enRouteListEl = $("dispatcher-en-route-grid");
const syncTelemetryBtn = $("sync-telemetry-btn");
const telemetryStatusEl = $("telemetry-status");

const aiBaySelect = $("ai-bay-select");
const aiAutoSync = $("ai-autosync");
const aiModeSelect = $("ai-mode");
const aiQualitySelect = $("ai-quality");
const aiDirectionSelect = $("ai-direction");
const aiTravelInput = $("ai-travel");
const aiTravelLabel = $("ai-travel-label");
const aiStartBtn = $("ai-start-btn");
const aiStopBtn = $("ai-stop-btn");
const aiResetTallyBtn = $("ai-reset-tally");
const aiTestInBtn = $("ai-test-in");
const aiTestOutBtn = $("ai-test-out");
const aiStatusEl = $("ai-status");

const vehicleForm = $("vehicle-form");
const vehiclesTbody = $("vehicles-tbody");
const routeForm = $("route-form");
const routesTbody = $("routes-tbody");
const logForm = $("log-form");
const logFormTitle = $("log-form-title");
const logCancelBtn = $("log-cancel");
const logsTbody = $("logs-tbody");
const exportCsvBtn = $("export-csv-btn");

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
let stableCount = null;
const completingTrips = new Set();
const lastOcc = {};

function safeId(raw) {
  return String(raw || "").trim().replace(/[^A-Za-z0-9_-]+/g, "_");
}

function toDatetimeLocal(ts) {
  const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

function logAi(text, cls = "warn") {
  const box = $("ai-log");
  if (!box) return;
  if (box.querySelector(".hint-text")) box.innerHTML = "";
  const d = document.createElement("div");
  d.className = "log-" + cls;
  d.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  box.prepend(d);
  while (box.children.length > 30) box.lastChild.remove();
}

function updateAiTarget() {
  const el = $("ai-target-info");
  if (!el || !aiBaySelect) return;
  const b = state.bays[aiBaySelect.value];
  if (!b) {
    el.className = "error-text";
    el.textContent = "No target bay selected.";
    return;
  }
  const v = state.vehicles[b.vehicleId];
  const occ = Number(b.occupiedSeats ?? 0);
  if (!v) {
    el.className = "error-text";
    el.textContent = `${b.name || aiBaySelect.value} has no vehicle assigned. Assign a vehicle on its bay card so passengers can be counted.`;
    return;
  }
  el.className = "hint-text";
  el.innerHTML = `Target: <b>${escapeHtml(b.name || aiBaySelect.value)}</b> &middot; ${escapeHtml(v.unitLabel)} &middot; <b>${occ} / ${escapeHtml(v.capacity)}</b> on board &middot; ${escapeHtml(formatStatusLabel(b.status || "QUEUED"))}`;
}

async function applyStable() {
  if (aiModeSelect && aiModeSelect.value === "line") return;
  if (stableCount === null || !aiBaySelect) return;
  const bayId = aiBaySelect.value;
  const b = state.bays[bayId];
  if (!b) return;
  if (b.status === "OUT_OF_SERVICE") {
    return logAi(`${b.name || bayId} is closed (OUT OF SERVICE)`, "warn");
  }
  if (aiAutoSync && aiAutoSync.value !== "on") return;
  const v = state.vehicles[b.vehicleId];
  if (!v) {
    logAi(`Count ${stableCount} not applied: ${b.name || bayId} has no vehicle assigned`, "warn");
    return;
  }
  if (b.manualLock) {
    logAi(`Count ${stableCount} not applied: ${b.name || bayId} is MANUAL LOCKED`, "warn");
    return;
  }
  const cap = Number(v.capacity || 45);
  const clamped = Math.max(0, Math.min(cap, Math.round(stableCount)));
  if (Number(b.occupiedSeats ?? 0) === clamped) return;

  await setBaySeats(bayId, clamped, "AI");
  logAi(`Stable count ${stableCount} -> ${b.name || bayId}: ${clamped} / ${cap}`, "in");
}

async function applyCross(dir) {
  if (!aiBaySelect) return;
  const bayId = aiBaySelect.value;
  const tag = dir === "in" ? "IN +1" : "OUT -1";
  const b = state.bays[bayId];
  if (!b) return logAi(`${tag} ignored: no target bay`, "warn");
  if (b.status === "OUT_OF_SERVICE") {
    return logAi(`${tag} ignored: ${b.name || bayId} is closed (OUT OF SERVICE)`, "warn");
  }
  if (aiAutoSync && aiAutoSync.value !== "on") {
    return logAi(`${tag} (preview only, bay not changed)`, "warn");
  }
  const v = state.vehicles[b.vehicleId];
  const before = Number(b.occupiedSeats ?? 0);
  if (!v) return logAi(`${tag} ignored: ${b.name || bayId} has no vehicle assigned`, "warn");
  const cap = Number(v.capacity || 45);
  if (dir === "in" && before >= cap) {
    return logAi(`IN ignored: ${b.name || bayId} is full (${before}/${cap})`, "warn");
  }
  if (dir === "out" && before <= 0) {
    return logAi(`OUT ignored: ${b.name || bayId} is already empty.`, "warn");
  }
  const after = Math.max(0, Math.min(cap, before + (dir === "in" ? 1 : -1)));
  await setBaySeats(bayId, after, "AI");
  logAi(`${tag} -> ${b.name || bayId}: ${after} / ${cap}`, dir);
}

const aiCounter = new AIVisionCounter({
  videoEl: $("ai-video"),
  canvasEl: $("ai-canvas"),
  onStatus: (msg) => {
    if (!aiStatusEl) return;
    aiStatusEl.textContent = msg;
    aiStatusEl.className = `pill ${
      /error/i.test(msg) ? "status-FULL" : aiCounter.running ? "status-BOARDING" : "status-QUEUED"
    }`;
  },
  onCount: (n) => {
    const val = n === null ? "--" : String(n);
    if ($("ai-live-count")) $("ai-live-count").textContent = val;
    if ($("ai-live-count-2")) $("ai-live-count-2").textContent = val;
  },
  onStableCount: async (count) => {
    stableCount = count;
    if ($("ai-stable-count")) $("ai-stable-count").textContent = String(count);
    await applyStable();
  },
  onCross: async (dir) => {
    await applyCross(dir);
  },
  onTally: (ins, outs) => {
    if ($("ai-in-count")) $("ai-in-count").textContent = String(ins);
    if ($("ai-out-count")) $("ai-out-count").textContent = String(outs);
    if ($("ai-net-count")) {
      const net = ins - outs;
      $("ai-net-count").textContent = (net > 0 ? "+" : "") + net;
    }
  },
  onStopped: () => {
    stableCount = null;
    if ($("ai-stable-count")) $("ai-stable-count").textContent = "--";
    if (aiStartBtn) aiStartBtn.disabled = false;
    if (aiStopBtn) aiStopBtn.disabled = true;
    renderBays();
  }
});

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

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.textContent = "";
  const email = $("login-email").value.trim();
  const password = $("login-password").value;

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
    renderAiBayOptions();
    renderBays();
    renderKpis();
    updateAiTarget();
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
    updateAiTarget();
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

  onValue(ref(db, dbPath("trip_logs")), (snap) => {
    state.trip_logs = snap.val() || {};
    renderLogsTable();
    renderKpis();
    renderLogAnalytics();
  });
}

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

async function setBaySeats(bayId, targetSeats, source = null) {
  const bay = state.bays[bayId];
  if (!bay || !bay.vehicleId || bay.status === "OUT_OF_SERVICE") return;

  const vehicle = state.vehicles[bay.vehicleId] || {};
  const capacity = Number(vehicle.capacity || 45);
  const clamped = Math.max(0, Math.min(capacity, Math.round(Number(targetSeats))));

  let nextStatus = bay.status || "QUEUED";
  if (clamped >= capacity) {
    nextStatus = "FULL";
  } else if (clamped > 0 || nextStatus === "FULL") {
    nextStatus = "BOARDING";
  }

  const patch = {
    occupiedSeats: clamped,
    status: nextStatus,
    lastUpdated: Date.now()
  };
  if (source === "MANUAL") {
    patch.source = "MANUAL";
    if (!aiModeSelect || aiModeSelect.value === "count") {
      patch.manualLock = true;
    }
  } else if (source === "AI") {
    patch.source = "AI";
  }

  await update(ref(db, dbPath(`bays/${bayId}`)), patch);
}

async function setWaitingQueue(bayId, targetWaiting) {
  if (!state.bays[bayId] || !Number.isFinite(Number(targetWaiting))) return;
  const clamped = Math.max(0, Math.min(999, Math.round(Number(targetWaiting))));
  await update(ref(db, dbPath(`bays/${bayId}`)), {
    waitingQueue: clamped,
    lastUpdated: Date.now()
  });
}

function renderBays() {
  const activeEl = document.activeElement;
  const focusedInfo =
    activeEl &&
    baysGridEl.contains(activeEl) &&
    (activeEl.classList.contains("exact-seats-input") ||
      activeEl.classList.contains("exact-queue-input"))
      ? {
          bayId: activeEl.closest("[data-bay-id]")?.dataset.bayId,
          cls: activeEl.classList.contains("exact-seats-input")
            ? "exact-seats-input"
            : "exact-queue-input"
        }
      : null;

  const savedInputs = {};
  baysGridEl.querySelectorAll("[data-bay-id]").forEach((card) => {
    savedInputs[card.dataset.bayId] = {
      seats: card.querySelector(".exact-seats-input")?.value || "",
      queue: card.querySelector(".exact-queue-input")?.value || ""
    };
  });

  const bayEntries = Object.entries(state.bays || {}).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  if (!bayEntries.length) {
    baysGridEl.innerHTML = `<div class="card hint-text">No loading bays configured. Click "+ Add Bay".</div>`;
    return;
  }

  const routeOptions = (selected) => {
    const emptyOpt = `<option value="" ${!selected ? "selected" : ""}>Unassigned</option>`;
    const items = Object.entries(state.routes)
      .map(
        ([id, r]) =>
          `<option value="${escapeHtml(id)}" ${id === selected ? "selected" : ""}>${escapeHtml(r.name)}</option>`
      )
      .join("");
    return emptyOpt + items;
  };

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
      const waitingQueue = Number(bay.waitingQueue ?? 0);
      const status = bay.status || "QUEUED";

      const { origin } = getRouteTerminals(bay.routeId, route);
      const standby = getStandbyQueue(origin);
      const queueText = standby.length
        ? `Standby fleet: ${standby.map(([, v]) => v.unitLabel).join(", ")}`
        : `No standby buses at ${formatTerminalName(origin)}`;

      return `
        <div class="card ${aiBaySelect && aiBaySelect.value === bayId && aiCounter.running ? "ai-live" : ""}" data-bay-id="${escapeHtml(bayId)}">
          <div class="card-header">
            <div>
              <div class="card-title">${escapeHtml(bay.name || bayId)}</div>
              <div class="card-sub mono">Updated ${formatTime(bay.lastUpdated)} &middot; Source: ${escapeHtml(bay.source || "none")}${bay.manualLock ? " &middot; MANUAL LOCK" : ""}</div>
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
            <button class="btn btn-primary btn-sm" data-action="inc" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>+1</button>
            <input type="number" class="exact-seats-input" min="0" max="${capacity}" placeholder="Exact" style="width: 78px;" ${!vehicle ? "disabled" : ""} aria-label="Exact seats filled" />
            <button class="btn btn-sm" data-action="set-exact" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Set</button>
            <button class="btn btn-sm" data-action="reset-seats" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Clear</button>
            ${bay.manualLock ? `<button class="btn btn-success btn-sm" data-action="resume-ai" data-bay="${escapeHtml(bayId)}">Resume AI</button>` : ""}
          </div>

          <div class="control-row">
            <span class="hint-text">Waiting in queue:</span>
            <button class="btn btn-sm" data-action="q-dec" data-bay="${escapeHtml(bayId)}">-1</button>
            <b class="mono">${waitingQueue}</b>
            <button class="btn btn-sm" data-action="q-inc" data-bay="${escapeHtml(bayId)}">+1</button>
            <input type="number" class="exact-queue-input" min="0" max="999" placeholder="Queue" style="width: 78px;" aria-label="Exact commuters waiting in queue" />
            <button class="btn btn-sm" data-action="q-set" data-bay="${escapeHtml(bayId)}">Set</button>
          </div>

          <div class="control-row">
            <button class="btn btn-sm" data-action="status" data-status="QUEUED" data-bay="${escapeHtml(bayId)}">Standby</button>
            <button class="btn btn-success btn-sm" data-action="status" data-status="BOARDING" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Boarding</button>
            <button class="btn btn-warning btn-sm" data-action="status" data-status="FULL" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Full</button>
            <button class="btn btn-purple btn-sm" data-action="depart" data-bay="${escapeHtml(bayId)}" ${!vehicle ? "disabled" : ""}>Dispatch Bus</button>
            <button class="btn btn-danger btn-sm" data-action="status" data-status="OUT_OF_SERVICE" data-bay="${escapeHtml(bayId)}">Close Bay</button>
            <button class="btn btn-danger btn-sm" data-action="delete-bay" data-bay="${escapeHtml(bayId)}">Delete Bay</button>
          </div>
        </div>
      `;
    })
    .join("");

  baysGridEl.querySelectorAll("[data-bay-id]").forEach((card) => {
    const id = card.dataset.bayId;
    const saved = savedInputs[id];
    if (saved) {
      if (saved.seats) card.querySelector(".exact-seats-input").value = saved.seats;
      if (saved.queue) card.querySelector(".exact-queue-input").value = saved.queue;
    }
    const occ = Number(state.bays[id]?.occupiedSeats ?? 0);
    if (lastOcc[id] !== undefined && lastOcc[id] !== occ) {
      card.classList.add("flash");
    }
    lastOcc[id] = occ;
  });

  if (focusedInfo && focusedInfo.bayId) {
    const inp = baysGridEl.querySelector(
      `[data-bay-id="${focusedInfo.bayId}"] .${focusedInfo.cls}`
    );
    if (inp) {
      inp.focus();
      try {
        inp.setSelectionRange(inp.value.length, inp.value.length);
      } catch {}
    }
  }
}

if (addBayBtn) {
  addBayBtn.addEventListener("click", async () => {
    const nextNum =
      Math.max(
        0,
        ...Object.keys(state.bays || {}).map((k) => parseInt(k.replace(/\D/g, ""), 10) || 0)
      ) + 1;
    const bayId = `bay_${String(nextNum).padStart(2, "0")}`;
    await set(ref(db, dbPath(`bays/${bayId}`)), {
      name: `Bay ${String(nextNum).padStart(2, "0")}`,
      routeId: Object.keys(state.routes || {})[0] || "calamba_to_batangas",
      vehicleId: "",
      occupiedSeats: 0,
      waitingQueue: 0,
      status: "QUEUED",
      lastUpdated: Date.now()
    });
  });
}

function getTripProgressMetrics(trip, route) {
  const anchorTime = Number(trip.progressUpdatedAt || trip.departedAt);
  const anchorRemainingMins = Number(
    trip.liveRemainingMinutes ?? trip.etaMinutesAtDeparture ?? route?.etaMinutes ?? 60
  );
  const anchorProgress = Math.max(0, Math.min(1, Number(trip.progressPct ?? 0)));

  const elapsedMs = Math.max(0, Date.now() - anchorTime);
  const totalAnchorMs = anchorRemainingMins * 60 * 1000;
  const remainingMs = totalAnchorMs - elapsedMs;

  if (remainingMs <= 0) {
    return { pct: 100, text: "Arriving now" };
  }

  const intervalRatio = totalAnchorMs > 0 ? Math.min(1, elapsedMs / totalAnchorMs) : 1;
  const liveProgress = Math.min(0.99, anchorProgress + (1 - anchorProgress) * intervalRatio);
  const pct = Math.round(liveProgress * 100);

  const totalSec = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;

  return {
    pct,
    text: `${mins}m ${String(secs).padStart(2, "0")}s left`
  };
}

const SIDE_BUS_SVG = `
  <svg class="road-bus-svg" width="38" height="22" viewBox="0 0 40 24" fill="none" aria-hidden="true">
    <rect x="2" y="3" width="34" height="14" rx="4" fill="currentColor"/>
    <path d="M27 5.5h5.5a1.5 1.5 0 0 1 1.5 1.5v4h-7v-5.5Z" fill="#090c11" fill-opacity="0.78"/>
    <rect x="5" y="5.5" width="6" height="4.5" rx="1" fill="#090c11" fill-opacity="0.65"/>
    <rect x="12.5" y="5.5" width="6" height="4.5" rx="1" fill="#090c11" fill-opacity="0.65"/>
    <rect x="20" y="5.5" width="5.5" height="4.5" rx="1" fill="#090c11" fill-opacity="0.65"/>
    <rect x="34.5" y="12.5" width="2.5" height="2.2" rx="1" fill="#fef08a"/>
    <circle cx="10.5" cy="18" r="3.2" fill="#090c11" stroke="#e2e8f0" stroke-width="1.6"/>
    <circle cx="29" cy="18" r="3.2" fill="#090c11" stroke="#e2e8f0" stroke-width="1.6"/>
  </svg>
`;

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
      const fallbackTerminals = getRouteTerminals(trip.routeId, route);
      const originLabel = formatTerminalName(trip.originTerminal || fallbackTerminals.origin);
      const destLabel = formatTerminalName(trip.destTerminal || fallbackTerminals.dest);
      const isNorth =
        trip.routeId === "batangas_to_calamba" ||
        route.direction === "northbound" ||
        (trip.originTerminal || fallbackTerminals.origin) === "batangas";
      const metrics = getTripProgressMetrics(trip, route);
      const prog = (metrics.pct / 100).toFixed(4);

      return `
        <div class="card road-lane-card ${isNorth ? "is-northbound" : "is-southbound"}" data-road-trip="${escapeHtml(tripId)}">
          <div class="road-lane-top">
            <div>
              <div class="card-title-row">
                <span class="card-title">${escapeHtml(trip.vehicleLabel || "Bus")}</span>
                <span class="pill status-DEPARTED">On Road</span>
              </div>
              <div class="card-sub">
                ${escapeHtml(trip.routeName || route.name || "Route")} &middot; Left ${formatTime(trip.departedAt)} &middot; ${trip.passengers ?? 0} / ${trip.capacity ?? 45} pax
              </div>
            </div>
            <div class="road-lane-actions">
              <div class="road-eta-chip mono">
                <strong data-road-pct>${metrics.pct}%</strong>
                <span class="hint-text">&middot;</span>
                <span data-road-eta>${escapeHtml(metrics.text)}</span>
              </div>
              <button class="btn btn-success btn-sm" data-arrive-trip="${escapeHtml(tripId)}">
                Confirm Arrival at ${escapeHtml(destLabel)}
              </button>
            </div>
          </div>

          <div class="road-track ${metrics.pct >= 100 ? "is-arriving" : ""}" data-road-track style="--prog: ${prog};">
            <div class="road-dashes" aria-hidden="true"></div>
            <div class="road-fill" aria-hidden="true"></div>
            <div class="road-bus-marker" title="${escapeHtml(trip.vehicleLabel || "Bus")} (${metrics.pct}%)">
              ${SIDE_BUS_SVG}
            </div>
          </div>

          <div class="road-endpoints">
            <span class="road-endpoint"><i class="road-node node-start"></i>${escapeHtml(originLabel)}</span>
            <span class="road-endpoint">${escapeHtml(destLabel)}<i class="road-node node-end"></i></span>
          </div>
        </div>
      `;
    })
    .join("");
}

setInterval(() => {
  if (!enRouteListEl) return;
  enRouteListEl.querySelectorAll("[data-road-trip]").forEach((card) => {
    const tripId = card.dataset.roadTrip;
    const trip = state.en_route[tripId];
    if (!trip) return;
    const route = state.routes[trip.routeId] || {};
    const metrics = getTripProgressMetrics(trip, route);

    const track = card.querySelector("[data-road-track]");
    const pctEl = card.querySelector("[data-road-pct]");
    const etaEl = card.querySelector("[data-road-eta]");

    if (track) {
      track.style.setProperty("--prog", (metrics.pct / 100).toFixed(4));
      track.classList.toggle("is-arriving", metrics.pct >= 100);
    }
    if (pctEl) pctEl.textContent = `${metrics.pct}%`;
    if (etaEl) etaEl.textContent = metrics.text;
  });
}, 1000);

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
          manualLock: null,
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
        manualLock: null,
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
    await setBaySeats(bayId, Number(bay.occupiedSeats ?? 0) + 1, "MANUAL");
  } else if (action === "dec") {
    await setBaySeats(bayId, Number(bay.occupiedSeats ?? 0) - 1, "MANUAL");
  } else if (action === "set-exact") {
    const card = btn.closest("[data-bay-id]");
    const val = card?.querySelector(".exact-seats-input")?.value;
    if (val === "" || val == null) return;
    await setBaySeats(bayId, Number(val), "MANUAL");
    card.querySelector(".exact-seats-input").value = "";
  } else if (action === "reset-seats") {
    await setBaySeats(bayId, 0, "MANUAL");
  } else if (action === "resume-ai") {
    await update(ref(db, dbPath(`bays/${bayId}`)), { manualLock: null });
    await applyStable();
  } else if (action === "q-inc") {
    await setWaitingQueue(bayId, Number(bay.waitingQueue ?? 0) + 1);
  } else if (action === "q-dec") {
    await setWaitingQueue(bayId, Number(bay.waitingQueue ?? 0) - 1);
  } else if (action === "q-set") {
    const card = btn.closest("[data-bay-id]");
    const val = card?.querySelector(".exact-queue-input")?.value;
    if (val === "" || val == null) return;
    await setWaitingQueue(bayId, Number(val));
    card.querySelector(".exact-queue-input").value = "";
  } else if (action === "status") {
    await update(ref(db, dbPath(`bays/${bayId}`)), {
      status: btn.dataset.status,
      departedAt: null,
      etaMinutesAtDeparture: null,
      lastUpdated: Date.now()
    });
  } else if (action === "delete-bay") {
    if (!confirm(`Delete ${bay.name || bayId}?`)) return;
    const ops = [remove(ref(db, dbPath(`bays/${bayId}`)))];
    if (bay.vehicleId && state.vehicles[bay.vehicleId]) {
      const route = state.routes[bay.routeId] || {};
      const { origin } = getRouteTerminals(bay.routeId, route);
      ops.push(
        update(ref(db, dbPath(`vehicles/${bay.vehicleId}`)), {
          fleetStatus: "STANDBY",
          terminal: origin
        })
      );
    }
    await Promise.all(ops);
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
        manualLock: null,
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

function renderAiBayOptions() {
  if (!aiBaySelect) return;
  const currentVal = aiBaySelect.value;
  const bayEntries = Object.entries(state.bays || {}).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
  aiBaySelect.innerHTML = bayEntries
    .map(
      ([id, b]) =>
        `<option value="${escapeHtml(id)}" ${id === currentVal ? "selected" : ""}>${escapeHtml(b.name || id)}</option>`
    )
    .join("");
  if (currentVal && state.bays[currentVal]) {
    aiBaySelect.value = currentVal;
  }
}

function applyAiModeUi() {
  const isLine = aiModeSelect && aiModeSelect.value === "line";
  aiCounter.setMode(isLine ? "line" : "count");
  if ($("ai-line-controls")) $("ai-line-controls").classList.toggle("hidden", !isLine);
  if ($("ai-line-hint")) $("ai-line-hint").classList.toggle("hidden", !isLine);
  if ($("ai-stable-box")) $("ai-stable-box").classList.toggle("hidden", isLine);
  ["ai-tally-box", "ai-tally-box-out", "ai-tally-box-net"].forEach((id) => {
    if ($(id)) $(id).classList.toggle("hidden", !isLine);
  });
  if (!isLine) applyStable();
  updateAiTarget();
}

function applyTravelThreshold() {
  const pct = Number(aiTravelInput?.value || 25);
  aiCounter.travel = pct / 100;
  if (aiTravelLabel) aiTravelLabel.textContent = `${pct}%`;
}

if (aiModeSelect) aiModeSelect.addEventListener("change", applyAiModeUi);
if (aiBaySelect) {
  aiBaySelect.addEventListener("change", () => {
    updateAiTarget();
    renderBays();
    applyStable();
  });
}
if (aiAutoSync) aiAutoSync.addEventListener("change", applyStable);
if (aiQualitySelect) {
  aiQualitySelect.addEventListener("change", () => aiCounter.setQuality(Number(aiQualitySelect.value)));
}
if (aiDirectionSelect) {
  aiDirectionSelect.addEventListener("change", () => {
    aiCounter.inDirection = aiDirectionSelect.value;
    aiCounter.resetTracking();
  });
}
if (aiTravelInput) aiTravelInput.addEventListener("input", applyTravelThreshold);
if (aiResetTallyBtn) aiResetTallyBtn.addEventListener("click", () => aiCounter.resetTally());
if (aiTestInBtn) aiTestInBtn.addEventListener("click", () => applyCross("in"));
if (aiTestOutBtn) aiTestOutBtn.addEventListener("click", () => applyCross("out"));

aiStartBtn.addEventListener("click", async () => {
  aiStartBtn.disabled = true;
  try {
    await aiCounter.start();
    aiStopBtn.disabled = false;
    renderBays();
  } catch (err) {
    aiCounter.stop();
    if (aiStatusEl) {
      aiStatusEl.textContent = `Camera error: ${err.message}`;
      aiStatusEl.className = "pill status-FULL";
    }
    aiStartBtn.disabled = false;
    aiStopBtn.disabled = true;
  }
});

aiStopBtn.addEventListener("click", () => {
  aiCounter.stop();
  stableCount = null;
  if ($("ai-stable-count")) $("ai-stable-count").textContent = "--";
  aiStartBtn.disabled = false;
  aiStopBtn.disabled = true;
  renderBays();
});

applyAiModeUi();
applyTravelThreshold();
if (aiQualitySelect) aiCounter.setQuality(Number(aiQualitySelect.value || 480));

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

/* Vehicles CRUD */
vehicleForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = safeId($("veh-id").value);
  if (!id) return;
  const existing = state.vehicles[id] || {};
  await set(ref(db, dbPath(`vehicles/${id}`)), {
    unitLabel: $("veh-unit").value.trim(),
    plateNumber: $("veh-plate").value.trim(),
    capacity: Math.max(1, Number($("veh-cap").value || 45)),
    terminal: existing.terminal || "calamba",
    fleetStatus: existing.fleetStatus || "STANDBY",
    queueOrder: existing.queueOrder || Date.now()
  });
  vehicleForm.reset();
});

function renderVehiclesTable() {
  const entries = Object.entries(state.vehicles || {}).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
  if (!entries.length) {
    vehiclesTbody.innerHTML = `<tr><td colspan="5" class="hint-text">No vehicles configured yet.</td></tr>`;
    return;
  }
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
          <td>
            <button class="btn btn-sm" data-edit-veh="${escapeHtml(id)}">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-veh="${escapeHtml(id)}">Remove</button>
          </td>
        </tr>
      `
    )
    .join("");
}

vehiclesTbody.addEventListener("click", async (e) => {
  const editId = e.target.dataset.editVeh;
  if (editId && state.vehicles[editId]) {
    const v = state.vehicles[editId];
    $("veh-id").value = editId;
    $("veh-unit").value = v.unitLabel || "";
    $("veh-plate").value = v.plateNumber || "";
    $("veh-cap").value = v.capacity || 45;
    $("veh-unit").focus();
    return;
  }

  const delId = e.target.dataset.delVeh;
  if (!delId) return;
  if (!confirm(`Remove bus ${delId}?`)) return;

  const ops = [remove(ref(db, dbPath(`vehicles/${delId}`)))];
  for (const [bayId, b] of Object.entries(state.bays || {})) {
    if (b.vehicleId === delId) {
      ops.push(
        update(ref(db, dbPath(`bays/${bayId}`)), {
          vehicleId: "",
          occupiedSeats: 0,
          status: b.status === "OUT_OF_SERVICE" ? "OUT_OF_SERVICE" : "QUEUED",
          manualLock: null,
          lastUpdated: Date.now()
        })
      );
    }
  }
  await Promise.all(ops);
});

/* Routes CRUD */
routeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = safeId($("route-id").value);
  if (!id) return;
  const existing = state.routes[id] || {};
  await update(ref(db, dbPath(`routes/${id}`)), {
    ...existing,
    name: $("route-name").value.trim(),
    originLat: Number($("route-olat").value),
    originLng: Number($("route-olng").value),
    destLat: Number($("route-dlat").value),
    destLng: Number($("route-dlng").value)
  });
  routeForm.reset();
});

function renderRoutesTable() {
  const entries = Object.entries(state.routes || {}).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
  if (!entries.length) {
    routesTbody.innerHTML = `<tr><td colspan="5" class="hint-text">No routes configured yet.</td></tr>`;
    return;
  }
  routesTbody.innerHTML = entries
    .map(
      ([id, r]) => `
        <tr>
          <td class="mono">${escapeHtml(id)}</td>
          <td>${escapeHtml(r.name)}</td>
          <td class="mono">${r.etaMinutes ?? "--"} min</td>
          <td>${r.weatherTempC ?? "--"}&deg;C</td>
          <td>
            <button class="btn btn-sm" data-edit-route="${escapeHtml(id)}">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-route="${escapeHtml(id)}">Remove</button>
          </td>
        </tr>
      `
    )
    .join("");
}

routesTbody.addEventListener("click", async (e) => {
  const editId = e.target.dataset.editRoute;
  if (editId && state.routes[editId]) {
    const r = state.routes[editId];
    $("route-id").value = editId;
    $("route-name").value = r.name || "";
    $("route-olat").value = r.originLat ?? "";
    $("route-olng").value = r.originLng ?? "";
    $("route-dlat").value = r.destLat ?? "";
    $("route-dlng").value = r.destLng ?? "";
    $("route-name").focus();
    return;
  }

  const delId = e.target.dataset.delRoute;
  if (!delId) return;
  if (!confirm(`Remove route ${delId}?`)) return;

  const ops = [remove(ref(db, dbPath(`routes/${delId}`)))];
  for (const [bayId, b] of Object.entries(state.bays || {})) {
    if (b.routeId === delId) {
      ops.push(
        update(ref(db, dbPath(`bays/${bayId}`)), {
          routeId: "",
          lastUpdated: Date.now()
        })
      );
    }
  }
  await Promise.all(ops);
});

/* Trip Logs CRUD & CSV Export */
function resetLogForm() {
  if (!logForm) return;
  logForm.reset();
  if ($("log-id")) $("log-id").value = "";
  if (logCancelBtn) logCancelBtn.classList.add("hidden");
  if (logFormTitle) logFormTitle.textContent = "Add Trip Log (manual entry)";
}

if (logForm) {
  logForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const record = {
      departedAt: $("log-time").value ? new Date($("log-time").value).getTime() : Date.now(),
      bayName: $("log-bay").value.trim(),
      routeName: $("log-route").value.trim(),
      vehicleLabel: $("log-bus").value.trim(),
      passengers: Math.max(0, parseInt($("log-pax").value, 10) || 0),
      capacity: Math.max(1, parseInt($("log-cap").value, 10) || 45),
      etaMinutes: $("log-eta").value === "" ? 0 : Number($("log-eta").value),
      weather: $("log-weather").value.trim(),
      operatorEmail: auth.currentUser?.email || "dispatcher"
    };
    const editId = $("log-id").value;
    if (editId) {
      await update(ref(db, dbPath(`trip_logs/${editId}`)), record);
    } else {
      await push(ref(db, dbPath("trip_logs")), record);
    }
    resetLogForm();
  });
}

if (logCancelBtn) {
  logCancelBtn.addEventListener("click", resetLogForm);
}

function renderLogsTable() {
  const entries = Object.entries(state.trip_logs || {}).sort(
    ([, a], [, b]) => (b.departedAt || 0) - (a.departedAt || 0)
  );

  if (!entries.length) {
    logsTbody.innerHTML = `<tr><td colspan="8" class="hint-text">No trips dispatched yet.</td></tr>`;
    return;
  }

  logsTbody.innerHTML = entries
    .map(
      ([id, log]) => `
        <tr>
          <td class="mono">${new Date(log.departedAt).toLocaleString()}</td>
          <td>${escapeHtml(log.bayName)}</td>
          <td>${escapeHtml(log.routeName)}</td>
          <td>${escapeHtml(log.vehicleLabel)}</td>
          <td class="mono">${log.passengers ?? 0} / ${log.capacity ?? 45}</td>
          <td class="mono">${log.etaMinutes ?? "--"} min</td>
          <td>${escapeHtml(log.weather || "--")}</td>
          <td>
            <button class="btn btn-sm" data-edit-log="${escapeHtml(id)}">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-log="${escapeHtml(id)}">Delete</button>
          </td>
        </tr>
      `
    )
    .join("");
}

logsTbody.addEventListener("click", async (e) => {
  const editId = e.target.dataset.editLog;
  if (editId && state.trip_logs[editId]) {
    const l = state.trip_logs[editId];
    $("log-id").value = editId;
    $("log-time").value = l.departedAt ? toDatetimeLocal(l.departedAt) : "";
    $("log-bay").value = l.bayName || "";
    $("log-route").value = l.routeName || "";
    $("log-bus").value = l.vehicleLabel || "";
    $("log-pax").value = l.passengers ?? 0;
    $("log-cap").value = l.capacity ?? 45;
    $("log-eta").value = l.etaMinutes ?? "";
    $("log-weather").value = l.weather || "";
    if (logFormTitle) logFormTitle.textContent = "Edit Trip Log";
    if (logCancelBtn) logCancelBtn.classList.remove("hidden");
    $("log-bay").focus();
    return;
  }

  const delId = e.target.dataset.delLog;
  if (delId && confirm("Delete this trip log record?")) {
    await remove(ref(db, dbPath(`trip_logs/${delId}`)));
  }
});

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

/* =========================================================
   Dispatch Log Interactive Summary Charts (Bar + Trend + Donut)
   ========================================================= */
const LOG_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LOG_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LOG_PALETTE = ["#38bdf8", "#10b981", "#f59e0b", "#a78bfa", "#f472b6", "#94a3b8"];

const LOG_SVG_W = 760;
const LOG_CHART_LEFT = 54;
const LOG_CHART_RIGHT = 736;
const LOG_CHART_TOP = 24;
const LOG_CHART_BOTTOM = 262;
const LOG_CHART_W = LOG_CHART_RIGHT - LOG_CHART_LEFT;
const LOG_CHART_H = LOG_CHART_BOTTOM - LOG_CHART_TOP;
const LOG_DONUT_R = 64;
const LOG_DONUT_CIRC = 2 * Math.PI * LOG_DONUT_R;

let logChartMode = "passengers";
let logDonutMode = "route";
let logChartBuckets = [];
let logChartSlotW = 0;
let logDonutSlices = [];
let logDonutDefault = { label: "Total Pax", val: "0", sub: "0 trips" };

const logPeriodSelect = $("log-period-filter");
const logChartBox = $("logChartBox");
const logChartSvg = $("logChartSvg");
const logChartTooltip = $("logChartTooltip");
const logHoverBand = $("logHoverBand");

function logStartOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function logDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function logShortMonthDay(d) {
  return `${LOG_MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function isNorthboundTrip(log) {
  const rid = String(log.routeId || "").toLowerCase();
  const rname = String(log.routeName || "").toLowerCase();
  return rid === "batangas_to_calamba" || rname.startsWith("batangas");
}

function getLogsInPeriod(period) {
  const logs = Object.values(state.trip_logs || {});
  const now = new Date();
  const todayStart = logStartOfDay(now).getTime();
  const msPerDay = 86400000;
  const yesterdayStart = todayStart - msPerDay;
  const last7Start = todayStart - 6 * msPerDay;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  return logs.filter((l) => {
    const ts = Number(l.departedAt || 0);
    if (period === "all") return true;
    if (!ts) return false;
    if (period === "today") return ts >= todayStart;
    if (period === "yesterday") return ts >= yesterdayStart && ts < todayStart;
    if (period === "week") return ts >= last7Start;
    if (period === "month") return ts >= monthStart;
    return true;
  });
}

function computeNiceAxisMax(rawMax, floorVal = 4) {
  const steps = 4;
  const target = Math.max(rawMax, floorVal);
  const rough = target / steps;
  const niceSteps = [1, 2, 5, 10, 15, 20, 25, 40, 50, 75, 100, 150, 200, 250, 500];
  const step = niceSteps.find((s) => s >= rough) || Math.ceil(rough / 50) * 50;
  return step * steps;
}

function buildSmoothCurve(pts) {
  if (!pts || pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.min(LOG_CHART_BOTTOM, Math.max(LOG_CHART_TOP, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.min(LOG_CHART_BOTTOM, Math.max(LOG_CHART_TOP, p2.y - (p3.y - p1.y) / 6));
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildLogChartBuckets(period, logs) {
  const now = new Date();
  const todayStart = logStartOfDay(now);

  const makeBucket = (label, subLabel, fullTitle) => ({
    label,
    subLabel,
    fullTitle,
    pax: 0,
    cap: 0,
    empty: 0,
    trips: 0,
    southTrips: 0,
    northTrips: 0,
    southPax: 0,
    northPax: 0
  });

  const addLog = (b, l) => {
    const pax = Math.max(0, Number(l.passengers || 0));
    const cap = Math.max(pax, Number(l.capacity || 45));
    b.pax += pax;
    b.cap += cap;
    b.empty += Math.max(0, cap - pax);
    b.trips += 1;
    if (isNorthboundTrip(l)) {
      b.northTrips += 1;
      b.northPax += pax;
    } else {
      b.southTrips += 1;
      b.southPax += pax;
    }
  };

  if (logChartMode === "hours" || period === "today" || period === "yesterday") {
    const labels = ["12AM", "3AM", "6AM", "9AM", "12PM", "3PM", "6PM", "9PM"];
    const ranges = [
      "12:00 AM - 2:59 AM", "3:00 AM - 5:59 AM", "6:00 AM - 8:59 AM", "9:00 AM - 11:59 AM",
      "12:00 PM - 2:59 PM", "3:00 PM - 5:59 PM", "6:00 PM - 8:59 PM", "9:00 PM - 11:59 PM"
    ];
    const buckets = labels.map((lbl, i) => makeBucket(lbl, "", ranges[i]));
    logs.forEach((l) => {
      const d = new Date(Number(l.departedAt || Date.now()));
      const idx = Math.min(7, Math.max(0, Math.floor(d.getHours() / 3)));
      addLog(buckets[idx], l);
    });
    return {
      buckets,
      subtitle:
        logChartMode === "hours"
          ? "Passenger demand across 3-hour departure windows"
          : `${logChartMode === "passengers" ? "Passengers boarded vs open seats" : "Southbound vs Northbound departures"} by 3-hour window`
    };
  }

  if (period === "week") {
    const buckets = [];
    const keyMap = {};
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(todayStart.getTime() - offset * 86400000);
      keyMap[logDateKey(d)] = buckets.length;
      buckets.push(
        makeBucket(
          offset === 0 ? "Today" : LOG_DAYS[d.getDay()],
          logShortMonthDay(d),
          `${LOG_DAYS[d.getDay()]}, ${logShortMonthDay(d)}, ${d.getFullYear()}`
        )
      );
    }
    logs.forEach((l) => {
      const idx = keyMap[logDateKey(new Date(Number(l.departedAt || Date.now())))];
      if (idx !== undefined) addLog(buckets[idx], l);
    });
    return {
      buckets,
      subtitle: `${logChartMode === "passengers" ? "Passengers boarded vs open seats" : "Southbound vs Northbound trips"} (${buckets[0].subLabel} to ${buckets[6].subLabel})`
    };
  }

  if (period === "month") {
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const ranges = [[1, 5], [6, 10], [11, 15], [16, 20], [21, 25], [26, daysInMonth]];
    const mShort = LOG_MONTHS[now.getMonth()];
    const buckets = ranges.map(([s, e]) =>
      makeBucket(`${mShort} ${s}-${e}`, "", `${mShort} ${s} - ${mShort} ${e}, ${now.getFullYear()}`)
    );
    logs.forEach((l) => {
      const d = new Date(Number(l.departedAt || Date.now()));
      const idx = Math.min(5, Math.floor((d.getDate() - 1) / 5));
      addLog(buckets[idx], l);
    });
    return {
      buckets,
      subtitle: `${logChartMode === "passengers" ? "Passengers boarded vs open seats" : "Route dispatch mix"} across ${mShort} ${now.getFullYear()}`
    };
  }

  let earliestMs = todayStart.getTime() - 6 * 86400000;
  logs.forEach((l) => {
    const ts = Number(l.departedAt || 0);
    if (ts > 0 && ts < earliestMs) earliestMs = logStartOfDay(new Date(ts)).getTime();
  });
  const endMs = todayStart.getTime() + 86400000 - 1;
  const bucketCount = 7;
  const span = Math.max(86400000, endMs - earliestMs + 1) / bucketCount;
  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    const bStart = new Date(earliestMs + i * span);
    const bEnd = new Date(Math.min(endMs, earliestMs + (i + 1) * span - 1));
    buckets.push(
      makeBucket(
        logShortMonthDay(bStart),
        i === bucketCount - 1 ? "Today" : "",
        `${logShortMonthDay(bStart)} - ${logShortMonthDay(bEnd)}, ${bEnd.getFullYear()}`
      )
    );
  }
  logs.forEach((l) => {
    const ts = Number(l.departedAt || Date.now());
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ts - earliestMs) / span)));
    addLog(buckets[idx], l);
  });
  return {
    buckets,
    subtitle: `${logChartMode === "passengers" ? "All-time passengers vs open seats" : "All-time route dispatch mix"} (${logShortMonthDay(new Date(earliestMs))} - ${logShortMonthDay(now)})`
  };
}

function renderMainLogChart(period, logs) {
  if (!logChartSvg) return;
  const { buckets, subtitle } = buildLogChartBuckets(period, logs);
  logChartBuckets = buckets;
  if ($("log-chart-subtitle")) $("log-chart-subtitle").textContent = subtitle;

  let rawMax = 0;
  buckets.forEach((b) => {
    if (logChartMode === "passengers") rawMax = Math.max(rawMax, b.pax, b.empty);
    else if (logChartMode === "routes") rawMax = Math.max(rawMax, b.trips);
    else rawMax = Math.max(rawMax, b.pax);
  });
  const maxVal = computeNiceAxisMax(rawMax, logChartMode === "routes" ? 4 : 40);

  const legendEl = $("logChartLegend");
  if (legendEl) {
    if (logChartMode === "passengers") {
      legendEl.innerHTML = `
        <span class="log-legend-item"><span class="log-legend-dot" style="background:#38bdf8;"></span> Passengers</span>
        <span class="log-legend-item"><span class="log-legend-dot" style="background:#f59e0b;"></span> Open Seats</span>
        <span class="log-legend-item"><span class="log-legend-line"></span> Passenger Trend</span>
      `;
    } else if (logChartMode === "routes") {
      legendEl.innerHTML = `
        <span class="log-legend-item"><span class="log-legend-dot" style="background:#38bdf8;"></span> Southbound</span>
        <span class="log-legend-item"><span class="log-legend-dot" style="background:#10b981;"></span> Northbound</span>
        <span class="log-legend-item"><span class="log-legend-line"></span> Total Trips</span>
      `;
    } else {
      legendEl.innerHTML = `
        <span class="log-legend-item"><span class="log-legend-dot" style="background:#10b981;"></span> Passengers per 3-Hr Window</span>
        <span class="log-legend-item"><span class="log-legend-line"></span> Demand Curve</span>
      `;
    }
  }

  let peakVal = 0;
  let peakLbl = "--";
  let sumPax = 0;
  let sumTrips = 0;
  buckets.forEach((b) => {
    sumPax += b.pax;
    sumTrips += b.trips;
    const metric = logChartMode === "routes" ? b.trips : b.pax;
    if (metric > peakVal) {
      peakVal = metric;
      peakLbl = b.label;
    }
  });

  if ($("logPeakStat")) {
    $("logPeakStat").textContent =
      peakVal > 0
        ? logChartMode === "routes"
          ? `${peakVal} trip${peakVal === 1 ? "" : "s"} (${peakLbl})`
          : `${peakVal} pax (${peakLbl})`
        : "--";
  }
  if ($("logAvgStat")) {
    const avgPax = sumTrips > 0 ? Math.round(sumPax / sumTrips) : 0;
    $("logAvgStat").textContent = `${avgPax} pax`;
  }

  let gridHtml = "";
  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const y = (LOG_CHART_BOTTOM - ratio * LOG_CHART_H).toFixed(1);
    const val = Math.round(ratio * maxVal);
    gridHtml += `
      <line x1="${LOG_CHART_LEFT}" y1="${y}" x2="${LOG_CHART_RIGHT}" y2="${y}" class="${i === 0 ? "log-axis-baseline" : "log-grid-line"}"/>
      <text x="${LOG_CHART_LEFT - 10}" y="${Number(y) + 4}" class="log-axis-y">${val}</text>
    `;
  }
  $("logGridGroup").innerHTML = gridHtml;

  const count = buckets.length;
  const slotW = LOG_CHART_W / Math.max(1, count);
  logChartSlotW = slotW;

  let barsHtml = "";
  let xHtml = "";
  let dotsHtml = "";
  const trendPts = [];

  buckets.forEach((b, i) => {
    const cx = LOG_CHART_LEFT + slotW * (i + 0.5);

    if (logChartMode === "passengers") {
      const barW = Math.min(26, Math.max(10, slotW * 0.32));
      const gap = 4;
      const hPax = Math.max(b.pax > 0 ? 3 : 0, (b.pax / maxVal) * LOG_CHART_H);
      const hEmp = Math.max(b.empty > 0 ? 3 : 0, (b.empty / maxVal) * LOG_CHART_H);
      const xPax = cx - barW - gap / 2;
      const xEmp = cx + gap / 2;

      if (hPax > 0) {
        barsHtml += `<rect x="${xPax.toFixed(1)}" y="${(LOG_CHART_BOTTOM - hPax).toFixed(1)}" width="${barW.toFixed(1)}" height="${hPax.toFixed(1)}" rx="4" fill="url(#logBarBlue)"/>`;
      }
      if (hEmp > 0) {
        barsHtml += `<rect x="${xEmp.toFixed(1)}" y="${(LOG_CHART_BOTTOM - hEmp).toFixed(1)}" width="${barW.toFixed(1)}" height="${hEmp.toFixed(1)}" rx="4" fill="url(#logBarAmber)"/>`;
      }
      trendPts.push({ x: cx, y: LOG_CHART_BOTTOM - (b.pax / maxVal) * LOG_CHART_H });
    } else if (logChartMode === "routes") {
      const barW = Math.min(36, Math.max(14, slotW * 0.44));
      const hSouth = (b.southTrips / maxVal) * LOG_CHART_H;
      const hNorth = (b.northTrips / maxVal) * LOG_CHART_H;
      const xBar = cx - barW / 2;
      const ySouth = LOG_CHART_BOTTOM - hSouth;
      const yNorth = ySouth - hNorth;

      if (hSouth > 0) {
        barsHtml += `<rect x="${xBar.toFixed(1)}" y="${ySouth.toFixed(1)}" width="${barW.toFixed(1)}" height="${hSouth.toFixed(1)}" rx="3" fill="url(#logBarBlue)"/>`;
      }
      if (hNorth > 0) {
        barsHtml += `<rect x="${xBar.toFixed(1)}" y="${yNorth.toFixed(1)}" width="${barW.toFixed(1)}" height="${hNorth.toFixed(1)}" rx="3" fill="url(#logBarGreen)"/>`;
      }
      trendPts.push({ x: cx, y: LOG_CHART_BOTTOM - (b.trips / maxVal) * LOG_CHART_H });
    } else {
      const barW = Math.min(34, Math.max(14, slotW * 0.44));
      const hPax = Math.max(b.pax > 0 ? 3 : 0, (b.pax / maxVal) * LOG_CHART_H);
      const xBar = cx - barW / 2;
      if (hPax > 0) {
        barsHtml += `<rect x="${xBar.toFixed(1)}" y="${(LOG_CHART_BOTTOM - hPax).toFixed(1)}" width="${barW.toFixed(1)}" height="${hPax.toFixed(1)}" rx="4" fill="url(#logBarGreen)"/>`;
      }
      trendPts.push({ x: cx, y: LOG_CHART_BOTTOM - (b.pax / maxVal) * LOG_CHART_H });
    }

    const pt = trendPts[i];
    dotsHtml += `<circle class="log-chart-dot" data-idx="${i}" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6"/>`;
    xHtml += `<text x="${cx.toFixed(1)}" y="${LOG_CHART_BOTTOM + 20}" class="log-axis-x">${escapeHtml(b.label)}</text>`;
    if (b.subLabel) {
      xHtml += `<text x="${cx.toFixed(1)}" y="${LOG_CHART_BOTTOM + 35}" class="log-axis-x-sub">${escapeHtml(b.subLabel)}</text>`;
    }
  });

  const linePath = buildSmoothCurve(trendPts);
  const areaPath =
    trendPts.length > 1
      ? `${linePath} L${trendPts[trendPts.length - 1].x.toFixed(1)},${LOG_CHART_BOTTOM} L${trendPts[0].x.toFixed(1)},${LOG_CHART_BOTTOM} Z`
      : "";

  $("logBarsGroup").innerHTML = barsHtml;
  $("logTrendLine").setAttribute("d", linePath);
  $("logTrendArea").setAttribute("d", areaPath);
  $("logDotsGroup").innerHTML = dotsHtml;
  $("logXAxisGroup").innerHTML = xHtml;
  clearLogChartHover();
}

function logClientToSvgX(clientX, clientY) {
  const ctm = logChartSvg.getScreenCTM();
  if (!ctm) {
    const rect = logChartSvg.getBoundingClientRect();
    return ((clientX - rect.left) / Math.max(1, rect.width)) * LOG_SVG_W;
  }
  const pt = logChartSvg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  return pt.matrixTransform(ctm.inverse()).x;
}

function logSvgToBox(svgX, svgY) {
  const ctm = logChartSvg.getScreenCTM();
  const wrapRect = logChartBox.getBoundingClientRect();
  if (!ctm) return { x: (svgX / LOG_SVG_W) * wrapRect.width, y: 12 };
  const pt = logChartSvg.createSVGPoint();
  pt.x = svgX;
  pt.y = svgY;
  const scr = pt.matrixTransform(ctm);
  return { x: scr.x - wrapRect.left, y: scr.y - wrapRect.top };
}

function clearLogChartHover() {
  if (logHoverBand) logHoverBand.style.display = "none";
  if (logChartTooltip) logChartTooltip.style.display = "none";
  document.querySelectorAll("#logDotsGroup .log-chart-dot").forEach((d) => d.setAttribute("r", "3.6"));
}

function handleLogChartPointer(clientX, clientY) {
  const count = logChartBuckets.length;
  if (!count || !logChartBox || !logChartTooltip || !logHoverBand) return;

  const svgX = logClientToSvgX(clientX, clientY);
  const clampedX = Math.max(LOG_CHART_LEFT, Math.min(svgX, LOG_CHART_RIGHT - 0.1));
  const idx = Math.min(count - 1, Math.max(0, Math.floor((clampedX - LOG_CHART_LEFT) / logChartSlotW)));
  const b = logChartBuckets[idx];
  if (!b) return;

  const bandX = LOG_CHART_LEFT + idx * logChartSlotW;
  const cx = bandX + logChartSlotW / 2;
  logHoverBand.setAttribute("x", bandX.toFixed(1));
  logHoverBand.setAttribute("width", logChartSlotW.toFixed(1));
  logHoverBand.style.display = "block";

  document.querySelectorAll("#logDotsGroup .log-chart-dot").forEach((d) => {
    d.setAttribute("r", Number(d.dataset.idx) === idx ? "5.8" : "3.6");
  });

  const loadPct = b.cap > 0 ? Math.round((b.pax / b.cap) * 100) : 0;
  $("logTtTitle").textContent = b.fullTitle;
  $("logTtRows").innerHTML = `
    <div><span style="color:#38bdf8;">Passengers:</span> <strong>${b.pax}</strong> &bull; <span style="color:#fbbf24;">Open:</span> <strong>${b.empty}</strong> (${loadPct}%)</div>
    <div>Southbound: <strong>${b.southTrips}</strong> (${b.southPax} pax) &bull; Northbound: <strong>${b.northTrips}</strong> (${b.northPax} pax)</div>
    <div class="log-tt-sub">Total Departures: ${b.trips} trip${b.trips === 1 ? "" : "s"}</div>
  `;

  logChartTooltip.style.display = "block";
  const pos = logSvgToBox(cx, LOG_CHART_TOP + 12);
  const halfW = (logChartTooltip.offsetWidth || 180) / 2;
  const safeLeft = Math.min(
    Math.max(pos.x, halfW + 8),
    Math.max(halfW + 8, logChartBox.clientWidth - halfW - 8)
  );
  logChartTooltip.style.left = `${safeLeft}px`;
  logChartTooltip.style.top = "8px";
}

function setLogDonutCenter(label, val, sub) {
  if ($("logDonutCenterLabel")) $("logDonutCenterLabel").textContent = label;
  if ($("logDonutCenterVal")) $("logDonutCenterVal").textContent = val;
  if ($("logDonutCenterSub")) $("logDonutCenterSub").textContent = sub;
}

function highlightLogDonut(index) {
  document.querySelectorAll("#logDonutSlicesGroup .log-donut-slice").forEach((el) => {
    const isHit = Number(el.dataset.idx) === index;
    el.style.strokeWidth = isHit ? "24" : "20";
    el.style.opacity = index === -1 || isHit ? "1" : "0.4";
  });
  document.querySelectorAll("#logDonutLegendList .log-donut-legend-row").forEach((el) => {
    el.classList.toggle("highlighted", Number(el.dataset.idx) === index);
  });

  if (index >= 0 && logDonutSlices[index]) {
    const s = logDonutSlices[index];
    setLogDonutCenter(s.label, `${s.value} pax`, `${s.pct}% · ${s.trips} trip${s.trips === 1 ? "" : "s"}`);
  } else {
    setLogDonutCenter(logDonutDefault.label, logDonutDefault.val, logDonutDefault.sub);
  }
}

function renderLogDonut(period, logs) {
  const slicesGroup = $("logDonutSlicesGroup");
  const legendEl = $("logDonutLegendList");
  if (!slicesGroup || !legendEl) return;

  const periodText = logPeriodSelect?.selectedOptions[0]?.textContent || "Selected Period";
  if ($("log-donut-note")) $("log-donut-note").textContent = `${periodText} share (hover slices)`;

  let totalPax = 0;
  let totalCap = 0;
  let etaSum = 0;
  let etaCnt = 0;
  let highLoadTrips = 0;
  const groups = new Map();

  logs.forEach((l) => {
    const pax = Math.max(0, Number(l.passengers || 0));
    const cap = Math.max(pax, Number(l.capacity || 45));
    const eta = Number(l.etaMinutes);
    totalPax += pax;
    totalCap += cap;
    if (Number.isFinite(eta) && eta > 0) {
      etaSum += eta;
      etaCnt += 1;
    }
    if (cap > 0 && pax / cap >= 0.85) highLoadTrips += 1;

    let key = "Unassigned";
    if (logDonutMode === "route") {
      key = l.routeName || "Unassigned Route";
    } else if (logDonutMode === "bay") {
      key = l.bayName || "Unassigned Bay";
    } else {
      key = String(l.vehicleLabel || "Unknown Bus").split("(")[0].trim() || "Unknown Bus";
    }

    const cur = groups.get(key) || { label: key, value: 0, trips: 0 };
    cur.value += pax;
    cur.trips += 1;
    groups.set(key, cur);
  });

  const utilPct = totalCap > 0 ? Math.round((totalPax / totalCap) * 100) : 0;
  if ($("logUtilRate")) $("logUtilRate").textContent = `${utilPct}%`;
  if ($("logUtilBar")) $("logUtilBar").style.width = `${utilPct}%`;
  if ($("logUtilEta")) $("logUtilEta").textContent = etaCnt > 0 ? `${Math.round(etaSum / etaCnt)} min` : "-- min";
  if ($("logUtilFull")) $("logUtilFull").textContent = `${highLoadTrips} of ${logs.length}`;

  let sorted = [...groups.values()].sort((a, b) => b.value - a.value);
  if (sorted.length > 5) {
    const top = sorted.slice(0, 4);
    const rest = sorted.slice(4).reduce(
      (acc, item) => ({ label: "Others", value: acc.value + item.value, trips: acc.trips + item.trips }),
      { label: "Others", value: 0, trips: 0 }
    );
    sorted = [...top, rest];
  }

  const sliceSum = sorted.reduce((acc, s) => acc + s.value, 0);
  logDonutSlices = sorted.map((s, idx) => ({
    ...s,
    color:
      logDonutMode === "route" && s.label.toLowerCase().startsWith("batangas")
        ? "#10b981"
        : logDonutMode === "route" && s.label.toLowerCase().startsWith("calamba")
        ? "#38bdf8"
        : LOG_PALETTE[idx % LOG_PALETTE.length],
    pct: sliceSum > 0 ? Math.round((s.value / sliceSum) * 100) : 0
  }));

  logDonutDefault = {
    label: "Total Pax",
    val: String(totalPax),
    sub: `${logs.length} trip${logs.length === 1 ? "" : "s"}`
  };

  let offset = 0;
  let svgHtml = "";
  if (sliceSum > 0) {
    logDonutSlices.forEach((s, idx) => {
      if (s.value <= 0) return;
      const frac = s.value / sliceSum;
      const len = frac * LOG_DONUT_CIRC;
      const gap = frac < 0.999 ? 2.5 : 0;
      const drawLen = Math.max(2, len - gap);
      svgHtml += `
        <circle
          class="log-donut-slice"
          data-idx="${idx}"
          cx="90"
          cy="90"
          r="${LOG_DONUT_R}"
          fill="none"
          stroke="${s.color}"
          stroke-width="20"
          stroke-dasharray="${drawLen.toFixed(2)} ${(LOG_DONUT_CIRC - drawLen).toFixed(2)}"
          stroke-dashoffset="${(-offset).toFixed(2)}"
        ></circle>
      `;
      offset += len;
    });
  }
  slicesGroup.innerHTML = svgHtml;

  legendEl.innerHTML =
    logDonutSlices
      .map(
        (s, idx) => `
          <div class="log-donut-legend-row" data-idx="${idx}">
            <span class="log-donut-legend-left">
              <span class="log-legend-dot" style="background:${s.color};"></span>
              <span class="log-donut-name">${escapeHtml(s.label)}</span>
            </span>
            <span class="log-donut-legend-right mono">
              <strong>${s.value}</strong>
              <span class="log-donut-pct">${s.pct}%</span>
            </span>
          </div>
        `
      )
      .join("") || `<div class="hint-text">No trips recorded in this period.</div>`;

  slicesGroup.querySelectorAll(".log-donut-slice").forEach((el) => {
    const idx = Number(el.dataset.idx);
    el.addEventListener("mouseenter", () => highlightLogDonut(idx));
    el.addEventListener("mouseleave", () => highlightLogDonut(-1));
    el.addEventListener("click", () => highlightLogDonut(idx));
  });

  legendEl.querySelectorAll(".log-donut-legend-row").forEach((el) => {
    const idx = Number(el.dataset.idx);
    el.addEventListener("mouseenter", () => highlightLogDonut(idx));
    el.addEventListener("mouseleave", () => highlightLogDonut(-1));
    el.addEventListener("click", () => highlightLogDonut(idx));
  });

  highlightLogDonut(-1);
}

function renderLogAnalytics() {
  const period = logPeriodSelect?.value || "week";
  const logs = getLogsInPeriod(period);
  renderMainLogChart(period, logs);
  renderLogDonut(period, logs);
}

if (logPeriodSelect) {
  logPeriodSelect.addEventListener("change", renderLogAnalytics);
}

document.querySelectorAll("[data-log-chart-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    logChartMode = btn.dataset.logChartMode;
    document.querySelectorAll("[data-log-chart-mode]").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderLogAnalytics();
  });
});

document.querySelectorAll("[data-log-donut-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    logDonutMode = btn.dataset.logDonutMode;
    document.querySelectorAll("[data-log-donut-mode]").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderLogAnalytics();
  });
});

if (logChartBox) {
  logChartBox.addEventListener("mousemove", (e) => handleLogChartPointer(e.clientX, e.clientY));
  logChartBox.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches[0]) handleLogChartPointer(e.touches[0].clientX, e.touches[0].clientY);
    },
    { passive: true }
  );
  logChartBox.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches[0]) handleLogChartPointer(e.touches[0].clientX, e.touches[0].clientY);
    },
    { passive: true }
  );
  logChartBox.addEventListener("mouseleave", clearLogChartHover);
}

renderLogAnalytics();