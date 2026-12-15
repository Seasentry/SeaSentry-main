// ============================================================
// Documented oil-slick events for the /detections view. REAL DATA.
//
// Every record is a real Sentinel-1 radar scene of a documented event,
// fetched from Microsoft Planetary Computer and processed by
// backend/scripts/build_cases.py: the image in public/cases/ is the
// satellite's, and the outline is what the app's own detector
// (backend/app/spill_detect.py) measured on those pixels. What the
// literature says about the event (reported area, cause) is kept apart
// from what the detector measured, as `documented`.
//
// The detector outlines the single largest oil-like dark region in the
// chip, so its area can be much smaller than the published area of a
// slick that spreads over the whole scene.
// ============================================================

import raw from "./cases.json";

export type SourceType = "platform" | "pipeline" | "vessel" | "natural_seep" | "unknown";
export type DetectionStatus = "new" | "verified" | "responding" | "closed" | "rejected";

type RawCase = (typeof raw)[number];

export type SpillDetection = {
  id: string;
  /** Place name of the event. */
  name: string;
  /** Centre of the outline measured by the detector. */
  lat: number;
  lon: number;
  /** ISO time of the Sentinel-1 pass. */
  detectedAt: string;
  /** Area the detector measured, km². */
  areaKm2: number;
  /** Long side of the outline's bounding box, km. */
  lengthKm: number;
  confidence: number;
  sourceType: SourceType;
  status: DetectionStatus;
  region: string;
  /** Detector outline, [lat, lon] ring (not closed). */
  polygon: [number, number][];
  /** Where the event was placed: a reported position or an estimate. */
  locationNote: string;
  /** Radar scene: image path, lon/lat bounds, product ids. */
  scene: { image: string; bbox: [number, number, number, number]; size: number; ids: string[]; platform: string; polarization: string };
  attribution: string;
  /** What published sources say about the event. */
  documented: { summary: string; areaKm2: string; source: string };
};

export const SOURCE_TYPES: SourceType[] = ["platform", "pipeline", "vessel", "natural_seep", "unknown"];
export const DETECTION_STATUSES: DetectionStatus[] = ["new", "verified", "responding", "closed", "rejected"];

/** Map colours per status (fixed hex: drawn on the dark basemap). */
export const STATUS_COLOR: Record<DetectionStatus, string> = {
  new: "#EF4444",
  verified: "#F59E0B",
  responding: "#22B8CF",
  closed: "#9CA3AF",
  rejected: "#A78BFA",
};

/** Detections at or above this confidence count as high-confidence. */
export const HIGH_CONFIDENCE = 0.6;
/** Lowest confidence the filter offers (the detector reports 0.4 and up). */
export const MIN_CONFIDENCE = 0.4;

const KM_PER_DEG_LAT = 110.574;

function toDetection(c: RawCase): SpillDetection | null {
  const d = c.detection;
  // Chips where the detector found no outline are kept in cases.json for
  // tuning but not shown: a record without a measured outline is not a detection.
  if (!d) return null;
  const polygon = d.polygon as [number, number][];
  const lats = polygon.map((p) => p[0]);
  const lons = polygon.map((p) => p[1]);
  const latKm = (Math.max(...lats) - Math.min(...lats)) * KM_PER_DEG_LAT;
  const lonKm = (Math.max(...lons) - Math.min(...lons)) * 111.32 * Math.cos((d.lat * Math.PI) / 180);
  return {
    id: c.id,
    name: c.name,
    lat: d.lat,
    lon: d.lon,
    detectedAt: c.acquired,
    areaKm2: d.areaKm2,
    lengthKm: Math.max(latKm, lonKm),
    confidence: d.confidence,
    sourceType: c.sourceType as SourceType,
    // Published in the literature or by a space agency, so "verified".
    status: "verified",
    region: c.region,
    polygon,
    locationNote: c.locationNote,
    scene: { image: c.image, bbox: c.bbox as [number, number, number, number], size: c.size, ids: c.scenes, platform: c.platform, polarization: c.polarization },
    attribution: c.attribution,
    documented: c.documented,
  };
}

export const CASES: SpillDetection[] = raw.map(toDetection).filter((d): d is SpillDetection => d !== null);
export const REGIONS = Array.from(new Set(CASES.map((d) => d.region)));
/** Day of the oldest case, as the default start of the date filter. */
export const EARLIEST_DAY = CASES.reduce((min, d) => (d.detectedAt < min ? d.detectedAt : min), CASES[0]?.detectedAt ?? new Date().toISOString()).slice(0, 10);
