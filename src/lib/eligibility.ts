/** Account eligibility. The allowlist is instance configuration, never code:
 * set ACCOUNT_EMAIL_ALLOWLIST privately (for example in wrangler.local.jsonc).
 */
import { HTTPException } from "hono/http-exception";
import type { Env } from "../types";
import { parseAllowlist } from "../types";

type AllowlistEnv = Pick<Env, "ACCOUNT_EMAIL_ALLOWLIST">;

export const allowlistConfigured = (env: AllowlistEnv): boolean => env.ACCOUNT_EMAIL_ALLOWLIST !== undefined;

/** Without an allowlist every invited account stays eligible (existing installs).
 * A malformed allowlist is refused by assertEnv and also fails closed here. */
export function isEligibleEmail(env: AllowlistEnv, email: string): boolean {
  if (env.ACCOUNT_EMAIL_ALLOWLIST === undefined) return true;
  return parseAllowlist(env.ACCOUNT_EMAIL_ALLOWLIST)?.has(email.trim().toLowerCase()) ?? false;
}

/** Administration may only create or rename accounts onto allowlisted addresses. */
export function assertEligibleEmail(env: AllowlistEnv, email: string): void {
  if (!isEligibleEmail(env, email)) {
    throw new HTTPException(400, { message: "This email address is not eligible for an iTransfer account" });
  }
}
