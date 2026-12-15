import { distanceKm } from "@/lib/geo";
import type { Incident, OpsVessel } from "@/lib/types";

export type VesselStatus = "In port" | "Approaching" | "Transiting";

export type Vessel = {
  id: string;
  name: string;
  portId: string;
  lat: number;
  lng: number;
  distanceKm: number;
  speedKnots: number;
  heading: number;
  status: VesselStatus;
  type: string;
};

/** The fixed demo vessel register behind the map's "Vessels" layer. These
 * positions are static, not tracked: live positions come from the separate
 * AIS layer (GET /vessels/live, backend app/ais.py). */
export const DEMO_VESSELS: Vessel[] = [
  {
    id: "v-001",
    name: "Kapitan Rashid",
    portId: "baku",
    lat: 40.369,
    lng: 49.866,
    distanceKm: 0.8,
    speedKnots: 2.1,
    heading: 45,
    status: "Approaching",
    type: "Tanker",
  },
  {
    id: "v-002",
    name: "Neftchi",
    portId: "baku",
    lat: 40.368,
    lng: 49.848,
    distanceKm: 0.3,
    speedKnots: 0.0,
    heading: 180,
    status: "In port",
    type: "Supply",
  },
  {
    id: "v-003",
    name: "Xazar Star",
    portId: "baku",
    lat: 40.37,
    lng: 49.87,
    distanceKm: 4.2,
    speedKnots: 12.5,
    heading: 320,
    status: "Transiting",
    type: "Cargo",
  },
  {
    id: "v-004",
    name: "Sahil",
    portId: "baku",
    lat: 40.365,
    lng: 49.853,
    distanceKm: 1.1,
    speedKnots: 0.3,
    heading: 90,
    status: "In port",
    type: "Patrol",
  },
  {
    id: "v-005",
    name: "Absheron",
    portId: "baku",
    lat: 40.37,
    lng: 49.88,
    distanceKm: 6.7,
    speedKnots: 8.2,
    heading: 215,
    status: "Transiting",
    type: "Tanker",
  },
  {
    id: "v-006",
    name: "Caspian Eagle",
    portId: "sumgait",
    lat: 40.615,
    lng: 49.641,
    distanceKm: 0.5,
    speedKnots: 1.0,
    heading: 200,
    status: "Approaching",
    type: "Cargo",
  },
  {
    id: "v-007",
    name: "Sumgait-1",
    portId: "sumgait",
    lat: 40.62,
    lng: 49.638,
    distanceKm: 0.2,
    speedKnots: 0.0,
    heading: 0,
    status: "In port",
    type: "Supply",
  },
  {
    id: "v-008",
    name: "Azeri Pride",
    portId: "sumgait",
    lat: 40.465,
    lng: 50.25,
    distanceKm: 18.0,
    speedKnots: 9.4,
    heading: 160,
    status: "Transiting",
    type: "Tanker",
  },
  {
    id: "v-009",
    name: "Southern Cross",
    portId: "alyat",
    lat: 39.962,
    lng: 49.434,
    distanceKm: 0.6,
    speedKnots: 1.8,
    heading: 30,
    status: "Approaching",
    type: "Cargo",
  },
  {
    id: "v-010",
    name: "Alyat Ranger",
    portId: "alyat",
    lat: 39.958,
    lng: 49.43,
    distanceKm: 0.2,
    speedKnots: 0.0,
    heading: 270,
    status: "In port",
    type: "Patrol",
  },
  {
    id: "v-011",
    name: "Response V-1",
    portId: "sangachal",
    lat: 40.195,
    lng: 49.52,
    distanceKm: 1.4,
    speedKnots: 6.2,
    heading: 250,
    status: "Transiting",
    type: "Response",
  },
];

const VESSEL_MMSI: Record<string, string> = {
  "v-001": "423001111",
  "v-002": "423001222",
  "v-003": "423001333",
  "v-004": "423001444",
  "v-005": "423001555",
  "v-006": "423002111",
  "v-007": "423002222",
  "v-008": "423002333",
  "v-009": "423003111",
  "v-010": "423003222",
  "v-011": "423009999",
};

/** Register vessels with their status derived from nearby open incidents:
 * a vessel within 3 km of a high-risk or under-review incident is flagged
 * "Suspicious", and any incident within 25 km is linked to it. */
export function getEnrichedVessels(incidents: Incident[]): OpsVessel[] {
  const active = incidents.filter((i) => i.status !== "resolved" && i.status !== "rejected");

  return DEMO_VESSELS.map((v) => {
    const linked = incidents.find((i) => i.relatedVesselId === v.id || i.affectedVesselIds.includes(v.id));
    let nearest = linked;
    let nearestDist = linked ? distanceKm(v.lat, v.lng, linked.lat, linked.lng) : Number.POSITIVE_INFINITY;

    if (!nearest) {
      for (const inc of active) {
        const d = distanceKm(v.lat, v.lng, inc.lat, inc.lng);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = inc;
        }
      }
    }

    const suspicious = nearest && nearestDist < 3 && (nearest.risk === "HIGH" || nearest.status === "under_review");

    return {
      id: v.id,
      name: v.name,
      mmsi: VESSEL_MMSI[v.id] || `42300${v.id.replace(/\D/g, "").padStart(4, "0")}`,
      type: v.type,
      lat: v.lat,
      lng: v.lng,
      speedKnots: v.speedKnots,
      heading: v.heading,
      status: v.type === "Response" ? "Response" : suspicious ? "Suspicious" : v.status,
      portId: v.portId,
      relatedIncidentId: nearest && nearestDist < 25 ? nearest.id : undefined,
      lastUpdate: "2026-08-10T07:00:00Z",
    };
  });
}

export function getVesselById(id?: string) {
  if (!id) return undefined;
  return DEMO_VESSELS.find((v) => v.id === id);
}
