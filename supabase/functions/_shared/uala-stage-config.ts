export type UalaStageConfig = { siteOrigin: string; returnBase: string; callbackUrl?: string; };
function required(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`missing_secret_${name.toLowerCase()}`);
  return value;
}
export function getUalaStageConfig(options: { requireCallback?: boolean } = {}): UalaStageConfig {
  if (required("UALA_ENV").toLowerCase() !== "sandbox") throw new Error("stage_function_requires_uala_env_sandbox");
  const returnUrl = new URL(required("UALA_RETURN_URL"));
  if (returnUrl.protocol !== "https:" || returnUrl.origin !== "https://almacosmica.vercel.app") throw new Error("invalid_uala_return_url");
  const returnBase = returnUrl.toString().replace(/\/+$/, "");
  const callbackUrl = options.requireCallback ? required("UALA_CALLBACK_URL") : undefined;
  if (callbackUrl) {
    const callback = new URL(callbackUrl);
    const supabaseUrl = new URL(required("SUPABASE_URL"));
    if (callback.origin !== supabaseUrl.origin || callback.pathname !== "/functions/v1/webhook-uala-stage") throw new Error("invalid_uala_callback_url");
  }
  return { siteOrigin: returnUrl.origin, returnBase, callbackUrl };
}
export const UALA_AUTH_SANDBOX = "https://auth.stage.developers.ar.ua.la/v2/api";
export const UALA_CHECKOUT_SANDBOX = "https://checkout.stage.developers.ar.ua.la/v2/api";
