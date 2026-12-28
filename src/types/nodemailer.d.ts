/** Minimal types for the part of nodemailer this site uses (src/lib/mailer.ts, scripts/test-mail.ts). */
declare module "nodemailer" {
  type TransportOptions = {
    host: string;
    port: number;
    secure: boolean;
    auth?: { user: string; pass: string };
    connectionTimeout?: number;
    greetingTimeout?: number;
    socketTimeout?: number;
  };
  type SendMailOptions = {
    from: string;
    to: string | string[];
    replyTo?: string;
    subject: string;
    text: string;
    html?: string;
  };
  type Transporter = {
    sendMail(options: SendMailOptions): Promise<{ messageId: string; accepted: unknown[]; rejected: unknown[] }>;
    verify(): Promise<true>;
  };
  const nodemailer: { createTransport(options: TransportOptions): Transporter };
  export default nodemailer;
}
