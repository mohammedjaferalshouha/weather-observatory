/**
 * Whole-world cloud-cover forecast images (ECMWF open data, IFS 0.25°, 3-hourly).
 *
 * Rendered every 3 hours by .github/workflows/ecmwf-clouds.yml (scripts/ecmwf_clouds.py)
 * and force-pushed to the repository's `cloud-data` branch; read here from
 * raw.githubusercontent.com (CORS allowed). No key, no quota per visitor: everyone reads
 * the same few images. If the job stops, the last images stay and their run time is shown;
 * beyond the last frame the map falls back to the Open-Meteo regional grid.
 */
export interface CloudFrame { step: number; valid: string; file: string }
export interface CloudManifest { run: string; generated: string; maxLat: number; frames: CloudFrame[] }

export const CLOUD_DATA_BASE: string =
  (import.meta.env.VITE_CLOUD_DATA_BASE as string | undefined)
  ?? 'https://raw.githubusercontent.com/mohammedjaferalshouha/weather-observatory/cloud-data';

const TTL = 15 * 60 * 1000;
let cache: { at: number; manifest: CloudManifest } | null = null;
let pending: Promise<CloudManifest> | null = null;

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
      cache = { at: Date.now(), manifest };
      return manifest;
    })
    .finally(() => { pending = null; });
  return pending;
}

/** Nearest 3-hourly frame to the step's valid time; none when it is more than 2 h away. */
export function cloudFrameFor(manifest: CloudManifest, forecastHour: number) {
  const target = Math.round((Date.now() + forecastHour * 3600000) / 3600000) * 3600000;
  let best: CloudFrame | undefined;
  let gap = Infinity;
  for (const frame of manifest.frames) {
    const d = Math.abs(Date.parse(frame.valid) - target);
    if (d < gap) { gap = d; best = frame; }
  }
  return best && gap <= 2 * 3600000 ? best : undefined;
}

export const cloudFrameUrl = (manifest: CloudManifest, frame: CloudFrame) =>
  `${CLOUD_DATA_BASE}/${frame.file}?run=${encodeURIComponent(manifest.run)}`;

export const cloudImageCoordinates = (manifest: CloudManifest) => {
  const lat = manifest.maxLat || 85.05112878;
  return [[-180, lat], [180, lat], [180, -lat], [-180, -lat]] as [
    [number, number], [number, number], [number, number], [number, number]
  ];
};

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
