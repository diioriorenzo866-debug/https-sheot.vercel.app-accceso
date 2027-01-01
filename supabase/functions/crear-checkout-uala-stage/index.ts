import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SITE_URL = "https://almacosmica.vercel.app";
const ALLOWED_ORIGINS = new Set([SITE_URL, "https://almacosmica-git-stage-sheot.vercel.app", "https://almacosmica-gpabjx220-sheot.vercel.app", "https://almacosmica-8z7v96sux-sheot.vercel.app"]);
const UALA_AUTH = "https://auth.stage.developers.ar.ua.la/v2/api";
const UALA_CHECKOUT = "https://checkout.stage.developers.ar.ua.la/v2/api";
const CALLBACK_URL = Deno.env.get("UALA_CALLBACK_URL") || "https://kakenaucwygnoiyxnezx.supabase.co/functions/v1/webhook-uala-stage";
const STAGE_TEST_AMOUNT_ARS = 100; // Ualá STAGE: maximum $100 per test transaction.

function headers(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : SITE_URL, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin", "Content-Type": "application/json" };
}
function json(body: unknown, status = 200, origin: string | null = null) { return new Response(JSON.stringify(body), { status, headers: headers(origin) }); }
async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const raw = await response.text(); let data: any = null; try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(`database_http_${response.status}`); return data;
}
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: headers(origin) });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "origin_not_allowed" }, 403, origin);
  if ((Deno.env.get("UALA_ENV") || "").toLowerCase() !== "sandbox") return json({ error: "stage_function_requires_sandbox" }, 500, origin);
  const username = Deno.env.get("UALA_STAGE_USERNAME"), clientId = Deno.env.get("UALA_STAGE_CLIENT_ID"), clientSecretId = Deno.env.get("UALA_STAGE_CLIENT_SECRET_ID");
  if (!SUPABASE_URL || !SERVICE_KEY || !username || !clientId || !clientSecretId) return json({ error: "server_configuration_missing" }, 500, origin);
  let body: any; try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400, origin); }
  const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return json({ error: "invalid_service" }, 400, origin);
  try {
    const services = await db(`ac_services?slug=eq.${encodeURIComponent(slug)}&active=eq.true&select=slug,title&limit=1`), service = services?.[0];
    if (!service) return json({ error: "service_unavailable" }, 404, origin);
    const authResponse = await fetch(`${UALA_AUTH}/auth/token`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ username, client_id: clientId, client_secret_id: clientSecretId, grant_type: "client_credentials" }) });
    const authData = await authResponse.json().catch(() => ({}));
    if (!authResponse.ok || !authData.access_token) { console.error("Uala STAGE auth failed", JSON.stringify({ status: authResponse.status, code: authData?.code ?? null, message: authData?.message ?? null, errors: Array.isArray(authData?.errors) ? authData.errors : null })); return json({ error: "payment_provider_auth_failed" }, 502, origin); }
    const externalReference = crypto.randomUUID();
    const inserted = await db("ac_orders", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ service_slug: service.slug, service_title: service.title, amount_ars: STAGE_TEST_AMOUNT_ARS, currency: "ARS", payment_provider: "uala_bis", environment: "stage", external_reference: externalReference, payment_status: "PENDING", order_status: "awaiting_payment" }) });
    const order = inserted?.[0]; if (!order?.id) throw new Error("order_insert_failed");
    const spreads: Record<string,string> = { "tarot-1-pregunta":"dia", "tarot-pasado-presente-futuro":"pasado", "tarot-general":"cruz", "tarot-amor-relaciones":"amor" };
    const spread = slug === "tarot-general" && ["cruz","dinero"].includes(body?.spread) ? body.spread : spreads[slug];
    const successUrl = spread ? `${SITE_URL}/tarot.html?spread=${spread}&pago=retorno&ref=${encodeURIComponent(externalReference)}&stage=1` : `${SITE_URL}/servicio.html?id=${encodeURIComponent(slug)}&pago=retorno&ref=${encodeURIComponent(externalReference)}&stage=1`;
    const checkoutResponse = await fetch(`${UALA_CHECKOUT}/checkout`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${authData.access_token}` }, body: JSON.stringify({ amount: String(STAGE_TEST_AMOUNT_ARS), description: `STAGE TEST - Alma Cósmica - ${service.title}`, notification_url: CALLBACK_URL, callback_success: successUrl, callback_fail: `${SITE_URL}/servicio.html?id=${encodeURIComponent(slug)}&pago=fallido&ref=${encodeURIComponent(externalReference)}&stage=1`, external_reference: externalReference }) });
    const checkoutData = await checkoutResponse.json().catch(() => ({})), checkoutUrl = checkoutData?.links?.checkout_link;
    if (!checkoutResponse.ok || typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://")) { await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ order_status: "cancelled" }) }); console.error("Uala STAGE checkout creation failed", JSON.stringify({ status: checkoutResponse.status, code: checkoutData?.code ?? null, message: checkoutData?.message ?? null })); return json({ error: "payment_provider_checkout_failed" }, 502, origin); }
    await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ provider_order_uuid: checkoutData.uuid, checkout_url: checkoutUrl }) });
    return json({ checkout_url: checkoutUrl, order_reference: externalReference, stage_test_amount_ars: STAGE_TEST_AMOUNT_ARS }, 200, origin);
  } catch (error) { console.error("STAGE checkout setup failed", error instanceof Error ? error.message : "unknown"); return json({ error: "checkout_creation_failed" }, 500, origin); }
});