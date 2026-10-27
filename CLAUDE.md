# CLAUDE.md — ASAP! (van-track) School Van Tracking App

One React Native (Expo) app with role-based screens for parents and drivers: live GPS tracking, NFC board/alight check-ins, push notifications and ETA, backed by a Node.js (Fastify) + Socket.io server.

## Start of every session
1. Load `/project-workflow`.
2. Read `PROGRESS.md` and tell Donia in 3–4 lines (Roman Urdu) where we are and what's next.
3. Read `SYSTEM_BUILD_GUIDE.md` before any work, and `DECISIONS.md` before any tech choice.

## Project rules

### Source of truth
- `SYSTEM_BUILD_GUIDE.md` is the single source of truth. Never contradict it; if something must change, tell Donia first.
- Every decision goes into `DECISIONS.md` with date and reason.
- Decided: Fastify (backend), Drizzle (ORM), no self-signup, login = phone number + admin-issued one-time code, backend issues its own JWT with role (D-003 amended 2026-10-20); Firebase only for FCM push; Firebase phone OTP is a planned Phase 2 update once schools pay (D-011). Decided: Docker Postgres 18 for local dev (D-006), postgres.js driver (D-007), initial schema (D-008). App name: ASAP! / slug van-track (D-009). Planned-but-later features appear as "Coming soon" items in the app (D-010). Multi-school: one database, `schools` table + `school_id`, Row Level Security, feature flags (D-012). Hosting: Railway for server/DB/Redis, Vercel for the admin panel (D-013). Package name com.doniabatool.vantrack (D-014). Open: location history retention period (per-school setting), mobile navigation library, whether a phone number may belong to two schools.

### Skills
- `/project-workflow` — start of every session and before any new feature or tech decision.
- `/ui-ux-pro-max` — before building or changing any mobile screen or component.
- `/shadcn-ui-blocks` — ONLY for the optional admin web panel (P9). It is web-only, not React Native.
- `/auto-eval` — after every code change: write/update tests, run the full suite, report results.
- Same multi-step task repeated 2–3 times → propose a new skill with `/skill-creator` and explain why.

### Phases
P0 Setup · P1 Backend core · P2 Live tracking · P3 Mobile MVP (Android) · P4 Notifications + ETA · P5 NFC · P6 Testing + pilot · P7 Android release · P8 iOS · P9 Admin panel (optional). Details and status in `PROGRESS.md`.
- Work one phase at a time. MVP first (one van, Android only). NFC only after tracking is stable.
- At the end of every step: update `PROGRESS.md` before saying it's done.

#### When a phase is finished (Donia's request, 2026-10-22)
As soon as the last step of a phase is done and its tests pass, tell Donia in the chat, in simple Roman Urdu, before anything else:
1. "Phase Px complete" with what was built and the test result (including anything only Donia can verify on her Mac or phone).
2. What she must do herself before the next phase (accounts, keys, devices), copied from "Blocked / needs Donia" in `PROGRESS.md`.
3. A ready-to-paste first message for a new session, in this form: `Phase Px+1 shuru karo: <phase name>. PROGRESS.md aur DECISIONS.md padho, 3-4 line mein batao hum kahan hain, phir /project-workflow chalao.`
Then mark the phase done in `PROGRESS.md` (table, overall %, session log). Nothing needs to be added to the Claude Project instructions: new sessions read `CLAUDE.md` and `PROGRESS.md` first.

### Build rules
- Follow the guide's stack (§2) and architecture (§3). No new libraries, paid services or stack changes without asking Donia (e.g. the paid Transistorsoft location library needs approval).
- Children's data (guide §11) — non-negotiable:
  - authorization checked on the server, not only in the app;
  - a parent sees only their own child's van;
  - location visible only during an active trip;
  - location history auto-deleted after the agreed retention period;
  - HTTPS/WSS only; hashed passwords (if any password is ever introduced);
  - rate limiting and input validation on every endpoint.
- Google Maps cost control: reverse geocoding and ETA only on the server, always cached, only when the van moves a meaningful distance. Never call Maps APIs from each parent's app.
- Secrets: never in code, commits or chat. `.env` only (gitignored); keep `.env.example` updated without values. Restrict the Maps key to package name + SHA-1. Remind Donia to back up the Android keystore.
- Don't commit or push unless Donia asks. Suggest a short commit message when a step is finished.
- Don't invent prices, limits or store policies — check the official page and say when a figure is an estimate.
- Explain things to Donia in simple Roman Urdu; code, comments and documents in English.
- Unclear requirement → ask one short question instead of guessing.

### Docs rule
Whenever a new `.md`, `.pdf` or other document file is created, immediately add a row to the **File index** below AND to the **Docs index** in `README.md` (path | what it contains | when to use it). Update the row if a file's purpose changes.

## Environment notes
- Claude runs commands in a Linux (ARM) VM with this folder mounted; pnpm is at `$HOME/.local/bin` there (`export PATH="$HOME/.local/bin:$PATH"`).
- No Docker/Postgres in Claude's VM: database integration tests (`pnpm test:db`) can only be run by Donia on her Mac. Say so honestly in test reports.
- Delete permission for the folder resets between turns; ask again (once) when pnpm needs to replace packages.
- `expo export` needs `--no-bytecode` in that VM (the bundled Hermes compiler is x86-only). expo-doctor's 2 online checks fail there because `exp.host` is not reachable — not a project problem.
- pnpm in the VM keeps its package store in `.pnpm-store/` at the repo root (gitignored).
- `node_modules` installed by the VM are Linux builds; on Donia's Mac run `rm -rf node_modules && pnpm install` in each package first.

## File index

| Path | What it contains | When to use it |
|---|---|---|
| `SYSTEM_BUILD_GUIDE.md` | Working copy of the master guide: features, stack, architecture, Maps costs, NFC, roadmap, release methods, security | Before any work; whenever a choice might contradict the plan. Keep it updated here. |
| `School_Van_Tracking_App_Guide.md` | Original guide as provided by Donia | Reference only — updates go to `SYSTEM_BUILD_GUIDE.md` |
| `PROGRESS.md` | Phase table + % done, Now / Next, Blocked / needs Donia, session log | Start and end of every session; after every step |
| `DECISIONS.md` | All decisions with date and reason, plus still-open decisions | Before any tech/product choice; after every decision |
| `CLAUDE.md` | Rules for Claude + this file index | Every session |
| `README.md` | Project overview, stack, setup and how to run, Docs index | Onboarding; kept current after significant changes |
| `mobile/AGENTS.md` | Expo's own guidance for AI agents (from the SDK 58 template): check versioned Expo docs, use `npx expo install`, never edit generated `android/`/`ios/` | Before any change in `mobile/` |
| `server/seed/example.csv` | Example CSV (fake data) for the seed script: one row per child with parent, van and driver columns | Template for loading a school; real files are `*.local.csv` and never committed |

---

## ⚙️ DONIA'S WORKING STYLE — Follow These Rules Always

### 1. After Every Feature → Run Auto-Eval
> ⚠️ Har module/feature complete hone ke baad `/auto-eval` skill ZAROOR run karo. No exceptions.

### 2. Repeated Pattern → Create Skill
> Agar koi kaam 2+ bar repeat ho raha ho, immediately `/skill-creator` use karo aur ek reusable skill banao.

### 3. README.md Auto-Update — Har Change Ke Baad
> Har significant feature, fix, ya architecture change ke baad README.md update karo.
> Keep current: Setup instructions · Architecture · API endpoints · How to run · Dependencies

### 4. UI Stack — Always Use These Together
> ⚠️ UI se related koi bhi kaam — ek component bhi — toh ye SAARI 7 skills load karo pehle:
> `/cinematic-ui` · `/css-scroll-effects` · `/josh-comeau-ui` · `/lets-scroll`
> `/ui-motion-craft` · `/ui-ux-pro-max` · `/shadcn-ui-blocks`
>
> **Project override (this project):** the mobile app is React Native, not web. For mobile screens/components load `/ui-ux-pro-max`; `/shadcn-ui-blocks` is used ONLY for the optional admin web panel (P9). The web-only skills apply only to that panel.

### 5. Always Use Latest Tech Stack
> Before choosing any library: WebSearch first.
> Search: "latest [framework] 2026 best practices" — never assume training data is current.
>
> **Project note:** the stack is fixed by the guide (§2) and `DECISIONS.md`; search is for current stable versions and best practices. Any new library still needs Donia's approval.

### 6. Skill vs Plugin vs MCP
> - Skill: reusable instructions, no external API
> - Plugin: bundle of skills + MCPs for a whole domain
> - MCP: calls an external service/API/filesystem
