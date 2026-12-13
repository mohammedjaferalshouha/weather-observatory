import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';

/**
 * Smooth GPU bicubic weather-field layer for MapLibre GL 5 (flat Mercator + 3D Globe).
 *
 * Samples raw global RGB numeric grids (grid_a..grid_e, blend/gfs/icon variants, +90° to -90°)
 * with 16-tap Catmull-Rom bicubic interpolation (or crisp nearest sampling for categorical
 * precipitation type `ptype`) and periodic wrap across ±180°, then maps the scalar through
 * a 256×1 RGBA colour ramp matching the site's legends.
 */

export type ShaderField =
  | 'temperature'
  | 'precipitation'
  | 'clouds'
  | 'wind'
  | 'gusts'
  | 'humidity'
  | 'cape'
  | 'dust'
  | 'uv'
  | 'aerosol'
  | 'temp850'
  | 'z500'
  | 'jet250'
  | 'pressure'
  | 'ptype'
  | 'fog'
  | 'fogGlobal';

export type ShaderGridSlot = 'gridA' | 'gridB' | 'gridC' | 'gridD' | 'gridE' | 'gridP';

export const SHADER_FIELD_SPEC: Record<
  ShaderField,
  { slot: ShaderGridSlot; channel: [number, number, number]; categorical?: boolean }
> = {
  temperature: { slot: 'gridA', channel: [1, 0, 0] },
  humidity: { slot: 'gridA', channel: [0, 1, 0] },
  clouds: { slot: 'gridA', channel: [0, 0, 1] },
  precipitation: { slot: 'gridB', channel: [1, 0, 0] },
  wind: { slot: 'gridB', channel: [0, 1, 0] },
  cape: { slot: 'gridB', channel: [0, 0, 1] },
  dust: { slot: 'gridC', channel: [1, 0, 0] },
  uv: { slot: 'gridC', channel: [0, 1, 0] },
  aerosol: { slot: 'gridC', channel: [0, 0, 1] },
  temp850: { slot: 'gridD', channel: [1, 0, 0] },
  z500: { slot: 'gridD', channel: [0, 1, 0] },
  jet250: { slot: 'gridD', channel: [0, 0, 1] },
  pressure: { slot: 'gridP', channel: [1, 0, 0] },
  gusts: { slot: 'gridE', channel: [1, 0, 0] },
  ptype: { slot: 'gridE', channel: [0, 1, 0], categorical: true },
  fog: { slot: 'gridE', channel: [0, 0, 1] },
  fogGlobal: { slot: 'gridE', channel: [0, 0, 1] }
};

const ALL_SHADER_FIELDS = Object.keys(SHADER_FIELD_SPEC) as ShaderField[];

// Encoding constants — MUST stay identical to scripts/ecmwf_clouds.py.
const TEMP_MIN = -65.0;
const TEMP_MAX = 55.0;
const RAIN_SCALE = 0.25;
const RAIN_MAX = 350.0;
const RAIN_LOG_DENOM = Math.log1p(RAIN_MAX / RAIN_SCALE);
const WIND_MAX_KN = 80.0;
const CAPE_MAX = 5000.0;
const DUST_SCALE = 0.15;
const DUST_MAX = 4.0;
const DUST_LOG_DENOM = Math.log1p(DUST_MAX / DUST_SCALE);
const UV_MAX = 16.0;
const T850_MIN = -50.0;
const T850_MAX = 45.0;
const GH500_MIN = 4700.0;
const GH500_MAX = 6100.0;
const JET_MAX_KN = 180.0;
const GUST_MAX_KN = 100.0;
const VIS_SCALE = 300.0;
const VIS_MAX = 10000.0;
const VIS_LOG_DENOM = Math.log1p(VIS_MAX / VIS_SCALE);
const MSL_MIN = 940.0;
const MSL_MAX = 1060.0;
const MSL_TEND_MAX = 15.0;

type Rgba = [number, number, number, number];
interface RampStop {
  value: number;
  rgba: Rgba;
}

function hex(code: string, alpha = 255): Rgba {
  const h = code.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
    alpha
  ];
}

// Smooth colour ramps aligned to weatherTileService.ts / mapModelPlan.ts.
// Precipitation avoids ocean-matching blues so rain over the Mediterranean never confuses with sea water.
const FIELD_RAMPS: Record<ShaderField, RampStop[]> = {
  temperature: [
    { value: -62.5, rgba: hex('#FFF7F3') },
    { value: -57.5, rgba: hex('#FDE0DD') },
    { value: -52.5, rgba: hex('#FCC5C0') },
    { value: -47.5, rgba: hex('#FA9FB5') },
    { value: -42.5, rgba: hex('#F768A1') },
    { value: -37.5, rgba: hex('#DD3497') },
    { value: -32.5, rgba: hex('#AE017E') },
    { value: -27.5, rgba: hex('#7A0177') },
    { value: -22.5, rgba: hex('#680099') },
    { value: -17.5, rgba: hex('#0570B0') },
    { value: -12.5, rgba: hex('#74A9CF') },
    { value: -7.5, rgba: hex('#BDC9E1') },
    { value: -2.5, rgba: hex('#EDF8FB') },
    { value: 2.5, rgba: hex('#C7E9B4') },
    { value: 7.5, rgba: hex('#FFFFB2') },
    { value: 12.5, rgba: hex('#FED976') },
    { value: 17.5, rgba: hex('#FEB24C') },
    { value: 22.5, rgba: hex('#FD8D3C') },
    { value: 27.5, rgba: hex('#FC4E2A') },
    { value: 32.5, rgba: hex('#E31A1C') },
    { value: 37.5, rgba: hex('#B10026') },
    { value: 45.0, rgba: hex('#4D0000') }
  ],
  precipitation: [
    { value: 0.05, rgba: hex('#D9F99D', 0) },
    { value: 0.1, rgba: hex('#D9F99D', 155) },
    { value: 0.3, rgba: hex('#BEF264', 235) },
    { value: 0.75, rgba: hex('#86EFAC', 255) },
    { value: 1.5, rgba: hex('#22C55E', 255) },
    { value: 3.5, rgba: hex('#16A34A', 255) },
    { value: 7.5, rgba: hex('#84CC16', 255) },
    { value: 12.5, rgba: hex('#FACC15', 255) },
    { value: 17.5, rgba: hex('#F59E0B', 255) },
    { value: 25.0, rgba: hex('#EA580C', 255) },
    { value: 35.0, rgba: hex('#EF4444', 255) },
    { value: 50.0, rgba: hex('#DC2626', 255) },
    { value: 70.0, rgba: hex('#E11D48', 255) },
    { value: 90.0, rgba: hex('#C026D3', 255) },
    { value: 125.0, rgba: hex('#9333EA', 255) },
    { value: 200.0, rgba: hex('#E9D5FF', 255) },
    { value: 300.0, rgba: hex('#FFFFFF', 255) }
  ],
  wind: [
    { value: 0.0, rgba: hex('#B8E3FF', 55) },
    { value: 4.0, rgba: hex('#B8E3FF', 105) },
    { value: 7.5, rgba: hex('#7CC6F2', 215) },
    { value: 12.5, rgba: hex('#39A8D9', 255) },
    { value: 17.5, rgba: hex('#2BB673', 255) },
    { value: 22.5, rgba: hex('#F2D13A', 255) },
    { value: 27.5, rgba: hex('#F29A2E', 255) },
    { value: 35.0, rgba: hex('#E8552B', 255) },
    { value: 45.0, rgba: hex('#C7182F', 255) },
    { value: 60.0, rgba: hex('#8E1B6E', 255) }
  ],
  gusts: [
    { value: 0.0, rgba: hex('#CCFBF1', 80) },
    { value: 8.0, rgba: hex('#6EE7B7', 142) },
    { value: 15.0, rgba: hex('#34D399', 192) },
    { value: 22.0, rgba: hex('#FACC15', 228) },
    { value: 30.0, rgba: hex('#FB923C', 245) },
    { value: 40.0, rgba: hex('#EF4444', 255) },
    { value: 52.0, rgba: hex('#BE123C', 255) },
    { value: 65.0, rgba: hex('#9333EA', 255) },
    { value: 85.0, rgba: hex('#F5D0FE', 255) }
  ],
  humidity: [
    { value: 10.0, rgba: hex('#FFFF4D', 0) },
    { value: 15.0, rgba: hex('#FFFF4D', 130) },
    { value: 22.5, rgba: hex('#FFFF4D', 255) },
    { value: 37.5, rgba: hex('#FFFF99', 255) },
    { value: 52.5, rgba: hex('#FFFFCC', 255) },
    { value: 65.0, rgba: hex('#FFFFE6', 255) },
    { value: 75.0, rgba: hex('#CBFFCC', 255) },
    { value: 85.0, rgba: hex('#66DC81', 255) },
    { value: 92.5, rgba: hex('#00BF00', 255) },
    { value: 97.5, rgba: hex('#009900', 255) },
    { value: 100.0, rgba: hex('#007801', 255) }
  ],
  clouds: [
    { value: 10.0, rgba: [120, 135, 160, 0] },
    { value: 30.0, rgba: [120, 135, 160, 95] },
    { value: 60.0, rgba: [95, 108, 135, 160] },
    { value: 90.0, rgba: [70, 80, 105, 210] },
    { value: 100.0, rgba: [65, 75, 100, 220] }
  ],
  cape: [
    { value: 150.0, rgba: [255, 245, 120, 0] },
    { value: 250.0, rgba: [255, 245, 120, 90] },
    { value: 500.0, rgba: [255, 200, 40, 150] },
    { value: 1000.0, rgba: [255, 120, 0, 185] },
    { value: 2000.0, rgba: [220, 20, 60, 210] },
    { value: 3000.0, rgba: [150, 0, 160, 225] },
    { value: 5000.0, rgba: [130, 0, 155, 235] }
  ],
  dust: [
    { value: 0.0, rgba: hex('#5BB8E8', 176) },
    { value: 0.02, rgba: hex('#7DD3C8', 186) },
    { value: 0.05, rgba: hex('#C6DF8C', 198) },
    { value: 0.10, rgba: hex('#F2C14E', 218) },
    { value: 0.25, rgba: hex('#EB8A2F', 232) },
    { value: 0.50, rgba: hex('#D6511E', 242) },
    { value: 1.00, rgba: hex('#A91F24', 248) },
    { value: 1.80, rgba: hex('#7A0E4D', 252) },
    { value: 3.20, rgba: hex('#420636', 255) }
  ],
  uv: [
    { value: 0.0, rgba: hex('#0B1528', 112) },
    { value: 0.04, rgba: hex('#162B4D', 96) },
    { value: 0.16, rgba: hex('#4EB400', 145) },
    { value: 1.0, rgba: hex('#4EB400', 225) },
    { value: 2.0, rgba: hex('#A0CE00', 245) },
    { value: 3.0, rgba: hex('#F7E400', 255) },
    { value: 4.0, rgba: hex('#F8B600', 255) },
    { value: 5.0, rgba: hex('#F88700', 255) },
    { value: 6.0, rgba: hex('#F85900', 255) },
    { value: 7.0, rgba: hex('#E82C0E', 255) },
    { value: 8.0, rgba: hex('#D8001D', 255) },
    { value: 9.0, rgba: hex('#FF0099', 255) },
    { value: 10.0, rgba: hex('#B54CFF', 255) },
    { value: 11.0, rgba: hex('#998CFF', 255) },
    { value: 12.0, rgba: hex('#D58CBC', 255) },
    { value: 13.0, rgba: hex('#EAA8D3', 255) },
    { value: 14.5, rgba: hex('#F4C8E5', 255) }
  ],
  aerosol: [
    { value: 0.0, rgba: [168, 208, 236, 86] },
    { value: 0.06, rgba: [196, 224, 242, 112] },
    { value: 0.12, rgba: hex('#B8DDF2', 148) },
    { value: 0.24, rgba: hex('#7EC4CF', 182) },
    { value: 0.45, rgba: hex('#E8C65B', 212) },
    { value: 0.80, rgba: hex('#E07A2F', 232) },
    { value: 1.35, rgba: hex('#B8293D', 246) },
    { value: 2.20, rgba: hex('#6E146B', 252) },
    { value: 3.60, rgba: hex('#330742', 255) }
  ],
  temp850: [
    { value: -36.0, rgba: hex('#4C1D95') },
    { value: -24.0, rgba: hex('#7E22CE') },
    { value: -16.0, rgba: hex('#2563EB') },
    { value: -8.0, rgba: hex('#38BDF8') },
    { value: -2.0, rgba: hex('#BAE6FD') },
    { value: 0.0, rgba: hex('#FFFFFF') },
    { value: 4.0, rgba: hex('#86EFAC') },
    { value: 10.0, rgba: hex('#FDE047') },
    { value: 16.0, rgba: hex('#FB923C') },
    { value: 22.0, rgba: hex('#EF4444') },
    { value: 28.0, rgba: hex('#991B1B') },
    { value: 36.0, rgba: hex('#450A0A') }
  ],
  z500: [
    { value: 4920.0, rgba: hex('#581C87') },
    { value: 5100.0, rgba: hex('#3B82F6') },
    { value: 5280.0, rgba: hex('#06B6D4') },
    { value: 5460.0, rgba: hex('#22C55E') },
    { value: 5580.0, rgba: hex('#A3E635') },
    { value: 5680.0, rgba: hex('#FACC15') },
    { value: 5760.0, rgba: hex('#FB923C') },
    { value: 5840.0, rgba: hex('#EF4444') },
    { value: 5940.0, rgba: hex('#991B1B') }
  ],
  jet250: [
    { value: 35.0, rgba: hex('#38BDF8', 0) },
    { value: 50.0, rgba: hex('#38BDF8', 155) },
    { value: 70.0, rgba: hex('#22C55E', 220) },
    { value: 90.0, rgba: hex('#FACC15', 240) },
    { value: 115.0, rgba: hex('#F97316', 250) },
    { value: 140.0, rgba: hex('#EF4444', 255) },
    { value: 165.0, rgba: hex('#D946EF', 255) },
    { value: 180.0, rgba: hex('#FFFFFF', 255) }
  ],
  pressure: [
    { value: 964.0, rgba: hex('#581C87') },
    { value: 976.0, rgba: hex('#7C3AED') },
    { value: 988.0, rgba: hex('#2563EB') },
    { value: 996.0, rgba: hex('#0284C7') },
    { value: 1004.0, rgba: hex('#06B6D4') },
    { value: 1010.0, rgba: hex('#2DD4BF') },
    { value: 1013.0, rgba: hex('#A7F3D0') },
    { value: 1018.0, rgba: hex('#FDE047') },
    { value: 1024.0, rgba: hex('#FB923C') },
    { value: 1032.0, rgba: hex('#EF4444') },
    { value: 1042.0, rgba: hex('#991B1B') }
  ],
  ptype: [
    { value: 0.0, rgba: [0, 0, 0, 0] },
    { value: 1.0, rgba: hex('#22C55E', 235) },
    { value: 2.0, rgba: hex('#0EA5E9', 245) },
    { value: 3.0, rgba: hex('#F472B6', 245) },
    { value: 4.0, rgba: hex('#EF4444', 250) },
    { value: 5.0, rgba: hex('#A855F7', 250) }
  ],
  fog: [
    // Value is decoded visibility in meters (lower = denser fog).
    { value: 50.0, rgba: hex('#FEF08A', 245) },
    { value: 250.0, rgba: hex('#FDE047', 235) },
    { value: 600.0, rgba: hex('#FACC15', 215) },
    { value: 1000.0, rgba: hex('#E2E8F0', 195) },
    { value: 2500.0, rgba: hex('#CBD5E1', 140) },
    { value: 5000.0, rgba: hex('#94A3B8', 70) },
    { value: 7000.0, rgba: hex('#94A3B8', 0) }
  ],
  fogGlobal: [
    // Global NOAA GFS visibility underlay for Observed Fog: clear visibility (>7 km) gets a subtle
    // translucent slate-blue tint so East Asia, Australia, Pacific & Americas stay visually cohesive
    // outside the Meteosat-12/9 Fog RGB disc while dense fog glows bright yellow/aqua.
    { value: 50.0, rgba: hex('#FEF08A', 245) },
    { value: 250.0, rgba: hex('#FDE047', 235) },
    { value: 600.0, rgba: hex('#FACC15', 215) },
    { value: 1000.0, rgba: hex('#4ECDC4', 195) },
    { value: 2500.0, rgba: hex('#CBD5E1', 145) },
    { value: 5000.0, rgba: hex('#94A3B8', 95) },
    { value: 7000.0, rgba: hex('#6482B4', 64) },
    { value: 10000.0, rgba: hex('#6482B4', 56) }
  ]
};

export function decodeEncodedValue(field: ShaderField, u: number): number {
  if (field === 'temperature') return TEMP_MIN + u * (TEMP_MAX - TEMP_MIN);
  if (field === 'humidity' || field === 'clouds') return u * 100.0;
  if (field === 'precipitation') return RAIN_SCALE * (Math.exp(u * RAIN_LOG_DENOM) - 1.0);
  if (field === 'wind') return WIND_MAX_KN * u * u;
  if (field === 'dust' || field === 'aerosol') return DUST_SCALE * (Math.exp(u * DUST_LOG_DENOM) - 1.0);
  if (field === 'uv') return UV_MAX * u;
  if (field === 'temp850') return T850_MIN + u * (T850_MAX - T850_MIN);
  if (field === 'z500') return GH500_MIN + u * (GH500_MAX - GH500_MIN);
  if (field === 'jet250') return JET_MAX_KN * u * u;
  if (field === 'pressure') return MSL_MIN + u * (MSL_MAX - MSL_MIN);
  if (field === 'gusts') return GUST_MAX_KN * u * u;
  if (field === 'ptype') return Math.round((u * 255.0) / 40.0);
  if (field === 'fog' || field === 'fogGlobal') {
    const sev = Math.max(0.0, Math.min(1.0, u));
    return VIS_SCALE * (Math.exp((1.0 - sev) * VIS_LOG_DENOM) - 1.0);
  }
  return CAPE_MAX * u * u;
}

function sampleRamp(stops: RampStop[], value: number): Rgba {
  if (value <= stops[0].value) return stops[0].rgba;
  const last = stops[stops.length - 1];
  if (value >= last.value) return last.rgba;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (value >= a.value && value <= b.value) {
      const f = (value - a.value) / (b.value - a.value);
      return [
        Math.round(a.rgba[0] + (b.rgba[0] - a.rgba[0]) * f),
        Math.round(a.rgba[1] + (b.rgba[1] - a.rgba[1]) * f),
        Math.round(a.rgba[2] + (b.rgba[2] - a.rgba[2]) * f),
        Math.round(a.rgba[3] + (b.rgba[3] - a.rgba[3]) * f)
      ];
    }
  }
  return last.rgba;
}

function buildLutBytes(field: ShaderField): Uint8Array {
  const stops = FIELD_RAMPS[field];
  const bytes = new Uint8Array(256 * 4);
  const categorical = !!SHADER_FIELD_SPEC[field].categorical;
  for (let i = 0; i < 256; i += 1) {
    const u = i / 255;
    let rgba: Rgba;
    if (categorical) {
      const cat = Math.round(i / 40);
      const match = stops.find((s) => s.value === cat);
      rgba = match ? match.rgba : [0, 0, 0, 0];
    } else {
      const value = decodeEncodedValue(field, u);
      rgba = sampleRamp(stops, value);
    }
    const o = i * 4;
    bytes[o] = rgba[0];
    bytes[o + 1] = rgba[1];
    bytes[o + 2] = rgba[2];
    bytes[o + 3] = rgba[3];
  }
  return bytes;
}

// Reusable tiny offscreen canvas for exact single-pixel scalar readout on map click.
const pixelCache = new WeakMap<HTMLImageElement, { w: number; h: number; data: Uint8ClampedArray }>();

/** Samples the decoded physical scalar directly from a loaded RGB grid image at (lon, lat), with optional temporal blend. */
export function sampleGridScalar(
  image: HTMLImageElement | undefined,
  field: ShaderField,
  lon: number,
  lat: number,
  nextImage?: HTMLImageElement,
  timeMix = 0
): number | null {
  const readByte = (img: HTMLImageElement | undefined): number | null => {
    if (!img) return null;
    let cached = pixelCache.get(img);
    if (!cached) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return null;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      cached = { w, h, data: ctx.getImageData(0, 0, w, h).data };
      pixelCache.set(img, cached);
    }
    const { w, h, data } = cached;
    const wrappedLon = ((((lon + 180) % 360) + 360) % 360);
    const col = Math.floor((wrappedLon / 360) * w) % w;
    const row = Math.max(0, Math.min(h - 1, Math.round(((90 - lat) / 180) * (h - 1))));
    const ch = SHADER_FIELD_SPEC[field].channel;
    const chIdx = ch[0] ? 0 : ch[1] ? 1 : 2;
    return data[(row * w + col) * 4 + chIdx] / 255;
  };
  const u0 = readByte(image);
  if (u0 === null) return null;
  if (!SHADER_FIELD_SPEC[field].categorical && nextImage && timeMix > 0.001) {
    const u1 = readByte(nextImage);
    if (u1 !== null) {
      return decodeEncodedValue(field, u0 + (u1 - u0) * Math.max(0, Math.min(1, timeMix)));
    }
  }
  return decodeEncodedValue(field, u0);
}

/**
 * Samples the 3-hour barometric pressure tendency (ΔP in hPa / 3h) encoded in the G channel
 * of a `gridP` texture (when B > 128 confirms a valid preceding step). Returns null on step 0.
 */
export function samplePressureTendency3h(
  image: HTMLImageElement | undefined,
  lon: number,
  lat: number
): number | null {
  if (!image) return null;
  let cached = pixelCache.get(image);
  if (!cached) {
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    if (!w || !h) return null;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, w, h);
    cached = { w, h, data: ctx.getImageData(0, 0, w, h).data };
    pixelCache.set(image, cached);
  }
  const { w, h, data } = cached;
  const wrappedLon = ((((lon + 180) % 360) + 360) % 360);
  const col = Math.floor((wrappedLon / 360) * w) % w;
  const row = Math.max(0, Math.min(h - 1, Math.round(((90 - lat) / 180) * (h - 1))));
  const idx = (row * w + col) * 4;
  if (data[idx + 2] < 128) return null;
  const u = data[idx + 1] / 255;
  return u * (2.0 * MSL_TEND_MAX) - MSL_TEND_MAX;
}

function latToMercatorY(latDeg: number): number {
  const rad = (latDeg * Math.PI) / 180;
  return (Math.PI - Math.log(Math.tan(Math.PI / 4 + rad / 2))) / (2 * Math.PI);
}

interface MeshGeometry {
  vertices: Float32Array;
  indices: Uint16Array;
  mainIndexCount: number;
  totalIndexCount: number;
}

function buildMesh(): MeshGeometry {
  const nx = 128;
  const ny = 64;
  const cols = nx + 1;
  const northLats = [86.5, 88.2, 89.5, 89.999];
  const southLats = [-86.5, -88.2, -89.5, -89.999];

  const mainRows = ny + 1;
  const totalRows = mainRows + northLats.length + southLats.length;
  const vertices = new Float32Array(cols * totalRows * 2);

  let vOffset = 0;
  const pushRow = (y: number) => {
    for (let ix = 0; ix <= nx; ix += 1) {
      vertices[vOffset++] = ix / nx;
      vertices[vOffset++] = y;
    }
  };

  for (let iy = 0; iy <= ny; iy += 1) pushRow(iy / ny);
  const northStartRow = mainRows;
  for (const lat of northLats) pushRow(latToMercatorY(lat));
  const southStartRow = mainRows + northLats.length;
  for (const lat of southLats) pushRow(latToMercatorY(lat));

  const mainIndexCount = nx * ny * 6;
  const polarIndexCount = nx * (northLats.length + southLats.length) * 6;
  const totalIndexCount = mainIndexCount + polarIndexCount;
  const indices = new Uint16Array(totalIndexCount);

  let iOffset = 0;
  const pushStrip = (rowA: number, rowB: number) => {
    for (let ix = 0; ix < nx; ix += 1) {
      const a0 = rowA * cols + ix;
      const a1 = a0 + 1;
      const b0 = rowB * cols + ix;
      const b1 = b0 + 1;
      indices[iOffset++] = a0;
      indices[iOffset++] = b0;
      indices[iOffset++] = a1;
      indices[iOffset++] = a1;
      indices[iOffset++] = b0;
      indices[iOffset++] = b1;
    }
  };

  for (let iy = 0; iy < ny; iy += 1) pushStrip(iy, iy + 1);
  let prev = 0;
  for (let k = 0; k < northLats.length; k += 1) {
    const next = northStartRow + k;
    pushStrip(next, prev);
    prev = next;
  }
  prev = ny;
  for (let k = 0; k < southLats.length; k += 1) {
    const next = southStartRow + k;
    pushStrip(prev, next);
    prev = next;
  }

  return { vertices, indices, mainIndexCount, totalIndexCount };
}

interface CompiledProgram {
  program: WebGLProgram;
  aPos: number;
  uProjectionMatrix: WebGLUniformLocation | null;
  uTileMercatorCoords: WebGLUniformLocation | null;
  uClippingPlane: WebGLUniformLocation | null;
  uProjectionTransition: WebGLUniformLocation | null;
  uFallbackMatrix: WebGLUniformLocation | null;
  uGrid: WebGLUniformLocation | null;
  uGridNext: WebGLUniformLocation | null;
  uTimeMix: WebGLUniformLocation | null;
  uLut: WebGLUniformLocation | null;
  uTexSize: WebGLUniformLocation | null;
  uChannelMask: WebGLUniformLocation | null;
  uOpacity: WebGLUniformLocation | null;
  uGlobeClip: WebGLUniformLocation | null;
  uCategorical: WebGLUniformLocation | null;
}

function buildVertexSource(
  isWebGL2: boolean,
  shaderData: CustomRenderMethodInput['shaderData']
): string {
  if (isWebGL2) {
    return `#version 300 es
precision highp float;
${shaderData.define}
${shaderData.vertexShaderPrelude}
in vec2 a_pos;
out vec2 v_merc;
out float v_clip_dist;
void main() {
  v_merc = a_pos;
  #ifdef GLOBE
  vec3 spherePos = projectToSphere(a_pos);
  v_clip_dist = dot(spherePos, u_projection_clipping_plane.xyz) + u_projection_clipping_plane.w;
  #else
  v_clip_dist = 1.0;
  #endif
  gl_Position = projectTile(a_pos);
}
`;
  }
  return `precision highp float;
${shaderData.define}
${shaderData.vertexShaderPrelude}
attribute vec2 a_pos;
varying vec2 v_merc;
varying float v_clip_dist;
void main() {
  v_merc = a_pos;
  #ifdef GLOBE
  vec3 spherePos = projectToSphere(a_pos);
  v_clip_dist = dot(spherePos, u_projection_clipping_plane.xyz) + u_projection_clipping_plane.w;
  #else
  v_clip_dist = 1.0;
  #endif
  gl_Position = projectTile(a_pos);
}
`;
}

function buildFragmentSource(isWebGL2: boolean): string {
  const header = isWebGL2
    ? `#version 300 es
precision highp float;
uniform sampler2D u_grid;
uniform sampler2D u_grid_next;
uniform float u_time_mix;
uniform sampler2D u_lut;
uniform vec2 u_tex_size;
uniform vec3 u_channel_mask;
uniform float u_opacity;
uniform float u_globe_clip;
uniform float u_categorical;
in vec2 v_merc;
in float v_clip_dist;
out vec4 fragColor;
#define SAMPLE_TEX(tex, uv) texture(tex, uv)
#define OUT_COLOR fragColor
`
    : `precision highp float;
uniform sampler2D u_grid;
uniform sampler2D u_grid_next;
uniform float u_time_mix;
uniform sampler2D u_lut;
uniform vec2 u_tex_size;
uniform vec3 u_channel_mask;
uniform float u_opacity;
uniform float u_globe_clip;
uniform float u_categorical;
varying vec2 v_merc;
varying float v_clip_dist;
#define SAMPLE_TEX(tex, uv) texture2D(tex, uv)
#define OUT_COLOR gl_FragColor
`;

  return `${header}
const float PI = 3.141592653589793;

float sampleCh(float col, float row) {
  float wrappedCol = mod(col + u_tex_size.x, u_tex_size.x);
  float clampedRow = clamp(row, 0.0, u_tex_size.y - 1.0);
  vec2 uv = vec2((wrappedCol + 0.5) / u_tex_size.x, (clampedRow + 0.5) / u_tex_size.y);
  float a = dot(SAMPLE_TEX(u_grid, uv).rgb, u_channel_mask);
  if (u_time_mix <= 0.001) return a;
  float b = dot(SAMPLE_TEX(u_grid_next, uv).rgb, u_channel_mask);
  return mix(a, b, u_time_mix);
}

float catmullRom(float p0, float p1, float p2, float p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
  );
}

void sampleCategoricalLevel(
  float fx,
  float fy,
  float lonStep,
  out vec3 outRgb,
  out float outAlpha,
  out float outW
) {
  float fxS = fx / lonStep;
  float j0 = floor(fxS);
  float i0 = floor(fy);
  float tx = fxS - j0;
  float ty = fy - i0;
  float tx2 = tx * tx;
  float tx3 = tx2 * tx;
  float ty2 = ty * ty;
  float ty3 = ty2 * ty;
  float omx = 1.0 - tx;
  float omy = 1.0 - ty;

  float wx0 = (omx * omx * omx) / 6.0;
  float wx1 = (3.0 * tx3 - 6.0 * tx2 + 4.0) / 6.0;
  float wx2 = (-3.0 * tx3 + 3.0 * tx2 + 3.0 * tx + 1.0) / 6.0;
  float wx3 = tx3 / 6.0;

  float wy0 = (omy * omy * omy) / 6.0;
  float wy1 = (3.0 * ty3 - 6.0 * ty2 + 4.0) / 6.0;
  float wy2 = (-3.0 * ty3 + 3.0 * ty2 + 3.0 * ty + 1.0) / 6.0;
  float wy3 = ty3 / 6.0;

  outRgb = vec3(0.0);
  outAlpha = 0.0;
  outW = 0.0;

  for (int ry = 0; ry < 4; ry += 1) {
    float wy = (ry == 0) ? wy0 : (ry == 1) ? wy1 : (ry == 2) ? wy2 : wy3;
    float rowIdx = i0 + float(ry - 1);
    for (int rx = 0; rx < 4; rx += 1) {
      float wx = (rx == 0) ? wx0 : (rx == 1) ? wx1 : (rx == 2) ? wx2 : wx3;
      float w = wx * wy;
      float cat = floor(sampleCh((j0 + float(rx - 1)) * lonStep, rowIdx) * 255.0 / 40.0 + 0.5);
      if (cat >= 0.5) {
        vec4 colTap = SAMPLE_TEX(u_lut, vec2((cat * 40.0 + 0.5) / 256.0, 0.5));
        outRgb += colTap.rgb * w;
        outAlpha += colTap.a * w;
        outW += w;
      }
    }
  }
}

void main() {
  if (u_globe_clip > 0.5 && v_clip_dist < -0.002) {
    discard;
  }

  float fx = v_merc.x * u_tex_size.x;
  float mercY = clamp(PI * (1.0 - 2.0 * v_merc.y), -12.0, 12.0);
  float latRad = 2.0 * atan(exp(mercY)) - 0.5 * PI;
  float fy = clamp(0.5 - latRad / PI, 0.0, 1.0) * (u_tex_size.y - 1.0);

  float u;
  if (u_categorical > 0.5) {
    // 16-tap (4x4) cubic B-spline per-category kernel with power-of-two isotropic polar
    // stride cross-fade (divides 1440/720 cleanly for zero ±180° seam and zero radial spokes)
    // plus an 8-point rotation-symmetric polar ring blend right over ±86.5°..±90°.
    float absLat = abs(latRad);
    float rawStep = clamp(1.0 / max(0.06, cos(latRad)), 1.0, 16.0);
    float logStep = log2(rawStep);
    float lvl0 = floor(logStep);
    float fracLvl = logStep - lvl0;
    float s0 = exp2(lvl0);

    vec3 rgbSum;
    float alphaSum;
    float wPrecip;
    sampleCategoricalLevel(fx, fy, s0, rgbSum, alphaSum, wPrecip);

    if (fracLvl > 0.01 && s0 < 16.0) {
      vec3 rgb1;
      float alpha1;
      float w1;
      sampleCategoricalLevel(fx, fy, s0 * 2.0, rgb1, alpha1, w1);
      rgbSum = mix(rgbSum, rgb1, fracLvl);
      alphaSum = mix(alphaSum, alpha1, fracLvl);
      wPrecip = mix(wPrecip, w1, fracLvl);
    }

    float poleBlend = smoothstep(1.500, 1.556, absLat);
    if (poleBlend > 0.001) {
      // Average across 3 consecutive high-latitude rows around fy (skipping isolated 90° pole spike row 0
      // dominance) so the polar cap blends organically with zero center bullseye dot.
      float rBase = clamp(floor(fy), 1.0, u_tex_size.y - 2.0);
      vec3 pRgb = vec3(0.0);
      float pAlpha = 0.0;
      float pW = 0.0;
      float ringStep = u_tex_size.x / 8.0;
      for (int k = 0; k < 8; k += 1) {
        float colK = float(k) * ringStep;
        for (int dr = -1; dr <= 1; dr += 1) {
          float rw = (dr == 0) ? 0.5 : 0.25;
          float catR = floor(sampleCh(colK, rBase + float(dr)) * 255.0 / 40.0 + 0.5);
          if (catR >= 0.5) {
            vec4 cR = SAMPLE_TEX(u_lut, vec2((catR * 40.0 + 0.5) / 256.0, 0.5));
            float wR = 0.125 * rw;
            pRgb += cR.rgb * wR;
            pAlpha += cR.a * wR;
            pW += wR;
          }
        }
      }
      rgbSum = mix(rgbSum, pRgb, poleBlend);
      alphaSum = mix(alphaSum, pAlpha, poleBlend);
      wPrecip = mix(wPrecip, pW, poleBlend);
    }

    float edge = smoothstep(0.18, 0.48, wPrecip);
    if (wPrecip <= 0.001 || edge <= 0.002) {
      discard;
    }
    vec3 rgb = rgbSum / wPrecip;
    float alpha = (alphaSum / wPrecip) * edge * u_opacity;
    OUT_COLOR = vec4(rgb * alpha, alpha);
    return;
  } else {
    float j0 = floor(fx);
    float i0 = floor(fy);
    float dx = fx - j0;
    float dy = fy - i0;

    float r0 = catmullRom(
      sampleCh(j0 - 1.0, i0 - 1.0),
      sampleCh(j0,       i0 - 1.0),
      sampleCh(j0 + 1.0, i0 - 1.0),
      sampleCh(j0 + 2.0, i0 - 1.0),
      dx
    );

    float s10 = sampleCh(j0 - 1.0, i0);
    float s11 = sampleCh(j0,       i0);
    float s12 = sampleCh(j0 + 1.0, i0);
    float s13 = sampleCh(j0 + 2.0, i0);
    float r1 = catmullRom(s10, s11, s12, s13, dx);

    float s20 = sampleCh(j0 - 1.0, i0 + 1.0);
    float s21 = sampleCh(j0,       i0 + 1.0);
    float s22 = sampleCh(j0 + 1.0, i0 + 1.0);
    float s23 = sampleCh(j0 + 2.0, i0 + 1.0);
    float r2 = catmullRom(s20, s21, s22, s23, dx);

    float r3 = catmullRom(
      sampleCh(j0 - 1.0, i0 + 2.0),
      sampleCh(j0,       i0 + 2.0),
      sampleCh(j0 + 1.0, i0 + 2.0),
      sampleCh(j0 + 2.0, i0 + 2.0),
      dx
    );

    float val = catmullRom(r0, r1, r2, r3, dy);
    float lo = min(min(s11, s12), min(s21, s22));
    float hi = max(max(s11, s12), max(s21, s22));
    u = clamp(val, lo, hi);
  }

  vec4 col = SAMPLE_TEX(u_lut, vec2((u * 255.0 + 0.5) / 256.0, 0.5));
  float alpha = col.a * u_opacity;
  if (alpha <= 0.002) {
    discard;
  }
  OUT_COLOR = vec4(col.rgb * alpha, alpha);
}
`;
}

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('GlobalFieldShader compile failed:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export interface GlobalFieldShaderState {
  field: ShaderField | null;
  image: HTMLImageElement | null;
  imageKey: string;
  nextImage?: HTMLImageElement | null;
  nextImageKey?: string;
  timeMix?: number;
  opacity: number;
}

export class GlobalFieldShaderLayer implements CustomLayerInterface {
  readonly id: string;
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;

  private map: MapLibreMap | null = null;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private isWebGL2 = false;
  private failed = false;
  private readonly onFailed?: () => void;

  private field: ShaderField | null = null;
  private image: HTMLImageElement | null = null;
  private imageKey = '';
  private uploadedImageKey = '';
  private nextImage: HTMLImageElement | null = null;
  private nextImageKey = '';
  private uploadedNextImageKey = '';
  private timeMix = 0;
  private opacity = 0;
  private texWidth = 1440;
  private texHeight = 721;

  private vertexBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private mainIndexCount = 0;
  private totalIndexCount = 0;

  private gridTexture: WebGLTexture | null = null;
  private nextGridTexture: WebGLTexture | null = null;
  private lutTextures = new Map<ShaderField, WebGLTexture>();
  private programs = new Map<string, CompiledProgram>();

  private readonly handleContextRestored = () => {
    if (!this.gl) return;
    this.programs.clear();
    this.lutTextures.clear();
    this.gridTexture = null;
    this.nextGridTexture = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.uploadedImageKey = '';
    this.uploadedNextImageKey = '';
    this.initGpuResources(this.gl);
    this.map?.triggerRepaint();
  };

  constructor(options: { id: string; onFailed?: () => void }) {
    this.id = options.id;
    this.onFailed = options.onFailed;
  }

  isFailed(): boolean {
    return this.failed;
  }

  setState(next: GlobalFieldShaderState): void {
    this.field = next.field;
    this.image = next.image;
    this.imageKey = next.imageKey;
    this.nextImage = next.nextImage ?? null;
    this.nextImageKey = next.nextImageKey ?? '';
    this.timeMix = next.nextImage ? Math.max(0, Math.min(1, next.timeMix ?? 0)) : 0;
    this.opacity = next.opacity;
    this.map?.triggerRepaint();
  }

  onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;
    this.isWebGL2 =
      typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    this.initGpuResources(gl);
    map.on('webglcontextrestored', this.handleContextRestored);
  }

  private initGpuResources(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    try {
      const mesh = buildMesh();
      this.mainIndexCount = mesh.mainIndexCount;
      this.totalIndexCount = mesh.totalIndexCount;

      const vb = gl.createBuffer();
      const ib = gl.createBuffer();
      const gridTex = gl.createTexture();
      const nextGridTex = gl.createTexture();
      if (!vb || !ib || !gridTex || !nextGridTex) {
        this.markFailed();
        return;
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

      this.vertexBuffer = vb;
      this.indexBuffer = ib;
      this.gridTexture = gridTex;
      this.nextGridTexture = nextGridTex;

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);

      for (const field of ALL_SHADER_FIELDS) {
        const tex = gl.createTexture();
        if (!tex) {
          this.markFailed();
          return;
        }
        const lutBytes = buildLutBytes(field);
        const filter = SHADER_FIELD_SPEC[field].categorical ? gl.NEAREST : gl.LINEAR;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutBytes);
        this.lutTextures.set(field, tex);
      }

      gl.bindTexture(gl.TEXTURE_2D, null);
    } catch (error) {
      console.warn('GlobalFieldShader init failed:', error);
      this.markFailed();
    }
  }

  private getProgram(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    shaderData: CustomRenderMethodInput['shaderData']
  ): CompiledProgram | null {
    const key = shaderData.variantName;
    const cached = this.programs.get(key);
    if (cached) return cached;

    const vs = compileShader(gl, gl.VERTEX_SHADER, buildVertexSource(this.isWebGL2, shaderData));
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, buildFragmentSource(this.isWebGL2));
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      this.markFailed();
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      this.markFailed();
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('GlobalFieldShader link failed:', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      this.markFailed();
      return null;
    }

    const aPos = gl.getAttribLocation(program, 'a_pos');
    if (aPos < 0) {
      gl.deleteProgram(program);
      this.markFailed();
      return null;
    }

    const compiled: CompiledProgram = {
      program,
      aPos,
      uProjectionMatrix: gl.getUniformLocation(program, 'u_projection_matrix'),
      uTileMercatorCoords: gl.getUniformLocation(program, 'u_projection_tile_mercator_coords'),
      uClippingPlane: gl.getUniformLocation(program, 'u_projection_clipping_plane'),
      uProjectionTransition: gl.getUniformLocation(program, 'u_projection_transition'),
      uFallbackMatrix: gl.getUniformLocation(program, 'u_projection_fallback_matrix'),
      uGrid: gl.getUniformLocation(program, 'u_grid'),
      uGridNext: gl.getUniformLocation(program, 'u_grid_next'),
      uTimeMix: gl.getUniformLocation(program, 'u_time_mix'),
      uLut: gl.getUniformLocation(program, 'u_lut'),
      uTexSize: gl.getUniformLocation(program, 'u_tex_size'),
      uChannelMask: gl.getUniformLocation(program, 'u_channel_mask'),
      uOpacity: gl.getUniformLocation(program, 'u_opacity'),
      uGlobeClip: gl.getUniformLocation(program, 'u_globe_clip'),
      uCategorical: gl.getUniformLocation(program, 'u_categorical')
    };
    this.programs.set(key, compiled);
    return compiled;
  }

  private markFailed(): void {
    if (this.failed) return;
    this.failed = true;
    this.onFailed?.();
  }

  render(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    options: CustomRenderMethodInput
  ): void {
    if (this.failed || !this.field || !this.image || this.opacity <= 0.001) return;
    if (gl.isContextLost()) return;
    if (!this.vertexBuffer || !this.indexBuffer || !this.gridTexture) return;

    const lutTex = this.lutTextures.get(this.field);
    if (!lutTex) return;

    const prog = this.getProgram(gl, options.shaderData);
    if (!prog) return;

    if (this.uploadedImageKey !== this.imageKey) {
      const w = this.image.naturalWidth || this.image.width;
      const h = this.image.naturalHeight || this.image.height;
      if (!w || !h) return;
      this.texWidth = w;
      this.texHeight = h;

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.image);
      this.uploadedImageKey = this.imageKey;
    }

    const canBlendNext =
      !!this.nextImage
      && this.timeMix > 0.001
      && !SHADER_FIELD_SPEC[this.field].categorical
      && !!this.nextGridTexture;
    if (!canBlendNext) {
      this.uploadedNextImageKey = '';
    } else if (this.nextImage && this.nextGridTexture && this.uploadedNextImageKey !== this.nextImageKey) {
      const nw = this.nextImage.naturalWidth || this.nextImage.width;
      const nh = this.nextImage.naturalHeight || this.nextImage.height;
      if (nw > 0 && nh > 0) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.nextGridTexture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.nextImage);
        this.uploadedNextImageKey = this.nextImageKey;
      }
    }

    const proj = options.defaultProjectionData;
    const isGlobe = options.shaderData.variantName === 'globe';
    const spec = SHADER_FIELD_SPEC[this.field];

    gl.useProgram(prog.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);

    if (prog.uProjectionMatrix) gl.uniformMatrix4fv(prog.uProjectionMatrix, false, proj.mainMatrix);
    if (prog.uTileMercatorCoords) gl.uniform4fv(prog.uTileMercatorCoords, proj.tileMercatorCoords);
    if (prog.uClippingPlane) gl.uniform4fv(prog.uClippingPlane, proj.clippingPlane);
    if (prog.uProjectionTransition) gl.uniform1f(prog.uProjectionTransition, proj.projectionTransition);
    if (prog.uFallbackMatrix) gl.uniformMatrix4fv(prog.uFallbackMatrix, false, proj.fallbackMatrix);

    if (prog.uTexSize) gl.uniform2f(prog.uTexSize, this.texWidth, this.texHeight);
    if (prog.uChannelMask) gl.uniform3f(prog.uChannelMask, spec.channel[0], spec.channel[1], spec.channel[2]);
    if (prog.uOpacity) gl.uniform1f(prog.uOpacity, this.opacity);
    if (prog.uGlobeClip) gl.uniform1f(prog.uGlobeClip, isGlobe ? 1.0 : 0.0);
    if (prog.uCategorical) gl.uniform1f(prog.uCategorical, spec.categorical ? 1.0 : 0.0);
    const activeMix = canBlendNext && this.uploadedNextImageKey === this.nextImageKey ? this.timeMix : 0.0;
    if (prog.uTimeMix) gl.uniform1f(prog.uTimeMix, activeMix);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    if (prog.uGrid) gl.uniform1i(prog.uGrid, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    if (prog.uLut) gl.uniform1i(prog.uLut, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, activeMix > 0.001 && this.nextGridTexture ? this.nextGridTexture : this.gridTexture);
    if (prog.uGridNext) gl.uniform1i(prog.uGridNext, 2);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);

    gl.drawElements(
      gl.TRIANGLES,
      isGlobe ? this.totalIndexCount : this.mainIndexCount,
      gl.UNSIGNED_SHORT,
      0
    );

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  onRemove(_map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map?.off('webglcontextrestored', this.handleContextRestored);
    this.programs.forEach((p) => gl.deleteProgram(p.program));
    this.programs.clear();
    this.lutTextures.forEach((tex) => gl.deleteTexture(tex));
    this.lutTextures.clear();
    if (this.gridTexture) gl.deleteTexture(this.gridTexture);
    if (this.nextGridTexture) gl.deleteTexture(this.nextGridTexture);
    if (this.vertexBuffer) gl.deleteBuffer(this.vertexBuffer);
    if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer);
    this.gridTexture = null;
    this.nextGridTexture = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.map = null;
    this.gl = null;
  }
}
