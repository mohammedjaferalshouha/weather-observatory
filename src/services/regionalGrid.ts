/**
 * One cached Open-Meteo multi-point request over the Middle East that feeds:
 *  - pressure centres (L/H markers)          -> pressure_msl
 *  - thunderstorm potential forecast layer     -> cape
 *  - total cloud-cover forecast layer (+6…+72) -> cloud_cover
 * Model: ECMWF IFS 0.25° (best match with the MTG satellite cloud over the Levant in our
 * 1 Dec 2026 check). Grid: 1.5°, lat 19.5–42, lon 24–57 = 16 × 23 = 368 points.
 * Open-Meteo counts one call per point (x-ratelimit-cost header = number of points), so
 * one load ≈ 368 of the free 10,000 calls/day per IP. Cached 60 minutes and refreshed
 * while the map stays open (only when the tab is visible).
 */
export type GridVariable = 'pressure_msl' | 'cape' | 'cloud_cover';

export const GRID_MODEL = 'ecmwf_ifs025';
export const GRID_DOMAIN = { latMin: 19.5, latMax: 42, lonMin: 24, lonMax: 57, step: 1.5 };
export const GRID_CACHE_TTL = 60 * 60 * 1000;
const CACHE_TTL = GRID_CACHE_TTL;
const VARIABLES: GridVariable[] = ['pressure_msl', 'cape', 'cloud_cover'];

export interface RegionalGrid {
  expiresAt: number;
  /** Model run (initialisation) time, ISO, when Open-Meteo reports it. */
  runTime?: string;
  lats: number[];
  lons: number[];
  times: string[];
  /** values[variable][t][latIndex][lonIndex] */
  values: Record<GridVariable, number[][][]>;
}

let cache: RegionalGrid | null = null;

async function fetchRunTime(): Promise<string | undefined> {
  try {
    const response = await fetch(`https://api.open-meteo.com/data/${GRID_MODEL}/static/meta.json`);
    if (!response.ok) return undefined;
    const meta = await response.json();
    return typeof meta.last_run_initialisation_time === 'number'
      ? new Date(meta.last_run_initialisation_time * 1000).toISOString()
      : undefined;
  } catch {
    return undefined;
  }
}
let pending: Promise<RegionalGrid> | null = null;

async function requestGrid(): Promise<RegionalGrid> {
  const lats: number[] = [];
  const lons: number[] = [];
  for (let lat = GRID_DOMAIN.latMin; lat <= GRID_DOMAIN.latMax; lat += GRID_DOMAIN.step) lats.push(lat);
  for (let lon = GRID_DOMAIN.lonMin; lon <= GRID_DOMAIN.lonMax; lon += GRID_DOMAIN.step) lons.push(lon);
  const pointLats: number[] = [];
  const pointLons: number[] = [];
  lats.forEach((lat) => lons.forEach((lon) => { pointLats.push(lat); pointLons.push(lon); }));
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', pointLats.join(','));
  url.searchParams.set('longitude', pointLons.join(','));
  url.searchParams.set('hourly', VARIABLES.join(','));
  url.searchParams.set('models', GRID_MODEL);
  url.searchParams.set('forecast_hours', '80');
  url.searchParams.set('timezone', 'UTC');
  const [response, runTime] = await Promise.all([fetch(url), fetchRunTime()]);
  if (!response.ok) throw new Error(`REGIONAL_GRID_${response.status}`);
  const payload = await response.json();
  const list = Array.isArray(payload) ? payload : [payload];
  const times: string[] = list[0]?.hourly?.time ?? [];
  const values = {} as Record<GridVariable, number[][][]>;
  VARIABLES.forEach((variable) => {
    values[variable] = times.map((_, t) => lats.map((__, i) => lons.map((___, j) => {
      const value = list[i * lons.length + j]?.hourly?.[variable]?.[t];
      return typeof value === 'number' ? value : Number.NaN;
    })));
  });
  return { expiresAt: Date.now() + CACHE_TTL, runTime, lats, lons, times, values };
}

export async function loadRegionalGrid(signal?: AbortSignal): Promise<RegionalGrid> {
  if (cache && cache.expiresAt > Date.now()) return cache;
  // Share one in-flight request between the pressure, cloud and thunderstorm layers.
  // No abort signal here: an aborted caller must not cancel the request other layers share.
  void signal;
  pending ??= requestGrid().then((grid) => { cache = grid; return grid; }).finally(() => { pending = null; });
  return pending;
}

export function gridIndexForHour(grid: RegionalGrid, forecastHour: number) {
  const target = new Date(Date.now() + forecastHour * 3600000).toISOString().slice(0, 13);
  return Math.max(0, grid.times.findIndex((time) => time.startsWith(target)));
}

export const cachedGridRunTime = () => cache?.runTime;
export const cachedGridExpiry = () => cache?.expiresAt ?? 0;

/** Valid time (ISO) of the grid hour drawn for this step. */
export function gridValidTime(grid: RegionalGrid, forecastHour: number) {
  const time = grid.times[gridIndexForHour(grid, forecastHour)];
  return time ? `${time}:00Z` : undefined;
}

export interface ColourStop { value: number; color: [number, number, number, number] }

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/**
 * Renders one grid field as a smooth PNG (bilinear interpolation, rows resampled in
 * Web-Mercator so it lines up with the map) for a MapLibre `image` source.
 */
export function renderGridImage(grid: RegionalGrid, variable: GridVariable, t: number, stops: ColourStop[]) {
  const field = grid.values[variable][t];
  const width = 480;
  const height = 420;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context || !field) return null;
  const image = context.createImageData(width, height);
  const yTop = mercY(GRID_DOMAIN.latMax);
  const yBottom = mercY(GRID_DOMAIN.latMin);
  const colour = (value: number) => {
    if (!Number.isFinite(value) || value < stops[0].value) return [0, 0, 0, 0];
    for (let k = stops.length - 1; k >= 0; k -= 1) if (value >= stops[k].value) {
      const next = stops[k + 1];
      if (!next) return stops[k].color;
      const f = (value - stops[k].value) / (next.value - stops[k].value);
      return stops[k].color.map((c, n) => c + (next.color[n] - c) * f);
    }
    return [0, 0, 0, 0];
  };
  for (let py = 0; py < height; py += 1) {
    const y = yTop + ((yBottom - yTop) * (py + 0.5)) / height;
    const lat = (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;
    const fi = (lat - GRID_DOMAIN.latMin) / GRID_DOMAIN.step;
    const i0 = Math.min(grid.lats.length - 2, Math.max(0, Math.floor(fi)));
    const di = Math.min(1, Math.max(0, fi - i0));
    for (let px = 0; px < width; px += 1) {
      const lon = GRID_DOMAIN.lonMin + ((GRID_DOMAIN.lonMax - GRID_DOMAIN.lonMin) * (px + 0.5)) / width;
      const fj = (lon - GRID_DOMAIN.lonMin) / GRID_DOMAIN.step;
      const j0 = Math.min(grid.lons.length - 2, Math.max(0, Math.floor(fj)));
      const dj = Math.min(1, Math.max(0, fj - j0));
      const v = field[i0][j0] * (1 - di) * (1 - dj) + field[i0][j0 + 1] * (1 - di) * dj
        + field[i0 + 1][j0] * di * (1 - dj) + field[i0 + 1][j0 + 1] * di * dj;
      const [r, g, b, a] = colour(v);
      const o = (py * width + px) * 4;
      image.data[o] = r; image.data[o + 1] = g; image.data[o + 2] = b; image.data[o + 3] = a;
    }
  }
  context.putImageData(image, 0, 0);
  return {
    url: canvas.toDataURL('image/png'),
    coordinates: [
      [GRID_DOMAIN.lonMin, GRID_DOMAIN.latMax],
      [GRID_DOMAIN.lonMax, GRID_DOMAIN.latMax],
      [GRID_DOMAIN.lonMax, GRID_DOMAIN.latMin],
      [GRID_DOMAIN.lonMin, GRID_DOMAIN.latMin]
    ] as [[number, number], [number, number], [number, number], [number, number]]
  };
}

/** CAPE (J/kg) → thunderstorm potential colours. */
export const capeStops: ColourStop[] = [
  { value: 250, color: [255, 245, 120, 90] },
  { value: 500, color: [255, 200, 40, 150] },
  { value: 1000, color: [255, 120, 0, 185] },
  { value: 2000, color: [220, 20, 60, 210] },
  { value: 3000, color: [150, 0, 160, 225] }
];

/** Total cloud cover (%) → white/grey veil. */
export const cloudStops: ColourStop[] = [
  { value: 10, color: [120, 135, 160, 0] },
  { value: 30, color: [120, 135, 160, 95] },
  { value: 60, color: [95, 108, 135, 160] },
  { value: 90, color: [70, 80, 105, 210] }
];
