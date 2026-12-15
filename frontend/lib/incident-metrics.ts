import type { HumanDecision, Incident, IncidentStats, IncidentStatus, ReportSummary, ReviewStatus } from "./types";

/** Open incidents that still need a specialist's review decision
 * (new, or under review without a confirmation — escalations included). */
export function needsDecision(incident: Incident) {
  return incident.status === "detected" || (incident.status === "under_review" && incident.humanDecision !== "confirmed_spill");
}

/** A real Sentinel-1 scan with stored imagery — the only incidents whose
 * detector scores were actually measured. */
export function isMeasuredScan(incident: Incident) {
  return incident.id !== "inc-live" && incident.detectionSource === "Sentinel-1 SAR" && Boolean(incident.sarImageBase64);
}

/** Average detector score over measured scans only. Manual reports (score 0)
 * and demo records never dilute it; null when there is nothing measured. */
export function scanConfidence(incidents: Incident[]): number | null {
  const scans = incidents.filter((incident) => isMeasuredScan(incident) && Number.isFinite(incident.aiProbability));
  return scans.length ? scans.reduce((total, incident) => total + incident.aiProbability, 0) / scans.length : null;
}

/** Current review state of measured SAR detections — not a model accuracy metric. */
export function sarReviewOutcomes(incidents: Incident[]) {
  const scans = incidents.filter(isMeasuredScan);
  return {
    total: scans.length,
    pending: scans.filter(needsDecision).length,
    confirmed: scans.filter((i) => i.status === "under_review" && i.humanDecision === "confirmed_spill").length,
    cleaning: scans.filter((i) => i.status === "cleaning").length,
    resolved: scans.filter((i) => i.status === "resolved").length,
    rejected: scans.filter((i) => i.status === "rejected").length,
  };
}

export function incidentProvenance(incident: Incident, lang: "en" | "az") {
  if (incident.id === "inc-live") return lang === "az" ? "Demo ssenarisi" : "Demo scenario";
  if (incident.detectionSource === "Manual report") return lang === "az" ? "Əl ilə bildiriş" : "Manual report";
  if (isMeasuredScan(incident)) return lang === "az" ? "SAR ölçməsi" : "SAR scan";
  if (incident.detectionSource === "Sentinel-1 SAR (visual review)" && incident.sarImageBase64) return lang === "az" ? "Radar təsviri, vizual baxış" : "Radar image, visual review";
  if (incident.detectionSource === "Example data") return lang === "az" ? "Nümunə məlumat" : "Example data";
  return lang === "az" ? "Demo / təsvir yoxdur" : "Demo / no imagery";
}

export type DecisionAction = "confirm" | "reject" | "escalate" | "mark_cleaning" | "resolve";
export type DecisionStage = "pending" | "escalated" | "confirmed" | "cleaning" | "resolved" | "rejected";

export function decisionStage(incident: Incident): DecisionStage {
  if (incident.status === "rejected") return "rejected";
  if (incident.status === "resolved") return "resolved";
  if (incident.status === "cleaning") return "cleaning";
  if (incident.status === "under_review" && incident.humanDecision === "confirmed_spill") return "confirmed";
  if (incident.humanDecision === "escalated") return "escalated";
  return "pending";
}

/** The one decision rule the UI follows. Payload action names are the
 * backend's own and must not change. */
export function decisionActions(incident: Incident): DecisionAction[] {
  switch (decisionStage(incident)) {
    case "pending": return ["confirm", "reject", "escalate"];
    case "escalated": return ["confirm", "reject"];
    case "confirmed": return ["mark_cleaning"];
    case "cleaning": return ["resolve"];
    default: return [];
  }
}

export type DashboardKpis = {
  activeIncidents: number;
  highRisk: number;
  detectedAreaM2: number;
  cleanedAreaM2: number;
  /** Mean detector score of measured SAR scans; null when none exist. */
  aiConfidence: number | null;
};

function isClosedStatus(status: IncidentStatus) {
  return status === "resolved" || status === "rejected";
}

export function getDashboardKpis(incidents: Incident[]): DashboardKpis {
  const active = incidents.filter((i) => !isClosedStatus(i.status));
  const cleaned = incidents.filter(
    (i) => i.status === "resolved"
  );
  const highRisk = incidents.filter(
    (i) => i.risk === "HIGH" && !isClosedStatus(i.status)
  );
  // Only measured SAR scans have a detector score; manual reports carry 0.
  const avgConfidence = scanConfidence(incidents);

  return {
    activeIncidents: active.length,
    highRisk: highRisk.length,
    detectedAreaM2: active.reduce((s, i) => s + i.areaM2, 0),
    cleanedAreaM2: cleaned.reduce((s, i) => s + i.areaM2, 0),
    aiConfidence: avgConfidence === null ? null : Math.round(avgConfidence * 100) / 100,
  };
}

export function getIncidentStats(incidents: Incident[]): IncidentStats {
  return {
    total: incidents.length,
    active: incidents.filter((i) => !isClosedStatus(i.status)).length,
    highRisk: incidents.filter(
      (i) => i.risk === "HIGH" && !isClosedStatus(i.status)
    ).length,
    underReview: incidents.filter((i) => i.status === "detected" || (i.status === "under_review" && i.humanDecision !== "confirmed_spill")).length,
    resolved: incidents.filter((i) => i.status === "resolved").length,
  };
}

function deriveReviewStatus(i: {
  status: IncidentStatus;
  humanDecision: HumanDecision;
}): ReviewStatus {
  if (i.status === "rejected" || i.humanDecision === "false_positive") return "REJECTED";
  if (i.status === "resolved") return "RESOLVED";
  if (i.status === "cleaning") return "CLEANING";
  if (i.humanDecision === "escalated") return "ESCALATED";
  if (
    i.humanDecision === "confirmed_spill" ||
    i.humanDecision === "response_approved"
  ) {
    return "CONFIRMED";
  }
  return "PENDING";
}

/** Fills the fields an incident row may lack (older API rows, locally built
 * incidents) with values derived from the fields it does have. */
export function hydrateIncident(raw: Record<string, unknown>): Incident {
  const status = raw.status as IncidentStatus;
  const humanDecision = raw.humanDecision as HumanDecision;
  const location = String(raw.location ?? "");
  const relatedVesselId = raw.relatedVesselId as string | undefined;
  const spillSource = String(raw.spillSource ?? "Unknown / natural seep");

  return {
    ...(raw as unknown as Incident),
    title: (raw.title as string) || `${location} Oil Spill`,
    detectionSource: (raw.detectionSource as Incident["detectionSource"]) || "Sentinel-1 SAR",
    estimatedCause:
      (raw.estimatedCause as string) ||
      `Possible ${spillSource.toLowerCase()} — requires specialist confirmation`,
    reviewStatus:
      (raw.reviewStatus as ReviewStatus) ||
      deriveReviewStatus({ status, humanDecision }),
    affectedVesselIds:
      (raw.affectedVesselIds as string[]) ||
      (relatedVesselId ? [relatedVesselId] : []),
  };
}

export function getReportSummary(incidents: Incident[]): ReportSummary {
  const kpis = getDashboardKpis(incidents);
  const stats = getIncidentStats(incidents);
  return {
    totalIncidents: stats.total,
    totalDetectedAreaM2: incidents.reduce((sum, incident) => sum + incident.areaM2, 0),
    totalCleanedAreaM2: kpis.cleanedAreaM2,
    averageAiConfidence: kpis.aiConfidence === null ? null : Math.round(kpis.aiConfidence * 100),
    highRiskCount: stats.highRisk,
    resolvedCount: stats.resolved,
    underReviewCount: stats.underReview,
  };
}
