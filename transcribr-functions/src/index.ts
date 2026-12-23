import * as admin from "firebase-admin";
import * as functions from "firebase-functions";

import { WaitlistService } from "./services/waitlist.service";
import * as corsLib from "cors";
import { isValidIntendee } from "./models/schema/intendee.schema";
import { IntendeeDto } from "./models/dto/intendee.dto";
import { ErrorService } from "./services/error.service";
import { isValidPageData } from "./models/schema/page.schema";
import { PaginationDto } from "./models/dto/pagination.dto";
import { ResponseDto } from "./models/dto/response.dto";
import { MailService } from "./services/mail.service";
import { PushService } from "./services/push.service";
import { JobEmailError } from "./services/job-mail.service";
import {
  isInternalCaller,
  UNAUTHORISED_BODY,
} from "./services/internal-auth.service";

admin.initializeApp();
const db = new WaitlistService(admin.firestore());
const allowedOrigins = ["https://transcribr.org", /\.transcribr\.org$/];
const allowedMethods = [
  "GET",
  "HEAD",
  "PUT",
  "PATCH",
  "POST",
  "DELETE",
  "OPTIONS",
];

const cors = corsLib.default({
  methods: allowedMethods,
  origin: allowedOrigins,
});

/**
 * Deliberately NOT behind the internal key.
 *
 * This is a public signup endpoint — it is meant to be called by a browser on
 * the marketing site, so requiring a server-side secret would break it by
 * design. (The form that calls it, WaitlistForm.astro, is currently unused, but
 * the endpoint's contract is still "anyone may join".)
 *
 * Its only guard is the CORS origin list, which is not a security control — a
 * non-browser client ignores it. The exposure is bounded and low: somebody can
 * add junk addresses to a waitlist. If that ever becomes a nuisance, the answer
 * is a captcha or rate limiting, not an internal key.
 */
export const joinWaitlist = functions.https.onRequest(
  { secrets: ["APP_EMAIL_PASSWORD"] },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", allowedOrigins.join(","));
    res.set("Access-Control-Allow-Methods", allowedMethods.join(","));
    res.set("Access-Control-Allow-Headers", "*");
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }
      try {
        const body = req.body;
        if (!body) {
          return res.status(400).json({
            error: "NO BODY",
            message: "Please provide a valid email address",
          });
        }
        const isValid = await isValidIntendee(req.body);

        if (!isValid) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "The provided data is not a valid intendee",
          });
        }

        const intendee: IntendeeDto = {
          email: body.email,
        };

        await db.joinWaitlist(intendee);

        const response: ResponseDto<IntendeeDto> = {
          data: intendee,
          message: "Successfully joined waitlist",
        };
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendJoinedWaitlistEmail(intendee.email);
        return res.status(201).json(response);
      } catch (e) {
        return res.status(400).json({
          error: "BAD REQUEST",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const getIntendees = functions.https.onRequest(
  { secrets: ["INTERNAL_API_KEY"], invoker: "public" },
  async (req, res) => {
  res.set("Access-Control-Allow-Origin", allowedOrigins.join(","));
  res.set("Access-Control-Allow-Methods", allowedMethods.join(","));
  res.set("Access-Control-Allow-Headers", "*");
  return await cors(req, res, async () => {
    if (req.method !== "GET") {
      return res.status(405).json({
        error: "METHOD NOT ALLOWED",
        message: "Only GET requests are allowed",
      });
    }

    // Called only by our own API. These are public HTTPS endpoints, so without
    // this anyone who learns a URL can make us mail or notify anybody, from our
    // own domain.
    if (!isInternalCaller(req)) {
      return res.status(401).json(UNAUTHORISED_BODY);
    }
    try {
      const isValid = await isValidPageData(req.query);
      if (!isValid) {
        return res.status(400).json({
          error: "INVALID PAYLOAD",
          message: "The provided data is not a valid paginated request payload",
        });
      }
      const query = req.query;
      const paginationData: PaginationDto<IntendeeDto> = {
        page: +(query.page ?? 1),
        limit: +(query?.limit ?? 20),
        orderBy: `${query?.orderBy ?? "createdAt"}`,
        ascending: query?.acending == "true",
      };
      const data = await db.getUsers(paginationData);
      const response: ResponseDto<PaginationDto<IntendeeDto>> = {
        data,
        message: "List of intendees",
      };
      return res.status(200).json(response);
    } catch (e) {
      return res.status(400).json({
        error: "BAD REQUEST",
        message: ErrorService.extractMessage(e),
      });
    }
  });
});

export const sendPush = functions.https.onRequest(
  { secrets: ["INTERNAL_API_KEY"], invoker: "public" },
  async (req, res) => {
  return await cors(req, res, async () => {
    if (req.method !== "POST") {
      return res.status(405).json({
        error: "METHOD NOT ALLOWED",
        message: "Only POST requests are allowed",
      });
    }

    // Called only by our own API. These are public HTTPS endpoints, so without
    // this anyone who learns a URL can make us mail or notify anybody, from our
    // own domain.
    if (!isInternalCaller(req)) {
      return res.status(401).json(UNAUTHORISED_BODY);
    }
    try {
      const { topic, title, body, data } = req.body;
      if (!topic || !title || !body) {
        return res.status(400).json({
          error: "INVALID PAYLOAD",
          message: "Missing 'topic', 'title', or 'body' in request body",
        });
      }
      const pushService = new PushService(admin.messaging());
      await pushService.sendPush(topic, title, body, data);
      return res
        .status(200)
        .json({ message: "Push notification sent successfully." });
    } catch (e) {
      return res.status(500).json({
        error: "INTERNAL SERVER ERROR",
        message: ErrorService.extractMessage(e),
      });
    }
  });
});

/**
 * Left public because its caller could not be identified.
 *
 * Nothing in the API, the web app or the landing page calls it, which points at
 * the mobile app registering for push topics directly. Locking it on that guess
 * would silently break push registration on a client whose source is not in
 * this repository, and a broken notification is harder to notice than a
 * spurious one.
 *
 * Worth closing once the caller is confirmed: subscribing arbitrary FCM tokens
 * to topics is not nothing. Tracked as a follow-up.
 */
export const subscribeToTopic = functions.https.onRequest(async (req, res) => {
  return await cors(req, res, async () => {
    if (req.method !== "POST") {
      return res.status(405).json({
        error: "METHOD NOT ALLOWED",
        message: "Only POST requests are allowed",
      });
    }
    try {
      const { topic, token } = req.body;
      if (!topic || !token) {
        return res.status(400).json({
          error: "INVALID PAYLOAD",
          message: "Missing 'topic', 'title', or 'body' in request body",
        });
      }

      const pushService = new PushService(admin.messaging());
      await pushService.subscribe(token, topic);
      return res
        .status(200)
        .json({ message: "Push notification sent successfully." });
    } catch (e) {
      return res.status(500).json({
        error: "INTERNAL SERVER ERROR",
        message: ErrorService.extractMessage(e),
      });
    }
  });
});

export const sendWelcomeEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name } = req.body;
        if (!to || !name) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'name' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendWelcomeEmail(to, name);
        return res
          .status(200)
          .json({ message: "Welcome email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendVerifyEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, otp } = req.body;
        if (!to || !name || !otp) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'name', or 'otp' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendVerifyEmail(to, name, otp);
        return res
          .status(200)
          .json({ message: "Verification email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendVerifiedEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name } = req.body;
        if (!to || !name) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'name' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendVerifiedEmail(to, name);
        return res
          .status(200)
          .json({ message: "Verification email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendTranscriptReadyEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, link, title } = req.body;
        if (!to || !name || !link || !title) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'name', 'link', or 'title' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendTranscriptReadyEmail(to, name, link, title);
        return res
          .status(200)
          .json({ message: "Transcript ready email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * A watched podcast published a new episode and it has been transcribed.
 *
 * Separate from sendTranscriptReadyEmail because nobody uploaded this one: the
 * copy has to name the show and make sense to someone who set the feed up
 * weeks ago and has not thought about it since.
 */
export const sendFeedTranscriptReadyEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, link, title, show_title } = req.body;
        if (!to || !name || !link || !title || !show_title) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message:
              "Missing 'to', 'name', 'link', 'title', or 'show_title' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendFeedTranscriptReadyEmail(
          to,
          name,
          link,
          title,
          show_title,
        );
        return res
          .status(200)
          .json({ message: "Feed transcript email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * A watched feed could not be read and is no longer being polled.
 *
 * The one event in this feature a person must be told about: until they act,
 * that show is not being transcribed at all.
 */
export const sendFeedDeactivatedEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, feed_title, reason, link } = req.body;
        if (!to || !name || !feed_title) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message:
              "Missing 'to', 'name', or 'feed_title' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendFeedDeactivatedEmail(
          to,
          name,
          feed_title,
          reason ?? "The feed could not be read",
          link ?? "https://app.transcribr.org/dashboard/feeds",
        );
        return res
          .status(200)
          .json({ message: "Feed deactivation email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendPasswordResetEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, otp } = req.body;
        if (!to || !name || !otp) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'name', or 'otp' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendPasswordResetEmail(to, name, otp);
        return res
          .status(200)
          .json({ message: "Password reset email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendSubscriptionReminderEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, data } = req.body;
        if (!to || !data) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'data' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendSubscriptionReminderEmail(to, data);
        return res
          .status(200)
          .json({ message: "Subscription reminder email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendPasswordUpdatedEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, timestamp } = req.body;
        if (!to || !name || !timestamp) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'name', or 'timestamp' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendPasswordUpdatedEmail(to, name, timestamp);
        return res
          .status(200)
          .json({ message: "Password updated email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendAccountSuspensionEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name } = req.body;
        if (!to || !name) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'name' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendAccountSuspensionEmail(to, name);
        return res
          .status(200)
          .json({ message: "Password updated email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

export const sendAccountDeletionEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Called only by our own API. These are public HTTPS endpoints, so
      // without this anyone who learns a URL can make us mail or notify
      // anybody, from our own domain.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name } = req.body;
        if (!to || !name) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'name', or 'timestamp' in request body",
          });
        }
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendAccountDeletionEmail(to, name);
        return res
          .status(200)
          .json({ message: "Password updated email sent successfully." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * Sign-in code for the back office.
 *
 * Separate from sendVerifyEmail because the two are different things wearing
 * similar shapes: this one admits somebody to a console that can delete
 * customer accounts, and it says so.
 */
export const sendAdminOtpEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    // Stated rather than left to the platform: one of these silently became
    // IAM-private on a redeploy, which rejected our own server at the edge.
    // The gate that matters is isInternalCaller() below.
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Checked before anything is parsed. This function composes mail from
      // caller-supplied content, so an unauthenticated caller is an open relay.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, otp } = req.body ?? {};
        if (!to || !otp) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to' or 'otp' in request body",
          });
        }

        // Refused outright for anything but a company address. The caller
        // already checks this, but an endpoint that mails a sign-in code
        // anywhere it is told to is worth locking down on its own.
        if (!`${to}`.toLowerCase().endsWith("@transcribr.org")) {
          return res.status(403).json({
            error: "FORBIDDEN",
            message: "Back-office codes are only sent to transcribr.org addresses",
          });
        }

        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendAdminOtpEmail(to, name ?? to, otp);
        return res.status(200).json({ message: "Sign-in code sent." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * One message of a campaign.
 *
 * Called once per recipient by the back office's broadcast worker, which owns
 * batching, pacing and the opt-out check. This endpoint's only jobs are to
 * render safely and to report honestly whether the send succeeded — the caller
 * counts failures per recipient, so a swallowed error here would make every
 * campaign look fully delivered.
 */
export const sendBroadcastEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    // Stated rather than left to the platform: one of these silently became
    // IAM-private on a redeploy, which rejected our own server at the edge.
    // The gate that matters is isInternalCaller() below.
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Checked before anything is parsed. This function composes mail from
      // caller-supplied content, so an unauthenticated caller is an open relay.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const { to, name, subject, body, unsubscribe_url: unsubscribeUrl } =
          req.body ?? {};

        if (!to || !subject || !body) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'subject', or 'body' in request body",
          });
        }

        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendBroadcastEmail(
          to,
          name ?? to,
          subject,
          body,
          typeof unsubscribeUrl === "string" ? unsubscribeUrl : undefined,
        );
        return res.status(200).json({ message: "Message sent." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * Invitation to the back office.
 *
 * Locked to company addresses like the sign-in code endpoint: the caller checks
 * too, but a function that mails an access-granting link anywhere it is told to
 * is worth constraining on its own.
 */
export const sendAdminInviteEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    // Stated rather than left to the platform: one of these silently became
    // IAM-private on a redeploy, which rejected our own server at the edge.
    // The gate that matters is isInternalCaller() below.
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }

      // Checked before anything is parsed. This function composes mail from
      // caller-supplied content, so an unauthenticated caller is an open relay.
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      try {
        const {
          to,
          name,
          invited_by: invitedBy,
          role,
          accept_url: acceptUrl,
          expires_in_days: expiresInDays,
        } = req.body ?? {};

        if (!to || !acceptUrl || !role) {
          return res.status(400).json({
            error: "INVALID PAYLOAD",
            message: "Missing 'to', 'role', or 'accept_url' in request body",
          });
        }

        if (!`${to}`.toLowerCase().endsWith("@transcribr.org")) {
          return res.status(403).json({
            error: "FORBIDDEN",
            message: "Invitations are only sent to transcribr.org addresses",
          });
        }

        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendAdminInviteEmail(
          to,
          name ?? to,
          invitedBy ?? "A colleague",
          role,
          acceptUrl,
          Number(expiresInDays) || 7,
        );
        return res.status(200).json({ message: "Invitation sent." });
      } catch (e) {
        return res.status(500).json({
          error: "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);

/**
 * Every email about a human transcription order, named by `template`.
 *
 * The API keeps these in a queue and retries, so what matters here is an honest
 * status: 200 only once the mail server has accepted it.
 */
export const sendJobEmail = functions.https.onRequest(
  {
    secrets: ["APP_EMAIL_PASSWORD", "INTERNAL_API_KEY"],
    // As above: our own server must reach it, and isInternalCaller() decides.
    invoker: "public",
  },
  async (req, res) => {
    return await cors(req, res, async () => {
      if (req.method !== "POST") {
        return res.status(405).json({
          error: "METHOD NOT ALLOWED",
          message: "Only POST requests are allowed",
        });
      }
      if (!isInternalCaller(req)) {
        return res.status(401).json(UNAUTHORISED_BODY);
      }
      const { to, template, data } = req.body ?? {};
      if (!to || !template) {
        return res.status(400).json({
          error: "INVALID PAYLOAD",
          message: "Missing 'to' or 'template' in request body",
        });
      }
      try {
        const mailService = new MailService(
          process.env.APP_EMAIL_PASSWORD ?? "",
        );
        await mailService.sendJobEmail(to, template, data ?? {});
        return res.status(200).json({ message: "Email sent." });
      } catch (e) {
        const invalid = e instanceof JobEmailError;
        return res.status(invalid ? 400 : 500).json({
          error: invalid ? "INVALID PAYLOAD" : "INTERNAL SERVER ERROR",
          message: ErrorService.extractMessage(e),
        });
      }
    });
  },
);
