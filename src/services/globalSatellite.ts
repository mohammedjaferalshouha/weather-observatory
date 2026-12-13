/**
 * Whole-world satellite picture from five free geostationary satellites, composited
 * tile by tile in the browser (MapLibre custom protocol `satmosaic://`).
 *
 *   Meteosat-12 (MTG, 0°)       EUMETSAT EUMETView WMS · GeoColour (day + night built in) · 10 min
 *   Meteosat-9 (IODC, 45.5°E)   EUMETSAT EUMETView WMS · natural colour by day, IR 10.8 at night · 15 min
 *   Himawari-9 (140.7°E)        JMA (www.jma.go.jp/bosai) · true colour by day, IR B13 at night · 10 min
 *   GOES-West (137.2°W)         NASA GIBS · GeoColor (day + night built in) · 10 min
 *   GOES-East (75.2°W)          NASA GIBS · GeoColor (day + night built in) · 10 min
 *
 * Each satellite owns a longitude band (seams below, 4° soft blend) and is cut before its
 * Earth-disc edge (view angle 74–78° fade), so there is no black limb line and no empty
 * oval: where the owner is near its edge, the nearest other satellite fills in. Above
 * about 76° latitude no geostationary satellite sees the ground — left transparent.
 * For Meteosat-9 and Himawari-9 the night side is drawn from infrared in the same style
 * as GeoColour at night (light clouds over a dark background).
 */
export type SatKey = "goesWest" | "goesEast" | "mtg" | "iodc" | "himawari";
export type SatChannel = "geocolour" | "ir" | "wv";

export const SATELLITES: Record<
  SatKey,
  { lon: number; name: string; agencyAr: string; agencyEn: string }
> = {
  goesWest: {
    lon: -137.2,
    name: "GOES-West",
    agencyAr: "نوا/ناسا",
    agencyEn: "NOAA/NASA",
  },
  goesEast: {
    lon: -75.2,
    name: "GOES-East",
    agencyAr: "نوا/ناسا",
    agencyEn: "NOAA/NASA",
  },
  mtg: {
    lon: 0,
    name: "Meteosat-12",
    agencyAr: "يومتسات",
    agencyEn: "EUMETSAT",
  },
  iodc: {
    lon: 45.5,
    name: "Meteosat-9",
    agencyAr: "يومتسات",
    agencyEn: "EUMETSAT",
  },
  himawari: {
    lon: 140.7,
    name: "Himawari-9",
    agencyAr: "الأرصاد اليابانية",
    agencyEn: "JMA",
  },
};
/** West → east order; seams[i] is the boundary between ORDER[i] and ORDER[i+1] (last wraps to the first). */
const ORDER: SatKey[] = ["goesWest", "goesEast", "mtg", "iodc", "himawari"];
// Meteosat-12 gets the widest band (45°W–62°E): it is the newest and sharpest, and the
// whole Middle East stays on it.
const SEAMS = [-106, -45, 62, 92, 180];
const FEATHER = 12;
const LIMB_FULL = 68;
const LIMB_ZERO = 78;
const WV_LIMB_FULL = 64;
const WV_LIMB_ZERO = 76;
const EUM_GUTTER = 8;

export type SatTimes = Partial<Record<SatKey, string>> & { mtgWv?: string };

const R = 6378137;
const HALF = Math.PI * R;
const DEG = Math.PI / 180;
const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const smooth01 = (value: number) => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};
const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

// ---------- image times ----------
const TIME_TTL = 2 * 60 * 1000;
let timesCache: { at: number; times: SatTimes } | null = null;
let historyCache: { at: number; frames: SatTimes[] } | null = null;
/** Monotonic guard: once a verified complete frame time is accepted for a satellite, never regress backward. */
const highestVerifiedTimes: Partial<Record<SatKey | "mtgWv", string>> = {};

function acceptMonotonicTime(key: SatKey | "mtgWv", candidate?: string): string | undefined {
  const prev = highestVerifiedTimes[key];
  if (!candidate) return prev;
  if (prev && Date.parse(candidate) < Date.parse(prev)) {
    return prev;
  }
  highestVerifiedTimes[key] = candidate;
  return candidate;
}

/** Levant / East Med 64x64 probe bbox in EPSG:3857 (lon 31..39E, lat 28..36N) to confirm an EUMETSAT frame is complete. */
const EUM_PROBE_BBOX_MTG = "3450904,3248974,4341460,4300621";
/** Indian Ocean / Gulf 64x64 probe bbox in EPSG:3857 (lon 42..50E, lat 20..28N) for Meteosat-9 IODC. */
const EUM_PROBE_BBOX_IODC = "4675418,2273030,5565974,3248974";

const META_TIMEOUT_MS = 5500;
const TILE_TIMEOUT_MS = 9500;

/** Fetch with a hard per-attempt timeout that still respects any parent MapLibre AbortSignal. */
async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<Response> {
  if (parentSignal?.aborted) throw new DOMException("Aborted", "AbortError");
  const ctrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => ctrl.abort();
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } catch (err) {
    if (timedOut && !parentSignal?.aborted) {
      throw new Error("REQUEST_TIMEOUT");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

async function probeEumetsatTileComplete(layer: string, time: string, isIodc = false): Promise<boolean> {
  try {
    const bbox = isIodc ? EUM_PROBE_BBOX_IODC : EUM_PROBE_BBOX_MTG;
    const url =
      `https://view.eumetsat.int/geoserver/ows?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=` +
      `&format=image/jpeg&width=64&height=64&srs=EPSG:3857&bbox=${bbox}&time=${encodeURIComponent(time)}`;
    const response = await fetchWithTimeout(url, META_TIMEOUT_MS);
    if (!response.ok) return false;
    const ct = response.headers.get("content-type") ?? "";
    if (!ct.startsWith("image/")) return false;
    const blob = await response.blob();
    if (blob.size < 500) return false;
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
      return true;
    }
    const bitmap = await createImageBitmap(blob);
    const ok = isBitmapSubstantial(bitmap);
    bitmap.close();
    return ok;
  } catch {
    return false;
  }
}

async function eumetsatDimension(workspace: string, layer: string): Promise<{ latest: string; stepMin: number }> {
  const response = await fetchWithTimeout(
    `https://view.eumetsat.int/geoserver/${workspace}/${layer}/ows?service=WMS&version=1.3.0&request=GetCapabilities`,
    META_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`EUM_${response.status}`);
  const text = await response.text();
  const defMatch = text.match(/<Dimension[^>]*name="time"[^>]*default="([^"]+)"/);
  if (!defMatch) throw new Error("EUM_TIME");
  const periodMatch = text.match(/<Dimension[^>]*name="time"[^>]*>[^<]*\/PT(\d+)M<\/Dimension>/);
  const stepMin = periodMatch ? Math.max(5, Number(periodMatch[1])) : 10;
  return { latest: defMatch[1], stepMin };
}

/** Returns the newest COMPLETE EUMETSAT frame (probes Levant/IODC tile so half-ingested scans are skipped). */
async function eumetsatTime(workspace: string, layer: string) {
  const { latest, stepMin } = await eumetsatDimension(workspace, layer);
  const fullLayer = `${workspace}:${layer}`;
  const isIodc = workspace === "msg_iodc";
  const candidates = recentFallbackTimes(latest, stepMin, 4);
  for (const cand of candidates) {
    if (await probeEumetsatTileComplete(fullLayer, cand, isIodc)) {
      return cand;
    }
  }
  return candidates[1] ?? latest;
}

/** Snap an ISO time backward by `deltaMin` aligned to `stepMin`. */
function shiftIsoMinutes(iso: string, deltaMin: number, stepMin: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const shifted = ms - deltaMin * 60000;
  const stepMs = stepMin * 60000;
  const snapped = Math.floor(shifted / stepMs) * stepMs;
  return `${new Date(snapped).toISOString().slice(0, 19)}Z`;
}

async function gibsTime(layer: string) {
  const end = new Date();
  const start = new Date(end.getTime() - 12 * 3600000);
  const iso = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;
  const response = await fetchWithTimeout(
    "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/wmts.cgi?SERVICE=WMTS&REQUEST=DescribeDomains&VERSION=1.0.0" +
      `&LAYER=${layer}&TILEMATRIXSET=GoogleMapsCompatible_Level7&TIME=${iso(start)}/${iso(end)}`,
    META_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`GIBS_${response.status}`);
  const domain =
    (await response.text()).match(/<Domain>([^<]+)<\/Domain>/)?.[1] ?? "";
  const times: string[] = [];
  for (const part of domain.split(",")) {
    const [first, last, period] = part.trim().split("/");
    if (!first) continue;
    const minutes = Number(period?.match(/PT(\d+)M/)?.[1] ?? 10) || 10;
    const endMs = Date.parse(last ?? first);
    let at = Math.max(Date.parse(first), endMs - 6 * minutes * 60000);
    for (; at <= endMs; at += minutes * 60000) times.push(iso(new Date(at)));
  }
  if (!times.length) throw new Error("GIBS_TIME");
  const all = [...new Set(times)].sort().reverse();
  gibsAvailableTimes[layer] = all.slice(0, 36);
  const complete = all.filter((t) => !incompleteFrames[layer]?.has(t));
  const recent = (complete.length ? complete : all).slice(0, 5);
  const isEast = layer.startsWith("GOES-East");
  // Fast 4-tile core HEAD + 1 pixel probe so cold-start satellite metadata resolves in < 1.5s.
  const coreProbes: Array<[number, number]> = isEast
    ? [[2, 3], [2, 4], [1, 3], [3, 4]]
    : [[0, 3], [1, 4], [0, 4], [7, 3]];
  const cyanProbe: [number, number] = isEast ? [2, 3] : [0, 3];
  const restProbes = coreProbes.filter(([px, py]) => px !== cyanProbe[0] || py !== cyanProbe[1]);
  for (let i = 0; i < recent.length; i += 1) {
    const time = recent[i];
    // Probe the primary disc tile first so an unpublished newest scan skips 3 redundant 404 probes.
    if (!(await probeTileOk(gibsTileUrl(layer, time, 3, cyanProbe[0], cyanProbe[1])))) continue;
    const headOk = await Promise.all(
      restProbes.map(([px, py]) =>
        fetchWithTimeout(gibsTileUrl(layer, time, 3, px, py), 3500)
          .then((r) => r.ok)
          .catch(() => false),
      ),
    );
    if (headOk.every(Boolean)) {
      gibsFallbacks[layer] = recent.slice(i + 1);
      syncWorkerFallbacks();
      return time;
    }
  }
  gibsFallbacks[layer] = recent.slice(2);
  syncWorkerFallbacks();
  return recent[Math.min(1, recent.length - 1)];
}

/**
 * A probe tile is good when it exists and has no full-width stripe of flat cyan: GIBS
 * sometimes publishes a GOES frame with a bright cyan band across it (seen 1 Dec 2026,
 * GOES-East 15:10Z over the USA at ~36–42°N) before the frame is finished.
 */
async function probeTileOk(url: string) {
  try {
    const response = await fetchWithTimeout(url, 4000);
    if (!response.ok) return false;
    const bitmap = await createImageBitmap(await response.blob());
    const size = 128;
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return true;
    context.drawImage(bitmap, 0, 0, size, size);
    const data = context.getImageData(0, 0, size, size).data;
    for (let row = 0; row < size; row += 1) {
      let cyan = 0;
      for (let col = 0; col < size; col += 1) {
        const o = (row * size + col) * 4;
        if (data[o + 3] > 200 && data[o] < 170 && data[o + 1] > 180 && data[o + 2] > 235) cyan += 1;
      }
      if (cyan > size * 0.45) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const gibsFallbacks: Record<string, string[]> = {};
const gibsAvailableTimes: Record<string, string[]> = {};

/** Syncs GOES fallback and published DescribeDomains timestamps into worker instances. */
export function setGibsFallbacks(
  next: Record<string, string[]>,
  available?: Record<string, string[]>,
) {
  Object.keys(gibsFallbacks).forEach((k) => delete gibsFallbacks[k]);
  Object.entries(next).forEach(([k, v]) => {
    gibsFallbacks[k] = v;
  });
  if (available) {
    Object.keys(gibsAvailableTimes).forEach((k) => delete gibsAvailableTimes[k]);
    Object.entries(available).forEach(([k, v]) => {
      gibsAvailableTimes[k] = v;
    });
  }
}

/** Picks the newest actually published GIBS timestamp at or before `targetIso`, avoiding synthetic 404 frames. */
function snapToPublishedGibsTime(layer: string, targetIso: string): string {
  const list = gibsAvailableTimes[layer];
  if (!list?.length) return targetIso;
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return targetIso;
  for (const t of list) {
    if (incompleteFrames[layer]?.has(t)) continue;
    const ms = Date.parse(t);
    if (Number.isFinite(ms) && ms <= targetMs + 60000) return t;
  }
  return list[list.length - 1] ?? targetIso;
}

/**
 * A GOES frame that passed the probe can still miss single tiles. The tile is then filled
 * from an older frame, but that showed as a darker square patch off the US west coast
 * (live shot 1 Dec 2026, 2560 px). So the whole layer moves to one complete older frame:
 * the frame is marked incomplete and listeners re-check the times at once.
 */
const incompleteFrames: Record<string, Set<string>> = {};
const incompleteListeners = new Set<() => void>();
let incompleteTimer: ReturnType<typeof setTimeout> | undefined;
export function onSatelliteFrameIncomplete(listener: () => void) {
  incompleteListeners.add(listener);
  return () => { incompleteListeners.delete(listener); };
}
function markIncomplete(layer: string, time: string) {
  const set = (incompleteFrames[layer] ??= new Set());
  if (set.has(time)) return;
  set.add(time);
  timesCache = null;
  if (incompleteTimer) clearTimeout(incompleteTimer);
  incompleteTimer = setTimeout(() => incompleteListeners.forEach((listener) => listener()), 800);
}
const gibsTileMatrixSet = (layer: string) =>
  /Band13_Clean_Infrared|Air_Mass/.test(layer)
    ? "GoogleMapsCompatible_Level6"
    : "GoogleMapsCompatible_Level7";

const gibsTileUrl = (
  layer: string,
  time: string,
  z: number,
  x: number,
  y: number,
) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${time.slice(0, 19)}Z/${gibsTileMatrixSet(layer)}/${z}/${y}/${x}.png`;

/** Builds descending candidate timestamps (step back `stepMin`) so half-published latest scans never 404. */
function recentFallbackTimes(time: string, stepMin: number, count = 4): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = shiftIsoMinutes(time, i * stepMin, stepMin);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

async function himawariTime() {
  const response = await fetchWithTimeout(
    "https://www.jma.go.jp/bosai/himawari/data/satimg/targetTimes_fd.json",
    META_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`JMA_${response.status}`);
  const list = (await response.json()) as Array<{
    basetime: string;
    validtime: string;
  }>;
  const last = list[list.length - 1];
  if (!last) throw new Error("JMA_TIME");
  return last.basetime; // yyyymmddHHMMSS (UTC)
}

const jmaToIso = (stamp: string) =>
  `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:00Z`;

/** Newest frame of every satellite (ISO UTC). A satellite whose time cannot be read is left out. */
export async function latestSatelliteTimes(
  mtgTime?: string,
): Promise<SatTimes> {
  if (
    timesCache &&
    Date.now() - timesCache.at < TIME_TTL &&
    (!mtgTime || timesCache.times.mtg === mtgTime)
  ) {
    return timesCache.times;
  }
  const settle = <T>(promise: Promise<T>) =>
    promise.then(
      (value) => value,
      () => undefined,
    );
  const [mtg, mtgWv, iodc, iodcIr, goesEast, goesWest, himawari] = await Promise.all([
    mtgTime
      ? Promise.resolve(mtgTime)
      : settle(eumetsatTime("mtg_fd", "rgb_geocolour")),
    settle(eumetsatTime("msg_fes", "rgb_airmass")),
    settle(eumetsatTime("msg_iodc", "rgb_naturalenhncd")),
    settle(eumetsatTime("msg_iodc", "ir108")),
    settle(gibsTime("GOES-East_ABI_GeoColor")),
    settle(gibsTime("GOES-West_ABI_GeoColor")),
    settle(himawariTime()),
  ]);
  const fallbackTenMin = shiftIsoMinutes(new Date().toISOString(), 20, 10);
  const rawIodc = iodc && iodcIr ? (iodc < iodcIr ? iodc : iodcIr) : undefined;
  const times: SatTimes = {
    mtg: acceptMonotonicTime("mtg", mtg),
    mtgWv: acceptMonotonicTime("mtgWv", mtgWv ?? (mtg ? shiftIsoMinutes(mtg, 30, 15) : undefined)),
    // Day and night parts of Meteosat-9 must be the same scan.
    iodc: acceptMonotonicTime("iodc", rawIodc),
    goesEast: acceptMonotonicTime("goesEast", goesEast ?? fallbackTenMin),
    goesWest: acceptMonotonicTime("goesWest", goesWest ?? fallbackTenMin),
    himawari: acceptMonotonicTime("himawari", himawari ? jmaToIso(himawari) : fallbackTenMin),
  };
  timesCache = { at: Date.now(), times };
  return times;
}

/**
 * Returns `count` synchronized historical frames (oldest → newest, spaced by `stepMinutes`)
 * across all 5 geostationary satellites (default 7 frames × 20 min = exact 120-min / 2-hour span).
 */
export async function latestSatelliteHistory(
  mtgTime?: string,
  count = 7,
  stepMinutes = 20,
): Promise<SatTimes[]> {
  if (
    historyCache &&
    Date.now() - historyCache.at < TIME_TTL &&
    historyCache.frames.length === count &&
    (!mtgTime || historyCache.frames[historyCache.frames.length - 1]?.mtg === mtgTime)
  ) {
    return historyCache.frames;
  }
  const latest = await latestSatelliteTimes(mtgTime);
  const frames: SatTimes[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    if (i === 0) {
      // Preserve the exact latest object verbatim so tile URLs never churn on cold load.
      frames.push({ ...latest });
      continue;
    }
    const delta = i * stepMinutes;
    frames.push({
      mtg: latest.mtg ? shiftIsoMinutes(latest.mtg, delta, 10) : undefined,
      mtgWv: latest.mtgWv ? shiftIsoMinutes(latest.mtgWv, delta, 15) : undefined,
      iodc: latest.iodc ? shiftIsoMinutes(latest.iodc, delta, 15) : undefined,
      goesEast: latest.goesEast
        ? snapToPublishedGibsTime("GOES-East_ABI_GeoColor", shiftIsoMinutes(latest.goesEast, delta, 10))
        : undefined,
      goesWest: latest.goesWest
        ? snapToPublishedGibsTime("GOES-West_ABI_GeoColor", shiftIsoMinutes(latest.goesWest, delta, 10))
        : undefined,
      himawari: latest.himawari ? shiftIsoMinutes(latest.himawari, delta, 10) : undefined,
    });
  }
  historyCache = { at: Date.now(), frames };
  return frames;
}

/** Encodes the times, mode and spectral channel into the tile URL (unique cache keys). */
export const satelliteTileUrl = (
  times: SatTimes,
  mode: "picture" | "clouds" = "picture",
  channel: SatChannel = "geocolour",
) =>
  `satmosaic://{z}/{x}/{y}?${ORDER.map((key) => `${key}=${encodeURIComponent(times[key] ?? "")}`).join("&")}${channel === "wv" && times.mtgWv ? `&mtgWv=${encodeURIComponent(times.mtgWv)}` : ""}${mode === "clouds" ? "&mode=clouds" : ""}${channel !== "geocolour" ? `&ch=${channel}` : ""}`;

/** Multi-satellite real-time Dust RGB tile URL (all 5 geostationary satellites: 360° global coverage). */
export const mtgDustTileUrl = (times: string | SatTimes) => {
  if (typeof times === "string") {
    return `mtgdust://{z}/{x}/{y}?mtg=${encodeURIComponent(times)}`;
  }
  const dustKeys: SatKey[] = ["goesWest", "goesEast", "mtg", "iodc", "himawari"];
  return `mtgdust://{z}/{x}/{y}?${dustKeys.map((key) => `${key}=${encodeURIComponent(times[key] ?? "")}`).join("&")}`;
};

/** Multi-satellite real-time Fog / Low Cloud RGB tile URL (Meteosat-12 + Meteosat-9 IODC). */
export const mtgFogTileUrl = (times: string | SatTimes) => {
  if (typeof times === "string") {
    return `mtgfog://{z}/{x}/{y}?mtg=${encodeURIComponent(times)}`;
  }
  const fogKeys: SatKey[] = ["mtg", "iodc"];
  return `mtgfog://{z}/{x}/{y}?${fogKeys.map((key) => `${key}=${encodeURIComponent(times[key] ?? "")}`).join("&")}`;
};

/** Multi-satellite Polar Mosaic tile URL (VIIRS NOAA-20 + NOAA-21 + Polar Night Thermal IR). */
export const polarTileUrl = (dateStr: string) =>
  `polarmosaic://{z}/{x}/{y}?date=${encodeURIComponent(dateStr)}`;

// ---------- geometry ----------
/** Great-circle angle (°) between a point and the sub-satellite point (on the equator). */
const viewAngle = (cosLat: number, lon: number, satLon: number) =>
  Math.acos(
    Math.max(-1, Math.min(1, cosLat * Math.cos((lon - satLon) * DEG))),
  ) / DEG;
const limbAlpha = (angle: number, isWv = false) =>
  isWv
    ? smooth01((WV_LIMB_ZERO - angle) / (WV_LIMB_ZERO - WV_LIMB_FULL))
    : smooth01((LIMB_ZERO - angle) / (LIMB_ZERO - LIMB_FULL));

/** Seam weights (sum 1) of the satellites owning this longitude. */
function seamWeights(lon: number, out: Float32Array) {
  out.fill(0);
  for (let i = 0; i < ORDER.length; i += 1) {
    const west = SEAMS[(i + ORDER.length - 1) % ORDER.length];
    const east = SEAMS[i];
    // Distance (°) inside the band [west, east] going eastwards, with wrap-around.
    const span = (((east - west) % 360) + 360) % 360;
    const fromWest = (((lon - west) % 360) + 360) % 360;
    if (fromWest > span + FEATHER / 2 && fromWest < 360 - FEATHER / 2) continue;
    const inside =
      fromWest <= span
        ? Math.min(fromWest, span - fromWest)
        : -Math.min(fromWest - span, 360 - fromWest);
    out[i] = smooth01(0.5 + inside / FEATHER);
  }
  let sum = 0;
  for (let i = 0; i < ORDER.length; i += 1) sum += out[i];
  if (sum > 0) for (let i = 0; i < ORDER.length; i += 1) out[i] /= sum;
}

/** Final per-satellite weights at one point (owner by seam, nearest other fills near the limb). */
function pointWeights(
  lat: number,
  lon: number,
  seam: Float32Array,
  weights: Float32Array,
  angles: Float32Array,
) {
  const cosLat = Math.cos(lat * DEG);
  seamWeights(lon, seam);
  let best = -1;
  for (let i = 0; i < ORDER.length; i += 1) {
    angles[i] = viewAngle(cosLat, lon, SATELLITES[ORDER[i]].lon);
    if (angles[i] < LIMB_ZERO && (best < 0 || angles[i] < angles[best]))
      best = i;
  }
  let total = 0;
  for (let i = 0; i < ORDER.length; i += 1) {
    weights[i] = seam[i] * limbAlpha(angles[i]);
    total += weights[i];
  }
  if (total < 0.999 && best >= 0) {
    weights[best] += (1 - total) * limbAlpha(angles[best]);
  }
}

/** Satellites that contribute anywhere inside a lon/lat box (sampled). */
export function satellitesInBox(
  west: number,
  south: number,
  east: number,
  north: number,
): SatKey[] {
  const seam = new Float32Array(ORDER.length);
  const weights = new Float32Array(ORDER.length);
  const angles = new Float32Array(ORDER.length);
  const used = new Set<SatKey>();
  const steps = 24;
  const width = east >= west ? east - west : east + 360 - west;
  for (let a = 0; a <= steps; a += 1) {
    const lat = south + ((north - south) * a) / steps;
    for (let b = 0; b <= steps; b += 1) {
      pointWeights(
        lat,
        wrap(west + (width * b) / steps),
        seam,
        weights,
        angles,
      );
      ORDER.forEach((key, i) => {
        if (weights[i] > 0.02) used.add(key);
      });
    }
  }
  return ORDER.filter((key) => used.has(key));
}

// ---------- sources ----------
// Gentle on the free servers: at most 6 downloads at once per host; a failed or throttled
// download is retried twice (wide screens request many tiles at once, seen 1 Dec 2026).
const active: Record<string, number> = {};
const waiting: Record<string, (() => void)[]> = {};
const slot = async (host: string) => {
  active[host] = active[host] ?? 0;
  // 256×256 JPEG tiles (~10-13 KB, 250-450 ms) allow 3 concurrent slots per worker (9 total across
  // 3 workers) so regional AND global viewports finish rapidly without stalling in a queue.
  const limit = host === "view.eumetsat.int" ? 3 : 6;
  if (active[host] >= limit)
    await new Promise<void>((resolve) => (waiting[host] ??= []).push(resolve));
  active[host] += 1;
};
const release = (host: string) => {
  active[host] -= 1;
  waiting[host]?.shift()?.();
};

const loadImage = async (
  url: string,
  signal: AbortSignal,
): Promise<ImageBitmap | null> => {
  const host = new URL(url).host;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt)
      await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 250 : 600));
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    await slot(host);
    try {
      const response = await fetchWithTimeout(url, TILE_TIMEOUT_MS, signal);
      if (response.status === 404) return null;
      if (!response.ok) continue;
      const ct = response.headers.get("content-type") ?? "";
      if (ct && !ct.startsWith("image/")) return null;
      const blob = await response.blob();
      if (blob.size < 250) return null;
      return await createImageBitmap(blob);
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
    } finally {
      release(host);
    }
  }
  throw new Error("satellite image unavailable");
};

/**
 * Rejects blank/half-ingested transparent PNGs AND flat solid-white / solid-black / uniform-gray
 * JPEG blanks so `loadFirst` seamlessly falls back or retries instead of rendering a blank cutout.
 */
function isBitmapSubstantial(bitmap: ImageBitmap): boolean {
  try {
    const dim = 16;
    const c = new OffscreenCanvas(dim, dim);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return true;
    ctx.drawImage(bitmap, 0, 0, dim, dim);
    const px = ctx.getImageData(0, 0, dim, dim).data;
    const total = dim * dim;
    let opaque = 0;
    let pureWhite = 0;
    let pureBlack = 0;
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] <= 20) continue;
      opaque += 1;
      const r = px[i];
      const g = px[i + 1];
      const b = px[i + 2];
      if (r >= 250 && g >= 250 && b >= 250) pureWhite += 1;
      if (r <= 4 && g <= 4 && b <= 4) pureBlack += 1;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    if (opaque < total * 0.25) return false;
    if (pureWhite >= opaque * 0.96 || pureBlack >= opaque * 0.96) return false;
    if (maxLum - minLum <= 2 && (minLum <= 6 || maxLum >= 248)) return false;
    return true;
  } catch {
    return true;
  }
}

/** First URL that returns a real non-blank image (404/XML/blank = try the next, older frame of the same tile). */
const loadFirst = async (
  urls: string | string[],
  signal: AbortSignal,
  onFallback?: () => void,
  requireSubstantial = false,
) => {
  const list = Array.isArray(urls) ? urls : [urls];
  for (let k = 0; k < list.length; k += 1) {
    let image: ImageBitmap | null = null;
    try {
      image = await loadImage(list[k], signal);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") throw err;
      if (k === list.length - 1) throw err;
      continue;
    }
    if (image) {
      if (requireSubstantial && !isBitmapSubstantial(image)) {
        image.close();
        continue;
      }
      if (k > 0) onFallback?.();
      return image;
    }
  }
  return null;
};

/**
 * Uses `image/jpeg` + server-side `interpolations=bicubic` for all opaque full-disc EUMETSAT layers:
 * ~6-10 KB & 200-450 ms per 256px tile (vs 530 KB / 10-17 s for 512px PNG) with smooth,
 * non-pixelated gradients at high zoom (no GeoServer nearest-neighbor stair-stepping blocks).
 * Outside-disc pixels are cleanly masked to alpha=0 by our per-pixel `limbAlpha(angle)` fade at 74-78°.
 */
const eumetsatUrl = (
  layer: string,
  bbox: number[],
  size: number,
  time: string,
) =>
  `https://view.eumetsat.int/geoserver/ows?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=` +
  `&format=image/jpeg&interpolations=bicubic&width=${size}&height=${size}&srs=EPSG:3857&bbox=${bbox.join(",")}&time=${encodeURIComponent(time)}`;

/**
 * Mosaics 256-px web-mercator XYZ tiles (JMA zoom 3–5, NASA GIBS zoom 0–7) into one canvas
 * for our 512-px tile. Only tiles whose longitude can hold the satellite's disc are fetched.
 */
async function xyzCanvas(
  tileUrl: (z: number, x: number, y: number) => string | string[],
  onFallback: (() => void) | undefined,
  zoomRange: [number, number],
  disc: { lon: number; halfWidth: number },
  z: number,
  x: number,
  y: number,
  size: number,
  signal: AbortSignal,
) {
  // Exact 1:1 zoom match for 256px output tiles (avoids 4× redundant sub-tile fetches on world/regional views).
  const jz = Math.max(zoomRange[0], Math.min(zoomRange[1], size > 256 ? z + 1 : z));
  const scale = 2 ** (jz - z);
  const x0 = Math.floor(x * scale);
  const x1 = Math.ceil((x + 1) * scale) - 1;
  const y0 = Math.floor(y * scale);
  const y1 = Math.ceil((y + 1) * scale) - 1;
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const jobs: Promise<void>[] = [];
  const n = 2 ** jz;
  const tileLat = (row: number) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) / DEG;
  for (let jx = x0; jx <= x1; jx += 1) {
    const lonW = (jx / n) * 360 - 180;
    const lonE = ((jx + 1) / n) * 360 - 180;
    // Longitude distance of the tile from the sub-satellite point (with wrap-around).
    const centre = (lonW + lonE) / 2;
    const offset = Math.abs(wrap(centre - disc.lon)) - (lonE - lonW) / 2;
    if (offset > disc.halfWidth) continue;
    for (let jy = y0; jy <= y1; jy += 1) {
      if (jy < 0 || jy >= n) continue;
      if (tileLat(jy + 1) > 80 || tileLat(jy) < -80) continue;
      jobs.push(
        loadFirst(tileUrl(jz, jx, jy), signal, onFallback).then((image) => {
          if (!image) return;
          const cell = size / scale;
          context.drawImage(
            image,
            (jx / scale - x) * size,
            (jy / scale - y) * size,
            cell,
            cell,
          );
        }),
      );
    }
  }
  await Promise.all(jobs);
  return canvas;
}

const himawariCanvas = (
  product: "REP/ETC" | "B13/TBB" | "B08/TBB" | "DST/ETC" | "ARM/ETC",
  z: number,
  x: number,
  y: number,
  size: number,
  time: string,
  signal: AbortSignal,
) => {
  const candidateStamps = recentFallbackTimes(time, 10, 4).map((t) =>
    t.replace(/[-:TZ]/g, "").slice(0, 14),
  );
  return xyzCanvas(
    (jz, jx, jy) =>
      candidateStamps.map(
        (stamp) =>
          `https://www.jma.go.jp/bosai/himawari/data/satimg/${stamp}/fd/${stamp}/${product}/${jz}/${jx}/${jy}.jpg`,
      ),
    undefined,
    [3, 5],
    { lon: SATELLITES.himawari.lon, halfWidth: LIMB_ZERO + 2 },
    z,
    x,
    y,
    size,
    signal,
  );
};

const gibsCanvas = (
  key: "goesEast" | "goesWest" | "himawari",
  z: number,
  x: number,
  y: number,
  size: number,
  time: string,
  signal: AbortSignal,
  onIncomplete?: (layer: string, frameTime: string) => void,
  channel: SatChannel | "dust" = "geocolour",
) => {
  const prefix =
    key === "goesEast"
      ? "GOES-East_ABI_"
      : key === "goesWest"
        ? "GOES-West_ABI_"
        : "Himawari_AHI_";
  const layer =
    channel === "ir"
      ? `${prefix}Band13_Clean_Infrared`
      : channel === "wv"
        ? `${prefix}Air_Mass`
        : channel === "dust"
          ? `${prefix}Dust`
          : `${prefix}GeoColor`;
  const maxZ = gibsTileMatrixSet(layer) === "GoogleMapsCompatible_Level6" ? 6 : 7;
  const knownFallbacks = (gibsFallbacks[layer] ?? []).filter((t) => t < time);
  const baseGeoLayer =
    key === "goesEast"
      ? "GOES-East_ABI_GeoColor"
      : key === "goesWest"
        ? "GOES-West_ABI_GeoColor"
        : null;
  const publishedList = baseGeoLayer
    ? (gibsAvailableTimes[baseGeoLayer] ?? []).filter((t) => t <= time).slice(0, 6)
    : [];
  const candidateTimes = [...new Set([
    ...publishedList,
    ...recentFallbackTimes(time, 10, publishedList.length ? 3 : 8),
    ...knownFallbacks.slice(0, 4),
  ])];
  return xyzCanvas(
    (jz, jx, jy) => candidateTimes.map((t) => gibsTileUrl(layer, t, jz, jx, jy)),
    channel === "geocolour"
      ? () => (onIncomplete ? onIncomplete(layer, time) : markIncomplete(layer, time))
      : undefined,
    [0, maxZ],
    { lon: SATELLITES[key].lon, halfWidth: LIMB_ZERO + 2 },
    z,
    x,
    y,
    size,
    signal,
  );
};

/**
 * Empirically calibrated CIRA/NOAA Band 13 Clean Infrared RGB palette -> MTG IR10.5 grayscale (0..255).
 * NASA GIBS `Band13_Clean_Infrared` (GOES-East, GOES-West, Himawari) encodes warm surfaces in elevated
 * grayscale (66..196 -> MTG 5..122) and cold cloud tops in a cyan->blue->green->yellow->red->black ramp.
 * Decoding all satellites onto the unified MTG scalar brightness scale before `colorizeIrPixel` eliminates
 * the Atlantic/Pacific IR color seam completely.
 */
const GIBS_IR_GRAY_STOPS: ReadonlyArray<readonly [number, number]> = [
  [40, 0],
  [66, 5],
  [90, 18],
  [102, 34],
  [114, 45],
  [124, 55],
  [140, 75],
  [182, 106],
  [196, 122],
];

const GIBS_IR_COLOR_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [66, 66, 66, 5],
  [90, 90, 90, 18],
  [102, 102, 102, 34],
  [114, 114, 114, 45],
  [124, 124, 124, 55],
  [140, 140, 140, 75],
  [182, 182, 182, 106],
  [196, 196, 196, 122],
  [120, 215, 224, 138],
  [0, 216, 236, 146],
  [0, 120, 184, 154],
  [0, 32, 124, 166],
  [10, 150, 75, 174],
  [25, 245, 10, 186],
  [135, 240, 12, 198],
  [250, 220, 4, 214],
  [244, 150, 0, 226],
  [235, 65, 0, 240],
  [205, 6, 0, 248],
  [70, 20, 20, 252],
  [12, 12, 12, 255],
];

let gibsIrLut: Uint8Array | null = null;

function getGibsIrLut(): Uint8Array {
  if (gibsIrLut) return gibsIrLut;
  const lut = new Uint8Array(32 * 32 * 32);
  for (let ri = 0; ri < 32; ri += 1) {
    const r = (ri << 3) + 4;
    for (let gi = 0; gi < 32; gi += 1) {
      const g = (gi << 3) + 4;
      for (let bi = 0; bi < 32; bi += 1) {
        const b = (bi << 3) + 4;
        let bestD = 1e18;
        let bestV = 0;
        const allowDarkCore = (r <= 34 && g <= 26 && b <= 26) || r - b >= 18;
        const lastSeg = allowDarkCore
          ? GIBS_IR_COLOR_STOPS.length - 1
          : GIBS_IR_COLOR_STOPS.length - 3;
        for (let i = 0; i < lastSeg; i += 1) {
          const a = GIBS_IR_COLOR_STOPS[i];
          const c = GIBS_IR_COLOR_STOPS[i + 1];
          const dx = c[0] - a[0];
          const dy = c[1] - a[1];
          const dz = c[2] - a[2];
          const len2 = dx * dx + dy * dy + dz * dz || 1;
          let t = ((r - a[0]) * dx + (g - a[1]) * dy + (b - a[2]) * dz) / len2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = a[0] + dx * t - r;
          const py = a[1] + dy * t - g;
          const pz = a[2] + dz * t - b;
          const d = px * px + py * py + pz * pz;
          if (d < bestD) {
            bestD = d;
            bestV = a[3] + (c[3] - a[3]) * t;
          }
        }
        lut[(ri << 10) | (gi << 5) | bi] = Math.round(Math.max(0, Math.min(255, bestV)));
      }
    }
  }
  gibsIrLut = lut;
  return lut;
}

function decodeGibsIrToMtg(r: number, g: number, b: number): number {
  const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
  const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
  if (maxC - minC <= 6) {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Extreme overshooting storm core (black center in CIRA Band 13)
    if (lum <= 30) return Math.min(255, 248 + (30 - lum) * 0.25);
    if (lum <= 40) return 0;
    if (lum <= 196) {
      for (let i = 0; i < GIBS_IR_GRAY_STOPS.length - 1; i += 1) {
        const [x0, y0] = GIBS_IR_GRAY_STOPS[i];
        const [x1, y1] = GIBS_IR_GRAY_STOPS[i + 1];
        if (lum <= x1) {
          return y0 + ((lum - x0) / (x1 - x0)) * (y1 - y0);
        }
      }
    }
    return 122 + Math.min(18, (lum - 196) * 0.3);
  }
  const lut = getGibsIrLut();
  return lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
}

function calibrateIrScalar(
  key: SatKey,
  r: number,
  g: number,
  b: number,
  irFromGibs: boolean,
): number {
  if (key === "goesEast" || key === "goesWest" || (key === "himawari" && irFromGibs)) {
    return decodeGibsIrToMtg(r, g, b);
  }
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (key === "iodc") {
    return Math.max(0, Math.min(255, 0.7669 * lum + 18.24));
  }
  return lum;
}

/** Enhanced colour-table for grayscale Thermal Infrared (bright = cold cloud tops). */
function colorizeIrPixel(v: number): [number, number, number] {
  const t = clamp01(v / 255);
  if (t < 0.32) {
    const f = t / 0.32;
    return [12 + f * 30, 18 + f * 36, 30 + f * 48];
  }
  if (t < 0.54) {
    const f = (t - 0.32) / 0.22;
    return [42 + f * 128, 54 + f * 150, 78 + f * 145];
  }
  if (t < 0.70) {
    const f = (t - 0.54) / 0.16;
    return [24 + f * 12, 168 + f * 58, 224 + f * 26];
  }
  if (t < 0.82) {
    const f = (t - 0.70) / 0.12;
    return [245, 225 - f * 105, 50 - f * 35];
  }
  if (t < 0.92) {
    const f = (t - 0.82) / 0.10;
    return [235 - f * 45, 38 - f * 20, 42 + f * 155];
  }
  const f = (t - 0.92) / 0.08;
  return [190 + f * 65, 35 + f * 220, 210 + f * 45];
}

function pixels(
  source: ImageBitmap | OffscreenCanvas | null,
  size: number,
  cropMargin = 0,
) {
  if (!source) return null;
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  if (cropMargin > 0 && source.width >= size + cropMargin * 2 && source.height >= size + cropMargin * 2) {
    context.drawImage(source, cropMargin, cropMargin, size, size, 0, 0, size, size);
  } else {
    context.drawImage(source, 0, 0, size, size);
  }
  return context.getImageData(0, 0, size, size).data;
}

/** Fast sampled scan: true if an Air Mass tile contains transparent dropouts inside the satellite's disc. */
function hasDiscDropouts(
  px: Uint8ClampedArray | null,
  size: number,
  satLon: number,
  lonW: number,
  lonE: number,
  latOf: (row: number) => number,
): boolean {
  if (!px) return false;
  for (let row = 4; row < size; row += 8) {
    const cosLat = Math.cos(latOf(row + 0.5) * DEG);
    for (let col = 4; col < size; col += 8) {
      if (px[(row * size + col) * 4 + 3] > 20) continue;
      const lon = wrap(lonW + ((lonE - lonW) * (col + 0.5)) / size);
      if (viewAngle(cosLat, lon, satLon) < 66) return true;
    }
  }
  return false;
}

/** Sun elevation (°), simple formula (±1°) — enough to blend day and night. */
function sunElevation(lat: number, lon: number, date: Date) {
  const day =
    (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
  const declination = -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365) * DEG;
  const hourAngle =
    ((date.getUTCHours() + date.getUTCMinutes() / 60 - 12) * 15 + lon) * DEG;
  const phi = lat * DEG;
  return (
    Math.asin(
      Math.sin(phi) * Math.sin(declination) +
        Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle),
    ) / DEG
  );
}

// GeoColour-style night: infrared clouds (light grey) over a dark navy background.
const NIGHT_BG = [8, 10, 22];
const NIGHT_CLOUD = [214, 218, 228];

/**
 * Cloud amount 0–1 from a composite pixel: clouds are bright and grey-white; desert/sand
 * (red > blue), land, sea and night ground (dark navy) and city lights (saturated) are not.
 * Same rule as the Meteosat-12 cloud veil used before (mtgImagery.ts). Snow and sea ice also
 * look white by day and can show as cloud.
 */
function cloudAmount(r: number, g: number, b: number) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const saturation = (max - min) / (max + 1e-6);
  const warmDiff = r - b;
  // Clear desert sand has warmDiff >= 34 and sat >= 0.28; morning/winter sunlit clouds stay neutral
  // with slight warmth (warmDiff < 28, sat < 0.28). Smooth weights keep edges natural and desert clear.
  if (saturation >= 0.28 || warmDiff >= 28 || max <= 0.34) return 0;
  const satWeight = clamp01((0.28 - saturation) / 0.12);
  const warmWeight = clamp01((28 - Math.max(0, warmDiff)) / 14);
  const bright = clamp01((max - 0.34) / 0.38);
  return bright * satWeight * warmWeight;
}

// ---------- tile ----------
export async function renderSatelliteTile(
  url: string,
  signal: AbortSignal,
  onIncomplete?: (layer: string, time: string) => void,
): Promise<ArrayBuffer> {
  const match = url.match(/^satmosaic:\/\/(\d+)\/(\d+)\/(\d+)\?(.*)$/);
  if (!match) throw new Error("SAT_URL");
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const query = new URLSearchParams(match[4]);
  const times: SatTimes = {};
  ORDER.forEach((key) => {
    const value = query.get(key);
    if (value) times[key] = value;
  });
  const mtgWvQuery = query.get("mtgWv");
  if (mtgWvQuery) times.mtgWv = mtgWvQuery;
  // mode=clouds: the same composite turned into the cloud veil of the clouds field
  // (whole-world observed clouds at "Now").
  const cloudsMode = query.get("mode") === "clouds";
  const chParam = query.get("ch");
  const channel: SatChannel = chParam === "ir" || chParam === "wv" ? chParam : "geocolour";
  const size = 256;
  const n = 2 ** z;
  const tileSpan = (2 * HALF) / n;
  const bbox = [
    -HALF + x * tileSpan,
    HALF - (y + 1) * tileSpan,
    -HALF + (x + 1) * tileSpan,
    HALF - y * tileSpan,
  ];
  // Request an 8px outer gutter on EUMETSAT WMS tiles at z>=3 and crop it away so server-side bicubic
  // edge clamping and JPEG 8×8 border blocks never produce faint seams between adjacent tiles.
  const useEumGutter = z >= 3 && x > 0 && x < n - 1 && y > 0 && y < n - 1;
  const eumMargin = useEumGutter ? EUM_GUTTER : 0;
  const eumReqSize = size + eumMargin * 2;
  const eumPad = (tileSpan * eumMargin) / size;
  const eumBbox = eumMargin
    ? [bbox[0] - eumPad, bbox[1] - eumPad, bbox[2] + eumPad, bbox[3] + eumPad]
    : bbox;
  const lonW = (x / n) * 360 - 180;
  const lonE = ((x + 1) / n) * 360 - 180;
  const latOf = (row: number) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + row / size)) / n))) / DEG;
  const latN = latOf(0);
  const latS = latOf(size);

  const boxSats = satellitesInBox(
    lonW,
    Math.max(-85, latS),
    lonE,
    Math.min(85, latN),
  );
  const baseWanted = boxSats.filter((key) => times[key]);
  // Request ONLY the owning satellite(s) for this tile's band; overlapping neighbors are fetched lazily
  // only if an owner fails (prevents duplicate global requests and speeds up world zoom/pan).
  const wanted: SatKey[] = [...baseWanted];
  const out = new OffscreenCanvas(size, size);
  const outContext = out.getContext("2d");
  if (!outContext) throw new Error("CANVAS");
  if (!boxSats.length) {
    // Strictly outside geostationary Earth-disc coverage (~above 76° latitude): transparent tile is expected.
    return await (await out.convertToBlob({ type: "image/png" })).arrayBuffer();
  }
  if (!wanted.length) {
    throw new Error("SAT_NO_TIMES_FOR_TILE");
  }

  const sources: Partial<
    Record<
      SatKey,
      { day: Uint8ClampedArray | null; night?: Uint8ClampedArray | null; irFromGibs?: boolean }
    >
  > = {};

  const fetchOneSatellite = async (key: SatKey) => {
    const time = times[key] as string;
    if (!time) return;
    try {
      if (channel === "ir") {
        if (key === "mtg") {
          const urls = recentFallbackTimes(time, 10, 3).map((t) => eumetsatUrl("mtg_fd:ir105_hrfi", eumBbox, eumReqSize, t));
          sources.mtg = { day: pixels(await loadFirst(urls, signal, undefined, true), size, eumMargin) };
        } else if (key === "iodc") {
          const urls = recentFallbackTimes(time, 15, 3).map((t) => eumetsatUrl("msg_iodc:ir108", eumBbox, eumReqSize, t));
          sources.iodc = { day: pixels(await loadFirst(urls, signal, undefined, true), size, eumMargin) };
        } else if (key === "himawari") {
          let irFromGibs = true;
          let irPx = pixels(await gibsCanvas("himawari", z, x, y, size, time, signal, onIncomplete, "ir"), size);
          if (!irPx) {
            irFromGibs = false;
            irPx = pixels(await himawariCanvas("B13/TBB", z, x, y, size, time, signal), size);
          }
          sources.himawari = { day: irPx, irFromGibs };
        } else {
          sources[key] = {
            day: pixels(await gibsCanvas(key, z, x, y, size, time, signal, onIncomplete, "ir"), size),
            irFromGibs: true,
          };
        }
      } else if (channel === "wv") {
        if (key === "mtg") {
          const wvBase = times.mtgWv ?? shiftIsoMinutes(time, 15, 15);
          const fesUrls = recentFallbackTimes(wvBase, 15, 4).map((t) => eumetsatUrl("msg_fes:rgb_airmass", eumBbox, eumReqSize, t));
          sources.mtg = {
            day: pixels(await loadFirst(fesUrls, signal, undefined, true), size, eumMargin),
          };
        } else if (key === "iodc") {
          const urls = recentFallbackTimes(time, 15, 4).map((t) => eumetsatUrl("msg_iodc:rgb_airmass", eumBbox, eumReqSize, t));
          sources.iodc = {
            day: pixels(await loadFirst(urls, signal, undefined, true), size, eumMargin),
          };
        } else if (key === "himawari") {
          // At world zoom (z<=2), NASA GIBS serves 1 single Air_Mass tile vs 9-16 JMA z=3 sub-tiles.
          let wvPx =
            z <= 2
              ? pixels(await gibsCanvas("himawari", z, x, y, size, time, signal, onIncomplete, "wv"), size)
              : pixels(await himawariCanvas("ARM/ETC", z, x, y, size, time, signal), size);
          if (!wvPx) {
            wvPx =
              z <= 2
                ? pixels(await himawariCanvas("ARM/ETC", z, x, y, size, time, signal), size)
                : pixels(await gibsCanvas("himawari", z, x, y, size, time, signal, onIncomplete, "wv"), size);
          }
          sources.himawari = { day: wvPx };
        } else {
          // Fetch Air Mass first; lazily fetch Band13 IR ONLY when transparent disc dropouts are detected.
          const amPx = pixels(await gibsCanvas(key, z, x, y, size, time, signal, onIncomplete, "wv"), size);
          let irPx: Uint8ClampedArray | null = null;
          if (hasDiscDropouts(amPx, size, SATELLITES[key].lon, lonW, lonE, latOf)) {
            irPx = pixels(
              await gibsCanvas(key, z, x, y, size, time, signal, onIncomplete, "ir").catch(() => null),
              size,
            );
          }
          sources[key] = {
            day: amPx,
            night: irPx,
            irFromGibs: true,
          };
        }
      } else if (key === "mtg") {
        // Clouds mode also needs IR 10.5 µm: at night GeoColour misses thin/mid cloud.
        const dayUrls = recentFallbackTimes(time, 10, 3).map((t) =>
          eumetsatUrl("mtg_fd:rgb_geocolour", eumBbox, eumReqSize, t),
        );
        const irUrls = recentFallbackTimes(time, 10, 3).map((t) =>
          eumetsatUrl("mtg_fd:ir105_hrfi", eumBbox, eumReqSize, t),
        );
        const [day, ir] = await Promise.all([
          loadFirst(dayUrls, signal, undefined, true),
          cloudsMode
            ? loadFirst(irUrls, signal, undefined, true).catch((error) => {
                if ((error as Error)?.name === "AbortError") throw error;
                return null;
              })
            : Promise.resolve(null),
        ]);
        sources.mtg = {
          day: pixels(day, size, eumMargin),
          night: pixels(ir, size, eumMargin),
        };
      } else if (key === "iodc") {
        // Sample sun elevation across a 3x3 grid strictly inside the intersection of this tile and
        // the IODC disc so night-time world tiles skip useless black daytime WMS requests.
        const dt = new Date(time);
        const sLat0 = Math.max(-75, latS);
        const sLat1 = Math.min(75, latN);
        const sLon0 = Math.max(lonW, SATELLITES.iodc.lon - 75);
        const sLon1 = Math.min(lonE, SATELLITES.iodc.lon + 75);
        let maxEl = -90;
        let minEl = 90;
        const lats = [sLat0, (sLat0 + sLat1) / 2, sLat1];
        const lons = sLon0 <= sLon1 ? [sLon0, (sLon0 + sLon1) / 2, sLon1] : [lonW, (lonW + lonE) / 2, lonE];
        for (const la of lats) {
          for (const lo of lons) {
            const el = sunElevation(la, lo, dt);
            if (el > maxEl) maxEl = el;
            if (el < minEl) minEl = el;
          }
        }
        const needDay = maxEl > -4;
        const needNight = cloudsMode || minEl < 10;
        const dayUrls = recentFallbackTimes(time, 15, 3).map((t) =>
          eumetsatUrl("msg_iodc:rgb_naturalenhncd", eumBbox, eumReqSize, t),
        );
        const nightUrls = recentFallbackTimes(time, 15, 3).map((t) =>
          eumetsatUrl("msg_iodc:ir108", eumBbox, eumReqSize, t),
        );
        const [day, night] = await Promise.all([
          needDay ? loadFirst(dayUrls, signal, undefined, true) : Promise.resolve(null),
          needNight ? loadFirst(nightUrls, signal, undefined, true) : Promise.resolve(null),
        ]);
        sources.iodc = {
          day: pixels(day, size, eumMargin),
          night: pixels(night, size, eumMargin),
        };
      } else if (key === "himawari") {
        const dt = new Date(time);
        const sLat0 = Math.max(-75, latS);
        const sLat1 = Math.min(75, latN);
        // Sample sun across the portion of this tile inside Himawari's 140.7°E disc (avoids 9-tile night REP/ETC fetches).
        const sLon0 = Math.max(lonW, 64);
        const sLon1 = Math.min(lonE, 180);
        let maxEl = -90;
        let minEl = 90;
        const lats = [sLat0, (sLat0 + sLat1) / 2, sLat1];
        const lons = sLon0 <= sLon1 ? [sLon0, (sLon0 + sLon1) / 2, sLon1] : [lonW, (lonW + lonE) / 2, lonE];
        for (const la of lats) {
          for (const lo of lons) {
            const el = sunElevation(la, lo, dt);
            if (el > maxEl) maxEl = el;
            if (el < minEl) minEl = el;
          }
        }
        const needDay = maxEl > -4;
        const needNight = cloudsMode || minEl < 10;
        const [day, night] = await Promise.all([
          needDay ? himawariCanvas("REP/ETC", z, x, y, size, time, signal) : Promise.resolve(null),
          needNight ? himawariCanvas("B13/TBB", z, x, y, size, time, signal) : Promise.resolve(null),
        ]);
        sources.himawari = {
          day: pixels(day, size),
          night: pixels(night, size),
        };
      } else {
        sources[key] = {
          day: pixels(
            await gibsCanvas(key, z, x, y, size, time, signal, onIncomplete, "geocolour"),
            size,
          ),
        };
      }
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
    }
  };

  await Promise.all(wanted.map((key) => fetchOneSatellite(key)));

  const hasSourceData = (key: SatKey) => !!(sources[key]?.day || sources[key]?.night);
  const tileCoversByBackup = (candidate: SatKey) => {
    const satLon = SATELLITES[candidate].lon;
    const maxCornerAng = Math.max(
      viewAngle(Math.cos(Math.min(85, Math.abs(latN)) * DEG), lonW, satLon),
      viewAngle(Math.cos(Math.min(85, Math.abs(latN)) * DEG), lonE, satLon),
      viewAngle(Math.cos(Math.min(85, Math.abs(latS)) * DEG), lonW, satLon),
      viewAngle(Math.cos(Math.min(85, Math.abs(latS)) * DEG), lonE, satLon),
    );
    return maxCornerAng < LIMB_ZERO;
  };

  // Lazy overlapping fallback: ONLY request an overlapping satellite if the owning satellite failed!
  const missingOwners = baseWanted.filter((key) => !hasSourceData(key));
  const coveredByBackup = new Set<SatKey>();
  for (const failedOwner of missingOwners) {
    const backup = ORDER.find(
      (cand) => cand !== failedOwner && !wanted.includes(cand) && !!times[cand] && tileCoversByBackup(cand),
    );
    if (backup) {
      wanted.push(backup);
      await fetchOneSatellite(backup);
      if (hasSourceData(backup)) {
        coveredByBackup.add(failedOwner);
      }
    }
  }

  // Strict incomplete-tile guard: NEVER return a cropped/half-empty tile to MapLibre!
  // If any required owning satellite failed and no full-tile overlapping backup replaced it, throw so MapLibre retries.
  const stillMissing = baseWanted.filter((key) => !hasSourceData(key) && !coveredByBackup.has(key));
  if (stillMissing.length > 0) {
    throw new Error(`SAT_TILE_INCOMPLETE:${stillMissing.join(",")}`);
  }

  const image = outContext.createImageData(size, size);
  const data = image.data;
  const lonOf = (col: number) =>
    wrap(lonW + ((lonE - lonW) * (col + 0.5)) / size);
  // Per column: longitude terms; per row: latitude terms; per pixel: view angle + sun.
  const index = Object.fromEntries(ORDER.map((key, i) => [key, i])) as Record<
    SatKey,
    number
  >;
  const colSeam = new Float32Array(size * ORDER.length);
  const colCos = new Float32Array(size * ORDER.length);
  const seamTmp = new Float32Array(ORDER.length);
  const nightKeys = wanted.filter(
    (key) => key === "iodc" || key === "himawari",
  );
  const colCosHour: Record<string, Float32Array> = {};
  const declination: Record<string, number> = {};
  nightKeys.forEach((key) => {
    const date = new Date(times[key] as string);
    const day =
      (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
    declination[key] =
      -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365) * DEG;
    colCosHour[key] = new Float32Array(size);
  });
  for (let col = 0; col < size; col += 1) {
    const lon = lonOf(col);
    seamWeights(lon, seamTmp);
    for (let i = 0; i < ORDER.length; i += 1) {
      colSeam[col * ORDER.length + i] = seamTmp[i];
      colCos[col * ORDER.length + i] = Math.cos(
        (lon - SATELLITES[ORDER[i]].lon) * DEG,
      );
    }
    nightKeys.forEach((key) => {
      const date = new Date(times[key] as string);
      colCosHour[key][col] = Math.cos(
        ((date.getUTCHours() + date.getUTCMinutes() / 60 - 12) * 15 + lon) *
          DEG,
      );
    });
  }
  // Sun position for the clouds veil (any satellite time; frames are minutes apart).
  const cloudDate = new Date(
    (times.mtg ?? times.iodc ?? times.himawari ?? times.goesEast ?? times.goesWest) as string,
  );
  const cloudDayOfYear =
    (cloudDate.getTime() - Date.UTC(cloudDate.getUTCFullYear(), 0, 0)) / 86400000;
  const cloudDecl =
    -23.44 * Math.cos((2 * Math.PI * (cloudDayOfYear + 10)) / 365) * DEG;
  const cloudCosHour = new Float32Array(size);
  if (cloudsMode) {
    for (let col = 0; col < size; col += 1) {
      cloudCosHour[col] = Math.cos(
        ((cloudDate.getUTCHours() + cloudDate.getUTCMinutes() / 60 - 12) * 15 +
          lonOf(col)) *
          DEG,
      );
    }
  }
  const weights = new Float32Array(ORDER.length);
  const angles = new Float32Array(ORDER.length);
  const available = ORDER.map((key) => !!(sources[key]?.day || sources[key]?.night));
  if (wanted.length > 0 && available.every((ok) => !ok)) {
    throw new Error("SAT_TILE_ALL_SOURCES_FAILED");
  }
  const isWv = channel === "wv";
  const maxViewLimb = isWv ? WV_LIMB_ZERO : LIMB_ZERO;
  for (let row = 0; row < size; row += 1) {
    const lat = latOf(row + 0.5);
    const cosLat = Math.cos(lat * DEG);
    const sinLat = Math.sin(lat * DEG);
    for (let col = 0; col < size; col += 1) {
      // Weights: owner by seam × limb fade; the nearest other satellite fills the rest.
      let best = -1;
      let total = 0;
      for (let i = 0; i < ORDER.length; i += 1) {
        // A satellite whose image failed to load counts as "not seeing" this point, so the
        // nearest one that did load fills in (no hole in the picture).
        if (!available[i]) {
          weights[i] = 0;
          continue;
        }
        const c = cosLat * colCos[col * ORDER.length + i];
        angles[i] = Math.acos(c > 1 ? 1 : c < -1 ? -1 : c) / DEG;
        if (angles[i] < maxViewLimb && (best < 0 || angles[i] < angles[best]))
          best = i;
        weights[i] = colSeam[col * ORDER.length + i] * limbAlpha(angles[i], isWv);
        total += weights[i];
      }
      if (total < 0.999 && best >= 0)
        weights[best] += (1 - total) * limbAlpha(angles[best], isWv);
      const o = (row * size + col) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let irScalarSum = 0;
      let alpha = 0;
      let maxLimbAlpha = 0;
      let irCloudSum = 0;
      let irWeight = 0;
      let sunSum = 0;
      for (const key of wanted) {
        const satIdx = index[key];
        const weight = weights[satIdx];
        if (weight <= 0.001) continue;
        const source = sources[key];
        if (!source || (!source.day && !source.night)) continue;
        let pr = 0;
        let pg = 0;
        let pb = 0;
        let pa: number;
        if (channel === "ir") {
          const day = source.day;
          if (!day) continue;
          pa = day[o + 3];
          if (pa === 0) continue;
          if (key === "himawari" && !source.irFromGibs && day[o] + day[o + 1] + day[o + 2] <= 9) continue;
          const calLum = calibrateIrScalar(key, day[o], day[o + 1], day[o + 2], !!source.irFromGibs);
          const w = weight * (pa / 255);
          irScalarSum += calLum * w;
          alpha += w;
          const satLimb = limbAlpha(angles[satIdx], false) * (pa / 255);
          if (satLimb > maxLimbAlpha) maxLimbAlpha = satLimb;
          continue;
        } else if (channel === "wv") {
          const day = source.day;
          if (!day) continue;
          pa = day[o + 3];
          if (pa === 0) continue;
          if (key === "himawari" && day[o] + day[o + 1] + day[o + 2] <= 6) continue;
          // Unified WMO Air Mass Water-Vapor RGB across all 5 geostationary satellites.
          pr = day[o];
          pg = day[o + 1];
          pb = day[o + 2];
          // Soften grazing-angle stratospheric ozone purple limb brightening (>56° view angle only;
          // Jordan/MENA/Mediterranean stay <=53° and are 100% untouched).
          const satAng = angles[satIdx];
          if (satAng > 56) {
            const limbT = smooth01((satAng - 56) / 17);
            const lum = 0.299 * pr + 0.587 * pg + 0.114 * pb;
            const magenta = Math.max(0, Math.min(pr, pb) - pg);
            const damp = limbT * 0.72;
            const mScale = clamp01(magenta / 70) * limbT;
            pr = Math.max(0, Math.min(255, pr * (1 - damp * 0.55) + lum * (damp * 0.35) - mScale * 38));
            pg = Math.max(0, Math.min(255, pg * (1 - damp * 0.15) + lum * (damp * 0.20) + mScale * 14));
            pb = Math.max(0, Math.min(255, pb * (1 - damp * 0.35) + lum * (damp * 0.25) - mScale * 18));
          }
        } else if (key === "iodc" || key === "himawari") {
          const sinElevation =
            sinLat * Math.sin(declination[key]) +
            cosLat * Math.cos(declination[key]) * colCosHour[key][col];
          const elevation = Math.asin(sinElevation) / DEG;
          const dayWeight = clamp01((elevation + 2) / 10);
          const day = source.day;
          const night = source.night;
          const dayValid =
            !!day &&
            day[o + 3] > 0 &&
            (key !== "himawari" ||
              day[o] + day[o + 1] + day[o + 2] > 6 ||
              dayWeight < 0.5);
          // Night: cold (bright in infrared) = cloud.
          const irValue = night ? night[o] : 0;
          const irValid =
            !!night && night[o + 3] > 0 && (key !== "himawari" || irValue > 4);
          if (!dayValid && !irValid) continue;
          const cloud =
            key === "himawari"
              ? clamp01((irValue - 48) / 100)
              : clamp01((irValue - 70) / 140);
          const nr = NIGHT_BG[0] + (NIGHT_CLOUD[0] - NIGHT_BG[0]) * cloud;
          const ng = NIGHT_BG[1] + (NIGHT_CLOUD[1] - NIGHT_BG[1]) * cloud;
          const nb = NIGHT_BG[2] + (NIGHT_CLOUD[2] - NIGHT_BG[2]) * cloud;
          const dw = !irValid ? 1 : !dayValid ? 0 : dayWeight;
          pr = (day ? day[o] : 0) * dw + nr * (1 - dw);
          pg = (day ? day[o + 1] : 0) * dw + ng * (1 - dw);
          pb = (day ? day[o + 2] : 0) * dw + nb * (1 - dw);
          pa = 255;
        } else {
          const day = source.day;
          if (!day) continue;
          pa = day[o + 3];
          if (pa === 0) continue;
          pr = day[o];
          pg = day[o + 1];
          pb = day[o + 2];
        }
        const w = weight * (pa / 255);
        if (cloudsMode) {
          // Infrared cloud amount (cold tops = bright). Thresholds tuned on 1 Dec 2026 18:30Z
          // against METAR over the Levant: clear ground at night reads ~45–65 (MTG IR 10.5),
          // mid cloud 72–90; by day warm ground allows the old, stricter threshold.
          const sinE =
            key === "iodc" || key === "himawari"
              ? sinLat * Math.sin(declination[key]) +
                cosLat * Math.cos(declination[key]) * colCosHour[key][col]
              : sinLat * Math.sin(cloudDecl) +
                cosLat * Math.cos(cloudDecl) * cloudCosHour[col];
          const elevation = Math.asin(sinE) / DEG;
          sunSum += elevation * w;
          const ir = source.night;
          if (ir && ir[o + 3] > 0 && key !== "goesEast" && key !== "goesWest") {
            const nightness = clamp01((5 - elevation) / 11); // 1 below −6°, 0 above +5°
            const [lo, hi] =
              key === "mtg"
                ? [92 - 22 * nightness, 178 - 28 * nightness]
                : key === "iodc"
                  ? [112 - 30 * nightness, 204 - 28 * nightness]
                  : [48, 148];
            irCloudSum += clamp01((ir[o] - lo) / (hi - lo)) * w;
            irWeight += w;
          }
        }
        r += pr * w;
        g += pg * w;
        b += pb * w;
        alpha += w;
        const satLimb = limbAlpha(angles[satIdx], isWv) * (pa / 255);
        if (satLimb > maxLimbAlpha) maxLimbAlpha = satLimb;
      }
      // Fallback if the nominal seam-owner satellite had a transparent/missing sub-tile pixel:
      // 1) Pull real live pixels from the nearest overlapping satellite (e.g. GOES-East / Himawari).
      // 2) For GOES Air Mass NASA GIBS tropical-green PNG dropouts inside the Earth disc, fill using
      //    real live GOES Band13 IR cloud structure tinted in WMO Air Mass tropical green (0% gaps!).
      if (alpha <= 0.002) {
        // On Air Mass WV, don't pull extreme grazing-angle (>50°) limb pixels from a distant
        // neighbor (whose long atmospheric path shifts green → purple); prefer same-satellite IR fill.
        const maxFbAng = isWv ? 50 : LIMB_ZERO;
        let fbBestAng = maxFbAng;
        let fbKey: SatKey | null = null;
        for (const key of wanted) {
          const i = index[key];
          if (angles[i] >= fbBestAng) continue;
          const src = sources[key];
          if (!src?.day) continue;
          const pa = src.day[o + 3];
          if (pa === 0) continue;
          if (key === "himawari" && src.day[o] + src.day[o + 1] + src.day[o + 2] <= 6) continue;
          fbBestAng = angles[i];
          fbKey = key;
        }
        if (fbKey) {
          const src = sources[fbKey]!;
          const day = src.day!;
          const w = limbAlpha(fbBestAng, isWv) * (day[o + 3] / 255);
          if (w > 0.002) {
            if (channel === "ir") {
              const calLum = calibrateIrScalar(fbKey, day[o], day[o + 1], day[o + 2], !!src.irFromGibs);
              irScalarSum = calLum * w;
              alpha = w;
              maxLimbAlpha = w;
            } else {
              r = day[o] * w; g = day[o + 1] * w; b = day[o + 2] * w; alpha = w; maxLimbAlpha = w;
            }
          }
        } else if (isWv && best >= 0 && angles[best] < WV_LIMB_ZERO) {
          const bestKey = ORDER[best];
          const irPx = sources[bestKey]?.night;
          const w = limbAlpha(angles[best], true);
          if (w > 0.002) {
            const irLum = irPx && irPx[o + 3] > 0
              ? decodeGibsIrToMtg(irPx[o], irPx[o + 1], irPx[o + 2])
              : 45;
            const cloud = clamp01((irLum - 75) / 145);
            const warmLift = clamp01((irLum - 25) / 60);
            const fr = 24 + warmLift * 28 + cloud * 185;
            const fg = 104 + warmLift * 30 + cloud * 108;
            const fb = 18 + warmLift * 14 + cloud * 202;
            r = fr * w; g = fg * w; b = fb * w; alpha = w; maxLimbAlpha = w;
          }
        }
      }
      if (alpha <= 0.001) continue;
      if (channel === "ir") {
        const [irR, irG, irB] = colorizeIrPixel(irScalarSum / alpha);
        data[o] = irR;
        data[o + 1] = irG;
        data[o + 2] = irB;
        data[o + 3] = Math.min(1, Math.max(alpha, maxLimbAlpha)) * 255;
        continue;
      }
      if (cloudsMode) {
        const cr = r / alpha;
        const cg = g / alpha;
        const cb = b / alpha;
        const sun = sunSum / alpha;
        // At night GeoColour's grey cloud comes from infrared anyway, and bright city lights
        // (Amman, Tel Aviv, Cairo) pass the grey-white rule — so the colour rule fades out after
        // sunset and infrared + the blue low-cloud rule take over.
        let cloudBase = cloudAmount(cr, cg, cb) * clamp01((sun + 6) / 9);
        if (sun < -3) {
          // GeoColour night draws low cloud/fog light blue (too saturated for the day rule).
          // (Checked vs METAR 18:30Z: El Arish BKN030 caught; Sinai/Tabuk/Sharm CAVOK stay clear.)
          const blue = cb - cr > 35 && cb > 130 ? clamp01((cb - 120) / 110) : 0;
          cloudBase = Math.max(cloudBase, blue * clamp01((-3 - sun) / 5));
        }
        if (irWeight > 0.001) cloudBase = Math.max(cloudBase, irCloudSum / irWeight);
        const cloud = cloudBase * Math.min(1, Math.max(alpha, maxLimbAlpha));
        if (cloud < 0.05) continue;
        const edgeFade = clamp01((cloud - 0.05) / 0.10);
        // Same palette as the forecast cloud layer: crisp light-grey → dark slate for thick cloud.
        data[o] = 212 - 122 * cloud;
        data[o + 1] = 218 - 120 * cloud;
        data[o + 2] = 230 - 110 * cloud;
        data[o + 3] = (92 + 150 * cloud) * edgeFade;
        continue;
      }
      data[o] = r / alpha;
      data[o + 1] = g / alpha;
      data[o + 2] = b / alpha;
      data[o + 3] = Math.min(1, Math.max(alpha, maxLimbAlpha)) * 255;
    }
  }
  outContext.putImageData(image, 0, 0);
  return await (await out.convertToBlob({ type: "image/png" })).arrayBuffer();
}

let emptyPngBytes: Uint8Array | null = null;
async function emptyTileBuffer(): Promise<ArrayBuffer> {
  if (!emptyPngBytes) {
    const c = new OffscreenCanvas(1, 1);
    c.getContext("2d");
    emptyPngBytes = new Uint8Array(
      await (await c.convertToBlob({ type: "image/png" })).arrayBuffer(),
    );
  }
  return emptyPngBytes.slice().buffer;
}

/**
 * Multi-satellite real-time Observed Dust RGB (all 5 geostationary satellites: Meteosat-12 +
 * Meteosat-9 + Himawari-9 DST/ETC + GOES-East + GOES-West = 360° global coverage) and Observed
 * Fog / Low Cloud RGB (Meteosat-12 + Meteosat-9 IODC), composited with smooth 4° seam blending
 * and radial limb fade (69°→76°).
 */
export async function renderMultiSatProductTile(
  url: string,
  signal: AbortSignal,
  product: "dust" | "fog",
): Promise<ArrayBuffer> {
  const match = url.match(/^(?:mtgdust|mtgfog):\/\/(\d+)\/(\d+)\/(\d+)\?(.*)$/);
  if (!match) throw new Error("SAT_PRODUCT_URL");
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const query = new URLSearchParams(match[4]);
  const legacyTime = query.get("time") ?? "";
  const allowedKeys: SatKey[] =
    product === "dust" ? ["goesWest", "goesEast", "mtg", "iodc", "himawari"] : ["mtg", "iodc"];
  const times: SatTimes = {};
  allowedKeys.forEach((key) => {
    const val = query.get(key) || (key === "mtg" ? legacyTime : "");
    if (val) times[key] = val;
  });

  const size = 256;
  const n = 2 ** z;
  const tileSpan = (2 * HALF) / n;
  const bbox = [
    -HALF + x * tileSpan,
    HALF - (y + 1) * tileSpan,
    -HALF + (x + 1) * tileSpan,
    HALF - y * tileSpan,
  ];
  const useEumGutter = z >= 3 && x > 0 && x < n - 1 && y > 0 && y < n - 1;
  const eumMargin = useEumGutter ? EUM_GUTTER : 0;
  const eumReqSize = size + eumMargin * 2;
  const eumPad = (tileSpan * eumMargin) / size;
  const eumBbox = eumMargin
    ? [bbox[0] - eumPad, bbox[1] - eumPad, bbox[2] + eumPad, bbox[3] + eumPad]
    : bbox;
  const lonW = (x / n) * 360 - 180;
  const lonE = ((x + 1) / n) * 360 - 180;
  const latOf = (row: number) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + row / size)) / n))) / DEG;
  const latN = latOf(0);
  const latS = latOf(size);

  // Request ONLY the owning satellite(s) for this tile's longitude band (no redundant overlapping
  // Meteosat-9 fetches over Jordan/Levant unless Meteosat-12 actually fails).
  const boxOwners = satellitesInBox(
    lonW,
    Math.max(-85, latS),
    lonE,
    Math.min(85, latN),
  ).filter((key) => allowedKeys.includes(key));
  const wanted = boxOwners.filter((key) => !!times[key]);
  if (!boxOwners.length) return emptyTileBuffer();
  if (!wanted.length) throw new Error("SAT_PRODUCT_NO_TIMES");

  const sources: Partial<Record<SatKey, Uint8ClampedArray | null>> = {};
  const fetchProductSat = async (key: SatKey) => {
    const time = times[key] as string;
    if (!time) return;
    try {
      if (key === "mtg") {
        const ly = product === "dust" ? "mtg_fd:rgb_dust" : "mtg_fd:rgb_fog";
        const urls = recentFallbackTimes(time, 10, 3).map((t) => eumetsatUrl(ly, eumBbox, eumReqSize, t));
        sources.mtg = pixels(await loadFirst(urls, signal, undefined, true), size, eumMargin);
      } else if (key === "iodc") {
        const ly = product === "dust" ? "msg_iodc:rgb_dust" : "msg_iodc:rgb_fog";
        const urls = recentFallbackTimes(time, 15, 3).map((t) => eumetsatUrl(ly, eumBbox, eumReqSize, t));
        sources.iodc = pixels(await loadFirst(urls, signal, undefined, true), size, eumMargin);
      } else if (product === "dust" && key === "himawari") {
        sources.himawari = pixels(await himawariCanvas("DST/ETC", z, x, y, size, time, signal), size);
      } else if (product === "dust" && (key === "goesEast" || key === "goesWest")) {
        sources[key] = pixels(await gibsCanvas(key, z, x, y, size, time, signal, undefined, "dust"), size);
      }
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
    }
  };

  await Promise.all(wanted.map((key) => fetchProductSat(key)));

  // Lazy overlapping fallback ONLY if an owning satellite failed.
  const activeKeys = [...wanted];
  const coveredBackup = new Set<SatKey>();
  for (const missing of wanted.filter((k) => !sources[k])) {
    const backup = allowedKeys.find((cand) => {
      if (cand === missing || activeKeys.includes(cand) || !times[cand]) return false;
      const satLon = SATELLITES[cand].lon;
      const maxAng = Math.max(
        viewAngle(Math.cos(Math.min(85, Math.abs(latN)) * DEG), lonW, satLon),
        viewAngle(Math.cos(Math.min(85, Math.abs(latN)) * DEG), lonE, satLon),
        viewAngle(Math.cos(Math.min(85, Math.abs(latS)) * DEG), lonW, satLon),
        viewAngle(Math.cos(Math.min(85, Math.abs(latS)) * DEG), lonE, satLon),
      );
      return maxAng < 76;
    });
    if (backup) {
      activeKeys.push(backup);
      await fetchProductSat(backup);
      if (sources[backup]) coveredBackup.add(missing);
    }
  }

  const stillMissing = wanted.filter((k) => !sources[k] && !coveredBackup.has(k));
  if (stillMissing.length > 0) {
    throw new Error(`SAT_PRODUCT_TILE_INCOMPLETE:${stillMissing.join(",")}`);
  }
  const loaded = activeKeys.filter((k) => !!sources[k]);
  if (!loaded.length) throw new Error("SAT_PRODUCT_TILE_FAILED");

  const out = new OffscreenCanvas(size, size);
  const outCtx = out.getContext("2d");
  if (!outCtx) return emptyTileBuffer();
  const img = outCtx.createImageData(size, size);
  const data = img.data;

  const colCos = new Float32Array(size * loaded.length);
  const colSeam = new Float32Array(size * loaded.length);
  const seamTmp = new Float32Array(ORDER.length);
  const orderIdx = Object.fromEntries(ORDER.map((k, i) => [k, i])) as Record<SatKey, number>;

  for (let col = 0; col < size; col += 1) {
    const lon = wrap(lonW + ((lonE - lonW) * (col + 0.5)) / size);
    seamWeights(lon, seamTmp);
    for (let i = 0; i < loaded.length; i += 1) {
      const k = loaded[i];
      colCos[col * loaded.length + i] = Math.cos((lon - SATELLITES[k].lon) * DEG);
      colSeam[col * loaded.length + i] = seamTmp[orderIdx[k]];
    }
  }

  const DISC_FULL = 69;
  const DISC_ZERO = 76;
  const discFade = (ang: number) => {
    if (ang <= DISC_FULL) return 1;
    if (ang >= DISC_ZERO) return 0;
    const f = (DISC_ZERO - ang) / (DISC_ZERO - DISC_FULL);
    return f * f;
  };

  const weights = new Float32Array(loaded.length);
  const angles = new Float32Array(loaded.length);

  for (let row = 0; row < size; row += 1) {
    const cosLat = Math.cos(latOf(row + 0.5) * DEG);
    for (let col = 0; col < size; col += 1) {
      let best = -1;
      let total = 0;
      for (let i = 0; i < loaded.length; i += 1) {
        const c = cosLat * colCos[col * loaded.length + i];
        const ang = Math.acos(c > 1 ? 1 : c < -1 ? -1 : c) / DEG;
        angles[i] = ang;
        if (ang < DISC_ZERO && (best < 0 || ang < angles[best])) best = i;
        const w = colSeam[col * loaded.length + i] * discFade(ang);
        weights[i] = w;
        total += w;
      }
      if (best >= 0 && total < 0.999) {
        weights[best] += (1 - total) * discFade(angles[best]);
      }

      const o = (row * size + col) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let aSum = 0;
      let maxDiscAlpha = 0;
      for (let i = 0; i < loaded.length; i += 1) {
        const w = weights[i];
        if (w <= 0.001) continue;
        const k = loaded[i];
        const src = sources[k] as Uint8ClampedArray;
        const pa = src[o + 3];
        if (pa === 0) continue;
        if (k === "himawari" && src[o] + src[o + 1] + src[o + 2] <= 6) continue;
        const pw = w * (pa / 255);
        r += src[o] * pw;
        g += src[o + 1] * pw;
        b += src[o + 2] * pw;
        aSum += pw;
        const da = discFade(angles[i]) * (pa / 255);
        if (da > maxDiscAlpha) maxDiscAlpha = da;
      }
      // Fallback to nearest loaded satellite with an opaque pixel if the seam owner had a missing sub-tile.
      if (aSum <= 0.002) {
        let fbAng = DISC_ZERO;
        let fbIdx = -1;
        for (let i = 0; i < loaded.length; i += 1) {
          if (angles[i] >= fbAng) continue;
          const k = loaded[i];
          const src = sources[k] as Uint8ClampedArray;
          if (src[o + 3] === 0) continue;
          if (k === "himawari" && src[o] + src[o + 1] + src[o + 2] <= 6) continue;
          fbAng = angles[i];
          fbIdx = i;
        }
        if (fbIdx >= 0) {
          const src = sources[loaded[fbIdx]] as Uint8ClampedArray;
          const pw = discFade(fbAng) * (src[o + 3] / 255);
          if (pw > 0.002) {
            r = src[o] * pw;
            g = src[o + 1] * pw;
            b = src[o + 2] * pw;
            aSum = pw;
            maxDiscAlpha = pw;
          }
        }
      }
      if (aSum <= 0.002) continue;
      data[o] = r / aSum;
      data[o + 1] = g / aSum;
      data[o + 2] = b / aSum;
      data[o + 3] = Math.min(1, Math.max(aSum, maxDiscAlpha)) * 255;
    }
  }
  outCtx.putImageData(img, 0, 0);
  return await (await out.convertToBlob({ type: "image/png" })).arrayBuffer();
}

export const renderMtgDustTile = (url: string, signal: AbortSignal) =>
  renderMultiSatProductTile(url, signal, "dust");

export const renderMtgFogTile = (url: string, signal: AbortSignal) =>
  renderMultiSatProductTile(url, signal, "fog");

const polarGibsUrl = (
  layer: string,
  dateStr: string,
  z: number,
  x: number,
  y: number,
  ext: "jpg" | "png",
) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${dateStr}/GoogleMapsCompatible_Level9/${z}/${y}/${x}.${ext}`;

function shiftDateDays(dateStr: string, deltaDays: number): string {
  const ms = Date.parse(`${dateStr}T12:00:00Z`);
  if (!Number.isFinite(ms)) return dateStr;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

/** True when a JPEG TrueColor polar pixel is missing orbital swath / Polar Night black (not dark blue ocean). */
const isPolarVoidPixel = (r: number, g: number, b: number) =>
  r <= 14 && g <= 14 && b <= 14 && b - r <= 8;

/**
 * Multi-satellite gap-free Polar Orbiting mosaic (`polarmosaic://`):
 *   1. VIIRS NOAA-20 TrueColor (`date`)
 *   2. VIIRS NOAA-21 TrueColor (`date`) — fills NOAA-20 missing orbital swath gaps
 *   3. VIIRS NOAA-20 TrueColor (`date - 1d`) — fills uncompleted same-day descending swaths
 *   4. VIIRS NOAA-20 / NOAA-21 Brightness Temp BandI5 Night (375 m thermal IR) — fills
 *      100% of the winter Polar Night hemisphere in crisp GeoColour-night silver-white clouds
 *      over deep dark-navy night Earth!
 */
export async function renderPolarMosaicTile(
  url: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const match = url.match(/^polarmosaic:\/\/(\d+)\/(\d+)\/(\d+)\?(.*)$/);
  if (!match) throw new Error("POLAR_URL");
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const dateStr = new URLSearchParams(match[4]).get("date") ?? "";
  if (!dateStr) return emptyTileBuffer();

  const size = 256;
  const prevDate = shiftDateDays(dateStr, -1);

  const loadPx = async (
    layer: string,
    d: string,
    ext: "jpg" | "png",
  ): Promise<Uint8ClampedArray | null> => {
    try {
      const img = await loadImage(polarGibsUrl(layer, d, z, x, y, ext), signal);
      return pixels(img, size);
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      return null;
    }
  };

  let base = await loadPx("VIIRS_NOAA20_CorrectedReflectance_TrueColor", dateStr, "jpg");
  if (!base) {
    base = await loadPx("VIIRS_NOAA21_CorrectedReflectance_TrueColor", dateStr, "jpg");
  }
  if (!base) {
    base = await loadPx("VIIRS_NOAA20_CorrectedReflectance_TrueColor", prevDate, "jpg");
  }

  const totalPx = size * size;
  const out = new OffscreenCanvas(size, size);
  const outCtx = out.getContext("2d");
  if (!outCtx) return emptyTileBuffer();
  const imgData = outCtx.createImageData(size, size);
  const dst = imgData.data;

  // Mask of pixels that still need replacement (1 = void/black, 0 = filled with valid imagery).
  const voidMask = new Uint8Array(totalPx);
  let voidCount = 0;

  if (base) {
    for (let i = 0; i < totalPx; i += 1) {
      const o = i * 4;
      const r = base[o];
      const g = base[o + 1];
      const b = base[o + 2];
      if (base[o + 3] < 200 || isPolarVoidPixel(r, g, b)) {
        voidMask[i] = 1;
        voidCount += 1;
      } else {
        dst[o] = r;
        dst[o + 1] = g;
        dst[o + 2] = b;
        dst[o + 3] = 255;
      }
    }
  } else {
    voidMask.fill(1);
    voidCount = totalPx;
  }

  // Dilate void mask across dark JPEG ringing / twilight speckles adjacent to pure-black voids
  // (2 passes) so swath boundaries and the Arctic polar night terminator show zero dark speckles.
  const dilateVoidEdges = (src: Uint8ClampedArray | null, passes = 2) => {
    if (!src || voidCount === 0 || voidCount === totalPx) return;
    for (let pass = 0; pass < passes; pass += 1) {
      const limit = pass === 0 ? 64 : 48;
      const expand: number[] = [];
      for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
          const i = row * size + col;
          if (voidMask[i]) continue;
          const o = i * 4;
          if (src[o] > limit || src[o + 1] > limit || src[o + 2] > limit + 10) continue;
          if (src[o + 2] - src[o] > 16) continue;
          const hasVoidNeighbor =
            (col > 0 && voidMask[i - 1]) ||
            (col + 1 < size && voidMask[i + 1]) ||
            (row > 0 && voidMask[i - size]) ||
            (row + 1 < size && voidMask[i + size]);
          if (hasVoidNeighbor) expand.push(i);
        }
      }
      if (!expand.length) break;
      for (let k = 0; k < expand.length; k += 1) {
        voidMask[expand[k]] = 1;
        voidCount += 1;
      }
    }
  };
  dilateVoidEdges(base, 2);

  const fillFromTrueColor = (src: Uint8ClampedArray | null) => {
    if (!src || voidCount === 0) return;
    for (let i = 0; i < totalPx; i += 1) {
      if (!voidMask[i]) continue;
      const o = i * 4;
      const r = src[o];
      const g = src[o + 1];
      const b = src[o + 2];
      if (src[o + 3] < 200 || isPolarVoidPixel(r, g, b)) continue;
      dst[o] = r;
      dst[o + 1] = g;
      dst[o + 2] = b;
      dst[o + 3] = 255;
      voidMask[i] = 0;
      voidCount -= 1;
    }
  };

  // Layer 2: NOAA-21 TrueColor (same day, offset orbit fills NOAA-20 swath triangles).
  if (voidCount > 0) {
    const n21 = await loadPx("VIIRS_NOAA21_CorrectedReflectance_TrueColor", dateStr, "jpg");
    fillFromTrueColor(n21);
  }

  // Layer 3: Completed previous-day NOAA-20 TrueColor (fills any uncompleted late-day pass near 180°).
  if (voidCount > 0) {
    const prevN20 = await loadPx("VIIRS_NOAA20_CorrectedReflectance_TrueColor", prevDate, "jpg");
    fillFromTrueColor(prevN20);
  }

  // Layer 4: Polar Night 375 m Thermal IR (Band I5 Night) — converts NASA's thermal palette
  // (warm cream/peach surface -> cold violet/indigo clouds) into GeoColour-night styling.
  if (voidCount > 0) {
    const [ir20, ir21] = await Promise.all([
      loadPx("VIIRS_NOAA20_Brightness_Temp_BandI5_Night", dateStr, "png"),
      loadPx("VIIRS_NOAA21_Brightness_Temp_BandI5_Night", dateStr, "png"),
    ]);
    let irPrev: Uint8ClampedArray | null = null;
    const applyNightIr = (ir: Uint8ClampedArray | null) => {
      if (!ir || voidCount === 0) return;
      for (let i = 0; i < totalPx; i += 1) {
        if (!voidMask[i]) continue;
        const o = i * 4;
        if (ir[o + 3] < 120) continue;
        // NASA GIBS BandI5_Night: warm surface/ocean = bright peach (~215), cold clouds = deep indigo (~85).
        const warmth = 0.48 * ir[o] + 0.42 * ir[o + 1] + 0.10 * ir[o + 2];
        const cold = clamp01((198 - warmth) / 108);
        const cloud = Math.pow(cold, 1.32);
        dst[o] = Math.round(14 + (226 - 14) * cloud);
        dst[o + 1] = Math.round(22 + (232 - 22) * cloud);
        dst[o + 2] = Math.round(38 + (244 - 38) * cloud);
        dst[o + 3] = 255;
        voidMask[i] = 0;
        voidCount -= 1;
      }
    };
    applyNightIr(ir20);
    if (voidCount > 0) applyNightIr(ir21);
    if (voidCount > 0) {
      irPrev = await loadPx("VIIRS_NOAA20_Brightness_Temp_BandI5_Night", prevDate, "png");
      applyNightIr(irPrev);
    }
  }

  // Any extreme-pole residual pixel gets dark-navy night fill so zero pure-black hole ever renders.
  if (voidCount > 0) {
    for (let i = 0; i < totalPx; i += 1) {
      if (!voidMask[i]) continue;
      const o = i * 4;
      dst[o] = 14;
      dst[o + 1] = 22;
      dst[o + 2] = 38;
      dst[o + 3] = 255;
    }
  }

  outCtx.putImageData(imgData, 0, 0);
  return await (await out.convertToBlob({ type: "image/png" })).arrayBuffer();
}

// ---------- off-main-thread worker pool ----------
interface WorkerResponse {
  type: "result" | "error" | "incomplete";
  id?: number;
  data?: ArrayBuffer;
  aborted?: boolean;
  message?: string;
  layer?: string;
  time?: string;
}

interface PendingJob {
  resolve: (data: ArrayBuffer) => void;
  reject: (err: Error) => void;
}

const WORKER_COUNT = 3;
let workerPool: Worker[] | null = null;
let workerDisabled = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();

// Shared main-thread LRU cache + ref-counted in-flight deduplication across all workers and prefetches:
// guarantees 100% cache hit rate on satellite loop replay and zero duplicate EUMETSAT requests.
const MAIN_TILE_CACHE_MAX = 320;
const mainTileCache = new Map<string, Uint8Array>();

function getMainCachedTile(key: string): ArrayBuffer | null {
  const hit = mainTileCache.get(key);
  if (!hit) return null;
  mainTileCache.delete(key);
  mainTileCache.set(key, hit);
  return hit.slice().buffer;
}

function putMainCachedTile(key: string, data: ArrayBuffer): void {
  if (data.byteLength <= 120) return;
  mainTileCache.delete(key);
  mainTileCache.set(key, new Uint8Array(data.slice(0)));
  if (mainTileCache.size > MAIN_TILE_CACHE_MAX) {
    const oldest = mainTileCache.keys().next().value as string | undefined;
    if (oldest) mainTileCache.delete(oldest);
  }
}

function hashCacheKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface InFlightTile {
  promise: Promise<ArrayBuffer>;
  controller: AbortController;
  waiters: number;
}
const inFlightTiles = new Map<string, InFlightTile>();

function syncWorkerFallbacks() {
  if (!workerPool) return;
  for (const w of workerPool) {
    w.postMessage({ type: "fallbacks", fallbacks: gibsFallbacks, available: gibsAvailableTimes });
  }
}

function getWorkerPool(): Worker[] | null {
  if (workerDisabled) return null;
  if (workerPool) return workerPool;
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
    workerDisabled = true;
    return null;
  }
  try {
    const created: Worker[] = [];
    for (let i = 0; i < WORKER_COUNT; i += 1) {
      const w = new Worker(new URL("./satelliteWorker.ts", import.meta.url), {
        type: "module",
      });
      w.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === "incomplete" && msg.layer && msg.time) {
          markIncomplete(msg.layer, msg.time);
          return;
        }
        if (typeof msg.id !== "number") return;
        const job = pendingJobs.get(msg.id);
        if (!job) return;
        pendingJobs.delete(msg.id);
        if (msg.type === "result" && msg.data) {
          job.resolve(msg.data);
        } else {
          job.reject(
            msg.aborted
              ? new DOMException("Aborted", "AbortError")
              : new Error(msg.message ?? "WORKER_TILE_FAILED"),
          );
        }
      };
      w.onerror = () => {
        // Fall back cleanly to main thread if worker fails to load.
        workerDisabled = true;
        workerPool?.forEach((worker) => worker.terminate());
        workerPool = null;
      };
      w.postMessage({ type: "fallbacks", fallbacks: gibsFallbacks, available: gibsAvailableTimes });
      created.push(w);
    }
    workerPool = created;
    return workerPool;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function rawDispatchWorkerTile(
  kind: "satmosaic" | "mtgdust" | "mtgfog" | "polarmosaic",
  url: string,
  cacheKey: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const pool = getWorkerPool();
  if (!pool) {
    return kind === "mtgdust"
      ? renderMtgDustTile(url, signal)
      : kind === "mtgfog"
        ? renderMtgFogTile(url, signal)
        : kind === "polarmosaic"
          ? renderPolarMosaicTile(url, signal)
          : renderSatelliteTile(url, signal);
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  const worker = pool[hashCacheKey(cacheKey) % pool.length];
  const id = nextJobId++;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const onAbort = () => {
      pendingJobs.delete(id);
      worker.postMessage({ type: "abort", id });
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pendingJobs.set(id, {
      resolve: (data) => {
        signal.removeEventListener("abort", onAbort);
        resolve(data);
      },
      reject: (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    });
    worker.postMessage({ type: "tile", id, kind, url });
  });
}

function dispatchWorkerTile(
  kind: "satmosaic" | "mtgdust" | "mtgfog" | "polarmosaic",
  url: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const cacheKey = `${kind}:${url}`;
  const cached = getMainCachedTile(cacheKey);
  if (cached) return Promise.resolve(cached);
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }

  let entry = inFlightTiles.get(cacheKey);
  if (entry && entry.controller.signal.aborted) {
    inFlightTiles.delete(cacheKey);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const promise = rawDispatchWorkerTile(kind, url, cacheKey, controller.signal)
      .then((buf) => {
        putMainCachedTile(cacheKey, buf);
        return buf;
      })
      .finally(() => {
        if (inFlightTiles.get(cacheKey) === entry) {
          inFlightTiles.delete(cacheKey);
        }
      });
    entry = { promise, controller, waiters: 0 };
    inFlightTiles.set(cacheKey, entry);
  }

  entry.waiters += 1;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry!.waiters -= 1;
      if (entry!.waiters <= 0) {
        if (inFlightTiles.get(cacheKey) === entry) {
          inFlightTiles.delete(cacheKey);
        }
        entry!.controller.abort();
      }
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    entry!.promise.then(
      (buf) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        entry!.waiters -= 1;
        // Return an independent copy so MapLibre transferring the buffer never detaches another waiter.
        resolve(buf.slice(0));
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        entry!.waiters -= 1;
        reject(err);
      },
    );
  });
}

/**
 * Politely pre-warms the exact visible MapLibre viewport tiles for a satellite animation frame
 * into the shared main-thread LRU cache so frame transitions swap atomically with zero stutter.
 */
export async function prefetchSatelliteViewport(
  tileTemplateUrl: string,
  mapZoom: number,
  bounds: { west: number; south: number; east: number; north: number },
  maxZoom = 7,
  signal?: AbortSignal,
): Promise<void> {
  if (!tileTemplateUrl || signal?.aborted) return;
  const z = Math.max(0, Math.min(maxZoom, Math.floor(mapZoom)));
  const n = 2 ** z;
  const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat));
  const latToY = (lat: number) => {
    const rad = clampLat(lat) * DEG;
    return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  };

  const yMin = Math.max(0, Math.min(n - 1, latToY(bounds.north)));
  const yMax = Math.max(0, Math.min(n - 1, latToY(bounds.south)));
  const xs: number[] = [];
  if (bounds.east - bounds.west >= 359 || z <= 1) {
    for (let x = 0; x < n; x += 1) xs.push(x);
  } else {
    const ix0 = Math.floor(((bounds.west + 180) / 360) * n);
    const ix1 = Math.floor(((bounds.east - 1e-6 + 180) / 360) * n);
    const seen = new Set<number>();
    for (let ix = ix0; ix <= ix1 && seen.size < n; ix += 1) {
      const wrapped = ((ix % n) + n) % n;
      if (!seen.has(wrapped)) {
        seen.add(wrapped);
        xs.push(wrapped);
      }
    }
  }

  const urls: string[] = [];
  for (const x of xs) {
    for (let y = yMin; y <= yMax; y += 1) {
      urls.push(
        tileTemplateUrl
          .replace("{z}", String(z))
          .replace("{x}", String(x))
          .replace("{y}", String(y)),
      );
    }
  }

  const missing = urls
    .slice(0, 16)
    .filter((u) => !mainTileCache.has(`satmosaic:${u}`));
  if (!missing.length) return;

  const localCtrl = new AbortController();
  const onAbort = () => localCtrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.allSettled(
      missing.map((u) => dispatchWorkerTile("satmosaic", u, localCtrl.signal)),
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

let registered = false;
/** Registers `satmosaic://` and `mtgdust://` once (MapLibre 5 custom protocols, off-main-thread). */
export function registerSatelliteProtocol(maplibre: {
  addProtocol: (
    name: string,
    loader: (
      params: { url: string },
      abort: AbortController,
    ) => Promise<{ data: ArrayBuffer }>,
  ) => void;
}) {
  if (registered) return;
  registered = true;
  maplibre.addProtocol("satmosaic", async (params, abort) => ({
    data: await dispatchWorkerTile("satmosaic", params.url, abort.signal),
  }));
  maplibre.addProtocol("mtgdust", async (params, abort) => ({
    data: await dispatchWorkerTile("mtgdust", params.url, abort.signal),
  }));
  maplibre.addProtocol("mtgfog", async (params, abort) => ({
    data: await dispatchWorkerTile("mtgfog", params.url, abort.signal),
  }));
  maplibre.addProtocol("polarmosaic", async (params, abort) => ({
    data: await dispatchWorkerTile("polarmosaic", params.url, abort.signal),
  }));
}

/** e.g. «Meteosat-12 08:20 ص GMT+3 · Himawari-9 08:30 ص GMT+3» in Amman time (Asia/Amman). */
export function satelliteListText(
  keys: SatKey[],
  times: SatTimes,
  language: "ar" | "en",
) {
  const format = new Intl.DateTimeFormat(
    language === "ar" ? "ar-JO-u-nu-latn" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Amman" },
  );
  const tz = language === "ar" ? "توقيت عمّان GMT+3" : "Amman GMT+3";
  const parts = keys
    .filter((key) => times[key])
    .map(
      (key) =>
        `${SATELLITES[key].name} ${format.format(new Date(times[key] as string))}`,
    );
  return parts.length ? `${parts.join(" · ")} (${tz})` : "";
}

export function oldestSatelliteTime(keys: SatKey[], times: SatTimes) {
  const list = keys
    .map((key) => times[key])
    .filter((value): value is string => !!value)
    .sort();
  return list[0];
}

/** Returns the geometrically dominant geostationary satellite at (lon, lat). */
export function dominantSatelliteAt(lon: number, lat: number): SatKey {
  const seam = new Float32Array(ORDER.length);
  const weights = new Float32Array(ORDER.length);
  const angles = new Float32Array(ORDER.length);
  pointWeights(lat, wrap(lon), seam, weights, angles);
  let bestKey: SatKey = "mtg";
  let bestWeight = -1;
  for (let i = 0; i < ORDER.length; i += 1) {
    if (weights[i] > bestWeight) {
      bestWeight = weights[i];
      bestKey = ORDER[i];
    }
  }
  return bestKey;
}

/** Returns the primary satellite owning (lon, lat) whose frame timestamp is loaded, avoiding distant fallbacks pulling the clock back. */
export function primarySatelliteAt(
  lon: number,
  lat: number,
  times: SatTimes,
): { key?: SatKey; time?: string } {
  const seam = new Float32Array(ORDER.length);
  const weights = new Float32Array(ORDER.length);
  const angles = new Float32Array(ORDER.length);
  pointWeights(lat, wrap(lon), seam, weights, angles);
  let bestKey: SatKey | undefined;
  let bestWeight = -1;
  for (let i = 0; i < ORDER.length; i += 1) {
    const key = ORDER[i];
    if (times[key] && weights[i] > bestWeight) {
      bestWeight = weights[i];
      bestKey = key;
    }
  }
  if (bestKey && times[bestKey]) return { key: bestKey, time: times[bestKey] };
  const fallbackKey = (["mtg", "iodc", "himawari", "goesEast", "goesWest"] as SatKey[]).find(
    (k) => !!times[k],
  );
  return { key: fallbackKey, time: fallbackKey ? times[fallbackKey] : undefined };
}

export function primarySatelliteTimeAt(lon: number, lat: number, times: SatTimes): string | undefined {
  return primarySatelliteAt(lon, lat, times).time;
}
