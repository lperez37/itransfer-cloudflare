/** Email sign-in codes and self-service password reset.
 *
 * - A request always gets the same 202 response and a fresh random challenge
 *   cookie, whether or not the address can sign in. Account lookup, quota and
 *   mail submission run after the response (waitUntil), so neither the response
 *   nor its timing reveals which addresses have accounts.
 * - A code is six digits from rejection sampling, valid for 10 minutes, at most
 *   five guesses, single use, and only together with the browser's challenge
 *   cookie. Each account also has at most ten failed guesses per rolling day
 *   across all its codes, which bounds guessing however many codes are sent. A newer code replaces the older one. Any session revocation,
 *   password, email, role or status change invalidates it (migration 0008).
 * - Only keyed MACs of the challenge token and code are stored. The MAC key is
 *   derived from SESSION_SECRET with HKDF under its own label.
 * - Codes never go to accounts outside ACCOUNT_EMAIL_ALLOWLIST, to pending or
 *   disabled accounts, or to accounts that must still replace their password.
 */
import type { Context } from "hono";
import type { AppEnv, Env, UserRow } from "../types";
import { httpsOrigin, accountSetupUrl, queueTemplateEmail, type MailResult } from "./mail";
import { allowlistConfigured, isEligibleEmail } from "./eligibility";
import { isoNow, nowSeconds, randomToken, recordAudit, tokenHash } from "./accounts";

export const SIGN_IN_COOKIE = "itransfer_sign_in";
export const CODE_SECONDS = 10 * 60;
export const CODE_MAX_GUESSES = 5;
export const RESET_SECONDS = 30 * 60;
const CODE_SPACE = 1_000_000;
const CODE_CUTOFF = Math.floor(2 ** 32 / CODE_SPACE) * CODE_SPACE;
/** Per account (or the shared bucket for unknown addresses), codes and resets together. */
const MAIL_LIMITS: readonly (readonly [limit: number, windowSeconds: number])[] = [[3, 3600], [8, 86400]];
const CODE_FAILURES_PER_DAY = 10;

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string) => Uint8Array.from(value.match(/../g) ?? [], b => parseInt(b, 16));

type MailEnv = Pick<Env, "TRANSACTIONAL_MAIL_API_URL" | "TRANSACTIONAL_MAIL_API_KEY">;
const mailConfigured = (env: MailEnv) => !!env.TRANSACTIONAL_MAIL_API_URL && !!env.TRANSACTIONAL_MAIL_API_KEY;

/** Email features need mail plus an explicit allowlist; reset also needs an HTTPS origin. */
export function emailSignInEnabled(env: Env): boolean {
  return mailConfigured(env) && allowlistConfigured(env);
}
export function passwordResetEnabled(env: Env): boolean {
  return emailSignInEnabled(env) && httpsOrigin(env.PUBLIC_ORIGIN) !== null;
}

async function macKey(env: Pick<Env, "SESSION_SECRET">): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", encoder.encode(env.SESSION_SECRET), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256",
    salt: encoder.encode("itransfer/email-sign-in/hkdf-salt/v1"),
    info: encoder.encode("itransfer/email-sign-in/v1"),
  }, root, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
}
const mac = async (key: CryptoKey, value: string) => hex(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));

export const isChallengeToken = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export async function challengeId(env: Env, token: string): Promise<string> {
  return mac(await macKey(env), `challenge:${token}`);
}

function randomCode(): string {
  // Rejection sampling avoids modulo bias across the six-digit space.
  const sample = new Uint32Array(1);
  do { crypto.getRandomValues(sample); } while (sample[0]! >= CODE_CUTOFF);
  return String(sample[0]! % CODE_SPACE).padStart(6, "0");
}

/** All buckets admit together or none do; one SQLite statement on the primary. */
async function takeMailQuota(db: D1Database, bucket: string): Promise<boolean> {
  const now = nowSeconds();
  const checks = MAIL_LIMITS.map(() => "(SELECT COUNT(*) FROM email_auth_events WHERE bucket=? AND at>?) < ?").join(" AND ");
  const { meta } = await db.prepare(`INSERT INTO email_auth_events(bucket,at) SELECT ?,? WHERE ${checks}`)
    .bind(bucket, now, ...MAIL_LIMITS.flatMap(([limit, window]) => [bucket, now - window, limit])).run();
  return meta.changes > 0;
}

/** The account that may receive mail for this typed address, or null. Unknown and
 * ineligible addresses share one quota bucket, so typos cannot drain an account's. */
async function mailTarget(c: Context<AppEnv>, email: string): Promise<UserRow | null> {
  const user = await c.env.DB.prepare("SELECT * FROM users WHERE email=?").bind(email).first<UserRow>();
  const eligible = !!user && user.status === "active" && !user.password_change_required && isEligibleEmail(c.env, user.email);
  const key = await macKey(c.env);
  const bucket = await mac(key, eligible ? `mail-account:${user!.id}` : "mail-unmatched");
  if (!(await takeMailQuota(c.env.DB, bucket))) {
    console.warn(JSON.stringify({ event: "auth.mail_quota_denied", bucket }));
    return null;
  }
  return eligible ? user : null;
}

async function auditMail(db: D1Database, userId: string, action: string, mail: MailResult): Promise<void> {
  if (mail.status === "not_configured") return;
  try { await recordAudit(db, userId, userId, `${action}_${mail.status}`, mail.message_id ?? mail.error_code); }
  catch { console.warn("Account mail audit unavailable"); }
}

/** Runs after the response. Never log addresses, codes, tokens or provider text. */
export async function issueSignInCode(c: Context<AppEnv>, email: string, challenge: string): Promise<void> {
  const user = await mailTarget(c, email);
  if (!user) return;
  const key = await macKey(c.env);
  const code = randomCode();
  const now = nowSeconds();
  const expiry = now + CODE_SECONDS;
  // Replaces any older pending code for the account in the same statement.
  const stored = await c.env.DB.prepare(`INSERT INTO email_sign_in_challenges(challenge_hash,user_id,generation,code_mac,created_at,expires_at)
    SELECT ?,id,session_generation,?,?,? FROM users WHERE id=? AND status='active' AND session_generation=?
    ON CONFLICT(user_id) DO UPDATE SET challenge_hash=excluded.challenge_hash,generation=excluded.generation,
      code_mac=excluded.code_mac,attempts=0,created_at=excluded.created_at,expires_at=excluded.expires_at
    RETURNING user_id`)
    .bind(challenge, await mac(key, `code:${challenge}:${code}`), now, expiry, user.id, user.session_generation).first();
  if (!stored) return;
  await recordAudit(c.env.DB, user.id, user.id, "auth.code_issued");
  const mail = await queueTemplateEmail(c.env, {
    email: user.email, template: "sign-in-code", variables: { code, expires_in_minutes: CODE_SECONDS / 60 },
    expiresAt: expiry, idempotencyKey: `itransfer.sign-in-code.${challenge}`,
  });
  // A definite failure means the code never left; drop it rather than leave it guessable.
  if (mail.status === "failed") {
    await c.env.DB.prepare("DELETE FROM email_sign_in_challenges WHERE challenge_hash=?").bind(challenge).run();
  }
  await auditMail(c.env.DB, user.id, "auth.code_mail", mail);
}

/** Consumes one guess before comparing; the comparison is constant time. A wrong
 * guess also counts against the account's daily failure budget, and an account
 * over that budget cannot sign in by code until older failures age out. */
export async function checkSignInCode(c: Context<AppEnv>, challenge: string | null, code: string): Promise<{ userId: string; generation: number } | null> {
  const key = await macKey(c.env);
  const now = nowSeconds();
  const row = challenge ? await c.env.DB.prepare(`UPDATE email_sign_in_challenges SET attempts=attempts+1
    WHERE challenge_hash=? AND attempts<? AND expires_at>? RETURNING user_id,generation,code_mac`)
    .bind(challenge, CODE_MAX_GUESSES, now).first<{ user_id: string; generation: number; code_mac: string }>() : null;
  const failures = row ? await mac(key, `code-failures:${row.user_id}`) : null;
  const blocked = failures !== null && (await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM email_auth_events WHERE bucket=? AND at>?",
  ).bind(failures, now - 86400).first<number>("n") ?? 0) >= CODE_FAILURES_PER_DAY;
  const expected = row ? fromHex(row.code_mac) : new Uint8Array(32);
  const ok = await crypto.subtle.verify("HMAC", key, expected, encoder.encode(`code:${challenge ?? ""}:${code}`));
  if (failures !== null && !ok) {
    await c.env.DB.prepare("INSERT INTO email_auth_events(bucket,at) VALUES(?,?)").bind(failures, now).run();
  }
  if (blocked) console.warn(JSON.stringify({ event: "auth.code_failure_budget_exhausted", bucket: failures }));
  return row && ok && !blocked ? { userId: row.user_id, generation: row.generation } : null;
}

/** Self-service recovery reuses the existing single-use set-password link. Setting
 * the password revokes every session and pending link (migration 0004 triggers). */
export async function issuePasswordReset(c: Context<AppEnv>, email: string): Promise<void> {
  const user = await mailTarget(c, email);
  if (!user) return;
  const token = randomToken();
  const hash = await tokenHash(token);
  const now = nowSeconds();
  const expiry = now + RESET_SECONDS;
  const stored = await c.env.DB.prepare(`INSERT INTO password_tokens(token_hash,user_id,expires_at,created_at)
    SELECT ?,id,?,? FROM users WHERE id=? AND status='active' AND session_generation=?
    ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=excluded.created_at
    RETURNING user_id`).bind(hash, expiry, now, user.id, user.session_generation).first();
  const url = accountSetupUrl(c.env.PUBLIC_ORIGIN, token);
  if (!stored || !url) return;
  await c.env.DB.prepare("INSERT INTO account_audit(actor_id,target_id,action,created_at) VALUES(?,?,?,?)")
    .bind(user.id, user.id, "auth.reset_requested", isoNow()).run();
  const mail = await queueTemplateEmail(c.env, {
    email: user.email, template: "password-reset", variables: { reset_url: url, expires_in_minutes: RESET_SECONDS / 60 },
    expiresAt: expiry, idempotencyKey: `itransfer.self-reset.${hash}`,
  });
  if (mail.status === "failed") {
    await c.env.DB.prepare("DELETE FROM password_tokens WHERE token_hash=?").bind(hash).run();
  }
  await auditMail(c.env.DB, user.id, "auth.reset_mail", mail);
}
