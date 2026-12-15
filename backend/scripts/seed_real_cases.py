"""Adds the documented Caspian cases to the incident queue, so the dashboard,
incidents and reports pages have real Sentinel-1 evidence to review.

Each incident is built from frontend/lib/detections/cases.json (written by
scripts/build_cases.py): the real radar chip, the outline and area the
detector measured, and the pass time as the incident time. The summary says
plainly that it is a documented past event, not a live detection. Incidents
stay "pending" so the review workflow can be shown on them.

Run from backend/ against the database in DATABASE_URL:
    python -m scripts.seed_real_cases
Safe to re-run: a case already in the database is skipped.
"""

import base64
import io
import json
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw

from app.database import Base, SessionLocal, engine
from app.models import Incident
from scripts.build_cases import OUT_JSON, ROOT

# Only the Caspian: the incident map is the Caspian's.
REGIONS = {"Absheron", "Southeast Caspian", "North Caspian", "Baku archipelago"}
CHIP_PX = 512


def _png_b64(image: Image.Image) -> str:
    buf = io.BytesIO()
    image.save(buf, format="PNG", optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _images(case: dict) -> tuple[str, str]:
    """The radar chip, and the same chip with the detector outline in red."""
    chip = Image.open(ROOT / "frontend" / "public" / case["image"].lstrip("/")).convert("L")
    west, south, east, north = case["bbox"]
    size = chip.size[0]
    points = [
        ((lon - west) / (east - west) * size, (north - lat) / (north - south) * size)
        for lat, lon in case["detection"]["polygon"]
    ]
    overlay = chip.convert("RGB")
    ImageDraw.Draw(overlay).line(points + points[:1], fill=(255, 60, 60), width=max(2, size // 300), joint="curve")
    small = (CHIP_PX, CHIP_PX)
    return _png_b64(chip.resize(small)), _png_b64(overlay.resize(small))


def _risk(area_m2: float, confidence: float) -> str:
    return "HIGH" if area_m2 > 5_000_000 or confidence > 0.65 else "MEDIUM" if area_m2 > 1_000_000 or confidence > 0.45 else "LOW"


def seed() -> None:
    Base.metadata.create_all(bind=engine)
    cases = [c for c in json.loads(Path(OUT_JSON).read_text()) if c["detection"] and c["region"] in REGIONS]
    db = SessionLocal()
    try:
        added = 0
        for case in cases:
            d = case["detection"]
            title = f"{case['name']} — documented event, {case['acquired'][:10]}"
            if db.query(Incident).filter(Incident.title == title).first():
                continue
            image, overlay = _images(case)
            area_m2 = d["areaKm2"] * 1e6
            ring = [[lon, lat] for lat, lon in d["polygon"]]
            db.add(
                Incident(
                    display_id=f"#{db.query(Incident).count() + 1:03d}",
                    title=title,
                    location=f"{case['name']}, {case['region']}",
                    lat=d["lat"],
                    lng=d["lon"],
                    timestamp=datetime.fromisoformat(case["acquired"].replace("Z", "+00:00")),
                    area_m2=area_m2,
                    ai_probability=d["confidence"],
                    risk=_risk(area_m2, d["confidence"]),
                    status="detected",
                    spill_source=case["documented"]["summary"],
                    detection_source="Sentinel-1 SAR",
                    estimated_cause="Documented event; cause as reported in the cited source",
                    ai_summary=(
                        f"Real Sentinel-1 scene of a documented past event ({case['acquired'][:10]}), not a live detection. "
                        f"The detector outlined {d['areaKm2']} km² at {round(d['confidence'] * 100)}% confidence; "
                        f"published sources report {case['documented']['areaKm2']} km² ({case['documented']['source']}). "
                        f"{case['attribution']}."
                    ),
                    sar_image_base64=image,
                    sar_overlay_base64=overlay,
                    geometry={"type": "Polygon", "coordinates": [ring + ring[:1]]},
                    human_decision="pending",
                    review_status="PENDING",
                    response_status="Documented event — awaiting review",
                    affected_vessel_ids=[],
                )
            )
            db.commit()
            added += 1
        print(f"Added {added} documented case(s); {len(cases) - added} already present.")
    finally:
        db.close()


if __name__ == "__main__":
    seed()
