#!/usr/bin/env python3
"""
Whole-world ECMWF open-data forecast layers for the map (IFS 0.25°, 3-hourly, CC-BY 4.0).

Downloads only the required surface messages of every 3-hour step from
https://data.ecmwf.int/forecasts (free, no account or key) using .index files and
HTTP Range requests, and publishes static web-ready layers to the `cloud-data` branch:
  - tcc_XXX.png      : total cloud cover (%)
  - t2m_XXX.png      : 2 m temperature (°C)
  - rain_XXX.png     : 6-hour precipitation total (mm)
  - wind_XXX.png     : 10 m wind speed (knots)
  - wind_vec_XXX.json: global 10 m wind arrows [lon, lat, kn, to]
  - rh_XXX.png       : 2 m relative humidity (%)
  - cape_XXX.png     : most-unstable CAPE (J/kg, thunderstorm potential)
  - msl_XXX.json     : global 4 hPa isobars + L/H pressure centres
  - msl_tracks.json  : global L/H centre tracks across the forecast
  - grid_a_XXX.png   : raw RGB 1440×721 grid (R: 2m temp, G: 2m RH, B: total cloud cover)
  - grid_b_XXX.png   : raw RGB 1440×721 grid (R: 6h rain log, G: 10m wind sqrt, B: CAPE sqrt)
  - manifest.json    : backwards-compatible index (keeps `file` = tcc_XXX.png)

usage: ecmwf_clouds.py OUT_DIR [--previous-manifest PATH]
exit 0 = new data written; exit 3 = nothing new (newest run & schema already published).
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import math
import os
import sys
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

BASE = "https://data.ecmwf.int/forecasts"
STEPS = list(range(0, 97, 3))  # 0..96 h every 3 h
SIZE = 1440  # 0.25° per pixel along the equator
MAX_LAT = 85.05112878
FIELDS_VERSION = 3

# Raw numeric RGB grid encoding ranges (native 0.25° 1440×721 grid, +90° to -90°).
TEMP_MIN = -65.0
TEMP_MAX = 55.0
RAIN_SCALE = 0.25
RAIN_MAX = 350.0
RAIN_LOG_DENOM = math.log1p(RAIN_MAX / RAIN_SCALE)
WIND_MAX_KN = 80.0
CAPE_MAX = 5000.0

# ---------------------------------------------------------------- palettes
# Every palette matches the site's legend bands in weatherTileService.ts / mapModelPlan.ts / regionalGrid.ts.

CLOUD_STOPS = [
    (10, (120, 135, 160, 0)),
    (30, (120, 135, 160, 95)),
    (60, (95, 108, 135, 160)),
    (90, (70, 80, 105, 210)),
]
CLOUD_LEVELS = 24

CAPE_STOPS = [
    (250, (255, 245, 120, 90)),
    (500, (255, 200, 40, 150)),
    (1000, (255, 120, 0, 185)),
    (2000, (220, 20, 60, 210)),
    (3000, (150, 0, 160, 225)),
]
CAPE_LEVELS = 32

TEMP_THRESHOLDS = [
    -60, -55, -50, -45, -40, -35, -30, -25, -20, -15, -10, -5,
    0, 5, 10, 15, 20, 25, 30, 35, 40,
]
TEMP_HEX = [
    "#FFF7F3", "#FDE0DD", "#FCC5C0", "#FA9FB5", "#F768A1", "#DD3497",
    "#AE017E", "#7A0177", "#680099", "#0570B0", "#74A9CF", "#BDC9E1",
    "#EDF8FB", "#C7E9B4", "#FFFFB2", "#FED976", "#FEB24C", "#FD8D3C",
    "#FC4E2A", "#E31A1C", "#B10026", "#4D0000",
]

RAIN_THRESHOLDS = [
    0.1, 0.5, 1, 2, 5, 10, 15, 20, 25, 30, 35, 40,
    50, 60, 70, 80, 90, 100, 150, 200, 300,
]
RAIN_HEX = [
    None, "#DCF7C3", "#B9F77C", "#00E601", "#00BF01", "#008017",
    "#33B9FF", "#007DFF", "#FFC040", "#E69900", "#B37700", "#FF0000",
    "#CC0000", "#A60000", "#FE00FF", "#D800D9", "#BC00BF", "#A500A6",
    "#C7B3FF", "#AA8CFF", "#8E66FF", "#FFFFFF",
]

RH_THRESHOLDS = [15, 30, 45, 60, 70, 80, 90, 95, 100]
RH_HEX = [
    None, "#FFFF4D", "#FFFF99", "#FFFFCC", "#FFFFE6",
    "#CBFFCC", "#66DC81", "#00BF00", "#009900", "#007801",
]

WIND_THRESHOLDS = [5, 10, 15, 20, 25, 30, 40, 50]
WIND_HEX = [
    "#B8E3FF", "#7CC6F2", "#39A8D9", "#2BB673", "#F2D13A",
    "#F29A2E", "#E8552B", "#C7182F", "#8E1B6E",
]


def hex_rgba(code: str | None, alpha: int = 255) -> tuple[int, int, int, int]:
    if not code:
        return (0, 0, 0, 0)
    h = code.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def palette_from_rgba(colours: list[tuple[int, int, int, int]]) -> tuple[list[int], list[int]]:
    rgb: list[int] = []
    alpha: list[int] = []
    for r, g, b, a in colours:
        rgb.extend((r, g, b))
        alpha.append(a)
    return rgb, alpha


def cloud_palette() -> tuple[list[int], list[int]]:
    colours: list[tuple[int, int, int, int]] = []
    for level in range(CLOUD_LEVELS):
        cover = 100.0 * level / (CLOUD_LEVELS - 1)
        if cover <= CLOUD_STOPS[0][0]:
            colour = CLOUD_STOPS[0][1]
        elif cover >= CLOUD_STOPS[-1][0]:
            colour = CLOUD_STOPS[-1][1]
        else:
            colour = CLOUD_STOPS[-1][1]
            for (v0, c0), (v1, c1) in zip(CLOUD_STOPS, CLOUD_STOPS[1:]):
                if v0 <= cover <= v1:
                    f = (cover - v0) / (v1 - v0)
                    colour = tuple(round(a + (b - a) * f) for a, b in zip(c0, c1))  # type: ignore[assignment]
                    break
        colours.append(colour)
    return palette_from_rgba(colours)


def cape_palette() -> tuple[list[int], list[int]]:
    # Index 0 = < 250 J/kg (fully transparent); 1..CAPE_LEVELS-1 cover 250..3250 J/kg.
    colours: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)]
    for level in range(1, CAPE_LEVELS):
        v = 250.0 + (3000.0 - 250.0) * (level - 1) / (CAPE_LEVELS - 2)
        if v <= CAPE_STOPS[0][0]:
            colour = CAPE_STOPS[0][1]
        elif v >= CAPE_STOPS[-1][0]:
            colour = CAPE_STOPS[-1][1]
        else:
            colour = CAPE_STOPS[-1][1]
            for (v0, c0), (v1, c1) in zip(CAPE_STOPS, CAPE_STOPS[1:]):
                if v0 <= v <= v1:
                    f = (v - v0) / (v1 - v0)
                    colour = tuple(round(a + (b - a) * f) for a, b in zip(c0, c1))  # type: ignore[assignment]
                    break
        colours.append(colour)
    return palette_from_rgba(colours)


# ---------------------------------------------------------------- HTTP & GRIB

def fetch(url: str, headers: dict | None = None, timeout: int = 60) -> bytes:
    request = urllib.request.Request(
        url, headers={"User-Agent": "weather-observatory-clouds/2.0", **(headers or {})}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def index_url(run: dt.datetime, step: int, stream: str) -> str:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    return f"{BASE}/{day}/{hh}z/ifs/0p25/{stream}/{day}{hh}0000-{step}h-{stream}-fc.index"


def step_index(run: dt.datetime, step: int, stream: str) -> tuple[str, dict[str, tuple[int, int]]] | None:
    url = index_url(run, step, stream)
    try:
        text = fetch(url).decode()
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
        return None
    ranges: dict[str, tuple[int, int]] = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        if entry.get("levtype") != "sfc":
            continue
        param = entry.get("param")
        if param in ("tcc", "2t", "2d", "tp", "10u", "10v", "msl", "mucape"):
            ranges[param] = (int(entry["_offset"]), int(entry["_length"]))
    if "tcc" not in ranges:
        return None
    return url.replace(".index", ".grib2"), ranges


def newest_complete_run(now: dt.datetime) -> tuple[dt.datetime, str, list[int]]:
    """Newest run (00/06/12/18 UTC) whose surface fields exist for every step we need."""
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        for stream in ("oper", "scda"):
            last_step = 90 if stream == "scda" else 96
            steps = [s for s in STEPS if s <= last_step]
            # The last step is published last: if it is there, the run is complete.
            if step_index(run, steps[-1], stream) and step_index(run, steps[0], stream):
                return run, stream, steps
    raise SystemExit("no complete ECMWF run found in the last 48 h")


def decode(grib: bytes) -> np.ndarray:
    import eccodes  # imported here so --help works without it

    handle = eccodes.codes_new_from_message(grib)
    try:
        ni = eccodes.codes_get(handle, "Ni")
        nj = eccodes.codes_get(handle, "Nj")
        lon0 = eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees")
        lat0 = eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees")
        values = eccodes.codes_get_values(handle).reshape(nj, ni).astype(np.float32)
        try:
            if eccodes.codes_get(handle, "bitmapPresent"):
                missing = float(eccodes.codes_get(handle, "missingValue"))
                values = np.where(values == missing, np.nan, values)
        except Exception:
            pass
    finally:
        eccodes.codes_release(handle)
    if lat0 < 0:  # make rows north → south
        values = values[::-1]
    # Roll so that column 0 is longitude −180.
    lon0 = ((lon0 + 180) % 360) - 180
    shift = int(round((lon0 + 180) / (360 / ni)))
    values = np.roll(values, shift, axis=1)
    return values


def fetch_param(grib_url: str, byte_range: tuple[int, int]) -> np.ndarray:
    offset, length = byte_range
    grib = fetch(grib_url, {"Range": f"bytes={offset}-{offset + length - 1}"}, timeout=120)
    return decode(grib)


# ---------------------------------------------------------------- Web-Mercator PNG rendering

class MercatorSampler:
    """Precomputes bilinear resampling indices once for a (nj, ni) regular lat/lon grid."""

    def __init__(self, shape: tuple[int, int]) -> None:
        nj, ni = shape
        rows = np.arange(SIZE, dtype=np.float32) + 0.5
        y = np.pi * (1.0 - 2.0 * rows / SIZE)
        lat = np.degrees(np.arctan(np.sinh(y)))
        fi = (90.0 - lat) / (180.0 / (nj - 1))
        cols = (np.arange(SIZE, dtype=np.float32) + 0.5) / SIZE * 360.0 - 180.0
        fj = (cols + 180.0) / (360.0 / ni)
        self.i0 = np.clip(np.floor(fi).astype(np.int32), 0, nj - 2)
        self.di = (fi - self.i0)[:, None]
        self.j0 = np.floor(fj).astype(np.int32) % ni
        self.j1 = (self.j0 + 1) % ni
        self.dj = (fj - np.floor(fj))[None, :]

    def sample(self, values: np.ndarray) -> np.ndarray:
        top = values[self.i0][:, self.j0] * (1.0 - self.dj) + values[self.i0][:, self.j1] * self.dj
        bottom = values[self.i0 + 1][:, self.j0] * (1.0 - self.dj) + values[self.i0 + 1][:, self.j1] * self.dj
        return top * (1.0 - self.di) + bottom * self.di


def save_indexed_png(indices: np.ndarray, path: str, rgb: list[int], alpha: list[int]) -> None:
    clipped = np.clip(indices, 0, len(alpha) - 1).astype(np.uint8)
    image = Image.fromarray(clipped, mode="P")
    image.putpalette(rgb + [0] * (768 - len(rgb)))
    tbytes = bytes(alpha)
    image.info["transparency"] = tbytes
    image.save(path, optimize=True, transparency=tbytes)


def save_discrete_png(
    sampled: np.ndarray,
    thresholds: list[float],
    path: str,
    rgb: list[int],
    alpha: list[int],
) -> None:
    clean = np.nan_to_num(sampled, nan=thresholds[0] - 1.0)
    idx = np.digitize(clean, thresholds, right=False)
    save_indexed_png(idx, path, rgb, alpha)


def encode_u8(u: np.ndarray) -> np.ndarray:
    return np.rint(np.clip(np.nan_to_num(u, nan=0.0), 0.0, 1.0) * 255.0).astype(np.uint8)


def save_rgb_png(r: np.ndarray, g: np.ndarray, b: np.ndarray, path: str) -> None:
    rgb = np.stack((r, g, b), axis=-1)
    Image.fromarray(rgb, mode="RGB").save(path, optimize=True, compress_level=9)


# ---------------------------------------------------------------- global wind vectors

def build_wind_vectors(u: np.ndarray, v: np.ndarray) -> list[list[int]]:
    """Coarse 5° global wind arrows [lon, lat, kn, to] (lat -75..+75, lon -180..+175)."""
    nj, ni = u.shape
    dlat = 180.0 / (nj - 1)
    dlon = 360.0 / ni
    vectors: list[list[int]] = []
    for lat in range(-75, 76, 5):
        i = int(round((90.0 - lat) / dlat))
        i = max(0, min(nj - 1, i))
        for lon in range(-180, 180, 5):
            j = int(round((lon + 180.0) / dlon)) % ni
            uu = float(u[i, j])
            vv = float(v[i, j])
            if not (math.isfinite(uu) and math.isfinite(vv)):
                continue
            kn = int(round(math.hypot(uu, vv) * 1.943844))
            # Arrow points toward where the wind blows (0 = North, 90 = East).
            to = int(round(math.degrees(math.atan2(uu, vv)) % 360.0)) % 360
            vectors.append([lon, lat, kn, to])
    return vectors


# ---------------------------------------------------------------- global pressure analysis

def smooth_periodic(field: np.ndarray, passes: int = 2) -> np.ndarray:
    """Light 3×3 box filter with periodic wrap along longitude for clean synoptic isobars."""
    arr = field.astype(np.float64, copy=True)
    for _ in range(passes):
        p = np.pad(arr, ((1, 1), (0, 0)), mode="edge")
        left = np.roll(p, 1, axis=1)
        right = np.roll(p, -1, axis=1)
        arr = (
            left[:-2] + p[:-2] + right[:-2]
            + left[1:-1] + 2.0 * p[1:-1] + right[1:-1]
            + left[2:] + p[2:] + right[2:]
        ) / 10.0
    return arr


def downsample_global_1p5(values: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Subsample north→south 0.25° grid to 1.5° global grid, lat -78..+78 (south→north), lon -180..+180."""
    nj, ni = values.shape
    dlat = 180.0 / (nj - 1)
    dlon = 360.0 / ni
    lats = np.arange(-78.0, 78.1, 1.5)
    lons = np.arange(-180.0, 180.1, 1.5)  # includes +180 wrap column
    ri = np.clip(np.rint((90.0 - lats) / dlat).astype(np.int32), 0, nj - 1)
    cj = np.rint((lons + 180.0) / dlon).astype(np.int32) % ni
    sub = values[np.ix_(ri, cj)]
    return sub, lats, lons


def contour_level_global(
    field: np.ndarray,
    level: float,
    lats: np.ndarray,
    lons: np.ndarray,
) -> list[list[list[float]]]:
    """Marching squares for one hPa level → joined polylines in [lon, lat]."""
    rows, cols = field.shape
    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []

    def lerp(p0: tuple[float, float], p1: tuple[float, float], v0: float, v1: float) -> tuple[float, float]:
        denom = v1 - v0
        f = 0.5 if abs(denom) < 1e-9 else (level - v0) / denom
        return (p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f)

    # Vectorised cell mask: only visit cells crossed by `level`.
    a = field[:-1, :-1]
    b = field[:-1, 1:]
    c = field[1:, 1:]
    d = field[1:, :-1]
    cmin = np.minimum(np.minimum(a, b), np.minimum(c, d))
    cmax = np.maximum(np.maximum(a, b), np.maximum(c, d))
    ci, cj = np.nonzero((cmin < level) & (cmax >= level))

    for i_np, j_np in zip(ci, cj):
        i = int(i_np)
        j = int(j_np)
        v0, v1, v2, v3 = float(a[i, j]), float(b[i, j]), float(c[i, j]), float(d[i, j])
        p0 = (float(lons[j]), float(lats[i]))
        p1 = (float(lons[j + 1]), float(lats[i]))
        p2 = (float(lons[j + 1]), float(lats[i + 1]))
        p3 = (float(lons[j]), float(lats[i + 1]))
        vals = (v0, v1, v2, v3)
        pts = (p0, p1, p2, p3)
        edges: list[tuple[float, float]] = []
        for k in range(4):
            nk = (k + 1) % 4
            if (vals[k] < level) != (vals[nk] < level):
                edges.append(lerp(pts[k], pts[nk], vals[k], vals[nk]))
        if len(edges) == 2:
            segments.append((edges[0], edges[1]))
        elif len(edges) == 4:
            centre = 0.25 * (v0 + v1 + v2 + v3)
            if (centre < level) == (v0 < level):
                segments.append((edges[0], edges[3]))
                segments.append((edges[1], edges[2]))
            else:
                segments.append((edges[0], edges[1]))
                segments.append((edges[2], edges[3]))

    def key(pt: tuple[float, float]) -> str:
        return f"{pt[0]:.4f},{pt[1]:.4f}"

    by_end: dict[str, list[int]] = {}
    for idx, (s0, s1) in enumerate(segments):
        by_end.setdefault(key(s0), []).append(idx)
        by_end.setdefault(key(s1), []).append(idx)

    used: set[int] = set()
    lines: list[list[list[float]]] = []
    for start_idx, (s0, s1) in enumerate(segments):
        if start_idx in used:
            continue
        used.add(start_idx)
        line = [s0, s1]
        for at_end in (True, False):
            while True:
                tip = line[-1] if at_end else line[0]
                nxt = None
                for cand in by_end.get(key(tip), ()):
                    if cand not in used:
                        nxt = cand
                        break
                if nxt is None:
                    break
                used.add(nxt)
                p_a, p_b = segments[nxt]
                other = p_b if key(p_a) == key(tip) else p_a
                if at_end:
                    line.append(other)
                else:
                    line.insert(0, other)
        if len(line) >= 5:
            # Keep every point rounded to 0.01° (~1 km) to keep JSON light and clean.
            coords = [[round(pt[0], 2), round(pt[1], 2)] for pt in line]
            lines.append(coords)
    return lines


def refine_extremum(a: float, b: float, c: float) -> float:
    denom = a - 2.0 * b + c
    if not math.isfinite(denom) or abs(denom) < 1e-6:
        return 0.0
    return max(-0.5, min(0.5, 0.5 * (a - c) / denom))


def find_global_centres(
    msl_sub: np.ndarray,
    u_sub: np.ndarray,
    v_sub: np.ndarray,
    lats: np.ndarray,
    lons: np.ndarray,
) -> list[dict]:
    """Global synoptic L/H centres validated by hemispheric wind circulation."""
    # Drop duplicate +180 column for periodic extremum search.
    p = msl_sub[:, :-1]
    u = u_sub[:, :-1]
    v = v_sub[:, :-1]
    rows, cols = p.shape
    step = float(lats[1] - lats[0])
    radius = 3  # 4.5° synoptic radius prevents cluttered micro-centres globally
    centres: list[dict] = []

    for i in range(radius, rows - radius):
        lat_val = float(lats[i])
        if abs(lat_val) < 10.0 or abs(lat_val) > 72.0:
            continue
        hemisphere = 1.0 if lat_val > 0 else -1.0  # NH: cyclonic = anticlockwise (+); SH: clockwise (-)
        for j in range(cols):
            val = float(p[i, j])
            if not math.isfinite(val):
                continue
            is_min = True
            is_max = True
            total = 0.0
            cnt = 0
            for di in range(-radius, radius + 1):
                for dj in range(-radius, radius + 1):
                    if di == 0 and dj == 0:
                        continue
                    nb = float(p[i + di, (j + dj) % cols])
                    if nb <= val:
                        is_min = False
                    if nb >= val:
                        is_max = False
                    total += nb
                    cnt += 1
                    if not is_min and not is_max:
                        break
                if not is_min and not is_max:
                    break
            if not (is_min or is_max) or cnt == 0:
                continue
            contrast = abs(total / cnt - val)
            if contrast < 2.2:
                continue
            # Circulation check on ring at distance 2 cells (3°).
            circ_sum = 0.0
            circ_cnt = 0
            for di in range(-2, 3):
                for dj in range(-2, 3):
                    if max(abs(di), abs(dj)) != 2:
                        continue
                    jj = (j + dj) % cols
                    uu = float(u[i + di, jj])
                    vv = float(v[i + di, jj])
                    if not (math.isfinite(uu) and math.isfinite(vv)):
                        continue
                    r = math.hypot(di, dj)
                    # Tangential unit vector anticlockwise: (-di/r, +dj/r) since i increases northwards.
                    circ_sum += uu * (-di / r) + vv * (dj / r)
                    circ_cnt += 1
            kind = "low" if is_min else "high"
            if circ_cnt >= 8:
                mean_circ = (circ_sum / circ_cnt) * hemisphere
                if kind == "low" and mean_circ <= 0:
                    continue
                if kind == "high" and mean_circ >= 0:
                    continue
            fi = refine_extremum(float(p[i - 1, j]), val, float(p[i + 1, j]))
            fj = refine_extremum(float(p[i, (j - 1) % cols]), val, float(p[i, (j + 1) % cols]))
            lon_refined = float(lons[j]) + fj * step
            if lon_refined > 180.0:
                lon_refined -= 360.0
            elif lon_refined < -180.0:
                lon_refined += 360.0
            centres.append({
                "kind": kind,
                "lat": round(lat_val + fi * step, 2),
                "lon": round(lon_refined, 2),
                "hPa": int(round(val)),
            })
    return centres


def build_global_pressure(
    msl_pa: np.ndarray,
    u_ms: np.ndarray,
    v_ms: np.ndarray,
) -> dict:
    msl_hpa = msl_pa / 100.0
    msl_sub, lats, lons = downsample_global_1p5(msl_hpa)
    u_sub, _, _ = downsample_global_1p5(u_ms)
    v_sub, _, _ = downsample_global_1p5(v_ms)
    # Smooth interior + keep wrap column identical.
    smoothed = smooth_periodic(msl_sub[:, :-1], passes=2)
    smoothed_wrap = np.concatenate([smoothed, smoothed[:, :1]], axis=1)

    pmin = float(np.nanmin(smoothed_wrap))
    pmax = float(np.nanmax(smoothed_wrap))
    start_lvl = int(math.ceil(pmin / 4.0)) * 4
    end_lvl = int(math.floor(pmax / 4.0)) * 4
    features = []
    for lvl in range(start_lvl, end_lvl + 1, 4):
        for coords in contour_level_global(smoothed_wrap, float(lvl), lats, lons):
            features.append({
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords},
                "properties": {"hPa": lvl},
            })
    centres = find_global_centres(smoothed_wrap, u_sub, v_sub, lats, lons)
    return {
        "isobars": {"type": "FeatureCollection", "features": features},
        "centres": centres,
    }


def geo_distance_deg(a: dict, b: dict) -> float:
    dlon = ((b["lon"] - a["lon"] + 180.0) % 360.0) - 180.0
    dlat = b["lat"] - a["lat"]
    cos_lat = math.cos(math.radians(0.5 * (a["lat"] + b["lat"])))
    return math.hypot(dlat, dlon * cos_lat)


def build_global_tracks(step_centres: list[tuple[int, str, list[dict]]]) -> list[dict]:
    """Link 3-hourly L/H centres into synoptic tracks across the 96h forecast."""
    tracks: list[dict] = []
    for step, valid_iso, centres in step_centres:
        claimed: set[int] = set()
        candidates = []
        for t_idx, tr in enumerate(tracks):
            dt_h = step - tr["lastStep"]
            if dt_h <= 0 or dt_h > 6:
                continue
            last_pt = tr["points"][-1]
            for c_idx, c in enumerate(centres):
                if c["kind"] != tr["kind"]:
                    continue
                d = geo_distance_deg(last_pt, c)
                if d <= 1.8 * dt_h:
                    candidates.append((d, t_idx, c_idx))
        candidates.sort(key=lambda item: item[0])
        extended: set[int] = set()
        for _, t_idx, c_idx in candidates:
            if t_idx in extended or c_idx in claimed:
                continue
            claimed.add(c_idx)
            extended.add(t_idx)
            c = centres[c_idx]
            tracks[t_idx]["points"].append({
                "kind": c["kind"],
                "lat": c["lat"],
                "lon": c["lon"],
                "hPa": c["hPa"],
                "step": step,
                "time": valid_iso,
            })
            tracks[t_idx]["lastStep"] = step
        for c_idx, c in enumerate(centres):
            if c_idx in claimed:
                continue
            tracks.append({
                "kind": c["kind"],
                "lastStep": step,
                "points": [{
                    "kind": c["kind"],
                    "lat": c["lat"],
                    "lon": c["lon"],
                    "hPa": c["hPa"],
                    "step": step,
                    "time": valid_iso,
                }],
            })

    def track_strength(tr: dict) -> float:
        vals = [pt["hPa"] for pt in tr["points"]]
        return (1013 - min(vals)) if tr["kind"] == "low" else (max(vals) - 1013)

    result = []
    for tr in tracks:
        pts = tr["points"]
        span = pts[-1]["step"] - pts[0]["step"]
        moved = geo_distance_deg(pts[0], pts[-1])
        if span >= 12 and moved >= 2.0 and len(pts) >= 4:
            # Skip tracks crossing the antimeridian so GeoJSON lines never streak across the flat map.
            crosses_date_line = any(abs(pts[k]["lon"] - pts[k - 1]["lon"]) > 120.0 for k in range(1, len(pts)))
            if crosses_date_line:
                continue
            result.append({"kind": tr["kind"], "points": pts})

    result.sort(key=track_strength, reverse=True)
    return result[:30]


# ---------------------------------------------------------------- main

def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    out = sys.argv[1]
    previous = None
    if "--previous-manifest" in sys.argv:
        path = sys.argv[sys.argv.index("--previous-manifest") + 1]
        if os.path.exists(path):
            with open(path) as handle:
                previous = json.load(handle)

    now = dt.datetime.now(dt.timezone.utc)
    run, stream, steps = newest_complete_run(now)
    run_iso = run.strftime("%Y-%m-%dT%H:%M:%SZ")
    if previous and previous.get("run") == run_iso and previous.get("fieldsVersion") == FIELDS_VERSION:
        print(f"run {run_iso} (v{FIELDS_VERSION}) already published")
        return 3

    os.makedirs(out, exist_ok=True)
    cloud_rgb, cloud_alpha = cloud_palette()
    cape_rgb, cape_alpha = cape_palette()
    temp_rgb, temp_alpha = palette_from_rgba([hex_rgba(c, 255) for c in TEMP_HEX])
    rain_rgb, rain_alpha = palette_from_rgba([hex_rgba(c, 255) for c in RAIN_HEX])
    rh_rgb, rh_alpha = palette_from_rgba([hex_rgba(c, 255) for c in RH_HEX])
    wind_rgb, wind_alpha = palette_from_rgba(
        [hex_rgba(c, 90 if idx == 0 else 255) for idx, c in enumerate(WIND_HEX)]
    )

    sampler: MercatorSampler | None = None
    tp_history: dict[int, np.ndarray] = {}
    frames: list[dict] = []
    step_centres: list[tuple[int, str, list[dict]]] = []

    with ThreadPoolExecutor(max_workers=6) as pool:
        for step in steps:
            found = step_index(run, step, stream)
            if not found:
                raise SystemExit(f"surface index missing for step {step}")
            grib_url, ranges = found
            futures = {
                param: pool.submit(fetch_param, grib_url, brange)
                for param, brange in ranges.items()
            }
            data = {param: fut.result() for param, fut in futures.items()}
            if "tcc" not in data:
                raise SystemExit(f"tcc missing for step {step}")

            if sampler is None:
                sampler = MercatorSampler(data["tcc"].shape)

            valid = (run + dt.timedelta(hours=step)).strftime("%Y-%m-%dT%H:%M:%SZ")
            frame: dict = {"step": step, "valid": valid}

            # 1. Total cloud cover (%)
            tcc = np.nan_to_num(data["tcc"], nan=0.0)
            if float(tcc.max()) <= 1.0001:
                tcc = tcc * 100.0
            tcc_s = np.clip(sampler.sample(tcc), 0.0, 100.0)
            tcc_idx = np.rint(tcc_s / 100.0 * (CLOUD_LEVELS - 1))
            tcc_name = f"tcc_{step:03d}.png"
            save_indexed_png(tcc_idx, os.path.join(out, tcc_name), cloud_rgb, cloud_alpha)
            frame["file"] = tcc_name

            t2m_c: np.ndarray | None = None
            rh_raw: np.ndarray | None = None
            rain_6h: np.ndarray | None = None
            speed_kn: np.ndarray | None = None
            cape_raw: np.ndarray | None = None

            # 2. 2m temperature (°C)
            if "2t" in data:
                t2m_c = data["2t"] - 273.15
                t2m_s = sampler.sample(t2m_c)
                t2m_name = f"t2m_{step:03d}.png"
                save_discrete_png(t2m_s, TEMP_THRESHOLDS, os.path.join(out, t2m_name), temp_rgb, temp_alpha)
                frame["t2m"] = t2m_name

                # 3. 2m relative humidity (%) via Magnus formula
                if "2d" in data:
                    td_c = data["2d"] - 273.15
                    rh_raw = np.clip(
                        100.0 * np.exp(
                            (17.625 * td_c) / (243.04 + td_c) - (17.625 * t2m_c) / (243.04 + t2m_c)
                        ),
                        0.0,
                        100.0,
                    )
                    rh_s = np.clip(sampler.sample(rh_raw), 0.0, 100.0)
                    rh_name = f"rh_{step:03d}.png"
                    save_discrete_png(rh_s, RH_THRESHOLDS, os.path.join(out, rh_name), rh_rgb, rh_alpha)
                    frame["rh"] = rh_name

            # 4. 6-hour rain total (mm)
            if "tp" in data:
                tp_mm = np.maximum(0.0, data["tp"] * 1000.0)
                tp_history[step] = tp_mm
                if step >= 6 and (step - 6) in tp_history:
                    rain_6h = np.maximum(0.0, tp_mm - tp_history[step - 6])
                else:
                    rain_6h = tp_mm
                rain_s = np.maximum(0.0, sampler.sample(rain_6h))
                rain_name = f"rain_{step:03d}.png"
                save_discrete_png(rain_s, RAIN_THRESHOLDS, os.path.join(out, rain_name), rain_rgb, rain_alpha)
                frame["rain"] = rain_name
                # Drop older tp steps no longer needed to keep memory low.
                old_key = step - 9
                tp_history.pop(old_key, None)

            # 5. 10m wind speed (knots) + global arrows
            if "10u" in data and "10v" in data:
                u10 = data["10u"]
                v10 = data["10v"]
                speed_kn = np.hypot(u10, v10) * 1.943844
                wind_s = np.maximum(0.0, sampler.sample(speed_kn))
                wind_name = f"wind_{step:03d}.png"
                save_discrete_png(wind_s, WIND_THRESHOLDS, os.path.join(out, wind_name), wind_rgb, wind_alpha)
                frame["wind"] = wind_name

                vec_name = f"wind_vec_{step:03d}.json"
                vectors = build_wind_vectors(u10, v10)
                with open(os.path.join(out, vec_name), "w") as vh:
                    json.dump(vectors, vh, separators=(",", ":"))
                frame["windVec"] = vec_name

            # 6. Thunderstorm potential (MUCAPE, J/kg)
            if "mucape" in data:
                cape_raw = np.maximum(0.0, np.nan_to_num(data["mucape"], nan=0.0))
                cape_s = np.maximum(0.0, np.nan_to_num(sampler.sample(cape_raw), nan=0.0))
                cape_idx = np.zeros_like(cape_s, dtype=np.uint8)
                mask = cape_s >= 250.0
                if np.any(mask):
                    scaled = np.clip((cape_s[mask] - 250.0) / (3000.0 - 250.0), 0.0, 1.0)
                    cape_idx[mask] = (1 + np.rint(scaled * (CAPE_LEVELS - 2))).astype(np.uint8)
                cape_name = f"cape_{step:03d}.png"
                save_indexed_png(cape_idx, os.path.join(out, cape_name), cape_rgb, cape_alpha)
                frame["cape"] = cape_name

            # 7. Global mean sea-level pressure (4 hPa isobars + L/H centres)
            if "msl" in data and "10u" in data and "10v" in data:
                msl_obj = build_global_pressure(data["msl"], data["10u"], data["10v"])
                msl_name = f"msl_{step:03d}.json"
                with open(os.path.join(out, msl_name), "w") as mh:
                    json.dump(msl_obj, mh, separators=(",", ":"))
                frame["msl"] = msl_name
                step_centres.append((step, valid, msl_obj["centres"]))

            # 8. Raw RGB 1440×721 numeric grids for GPU bicubic shader rendering (no alpha channel).
            zeros_u8 = np.zeros(tcc.shape, dtype=np.uint8)
            r_a = encode_u8((t2m_c - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) if t2m_c is not None else zeros_u8
            g_a = encode_u8(rh_raw / 100.0) if rh_raw is not None else zeros_u8
            b_a = encode_u8(tcc / 100.0)
            grid_a_name = f"grid_a_{step:03d}.png"
            save_rgb_png(r_a, g_a, b_a, os.path.join(out, grid_a_name))
            frame["gridA"] = grid_a_name

            r_b = (
                encode_u8(
                    np.log1p(np.clip(np.nan_to_num(rain_6h, nan=0.0), 0.0, RAIN_MAX) / RAIN_SCALE)
                    / RAIN_LOG_DENOM
                )
                if rain_6h is not None
                else zeros_u8
            )
            g_b = (
                encode_u8(np.sqrt(np.clip(np.nan_to_num(speed_kn, nan=0.0), 0.0, WIND_MAX_KN) / WIND_MAX_KN))
                if speed_kn is not None
                else zeros_u8
            )
            b_b = (
                encode_u8(np.sqrt(np.clip(cape_raw, 0.0, CAPE_MAX) / CAPE_MAX))
                if cape_raw is not None
                else zeros_u8
            )
            grid_b_name = f"grid_b_{step:03d}.png"
            save_rgb_png(r_b, g_b, b_b, os.path.join(out, grid_b_name))
            frame["gridB"] = grid_b_name

            frames.append(frame)
            print(
                f"step {step:3d} → tcc:{os.path.getsize(os.path.join(out, tcc_name)) // 1024}KB "
                f"gridA:{os.path.getsize(os.path.join(out, grid_a_name)) // 1024}KB "
                f"gridB:{os.path.getsize(os.path.join(out, grid_b_name)) // 1024}KB "
                f"msl:{len(step_centres[-1][2]) if step_centres else 0} centres"
            )

    # Copy step 6 rain PNG to step 0 if step 0 was dry (tp(0) == 0).
    if len(frames) >= 3 and "rain" in frames[0] and "rain" in frames[2]:
        src_rain = os.path.join(out, frames[2]["rain"])
        dst_rain = os.path.join(out, frames[0]["rain"])
        with open(src_rain, "rb") as rf, open(dst_rain, "wb") as wf:
            wf.write(rf.read())

    # Copy step 6 rain channel (R) into step 0 gridB while keeping step 0 wind (G) and CAPE (B).
    if len(frames) >= 3 and "gridB" in frames[0] and "gridB" in frames[2]:
        b0_path = os.path.join(out, frames[0]["gridB"])
        b6_path = os.path.join(out, frames[2]["gridB"])
        arr0 = np.array(Image.open(b0_path).convert("RGB"))
        arr6 = np.array(Image.open(b6_path).convert("RGB"))
        if arr0.shape == arr6.shape:
            arr0[:, :, 0] = arr6[:, :, 0]
            Image.fromarray(arr0, mode="RGB").save(b0_path, optimize=True, compress_level=9)

    tracks = build_global_tracks(step_centres)
    tracks_name = "msl_tracks.json"
    with open(os.path.join(out, tracks_name), "w") as th:
        json.dump(tracks, th, separators=(",", ":"))
    print(f"global pressure tracks: {len(tracks)}")

    manifest = {
        "source": "ECMWF open data · IFS 0.25° · CC-BY 4.0",
        "fieldsVersion": FIELDS_VERSION,
        "run": run_iso,
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "maxLat": MAX_LAT,
        "mslTracks": tracks_name,
        "frames": frames,
    }
    with open(os.path.join(out, "manifest.json"), "w") as handle:
        json.dump(manifest, handle, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
