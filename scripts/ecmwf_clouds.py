#!/usr/bin/env python3
"""
Whole-world multi-model open-data forecast layers for the map (v6, 100% free open data).

Sources (zero paid subscriptions, zero API keys):
  - ECMWF IFS 0.25° (AWS S3 / GCS / data.ecmwf.int, CC-BY 4.0): 0..240 h (3h to 144h, 6h to 240h)
    surface (2t, 2d, tcc, tp, 10u, 10v, msl, mucape, 10fg, ptype) +
    upper-air (500 hPa gh/t, 850 hPa t/u/v, 250 hPa u/v)
  - NOAA GFS 0.25° (AWS S3 noaa-gfs-bdp-pds): 0..240 h
    surface + upper-air + VIS (fog/visibility) + GUST + precip type + DUVB/CDUVB (hourly UV)
  - DWD ICON-EU 0.0625° (opendata.dwd.de/weather/nwp/v1/m/icon-eu): 0..120 h
    high-res 7 km nest covering Europe, Mediterranean, Jordan & Middle East (29.5..70.5N, -23.5..62.5E)
  - True Multi-Model Consensus Blend (mean of ECMWF + GFS + ICON where available)
  - NOAA GEFS-Aerosols 0.25° (AWS S3 noaa-gefs-pds): Dust AOD & Total Aerosol AOD
  - DWD WCS UVI_Global_CL (0.25°): ozone-calibrated clear-sky noon baseline modulated hourly by
    exact solar elevation (strictly 0 at night) & GFS DUVB/CDUVB cloud attenuation
  - Pre-composited 5-satellite global WebP mosaic (EUMETSAT MTG/IODC + NASA GIBS GOES + JMA Himawari)
  - Active global weather radar coverage GeoJSON (from rainviewer/weather-radar-database)

Publishes compact raw RGB numeric grids + vector JSONs to `cloud-data` (or `cloud-data-preview` on PRs).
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
except ImportError:  # pragma: no cover
    urllib3 = None  # type: ignore[assignment]

ECMWF_MIRRORS: tuple[tuple[str, str], ...] = (
    ("aws", "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com"),
    ("google", "https://storage.googleapis.com/ecmwf-open-data"),
    ("ecmwf", "https://data.ecmwf.int/forecasts"),
)
GFS_BASE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
GEFS_BASE = "https://noaa-gefs-pds.s3.amazonaws.com"
DWD_ICON_EU_BASE = "https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p"
DWD_WCS = "https://maps.dwd.de/geoserver/dwd/ows"
EUM_OWS = "https://view.eumetsat.int/geoserver/ows"
GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best"
JMA_BASE = "https://www.jma.go.jp/bosai/himawari/data/satimg"
RADAR_DB_URL = "https://raw.githubusercontent.com/rainviewer/weather-radar-database/master/weather-radar-database.json"

# Full 10-day forecast horizon from any hour of day: 3-hourly 0..144h + 6-hourly 150..270h (70 steps).
STEPS = list(range(0, 145, 3)) + list(range(150, 271, 6))
SAT_SIZE = 2048
EARTH_HALF = math.pi * 6378137.0
MAX_LAT = 85.05112878
FIELDS_VERSION = 9

# Raw numeric RGB grid encoding ranges — MUST stay identical to src/services/globalFieldShader.ts.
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
T850_MIN = -50.0
T850_MAX = 45.0
GH500_MIN = 4700.0
GH500_MAX = 6100.0
JET_MAX_KN = 180.0
GUST_MAX_KN = 100.0
VIS_SCALE = 300.0
VIS_MAX = 10000.0
VIS_LOG_DENOM = math.log1p(VIS_MAX / VIS_SCALE)
WIND_UV_MAX_MS = 60.0
JET_UV_MAX_MS = 120.0
MSL_MIN = 940.0
MSL_MAX = 1060.0
MSL_TEND_MAX = 15.0

# ---------------------------------------------------------------- HTTP & GRIB

RETRYABLE_HTTP_CODES = {408, 429, 500, 502, 503, 504}
USER_AGENT = "weather-observatory-pipeline/6.0"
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
                    num_pools=24,
                    maxsize=24,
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
        return max(0.0, min(60.0, (dt_val - dt.datetime.now(dt.timezone.utc)).total_seconds()))
    except Exception:
        return None


def _retry_delay(attempt: int, retry_after: str | None = None, base: float = 1.2, cap: float = 25.0) -> float:
    ra = _parse_retry_after(retry_after)
    if ra is not None:
        return ra + random.uniform(0.0, 0.8)
    exp = min(cap, base * (2 ** attempt))
    return random.uniform(exp * 0.5, exp)


def fetch(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: int = 60,
    retries: int = 3,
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
            time.sleep(_retry_delay(wave + 1, base=1.8, cap=15.0))

    assert last_error is not None
    raise last_error


def step_rel_paths(run: dt.datetime, step: int, stream: str) -> tuple[str, str]:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    base_rel = f"{day}/{hh}z/ifs/0p25/{stream}/{day}{hh}0000-{step}h-{stream}-fc"
    return f"{base_rel}.index", f"{base_rel}.grib2"


def _parse_ecmwf_index(text: str) -> dict[str, tuple[int, int]] | None:
    ranges: dict[str, tuple[int, int]] = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        levtype = entry.get("levtype")
        param = entry.get("param")
        if levtype == "sfc" and param in ("tcc", "2t", "2d", "tp", "10u", "10v", "msl", "mucape", "10fg", "ptype"):
            ranges[param] = (int(entry["_offset"]), int(entry["_length"]))
        elif levtype == "pl":
            lvl = str(entry.get("levelist", ""))
            if lvl == "500" and param in ("gh", "t"):
                ranges[f"{param}500"] = (int(entry["_offset"]), int(entry["_length"]))
            elif lvl == "850" and param in ("t", "u", "v"):
                ranges[f"{param}850"] = (int(entry["_offset"]), int(entry["_length"]))
            elif lvl == "250" and param in ("u", "v"):
                ranges[f"{param}250"] = (int(entry["_offset"]), int(entry["_length"]))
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
            ranges = _parse_ecmwf_index(raw.decode("utf-8", errors="replace"))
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
            if parse_attempt == 0 and not probe:
                time.sleep(1.5)
                continue
            print(f"notice: malformed ECMWF index from '{mirror_name}' ({exc})", file=sys.stderr)
            return None
        if ranges is not None:
            return grib_rel, ranges
        if probe:
            return None
        _mark_mirror_degraded(mirror_name)
    return None


def newest_complete_run(now: dt.datetime, max_step: int = 270) -> tuple[dt.datetime, str, list[int]]:
    """Prefer newest complete 00/12 UTC `oper` run (up to 240h / 10 days); fall back to `scda`."""
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    oper_steps = [s for s in STEPS if s <= max_step]
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        if run.hour in (0, 12):
            if step_index(run, oper_steps[-1], "oper", probe=True) and step_index(run, oper_steps[0], "oper", probe=True):
                return run, "oper", oper_steps
    # Fallback to scda (0..90h) only if no oper run is available at all.
    scda_steps = [s for s in STEPS if s <= 90]
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        if step_index(run, scda_steps[-1], "scda", probe=True) and step_index(run, scda_steps[0], "scda", probe=True):
            return run, "scda", scda_steps
    raise SystemExit("no complete ECMWF run found in the last 48 h")


def decode(grib: bytes) -> np.ndarray:
    import eccodes

    handle = eccodes.codes_new_from_message(grib)
    try:
        ni = eccodes.codes_get(handle, "Ni")
        nj = eccodes.codes_get(handle, "Nj")
        lon0 = float(eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees"))
        lat0 = float(eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees"))
        values = eccodes.codes_get_values(handle).reshape(nj, ni).astype(np.float32)
        try:
            if eccodes.codes_get(handle, "bitmapPresent"):
                missing = float(eccodes.codes_get(handle, "missingValue"))
                values = np.where(values == missing, np.nan, values)
        except Exception:
            pass
    finally:
        eccodes.codes_release(handle)
    if lat0 < 0:
        values = values[::-1]
    lon0 = ((lon0 + 180.0) % 360.0) - 180.0
    shift = int(round((lon0 + 180.0) / (360.0 / ni)))
    values = np.roll(values, shift, axis=1)
    return values


def decode_1d_grib(grib: bytes) -> np.ndarray:
    """Decode an unstructured / 1D GRIB2 message (e.g. DWD ICON-EU icosahedral mesh) as float32."""
    import eccodes

    handle = eccodes.codes_new_from_message(grib)
    try:
        values = eccodes.codes_get_values(handle).astype(np.float32)
        try:
            if eccodes.codes_get(handle, "bitmapPresent"):
                missing = float(eccodes.codes_get(handle, "missingValue"))
                values = np.where(values == missing, np.nan, values)
        except Exception:
            pass
    finally:
        eccodes.codes_release(handle)
    return values


def decode_regional(grib: bytes) -> tuple[np.ndarray, float, float, float, float]:
    """Decode regional regular lat/lon GRIB2 (e.g. DWD ICON-EU) → (north→south array, lat_min, lat_max, lon_min, lon_max)."""
    import eccodes

    handle = eccodes.codes_new_from_message(grib)
    try:
        ni = int(eccodes.codes_get(handle, "Ni"))
        nj = int(eccodes.codes_get(handle, "Nj"))
        lat0 = float(eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees"))
        lat1 = float(eccodes.codes_get(handle, "latitudeOfLastGridPointInDegrees"))
        lon0 = float(eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees"))
        lon1 = float(eccodes.codes_get(handle, "longitudeOfLastGridPointInDegrees"))
        values = eccodes.codes_get_values(handle).reshape(nj, ni).astype(np.float32)
        try:
            if eccodes.codes_get(handle, "bitmapPresent"):
                missing = float(eccodes.codes_get(handle, "missingValue"))
                values = np.where(values == missing, np.nan, values)
        except Exception:
            pass
    finally:
        eccodes.codes_release(handle)
    if lon0 > 180.0:
        lon0 -= 360.0
    if lon1 > 180.0:
        lon1 -= 360.0
    if lat0 < lat1:
        values = values[::-1]
    return values, min(lat0, lat1), max(lat0, lat1), lon0, lon1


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
            if decode_attempt == 0:
                time.sleep(1.5)
    assert last_error is not None
    raise last_error


# ---------------------------------------------------------------- Encoding & resampling helpers

def encode_u8(u: np.ndarray) -> np.ndarray:
    return np.rint(np.clip(np.nan_to_num(u, nan=0.0), 0.0, 1.0) * 255.0).astype(np.uint8)


def save_rgb_png(r: np.ndarray, g: np.ndarray, b: np.ndarray, path: str) -> None:
    rgb = np.stack((r, g, b), axis=-1)
    Image.fromarray(rgb, mode="RGB").save(path, optimize=True, compress_level=9)


def downsample_half(arr: np.ndarray) -> np.ndarray:
    """721×1440 (0.25°) → 361×720 (0.5°) stride-2 subsample (exact half-degree alignment)."""
    if arr.shape == (721, 1440):
        return arr[::2, ::2]
    return arr


def downsample_quarter(arr: np.ndarray) -> np.ndarray:
    """721×1440 (0.25°) → 181×360 (1.0°) stride-4 subsample for smooth jet stream vectors."""
    if arr.shape == (721, 1440):
        return arr[::4, ::4]
    return arr


def encode_ecmwf_ptype(raw_ptype: np.ndarray, rain_6h: np.ndarray | None) -> np.ndarray:
    """Map ECMWF WMO Code Table 4.201 ptype → compact category (0..5) * 40 for shader LUT."""
    # WMO 4.201: 0=none, 1=rain, 3=freezing rain, 5=snow, 6=wet snow, 7=rain+snow, 8=ice pellets, 12=freezing drizzle
    p = np.rint(np.nan_to_num(raw_ptype, nan=0.0)).astype(np.int32)
    cat = np.zeros_like(p, dtype=np.uint8)
    cat[p == 1] = 1
    cat[p == 5] = 2
    cat[(p == 6) | (p == 7)] = 3
    cat[(p == 3) | (p == 12)] = 4
    cat[p == 8] = 5
    if rain_6h is not None:
        cat = np.where(np.nan_to_num(rain_6h, nan=0.0) >= 0.1, cat, 0).astype(np.uint8)
    return (cat * 40).astype(np.uint8)


def encode_gfs_ptype(
    crain: np.ndarray | None,
    csnow: np.ndarray | None,
    cicep: np.ndarray | None,
    cfrzr: np.ndarray | None,
    rain_6h: np.ndarray | None,
) -> np.ndarray | None:
    ref = crain if crain is not None else csnow
    if ref is None:
        return None
    cat = np.zeros(ref.shape, dtype=np.uint8)
    r_m = (crain > 0.5) if crain is not None else np.zeros(ref.shape, dtype=bool)
    s_m = (csnow > 0.5) if csnow is not None else np.zeros(ref.shape, dtype=bool)
    i_m = (cicep > 0.5) if cicep is not None else np.zeros(ref.shape, dtype=bool)
    f_m = (cfrzr > 0.5) if cfrzr is not None else np.zeros(ref.shape, dtype=bool)
    cat[r_m] = 1
    cat[s_m] = 2
    cat[r_m & s_m] = 3
    cat[f_m] = 4
    cat[i_m] = 5
    if rain_6h is not None:
        cat = np.where(np.nan_to_num(rain_6h, nan=0.0) >= 0.1, cat, 0).astype(np.uint8)
    return (cat * 40).astype(np.uint8)


def encode_fog_vis(vis_m: np.ndarray) -> np.ndarray:
    """Encode visibility (m) into 0..255 fog severity: 0 = clear (>=10km), 255 = thick fog (0m)."""
    clean = np.clip(np.nan_to_num(vis_m, nan=VIS_MAX), 0.0, VIS_MAX)
    sev = 1.0 - np.log1p(clean / VIS_SCALE) / VIS_LOG_DENOM
    return encode_u8(sev)


def encode_uv_channel(comp_ms: np.ndarray, max_ms: float) -> np.ndarray:
    norm = 0.5 + np.clip(np.nan_to_num(comp_ms, nan=0.0), -max_ms, max_ms) / (2.0 * max_ms)
    return encode_u8(norm)


def write_ab_grids(
    out: str,
    prefix: str,
    step: int,
    t2m_c: np.ndarray | None,
    rh_pct: np.ndarray | None,
    tcc_pct: np.ndarray | None,
    rain_6h: np.ndarray | None,
    speed_kn: np.ndarray | None,
    cape_jkg: np.ndarray | None,
    half_res: bool = False,
) -> tuple[str, str]:
    ref = t2m_c if t2m_c is not None else (tcc_pct if tcc_pct is not None else np.zeros((721, 1440), dtype=np.float32))
    if half_res:
        ref = downsample_half(ref)
    zeros = np.zeros(ref.shape, dtype=np.uint8)

    def prep(arr: np.ndarray | None) -> np.ndarray | None:
        if arr is None:
            return None
        return downsample_half(arr) if half_res else arr

    t2m_p = prep(t2m_c)
    rh_p = prep(rh_pct)
    tcc_p = prep(tcc_pct)
    rain_p = prep(rain_6h)
    wind_p = prep(speed_kn)
    cape_p = prep(cape_jkg)

    r_a = encode_u8((t2m_p - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) if t2m_p is not None else zeros
    g_a = encode_u8(np.clip(np.nan_to_num(rh_p, nan=0.0), 0.0, 100.0) / 100.0) if rh_p is not None else zeros
    b_a = encode_u8(np.clip(np.nan_to_num(tcc_p, nan=0.0), 0.0, 100.0) / 100.0) if tcc_p is not None else zeros
    name_a = f"{prefix}a_{step:03d}.png"
    save_rgb_png(r_a, g_a, b_a, os.path.join(out, name_a))

    r_b = (
        encode_u8(np.log1p(np.clip(np.nan_to_num(rain_p, nan=0.0), 0.0, RAIN_MAX) / RAIN_SCALE) / RAIN_LOG_DENOM)
        if rain_p is not None
        else zeros
    )
    g_b = (
        encode_u8(np.sqrt(np.clip(np.nan_to_num(wind_p, nan=0.0), 0.0, WIND_MAX_KN) / WIND_MAX_KN))
        if wind_p is not None
        else zeros
    )
    b_b = (
        encode_u8(np.sqrt(np.clip(np.nan_to_num(cape_p, nan=0.0), 0.0, CAPE_MAX) / CAPE_MAX))
        if cape_p is not None
        else zeros
    )
    name_b = f"{prefix}b_{step:03d}.png"
    save_rgb_png(r_b, g_b, b_b, os.path.join(out, name_b))
    return name_a, name_b


# ---------------------------------------------------------------- Global pressure & 500 hPa analysis

def smooth_periodic(field: np.ndarray, passes: int = 2) -> np.ndarray:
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


def downsample_global_grid(values: np.ndarray, step_deg: float = 1.0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Subsample north→south 0.25° grid to `step_deg` global grid, lat -78..+78 (south→north), lon -180..+180."""
    nj, ni = values.shape
    dlat = 180.0 / (nj - 1)
    dlon = 360.0 / ni
    lats = np.arange(-78.0, 78.001, step_deg)
    lons = np.arange(-180.0, 180.001, step_deg)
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
    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []

    def lerp(p0: tuple[float, float], p1: tuple[float, float], v0: float, v1: float) -> tuple[float, float]:
        denom = v1 - v0
        f = 0.5 if abs(denom) < 1e-9 else (level - v0) / denom
        return (p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f)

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
            # Thin every second vertex on dense 1° lines for compact JSON while keeping clean curves.
            thinned = line[::2] + ([line[-1]] if len(line) % 2 == 0 else [])
            coords = [[round(pt[0], 2), round(pt[1], 2)] for pt in thinned]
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
    """
    Global synoptic + regional L/H centres.
    Fixes missing H centres:
      - Highs are naturally broader/flatter than lows, so use contrast >= 0.85 hPa (& hPa >= 1015)
        vs lows contrast >= 1.5 hPa, on a 3° synoptic radius.
      - Uses 850 hPa wind (passed in u_sub/v_sub when available) to avoid terrain friction bias
        over Jordan/Levant/Anatolia/Hejaz, and allows calm anticyclone cores.
      - Tags each centre as `major` or `regional` so zoomed-out maps stay clean while zoomed-in
        maps over East Med / Jordan display every real synoptic high & low.
    """
    p = msl_sub[:, :-1]
    u = u_sub[:, :-1]
    v = v_sub[:, :-1]
    rows, cols = p.shape
    step = float(lats[1] - lats[0])
    radius = max(2, int(round(3.0 / step)))  # ~3° radius
    ring = max(2, int(round(2.5 / step)))
    centres: list[dict] = []

    for i in range(radius, rows - radius):
        lat_val = float(lats[i])
        if abs(lat_val) < 10.0 or abs(lat_val) > 72.0:
            continue
        hemisphere = 1.0 if lat_val > 0 else -1.0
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
            kind = "low" if is_min else "high"
            if kind == "low" and contrast < 1.4:
                continue
            if kind == "high" and (contrast < 0.85 or val < 1015.0):
                continue

            # Circulation check on ring at ~2.5° radius (geostrophic 850 hPa wind when available).
            circ_sum = 0.0
            spd_sum = 0.0
            circ_cnt = 0
            for di in range(-ring, ring + 1):
                for dj in range(-ring, ring + 1):
                    if max(abs(di), abs(dj)) != ring:
                        continue
                    jj = (j + dj) % cols
                    uu = float(u[i + di, jj])
                    vv = float(v[i + di, jj])
                    if not (math.isfinite(uu) and math.isfinite(vv)):
                        continue
                    r = math.hypot(di, dj)
                    circ_sum += uu * (-di / r) + vv * (dj / r)
                    spd_sum += math.hypot(uu, vv)
                    circ_cnt += 1
            if circ_cnt >= 8:
                mean_circ = (circ_sum / circ_cnt) * hemisphere
                mean_spd = spd_sum / circ_cnt
                if kind == "low" and mean_circ <= -0.2:
                    continue
                # High cores often have weak winds over land; reject only strongly cyclonic false highs.
                if kind == "high" and mean_spd >= 2.0 and mean_circ > 0.6:
                    continue

            fi = refine_extremum(float(p[i - 1, j]), val, float(p[i + 1, j]))
            fj = refine_extremum(float(p[i, (j - 1) % cols]), val, float(p[i, (j + 1) % cols]))
            lon_refined = float(lons[j]) + fj * step
            if lon_refined > 180.0:
                lon_refined -= 360.0
            elif lon_refined < -180.0:
                lon_refined += 360.0
            hpa_int = int(round(val))
            is_major = (kind == "low" and (hpa_int <= 1004 or contrast >= 2.8)) or (
                kind == "high" and (hpa_int >= 1024 or contrast >= 1.8)
            )
            centres.append({
                "kind": kind,
                "lat": round(lat_val + fi * step, 2),
                "lon": round(lon_refined, 2),
                "hPa": hpa_int,
                "tier": "major" if is_major else "regional",
            })
    return centres


def build_global_pressure(
    msl_pa: np.ndarray,
    u_circ: np.ndarray,
    v_circ: np.ndarray,
    gh500_m: np.ndarray | None = None,
) -> dict:
    msl_hpa = msl_pa / 100.0
    msl_sub, lats, lons = downsample_global_grid(msl_hpa, step_deg=1.0)
    u_sub, _, _ = downsample_global_grid(u_circ, step_deg=1.0)
    v_sub, _, _ = downsample_global_grid(v_circ, step_deg=1.0)
    smoothed = smooth_periodic(msl_sub[:, :-1], passes=2)
    smoothed_wrap = np.concatenate([smoothed, smoothed[:, :1]], axis=1)

    pmin = float(np.nanmin(smoothed_wrap))
    pmax = float(np.nanmax(smoothed_wrap))
    start_lvl = int(math.ceil(pmin / 2.0)) * 2
    end_lvl = int(math.floor(pmax / 2.0)) * 2
    features = []
    for lvl in range(start_lvl, end_lvl + 1, 2):
        for coords in contour_level_global(smoothed_wrap, float(lvl), lats, lons):
            features.append({
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords},
                "properties": {"hPa": lvl},
            })
    centres = find_global_centres(smoothed_wrap, u_sub, v_sub, lats, lons)

    out_obj: dict = {
        "isobars": {"type": "FeatureCollection", "features": features},
        "centres": centres,
    }
    if gh500_m is not None:
        # 500 hPa geopotential height contours every 6 dam (60 m) for synoptic upper-air analysis.
        z500_dam = gh500_m / 10.0
        z_sub, z_lats, z_lons = downsample_global_grid(z500_dam, step_deg=1.5)
        z_sm = smooth_periodic(z_sub[:, :-1], passes=1)
        z_wrap = np.concatenate([z_sm, z_sm[:, :1]], axis=1)
        zmin = max(480.0, float(np.nanmin(z_wrap)))
        zmax = min(612.0, float(np.nanmax(z_wrap)))
        z_feats = []
        for lvl in range(int(math.ceil(zmin / 6.0)) * 6, int(math.floor(zmax / 6.0)) * 6 + 1, 6):
            for coords in contour_level_global(z_wrap, float(lvl), z_lats, z_lons):
                z_feats.append({
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {"dam": lvl},
                })
        out_obj["z500"] = {"type": "FeatureCollection", "features": z_feats}
    return out_obj


def geo_distance_deg(a: dict, b: dict) -> float:
    dlon = ((b["lon"] - a["lon"] + 180.0) % 360.0) - 180.0
    dlat = b["lat"] - a["lat"]
    cos_lat = math.cos(math.radians(0.5 * (a["lat"] + b["lat"])))
    return math.hypot(dlat, dlon * cos_lat)


def build_global_tracks(step_centres: list[tuple[int, str, list[dict]]]) -> list[dict]:
    """
    Link L/H centres into synoptic tracks across the full 10-day forecast with regional quotas
    so Mediterranean & Middle East lows/highs are NEVER crowded out by deep Southern Ocean lows.
    """
    tracks: list[dict] = []
    for step, valid_iso, centres in step_centres:
        claimed: set[int] = set()
        candidates = []
        for t_idx, tr in enumerate(tracks):
            dt_h = step - tr["lastStep"]
            if dt_h <= 0 or dt_h > 9:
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

    def in_med_mena(tr: dict) -> bool:
        return any(12.0 <= pt["lat"] <= 52.0 and -15.0 <= pt["lon"] <= 68.0 for pt in tr["points"])

    valid_tracks: list[dict] = []
    for tr in tracks:
        pts = tr["points"]
        span = pts[-1]["step"] - pts[0]["step"]
        moved = geo_distance_deg(pts[0], pts[-1])
        if span >= 12 and moved >= 1.5 and len(pts) >= 4:
            if any(abs(pts[k]["lon"] - pts[k - 1]["lon"]) > 120.0 for k in range(1, len(pts))):
                continue
            valid_tracks.append({"kind": tr["kind"], "points": pts})

    valid_tracks.sort(key=track_strength, reverse=True)
    # Regional quota: guarantee top 25 globally + up to 20 in Mediterranean/Middle East + 30 balanced NH/SH.
    selected: list[dict] = []
    seen_ids: set[int] = set()

    for idx, tr in enumerate(valid_tracks):
        if len(selected) >= 25:
            break
        selected.append({**tr, "tier": "major"})
        seen_ids.add(idx)

    med_added = 0
    for idx, tr in enumerate(valid_tracks):
        if idx in seen_ids or not in_med_mena(tr):
            continue
        selected.append({**tr, "tier": "regional"})
        seen_ids.add(idx)
        med_added += 1
        if med_added >= 20:
            break

    for idx, tr in enumerate(valid_tracks):
        if idx in seen_ids:
            continue
        selected.append({**tr, "tier": "regional"})
        seen_ids.add(idx)
        if len(selected) >= 75:
            break

    return selected


# ---------------------------------------------------------------- NOAA GFS 0.25° (AWS S3)

def gfs_idx_url(run: dt.datetime, step: int, product: str = "pgrb2.0p25") -> str:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    return f"{GFS_BASE}/gfs.{day}/{hh}/atmos/gfs.t{hh}z.{product}.f{step:03d}.idx"


def gfs_find_run(now: dt.datetime, max_step: int = 270) -> dt.datetime | None:
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    probe_end = min(270, max_step)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        try:
            fetch(gfs_idx_url(run, probe_end), timeout=20, retries=2)
            fetch(gfs_idx_url(run, 0), timeout=20, retries=2)
            return run
        except Exception:
            continue
    return None


def _gfs_byte_ranges(lines: list[str], patterns: dict[str, tuple[str, str, str | None]]) -> dict[str, tuple[int, int | None]]:
    """
    Match GFS .idx lines:
      idx_num:byte_offset:d=YYYYMMDDHH:VAR:LEVEL:FCST:...
    patterns[key] = (var_exact, level_substr, fcst_substr_or_None)
    """
    parsed: list[tuple[int, str, str, str, int | None]] = []
    for idx, line in enumerate(lines):
        parts = line.split(":")
        if len(parts) < 6:
            continue
        try:
            start_b = int(parts[1])
        except ValueError:
            continue
        end_b: int | None = None
        for nxt in lines[idx + 1 :]:
            np_parts = nxt.split(":")
            if len(np_parts) >= 2:
                try:
                    end_b = int(np_parts[1]) - 1
                    break
                except ValueError:
                    pass
        parsed.append((start_b, parts[3], parts[4], parts[5], end_b))

    found: dict[str, tuple[int, int | None]] = {}
    for key, (var_name, level_sub, fcst_sub) in patterns.items():
        for start_b, v, lvl, fcst, end_b in parsed:
            if v != var_name or level_sub not in lvl:
                continue
            if fcst_sub == "!ave" and ("ave" in fcst or "acc" in fcst):
                continue
            if fcst_sub and fcst_sub != "!ave" and fcst_sub not in fcst:
                continue
            found[key] = (start_b, end_b)
            break
    return found


def _gfs_find_apcp6(lines: list[str], step: int) -> tuple[int, int | None] | None:
    """Find 6-hour (or 3-hour at f003) APCP surface accumulation byte range."""
    best: tuple[int, int | None] | None = None
    best_span = 999
    for idx, line in enumerate(lines):
        parts = line.split(":")
        if len(parts) < 6 or parts[3] != "APCP" or parts[4] != "surface":
            continue
        m = re.search(r"(\d+)-(\d+)\s+hour\s+acc", parts[5])
        if not m:
            continue
        span = int(m.group(2)) - int(m.group(1))
        if span <= 0 or span > 6:
            continue
        start_b = int(parts[1])
        end_b: int | None = None
        for nxt in lines[idx + 1 :]:
            np_parts = nxt.split(":")
            if len(np_parts) >= 2:
                try:
                    end_b = int(np_parts[1]) - 1
                    break
                except ValueError:
                    pass
        if span == 6:
            return (start_b, end_b)
        if span < best_span:
            best_span = span
            best = (start_b, end_b)
    return best


def gfs_fetch_step(run: dt.datetime, step: int) -> dict[str, np.ndarray]:
    """Fetch GFS 0.25° surface, upper-air, visibility/fog, gusts, precip type, and DUVB via HTTP Range."""
    out: dict[str, np.ndarray] = {}
    idx_url = gfs_idx_url(run, step, "pgrb2.0p25")
    grib_url = idx_url[:-4]
    try:
        lines = fetch(idx_url, timeout=25, retries=2).decode("utf-8", errors="replace").splitlines()
    except Exception as exc:
        print(f"warning: GFS idx f{step:03d} failed: {exc}", file=sys.stderr)
        return out

    patterns: dict[str, tuple[str, str, str | None]] = {
        "t2m": ("TMP", "2 m above ground", None),
        "rh": ("RH", "2 m above ground", None),
        "tcc": ("TCDC", "entire atmosphere", "!ave"),
        "u10": ("UGRD", "10 m above ground", None),
        "v10": ("VGRD", "10 m above ground", None),
        "msl": ("PRMSL", "mean sea level", None),
        "cape": ("CAPE", "surface", None),
        "gust": ("GUST", "surface", None),
        "vis": ("VIS", "surface", None),
        "crain": ("CRAIN", "surface", "!ave"),
        "csnow": ("CSNOW", "surface", "!ave"),
        "cicep": ("CICEP", "surface", "!ave"),
        "cfrzr": ("CFRZR", "surface", "!ave"),
        "gh500": ("HGT", "500 mb", None),
        "t850": ("TMP", "850 mb", None),
        "u850": ("UGRD", "850 mb", None),
        "v850": ("VGRD", "850 mb", None),
        "u250": ("UGRD", "250 mb", None),
        "v250": ("VGRD", "250 mb", None),
    }
    ranges = _gfs_byte_ranges(lines, patterns)
    if "tcc" not in ranges:
        fallback_tcc = _gfs_byte_ranges(lines, {"tcc": ("TCDC", "entire atmosphere", None)})
        ranges.update(fallback_tcc)
    if step > 0:
        apcp = _gfs_find_apcp6(lines, step)
        if apcp is not None:
            ranges["apcp"] = apcp

    def grab_range(url: str, br: tuple[int, int | None]) -> np.ndarray | None:
        s_b, e_b = br
        hdr = {"Range": f"bytes={s_b}-{e_b}" if e_b is not None else f"bytes={s_b}-"}
        try:
            return decode(fetch(url, hdr, timeout=45, retries=2))
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=6) as subpool:
        futs = {k: subpool.submit(grab_range, grib_url, br) for k, br in ranges.items()}

        # Also grab DUVB & CDUVB from pgrb2b.0p25 for hourly cloud-adjusted UV.
        b_futs: dict[str, object] = {}
        if step > 0:
            idx_b_url = gfs_idx_url(run, step, "pgrb2b.0p25")
            grib_b_url = idx_b_url[:-4]
            try:
                lines_b = fetch(idx_b_url, timeout=20, retries=2).decode("utf-8", errors="replace").splitlines()
                uv_ranges = _gfs_byte_ranges(
                    lines_b,
                    {"duvb": ("DUVB", "surface", None), "cduvb": ("CDUVB", "surface", None)},
                )
                for k, br in uv_ranges.items():
                    b_futs[k] = subpool.submit(grab_range, grib_b_url, br)
            except Exception:
                pass

        for k, fut in futs.items():
            val = fut.result()
            if val is not None:
                out[k] = val
        for k, fut in b_futs.items():
            val = fut.result()  # type: ignore[attr-defined]
            if val is not None:
                out[k] = val
    return out


# ---------------------------------------------------------------- DWD ICON-EU (7 km Europe/Med/Jordan nest)

def icon_eu_find_run(now: dt.datetime) -> dt.datetime | None:
    """Newest complete 00/06/12/18 UTC DWD ICON-EU run (0..120h, covers Jordan & East Med at 7 km)."""
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        run_tag = urllib.parse.quote(run.strftime("%Y-%m-%dT%H:00"), safe="")
        try:
            fetch(f"{DWD_ICON_EU_BASE}/T_2M/r/{run_tag}/s/PT120H00M.grib2", {"Range": "bytes=0-127"}, timeout=15, retries=1)
            fetch(f"{DWD_ICON_EU_BASE}/T_2M/r/{run_tag}/s/PT000H00M.grib2", {"Range": "bytes=0-127"}, timeout=15, retries=1)
            return run
        except Exception:
            continue
    return None


def resample_regional_into_global(
    reg: np.ndarray,
    lat_min: float,
    lat_max: float,
    lon_min: float,
    lon_max: float,
    fallback: np.ndarray,
    feather_deg: float = 2.0,
) -> np.ndarray:
    """Resample north→south regional grid (e.g. ICON-EU) into 721×1440 global grid with smooth 2° edge blend."""
    out = fallback.astype(np.float32, copy=True)
    nj_r, ni_r = reg.shape
    lats_g = 90.0 - 0.25 * np.arange(721, dtype=np.float32)
    lons_g = -180.0 + 0.25 * np.arange(1440, dtype=np.float32)

    row_idx = np.nonzero((lats_g >= lat_min) & (lats_g <= lat_max))[0]
    col_idx = np.nonzero((lons_g >= lon_min) & (lons_g <= lon_max))[0]
    if len(row_idx) == 0 or len(col_idx) == 0:
        return out

    sub_lats = lats_g[row_idx]
    sub_lons = lons_g[col_idx]
    dlat_r = (lat_max - lat_min) / max(1, nj_r - 1)
    dlon_r = (lon_max - lon_min) / max(1, ni_r - 1)

    fi = np.clip((lat_max - sub_lats) / dlat_r, 0.0, nj_r - 1.0)
    i0 = np.clip(np.floor(fi).astype(np.int32), 0, nj_r - 2)
    di = (fi - i0)[:, None]
    fj = np.clip((sub_lons - lon_min) / dlon_r, 0.0, ni_r - 1.0)
    j0 = np.clip(np.floor(fj).astype(np.int32), 0, ni_r - 2)
    dj = (fj - j0)[None, :]

    sampled = (
        reg[i0][:, j0] * (1.0 - dj) * (1.0 - di)
        + reg[i0][:, j0 + 1] * dj * (1.0 - di)
        + reg[i0 + 1][:, j0] * (1.0 - dj) * di
        + reg[i0 + 1][:, j0 + 1] * dj * di
    )

    edge_lat = np.minimum(sub_lats - lat_min, lat_max - sub_lats)[:, None]
    edge_lon = np.minimum(sub_lons - lon_min, lon_max - sub_lons)[None, :]
    w = np.clip(np.minimum(edge_lat, edge_lon) / feather_deg, 0.0, 1.0).astype(np.float32)
    valid = np.isfinite(sampled)
    w = np.where(valid, w, 0.0)
    clean_s = np.where(valid, sampled, 0.0)

    target = out[np.ix_(row_idx, col_idx)]
    out[np.ix_(row_idx, col_idx)] = clean_s * w + target * (1.0 - w)
    return out


def icon_eu_build_grid_map(run: dt.datetime) -> dict | None:
    """
    Download DWD ICON-EU cell coordinates (CLAT/CLON) once per run and build a fast
    cell→0.25° (721×1440) global lookup table with a smooth 2° (8-pixel) feathered border.
    """
    run_tag = urllib.parse.quote(run.strftime("%Y-%m-%dT%H:00"), safe="")
    try:
        raw_lat = fetch(f"{DWD_ICON_EU_BASE}/CLAT/r/{run_tag}/s/PT000H00M.grib2", timeout=30, retries=2)
        raw_lon = fetch(f"{DWD_ICON_EU_BASE}/CLON/r/{run_tag}/s/PT000H00M.grib2", timeout=30, retries=2)
        clat = decode_1d_grib(raw_lat)
        clon = decode_1d_grib(raw_lon)
    except Exception as exc:
        print(f"warning: ICON-EU CLAT/CLON failed: {exc}", file=sys.stderr)
        return None
    if clat.size == 0 or clat.size != clon.size:
        return None
    # Guard radians vs degrees.
    if float(np.nanmax(np.abs(clat))) <= 2.0:
        clat = np.degrees(clat).astype(np.float32)
        clon = np.degrees(clon).astype(np.float32)
    valid = np.isfinite(clat) & np.isfinite(clon) & (clat >= -90.0) & (clat <= 90.0)
    rows = np.clip(np.rint((90.0 - clat) * 4.0).astype(np.int32), 0, 720)
    cols = (np.rint(((clon + 180.0) % 360.0) * 4.0).astype(np.int32)) % 1440
    flat_idx = rows * 1440 + cols

    counts = np.bincount(flat_idx[valid], minlength=721 * 1440).reshape(721, 1440)
    inside = counts > 0
    # Pure-NumPy 8-pixel (~2°) inward distance feather for seamless blending into global grids.
    d = np.where(inside, 8.0, 0.0).astype(np.float32)
    for _ in range(8):
        up = np.pad(d[:-1, :], ((1, 0), (0, 0)), constant_values=0.0)
        dn = np.pad(d[1:, :], ((0, 1), (0, 0)), constant_values=0.0)
        lt = np.roll(d, 1, axis=1)
        rt = np.roll(d, -1, axis=1)
        d = np.where(inside, np.minimum(d, np.minimum(np.minimum(up, dn), np.minimum(lt, rt)) + 1.0), 0.0)
    weight = np.clip(d / 8.0, 0.0, 1.0).astype(np.float32)
    v_lon = clon[valid]
    v_lat = clat[valid]
    bounds = [
        round(float(np.min(v_lon)), 2),
        round(float(np.min(v_lat)), 2),
        round(float(np.max(v_lon)), 2),
        round(float(np.max(v_lat)), 2),
    ]
    print(f"ICON-EU grid map ready: {int(valid.sum())} cells -> {int(inside.sum())} 0.25° pixels bounds={bounds}")
    return {"valid": valid, "flat_idx": flat_idx, "weight": weight, "size": clat.size, "bounds": bounds}


def project_icon_eu_to_global(grid_map: dict, vals: np.ndarray, fallback: np.ndarray) -> np.ndarray:
    """Area-average 1D ICON-EU (~7 km) cell values onto the 721×1440 global grid with 2° feather."""
    if vals.size != grid_map["size"]:
        return fallback.astype(np.float32, copy=True)
    valid = grid_map["valid"] & np.isfinite(vals)
    idx = grid_map["flat_idx"][valid]
    w_vals = vals[valid].astype(np.float64)
    sums = np.bincount(idx, weights=w_vals, minlength=721 * 1440).reshape(721, 1440)
    cnts = np.bincount(idx, minlength=721 * 1440).reshape(721, 1440)
    has = cnts > 0
    mean_g = np.where(has, sums / np.maximum(cnts, 1), 0.0).astype(np.float32)
    w = np.where(has, grid_map["weight"], 0.0).astype(np.float32)
    return (mean_g * w + fallback.astype(np.float32) * (1.0 - w)).astype(np.float32)


def icon_eu_fetch_step(run: dt.datetime, step: int) -> dict[str, np.ndarray]:
    """Fetch DWD ICON-EU 0.0625° (~7 km) icosahedral surface parameters for `step` (0..120h)."""
    if step < 0 or step > 120:
        return {}
    if step > 78 and step % 3 != 0:
        return {}
    run_tag = urllib.parse.quote(run.strftime("%Y-%m-%dT%H:00"), safe="")
    step_file = f"PT{step:03d}H00M.grib2"
    params = ["T_2M", "RELHUM_2M", "CLCT", "TOT_PREC", "U_10M", "V_10M", "PMSL"]

    def grab(p: str) -> np.ndarray | None:
        url = f"{DWD_ICON_EU_BASE}/{p}/r/{run_tag}/s/{step_file}"
        try:
            raw = fetch(url, timeout=30, retries=2)
            return decode_1d_grib(raw)
        except Exception:
            return None

    out: dict[str, np.ndarray] = {}
    with ThreadPoolExecutor(max_workers=4) as subpool:
        futs = {p: subpool.submit(grab, p) for p in params}
        for p, fut in futs.items():
            res = fut.result()
            if res is not None:
                out[p] = res
    return out


# ---------------------------------------------------------------- GEFS global dust & aerosols (0.25°)

def gefs_idx_url(run: dt.datetime, step: int) -> str:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    return f"{GEFS_BASE}/gefs.{day}/{hh}/chem/pgrb2ap25/gefs.chem.t{hh}z.a2d_0p25.f{step:03d}.grib2.idx"


def gefs_find_run(now: dt.datetime) -> dt.datetime | None:
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        try:
            fetch(gefs_idx_url(run, 72), timeout=20, retries=2)
            fetch(gefs_idx_url(run, 0), timeout=20, retries=2)
            return run
        except Exception:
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


def gefs_fetch_aerosols_step(run: dt.datetime, step: int) -> tuple[np.ndarray | None, np.ndarray | None]:
    if step > 120:
        return None, None
    idx_u = gefs_idx_url(run, step)
    try:
        lines = fetch(idx_u, timeout=25, retries=2).decode("utf-8", errors="replace").splitlines()
    except Exception:
        return None, None
    grib_u = idx_u[:-4]

    def grab(aerosol_key: str) -> np.ndarray | None:
        br = _gefs_find_range(lines, aerosol_key)
        if br is None:
            return None
        start_byte, end_byte = br
        range_hdr = f"bytes={start_byte}-{end_byte}" if end_byte is not None else f"bytes={start_byte}-"
        try:
            grib = fetch(grib_u, {"Range": range_hdr}, timeout=45, retries=2)
            return np.maximum(0.0, np.nan_to_num(decode(grib), nan=0.0))
        except Exception:
            return None

    return grab("Dust dry"), grab("Total aerosol")


# ---------------------------------------------------------------- Hourly cloud-adjusted global UV

def _decode_tiled_f64_tiff(raw: bytes) -> np.ndarray:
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
    days: dict[str, np.ndarray] = {}
    try:
        desc_url = f"{DWD_WCS}?service=WCS&version=2.0.1&request=DescribeCoverage&coverageId=dwd__UVI_Global_CL"
        xml = fetch(desc_url, timeout=45, retries=2).decode("utf-8", errors="replace")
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
                raw = fetch(cov_url, timeout=60, retries=2)
                arr = decode_uv_geotiff(raw)
                valid_frac = float(np.mean(np.isfinite(arr) & (arr >= 0.0)))
                if valid_frac < 0.65:
                    continue
                days[day_str] = resample_uv_to_ecmwf(arr)
            except Exception as exc:
                print(f"warning: DWD UV {day_str} failed: {exc}", file=sys.stderr)
    except Exception as exc:
        print(f"warning: DWD WCS UV discovery failed: {exc}", file=sys.stderr)
    return days


_GLOBAL_LATS = 90.0 - 0.25 * np.arange(721, dtype=np.float32)
_GLOBAL_LONS = -180.0 + 0.25 * np.arange(1440, dtype=np.float32)
_SIN_GLAT = np.sin(np.radians(_GLOBAL_LATS)).astype(np.float32)
_COS_GLAT = np.cos(np.radians(_GLOBAL_LATS)).astype(np.float32)


def compute_hourly_uv(
    valid_dt: dt.datetime,
    tcc_pct: np.ndarray,
    uv_clear_noon: np.ndarray | None,
    gfs_duvb: np.ndarray | None,
    gfs_cduvb: np.ndarray | None,
) -> np.ndarray:
    """
    Instantaneous cloud-adjusted UV Index at `valid_dt` on the 721×1440 global grid:
      - Strictly 0.0 everywhere the sun is at or below the horizon (nighttime!).
      - Follows CIE solar-elevation power curve (sin_elev / sin_noon)^1.25 through the day.
      - Attenuated by GFS DUVB/CDUVB cloud ratio when available, else ECMWF cloud cover.
      - Works across the entire 10-day forecast horizon without clamping at +72h.
    """
    doy = (valid_dt - dt.datetime(valid_dt.year, 1, 1, tzinfo=dt.timezone.utc)).total_seconds() / 86400.0 + 1.0
    decl_deg = -23.44 * math.cos(2.0 * math.pi * (doy + 10.0) / 365.0)
    decl = math.radians(decl_deg)
    hour_rad = np.radians((valid_dt.hour + valid_dt.minute / 60.0 - 12.0) * 15.0 + _GLOBAL_LONS)
    sin_elev = _SIN_GLAT[:, None] * math.sin(decl) + _COS_GLAT[:, None] * math.cos(decl) * np.cos(hour_rad)[None, :]
    day_mask = sin_elev > 0.0

    # Cloud attenuation factor (0.15 .. 1.0).
    tcc_frac = np.clip(np.nan_to_num(tcc_pct, nan=0.0) / 100.0, 0.0, 1.0)
    tcc_att = (1.0 - 0.70 * np.power(tcc_frac, 2.5)).astype(np.float32)
    if gfs_duvb is not None and gfs_cduvb is not None and gfs_duvb.shape == (721, 1440):
        ratio = np.clip(gfs_duvb / np.maximum(gfs_cduvb, 0.05), 0.15, 1.0).astype(np.float32)
        cloud_factor = np.where(gfs_cduvb > 0.08, ratio, tcc_att)
    else:
        cloud_factor = tcc_att

    if uv_clear_noon is not None and uv_clear_noon.shape == (721, 1440):
        sin_noon = np.maximum(0.05, np.cos(np.radians(_GLOBAL_LATS - decl_deg)))[:, None].astype(np.float32)
        diurnal = np.power(np.clip(sin_elev / sin_noon, 0.0, 1.0), 1.25).astype(np.float32)
        uv = uv_clear_noon * diurnal * cloud_factor
    elif gfs_duvb is not None and gfs_duvb.shape == (721, 1440):
        # Fallback directly from GFS UV-B downward flux (W/m² → UV index).
        uv = np.maximum(0.0, gfs_duvb) * 4.5
    else:
        # Astronomical clear-sky fallback × cloud attenuation.
        uv = 13.0 * np.power(np.maximum(0.0, sin_elev), 1.35) * cloud_factor

    return np.where(day_mask, np.clip(uv, 0.0, UV_MAX), 0.0).astype(np.float32)


# ---------------------------------------------------------------- Static radar coverage GeoJSON

def build_radar_coverage_geojson(out_dir: str) -> str | None:
    """
    Build a compact GeoJSON FeatureCollection of active global weather radar coverage discs
    from RainViewer's open-source weather-radar-database (0 visitor API requests).
    """
    try:
        raw = fetch(RADAR_DB_URL, timeout=30, retries=2)
        stations = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        print(f"warning: radar DB fetch failed: {exc}", file=sys.stderr)
        return None

    features = []
    n_pts = 18
    angles = [2.0 * math.pi * k / n_pts for k in range(n_pts)]
    for st in stations:
        if st.get("status") != 1:
            continue
        lat = st.get("latitude")
        lon = st.get("longitude")
        rng_km = st.get("max_range") or 220
        if not (isinstance(lat, (int, float)) and isinstance(lon, (int, float))):
            continue
        if abs(lat) > 78:
            continue
        r_km = max(80.0, min(320.0, float(rng_km)))
        dlat = r_km / 111.32
        cos_lat = max(0.2, math.cos(math.radians(lat)))
        dlon = r_km / (111.32 * cos_lat)
        # Skip circles crossing antimeridian cleanly by clamping longitude.
        ring = []
        for ang in angles:
            p_lat = max(-84.0, min(84.0, lat + dlat * math.sin(ang)))
            p_lon = max(-179.9, min(179.9, lon + dlon * math.cos(ang)))
            ring.append([round(p_lon, 2), round(p_lat, 2)])
        ring.append(ring[0])
        features.append({
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"r": int(round(r_km))},
        })

    name = "radar_coverage.json"
    out_path = os.path.join(out_dir, name)
    with open(out_path, "w") as handle:
        json.dump({"type": "FeatureCollection", "features": features}, handle, separators=(",", ":"))
    print(f"radar_coverage: {len(features)} active radars ({os.path.getsize(out_path) // 1024}KB)")
    return name


def build_radar_coverage_mask(out_dir: str) -> str | None:
    """
    Build a pixel-exact global Web Mercator radar coverage mask PNG (`2048×2048`) directly from
    RainViewer's free `v2/coverage` zoom-3 tiles (64 tiles fetched once in CI = 0 visitor API calls).
      - Inside radar coverage (`alpha < 128`): 100% transparent (clear = no rain).
      - Coverage perimeter (2 px edge): bright cyan `#38bdf8`.
      - Outside radar coverage (`alpha >= 128`): semi-transparent slate-navy + 45° diagonal hatch.
    """
    zoom = 3
    grid_n = 1 << zoom
    tile_sz = 256
    dim = grid_n * tile_sz
    alpha_mask = np.full((dim, dim), 255, dtype=np.uint8)
    ok_tiles = 0

    def grab(tx: int, ty: int) -> tuple[int, int, np.ndarray | None]:
        url = f"https://tilecache.rainviewer.com/v2/coverage/0/{tile_sz}/{zoom}/{tx}/{ty}/0/0_0.png"
        try:
            raw = fetch(url, timeout=20, retries=2)
            im = Image.open(io.BytesIO(raw)).convert("RGBA")
            if im.size != (tile_sz, tile_sz):
                im = im.resize((tile_sz, tile_sz), Image.Resampling.NEAREST)
            return tx, ty, np.array(im, dtype=np.uint8)[:, :, 3]
        except Exception:
            return tx, ty, None

    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(grab, tx, ty) for ty in range(grid_n) for tx in range(grid_n)]
        for fut in futs:
            tx, ty, a = fut.result()
            if a is not None:
                alpha_mask[ty * tile_sz : (ty + 1) * tile_sz, tx * tile_sz : (tx + 1) * tile_sz] = a
                ok_tiles += 1

    if ok_tiles < 32:
        print(f"warning: radar coverage mask skipped (only {ok_tiles}/64 tiles loaded)", file=sys.stderr)
        return None

    uncovered = alpha_mask >= 128
    covered = ~uncovered

    # Detect 2 px boundary right outside covered regions (pure NumPy shifts, zero scipy needed).
    near_cov = np.zeros_like(covered)
    for dy in (-2, -1, 0, 1, 2):
        for dx in (-2, -1, 0, 1, 2):
            if dx == 0 and dy == 0:
                continue
            shifted = np.roll(covered, shift=dx, axis=1)
            if dy > 0:
                shifted_y = np.pad(shifted[:-dy, :], ((dy, 0), (0, 0)), constant_values=False)
            elif dy < 0:
                shifted_y = np.pad(shifted[-dy:, :], ((0, -dy), (0, 0)), constant_values=False)
            else:
                shifted_y = shifted
            near_cov |= shifted_y
    border = uncovered & near_cov

    yy, xx = np.indices((dim, dim), dtype=np.int32)
    stripe = ((xx + yy) % 10) < 3

    rgba = np.zeros((dim, dim, 4), dtype=np.uint8)
    # Uncovered base tint (soft translucent slate-blue — never pitch black)
    rgba[uncovered] = (22, 44, 74, 96)
    # Bold 45° diagonal hatch stripes over uncovered areas
    rgba[uncovered & stripe] = (218, 228, 240, 205)
    # Bright cyan perimeter separating covered from uncovered
    rgba[border] = (56, 189, 248, 240)

    name = "radar_coverage_mask.png"
    out_path = os.path.join(out_dir, name)
    Image.fromarray(rgba, mode="RGBA").save(out_path, optimize=True, compress_level=9)
    print(f"radar_coverage_mask: {ok_tiles}/64 tiles ({os.path.getsize(out_path) // 1024}KB)")
    return name


# ---------------------------------------------------------------- Pre-composited 5-satellite global mosaic

SAT_ORDER = ["goesWest", "goesEast", "mtg", "iodc", "himawari"]
SAT_LONS = {"goesWest": -137.2, "goesEast": -75.2, "mtg": 0.0, "iodc": 45.5, "himawari": 140.7}
SAT_SEAMS = [-106.0, -45.0, 62.0, 92.0, 180.0]
SAT_FEATHER = 4.0
SAT_LIMB_FULL = 74.0
SAT_LIMB_ZERO = 78.0


def _wrap_lon(lon: float) -> float:
    return ((lon + 180.0) % 360.0) - 180.0


def _tile_lat(row: int, n: int) -> float:
    return math.degrees(math.atan(math.sinh(math.pi * (1.0 - (2.0 * row) / n))))


def _has_cyan_stripe(rgba: np.ndarray) -> bool:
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
        txt = fetch(url, timeout=30, retries=2).decode("utf-8", errors="replace")
        m = re.search(r'<Dimension[^>]*name="time"[^>]*default="([^"]+)"', txt)
        return m.group(1) if m else None
    except Exception:
        return None


def _eum_canvas(layer: str, time_iso: str, x0_col: int, width_px: int) -> np.ndarray | None:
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
            raw = fetch(url, timeout=90, retries=2)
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
    start = (now - dt.timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    dom_url = (
        f"{GIBS_BASE}/wmts.cgi?SERVICE=WMTS&REQUEST=DescribeDomains&VERSION=1.0.0"
        f"&LAYER={layer}&TILEMATRIXSET=GoogleMapsCompatible_Level7&TIME={start}/{end}"
    )
    try:
        txt = fetch(dom_url, timeout=30, retries=2).decode("utf-8", errors="replace")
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
            raw = fetch(url, timeout=25, retries=2)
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
        items = json.loads(fetch(f"{JMA_BASE}/targetTimes_fd.json", timeout=30, retries=2).decode("utf-8"))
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
            raw = fetch(url, timeout=25, retries=2)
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

    solar: dict[str, tuple[float, np.ndarray]] = {k: _solar_params(t_iso, lon) for k, t_iso in times.items()}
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
        warm_diff = cr - cb
        sat_w = np.clip((0.28 - sat) / 0.12, 0.0, 1.0)
        warm_w = np.clip((28.0 - np.maximum(0.0, warm_diff)) / 14.0, 0.0, 1.0)
        bright = np.clip((mx - 0.34) / 0.38, 0.0, 1.0)
        c_amt = np.where((sat >= 0.28) | (warm_diff >= 28.0) | (mx <= 0.34), 0.0, bright * sat_w * warm_w)
        cloud_base = c_amt * np.clip((sun + 6.0) / 9.0, 0.0, 1.0)
        blue = np.where((cb - cr > 35.0) & (cb > 130.0), np.clip((cb - 120.0) / 110.0, 0.0, 1.0), 0.0)
        cloud_base = np.where(sun < -3.0, np.maximum(cloud_base, blue * np.clip((-3.0 - sun) / 5.0, 0.0, 1.0)), cloud_base)
        cloud_base = np.where(ir_weight > 0.001, np.maximum(cloud_base, ir_cloud_sum / np.maximum(ir_weight, 1e-6)), cloud_base)
        cloud = cloud_base * np.minimum(1.0, a_acc)
        show_c = has_a & (cloud >= 0.05)
        edge_fade = np.clip((cloud - 0.05) / 0.10, 0.0, 1.0)
        cld_out[y0:y1, :, 0] = np.where(show_c, np.clip(np.rint(212.0 - 122.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 1] = np.where(show_c, np.clip(np.rint(218.0 - 120.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 2] = np.where(show_c, np.clip(np.rint(230.0 - 110.0 * cloud), 0, 255), 0).astype(np.uint8)
        cld_out[y0:y1, :, 3] = np.where(show_c, np.clip(np.rint((92.0 + 150.0 * cloud) * edge_fade), 0, 255), 0).astype(np.uint8)

    pic_name = "sat_world.webp"
    cld_name = "sat_clouds_world.webp"
    Image.fromarray(pic_out, mode="RGBA").save(os.path.join(out_dir, pic_name), format="WEBP", quality=84, method=4)
    Image.fromarray(cld_out, mode="RGBA").save(os.path.join(out_dir, cld_name), format="WEBP", quality=84, method=4)
    return {
        "picture": pic_name,
        "clouds": cld_name,
        "updatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "times": times,
    }


# ---------------------------------------------------------------- Main

def _mean_arrays(items: list[np.ndarray | None]) -> np.ndarray | None:
    valid = [a for a in items if a is not None]
    if not valid:
        return None
    if len(valid) == 1:
        return valid[0]
    stack = np.stack(valid, axis=0)
    return np.nanmean(stack, axis=0).astype(np.float32)


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    out = sys.argv[1]
    previous = None
    previous_dir = None
    force = "--force" in sys.argv
    max_step = 270
    if "--steps-max" in sys.argv:
        max_step = int(sys.argv[sys.argv.index("--steps-max") + 1])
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
    run, stream, steps = newest_complete_run(now, max_step=max_step)
    run_iso = run.strftime("%Y-%m-%dT%H:%M:%SZ")

    if not force and previous and previous.get("run") == run_iso and previous.get("fieldsVersion") == FIELDS_VERSION:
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
    print(f"ECMWF run: {run_iso} ({stream}, {len(steps)} steps up to +{steps[-1]}h)")

    gfs_run = gfs_find_run(now, max_step=steps[-1])
    gfs_run_iso = gfs_run.strftime("%Y-%m-%dT%H:%M:%SZ") if gfs_run else None
    print(f"GFS run: {gfs_run_iso or 'unavailable'}")

    icon_run = icon_eu_find_run(now)
    icon_run_iso = icon_run.strftime("%Y-%m-%dT%H:%M:%SZ") if icon_run else None
    print(f"ICON-EU run: {icon_run_iso or 'unavailable'}")
    icon_grid_map = icon_eu_build_grid_map(icon_run) if icon_run is not None else None

    gefs_run = gefs_find_run(now)
    gefs_run_iso = gefs_run.strftime("%Y-%m-%dT%H:%M:%SZ") if gefs_run else None
    print(f"GEFS aerosols run: {gefs_run_iso or 'unavailable'}")

    uv_days = fetch_dwd_uv_days()
    sorted_uv_days = sorted(uv_days.keys())
    print(f"DWD UV baseline days: {sorted_uv_days}")

    radar_cov_file = build_radar_coverage_geojson(out)
    radar_cov_mask = build_radar_coverage_mask(out)

    gefs_cache: dict[int, tuple[np.ndarray | None, np.ndarray | None]] = {}
    tp_history: dict[int, np.ndarray] = {}
    icon_tp_history: dict[int, np.ndarray] = {}
    prev_msl_half: dict[str, tuple[int, np.ndarray]] = {}
    frames: list[dict] = []
    ec_centres: list[tuple[int, str, list[dict]]] = []
    blend_centres: list[tuple[int, str, list[dict]]] = []
    gfs_centres: list[tuple[int, str, list[dict]]] = []
    icon_centres: list[tuple[int, str, list[dict]]] = []

    with ThreadPoolExecutor(max_workers=6) as pool:
        for step in steps:
            found = step_index(run, step, stream)
            if not found:
                raise SystemExit(f"ECMWF index missing for step {step}")
            grib_rel, ranges = found
            valid_dt = run + dt.timedelta(hours=step)
            valid = valid_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

            # Launch ECMWF, GFS, ICON-EU, and GEFS fetches in parallel for this step.
            ec_futs = {p: pool.submit(fetch_param, grib_rel, br) for p, br in ranges.items()}

            gfs_step = None
            gfs_fut = None
            if gfs_run is not None:
                raw_h = (valid_dt - gfs_run).total_seconds() / 3600.0
                if 0.0 <= raw_h <= 384.0:
                    gfs_step = int(round(raw_h / 3.0)) * 3
                    gfs_fut = pool.submit(gfs_fetch_step, gfs_run, gfs_step)

            icon_step = None
            icon_fut = None
            if icon_run is not None and icon_grid_map is not None:
                raw_ih = (valid_dt - icon_run).total_seconds() / 3600.0
                if 0.0 <= raw_ih <= 120.0:
                    icon_step = int(round(raw_ih / 3.0)) * 3
                    icon_fut = pool.submit(icon_eu_fetch_step, icon_run, icon_step)

            gefs_step = None
            gefs_fut = None
            if gefs_run is not None:
                raw_gh = (valid_dt - gefs_run).total_seconds() / 3600.0
                if 0.0 <= raw_gh <= 120.0:
                    gefs_step = int(round(raw_gh / 3.0)) * 3
                    if gefs_step not in gefs_cache:
                        gefs_fut = pool.submit(gefs_fetch_aerosols_step, gefs_run, gefs_step)

            ec = {p: fut.result() for p, fut in ec_futs.items()}
            gfs = gfs_fut.result() if gfs_fut is not None else {}
            icon_raw = icon_fut.result() if icon_fut is not None else {}
            if gefs_step is not None:
                if gefs_fut is not None:
                    gefs_cache[gefs_step] = gefs_fut.result()
                dust_aod, total_aod = gefs_cache.get(gefs_step, (None, None))
            else:
                dust_aod, total_aod = None, None

            if "tcc" not in ec:
                raise SystemExit(f"ECMWF tcc missing for step {step}")

            frame: dict = {"step": step, "valid": valid}

            # ---------------- ECMWF fields ----------------
            ec_tcc = np.nan_to_num(ec["tcc"], nan=0.0)
            if float(ec_tcc.max()) <= 1.0001:
                ec_tcc = ec_tcc * 100.0
            ec_t2m = (ec["2t"] - 273.15) if "2t" in ec else None
            ec_rh = None
            if ec_t2m is not None and "2d" in ec:
                td_c = ec["2d"] - 273.15
                ec_rh = np.clip(
                    100.0 * np.exp((17.625 * td_c) / (243.04 + td_c) - (17.625 * ec_t2m) / (243.04 + ec_t2m)),
                    0.0,
                    100.0,
                ).astype(np.float32)

            ec_rain6 = None
            if "tp" in ec:
                tp_mm = np.maximum(0.0, ec["tp"] * 1000.0)
                tp_history[step] = tp_mm
                if step >= 6 and (step - 6) in tp_history:
                    ec_rain6 = np.maximum(0.0, tp_mm - tp_history[step - 6])
                else:
                    ec_rain6 = tp_mm
                for old_k in list(tp_history.keys()):
                    if old_k < step - 9:
                        tp_history.pop(old_k, None)

            ec_u10 = ec.get("10u")
            ec_v10 = ec.get("10v")
            ec_wind = (np.hypot(ec_u10, ec_v10) * 1.943844).astype(np.float32) if (ec_u10 is not None and ec_v10 is not None) else None
            ec_cape = np.maximum(0.0, np.nan_to_num(ec["mucape"], nan=0.0)) if "mucape" in ec else None
            ec_gust = (np.maximum(0.0, np.nan_to_num(ec["10fg"], nan=0.0)) * 1.943844).astype(np.float32) if "10fg" in ec else None
            ec_t850 = (ec["t850"] - 273.15).astype(np.float32) if "t850" in ec else None
            ec_gh500 = ec.get("gh500")
            if ec_gh500 is not None and float(np.nanmax(ec_gh500)) > 20000.0:
                ec_gh500 = (ec_gh500 / 9.80665).astype(np.float32)
            ec_u250 = ec.get("u250")
            ec_v250 = ec.get("v250")
            ec_jet250 = (np.hypot(ec_u250, ec_v250) * 1.943844).astype(np.float32) if (ec_u250 is not None and ec_v250 is not None) else None
            ec_ptype = encode_ecmwf_ptype(ec["ptype"], ec_rain6) if "ptype" in ec else None

            # ---------------- GFS fields ----------------
            gfs_t2m = (gfs["t2m"] - 273.15).astype(np.float32) if "t2m" in gfs else None
            gfs_rh = np.clip(gfs["rh"], 0.0, 100.0).astype(np.float32) if "rh" in gfs else None
            gfs_tcc = np.clip(gfs["tcc"], 0.0, 100.0).astype(np.float32) if "tcc" in gfs else None
            gfs_rain6 = np.maximum(0.0, gfs["apcp"]).astype(np.float32) if "apcp" in gfs else None
            gfs_u10 = gfs.get("u10")
            gfs_v10 = gfs.get("v10")
            gfs_wind = (np.hypot(gfs_u10, gfs_v10) * 1.943844).astype(np.float32) if (gfs_u10 is not None and gfs_v10 is not None) else None
            gfs_cape = np.maximum(0.0, np.nan_to_num(gfs["cape"], nan=0.0)) if "cape" in gfs else None
            gfs_gust = (np.maximum(0.0, np.nan_to_num(gfs["gust"], nan=0.0)) * 1.943844).astype(np.float32) if "gust" in gfs else None
            gfs_vis = gfs.get("vis")
            gfs_t850 = (gfs["t850"] - 273.15).astype(np.float32) if "t850" in gfs else None
            gfs_gh500 = gfs.get("gh500")
            gfs_u250 = gfs.get("u250")
            gfs_v250 = gfs.get("v250")
            gfs_jet250 = (np.hypot(gfs_u250, gfs_v250) * 1.943844).astype(np.float32) if (gfs_u250 is not None and gfs_v250 is not None) else None
            gfs_ptype = encode_gfs_ptype(gfs.get("crain"), gfs.get("csnow"), gfs.get("cicep"), gfs.get("cfrzr"), gfs_rain6)

            # ---------------- ICON-EU (7 km nest over Jordan/East Med/Europe) ----------------
            icon_t2m = icon_rh = icon_tcc = icon_rain6 = icon_wind = icon_msl = None
            base_t2m = _mean_arrays([ec_t2m, gfs_t2m])
            base_rh = _mean_arrays([ec_rh, gfs_rh])
            base_tcc = _mean_arrays([ec_tcc, gfs_tcc])
            base_rain = _mean_arrays([ec_rain6, gfs_rain6])
            base_wind = _mean_arrays([ec_wind, gfs_wind])
            base_msl = _mean_arrays([ec.get("msl"), gfs.get("msl")])

            if icon_raw and icon_grid_map is not None:
                if "T_2M" in icon_raw and base_t2m is not None:
                    icon_t2m = project_icon_eu_to_global(icon_grid_map, icon_raw["T_2M"] - 273.15, base_t2m)
                if "RELHUM_2M" in icon_raw and base_rh is not None:
                    icon_rh = project_icon_eu_to_global(icon_grid_map, np.clip(icon_raw["RELHUM_2M"], 0.0, 100.0), base_rh)
                if "CLCT" in icon_raw and base_tcc is not None:
                    icon_tcc = project_icon_eu_to_global(icon_grid_map, np.clip(icon_raw["CLCT"], 0.0, 100.0), base_tcc)
                if "TOT_PREC" in icon_raw and base_rain is not None and icon_step is not None:
                    arr = np.maximum(0.0, icon_raw["TOT_PREC"])
                    icon_tp_history[icon_step] = arr
                    if icon_step >= 6 and (icon_step - 6) in icon_tp_history:
                        r6 = np.maximum(0.0, arr - icon_tp_history[icon_step - 6])
                    else:
                        r6 = arr
                    icon_rain6 = project_icon_eu_to_global(icon_grid_map, r6, base_rain)
                    for old_k in list(icon_tp_history.keys()):
                        if old_k < icon_step - 9:
                            icon_tp_history.pop(old_k, None)
                if "U_10M" in icon_raw and "V_10M" in icon_raw and base_wind is not None:
                    spd_i = (np.hypot(icon_raw["U_10M"], icon_raw["V_10M"]) * 1.943844).astype(np.float32)
                    icon_wind = project_icon_eu_to_global(icon_grid_map, spd_i, base_wind)
                if "PMSL" in icon_raw and base_msl is not None:
                    icon_msl = project_icon_eu_to_global(icon_grid_map, icon_raw["PMSL"], base_msl)

            # ---------------- True Multi-Model Blend (Consensus Mean!) ----------------
            blend_t2m = _mean_arrays([ec_t2m, gfs_t2m, icon_t2m])
            blend_rh = _mean_arrays([ec_rh, gfs_rh, icon_rh])
            blend_tcc = _mean_arrays([ec_tcc, gfs_tcc, icon_tcc])
            blend_rain6 = _mean_arrays([ec_rain6, gfs_rain6, icon_rain6])
            blend_wind = _mean_arrays([ec_wind, gfs_wind, icon_wind])
            blend_cape = _mean_arrays([ec_cape, gfs_cape])
            blend_msl = _mean_arrays([ec.get("msl"), gfs.get("msl"), icon_msl])
            blend_u10 = _mean_arrays([ec_u10, gfs_u10])
            blend_v10 = _mean_arrays([ec_v10, gfs_v10])
            blend_u850 = _mean_arrays([ec.get("u850"), gfs.get("u850")])
            blend_v850 = _mean_arrays([ec.get("v850"), gfs.get("v850")])
            blend_t850 = _mean_arrays([ec_t850, gfs_t850])
            blend_gh500 = _mean_arrays([ec_gh500, gfs_gh500])
            blend_jet250 = _mean_arrays([ec_jet250, gfs_jet250])
            blend_gust = _mean_arrays([ec_gust, gfs_gust])

            # ---------------- Save ECMWF full-res raw RGB grids (A, B, C, D, E) ----------------
            ga, gb = write_ab_grids(out, "grid_", step, ec_t2m, ec_rh, ec_tcc, ec_rain6, ec_wind, ec_cape, half_res=False)
            frame["gridA"] = ga
            frame["gridB"] = gb

            # Grid C: R = GEFS Dust AOD, G = Hourly Cloud-Adjusted UV (0 at night!), B = GEFS Total Aerosol AOD
            uv_clear_noon: np.ndarray | None = None
            if sorted_uv_days:
                t_day = valid_dt.strftime("%Y-%m-%d")
                uv_key = t_day if t_day in uv_days else (sorted_uv_days[0] if t_day < sorted_uv_days[0] else sorted_uv_days[-1])
                uv_clear_noon = uv_days[uv_key]
            uv_hourly = compute_hourly_uv(valid_dt, ec_tcc, uv_clear_noon, gfs.get("duvb"), gfs.get("cduvb"))
            zeros_full = np.zeros(ec_tcc.shape, dtype=np.uint8)
            r_c = (
                encode_u8(np.log1p(np.clip(np.nan_to_num(dust_aod, nan=0.0), 0.0, DUST_MAX) / DUST_SCALE) / DUST_LOG_DENOM)
                if dust_aod is not None and dust_aod.shape == ec_tcc.shape
                else zeros_full
            )
            g_c = encode_u8(uv_hourly / UV_MAX)
            b_c = (
                encode_u8(np.log1p(np.clip(np.nan_to_num(total_aod, nan=0.0), 0.0, DUST_MAX) / DUST_SCALE) / DUST_LOG_DENOM)
                if total_aod is not None and total_aod.shape == ec_tcc.shape
                else zeros_full
            )
            gc_name = f"grid_c_{step:03d}.png"
            save_rgb_png(r_c, g_c, b_c, os.path.join(out, gc_name))
            frame["gridC"] = gc_name
            frame["hasHourlyUv"] = True
            if dust_aod is not None and dust_aod.shape == ec_tcc.shape:
                frame["hasDust"] = True
            if total_aod is not None and total_aod.shape == ec_tcc.shape:
                frame["hasAerosol"] = True

            # Grid D (Upper-Air): R = 850 hPa Temp, G = 500 hPa Geopotential Height, B = 250 hPa Jet Stream
            r_d = encode_u8((ec_t850 - T850_MIN) / (T850_MAX - T850_MIN)) if ec_t850 is not None else zeros_full
            g_d = encode_u8((ec_gh500 - GH500_MIN) / (GH500_MAX - GH500_MIN)) if ec_gh500 is not None else zeros_full
            b_d = encode_u8(np.sqrt(np.clip(np.nan_to_num(ec_jet250, nan=0.0), 0.0, JET_MAX_KN) / JET_MAX_KN)) if ec_jet250 is not None else zeros_full
            gd_name = f"grid_d_{step:03d}.png"
            save_rgb_png(r_d, g_d, b_d, os.path.join(out, gd_name))
            frame["gridD"] = gd_name

            # Grid E (Hazards): R = 10m Wind Gusts, G = Precipitation Type, B = Fog/Visibility (GFS VIS)
            gust_src = ec_gust if ec_gust is not None else gfs_gust
            ptype_src = ec_ptype if ec_ptype is not None else gfs_ptype
            r_e = encode_u8(np.sqrt(np.clip(np.nan_to_num(gust_src, nan=0.0), 0.0, GUST_MAX_KN) / GUST_MAX_KN)) if gust_src is not None else zeros_full
            g_e = ptype_src if ptype_src is not None else zeros_full
            b_e = encode_fog_vis(gfs_vis) if gfs_vis is not None else zeros_full
            ge_name = f"grid_e_{step:03d}.png"
            save_rgb_png(r_e, g_e, b_e, os.path.join(out, ge_name))
            frame["gridE"] = ge_name

            # Wind UV textures (for GPU animated wind particles + zoom-adaptive arrows!)
            if ec_u10 is not None and ec_v10 is not None and ec_wind is not None:
                wu_name = f"wind_uv_{step:03d}.png"
                save_rgb_png(
                    encode_uv_channel(downsample_half(ec_u10), WIND_UV_MAX_MS),
                    encode_uv_channel(downsample_half(ec_v10), WIND_UV_MAX_MS),
                    encode_u8(np.sqrt(np.clip(downsample_half(ec_wind), 0.0, WIND_MAX_KN) / WIND_MAX_KN)),
                    os.path.join(out, wu_name),
                )
                frame["windUv"] = wu_name
            if ec_u250 is not None and ec_v250 is not None and ec_jet250 is not None:
                ju_name = f"jet_uv_{step:03d}.png"
                save_rgb_png(
                    encode_uv_channel(downsample_quarter(ec_u250), JET_UV_MAX_MS),
                    encode_uv_channel(downsample_quarter(ec_v250), JET_UV_MAX_MS),
                    encode_u8(np.sqrt(np.clip(downsample_quarter(ec_jet250), 0.0, JET_MAX_KN) / JET_MAX_KN)),
                    os.path.join(out, ju_name),
                )
                frame["jetUv"] = ju_name

            # ---------------- Save Blend, GFS, ICON compact 0.5° grids ----------------
            ba, bb = write_ab_grids(out, "blend_", step, blend_t2m, blend_rh, blend_tcc, blend_rain6, blend_wind, blend_cape, half_res=True)
            frame["blendA"] = ba
            frame["blendB"] = bb
            # Blend upper-air D (0.5°)
            if blend_t850 is not None or blend_gh500 is not None or blend_jet250 is not None:
                z_h = np.zeros((361, 720), dtype=np.uint8)
                bd_name = f"blend_d_{step:03d}.png"
                save_rgb_png(
                    encode_u8((downsample_half(blend_t850) - T850_MIN) / (T850_MAX - T850_MIN)) if blend_t850 is not None else z_h,
                    encode_u8((downsample_half(blend_gh500) - GH500_MIN) / (GH500_MAX - GH500_MIN)) if blend_gh500 is not None else z_h,
                    encode_u8(np.sqrt(np.clip(np.nan_to_num(downsample_half(blend_jet250), nan=0.0), 0.0, JET_MAX_KN) / JET_MAX_KN)) if blend_jet250 is not None else z_h,
                    os.path.join(out, bd_name),
                )
                frame["blendD"] = bd_name
            if blend_gust is not None:
                be_name = f"blend_e_{step:03d}.png"
                save_rgb_png(
                    encode_u8(np.sqrt(np.clip(np.nan_to_num(blend_gust, nan=0.0), 0.0, GUST_MAX_KN) / GUST_MAX_KN)),
                    ptype_src if ptype_src is not None else zeros_full,
                    encode_fog_vis(gfs_vis) if gfs_vis is not None else zeros_full,
                    os.path.join(out, be_name),
                )
                frame["blendE"] = be_name

            if gfs_t2m is not None:
                fa, fb = write_ab_grids(out, "gfs_", step, gfs_t2m, gfs_rh, gfs_tcc, gfs_rain6, gfs_wind, gfs_cape, half_res=True)
                frame["gfsA"] = fa
                frame["gfsB"] = fb
                if gfs_t850 is not None or gfs_gh500 is not None or gfs_jet250 is not None:
                    z_h = np.zeros((361, 720), dtype=np.uint8)
                    fd_name = f"gfs_d_{step:03d}.png"
                    save_rgb_png(
                        encode_u8((downsample_half(gfs_t850) - T850_MIN) / (T850_MAX - T850_MIN)) if gfs_t850 is not None else z_h,
                        encode_u8((downsample_half(gfs_gh500) - GH500_MIN) / (GH500_MAX - GH500_MIN)) if gfs_gh500 is not None else z_h,
                        encode_u8(np.sqrt(np.clip(np.nan_to_num(downsample_half(gfs_jet250), nan=0.0), 0.0, JET_MAX_KN) / JET_MAX_KN)) if gfs_jet250 is not None else z_h,
                        os.path.join(out, fd_name),
                    )
                    frame["gfsD"] = fd_name
                if gfs_gust is not None or gfs_vis is not None or gfs_ptype is not None:
                    z_h = np.zeros((361, 720), dtype=np.uint8)
                    fe_name = f"gfs_e_{step:03d}.png"
                    save_rgb_png(
                        encode_u8(np.sqrt(np.clip(np.nan_to_num(downsample_half(gfs_gust), nan=0.0), 0.0, GUST_MAX_KN) / GUST_MAX_KN)) if gfs_gust is not None else z_h,
                        downsample_half(gfs_ptype) if gfs_ptype is not None else z_h,
                        encode_fog_vis(downsample_half(gfs_vis)) if gfs_vis is not None else z_h,
                        os.path.join(out, fe_name),
                    )
                    frame["gfsE"] = fe_name

            if icon_t2m is not None:
                ia, ib = write_ab_grids(out, "icon_", step, icon_t2m, icon_rh, icon_tcc, icon_rain6, icon_wind, blend_cape, half_res=True)
                frame["iconA"] = ia
                frame["iconB"] = ib

            # ---------------- Pressure shading grids (R = MSLP 940..1060 hPa, G = 3h tendency -15..+15 hPa)
            # + 2/4 hPa isobars + H/L centres + 500 hPa contours ----------------
            def write_pressure_grid(model_tag: str, prefix: str, msl_pa: np.ndarray) -> str:
                msl_h = (downsample_half(msl_pa) / 100.0).astype(np.float32)
                r_p = encode_u8((msl_h - MSL_MIN) / (MSL_MAX - MSL_MIN))
                prev_entry = prev_msl_half.get(model_tag)
                if prev_entry is not None and step > prev_entry[0] and prev_entry[1].shape == msl_h.shape:
                    dt_h = float(step - prev_entry[0])
                    tend_3h = (msl_h - prev_entry[1]) * (3.0 / dt_h)
                    g_p = encode_u8((tend_3h + MSL_TEND_MAX) / (2.0 * MSL_TEND_MAX))
                    b_p = np.full(r_p.shape, 255, dtype=np.uint8)
                else:
                    g_p = np.full(r_p.shape, 128, dtype=np.uint8)
                    b_p = np.zeros(r_p.shape, dtype=np.uint8)
                prev_msl_half[model_tag] = (step, msl_h)
                p_name = f"{prefix}p_{step:03d}.png"
                save_rgb_png(r_p, g_p, b_p, os.path.join(out, p_name))
                return p_name

            if "msl" in ec and ec_u10 is not None and ec_v10 is not None:
                frame["gridP"] = write_pressure_grid("ec", "grid_", ec["msl"])
                u_c = ec.get("u850") if "u850" in ec else ec_u10
                v_c = ec.get("v850") if "v850" in ec else ec_v10
                msl_obj = build_global_pressure(ec["msl"], u_c, v_c, ec_gh500)
                msl_name = f"msl_{step:03d}.json"
                with open(os.path.join(out, msl_name), "w") as mh:
                    json.dump(msl_obj, mh, separators=(",", ":"))
                frame["msl"] = msl_name
                ec_centres.append((step, valid, msl_obj["centres"]))

            if blend_msl is not None and blend_u10 is not None and blend_v10 is not None:
                frame["blendP"] = write_pressure_grid("blend", "blend_", blend_msl)
                u_bc = blend_u850 if blend_u850 is not None else blend_u10
                v_bc = blend_v850 if blend_v850 is not None else blend_v10
                b_msl_obj = build_global_pressure(blend_msl, u_bc, v_bc, blend_gh500)
                b_msl_name = f"blend_msl_{step:03d}.json"
                with open(os.path.join(out, b_msl_name), "w") as mh:
                    json.dump(b_msl_obj, mh, separators=(",", ":"))
                frame["blendMsl"] = b_msl_name
                blend_centres.append((step, valid, b_msl_obj["centres"]))

            if "msl" in gfs and gfs_u10 is not None and gfs_v10 is not None:
                frame["gfsP"] = write_pressure_grid("gfs", "gfs_", gfs["msl"])
                u_gc = gfs.get("u850") if "u850" in gfs else gfs_u10
                v_gc = gfs.get("v850") if "v850" in gfs else gfs_v10
                g_msl_obj = build_global_pressure(gfs["msl"], u_gc, v_gc, gfs_gh500)
                g_msl_name = f"gfs_msl_{step:03d}.json"
                with open(os.path.join(out, g_msl_name), "w") as mh:
                    json.dump(g_msl_obj, mh, separators=(",", ":"))
                frame["gfsMsl"] = g_msl_name
                gfs_centres.append((step, valid, g_msl_obj["centres"]))

            if icon_msl is not None and blend_u10 is not None and blend_v10 is not None:
                frame["iconP"] = write_pressure_grid("icon", "icon_", icon_msl)
                i_msl_obj = build_global_pressure(icon_msl, blend_u10, blend_v10, ec_gh500)
                i_msl_name = f"icon_msl_{step:03d}.json"
                with open(os.path.join(out, i_msl_name), "w") as mh:
                    json.dump(i_msl_obj, mh, separators=(",", ":"))
                frame["iconMsl"] = i_msl_name
                icon_centres.append((step, valid, i_msl_obj["centres"]))

            frames.append(frame)
            print(
                f"step {step:3d}h | ec:{len(ec_centres[-1][2]) if ec_centres else 0}c "
                f"blend:{'ok' if blend_t2m is not None else '-'} gfs:{'ok' if gfs_t2m is not None else '-'} "
                f"icon:{'ok' if icon_t2m is not None else '-'} uv_max:{float(uv_hourly.max()):.1f}"
            )

    # Copy step 6 rain / gusts / ptype into step 0 where analysis step 0 is dry/zero.
    if len(frames) >= 3:
        for key in ("gridB", "blendB", "gfsB", "iconB"):
            if key in frames[0] and key in frames[2]:
                p0 = os.path.join(out, frames[0][key])
                p6 = os.path.join(out, frames[2][key])
                a0 = np.array(Image.open(p0).convert("RGB"))
                a6 = np.array(Image.open(p6).convert("RGB"))
                if a0.shape == a6.shape and int(a0[:, :, 0].max()) == 0:
                    a0[:, :, 0] = a6[:, :, 0]
                    Image.fromarray(a0, mode="RGB").save(p0, optimize=True, compress_level=9)
        for key in ("gridE", "blendE", "gfsE"):
            if key in frames[0] and key in frames[1]:
                p0 = os.path.join(out, frames[0][key])
                p3 = os.path.join(out, frames[1][key])
                a0 = np.array(Image.open(p0).convert("RGB"))
                a3 = np.array(Image.open(p3).convert("RGB"))
                if a0.shape == a3.shape:
                    changed = False
                    if int(a0[:, :, 0].max()) == 0:
                        a0[:, :, 0] = a3[:, :, 0]
                        changed = True
                    if int(a0[:, :, 1].max()) == 0:
                        a0[:, :, 1] = a3[:, :, 1]
                        changed = True
                    if changed:
                        Image.fromarray(a0, mode="RGB").save(p0, optimize=True, compress_level=9)

    with _MIRROR_STATE_LOCK:
        mirror_summary = " ".join(f"{name}={count}" for name, count in _MIRROR_HITS.items())
        failovers = _MIRROR_FAILOVERS
    print(f"ECMWF mirror stats: {mirror_summary} failovers={failovers}")

    tracks = build_global_tracks(ec_centres)
    tracks_name = "msl_tracks.json"
    with open(os.path.join(out, tracks_name), "w") as th:
        json.dump(tracks, th, separators=(",", ":"))

    blend_tracks_name = "blend_msl_tracks.json"
    blend_tracks = build_global_tracks(blend_centres)
    with open(os.path.join(out, blend_tracks_name), "w") as th:
        json.dump(blend_tracks, th, separators=(",", ":"))

    gfs_tracks_name = "gfs_msl_tracks.json"
    gfs_tracks = build_global_tracks(gfs_centres)
    with open(os.path.join(out, gfs_tracks_name), "w") as th:
        json.dump(gfs_tracks, th, separators=(",", ":"))

    icon_tracks_name = None
    icon_tracks: list[dict] = []
    if icon_centres:
        icon_tracks_name = "icon_msl_tracks.json"
        icon_tracks = build_global_tracks(icon_centres)
        with open(os.path.join(out, icon_tracks_name), "w") as th:
            json.dump(icon_tracks, th, separators=(",", ":"))
    print(f"tracks: ec={len(tracks)} blend={len(blend_tracks)} gfs={len(gfs_tracks)} icon={len(icon_tracks)}")

    sat_world = build_global_satellite_mosaic(out, now)
    if not sat_world and previous and previous.get("satWorld") and previous_dir:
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
        "source": "ECMWF IFS 0.25° (CC-BY 4.0) + NOAA GFS 0.25° + DWD ICON-EU 7 km",
        "fieldsVersion": FIELDS_VERSION,
        "run": run_iso,
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "maxLat": MAX_LAT,
        "mslTracks": tracks_name,
        "blendMslTracks": blend_tracks_name,
        "gfsMslTracks": gfs_tracks_name,
        "frames": frames,
    }
    if gfs_run_iso:
        manifest["gfsRun"] = gfs_run_iso
    if icon_run_iso:
        manifest["iconRun"] = icon_run_iso
    if icon_tracks_name:
        manifest["iconMslTracks"] = icon_tracks_name
    if icon_grid_map and icon_grid_map.get("bounds"):
        manifest["iconBounds"] = icon_grid_map["bounds"]
    if gefs_run_iso:
        manifest["gefsRun"] = gefs_run_iso
    if sorted_uv_days:
        manifest["uvDays"] = sorted_uv_days
    if radar_cov_file:
        manifest["radarCoverage"] = radar_cov_file
    if radar_cov_mask:
        manifest["radarCoverageMask"] = radar_cov_mask
    if sat_world:
        manifest["satWorld"] = sat_world

    with open(os.path.join(out, "manifest.json"), "w") as handle:
        json.dump(manifest, handle, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
