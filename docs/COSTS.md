# Cost estimates

This file records what Cadence costs to run, per month and per user. It is a
planning ledger, not an invoice record. Every price lists its source and the
date someone checked it. Every usage figure is an assumption until a measured
value replaces it.

## Goal

The owner's aspirational price is US$5 per user per month for all functionality.
This is a goal, not a directive. Use this file to see whether a feature keeps a
typical user under that price, and which users exceed it.

## How to add or update a cost

1. Add a row to the fixed or variable table below. Name the provider, the
   billable unit, the list price, the source URL and the check date.
2. State the usage assumption for light, typical and heavy users. Mark it
   `assumed` or `measured`.
3. Recalculate the per-user totals.
4. Add a line to the change log at the bottom.

Add a row in the same change as any feature that adds a paid provider call.
Replace an assumption with a measured figure when billing or provider usage
data becomes available.

## User profiles

| Profile | Description |
| --- | --- |
| Light | Uses the Timeline most days. Travels to a located place about twice a week. |
| Typical | Daily use. About 20 travel days a month, two located places per travel day. |
| Heavy | Several devices. About 26 travel days a month, four located places per day. |

## Fixed monthly costs

These costs do not grow with each user.

| Item | List price | Monthly | Source | Checked | Notes |
| --- | --- | --- | --- | --- | --- |
| Vercel Pro | US$20 per developer seat; includes US$20 usage credit | US$20 | [Vercel pricing](https://vercel.com/pricing) | 2026-11-28 | One seat assumed. Usage beyond the credit is variable. Measured 30-day build and storage usage, and the target after build filtering, are in "Vercel build and storage usage". |
| Supabase Pro | From US$25; includes US$10 compute credit, 100,000 MAU, 8 GB disk, 250 GB egress | US$25 | [Supabase pricing](https://supabase.com/pricing) | 2026-10-16 | Micro compute covered by the credit. |
| Apple Developer Program | US$99 per year | US$8.25 | Apple, not rechecked | — | Required for signed macOS builds. |
| Domain `cadence-me.com` | About US$10–11 per year | About US$0.90 | Cloudflare Registrar, not verified | — | Replace with the renewal invoice amount. |
| Sequenzy | Free plan (owner, November 13, 2026): 2,500 emails per month pooled across the account's companies, unlimited contacts and sending domains; free-plan email carries a "Sent with Sequenzy" footer. A rolling safety cap of 300,000 accepted emails per 24 hours per company; the monthly allowance is an accounting and upgrade threshold, not a documented hard stop | US$0 | [Sequenzy pricing](https://www.sequenzy.com/pricing); [workspaces and billing](https://docs.sequenzy.com/concepts/workspaces-and-billing) | 2026-11-13 | Reminder and sign-in email share the 2,500. What happens above it is not documented; upgrade before volume nears it. Paid plans start at 15,000 emails per month (price not recorded). |
| Open-Meteo API Standard (weather, Ticket 218) | US$29 per month for 1 million calls | US$0 while testing on the free API; US$29 before commercial use | [Open-Meteo pricing](https://open-meteo.com/en/pricing) | 2026-10-17 | Selected 2026-10-18. On 2026-10-22 the owner chose the free API for development and testing; API Standard is required before commercial use (`docs/LEGAL.md` L-008). Not subscribed. |
| **Total known** | | **About US$54 today; about US$83 with the paid weather plan** | | | |

Fixed cost per user: about US$5.42 at 10 users, US$0.54 at 100 users and
US$0.05 at 1,000 users. With the paid weather plan: about US$8.30, US$0.83 and US$0.08.

## Vercel build and storage usage

Measured with `vercel billing usage --since 30d --group-by project` for
2026-10-29 → 2026-11-28 (`measured`). "Billed" is the pre-December 8 charge. The
post-December 8 figure reprices the same Build CPU Minutes at US$0.0035 per CPU-minute.

| Project | Deploys | Build CPU Minutes | Per deploy | Billed, pre-Dec 8 | Per month, post-Dec 8 | Storage per month |
| --- | --- | --- | --- | --- | --- | --- |
| `cadence` | 1,188 (261 production, 927 preview) | 10,760 | 9.06 CPU-min, 2.26 billed min | US$21.79 | US$37.66 | US$0.96 (Deployment and Function Storage) |
| `cadence-marketing` | 1,155 (228 production, 927 preview) | 4,620 | 4.00 CPU-min, 1.00 billed min | US$9.38 | US$16.17 | US$0.85 (Deployment Storage) |
| **Cadence subtotal** | **2,343 (489 production, 1,854 preview)** | **15,380** | | **US$31.17** | **US$53.83** | **US$1.81** |
| **Team total** | | **16,286** | | **US$32.29** | **US$57.00** | US$4.52 non-build (US$3.20 storage, US$1.32 runtime) |

Cadence's two projects use 94.4% of the team's Build CPU Minutes. Previews were 79.1%
of Cadence deploys (78.0% of `cadence` and 80.3% of `cadence-marketing`).

Changes made (`docs/VERCEL_WORKFLOW.md`, "Build Filtering, Previews, and Machine
Sizing"): path-filtered Ignored Build Steps, opt-in previews, `cadence-marketing` on the
Basic machine, and a US$30 alert-only Spend Management budget. Deployment retention stays
at Vercel's 30-day default unless tightened to 7 days in the Vercel Dashboard UI
(`Settings → Deployment Retention`); skipped builds store no artifacts.

Measured 14-day post-optimization result (`vercel billing usage --since 14d --group-by project`,
2026-11-28 → 2026-12-12, `measured`; replaces the earlier US$5.36/month assumed target).
Daily billing confirmed Vercel's US$0.0035/CPU-minute pricing took effect across all
Standard slots on 2026-12-09. The "30d annualized" column projects 14-day CPU-minutes to
30 days at the full post-December 8 US$0.0035/CPU-minute rate:

| Project | 14d Git events | 14d Build CPU Minutes | Per Ready deploy | 14d billed (mixed rate) | 30d annualized (post-Dec 8) | 14d storage |
| --- | --- | --- | --- | --- | --- | --- |
| `cadence` | 279 (18 ready, 238 canceled [85.3%], 23 prod error) | 260 | 8.00 CPU-min, 2.00 billed min | US$0.72 | US$1.95 (557 CPU-min) | US$0.78 (Deployment and Function Storage) |
| `cadence-marketing` | 279 (20 ready, 259 canceled [92.8%]) | 40 | 2.00 CPU-min, 1.00 billed min (`basic`) | US$0.10 | US$0.30 (86 CPU-min) | US$0.67 (Deployment Storage) |
| **Cadence subtotal** | **558 (38 ready, 497 canceled [89.1%], 23 error)** | **300** | | **US$0.82** | **US$2.25 (643 CPU-min)** | **US$1.45** |
| **Team total** | | **840** | | **US$1.41** | **US$6.30 (1,800 CPU-min)** | US$3.04 non-build (US$2.56 storage, US$0.48 runtime) |

Cadence build spend dropped **95.8%** from the pre-optimization baseline (US$53.83 →
US$2.25/month annualized, 58% below the US$5.36/month target), and its share of team Build
CPU Minutes fell from 94.4% to 35.7%. The 14-day `cadence` total includes 23 failed
production builds (Dec 10–11) caused by `tests/helpers/sync-chaos/ops.ts` importing an
excluded `apps/desktop/*` file under `.vercelignore` (fixed 2026-12-12 by excluding
`/tests/*` except `!/tests/fixtures/`); steady-state Cadence build spend without those
failures is under US$2/month. Current billing cycle readback (2026-12-05 → 2027-01-05,
7.3 days elapsed): US$2.62 used of the US$20.00 Pro credit (US$17.38 remaining). Projected
30-day team usage is about US$12.81 (US$6.30 builds + US$6.51 storage/runtime, with
pre-optimization 30-day artifact storage aging out by 2026-12-28), keeping the monthly
invoice at US$20.00 flat with US$0 overage.

## Variable costs per user per month

### Summary

Figures use the efficient travel design described below. Tickets 213–214
implement most of it in source; it is not deployed yet.

| Cost | Light | Typical | Heavy | Status |
| --- | --- | --- | --- | --- |
| Travel, walking/cycling/transit | US$0.23 | US$1.30 | US$3.45 | Disabled in production since 2026-09-25. Chat `plan_travel_horizon` reuses the same `refreshTravelRoutes` service, spend cap, and provenance-safe Routes reuse cache |
| Travel, driving | US$0.37 | US$2.14 | US$5.73 | Disabled in production since 2026-09-25. Chat `plan_travel_horizon` shares the same travel spend cap and reuse cache |
| Daily Brief model | US$0.03 | US$0.07 | US$0.14 | Live; measured on two production briefs, November 11, 2026 |
| Note shortcuts AI pattern model (`openai/gpt-5.6-luna`) | <US$0.01 | ~US$0.01 | ~US$0.03 | Assumed; gated on `AI features → Notes`, capped at 40 notes / 500 output tokens with a 12-hour per-pool cooldown |
| Duration estimate model, incremental | US$0.015 | US$0.030 | US$0.060 | Opt-in recipe 1.1/1.2 candidates only; excluded from the production-default totals |
| Weather (Open-Meteo) | US$0 | US$0 | US$0 | Ticket 218 in source; free API for testing only. The paid fixed plan covers up to 1 million calls a month |
| Email reminders | Unknown | Unknown | Unknown | Live, optional per Behavior |
| Vercel and Supabase usage beyond included credit | Not measured | Not measured | Not measured | Live |
| Connector completion job (Ticket 321) | Not measured | Not measured | Not measured | On in Production since November 13, 2026, 04:30 UTC; measured after one full day against a US$5/month ceiling |
| Browser push, Google sign-in | US$0 | US$0 | US$0 | No per-call charge |
| Google Calendar API (REST, `cadence-calendar-498717`) | US$0 | US$0 | US$0 | Live on Standard Tier (no billing account; 0% project / 1% user quota; 10,156 calls in 30d). Scaled Tier includes 1,000,000 free HTTP 2xx calls/day per billing account, then US$0.25/1K (`Plus` bucket) from April 1, 2027 |
| Google Calendar MCP (AI features, `cadence-calendar-agent-prod`) | US$0 today (US$0.04 on Scaled) | US$0 today (US$0.075 on Scaled) | US$0 today (US$0.225 on Scaled) | Pre-Feb 1, 2027 migration (`calendarmcp.googleapis.com` enabled Nov 25, 2026). Stays on Standard Tier ($0, 5,000 req/day/project, 40 req/user/day cap, 3,500 req/day alert, snapshot + `list_calendars` cache, graceful degradation). Scaled Tier (deferred) removes free MCP allowance and bills US$0.25/1K from request #1 starting April 1, 2027 |
| Google Cloud Model Armor (`habit-tracker-498717`) | US$0 | US$0 | US$0 | Provisioned live Nov 25, 2026 (`cadence-calendar-mcp-screen`, `INSPECT_AND_BLOCK`, Cloud Logging OFF) on `habit-tracker-498717` via keyless Vercel OIDC so `cadence-calendar-agent-prod` stays unbilled on Standard Tier: 2,000,000 tokens/month free, then US$0.10/1M tokens |
| Sign-in email (Ticket 332, D31) | One email per email sign-in request, plus one per "Send a new email". Estimate: about 1 per person per new device or expired session. Supabase allows one per address per 60 s. Project limit: 30 an hour since November 13, 2026, 21:24Z, with Turnstile on every request (3 an hour before CAPTCHA; 2 with the built-in sender). 30 an hour is a ceiling, not expected use: sustained, it would spend the free 2,500 in about 3.5 days | The free plan's 2,500 emails a month cover reminders and sign-in together; volume not measured | US$0 on the free plan | Production acceptance passed November 13, 2026 (`docs/qa/2026-11-13-ticket-332-production-acceptance.md`), 8 Supabase emails; go-live run 7 more and one test reminder. Live since November 13, 2026, 21:35Z (`CADENCE_SIGN_IN_EMAIL` on; SMTP through Sequenzy as `login@cadence-me.com`). Cloudflare Turnstile is free (not rechecked); since November 14, 2026 Cadence's server also calls Turnstile's free siteverify once per email request (Ticket 338), and the Ticket 338 go-live run sent 9 more sign-in emails. Measure the volume in the first week after launch; if it nears the monthly cap, lower the limit or upgrade |
| Apple sign-in (Ticket 333, D31) | US$0 | US$0 | US$0 | Planned, not shipped. Uses the Apple Developer Program membership in fixed costs. No per-call charge assumed; not checked |
| Place & Home autocomplete (Geoapify, OSM) | US$0 | US$0 | US$0 | Implemented in source (`GEOAPIFY_API_KEY`). Free tier: 3,000 credits/day (~90,000/mo, commercial OK). With 350 ms debounce, 3-char minimum, local saved-place matching first, and 5-min caching: ~15 / ~60 / ~120 calls/user/mo (assumed), covering ~1,500 typical users at US$0 before a paid plan (~US$49/mo) |

### Per-user total at 100 users

| | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Fixed share | US$0.54 | US$0.54 | US$0.54 |
| Travel (transit / driving) | US$0.23 / US$0.37 | US$1.30 / US$2.14 | US$3.45 / US$5.73 |
| Daily Brief | US$0.03 | US$0.07 | US$0.14 |
| **Total before payment fees** | **US$0.80–0.94** | **US$1.91–2.75** | **US$4.13–6.41** |

The paid weather plan adds US$0.29 per user at 100 users: totals become US$1.09–1.23
(light), US$2.20–3.04 (typical) and US$4.42–6.70 (heavy). The free testing API adds
nothing.

If the description-estimate candidate is promoted, the assumed extra model call
below adds US$0.015 / US$0.030 / US$0.060 respectively. Before planned weather and
payment fees, the corresponding scenario totals are about US$0.82–0.96,
US$1.94–2.78 and US$4.19–6.47. The production default remains recipe 1.0.

Typical users fit under US$5. Heavy drivers do not, unless a per-user travel
limit applies (see proposals). Payment processing would take more on top of
these totals (see payment fees).

### Google's free monthly allowance

Google applies a free allowance per billing account and SKU, shared by all
users: 10,000 Compute Routes Essentials calls, 5,000 Compute Routes Pro calls
and 10,000 geocodes. At list price that covers up to about US$150 of usage a
month. The per-user figures above ignore it, so early costs will be lower.

## Travel estimates

### Prices

Source: [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
and [Routes usage and billing](https://developers.google.com/maps/documentation/routes/usage-and-billing),
checked 2026-10-16. Prices are per call, up to 100,000 calls a month.

| SKU | Price | When Cadence uses it |
| --- | --- | --- |
| Compute Routes Essentials | US$0.005 | Walking, cycling, transit (assumed; transit tier not confirmed) |
| Compute Routes Pro | US$0.010 | Driving, because the code sends `TRAFFIC_AWARE_OPTIMAL` |
| Geocoding | US$0.005 | Looking up a place from typed text; a Home address from the current location (Ticket 308) |
| Compute Route Matrix | Same price per element | Not used; it saves round trips, not money |

### Caching terms constrain the design

Checked 2026-10-16 in the
[Maps Platform Terms](https://cloud.google.com/maps-platform/terms), section 3.2.3(b), and the
[Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms),
section 19.3:

- The general terms prohibit caching Google Maps content except where the
  Service Specific Terms expressly permit it.
- For the Routes API, those terms permit caching only latitude and longitude
  values, for up to 30 consecutive days.
- The [Routes policies](https://developers.google.com/maps/documentation/routes/policies)
  state that place IDs are exempt and may be stored indefinitely.

So Cadence may store place IDs and may keep coordinates for 30 days. It may not
keep route durations for hours and reuse them. A leg shown later in the day
needs a new route call. The current five-minute display window is a
conservative reading. Whether brief in-memory reuse during one viewing counts
as caching is a legal interpretation this file does not settle.

The general terms also prohibit using Google Maps content to train, test,
validate or fine-tune machine-learning models (section 3.2.3(c)(vii)). Review this
before sending travel facts to the Daily Brief model. On 2026-10-18 the owner
accepted the model-input risk under a conclusions-only regime (`docs/LEGAL.md` L-001).

### Efficient design assumptions

- Look up each place once and store its place ID. Typed Calendar locations are
  looked up once per new location.
- Route only legs that need travel. Skip Behaviors that can happen anywhere,
  remote events and consecutive stops at the same place.
- On a Timeline open with no current estimate, route only legs departing in
  the next three hours.
- Never route because of a status change, a Note edit or window focus.
- Route the whole day once when the Daily Brief is generated.
- Driving: use traffic-aware Pro routing only within about an hour of
  departure. Use Essentials for later legs. Make one call per leg; the current
  code makes two.

These describe today's model. Owner decision D1 replaces the three-hour and focus rules
when Tickets 267 and 268 ship; see "Travel advisory revamp usage model" below. Ticket 267
puts the refresh plan in source; clients follow it once Ticket 268 ships. Released clients
keep the three-hour `timeline` scope until they update.

| Assumption | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Travel days per month | 8 | 20 | 26 |
| Timeline opens needing an estimate per travel day | 3 | 6 | 10 |
| Legs in the three-hour window per open | 1 | 1.5 | 2 |
| Legs routed for the Daily Brief per travel day | 2 | 3 | 5 |
| **Route legs per month** | **40** | **240** | **650** |
| New places looked up per month | 5 | 20 | 40 |

Cost per leg: US$0.005 for walking, cycling and transit. About US$0.0085 for
driving, assuming half the legs fall within an hour of departure and 10% of calls are retried.

### Home from the current location (Ticket 308), assumed

**Use my current location** beside Home makes one Google reverse-geocoding request. Google
bills it under the same Geocoding SKU as an address lookup ("All Geocoding API requests",
[Geocoding usage and billing](https://developers.google.com/maps/documentation/geocoding/usage-and-billing),
checked 2026-11-10), so US$0.005 at list price. The request reserves US$0.005 through
`reserve_travel_provider_spend`, inside the same US$5 monthly ceiling, after the account's
rate limit of five lookups per hour (`launch_rate_limits`, action `travel_home_lookup`).
A refused lookup reserves nothing. Saving the filled address then makes the usual one-time
place lookup for Home, already counted above.

| Assumption | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Lookups when setting or moving Home | 1 | 1 | 2 |
| **Cost, one-time** | **US$0.005** | **US$0.005** | **US$0.01** |

The rate limit bounds abuse at 5 lookups an hour, about US$0.60 a day, and the monthly
ceiling still applies. Totals are unchanged: the cost is one-time and below rounding.

### Travel advisory revamp usage model, assumed

Tickets 267, 268 and 277 (owner decisions D1 and D3, `docs/DECISIONS.md`, 2026-11-04). All
figures are assumed, using the prices and profiles above. Ticket 284 replaces them with
measured figures. This is a plan, not a shipped cost, so the summary tables above stay on
today's model until the tickets ship.

| Per month | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Today's model, route legs | 40 | 240 | 650 |
| Today's model, cost with lookups | US$0.23–0.37 | US$1.30–2.14 | US$3.45–5.73 |
| First open of the day, whole-day pass, legs | 16 | 60 | 130 |
| Open with a last estimate, legs | 0 | 0 | 0 |
| Source change, movement over 500 m or Refresh travel, legs | 4 | 20 | 52 |
| 3-hour and 30-minute trip refreshes, legs | 16–32 | 60–120 | 130–260 |
| Trip with no estimate, fallback, legs | 0 | 0 | 0 |
| Reminder job, legs | 24 | 120 | 312 |
| Tomorrow's first trip (Ticket 282), legs | 8 | 20 | 26 |
| **Proposed, route legs** | **68–84** | **280–340** | **650–780** |
| **Proposed, cost with lookups** | **US$0.37–0.74** | **US$1.50–2.99** | **US$3.45–6.83** |

Ticket 267 replaced the earlier draft rows with the refresh plan's counts, November 5,
2026. All rows stay assumed. Showing last estimates removes re-routing on opens, which
is 180 of the 240 typical legs today. The trip refreshes and reminders spend most of it
again. Decision D15's third reminder route (November 6, 2026) adds 8, 40 and 104 legs, one
per trip. Ticket 282 (November 6, 2026) adds tomorrow's first trip: one leg the evening before
each travel day, at US$0.005 to US$0.0085 a leg, so US$0.04–0.07, US$0.10–0.17 and
US$0.13–0.22 a month. The heavy upper bound, US$6.83, now passes both today's figure and the
US$5 ceiling. Automatic refreshes stop at US$4.00, 80% of the ceiling. So does the reminder update
route (decision D16, Ticket 277): from 80% the job closes the check without a call. The plan
and send routes continue until the ceiling, where the reservation refuses them and the
reminder fails with `budget_refused`. Spend therefore stays at or under US$5, but a heavy
driving user can lose updates from 80% and reminders near month end.

Measured with a fake clock through the real client hook and the real hosted service
(`tests/travel-refresh-day.dom.test.tsx`, Ticket 268, November 5, 2026; provider, database and
Calendar reads mocked, walking, so one provider call per leg):

| Day | Route requests | Legs |
| --- | --- | --- |
| Typical: Dentist 9–10 AM, Gym 1–2 PM, home; hourly focus, a remount and a reload | 6 | 8 |
| Heavy: four stops, focus every 15 minutes | 10 | 14 |
| Moving 1 km a minute for 45 minutes, Timeline focused, typical day | 5 | 7 |

The typical day is one whole-day pass of 3 legs, then 5 trip refreshes of 1 leg, inside the
typical row (3 legs for the first open, 3 to 6 for trip refreshes). The heavy day is 5 legs
plus 9 refreshes, under the plan's bound of 15. Movement over 500 m refreshes only the next
trip that leaves from the device, at most once every 10 minutes after the last request that
routed from the device: here the first open plus 4 one-leg refreshes. Before this fix the
same 45 minutes made 46 requests and 138 legs. A user moving all day with an outbound trip
ahead could add up to 6 legs an hour while the Timeline is focused; the assumption below of
0.5 to 2 legs per travel day for source changes, movement and Refresh travel describes a
mostly stationary user. Transit doubles each figure.

Calls per trigger, from `resolveTravelRefreshPlan` in
`packages/core/src/services/travel-refresh-policy.ts` and the hosted route. Transit makes
two provider calls per leg.

| Trigger | Request | Route legs |
| --- | --- | --- |
| First open of a local date, with or without the Daily Brief | whole day | every planned leg, at most eight |
| Open with a last estimate and no change | none | 0 |
| Source change | whole day | every planned leg |
| Device moved more than 500 m, Timeline focused, at most every 10 minutes (Ticket 268) | next trip from the device | 1 |
| Within 3 hours of a known leave time, once, Timeline visible and focused | that trip | 1 |
| Within 30 minutes of a known leave time, once, same condition | that trip | 1 |
| After 5 PM, or once today has no trip left, with a located stop tomorrow; once per first stop and its revision (Ticket 282) | tomorrow's first trip, from Home | 1 |
| Trip with no estimate, once its appearance time comes | that trip | 1 |
| Refresh travel | whole day | every planned leg |
| At 80% of the monthly ceiling | none, except Refresh travel | 0 |
| Trip home from a last stop at Home | not planned | 0 |
| Leg ready only after its destination ends | not routed | 0 |

Assumptions and limits:

- Travel days per month: 8, 20 and 26. Planned legs per travel day: 2, 3 and 5.
- Every planned trip with a known leave time gets one or two trip refreshes. A check
  already within 3 hours, or within 30 minutes, of leaving counts as that refresh, so
  a trip checked late gets fewer. The lower bound is one per trip. The upper bound
  assumes the Timeline is visible and focused at both times.
- Source changes, movement and Refresh travel together: 0.5, 1 and 2 legs per travel day.
- Fallback: none assumed, because the whole-day pass gives every trip an estimate. It
  routes only a trip that has none, once.
- Lookups: 5, 20 and 40 new places per month at US$0.005. Cost per leg US$0.005, and
  US$0.0085 for the driving upper bound.
- Not routing a trip home from Home, or a leg ready only after its destination ends,
  saves one call each, and two by transit. Not counted in the table.
- Reminder job: three route calls per trip, with every trip's account opted in: plan,
  send, and one after sending to check for the update (decision D15, Ticket 275, November
  6, 2026). Trips per month are the planned legs less the trip home, which gets no
  reminder: 8, 40 and 104. The third call is skipped when the named leave time has passed
  by its check, and from 80% of the monthly ceiling (decision D16), so this is close to an
  upper bound. The database refuses a fourth route per trip. The Mac's update makes no call
  of its own.
- Ticket 277's job lists an account's trips at most every 30 minutes with a request that
  names no planned trip, so the listing makes no route call. A place lookup it needs is the
  same one the Timeline makes, reserved first and kept for a year. The job routes only the
  trips due. Each visit also re-reads Calendar, which costs nothing per call.
- Tomorrow's first trip (Ticket 282): one request the evening before each travel day, so 8,
  20 and 26 legs a month. It routes one leg, from Home to tomorrow's first stop away from
  Home, and looks up at most two places: that stop and Home, both usually stored already, so
  the lookup row is unchanged. It makes no weather call and is automatic, so it stops at 80% of
  the monthly ceiling. It asks once per browser tab session and once per Mac app session, so a
  second tab or a linked Mac open the same evening makes another call. A changed first stop, or the same stop with a new time or place,
  asks again, one leg each. A failed request is tried once more after 5 minutes, the
  existing failure wait; a quota, clearance or sign-in failure is not. A failure usually makes
  no route call, so a retry adds at most one leg. Assumed: one per
  travel day. Measured by Ticket 284. Transit doubles each figure.
- Outlook and iCloud events (Ticket 283, November 6, 2026) route under the same plan as Google
  Calendar events, so the planned legs per travel day above already count them; the table does
  not change. A person whose located events are only in Outlook or iCloud moves from no travel
  days into the matching profile. Microsoft Graph and iCloud CalDAV reads cost nothing per
  call. Each route request reads each connected Calendar twice, at the start and in the final
  check.
- Ticket 264 adds two kinds of route call, both assumed and not in the table:
  - A late transit leg makes one more call, from the ready time, reserved first at
    US$0.010. Other modes make no extra call. Assumed: rare, at most a few a month.
  - A trip home or onward trip from an event under way now routes during that event, when
    it falls inside the routing window. Before, those legs stopped at the event's start.
    Assumed: one extra leg per routing open during an event, at the leg's usual rate.
    Not measured. Ticket 284 measures it.
- A heavy user can reach the US$5 ceiling near month end, especially by transit, which the
  code reserves at the higher US$0.010 rate until its SKU is confirmed.
- Automatic refreshes stop at 80% of the monthly ceiling. Refresh travel and reminder
  checks continue (Ticket 267).

### Ticket 284 production measurements, November 6, 2026

Measured on production with test account A, one walking day: a Behavior with a place at 2:30 PM,
a Calendar event at 5:30 PM, the trip home and tomorrow's first trip. Evidence and times are in
`docs/qa/travel-release.md`, "Ticket 284". Source: Cloud Monitoring request counts for the
production project and the account's reserved-spend ledger, which agreed to the cent.

| Measured | Value |
| --- | --- |
| Route calls, 12:20 PM to 6:30 PM | 91 (all HTTP 200) |
| Place lookups | 4 (Home, two Calendar places and one Behavior place) |
| Reserved spend | US$0.48, under the owner's US$5 cap for this test |
| Leave reminder job, per trip | 3 routes (plan, send, one update check), measured on both trips |
| Tomorrow's first trip | 1 route, the evening before |
| A new browser tab, first open of the day | a whole-day pass, every planned leg |

What this replaces in the assumed model above:

- Reminder job: three routes per trip is now measured, not assumed.
- Tomorrow's first trip: one route per evening is now measured. It is asked for once per tab
  session, as the assumption says.
- New tabs: each new tab or device user agent made its own whole-day pass. About 60 of the 91 calls
  came from the test's own emulated device tabs and mode checks, so a person who keeps one tab
  open spends far less. The "first open of the day" row assumes one tab per day; several tabs a day
  multiply it.
- Not measured: a typical month, Transit at scale, Ticket 264's extra legs during an event, and a
  second user. The per-profile totals stay assumed.

### Production readback, November 4, 2026

Read-only aggregate readback. No user IDs, places or event details were read.

- Reserved route spend: October US$0.17, of which US$0.135 was the October 18 QA. November
  so far US$0.03. Total US$0.20.
- Travel estimates are on for 1 of the 7 accounts with a travel settings row. That account
  has Home. Whether the others are test accounts: not checked.
- Active push subscriptions: 1 account.
- Vercel has `CADENCE_TRAVEL_PROVIDER_CLEARANCE`, `TRAVEL_CONCLUSIONS_SIGNING_SECRET`,
  `CADENCE_PERF_LOG` and `CADENCE_INTEGRATION_JWT_SIGNING_KEY`. It has no
  `CADENCE_WEATHER_PROVIDER_CLEARANCE`, so weather is still off. Values were not read.

This means the summary table's "Disabled in production since 2026-09-25" status and the
line "it is not deployed yet" above are out of date. They were not rewritten in this
change, and the cost figures they sit beside are unchanged.

### Ticket 214 implementation, in source 2026-10-18

Implemented: place IDs stored per typed text (`travel_place_cache`), only legs
leaving or arriving within three hours routed on a Timeline open, no refresh on
status, Note or focus changes, traffic-aware Pro routing only within about an hour
of departure, one call per leg, and skipped legs between consecutive stops at the
same place. A generated Daily Brief requests whole-day routing once within the
existing eight-leg bound. Foreground position checks run once per minute without
provider calls unless movement exceeds 500 m beyond both accuracy radii.
Measured calls per refresh and server duration need production use
after deployment; enable `CADENCE_PERF_LOG=1` to log `travel.place_lookups` and
`travel.route_legs` counts and durations.

### Pre-Ticket 214 code, for comparison

The pre-Ticket 214 code re-geocoded every location except home on every refresh. It
routes every leg and makes two Pro calls per driving leg. A status change
starts a refresh. On 2026-09-23 the owner account used 24 refreshes in one
day. At about 5–8 calls per refresh, a user with that pattern would cost
roughly US$15–35 a month. This is an estimate, not billed cost.

Production admissions stopped on 2026-09-25 when the nonrenewing 40-refresh
pilot budget ran out. Hosted ledger readback on 2026-10-16: 7, 24, 4 and 5
admissions on September 22–25.

## Daily Brief model

Provider: OpenAI `gpt-5.6-luna` through the AI SDK (`lib/services/daily-brief-model.ts`,
`lib/services/agent-model.ts`; Phase 1B, November 16, 2026), with
`maxOutputTokens: 2000` and low reasoning effort. The default (direct) transport still bills the
OpenAI account directly, and bills `anthropic/...` models used in development or evals to
the Anthropic account (`ANTHROPIC_API_KEY`). `CADENCE_MODEL_TRANSPORT=gateway` sends calls
through AI Gateway at the same catalog price. `lib/services/agent-model-pricing.ts` holds the per-call cost table, and Phase 1A's spend budget refuses any model not listed there. Price: US$0.20 per million
input tokens, US$0.02 per million cached input tokens and US$1.20 per million output
tokens ([OpenAI model page](https://developers.openai.com/api/docs/models/gpt-5.6-luna),
checked November 11, 2026; input and output unchanged since 2026-09-07).

| Assumption | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Briefs per month | 15 (assumed) | 30 (assumed) | 60, two devices (assumed) |
| Input tokens per brief | 8,700 (measured) | 8,700 (measured) | 8,700 (measured) |
| Output tokens per brief, including reasoning | 480 (measured) | 480 (measured) | 480 (measured) |
| **Monthly cost** | **US$0.03** | **US$0.07** | **US$0.14** |

About US$0.0023 per brief. The database allows one completed attempt per
installation per day. The briefs per month stay assumed.

### Production measurement, November 11, 2026

Source: the production `daily_brief.model` performance events
(`CADENCE_PERF_LOG=1` is on in Production) in the Vercel runtime logs, read for the
last 23 hours on November 11, 2026. Vercel Pro keeps runtime logs for one day, so
earlier briefs since Ticket 288 shipped could not be read. Two briefs succeeded in
that window; no failed brief was logged. Both were production recipe 1.0, so each
made one model call (`usage_calls` 1) and no duration-estimate call.

| Brief (UTC) | Input | Cached input | Output | Of which reasoning | Duration | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-11 05:15 | 8,260 | 0 | 585 | 417 | 7.9 s | US$0.00235 |
| 2026-11-11 05:48 | 9,106 | 0 | 376 | 209 | 5.8 s | US$0.00227 |
| Mean | 8,683 | 0 | 481 | 313 | 6.8 s | US$0.00231 |

The earlier assumption (12,000 input and 1,500 output tokens, US$0.004 per brief)
was high by about 40% on input and three times on output. Two samples from one
or two accounts are a small base: an account with more Behaviors, connected
calendars or travel facts sends more input. No input was cached. To widen the sample,
read the same events again within a day of new briefs, or save workbench runs
(`.local/briefing-bench/`), which carry the same counts.

Ticket 288 records usage per model call. The OpenAI adapter reads the Responses API
`usage` object (`input_tokens`, `input_tokens_details.cached_tokens`,
`output_tokens`, `output_tokens_details.reasoning_tokens`). It reports usage even
when Cadence then rejects the output, because the provider still billed the call.
Usage is never returned to the app.

How to measure now:

- Production: set `CADENCE_PERF_LOG=1`. Each `daily_brief.model` performance event
  then carries `usage_calls`, `input_tokens`, `cached_input_tokens`,
  `output_tokens` and `reasoning_tokens` in `counts`, on success and on failure. A
  failed event also carries `error_reason`, such as `validation_word_limit` or
  `provider_incomplete_max_output_tokens`, beside the public `error_code`. A count
  the provider did not report is omitted.
- Workbench: each comparison result and each saved run under
  `.local/briefing-bench/` carries `usage`, one entry per model call (`brief` or
  `duration_estimate`). The review packet prints usage per run. The sequence report
  prints totals across all attempts and counts failure reasons.

Multiply measured input and output tokens by the provider rates above. Cached input
tokens are part of `input_tokens`; bill them at the cached-input rate and the rest at
the input rate. Reasoning tokens are part of `output_tokens`.

### Agent model candidates

Phase 1B lists these in `lib/services/agent-model-pricing.ts` so evals and a
per-agent model setting can use them. None is the production default. Prices are US$
per million tokens from the AI Gateway catalog, checked November 16, 2026; the direct
OpenAI and Anthropic prices are the same.

| Model | Input | Cached input | Output |
| --- | --- | --- | --- |
| `openai/gpt-5.6-terra` | 2.00 | 0.20 | 12.00 |
| `openai/gpt-5.6-sol` | 4.00 | 0.40 | 20.00 |
| `anthropic/claude-haiku-5.5` | 0.10 | 0.01 | 0.50 |
| `anthropic/claude-sonnet-5.5` | 2.00 | 0.10 | 10.00 |
| `anthropic/claude-opus-5.5` | 4.00 | 0.20 | 20.00 |
| `anthropic/claude-fable-5.2` | 8.00 | 0.20 | 40.00 |

Haiku 5.5 doubles its price past 100,000 input tokens; a brief sends about 9,000.

Anthropic caches a prompt only where the request marks it, and bills writing it to the
5-minute cache at 1.25x the input price (Haiku 0.125, Sonnet 2.50, Opus 5.00, Fable
10.00), listed as `cacheWriteInput`. The model layer marks the end of the shared
instructions, so a brief that follows another within five minutes reads them at the
cached price. A brief with no recent neighbour pays the write price on them instead.
OpenAI caches a repeated prefix on its own and charges nothing extra to write it.

### Chat eval candidates

Phase 5D added these for the chat model eval. Prices are US$ per million tokens from
the OpenRouter model list, checked November 19, 2026. The two OpenAI models run direct
on the OpenAI key at the same prices; DeepSeek and GLM run through OpenRouter
(`openrouter/<creator>/<model>`, key `OPENROUTER_API_KEY`), which is for evals only.

| Model | Input | Cached input | Output |
| --- | --- | --- | --- |
| `openai/gpt-6.1-terra` | 1.00 | 0.05 | 5.00 |
| `openai/gpt-6-luna` | 0.10 | 0.01 | 0.50 |
| `openrouter/deepseek/deepseek-v4.1-flash-1017` | 0.15 | 0.003 | 0.60 |
| `openrouter/z-ai/glm-5.3-flash` | 0.15 | 0.03 | 0.50 |

### Ticket 290 workbench candidate models

The development workbench can run a candidate on another model, another reasoning
effort or the consolidated prompt. Extra models come only from
`CADENCE_BRIEFING_BENCH_MODELS`; the source names no model other than
`DAILY_BRIEF_MODEL`. These choices are workbench-only. A candidate model may cost
more per call than `gpt-5.6-luna`, and a higher effort usually adds reasoning
tokens, which bill as output. Check the provider rate for a candidate model before a
long sequence, and read each run's recorded `usage`. The workbench call budget
(`CADENCE_BRIEFING_BENCH_CALL_LIMIT`) limits the number of calls, not their price.
The duration-estimate call keeps the production model and effort.

Nothing changes in production cost. The live Daily Brief still sends
`DAILY_BRIEF_MODEL` with low effort and the layered prompt; a test pins its request
body.

### Briefs on the user's ChatGPT plan (Tickets 294–300)

Implemented behind the default-off Mac switch in Ticket 299. A signed-in Mac user who connects a ChatGPT plan with plan usage
runs the Daily Brief model call on that plan (`docs/DECISIONS.md`, 2026-11-07, D27). Such
a brief costs Cadence no model spend. Cadence's server still prepares the context and
validates the output, so that hosted compute remains (Vercel and Supabase usage, not
measured). When the plan cannot run a brief, Cadence does not fall back to its own key, so
a failed plan brief adds no model spend either. Web briefs, and Mac briefs without plan
usage, keep the cost above. The per-user totals do not change until the share of plan users
is known. Ticket 300 records measured latency here.

### Ticket 188 candidate duration estimates

Recipes 1.1 and 1.2 can opt into one additional model request before each brief.
`generateOpenAIDurationEstimates` uses the same model, transport and 2,000-token
output ceiling. It sends at most 20 Behavior titles and descriptions, with each
description capped at 1,000 characters. Recipe 1.2 also requests the `alongside`
classification. With `CADENCE_ALONGSIDE` on (Ticket 356), the cached estimate step for
move lines does not ask about `alongside` for Behaviors the person already answered:
those get a length-only request. When one batch holds both kinds, the step makes two
requests instead of one. Estimates are cached per Behavior, so this happens only when
a new or edited Behavior needs an estimate. No new paid provider; not measured.
Ticket 359 (estimate recipe 1.3, `CADENCE_ALONGSIDE` on only): both of those requests also
return `whereGuess`, one of four words (`home`, `anywhere`, `elsewhere`, `unknown`) per
Behavior. No new request: the output grows by one short enum field per Behavior (assumed
under 10 output tokens each, not measured) and the instructions by one paragraph (assumed
under 120 input tokens, not measured). The model input is unchanged: titles and
descriptions only. Turning the flag on asks each cached Behavior once more, because recipe
1.3 rows use a new input hash; after that, estimates are cached as before. With the flag
off the request is recipe 1.2, byte for byte.
Ticket 386 (D37), flag on or off: the input hash leaves Where out, so every stored hash
changes once and each Behavior is asked again one time. The step runs at most once per
brief, for at most 40 stale Behaviors (`ESTIMATE_BATCH`) with an Occurrence from the day
before to the day after. An account with up to 40 such Behaviors pays one request on its
next brief with the flag off, and at most two with it on (the alongside and length-only
requests); each further 40 Behaviors adds one brief's worth. At the planning figure below
(US$0.001 per request) that is about US$0.001–0.002 per account, once (assumed, not
measured). After that, setting or changing Where asks nothing; only a title or description
change does. No estimate call runs for recipe 1.0, when the input is disabled,
or when no Behavior qualifies. The shared abort signal bounds both requests;
the estimate request adds no automatic retry.

For planning only, assume 2,000 input tokens and 500 output tokens per estimate
request, and 15 / 30 / 60 requests per month. Using the historical rates above
(recorded September 7; not rechecked in this review), that adds US$0.001 per
estimated brief, or US$0.015 / US$0.030 / US$0.060 monthly. Tokens and billed cost
remain unmeasured. Workbench runs record the estimate call's usage separately as
`duration_estimate` (Ticket 288). Recheck provider rates and measure both calls
before promoting the candidate or treating these assumptions as a budget limit.

## Advisor agent budget

Advisor plan Phase 1A (November 16, 2026). Every model call made by the Daily Brief,
the coach (advisor quips) or Chat goes through one Postgres budget
(`supabase/migrations/20261116201000_agent_runs_and_spend_budget.sql`):

- Before a call, `reserve_agent_spend` reserves an estimate. The estimate counts every
  request character as a token, plus the full output cap (2,000 tokens for the brief), at
  the list prices in `lib/services/agent-model-pricing.ts`. A brief reserves about
  US$0.01 and settles at about US$0.0023.
- After the call, `settle_agent_spend` replaces the estimate with the cost from the
  provider's reported tokens, or keeps the estimate when no usage was reported.
- A call is refused, before the model sees it, when it would pass the agent's share,
  the account total less the unused part of every other protected share, or the global
  daily breaker. A refused call reserves nothing. The brief shows
  "Daily Brief reached this month's limit" (`budget_reached`, HTTP 429).
- Months follow the account's timezone. The breaker follows UTC days.
- A model without a price in `agent-model-pricing.ts` is refused. Add its price here and
  there before an agent uses it.

| Setting | Value | Where |
| --- | --- | --- |
| Monthly total per account | US$5.00 (owner, November 16, 2026) | `cadence_advisor_private.agent_budget_settings.monthly_total_microdollars` |
| Daily Brief share, protected | US$0.50 (owner) | `agent_budget_shares`, agent `daily_brief` |
| Advisor quips (coach) share | US$1.00 (owner) | `agent_budget_shares`, agent `coach` |
| Chat share | US$3.50 (owner) | `agent_budget_shares`, agent `chat` |
| Global breaker, all accounts, per UTC day | US$25.00 (owner confirmed 2026-11-16; raise it as users grow) | `agent_budget_settings.global_daily_microdollars` |
| One account's total or share | none set | `agent_budget_account_overrides` (agent `total`, `daily_brief`, `coach` or `chat`) |

All amounts are microdollars (US$1 = 1,000,000). Changing a value is an owner-approved
SQL update on the hosted database, with no deploy.

To move money between the three shares while keeping the total (decision D3, Phase 4),
run the rebalance script with a service-role connection, in US dollars. It refuses
shares that do not add up to the monthly total and changes nothing then:

```sh
psql "$DATABASE_URL" -v brief=0.50 -v coach=1.00 -v chat=3.50 -f scripts/advisor-budget-rebalance.sql
# Change the total in the same step (owner decision):
psql "$DATABASE_URL" -v brief=0.50 -v coach=1.50 -v chat=4.00 -v total=6.00 -f scripts/advisor-budget-rebalance.sql
```

Before rebalancing, read what each agent actually cost per account per month, overall and
per model, with the mean, 95th percentile and how many accounts came near their share:

```sh
psql "$DATABASE_URL" -v months=3 -f scripts/advisor-cost-report.sql
```

Record every change in the change log below.

### Advisor tips (coach, Phase 4B)

The nightly tip run makes at most one model call per account per day, and only when a
research card matched that was not used in the last 14 days or a used card has a new
fact. A day with nothing new makes no call. A new account's first tips, a used-up share,
and a failed call all use the cards' own wording, filled by code, at no cost. Model:
`openai/gpt-5.6-terra` at effort low (US$2 per million input tokens, US$12 output),
output cap 1,000 tokens. Each call reserves its estimated price first. The coach share
(US$1.00) also covers workstream 4C's proposals, which make no model call.

Measured by the coach eval on Nov 19, 2026: 19 synthetic accounts, 7 mornings each,
133 model calls per model. Two OpenAI graders scored 76 days blind.

| Model | Rule breaks | Grade (useful, tone; out of 5) | Cost per account per month, mean / 95th percentile | Latency, 95th percentile |
| --- | --- | --- | --- | --- |
| `gpt-5.6-terra`, effort low (default) | 0 | 4.83 (4.76, 4.89) | US$0.076 / US$0.086 | 2.4 s |
| `gpt-5.6-luna`, effort low | 0 | 4.42 (4.29, 4.55) | US$0.010 / US$0.014 | 3.6 s |

Both pass. Terra costs about 7 cents more per account per month and grades higher.
Five luna lines failed the code checks and fell back to card wording; terra had none.
The coach eval (`npm run advisor:coach-eval`) reports cost per account for each model,
with a pass bar of US$0.25 per account per month at the 95th percentile.

## QA-only acceptance model calls

The MCP acceptance runners (`npm run mcp:accept:clients`, Tickets 251 and 256)
call paid models on the owner's QA API keys. These are test costs, not product
usage. They are excluded from the per-user totals above. Prices checked
2026-10-31: [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
and [OpenAI GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).

| Client | Model and billing | List price per million tokens | Limits in `scripts/acceptance/clients.mjs` | Cost per scenario run |
| --- | --- | --- | --- | --- |
| `anthropic-api` | Anthropic `claude-opus-5-5`, Messages API with the MCP connector | US$4 input, US$20 output | At most 12 requests, each with `max_tokens` 4,096 | Output at most US$0.98. Input assumed at 15,000 tokens per request, about US$0.72. About US$1.70 at most (assumed) |
| `openai-api` | OpenAI `gpt-6-luna`, Responses API `mcp` tool | US$0.10 input, US$0.50 output | One request, `max_output_tokens` 4,096, `max_tool_calls` 12 | Input assumed at 30,000 tokens. About US$0.005 at most (assumed) |
| `claude-code` with `--claude-auth api-key` | Anthropic `claude-opus-5-5` through Claude Code | As above | `--max-budget-usd 1`, `--max-turns 12` | At most US$1 |
| `claude-code` on a subscription, `claude-ai`, `inspector`, web and guided runs | Owner's Claude or ChatGPT subscription, or no model | No API charge | — | US$0 |

Each runner run covers one scenario (`read-write`, `read-only` or `step-up`) per
client. Running all three scenarios on both API clients and `claude-code` with an
API key costs at most about US$8.10 (assumed). The runners record input tokens,
output tokens and Claude Code's reported cost in each run's evidence; none of
those measurements are copied here yet. Replace the input assumptions with measured
figures from a run's `evidence.json`.

## Weather

Provider: Open-Meteo, selected 2026-10-18 (Ticket 218). On 2026-10-22 the owner
chose the free API (no key) for development and testing. The free API is for
non-commercial use only; API Standard, US$29 per month for 1 million calls (checked
2026-10-17 on [Open-Meteo pricing](https://open-meteo.com/en/pricing)), is required
before commercial use. Not subscribed. Switching needs only server configuration:
`CADENCE_WEATHER_BASE_URL` and `CADENCE_WEATHER_API_KEY`. Weather stays off until
`CADENCE_WEATHER_PROVIDER_CLEARANCE=approved`.
The comparison is in `docs/plans/2026-10-17-weather-provider-comparison.md`.

Cadence requests one forecast per coarse area (0.1° grid) per clock hour and shares
it across users. Each forecast covers 48 hours. The cache lives in server memory, so
each running server instance fetches its own copy; multiply the figures below by the
typical number of warm instances. Only a travel refresh with at least one leg and a
usable device position requests weather. Requests per user before sharing, all
assumed:

| Assumption | Light | Typical | Heavy |
| --- | --- | --- | --- |
| Daily Briefs × coarse areas per brief | 15 × 1.5 | 30 × 2 | 60 × 3 |
| Travel days × hours with a Timeline estimate × areas | 8 × 2 × 1 | 20 × 4 × 1.5 | 26 × 6 × 2 |
| **Requests per month** | **about 40** | **about 180** | **about 490** |

At 1,000 typical users that is about 180,000 requests a month; at 1,000 heavy
users, about 490,000. Both fit the 1 million call plan, so weather adds no
variable cost. The free tier allows 10,000 calls a day, 5,000 an hour and 300,000 a
month, for non-commercial use only (`docs/LEGAL.md` L-008); testing stays far below
that.

## Payment fees

Payment and subscription infrastructure is out of scope for v1. When it
arrives, fees reduce the US$5:

- A typical card processor charges about 2.9% plus US$0.30, about US$0.45 per
  US$5 charge (not verified).
- Mac App Store small-business commission is 15%, US$0.75 per US$5
  (not verified).

## Owner decisions

- 2026-10-17: travel spend has an absolute ceiling of US$5 per user per month
  at Google list price (Ticket 213). Implemented in source on 2026-10-18 as
  `reserve_travel_provider_spend`: each call reserves US$0.005 (geocode, Routes
  Essentials) or US$0.010 (Routes Pro, and transit until its SKU is confirmed)
  before it runs. A deployment-wide circuit breaker refuses reservations above
  US$10 per UTC day (assumed for a small user count; raise it as users grow). The ceiling is permissive. The target is
  the efficient design above, about US$1.30–2.14 for a typical user. Heavy
  drivers (about US$5.73 estimated) would reach the ceiling before month end.
  Confirmed by the owner on 2026-10-22: the ceiling applies per user per calendar
  month, in the user's timezone, and covers Google Maps calls only.
- 2026-10-18: Open-Meteo is the weather provider (Ticket 218). This file assumes
  the API Standard plan, US$29 per month; not subscribed.
- 2026-10-22: development and testing use the free Open-Meteo plan. The paid API
  Standard plan is required before commercial use (`docs/LEGAL.md` L-008, open until
  subscribed).
- 2026-11-16: advisor budget of US$5 per account per month, split Daily Brief US$0.50
  (protected), advisor quips US$1.00 and Chat US$3.50, all adjustable without a deploy
  (advisor plan). Implemented in source by Phase 1A ("Advisor agent budget").
- 2026-11-16: the owner confirmed the advisor global daily breaker at US$25 per UTC day
  across all accounts.

## Proposals awaiting owner decision

- Keep an account-wide Google Cloud budget alert.
- Record Sequenzy's plan and per-email price.

## Change log

- 2026-10-16: Created. Added fixed costs, travel and Daily Brief estimates,
  and the Routes caching-terms finding.
- 2026-10-17: Recorded the US$5 per-user monthly travel ceiling (Tickets
  213–219) and the pending weather provider.
- 2026-10-18: Tickets 213–214 in source: per-call reservations, the US$10 daily
  circuit breaker, place-ID storage and the three-hour routing window.
- 2026-10-18: Recorded Open-Meteo as the weather provider (planned US$29 fixed
  cost) and linked the model-input risk acceptance in `docs/LEGAL.md`.
- 2026-10-22: Ticket 218 in source. Weather uses the free API for testing, one
  48-hour forecast per area per hour per server instance, and costs nothing until the
  paid plan starts.
- 2026-10-22: Recorded the confirmed travel budget posture, the free Open-Meteo plan
  for development and testing, and backlog Ticket 243 for six-leg speed.
- 2026-10-24: Recorded Ticket 188's optional second model request and incremental
  candidate cost assumptions. Production-default totals remain unchanged.
- 2026-10-31: Recorded the QA-only Anthropic and OpenAI calls made by the MCP
  acceptance runners. They are excluded from the per-user totals.
- 2026-11-04: Recorded the assumed usage model for the travel advisory revamp (Tickets
  267, 268 and 277) and the November 4 production readback.
- 2026-11-06: Decision D15 gave web leave reminders the one update. The reminder job
  routes each trip up to three times, so its row rose from 16, 80 and 208 legs to 24, 120
  and 312, and the proposed totals to US$0.33–0.67, US$1.40–2.82 and US$3.32–6.61 a month
  (Ticket 275).
- 2026-11-06: Decision D16 stops the reminder update route at 80% of the monthly ceiling,
  like automatic refreshes (Ticket 277). The proposed totals are unchanged as upper bounds.
  The listing request makes no route call.
- 2026-11-06: Ticket 284 measured one production walking day: 91 route calls and 4 lookups,
  US$0.48 reserved, three routes per reminded trip, one route for tomorrow's first trip, and a
  whole-day pass for each new browser tab.
- 2026-11-07: Ticket 285 fix. A single named place found by its center, such as a park,
  now resolves. Each stored unresolved or ambiguous place text from before 11:00 UTC is
  looked up once more on its next refresh, at US$0.005 each, under the same spend
  reservation and the 80% automatic-refresh pause. The new row is then reused as before.
  Places that now resolve get routed, within the usage model above. Totals are unchanged.
- 2026-11-07: Decision D27 (Tickets 294–300). A Mac brief on the user's ChatGPT plan costs
  Cadence no model spend; hosted preparation compute remains. Totals are unchanged.
- 2026-11-09: Ticket 288 records Daily Brief token usage per model call in the
  performance log and in workbench runs. Token figures stay assumed until measured.
- 2026-11-10: Ticket 308 in source. Use my current location makes one reverse-geocoding call
  (Geocoding SKU, US$0.005) per lookup, rate-limited to five an hour per account and reserved
  against the US$5 monthly travel ceiling. One-time cost; totals are unchanged.
- 2026-11-11: Ticket 288 measured. Two production briefs averaged 8,683 input and 481
  output tokens, about US$0.0023 each. Daily Brief falls to US$0.03 / US$0.07 / US$0.14
  a month and the per-user totals drop by US$0.03–0.11. Recorded the US$0.02 cached-input
  price.
- 2026-11-13: Decision D31 plans sign-in email through Sequenzy (Ticket 332) and Apple
  sign-in (Ticket 333). Added two planned rows with unknown or assumed figures. WorkOS was
  not adopted, so it adds no cost. Totals unchanged.
- 2026-11-13: Ticket 332 built email sign-in behind a flag that is off in production.
  The sign-in email row now has a volume estimate and the rate limits; price stays
  unknown until the owner records Sequenzy's plan. Cloudflare Turnstile is free (not
  rechecked). Totals unchanged.
- 2026-11-13: The owner chose Sequenzy's free plan. Recorded its limits (2,500 emails a
  month shared by reminders and sign-in, 300,000 per company per 24 hours, a footer) and
  sized the sign-in email rate limit to it. Totals unchanged.
- 2026-11-13: Email sign-in went live: hosted SMTP through Sequenzy, Turnstile on, email
  rate limit 30 an hour, `CADENCE_SIGN_IN_EMAIL` on. No new paid call; sign-in email draws
  on the same free 2,500 as reminders. Totals unchanged.


October 18 local acceptance: a cold two-place fixture makes two geocodes; a warm
refresh makes zero geocodes. Each routed leg makes one Routes call, with at most
one reserved transient retry across the batch. Title-only Calendar revisions,
status, Note, focus and stationary position checks make no provider call. These
are automated fixture counts, not production measurements. The private workbench
shows the authenticated owner's month-to-date reserved list-price spend; no new
paid call supports that readback.
- 2026-11-16: Added "Advisor agent budget" (advisor plan Phase 1A): Postgres reservations
  for every agent model call, the owner's starting shares and a US$25 daily breaker.
- 2026-11-25: Ticket 367. With the Notes source on, the Daily Brief's one model call also carries up to three day notes of 280 characters and one instruction block: about 330 more input tokens at most (assumed, 4 characters per token), under US$0.0001 per brief. No new call; a quiet day still makes none.
- 2026-11-25: Ticket 371. The Daily Brief's one model call also carries up to 8 Period labels with dates (5 covering today, 3 recently ended) and one instruction block of 606 characters, whatever the Notes source: about 500 more input tokens at most (assumed, 4 characters per token). The advisor tips call carries up to 5 Period labels with dates and one more instruction sentence: about 200 more input tokens at most (same assumption). No new call; a quiet day and a day with no tip still make none.
- 2026-11-28: Added "Vercel build and storage usage": the measured 30-day baseline (Cadence 15,380 of the team's 16,286 Build CPU Minutes, US$31.17 billed, US$53.83 a month at the December 8 price), the build filtering, machine sizing and budget changes (with retention remaining at the 30-day default unless updated in the Vercel Dashboard), and an assumed target of about US$5.36 a month (US$3.73 with Merge Queue batching), within the US$20 Pro credit. Re-measure on 2026-12-12. Per-user totals unchanged.
- 2026-12-12: Replaced the assumed Vercel build target with the 14-day post-optimization measurement (`2026-11-28` → `2026-12-12`): Cadence used 300 Build CPU Minutes in 14 days (US$2.25/month annualized at the confirmed post-Dec 8 US$0.0035/CPU-minute rate, down 95.8% from US$53.83/month), with 89.1% of Git events skipped and US$17.38 of the US$20.00 Pro credit remaining 7.3 days into the Dec 5–Jan 5 cycle. Fixed `.vercelignore` (`/tests/*` except `!/tests/fixtures/`) to resolve 23 Dec 10–11 `cadence` production build failures on `tests/helpers/sync-chaos/ops.ts`. Per-user totals unchanged.

### Tickets 213–214 production measurements — October 18, 2026

Owner QA reserved US$0.115 under the approved US$0.50 cap. Cloud Monitoring
confirms seven geocodes and eight route calls, all 200. Initial Calendar text
used five geocodes and no routes; two temporary street-address corrections used
two geocodes and two routes. Each of three identical refreshes then used zero
geocodes and two routes. Calendar and saved-place records stayed unchanged.
Four successful two-leg requests measured server p50 3.3562 s and nearest-rank
p95 3.5984 s. Six-leg and multi-user loads were not measured; Ticket 243 tracks the
six-leg and before/after measurements. See
`docs/qa/travel-release.md` for sample counts, dates and baseline limits.

Final review-fix verification added two cached-place routes and zero geocodes.
Total reserved spend is US$0.135; Cloud Monitoring confirms seven geocodes and ten
routes, all 200. That final request completed in 4.159 s in the browser. Server
sampling was off, so it is excluded from the server percentiles above.

## Connector completion job (Ticket 321, D28.5)

Hevy charges nothing per request, so the job's cost is Vercel function time and
Supabase requests. Not measured: the job is off until Ticket 323, and no deployed
run exists. Estimates from the schedule rules, not measurements: about 5 checks per
linked account per day on a workout day, about 12 when the workout is skipped, and 1
when nothing is scheduled. Ticket 311 chose the events cursor, so the job runs the full
schedule. Each check is one reconcile: usually one Hevy GET, the first page of changes
since the cursor (at most 20). A new link or connection reads in full once (at most 52
GETs). Server time is estimated under one second for a change read. The route runs 96 times a day; while the flag is off each run
returns before any database read. Replace these figures with measured usage after
Ticket 323's deployed run.

The flag turned on in Production on November 13, 2026 at 04:30 UTC, after Ticket 323's
matrix passed. Baseline: the route's 96 daily runs returned before any database read
while the flag was off. Owner rule (`docs/DECISIONS.md`, 2026-11-12): after one full day,
measure the job's Vercel usage; if it projects over US$5/month above that baseline, turn
the flag off and tell the owner. Measurement: pending, due after November 14, 2026,
04:30 UTC.

## Google Calendar API and MCP server (checked November 24–25, 2026)

On November 24, 2026 Google launched standardized usage tiers (Standard and Scaled) and GA
Google Workspace MCP servers, with MCP enforcement on **February 1, 2027** and Scaled Tier
billing starting **April 1, 2027** (`docs/LEGAL.md` L-027; `docs/DECISIONS.md`, 2026-11-25).
Sources checked 2026-11-24:
[Workspace API and MCP pricing](https://developers.google.com/workspace/guides/quota-pricing),
[Usage tiers and quotas](https://developers.google.com/workspace/guides/quota-usage-tiers),
[Calendar API and MCP quotas](https://developers.google.com/workspace/calendar/api/guides/quotas),
and [Workspace API Billing Terms](https://workspace.google.com/terms/api-billing/).

### Published prices and limits

All Google Calendar REST API methods and all Calendar MCP tool calls map to the **Plus**
billing tier bucket: **US$0.25 per 1,000 HTTP 2xx requests** (US$0.00025 per request).

| Surface | Standard Tier (free, no billing account) | Scaled Tier (billing from April 1, 2027) | Notes |
| --- | --- | --- | --- |
| Calendar REST API (`calendar-json.googleapis.com`) | 10,000 req/min/project; 600 req/min/user; US$0 | **1,000,000 HTTP 2xx req/day** free allowance per billing account (resets midnight PT), then **US$0.25/1K** | Non-AI traffic (Timeline, Travel, Leave Reminders) stays on `cadence-calendar-498717` |
| Calendar MCP server (`calendarmcp.googleapis.com`) | **5,000 req/day/project**; 10,000 query units/min/project; 600/min/user; US$0 | **0 free daily allowance** — billed from request #1 at **US$0.25/1K** | Required for AI traffic (Daily Brief + Chat) from Feb 1, 2027; `list_calendars` and `list_events` cost 1 unit each; HTTP 200 JSON-RPC `isError: true` still bills |
| Google Cloud Model Armor (prompt-injection filter) | **2,000,000 tokens/month** free (requires a billed GCP project) | **US$0.10 per 1M tokens** (input + output) | Owner decision 2026-11-25 (Q5): `INSPECT_AND_BLOCK`, Cloud Logging OFF; hosted in a separate billed GCP project so `cadence-calendar-agent-prod` stays unbilled on Standard Tier |

Scaled Tier applies to the **entire GCP project**, not per API, so keeping REST
(`cadence-calendar-498717`) and MCP (`cadence-calendar-agent-prod`) in separate projects
protects the free REST project if MCP ever upgrades to Scaled Tier. Programmatic monthly
volume discounts apply on separate REST and MCP tracks starting at US$20,000/month (17% up to
40% flat above US$165,000/month). Google may update prices with 30 days' notice.

### Measured 30-day production telemetry (October 25 – November 24, 2026)

Source: Cloud Monitoring (`serviceruntime.googleapis.com/api/request_count`) via `gcloud` and
Google Cloud Console Workspace Dashboard / Cost Estimator readback on 2026-11-25. All three
projects have `billingEnabled: false` and Standard Tier modeled impact **Low** (0 throttles).

| Project | 30-day requests | Breakdown | Peak day | Peak 1-min (7d) | Console Cost Estimator |
| --- | --- | --- | --- | --- | --- |
| `cadence-calendar-498717` (Prod) | **10,156** (100% HTTP 200) | `CalendarList.List`: 2,569 (25.3%); `Events.List`: 7,587 (74.7%) | 954 (Nov 8) | 67 / min (0.67% of 10K cap) | US$0.00 |
| `cadence-calendar-agent-prod` (Agent MCP) | **77** | `CalendarList.List`: 48; `Events.List`: 29 (zero after Nov 10) | 10 (Nov 10) | 0 | US$0.00 |
| `cadence-qa-498717` (QA) | **6** | 1 active day (Nov 8) | 6 | 0 | US$0.00 |

`CalendarList.List` represented 25.3% of aggregate production Calendar REST requests across
event reads and Settings calendar-list fetches. Short-TTL per-user MCP caching (5–15 min for
snapshots and `list_calendars`, keyed by `(userId, grantGeneration, selectionRevision)` and
invalidated on settings change/disconnect) plus provenance-safe in-memory Routes estimate
reuse by `(accountId, origin, destination, mode, departure time bucket)` protect both the
5,000/day Standard Tier MCP cap and Google Routes spend.

### Owner tier & budget posture (2026-11-25, Q8)

- Stay on **Standard Tier (US$0)** with billing off and a monitoring alert at **3,500 req/day**
  (70% of the 5,000/day cap); no Scaled Tier enrollment or quota-increase request yet.
- Enforce a **40 MCP requests/user/day** per-account cap plus snapshot & `list_calendars`
  caching, and degrade gracefully on cap hit (one-line notice, never falling back to REST).
- Defer any global monthly MCP spend cap (e.g. US$100/month) until Scaled Tier is needed.

### Projected Calendar MCP cost per user (assumed)

Assumes 5 / 10 / 30 Calendar MCP requests per user per day (150 / 300 / 900 per month) across
Daily Brief, Advisor Chat, and opted-in weekly/monthly reviews.

| Scale | Standard Tier (≤5,000 req/day) | Scaled Tier (US$0.25 / 1K from request #1) | Per user / month |
| --- | --- | --- | --- |
| Up to ~250–500 active AI DAU *(with caching)* | **US$0/month** *(hard-throttled if exceeded)* | Not needed | **US$0.00** |
| 1,000 typical DAU (300K req/mo) | Exceeds 5K/day cap | **US$75/month** | **US$0.075** |
| 1,000 heavy DAU (900K req/mo) | Exceeds 5K/day cap | **US$225/month** | **US$0.225** |

Per-user totals at 100 users remain unchanged (**US$0.00** for Calendar REST, Calendar MCP,
and Model Armor under the 2M-token free tier).

## Place and Home autocomplete (Geoapify, checked November 25, 2026)

Provider: [Geoapify Address Autocomplete](https://www.geoapify.com/pricing/) (OpenStreetMap/ODbL),
selected November 25, 2026. Free tier allows 3,000 credits/day (~90,000/month, commercial use
permitted). With instant local saved-place matching, 350 ms debounce, 3-character minimum,
5-minute client and server normalized-query caching, and per-account rate limits (30/min,
200/hr), assumed usage is ~15 / ~60 / ~120 calls/month per light / typical / heavy user
(covering ~1,500 typical users at US$0 before paid plans starting around US$49/month).
Per-user totals at 100 users remain unchanged (US$0).

### Change log update (November 25, 2026)

- 2026-11-25: Recorded Google Workspace API & MCP standardized tiering/pricing (Nov 24, 2026
  announcement; Plus bucket US$0.25/1K; 1M/day REST free allowance on Scaled; 5K/day Standard
  MCP cap and 0 free allowance on Scaled MCP from April 1, 2027), Google Cloud Model Armor
  (2M tokens/mo free then US$0.10/1M), live 30-day Cloud Monitoring & Cost Estimator readback
  across all three Calendar projects, and Owner Q1/Q5/Q8 caching and Standard Tier budget
  posture. Per-user totals at 100 users remain unchanged (US$0).
