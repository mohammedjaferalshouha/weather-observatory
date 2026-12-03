import { mapStepTime } from './dwdRuns';
import type { PressureCentre } from './pressureCentres';
import { SHADER_FIELD_SPEC, type ShaderField } from './globalFieldShader';

/**
 * Whole-world ECMWF open-data forecast layers (IFS 0.25°, 3-hourly, CC-BY 4.0).
 *
 * Rendered every 3 hours by .github/workflows/ecmwf-clouds.yml (scripts/ecmwf_clouds.py)
 * and force-pushed to the repository's `cloud-data` branch; read here from
 * raw.githubusercontent.com (CORS allowed). No key, no quota per visitor: everyone reads
 * the same static files. If the job stops, the last snapshot stays and its run time is shown;
 * beyond the last frame (or if a field is missing) the map falls back to DWD / Open-Meteo.
 */
export interface CloudFrame {
  step: number;
  valid: string;
  file: string;
  t2m?: string;
  rain?: string;
  wind?: string;
  windVec?: string;
  rh?: string;
  cape?: string;
  msl?: string;
  gridA?: string;
  gridB?: string;
  gridC?: string;
  hasDust?: boolean;
  hasAerosol?: boolean;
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
  mslTracks?: string;
  gefsRun?: string;
  uvDays?: string[];
  satWorld?: SatWorldManifest;
  frames: CloudFrame[];
}

export interface GlobalIsobarFeature {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: { hPa: number };
}

export interface GlobalPressureFrame {
  isobars: { type: 'FeatureCollection'; features: GlobalIsobarFeature[] };
  centres: PressureCentre[];
}

export interface GlobalTrackPoint extends PressureCentre {
  step: number;
  time: string;
}

export interface GlobalPressureTrack {
  kind: 'low' | 'high';
  points: GlobalTrackPoint[];
}

/** Compact global wind arrow tuple: [lon, lat, speedKnots, bearingToDeg]. */
export type GlobalWindVector = [number, number, number, number];

export const CLOUD_DATA_BASE: string =
  (import.meta.env.VITE_CLOUD_DATA_BASE as string | undefined)
  ?? 'https://raw.githubusercontent.com/mohammedjaferalshouha/weather-observatory/cloud-data';

const TTL = 15 * 60 * 1000;
let cache: { at: number; manifest: CloudManifest } | null = null;
let pending: Promise<CloudManifest> | null = null;

const jsonCache = new Map<string, unknown>();
const jsonPending = new Map<string, Promise<unknown>>();
const imageCache = new Map<string, HTMLImageElement>();
const imagePending = new Map<string, Promise<HTMLImageElement>>();
const MAX_CACHED_IMAGES = 48;

export async function loadCloudManifest(): Promise<CloudManifest> {
  if (cache && Date.now() - cache.at < TTL) return cache.manifest;
  if (pending) return pending;
  // 10-minute bucket in the query: a fresh copy after a new run without defeating caching.
  const bucket = Math.floor(Date.now() / 600000);
  pending = fetch(`${CLOUD_DATA_BASE}/manifest.json?b=${bucket}`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`CLOUD_MANIFEST_${response.status}`);
      const manifest = (await response.json()) as CloudManifest;
      if (!manifest?.frames?.length || !manifest.run) throw new Error('CLOUD_MANIFEST_EMPTY');
      if (cache && cache.manifest.run !== manifest.run) {
        jsonCache.clear();
        imageCache.clear();
      }
      cache = { at: Date.now(), manifest };
      return manifest;
    })
    .finally(() => { pending = null; });
  return pending;
}

/** Nearest 3-hourly frame to the step's valid time; none when it is more than 2 h away. */
export function cloudFrameFor(manifest: CloudManifest, forecastHour: number) {
  const target = mapStepTime(forecastHour);
  let best: CloudFrame | undefined;
  let gap = Infinity;
  for (const frame of manifest.frames) {
    const d = Math.abs(Date.parse(frame.valid) - target);
    if (d < gap) { gap = d; best = frame; }
  }
  return best && gap <= 2 * 3600000 ? best : undefined;
}

export const globalFileUrl = (manifest: CloudManifest, fileName: string) =>
  `${CLOUD_DATA_BASE}/${fileName}?run=${encodeURIComponent(manifest.run)}`;

export const cloudFrameUrl = (manifest: CloudManifest, frame: CloudFrame) =>
  globalFileUrl(manifest, frame.file);

export const satWorldUrl = (manifest: CloudManifest | null, kind: 'picture' | 'clouds'): string => {
  const sw = manifest?.satWorld;
  if (!sw) return '';
  const fileName = kind === 'picture' ? sw.picture : sw.clouds;
  if (!fileName) return '';
  return `${CLOUD_DATA_BASE}/${fileName}?t=${encodeURIComponent(sw.updatedAt || manifest.generated)}`;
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
        if (!response.ok) throw new Error(`ECMWF_ASSET_${response.status}`);
        const data = (await response.json()) as T;
        jsonCache.set(url, data);
        return data;
      })
      .finally(() => { jsonPending.delete(url); });
    jsonPending.set(url, req);
  }
  return req;
}

export function loadGlobalPressureFrame(
  manifest: CloudManifest,
  frame: CloudFrame
): Promise<GlobalPressureFrame | null> {
  if (!frame.msl) return Promise.resolve(null);
  return fetchCachedJson<GlobalPressureFrame>(globalFileUrl(manifest, frame.msl));
}

export function loadGlobalPressureTracks(manifest: CloudManifest): Promise<GlobalPressureTrack[]> {
  if (!manifest.mslTracks) return Promise.resolve([]);
  return fetchCachedJson<GlobalPressureTrack[]>(globalFileUrl(manifest, manifest.mslTracks));
}

export function loadGlobalWindVectors(
  manifest: CloudManifest,
  frame: CloudFrame
): Promise<GlobalWindVector[]> {
  if (!frame.windVec) return Promise.resolve([]);
  return fetchCachedJson<GlobalWindVector[]>(globalFileUrl(manifest, frame.windVec));
}

export function gridFileForField(
  frame: CloudFrame | undefined,
  field: ShaderField
): string | undefined {
  if (!frame) return undefined;
  const slot = SHADER_FIELD_SPEC[field].slot;
  if (slot === 'gridA') return frame.gridA;
  if (slot === 'gridB') return frame.gridB;
  return frame.gridC;
}

export function getCachedGlobalGridImage(
  manifest: CloudManifest,
  fileName: string
): HTMLImageElement | undefined {
  const url = globalFileUrl(manifest, fileName);
  const existing = imageCache.get(url);
  if (existing) {
    // Refresh LRU order.
    imageCache.delete(url);
    imageCache.set(url, existing);
  }
  return existing;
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
    req = new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        const finish = () => {
          imageCache.set(url, image);
          if (imageCache.size > MAX_CACHED_IMAGES) {
            const oldest = imageCache.keys().next().value as string | undefined;
            if (oldest) imageCache.delete(oldest);
          }
          resolve(image);
        };
        if (typeof image.decode === 'function') {
          image.decode().then(finish, finish);
        } else {
          finish();
        }
      };
      image.onerror = () => reject(new Error(`GRID_IMAGE_${fileName}`));
      image.src = url;
    }).finally(() => {
      imagePending.delete(url);
    });
    imagePending.set(url, req);
  }
  return req;
}

export function prefetchGlobalGridImage(
  manifest: CloudManifest,
  frame: CloudFrame | undefined,
  field: ShaderField
): void {
  const fileName = gridFileForField(frame, field);
  if (!fileName) return;
  if (getCachedGlobalGridImage(manifest, fileName)) return;
  loadGlobalGridImage(manifest, fileName).catch(() => undefined);
}

/**
 * A model other than ECMWF: its own Middle-East grid inside the box, the whole-world ECMWF
 * image everywhere else (soft 2° hand-over, so no box edge and no doubled veil).
 */
export async function cloudsWithModelInset(
  manifest: CloudManifest,
  frame: CloudFrame,
  inset: { url: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] },
  box: { latMin: number; latMax: number; lonMin: number; lonMax: number },
  fade: number
) {
  const load = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('CLOUD_IMAGE'));
    image.src = url;
  });
  const [world, model] = await Promise.all([load(cloudFrameUrl(manifest, frame)), load(inset.url)]);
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
