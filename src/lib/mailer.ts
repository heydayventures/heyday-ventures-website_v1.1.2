/**
 * Email notifications for form submissions, over SMTP (GoDaddy cPanel mail,
 * Google Workspace, Zoho, Microsoft 365…). Configure in .env:
 *
 *   SMTP_HOST=mail.example.com      SMTP_PORT=465   (465 = SSL, 587 = STARTTLS)
 *   SMTP_USER=no-reply@example.com  SMTP_PASS=…
 *   MAIL_FROM="Heyday Ventures Website <no-reply@example.com>"   (must be the SMTP account or an alias of it)
 *   MAIL_TO=sales@example.com,support@example.com                (who receives enquiries)
 *
 * Without SMTP_HOST nothing is sent and submissions are only stored in the
 * database (visible in the admin panel). `npm run mail:test` sends a test.
 */

import { envSecret } from "@/lib/env";

type Mail = {
  subject: string;
  /** Plain text only: visitor input is never rendered as HTML. */
  text: string;
  /** The visitor's address, so "Reply" in the inbox answers them. */
  replyTo?: string;
};

export type MailResult = { sent: true } | { sent: false; reason: "not-configured" | "failed" };

function config() {
  const host = process.env.SMTP_HOST?.trim();
  const to = process.env.MAIL_TO?.trim();
  if (!host || !to) return null;
  const port = Number(process.env.SMTP_PORT || 465);
  return {
    host,
    port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
    user: envSecret("SMTP_USER"),
    pass: envSecret("SMTP_PASS"),
    from: process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || "no-reply@localhost",
    to: to
      .split(",")
      .map((address) => address.trim())
      .filter(Boolean),
  };
}

/**
 * HTTPS mail API, for hosts that block outbound SMTP (465/587), as many managed
 * hosts do. Used when MAIL_API is set; SMTP is tried first only if it is configured
 * and MAIL_API_ONLY is not "true".
 *   MAIL_API=resend      MAIL_API_KEY=re_...                 (resend.com)
 *   MAIL_API=zeptomail   MAIL_API_KEY=Zoho-enczapikey ...    (ZeptoMail by Zoho, India: api.zeptomail.in)
 */
function apiConfig() {
  const provider = process.env.MAIL_API?.trim().toLowerCase();
  const key = envSecret("MAIL_API_KEY");
  const to = process.env.MAIL_TO?.trim();
  if (!provider || !key || !to) return null;
  if (provider !== "resend" && provider !== "zeptomail") return null;
  return {
    provider,
    key,
    from: process.env.MAIL_FROM?.trim() || "no-reply@localhost",
    to: to
      .split(",")
      .map((address) => address.trim())
      .filter(Boolean),
    zeptoHost: process.env.ZEPTOMAIL_HOST?.trim() || "api.zeptomail.in",
  } as const;
}

/** "Name <a@b.c>" -> { name, address }. */
function splitAddress(value: string) {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  return match ? { name: match[1].trim(), address: match[2].trim() } : { name: "", address: value.trim() };
}

async function sendViaApi(cfg: NonNullable<ReturnType<typeof apiConfig>>, mail: Mail): Promise<void> {
  const subject = oneLine(mail.subject, 160);
  let res: Response;
  if (cfg.provider === "resend") {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: cfg.from, to: cfg.to, subject, text: mail.text, reply_to: mail.replyTo }),
      signal: AbortSignal.timeout(15_000),
    });
  } else {
    const from = splitAddress(cfg.from);
    res = await fetch(`https://${cfg.zeptoHost}/v1.1/email`, {
      method: "POST",
      headers: {
        Authorization: cfg.key.startsWith("Zoho-enczapikey") ? cfg.key : `Zoho-enczapikey ${cfg.key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        from: { address: from.address, name: from.name || undefined },
        to: cfg.to.map((address) => ({ email_address: { address } })),
        reply_to: mail.replyTo ? [{ address: mail.replyTo }] : undefined,
        subject,
        textbody: mail.text,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${cfg.provider} API ${res.status}: ${body}`);
  }
}

export function isMailConfigured() {
  return config() !== null || apiConfig() !== null;
}

/** Strip line breaks so visitor input can't add mail headers to a subject. */
export function oneLine(value: string, max = 120) {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export async function sendMail(mail: Mail): Promise<MailResult> {
  const api = apiConfig();
  const smtp = process.env.MAIL_API_ONLY === "true" ? null : config();
  if (!smtp && !api) return { sent: false, reason: "not-configured" };
  if (smtp) {
    const result = await sendViaSmtp(smtp, mail);
    if (result.sent || !api) return result;
  }
  try {
    await sendViaApi(api!, mail);
    return { sent: true };
  } catch (error) {
    console.error("[mail] API send failed:", error instanceof Error ? error.message : error);
    return { sent: false, reason: "failed" };
  }
}

async function sendViaSmtp(cfg: NonNullable<ReturnType<typeof config>>, mail: Mail): Promise<MailResult> {
  try {
    // Loaded on demand: keeps the mail client out of every other route (512 MB host).
    const nodemailer = (await import("nodemailer")).default;
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass ?? "" } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    await transport.sendMail({
      from: cfg.from,
      to: cfg.to,
      replyTo: mail.replyTo,
      subject: oneLine(mail.subject, 160),
      text: mail.text,
    });
    return { sent: true };
  } catch (error) {
    // Code + host/port tell a blocked port (ETIMEDOUT/ECONNREFUSED) from bad credentials (EAUTH).
    const code = (error as { code?: string; responseCode?: number })?.code ?? "";
    const response = (error as { responseCode?: number })?.responseCode ?? "";
    console.error(
      `[mail] SMTP send failed via ${cfg.host}:${cfg.port} (secure=${cfg.secure}) code=${code} ${response}:`,
      error instanceof Error ? error.message : error,
    );
    return { sent: false, reason: "failed" };
  }
}
