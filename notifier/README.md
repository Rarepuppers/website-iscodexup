# Recovery notifier (Cloudflare Worker)

The piece that actually emails your list when the service comes back up. The static
site can't do this — it only runs in an open browser tab and can't hold a secret API
key. This Worker runs on Cloudflare every minute, watches the official status feed,
and sends one Brevo campaign on each genuine **down → up** recovery.

## How it works

1. Cron fires every minute → `scheduled()` → `tick()`.
2. Fetches the same `summary.json` the site reads.
3. Keeps state in Workers KV (`inOutage`, `outageStart`, `upStreak`, `lastNotifiedAt`).
4. Sends a recovery campaign **only when** all of these hold:
   - we had recorded a real outage (indicator in `OUTAGE_INDICATORS`),
   - status is now **fully operational** (`indicator === "none"`),
   - confirmed for `UP_CONFIRM_TICKS` consecutive minutes (anti-flap),
   - the outage lasted at least `MIN_OUTAGE_MINUTES` (ignore tiny blips),
   - the incident passes duplicate and cooldown checks (see Recovery checks).
5. Sending = create a Brevo campaign to your list, then `sendNow`.

## What subscribers see

The email shows the interval from the first detected outage to the first
all-clear in the confirmed recovery. Partial service and gaps in observations
can occur during that window. For incidents crossing midnight UTC, the email
shows both dates. A second clear check confirms recovery without extending
the displayed interval.

The live status button uses `SITE_URL`. Keep the recovery header available
at `/assets/recovery-header.png` and preserve Brevo's unsubscribe link.
Signup confirmations are managed separately in Brevo (template 11 for Codex).

## One-time setup

Prereqs: a Cloudflare account, `npm i -g wrangler`, and `wrangler login`.

```bash
cd notifier

# 1. Create the KV namespace and paste the printed id into wrangler.toml (id = "...").
wrangler kv namespace create STATE

# 2. Set secrets (never commit these).
wrangler secret put BREVO_API_KEY     # from Brevo → SMTP & API → API Keys
wrangler secret put ADMIN_KEY         # any random string; guards the debug routes

# 3. Edit wrangler.toml [vars]:
#    BREVO_LIST_ID  → numeric id of your double-opt-in notify list (Brevo → Contacts → Lists)
#    SENDER_EMAIL   → a Brevo-VERIFIED sender (Brevo → Senders). Unverified = sends fail.
#    SENDER_NAME / PRODUCT / SITE_URL → branding

# 4. Deploy.
wrangler deploy
```

## Recovery checks

Run `node --test notifier/recovery.test.mjs` from the site root. All delivery calls are mocked.
The public /state returns health only. /test-tick reads the feed without advancing live state.
Both debug routes require Authorization Bearer ADMIN_KEY. POST /test-send is restricted
to QA list 16. Never add subscribers to QA. Check the list before any authorized test.

A failed or interrupted dispatch is held for review. Inspect Worker errors and match the
campaign by recovery time in Brevo before taking action. Submitted means Brevo accepted
the send request. Only the campaign report confirms deliveries. Distinct scoped incident
IDs can bypass cooldown. Unidentified recoveries keep the three-hour cooldown.

## Forking to another site (iscodexup, etc.)

Copy this `notifier/` folder and change, in `wrangler.toml`: `name`, `STATUS_URL`,
`BREVO_LIST_ID`, `SENDER_EMAIL`, `PRODUCT`, `SITE_URL`. Re-create KV + secrets for the
new Worker. Logic is identical — same edge detection, same flap guards.

## Tuning the noise/speed trade-off

- Want to also notify on degraded recovery? Add `minor` to `OUTAGE_INDICATORS`.
- Getting paged for blips? Raise `MIN_OUTAGE_MINUTES`.
- Recovery edge flapping? Raise `UP_CONFIRM_TICKS` (each tick ≈ 1 min later, but surer).
