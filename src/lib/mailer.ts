/**
 * Email notifications for form submissions (contact, careers, quotes).
 *
 * MAIL_PROVIDER picks the service. Leave it unset (recommended) for "auto":
 *
 *   auto       GoDaddy's built-in email gateway when the site runs on GoDaddy
 *              Node.js Hosting, otherwise SMTP (SMTP_HOST…). Nothing to configure
 *              per host: the gateway only exists on GoDaddy, and anywhere else the
 *              loopback port refuses instantly, so SMTP is used instead.
 *   godaddy    Only the GoDaddy gateway (http://127.0.0.1:2525/api/email/send).
 *              GoDaddy blocks outbound SMTP, so this is how mail leaves a GoDaddy app.
 *              No credentials. Spec: github.com/godaddy/nodejs-hosting-agent-skill
 *              (skills/godaddy-nodejs-hosting/email.md).
 *   smtp       Only SMTP: SMTP_HOST, SMTP_PORT (465 SSL / 587 STARTTLS), SMTP_USER, SMTP_PASS.
 *   resend     resend.com over HTTPS:          MAIL_API_KEY=re_…
 *   zeptomail  ZeptoMail (Zoho) over HTTPS:    MAIL_API_KEY=Zoho-enczapikey …
 *
 * MAIL_API is accepted as an older name for MAIL_PROVIDER. All need:
 *   MAIL_TO=sales@example.com,support@example.com   (who receives enquiries)
 *   MAIL_FROM="Heyday Ventures Website <no-reply@example.com>"   (sender)
 *     GoDaddy only accepts a sender on a domain verified for the app (Settings ->
 *     Email); any other sender is refused, so the gateway is retried with its
 *     default sender (<appId>@<primary domain>) and the email still goes out.
 *     SMTP: the SMTP account or an alias of it.
 *
 * Nothing configured: nothing is sent and submissions are only stored in the
 * database (visible in the admin panel). `npm run mail:test` sends a test.
 */

import { envSecret } from "@/lib/env";

type Mail = {
  subject: string;
  /** Plain text only: visitor input is never rendered as HTML unescaped. */
  text: string;
  /** The visitor's address, so "Reply" in the inbox answers them. */
  replyTo?: string;
};

export type MailResult = { sent: true } | { sent: false; reason: "not-configured" | "failed" };

export type MailProvider = "auto" | "godaddy" | "smtp" | "resend" | "zeptomail";

const PROVIDERS: readonly MailProvider[] = ["auto", "godaddy", "smtp", "resend", "zeptomail"];

/** Fixed by GoDaddy inside every Node.js Hosting container (loopback, plain HTTP). */
const GODADDY_GATEWAY_URL = "http://127.0.0.1:2525/api/email/send";
/** GoDaddy's own helper gives the gateway 30 s. */
const GODADDY_TIMEOUT_MS = 30_000;

/** A fully built message, ready for any provider. */
type Message = {
  /** MAIL_FROM as configured, or undefined. */
  from?: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
};

/** The chosen provider; null only when MAIL_PROVIDER names an unknown service. */
export function mailProvider(): MailProvider | null {
  const named = (process.env.MAIL_PROVIDER || process.env.MAIL_API)?.trim().toLowerCase();
  if (!named) return "auto";
  return (PROVIDERS as readonly string[]).includes(named) ? (named as MailProvider) : null;
}

function recipients(): string[] {
  return (process.env.MAIL_TO ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
}

function smtpHost() {
  return process.env.SMTP_HOST?.trim() || undefined;
}

/** Why the provider can't send, or null when its settings are complete. */
function missingSetting(provider: MailProvider): string | null {
  if (recipients().length === 0) return "MAIL_TO is not set";
  if (provider === "smtp" && !smtpHost()) return "SMTP_HOST is not set";
  if (provider === "resend" || provider === "zeptomail") {
    if (!envSecret("MAIL_API_KEY")) return "MAIL_API_KEY is not set";
    if (!process.env.MAIL_FROM?.trim()) return "MAIL_FROM is not set";
  }
  return null;
}

/** Strip line breaks so visitor input can't add mail headers to a subject. */
export function oneLine(value: string, max = 120) {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The plain text as escaped HTML. Sending both parts helps delivery (GoDaddy and
 * most spam filters prefer it); escaping keeps visitor input inert.
 */
export function textToHtml(text: string) {
  return `<!doctype html><html><body><pre style="margin:0;white-space:pre-wrap;font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.5">${escapeHtml(text)}</pre></body></html>`;
}

export async function sendMail(mail: Mail): Promise<MailResult> {
  const provider = mailProvider();
  if (!provider) {
    const named = (process.env.MAIL_PROVIDER || process.env.MAIL_API)?.trim();
    console.error(`[mail] Unknown MAIL_PROVIDER "${named}". Use one of: ${PROVIDERS.join(", ")} (or leave it unset).`);
    return { sent: false, reason: "not-configured" };
  }
  const missing = missingSetting(provider);
  if (missing) {
    console.error(`[mail] ${provider}: ${missing}; nothing sent.`);
    return { sent: false, reason: "not-configured" };
  }

  const message: Message = {
    from: process.env.MAIL_FROM?.trim() || undefined,
    to: recipients(),
    replyTo: mail.replyTo?.trim() || undefined,
    subject: oneLine(mail.subject, 160),
    text: mail.text,
    html: textToHtml(mail.text),
  };

  try {
    if (provider === "auto") return await sendAuto(message);
    if (provider === "godaddy") await sendViaGoDaddy(message);
    else if (provider === "smtp") await sendViaSmtp(message);
    else if (provider === "resend") await sendViaResend(message);
    else await sendViaZeptoMail(message);
    return { sent: true };
  } catch (error) {
    console.error(`[mail] ${provider} send failed:`, describeError(error));
    return { sent: false, reason: "failed" };
  }
}

/** GoDaddy gateway when present, else SMTP when configured. */
async function sendAuto(message: Message): Promise<MailResult> {
  if (!gatewayKnownMissing) {
    try {
      await sendViaGoDaddy(message);
      return { sent: true };
    } catch (error) {
      // Reached but refused: this IS GoDaddy, where SMTP is blocked, so stop here.
      if (!(error instanceof GatewayUnreachable)) throw error;
      // Not refused but timed out: likely GoDaddy with its gateway briefly down.
      if (!gatewayKnownMissing && !smtpHost()) throw error;
      if (!gatewayKnownMissing) console.warn(`[mail] ${error.message}; trying SMTP instead.`);
    }
  }
  if (!smtpHost()) {
    console.error("[mail] No mail service here: not on GoDaddy (no email gateway) and SMTP_HOST is not set; nothing sent.");
    return { sent: false, reason: "not-configured" };
  }
  await sendViaSmtp(message);
  return { sent: true };
}

/** Error text plus any code (ECONNREFUSED, EAUTH 535…) so the log says what failed. */
function describeError(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const { code, responseCode, cause } = error as Error & { code?: string; responseCode?: number; cause?: { code?: string } };
  const tags = [code ?? cause?.code, responseCode].filter(Boolean).join(" ");
  return tags ? `${tags}: ${error.message}` : error.message;
}

async function readBody(res: Response) {
  return (await res.text().catch(() => "")).slice(0, 500);
}

// --- GoDaddy Node.js Hosting email gateway ---------------------------------

/** The gateway could not be reached at all (not on GoDaddy, or it is down). */
class GatewayUnreachable extends Error {}

/** Set once the loopback port refuses: this server has no gateway, so auto skips it. */
let gatewayKnownMissing = false;

/** Tests only: forget whether this server has a gateway. */
export function resetGatewayDetection() {
  gatewayKnownMissing = false;
}

type GatewayReply = { success?: boolean; messageId?: string; error?: string };
type GatewayAttempt = { ok: true; messageId?: string } | { ok: false; status: number; error: string };

async function postToGateway(payload: Record<string, unknown>): Promise<GatewayAttempt> {
  let res: Response;
  try {
    res = await fetch(GODADDY_GATEWAY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(GODADDY_TIMEOUT_MS),
    });
  } catch (error) {
    const code = (error as { cause?: { code?: string } })?.cause?.code;
    if (code === "ECONNREFUSED") gatewayKnownMissing = true;
    throw new GatewayUnreachable(`GoDaddy email gateway unreachable at ${GODADDY_GATEWAY_URL} (${describeError(error)})`);
  }
  const raw = await readBody(res);
  let reply: GatewayReply | null = null;
  try {
    reply = JSON.parse(raw) as GatewayReply;
  } catch {
    // GoDaddy's helper treats a non-JSON answer as a failure; so do we.
  }
  if (res.ok && reply?.success === true) return { ok: true, messageId: reply.messageId };
  return { ok: false, status: res.status, error: reply?.error || raw || "empty response" };
}

async function sendViaGoDaddy(message: Message) {
  // Only fields the gateway documents; JSON.stringify drops an undefined replyTo.
  const base = {
    to: message.to,
    replyTo: message.replyTo,
    subject: message.subject,
    text: message.text,
    html: message.html,
  };
  let result = await postToGateway(message.from ? { ...base, from: message.from } : base);
  if (!result.ok && message.from && result.status >= 400 && result.status < 500) {
    // Most often a sender on a domain GoDaddy hasn't verified for this app. The
    // gateway's default sender always works, so retry without one.
    console.warn(
      `[mail] GoDaddy refused sender "${message.from}" (${result.status}: ${result.error}). ` +
        "Retrying with GoDaddy's default sender. Set MAIL_FROM to an address on a domain verified in GoDaddy (Settings -> Email), or remove it.",
    );
    result = await postToGateway(base);
  }
  if (!result.ok) throw new Error(`GoDaddy gateway ${result.status}: ${result.error}`);
  // Accepted is not delivered: the id lets GoDaddy support trace a missing email.
  console.info(`[mail] Accepted by GoDaddy email gateway${result.messageId ? ` (messageId ${result.messageId})` : ""}.`);
}

// --- SMTP and HTTPS APIs ------------------------------------------------------

async function sendViaSmtp(message: Message) {
  const host = smtpHost()!;
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465;
  const user = envSecret("SMTP_USER");
  // Loaded on demand: keeps the mail client out of every other route (512 MB host).
  const nodemailer = (await import("nodemailer")).default;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: user ? { user, pass: envSecret("SMTP_PASS") ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  try {
    await transport.sendMail({
      from: message.from ?? user ?? "no-reply@localhost",
      to: message.to,
      replyTo: message.replyTo,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  } catch (error) {
    // Host:port in the log tells a blocked port (ETIMEDOUT, EACCES) from bad credentials (EAUTH).
    throw new Error(`SMTP via ${host}:${port} (secure=${secure}) ${describeError(error)}`);
  }
}

async function sendViaResend(message: Message) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${envSecret("MAIL_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      reply_to: message.replyTo,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend API ${res.status}: ${await readBody(res)}`);
}

/** "Name <a@b.c>" -> { name, address }. */
function splitAddress(value: string) {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  return match ? { name: match[1].trim(), address: match[2].trim() } : { name: "", address: value.trim() };
}

async function sendViaZeptoMail(message: Message) {
  const key = envSecret("MAIL_API_KEY")!;
  const host = process.env.ZEPTOMAIL_HOST?.trim() || "api.zeptomail.in";
  const from = splitAddress(message.from!);
  const res = await fetch(`https://${host}/v1.1/email`, {
    method: "POST",
    headers: {
      Authorization: key.startsWith("Zoho-enczapikey") ? key : `Zoho-enczapikey ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      from: { address: from.address, name: from.name || undefined },
      to: message.to.map((address) => ({ email_address: { address } })),
      reply_to: message.replyTo ? [{ address: message.replyTo }] : undefined,
      subject: message.subject,
      textbody: message.text,
      htmlbody: message.html,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`ZeptoMail API ${res.status}: ${await readBody(res)}`);
}
