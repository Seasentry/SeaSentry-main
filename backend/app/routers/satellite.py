"""Read-only Sentinel-1 radar images for the dashboard map.

GET /satellite/sar-overview?area=...
  - area=absheron (default): the most recent single pass that covers the
    Absheron / Baku area, at about 100 m per pixel.
  - area=caspian: the whole Caspian Sea as a mosaic of every pass from the
    last `days` days (7, 14 or 30; default 14), newest on top, at about
    400 m per pixel, because no single pass covers the whole sea.
  - area=caspian&pass=<ISO time>: one pass from /satellite/passes over the
    whole sea (only its swath has data; the rest is transparent).
Returns a PNG (grayscale VV, transparent where there is no data) with the
pass time(s) in X-Acquired / X-Acquired-From and the lon/lat bounds in
X-Bbox. The image is on the Web Mercator grid (X-Crs: EPSG:3857), so a
Leaflet imageOverlay over X-Bbox is exactly georeferenced.

GET /satellite/passes?days=30
  The Sentinel-1 passes over the Caspian in the window, newest first, for
  the map's time slider. Catalogue lookup only.

Imagery comes from Microsoft Planetary Computer (no key); results are
cached so map loads don't refetch the same pass.
"""

import base64
import io
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from PIL import Image

from app import models
from app.deps import get_current_user
from app.satellite import (
    ATTRIBUTION,
    SatelliteFetchError,
    _composite,
    fetch_optical_tile,
    group_passes,
    search_scenes,
    tile_bbox,
    fetch_sar_mosaic,
    fetch_sar_overview,
    fetch_sar_pass,
    list_passes,
    map_size,
    mask_to_sea,
)

router = APIRouter(prefix="/satellite", tags=["satellite"])

AREAS = {
    # lon/lat: Sangachal in the south-west to past the tip of Absheron.
    "absheron": {"bbox": [49.2, 39.8, 51.0, 40.8], "width": 1400, "cache_s": 3600, "margin_px": 10},
    # The whole sea, Astara/Gorgan in the south to the Volga delta in the north.
    "caspian": {"bbox": [46.6, 36.5, 54.9, 47.2], "height": 2500, "cache_s": 6 * 3600, "margin_px": 3},
}

_cache: dict[tuple, tuple[float, object, dict[str, str]]] = {}
_lock = threading.Lock()


def _iso(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


WINDOWS = (7, 14, 30)


def _check_days(days: int) -> None:
    if days not in WINDOWS:
        raise HTTPException(status_code=422, detail="days must be 7, 14 or 30.")


def _parse_pass(value: str) -> datetime:
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as e:
        raise HTTPException(status_code=422, detail="pass must be an ISO 8601 time.") from e
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


@router.get("/sar-overview")
def sar_overview(
    area: Literal["absheron", "caspian"] = "absheron",
    days: int = 14,
    pass_time: Optional[str] = Query(default=None, alias="pass"),
    _current_user: models.User = Depends(get_current_user),
) -> Response:
    _check_days(days)
    spec = AREAS[area]
    acquired = _parse_pass(pass_time) if pass_time and area == "caspian" else None
    key = (area, days if area == "caspian" else None, _iso(acquired) if acquired else None)
    with _lock:
        cached = _cache.get(key)
        if cached is None or time.time() - cached[0] > spec["cache_s"]:
            width, height = map_size(spec["bbox"], width=spec.get("width"), height=spec.get("height"))
            try:
                if acquired:
                    png = fetch_sar_pass(spec["bbox"], width, height, acquired)
                    headers = {"X-Acquired": _iso(acquired)}
                elif area == "caspian":
                    png, oldest, newest = fetch_sar_mosaic(spec["bbox"], width, height, lookback_days=days)
                    headers = {"X-Acquired-From": _iso(oldest), "X-Acquired": _iso(newest)}
                else:
                    png, moment = fetch_sar_overview(spec["bbox"], width, height)
                    headers = {"X-Acquired": _iso(moment)}
            except SatelliteFetchError as e:
                raise HTTPException(status_code=502, detail=str(e)) from e
            # Radar over the sea only; the base map shows the land.
            png = mask_to_sea(png, spec["bbox"], margin_px=spec["margin_px"], crs="EPSG:3857")
            headers["X-Bbox"] = ",".join(str(v) for v in spec["bbox"])
            headers["X-Crs"] = "EPSG:3857"
            cached = (time.time(), png, headers)
            _cache[key] = cached
    _, png, headers = cached
    return Response(content=png, media_type="image/png", headers={**headers, "Cache-Control": "private, max-age=3600"})


@router.get("/passes")
def passes(
    days: int = 30,
    _current_user: models.User = Depends(get_current_user),
) -> dict:
    _check_days(days)
    key = ("passes", days)
    with _lock:
        cached = _cache.get(key)
        if cached is None or time.time() - cached[0] > 1800:
            try:
                found = list_passes(AREAS["caspian"]["bbox"], days)
            except SatelliteFetchError as e:
                raise HTTPException(status_code=502, detail=str(e)) from e
            cached = (time.time(), {"days": days, "passes": [_iso(p) for p in found]}, {})
            _cache[key] = cached
    return cached[1]  # type: ignore[return-value]


def _b64(image: Image.Image, fmt: str) -> str:
    buf = io.BytesIO()
    if fmt == "JPEG":
        image.convert("RGB").save(buf, format="JPEG", quality=86, optimize=True)
    else:
        image.save(buf, format="PNG", optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _scene_info(scenes: list) -> dict:
    return {"acquired": _iso(scenes[0].acquired), "scenes": [s.id for s in scenes], "platform": scenes[0].platform}


@router.get("/evidence")
def evidence(
    lat: float = Query(ge=-90, le=90),
    lng: float = Query(ge=-180, le=180),
    time_iso: str = Query(alias="time"),
    half: float = Query(default=0.12, ge=0.03, le=0.3),
    _current_user: models.User = Depends(get_current_user),
) -> dict:
    """The satellite pictures for an incident report: the Sentinel-1 radar
    pass nearest the incident time and the clearest Sentinel-2 true-colour
    image around it, both over the same box. Either can be null (no pass, or
    cloud); the report says so instead of leaving a gap."""
    around = _parse_pass(time_iso)
    key = ("evidence", round(lat, 3), round(lng, 3), _iso(around), round(half, 3))
    with _lock:
        cached = _cache.get(key)
        if cached and time.time() - cached[0] < 3600:
            return cached[1]  # type: ignore[return-value]
    bbox = tile_bbox(lat, lng, half)
    size = 768
    result: dict = {"bbox": bbox, "size": size, "sar": None, "optical": None, "sarError": None, "opticalError": None}

    try:
        scenes = search_scenes(bbox, around - timedelta(days=3), around + timedelta(days=3))
        passes = [p for p in group_passes(scenes) if sum(s.covered(bbox) for s in p) > 0]
        if not passes:
            raise SatelliteFetchError("No Sentinel-1 pass within 3 days of the incident time.")
        chosen = min(passes, key=lambda p: abs((p[0].acquired - around).total_seconds()))
        rgba = np.asarray(Image.open(io.BytesIO(_composite(chosen, bbox, size, size, detector_bands=True, crs=None))).convert("RGBA"), dtype=np.float32)
        # Plain VV in grayscale over -25..-5 dB, the way radar is read; no-data black.
        gray = (np.clip((-25.0 + rgba[:, :, 0] / 255.0 * 25.0 + 25.0) / 20.0, 0, 1) * 255).astype(np.uint8)
        gray[rgba[:, :, 3] == 0] = 0
        info = _scene_info(chosen)
        info["polarization"] = "VV+VH" if all(s.dual_pol for s in chosen) else "VV"
        info["image"] = _b64(Image.fromarray(gray, "L"), "PNG")
        result["sar"] = info
    except SatelliteFetchError as e:
        result["sarError"] = str(e)

    try:
        png, group = fetch_optical_tile(bbox, size, size, around)
        info = _scene_info(group)
        info["cloudCover"] = round(max(s.cloud or 0.0 for s in group), 1)
        info["image"] = _b64(Image.open(io.BytesIO(png)), "JPEG")
        result["optical"] = info
    except SatelliteFetchError as e:
        result["opticalError"] = str(e)

    result["attribution"] = ATTRIBUTION.format(year=around.year)
    with _lock:
        _cache[key] = (time.time(), result, {})
    return result
