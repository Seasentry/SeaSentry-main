// ============================================================
// Report exports: incident PDF, scan PDF, overview PDF and CSV.
// Text follows the selected UI language; every value keeps its
// provenance label (measured, reported, calculated, estimate).
// Downloading a PDF and archiving it to the report history are
// separate operations with separate results.
// ============================================================

import { createPdf } from "@/lib/pdf";
import { formatAreaM2 } from "@/lib/format";
import { compassLabel, OIL_FILM_THICKNESS_M, SORBENT_RATIO_G, type ResponseMaterials, type SpillSourceResult } from "@/lib/spill-physics";
import { isMeasuredScan } from "@/lib/incident-metrics";
import { formatWorkspaceDateTime, formatWorkspaceTime } from "@/lib/workspace-url";
import { LIVE_INCIDENT_ID } from "@/lib/incident-store";
import type { Language, Translations } from "@/lib/i18n";
import type { Incident, ReportSummary } from "@/lib/types";

export type SavedReport = {
  id: string;
  incidentId: string;
  incidentDisplayId: string;
  incidentTitle: string;
  team: string;
  estimatedCostUsd: number;
  generatedBy: string;
  generatedAt: string;
};

export type ScanLog = {
  id: string;
  lat: number;
  lng: number;
  fromDate?: string | null;
  toDate?: string | null;
  createdAt: string;
  found: boolean;
  aiProbability: number;
  areaM2: number;
  sarImageBase64?: string | null;
  incidentId?: string | null;
  requestedBy?: string | null;
};

const stamp = () => new Date().toISOString().slice(0, 10);
const when = (iso: string, lang: Language) => `${formatWorkspaceTime(iso, lang)} AZT`;
const fullTime = (iso: string, lang: Language) => `${formatWorkspaceDateTime(iso, lang)} AZT`;

export async function downloadIncidentPdf(incident: Incident, materials: ResponseMaterials, estimate: SpillSourceResult | null, t: Translations, lang: Language) {
  const p = t.pdf;
  const f = p.form;
  const d = t.incidentDetail;
  const pdf = await createPdf();
  const now = new Date().toISOString();
  const measured = isMeasuredScan(incident);
  const volumeL = incident.areaM2 * OIL_FILM_THICKNESS_M * 1000;
  const thicknessMm = OIL_FILM_THICKNESS_M * 1000;
  const lengthKm = Math.sqrt(incident.areaM2) / 1000;
  const docNo = `SS-${incident.displayId.replace("#", "")}-R1`;
  const volumeText = f.quantityValue(Math.round(volumeL).toLocaleString("en-US"), materials.oilMassKg.toLocaleString("en-US"), thicknessMm);

  pdf.banner(`SeaSentry · ${f.banner}`, docNo);
  pdf.docControl([
    [f.docNo, docNo],
    [f.revision, "1"],
    [f.issued, `${now.slice(0, 10)} (UTC)`],
    [f.classification, f.classificationValue],
  ]);
  pdf.paragraph(f.priorityNote, 8.5, true);

  pdf.heading(f.sectionInitial);
  pdf.formRow({ label: f.spillTime, value: f.spillTimeUnknown(fullTime(incident.timestamp, lang)), priority: true }, { label: f.reportTime, value: fullTime(now, lang) });
  pdf.formRow({ label: f.discovered, value: `${fullTime(incident.timestamp, lang)} (${incident.detectionSource})`, priority: true }, { label: f.sightedBy, value: incident.detectionSource });
  pdf.formRow({ label: f.location, value: `${incident.location}, ${incident.lat.toFixed(4)}°N, ${incident.lng.toFixed(4)}°E`, priority: true }, { label: f.reportedBy, value: incident.humanDecisionBy || f.manual });
  pdf.formRow({ label: f.areaBlock, value: f.manual, priority: true }, { label: d.status, value: t.status[incident.status] });
  pdf.formRow({ label: f.description, value: incident.title || incident.location, priority: true });
  pdf.formRow({ label: `${f.spillSource} (${f.suspected})`, value: incident.estimatedCause || "—", priority: true });
  pdf.formRow({ label: f.material, value: f.materialPending, priority: true });
  pdf.formRow({ label: `${f.quantity} (${d.estimateTag})`, value: volumeText, priority: true }, { label: f.rate, value: f.manual });
  pdf.formRow({ label: `${f.size} (${measured ? d.measuredTag : d.reportedTag})`, value: f.sizeValue(formatAreaM2(incident.areaM2), `${lengthKm.toFixed(2)} km`) });
  if (estimate?.available) pdf.formRow({ label: `${f.movement} (${d.calculationTag})`, value: d.driftSpeedToward(estimate.driftSpeedKmh, compassLabel(estimate.downwindBearingDeg)) });
  pdf.formRow({ label: f.hazard, value: t.risk[incident.risk], priority: true });

  pdf.heading(f.sectionNotify);
  pdf.formRow({ label: f.notifyTime, value: fullTime(incident.timestamp, lang) }, { label: f.notifySubstance, value: f.notifyPending });
  pdf.formRow({ label: f.notifyDescription, value: incident.title || incident.location });
  pdf.formRow({ label: `${f.notifyVolume} (${d.estimateTag})`, value: volumeText });
  pdf.formRow({ label: f.notifyImmediate, value: incident.status === "rejected" ? "—" : `${materials.team} (${f.planned})` });
  pdf.formRow({ label: f.notifyCorrective, value: f.notifyPending });
  pdf.paragraph(`${f.regulatorHeading}: ${volumeL > 50 ? f.regulatorAbove : f.regulatorBelow}`, 10);
  pdf.paragraph(f.regulatorNote, 8.5, true);

  pdf.heading(f.sectionTier);
  pdf.formRow({ label: f.tierLabel, value: f.tier[incident.risk] });
  pdf.paragraph(f.tierNote, 8.5, true);

  pdf.heading(f.sectionEvidence);
  pdf.field(d.decision, d.humanDecision[incident.humanDecision as keyof typeof d.humanDecision] ?? incident.humanDecision);
  if (incident.humanDecisionBy) pdf.field(d.specialist, incident.humanDecisionBy);
  if (incident.humanDecisionAt) pdf.field(d.decidedAt, fullTime(incident.humanDecisionAt, lang));
  if (incident.humanDecisionNote) pdf.field(d.notes, incident.humanDecisionNote);
  if (measured) {
    pdf.field(d.detectorScore, `${Math.round(incident.aiProbability * 100)}% (${d.measuredTag})`);
    pdf.paragraph(d.detectorScoreNote, 9, true);
  } else {
    pdf.field(d.detectorScore, d.notMeasured);
  }
  if (incident.aiSummary) pdf.paragraph(incident.aiSummary);
  pdf.paragraph(f.volumeAssumption(thicknessMm), 8.5, true);
  if (incident.sarImageBase64) pdf.image(incident.sarImageBase64, d.originalSar, 72);
  if (incident.sarOverlayBase64) pdf.image(incident.sarOverlayBase64, d.aiOverlay, 72);
  if (!incident.sarImageBase64) pdf.paragraph(incident.detectionSource === "Manual report" ? d.noImageryManual : d.noImagery, 9, true);

  pdf.heading(`${f.sectionTrajectory} (${d.calculationTag})`);
  if (estimate?.available) {
    pdf.field(d.estimatedRuptureCoords, `${estimate.lat.toFixed(4)}°N, ${estimate.lng.toFixed(4)}°E`);
    pdf.field(d.distanceDrifted, d.distanceOverHours(estimate.distanceKm, estimate.hoursElapsed));
    pdf.field(d.driftSpeed, d.driftSpeedToward(estimate.driftSpeedKmh, compassLabel(estimate.downwindBearingDeg)));
    pdf.field(d.confidence, `${estimate.confidencePct}%`);
    pdf.paragraph(d.driftMethodNote, 9, true);
  } else {
    pdf.paragraph(estimate?.reason === "too-stale" ? d.tooStaleNote(estimate.hoursElapsed ?? 0) : d.windDataUnavailable, 9, true);
  }

  if (incident.status !== "rejected") {
    pdf.heading(`${f.sectionResources} (${d.estimateTag}, ${f.planned})`);
    pdf.paragraph(d.requirementsNote, 9, true);
    pdf.field(d.boomRequired, `${materials.boomMeters} m`);
    pdf.field(d.sorbentRequired, `${materials.sorbentKg} kg`);
    pdf.field(d.skimmerUnits, String(materials.skimmerUnits));
    pdf.field(d.supportVessels, String(materials.vesselCount));
    pdf.field(d.estimatedDuration, `${materials.durationHours} h`);
    pdf.field(d.costEstimate, `$${materials.estimatedCostUsd.toLocaleString("en-US")}`);
    pdf.paragraph(d.sorbentRatioNote(SORBENT_RATIO_G, materials.oilMassKg), 9, true);
  }

  pdf.heading(f.sectionOpen);
  [f.openRelease, f.openMaterial, f.openAppearance, f.openRecovered, f.openWeather, f.openEffects, f.openAgencies].forEach((label) => pdf.blank(label));

  pdf.heading(f.sectionSignoff, 36);
  pdf.signoff([f.prepared, f.reviewed, f.approved], [f.signName, f.signSignature, f.signDate]);

  pdf.save(`seasentry-incident-${incident.displayId.replace("#", "")}-${stamp()}.pdf`, p.footer);
}

/** Records the generated report in the backend history. The demo scenario
 * exists only in this browser and is never archived. */
export async function archiveIncidentReport(incident: Incident, materials: ResponseMaterials): Promise<{ ok: true } | { ok: false; error: string }> {
  if (incident.id === LIVE_INCIDENT_ID) return { ok: false, error: "simulation" };
  try {
    const res = await fetch("/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        incidentId: incident.id,
        incidentDisplayId: incident.displayId,
        incidentTitle: incident.title,
        team: materials.team,
        boomMeters: materials.boomMeters,
        sorbentKg: materials.sorbentKg,
        oilMassKg: materials.oilMassKg,
        skimmerUnits: materials.skimmerUnits,
        vesselCount: materials.vesselCount,
        durationHours: materials.durationHours,
        estimatedCostUsd: materials.estimatedCostUsd,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      return { ok: false, error: typeof data?.error === "string" ? data.error : `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function downloadScanPdf(scan: ScanLog, place: string | null, linkedIncident: string | null, t: Translations, lang: Language) {
  const r = t.reports;
  const pdf = await createPdf();
  pdf.title(t.pdf.scanTitle, t.pdf.generated(fullTime(new Date().toISOString(), lang)));
  pdf.heading(t.pdf.sectionScan);
  pdf.field(r.scanCoordinates, `${scan.lat.toFixed(4)}°N, ${scan.lng.toFixed(4)}°E${place ? ` (${place})` : ""}`);
  pdf.field(r.scanWhen, fullTime(scan.createdAt, lang));
  pdf.field(r.scanSearchWindow, scan.fromDate && scan.toDate ? `${scan.fromDate} → ${scan.toDate}` : r.scanDefaultWindow);
  pdf.field(r.scanRequestedBy, scan.requestedBy || "—");
  pdf.heading(r.scanResult);
  pdf.field(r.scanResult, scan.found ? r.scanFound(Math.round(scan.aiProbability * 100)) : r.scanNotFound);
  if (scan.found) pdf.field(r.scanArea, formatAreaM2(scan.areaM2));
  pdf.field(r.scanLinkedIncident, linkedIncident ?? r.scanNoIncident);
  if (scan.sarImageBase64) pdf.image(scan.sarImageBase64, t.incidentDetail.originalSar, 120);
  pdf.save(`seasentry-scan-${scan.id.slice(0, 8)}-${stamp()}.pdf`, t.pdf.footer);
}

type RiskCounts = Record<"HIGH" | "MEDIUM" | "LOW", number>;

export async function downloadOverviewPdf(report: ReportSummary, risk: RiskCounts, history: SavedReport[], t: Translations, lang: Language) {
  const r = t.reports;
  const pdf = await createPdf();
  pdf.title(t.pdf.overviewTitle, t.pdf.generated(fullTime(new Date().toISOString(), lang)));
  pdf.heading(t.pdf.sectionSummary);
  pdf.field(r.totalIncidents, String(report.totalIncidents));
  pdf.field(r.totalDetectedArea, formatAreaM2(report.totalDetectedAreaM2));
  pdf.field(r.totalCleanedArea, formatAreaM2(report.totalCleanedAreaM2));
  pdf.field(r.highRiskIncidents, String(report.highRiskCount));
  pdf.field(r.averageAiConfidence, report.averageAiConfidence === null ? t.incidentDetail.notMeasured : `${report.averageAiConfidence}%`);
  pdf.field(r.resolvedIncidents, String(report.resolvedCount));
  pdf.heading(r.riskDistribution);
  (["HIGH", "MEDIUM", "LOW"] as const).forEach((level) => {
    const pct = report.totalIncidents ? Math.round((risk[level] / report.totalIncidents) * 100) : 0;
    pdf.field(t.risk[level], `${risk[level]} (${pct}%)`);
  });
  pdf.heading(r.reportHistory);
  if (!history.length) pdf.paragraph(r.noReportsYet, 9, true);
  history.forEach((h) => pdf.field(`${h.incidentDisplayId}`, `${h.incidentTitle} · $${h.estimatedCostUsd.toLocaleString("en-US")} (${t.incidentDetail.estimateTag}) · ${h.generatedBy} · ${when(h.generatedAt, lang)}`));
  pdf.save(`seasentry-overview-${stamp()}.pdf`, t.pdf.footer);
}

export function downloadOverviewCsv(report: ReportSummary, risk: RiskCounts, history: SavedReport[], t: Translations, lang: Language) {
  const r = t.reports;
  const esc = (value: string | number) => {
    const s = String(value);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: (string | number)[][] = [
    [t.pdf.overviewTitle, fullTime(new Date().toISOString(), lang)],
    [],
    [t.pdf.csvMetric, t.pdf.csvValue],
    [r.totalIncidents, report.totalIncidents],
    [`${r.totalDetectedArea} (m²)`, report.totalDetectedAreaM2],
    [`${r.totalCleanedArea} (m²)`, report.totalCleanedAreaM2],
    [r.highRiskIncidents, report.highRiskCount],
    [`${r.averageAiConfidence} (%)`, report.averageAiConfidence ?? t.incidentDetail.notMeasured],
    [r.resolvedIncidents, report.resolvedCount],
    [],
    [t.incidentDetail.risk, t.pdf.csvCount],
    ...(["HIGH", "MEDIUM", "LOW"] as const).map((level) => [t.risk[level], risk[level]]),
    [],
    [r.colIncident, r.colTeam, `${r.colCost} (USD, ${t.incidentDetail.estimateTag})`, r.colGeneratedBy, r.colGeneratedAt],
    ...history.map((h) => [`${h.incidentDisplayId} - ${h.incidentTitle}`, h.team, h.estimatedCostUsd, h.generatedBy, when(h.generatedAt, lang)]),
  ];
  // BOM so spreadsheet apps read the Azerbaijani letters as UTF-8.
  const blob = new Blob(["﻿" + rows.map((row) => row.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `seasentry-overview-${stamp()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

