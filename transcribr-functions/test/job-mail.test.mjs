// Runs against the compiled output: pnpm test. Sends nothing.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { composeJobEmail } = require("../lib/services/job-mail.service.js");
const { TemplateService } = require("../lib/services/template.service.js");

const at = "2026-12-24T09:05:00.000Z";
const link = "https://app.transcribr.org/dashboard/orders/JOB-2026-ABCDEF";
const evil = "<a href=\"https://evil.test\">\"x\" & 'y'</a>";
const facts = {
  name: `${evil}`, job_code: "JOB-2026-ABCDEF", file_name: evil, minutes: 10,
  hours: 24, total: "$13.00", tax: "$0.00", amount: "$5.00", full: true,
  lines: [{ kind: "base", amount: "$10.00" }, { kind: "turnaround", amount: "$3.00" }],
  deadline_at: at, due_at: at, respond_by: at, revise_by: at, expires_at: at,
  notes: evil, note: evil, title: evil, body: evil, code: "123456", role: "editor", link,
};
const NAMES = [
  "receipt", "quote_ready", "assigned", "review_assigned", "rework", "delivered",
  "revision_requested", "revision_declined", "refunded", "admin_alert",
  "workforce_invite", "workforce_code",
];

test("every email the API can ask for renders, safely and completely", () => {
  for (const name of NAMES) {
    const email = composeJobEmail(name, facts);
    const html = new TemplateService().getJobTemplate(email);
    assert.ok(email.subject, name);
    assert.ok(!html.includes("evil.test\">"), `${name} lets markup through`);
    assert.ok(!/undefined|\[object|Invalid Date|NaN/.test(html + email.subject), name);
    assert.ok(!/—/.test(html), name);
  }
});

test("missing facts leave no holes in the sentences that matter", () => {
  const email = composeJobEmail("delivered", { job_code: "JOB-1", link, revise_by: at });
  assert.match(email.paragraphs[1], /"order JOB-1"/);
  assert.equal(email.paragraphs[0], "Hi,");
});

test("the receipt adds up on the page, and hides zero tax", () => {
  const rows = Object.fromEntries(composeJobEmail("receipt", facts).rows);
  assert.equal(rows["Total paid"], "$13.00");
  assert.equal(rows["Faster turnaround"], "$3.00");
  assert.ok(!("Tax" in rows));
  assert.equal(Object.fromEntries(composeJobEmail("receipt", { ...facts, tax: "$1.20" }).rows).Tax, "$1.20");
});

test("a button can only lead to our own site", () => {
  for (const bad of ["https://evil.test/", "https://transcribr.org.evil.test/", "javascript:1", "http://app.transcribr.org/", ""])
    assert.throws(() => composeJobEmail("delivered", { ...facts, link: bad }), /transcribr\.org/);
});

test("an unknown template is refused, even one named like a built-in", () => {
  for (const name of ["nope", "constructor", "__proto__"])
    assert.throws(() => composeJobEmail(name, {}), /no "/);
});

test("the existing podcast emails keep their unsubscribe line", () => {
  const html = new TemplateService().getFeedTranscriptReadyTemplate("A", link, "T", "S");
  assert.match(html, /Unsubscribe<\/a> from product notifications/);
});

test("the staff alert opens the order in the console, which routes after a #", () => {
  const mail = composeJobEmail("admin_alert", {
    title: "Late",
    body: "It is late",
    job_code: "JOB-2026-0A1B2C",
  });
  assert.equal(
    mail.button.link,
    "https://api.transcribr.org/api/admin#/jobs/JOB-2026-0A1B2C",
  );
});

test("a cancelled order says why, and mentions refunds only when money was taken", () => {
  const base = { name: "Ada", job_code: "JOB-1", file_name: "a.mp3", reason: "The file has no speech" };
  const paid = composeJobEmail("cancelled", { ...base, paid: true });
  assert.equal(paid.quote, "The file has no speech");
  assert.match(paid.paragraphs.join(" "), /owed a refund/);
  assert.match(composeJobEmail("cancelled", { ...base, paid: false }).paragraphs.join(" "), /not charged/);
  assert.equal(composeJobEmail("job_stopped", { name: "Tola", job_code: "JOB-1" }).audience, "worker");
});
