import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';

/**
 * Smooth GPU bicubic weather-field layer for MapLibre GL 5 (flat Mercator + 3D Globe).
 *
 * Samples raw 0.25° ECMWF RGB numeric grids (grid_a_XXX.png / grid_b_XXX.png, 1440×721,
 * +90° to -90°, no alpha channel) with 16-tap Catmull-Rom bicubic interpolation and
 * periodic wrap across ±180°, then maps the smooth scalar through a 256×1 RGBA colour
 * ramp matching the site's official legends. Outputs premultiplied RGBA as required by
 * MapLibre's default gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA).
 *
 * Supports WebGL2 (#version 300 es) with automatic WebGL1 fallback, and notifies caller
 * via `onFailed` if GPU setup fails so the map seamlessly falls back to static PNGs.
 */

export type ShaderField =
  | 'temperature'
  | 'precipitation'
  | 'clouds'
  | 'wind'
  | 'humidity'
  | 'cape'
  | 'dust'
  | 'uv'
  | 'aerosol';

export type ShaderGridSlot = 'gridA' | 'gridB' | 'gridC';

export const SHADER_FIELD_SPEC: Record<
  ShaderField,
  { slot: ShaderGridSlot; channel: [number, number, number] }
> = {
  temperature: { slot: 'gridA', channel: [1, 0, 0] },
  humidity: { slot: 'gridA', channel: [0, 1, 0] },
  clouds: { slot: 'gridA', channel: [0, 0, 1] },
  precipitation: { slot: 'gridB', channel: [1, 0, 0] },
  wind: { slot: 'gridB', channel: [0, 1, 0] },
  cape: { slot: 'gridB', channel: [0, 0, 1] },
  dust: { slot: 'gridC', channel: [1, 0, 0] },
  uv: { slot: 'gridC', channel: [0, 1, 0] },
  aerosol: { slot: 'gridC', channel: [0, 0, 1] }
};

const ALL_SHADER_FIELDS: ShaderField[] = [
  'temperature',
  'precipitation',
  'clouds',
  'wind',
  'humidity',
  'cape',
  'dust',
  'uv',
  'aerosol'
];

// Encoding constants — must stay identical to scripts/ecmwf_clouds.py.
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

// Smooth colour ramps aligned to the official site legends (weatherTileService.ts / mapModelPlan.ts).
// Transparent low-threshold stops keep the RGB of the first visible colour so LINEAR LUT filtering
// never introduces dark fringes along rain, cloud, humidity or CAPE edges.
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
    { value: 0.05, rgba: hex('#DCF7C3', 0) },
    { value: 0.1, rgba: hex('#DCF7C3', 145) },
    { value: 0.3, rgba: hex('#DCF7C3', 235) },
    { value: 0.75, rgba: hex('#B9F77C', 255) },
    { value: 1.5, rgba: hex('#00E601', 255) },
    { value: 3.5, rgba: hex('#00BF01', 255) },
    { value: 7.5, rgba: hex('#008017', 255) },
    { value: 12.5, rgba: hex('#33B9FF', 255) },
    { value: 17.5, rgba: hex('#007DFF', 255) },
    { value: 22.5, rgba: hex('#FFC040', 255) },
    { value: 27.5, rgba: hex('#E69900', 255) },
    { value: 32.5, rgba: hex('#B37700', 255) },
    { value: 37.5, rgba: hex('#FF0000', 255) },
    { value: 45.0, rgba: hex('#CC0000', 255) },
    { value: 55.0, rgba: hex('#A60000', 255) },
    { value: 65.0, rgba: hex('#FE00FF', 255) },
    { value: 75.0, rgba: hex('#D800D9', 255) },
    { value: 85.0, rgba: hex('#BC00BF', 255) },
    { value: 95.0, rgba: hex('#A500A6', 255) },
    { value: 125.0, rgba: hex('#C7B3FF', 255) },
    { value: 175.0, rgba: hex('#AA8CFF', 255) },
    { value: 250.0, rgba: hex('#8E66FF', 255) },
    { value: 330.0, rgba: hex('#FFFFFF', 255) }
  ],
  wind: [
    { value: 0.0, rgba: hex('#B8E3FF', 60) },
    { value: 4.0, rgba: hex('#B8E3FF', 110) },
    { value: 7.5, rgba: hex('#7CC6F2', 220) },
    { value: 12.5, rgba: hex('#39A8D9', 255) },
    { value: 17.5, rgba: hex('#2BB673', 255) },
    { value: 22.5, rgba: hex('#F2D13A', 255) },
    { value: 27.5, rgba: hex('#F29A2E', 255) },
    { value: 35.0, rgba: hex('#E8552B', 255) },
    { value: 45.0, rgba: hex('#C7182F', 255) },
    { value: 60.0, rgba: hex('#8E1B6E', 255) }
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
    { value: 0.04, rgba: hex('#F6E2B3', 0) },
    { value: 0.08, rgba: hex('#F6E2B3', 105) },
    { value: 0.16, rgba: hex('#F3C876', 175) },
    { value: 0.32, rgba: hex('#E89B3C', 215) },
    { value: 0.60, rgba: hex('#D46622', 235) },
    { value: 1.05, rgba: hex('#B52F1E', 245) },
    { value: 1.85, rgba: hex('#821445', 252) },
    { value: 3.40, rgba: hex('#4A0838', 255) }
  ],
  uv: [
    { value: 0.0, rgba: hex('#4EB400', 0) },
    { value: 0.15, rgba: hex('#4EB400', 95) },
    { value: 1.0, rgba: hex('#4EB400', 230) },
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
    { value: 0.06, rgba: hex('#D8ECF8', 0) },
    { value: 0.12, rgba: hex('#B8DDF2', 105) },
    { value: 0.24, rgba: hex('#7EC4CF', 165) },
    { value: 0.45, rgba: hex('#E8C65B', 205) },
    { value: 0.80, rgba: hex('#E07A2F', 230) },
    { value: 1.35, rgba: hex('#B8293D', 245) },
    { value: 2.20, rgba: hex('#6E146B', 252) },
    { value: 3.60, rgba: hex('#330742', 255) }
  ]
};

function decodeEncodedValue(field: ShaderField, u: number): number {
  if (field === 'temperature') return TEMP_MIN + u * (TEMP_MAX - TEMP_MIN);
  if (field === 'humidity' || field === 'clouds') return u * 100.0;
  if (field === 'precipitation') return RAIN_SCALE * (Math.exp(u * RAIN_LOG_DENOM) - 1.0);
  if (field === 'wind') return WIND_MAX_KN * u * u;
  if (field === 'dust' || field === 'aerosol') return DUST_SCALE * (Math.exp(u * DUST_LOG_DENOM) - 1.0);
  if (field === 'uv') return UV_MAX * u;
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
  for (let i = 0; i < 256; i += 1) {
    const u = i / 255;
    const value = decodeEncodedValue(field, u);
    const [r, g, b, a] = sampleRamp(stops, value);
    const o = i * 4;
    bytes[o] = r;
    bytes[o + 1] = g;
    bytes[o + 2] = b;
    bytes[o + 3] = a;
  }
  return bytes;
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

/**
 * Builds a subdivided 128×64 Mercator mesh [0..1]×[0..1], plus 4 north and 4 south polar rings
 * (up to ±89.98°) stitched onto y=0 and y=1 for seamless 3D globe polar coverage.
 */
function buildMesh(): MeshGeometry {
  const nx = 128;
  const ny = 64;
  const cols = nx + 1;
  const northLats = [86.5, 88.2, 89.5, 89.98];
  const southLats = [-86.5, -88.2, -89.5, -89.98];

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

  // Rows 0..ny: main Mercator [0..1]×[0..1]
  for (let iy = 0; iy <= ny; iy += 1) {
    pushRow(iy / ny);
  }
  // Rows mainRows .. mainRows+3: north polar rings (ascending from +85.05° to +89.98°)
  const northStartRow = mainRows;
  for (const lat of northLats) {
    pushRow(latToMercatorY(lat));
  }
  // Rows mainRows+4 .. mainRows+7: south polar rings (descending from -85.05° to -89.98°)
  const southStartRow = mainRows + northLats.length;
  for (const lat of southLats) {
    pushRow(latToMercatorY(lat));
  }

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

  for (let iy = 0; iy < ny; iy += 1) {
    pushStrip(iy, iy + 1);
  }

  // North polar cap strips: connect row 0 → northStartRow → ... → northStartRow+3
  let prev = 0;
  for (let k = 0; k < northLats.length; k += 1) {
    const next = northStartRow + k;
    pushStrip(next, prev);
    prev = next;
  }

  // South polar cap strips: connect row ny → southStartRow → ... → southStartRow+3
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
  uLut: WebGLUniformLocation | null;
  uTexSize: WebGLUniformLocation | null;
  uChannelMask: WebGLUniformLocation | null;
  uOpacity: WebGLUniformLocation | null;
  uGlobeClip: WebGLUniformLocation | null;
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
uniform sampler2D u_lut;
uniform vec2 u_tex_size;
uniform vec3 u_channel_mask;
uniform float u_opacity;
uniform float u_globe_clip;
in vec2 v_merc;
in float v_clip_dist;
out vec4 fragColor;
#define SAMPLE_TEX(tex, uv) texture(tex, uv)
#define OUT_COLOR fragColor
`
    : `precision highp float;
uniform sampler2D u_grid;
uniform sampler2D u_lut;
uniform vec2 u_tex_size;
uniform vec3 u_channel_mask;
uniform float u_opacity;
uniform float u_globe_clip;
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
  return dot(SAMPLE_TEX(u_grid, uv).rgb, u_channel_mask);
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

void main() {
  if (u_globe_clip > 0.5 && v_clip_dist < -0.002) {
    discard;
  }

  float fx = v_merc.x * u_tex_size.x;
  float mercY = clamp(PI * (1.0 - 2.0 * v_merc.y), -9.0, 9.0);
  float latRad = 2.0 * atan(exp(mercY)) - 0.5 * PI;
  float fy = clamp(0.5 - latRad / PI, 0.0, 1.0) * (u_tex_size.y - 1.0);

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
  float u = clamp(val, lo, hi);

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
  private opacity = 0;
  private texWidth = 1440;
  private texHeight = 721;

  private vertexBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private mainIndexCount = 0;
  private totalIndexCount = 0;

  private gridTexture: WebGLTexture | null = null;
  private lutTextures = new Map<ShaderField, WebGLTexture>();
  private programs = new Map<string, CompiledProgram>();

  private readonly handleContextRestored = () => {
    if (!this.gl) return;
    this.programs.clear();
    this.lutTextures.clear();
    this.gridTexture = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.uploadedImageKey = '';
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
      if (!vb || !ib || !gridTex) {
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
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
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
      uLut: gl.getUniformLocation(program, 'u_lut'),
      uTexSize: gl.getUniformLocation(program, 'u_tex_size'),
      uChannelMask: gl.getUniformLocation(program, 'u_channel_mask'),
      uOpacity: gl.getUniformLocation(program, 'u_opacity'),
      uGlobeClip: gl.getUniformLocation(program, 'u_globe_clip')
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

    // Upload raw RGB grid texture lazily when the step/file changes.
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

    const proj = options.defaultProjectionData;
    const isGlobe = options.shaderData.variantName === 'globe';
    const channel = SHADER_FIELD_SPEC[this.field].channel;

    gl.useProgram(prog.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);

    if (prog.uProjectionMatrix) {
      gl.uniformMatrix4fv(prog.uProjectionMatrix, false, proj.mainMatrix);
    }
    if (prog.uTileMercatorCoords) {
      gl.uniform4fv(prog.uTileMercatorCoords, proj.tileMercatorCoords);
    }
    if (prog.uClippingPlane) {
      gl.uniform4fv(prog.uClippingPlane, proj.clippingPlane);
    }
    if (prog.uProjectionTransition) {
      gl.uniform1f(prog.uProjectionTransition, proj.projectionTransition);
    }
    if (prog.uFallbackMatrix) {
      gl.uniformMatrix4fv(prog.uFallbackMatrix, false, proj.fallbackMatrix);
    }

    if (prog.uTexSize) gl.uniform2f(prog.uTexSize, this.texWidth, this.texHeight);
    if (prog.uChannelMask) gl.uniform3f(prog.uChannelMask, channel[0], channel[1], channel[2]);
    if (prog.uOpacity) gl.uniform1f(prog.uOpacity, this.opacity);
    if (prog.uGlobeClip) {
      gl.uniform1f(prog.uGlobeClip, isGlobe && proj.projectionTransition > 0.25 ? 1.0 : 0.0);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    if (prog.uGrid) gl.uniform1i(prog.uGrid, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    if (prog.uLut) gl.uniform1i(prog.uLut, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);

    const drawCount =
      isGlobe && proj.projectionTransition > 0.98 ? this.totalIndexCount : this.mainIndexCount;
    gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_SHORT, 0);

    gl.disableVertexAttribArray(prog.aPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  onRemove(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    map.off('webglcontextrestored', this.handleContextRestored);
    this.programs.forEach((p) => gl.deleteProgram(p.program));
    this.programs.clear();
    this.lutTextures.forEach((tex) => gl.deleteTexture(tex));
    this.lutTextures.clear();
    if (this.gridTexture) gl.deleteTexture(this.gridTexture);
    if (this.vertexBuffer) gl.deleteBuffer(this.vertexBuffer);
    if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer);
    this.gridTexture = null;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.map = null;
    this.gl = null;
  }
}
