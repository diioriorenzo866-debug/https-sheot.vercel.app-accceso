import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { getUalaStageConfig, UALA_AUTH_SANDBOX, UALA_CHECKOUT_SANDBOX } from "../_shared/uala-stage-config.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const { siteOrigin: SITE_URL } = getUalaStageConfig();
const UALA_AUTH = UALA_AUTH_SANDBOX;
const UALA_CHECKOUT = UALA_CHECKOUT_SANDBOX;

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

async function getUalaToken() {
  const response = await fetch(`${UALA_AUTH}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: Deno.env.get("UALA_STAGE_USERNAME"),
      client_id: Deno.env.get("UALA_STAGE_CLIENT_ID"),
      client_secret_id: Deno.env.get("UALA_STAGE_CLIENT_SECRET_ID"),
      grant_type: "client_credentials",
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error("uala_auth_failed");
  return data.access_token as string;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!SUPABASE_URL || !SERVICE_KEY) return new Response("Server configuration missing", { status: 500 });

  try {
    const notification = await req.json();
    const uuid = typeof notification?.uuid === "string" ? notification.uuid : "";
    const status = typeof notification?.status === "string" ? notification.status : "";
    const externalReference = typeof notification?.external_reference === "string" ? notification.external_reference : "";
    if (!/^[0-9a-f-]{36}$/i.test(uuid) || !externalReference || !["APPROVED", "PROCESSED", "REJECTED"].includes(status)) {
      return new Response("Invalid notification", { status: 400 });
    }

    // Never trust the webhook status alone: independently retrieve the order from Ualá.
    const token = await getUalaToken();
    const providerResponse = await fetch(`${UALA_CHECKOUT}/orders/${encodeURIComponent(uuid)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok) return new Response("Could not verify order", { status: 502 });

    if (providerOrder.uuid !== uuid ||
        providerOrder.external_reference !== externalReference ||
        providerOrder.status !== status) {
      return new Response("Order verification mismatch", { status: 409 });
    }

    const orders = await db(`ac_orders?external_reference=eq.${encodeURIComponent(externalReference)}&provider_order_uuid=eq.${encodeURIComponent(uuid)}&environment=eq.stage&select=id,amount_ars,payment_status,order_status&limit=1`);
    const order = orders?.[0];
    if (!order) return new Response("Order not found", { status: 404 });
    if (Number(providerOrder.amount) !== Number(order.amount_ars)) {
      return new Response("Amount mismatch", { status: 409 });
    }

    const existing = await db(`ac_payment_events?provider_order_uuid=eq.${encodeURIComponent(uuid)}&provider_status=eq.${encodeURIComponent(status)}&environment=eq.stage&select=id&limit=1`);
    if (!existing?.length) {
      await db("ac_payment_events", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          order_id: order.id,
          provider_order_uuid: uuid,
          provider_status: status,
          environment: "stage",
          verified: true,
          processed_at: new Date().toISOString(),
        }),
      });
    }

    const patch: Record<string, unknown> = { payment_status: status };
    if (status === "APPROVED") {
      patch.order_status = "paid";
      patch.paid_at = new Date().toISOString();
    } else if (status === "REJECTED") {
      patch.order_status = "cancelled";
    }
    // PROCESSED is not treated as paid; Ualá may still be awaiting disbursement.
    await db(`ac_orders?id=eq.${encodeURIComponent(order.id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(patch),
    });

    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("Webhook processing failed", error instanceof Error ? error.message : "unknown");
    return new Response("Webhook processing failed", { status: 500 });
  }
});