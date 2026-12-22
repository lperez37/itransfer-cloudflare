/** Account eligibility. Fail closed: only addresses in ACCOUNT_EMAIL_ALLOWLIST may
 * hold accounts. The list is instance configuration, never code, so set it
 * privately (for example in the vars of wrangler.local.jsonc).
 *
 * A missing, empty or malformed allowlist disables every account surface with a
 * 503 configuration error: sign-in, session validation, recovery and
 * administration. Public share/request links and the bearer-token /api/v1 never
 * consult it and keep working.
 */
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "../types";
import { parseAllowlist } from "../types";

type AllowlistEnv = Pick<Env, "ACCOUNT_EMAIL_ALLOWLIST">;

export const ALLOWLIST_ERROR =
  "Account sign-in is unavailable: the server's ACCOUNT_EMAIL_ALLOWLIST is missing, empty or malformed";

export const allowlistConfigured = (env: AllowlistEnv): boolean => parseAllowlist(env.ACCOUNT_EMAIL_ALLOWLIST) !== null;

/** Throws a non-cacheable 503 unless a valid allowlist is configured. */
export function assertAccountsConfigured(env: AllowlistEnv): void {
  if (allowlistConfigured(env)) return;
  console.error(JSON.stringify({ event: "config.account_allowlist_invalid" }));
  throw new HTTPException(503, {
    message: ALLOWLIST_ERROR,
    res: new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "300" } }),
  });
}
export const requireAccountsConfigured: MiddlewareHandler<AppEnv> = async (c, next) => {
  assertAccountsConfigured(c.env);
  await next();
};

/** False for every address unless the allowlist is valid and contains it. */
export function isEligibleEmail(env: AllowlistEnv, email: string): boolean {
  return parseAllowlist(env.ACCOUNT_EMAIL_ALLOWLIST)?.has(email.trim().toLowerCase()) ?? false;
}

/** Administration may only create, rename or recover accounts on allowlisted addresses. */
export function assertEligibleEmail(env: AllowlistEnv, email: string): void {
  assertAccountsConfigured(env);
  if (!isEligibleEmail(env, email)) {
    throw new HTTPException(400, { message: "This email address is not eligible for an iTransfer account" });
  }
}
