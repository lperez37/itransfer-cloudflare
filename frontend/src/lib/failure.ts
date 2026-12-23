import { ApiError } from "./api";

/**
 * What went wrong, in terms a person can act on. Screens choose their words by
 * kind; the technical detail goes to the console and never onto the page.
 */
export type FailureKind =
  | "offline" // this device has no connection
  | "network" // no answer from iTransfer, or the connection dropped
  | "busy" // too many requests from this connection
  | "locked" // too many wrong passwords for this link
  | "password" // wrong password
  | "gone" // the one answer for expired, removed, hidden, unfinished and never existed
  | "limit" // all downloads or uploads are used
  | "storage" // file storage refused the file
  | "server" // iTransfer had a problem
  | "rejected" // iTransfer understood the request and said no
  | "cancelled";

/** The file transfer itself failed, as opposed to a call to iTransfer. */
export class StorageError extends Error {
  /** `status` 0 means that no answer came back: the connection dropped. */
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = "StorageError";
  }
}

const unreachable = (): FailureKind => (navigator.onLine === false ? "offline" : "network");

export function failureKind(err: unknown): FailureKind {
  if (err instanceof ApiError) {
    // Two answers share this status: the password lockout and the rate limit.
    if (err.status === 429) return /failed attempts/i.test(err.message) ? "locked" : "busy";
    if (err.status === 401 || err.status === 403) return "password";
    if (err.status === 404) return "gone";
    if (err.status === 410) return "limit";
    return err.status >= 500 ? "server" : "rejected";
  }
  if (err instanceof StorageError) return err.status ? "storage" : unreachable();
  if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
  // fetch() reports every kind of connection failure as a TypeError.
  if (err instanceof TypeError) return unreachable();
  return "server";
}

/** Expected answers need no trace; anything technical is kept for whoever looks into it. */
export function logFailure(context: string, err: unknown): FailureKind {
  const kind = failureKind(err);
  if (!["password", "locked", "gone", "limit", "cancelled"].includes(kind)) console.warn(`[iTransfer] ${context}`, err);
  return kind;
}

/* ---------- Signed-in pages (English only) ---------- */

/** Server answers that need plainer words than the API uses. */
const PLAINER: Record<string, string> = {
  "Invalid credentials": "That isn't your current password. Check the capitals and try again.",
  "Not authenticated": "Your session has ended. Sign in again to continue.",
  "Share not found": "This share no longer exists.",
  "Request not found": "This request no longer exists.",
  "File not found": "This file is no longer part of the share.",
  "Share is no longer available": "This share has ended, so its files can't be downloaded any more.",
  "Request is no longer available": "This request has ended, so its files can't be downloaded any more.",
  "Invalid name": "Enter a name of up to 100 characters.",
  "Invalid email": "Enter a complete email address, such as name@example.com.",
  "Same-origin request required": "Your browser's request was blocked. Reload the page and try again.",
  "Invitation reminder not admitted. Retry later": "A reminder was sent recently. Wait a few minutes before you send another.",
  "Invalid password challenge. Refresh and try again.": "The password check didn't complete. Reload the page and try again.",
  "A valid HTTPS public origin is required before issuing account links":
    "No link was created, because the server's public web address isn't set up. Whoever runs this server can fix that in its settings.",
};

/** Field paths ("files.0.size: ..."), setting names, storage internals and protocol wording. */
const TECHNICAL = /^[\w.]+: |\b[A-Z]{2,}_[A-Z_]+\b|\bR2\b|\bJSON\b|credential (root|proof|parameters)|request body|unknown field|exactly one|headers|as booleans|^Error$/i;

/**
 * A sentence for a failed action. `action` says what didn't happen ("The list
 * didn't load."); the rest says why and what to do.
 */
export function explainFailure(err: unknown, action: string): string {
  const kind = logFailure(action, err);
  if (kind === "offline") return `${action} You're offline. Try again when you're back online.`;
  if (kind === "network") return `${action} iTransfer didn't answer. Check your connection and try again.`;
  if (kind === "storage") return `${action} File storage refused the file. Wait a minute and try again.`;

  const message = err instanceof Error ? err.message : "";
  if (message in PLAINER) return PLAINER[message];
  if (kind === "busy" || kind === "locked") return "Too many attempts. Wait a few minutes and try again.";
  if (err instanceof ApiError) {
    if (err.status === 503 && TECHNICAL.test(message))
      return `${action} A setting on the server is missing or wrong. Ask whoever runs this server to check it; the browser console names it.`;
    if (err.status >= 500 && err.status !== 503) return `${action} Something broke on our side. Wait a minute and try again.`;
    if (message && !TECHNICAL.test(message)) return message;
    return `${action} iTransfer didn't accept that. Reload the page and try again.`;
  }
  // Sentences written in this app, as opposed to errors raised by the browser.
  if (err instanceof Error && err.constructor === Error && message) return message;
  return `${action} Something broke on our side. Wait a minute and try again.`;
}
