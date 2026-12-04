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

// Manually traced corridor: Calamba to Batangas City
export const SOUTHBOUND_CORRIDOR = [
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

function decodeWeather(code) {
  return WMO_CODES[code] || `Weather Code ${code}`;
}

function sampleCorridorWaypoints(points, step = 6) {
  if (!Array.isArray(points) || points.length <= 2) return points || [];
  const sampled = [points[0]];
  for (let i = step; i < points.length - 1; i += step) {
    sampled.push(points[i]);
  }
  sampled.push(points[points.length - 1]);
  return sampled;
}

function isSouthboundRoute(routeId, route = {}) {
  return routeId === "calamba_to_batangas" || route.direction === "southbound";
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

async function fetchTomTom(originLat, originLng, destLat, destLng, useCorridor = false) {
  if (!TOMTOM_API_KEY || TOMTOM_API_KEY.includes("PASTE_YOUR")) {
    return null;
  }

  const locationsStr = useCorridor
    ? sampleCorridorWaypoints(SOUTHBOUND_CORRIDOR, 6)
        .map(([lat, lng]) => `${Number(lat).toFixed(6)},${Number(lng).toFixed(6)}`)
        .join(":")
    : `${originLat},${originLng}:${destLat},${destLng}`;

  const travelMode = useCorridor ? "bus" : "car";
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${locationsStr}/json?traffic=true&travelMode=${travelMode}&key=${encodeURIComponent(TOMTOM_API_KEY)}`;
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
    const notes = [];

    try {
      const weather = await fetchOpenMeteo(route.destLat, route.destLng);
      Object.assign(patch, weather);
      notes.push("Weather OK");
    } catch (err) {
      notes.push(`Weather failed (${err.message})`);
    }

    try {
      const useCorridor = isSouthboundRoute(routeId, route);
      const traffic = await fetchTomTom(
        route.originLat,
        route.originLng,
        route.destLat,
        route.destLng,
        useCorridor
      );
      if (traffic) {
        Object.assign(patch, traffic);
        notes.push(useCorridor ? "TomTom OK (Southbound corridor)" : "TomTom OK");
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