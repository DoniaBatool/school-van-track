# DECISIONS — School Van Tracking App

Every technical or product decision is recorded here with date and reason.
Source of truth for the overall plan: [SYSTEM_BUILD_GUIDE.md](SYSTEM_BUILD_GUIDE.md). If a decision refines or changes the guide, the affected section is named below.

---

## Decided

### D-001 — Backend framework: Fastify
- **Date:** 2026-10-18
- **Status:** Decided (by Donia)
- **Decision:** The server is Node.js + TypeScript + **Fastify**.
- **Reason:** The guide (§2) lists "Fastify (or Express)". Fastify is fast and lightweight, TypeScript-friendly, and has built-in JSON-schema request validation, which supports the rule "input validation on every endpoint" (guide §11).
- **Guide sections refined:** §2 (Backend row), §6 Phase 2 step 1 — Express is no longer an option. Guide text updated 2026-10-19.

### D-002 — ORM: Drizzle
- **Date:** 2026-10-18
- **Status:** Decided (by Donia)
- **Decision:** PostgreSQL schema and migrations use **Drizzle ORM** (with drizzle-kit for migrations).
- **Reason:** The guide (§6 Phase 2 step 2) offers Prisma or Drizzle. Drizzle is TypeScript-first and SQL-like, keeps migrations as plain SQL files, and keeps raw SQL easy if PostGIS is added later.
- **Guide sections refined:** §6 Phase 2 step 2 — Prisma is no longer an option. Guide text updated 2026-10-19.

### D-003 — Authentication: Firebase phone OTP, no self-signup
- **Date:** 2026-10-18
- **Status:** Amended 2026-10-20 (see "Amendment" below). The Firebase phone OTP login described here is now Phase 2 (D-011); the MVP login uses admin-issued one-time codes.
- **Decision:**
  1. Login is **Firebase phone OTP only**. There is **no self-signup** and no email/password login for parents or drivers.
  2. An **admin pre-registers** each parent and driver phone number with a role (`parent` / `driver`) and links it: parent → their child(ren), driver → their van.
  3. Login flow: app signs in with Firebase phone OTP → sends the **Firebase ID token** to the backend → backend **verifies the token** (Firebase Admin SDK) and looks up the verified phone number in `users`.
     - Phone number not pre-registered → login rejected.
     - Pre-registered → backend issues **its own JWT** containing the user ID and role.
  4. All API and Socket.io authorization uses the backend's own JWT and server-side checks (guide §11), never only checks in the app.
- **Reason:** This is children's data, so only people the school/admin has approved should get any access. Phone OTP is the easiest login for parents (guide §2) and means no parent/driver passwords to store.
- **Guide sections refined:** §2 (Auth row: "or email/password" dropped), §6 Phase 2 step 3 ("signup/login" → login only, admin pre-registration). Guide text updated 2026-10-19.
- **Follow-ups (not yet decided):**
  - Until the optional admin panel (P9) exists, how the admin pre-registers users (e.g. admin-only API or seed script) — to settle in P1.
  - JWT lifetime / refresh approach — to settle in P1.
  - Apple's account-deletion requirement (guide §9) — re-check Apple's current rule in P8, since there is no self-signup.

- **Amendment (2026-10-20, by Donia): MVP login = phone number + admin-issued one-time code. No SMS.**
  1. Still no self-signup: the school admin pre-registers each parent/driver phone number and links it to children/vans (unchanged).
  2. The admin also creates a **one-time login code** for that number and shares it with the parent by hand (e.g. WhatsApp). The system does not send any SMS or WhatsApp message itself.
  3. Login flow: app sends phone number + code → backend checks the code → backend issues its **own JWT with role** (unchanged). The Firebase ID-token step is not used in the MVP.
  4. Code rules: tied to exactly one registered phone number, single use, expires, stored hashed (never plain), limited number of wrong attempts per number/IP.
  5. Firebase is used **only for push notifications (FCM)** from P4. The Firebase "Phone" sign-in provider and the Blaze plan are **not needed** for login in the MVP.
  6. A `login_codes` table is added to the schema (new migration in P1).
- **Reason for the amendment:** Avoid per-login SMS/verification cost during the pilot. Donia checked Firebase's pricing page: Phone Number Verification (PNV) is listed at about US$0.108 per successful verification in Pakistan (first tier), needs a billing account in production, and supports only Telenor in Pakistan, so it cannot be the main method. Firebase's limits page also says SMS verification codes need the Blaze plan. Prices change; re-check the official pages before relying on any figure.

### D-004 — Versions and dev tooling
- **Date:** 2026-10-19
- **Status:** Decided (approved by Donia)
- **Decision:**
  - **Expo SDK 58** (latest stable, released 2026-10-15; React Native 0.88) for `mobile/`.
  - **TypeScript 6.0.x** in both `mobile/` and `server/` (Expo SDK 58 ships with `~6.0.3`).
  - **pnpm** as the package manager (Donia's standing workflow rule).
  - Server dev tools: **tsx** (run TypeScript in dev), **vitest** (tests, required by `/auto-eval`), **@types/node**.
  - Node.js **22 LTS or newer**.
- **Reason:** Latest stable versions, checked on npm and official release notes on 2026-10-19. TypeScript 7.0 (Aug 2026) ships without a stable programmatic API yet, so tools such as typescript-eslint cannot use it; 6.0 keeps the ecosystem working and matches Expo.
- **P1 libraries — approved by Donia on 2026-10-19:** Drizzle ORM + drizzle-kit + a Postgres driver, `@fastify/rate-limit`, `@fastify/helmet`, Firebase Admin SDK, a JWT library.
- **Not yet approved (will ask before adding):** Socket.io server, Redis client (P2), and anything else not listed above.

### D-005 — Repo layout: two independent packages
- **Date:** 2026-10-19
- **Status:** Decided (follows guide §6 Phase 1 step 4)
- **Decision:** One git repo with two independent pnpm projects, `server/` and `mobile/` — no pnpm workspace for now. Expo native folders (`mobile/android`, `mobile/ios`) are generated by `expo prebuild` / EAS Build and are not committed.
- **Reason:** Keeps Expo's tooling simple (no monorepo setup) while matching the guide's `mobile/` + `server/` structure. A workspace can be added later if shared code (e.g. shared types) is needed.

### D-006 — Local dev database: Docker (PostgreSQL 18)
- **Date:** 2026-10-19
- **Status:** Decided (by Donia: "option A")
- **Decision:** Local development uses PostgreSQL 18 in Docker via `server/docker-compose.yml`. The port is bound to `127.0.0.1` only. The password comes from `server/.env` (never committed). A second database `<db>_test` is created automatically for automated tests. Redis is added to the compose file in P2, when it is needed.
- **Reason:** One command starts the same database on any machine and later matches what a server host runs. Major version pinned to 18 so the dev database does not change under us.
- **Closes open decision:** "Local dev database".

### D-007 — Postgres driver: postgres.js; migrations applied by our own script
- **Date:** 2026-10-19
- **Status:** Decided (within the P1 library approval "a Postgres driver")
- **Decision:** `postgres` (postgres.js) is the driver. `drizzle-kit generate` creates SQL migration files in `server/drizzle/` (committed to git); `pnpm db:migrate` (`src/db/migrate.ts`) applies them. We do not use `drizzle-kit push`, so every schema change is a reviewable migration file.
- **Reason:** postgres.js is small, ships its own types and works with Drizzle's migrator. Committed SQL migrations give a history of the children's-data schema.

### D-008 — Initial database schema (P1)
- **Date:** 2026-10-19
- **Status:** Decided (follows guide section 3; the choices below are mine and can be changed before launch)
- **Decisions:**
  1. **One parent per child record** (`children.parent_id`). Guide section 3 lists only 8 tables, so there is no parent-child join table. Donia confirmed (2026-10-19) that "both parents" is a later feature, to be shown in the app as a "coming soon" item (see D-010). When it is built, add a `child_guardians` table and migrate `children.parent_id` into it.
  2. **One driver per van, one van per driver** (`vans.driver_id` is unique). One active trip per van and one per driver (partial unique indexes).
  3. **Data minimisation:** `children` stores only name + links. No password column anywhere (login is Firebase OTP, D-003).
  4. **Phone numbers must be E.164** (`+923001234567`), enforced by the database.
  5. **History is protected:** `events` and `trips` rows use ON DELETE RESTRICT; `locations` are deleted with their trip. Deleting a user who still has children or trips is refused.
  6. **Locations** are de-duplicated by (trip, device time) so the offline queue can resend safely (P6), and `received_at` is indexed for the retention cleanup job.
  7. **NFC tags:** the chip UID is unique only while the tag is active, so a replaced/re-registered chip can be reused. The extra random token on the chip (guide section 5) is left for P5.
  8. Rules the database cannot check (e.g. "this user has role driver", "parent sees only their own child's van") are enforced in the API layer.
- **Reason:** Let the database itself refuse bad or unsafe data, as a second line of defence behind the server checks required by guide section 11.

### D-009 — App name: ASAP! (repo/slug: van-track)
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** The app is called **ASAP!** (display name shown to users). Technical slug / short name: **van-track**. The Android package name / iOS bundle ID is **not** decided yet (needs an owner part, e.g. `com.<owner>.vantrack`) — see "Still open".
- **Reason:** Donia's choice. A display name with "!" is fine for the app title; identifiers (package name, slug, repo) use plain lowercase letters.
- **Closes open decision:** "App name". `mobile/app.json` now has `name: "ASAP!"`, `slug: "van-track"`.

### D-010 — "Coming soon" features are shown in the app but not built yet
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** Features that are planned but outside the MVP appear in the app as visible "Coming soon" items (UI only, no backend). First one: **notifications for both parents** of a child. Further ideas can be added to this list as they come up.
- **Reason:** Keeps the MVP small (guide section 13) while showing users what is planned.
- **Note:** The "Coming soon" UI is built in P3 together with the first screens. Until then nothing changes in the database.

### D-011 — Phase 2 login: add Firebase phone OTP once schools agree and pay
- **Date:** 2026-10-20
- **Status:** Planned (by Donia) — not started
- **Decision:** After talking to schools and once they agree to pay, ASAP! gets an **app update that adds Firebase phone OTP login** (the method from D-003's original version). The schools' payment covers the SMS/verification cost. Until then the MVP uses admin-issued codes (D-003 amendment).
- **Trigger to start:** a school has agreed and paid. Before building, re-check Firebase's official pricing, plan (Blaze) and carrier-coverage pages, and decide which Firebase phone product to use.
- **Design rule from now on:** keep login behind one clear boundary in the backend, so a new method can be added next to the code login without changing the rest. Whichever method is used, the backend issues its own JWT with role, and `users.phone` stays the identity key. Both methods may exist side by side.
- **Reason:** Keeps the pilot free and simple while giving paying schools the more convenient, standard OTP login.

### D-012 — Multiple schools: one database, one app, `school_id` everywhere
- **Date:** 2026-10-20
- **Status:** Decided (by Donia). Schema change planned for the next P1 step — not built yet.
- **Decision:** ASAP! is sold first to one pilot school, then to more schools, with every school's data isolated from the others.
  1. **One database and one app** for all schools. A `schools` table is added now, and `school_id` goes on users, vans and children (trips, locations and events inherit it through the van).
  2. **The school is decided by the server, not the app:** after login the JWT carries the user's `school_id`; every query is limited to it. A `school_id` sent by the app is ignored.
  3. **Second safety layer:** PostgreSQL Row Level Security, so the database itself hides other schools' rows if the server code has a bug.
  4. **Isolation tests** prove that an admin/parent of school A cannot read or change school B's children, vans, trips or locations.
  5. **Per-school add-ons:** a `school_features` table (feature flags). A feature is on for the school that bought it, and shown as "coming soon" for the others. No separate code or app per school.
  6. **Per-school settings** (e.g. location-history retention days) live with the school.
  7. **Roles:** `parent`, `driver`, `school_admin` (own school only), `super_admin` (Donia, all schools).
  8. A big school that insists on its own server can later get a separate copy of the same code (not planned now).
- **Reason:** Cheapest and simplest for one developer, and isolation is cheaper to build in now than to add after launch.
- **Open details (to settle when the schema change is built):** whether a phone number may belong to two schools (parent with children in two schools); today `users.phone` is globally unique.

### D-013 — Hosting: Railway for the server; Vercel only for the admin panel
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** The backend (Fastify + Socket.io), PostgreSQL and Redis run on **Railway**, always on, so nothing depends on Donia's Mac being open. The pilot school gets the deployed version (HTTPS/WSS). Docker on the Mac stays only for local development. The **admin web panel** (P9, Next.js) is hosted on **Vercel**, as one panel that every school's admin logs into (each sees only their own school, D-012).
- **Why not Vercel for the backend:** Vercel Functions support WebSockets only in public beta, connections close after 300 s by default (up to 800 s on Pro), and shared state needs an external Redis. The Fastify + Socket.io design in the guide fits an always-on server better.
- **Not yet checked (do before deploying):** Railway's current monthly price (the guide's $5-10 is only an estimate) and which Railway region is closest to Pakistan.
- **Closes open decision:** "Hosting provider".

### D-014 — Android package name / iOS bundle ID: com.doniabatool.vantrack
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** `com.doniabatool.vantrack` for both Android and iOS. Set in `mobile/app.json`. It cannot be changed after the first Play Store release.
- **Used for:** Play Store identity, Firebase Android app registration, restricting the Google Maps key (package name + SHA-1).
- **Closes open decision:** "Android package name / iOS bundle ID".

### D-015 — Pilot data entry: seed script first, admin panel later (Option B)
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** For the pilot school, parents/children/drivers/vans are loaded with a seed script from a CSV/list, and login codes are issued by script. The admin web panel (Vercel, D-013) comes after the mobile MVP (P3) is working, instead of waiting until the end of P9.
- **Reason:** MVP first; the pilot has one school and ~30 parents; tracking must be stable before extra UI work. The panel will reuse the same database and admin APIs, so nothing is thrown away.
- **Local database port:** `54329` is used by a native Postgres on Donia's Mac, so the Docker DB uses `54330` (`POSTGRES_PORT` in `server/.env`). Verified 2026-10-20: migration applied and 31/31 DB integration tests pass.

### D-016 — Login code lifecycle
- **Date:** 2026-10-20
- **Status:** Decided (by Donia)
- **Decision:** The plain code is shown to the school admin only once, at creation. Only a hash is stored. Issuing a new code revokes the user's earlier unused code (one active code per user). Used/expired/revoked codes stay as hashed history with timestamps and issuer id (audit). A school admin can issue a new code for the same number (new phone) or change the number then issue a code, only for users of their own school. Changing the number or re-login can revoke old sessions and device tokens.
- **Reason:** Safe for children's data (guide section 11), simple for admins, auditable.

### D-017 — One phone number belongs to one school (default); school-picker login kept as a saved alternative
- **Date:** 2026-10-21
- **Status:** Decided (by Donia) - default now, alternative saved for later
- **Decision (now):** `users.phone` stays globally unique, so one number = one user = one school. The school comes from the JWT.
- **Saved alternative (switch only if needed):** one phone can belong to several schools (e.g. a parent with children in two schools). Needed changes: unique key becomes (school_id, phone) or a separate `persons` table + `school_memberships` (person_id, school_id, role); login asks "which school?" after the code check (or the code is tied to a school); JWT carries the chosen school_id; the app shows a school switcher. Isolation rules (school_id from JWT, Row Level Security) stay the same. Keep login code and JWT creation behind one function so this is a contained change.
- **Reason:** simplest and safest for the pilot; the alternative is documented so the move is cheap.

### D-018 — Payment: pilot = free trial + bank transfer/invoice; gateway later (admin web page only)
- **Date:** 2026-10-21
- **Status:** Decided (by Donia); one detail still open (see below)
- **Decision:** Each school gets a 1-month free trial. The trial end date lives on the server in the `schools` table (`trial_ends_at`, plus `plan_status`), so the app cannot change it. After the trial the school pays Donia outside the app (bank transfer or invoice at first). Donia then sets the school to active (script first, admin panel later).
- **What is shown after the trial ends:** only the school admin sees a message ("Trial ended, contact us to renew"). Parents see no payment message. There is no payment form, card entry or Subscribe button in the mobile app.
- **Later:** when there are many schools, a web payment page (JazzCash/Easypaisa/card via a Pakistani gateway) may be added to the admin web panel only, never to the mobile app. Gateway terms and fees must be checked on official pages at that time.
- **Reason:** the school (not the parent) is the customer; avoids Google Play billing rules for in-app digital subscriptions (checked 2026-10-21: the policy page did not state a business-to-business exemption, so re-check before P7); no gateway cost or integration work for the pilot.
- **Not used:** YOUPI PG repo (India UPI gateway, experimental, reads bank SMS/Gmail, "Commercial" licence) - unsuitable for Pakistan and for payment confirmation.
- **Unpaid after the trial:** see D-019 (grace period, option A).

### D-019 — Grace period after trial, and APK/code protection rules
- **Date:** 2026-10-21
- **Status:** Decided (by Donia)
- **Grace period (option A):** when a school's trial ends unpaid, tracking keeps working for a grace period (proposed 7 days, configurable per school) and only the school admin sees a warning. After the grace period, tracking is blocked by the server for that school. Parents see no payment message. The server checks `trial_ends_at`/`plan_status` on login and on trip/location APIs.
- **APK / code protection (cannot be made impossible to copy, only hard and pointless):**
  1. Everything of value stays on the server: login, authorization, school data, trial dates, ETA. The app ships no secrets (no DB password, JWT secret, FCM server key, admin keys).
  2. Release builds only (Hermes bytecode is the Expo default); never ship debug builds.
  3. Distribute the APK by invitation only (Firebase App Distribution), no public download link.
  4. The app is useless without an admin-issued login code, even if the APK is forwarded.
  5. Restrict the Google Maps key to the package name + SHA-1.
  6. Contract/NDA with each school forbidding copying or reverse engineering (Donia to get legal advice).
  7. Keep the GitHub repo private; `.env` and keystores never committed.
  8. Optional after P7, only with Donia's approval: Google Play Integrity check so the server can verify requests come from the genuine app.
- **Reason:** protects children's data and Donia's work without paid obfuscation tools.

---

## Still open

| Topic | Options so far | Needed by |
|---|---|---|
| Location history retention period | Guide §11 suggests about 30 days. | P2 — before location history is stored |
| Mobile navigation library | Guide §6 Phase 3 says React Navigation; Expo SDK 58's template guidance (`mobile/AGENTS.md`) recommends Expo Router, which is built on React Navigation. | P3 — before the first screens |
