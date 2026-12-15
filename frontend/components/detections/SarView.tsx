"use client";

import { useId, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { SpillDetection } from "@/lib/detections/cases";
import type { DetectionStrings } from "@/lib/detections/strings";

const KM_PER_DEG_LAT = 110.574;
const SCALE_STEPS_KM = [0.5, 1, 2, 5, 10, 20];

/** Real Sentinel-1 chip with the detector's outline on top, a scale bar and the data badge. */
export default function SarView({ detection, s }: { detection: SpillDetection; s: DetectionStrings }) {
  const [showOutline, setShowOutline] = useState(true);
  const toggleId = useId();
  const { image, bbox, size } = detection.scene;
  const [west, south, east, north] = bbox;
  const widthKm = (north - south) * KM_PER_DEG_LAT;
  const barKm = [...SCALE_STEPS_KM].reverse().find((km) => km <= widthKm * 0.3) ?? SCALE_STEPS_KM[0];
  const points = detection.polygon
    .map(([lat, lon]) => `${(((lon - west) / (east - west)) * size).toFixed(1)},${(((north - lat) / (north - south)) * size).toFixed(1)}`)
    .join(" ");

  return (
    <figure className="sar-view">
      <div className="sar-frame">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt={s.sarAlt(detection.name, detection.detectedAt.slice(0, 10))} className="sar-canvas" width={size} height={size} />
        <svg className="sar-canvas sar-mask" viewBox={`0 0 ${size} ${size}`} aria-hidden="true" style={{ display: showOutline ? undefined : "none" }}>
          <polygon points={points} fill="rgb(34 211 238 / .18)" stroke="rgb(34 211 238)" strokeWidth={size / 340} strokeLinejoin="round" />
        </svg>
        <span className="demo-badge demo-badge--real demo-badge--overlay"><ShieldCheck size={12} aria-hidden="true" />{s.realBadge}</span>
        <div className="sar-scale" aria-hidden="true">
          <span className="sar-scale-bar" style={{ width: `${(barKm / widthKm) * 100}%` }} />
          <span>{barKm < 1 ? `${barKm * 1000} m` : `${barKm} km`}</span>
        </div>
        <span className="sar-north" aria-hidden="true">N ↑</span>
      </div>
      <figcaption className="sar-caption">
        <span>{s.sarCaption(detection.scene.polarization)}</span>
        <label className="sar-toggle" htmlFor={toggleId}>
          <input id={toggleId} type="checkbox" role="switch" checked={showOutline} onChange={(e) => setShowOutline(e.target.checked)} />
          {s.showMask}
        </label>
      </figcaption>
      <p className="sar-credit">{detection.attribution}</p>
    </figure>
  );
}
