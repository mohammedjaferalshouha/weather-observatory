import type { Map as MapLibreMap } from 'maplibre-gl';

/**
 * High-performance animated wind/jet streamlines + zoom-adaptive wind arrows.
 *
 * Decodes compact global RGB wind textures (`wind_uv_XXX.png` at 0.5°, ±60 m/s;
 * `jet_uv_XXX.png` at 1.0°, ±120 m/s) once into Float32Arrays, then drives:
 *   1. Smooth 60 FPS animated streamline particles synchronized with both Flat Mercator
 *      and 3D Globe projections via a lightweight screen-space velocity lattice.
 *   2. Zoom-adaptive GeoJSON wind arrows (5° global → 2° regional → 1° Levant → 0.5° local).
 */

export interface DecodedWindGrid {
  width: number;
  height: number;
  maxMs: number;
  u: Float32Array;
  v: Float32Array;
}

const decodedCache = new WeakMap<HTMLImageElement, DecodedWindGrid>();

export function decodeWindUvImage(image: HTMLImageElement, maxMs: number): DecodedWindGrid | null {
  const existing = decodedCache.get(image);
  if (existing && existing.maxMs === maxMs) return existing;
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  if (!w || !h) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const total = w * h;
  const u = new Float32Array(total);
  const v = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    u[i] = ((px[o] / 255) * 2 - 1) * maxMs;
    v[i] = ((px[o + 1] / 255) * 2 - 1) * maxMs;
  }
  const grid: DecodedWindGrid = { width: w, height: h, maxMs, u, v };
  decodedCache.set(image, grid);
  return grid;
}

/** Bilinear sample of (u, v) in m/s at (lon, lat). */
export function sampleWindUv(grid: DecodedWindGrid, lon: number, lat: number): [number, number] {
  if (lat < -88 || lat > 88) return [0, 0];
  const { width: w, height: h, u, v } = grid;
  const wrappedLon = ((((lon + 180) % 360) + 360) % 360);
  const fx = (wrappedLon / 360) * w;
  const fy = ((90 - lat) / 180) * (h - 1);
  const j0 = Math.floor(fx) % w;
  const j1 = (j0 + 1) % w;
  const i0 = Math.max(0, Math.min(h - 2, Math.floor(fy)));
  const i1 = i0 + 1;
  const dx = fx - Math.floor(fx);
  const dy = fy - i0;

  const idx00 = i0 * w + j0;
  const idx01 = i0 * w + j1;
  const idx10 = i1 * w + j0;
  const idx11 = i1 * w + j1;

  const w00 = (1 - dx) * (1 - dy);
  const w01 = dx * (1 - dy);
  const w10 = (1 - dx) * dy;
  const w11 = dx * dy;

  return [
    u[idx00] * w00 + u[idx01] * w01 + u[idx10] * w10 + u[idx11] * w11,
    v[idx00] * w00 + v[idx01] * w01 + v[idx10] * w10 + v[idx11] * w11
  ];
}

export interface WindArrowCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    geometry: { type: 'Point'; coordinates: [number, number] };
    properties: { kn: number; to: number };
  }>;
}

/**
 * Generates zoom-adaptive wind arrows inside the current map viewport so Jordan & East Med
 * always show crisp arrows at regional/local zoom while global view stays uncluttered.
 */
export function buildAdaptiveWindArrows(
  grid: DecodedWindGrid,
  bounds: { west: number; east: number; south: number; north: number },
  zoom: number,
  minKn = 0
): WindArrowCollection {
  const stepDeg = zoom >= 7.5 ? 0.5 : zoom >= 5.5 ? 1.0 : zoom >= 3.5 ? 2.0 : 5.0;
  const latMin = Math.max(-83, Math.floor(bounds.south / stepDeg) * stepDeg);
  const latMax = Math.min(83, Math.ceil(bounds.north / stepDeg) * stepDeg);
  const spanLon = bounds.east - bounds.west;

  const features: WindArrowCollection['features'] = [];
  for (let lat = latMin; lat <= latMax + 1e-6; lat += stepDeg) {
    const absLat = Math.abs(lat);
    const lonStep = absLat > 60
      ? stepDeg / Math.max(0.25, Math.cos((absLat * Math.PI) / 180))
      : stepDeg;
    const lonMin = spanLon >= 350 ? -180 : Math.floor(bounds.west / lonStep) * lonStep;
    const lonMax = spanLon >= 350 ? 180 - lonStep : Math.ceil(bounds.east / lonStep) * lonStep;
    for (let lon = lonMin; lon <= lonMax + 1e-6; lon += lonStep) {
      const wrappedLon = ((((lon + 180) % 360) + 360) % 360) - 180;
      const [uu, vv] = sampleWindUv(grid, wrappedLon, lat);
      const speedMs = Math.hypot(uu, vv);
      if (!Number.isFinite(speedMs) || speedMs < 0.3) continue;
      const kn = Math.round(speedMs * 1.943844);
      if (kn < minKn) continue;
      const to = (Math.round((Math.atan2(uu, vv) * 180) / Math.PI) + 360) % 360;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [Number(wrappedLon.toFixed(2)), Number(lat.toFixed(2))] },
        properties: { kn, to }
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

interface Particle {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

/**
 * Animated canvas streamline overlay synchronized to MapLibre GL (Flat & 3D Globe).
 * Uses a precomputed 28×18 viewport velocity lattice so each animation frame takes < 1 ms.
 */
export class WindParticlesOverlay {
  private readonly map: MapLibreMap;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private grid: DecodedWindGrid | null = null;
  private enabled = false;
  private paused = false;
  private moving = false;
  private isJet = false;
  private compact = false;
  private rafId: number | null = null;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly latticeCols = 28;
  private readonly latticeRows = 18;
  private vxLattice = new Float32Array(28 * 18);
  private vyLattice = new Float32Array(28 * 18);
  private speedLattice = new Float32Array(28 * 18);
  private validLattice = new Uint8Array(28 * 18);
  private particles: Particle[] = [];

  private readonly onMoveStart = () => {
    this.moving = true;
    this.clearCanvas();
  };

  private readonly onMoveEnd = () => {
    this.moving = false;
    if (this.enabled && this.grid) {
      this.rebuildLattice();
      this.seedParticles();
    }
  };

  private readonly onResize = () => {
    this.syncSize();
    if (this.enabled && this.grid) {
      this.rebuildLattice();
      this.seedParticles();
    }
  };

  private readonly onVisibility = () => {
    this.paused = document.visibilityState === 'hidden';
    if (!this.paused && this.enabled && this.grid && this.rafId === null) {
      this.startLoop();
    }
  };

  constructor(map: MapLibreMap, compact: boolean) {
    this.map = map;
    this.compact = compact;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'wind-particles-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx = this.canvas.getContext('2d');
    const container = map.getContainer();
    container.appendChild(this.canvas);
    this.syncSize();

    map.on('movestart', this.onMoveStart);
    map.on('zoomstart', this.onMoveStart);
    map.on('moveend', this.onMoveEnd);
    map.on('zoomend', this.onMoveEnd);
    map.on('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private syncSize(): void {
    const container = this.map.getContainer();
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    this.dpr = Math.min(window.devicePixelRatio || 1, this.compact ? 1.5 : 2);
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.canvas.width = Math.round(w * this.dpr);
      this.canvas.height = Math.round(h * this.dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
  }

  setState(options: { enabled: boolean; grid: DecodedWindGrid | null; isJet?: boolean; compact?: boolean }): void {
    const wasEnabled = this.enabled;
    this.enabled = options.enabled && !!options.grid;
    this.grid = options.grid;
    this.isJet = !!options.isJet;
    if (options.compact !== undefined) this.compact = options.compact;
    this.canvas.style.display = this.enabled ? 'block' : 'none';

    if (!this.enabled) {
      this.stopLoop();
      this.clearCanvas();
      return;
    }
    this.syncSize();
    this.rebuildLattice();
    if (!wasEnabled || !this.particles.length) {
      this.seedParticles();
    }
    this.startLoop();
  }

  private clearCanvas(): void {
    if (!this.ctx) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private seedParticles(): void {
    const count = this.compact ? 620 : 1550;
    this.particles = Array.from({ length: count }, () => ({
      x: Math.random() * this.width,
      y: Math.random() * this.height,
      age: Math.floor(Math.random() * 80),
      maxAge: 55 + Math.floor(Math.random() * 65)
    }));
  }

  /** Precomputes screen-space velocity vectors on a coarse lattice (handles Flat + 3D Globe accurately). */
  private rebuildLattice(): void {
    if (!this.grid || !this.width || !this.height) return;
    const cols = this.latticeCols;
    const rows = this.latticeRows;
    const zoom = this.map.getZoom();
    // Speed scale in px/frame tuned so 20 kn wind moves crisply without streaking across continents.
    const baseScale = this.isJet ? 0.048 : 0.115;
    const zoomFactor = Math.min(1.65, Math.max(0.65, 0.72 + zoom * 0.11));

    for (let r = 0; r < rows; r += 1) {
      const py = (r / (rows - 1)) * this.height;
      for (let c = 0; c < cols; c += 1) {
        const px = (c / (cols - 1)) * this.width;
        const idx = r * cols + c;
        try {
          const ll = this.map.unproject([px, py]);
          if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lng) || Math.abs(ll.lat) > 84.5) {
            this.validLattice[idx] = 0;
            continue;
          }
          // Verify point is on the visible front side of the 3D globe.
          const reProj = this.map.project(ll);
          if (Math.hypot(reProj.x - px, reProj.y - py) > 12) {
            this.validLattice[idx] = 0;
            continue;
          }
          const [uMs, vMs] = sampleWindUv(this.grid, ll.lng, ll.lat);
          const speedMs = Math.hypot(uMs, vMs);
          if (!Number.isFinite(speedMs) || speedMs < 0.25) {
            this.vxLattice[idx] = 0;
            this.vyLattice[idx] = 0;
            this.speedLattice[idx] = 0;
            this.validLattice[idx] = 1;
            continue;
          }
          // Project a small geographic displacement to get exact local screen-space direction (even rotated/globe!).
          const dDeg = 0.25;
          const cosLat = Math.max(0.2, Math.cos((ll.lat * Math.PI) / 180));
          const pNext = this.map.project([
            ll.lng + (uMs / speedMs) * (dDeg / cosLat),
            Math.max(-84, Math.min(84, ll.lat + (vMs / speedMs) * dDeg))
          ]);
          const dx = pNext.x - reProj.x;
          const dy = pNext.y - reProj.y;
          const dLen = Math.hypot(dx, dy);
          if (!Number.isFinite(dLen) || dLen < 1e-4 || dLen > 140) {
            this.validLattice[idx] = 0;
            continue;
          }
          const stepPx = Math.min(4.8, speedMs * baseScale * zoomFactor);
          this.vxLattice[idx] = (dx / dLen) * stepPx;
          this.vyLattice[idx] = (dy / dLen) * stepPx;
          this.speedLattice[idx] = speedMs * 1.943844; // knots
          this.validLattice[idx] = 1;
        } catch {
          this.validLattice[idx] = 0;
        }
      }
    }
  }

  private sampleScreenVelocity(x: number, y: number): [number, number, number] | null {
    const cols = this.latticeCols;
    const rows = this.latticeRows;
    const fx = (x / this.width) * (cols - 1);
    const fy = (y / this.height) * (rows - 1);
    const c0 = Math.max(0, Math.min(cols - 2, Math.floor(fx)));
    const r0 = Math.max(0, Math.min(rows - 2, Math.floor(fy)));
    const i00 = r0 * cols + c0;
    const i01 = i00 + 1;
    const i10 = i00 + cols;
    const i11 = i10 + 1;
    if (!this.validLattice[i00] || !this.validLattice[i01] || !this.validLattice[i10] || !this.validLattice[i11]) {
      return null;
    }
    const dx = fx - c0;
    const dy = fy - r0;
    const w00 = (1 - dx) * (1 - dy);
    const w01 = dx * (1 - dy);
    const w10 = (1 - dx) * dy;
    const w11 = dx * dy;
    return [
      this.vxLattice[i00] * w00 + this.vxLattice[i01] * w01 + this.vxLattice[i10] * w10 + this.vxLattice[i11] * w11,
      this.vyLattice[i00] * w00 + this.vyLattice[i01] * w01 + this.vyLattice[i10] * w10 + this.vyLattice[i11] * w11,
      this.speedLattice[i00] * w00 + this.speedLattice[i01] * w01 + this.speedLattice[i10] * w10 + this.speedLattice[i11] * w11
    ];
  }

  private readonly tick = () => {
    this.rafId = null;
    if (!this.enabled || !this.grid || this.paused) return;
    if (!this.moving && this.ctx && this.width > 0 && this.height > 0) {
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      // Soft trail fade without darkening the underlying map.
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineCap = 'round';
      ctx.lineWidth = this.isJet ? 1.85 : 1.45;

      const minKn = this.isJet ? 40 : 2;
      const brightKn = this.isJet ? 110 : 22;

      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        p.age += 1;
        if (p.age > p.maxAge || p.x < 0 || p.x > this.width || p.y < 0 || p.y > this.height) {
          p.x = Math.random() * this.width;
          p.y = Math.random() * this.height;
          p.age = 0;
          continue;
        }
        const vel = this.sampleScreenVelocity(p.x, p.y);
        if (!vel || vel[2] < minKn) {
          p.age = p.maxAge;
          continue;
        }
        const nx = p.x + vel[0];
        const ny = p.y + vel[1];
        const alpha = Math.min(0.92, 0.34 + (vel[2] / brightKn) * 0.56);
        ctx.strokeStyle = this.isJet
          ? `rgba(255, 250, 220, ${alpha.toFixed(2)})`
          : `rgba(248, 252, 255, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        ctx.stroke();
        p.x = nx;
        p.y = ny;
      }
    }
    this.rafId = window.requestAnimationFrame(this.tick);
  };

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  destroy(): void {
    this.stopLoop();
    this.map.off('movestart', this.onMoveStart);
    this.map.off('zoomstart', this.onMoveStart);
    this.map.off('moveend', this.onMoveEnd);
    this.map.off('zoomend', this.onMoveEnd);
    this.map.off('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.remove();
  }
}
