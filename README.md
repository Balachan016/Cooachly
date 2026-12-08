# Cooachly

A coaching platform with three roles — **admin**, **professor**, and **student** — built with
Next.js (App Router), TypeScript, Prisma/PostgreSQL, and Stripe.

## Features

- **Role-based accounts** — admin, professor, and student, each with their own dashboard and
  protected routes (enforced both in `src/proxy.ts` and in every server component via
  `src/lib/dal.ts`).
- **Timezone-aware scheduling** — professors set recurring weekly availability once (in their own
  timezone, choosing a session length of 45/60/75/90 minutes per window); students always see open
  slots converted to their own local timezone, priced proportionally to the slot's length.
- **Booking & payments** — students book sessions and pay via Stripe Checkout (one-off per
  session), or subscribe monthly to a professor for unlimited sessions. If Stripe isn't
  configured, bookings are auto-confirmed so you can develop without a Stripe account.
- **Messaging** — simple in-app messaging between students and professors.
- **Video calls** — every confirmed booking gets its own Daily.co video room automatically. If
  `DAILY_API_KEY` isn't set, professors can paste a manual meeting link (Zoom, Google Meet, etc.)
  instead.
- **Optional live transcription + AI session summaries** — set `DAILY_ENABLE_TRANSCRIPTION="true"`
  to transcribe sessions live (Daily + Deepgram, billed per participant-minute — no audio/video is
  stored, just text) and get them summarized (OpenAI GPT) automatically after each class, then
  emailed to both student and professor. Off by default to keep video calls free.
- **Monthly student summaries** — admins can generate a consolidated monthly progress recap per
  student/subject from that month's session summaries, from the Class Logs page.
- **Admin class log** — admins can browse every past session with its transcript and AI summary.
- **Documents & answers** — professors and admins can share a document on a booking (notifying the
  student, professor, and admins by WhatsApp or email); students upload their answer back, both
  stored via Vercel Blob.
- **Reminders** — automatic WhatsApp, SMS (Twilio), and push reminders 12 hours, 1 hour, and
  5 minutes before each session, sent by a scheduled job hitting `/api/cron/reminders`; email
  (Resend) goes out for the 1-hour and 5-minute ones too, but not the 12-hour one, to cut down on
  email volume. An automated voice call also goes out to the student and professor at the 5-minute
  mark.
- **Live call status + join nudge** — Admin → Bookings shows who's actually joined each session
  right now (derived from Daily's join/leave events), and automatically places a one-time
  automated voice call to whoever hasn't joined ~2-3 minutes after start.
- **Installable mobile app (PWA)** — Cooachly and Cooachly Arts can each be installed to an iPhone or
  Android home screen from the browser, with their own icon and name, and send push notifications
  for session reminders and new messages. Turned on per device under **Settings → Mobile app &
  notifications**.
- **Admin panel** — manage user roles/access, extend or join any booking's video call, and see all
  bookings and revenue.
- **About page** at `/about`.

## Tech stack

- [Next.js 16](https://nextjs.org) (App Router, Server Actions, Turbopack)
- TypeScript, Tailwind CSS
- [Prisma](https://www.prisma.io) + PostgreSQL
- Auth: custom email/password auth using signed, httpOnly JWT session cookies ([`jose`](https://github.com/panva/jose) + `bcryptjs`) — no third-party auth provider required
- [Stripe](https://stripe.com) for payments and subscriptions
- [Daily.co](https://daily.co) for video rooms + live transcription
- [OpenAI](https://platform.openai.com) (GPT) for session and monthly AI summaries
- [Resend](https://resend.com) for email, [Twilio](https://twilio.com) for WhatsApp + SMS reminders
- [Vercel Blob](https://vercel.com/docs/storage/vercel-blob) for test-file and answer uploads

Every third-party integration above is optional at the code level — if its API key isn't set,
that feature no-ops (logs to the console) instead of crashing, so you can run and demo the app
without signing up for anything, then turn integrations on one at a time.

## Local development

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env` and fill in the values:

```bash
cp .env.example .env
```

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | Random secret used to sign session cookies. Generate with `openssl rand -base64 32` |
| `NEXT_PUBLIC_APP_URL` | Public URL of the app (`http://localhost:3000` locally) |
| `STRIPE_SECRET_KEY` | Stripe secret key (optional in dev — see below) |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe publishable key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the `/api/stripe/webhook` endpoint |

If you leave the Stripe keys as placeholders, the app runs in **test mode**: bookings are
auto-confirmed without collecting payment, so you can build and demo the whole flow without a
Stripe account.

### 3. Set up the database

You need a PostgreSQL database. Locally you can use Docker:

```bash
docker run --name cooachly-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cooachly -p 5432:5432 -d postgres:16
```

Then point `DATABASE_URL` at it (the default in `.env.example` already matches this setup), and
run the migrations:

```bash
npm run db:migrate
```

### 4. Seed sample data (optional but recommended)

```bash
npm run db:seed
```

This creates three accounts you can log in with immediately:

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@cooachly.com` | `ChangeMe123!` |
| Professor | `professor@cooachly.com` | `ChangeMe123!` |
| Student | `student@cooachly.com` | `ChangeMe123!` |

**Change or remove these before going to production.**

### 5. Run the dev server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Setting up Stripe (optional for local dev, required for real payments)

1. Create a free account at [stripe.com](https://dashboard.stripe.com/register).
2. Copy your **test** publishable and secret keys from
   [dashboard.stripe.com/test/apikeys](https://dashboard.stripe.com/test/apikeys) into `.env`.
3. To receive webhook events locally, install the [Stripe CLI](https://docs.stripe.com/stripe-cli)
   and run:

   ```bash
   stripe listen --forward-to localhost:3000/api/stripe/webhook
   ```

   Copy the `whsec_...` value it prints into `STRIPE_WEBHOOK_SECRET`.
4. In production, add a webhook endpoint in the Stripe dashboard pointing at
   `https://your-domain.com/api/stripe/webhook`, subscribed to at least:
   `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`.

## Setting up reminders (email, WhatsApp, SMS)

1. **Email — Resend**: sign up at [resend.com](https://resend.com), verify a sending domain (or
   use their `onboarding@resend.dev` test address to start), create an API key at
   [resend.com/api-keys](https://resend.com/api-keys), and set `RESEND_API_KEY` +
   `RESEND_FROM_EMAIL`.
2. **WhatsApp — Twilio**: sign up at [twilio.com](https://twilio.com), join Twilio's WhatsApp
   sandbox (or apply for a production WhatsApp sender), and set `TWILIO_ACCOUNT_SID`,
   `TWILIO_AUTH_TOKEN`, and `TWILIO_WHATSAPP_FROM` to the number Twilio gives you, e.g.
   `whatsapp:+14155238886`.

   Reminders, invites, and demo confirmations go out by **both WhatsApp and SMS** — a recipient
   who misses one channel (no WhatsApp installed, a silent WhatsApp-side rejection) still gets the
   other. SMS doesn't need a pre-approved Content Template the way WhatsApp does, but each
   country's SMS leg needs its own locally-registered sender number first (see **US/Canada &
   India SMS** below) — leave a country's sender unset to keep sending WhatsApp-only to that
   country until it's registered.

   **Before going live**, submit each WhatsApp message type below as its own template for Meta's
   approval in the Twilio console (Messaging → Content Editor). Meta requires an approved template
   for any business-initiated message sent outside a 24-hour customer-service window — which
   reminders, invites, and demo confirmations always are — so free-form messages are rejected once
   you're off the sandbox, with Twilio error **21654 "ContentSid Required"**.

   Submit templates that look like this (Category: **Utility**, so none need marketing opt-in):

   - **Reminders** — `TWILIO_REMINDER_CONTENT_SID`:
     ```
     Hi {{1}}, this is a reminder that your Cooachly session with {{2}} starts {{3}} ({{4}}).
     Join here: {{5}}
     ```
   - **Account invites** — `TWILIO_INVITE_CONTENT_SID`:
     ```
     Hi {{1}}, you've been invited to create your {{2}} account. Create your login here: {{3}}
     ```
   - **Demo request confirmations** — `TWILIO_DEMO_CONTENT_SID`:
     ```
     Thanks for requesting a free {{2}} demo for {{3}}, {{1}}! We'll reach out shortly to
     schedule a time.
     ```
   - **Post-session feedback request** — `TWILIO_FEEDBACK_CONTENT_SID`:
     ```
     Hi {{1}}, thanks for your session with {{2}}! We'd love your feedback — share it here: {{3}}
     ```
   - **Document shared** — `TWILIO_DOCUMENT_CONTENT_SID`:
     ```
     Hi {{1}}, a document was shared for your session with {{2}}: {{3}}. View it here: {{4}}
     ```
   - **Session cancelled/rescheduled** — `TWILIO_CANCEL_RESCHEDULE_CONTENT_SID`, sent to the
     student, professor, and every admin in addition to (not instead of) the existing
     cancellation/reschedule emails:
     ```
     Hi {{1}}, Your class with {{2}} has been rescheduled or cancelled, pls check the link {{3}}
     for more details.
     ```

   Once Meta approves each one, copy its **Content SID** (starts with `HX...`) into the matching
   env var above. Until an env var is set, most of these send free-form text instead, which only
   works on the sandbox and will keep failing with 21654 on a real WhatsApp sender — the document
   and cancel/reschedule templates are the exception: with no env var set, those two are skipped
   entirely (logged as `SKIPPED`) rather than attempted free-form, since their wording doesn't
   read sensibly as plain text with the placeholders left blank.

   **US/Canada & India SMS**: each country needs its own locally-registered sender number before
   Twilio/local carriers will deliver SMS to it:

   - **US/Canada**: buy (or already have) a US/Canada Twilio number, complete **A2P 10DLC
     registration** for it (Console → Messaging → Regulatory Compliance, or the "Complete A2P
     registration" prompt shown next to the number under Numbers & Senders — this registers your
     business and the type of messages you send with the carriers; it's a one-time process, not a
     per-template approval like WhatsApp's), then set `TWILIO_SMS_FROM_US` to that number, e.g.
     `+14155550100` (no `whatsapp:` prefix).
   - **India**: buy (or already have) an Indian Twilio number and complete **DLT registration**
     with Indian telecom regulators (register your entity and message templates at one of the DLT
     portals the carriers use, e.g. Jio/Airtel/Vodafone's — Twilio's
     [India SMS guide](https://www.twilio.com/docs/sms/send-messages/india) walks through it), then
     set `TWILIO_SMS_FROM_INDIA` to that number, e.g. `+910000000000`.

   Once a country's sender is set, every recipient with that country's phone number automatically
   gets both the SMS and the WhatsApp send — the same free-text body each message type already
   builds, no content template needed for SMS. Until a country's env var is set, its recipients
   keep getting WhatsApp-only, same as before this was added.

   **Delivery status**: Twilio's API only confirms it *accepted* a message, not that WhatsApp/SMS
   actually delivered it — a "SENT" row in the reminder log can still silently fail to arrive.
   Every WhatsApp/SMS send now registers a per-message `statusCallback` to `/api/twilio/status`
   (nothing to configure in the Twilio console — it's passed automatically), which records the
   real outcome (queued/sent/delivered/read/undelivered/failed, plus Twilio's error code if any)
   back onto that row. Check Admin → Bookings' expanded "Reminder log" or Superadmin → Reminders
   for the delivery badge next to the usual status one.
3. **Scheduling the reminder job**: set `CRON_SECRET` to a random string, then use a free
   external scheduler like [cron-job.org](https://cron-job.org) to call
   `https://your-domain.com/api/cron/reminders?secret=<CRON_SECRET>` every 5 minutes.

   **This step is easy to miss** — without it, `/api/cron/reminders` is never called by anything,
   so no reminder (and no entry in Admin → Bookings' "Reminders" log) will ever appear, even with
   email/WhatsApp fully configured. Check Admin → Bookings after setting this up: you should start
   seeing "Reminders" entries appear within a few minutes of a session's 12h/1h/5m mark.

   (Vercel's own Cron Jobs feature can also call this endpoint via a `vercel.json` `crons` entry,
   but Vercel's **Hobby plan only allows once-a-day cron schedules** — a 5-minute schedule is
   silently rejected and will block every deployment. Stick with an external scheduler like
   cron-job.org unless you're on a Pro plan or above.)

Reminders only go out for **confirmed** bookings, and only once per threshold (tracked via
`reminder12hSentAt` / `reminder1hSentAt` / `reminder5mSentAt` on each booking), so re-running the
job frequently is safe. WhatsApp and SMS are both skipped for anyone without a phone number on file.

### Join nudge & 5-minute reminder calls (automated voice calls)

The app places automated phone calls for two different situations, both sharing the exact same
pipeline (OpenAI text-to-speech → Vercel Blob → Twilio Voice):

- **5-minute booking reminder** — the same `/api/cron/reminders` job that sends the email/push/
  WhatsApp "starts in 5 minutes" reminder (see above) also places a one-time call to the student
  and professor at that same ~5-minute mark, telling them to join now. Not sent to admins, and
  not sent for the 12h/1h reminders — a phone call is a lot more intrusive than the other
  channels, so it's reserved for the moment "please join now" actually matters.
- **Join nudge** — the same job also watches for a session that's ~2-3 minutes *past* its own
  start time with the student and/or professor still not showing as joined (per Daily's
  `participant.joined`/`participant.left` webhook events — see Admin → Bookings' "Live now"
  panel, which reads the same data). Whoever's missing gets a one-time call too; it's never
  re-sent for the same booking.

Both are phone calls rather than WhatsApp voice notes on purpose: WhatsApp's approved Message
Template system (required for any business-initiated message sent outside a 24h customer-service
window — see "WhatsApp templates" above) doesn't support an audio header at all (Meta's template
header formats are TEXT/IMAGE/VIDEO/DOCUMENT only), so a free-form WhatsApp voice note to someone
who hasn't messaged the business number in the last 24 hours is rejected outright with Twilio
error 63016 — which in practice is every real student/professor, every time. A call has no such
restriction.

This reuses infrastructure already documented above/below rather than adding a new service:

1. **Twilio Voice** — needs `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` (same as WhatsApp/SMS
   above). The call picks a "from" number matching the recipient's own country, because an Indian
   Twilio number can only legally call Indian destinations and vice versa — but which number that
   is differs per country:
   - **US/Canada** reuses `TWILIO_SMS_FROM_US` from the SMS section below — confirmed to work for
     Voice too, just make sure **Voice is enabled** on it (Twilio Console → Phone Numbers → your
     number → Voice Configuration).
   - **India** needs its *own* `TWILIO_VOICE_FROM_INDIA` — **not** `TWILIO_SMS_FROM_INDIA`.
     Confirmed live: that number is carrier-flagged **Do-Not-Originate** for Voice (Twilio error
     **21212**, "From number must be valid and not on do-not-originate list") since it was
     provisioned as a WhatsApp/messaging sender, not a genuine Voice-capable line — adding it as a
     Verified Caller ID doesn't help; DNO overrides that. Twilio also won't sell you an Indian
     number for Voice without completing their India KYC/regulatory bundle first (a separate,
     longer process from WhatsApp/SMS registration). Leave `TWILIO_VOICE_FROM_INDIA` unset until
     you have one — calls to Indian recipients are skipped (logged as `SKIPPED`, not an error)
     rather than attempted and failing every time with 21212.

   Missing either number just skips the call for that country.
2. **OpenAI** (see "Setting up video calls & AI summaries" below) — `OPENAI_API_KEY` generates the
   spoken audio (text-to-speech) from a short script.
3. **Vercel Blob** (see "Setting up file sharing" below) — `BLOB_READ_WRITE_TOKEN` hosts the
   generated audio clip at a public URL, since Twilio's call needs one to fetch the audio from
   mid-call.

Missing any of the three just means that leg is skipped (logged in Admin → Bookings' "Reminder
log" as `join_nudge`, same as every other channel) — nothing breaks, it just won't actually place
the call until all three are set. Superadmin → Reminders shows each piece's config status, plus
the real call outcome (`completed`/`no-answer`/`busy`/`failed`) once Twilio's status callback
reports it.

### Receiving mail at admin@cooachly.com

Admin → Mail's **Inbox** tab shows mail actually sent *to* `admin@cooachly.com`, not just what the
app sends out. This uses Resend's own inbound-email feature (the same provider as outbound above),
so no new vendor or API key is needed — just one more webhook, the same pattern as Daily's and
Twilio's.

1. In Resend's dashboard, open the `cooachly.com` domain and enable **Receiving**. Resend shows you
   an MX record to add — **add it on a subdomain** (e.g. `mail.cooachly.com`), not the root domain,
   *unless* you're certain nothing else on the root domain depends on its mail routing (if
   `admin@cooachly.com` doesn't receive real mail anywhere today, pointing the root domain's MX
   directly at Resend is fine and is what lets `admin@cooachly.com` itself — not some subdomain
   address — actually receive mail).
2. Still in Resend, go to **Webhooks → Add Webhook**, point it at
   `https://cooachly.com/api/mail/inbound`, and subscribe it to the **`email.received`** event
   only. Copy the signing secret it shows you (shown once) into `RESEND_INBOUND_WEBHOOK_SECRET`.
3. That's it — no code changes needed. The Inbox tab shows "not configured yet" until both
   `RESEND_API_KEY` (already set for outbound) and `RESEND_INBOUND_WEBHOOK_SECRET` are present.

The webhook payload itself only carries metadata (from/to/subject/id) — `/api/mail/inbound` fetches
the actual body via Resend's API once per message, the same "payload just carries an id, fetch the
real thing yourself" shape as Daily's transcript webhook. A message's HTML body is rendered inside
a sandboxed `<iframe>` (empty `sandbox` attribute) rather than directly in the page — inbound mail
is attacker-controlled content (anyone can email that address), so rendering it straight into an
authenticated admin page would let a sender run script in the admin's own session just by sending
a message.

## Setting up the mobile app & push notifications

The app ships a web app manifest per site (`/manifest.webmanifest` and `/arts/manifest.webmanifest`)
and a service worker (`public/sw.js`), so on any HTTPS deployment it can be installed straight from
the browser — no App Store or Play Store submission needed:

- **Android (Chrome):** browser menu → **Install app**, or the **Install app** button under
  Settings → Mobile app & notifications.
- **iPhone/iPad (Safari):** Share → **Add to Home Screen**. Push notifications on iOS need iOS 16.4+
  and only work from the installed app, not a Safari tab.

Push notifications (session reminders at 12 hours / 1 hour / 5 minutes, and new messages) need a VAPID
key pair. Generate it once and add both values to your environment:

```bash
npx web-push generate-vapid-keys
```

| Variable | Description |
| --- | --- |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Public VAPID key (sent to browsers) |
| `VAPID_PRIVATE_KEY` | Private VAPID key (server only) |
| `VAPID_SUBJECT` | `mailto:` address push services can contact you at |

Keep the same keys forever — rotating them silently breaks every existing device subscription.
Without them, push is skipped and reminders still go out by email/WhatsApp. Each user then turns on
notifications per device under **Settings → Mobile app & notifications**; the admin **Send test
notification** button also sends a test push. The service worker never caches pages or data (so
nobody sees stale bookings); it only shows an offline page when there's no connection.

## Setting up video calls & AI summaries (Daily.co + OpenAI)

1. Sign up at [daily.co](https://daily.co) and create an API key at
   [dashboard.daily.co/developers](https://dashboard.daily.co/developers). Set `DAILY_API_KEY`.
   Once set, every confirmed booking automatically gets a video room — no code changes needed.
   Without it, professors fall back to pasting a manual meeting link.
2. **Attendance (join/leave) tracking** — free, unlike transcription below, and independent of
   whether you turn transcription on. In the Daily.co dashboard, add a webhook pointing at
   `https://your-domain.com/api/daily/webhook`, subscribed to `participant.joined` and
   `participant.left`. Every "Join video call" link in the app already routes through
   `/api/daily/join/[bookingId]`, which tags the join with the signed-in user's own account before
   sending them to the room, so each join/leave is correctly attributed to that student or
   professor — not just an anonymous Daily participant. The full join/leave history (count and
   every timestamp, per person) shows on that booking's row under Admin → Class logs.
3. **Live transcription + AI summaries are opt-in**, since Daily bills transcription per
   participant-minute. By default (`DAILY_ENABLE_TRANSCRIPTION` unset or `false`), video calls
   work but aren't transcribed, and no summary is generated. To turn transcription + summaries on:
   - In the Daily.co dashboard, go to **Settings → Transcription** and add a Deepgram API key
     (sign up free at [deepgram.com](https://deepgram.com) — this is a separate prerequisite from
     `DAILY_API_KEY` and is required before transcription will work at all).
   - Set `DAILY_ENABLE_TRANSCRIPTION="true"`.
   - In the Daily.co dashboard, add (or extend the one from step 2 with) a webhook pointing at
     `https://your-domain.com/api/daily/webhook`, subscribed to both the `meeting.started` event
     (starts transcription when a call begins) and the `transcript.ready-to-download` event
     (fetches the finished transcript). (Optional: enable webhook signing and set
     `DAILY_WEBHOOK_SECRET` to verify requests.)
   - Sign up at [platform.openai.com](https://platform.openai.com), create an API key, and set
     `OPENAI_API_KEY`. This powers the GPT-generated summary that gets emailed to both parties
     after each session, and the monthly student recaps admins can generate from Class Logs.

No audio or video is ever stored with this approach — only the text transcript, which is both
cheaper and more private than cloud recording.

**If attendance tracking, transcription, and AI summaries all stop at once** (not just one of
them), the webhook has almost certainly tripped Daily's circuit breaker: by default, 3 non-2xx
responses from your endpoint — across *any* event type — and Daily stops sending *all* future
webhooks to it, silently, with no notice anywhere in your own app. This has happened more than
once in production, each time needing the same manual reset below — **set `DAILY_WEBHOOK_UUID`
(see `.env.example`) and `/api/cron/reminders` checks for this and resets it automatically on
every 5-minute run**, instead of waiting for someone to notice a missing summary or a session stuck
showing nobody joined. The steps below are for troubleshooting it manually (auto-reset not set up
yet, or it's still broken after a reset — see step 2's root causes first, since auto-reset can't
fix those).

Check Admin → Overview's "Daily webhook health" card first — it reads the same `DailyWebhookEvent`
log every delivery writes to (auto-reset included, logged as `auto_reset`), and flags both outright
failures and a last delivery that's gone stale (succeeded, but a long time ago — which a
tripped-then-reset breaker with no session since can look like, so don't read "stale" alone as
still broken). Then, on Daily's own side:

1. `GET https://api.daily.co/v1/webhooks` (with your `DAILY_API_KEY` as the bearer token) lists
   your webhook(s) — look at `state`/`failedCount` and whether `lastMomentPushed` is recent.
2. Fix whatever caused the failures first, or the reset below just trips again:
   - Check Vercel's function logs for `/api/daily/webhook` around when it stopped.
   - Confirm `DAILY_WEBHOOK_SECRET` in production still matches what Daily has on file for that
     webhook, if you set one — a mismatch after recreating/updating the webhook rejects every
     single delivery with 401 and trips the breaker almost immediately.
   - **Check for a www/apex redirect on the registered webhook URL.** If `url` (from step 1) is,
     say, `https://www.cooachly.com/api/daily/webhook` but you've set up the one-click redirect
     from the "Deploying" section below with `www` redirecting to the apex domain (or vice versa),
     *every* delivery gets a 3xx instead of 200 — webhook senders don't follow redirects — which
     trips the breaker again almost immediately after every reset. Point the webhook's `url` at
     whichever domain doesn't redirect.
3. Reset it: `POST https://api.daily.co/v1/webhooks/<uuid>` with the **same `url`, `eventTypes`,
   and `hmac`** your `GET` in step 1 showed, as a JSON body — this is an update call, not a bare
   retry trigger, and Daily rejects it with `"url" is required` if you POST without a body. Use
   this same call to fix the `url` if step 2 found a redirect problem. A 200 back with
   `"state":"ACTIVE"` and `"failedCount":0` confirms it's reset; there's no dashboard button for
   this, it's API-only.

## Setting up file sharing (Vercel Blob)

Professors/admins can share a test file on a booking, students can upload their answer back, and
the join-nudge/reminder voice calls' audio clips (see above) are hosted here too. This needs blob storage:

1. In your Vercel project, go to **Storage → Create Database → Blob** (free tier available), or
   **Connect Database** if a Blob store already exists on your account.
2. Vercel automatically injects what your production environment needs once connected — no manual
   copying needed there. Which variable(s) show up under **Settings → Environment Variables**
   depends on which flow you used:
   - **Newer "Connect Database" flow**: injects `BLOB_STORE_ID` (and `BLOB_WEBHOOK_PUBLIC_KEY`) —
     no `BLOB_READ_WRITE_TOKEN` at all. Auth happens via Vercel's own OIDC token, which the platform
     injects automatically as long as **Enable access to System Environment Variables** (shown
     right on that same Environment Variables page) is checked — it is by default.
   - **Older flow**: injects `BLOB_READ_WRITE_TOKEN` directly.

   The app's own `isBlobConfigured` check (and every upload path, including the join-nudge voice
   call's audio clip) treats either one as configured — you don't need to hunt for a
   `BLOB_READ_WRITE_TOKEN` that a newer-style connection never created.
3. For **local development**, the OIDC flow doesn't apply (that's a Vercel-runtime-only
   mechanism), so pull a real read-write token from the Blob store's own dashboard page and put it
   in your `.env` as `BLOB_READ_WRITE_TOKEN`.

Without this configured, upload attempts show a message asking an admin to set it up, rather than
failing silently.

## Deploying — hosting `cooachly.com`

You already own the domain; the pieces you need are (1) somewhere to run the Next.js app, and
(2) a Postgres database, then (3) pointing the domain at the app. The easiest and cheapest path:

### 1. Push this repo to GitHub

If it isn't already, push this project to a GitHub repository — Vercel deploys straight from Git.

### 2. Create a Postgres database

Any of these work well and have a free tier:

- [Neon](https://neon.tech) (recommended — serverless Postgres, generous free tier)
- [Supabase](https://supabase.com)
- [Vercel Postgres](https://vercel.com/docs/storage/vercel-postgres) (powered by Neon, integrates directly)
- [Railway](https://railway.app)

Create a database and copy its connection string — you'll use it as `DATABASE_URL`.

### 3. Deploy to Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import this GitHub repository.
2. Vercel auto-detects Next.js — no build settings to change.
3. Add the environment variables from your `.env` (`DATABASE_URL`, `SESSION_SECRET`,
   `NEXT_PUBLIC_APP_URL`, `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`,
   `STRIPE_WEBHOOK_SECRET`) under **Project Settings → Environment Variables**.
   - Set `NEXT_PUBLIC_APP_URL` to `https://cooachly.com` (or the Vercel URL until your domain is
     connected).
4. Deploy. Vercel will run `npm run build`, which runs `prisma generate` automatically
   (see the `postinstall`/`build` scripts in `package.json`).

   > **No deployment showing up?** Vercel only builds on *new* pushes made after the Git
   > connection is created — it won't retroactively build a commit that already existed on
   > `main` before you connected the repo. If Deployments is empty, push any new commit to
   > `main` (or reconnect the repo under Project Settings → Git) to trigger the first build.
5. After the first deploy, run the database migration against your production database once
   (from your machine, with `DATABASE_URL` set to the production connection string):

   ```bash
   npm run db:migrate
   ```

   (Or use `prisma migrate deploy` in a CI step for subsequent deploys.)

### 4. Point cooachly.com at Vercel

1. In your Vercel project, go to **Settings → Domains** and add `cooachly.com` (and `www.cooachly.com`
   if you want both).
2. Vercel will show you DNS records to add. Go to wherever you bought the domain (registrar's DNS
   settings) and add them — typically:
   - **Apex domain (`cooachly.com`)**: an `A` record pointing to `76.76.21.21`
     (Vercel will show the exact current value — use what it gives you).
   - **`www.cooachly.com`**: a `CNAME` record pointing to `cname.vercel-dns.com`.
3. DNS changes can take a few minutes to a few hours to propagate. Vercel automatically issues a
   free SSL certificate once it verifies the domain.
4. Decide whether `cooachly.com` or `www.cooachly.com` is canonical, and set up a redirect for the
   other in Vercel's domain settings (it offers a one-click "redirect to" option).

### 5. Configure the Stripe webhook for production

In the [Stripe dashboard](https://dashboard.stripe.com/webhooks), add an endpoint at
`https://cooachly.com/api/stripe/webhook` and copy its signing secret into Vercel's
`STRIPE_WEBHOOK_SECRET` environment variable. Switch your Stripe API keys from test to live mode
when you're ready to accept real payments.

That's it — `cooachly.com` will serve the app, backed by your Postgres database, with Stripe
handling payments.

## Project structure

```
prisma/schema.prisma        Database schema (User, ProfessorProfile, Availability, Booking, Message, Subscription, Attachment, MonthlySummary)
prisma/seed.ts              Seed script for sample admin/professor/student accounts
src/proxy.ts                Route protection (Next.js 16's replacement for middleware.ts)
src/lib/                    Session/auth, Prisma client, scheduling, Stripe, Daily.co, AI summary, blob storage, DAL helpers
src/lib/notifications/      Email (Resend) + WhatsApp/SMS (Twilio) senders
src/actions/                Server Actions (auth, bookings, availability, messages, billing, admin, profile, attachments, monthly-summary)
src/app/(admin|professor|student)/   Role-specific dashboards
src/app/admin/class-logs    Admin view of every past session's transcript/AI summary + monthly recaps
src/app/about               Public "About Cooachly" page
src/app/api/stripe/webhook  Stripe webhook handler
src/app/api/daily/webhook   Daily.co webhook → attendance events, transcription, summarize + email
src/app/api/daily/join      Tags a join with the signed-in user before sending them to the room
src/app/api/cron/reminders  Scheduled job: sends 12h/1h/5m reminders for upcoming sessions
```
