import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mailProvider, resetGatewayDetection, sendMail, textToHtml } from "@/lib/mailer";

const MAIL_VARS = ["MAIL_PROVIDER", "MAIL_API", "MAIL_API_KEY", "MAIL_TO", "MAIL_FROM", "SMTP_HOST"];
const savedEnv = new Map(MAIL_VARS.map((name) => [name, process.env[name]]));
const realFetch = globalThis.fetch;
const realConsole = { error: console.error, warn: console.warn, info: console.info };

const GATEWAY = "http://127.0.0.1:2525/api/email/send";

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[] = [];

/** Answers each fetch with the next [status, body]; the last answer repeats. */
function stubGateway(...answers: Array<[number, string]>) {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    const [status, body] = answers[Math.min(calls.length - 1, answers.length - 1)];
    return new Response(body, { status });
  }) as typeof fetch;
}

/** What fetch does on a server without the gateway: connection refused. */
function stubRefused() {
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push({ url: String(url), body: {} });
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:2525"), { code: "ECONNREFUSED" }) });
  }) as typeof fetch;
}

const OK = [200, JSON.stringify({ success: true, messageId: "m-1" })] as [number, string];

beforeEach(() => {
  for (const name of MAIL_VARS) delete process.env[name];
  process.env.MAIL_TO = "sales@example.com";
  calls = [];
  resetGatewayDetection();
  console.error = console.warn = console.info = () => {};
});

afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = realFetch;
  Object.assign(console, realConsole);
});

test("provider: unset means auto; MAIL_PROVIDER and the older MAIL_API are honoured", () => {
  assert.equal(mailProvider(), "auto");
  process.env.MAIL_API = "zeptomail";
  assert.equal(mailProvider(), "zeptomail");
  process.env.MAIL_PROVIDER = "GoDaddy";
  assert.equal(mailProvider(), "godaddy");
  process.env.MAIL_PROVIDER = "sendgrid";
  assert.equal(mailProvider(), null);
});

test("auto on GoDaddy: posts GoDaddy's documented JSON to the local gateway", async () => {
  process.env.MAIL_TO = "sales@example.com, support@example.com";
  process.env.MAIL_FROM = "Heyday Website <notification@heyday-ventures.com>";
  process.env.SMTP_HOST = "smtp.zoho.in"; // present in .env.production; must not be used on GoDaddy
  stubGateway(OK);

  const result = await sendMail({ subject: "Quote\nBcc: x@evil.test", text: "Hi <b>there</b>", replyTo: "visitor@example.org" });

  assert.deepEqual(result, { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, GATEWAY);
  const body = calls[0].body;
  assert.deepEqual(body.to, ["sales@example.com", "support@example.com"]);
  assert.equal(body.from, "Heyday Website <notification@heyday-ventures.com>");
  assert.equal(body.replyTo, "visitor@example.org");
  assert.equal(body.subject, "Quote Bcc: x@evil.test", "line breaks are stripped from the subject");
  assert.equal(body.text, "Hi <b>there</b>");
  assert.ok(String(body.html).includes("Hi &lt;b&gt;there&lt;/b&gt;"), "visitor text is escaped in the HTML part");
  assert.deepEqual(Object.keys(body).sort(), ["from", "html", "replyTo", "subject", "text", "to"]);
});

test("GoDaddy refuses an unverified sender: retried with the gateway's default sender", async () => {
  process.env.MAIL_FROM = "Heyday Website <notification@sun-scada.com>";
  stubGateway([400, JSON.stringify({ success: false, error: "from domain not verified" })], OK);

  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.from, "Heyday Website <notification@sun-scada.com>");
  assert.equal("from" in calls[1].body, false, "second try omits from");
});

test("without MAIL_FROM the gateway's default sender is used (no from field)", async () => {
  stubGateway(OK);
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: true });
  assert.equal("from" in calls[0].body, false);
});

test("gateway failures are reported, never thrown, and never fall back to blocked SMTP", async () => {
  process.env.SMTP_HOST = "smtp.zoho.in";
  stubGateway([500, JSON.stringify({ success: false, error: "email send failed" })]);
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
  assert.equal(calls.length, 1);

  calls = [];
  stubGateway([200, "OK"]); // non-JSON: GoDaddy's helper treats it as a failure
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });

  calls = [];
  stubGateway([200, JSON.stringify({ success: false })]);
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
});

test("auto off GoDaddy without SMTP: nothing to send with, no crash, gateway not retried", async () => {
  stubRefused();
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  assert.equal(calls.length, 1);
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  assert.equal(calls.length, 1, "a refused gateway is remembered");
});

test("godaddy chosen explicitly but unreachable: fails cleanly", async () => {
  process.env.MAIL_PROVIDER = "godaddy";
  stubRefused();
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "failed" });
});

test("missing settings send nothing", async () => {
  stubGateway(OK);
  delete process.env.MAIL_TO;
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  process.env.MAIL_TO = "sales@example.com";
  process.env.MAIL_PROVIDER = "resend";
  assert.deepEqual(await sendMail({ subject: "s", text: "t" }), { sent: false, reason: "not-configured" });
  assert.equal(calls.length, 0);
});

test("textToHtml escapes markup", () => {
  assert.ok(textToHtml(`<script>alert("x")</script> & 'y'`).includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;"));
});
