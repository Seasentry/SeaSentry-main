// ============================================================
// Pictures for the incident PDF: the satellite evidence fetched by
// the backend, the detector outline drawn on the radar image, and a
// locator map of the Caspian. All drawn in the browser on a canvas.
// ============================================================

import coast from "@/lib/data/caspian_coast.json";
import type { Incident } from "@/lib/types";

export type EvidenceScene = { image: string; acquired: string; scenes: string[]; platform: string; polarization?: string; cloudCover?: number };
export type Evidence = {
  bbox: [number, number, number, number];
  size: number;
  sar: EvidenceScene | null;
  optical: EvidenceScene | null;
  sarError: string | null;
  opticalError: string | null;
  attribution: string;
};

const EVIDENCE_TIMEOUT_MS = 25_000;

/** Satellite pictures around an incident, or null when the backend cannot supply any in time. */
export async function fetchEvidence(incident: Incident): Promise<Evidence | null> {
  try {
    const query = new URLSearchParams({ lat: String(incident.lat), lng: String(incident.lng), time: incident.timestamp });
    // The satellite services can be slow or stuck; after this long the report is built without the pictures
    // and says so, rather than leaving the person waiting with no file.
    const res = await fetch(`/api/satellite/evidence?${query}`, { signal: AbortSignal.timeout(EVIDENCE_TIMEOUT_MS) });
    if (!res.ok) return null;
    return (await res.json()) as Evidence;
  } catch {
    return null;
  }
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

/** Radar picture with the incident's measured outline, a crosshair at the incident point and a scale bar. Data URL (PNG). */
export async function annotateSar(evidence: Evidence, incident: Incident): Promise<string> {
  const img = await loadImage(`data:image/png;base64,${evidence.sar!.image}`);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const [west, south, east, north] = evidence.bbox;
  const px = (lon: number, lat: number): [number, number] => [((lon - west) / (east - west)) * canvas.width, ((north - lat) / (north - south)) * canvas.height];

  const ring = incident.geometry?.coordinates?.[0];
  if (ring && ring.length > 2) {
    ctx.beginPath();
    ring.forEach(([lon, lat], i) => {
      const [x, y] = px(lon, lat);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(34, 211, 238, 0.16)";
    ctx.fill();
    ctx.strokeStyle = "rgb(34, 211, 238)";
    ctx.lineWidth = Math.max(2, canvas.width / 320);
    ctx.stroke();
  }
  const [cx, cy] = px(incident.lng, incident.lat);
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 11, 0, Math.PI * 2);
  ctx.moveTo(cx - 18, cy); ctx.lineTo(cx - 6, cy);
  ctx.moveTo(cx + 6, cy); ctx.lineTo(cx + 18, cy);
  ctx.moveTo(cx, cy - 18); ctx.lineTo(cx, cy - 6);
  ctx.moveTo(cx, cy + 6); ctx.lineTo(cx, cy + 18);
  ctx.stroke();
  drawScaleBar(ctx, evidence, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Optical picture with the incident point and a scale bar. Data URL (JPEG). */
export async function annotateOptical(evidence: Evidence, incident: Incident): Promise<string> {
  const img = await loadImage(`data:image/jpeg;base64,${evidence.optical!.image}`);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const [west, south, east, north] = evidence.bbox;
  const cx = ((incident.lng - west) / (east - west)) * canvas.width;
  const cy = ((north - incident.lat) / (north - south)) * canvas.height;
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 11, 0, Math.PI * 2);
  ctx.stroke();
  drawScaleBar(ctx, evidence, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.9);
}

function drawScaleBar(ctx: CanvasRenderingContext2D, evidence: Evidence, w: number, h: number) {
  const [west, south, east, north] = evidence.bbox;
  const widthKm = (east - west) * 111.32 * Math.cos((((north + south) / 2) * Math.PI) / 180);
  const km = [1, 2, 5, 10, 20].reverse().find((v) => v <= widthKm * 0.3) ?? 1;
  const barPx = (km / widthKm) * w;
  const x = 18;
  const y = h - 22;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(x - 8, y - 22, barPx + 16, 38);
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(x, y, barPx, 5);
  ctx.font = "600 15px sans-serif";
  ctx.fillText(`${km} km`, x, y - 7);
  ctx.fillText("N ↑", w - 44, 26);
  void south;
}

const RING = coast.coordinates as number[][];
const SEA = { west: 46.6, south: 36.5, east: 54.9, north: 47.2 };

/** The Caspian with the incident marked (and its outline when there is one). Null outside the Caspian. Data URL (PNG). */
export function renderLocatorMap(incident: Incident): string | null {
  if (incident.lng < SEA.west || incident.lng > SEA.east || incident.lat < SEA.south || incident.lat > SEA.north) return null;
  const canvas = document.createElement("canvas");
  const h = 720;
  const midLat = (SEA.north + SEA.south) / 2;
  const k = Math.cos((midLat * Math.PI) / 180);
  const w = Math.round((h * (SEA.east - SEA.west) * k) / (SEA.north - SEA.south));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const px = (lon: number, lat: number): [number, number] => [((lon - SEA.west) / (SEA.east - SEA.west)) * w, ((SEA.north - lat) / (SEA.north - SEA.south)) * h];
  ctx.fillStyle = "#EEF3F1"; // land
  ctx.fillRect(0, 0, w, h);
  ctx.beginPath();
  RING.forEach(([lon, lat], i) => {
    const [x, y] = px(lon, lat);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = "#CFE4EE";
  ctx.fill();
  ctx.strokeStyle = "#7FA8BC";
  ctx.lineWidth = 2;
  ctx.stroke();
  // Graticule every 2 degrees, labelled.
  ctx.strokeStyle = "rgba(60,90,110,0.18)";
  ctx.fillStyle = "#5B7487";
  ctx.font = "500 14px sans-serif";
  ctx.lineWidth = 1;
  for (let lon = 48; lon <= 54; lon += 2) { const [x] = px(lon, SEA.south); ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); ctx.fillText(`${lon}°E`, x + 4, h - 8); }
  for (let lat = 38; lat <= 46; lat += 2) { const [, y] = px(SEA.west, lat); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.fillText(`${lat}°N`, 6, y - 4); }
  const ring = incident.geometry?.coordinates?.[0];
  if (ring && ring.length > 2) {
    ctx.beginPath();
    ring.forEach(([lon, lat], i) => { const [x, y] = px(lon, lat); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
    ctx.fillStyle = "rgba(215, 38, 61, 0.55)";
    ctx.fill();
  }
  const [x, y] = px(incident.lng, incident.lat);
  ctx.beginPath();
  ctx.arc(x, y, 16, 0, Math.PI * 2);
  ctx.strokeStyle = "#D7263D";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#D7263D";
  ctx.fill();
  ctx.fillStyle = "#163147";
  ctx.font = "600 15px sans-serif";
  ctx.fillText("N ↑", w - 48, 26);
  return canvas.toDataURL("image/png");
}
