/**
 * One cached Open-Meteo multi-point request over the Middle East that feeds:
 *  - pressure centres (L/H markers)          -> pressure_msl
 *  - thunderstorm potential forecast layer     -> cape
 *  - real total cloud-cover forecast layer     -> cloud_cover
 * 221 points (3° grid, lat 10–46, lon 18–66), forecast_days 4, cached 30 minutes,
 * so the free 600-calls/minute budget is never approached by one visitor.
 */
export type GridVariable = 'pressure_msl' | 'cape' | 'cloud_cover';

export const GRID_DOMAIN = { latMin: 10, latMax: 46, lonMin: 18, lonMax: 66, step: 3 };
const CACHE_TTL = 30 * 60 * 1000;
const VARIABLES: GridVariable[] = ['pressure_msl', 'cape', 'cloud_cover'];

export interface RegionalGrid {
  expiresAt: number;
  lats: number[];
  lons: number[];
  times: string[];
  /** values[variable][t][latIndex][lonIndex] */
  values: Record<GridVariable, number[][][]>;
}

let cache: RegionalGrid | null = null;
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
  url.searchParams.set('forecast_days', '4');
  url.searchParams.set('timezone', 'UTC');
  const response = await fetch(url);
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
  return { expiresAt: Date.now() + CACHE_TTL, lats, lons, times, values };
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
