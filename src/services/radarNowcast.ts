/**
 * Free RainViewer tile caching + client-side Optical-Flow Advection Nowcast (+10..+60 min).
 *
 * Background:
 *   - Since 1 Jan 2026, RainViewer's free API provides past 2h radar only (no server nowcast),
 *     max zoom 7, and 100 requests/min/IP.
 *   - `rvpast://` caches every past radar tile in memory (LRU) so replaying loops makes 0 extra
 *     network requests to RainViewer.
 *   - `rvnowcast://` compares the two newest past radar tiles (t - 10 min and t) using fast
 *     block-matching optical flow to estimate storm velocity (dx, dy) and advects the latest
 *     precipitation echoes forward by +10..+60 min — 100% free, zero paid API!
 */

const TILE_CACHE_MAX = 320;
const tileBlobCache = new Map<string, ArrayBuffer>();
const flowCache = new Map<string, { dx: number; dy: number }>();

let emptyTileBytes: Uint8Array | null = null;
async function emptyPng(): Promise<ArrayBuffer> {
  if (!emptyTileBytes) {
    const c = new OffscreenCanvas(1, 1);
    c.getContext('2d');
    emptyTileBytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  }
  return emptyTileBytes.slice().buffer;
}

async function fetchCachedTile(url: string, signal: AbortSignal): Promise<ArrayBuffer | null> {
  const cached = tileBlobCache.get(url);
  if (cached) {
    tileBlobCache.delete(url);
    tileBlobCache.set(url, cached);
    return cached.slice(0);
  }
  const resp = await fetch(url, { signal });
  if (resp.status === 404 || resp.status === 204) return null;
  if (!resp.ok) throw new Error(`RV_TILE_${resp.status}`);
  const buf = await resp.arrayBuffer();
  tileBlobCache.set(url, buf.slice(0));
  if (tileBlobCache.size > TILE_CACHE_MAX) {
    const oldest = tileBlobCache.keys().next().value as string | undefined;
    if (oldest) tileBlobCache.delete(oldest);
  }
  return buf;
}

async function decodeAlphaGrid(buf: ArrayBuffer, dim: number): Promise<Uint8Array | null> {
  const bitmap = await createImageBitmap(new Blob([buf], { type: 'image/png' }));
  const c = new OffscreenCanvas(dim, dim);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    return null;
  }
  ctx.drawImage(bitmap, 0, 0, dim, dim);
  bitmap.close();
  const data = ctx.getImageData(0, 0, dim, dim).data;
  const out = new Uint8Array(dim * dim);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = data[i * 4 + 3];
  }
  return out;
}

/**
 * Estimates dominant storm displacement (dx, dy in 256-px tile coordinates per 10-min step)
 * between `prevBuf` (t - 10 min) and `currBuf` (t) using downsampled 64×64 SAD matching.
 */
async function estimateTileFlow(
  cacheKey: string,
  prevBuf: ArrayBuffer,
  currBuf: ArrayBuffer
): Promise<{ dx: number; dy: number }> {
  const cached = flowCache.get(cacheKey);
  if (cached) return cached;

  const dim = 64;
  const [a, b] = await Promise.all([decodeAlphaGrid(prevBuf, dim), decodeAlphaGrid(currBuf, dim)]);
  if (!a || !b) return { dx: 0, dy: 0 };

  let activePixels = 0;
  for (let i = 0; i < b.length; i += 1) if (b[i] > 20) activePixels += 1;
  if (activePixels < 8) {
    const zero = { dx: 0, dy: 0 };
    flowCache.set(cacheKey, zero);
    return zero;
  }

  // Search shift ±6 pixels at 64×64 (= ±24 px at 256×256 per 10 min).
  const maxShift = 6;
  let bestScore = Infinity;
  let bestDx = 0;
  let bestDy = 0;

  for (let sy = -maxShift; sy <= maxShift; sy += 1) {
    for (let sx = -maxShift; sx <= maxShift; sx += 1) {
      let sad = 0;
      let cnt = 0;
      const y0 = Math.max(0, -sy);
      const y1 = Math.min(dim, dim - sy);
      const x0 = Math.max(0, -sx);
      const x1 = Math.min(dim, dim - sx);
      for (let y = y0; y < y1; y += 2) {
        const rowA = y * dim;
        const rowB = (y + sy) * dim;
        for (let x = x0; x < x1; x += 2) {
          const va = a[rowA + x];
          const vb = b[rowB + x + sx];
          if (va > 15 || vb > 15) {
            sad += Math.abs(va - vb);
            cnt += 1;
          }
        }
      }
      if (cnt < 6) continue;
      // Mild preference for realistic motion (slight regularization toward small shifts).
      const score = sad / cnt + 0.35 * Math.hypot(sx, sy);
      if (score < bestScore) {
        bestScore = score;
        bestDx = sx;
        bestDy = sy;
      }
    }
  }

  const flow = { dx: bestDx * 4, dy: bestDy * 4 };
  flowCache.set(cacheKey, flow);
  if (flowCache.size > 160) {
    const oldest = flowCache.keys().next().value as string | undefined;
    if (oldest) flowCache.delete(oldest);
  }
  return flow;
}

async function renderNowcastTile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const match = url.match(/^rvnowcast:\/\/(\d+)\/(\d+)\/(\d+)\?(.*)$/);
  if (!match) return emptyPng();
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const n = 2 ** z;
  const q = new URLSearchParams(match[4]);
  const host = q.get('host') ?? '';
  const currPath = q.get('curr') ?? '';
  const prevPath = q.get('prev') ?? '';
  const step = Math.max(1, Math.min(6, Number(q.get('step') ?? '1')));
  if (!host || !currPath) return emptyPng();

  const tileUrlAt = (path: string, tx: number, ty: number) => {
    const wx = ((tx % n) + n) % n;
    return `${host}${path}/256/${z}/${wx}/${ty}/2/1_1.png`;
  };
  const currUrl = tileUrlAt(currPath, x, y);
  const prevUrl = prevPath ? tileUrlAt(prevPath, x, y) : '';
  const [currBuf, prevBuf] = await Promise.all([
    fetchCachedTile(currUrl, signal).catch(() => null),
    prevUrl ? fetchCachedTile(prevUrl, signal).catch(() => null) : Promise.resolve(null)
  ]);
  if (!currBuf) return emptyPng();

  let dx = 0;
  let dy = 0;
  if (prevBuf) {
    const flow = await estimateTileFlow(`${currPath}|${z}/${x}/${y}`, prevBuf, currBuf);
    dx = flow.dx * step;
    dy = flow.dy * step;
  }

  // Pull upstream neighbor tiles (almost always already in tileBlobCache) so advection never cuts off at tile edges!
  const sx = dx > 0 ? -1 : dx < 0 ? 1 : 0;
  const sy = dy > 0 ? -1 : dy < 0 ? 1 : 0;
  const neighborOffsets: Array<[number, number]> = [];
  if (sx !== 0) neighborOffsets.push([sx, 0]);
  if (sy !== 0) neighborOffsets.push([0, sy]);
  if (sx !== 0 && sy !== 0) neighborOffsets.push([sx, sy]);

  const neighborBufs = await Promise.all(
    neighborOffsets.map(async ([ox, oy]) => {
      const ny = y + oy;
      if (ny < 0 || ny >= n) return { ox, oy, buf: null as ArrayBuffer | null };
      const u = tileUrlAt(currPath, x + ox, ny);
      const cached = tileBlobCache.get(u);
      const buf = cached ? cached.slice(0) : await fetchCachedTile(u, signal).catch(() => null);
      return { ox, oy, buf };
    })
  );

  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext('2d');
  if (!ctx) return currBuf;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Slight atmospheric decay & smoothing for later nowcast steps (+10..+60 min).
  ctx.globalAlpha = Math.max(0.58, 1 - step * 0.065);

  const drawBuf = async (buf: ArrayBuffer | null, offsetX: number, offsetY: number) => {
    if (!buf) return;
    const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }));
    ctx.drawImage(bmp, offsetX, offsetY, 256, 256);
    bmp.close();
  };

  await drawBuf(currBuf, dx, dy);
  for (const nb of neighborBufs) {
    await drawBuf(nb.buf, dx + nb.ox * 256, dy + nb.oy * 256);
  }
  return await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

export const radarPastTileUrl = (host: string, path: string) =>
  `rvpast://{z}/{x}/{y}?host=${encodeURIComponent(host)}&path=${encodeURIComponent(path)}`;

export const radarNowcastTileUrl = (host: string, currPath: string, prevPath: string, step: number) =>
  `rvnowcast://{z}/{x}/{y}?host=${encodeURIComponent(host)}&curr=${encodeURIComponent(currPath)}&prev=${encodeURIComponent(prevPath)}&step=${step}`;

export const radarCoverageTileUrl = () => 'rvcov://{z}/{x}/{y}';

const covRenderedCache = new Map<string, ArrayBuffer>();
const COV_CACHE_MAX = 160;

/**
 * Fetches RainViewer's official free `v2/coverage` tile (cached 48h by CDN + LRU in memory)
 * and renders pixel-exact coverage styling:
 *   - Covered (alpha < 128): 100% transparent (clear map = no rain).
 *   - Perimeter (2 px edge): crisp cyan `#38bdf8`.
 *   - Uncovered (alpha >= 128): cool dark-navy tint + seamless 45° diagonal hatch stripes.
 */
async function renderCoverageTile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const match = url.match(/^rvcov:\/\/(\d+)\/(\d+)\/(\d+)/);
  if (!match) return emptyPng();
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const cacheKey = `${z}/${x}/${y}`;
  const cached = covRenderedCache.get(cacheKey);
  if (cached) {
    covRenderedCache.delete(cacheKey);
    covRenderedCache.set(cacheKey, cached);
    return cached.slice(0);
  }

  const rawUrl = `https://tilecache.rainviewer.com/v2/coverage/0/256/${z}/${x}/${y}/0/0_0.png`;
  const buf = await fetchCachedTile(rawUrl, signal).catch(() => null);
  if (!buf) return emptyPng();

  const dim = 256;
  const bitmap = await createImageBitmap(new Blob([buf], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(dim, dim);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    return emptyPng();
  }
  ctx.drawImage(bitmap, 0, 0, dim, dim);
  bitmap.close();

  const img = ctx.getImageData(0, 0, dim, dim);
  const src = img.data;
  const uncovered = new Uint8Array(dim * dim);
  let uncoveredCount = 0;
  for (let i = 0; i < uncovered.length; i += 1) {
    if (src[i * 4 + 3] >= 128) {
      uncovered[i] = 1;
      uncoveredCount += 1;
    }
  }
  if (uncoveredCount === 0) {
    const empty = await emptyPng();
    covRenderedCache.set(cacheKey, empty.slice(0));
    return empty;
  }

  const out = new Uint8ClampedArray(dim * dim * 4);
  const gx0 = x * dim;
  const gy0 = y * dim;

  for (let py = 0; py < dim; py += 1) {
    const row = py * dim;
    for (let px = 0; px < dim; px += 1) {
      const idx = row + px;
      if (!uncovered[idx]) continue;

      // Detect 2 px perimeter adjacent to any covered pixel.
      let isBorder = false;
      for (let dy = -2; dy <= 2 && !isBorder; dy += 1) {
        const ny = py + dy;
        if (ny < 0 || ny >= dim) continue;
        const nRow = ny * dim;
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = px + dx;
          if (nx < 0 || nx >= dim) continue;
          if (!uncovered[nRow + nx]) {
            isBorder = true;
            break;
          }
        }
      }

      const o = idx * 4;
      if (isBorder) {
        out[o] = 56;
        out[o + 1] = 189;
        out[o + 2] = 248;
        out[o + 3] = 225;
      } else if (((gx0 + px + gy0 + py) % 12) < 2) {
        out[o] = 148;
        out[o + 1] = 163;
        out[o + 2] = 184;
        out[o + 3] = 148;
      } else {
        out[o] = 12;
        out[o + 1] = 26;
        out[o + 2] = 48;
        out[o + 3] = 122;
      }
    }
  }

  ctx.putImageData(new ImageData(out, dim, dim), 0, 0);
  const rendered = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
  covRenderedCache.set(cacheKey, rendered.slice(0));
  if (covRenderedCache.size > COV_CACHE_MAX) {
    const oldest = covRenderedCache.keys().next().value as string | undefined;
    if (oldest) covRenderedCache.delete(oldest);
  }
  return rendered;
}

import type { RadarCoverageGeoJson } from './globalClouds';

const maskUrlCache = new WeakMap<RadarCoverageGeoJson, string>();

/**
 * Builds an inverted Web Mercator coverage mask PNG data URL from static `radar_coverage.json`.
 * Regions OUTSIDE ground radar range are shaded dark; regions INSIDE coverage are punched clear,
 * distinguishing "no rain" from "no radar coverage" with ZERO requests to RainViewer.
 */
export function buildRadarCoverageMaskDataUrl(
  coverage: RadarCoverageGeoJson,
  maxLat = 85.05112878
): string {
  const existing = maskUrlCache.get(coverage);
  if (existing) return existing;
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const punchCanvas = document.createElement('canvas');
  punchCanvas.width = width;
  punchCanvas.height = height;
  const pCtx = punchCanvas.getContext('2d');
  if (!pCtx) return '';

  const mercY = (lat: number) => {
    const clamped = Math.max(-maxLat, Math.min(maxLat, lat));
    return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
  };
  const yMax = mercY(maxLat);
  const toX = (lon: number) => ((lon + 180) / 360) * width;
  const toY = (lat: number) => ((yMax - mercY(lat)) / (2 * yMax)) * height;

  // Shade the entire globe as "outside ground radar coverage".
  ctx.fillStyle = 'rgba(5, 14, 28, 0.44)';
  ctx.fillRect(0, 0, width, height);

  // Draw radar coverage polygons onto a separate canvas, then blur lightly for silky-smooth anti-aliased edges.
  pCtx.fillStyle = '#000000';

  const drawRing = (ring: number[][]) => {
    if (ring.length < 3) return;
    // Detect antimeridian wrap; if a ring crosses ±180°, draw both shifted copies.
    let crossesDateLine = false;
    for (let i = 1; i < ring.length; i += 1) {
      if (Math.abs(ring[i][0] - ring[i - 1][0]) > 180) {
        crossesDateLine = true;
        break;
      }
    }
    const shifts = crossesDateLine ? [-360, 0, 360] : [0];
    for (const shift of shifts) {
      pCtx.beginPath();
      let prevLon = ring[0][0];
      let unwrap = prevLon;
      pCtx.moveTo(toX(unwrap + shift), toY(ring[0][1]));
      for (let i = 1; i < ring.length; i += 1) {
        let lon = ring[i][0];
        if (lon - prevLon > 180) lon -= 360;
        else if (lon - prevLon < -180) lon += 360;
        prevLon = lon;
        unwrap = lon;
        pCtx.lineTo(toX(unwrap + shift), toY(ring[i][1]));
      }
      pCtx.closePath();
      pCtx.fill();
    }
  };

  for (const feature of coverage.features) {
    const geom = feature.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon') {
      if (geom.coordinates[0]) drawRing(geom.coordinates[0] as number[][]);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        if (poly[0]) drawRing(poly[0] as number[][]);
      }
    }
  }

  // Punch soft-feathered clear windows wherever real ground weather radars cover the area.
  ctx.globalCompositeOperation = 'destination-out';
  if ('filter' in ctx) ctx.filter = 'blur(3px)';
  ctx.drawImage(punchCanvas, 0, 0);
  if ('filter' in ctx) ctx.filter = 'none';

  const dataUrl = canvas.toDataURL('image/png');
  maskUrlCache.set(coverage, dataUrl);
  return dataUrl;
}

let registered = false;
export function registerRadarProtocols(maplibre: {
  addProtocol: (
    name: string,
    loader: (params: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>
  ) => void;
}) {
  if (registered) return;
  registered = true;

  maplibre.addProtocol('rvpast', async (params, abort) => {
    const match = params.url.match(/^rvpast:\/\/(\d+)\/(\d+)\/(\d+)\?(.*)$/);
    if (!match) return { data: await emptyPng() };
    const q = new URLSearchParams(match[4]);
    const host = q.get('host') ?? '';
    const path = q.get('path') ?? '';
    const rawUrl = `${host}${path}/256/${match[1]}/${match[2]}/${match[3]}/2/1_1.png`;
    const buf = await fetchCachedTile(rawUrl, abort.signal).catch(() => null);
    return { data: buf ?? (await emptyPng()) };
  });

  maplibre.addProtocol('rvnowcast', async (params, abort) => ({
    data: await renderNowcastTile(params.url, abort.signal)
  }));

  maplibre.addProtocol('rvcov', async (params, abort) => ({
    data: await renderCoverageTile(params.url, abort.signal)
  }));
}
