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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const origin = req.headers.get("origin");
  if (origin && origin !== SITE_URL) return json({ error: "origin_not_allowed" }, 403);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "server_configuration_missing" }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const reference = typeof body?.reference === "string" ? body.reference.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(reference)) return json({ error: "invalid_reference" }, 400);

  try {
    const url = `${SUPABASE_URL}/rest/v1/ac_orders?service_slug=eq.vela-de-los-deseos&external_reference=eq.${encodeURIComponent(reference)}&environment=eq.stage&select=payment_status,order_status&limit=1`;
    const response = await fetch(url, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`database_http_${response.status}`);
    const rows = await response.json();
    const order = rows?.[0];
    if (!order) return json({ paid: false, found: false }, 404);
    const paid = order.payment_status === "APPROVED" && order.order_status === "paid";
    return json({ paid, found: true, pending: !paid });
  } catch (error) {
    console.error("Vela payment status failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "status_check_failed" }, 500);
  }
});