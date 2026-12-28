/**
 * Send a test email through the configured provider (MAIL_PROVIDER, see
 * src/lib/mailer.ts), to check that contact, careers and quote notifications
 * will arrive. Uses exactly the code path the website uses.
 *
 * Usage: npm run mail:test             (sends to MAIL_TO)
 *        npm run mail:test -- me@x.com  (sends to that address instead)
 *
 * MAIL_PROVIDER=godaddy only works when run on the GoDaddy server itself.
 */
import { mailProvider, sendMail } from "@/lib/mailer";

for (const file of [".env.production.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Variables may come from the host environment instead.
  }
}

async function main() {
  if (process.argv[2]) process.env.MAIL_TO = process.argv[2];
  const provider = mailProvider();
  if (!provider) {
    console.error("No mail provider configured. Set MAIL_PROVIDER (or SMTP_HOST) and MAIL_TO; see .env.example.");
    process.exitCode = 1;
    return;
  }
  console.log(`Sending a test via ${provider} to ${process.env.MAIL_TO}…`);
  const result = await sendMail({
    subject: "Heyday Ventures website: test email",
    text: `This is a test from the website's mail settings (${provider}), sent ${new Date().toISOString()}.\nIf you can read this, contact, careers and quote notifications will arrive here.`,
  });
  if (result.sent) {
    console.log("Accepted. Check the inbox and the spam folder.");
  } else {
    console.error(`Not sent (${result.reason}). The [mail] line above says why.`);
    process.exitCode = 1;
  }
}

main();
