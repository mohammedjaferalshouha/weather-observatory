import { mapNowHour, mapStepTime } from './dwdRuns';
import type { PressureCentre } from './pressureCentres';
import { SHADER_FIELD_SPEC, type ShaderField } from './globalFieldShader';

/**
 * Whole-world multi-model open-data forecast layers (ECMWF IFS + NOAA GFS + DWD ICON-EU + GEFS).
 * Published to `cloud-data` on main (and `cloud-data-preview` on feature branches / deploy previews).
 */
export type GlobalModelKey = 'blend' | 'ecmwf' | 'gfs' | 'icon';

export interface CloudFrame {
  step: number;
  valid: string;
  file?: string;
  t2m?: string;
  rain?: string;
  wind?: string;
  windVec?: string;
  rh?: string;
  cape?: string;
  msl?: string;
  blendMsl?: string;
  gfsMsl?: string;
  iconMsl?: string;
  gridA?: string;
  gridB?: string;
  gridC?: string;
  gridD?: string;
  gridE?: string;
  gridP?: string;
  blendA?: string;
  blendB?: string;
  blendD?: string;
  blendE?: string;
  blendP?: string;
  gfsA?: string;
  gfsB?: string;
  gfsD?: string;
  gfsE?: string;
  gfsP?: string;
  iconA?: string;
  iconB?: string;
  iconP?: string;
  windUv?: string;
  jetUv?: string;
  hasDust?: boolean;
  hasAerosol?: boolean;
  hasHourlyUv?: boolean;
  uvDay?: string;
}

export interface SatWorldManifest {
  picture: string;
  clouds: string;
  updatedAt: string;
  times: Partial<Record<'goesWest' | 'goesEast' | 'mtg' | 'iodc' | 'himawari', string>>;
}

export interface CloudManifest {
  run: string;
  generated: string;
  maxLat: number;
  fieldsVersion?: number;
  gfsRun?: string;
  iconRun?: string;
  gefsRun?: string;
  mslTracks?: string;
  blendMslTracks?: string;
  gfsMslTracks?: string;
  iconMslTracks?: string;
  iconBounds?: [number, number, number, number];
  radarCoverage?: string;
  radarCoverageMask?: string;
  uvDays?: string[];
  satWorld?: SatWorldManifest;
  frames: CloudFrame[];
}

export interface GlobalIsobarFeature {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: { hPa?: number; dam?: number };
}

export interface GlobalPressureFrame {
  isobars: { type: 'FeatureCollection'; features: GlobalIsobarFeature[] };
  centres: PressureCentre[];
  z500?: { type: 'FeatureCollection'; features: GlobalIsobarFeature[] };
}

export interface GlobalTrackPoint extends PressureCentre {
  step: number;
  time: string;
}

export interface GlobalPressureTrack {
  kind: 'low' | 'high';
  tier?: 'major' | 'regional';
  points: GlobalTrackPoint[];
}

export type GlobalWindVector = [number, number, number, number];

const REPO_RAW = 'https://raw.githubusercontent.com/mohammedjaferalshouha/weather-observatory';
const isPreviewHost = () =>
  typeof window !== 'undefined'
  && /^(localhost|127\.0\.0\.1|deploy-preview-)/.test(window.location.hostname);

export const CLOUD_DATA_BASE: string =
  (import.meta.env.VITE_CLOUD_DATA_BASE as string | undefined)
  ?? `${REPO_RAW}/${isPreviewHost() ? 'cloud-data-preview' : 'cloud-data'}`;

let activeBase = CLOUD_DATA_BASE;

const TTL = 15 * 60 * 1000;
let cache: { at: number; manifest: CloudManifest } | null = null;
let pending: Promise<CloudManifest> | null = null;

const jsonCache = new Map<string, unknown>();
const jsonPending = new Map<string, Promise<unknown>>();
const imageCache = new Map<string, HTMLImageElement>();
const imagePending = new Map<string, Promise<HTMLImageElement>>();
const pinnedImageUrls = new Set<string>();
const MAX_CACHED_IMAGES = 160;

async function fetchManifestFrom(base: string, bucket: number): Promise<CloudManifest> {
  const response = await fetch(`${base}/manifest.json?b=${bucket}`);
  if (!response.ok) throw new Error(`CLOUD_MANIFEST_${response.status}`);
  const manifest = (await response.json()) as CloudManifest;
  if (!manifest?.frames?.length || !manifest.run) throw new Error('CLOUD_MANIFEST_EMPTY');
  return manifest;
}

export async function loadCloudManifest(): Promise<CloudManifest> {
  if (cache && Date.now() - cache.at < TTL) return cache.manifest;
  if (pending) return pending;
  const bucket = Math.floor(Date.now() / 600000);
  pending = fetchManifestFrom(CLOUD_DATA_BASE, bucket)
    .then((manifest) => {
      activeBase = CLOUD_DATA_BASE;
      return manifest;
    })
    .catch(async (err) => {
      // On preview hosts, fall back cleanly to production `cloud-data` if preview branch hasn't finished yet.
      if (CLOUD_DATA_BASE.endsWith('/cloud-data-preview')) {
        const fallbackBase = `${REPO_RAW}/cloud-data`;
        const manifest = await fetchManifestFrom(fallbackBase, bucket);
        activeBase = fallbackBase;
        return manifest;
      }
      throw err;
    })
    .then((manifest) => {
      if (cache && cache.manifest.run !== manifest.run) {
        jsonCache.clear();
        imageCache.clear();
        pinnedImageUrls.clear();
      }
      cache = { at: Date.now(), manifest };
      return manifest;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

const MAX_TEN_DAY_HOURS = 240;

/**
 * Available forecast lead hours from the loaded manifest relative to the current completed hour (`mapNowHour`),
 * capped cleanly at exactly `+240` h (10 days) whenever the manifest covers 10 full days!
 */
export function manifestForecastHours(manifest: CloudManifest | null, now = Date.now()): number[] {
  if (!manifest?.frames?.length) return [0, 3, 6, 9, 12, 18, 24, 36, 48, 72];
  const baseMs = mapNowHour(now);
  const hours: number[] = [0];
  const seen = new Set<number>([0]);
  let maxValidMs = -Infinity;
  for (const frame of manifest.frames) {
    const validMs = Date.parse(frame.valid);
    if (!Number.isFinite(validMs)) continue;
    if (validMs > maxValidMs) maxValidMs = validMs;
    const h = Math.round((validMs - baseMs) / 3600000);
    if (h <= 0 || h > MAX_TEN_DAY_HOURS || seen.has(h)) continue;
    seen.add(h);
    hours.push(h);
  }
  // If manifest genuinely extends >= 240h from the current hour, include exact +240h (10 days) via bracketing frames.
  if (maxValidMs >= baseMs + MAX_TEN_DAY_HOURS * 3600000 && !seen.has(MAX_TEN_DAY_HOURS)) {
    hours.push(MAX_TEN_DAY_HOURS);
  }
  if (hours.length <= 1) return [0, 6, 12, 24, 48, 72];
  return hours.sort((a, b) => a - b);
}

export interface CloudFrameBracket {
  frame: CloudFrame;
  nextFrame?: CloudFrame;
  mix: number;
  validIso: string;
}

/**
 * Finds the exact bounding real manifest frames `[frame, nextFrame]` around `mapStepTime(forecastHour, now)`
 * so hourly "Now" (e.g. 11:00 between 09:00 and 12:00) and exact `+240h` render smooth physical interpolation
 * between real model output steps without ever rounding forward or lagging 2+ hours behind.
 */
export function cloudFrameBracket(
  manifest: CloudManifest,
  forecastHour: number,
  now = Date.now()
): CloudFrameBracket | undefined {
  if (!manifest.frames.length) return undefined;
  const targetMs = mapStepTime(forecastHour, now);
  let prev: CloudFrame | undefined;
  let prevMs = -Infinity;
  let next: CloudFrame | undefined;
  let nextMs = Infinity;

  for (const frame of manifest.frames) {
    const ms = Date.parse(frame.valid);
    if (!Number.isFinite(ms)) continue;
    if (ms <= targetMs && ms > prevMs) {
      prevMs = ms;
      prev = frame;
    }
    if (ms >= targetMs && ms < nextMs) {
      nextMs = ms;
      next = frame;
    }
  }

  if (prev && next) {
    if (prevMs === targetMs) {
      return { frame: prev, mix: 0, validIso: prev.valid };
    }
    if (nextMs === targetMs) {
      return { frame: next, mix: 0, validIso: next.valid };
    }
    const span = nextMs - prevMs;
    if (span > 0 && span <= 6.5 * 3600000) {
      const mix = Math.max(0, Math.min(1, (targetMs - prevMs) / span));
      return {
        frame: prev,
        nextFrame: next,
        mix,
        validIso: new Date(targetMs).toISOString()
      };
    }
  }

  if (prev && targetMs - prevMs <= 6 * 3600000) {
    return { frame: prev, mix: 0, validIso: prev.valid };
  }
  if (next && nextMs - targetMs <= 3.5 * 3600000) {
    return { frame: next, mix: 0, validIso: next.valid };
  }
  return undefined;
}

/** Nearest / bracketing base frame to the requested lead hour. */
export function cloudFrameFor(manifest: CloudManifest, forecastHour: number, now = Date.now()) {
  const bracket = cloudFrameBracket(manifest, forecastHour, now);
  return bracket?.frame;
}

export const globalFileUrl = (manifest: CloudManifest, fileName: string) =>
  `${activeBase}/${fileName}?run=${encodeURIComponent(manifest.run)}`;

function jsdelivrMirrorUrl(rawUrl: string): string | null {
  const m = rawUrl.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!m) return null;
  return `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`;
}

export const cloudFrameUrl = (manifest: CloudManifest, frame: CloudFrame) =>
  frame.file ? globalFileUrl(manifest, frame.file) : '';

export const satWorldUrl = (manifest: CloudManifest | null, kind: 'picture' | 'clouds'): string => {
  const sw = manifest?.satWorld;
  if (!sw) return '';
  const fileName = kind === 'picture' ? sw.picture : sw.clouds;
  if (!fileName) return '';
  return `${activeBase}/${fileName}?t=${encodeURIComponent(sw.updatedAt || manifest.generated)}`;
};

export const cloudImageCoordinates = (manifest: CloudManifest) => {
  const lat = manifest.maxLat || 85.05112878;
  return [[-180, lat], [180, lat], [180, -lat], [-180, -lat]] as [
    [number, number], [number, number], [number, number], [number, number]
  ];
};

async function fetchCachedJson<T>(url: string): Promise<T> {
  if (jsonCache.has(url)) return jsonCache.get(url) as T;
  let req = jsonPending.get(url) as Promise<T> | undefined;
  if (!req) {
    req = fetch(url)
      .then(async (response) => {
        if (response.ok) return response;
        const mirror = jsdelivrMirrorUrl(url);
        if (mirror) {
          const fallback = await fetch(mirror);
          if (fallback.ok) return fallback;
        }
        throw new Error(`ECMWF_ASSET_${response.status}`);
      })
      .then(async (response) => {
        const data = (await response.json()) as T;
        jsonCache.set(url, data);
        return data;
      })
      .finally(() => {
        jsonPending.delete(url);
      });
    jsonPending.set(url, req);
  }
  return req;
}

export function resolvePressureFile(frame: CloudFrame | undefined, model: GlobalModelKey): string | undefined {
  if (!frame) return undefined;
  if (model === 'blend') return frame.blendMsl ?? frame.msl;
  if (model === 'gfs') return frame.gfsMsl ?? frame.msl;
  if (model === 'icon') return frame.iconMsl ?? frame.msl;
  return frame.msl;
}

export function loadGlobalPressureFrame(
  manifest: CloudManifest,
  frame: CloudFrame,
  model: GlobalModelKey = 'ecmwf'
): Promise<GlobalPressureFrame | null> {
  const file = resolvePressureFile(frame, model);
  if (!file) return Promise.resolve(null);
  return fetchCachedJson<GlobalPressureFrame>(globalFileUrl(manifest, file));
}

export function loadGlobalPressureTracks(
  manifest: CloudManifest,
  model: GlobalModelKey = 'ecmwf'
): Promise<GlobalPressureTrack[]> {
  const file =
    model === 'blend'
      ? (manifest.blendMslTracks ?? manifest.mslTracks)
      : model === 'gfs'
        ? (manifest.gfsMslTracks ?? manifest.mslTracks)
        : model === 'icon'
          ? (manifest.iconMslTracks ?? manifest.mslTracks)
          : manifest.mslTracks;
  if (!file) return Promise.resolve([]);
  return fetchCachedJson<GlobalPressureTrack[]>(globalFileUrl(manifest, file));
}

export interface RadarCoverageGeoJson {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    geometry:
      | { type: 'Polygon'; coordinates: number[][][] }
      | { type: 'MultiPolygon'; coordinates: number[][][][] };
    properties?: Record<string, unknown>;
  }>;
}

export function loadRadarCoverage(manifest: CloudManifest): Promise<RadarCoverageGeoJson | null> {
  if (!manifest.radarCoverage) return Promise.resolve(null);
  return fetchCachedJson<RadarCoverageGeoJson>(globalFileUrl(manifest, manifest.radarCoverage));
}

export function loadGlobalWindVectors(
  manifest: CloudManifest,
  frame: CloudFrame
): Promise<GlobalWindVector[]> {
  if (!frame.windVec) return Promise.resolve([]);
  return fetchCachedJson<GlobalWindVector[]>(globalFileUrl(manifest, frame.windVec));
}

/**
 * Resolves the raw RGB grid filename for a given field and model (blend / ecmwf / gfs / icon).
 * Falls back cleanly to ECMWF when a sub-model doesn't carry a specific slot (e.g. ICON > 120h).
 */
export function gridFileForField(
  frame: CloudFrame | undefined,
  field: ShaderField,
  model: GlobalModelKey = 'ecmwf'
): { file: string; actualModel: GlobalModelKey } | undefined {
  if (!frame) return undefined;
  const slot = SHADER_FIELD_SPEC[field].slot;
  if (slot === 'gridC') {
    return frame.gridC ? { file: frame.gridC, actualModel: 'ecmwf' } : undefined;
  }
  if (slot === 'gridA') {
    if (model === 'blend' && frame.blendA) return { file: frame.blendA, actualModel: 'blend' };
    if (model === 'gfs' && frame.gfsA) return { file: frame.gfsA, actualModel: 'gfs' };
    if (model === 'icon' && frame.iconA) return { file: frame.iconA, actualModel: 'icon' };
    return frame.gridA ? { file: frame.gridA, actualModel: 'ecmwf' } : undefined;
  }
  if (slot === 'gridB') {
    if (model === 'blend' && frame.blendB) return { file: frame.blendB, actualModel: 'blend' };
    if (model === 'gfs' && frame.gfsB) return { file: frame.gfsB, actualModel: 'gfs' };
    if (model === 'icon' && frame.iconB) return { file: frame.iconB, actualModel: 'icon' };
    return frame.gridB ? { file: frame.gridB, actualModel: 'ecmwf' } : undefined;
  }
  if (slot === 'gridD') {
    if (model === 'blend' && frame.blendD) return { file: frame.blendD, actualModel: 'blend' };
    if (model === 'gfs' && frame.gfsD) return { file: frame.gfsD, actualModel: 'gfs' };
    return frame.gridD ? { file: frame.gridD, actualModel: 'ecmwf' } : undefined;
  }
  if (slot === 'gridE') {
    // Prefer full 0.25° (1440×721) gridE for ptype & fog (exact same source data at 4× higher pixel density).
    if ((field === 'ptype' || field === 'fog') && model === 'blend' && frame.gridE) {
      return { file: frame.gridE, actualModel: 'blend' };
    }
    if (model === 'blend' && frame.blendE) return { file: frame.blendE, actualModel: 'blend' };
    if (model === 'gfs' && frame.gfsE) return { file: frame.gfsE, actualModel: 'gfs' };
    return frame.gridE ? { file: frame.gridE, actualModel: 'ecmwf' } : undefined;
  }
  if (slot === 'gridP') {
    if (model === 'blend' && frame.blendP) return { file: frame.blendP, actualModel: 'blend' };
    if (model === 'gfs' && frame.gfsP) return { file: frame.gfsP, actualModel: 'gfs' };
    if (model === 'icon' && frame.iconP) return { file: frame.iconP, actualModel: 'icon' };
    return frame.gridP ? { file: frame.gridP, actualModel: 'ecmwf' } : undefined;
  }
  return undefined;
}

export function getCachedGlobalGridImage(
  manifest: CloudManifest,
  fileName: string
): HTMLImageElement | undefined {
  const url = globalFileUrl(manifest, fileName);
  const existing = imageCache.get(url);
  if (existing) {
    imageCache.delete(url);
    imageCache.set(url, existing);
  }
  return existing;
}

export function pinGlobalGridImage(manifest: CloudManifest, fileName: string): void {
  pinnedImageUrls.add(globalFileUrl(manifest, fileName));
}

export function loadGlobalGridImage(
  manifest: CloudManifest,
  fileName: string
): Promise<HTMLImageElement> {
  const url = globalFileUrl(manifest, fileName);
  const cached = getCachedGlobalGridImage(manifest, fileName);
  if (cached) return Promise.resolve(cached);

  let req = imagePending.get(url);
  if (!req) {
    const loadOne = (srcUrl: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = () => {
          const finish = () => resolve(image);
          if (typeof image.decode === 'function') {
            image.decode().then(finish, finish);
          } else {
            finish();
          }
        };
        image.onerror = () => reject(new Error(`GRID_IMAGE_${fileName}`));
        image.src = srcUrl;
      });
    req = loadOne(url)
      .catch((err) => {
        const mirror = jsdelivrMirrorUrl(url);
        if (!mirror) throw err;
        return loadOne(mirror);
      })
      .then((image) => {
        imageCache.set(url, image);
        if (imageCache.size > MAX_CACHED_IMAGES) {
          for (const candidate of imageCache.keys()) {
            if (!pinnedImageUrls.has(candidate)) {
              imageCache.delete(candidate);
              break;
            }
          }
        }
        return image;
      })
      .finally(() => {
        imagePending.delete(url);
      });
    imagePending.set(url, req);
  }
  return req;
}

export function prefetchGlobalGridImage(
  manifest: CloudManifest,
  frame: CloudFrame | undefined,
  field: ShaderField,
  model: GlobalModelKey = 'ecmwf'
): void {
  const resolved = gridFileForField(frame, field, model);
  if (!resolved) return;
  if (getCachedGlobalGridImage(manifest, resolved.file)) return;
  loadGlobalGridImage(manifest, resolved.file).catch(() => undefined);
}

export async function cloudsWithModelInset(
  manifest: CloudManifest,
  frame: CloudFrame,
  inset: { url: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] },
  box: { latMin: number; latMax: number; lonMin: number; lonMax: number },
  fade: number
) {
  const worldUrl = cloudFrameUrl(manifest, frame);
  if (!worldUrl) return inset;
  const load = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('CLOUD_IMAGE'));
    image.src = url;
  });
  const [world, model] = await Promise.all([load(worldUrl), load(inset.url)]);
  const size = world.naturalWidth;
  const height = world.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('CANVAS');
  context.drawImage(world, 0, 0);
  const maxLat = manifest.maxLat || 85.05112878;
  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const yMax = mercY(maxLat);
  const rowOf = (lat: number) => ((yMax - mercY(lat)) / (2 * yMax)) * height;
  const colOf = (lon: number) => ((lon + 180) / 360) * size;
  const x0 = Math.floor(colOf(box.lonMin));
  const x1 = Math.ceil(colOf(box.lonMax));
  const y0 = Math.floor(rowOf(box.latMax));
  const y1 = Math.ceil(rowOf(box.latMin));
  const patch = context.getImageData(x0, y0, x1 - x0, y1 - y0);
  for (let py = 0; py < y1 - y0; py += 1) {
    const y = yMax - ((y0 + py + 0.5) / height) * 2 * yMax;
    const lat = (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;
    for (let px = 0; px < x1 - x0; px += 1) {
      const lon = ((x0 + px + 0.5) / size) * 360 - 180;
      const edge = Math.min(lat - box.latMin, box.latMax - lat, lon - box.lonMin, box.lonMax - lon);
      if (edge <= 0) continue;
      const w = edge >= fade ? 1 : edge / fade;
      const o = (py * (x1 - x0) + px) * 4 + 3;
      patch.data[o] = patch.data[o] * (1 - w);
    }
  }
  context.putImageData(patch, x0, y0);
  context.drawImage(model, colOf(box.lonMin), rowOf(box.latMax), colOf(box.lonMax) - colOf(box.lonMin), rowOf(box.latMin) - rowOf(box.latMax));
  return { url: canvas.toDataURL('image/png'), coordinates: cloudImageCoordinates(manifest) };
}
