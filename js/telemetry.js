import { ref, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { db, dbPath, TOMTOM_API_KEY } from "./firebase-init.js";

const WMO_CODES = {
  0: "Clear Sky",
  1: "Mainly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Foggy",
  48: "Rime Fog",
  51: "Light Drizzle",
  53: "Moderate Drizzle",
  55: "Dense Drizzle",
  61: "Slight Rain",
  63: "Moderate Rain",
  65: "Heavy Rain",
  80: "Rain Showers",
  81: "Moderate Showers",
  82: "Violent Showers",
  95: "Thunderstorm",
  96: "Thunderstorm w/ Hail"
};

function decodeWeather(code) {
  return WMO_CODES[code] || `Weather Code ${code}`;
}

async function fetchOpenMeteo(lat, lng) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,weather_code&timezone=Asia%2FManila`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  return {
    weatherTempC: Math.round(data.current.temperature_2m),
    weatherLabel: decodeWeather(data.current.weather_code)
  };
}

async function fetchTomTom(originLat, originLng, destLat, destLng) {
  if (!TOMTOM_API_KEY || TOMTOM_API_KEY.includes("PASTE_YOUR")) {
    return null;
  }
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${originLat},${originLng}:${destLat},${destLng}/json?traffic=true&travelMode=car&key=${encodeURIComponent(TOMTOM_API_KEY)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TomTom HTTP ${res.status}`);
  const data = await res.json();
  const summary = data.routes?.[0]?.summary;
  if (!summary) throw new Error("No route summary returned by TomTom");
  return {
    etaMinutes: Math.round(summary.travelTimeInSeconds / 60),
    trafficDelayMinutes: Math.round((summary.trafficDelayInSeconds || 0) / 60),
    distanceKm: Number((summary.lengthInMeters / 1000).toFixed(1))
  };
}

export async function syncAllRoutesTelemetry(routesObj) {
  const entries = Object.entries(routesObj || {});
  const results = [];

  for (const [routeId, route] of entries) {
    if (
      route.originLat == null ||
      route.originLng == null ||
      route.destLat == null ||
      route.destLng == null
    ) {
      continue;
    }

    const patch = { lastSynced: Date.now() };
    let notes = [];

    try {
      const weather = await fetchOpenMeteo(route.destLat, route.destLng);
      Object.assign(patch, weather);
      notes.push("Weather OK");
    } catch (err) {
      notes.push(`Weather failed (${err.message})`);
    }

    try {
      const traffic = await fetchTomTom(
        route.originLat,
        route.originLng,
        route.destLat,
        route.destLng
      );
      if (traffic) {
        Object.assign(patch, traffic);
        notes.push("TomTom OK");
      } else {
        notes.push("TomTom skipped (no API key)");
      }
    } catch (err) {
      notes.push(`TomTom failed (${err.message})`);
    }

    await update(ref(db, dbPath(`routes/${routeId}`)), patch);
    results.push(`${route.name}: ${notes.join(", ")}`);
  }

  return results;
}