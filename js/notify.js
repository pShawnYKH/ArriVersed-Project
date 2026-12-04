let swRegistration = null;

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
  return Notification.permission; // "default", "granted", or "denied"
}

export async function enableNotifications() {
  await initNotifications();

  // Warm up audio chime on the user's tap (required by mobile browsers)
  playAlertChime();

  if (!("Notification" in window)) {
    showInAppToast("In-App Alerts Active", "Your browser will show live on-screen alerts and sound.", "info");
    return "in-app-only";
  }

  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    await sendTransitNotification({
      title: "ArriVersed Alerts Enabled",
      body: "You will be notified of terminal advisories, boarding updates, and low seats.",
      tag: "arriversed-welcome",
      level: "info"
    });
  } else {
    showInAppToast("System Alerts Blocked", "Using on-screen alerts instead. You can enable browser notifications anytime.", "warning");
  }
  return permission;
}

export async function sendTransitNotification({ title, body, tag = "arriversed-alert", level = "info" }) {
  // 1. Always show mobile-friendly in-app banner + sound + phone vibration
  showInAppToast(title, body, level);
  playAlertChime();
  if (navigator.vibrate) {
    navigator.vibrate([180, 80, 180]);
  }

  // 2. Fire native OS notification (works on Android Chrome via SW and on Desktop)
  if (!("Notification" in window) || Notification.permission !== "granted") return;

  const uniqueTag = `${tag}-${Date.now()}`;
  const options = {
    body,
    tag: uniqueTag,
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
    new Notification(title, { body, tag: uniqueTag });
  } catch (err) {
    console.warn("Direct Notification API unavailable on this device:", err);
  }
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
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch {
    // Ignore autoplay blocks prior to user interaction
  }
}

function showInAppToast(title, body, level = "info") {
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

  const borderColors = {
    info: "#38bdf8",
    warning: "#f59e0b",
    urgent: "#ef4444"
  };

  const toast = document.createElement("div");
  Object.assign(toast.style, {
    background: "#1e293b",
    color: "#f8fafc",
    border: `1px solid ${borderColors[level] || "#38bdf8"}`,
    borderLeft: `4px solid ${borderColors[level] || "#38bdf8"}`,
    borderRadius: "10px",
    padding: "12px 14px",
    boxShadow: "0 10px 25px rgba(0,0,0,0.45)",
    pointerEvents: "auto",
    fontFamily: "inherit"
  });

  const titleEl = document.createElement("div");
  titleEl.textContent = title;
  Object.assign(titleEl.style, { fontWeight: "700", fontSize: "0.92rem", marginBottom: "3px" });

  const bodyEl = document.createElement("div");
  bodyEl.textContent = body;
  Object.assign(bodyEl.style, { fontSize: "0.84rem", color: "#cbd5e1", lineHeight: "1.35" });

  toast.appendChild(titleEl);
  toast.appendChild(bodyEl);
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = "opacity 0.3s ease";
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 320);
  }, 6000);
}