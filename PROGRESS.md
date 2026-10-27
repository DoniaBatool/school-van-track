# PROGRESS — School Van Tracking App

**Last updated:** 2026-10-27 (P2)
**Overall:** ~30% done (1 of 10 phases complete: P1). P0: code skeleton done, your accounts (Google Cloud, Firebase) still pending. P2 live tracking is built and passing in the sandbox; the check on your Mac is next.
**Plan:** MVP first — one van, Android only. NFC only after tracking is stable (guide §13).

## Phases

| Phase | Scope | Status |
|---|---|---|
| P0 Setup | Repo with `mobile/` and `server/`, Google Cloud (Maps SDK + Geocoding, budget alert + key restrictions), Firebase project | 🔄 In progress |
| P1 Backend core | Schema + migrations (users, children, vans, trips, locations, nfc_tags, events, device_tokens), auth + roles + JWT, trip and location APIs | ✅ Done (2026-10-27; 142 DB tests passed on Donia's Mac) |
| P2 Live tracking | Redis latest position, Socket.io room per van with server-side authorization, location history | 🔄 In progress (built and tested in the sandbox; waiting for the check on Donia's Mac) |
| P3 Mobile MVP (Android) | Login + role routing, driver Start/End Trip with background location (foreground service), parent live map | ⏳ Not started |
| P4 Notifications + ETA | FCM, geofence "van nearby", cached reverse geocoding (area name), ETA, trip auto-timeout | ⏳ Not started |
| P5 NFC | Tag registration, board/alight logic, duplicate-tap handling, manual board/alight fallback | ⏳ Not started |
| P6 Testing + pilot | Real route, several Android brands, battery optimization, weak internet, offline location queue, 5–10 parent pilot | ⏳ Not started |
| P7 Android release | APK via Firebase App Distribution, then Play Closed Testing (privacy policy, data safety, background location declaration) | ⏳ Not started |
| P8 iOS | TestFlight, Info.plist location/NFC descriptions, reviewer demo accounts, account deletion | ⏳ Not started |
| P9 Admin panel (optional) | Web panel to manage children, parents, drivers, vans | ⏳ Not started |

## Now
P2 - Live tracking is built: Redis latest position, Socket.io (parents follow their own child's van, server-side authorization, re-checked every minute), hourly cleanup of old locations (per-school retention) and dead sessions. 314 tests pass in the sandbox including real Redis (2026-10-27). Donia: start Redis (`docker compose up -d`), `pnpm install`, `pnpm test:db` (expect 194 passed).

## Next
1. Close P2 after Donia's check; announce completion.
2. P3 Mobile MVP (Android): decide navigation library (React Navigation vs Expo Router), then login screen + role routing, driver Start/End Trip with background location, parent live map. Needs Google Cloud Maps key (Donia).
3. P4 Notifications + ETA (needs the Firebase project).

## Blocked / needs Donia

### Open decisions
- [x] **App name** — decided 2026-10-20: **ASAP!** (slug `van-track`, D-009).
- [x] **Android package name** — `com.doniabatool.vantrack` (D-014).
- [x] **Hosting** — Railway for server + DB; Vercel for the admin panel (D-013). Still to check before deploying: Railway's current price and nearest region.
- [x] **Multiple schools** — one database + `schools` table + `school_id` (D-012).
- [x] **Location history retention period** — decided 2026-10-22: 30 days, adjustable per school (D-021).
- [x] **Local dev database** — decided 2026-10-19: Docker (D-006).
- [ ] **Mobile navigation** — guide says React Navigation; Expo SDK 58 recommends Expo Router (built on React Navigation). Needed before P3.

### Accounts / keys to set up for P0
- [x] **GitHub** — private repo `school-van-track` created and pushed by Donia (2026-10-22). Nothing is committed or pushed by Claude unless Donia asks.
- [ ] **Google Cloud** (account already exists — Donia, 2026-10-19; the steps below are still to do)
  - [ ] Create a project and attach a billing account (a card is required even within free usage — guide §4).
  - [ ] Enable **Maps SDK for Android** and **Geocoding API** (Maps SDK for iOS later in P8; Routes/Directions API not needed until P4).
  - [ ] Set a **budget alert** and **per-API quota limits**.
  - [ ] Create the Maps API key and restrict it to the Android package name + SHA-1. (The SHA-1 comes from the first EAS build's signing key, so the restriction is completed then.)
  - [ ] Check the current Google Maps Platform pricing page — the guide's figures are estimates.
- [ ] **Firebase**
  - [ ] Create a Firebase project (can use the same Google Cloud project).
  - ~~Authentication → Phone sign-in~~ — not needed for the MVP (D-003 amendment). Only do this later, when schools agree and pay (D-011).
  - [ ] Register the Android app (needs the package name from the app-name decision).
  - [ ] Cloud Messaging (push notifications) is what Firebase is used for in the MVP; it is needed from P4.
- [ ] **Secrets rule:** keep every key in `.env` / local secret files only — never paste keys, passwords or service-account files into chat or the repo.

## Reminders
- Back up the Android keystore as soon as the first EAS build creates it (P3).

## Session log

| Date | What was built | Tests | What's left |
|---|---|---|---|
| 2026-10-18 | Read the guide fully. Created `SYSTEM_BUILD_GUIDE.md` (exact copy of the guide), `PROGRESS.md`, `CLAUDE.md`, `README.md`, `DECISIONS.md` (D-001 Fastify, D-002 Drizzle, D-003 Firebase phone OTP with no self-signup). No app code, no commits. | n/a — no code yet | P0: accounts above, app name, repo scaffold |
| 2026-10-19 | Updated `SYSTEM_BUILD_GUIDE.md` §2 + §6 Phase 2 to match D-001–D-003 (update log added). Recorded D-004 (Expo SDK 58, TypeScript 6.0, pnpm, tsx, vitest — approved) and D-005 (two independent packages). Local `git init` + root `.gitignore`. Built `server/` skeleton: env validation, `GET /health`, safe error handler (no 5xx details leaked), 64 KB body limit, graceful shutdown. Built `mobile/` from Expo SDK 58 blank-typescript template (placeholder name/slug, no package name yet). | ✅ Server 21/21 vitest passing; server typecheck + build OK; `pnpm start`/`pnpm dev` serve `/health`. Mobile: typecheck OK, expo-doctor 18/20 (2 need network to exp.host), Android JS bundle exports OK. Mobile has no test runner yet. | P0 accounts + app name; local dev DB choice; P1 library approvals |
| 2026-10-19 (evening) | Recorded P1 library approval. Added `docker-compose.yml` (Postgres 18, localhost only, test DB auto-created). Added Drizzle schema for the 8 tables with database-level safety constraints, generated migration `0000_initial_schema.sql`, `src/db/client.ts`, `src/db/migrate.ts`, `drizzle.config.ts`, scripts `db:generate` / `db:migrate` / `test:db`. Recorded D-006, D-007, D-008. | Offline: 46/46 passing (25 schema tests added), typecheck OK. Database integration tests: 31 written, **not yet run** (no Postgres in Claude's environment) — guard refusing a non-`_test` database was verified. | Donia runs the DB check; then admin seed, auth, trip/location APIs |
| 2026-10-20 | App name decided: ASAP! (D-009); `mobile/app.json` name/slug updated. "Both parents" confirmed as a later "coming soon" feature (D-010); schema unchanged. | No code change besides app.json (not covered by tests) | DB check by Donia; Android package name; Firebase project |
| 2026-10-20 (noon) | Login changed to admin-issued one-time code, no SMS (D-003 amendment); Firebase phone OTP planned as a later paid update (D-011). Guide §2/§6/§10 updated. Added open decision: multiple schools. Local DB: Docker port conflicts with Donia's other containers (5432, 5433 in use) → use port 54329. | Docs only, no code change | Donia: finish DB check on port 54329; answer multi-school + package name; then add `login_codes` table + admin seed |
| 2026-10-20 (evening) | Decided: multi-school design (D-012), Railway + Vercel hosting (D-013), package name com.doniabatool.vantrack (D-014, set in `mobile/app.json`). Guide §2 Hosting row updated. Schema change (schools, school_features, login_codes, school_id) planned, not built. | No code change | Donia: DB check result; OK on admin-panel flow; then schema change |
| 2026-10-20 (night) | Decided option B: seed script for the pilot, admin panel after P3 (D-015); login code lifecycle (D-016). Docker DB moved to port 54330 because a native Postgres uses 54329. | Migration applied; DB integration tests 31/31 pass on Donia's Mac; 46 offline pass | Multi-school migration, seed script, auth |
| 2026-10-21 | D-017: one phone = one school for now; school-picker login saved as alternative. Checked Google Play fees/payout for Pakistan (answered in chat, nothing built). | Docs only | Multi-school migration, seed script, auth |
| 2026-10-21 (later) | D-018 payment decision (trial + bank transfer; gateway later on admin web page). Reviewed YOUPI PG repo: not suitable (India UPI, experimental). | Docs only | Multi-school migration (grace period decided in D-019) |
| 2026-10-21 (afternoon) | D-019: grace period option A (7 days, per school) and APK/code protection rules saved; guide section 11 updated. | Docs only | Multi-school migration: schools (trial_ends_at, plan_status, grace_days), school_features, login_codes, school_id, RLS, tests |
| 2026-10-22 | Multi-school migration 0001 built (D-020): schools, school_features, login_codes, school_id, composite FKs, triggers, Row Level Security, roles school_admin/super_admin. | 64/64 DB tests pass on PostgreSQL 18.6 (sandbox engine, run twice); 37 schema tests; typecheck OK; full offline suite 58 pass. Not yet run on Donia's Mac | Donia runs `pnpm db:migrate` + `pnpm test:db`; then seed script + auth |
| 2026-10-22 (later) | DB check passed on Donia's Mac (64/64). D-021: location history kept 30 days, adjustable per school; guide section 11 updated. | 64/64 DB tests pass on Mac | Seed script, then auth |
| 2026-10-22 (evening) | Seed script built (D-022): CSV -> school, super admin, drivers, vans, parents, children, hashed login codes + WhatsApp links. `.env` got LOGIN_CODE_PEPPER (generated, not shown) and super admin phone/name. | 74/74 DB tests (sandbox, run twice), 90 offline tests, typecheck OK, CLI run end to end. Not yet run on Donia's Mac | Donia: `pnpm test:db`, then real CSV dry run; then login API |
| 2026-10-22 (night) | 74/74 DB tests pass on Donia's Mac. Added rule to CLAUDE.md: announce phase completion in chat with a ready-to-paste next-session message. | 74/74 on Mac | Login API, trip/location APIs |
| 2026-10-26 | Login API built (D-023): `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `GET /me`; `jose` JWT + hashed refresh tokens in new table `auth_sessions` (migration 0002); wrong-code lockout (10), per-phone and per-IP rate limits, helmet; trial/grace/blocked check at login and on every request; `withSchool` helper for per-request school scoping. `.env` got `JWT_SECRET` (generated, not shown). Bug found by tests and fixed: the auth decorator was hidden by Fastify encapsulation, so `/me` would have run without a login check. | 229 tests pass in the sandbox (109 DB tests incl. 35 new login tests, 120 offline), typecheck OK. Not yet run on Donia's Mac | Donia: `pnpm install`, `pnpm db:migrate`, `pnpm test:db`; then trip/location APIs |
| 2026-10-27 | Trip, location and parent-view APIs built (D-024): `/trips/start`, `/trips/end`, `/trips/active`, `/locations` (batch of 1-50, duplicates skipped, bad clocks ignored), `/children`, `/children/:id/location` (only during an active trip, only own child). All through `withSchool`; per-session rate limits. | 262 tests pass in the sandbox (142 DB tests incl. 33 new, 120 offline), typecheck OK. Not yet run on Donia's Mac | Donia: `pnpm test:db`; then P1 close-out and P2 |
| 2026-10-27 (P2) | P1 closed (142 DB tests passed on the Mac; committed and pushed). P2 built (D-025): `RedisPositionStore` + memory fallback, Socket.io hub (`follow`/`unfollow`, `trip:started`, `position`, `trip:ended`), session and child re-check every minute, hourly retention job (`purgeOldLocations`, `purgeDeadSessions`), Redis in docker-compose (port 54331). Test lesson: a first version of the "nothing arrived" tests could not fail (events arrived before the check started); rewritten to record events from connect time and proven with a deliberate bug. | 314 tests pass in the sandbox (194 DB/Redis-backed, 120 offline), typecheck OK. Not yet run on Donia's Mac | Donia: `docker compose up -d`, `pnpm install`, `pnpm test:db`; then P2 close-out and P3 |
