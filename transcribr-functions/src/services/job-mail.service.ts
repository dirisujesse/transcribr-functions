/**
 * The emails around human transcription orders.
 *
 * The API names an occasion and sends the facts; the words live here. Every
 * value that came from a person (file names, notes, reasons) is escaped when it
 * is placed in the page, because it ends up in someone else's inbox under our
 * name.
 */
export interface JobEmail {
  subject: string;
  eyebrow: string;
  heading: string;
  /** Plain text. Escaped when rendered. */
  paragraphs: string[];
  /** Someone else's words, set apart from ours. */
  quote?: string;
  rows?: [string, string][];
  button?: { label: string; link: string };
  /** Outside contractors and staff have no account to unsubscribe from. */
  audience: "customer" | "worker" | "staff";
}

type Data = Record<string, unknown>;

const text = (value: unknown, fallback = ""): string =>
  value === null || value === undefined ? fallback : String(value).trim();

const greeting = (data: Data): string => {
  const [first] = text(data.name).split(/\s+/);
  return first ? `Hi ${first},` : "Hi,";
};

const when = (value: unknown): string => {
  const date = new Date(text(value));
  if (Number.isNaN(+date)) return "";
  const day = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${day}, ${date.toISOString().slice(11, 16)} UTC`;
};

/** Links only ever go to our own site, whatever the request says. */
const link = (value: unknown): string => {
  const url = text(value);
  if (!/^https:\/\/([a-z0-9-]+\.)*transcribr\.org\//.test(url)) {
    throw new JobEmailError("The link must be on transcribr.org");
  }
  return url;
};

export class JobEmailError extends Error {}

const LINES: Record<string, string> = {
  base: "Transcription",
  turnaround: "Faster turnaround",
  minimum: "Minimum order adjustment",
  custom: "Custom quote",
};

const about = (data: Data): string =>
  text(data.file_name) || `order ${text(data.job_code)}`;

const TEMPLATES: Record<string, (data: Data) => JobEmail> = {
  receipt: (d) => ({
    audience: "customer",
    subject: `Order ${text(d.job_code)} confirmed`,
    eyebrow: "Order confirmed",
    heading: "We have your recording",
    paragraphs: [
      greeting(d),
      `Thank you for your order. A person will transcribe "${about(d)}" and a second person will check it before it reaches you.`,
      `It will be ready by ${when(d.deadline_at)}. We will email you when it is.`,
    ],
    rows: [
      ["Order", text(d.job_code)],
      ["Length", `${text(d.minutes)} minutes`],
      ["Turnaround", `${text(d.hours)} hours`],
      ...((Array.isArray(d.lines) ? d.lines : []) as Data[]).map(
        (line): [string, string] => [
          LINES[text(line.kind)] ?? "Other",
          text(line.amount),
        ],
      ),
      ...(/[1-9]/.test(text(d.tax))
        ? ([["Tax", text(d.tax)]] as [string, string][])
        : []),
      ["Total paid", text(d.total)],
    ],
    button: { label: "Follow your order", link: link(d.link) },
  }),

  quote_ready: (d) => ({
    audience: "customer",
    subject: `Your price is ready for ${text(d.job_code)}`,
    eyebrow: "Price ready",
    heading: "We have checked your file",
    paragraphs: [
      greeting(d),
      `Our team looked at "${about(d)}" and set a price. Open the order to see it and choose how soon you need the transcript.`,
    ],
    button: { label: "See the price", link: link(d.link) },
  }),

  delivered: (d) => ({
    audience: "customer",
    subject: `Your transcript is ready (${text(d.job_code)})`,
    eyebrow: "Delivered",
    heading: "Your transcript is ready",
    paragraphs: [
      greeting(d),
      `The transcript of "${about(d)}" has been written and checked. You can read it online or download it as Word, PDF or plain text.`,
      `If anything needs changing, ask before ${when(d.revise_by)}. Two rounds of changes are included.`,
    ],
    button: { label: "Open the transcript", link: link(d.link) },
  }),

  revision_declined: (d) => ({
    audience: "customer",
    subject: `About your request on ${text(d.job_code)}`,
    eyebrow: "Changes",
    heading: "We could not take on another round",
    paragraphs: [
      greeting(d),
      "Your order includes two rounds of changes, and both have been used. We looked at your new request and are not able to do it as part of this order.",
      "Reply to support@transcribr.org if you would like to talk it over.",
    ],
    quote: text(d.note) || undefined,
  }),

  refunded: (d) => ({
    audience: "customer",
    subject: `Refund for order ${text(d.job_code)}`,
    eyebrow: "Refund",
    heading: d.full ? "Your order was refunded" : "Part of your order was refunded",
    paragraphs: [
      greeting(d),
      `We have refunded ${text(d.amount)} to the card you paid with. Banks usually take 5 to 10 days to show it.`,
    ],
  }),

  cancelled: (d) => ({
    audience: "customer",
    subject: `Order ${text(d.job_code)} was cancelled`,
    eyebrow: "Order cancelled",
    heading: "We cancelled your order",
    paragraphs: [
      greeting(d),
      `We have stopped work on "${about(d)}".`,
      d.paid
        ? "If you are owed a refund, a separate email will confirm it. For any question, write to support@transcribr.org."
        : "You were not charged.",
      "Our reason:",
    ],
    quote: text(d.reason),
  }),

  job_stopped: (d) => ({
    audience: "worker",
    subject: `Stop work on ${text(d.job_code)}`,
    eyebrow: "Job stopped",
    heading: "This job has been cancelled",
    paragraphs: [
      greeting(d),
      `${text(d.job_code)} was cancelled, so please stop work on it and delete any copy of the recording. If you had already done part of it, write to support@transcribr.org.`,
    ],
  }),

  assigned: (d) => ({
    audience: "worker",
    subject: `New job ${text(d.job_code)}: ${text(d.minutes)} minutes`,
    eyebrow: "New job",
    heading: d.respond_by ? "A job is waiting for your answer" : "You have a new job",
    paragraphs: [
      greeting(d),
      d.respond_by
        ? `Please accept or decline by ${when(d.respond_by)}. After that it goes to someone else.`
        : "It has been assigned to you directly, so there is nothing to accept.",
    ],
    rows: [
      ["Job", text(d.job_code)],
      ["Length", `${text(d.minutes)} minutes`],
      ["Transcript due", when(d.due_at)],
    ],
    button: { label: "Open the job", link: link(d.link) },
  }),

  review_assigned: (d) => ({
    audience: "worker",
    subject: `Review ${text(d.job_code)}: ${text(d.minutes)} minutes`,
    eyebrow: "Review",
    heading: "A transcript is ready to check",
    paragraphs: [greeting(d), "A transcript has been submitted and is yours to review."],
    rows: [
      ["Job", text(d.job_code)],
      ["Length", `${text(d.minutes)} minutes`],
      ["Customer deadline", when(d.due_at)],
    ],
    button: { label: "Open the review", link: link(d.link) },
  }),

  rework: (d) => ({
    audience: "worker",
    subject: `Changes needed on ${text(d.job_code)}`,
    eyebrow: "Changes needed",
    heading: "Your transcript needs another pass",
    paragraphs: [
      greeting(d),
      `The editor sent ${text(d.job_code)} back with the notes below. Please submit the corrected version by ${when(d.due_at)}.`,
    ],
    quote: text(d.notes),
    button: { label: "Open the job", link: link(d.link) },
  }),

  revision_requested: (d) => ({
    audience: "worker",
    subject: `The customer asked for changes on ${text(d.job_code)}`,
    eyebrow: "Revision",
    heading: "The customer asked for changes",
    paragraphs: [
      greeting(d),
      `You wrote this transcript, so it has come back to you. Please submit the new version by ${when(d.due_at)}.`,
    ],
    quote: text(d.notes),
    button: { label: "Open the job", link: link(d.link) },
  }),

  workforce_invite: (d) => ({
    audience: "worker",
    subject: "You are invited to work with Transcribr",
    eyebrow: "Invitation",
    heading: `Join us as ${d.role === "editor" ? "an editor" : "a transcriber"}`,
    paragraphs: [
      greeting(d),
      "We would like you to work with us. Open the link to read the confidentiality terms and start.",
      `The link works once, until ${when(d.expires_at)}. If you were not expecting this, ignore it.`,
    ],
    button: { label: "Accept the invitation", link: link(d.link) },
  }),

  workforce_code: (d) => ({
    audience: "worker",
    subject: "Your Transcribr sign-in code",
    eyebrow: "Sign in",
    heading: text(d.code),
    paragraphs: [
      greeting(d),
      `Enter this code to sign in. It works for ${text(d.minutes, "10")} minutes. We will never ask you for it by phone or email.`,
    ],
  }),

  admin_alert: (d) => ({
    audience: "staff",
    subject: `[Orders] ${text(d.title)}`,
    eyebrow: "Needs attention",
    heading: text(d.title),
    paragraphs: [text(d.body)],
    button: d.job_code
      ? {
          label: "Open in the back office",
          link: `https://api.transcribr.org/api/admin#/jobs/${encodeURIComponent(text(d.job_code))}`,
        }
      : undefined,
  }),
};

export function composeJobEmail(template: string, data: Data): JobEmail {
  if (!Object.prototype.hasOwnProperty.call(TEMPLATES, template)) {
    throw new JobEmailError(`There is no "${template}" email`);
  }
  return TEMPLATES[template](data);
}
