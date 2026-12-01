#!/usr/bin/env python3
"""
Whole-world cloud-cover forecast images for the map (ECMWF open data, IFS 0.25°).

Downloads only the `tcc` (total cloud cover) message of every 3-hour step from
https://data.ecmwf.int/forecasts (free, CC-BY 4.0, no account or key), using the
.index files and HTTP Range requests, and renders one transparent Web-Mercator PNG
per step in the site's cloud colours (same stops as `cloudStops` in
src/services/regionalGrid.ts) plus `manifest.json`.

Run by .github/workflows/ecmwf-clouds.yml every 3 hours; the result is force-pushed
to the `cloud-data` branch (no history kept) and read by the site from
raw.githubusercontent.com.

usage: ecmwf_clouds.py OUT_DIR [--previous-manifest PATH]
exit 0 = new images written; exit 3 = nothing new (newest run already published).
"""
from __future__ import annotations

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
STEPS = list(range(0, 97, 3))  # valid now … +72 h for a run up to ~24 h old
SIZE = 1440  # 0.25° per pixel along the equator
MAX_LAT = 85.05112878
# Same as cloudStops in regionalGrid.ts: cloud % → RGBA.
STOPS = [
    (10, (120, 135, 160, 0)),
    (30, (120, 135, 160, 95)),
    (60, (95, 108, 135, 160)),
    (90, (70, 80, 105, 210)),
]
LEVELS = 24


def fetch(url: str, headers: dict | None = None, timeout: int = 60) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "weather-observatory-clouds/1.0", **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def stream_of(hour: int) -> str:
    # 00/12 UTC runs are "oper"; 06/18 UTC runs are "scda" (to +90 h).
    return "oper" if hour in (0, 12) else "scda"


def index_url(run: dt.datetime, step: int) -> str:
    day = run.strftime("%Y%m%d")
    hh = run.strftime("%H")
    stream = stream_of(run.hour)
    return f"{BASE}/{day}/{hh}z/ifs/0p25/{stream}/{day}{hh}0000-{step}h-{stream}-fc.index"


def tcc_range(run: dt.datetime, step: int) -> tuple[str, int, int] | None:
    try:
        text = fetch(index_url(run, step)).decode()
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
        return None
    for line in text.splitlines():
        entry = json.loads(line)
        if entry.get("param") == "tcc":
            return index_url(run, step).replace(".index", ".grib2"), entry["_offset"], entry["_length"]
    return None


def newest_complete_run(now: dt.datetime) -> tuple[dt.datetime, list[int]]:
    """Newest run (00/06/12/18 UTC) whose tcc exists for every step we need."""
    start = now.replace(minute=0, second=0, microsecond=0)
    start -= dt.timedelta(hours=start.hour % 6)
    for back in range(0, 8):
        run = start - dt.timedelta(hours=6 * back)
        last_step = 90 if stream_of(run.hour) == "scda" else 96
        steps = [s for s in STEPS if s <= last_step]
        # The last step is published last: if it is there, the run is complete.
        if tcc_range(run, steps[-1]) and tcc_range(run, steps[0]):
            return run, steps
    raise SystemExit("no complete ECMWF run found in the last 48 h")


def decode(grib: bytes) -> np.ndarray:
    import eccodes  # imported here so --help works without it

    handle = eccodes.codes_new_from_message(grib)
    try:
        ni = eccodes.codes_get(handle, "Ni")
        nj = eccodes.codes_get(handle, "Nj")
        lon0 = eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees")
        lat0 = eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees")
        values = eccodes.codes_get_values(handle).reshape(nj, ni)
    finally:
        eccodes.codes_release(handle)
    if values.max() <= 1.0001:  # tcc is 0–1 in GRIB
        values = values * 100.0
    if lat0 < 0:  # make rows north → south
        values = values[::-1]
    # Roll so that column 0 is longitude −180.
    lon0 = ((lon0 + 180) % 360) - 180
    shift = int(round((lon0 + 180) / (360 / ni)))
    values = np.roll(values, shift, axis=1)
    return values.astype(np.float32)


def palette() -> tuple[list[int], list[int]]:
    rgb: list[int] = []
    alpha: list[int] = []
    for level in range(LEVELS):
        cover = 100.0 * level / (LEVELS - 1)
        if cover <= STOPS[0][0]:
            colour = STOPS[0][1]
        elif cover >= STOPS[-1][0]:
            colour = STOPS[-1][1]
        else:
            for (v0, c0), (v1, c1) in zip(STOPS, STOPS[1:]):
                if v0 <= cover <= v1:
                    f = (cover - v0) / (v1 - v0)
                    colour = tuple(round(a + (b - a) * f) for a, b in zip(c0, c1))
                    break
        rgb.extend(colour[:3])
        alpha.append(colour[3])
    return rgb, alpha


def mercator_sample(values: np.ndarray) -> np.ndarray:
    nj, ni = values.shape  # lat 90 … −90, lon −180 … <180
    rows = np.arange(SIZE) + 0.5
    y = math.pi * (1 - 2 * rows / SIZE)
    lat = np.degrees(np.arctan(np.sinh(y)))
    fi = (90.0 - lat) / (180.0 / (nj - 1))
    cols = (np.arange(SIZE) + 0.5) / SIZE * 360.0 - 180.0
    fj = (cols + 180.0) / (360.0 / ni)
    i0 = np.clip(np.floor(fi).astype(int), 0, nj - 2)
    di = (fi - i0)[:, None]
    j0 = np.floor(fj).astype(int) % ni
    j1 = (j0 + 1) % ni
    dj = (fj - np.floor(fj))[None, :]
    top = values[i0][:, j0] * (1 - dj) + values[i0][:, j1] * dj
    bottom = values[i0 + 1][:, j0] * (1 - dj) + values[i0 + 1][:, j1] * dj
    return top * (1 - di) + bottom * di


def render(values: np.ndarray, path: str, rgb: list[int], alpha: list[int]) -> None:
    sampled = np.clip(mercator_sample(values), 0, 100)
    levels = np.rint(sampled / 100.0 * (LEVELS - 1)).astype(np.uint8)
    image = Image.fromarray(levels, mode="P")
    image.putpalette(rgb + [0] * (768 - len(rgb)))
    image.info["transparency"] = bytes(alpha)
    image.save(path, optimize=True, transparency=bytes(alpha))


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
    run, steps = newest_complete_run(now)
    run_iso = run.strftime("%Y-%m-%dT%H:%M:%SZ")
    if previous and previous.get("run") == run_iso:
        print(f"run {run_iso} already published")
        return 3
    os.makedirs(out, exist_ok=True)
    rgb, alpha = palette()
    frames = []
    for step in steps:
        found = tcc_range(run, step)
        if not found:
            raise SystemExit(f"tcc missing for step {step}")
        url, offset, length = found
        grib = fetch(url, {"Range": f"bytes={offset}-{offset + length - 1}"}, timeout=120)
        name = f"tcc_{step:03d}.png"
        render(decode(grib), os.path.join(out, name), rgb, alpha)
        valid = (run + dt.timedelta(hours=step)).strftime("%Y-%m-%dT%H:%M:%SZ")
        frames.append({"step": step, "valid": valid, "file": name})
        print(f"step {step:3d} → {name} ({os.path.getsize(os.path.join(out, name)) // 1024} KB)")
    manifest = {
        "source": "ECMWF open data · IFS 0.25° · total cloud cover (tcc) · CC-BY 4.0",
        "run": run_iso,
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "maxLat": MAX_LAT,
        "frames": frames,
    }
    with open(os.path.join(out, "manifest.json"), "w") as handle:
        json.dump(manifest, handle, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
