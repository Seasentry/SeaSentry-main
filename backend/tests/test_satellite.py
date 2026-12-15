"""Planetary Computer client: scene parsing, optical de-duplication and pass grouping.
No network: app.satellite._request is replaced with canned catalogue answers."""

import json
from datetime import datetime, timedelta, timezone

from app import satellite


def _feature(item_id: str, when: str, cloud: float | None = None, assets=("vv", "vh")):
    props = {"datetime": when, "platform": "sentinel-2b" if "MSIL2A" in item_id else "SENTINEL-1A"}
    if cloud is not None:
        props["eo:cloud_cover"] = cloud
    ring = [[50.0, 40.0], [51.0, 40.0], [51.0, 41.0], [50.0, 41.0], [50.0, 40.0]]
    return {"id": item_id, "properties": props, "assets": {a: {} for a in assets}, "geometry": {"type": "Polygon", "coordinates": [ring]}}


def test_search_optical_drops_reprocessed_duplicates(monkeypatch):
    when = "2023-06-09T07:26:19Z"
    features = [
        _feature("S2B_MSIL2A_20230609T072619_R049_T39TVE_20230609T123406", when, 5.0),
        _feature("S2B_MSIL2A_20230609T072619_R049_T39TVE_20240927T160454", when, 5.0),  # re-processed copy
        _feature("S2B_MSIL2A_20230609T072619_R049_T39TWE_20230609T123402", when, 8.0),
    ]
    monkeypatch.setattr(satellite, "_request", lambda *a, **k: json.dumps({"features": features}).encode())
    start = datetime(2023, 6, 1, tzinfo=timezone.utc)
    scenes = satellite.search_optical([50.2, 40.2, 50.8, 40.8], start, start + timedelta(days=20), 40)
    assert [s.id.split("_")[4] for s in scenes] == ["T39TVE", "T39TWE"]
    assert scenes[0].cloud == 5.0


def test_scene_flags_single_polarisation_and_covers_bbox():
    vv_only = satellite.Scene(_feature("S1A_IW_GRDH_1SSV_20151213T143638_x_rtc", "2015-12-13T14:36:50Z", assets=("vv",)))
    dual = satellite.Scene(_feature("S1A_IW_GRDH_1SDV_20230604T024426_x_rtc", "2023-06-04T02:44:39Z"))
    assert not vv_only.dual_pol and dual.dual_pol
    inside = [50.2, 40.2, 50.8, 40.8]
    assert abs(dual.covered(inside) - 0.36) < 1e-9
    assert dual.covered([60.0, 40.2, 60.5, 40.8]) == 0.0


def test_group_passes_joins_scenes_of_one_orbit():
    times = ["2023-06-04T02:44:14Z", "2023-06-04T02:44:39Z", "2023-06-04T02:45:04Z", "2023-06-10T02:44:20Z"]
    scenes = [satellite.Scene(_feature(f"S1A_{i}_rtc", t)) for i, t in enumerate(times)]
    passes = satellite.group_passes(scenes)
    assert [len(p) for p in passes] == [3, 1]
