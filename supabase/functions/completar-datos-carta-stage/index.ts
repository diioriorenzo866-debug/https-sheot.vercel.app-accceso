import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { getUalaStageConfig, UALA_AUTH_SANDBOX, UALA_CHECKOUT_SANDBOX } from "../_shared/uala-stage-config.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const { siteOrigin: SITE_URL } = getUalaStageConfig();
const corsHeaders = {
  "Access-Control-Allow-Origin": SITE_URL,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const natalSlugs = ["carta-natal-completa", "carta-natal-pdf", "carta-natal-infantil", "tarot-carta-natal", "tarot-revolucion-solar"];
const chartSlugs = ["carta-natal-completa", "carta-natal-pdf", "carta-natal-infantil", "tarot-carta-natal"];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}
async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(`database_http_${response.status}`);
  return data;
}
function validTimezone(value: string) {
  if (!/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date()); return true; }
  catch { return false; }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const origin = req.headers.get("origin");
  if (origin && origin !== SITE_URL) return json({ error: "origin_not_allowed" }, 403);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "server_configuration_missing" }, 500);

  try {
    const body = await req.json();
    const reference = typeof body?.reference === "string" ? body.reference.trim() : "";
    const action = typeof body?.action === "string" ? body.action : "status";
    if (!/^[0-9a-f-]{36}$/i.test(reference)) return json({ error: "invalid_reference" }, 400);

    const rows = await db(
      `ac_orders?external_reference=eq.${encodeURIComponent(reference)}&environment=eq.stage&select=id,service_slug,service_title,payment_status,order_status,customer_name,birth_date,birth_time,birth_time_unknown,birth_city,birth_country,customer_notes,birth_latitude,birth_longitude,birth_timezone,natal_focus,natal_report,natal_report_generated_at,intake_submitted_at&limit=1`
    );
    const order = rows?.[0];
    if (!order) return json({ error: "order_not_found" }, 404);

    const isPaid = order.payment_status === "APPROVED" && order.order_status === "paid";
    if (!isPaid) return json({ status: "pending" });
    if (!natalSlugs.includes(order.service_slug)) return json({ status: "paid", intake_required: false });

    if (action === "status") {
      if (order.intake_submitted_at) {
        return json({
          status: "paid", intake_required: true, intake_submitted: true,
          chart_available: chartSlugs.includes(order.service_slug) && !!order.natal_report_generated_at,
          chart_ready: chartSlugs.includes(order.service_slug),
          service_title: order.service_title,
        });
      }
      return json({ status: "paid", intake_required: true, intake_submitted: false, service_title: order.service_title });
    }

    if (action === "report") {
      if (!chartSlugs.includes(order.service_slug)) return json({ error: "chart_not_included" }, 400);
      if (!order.intake_submitted_at) return json({ error: "intake_required" }, 409);
      return json({
        status: "paid",
        service_slug: order.service_slug,
        service_title: order.service_title,
        customer_name: order.customer_name || "",
        birth_date: order.birth_date,
        birth_time: order.birth_time,
        birth_time_unknown: order.birth_time_unknown,
        birth_city: order.birth_city,
        birth_country: order.birth_country,
        customer_notes: order.customer_notes || "",
        birth_latitude: order.birth_latitude,
        birth_longitude: order.birth_longitude,
        birth_timezone: order.birth_timezone,
        natal_focus: order.natal_focus || "general",
        report: order.natal_report || null,
        report_generated_at: order.natal_report_generated_at || null,
      });
    }

    if (action === "save_report") {
      if (!chartSlugs.includes(order.service_slug)) return json({ error: "chart_not_included" }, 400);
      if (!order.intake_submitted_at) return json({ error: "intake_required" }, 409);
      if (order.natal_report_generated_at) return json({ status: "paid", report_saved: true, report: order.natal_report });
      const report = body?.report;
      const planetKeys = ["Sun", "Moon", "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"];
      const aspectNames = ["Conjunción", "Sextil", "Cuadratura", "Trígono", "Oposición"];
      const finiteAngle = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 360;
      const validText = (v: unknown, max = 5000) => typeof v === "string" && v.length <= max;
      const validCounts = (v: any, keys: string[]) => !!v && typeof v === "object" && keys.every(k => Number.isInteger(v[k]) && v[k] >= 0 && v[k] <= 10);
      const reportMatchesOrder = !!report && report.serviceSlug === order.service_slug &&
        report.birth?.date === order.birth_date && report.birth?.city === order.birth_city &&
        report.birth?.country === order.birth_country && report.birth?.timezone === order.birth_timezone &&
        report.birth?.unknown === order.birth_time_unknown &&
        report.customerNotes === (order.customer_notes || "") &&
        report.birth?.time === (order.birth_time_unknown ? "Hora desconocida" : order.birth_time) &&
        report.birth?.latitude === order.birth_latitude && report.birth?.longitude === order.birth_longitude &&
        report.name === (order.customer_name || "Tu carta natal") &&
        report.focus === (order.natal_focus || "general");
      const validPlanets = Array.isArray(report?.planets) && report.planets.length === 10 &&
        report.planets.every((p: any, i: number) => p && p.key === planetKeys[i] &&
          validText(p.n, 30) && validText(p.g, 8) && validText(p.topic, 120) &&
          validText(p.interpretation, 1800) && finiteAngle(p.lon) &&
          Number.isInteger(p.sign) && p.sign >= 0 && p.sign < 12 &&
          (p.house === null || (Number.isInteger(p.house) && p.house >= 1 && p.house <= 12)) &&
          typeof p.retrograde === "boolean" && ["Fuego", "Tierra", "Aire", "Agua"].includes(p.element) &&
          ["Cardinal", "Fijo", "Mutable"].includes(p.modality));
      const validAspects = Array.isArray(report?.aspects) && report.aspects.length <= 45 &&
        report.aspects.every((a: any) => a && validText(a.p1, 30) && validText(a.p2, 30) &&
          aspectNames.includes(a.name) && Number.isFinite(a.orb) && a.orb >= 0 && a.orb <= 8 &&
          finiteAngle(a.lon1) && finiteAngle(a.lon2) && validText(a.reading, 500));
      const validHouses = Array.isArray(report?.houses) && report.houses.length === 12 &&
        report.houses.every((h: any, i: number) => h && h.number === i + 1 &&
          (h.sign === null || (Number.isInteger(h.sign) && h.sign >= 0 && h.sign < 12)) &&
          validText(h.area, 160) && Array.isArray(h.planets) && h.planets.length <= 10 &&
          h.planets.every((p: any) => validText(p, 30)));
      const validReport = report && typeof report === "object" && !Array.isArray(report) &&
        reportMatchesOrder && validText(report.name, 60) && validText(report.focus, 40) &&
        (report.ascSign === null || (Number.isInteger(report.ascSign) && report.ascSign >= 0 && report.ascSign < 12)) &&
        (report.moonRange === null || (Array.isArray(report.moonRange) && report.moonRange.length === 2 && report.moonRange.every((n: any) => Number.isInteger(n) && n >= 0 && n < 12))) &&
        validText(report.focusText, 800) && validText(report.customerNotes, 2000) && validText(report.summary, 5000) &&
        Array.isArray(report.sections) && report.sections.length <= 3 &&
        report.sections.every((s: any) => s && validText(s.title, 100) && validText(s.text, 2000)) &&
        validPlanets && validAspects && validHouses &&
        validCounts(report.elements, ["Fuego", "Tierra", "Aire", "Agua"]) &&
        validCounts(report.modalities, ["Cardinal", "Fijo", "Mutable"]) &&
        validText(report.generatedAt, 40) && !Number.isNaN(Date.parse(report.generatedAt)) &&
        (order.birth_time_unknown
          ? report.ascendant === null && report.mc === null && report.houses.every((h: any) => h.sign === null)
          : finiteAngle(report.ascendant) && finiteAngle(report.mc));
      if (!validReport) return json({ error: "invalid_report" }, 400);
      const serialized = JSON.stringify(report);
      if (serialized.length > 180000) return json({ error: "report_too_large" }, 413);
      await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}&natal_report_generated_at=is.null`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ natal_report: report, natal_report_generated_at: new Date().toISOString() }),
      });
      const check = await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}&select=natal_report,natal_report_generated_at&limit=1`);
      return json({ status: "paid", report_saved: !!check?.[0]?.natal_report_generated_at, report: check?.[0]?.natal_report || report });
    }

    if (action !== "submit") return json({ error: "invalid_action" }, 400);

    const birthDate = typeof body.birth_date === "string" ? body.birth_date.trim() : "";
    const birthTimeUnknown = body.birth_time_unknown === true;
    const birthTime = typeof body.birth_time === "string" ? body.birth_time.trim() : "";
    const birthCity = typeof body.birth_city === "string" ? body.birth_city.trim() : "";
    const birthCountry = typeof body.birth_country === "string" ? body.birth_country.trim() : "";
    const customerName = typeof body.customer_name === "string" ? body.customer_name.trim().slice(0, 60) : "";
    const customerNotes = typeof body.customer_notes === "string" ? body.customer_notes.trim().slice(0, 2000) : "";
    const latitude = body.birth_latitude === null || body.birth_latitude === undefined || body.birth_latitude === "" ? null : Number(body.birth_latitude);
    const longitude = body.birth_longitude === null || body.birth_longitude === undefined || body.birth_longitude === "" ? null : Number(body.birth_longitude);
    const timezone = typeof body.birth_timezone === "string" ? body.birth_timezone.trim() : "";
    const focus = typeof body.natal_focus === "string" ? body.natal_focus : "general";
    const needsChart = chartSlugs.includes(order.service_slug);

    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate);
    if (!dateMatch) return json({ error: "invalid_birth_date" }, 400);
    const dateCheck = new Date(Date.UTC(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3])));
    if (dateCheck.getUTCFullYear() !== Number(dateMatch[1]) || dateCheck.getUTCMonth() !== Number(dateMatch[2]) - 1 || dateCheck.getUTCDate() !== Number(dateMatch[3]) || dateCheck.getTime() > Date.now()) {
      return json({ error: "invalid_birth_date" }, 400);
    }
    if (!birthTimeUnknown && !/^([01]\d|2[0-3]):[0-5]\d$/.test(birthTime)) return json({ error: "invalid_birth_time" }, 400);
    if (birthTimeUnknown && birthTime) return json({ error: "birth_time_conflict" }, 400);
    if (birthCity.length < 2 || birthCity.length > 120 || birthCountry.length < 2 || birthCountry.length > 120) return json({ error: "invalid_birth_location" }, 400);
    if (needsChart && (!validTimezone(timezone) || (!birthTimeUnknown && (!Number.isFinite(latitude) || latitude! < -66 || latitude! > 66 || !Number.isFinite(longitude) || longitude! < -180 || longitude! > 180)))) {
      return json({ error: "invalid_birth_coordinates" }, 400);
    }
    if (latitude !== null && (!Number.isFinite(latitude) || latitude < -66 || latitude > 66)) return json({ error: "invalid_birth_coordinates" }, 400);
    if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) return json({ error: "invalid_birth_coordinates" }, 400);
    if (!["general", "trabajo", "vinculos", "autoconocimiento"].includes(focus)) return json({ error: "invalid_natal_focus" }, 400);

    await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}&intake_submitted_at=is.null`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        customer_name: customerName || order.customer_name || null,
        birth_date: birthDate,
        birth_time: birthTimeUnknown ? null : birthTime,
        birth_time_unknown: birthTimeUnknown,
        birth_city: birthCity,
        birth_country: birthCountry,
        birth_latitude: latitude,
        birth_longitude: longitude,
        birth_timezone: timezone || null,
        natal_focus: focus,
        customer_notes: customerNotes || null,
        intake_submitted_at: new Date().toISOString(),
      }),
    });
    return json({ status: "paid", intake_required: true, intake_submitted: true, chart_ready: needsChart });
  } catch (error) {
    console.error("Post-payment intake failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "intake_processing_failed" }, 500);
  }
});