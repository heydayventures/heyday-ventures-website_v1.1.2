import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mailProvider, sendMail, textToHtml } from "@/lib/mailer";

const MAIL_VARS = ["MAIL_PROVIDER", "MAIL_API", "MAIL_API_KEY", "MAIL_TO", "MAIL_FROM", "SMTP_HOST", "GODADDY_MAIL_GATEWAY_URL"];
const savedEnv = new Map(MAIL_VARS.map((name) => [name, process.env[name]]));
const realFetch = globalThis.fetch;
const realError = console.error;
const realInfo = console.info;

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];

function stubFetch(status: number, body: string) {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status });
  }) as typeof fetch;
}

beforeEach(() => {
  for (const name of MAIL_VARS) delete process.env[name];
  calls = [];
  console.error = () => {};
  console.info = () => {};
});

afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = realFetch;
  console.error = realError;
  console.info = realInfo;
});

test("provider: explicit MAIL_PROVIDER wins, SMTP_HOST alone means smtp, MAIL_API still works", () => {
  assert.equal(mailProvider(), null);
  process.env.SMTP_HOST = "smtp.example.com";
  assert.equal(mailProvider(), "smtp");
  process.env.MAIL_API = "zeptomail";
  assert.equal(mailProvider(), "zeptomail");
  process.env.MAIL_PROVIDER = "GoDaddy";
  assert.equal(mailProvider(), "godaddy");
  process.env.MAIL_PROVIDER = "sendgrid";
  assert.equal(mailProvider(), null);
});

test("godaddy: posts the documented JSON to the local gateway", async () => {
  process.env.MAIL_PROVIDER = "godaddy";
  process.env.MAIL_TO = "sales@example.com, support@example.com";
  process.env.MAIL_FROM = "Heyday Website <no-reply@example.com>";
  stubFetch(200, JSON.stringify({ success: true, messageId: "abc" }));

  const result = await sendMail({ subject: "Quote\nBcc: x@evil.test", text: "Hi <b>there</b>", replyTo: "visitor@example.org" });

  assert.deepEqual(result, { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:2525/api/email/send");
  assert.equal(calls[0].init.method, "POST");
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.to, ["sales@example.com", "support@example.com"]);
  assert.equal(body.from, "Heyday Website <no-reply@example.com>");
  assert.equal(body.replyTo, "visitor@example.org");
  assert.equal(body.subject, "Quote Bcc: x@evil.test", "line breaks are stripped from the subject");
  assert.equal(body.text, "Hi <b>there</b>");
  assert.ok(body.html.includes("Hi &lt;b&gt;there&lt;/b&gt;"), "visitor text is escaped in the HTML part");
});

test("godaddy: leaves from out when MAIL_FROM is blank (gateway default sender)", async () => {
  process.env.MAIL_PROVIDER = "godaddy";
  process.env.MAIL_TO = "sales@example.com";
  stubFetch(200, "{}");
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: true });
  assert.equal("from" in JSON.parse(String(calls[0].init.body)), false);
});

test("godaddy: a non-200 or success:false is a failure, not a crash", async () => {
  process.env.MAIL_PROVIDER = "godaddy";
  process.env.MAIL_TO = "sales@example.com";
  stubFetch(500, "email send failed");
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
  stubFetch(200, JSON.stringify({ success: false }));
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
});

test("godaddy: an unreachable gateway (local machine, other hosts) fails cleanly", async () => {
  process.env.MAIL_PROVIDER = "godaddy";
  process.env.MAIL_TO = "sales@example.com";
  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
});

test("missing settings send nothing", async () => {
  stubFetch(200, "{}");
  process.env.MAIL_PROVIDER = "godaddy";
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  process.env.MAIL_TO = "sales@example.com";
  process.env.MAIL_PROVIDER = "resend";
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  assert.equal(calls.length, 0);
});

test("textToHtml escapes markup", () => {
  assert.ok(textToHtml(`<script>alert("x")</script> & 'y'`).includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;"));
});
