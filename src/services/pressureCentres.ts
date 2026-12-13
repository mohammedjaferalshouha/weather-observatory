/**
 * Pressure analysis on an Open-Meteo model grid (see regionalGrid.ts):
 *  - L/H centres (local minima/maxima, refined between grid points)
 *  - isobars every 4 hPa (smooth contour lines with labels)
 *  - tracks of each centre over the forecast (hour by hour, nearest-neighbour linking)
 */
import { GRID_DOMAIN, GridModelKey, gridIndexForHour, loadModelGrid, RegionalGrid } from './regionalGrid';

export interface PressureCentre {
  kind: 'low' | 'high';
  lat: number;
  lon: number;
  hPa: number;
  tier?: 'major' | 'regional';
}

/** Parabolic refinement of an extremum between three samples (−0.5…0.5 cells). */
const refine = (a: number, b: number, c: number) => {
  const denominator = a - 2 * b + c;
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-6) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denominator));
};

export function findCentres(grid: RegionalGrid, t: number): PressureCentre[] {
  const { lats, lons } = grid;
  const field = grid.values.pressure_msl[t];
  if (!field) return [];
  const centres: PressureCentre[] = [];
  const radius = 2;
  // Only where the full 5×5 neighbourhood is inside the grid: at the edge half the ring is
  // missing and false centres appeared (checked 1 Dec 2026 on all five models).
  for (let i = radius; i < lats.length - radius; i += 1) {
    for (let j = radius; j < lons.length - radius; j += 1) {
      const value = field[i][j];
      if (!Number.isFinite(value)) continue;
      let isMin = true;
      let isMax = true;
      let sum = 0;
      let count = 0;
      for (let di = -radius; di <= radius; di += 1) {
        for (let dj = -radius; dj <= radius; dj += 1) {
          if (!di && !dj) continue;
          const neighbour = field[i + di]?.[j + dj];
          if (!Number.isFinite(neighbour)) continue;
          if (neighbour <= value) isMin = false;
          if (neighbour >= value) isMax = false;
          sum += neighbour;
          count += 1;
        }
      }
      if (!count) continue;
      const contrast = Math.abs(sum / count - value);
      const kind: 'low' | 'high' | null = isMin ? 'low' : isMax ? 'high' : null;
      const minContrast = kind === 'high' ? 0.85 : 1.4;
      const highPressureOk = kind !== 'high' || value >= 1015;
      if (kind && highPressureOk && contrast >= minContrast && circulationAgrees(grid, t, i, j, kind)) {
        const fi = refine(field[i - 1][j], value, field[i + 1][j]);
        const fj = refine(field[i][j - 1], value, field[i][j + 1]);
        centres.push({
          kind,
          lat: lats[i] + fi * GRID_DOMAIN.step,
          lon: lons[j] + fj * GRID_DOMAIN.step,
          hPa: Math.round(value),
          tier: (kind === 'low' ? value <= 1004 || contrast >= 2.6 : value >= 1024 || contrast >= 1.7) ? 'major' : 'regional'
        });
      }
    }
  }
  return centres;
}

/**
 * Mean anticlockwise (cyclonic in the northern hemisphere) wind component on the ring two
 * cells from (i, j). Positive = anticlockwise. When wind data are missing, the centre is kept.
 */
function circulationAgrees(grid: RegionalGrid, t: number, i: number, j: number, kind: 'low' | 'high') {
  const speed = grid.values.wind_speed_10m?.[t];
  const direction = grid.values.wind_direction_10m?.[t];
  if (!speed || !direction) return true;
  let sum = 0;
  let count = 0;
  for (let di = -2; di <= 2; di += 1) {
    for (let dj = -2; dj <= 2; dj += 1) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== 2) continue;
      const v = speed[i + di]?.[j + dj];
      const d = direction[i + di]?.[j + dj];
      if (!Number.isFinite(v) || !Number.isFinite(d)) continue;
      const rad = (d * Math.PI) / 180;
      // direction = where the wind comes from → motion vector
      const east = -v * Math.sin(rad);
      const north = -v * Math.cos(rad);
      const r = Math.hypot(di, dj);
      sum += east * (-di / r) + north * (dj / r);
      count += 1;
    }
  }
  if (count < 8) return true;
  const mean = sum / count;
  // Calm anticyclone cores over land often have weak surface winds; only drop clearly cyclonic highs.
  if (kind === 'high') return mean < 2.5;
  return mean > -0.3;
}

/** Centres of a model grid (ECMWF by default) at a forecast step. */
export async function fetchPressureCentres(forecastHour: number, signal?: AbortSignal, model: GridModelKey = 'ecmwf'): Promise<PressureCentre[]> {
  const grid = await loadModelGrid(model);
  if (signal?.aborted) return [];
  return findCentres(grid, gridIndexForHour(grid, forecastHour));
}

// ---------------------------------------------------------------- isobars

/** Catmull-Rom bicubic upsampling of the grid (factor × finer), so contours are smooth. */
function upsample(field: number[][], factor: number) {
  const rows = field.length;
  const cols = field[0]?.length ?? 0;
  const at = (i: number, j: number) => field[Math.max(0, Math.min(rows - 1, i))][Math.max(0, Math.min(cols - 1, j))];
  const cubic = (p0: number, p1: number, p2: number, p3: number, x: number) =>
    p1 + 0.5 * x * (p2 - p0 + x * (2 * p0 - 5 * p1 + 4 * p2 - p3 + x * (3 * (p1 - p2) + p3 - p0)));
  const outRows = (rows - 1) * factor + 1;
  const outCols = (cols - 1) * factor + 1;
  const out: number[][] = [];
  for (let r = 0; r < outRows; r += 1) {
    const fi = r / factor;
    const i = Math.min(rows - 2, Math.floor(fi));
    const x = fi - i;
    const row: number[] = [];
    for (let c = 0; c < outCols; c += 1) {
      const fj = c / factor;
      const j = Math.min(cols - 2, Math.floor(fj));
      const y = fj - j;
      const column = [-1, 0, 1, 2].map((k) => cubic(at(i - 1, j + k), at(i, j + k), at(i + 1, j + k), at(i + 2, j + k), x));
      row.push(cubic(column[0], column[1], column[2], column[3], y));
    }
    out.push(row);
  }
  return out;
}

type Point = [number, number];

/** Marching squares for one level → joined polylines in lon/lat. */
function contourLevel(field: number[][], level: number, lat0: number, lon0: number, step: number): Point[][] {
  const segments: Array<[Point, Point]> = [];
  const rows = field.length;
  const cols = field[0]?.length ?? 0;
  const point = (i: number, j: number): Point => [lon0 + j * step, lat0 + i * step];
  const lerp = (a: Point, b: Point, va: number, vb: number): Point => {
    const f = (level - va) / (vb - va);
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  for (let i = 0; i < rows - 1; i += 1) {
    for (let j = 0; j < cols - 1; j += 1) {
      const v = [field[i][j], field[i][j + 1], field[i + 1][j + 1], field[i + 1][j]];
      if (v.some((value) => !Number.isFinite(value))) continue;
      const p = [point(i, j), point(i, j + 1), point(i + 1, j + 1), point(i + 1, j)];
      const edges: Point[] = [];
      for (let k = 0; k < 4; k += 1) {
        const a = v[k];
        const b = v[(k + 1) % 4];
        if ((a < level) !== (b < level)) edges.push(lerp(p[k], p[(k + 1) % 4], a, b));
      }
      if (edges.length === 2) segments.push([edges[0], edges[1]]);
      else if (edges.length === 4) {
        const centre = (v[0] + v[1] + v[2] + v[3]) / 4;
        if ((centre < level) === (v[0] < level)) {
          segments.push([edges[0], edges[3]]);
          segments.push([edges[1], edges[2]]);
        } else {
          segments.push([edges[0], edges[1]]);
          segments.push([edges[2], edges[3]]);
        }
      }
    }
  }
  // Join segments that share end points into polylines.
  const key = (p: Point) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  const byEnd = new Map<string, number[]>();
  segments.forEach((segment, index) => segment.forEach((p) => {
    const k = key(p);
    const list = byEnd.get(k);
    if (list) list.push(index); else byEnd.set(k, [index]);
  }));
  const used = new Set<number>();
  const lines: Point[][] = [];
  segments.forEach((segment, start) => {
    if (used.has(start)) return;
    used.add(start);
    const line: Point[] = [segment[0], segment[1]];
    const extend = (atEnd: boolean) => {
      for (;;) {
        const tip = atEnd ? line[line.length - 1] : line[0];
        const next = (byEnd.get(key(tip)) ?? []).find((index) => !used.has(index));
        if (next === undefined) return;
        used.add(next);
        const [a, b] = segments[next];
        const other = key(a) === key(tip) ? b : a;
        if (atEnd) line.push(other); else line.unshift(other);
      }
    };
    extend(true);
    extend(false);
    if (line.length >= 4) lines.push(line);
  });
  return lines;
}

/** Isobars every 2 hPa (4-hPa major + 2-hPa zoom detail) as GeoJSON lines with an `hPa` label property. */
export function isobarFeatures(grid: RegionalGrid, t: number) {
  const field = grid.values.pressure_msl[t];
  if (!field) return [];
  const factor = 4;
  const fine = upsample(field, factor);
  let min = Infinity;
  let max = -Infinity;
  field.forEach((row) => row.forEach((value) => {
    if (Number.isFinite(value)) { min = Math.min(min, value); max = Math.max(max, value); }
  }));
  if (!Number.isFinite(min)) return [];
  const features: Array<{ type: 'Feature'; geometry: { type: 'LineString'; coordinates: Point[] }; properties: { hPa: number } }> = [];
  for (let level = Math.ceil(min / 2) * 2; level <= max; level += 2) {
    contourLevel(fine, level, GRID_DOMAIN.latMin, GRID_DOMAIN.lonMin, GRID_DOMAIN.step / factor)
      .forEach((line) => features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: line.map(([lon, lat]) => [Number(lon.toFixed(3)), Number(lat.toFixed(3))]) },
        properties: { hPa: level }
      }));
  }
  return features;
}

// ---------------------------------------------------------------- tracks

export interface TrackPoint extends PressureCentre { t: number; time: string }
export interface PressureTrack { kind: 'low' | 'high'; points: TrackPoint[] }

const distance = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(((a.lat + b.lat) * Math.PI) / 360));

/**
 * Follows every centre hour by hour from grid hour `start` to `end` (inclusive).
 * A centre is linked to the nearest centre of the same kind in the next hour within
 * 1.8° per hour of gap (real lows move < 0.6°/h; the rest is grid jitter); a track
 * survives a gap of up to 3 hours. Short-lived or stationary centres (daytime heat lows
 * over the desert) are dropped, and at most the 6 strongest tracks are kept.
 */
export function buildTracks(grid: RegionalGrid, start: number, end: number): PressureTrack[] {
  const tracks: Array<PressureTrack & { lastT: number }> = [];
  for (let t = start; t <= end && t < grid.times.length; t += 1) {
    const centres = findCentres(grid, t);
    const claimed = new Set<number>();
    const candidates = tracks
      .filter((track) => t - track.lastT <= 3)
      .flatMap((track) => centres.map((centre, index) => ({ track, centre, index, d: distance(track.points[track.points.length - 1], centre) })))
      .filter((pair) => pair.track.kind === pair.centre.kind && pair.d <= 1.8 * (t - pair.track.lastT))
      .sort((a, b) => a.d - b.d);
    const extended = new Set<PressureTrack>();
    candidates.forEach(({ track, centre, index }) => {
      if (claimed.has(index) || extended.has(track)) return;
      claimed.add(index);
      extended.add(track);
      track.points.push({ ...centre, t, time: `${grid.times[t]}:00Z` });
      track.lastT = t;
    });
    centres.forEach((centre, index) => {
      if (claimed.has(index)) return;
      tracks.push({ kind: centre.kind, points: [{ ...centre, t, time: `${grid.times[t]}:00Z` }], lastT: t });
    });
  }
  return tracks
    .filter((track) => {
      const span = track.points[track.points.length - 1].t - track.points[0].t;
      const moved = distance(track.points[0], track.points[track.points.length - 1]);
      return span >= 12 && moved >= 1.5;
    })
    .map(({ kind, points }) => ({ kind, points: smooth(points) }))
    .sort((a, b) => strength(b) - strength(a))
    .slice(0, 6);
}

/** Lows: how deep (1013 − lowest); highs: how strong (highest − 1013). */
const strength = (track: PressureTrack) => track.kind === 'low'
  ? 1013 - Math.min(...track.points.map((point) => point.hPa))
  : Math.max(...track.points.map((point) => point.hPa)) - 1013;

/** 5-hour running mean of the positions, to remove the grid's step-by-step jitter. */
function smooth(points: TrackPoint[]): TrackPoint[] {
  return points.map((point, index) => {
    const window = points.slice(Math.max(0, index - 2), index + 3);
    return {
      ...point,
      lat: window.reduce((sum, item) => sum + item.lat, 0) / window.length,
      lon: window.reduce((sum, item) => sum + item.lon, 0) / window.length
    };
  });
}

/** Track point at grid hour t (or the nearest earlier one within 3 hours). */
export function trackPointAt(track: PressureTrack, t: number) {
  let best: TrackPoint | undefined;
  track.points.forEach((point) => { if (point.t <= t && t - point.t <= 3) best = point; });
  return best;
}

/** Bearing in degrees (0 = north, clockwise) from a to b. */
export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dLon = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  return ((Math.atan2(dLon, b.lat - a.lat) * 180) / Math.PI + 360) % 360;
}
