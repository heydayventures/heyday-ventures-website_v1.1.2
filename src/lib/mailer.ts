/**
 * Email notifications for form submissions (contact, careers, quotes).
 *
 * One provider sends every message, chosen by MAIL_PROVIDER:
 *
 *   godaddy    GoDaddy Node.js Hosting's built-in email gateway. GoDaddy blocks
 *              outbound SMTP to other mail servers, so this is how mail leaves a
 *              GoDaddy app. No credentials: the gateway runs on the app's own server
 *              (http://127.0.0.1:2525) and cannot be reached from anywhere else,
 *              including your computer.
 *   smtp       Any SMTP server (Zoho, Google Workspace, Microsoft 365, MilesWeb…):
 *              SMTP_HOST, SMTP_PORT (465 = SSL, 587 = STARTTLS), SMTP_USER, SMTP_PASS.
 *   resend     resend.com over HTTPS:                MAIL_API_KEY=re_…
 *   zeptomail  ZeptoMail (Zoho) over HTTPS:          MAIL_API_KEY=Zoho-enczapikey …
 *
 * Without MAIL_PROVIDER, smtp is used when SMTP_HOST is set (MAIL_API is accepted
 * as an older name for MAIL_PROVIDER). Every provider needs:
 *   MAIL_TO=sales@example.com,support@example.com   (who receives enquiries)
 *   MAIL_FROM="Heyday Ventures Website <no-reply@example.com>"
 *     smtp: the SMTP account or an alias of it. godaddy: an address on the site's
 *     own domain that can receive mail (blank = GoDaddy's default sender).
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

export type MailProvider = "godaddy" | "smtp" | "resend" | "zeptomail";

const PROVIDERS: readonly MailProvider[] = ["godaddy", "smtp", "resend", "zeptomail"];

/** GoDaddy's gateway address; overridable only for tests or if GoDaddy moves it. */
const GODADDY_GATEWAY_URL = "http://127.0.0.1:2525/api/email/send";

/** A fully built message, ready for any provider. */
type Message = {
  from?: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
};

/** The configured provider, or null when mail is off or MAIL_PROVIDER is unknown. */
export function mailProvider(): MailProvider | null {
  const named = (process.env.MAIL_PROVIDER || process.env.MAIL_API)?.trim().toLowerCase();
  if (named) return (PROVIDERS as readonly string[]).includes(named) ? (named as MailProvider) : null;
  return process.env.SMTP_HOST?.trim() ? "smtp" : null;
}

function recipients(): string[] {
  return (process.env.MAIL_TO ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
}

/** Why the provider can't send, or null when its settings are complete. */
function missingSetting(provider: MailProvider): string | null {
  if (recipients().length === 0) return "MAIL_TO is not set";
  if (provider === "smtp" && !process.env.SMTP_HOST?.trim()) return "SMTP_HOST is not set";
  if ((provider === "resend" || provider === "zeptomail") && !envSecret("MAIL_API_KEY")) return "MAIL_API_KEY is not set";
  if ((provider === "resend" || provider === "zeptomail") && !process.env.MAIL_FROM?.trim()) return "MAIL_FROM is not set";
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
    if (named) console.error(`[mail] Unknown MAIL_PROVIDER "${named}". Use one of: ${PROVIDERS.join(", ")}.`);
    return { sent: false, reason: "not-configured" };
  }
  const missing = missingSetting(provider);
  if (missing) {
    console.error(`[mail] ${provider} is selected but ${missing}; nothing sent.`);
    return { sent: false, reason: "not-configured" };
  }

  const message: Message = {
    from: process.env.MAIL_FROM?.trim() || (provider === "smtp" ? process.env.SMTP_USER?.trim() : undefined) || undefined,
    to: recipients(),
    replyTo: mail.replyTo,
    subject: oneLine(mail.subject, 160),
    text: mail.text,
    html: textToHtml(mail.text),
  };

  try {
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

/** Error text plus the SMTP code/response when there is one (ETIMEDOUT, EAUTH 535…). */
function describeError(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const { code, responseCode } = error as Error & { code?: string; responseCode?: number };
  const tags = [code, responseCode].filter(Boolean).join(" ");
  return tags ? `${tags}: ${error.message}` : error.message;
}

async function readBody(res: Response) {
  return (await res.text().catch(() => "")).slice(0, 300);
}

/** GoDaddy Node.js Hosting email gateway: POST JSON, 200 + { success, messageId }. */
async function sendViaGoDaddy(message: Message) {
  const url = process.env.GODADDY_MAIL_GATEWAY_URL?.trim() || GODADDY_GATEWAY_URL;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: message.from,
        to: message.to,
        replyTo: message.replyTo,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      // The gateway gives up after 30 s itself; allow it to answer first.
      signal: AbortSignal.timeout(35_000),
    });
  } catch (error) {
    throw new Error(
      `GoDaddy email gateway unreachable at ${url} (${describeError(error)}). ` +
        "It only exists on GoDaddy Node.js Hosting, not locally or on other hosts.",
    );
  }
  const body = await readBody(res);
  if (!res.ok) throw new Error(`GoDaddy gateway ${res.status}: ${body}`);
  let result: { success?: boolean; messageId?: string } = {};
  try {
    result = JSON.parse(body);
  } catch {
    // A 200 without JSON still counts as accepted.
  }
  if (result.success === false) throw new Error(`GoDaddy gateway refused the message: ${body}`);
  // Accepted is not delivered: the id lets GoDaddy support trace a missing email.
  console.info(`[mail] Accepted by GoDaddy gateway${result.messageId ? ` (messageId ${result.messageId})` : ""}.`);
}

async function sendViaSmtp(message: Message) {
  const host = process.env.SMTP_HOST!.trim();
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
      from: message.from ?? "no-reply@localhost",
      to: message.to,
      replyTo: message.replyTo,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  } catch (error) {
    // Host:port in the log tells a blocked port (ETIMEDOUT, EACCES) from bad credentials (EAUTH).
    throw new Error(`via ${host}:${port} (secure=${secure}) ${describeError(error)}`);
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
