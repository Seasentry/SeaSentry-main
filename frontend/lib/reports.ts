// ============================================================
// Report exports: incident PDF, scan PDF, overview PDF and CSV.
// Text follows the selected UI language; every value keeps its
// provenance label (measured, reported, calculated, estimate).
// Downloading a PDF and archiving it to the report history are
// separate operations with separate results.
// ============================================================

import { createPdf } from "@/lib/pdf";
import { annotateOptical, annotateSar, fetchEvidence, renderLocatorMap } from "@/lib/report-images";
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

const utc = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
/** Short area for a tile: km² from one square kilometre up. */
const tileArea = (m2: number) => (m2 >= 1e6 ? `${(m2 / 1e6).toFixed(1)} km²` : `${Math.round(m2).toLocaleString("en-US")} m²`);
const tileVolume = (l: number) => (l >= 1e6 ? `≈ ${Math.round(l / 1000).toLocaleString("en-US")} m³` : `≈ ${litres(l)} L`);
const litres = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US"));
/** Film thickness (µm) per Bonn Agreement appearance class; the last is open-ended. */
const APPEARANCE_UM: [number, number | null][] = [[0.04, 0.3], [0.3, 5], [5, 50], [50, 200], [200, null]];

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
  const areaText = incident.areaM2 >= 1e6 ? `${(incident.areaM2 / 1e6).toFixed(2)} km²` : formatAreaM2(incident.areaM2);
  const score = measured ? `${Math.round(incident.aiProbability * 100)}%` : null;

  // Satellite pictures: the backend's radar pass and optical image around the incident, with the
  // measured outline drawn on the radar. Missing pieces are reported on the page, not skipped silently.
  const evidence = await fetchEvidence(incident);
  const sarUrl = evidence?.sar ? await annotateSar(evidence, incident).catch(() => null) : null;
  const opticalUrl = evidence?.optical ? await annotateOptical(evidence, incident).catch(() => null) : null;
  const storedTile = incident.sarImageBase64 ? `data:image/png;base64,${incident.sarImageBase64}` : null;
  const storedOverlay = incident.sarOverlayBase64 ? `data:image/png;base64,${incident.sarOverlayBase64}` : null;
  const locator = renderLocatorMap(incident);
  const sarFigure = evidence?.sar && sarUrl ? { dataUrl: sarUrl, caption: f.sarCaption(evidence.sar.platform), detail: f.sarDetail(`${fullTime(evidence.sar.acquired, lang)} / ${utc(evidence.sar.acquired)}`, evidence.sar.scenes[0] ?? "—", evidence.sar.polarization ?? "VV") } : null;
  const opticalFigure = evidence?.optical && opticalUrl ? { dataUrl: opticalUrl, caption: f.opticalCaption(evidence.optical.platform), detail: f.opticalDetail(`${fullTime(evidence.optical.acquired, lang)} / ${utc(evidence.optical.acquired)}`, evidence.optical.cloudCover ?? 0, evidence.optical.scenes[0] ?? "—") } : null;

  // ── Cover ──
  pdf.banner(`SeaSentry · ${f.banner}`, docNo);
  pdf.docControl([
    [f.docNo, docNo],
    [f.revision, "1"],
    [f.issued, `${now.slice(0, 10)} (UTC)`],
    [f.classification, f.classificationValue],
  ]);
  pdf.title(incident.title || incident.location, `${incident.location} · ${incident.lat.toFixed(4)}°N, ${incident.lng.toFixed(4)}°E · ${p.generated(fullTime(now, lang))}`);
  pdf.tiles([
    { label: f.tileRisk, value: t.risk[incident.risk] },
    { label: f.tileArea, value: tileArea(incident.areaM2) },
    { label: f.tileVolume, value: tileVolume(volumeL) },
    { label: f.tileScore, value: score ?? d.notMeasured },
    { label: f.tileTier, value: f.tier[incident.risk].split(":")[0] },
  ]);
  pdf.figurePair(
    sarFigure ?? (storedOverlay ? { dataUrl: storedOverlay, caption: f.storedOverlay } : null),
    locator ? { dataUrl: locator, caption: f.locatorCaption } : null,
    sarFigure || storedOverlay ? "" : f.sarMissing(evidence?.sarError ?? d.noImagery),
    "—",
  );
  pdf.heading(f.sectionSummary);
  pdf.paragraph(f.summary(fullTime(incident.timestamp, lang), incident.location, incident.detectionSource, areaText, t.risk[incident.risk], score, t.status[incident.status]), 10);
  pdf.paragraph(f.priorityNote, 8.5, true);
  pdf.pageBreak();

  // ── 2. Initial spill report ──
  pdf.heading(f.sectionInitial);
  pdf.formRow({ label: f.spillTime, value: f.spillTimeUnknown(fullTime(incident.timestamp, lang)), priority: true }, { label: f.reportTime, value: fullTime(now, lang) });
  pdf.formRow({ label: f.discovered, value: `${fullTime(incident.timestamp, lang)} (${incident.detectionSource})`, priority: true }, { label: f.sightedBy, value: incident.detectionSource });
  pdf.formRow({ label: f.location, value: `${incident.location}, ${incident.lat.toFixed(4)}°N, ${incident.lng.toFixed(4)}°E`, priority: true }, { label: f.reportedBy, value: incident.humanDecisionBy || f.manual });
  pdf.formRow({ label: f.areaBlock, value: f.manual, priority: true }, { label: d.status, value: t.status[incident.status] });
  pdf.formRow({ label: f.description, value: incident.title || incident.location, priority: true });
  pdf.formRow({ label: `${f.spillSource} (${f.suspected})`, value: incident.estimatedCause || "—", priority: true });
  pdf.formRow({ label: f.material, value: f.materialPending, priority: true });
  pdf.formRow({ label: `${f.quantity} (${d.estimateTag})`, value: volumeText, priority: true }, { label: f.rate, value: f.manual });
  pdf.formRow({ label: `${f.size} (${measured ? d.measuredTag : d.reportedTag})`, value: f.sizeValue(areaText, `${lengthKm.toFixed(2)} km`) });
  if (estimate?.available) pdf.formRow({ label: `${f.movement} (${d.calculationTag})`, value: d.driftSpeedToward(estimate.driftSpeedKmh, compassLabel(estimate.downwindBearingDeg)) });
  pdf.formRow({ label: f.hazard, value: t.risk[incident.risk], priority: true });

  // ── 3. Satellite evidence ──
  pdf.heading(f.sectionEvidence, 100);
  pdf.figurePair(sarFigure, opticalFigure, f.sarMissing(evidence?.sarError ?? d.noImagery), f.opticalMissing(evidence?.opticalError ?? d.noImagery));
  if (evidence?.optical) {
    const gap = Math.abs(Date.parse(evidence.optical.acquired) - Date.parse(incident.timestamp)) / 86_400_000;
    if (gap >= 1) pdf.paragraph(f.opticalGap(Math.round(gap)), 8.5, true);
  }
  if (storedTile) pdf.figurePair({ dataUrl: storedTile, caption: f.storedTile, detail: incident.detectionSource }, storedOverlay ? { dataUrl: storedOverlay, caption: f.storedOverlay } : null, "", "—");
  pdf.field(d.decision, d.humanDecision[incident.humanDecision as keyof typeof d.humanDecision] ?? incident.humanDecision);
  if (incident.humanDecisionBy) pdf.field(d.specialist, incident.humanDecisionBy);
  if (incident.humanDecisionAt) pdf.field(d.decidedAt, fullTime(incident.humanDecisionAt, lang));
  if (incident.humanDecisionNote) pdf.field(d.notes, incident.humanDecisionNote);
  if (measured) {
    pdf.field(d.detectorScore, `${Math.round(incident.aiProbability * 100)}% (${d.measuredTag})`);
    if (incident.texturePct != null && incident.edgePct != null && incident.contrastPct != null) pdf.field(f.subScores, f.subScoreValue(Math.round(incident.texturePct), Math.round(incident.edgePct), Math.round(incident.contrastPct)));
    pdf.paragraph(d.detectorScoreNote, 9, true);
  } else {
    pdf.field(d.detectorScore, d.notMeasured);
  }
  if (incident.aiSummary) pdf.paragraph(incident.aiSummary);
  pdf.paragraph(f.volumeAssumption(thicknessMm), 8.5, true);

  // ── 4. Location and drift ──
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

  // ── 5. Volume scenarios ──
  pdf.heading(f.sectionVolume, 50);
  pdf.paragraph(f.volumeIntro(areaText), 9);
  pdf.table(
    f.volumeCols,
    APPEARANCE_UM.map(([low, high], i) => [
      f.appearances[i],
      high === null ? `> ${low} µm` : `${low} – ${high} µm`,
      high === null ? `> ${litres(incident.areaM2 * low * 1e-3)} L` : `${litres(incident.areaM2 * low * 1e-3)} – ${litres(incident.areaM2 * high * 1e-3)} L`,
    ]),
    [34, 30, 46],
  );
  pdf.paragraph(f.volumeNote, 8.5, true);

  // ── 6. Notification ──
  pdf.heading(f.sectionNotify, 50);
  pdf.formRow({ label: f.notifyTime, value: fullTime(incident.timestamp, lang) }, { label: f.notifySubstance, value: f.notifyPending });
  pdf.formRow({ label: f.notifyDescription, value: incident.title || incident.location });
  pdf.formRow({ label: `${f.notifyVolume} (${d.estimateTag})`, value: volumeText });
  pdf.formRow({ label: f.notifyImmediate, value: incident.status === "rejected" ? "—" : `${materials.team} (${f.planned})` });
  pdf.formRow({ label: f.notifyCorrective, value: f.notifyPending });
  pdf.paragraph(`${f.regulatorHeading}: ${volumeL > 50 ? f.regulatorAbove : f.regulatorBelow}`, 10);
  pdf.paragraph(f.regulatorNote, 8.5, true);

  // ── 7. Tier ──
  pdf.heading(f.sectionTier, 24);
  pdf.formRow({ label: f.tierLabel, value: f.tier[incident.risk] });
  pdf.paragraph(f.tierNote, 8.5, true);

  // ── 8. Resources ──
  if (incident.status !== "rejected") {
    pdf.heading(`${f.sectionResources} (${d.estimateTag}, ${f.planned})`, 50);
    pdf.paragraph(d.requirementsNote, 9, true);
    pdf.table(f.resCols, [
      [f.resBoom, `${materials.boomMeters} m`, f.resBoomBasis],
      [f.resSorbent, `${materials.sorbentKg} kg`, `${f.resSorbentBasis} (${materials.oilMassKg} kg; ${d.sorbentRatioNote(SORBENT_RATIO_G, materials.oilMassKg)})`],
      [f.resSkimmers, String(materials.skimmerUnits), f.resSkimmersBasis],
      [f.resVessels, String(materials.vesselCount), f.resVesselsBasis],
      [f.resDuration, `${materials.durationHours} h`, f.resDurationBasis],
      [f.resCost, `$${materials.estimatedCostUsd.toLocaleString("en-US")}`, f.resCostBasis],
    ], [30, 24, 56]);
  }

  // ── 9. Timeline ──
  pdf.heading(f.sectionTimeline, 40);
  const events: string[][] = [[fullTime(incident.timestamp, lang), f.evDetected, incident.detectionSource]];
  if (incident.humanDecisionAt) events.push([fullTime(incident.humanDecisionAt, lang), d.humanDecision[incident.humanDecision as keyof typeof d.humanDecision] ?? incident.humanDecision, incident.humanDecisionBy || f.evDecision]);
  events.push([fullTime(now, lang), f.evReport, f.evSystem]);
  pdf.table(f.timelineCols, events, [34, 46, 30]);

  // ── 10. Items to complete by hand, notification log ──
  pdf.heading(f.sectionOpen, 60);
  [f.openRelease, f.openMaterial, f.openAppearance, f.openRecovered, f.openWeather, f.openEffects, f.openAgencies].forEach((label) => pdf.blank(label));
  pdf.heading(f.notifyLogHeading, 40);
  pdf.table(f.notifyLogCols, [["", "", "", ""], ["", "", "", ""], ["", "", "", ""]], [36, 22, 30, 22]);

  // ── 11. Sign-off ──
  pdf.heading(f.sectionSignoff, 36);
  pdf.signoff([f.prepared, f.reviewed, f.approved], [f.signName, f.signSignature, f.signDate]);

  // ── 12. Sources and method ──
  pdf.heading(f.sectionSources, 40);
  f.sources.forEach((line) => pdf.paragraph(`• ${line}`, 8.5, true));
  if (evidence?.attribution) pdf.paragraph(evidence.attribution, 8.5, true);
  pdf.paragraph(f.disclaimer, 8.5);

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

const OVERVIEW_EVIDENCE_LIMIT = 6;

export async function downloadOverviewPdf(report: ReportSummary, risk: RiskCounts, history: SavedReport[], incidents: Incident[], t: Translations, lang: Language) {
  const r = t.reports;
  const f = t.pdf.form;
  const d = t.incidentDetail;
  // Newest first; the pictures are fetched in parallel and each falls back to the stored tile.
  const listed = [...incidents].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const shown = listed.slice(0, OVERVIEW_EVIDENCE_LIMIT);
  const evidences = await Promise.all(shown.map((i) => fetchEvidence(i)));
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

  if (listed.length) {
    pdf.heading(f.registerTitle);
    pdf.table(f.registerCols, listed.map((i, n) => [String(n + 1), `${i.displayId} ${i.title || i.location}`, `${utc(i.timestamp)}`, tileArea(i.areaM2), t.risk[i.risk], t.status[i.status]]), [10, 70, 36, 24, 20, 30]);
    pdf.pageBreak();
    pdf.heading(f.evidenceTitle);
    for (let n = 0; n < shown.length; n++) {
      const incident = shown[n];
      const evidence = evidences[n];
      pdf.heading(`${incident.displayId} · ${incident.title || incident.location}`, 95);
      pdf.paragraph(`${incident.location} · ${incident.lat.toFixed(4)}°N, ${incident.lng.toFixed(4)}°E · ${fullTime(incident.timestamp, lang)} · ${tileArea(incident.areaM2)} · ${t.risk[incident.risk]}`, 9, true);
      const sarUrl = evidence?.sar ? await annotateSar(evidence, incident).catch(() => null) : null;
      const opticalUrl = evidence?.optical ? await annotateOptical(evidence, incident).catch(() => null) : null;
      const storedOverlay = incident.sarOverlayBase64 ? `data:image/png;base64,${incident.sarOverlayBase64}` : null;
      const sarFigure = evidence?.sar && sarUrl ? { dataUrl: sarUrl, caption: f.sarCaption(evidence.sar.platform), detail: f.sarDetail(`${fullTime(evidence.sar.acquired, lang)} / ${utc(evidence.sar.acquired)}`, evidence.sar.scenes[0] ?? "—", evidence.sar.polarization ?? "VV") } : storedOverlay ? { dataUrl: storedOverlay, caption: f.storedOverlay } : null;
      const opticalFigure = evidence?.optical && opticalUrl ? { dataUrl: opticalUrl, caption: f.opticalCaption(evidence.optical.platform), detail: f.opticalDetail(`${fullTime(evidence.optical.acquired, lang)} / ${utc(evidence.optical.acquired)}`, evidence.optical.cloudCover ?? 0, evidence.optical.scenes[0] ?? "—") } : null;
      pdf.figurePair(sarFigure, opticalFigure, f.sarMissing(evidence?.sarError ?? d.noImagery), f.opticalMissing(evidence?.opticalError ?? d.noImagery));
      if (incident.aiSummary) pdf.paragraph(incident.aiSummary, 9);
    }
    if (listed.length > shown.length) pdf.paragraph(`+${listed.length - shown.length}`, 8.5, true);
  }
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

