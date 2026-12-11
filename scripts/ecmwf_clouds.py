#!/usr/bin/env python3
"""
Whole-world ECMWF open-data forecast layers for the map (IFS 0.25°, 3-hourly, CC-BY 4.0).

Downloads only the required surface messages of every 3-hour step from official
ECMWF open-data mirrors (AWS S3, Google Cloud Storage, and data.ecmwf.int; free,
no account or key) using .index files and HTTP Range requests with persistent
connection pooling and automatic mirror failover, and publishes static web-ready
layers to the `cloud-data` branch:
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
  - grid_c_XXX.png   : raw RGB 1440×721 grid (R: GEFS Dust AOD log, G: DWD UV index linear, B: GEFS Total Aerosol AOD log)
  - sat_world.webp   : verified 2048×2048 Web Mercator 5-satellite global mosaic (hybrid base)
  - sat_clouds_world.webp : verified 2048×2048 observed satellite cloud veil (hybrid base)
  - manifest.json    : backwards-compatible index (keeps `file` = tcc_XXX.png)

usage: ecmwf_clouds.py OUT_DIR [--previous-manifest PATH] [--previous-dir DIR]
exit 0 = new data written; exit 3 = nothing new (newest run & schema already published).
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import email.utils
import http.client
import io
import json
import math
import os
import random
import re
import shutil
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

try:
    import urllib3
except ImportError:  # pragma: no cover - stdlib fallback if urllib3 is absent
    urllib3 = None  # type: ignore[assignment]

ECMWF_MIRRORS: tuple[tuple[str, str], ...] = (
    ("aws", "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com"),
    ("google", "https://storage.googleapis.com/ecmwf-open-data"),
    ("ecmwf", "https://data.ecmwf.int/forecasts"),
)
GEFS_BASE = "https://noaa-gefs-pds.s3.amazonaws.com"
DWD_WCS = "https://maps.dwd.de/geoserver/dwd/ows"
EUM_OWS = "https://view.eumetsat.int/geoserver/ows"
GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best"
JMA_BASE = "https://www.jma.go.jp/bosai/himawari/data/satimg"

STEPS = list(range(0, 97, 3))  # 0..96 h every 3 h
SIZE = 1440  # 0.25° per pixel along the equator
SAT_SIZE = 2048  # zoom 3 (8×8 tiles of 256 px) global satellite mosaic
EARTH_HALF = math.pi * 6378137.0
MAX_LAT = 85.05112878
FIELDS_VERSION = 5

# Raw numeric RGB grid encoding ranges (native 0.25° 1440×721 grid, +90° to -90°).
TEMP_MIN = -65.0
TEMP_MAX = 55.0
RAIN_SCALE = 0.25
RAIN_MAX = 350.0
RAIN_LOG_DENOM = math.log1p(RAIN_MAX / RAIN_SCALE)
WIND_MAX_KN = 80.0
CAPE_MAX = 5000.0
DUST_SCALE = 0.15
DUST_MAX = 4.0
DUST_LOG_DENOM = math.log1p(DUST_MAX / DUST_SCALE)
UV_MAX = 16.0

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

RETRYABLE_HTTP_CODES = {408, 429, 500, 502, 503, 504}
USER_AGENT = "weather-observatory-clouds/2.1"
CONNECT_TIMEOUT = 15.0
MIRROR_COOLDOWN_SEC = 30.0

_HTTP_POOL_LOCK = threading.Lock()
_HTTP_POOL: "urllib3.PoolManager | None" = None
_NO_RETRY_REDIRECT = (
    urllib3.util.Retry(
        total=None,
        connect=0,
        read=0,
        status=0,
        other=0,
        redirect=5,
        raise_on_status=False,
    )
    if urllib3 is not None
    else None
)

_MIRROR_STATE_LOCK = threading.Lock()
_MIRROR_COOLDOWN: dict[str, float] = {}
_MIRROR_HITS: dict[str, int] = {name: 0 for name, _ in ECMWF_MIRRORS}
_MIRROR_FAILOVERS = 0


class FetchError(OSError):
    """HTTP or transport failure with optional HTTP status code."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def _get_http_pool() -> "urllib3.PoolManager | None":
    global _HTTP_POOL
    if urllib3 is None:
        return None
    if _HTTP_POOL is None:
        with _HTTP_POOL_LOCK:
            if _HTTP_POOL is None:
                _HTTP_POOL = urllib3.PoolManager(
                    num_pools=16,
                    maxsize=16,
                    block=False,
                    headers={"User-Agent": USER_AGENT},
                )
    return _HTTP_POOL


def _parse_retry_after(value: str | None) -> float | None:
    if not value:
        return None
    raw = value.strip()
    try:
        return max(0.0, min(60.0, float(raw)))
    except ValueError:
        pass
    try:
        dt_val = email.utils.parsedate_to_datetime(raw)
        if dt_val.tzinfo is None:
            dt_val = dt_val.replace(tzinfo=dt.timezone.utc)
        delay = (dt_val - dt.datetime.now(dt.timezone.utc)).total_seconds()
        return max(0.0, min(60.0, delay))
    except Exception:
        return None


def _retry_delay(attempt: int, retry_after: str | None = None, base: float = 1.5, cap: float = 30.0) -> float:
    ra = _parse_retry_after(retry_after)
    if ra is not None:
        return ra + random.uniform(0.0, 1.0)
    exp = min(cap, base * (2 ** attempt))
    return random.uniform(exp * 0.5, exp)


def fetch(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: int = 60,
    retries: int = 4,
    expected_length: int | None = None,
    expect_partial: bool = False,
) -> bytes:
    req_headers = {"User-Agent": USER_AGENT, **(headers or {})}
    pool = _get_http_pool()
    transport_errors: tuple[type[BaseException], ...] = (
        http.client.HTTPException,
        urllib.error.URLError,
        TimeoutError,
        ConnectionError,
        OSError,
    ) + ((urllib3.exceptions.HTTPError,) if urllib3 is not None else ())
    last_error: Exception | None = None

    for attempt in range(retries):
        retry_after: str | None = None
        try:
            if pool is not None:
                req_timeout = urllib3.util.Timeout(
                    connect=min(CONNECT_TIMEOUT, float(timeout)),
                    read=float(timeout),
                )
                resp = pool.request(
                    "GET",
                    url,
                    headers=req_headers,
                    timeout=req_timeout,
                    retries=_NO_RETRY_REDIRECT,
                )
                status = int(resp.status)
                body = resp.data
                retry_after = resp.headers.get("Retry-After")
            else:
                request = urllib.request.Request(url, headers=req_headers)
                with urllib.request.urlopen(request, timeout=timeout) as response:
                    status = int(getattr(response, "status", 200))
                    body = response.read()
                    retry_after = response.headers.get("Retry-After")

            if status in RETRYABLE_HTTP_CODES:
                err = FetchError(f"HTTP {status} for {url}", status=status)
                if attempt == retries - 1:
                    raise err
                last_error = err
            elif status >= 400:
                raise FetchError(f"HTTP {status} for {url}", status=status)
            elif expect_partial and status != 206:
                err = FetchError(f"expected HTTP 206, got {status} for {url}", status=status)
                if attempt == retries - 1:
                    raise err
                last_error = err
            elif expected_length is not None and len(body) != expected_length:
                err = FetchError(
                    f"incomplete byte range ({len(body)} != {expected_length}) for {url}",
                    status=status,
                )
                if attempt == retries - 1:
                    raise err
                last_error = err
            else:
                return body
        except FetchError:
            raise
        except urllib.error.HTTPError as exc:
            if exc.code not in RETRYABLE_HTTP_CODES or attempt == retries - 1:
                raise FetchError(f"HTTP {exc.code} for {url}", status=exc.code) from exc
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            last_error = exc
        except transport_errors as exc:
            if attempt == retries - 1:
                raise FetchError(f"transport error for {url}: {exc}") from exc
            last_error = exc

        time.sleep(_retry_delay(attempt, retry_after=retry_after))

    assert last_error is not None
    raise last_error


def _ordered_mirrors() -> list[tuple[str, str]]:
    now_mono = time.monotonic()
    healthy: list[tuple[str, str]] = []
    cooling: list[tuple[float, tuple[str, str]]] = []
    with _MIRROR_STATE_LOCK:
        for mirror in ECMWF_MIRRORS:
            until = _MIRROR_COOLDOWN.get(mirror[0], 0.0)
            if until <= now_mono:
                healthy.append(mirror)
            else:
                cooling.append((until, mirror))
    cooling.sort(key=lambda item: item[0])
    return healthy + [m for _, m in cooling]


def _mark_mirror_degraded(mirror_name: str) -> None:
    with _MIRROR_STATE_LOCK:
        _MIRROR_COOLDOWN[mirror_name] = time.monotonic() + MIRROR_COOLDOWN_SEC


def _record_mirror_hit(mirror_name: str, had_failover: bool) -> None:
    global _MIRROR_FAILOVERS
    with _MIRROR_STATE_LOCK:
        _MIRROR_HITS[mirror_name] = _MIRROR_HITS.get(mirror_name, 0) + 1
        if had_failover:
            _MIRROR_FAILOVERS += 1


def fetch_ecmwf_bytes(
    rel_path: str,
    headers: dict[str, str] | None = None,
    timeout: int = 60,
    expected_length: int | None = None,
    expect_partial: bool = False,
    waves: int = 3,
    retries_per_mirror: int = 2,
) -> tuple[str, bytes]:
    """Fetch an ECMWF open-data path across official mirrors with cooldown & failover."""
    last_error: Exception | None = None
    had_failover = False

    for wave in range(waves):
        mirrors = _ordered_mirrors()
        all_not_found = True
        for idx, (mirror_name, base_url) in enumerate(mirrors):
            url = f"{base_url}/{rel_path}"
            try:
                body = fetch(
                    url,
                    headers=headers,
                    timeout=timeout,
                    retries=retries_per_mirror,
                    expected_length=expected_length,
                    expect_partial=expect_partial,
                )
                _record_mirror_hit(mirror_name, had_failover)
                return mirror_name, body
            except FetchError as exc:
                last_error = exc
                if exc.status == 404:
                    continue
                all_not_found = False
                had_failover = True
                _mark_mirror_degraded(mirror_name)
                if idx < len(mirrors) - 1 or wave < waves - 1:
                    print(
                        f"notice: ECMWF mirror '{mirror_name}' failed for {rel_path} ({exc}); failing over",
                        file=sys.stderr,
                    )
        if all_not_found:
            break
        if wave < waves - 1:
            time.sleep(_retry_delay(wave + 1, base=2.0, cap=20.0))

    assert last_error is not None
    raise last_error


def step_rel_paths(run: dt.datetime, step: int, stream: str) -> tuple[str, str]:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    base_rel = f"{day}/{hh}z/ifs/0p25/{stream}/{day}{hh}0000-{step}h-{stream}-fc"
    return f"{base_rel}.index", f"{base_rel}.grib2"


def _parse_surface_index(text: str) -> dict[str, tuple[int, int]] | None:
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
    return ranges


def step_index(
    run: dt.datetime,
    step: int,
    stream: str,
    probe: bool = False,
) -> tuple[str, dict[str, tuple[int, int]]] | None:
    idx_rel, grib_rel = step_rel_paths(run, step, stream)
    for parse_attempt in range(1 if probe else 2):
        mirror_name = "unknown"
        try:
            mirror_name, raw = fetch_ecmwf_bytes(
                idx_rel,
                timeout=20 if probe else 45,
                waves=1 if probe else 3,
                retries_per_mirror=2,
            )
            ranges = _parse_surface_index(raw.decode("utf-8", errors="replace"))
        except (
            FetchError,
            urllib.error.HTTPError,
            urllib.error.URLError,
            http.client.HTTPException,
            TimeoutError,
            OSError,
        ):
            return None
        except (ValueError, KeyError, TypeError) as exc:
            _mark_mirror_degraded(mirror_name)
            print(
                f"notice: malformed ECMWF index from mirror '{mirror_name}' for {idx_rel} ({exc}); retrying",
                file=sys.stderr,
            )
            if parse_attempt == 0 and not probe:
                time.sleep(1.5)
                continue
            return None
        if ranges is not None:
            return grib_rel, ranges
        if probe:
            return None
        _mark_mirror_degraded(mirror_name)
    return None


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
            if step_index(run, steps[-1], stream, probe=True) and step_index(run, steps[0], stream, probe=True):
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


def fetch_param(grib_rel: str, byte_range: tuple[int, int]) -> np.ndarray:
    offset, length = byte_range
    headers = {
        "Range": f"bytes={offset}-{offset + length - 1}",
        "Accept-Encoding": "identity",
    }
    last_error: Exception | None = None
    for decode_attempt in range(2):
        mirror_name, grib = fetch_ecmwf_bytes(
            grib_rel,
            headers=headers,
            timeout=90,
            expected_length=length,
            expect_partial=True,
            waves=3,
            retries_per_mirror=2,
        )
        try:
            return decode(grib)
        except Exception as exc:
            last_error = exc
            _mark_mirror_degraded(mirror_name)
            print(
                f"notice: GRIB decode failed from mirror '{mirror_name}' for {grib_rel} ({exc}); retrying",
                file=sys.stderr,
            )
            if decode_attempt == 0:
                time.sleep(1.5)
    assert last_error is not None
    raise last_error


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


# ---------------------------------------------------------------- GEFS global dust (0.25°, 3-hourly)

def gefs_idx_url(run: dt.datetime, step: int) -> str:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    return f"{GEFS_BASE}/gefs.{day}/{hh}/chem/pgrb2ap25/gefs.chem.t{hh}z.a2d_0p25.f{step:03d}.grib2.idx"


def gefs_find_run(now: dt.datetime) -> dt.datetime | None:
    """Newest NOAA GEFS-Aerosols run (00/06/12/18 UTC) with f000 and f072 dust fields."""
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        try:
            fetch(gefs_idx_url(run, 72), timeout=20)
            fetch(gefs_idx_url(run, 0), timeout=20)
            return run
        except (FetchError, urllib.error.HTTPError, urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError):
            continue
    return None


def _gefs_find_range(lines: list[str], aerosol_key: str) -> tuple[int, int | None] | None:
    for idx, line in enumerate(lines):
        parts = line.split(":")
        if (
            len(parts) >= 7
            and parts[3] == "AOTK"
            and "entire atmosphere" in parts[4]
            and f"aerosol={aerosol_key}" in line
            and "5.45e-07" in line
        ):
            start_byte = int(parts[1])
            end_byte: int | None = None
            for nxt in lines[idx + 1 :]:
                if nxt.strip():
                    end_byte = int(nxt.split(":")[1]) - 1
                    break
            return start_byte, end_byte
    return None


def gefs_fetch_aerosols_step(
    run: dt.datetime, step: int
) -> tuple[np.ndarray | None, np.ndarray | None]:
    """Fetch 550 nm Dust dry & Total aerosol AOTK (0.25° global 1440×721) via HTTP Range."""
    idx_u = gefs_idx_url(run, step)
    try:
        lines = fetch(idx_u, timeout=30).decode("utf-8", errors="replace").splitlines()
    except (FetchError, urllib.error.HTTPError, urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError):
        return None, None
    grib_u = idx_u[:-4]  # strip .idx

    def grab(aerosol_key: str) -> np.ndarray | None:
        br = _gefs_find_range(lines, aerosol_key)
        if br is None:
            return None
        start_byte, end_byte = br
        range_hdr = f"bytes={start_byte}-{end_byte}" if end_byte is not None else f"bytes={start_byte}-"
        try:
            grib = fetch(grib_u, {"Range": range_hdr}, timeout=60)
            return np.maximum(0.0, np.nan_to_num(decode(grib), nan=0.0))
        except Exception as exc:
            print(f"warning: GEFS {aerosol_key} step f{step:03d} failed: {exc}", file=sys.stderr)
            return None

    return grab("Dust dry"), grab("Total aerosol")


# ---------------------------------------------------------------- DWD WCS global UV (0.25°, daily)

def _decode_tiled_f64_tiff(raw: bytes) -> np.ndarray:
    """Pure-Python fallback for uncompressed tiled float64 GeoTIFFs from DWD WCS."""
    be = raw[:2] == b"MM"
    endian = ">" if be else "<"
    u16 = lambda o: struct.unpack_from(f"{endian}H", raw, o)[0]
    u32 = lambda o: struct.unpack_from(f"{endian}I", raw, o)[0]
    ifd_off = u32(4)
    count = u16(ifd_off)
    w = h = tw = tl = 0
    tile_offsets: list[int] = []
    for k in range(count):
        o = ifd_off + 2 + k * 12
        tag, typ, cnt, val = u16(o), u16(o + 2), u32(o + 4), u32(o + 8)
        if tag == 256:
            w = u16(o + 8) if typ == 3 else val
        elif tag == 257:
            h = u16(o + 8) if typ == 3 else val
        elif tag == 322:
            tw = u16(o + 8) if typ == 3 else val
        elif tag == 323:
            tl = u16(o + 8) if typ == 3 else val
        elif tag == 324:
            tile_offsets = [u32(val + j * 4) for j in range(cnt)]
    if not (w and h and tw and tl and tile_offsets):
        raise ValueError("unsupported TIFF layout")
    dtype = np.dtype(f"{endian}f8")
    tiles_x = math.ceil(w / tw)
    tiles_y = math.ceil(h / tl)
    grid = np.zeros((h, w), dtype=np.float32)
    for ty in range(tiles_y):
        for tx in range(tiles_x):
            off = tile_offsets[ty * tiles_x + tx]
            tile = np.frombuffer(raw, dtype=dtype, count=tw * tl, offset=off).reshape(tl, tw)
            y1 = min(h, (ty + 1) * tl)
            x1 = min(w, (tx + 1) * tw)
            grid[ty * tl : y1, tx * tw : x1] = tile[: y1 - ty * tl, : x1 - tx * tw].astype(np.float32)
    return grid


def decode_uv_geotiff(raw: bytes) -> np.ndarray:
    try:
        import tifffile  # type: ignore[import-not-found]
        return np.asarray(tifffile.imread(io.BytesIO(raw)), dtype=np.float32)
    except Exception:
        return _decode_tiled_f64_tiff(raw)


def resample_uv_to_ecmwf(src: np.ndarray) -> np.ndarray:
    """Align DWD UVI_Global_CL (720×1440, origin 89.875°N, -180.125°E) onto 721×1440 (+90..-90, -180..+179.75)."""
    clean = np.where(np.isfinite(src) & (src > 0.0), src, 0.0).astype(np.float32)
    nj, ni = clean.shape
    if nj == 721 and ni == 1440:
        return clean
    lats = 90.0 - 0.25 * np.arange(721, dtype=np.float32)
    lons = -180.0 + 0.25 * np.arange(1440, dtype=np.float32)
    fi = np.clip((89.875 - lats) / 0.25, 0.0, nj - 1.0)
    i0 = np.clip(np.floor(fi).astype(np.int32), 0, nj - 2)
    di = (fi - i0)[:, None]
    fj = (lons + 180.125) / 0.25
    j0 = np.floor(fj).astype(np.int32) % ni
    j1 = (j0 + 1) % ni
    dj = (fj - np.floor(fj))[None, :]
    top = clean[i0][:, j0] * (1.0 - dj) + clean[i0][:, j1] * dj
    bot = clean[i0 + 1][:, j0] * (1.0 - dj) + clean[i0 + 1][:, j1] * dj
    return (top * (1.0 - di) + bot * di).astype(np.float32)


def fetch_dwd_uv_days() -> dict[str, np.ndarray]:
    """Fetch all complete daily global UV coverages from DWD WCS (YYYY-MM-DD -> 721×1440 float32)."""
    days: dict[str, np.ndarray] = {}
    try:
        desc_url = f"{DWD_WCS}?service=WCS&version=2.0.1&request=DescribeCoverage&coverageId=dwd__UVI_Global_CL"
        xml = fetch(desc_url, timeout=45).decode("utf-8", errors="replace")
        td_match = re.search(r"<wcsgs:TimeDomain[^>]*>(.*?)</wcsgs:TimeDomain>", xml, re.S)
        block = td_match.group(1) if td_match else xml
        begin_m = re.search(r"<gml:beginPosition>([^<]+)</gml:beginPosition>", block)
        end_m = re.search(r"<gml:endPosition>([^<]+)</gml:endPosition>", block)
        dates: list[str] = []
        if begin_m and end_m:
            d0 = dt.date.fromisoformat(begin_m.group(1)[:10])
            d1 = dt.date.fromisoformat(end_m.group(1)[:10])
            cur = d0
            while cur <= d1 and len(dates) < 6:
                dates.append(cur.isoformat())
                cur += dt.timedelta(days=1)
        else:
            dates = sorted({m[:10] for m in re.findall(r"<gml:timePosition>([^<]+)</gml:timePosition>", block)})[:6]

        for day_str in dates:
            iso_t = f"{day_str}T00:00:00.000Z"
            cov_url = (
                f"{DWD_WCS}?service=WCS&version=2.0.1&request=GetCoverage"
                f"&coverageId=dwd__UVI_Global_CL&format=image/tiff"
                f"&subset=time(%22{urllib.parse.quote(iso_t)}%22)"
            )
            try:
                raw = fetch(cov_url, timeout=90)
                arr = decode_uv_geotiff(raw)
                # Skip partially ingested future days (normal polar night is < 25% of globe).
                valid_frac = float(np.mean(np.isfinite(arr) & (arr >= 0.0)))
                if valid_frac < 0.65:
                    print(f"skipping incomplete DWD UV day {day_str} (valid={valid_frac:.2f})")
                    continue
                days[day_str] = resample_uv_to_ecmwf(arr)
                print(f"DWD UV {day_str}: max={float(days[day_str].max()):.2f} valid={valid_frac:.2f}")
            except Exception as exc:
                print(f"warning: DWD UV {day_str} failed: {exc}", file=sys.stderr)
    except Exception as exc:
        print(f"warning: DWD WCS UV discovery failed: {exc}", file=sys.stderr)
    return days


# ---------------------------------------------------------------- pre-composited 5-satellite global mosaic

SAT_ORDER = ["goesWest", "goesEast", "mtg", "iodc", "himawari"]
SAT_LONS = {
    "goesWest": -137.2,
    "goesEast": -75.2,
    "mtg": 0.0,
    "iodc": 45.5,
    "himawari": 140.7,
}
SAT_SEAMS = [-106.0, -45.0, 62.0, 92.0, 180.0]
SAT_FEATHER = 4.0
SAT_LIMB_FULL = 74.0
SAT_LIMB_ZERO = 78.0


def _wrap_lon(lon: float) -> float:
    return ((lon + 180.0) % 360.0) - 180.0


def _tile_lat(row: int, n: int) -> float:
    return math.degrees(math.atan(math.sinh(math.pi * (1.0 - (2.0 * row) / n))))


def _has_cyan_stripe(rgba: np.ndarray) -> bool:
    """Reject NASA GIBS GOES tiles corrupted with a horizontal cyan processing band."""
    cyan = (
        (rgba[:, :, 3] > 200)
        & (rgba[:, :, 0] < 170)
        & (rgba[:, :, 1] > 180)
        & (rgba[:, :, 2] > 235)
    )
    return bool(np.any(np.mean(cyan, axis=1) > 0.45))


def _eum_time(workspace: str, layer: str) -> str | None:
    try:
        url = f"https://view.eumetsat.int/geoserver/{workspace}/{layer}/ows?service=WMS&version=1.3.0&request=GetCapabilities"
        txt = fetch(url, timeout=30).decode("utf-8", errors="replace")
        m = re.search(r'<Dimension[^>]*name="time"[^>]*default="([^"]+)"', txt)
        return m.group(1) if m else None
    except Exception:
        return None


def _eum_canvas(layer: str, time_iso: str, x0_col: int, width_px: int) -> np.ndarray | None:
    """Fetch one half-globe EUMETSAT WMS slice (1024×2048) and place it on a 2048×2048 canvas."""
    x_min = -EARTH_HALF + (x0_col / SAT_SIZE) * (2.0 * EARTH_HALF)
    x_max = -EARTH_HALF + ((x0_col + width_px) / SAT_SIZE) * (2.0 * EARTH_HALF)
    bbox = f"{x_min:.3f},{-EARTH_HALF:.3f},{x_max:.3f},{EARTH_HALF:.3f}"
    url = (
        f"{EUM_OWS}?service=WMS&version=1.1.1&request=GetMap&layers={layer}&styles="
        f"&format=image/png&transparent=true&width={width_px}&height={SAT_SIZE}"
        f"&srs=EPSG:3857&bbox={bbox}&time={urllib.parse.quote(time_iso)}"
    )
    for attempt in range(3):
        try:
            raw = fetch(url, timeout=90)
            img = Image.open(io.BytesIO(raw)).convert("RGBA")
            if img.size != (width_px, SAT_SIZE):
                img = img.resize((width_px, SAT_SIZE), Image.Resampling.BILINEAR)
            canvas = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)
            canvas[:, x0_col : x0_col + width_px, :] = np.asarray(img, dtype=np.uint8)
            return canvas
        except Exception:
            if attempt == 2:
                return None
    return None


def _gibs_complete_canvas(
    layer: str,
    sat_lon: float,
    core_cols: list[int],
    extra_cols: list[int],
    now: dt.datetime,
) -> tuple[str | None, np.ndarray | None]:
    """Find newest NASA GIBS GOES frame whose entire zoom-3 core disc is 100% present & cyan-free."""
    start = (now - dt.timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    dom_url = (
        f"{GIBS_BASE}/wmts.cgi?SERVICE=WMTS&REQUEST=DescribeDomains&VERSION=1.0.0"
        f"&LAYER={layer}&TILEMATRIXSET=GoogleMapsCompatible_Level7&TIME={start}/{end}"
    )
    try:
        txt = fetch(dom_url, timeout=30).decode("utf-8", errors="replace")
        m = re.search(r"<Domain>([^<]+)</Domain>", txt)
        if not m:
            return None, None
        times_set: set[str] = set()
        for part in m.group(1).split(","):
            seg = part.strip().split("/")
            if not seg or not seg[0]:
                continue
            first_dt = dt.datetime.fromisoformat(seg[0].replace("Z", "+00:00"))
            last_dt = dt.datetime.fromisoformat((seg[1] if len(seg) > 1 else seg[0]).replace("Z", "+00:00"))
            step_m = 10
            if len(seg) > 2:
                pm = re.search(r"PT(\d+)M", seg[2])
                if pm:
                    step_m = max(1, int(pm.group(1)))
            cur = max(first_dt, last_dt - dt.timedelta(minutes=8 * step_m))
            while cur <= last_dt:
                times_set.add(cur.strftime("%Y-%m-%dT%H:%M:%SZ"))
                cur += dt.timedelta(minutes=step_m)
        candidates = sorted(times_set, reverse=True)[:8]
    except Exception:
        return None, None

    core_tiles = [(jx, jy) for jx in core_cols for jy in range(1, 7)]
    extra_tiles = []
    for jx in extra_cols:
        lon_w = (jx / 8.0) * 360.0 - 180.0
        lon_e = ((jx + 1) / 8.0) * 360.0 - 180.0
        if abs(_wrap_lon(0.5 * (lon_w + lon_e) - sat_lon)) - 22.5 > SAT_LIMB_ZERO + 2.0:
            continue
        for jy in range(0, 8):
            if _tile_lat(jy + 1, 8) > 80.0 or _tile_lat(jy, 8) < -80.0:
                continue
            extra_tiles.append((jx, jy))
    for jx in core_cols:
        extra_tiles.extend([(jx, 0), (jx, 7)])

    def get_tile(time_iso: str, jx: int, jy: int) -> np.ndarray | None:
        url = f"{GIBS_BASE}/{layer}/default/{time_iso[:19]}Z/GoogleMapsCompatible_Level7/3/{jy}/{jx}.png"
        try:
            raw = fetch(url, timeout=25)
            arr = np.asarray(Image.open(io.BytesIO(raw)).convert("RGBA"), dtype=np.uint8)
            if arr.shape[:2] != (256, 256):
                arr = np.asarray(Image.fromarray(arr).resize((256, 256), Image.Resampling.BILINEAR), dtype=np.uint8)
            return arr
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=8) as subpool:
        for cand in candidates:
            futs = {(jx, jy): subpool.submit(get_tile, cand, jx, jy) for (jx, jy) in core_tiles}
            loaded: dict[tuple[int, int], np.ndarray] = {}
            ok = True
            for coord, fut in futs.items():
                arr = fut.result()
                if arr is None or _has_cyan_stripe(arr):
                    ok = False
                    break
                loaded[coord] = arr
            if not ok:
                continue
            # Core 18/18 tiles verified complete & clean; opportunistically fetch limb edge tiles.
            extra_futs = {(jx, jy): subpool.submit(get_tile, cand, jx, jy) for (jx, jy) in extra_tiles}
            canvas = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)
            for (jx, jy), arr in loaded.items():
                canvas[jy * 256 : (jy + 1) * 256, jx * 256 : (jx + 1) * 256, :] = arr
            for (jx, jy), fut in extra_futs.items():
                arr = fut.result()
                if arr is not None and not _has_cyan_stripe(arr):
                    canvas[jy * 256 : (jy + 1) * 256, jx * 256 : (jx + 1) * 256, :] = arr
            return cand, canvas
    return None, None


def _himawari_canvases() -> tuple[str | None, np.ndarray | None, np.ndarray | None]:
    try:
        items = json.loads(fetch(f"{JMA_BASE}/targetTimes_fd.json", timeout=30).decode("utf-8"))
        stamp = items[-1]["basetime"]
        iso = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}T{stamp[8:10]}:{stamp[10:12]}:00Z"
    except Exception:
        return None, None, None

    coords: list[tuple[int, int]] = []
    for jx in range(8):
        lon_w = (jx / 8.0) * 360.0 - 180.0
        lon_e = ((jx + 1) / 8.0) * 360.0 - 180.0
        if abs(_wrap_lon(0.5 * (lon_w + lon_e) - SAT_LONS["himawari"])) - 22.5 > SAT_LIMB_ZERO + 2.0:
            continue
        for jy in range(8):
            if _tile_lat(jy + 1, 8) > 80.0 or _tile_lat(jy, 8) < -80.0:
                continue
            coords.append((jx, jy))

    def get_jma(product: str, jx: int, jy: int) -> np.ndarray | None:
        url = f"{JMA_BASE}/{stamp}/fd/{stamp}/{product}/3/{jx}/{jy}.jpg"
        try:
            raw = fetch(url, timeout=25)
            arr = np.asarray(Image.open(io.BytesIO(raw)).convert("RGBA"), dtype=np.uint8)
            if arr.shape[:2] != (256, 256):
                arr = np.asarray(Image.fromarray(arr).resize((256, 256), Image.Resampling.BILINEAR), dtype=np.uint8)
            return arr
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=8) as subpool:
        day_futs = {c: subpool.submit(get_jma, "REP/ETC", c[0], c[1]) for c in coords}
        ir_futs = {c: subpool.submit(get_jma, "B13/TBB", c[0], c[1]) for c in coords}
        day_c = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)
        ir_c = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)
        got_any = False
        for (jx, jy), fut in day_futs.items():
            arr = fut.result()
            if arr is not None:
                day_c[jy * 256 : (jy + 1) * 256, jx * 256 : (jx + 1) * 256, :] = arr
                got_any = True
        for (jx, jy), fut in ir_futs.items():
            arr = fut.result()
            if arr is not None:
                ir_c[jy * 256 : (jy + 1) * 256, jx * 256 : (jx + 1) * 256, :] = arr
                got_any = True
    if not got_any:
        return None, None, None
    return iso, day_c, ir_c


def _solar_params(iso_str: str, lon: np.ndarray) -> tuple[float, np.ndarray]:
    t_dt = dt.datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
    doy = (t_dt - dt.datetime(t_dt.year, 1, 1, tzinfo=dt.timezone.utc)).total_seconds() / 86400.0 + 1.0
    decl = math.radians(-23.44 * math.cos(2.0 * math.pi * (doy + 10.0) / 365.0))
    hour_rad = np.radians((t_dt.hour + t_dt.minute / 60.0 - 12.0) * 15.0 + lon)
    return decl, np.cos(hour_rad).astype(np.float32)


def build_global_satellite_mosaic(out_dir: str, now: dt.datetime) -> dict | None:
    """Fetch & composite all 5 live geostationary satellites into verified global WebP mosaics."""
    times: dict[str, str] = {}
    sources: dict[str, dict[str, np.ndarray | None]] = {}

    with ThreadPoolExecutor(max_workers=8) as pool:
        f_mtg_t = pool.submit(_eum_time, "mtg_fd", "rgb_geocolour")
        f_mtg_ir_t = pool.submit(_eum_time, "mtg_fd", "ir105_hrfi")
        f_iodc_t = pool.submit(_eum_time, "msg_iodc", "rgb_naturalenhncd")
        f_iodc_ir_t = pool.submit(_eum_time, "msg_iodc", "ir108")
        f_ge = pool.submit(_gibs_complete_canvas, "GOES-East_ABI_GeoColor", SAT_LONS["goesEast"], [1, 2, 3], [0, 4], now)
        f_gw = pool.submit(_gibs_complete_canvas, "GOES-West_ABI_GeoColor", SAT_LONS["goesWest"], [0, 1, 7], [2, 6], now)
        f_him = pool.submit(_himawari_canvases)

        mtg_t = f_mtg_t.result()
        mtg_ir_t = f_mtg_ir_t.result()
        iodc_d_t = f_iodc_t.result()
        iodc_ir_t = f_iodc_ir_t.result()
        iodc_t = min(iodc_d_t, iodc_ir_t) if (iodc_d_t and iodc_ir_t) else None

        f_mtg_day = pool.submit(_eum_canvas, "mtg_fd:rgb_geocolour", mtg_t, 512, 1024) if mtg_t else None
        f_mtg_ir = pool.submit(_eum_canvas, "mtg_fd:ir105_hrfi", mtg_ir_t, 512, 1024) if mtg_ir_t else None
        f_iodc_day = pool.submit(_eum_canvas, "msg_iodc:rgb_naturalenhncd", iodc_t, 768, 1024) if iodc_t else None
        f_iodc_ir = pool.submit(_eum_canvas, "msg_iodc:ir108", iodc_t, 768, 1024) if iodc_t else None

        ge_t, ge_day = f_ge.result()
        gw_t, gw_day = f_gw.result()
        him_t, him_day, him_ir = f_him.result()
        mtg_day = f_mtg_day.result() if f_mtg_day else None
        mtg_ir = f_mtg_ir.result() if f_mtg_ir else None
        iodc_day = f_iodc_day.result() if f_iodc_day else None
        iodc_ir = f_iodc_ir.result() if f_iodc_ir else None

    if gw_t and gw_day is not None:
        times["goesWest"] = gw_t
        sources["goesWest"] = {"day": gw_day, "night": None}
    if ge_t and ge_day is not None:
        times["goesEast"] = ge_t
        sources["goesEast"] = {"day": ge_day, "night": None}
    if mtg_t and mtg_day is not None:
        times["mtg"] = mtg_t
        sources["mtg"] = {"day": mtg_day, "night": mtg_ir}
    if iodc_t and iodc_day is not None:
        times["iodc"] = iodc_t
        sources["iodc"] = {"day": iodc_day, "night": iodc_ir}
    if him_t and him_day is not None:
        times["himawari"] = him_t
        sources["himawari"] = {"day": him_day, "night": him_ir}

    if len(sources) < 3:
        print(f"warning: only {len(sources)} satellites fetched; skipping sat_world update", file=sys.stderr)
        return None

    cols = np.arange(SAT_SIZE, dtype=np.float32) + 0.5
    lon = (cols / SAT_SIZE) * 360.0 - 180.0
    rows = np.arange(SAT_SIZE, dtype=np.float32) + 0.5
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * rows / SAT_SIZE)))).astype(np.float32)
    cos_lat_all = np.cos(np.radians(lat)).astype(np.float32)
    sin_lat_all = np.sin(np.radians(lat)).astype(np.float32)

    # Precompute longitude seam weights & cos(dlon) per satellite.
    col_seam = np.zeros((5, SAT_SIZE), dtype=np.float32)
    col_cos = np.zeros((5, SAT_SIZE), dtype=np.float32)
    for i, key in enumerate(SAT_ORDER):
        col_cos[i] = np.cos(np.radians(lon - SAT_LONS[key]))
        west = SAT_SEAMS[(i - 1) % 5]
        east = SAT_SEAMS[i]
        span = (east - west) % 360.0
        from_west = (lon - west) % 360.0
        outside = (from_west > span + SAT_FEATHER / 2.0) & (from_west < 360.0 - SAT_FEATHER / 2.0)
        inside = np.where(
            from_west <= span,
            np.minimum(from_west, span - from_west),
            -np.minimum(from_west - span, 360.0 - from_west),
        )
        col_seam[i] = np.where(outside, 0.0, np.clip(0.5 + inside / SAT_FEATHER, 0.0, 1.0))
    seam_sum = np.sum(col_seam, axis=0)
    col_seam = np.where(seam_sum[None, :] > 0.0, col_seam / np.maximum(seam_sum[None, :], 1e-6), 0.0)

    solar: dict[str, tuple[float, np.ndarray]] = {}
    for key, t_iso in times.items():
        solar[key] = _solar_params(t_iso, lon)
    cloud_solar = _solar_params(times.get("mtg") or now.strftime("%Y-%m-%dT%H:%M:%SZ"), lon)

    pic_out = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)
    cld_out = np.zeros((SAT_SIZE, SAT_SIZE, 4), dtype=np.uint8)

    strip_h = 256
    for y0 in range(0, SAT_SIZE, strip_h):
        y1 = min(SAT_SIZE, y0 + strip_h)
        sh = y1 - y0
        cos_lat = cos_lat_all[y0:y1]
        sin_lat = sin_lat_all[y0:y1]

        weights = [np.zeros((sh, SAT_SIZE), dtype=np.float32) for _ in range(5)]
        best_angle = np.full((sh, SAT_SIZE), SAT_LIMB_ZERO, dtype=np.float32)
        best_idx = np.full((sh, SAT_SIZE), -1, dtype=np.int8)
        best_limb = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        total = np.zeros((sh, SAT_SIZE), dtype=np.float32)

        for i, key in enumerate(SAT_ORDER):
            if key not in sources:
                continue
            ang = np.degrees(np.arccos(np.clip(cos_lat[:, None] * col_cos[i][None, :], -1.0, 1.0)))
            limb = np.clip((SAT_LIMB_ZERO - ang) / (SAT_LIMB_ZERO - SAT_LIMB_FULL), 0.0, 1.0)
            better = ang < best_angle
            best_angle = np.where(better, ang, best_angle)
            best_idx = np.where(better, i, best_idx)
            best_limb = np.where(better, limb, best_limb)
            w_i = col_seam[i][None, :] * limb
            weights[i] = w_i
            total += w_i

        need_fill = (total < 0.999) & (best_idx >= 0)
        if np.any(need_fill):
            for i in range(5):
                fill_i = need_fill & (best_idx == i)
                if np.any(fill_i):
                    weights[i] = np.where(fill_i, weights[i] + (1.0 - total) * best_limb, weights[i])

        r_acc = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        g_acc = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        b_acc = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        a_acc = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        ir_cloud_sum = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        ir_weight = np.zeros((sh, SAT_SIZE), dtype=np.float32)
        sun_sum = np.zeros((sh, SAT_SIZE), dtype=np.float32)

        c_decl, c_cos_h = cloud_solar
        c_elev = np.degrees(
            np.arcsin(np.clip(sin_lat[:, None] * math.sin(c_decl) + cos_lat[:, None] * math.cos(c_decl) * c_cos_h[None, :], -1.0, 1.0))
        )

        for i, key in enumerate(SAT_ORDER):
            if key not in sources:
                continue
            w_base = weights[i]
            if float(w_base.max()) <= 0.001:
                continue
            day_px = sources[key]["day"][y0:y1].astype(np.float32)  # type: ignore[index]
            ir_raw = sources[key]["night"]
            ir_px = ir_raw[y0:y1].astype(np.float32) if ir_raw is not None else None

            if key in ("iodc", "himawari"):
                decl, cos_h = solar[key]
                elev = np.degrees(
                    np.arcsin(np.clip(sin_lat[:, None] * math.sin(decl) + cos_lat[:, None] * math.cos(decl) * cos_h[None, :], -1.0, 1.0))
                )
                day_w = np.clip((elev + 2.0) / 10.0, 0.0, 1.0)
                day_valid = day_px[:, :, 3] > 0.0
                if key == "himawari":
                    day_valid = day_valid & ((day_px[:, :, 0] + day_px[:, :, 1] + day_px[:, :, 2] > 6.0) | (day_w < 0.5))
                if ir_px is not None:
                    ir_val = ir_px[:, :, 0]
                    ir_valid = (ir_px[:, :, 3] > 0.0) & ((key != "himawari") | (ir_val > 4.0))
                else:
                    ir_val = np.zeros((sh, SAT_SIZE), dtype=np.float32)
                    ir_valid = np.zeros((sh, SAT_SIZE), dtype=bool)
                valid = day_valid | ir_valid
                cloud_n = (
                    np.clip((ir_val - 48.0) / 100.0, 0.0, 1.0)
                    if key == "himawari"
                    else np.clip((ir_val - 70.0) / 140.0, 0.0, 1.0)
                )
                nr = 8.0 + (214.0 - 8.0) * cloud_n
                ng = 10.0 + (218.0 - 10.0) * cloud_n
                nb = 22.0 + (228.0 - 22.0) * cloud_n
                dw = np.where(~ir_valid, 1.0, np.where(~day_valid, 0.0, day_w))
                pr = day_px[:, :, 0] * dw + nr * (1.0 - dw)
                pg = day_px[:, :, 1] * dw + ng * (1.0 - dw)
                pb = day_px[:, :, 2] * dw + nb * (1.0 - dw)
                pa = np.where(valid, 255.0, 0.0)
                elev_cloud = elev
            else:
                pr = day_px[:, :, 0]
                pg = day_px[:, :, 1]
                pb = day_px[:, :, 2]
                pa = day_px[:, :, 3]
                elev_cloud = c_elev

            w = np.where((w_base > 0.001) & (pa > 0.0), w_base * (pa / 255.0), 0.0)
            r_acc += pr * w
            g_acc += pg * w
            b_acc += pb * w
            a_acc += w
            sun_sum += elev_cloud * w

            if ir_px is not None and key not in ("goesEast", "goesWest"):
                ir_ok = (ir_px[:, :, 3] > 0.0) & (w > 0.0)
                nightness = np.clip((5.0 - elev_cloud) / 11.0, 0.0, 1.0)
                if key == "mtg":
                    lo = 107.0 - 37.0 * nightness
                    hi = 184.0 - 34.0 * nightness
                elif key == "iodc":
                    lo = 126.0 - 44.0 * nightness
                    hi = 210.0 - 33.0 * nightness
                else:
                    lo = 48.0
                    hi = 148.0
                ir_c = np.clip((ir_px[:, :, 0] - lo) / (hi - lo), 0.0, 1.0)
                ir_cloud_sum += np.where(ir_ok, ir_c * w, 0.0)
                ir_weight += np.where(ir_ok, w, 0.0)

        has_a = a_acc > 0.001
        safe_a = np.where(has_a, a_acc, 1.0)
        cr = np.where(has_a, r_acc / safe_a, 0.0)
        cg = np.where(has_a, g_acc / safe_a, 0.0)
        cb = np.where(has_a, b_acc / safe_a, 0.0)
        ca = np.where(has_a, np.minimum(1.0, a_acc) * 255.0, 0.0)
        pic_out[y0:y1, :, 0] = np.clip(np.rint(cr), 0, 255).astype(np.uint8)
        pic_out[y0:y1, :, 1] = np.clip(np.rint(cg), 0, 255).astype(np.uint8)
        pic_out[y0:y1, :, 2] = np.clip(np.rint(cb), 0, 255).astype(np.uint8)
        pic_out[y0:y1, :, 3] = np.clip(np.rint(ca), 0, 255).astype(np.uint8)

        sun = np.where(has_a, sun_sum / safe_a, 0.0)
        mx = np.maximum(np.maximum(cr, cg), cb) / 255.0
        mn = np.minimum(np.minimum(cr, cg), cb) / 255.0
        sat = (mx - mn) / (mx + 1e-6)
        c_amt = np.where((sat >= 0.35) | (cb < cr - 0.03 * 255.0), 0.0, np.clip((mx - 0.38) / 0.35, 0.0, 1.0))
        cloud_base = c_amt * np.clip((sun + 6.0) / 9.0, 0.0, 1.0)
        blue = np.where((cb - cr > 35.0) & (cb > 130.0), np.clip((cb - 120.0) / 110.0, 0.0, 1.0), 0.0)
        cloud_base = np.where(sun < -3.0, np.maximum(cloud_base, blue * np.clip((-3.0 - sun) / 5.0, 0.0, 1.0)), cloud_base)
        cloud_base = np.where(ir_weight > 0.001, np.maximum(cloud_base, ir_cloud_sum / np.maximum(ir_weight, 1e-6)), cloud_base)
        cloud = cloud_base * np.minimum(1.0, a_acc)
        show_c = has_a & (cloud >= 0.12)
        cld_out[y0:y1, :, 0] = np.where(show_c, np.clip(np.rint(200.0 - 110.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 1] = np.where(show_c, np.clip(np.rint(208.0 - 110.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 2] = np.where(show_c, np.clip(np.rint(222.0 - 100.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 3] = np.where(show_c, np.clip(np.rint(60.0 + 170.0 * cloud), 0, 255), 0).astype(np.uint8)

    pic_name = "sat_world.webp"
    cld_name = "sat_clouds_world.webp"
    Image.fromarray(pic_out, mode="RGBA").save(os.path.join(out_dir, pic_name), format="WEBP", quality=84, method=4)
    Image.fromarray(cld_out, mode="RGBA").save(os.path.join(out_dir, cld_name), format="WEBP", quality=84, method=4)
    print(
        f"satWorld ({len(times)}/5 sats): {pic_name}={os.path.getsize(os.path.join(out_dir, pic_name)) // 1024}KB "
        f"{cld_name}={os.path.getsize(os.path.join(out_dir, cld_name)) // 1024}KB times={times}"
    )
    return {
        "picture": pic_name,
        "clouds": cld_name,
        "updatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "times": times,
    }


# ---------------------------------------------------------------- main

def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    out = sys.argv[1]
    previous = None
    previous_dir = None
    if "--previous-manifest" in sys.argv:
        path = sys.argv[sys.argv.index("--previous-manifest") + 1]
        if os.path.exists(path):
            with open(path) as handle:
                previous = json.load(handle)
    if "--previous-dir" in sys.argv:
        pdir = sys.argv[sys.argv.index("--previous-dir") + 1]
        if os.path.isdir(pdir):
            previous_dir = pdir

    now = dt.datetime.now(dt.timezone.utc)
    run, stream, steps = newest_complete_run(now)
    run_iso = run.strftime("%Y-%m-%dT%H:%M:%SZ")
    if previous and previous.get("run") == run_iso and previous.get("fieldsVersion") == FIELDS_VERSION:
        # Even between 6-hourly ECMWF runs, refresh the pre-composited 5-satellite global mosaic
        # every 3 hours when the previous snapshot directory is available.
        prev_sat_ts = (previous.get("satWorld") or {}).get("updatedAt")
        sat_stale = True
        if prev_sat_ts:
            try:
                age_min = (now - dt.datetime.fromisoformat(prev_sat_ts.replace("Z", "+00:00"))).total_seconds() / 60.0
                sat_stale = age_min >= 20.0
            except Exception:
                sat_stale = True
        if sat_stale and previous_dir and os.path.exists(os.path.join(previous_dir, "manifest.json")):
            os.makedirs(out, exist_ok=True)
            for name in os.listdir(previous_dir):
                src_p = os.path.join(previous_dir, name)
                if os.path.isfile(src_p):
                    shutil.copy2(src_p, os.path.join(out, name))
            sat_world = build_global_satellite_mosaic(out, now)
            if sat_world:
                previous["satWorld"] = sat_world
                previous["generated"] = now.strftime("%Y-%m-%dT%H:%M:%SZ")
                with open(os.path.join(out, "manifest.json"), "w") as handle:
                    json.dump(previous, handle, indent=1)
                print(f"refreshed satWorld on existing run {run_iso} (v{FIELDS_VERSION})")
                return 0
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

    print(f"ECMWF run: {run_iso} ({stream}, {len(steps)} steps)")
    gefs_run = gefs_find_run(now)
    gefs_run_iso = gefs_run.strftime("%Y-%m-%dT%H:%M:%SZ") if gefs_run else None
    gefs_cache: dict[int, tuple[np.ndarray | None, np.ndarray | None]] = {}
    print(f"GEFS aerosols run: {gefs_run_iso or 'unavailable'}")
    uv_days = fetch_dwd_uv_days()
    sorted_uv_days = sorted(uv_days.keys())

    sampler: MercatorSampler | None = None
    tp_history: dict[int, np.ndarray] = {}
    frames: list[dict] = []
    step_centres: list[tuple[int, str, list[dict]]] = []

    with ThreadPoolExecutor(max_workers=4) as pool:
        for step in steps:
            found = step_index(run, step, stream)
            if not found:
                raise SystemExit(f"surface index missing for step {step}")
            grib_rel, ranges = found
            valid_dt = run + dt.timedelta(hours=step)
            futures = {
                param: pool.submit(fetch_param, grib_rel, brange)
                for param, brange in ranges.items()
            }
            gefs_fut = None
            gefs_step = None
            if gefs_run is not None:
                raw_h = (valid_dt - gefs_run).total_seconds() / 3600.0
                gefs_step = max(0, min(120, int(round(raw_h / 3.0)) * 3))
                if gefs_step not in gefs_cache:
                    gefs_fut = pool.submit(gefs_fetch_aerosols_step, gefs_run, gefs_step)

            data = {param: fut.result() for param, fut in futures.items()}
            if gefs_step is not None:
                if gefs_fut is not None:
                    gefs_cache[gefs_step] = gefs_fut.result()
                dust_aod, total_aod = gefs_cache.get(gefs_step, (None, None))
            else:
                dust_aod, total_aod = None, None

            if "tcc" not in data:
                raise SystemExit(f"tcc missing for step {step}")

            if sampler is None:
                sampler = MercatorSampler(data["tcc"].shape)

            valid = valid_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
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

            # 9. Global Dust AOD (GEFS 0.25°, R) + Global UV Index (DWD WCS 0.25°, G) in grid_c_XXX.png.
            uv_day_used: str | None = None
            uv_arr: np.ndarray | None = None
            if sorted_uv_days:
                target_day = valid_dt.strftime("%Y-%m-%d")
                if target_day in uv_days:
                    uv_day_used = target_day
                elif target_day < sorted_uv_days[0]:
                    uv_day_used = sorted_uv_days[0]
                else:
                    uv_day_used = sorted_uv_days[-1]
                uv_arr = uv_days[uv_day_used]

            if dust_aod is not None or uv_arr is not None or total_aod is not None:
                r_c = (
                    encode_u8(
                        np.log1p(np.clip(np.nan_to_num(dust_aod, nan=0.0), 0.0, DUST_MAX) / DUST_SCALE)
                        / DUST_LOG_DENOM
                    )
                    if dust_aod is not None and dust_aod.shape == tcc.shape
                    else zeros_u8
                )
                g_c = (
                    encode_u8(np.clip(np.nan_to_num(uv_arr, nan=0.0), 0.0, UV_MAX) / UV_MAX)
                    if uv_arr is not None and uv_arr.shape == tcc.shape
                    else zeros_u8
                )
                b_c = (
                    encode_u8(
                        np.log1p(np.clip(np.nan_to_num(total_aod, nan=0.0), 0.0, DUST_MAX) / DUST_SCALE)
                        / DUST_LOG_DENOM
                    )
                    if total_aod is not None and total_aod.shape == tcc.shape
                    else zeros_u8
                )
                grid_c_name = f"grid_c_{step:03d}.png"
                save_rgb_png(r_c, g_c, b_c, os.path.join(out, grid_c_name))
                frame["gridC"] = grid_c_name
                if dust_aod is not None and dust_aod.shape == tcc.shape:
                    frame["hasDust"] = True
                if total_aod is not None and total_aod.shape == tcc.shape:
                    frame["hasAerosol"] = True
                if uv_day_used:
                    frame["uvDay"] = uv_day_used

            frames.append(frame)
            print(
                f"step {step:3d} → tcc:{os.path.getsize(os.path.join(out, tcc_name)) // 1024}KB "
                f"gridA:{os.path.getsize(os.path.join(out, grid_a_name)) // 1024}KB "
                f"gridB:{os.path.getsize(os.path.join(out, grid_b_name)) // 1024}KB "
                f"gridC:{os.path.getsize(os.path.join(out, frame['gridC'])) // 1024 if 'gridC' in frame else 0}KB "
                f"msl:{len(step_centres[-1][2]) if step_centres else 0} centres"
            )

    with _MIRROR_STATE_LOCK:
        mirror_summary = " ".join(f"{name}={count}" for name, count in _MIRROR_HITS.items())
        failovers = _MIRROR_FAILOVERS
    print(f"ECMWF mirror stats: {mirror_summary} failovers={failovers}")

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

    sat_world = build_global_satellite_mosaic(out, now)
    if not sat_world and previous and previous.get("satWorld") and previous_dir:
        # Keep the previous pre-composited mosaic if all satellite fetches failed momentarily.
        prev_sw = previous["satWorld"]
        kept = True
        for k in ("picture", "clouds"):
            fn = prev_sw.get(k)
            src_f = os.path.join(previous_dir, fn) if fn else ""
            if fn and os.path.isfile(src_f):
                shutil.copy2(src_f, os.path.join(out, fn))
            else:
                kept = False
        if kept:
            sat_world = prev_sw

    manifest: dict = {
        "source": "ECMWF open data · IFS 0.25° · CC-BY 4.0",
        "fieldsVersion": FIELDS_VERSION,
        "run": run_iso,
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "maxLat": MAX_LAT,
        "mslTracks": tracks_name,
        "frames": frames,
    }
    if gefs_run_iso:
        manifest["gefsRun"] = gefs_run_iso
    if sorted_uv_days:
        manifest["uvDays"] = sorted_uv_days
    if sat_world:
        manifest["satWorld"] = sat_world

    with open(os.path.join(out, "manifest.json"), "w") as handle:
        json.dump(manifest, handle, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
