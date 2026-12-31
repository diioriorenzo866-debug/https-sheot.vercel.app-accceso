import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { getUalaStageConfig, UALA_AUTH_SANDBOX, UALA_CHECKOUT_SANDBOX } from "../_shared/uala-stage-config.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const { siteOrigin: SITE_URL, returnBase: RETURN_BASE, callbackUrl: CALLBACK_URL } = getUalaStageConfig({ requireCallback: true });
const UALA_AUTH = UALA_AUTH_SANDBOX;
const UALA_CHECKOUT = UALA_CHECKOUT_SANDBOX;

const corsHeaders = {
  "Access-Control-Allow-Origin": SITE_URL,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const origin = req.headers.get("origin");
  if (origin && origin !== SITE_URL) return json({ error: "origin_not_allowed" }, 403);

  const username = Deno.env.get("UALA_STAGE_USERNAME");
  const clientId = Deno.env.get("UALA_STAGE_CLIENT_ID");
  const clientSecretId = Deno.env.get("UALA_STAGE_CLIENT_SECRET_ID");
  if (!SUPABASE_URL || !SERVICE_KEY || !username || !clientId || !clientSecretId) {
    return json({ error: "server_configuration_missing" }, 500);
  }

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return json({ error: "invalid_service" }, 400);

  try {
    const services = await db(`ac_services?slug=eq.${encodeURIComponent(slug)}&active=eq.true&select=slug,title,amount_ars&limit=1`);
    const service = services?.[0];
    if (!service) return json({ error: "service_unavailable" }, 404);
    if (!Number.isInteger(service.amount_ars) || service.amount_ars < 100 || service.amount_ars > 9999999) {
      return json({ error: "invalid_service_amount" }, 400);
    }

    const authResponse = await fetch(`${UALA_AUTH}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        username,
        client_id: clientId,
        client_secret_id: clientSecretId,
        grant_type: "client_credentials",
      }),
    });
    const authData = await authResponse.json().catch(() => ({}));
    if (!authResponse.ok || !authData.access_token) {
      // Registrar solo el diagnóstico devuelto por Ualá; nunca credenciales ni payload.
      console.error("Uala authentication failed", JSON.stringify({
        status: authResponse.status,
        code: authData?.code ?? null,
        message: authData?.message ?? null,
        errors: Array.isArray(authData?.errors) ? authData.errors : null,
      }));
      return json({ error: "payment_provider_auth_failed" }, 502);
    }

    const externalReference = crypto.randomUUID();
    const inserted = await db("ac_orders", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        service_slug: service.slug,
        service_title: service.title,
        amount_ars: service.amount_ars,
        currency: "ARS",
        payment_provider: "uala_bis",
        environment: "stage",
        external_reference: externalReference,
        payment_status: "PENDING",
        order_status: "awaiting_payment",
      }),
    });
    const order = inserted?.[0];
    if (!order?.id) throw new Error("order_insert_failed");

    const checkoutResponse = await fetch(`${UALA_CHECKOUT}/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authData.access_token}`,
      },
      body: JSON.stringify({
        amount: String(service.amount_ars),
        description: `Alma Cósmica - ${service.title}`,
        notification_url: CALLBACK_URL,
        callback_success: (() => {
          const spreads: Record<string,string> = {
            "tarot-1-pregunta":"dia",
            "tarot-pasado-presente-futuro":"pasado",
            "tarot-general":"cruz",
            "tarot-amor-relaciones":"amor"
          };
          const spread = slug === "tarot-general" && ["cruz","dinero"].includes(body?.spread) ? body.spread : spreads[slug];
          return spread
            ? `${RETURN_BASE}/tarot.html?spread=${spread}&pago=retorno&ref=${encodeURIComponent(externalReference)}&stage=1`
            : `${RETURN_BASE}/servicio.html?id=${encodeURIComponent(slug)}&pago=retorno&ref=${encodeURIComponent(externalReference)}&stage=1`;
        })(),
        callback_fail: `${RETURN_BASE}/servicio.html?id=${encodeURIComponent(slug)}&pago=fallido&ref=${encodeURIComponent(externalReference)}&stage=1`,
        external_reference: externalReference,
      }),
    });
    const checkoutData = await checkoutResponse.json().catch(() => ({}));
    const checkoutUrl = checkoutData?.links?.checkout_link;
    if (!checkoutResponse.ok || typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://")) {
      await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ order_status: "cancelled" }),
      });
      console.error("Uala checkout creation failed", checkoutResponse.status);
      return json({ error: "payment_provider_checkout_failed" }, 502);
    }

    await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        provider_order_uuid: checkoutData.uuid,
        checkout_url: checkoutUrl,
      }),
    });

    return json({ checkout_url: checkoutUrl, order_reference: externalReference });
  } catch (error) {
    console.error("Checkout setup failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "checkout_creation_failed" }, 500);
  }
});