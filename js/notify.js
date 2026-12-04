let swRegistration = null;
const iconCache = new Map();

const THEME_MAP = {
  boarding: { color: "#10b981", label: "GO" },
  info: { color: "#38bdf8", label: "AV" },
  warning: { color: "#f59e0b", label: "!" },
  urgent: { color: "#ef4444", label: "!!" }
};

function getColoredIconDataUrl(color = "#38bdf8", label = "AV") {
  const cacheKey = `${color}-${label}`;
  if (iconCache.has(cacheKey)) return iconCache.get(cacheKey);

  try {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#090c11";
    ctx.fillRect(0, 0, 128, 128);

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(10, 10, 108, 108, 24);
    ctx.fill();

    ctx.fillStyle = "#090c11";
    ctx.font = "800 44px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 64, 67);

    const url = canvas.toDataURL("image/png");
    iconCache.set(cacheKey, url);
    return url;
  } catch {
    return undefined;
  }
}

export async function initNotifications() {
  if ("serviceWorker" in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register("/sw.js");
    } catch (err) {
      console.warn("Service Worker registration failed:", err);
    }
  }
}

export function getNotificationStatus() {
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission;
}

export async function enableNotifications({ silentWelcome = false } = {}) {
  await initNotifications();
  playAlertChime();

  if (!("Notification" in window)) {
    showInAppToast("On-Screen Alerts Ready", "Updates will appear here with sound.", "info");
    return "in-app-only";
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }

  if (permission === "granted" && !silentWelcome) {
    await sendTransitNotification({
      title: "Alerts Turned On",
      body: "Tap 'Notify me' on any bay or bus to follow only the trips you need.",
      tag: "arriversed-welcome",
      level: "boarding"
    });
  } else if (permission === "denied") {
    showInAppToast("Browser Alerts Blocked", "Using on-screen alerts while this page is open.", "warning");
  }
  return permission;
}

export async function sendTransitNotification({
  title,
  body,
  tag = "arriversed-alert",
  level = "info",
  color = null
}) {
  const theme = THEME_MAP[level] || THEME_MAP.info;
  const accentColor = color || theme.color;

  showInAppToast(title, body, level, accentColor);
  playAlertChime();
  if (navigator.vibrate) {
    navigator.vibrate(level === "urgent" ? [250, 90, 250, 90, 250] : [180, 80, 180]);
  }

  if (!("Notification" in window) || Notification.permission !== "granted") return;

  const uniqueTag = `${tag}-${Date.now()}`;
  const icon = getColoredIconDataUrl(accentColor, theme.label);
  const options = {
    body,
    tag: uniqueTag,
    icon,
    renotify: true,
    silent: false,
    vibrate: [200, 100, 200]
  };

  try {
    if ("serviceWorker" in navigator) {
      const reg = (await navigator.serviceWorker.ready) || swRegistration;
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(title, options);
        return;
      }
    }
  } catch (err) {
    console.warn("SW notification fallback:", err);
  }

  try {
    new Notification(title, { body, tag: uniqueTag, icon });
  } catch (err) {
    console.warn("Direct Notification API unavailable:", err);
  }
}

export function showQuickToast(title, body, level = "info") {
  const theme = THEME_MAP[level] || THEME_MAP.info;
  showInAppToast(title, body, level, theme.color);
}

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.07, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // Ignore autoplay restrictions before user tap
  }
}

function showInAppToast(title, body, level = "info", customColor = null) {
  let container = document.getElementById("av-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "av-toast-container";
    Object.assign(container.style, {
      position: "fixed",
      bottom: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      width: "min(92vw, 420px)",
      zIndex: "9999",
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      pointerEvents: "none"
    });
    document.body.appendChild(container);
  }

  const accent = customColor || (THEME_MAP[level] || THEME_MAP.info).color;

  const toast = document.createElement("div");
  Object.assign(toast.style, {
    background: "#11161f",
    color: "#f3f6fb",
    border: `1px solid ${accent}66`,
    borderLeft: `4px solid ${accent}`,
    borderRadius: "12px",
    padding: "12px 14px",
    boxShadow: "0 14px 30px rgba(0, 0, 0, 0.5)",
    pointerEvents: "auto",
    fontFamily: "inherit"
  });

  const titleEl = document.createElement("div");
  titleEl.textContent = title;
  Object.assign(titleEl.style, {
    fontWeight: "700",
    fontSize: "0.88rem",
    color: accent,
    marginBottom: "2px"
  });

  const bodyEl = document.createElement("div");
  bodyEl.textContent = body;
  Object.assign(bodyEl.style, {
    fontSize: "0.82rem",
    color: "#cbd5e1",
    lineHeight: "1.35"
  });

  toast.appendChild(titleEl);
  toast.appendChild(bodyEl);
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = "opacity 0.28s ease";
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 300);
  }, 5500);
}