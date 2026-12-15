"""Real Sentinel-1 SAR imagery from Microsoft Planetary Computer.

Planetary Computer serves the Sentinel-1 archive (2014 onward, open sea
included) as radiometrically terrain-corrected (RTC) backscatter, and its
Data API renders a crop of one scene server-side and returns a PNG. Neither
the STAC search nor the Data API needs a key, so the backend works without
any satellite credentials. Stdlib urllib only, like slack_util.py.

Every image is one GET against one scene (STAC item). An area that spans
several scenes is fetched scene by scene and composited here, in time
order, so the newest pass ends up on top.

Imagery: Contains modified Copernicus Sentinel data, processed by Microsoft
Planetary Computer (sentinel-1-rtc, CC BY 4.0).
"""

import io
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Optional

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

from app import geo
from app.config import settings

_STAC_SEARCH_URL = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
_DATA_URL = "https://planetarycomputer.microsoft.com/api/data/v1/item/bbox"
COLLECTION = "sentinel-1-rtc"
OPTICAL_COLLECTION = "sentinel-2-l2a"
ATTRIBUTION = "Contains modified Copernicus Sentinel data {year}, processed by Microsoft Planetary Computer"

# Detector tile: dual-polarization (VV + VH), dB-scaled and packed into a
# 3-channel image: R=VV, G=VH, B=VV-VH contrast. Chosen over single-band VV
# for two reasons: (1) cross-polarization (VH) is more oil-discriminative than
# VV alone, an established finding in SAR oil-spill literature, since VH is
# less sensitive to wind-roughened "look-alike" patches; (2) a 3-channel
# image is directly usable by a standard ImageNet-style CNN later (see
# ML_INTEGRATION.md). dB (log) scaling is used because linear backscatter
# has a huge dynamic range that clips poorly into 8-bit. The clamp ranges are
# approximations for sea-surface backscatter, not a calibrated model;
# spill_detect.py mirrors them to decode the bands back into dB.
#
# The Data API adds a 4th (alpha) band: 0 outside the radar swath, 255
# inside, so "no data" and "very dark water" are never confused.
_VV_DB = "10*log10(vv_b1)"
_VH_DB = "10*log10(vh_b1)"
_DUAL_POL_EXPRESSION = f"{_VV_DB};{_VH_DB};{_VV_DB}-{_VH_DB}"
# Early Sentinel-1 scenes (much of 2015) are VV-only (1SSV). For those the VH
# channel is VV shifted by the typical open-sea VV-VH ratio (11 dB), so the
# detector still reads every pixel as water and judges damping on VV alone.
_SEA_RATIO_DB = 11
_SINGLE_POL_EXPRESSION = f"{_VV_DB};{_VV_DB}-{_SEA_RATIO_DB};{_SEA_RATIO_DB}+0*vv_b1"
_TILE_RESCALE = ["-25,0", "-30,-5", "0,15"]

# Map overlays: plain VV in grayscale (oil-damped water is dark), stretched
# over -25..-5 dB where sea-surface backscatter sits, with the alpha band.
_MAP_EXPRESSION = _VV_DB
_MAP_RESCALE = ["-25,-5"]

# Scenes of one orbit pass are acquired seconds apart; passes are hours apart.
_PASS_GAP = timedelta(minutes=10)


class SatelliteFetchError(Exception):
    """Real image fetch failed: no Sentinel-1 pass over the area in the
    search window, or a Planetary Computer error."""


# --------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------- #

def _request(url: str, payload: Optional[dict] = None, timeout: int = 60, attempts: int = 3) -> bytes:
    headers = {"User-Agent": "SeaSentry/1.0"}
    if settings.planetary_computer_key:
        headers["Ocp-Apim-Subscription-Key"] = settings.planetary_computer_key
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    last_error = "unknown error"
    for attempt in range(attempts):
        request = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:300]
            last_error = f"Planetary Computer request failed ({e.code}): {detail}"
            # 4xx other than rate limiting will not improve on retry.
            if e.code < 500 and e.code != 429:
                break
        except (urllib.error.URLError, TimeoutError) as e:
            last_error = f"Could not reach Planetary Computer: {getattr(e, 'reason', e)}"
        time.sleep(1.5 * (attempt + 1))
    raise SatelliteFetchError(last_error)


# --------------------------------------------------------------------- #
# Catalogue search
# --------------------------------------------------------------------- #

class Scene:
    """One Sentinel-1 RTC scene (STAC item) from the catalogue."""

    def __init__(self, feature: dict):
        self.id: str = feature["id"]
        self.acquired = _parse_time(feature["properties"]["datetime"])
        self.dual_pol = "vh" in feature.get("assets", {})
        geometry = feature.get("geometry") or {}
        polygons = geometry.get("coordinates", [])
        self.rings = [polygons[0]] if geometry.get("type") == "Polygon" else [p[0] for p in polygons if p]
        self.platform: str = feature["properties"].get("platform", "Sentinel-1")
        self.cloud: Optional[float] = feature["properties"].get("eo:cloud_cover")

    def covered(self, bbox: list[float]) -> float:
        return sum(_clip_area(ring, bbox) for ring in self.rings)


def _parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def search_scenes(bbox: list[float], start: datetime, end: datetime, max_pages: int = 10) -> list[Scene]:
    """Every Sentinel-1 RTC scene intersecting bbox in [start, end], oldest first."""
    body: Optional[dict] = {
        "collections": [COLLECTION],
        "bbox": bbox,
        "datetime": f"{_iso(start)}/{_iso(end)}",
        "limit": 100,
    }
    url = _STAC_SEARCH_URL
    scenes: list[Scene] = []
    for _ in range(max_pages):
        found = json.loads(_request(url, body, timeout=30))
        scenes += [Scene(f) for f in found.get("features", [])]
        follow = next((link for link in found.get("links", []) if link.get("rel") == "next"), None)
        if not follow:
            break
        url = follow.get("href", _STAC_SEARCH_URL)
        body = follow.get("body") if follow.get("method", "GET").upper() == "POST" else None
    return sorted(scenes, key=lambda s: s.acquired)


def search_optical(bbox: list[float], start: datetime, end: datetime, max_cloud: float) -> list[Scene]:
    """Sentinel-2 L2A scenes over bbox in [start, end] with at most max_cloud %
    cloud cover. The catalogue holds re-processed duplicates of one
    acquisition; those are dropped (first id per tile and time wins)."""
    body = {
        "collections": [OPTICAL_COLLECTION],
        "bbox": bbox,
        "datetime": f"{_iso(start)}/{_iso(end)}",
        "limit": 100,
        "query": {"eo:cloud_cover": {"lt": max_cloud}},
    }
    found = json.loads(_request(_STAC_SEARCH_URL, body, timeout=30))
    seen: set[tuple[str, str]] = set()
    scenes: list[Scene] = []
    for feature in found.get("features", []):
        scene = Scene(feature)
        parts = scene.id.split("_")  # S2A_MSIL2A_<time>_R049_T39TVE_<processed>
        key = (parts[4] if len(parts) > 4 else scene.id, _iso(scene.acquired))
        if key in seen:
            continue
        seen.add(key)
        scenes.append(scene)
    return sorted(scenes, key=lambda s: s.acquired)


def group_passes(scenes: list[Scene]) -> list[list[Scene]]:
    """Scenes of the same orbit pass (acquired within minutes) grouped, oldest pass first."""
    passes: list[list[Scene]] = []
    for scene in sorted(scenes, key=lambda s: s.acquired):
        if passes and scene.acquired - passes[-1][-1].acquired <= _PASS_GAP:
            passes[-1].append(scene)
        else:
            passes.append([scene])
    return passes


def _window(lookback_days: int) -> tuple[datetime, datetime]:
    now = datetime.now(timezone.utc)
    return now - timedelta(days=lookback_days), now


def _clip_area(ring: list[list[float]], bbox: list[float]) -> float:
    """Area (deg²) of a lon/lat polygon ring clipped to bbox (Sutherland-Hodgman)."""
    west, south, east, north = bbox
    edges = [
        (lambda p: p[0] >= west, lambda a, b: (west, a[1] + (b[1] - a[1]) * (west - a[0]) / (b[0] - a[0]))),
        (lambda p: p[0] <= east, lambda a, b: (east, a[1] + (b[1] - a[1]) * (east - a[0]) / (b[0] - a[0]))),
        (lambda p: p[1] >= south, lambda a, b: (a[0] + (b[0] - a[0]) * (south - a[1]) / (b[1] - a[1]), south)),
        (lambda p: p[1] <= north, lambda a, b: (a[0] + (b[0] - a[0]) * (north - a[1]) / (b[1] - a[1]), north)),
    ]
    points = [tuple(pt[:2]) for pt in ring]
    for inside, cross in edges:
        if not points:
            return 0.0
        clipped = []
        for i, current in enumerate(points):
            previous = points[i - 1]
            if inside(current):
                if not inside(previous):
                    clipped.append(cross(previous, current))
                clipped.append(current)
            elif inside(previous):
                clipped.append(cross(previous, current))
        points = clipped
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1]))) / 2


def best_pass(bbox: list[float], start: datetime, end: datetime, min_coverage: float = 0.6) -> list[Scene]:
    """The scenes of the most recent pass in the window that covers at least
    min_coverage of bbox; the best-covering pass if none does."""
    passes = group_passes(search_scenes(bbox, start, end))
    if not passes:
        raise SatelliteFetchError(
            f"No Sentinel-1 pass over this area between {start:%Y-%m-%d} and {end:%Y-%m-%d}."
        )
    bbox_area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1])
    ranked = [(min(1.0, sum(s.covered(bbox) for s in p) / bbox_area), p) for p in passes]
    good = [p for coverage, p in ranked if coverage >= min_coverage]
    if good:
        return good[-1]
    return max(ranked, key=lambda r: (r[0], r[1][-1].acquired))[1]


# --------------------------------------------------------------------- #
# Rendering
# --------------------------------------------------------------------- #

def _render(scene: Scene, bbox: list[float], width: int, height: int, expression: str, rescale: list[str], crs: Optional[str], timeout: int = 90) -> Image.Image:
    params = [
        ("collection", COLLECTION),
        ("item", scene.id),
        ("expression", expression),
        *[("rescale", r) for r in rescale],
    ]
    if crs:
        params.append(("dst_crs", crs.lower()))
    box = ",".join(f"{v:.6f}" for v in bbox)
    url = f"{_DATA_URL}/{box}/{width}x{height}.png?{urllib.parse.urlencode(params)}"
    return Image.open(io.BytesIO(_request(url, timeout=timeout)))


def _render_optical(scene: Scene, bbox: list[float], width: int, height: int, timeout: int = 90) -> Image.Image:
    params = [("collection", OPTICAL_COLLECTION), ("item", scene.id), ("assets", "visual"), ("asset_bidx", "visual|1,2,3"), ("nodata", "0")]
    box = ",".join(f"{v:.6f}" for v in bbox)
    url = f"{_DATA_URL}/{box}/{width}x{height}.png?{urllib.parse.urlencode(params)}"
    return Image.open(io.BytesIO(_request(url, timeout=timeout))).convert("RGBA")


def fetch_optical_tile(
    bbox: list[float], width: int, height: int, around: datetime, window_days: int = 10, max_cloud: float = 40.0
) -> tuple[bytes, list[Scene]]:
    """True-colour Sentinel-2 image of bbox from the clear-enough acquisition
    nearest in time to `around` (within window_days either side). Tiles of one
    acquisition are stitched. Returns (PNG, scenes). Raises
    SatelliteFetchError when there is no usable image, which is common: an
    optical satellite sees nothing through cloud and revisits every few days."""
    scenes = search_optical(bbox, around - timedelta(days=window_days), around + timedelta(days=window_days), max_cloud)
    bbox_area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1])
    groups = group_passes(scenes)
    ranked = []
    for group in groups:
        coverage = min(1.0, sum(s.covered(bbox) for s in group) / bbox_area)
        if coverage < 0.5:
            continue
        cloud = max(s.cloud or 0.0 for s in group)
        ranked.append((abs((group[0].acquired - around).total_seconds()) / 86_400 + cloud / 25, group))
    if not ranked:
        raise SatelliteFetchError(
            f"No clear Sentinel-2 image within {window_days} days of {around:%Y-%m-%d} (cloud cover under {max_cloud:.0f}%)."
        )
    # Best candidate first; a footprint can claim coverage the swath edge then
    # leaves empty, so keep the first one whose rendered pixels are mostly valid.
    for _, group in sorted(ranked, key=lambda r: r[0])[:4]:
        group = [s for s in group if s.covered(bbox) > 0]
        with ThreadPoolExecutor(max_workers=4) as pool:
            layers = list(pool.map(lambda s: _render_optical(s, bbox, width, height), group))
        canvas = layers[0]
        for layer in layers[1:]:
            canvas = Image.alpha_composite(canvas, layer)
        alpha = np.asarray(canvas.getchannel("A"))
        if (alpha > 0).mean() < 0.8:
            continue
        # Sea and coast are dark in true colour: stretch contrast for display only.
        rgb = np.asarray(canvas.convert("RGB"), dtype=np.float32)
        valid = alpha > 0
        low, high = np.percentile(rgb[valid], (1, 99.5))
        stretched = np.clip((rgb - low) / max(high - low, 1.0), 0, 1) ** 0.8 * 255
        stretched[~valid] = 0
        buf = io.BytesIO()
        Image.fromarray(stretched.astype(np.uint8), "RGB").save(buf, format="PNG")
        return buf.getvalue(), group
    raise SatelliteFetchError("The clear Sentinel-2 images nearest this date only partly cover the area.")


def _composite(scenes: list[Scene], bbox: list[float], width: int, height: int, *, detector_bands: bool, crs: Optional[str]) -> bytes:
    """Renders each scene over bbox and stacks them oldest-first, so the
    newest pass is on top. Scenes that do not touch bbox are skipped."""
    scenes = [s for s in sorted(scenes, key=lambda s: s.acquired) if s.covered(bbox) > 0]
    if not scenes:
        raise SatelliteFetchError("No Sentinel-1 scene covers this area.")

    def render(scene: Scene) -> Image.Image:
        if detector_bands:
            expression = _DUAL_POL_EXPRESSION if scene.dual_pol else _SINGLE_POL_EXPRESSION
            return _render(scene, bbox, width, height, expression, _TILE_RESCALE, crs).convert("RGBA")
        return _render(scene, bbox, width, height, _MAP_EXPRESSION, _MAP_RESCALE, crs).convert("LA").convert("RGBA")

    with ThreadPoolExecutor(max_workers=8) as pool:
        layers = list(pool.map(render, scenes))
    canvas = layers[0]
    for layer in layers[1:]:
        canvas = Image.alpha_composite(canvas, layer)

    out = canvas if detector_bands else Image.merge("LA", (canvas.getchannel("R"), canvas.getchannel("A")))
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


# --------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------- #

def tile_bbox(lat: float, lng: float, half_width_deg: float) -> list[float]:
    """[west, south, east, north] of a detection tile. The tile is rendered
    in lon/lat (EPSG:4326) over exactly this box, so
    app.geo.GeoTransform(bbox, w, h) is its exact pixel -> lon/lat transform."""
    return [lng - half_width_deg, lat - half_width_deg, lng + half_width_deg, lat + half_width_deg]


def fetch_sar_tile(
    lat: float,
    lng: float,
    half_width_deg: float = 0.03,
    size_px: int = 512,
    lookback_days: int = 30,
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
) -> bytes:
    """Returns raw PNG bytes of a 4-band (VV/VH/contrast + swath alpha)
    Sentinel-1 tile centered on (lat, lng), from the most recent pass in the
    search window. By default that window is the last lookback_days; pass
    from_date/to_date ("YYYY-MM-DD", as picked in the dashboard's date
    fields) to search a specific range instead; Sentinel-1 revisits a point
    only every few days, so "most recent" is not always what is wanted.
    Raises SatelliteFetchError if no image can be produced."""
    bbox = tile_bbox(lat, lng, half_width_deg)
    if from_date and to_date:
        start = datetime.fromisoformat(f"{from_date}T00:00:00+00:00")
        end = datetime.fromisoformat(f"{to_date}T23:59:59+00:00")
    else:
        start, end = _window(lookback_days)
    scenes = best_pass(bbox, start, end)
    return _composite(scenes, bbox, size_px, size_px, detector_bands=True, crs=None)


def fetch_case_tile(bbox: list[float], width: int, height: int, scene_ids: list[str]) -> bytes:
    """Detector-band tile of specific, named scenes (a documented case)."""
    found = {s.id: s for s in _scenes_by_id(scene_ids)}
    missing = [i for i in scene_ids if i not in found]
    if missing:
        raise SatelliteFetchError(f"Scene(s) not in the catalogue: {', '.join(missing)}")
    return _composite(list(found.values()), bbox, width, height, detector_bands=True, crs=None)


def _scenes_by_id(scene_ids: list[str]) -> list[Scene]:
    found = json.loads(_request(_STAC_SEARCH_URL, {"collections": [COLLECTION], "ids": scene_ids, "limit": 100}, timeout=30))
    return [Scene(f) for f in found.get("features", [])]


def map_size(bbox: list[float], *, width: int | None = None, height: int | None = None) -> tuple[int, int]:
    """Output size with square pixels on the Mercator grid."""
    x0, y0, x1, y1 = geo.mercator_bbox(bbox)
    ratio = (x1 - x0) / (y1 - y0)
    if width:
        return width, round(width / ratio)
    assert height
    return round(height * ratio), height


def fetch_sar_overview(bbox: list[float], width: int, height: int, lookback_days: int = 14) -> tuple[bytes, datetime]:
    """Returns (PNG bytes, acquisition time) for the most recent Sentinel-1
    pass that covers most of bbox: grayscale VV with an alpha band, on the
    Web Mercator (EPSG:3857) grid. Leaflet stretches an imageOverlay linearly
    in Mercator between its corners, so only a Mercator raster lands where it
    belongs (see app/geo.py). Only that one pass is drawn, so the image
    always matches the date shown next to it."""
    scenes = best_pass(bbox, *_window(lookback_days))
    png = _composite(scenes, bbox, width, height, detector_bands=False, crs=geo.EPSG3857)
    return png, scenes[0].acquired


def fetch_sar_pass(bbox: list[float], width: int, height: int, acquired: datetime) -> bytes:
    """One specific pass (as listed by list_passes) over bbox, EPSG:3857 grid."""
    scenes = search_scenes(bbox, acquired - timedelta(minutes=1), acquired + _PASS_GAP)
    if not scenes:
        raise SatelliteFetchError(f"No Sentinel-1 scene at {_iso(acquired)} over this area.")
    group = group_passes(scenes)[0]
    return _composite(group, bbox, width, height, detector_bands=False, crs=geo.EPSG3857)


def list_passes(bbox: list[float], lookback_days: int) -> list[datetime]:
    """Sentinel-1 passes over bbox in the window, newest first, each stamped
    with the time of its first scene."""
    passes = group_passes(search_scenes(bbox, *_window(lookback_days)))
    return sorted((p[0].acquired for p in passes), reverse=True)


def fetch_sar_mosaic(bbox: list[float], width: int, height: int, lookback_days: int = 14) -> tuple[bytes, datetime, datetime]:
    """Returns (PNG bytes, oldest pass, newest pass) for a mosaic of every
    Sentinel-1 pass over bbox in the window, newest on top, on the EPSG:3857
    grid. One pass never covers a whole sea, so this is the way to show all
    of it; the date range is returned so the map can say which days it is
    built from."""
    scenes = search_scenes(bbox, *_window(lookback_days))
    if not scenes:
        raise SatelliteFetchError(f"No Sentinel-1 pass over this area in the last {lookback_days} days.")
    png = _composite(scenes, bbox, width, height, detector_bands=False, crs=geo.EPSG3857)
    return png, scenes[0].acquired, scenes[-1].acquired


# --------------------------------------------------------------------- #
# Sea mask: show radar over the water only, so the base map shows the land
# --------------------------------------------------------------------- #

def mask_to_sea(png_bytes: bytes, bbox: list[float], margin_px: int = 5, crs: str = "EPSG:3857") -> bytes:
    """Makes everything outside the Caspian coastline transparent. The
    coastline is Natural Earth's (about 2.5 km between points), so the mask is
    grown by a few pixels to keep near-shore water and platforms visible.
    The coastline is projected with the raster's own geotransform, so the
    mask and the radar line up whichever grid the image is on."""
    image = Image.open(io.BytesIO(png_bytes)).convert("LA")
    width, height = image.size
    transform = geo.GeoTransform(tuple(bbox), width, height, crs)
    points = [transform.lonlat_to_pixel(lon, lat)[::-1] for lon, lat in geo.SEA_RING]
    sea = Image.new("L", (width, height), 0)
    ImageDraw.Draw(sea).polygon(points, fill=255)
    if margin_px:
        sea = sea.filter(ImageFilter.MaxFilter(margin_px * 2 + 1))
    gray, alpha = image.split()
    alpha = ImageChops.darker(alpha, sea)
    buf = io.BytesIO()
    Image.merge("LA", (gray, alpha)).save(buf, format="PNG", optimize=True)
    return buf.getvalue()
