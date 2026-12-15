import type { IncidentStatus } from "@/lib/types";

export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  detected: "Detected",
  under_review: "Under Review",
  cleaning: "Cleaning",
  resolved: "Resolved",
  rejected: "Rejected",
};

export const HUMAN_DECISION_LABEL: Record<string, string> = {
  pending: "Pending specialist review",
  confirmed_spill: "Confirmed oil spill",
  false_positive: "False positive / rejected",
  response_approved: "Response approved",
  monitoring: "Continue monitoring",
  escalated: "Escalated to senior duty officer",
  resolved: "Resolved — cleanup complete",
};

/** "—" when no area was measured (0 or missing), never a misleading "0 m²". */
export function formatAreaM2(m2: number): string {
  if (!Number.isFinite(m2) || m2 <= 0) return "—";
  return `${m2.toLocaleString("en-US")} m²`;
}
