import { envSecret } from "@/lib/env";
import { createHmac, timingSafeEqual } from "node:crypto";
import { rateLimit } from "@/lib/rate-limit";

/**
 * Bot protection for the public forms (contact, careers, quote), without
 * third-party scripts or cookies:
 *
 * 1. Honeypot: a hidden "website" field people never fill.
 * 2. Form token: the page fetches a signed, timestamped token when the form
 *    mounts. Posts without a valid token (scripts hitting the API directly)
 *    are refused; posts sooner than MIN_FILL_MS after the token was issued
 *    (instant bot fills) are dropped silently.
 * 3. Rate limits: per IP per minute (in the routes) and per IP per day here.
 * 4. Content: messages stuffed with links are dropped silently.
 * 5. Origin: cross-site posts from other websites are refused.
 * 6. Google reCAPTCHA v3 when RECAPTCHA_SECRET_KEY is set: the token must
 *    be valid, for this form's action, and score at least RECAPTCHA_MIN_SCORE
 *    (default 0.5). If Google can't be reached, the other checks still apply.
 *
 * "Silently" means the bot gets the normal success answer and nothing is
 * stored or emailed, so it learns nothing to adapt to.
 */

export const MIN_FILL_MS = 3_000;
export const MAX_TOKEN_AGE_MS = 2 * 60 * 60 * 1000;
const DAILY_LIMIT = 20;
const MAX_LINKS = 3;

/** True when the server can sign and check form tokens. */
export function formTokensConfigured() {
  return Boolean(process.env.AUTH_SECRET || process.env.FORM_TOKEN_SECRET);
}

function secret() {
  const value = process.env.AUTH_SECRET || process.env.FORM_TOKEN_SECRET;
  if (!value) throw new Error("AUTH_SECRET is required to sign form tokens");
  return value;
}

function sign(issuedAt: number) {
  return createHmac("sha256", secret()).update(`form:${issuedAt}`).digest("base64url");
}

/** "<issuedAt>.<signature>": proves the visitor loaded a page on this site, and when. */
export function issueFormToken(now = Date.now()) {
  return `${now}.${sign(now)}`;
}

/** Milliseconds since the token was issued, or null when it is missing, forged or expired. */
export function formTokenAge(token: unknown, now = Date.now()): number | null {
  if (typeof token !== "string") return null;
  const [issued, signature] = token.split(".");
  const issuedAt = Number(issued);
  if (!Number.isFinite(issuedAt) || !signature) return null;
  const expected = Buffer.from(sign(issuedAt));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const age = now - issuedAt;
  if (age < 0 || age > MAX_TOKEN_AGE_MS) return null;
  return age;
}

export function countLinks(text: string) {
  return (text.match(/https?:\/\/|www\./gi) ?? []).length;
}

/** True when the Origin header (if any) is this site. */
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

type RecaptchaVerdict = { ok: true; score: number | null } | { ok: false; reason: string };

/** Check a reCAPTCHA v3 token with Google. No secret configured = check skipped. */
export async function verifyRecaptcha(token: unknown, action: string, ip: string): Promise<RecaptchaVerdict> {
  const secret = envSecret("RECAPTCHA_SECRET_KEY");
  if (!secret) return { ok: true, score: null };
  if (typeof token !== "string" || !token) return { ok: false, reason: "missing-token" };
  try {
    const res = await fetch("https://www.google.com/recaptcha/api/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await res.json()) as { success?: boolean; score?: number; action?: string; "error-codes"?: string[] };
    if (!data.success) return { ok: false, reason: data["error-codes"]?.join(",") || "failed" };
    if (data.action && data.action !== action) return { ok: false, reason: `wrong-action:${data.action}` };
    const score = typeof data.score === "number" ? data.score : 0;
    const minScore = Number(process.env.RECAPTCHA_MIN_SCORE ?? "0.5");
    if (score < minScore) return { ok: false, reason: `low-score:${score}` };
    return { ok: true, score };
  } catch (error) {
    // Google unreachable: don't lose a real enquiry; honeypot, token and limits still apply.
    console.warn("[form-guard] reCAPTCHA check skipped:", error instanceof Error ? error.message : error);
    return { ok: true, score: null };
  }
}

export type GuardResult =
  | { ok: true }
  /** Looks like a bot: answer 200 as if it worked, store and send nothing. */
  | { ok: false; silent: true }
  /** Tell the visitor what to do. */
  | { ok: false; silent: false; status: number; error: string };

export async function guardForm(
  request: Request,
  ip: string,
  fields: { honeypot?: string | null; formToken?: unknown; recaptchaToken?: unknown; action: string; text: string },
): Promise<GuardResult> {
  if (!sameOrigin(request)) {
    return { ok: false, silent: false, status: 403, error: "This form can only be sent from our website." };
  }
  if (fields.honeypot) return { ok: false, silent: true };

  if (!formTokensConfigured()) {
    // A server misconfiguration, not the visitor's fault: say so in the log and to the visitor.
    console.error("[form-guard] AUTH_SECRET is not set on the server; public forms cannot be verified.");
    return {
      ok: false,
      silent: false,
      status: 503,
      error: `Our form is temporarily unavailable. Please email ${process.env.MAIL_TO?.trim() || "support@heydayventures.co.in"} or call us.`,
    };
  }

  if (fields.formToken == null || fields.formToken === "") {
    return {
      ok: false,
      silent: false,
      status: 400,
      error: "The security check didn't load. Please reload the page and send again.",
    };
  }

  const age = formTokenAge(fields.formToken);
  if (age === null) {
    return {
      ok: false,
      silent: false,
      status: 400,
      error: "This form has expired. Please reload the page and send it again.",
    };
  }
  if (age < MIN_FILL_MS) return { ok: false, silent: true };
  if (countLinks(fields.text) > MAX_LINKS) return { ok: false, silent: true };

  const daily = rateLimit(`form-day:${ip}`, DAILY_LIMIT, 24 * 60 * 60 * 1000);
  if (!daily.ok) {
    return {
      ok: false,
      silent: false,
      status: 429,
      error: "We've received several messages from you today. Please call or email us instead.",
    };
  }

  const recaptcha = await verifyRecaptcha(fields.recaptchaToken, fields.action, ip);
  if (!recaptcha.ok) {
    console.warn(`[form-guard] reCAPTCHA rejected ${fields.action} from ${ip}: ${recaptcha.reason}`);
    // A low score is most likely a bot: drop it quietly. Anything else may be a real
    // visitor with a blocked or expired check, so tell them what to do.
    if (recaptcha.reason.startsWith("low-score")) return { ok: false, silent: true };
    return {
      ok: false,
      silent: false,
      status: 400,
      error: "The security check didn't complete. Please reload the page and send again, or call us.",
    };
  }
  return { ok: true };
}
