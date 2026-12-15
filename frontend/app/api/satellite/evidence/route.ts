import { NextResponse } from "next/server";
import { authHeaders, backendUrl } from "@/lib/server/backend";

/** Satellite pictures for an incident report: ?lat&lng&time (ISO) [&half]. The backend returns the
 * Sentinel-1 radar pass nearest that time and the clearest Sentinel-2 true-colour image around it. */
export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const lat = Number(search.get("lat"));
  const lng = Number(search.get("lng"));
  const time = search.get("time") ?? "";
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Number.isNaN(Date.parse(time))) {
    return NextResponse.json({ error: "lat, lng and time are required." }, { status: 400 });
  }
  let backend: string;
  try {
    backend = backendUrl();
  } catch {
    return NextResponse.json({ error: "Backend not configured." }, { status: 500 });
  }
  const headers = await authHeaders();
  if (!headers.Authorization) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }
  const query = new URLSearchParams({ lat: String(lat), lng: String(lng), time });
  const half = search.get("half");
  if (half && Number.isFinite(Number(half))) query.set("half", half);
  let res: Response;
  try {
    res = await fetch(`${backend}/satellite/evidence?${query}`, { headers, cache: "no-store", signal: AbortSignal.timeout(120_000) });
  } catch {
    return NextResponse.json({ error: "Could not reach the backend." }, { status: 502 });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) return NextResponse.json({ error: data?.detail || "Satellite pictures unavailable." }, { status: res.status });
  return NextResponse.json(data);
}
