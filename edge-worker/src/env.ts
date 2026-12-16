/**
 * Extends Wrangler-generated `Env` (`worker-configuration.d.ts`) with runtime secrets
 * provisioned via `npx wrangler secret put <NAME>`.
 */
export interface EdgeEnv extends Env {
  HMAC_SECRET: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  UDID_CALLBACK_WEBHOOK_URL?: string;
  PROFILE_SIGNER_URL?: string; // Optional CMS/PKCS#7 profile signer URL (e.g. Rust /v1/profile/sign)
  SIGNING_ENGINE_URL?: string; // Rust signing engine base URL (for silent /engine/ping wake-up)
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  PAYPAL_WEBHOOK_ID?: string;
  PAYPAL_FORWARD_URL?: string;
  PAYPAL_API_BASE?: string;
}
