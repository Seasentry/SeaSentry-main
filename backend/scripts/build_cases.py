"""Builds the demo's real-spill cases from real Sentinel-1 radar.

For each documented event in CASES it asks Microsoft Planetary Computer for
the Sentinel-1 pass of the stated day over the stated area, saves the radar
image the dashboard shows, runs the app's own detector (app/spill_detect.py)
over the same pixels and writes the result to
frontend/lib/detections/cases.json. Nothing is simulated: the image is the
satellite's, the outline is the detector's, and what the sources say about
the event (area, date, cause) is kept apart from what the detector measured.

Run from backend/:  python -m scripts.build_cases [case-id ...]
Needs network; no key. Re-running overwrites the images and the JSON.
"""

import io
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

from app import geo
from app import satellite as sat
from app.spill_detect import analyze_tile

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "frontend" / "public" / "cases"
OUT_JSON = ROOT / "frontend" / "lib" / "detections" / "cases.json"
SIZE = 1024

# Facts under "documented" come from the cited publications (research notes,
# 2026-12-15); coordinates marked estimated are placed from the radar scene.
CASES = [
    dict(
        id="NR-2023-06-04", name="Oil Rocks (Neft Daşları)", region="Absheron", sourceType="platform",
        lat=40.2361, lon=50.8583, half=0.28, day="2023-06-04", locationNote="platform field",
        documented=dict(summary="Chronic slick over the Oil Rocks field; visible in about two thirds of Sentinel-1 passes.",
                        areaKm2="70–1,100", source="Mityagina & Lavrova et al., Remote Sensing 14(3):525 (2022), CC BY"),
    ),
    dict(
        id="GN-2015-12-13", name="Gunashli platform no. 10", region="Absheron", sourceType="platform",
        lat=40.16, lon=50.96, half=0.35, day="2015-12-13", locationNote="estimated",
        documented=dict(summary="Slick after the December 2015 platform fire. SOCAR denied a spill.",
                        areaKm2="263–357", source="Mityagina & Lavrova, Remote Sensing 8(10):875 (2016), CC BY"),
    ),
    dict(
        id="CH-2017-09-16", name="Cheleken seep", region="Southeast Caspian", sourceType="natural_seep",
        lat=39.5483, lon=52.6033, half=0.28, day="2017-09-16", locationNote="reported seep point",
        documented=dict(summary="Persistent natural seep west of the Cheleken peninsula; slicks up to 75 km².",
                        areaKm2="0.01–75", source="Mityagina & Lavrova, Remote Sensing 14(3):525 (2022), CC BY"),
    ),
    dict(
        id="KB-2025-08-16", name="Kuryk–Baku shipping route", region="North Caspian", sourceType="vessel",
        lat=41.835, lon=51.101, half=0.35, day="2025-08-16", locationNote="reported",
        documented=dict(summary="Slick along the Kuryk–Baku route; International Charter activation 983.",
                        areaKm2="82.5", source="Kostianoy et al., Ecologica Montenegrina 85 (2025), CC BY"),
    ),
    dict(
        id="CV-2018-10-08", name="Ulysse / CSL Virginia collision", region="Tyrrhenian Sea", sourceType="vessel",
        lat=43.246, lon=9.4795, half=0.5, day="2018-10-08", locationNote="reported (REMPEC)",
        documented=dict(summary="Collision 7 Oct 2018; the slick grew from 20 km to 60 km within 36 hours.",
                        areaKm2="not stated", source="CEDRE; ESA, CC BY-SA 3.0 IGO"),
    ),
    dict(
        id="KW-2017-08-10", name="Kuwait coast spill", region="Northern Gulf", sourceType="unknown",
        lat=28.6, lon=48.55, half=0.5, day="2017-08-10", locationNote="estimated",
        documented=dict(summary="Spill reported 10 Aug 2017 near Al Khiran; SkyTruth measured the slick on Sentinel-1.",
                        areaKm2="131", source="SkyTruth; ESA RUS tutorial OCEA03"),
    ),
]


def pick_pass(case: dict) -> list[sat.Scene]:
    bbox = sat.tile_bbox(case["lat"], case["lon"], case["half"])
    start = datetime.fromisoformat(f"{case['day']}T00:00:00+00:00")
    end = datetime.fromisoformat(f"{case['day']}T23:59:59+00:00")
    return sat.best_pass(bbox, start, end, min_coverage=0.3)


def build(case: dict) -> dict:
    bbox = sat.tile_bbox(case["lat"], case["lon"], case["half"])
    scenes = pick_pass(case)
    png = sat._composite(scenes, bbox, SIZE, SIZE, detector_bands=True, crs=None)
    image = Image.open(io.BytesIO(png)).convert("RGBA")
    rgb = np.asarray(image, dtype=np.float32)
    vv_db = -25.0 + rgb[:, :, 0] / 255.0 * 25.0
    gray = (np.clip((vv_db + 25.0) / 20.0, 0, 1) * 255).astype(np.uint8)
    gray[rgb[:, :, 3] == 0] = 0
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    Image.fromarray(gray, "L").save(OUT_DIR / f"{case['id']}.png", optimize=True)

    result = analyze_tile(png, case["lat"], case["half"])
    detection = None
    if result.found:
        transform = geo.GeoTransform(tuple(bbox), SIZE, SIZE)
        lon, lat = transform.pixel_to_lonlat(*result.centroid_px) if result.centroid_px else (case["lon"], case["lat"])
        geometry = geo.polygon_from_px(result.outline_px or [], transform)
        detection = dict(
            lat=round(lat, 5), lon=round(lon, 5), areaKm2=round(result.area_m2 / 1e6, 2),
            confidence=result.ai_probability, polygon=[[round(y, 5), round(x, 5)] for x, y in (geometry["coordinates"][0] if geometry else [])],
        )
    first = scenes[0]
    return dict(
        id=case["id"], name=case["name"], region=case["region"], sourceType=case["sourceType"],
        lat=case["lat"], lon=case["lon"], locationNote=case["locationNote"],
        bbox=[round(v, 5) for v in bbox], image=f"/cases/{case['id']}.png", size=SIZE,
        acquired=first.acquired.strftime("%Y-%m-%dT%H:%M:%SZ"), platform=first.platform,
        scenes=[s.id for s in scenes], polarization="VV+VH" if all(s.dual_pol for s in scenes) else "VV",
        attribution=sat.ATTRIBUTION.format(year=first.acquired.year),
        documented=case["documented"], detection=detection,
    )


def main() -> None:
    wanted = set(sys.argv[1:])
    existing = {c["id"]: c for c in json.loads(OUT_JSON.read_text())} if OUT_JSON.exists() else {}
    for case in CASES:
        if wanted and case["id"] not in wanted:
            continue
        try:
            existing[case["id"]] = build(case)
            d = existing[case["id"]]["detection"]
            print(f"{case['id']}: ok, detector {'%.0f%% %.1f km2' % (d['confidence'] * 100, d['areaKm2']) if d else 'found nothing'}")
        except sat.SatelliteFetchError as e:
            print(f"{case['id']}: SKIPPED ({e})")
    order = [c["id"] for c in CASES]
    OUT_JSON.write_text(json.dumps([existing[i] for i in order if i in existing], indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
