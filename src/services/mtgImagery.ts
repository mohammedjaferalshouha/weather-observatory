/**
 * EUMETSAT MTG (Meteosat-12, 0°) imagery from the free EUMETView WMS.
 * New full-disc frame every 10 minutes (lightning every 5 minutes). We read the newest
 * frame time from each layer's own GetCapabilities and request that exact TIME, so the
 * map can show the real image time («صورة القمر: 07:00») and refresh when a new frame lands.
 */
const OWS = 'https://view.eumetsat.int/geoserver/ows';
const TIME_TTL = 2 * 60 * 1000;

export type MtgLayer = 'mtg_fd:rgb_geocolour' | 'mtg_fd:rgb_dust' | 'mtg_fd:rgb_fog' | 'mtg_fd:li_afa' | 'mtg_fd:ir105_hrfi';

const timeCache = new Map<string, { at: number; time: string }>();

/** ISO time of the newest frame (e.g. 2026-12-01T04:10:00Z). */
export async function latestMtgTime(layer: MtgLayer): Promise<string> {
  const cached = timeCache.get(layer);
  if (cached && Date.now() - cached.at < TIME_TTL) return cached.time;
  const [workspace, name] = layer.split(':');
  const response = await fetch(
    `https://view.eumetsat.int/geoserver/${workspace}/${name}/ows?service=WMS&version=1.3.0&request=GetCapabilities`
  );
  if (!response.ok) throw new Error(`MTG_CAPABILITIES_${response.status}`);
  const text = await response.text();
  const match = text.match(/<Dimension[^>]*name="time"[^>]*default="([^"]+)"/);
  if (!match) throw new Error('MTG_TIME_MISSING');
  timeCache.set(layer, { at: Date.now(), time: match[1] });
  return match[1];
}

export const mtgTileUrl = (layer: MtgLayer, time: string) =>
  `${OWS}?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=`
  + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
  + `&time=${time}`;

// Observed-cloud image covers lon 18–66, lat 8–46 (the whole Middle East view).
const R = 6378137;
const mercX = (lon: number) => (lon * Math.PI * R) / 180;
const mercY = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const BOX = { lonMin: 10, lonMax: 66, latMin: 8, latMax: 46 };
export const observedCloudCoordinates = [
  [BOX.lonMin, BOX.latMax], [BOX.lonMax, BOX.latMax], [BOX.lonMax, BOX.latMin], [BOX.lonMin, BOX.latMin]
] as [[number, number], [number, number], [number, number], [number, number]];

const WIDTH = 960;
const HEIGHT = Math.round(WIDTH * ((mercY(BOX.latMax) - mercY(BOX.latMin)) / (mercX(BOX.lonMax) - mercX(BOX.lonMin))));

async function loadPixels(layer: MtgLayer, time: string) {
  const url = `${OWS}?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=&format=image/png`
    + `&width=${WIDTH}&height=${HEIGHT}&srs=EPSG:3857`
    + `&bbox=${mercX(BOX.lonMin)},${mercY(BOX.latMin)},${mercX(BOX.lonMax)},${mercY(BOX.latMax)}&time=${time}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`MTG_IMAGE_${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('CANVAS');
  context.drawImage(bitmap, 0, 0, WIDTH, HEIGHT);
  return context.getImageData(0, 0, WIDTH, HEIGHT).data;
}

/** Sun elevation in degrees (simple solar formula, accurate to ~1°, enough for day/night blending). */
function sunElevation(lat: number, lon: number, date: Date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = (date.getTime() - start) / 86400000;
  const declination = (-23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365) * Math.PI) / 180;
  const hourAngle = (((date.getUTCHours() + date.getUTCMinutes() / 60 - 12) * 15 + lon) * Math.PI) / 180;
  const phi = (lat * Math.PI) / 180;
  return (Math.asin(Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle)) * 180) / Math.PI;
}

const observedCache = new Map<string, string>();

/**
 * Turns the newest MTG frame into a cloud veil in the same grey style as the forecast layer.
 * GeoColour (white/grey, not desert-beige, not city lights) catches low cloud that infrared
 * misses; IR 10.5 µm (cold = bright) is used everywhere and alone near sunrise/sunset,
 * where GeoColour's day/night blend makes haze and desert look like cloud.
 */
export async function observedCloudImage(time: string) {
  const cached = observedCache.get(time);
  if (cached) return { url: cached, coordinates: observedCloudCoordinates };
  const [geo, ir] = await Promise.all([loadPixels('mtg_fd:rgb_geocolour', time), loadPixels('mtg_fd:ir105_hrfi', time)]);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('CANVAS');
  const out = context.createImageData(WIDTH, HEIGHT);
  const when = new Date(time);
  const yTop = mercY(BOX.latMax);
  const yBottom = mercY(BOX.latMin);
  // Sun elevation changes slowly: compute it on a 16-px lattice and reuse it.
  const lattice = 16;
  const cols = Math.ceil(WIDTH / lattice);
  const sun: number[] = [];
  for (let py = 0; py < HEIGHT; py += lattice) {
    const lat = (Math.atan(Math.exp((yTop + ((yBottom - yTop) * (py + 0.5)) / HEIGHT) / R)) * 360) / Math.PI - 90;
    for (let px = 0; px < WIDTH; px += lattice) {
      sun.push(sunElevation(lat, BOX.lonMin + ((BOX.lonMax - BOX.lonMin) * (px + 0.5)) / WIDTH, when));
    }
  }
  for (let py = 0; py < HEIGHT; py += 1) {
    for (let px = 0; px < WIDTH; px += 1) {
      const o = (py * WIDTH + px) * 4;
      const elevation = sun[Math.floor(py / lattice) * cols + Math.floor(px / lattice)];
      const r = geo[o] / 255;
      const g = geo[o + 1] / 255;
      const b = geo[o + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const saturation = (max - min) / (max + 1e-6);
      const geoCloud = saturation < 0.35 && b >= r - 0.03 ? Math.min(1, Math.max(0, (max - 0.38) / 0.35)) : 0;
      const irCloud = Math.min(1, Math.max(0, (ir[o] / 255 - 0.42) / 0.3));
      // Weight of GeoColour: 1 at night (< −8°) and in full day (> 25°), 0 around sunrise/sunset.
      const geoWeight = elevation < -8 ? 1 : elevation > 25 ? 1 : elevation > 15 ? (elevation - 15) / 10 : 0;
      const cloud = Math.max(irCloud, geoCloud * geoWeight);
      if (cloud < 0.12) continue;
      // Same palette as the forecast cloud layer: light grey → dark slate for thick cloud.
      out.data[o] = 200 - 110 * cloud;
      out.data[o + 1] = 208 - 110 * cloud;
      out.data[o + 2] = 222 - 100 * cloud;
      out.data[o + 3] = 60 + 170 * cloud;
    }
  }
  context.putImageData(out, 0, 0);
  const url = canvas.toDataURL('image/png');
  observedCache.clear();
  observedCache.set(time, url);
  return { url, coordinates: observedCloudCoordinates };
}

export const formatImageTime = (time: string | undefined, language: 'ar' | 'en') =>
  time
    ? new Intl.DateTimeFormat(language === 'ar' ? 'ar-JO' : 'en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(time))
    : '';
