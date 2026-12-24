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

export function isMailConfigured() {
  return config() !== null;
}

/** Strip line breaks so visitor input can't add mail headers to a subject. */
export function oneLine(value: string, max = 120) {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export async function sendMail(mail: Mail): Promise<MailResult> {
  const cfg = config();
  if (!cfg) return { sent: false, reason: "not-configured" };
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
    console.error("[mail] send failed:", error instanceof Error ? error.message : error);
    return { sent: false, reason: "failed" };
  }
}
