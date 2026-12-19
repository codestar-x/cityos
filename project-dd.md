# CityOS (9jaLive) — Project Deep-Dive & Developer Guide

> **Purpose:** Complete technical reference for AI agents and developers to understand the CityOS / 9jaLive codebase, architecture, database layer, auth, verticals, and operational conventions before making changes.

---

## 1. What This Project Is

**CityOS** (branded **9jaLive**) is a hyperlocal city operating system built as a modular monolith. It connects residents, local businesses, and institutions through a shared core infrastructure (Identity, Organizations, Locations, Wallets/Ledger, Payments, Assets, Microsites) and multiple industry-specific verticals:

- **Resident Super-App (`app/(resident)/`)**:
  - **CityMart / Shop** (`/market`, `/product/[id]`, `/checkout`, `/orders`)
  - **CityFood** (`/food`)
  - **CityServices** (`/services`, `/service/[id]`)
  - **CityJobs** (`/jobs`)
  - **CityEvents** (`/events`)
  - **CityStays** (`/stay`)
  - **CityDrive / Logistics** (`/drive`, `/courier`)
  - **CityFeed / Community** (`/feed`, `/community`, `/news`)
  - **CityPay / Wallet** (`/wallet`, `/pay`, `/bills`)
- **Business Operational Suites (`app/business/`, `app/(admin)/`, `app/admin/`)**:
  - **ShopOS** (`/business/shopos`, `/workspaces/shopos/[orgId]`) — Retail POS, inventory, online orders
  - **RestaurantOS** (`/business/restaurantos`, `/workspaces/restaurantos/[orgId]`) — Menu, KDS, tables
  - **HotelOS** (`/business/hotelos`, `/hotel/manager`) — Rooms, reservations, folios, housekeeping
  - **LogisticsOS** (`/business/logisticsos`) — Fleet dispatch, driver onboarding, POD
  - **SchoolOS** (`/business/schoolos`, `/school/admin`) — Students, enrolments, syllabus, notices
- **Platform Admin (`app/(hq)/hq/`)**:
  - **HQ Command** (`/hq`) — System-wide governance, vertical master switch (`/hq/verticals`), managed businesses, orders, tenants, users, fleet, ledger.

---

## 2. Tech Stack & Key Commands

- **Framework:** Next.js 15 (App Router), React 19, TypeScript 5.9 (strict)
- **Styling:** Tailwind CSS v4
- **Database & ORM:** PostgreSQL (Supabase) + **Prisma 8 (Prisma Next)** via `db.orm.public.*`
- **Authentication:** NextAuth.js v4 (`strategy: "jwt"`)
- **Integrations:** `@google/genai` (Gemini 2.5 Flash & embeddings), Pusher (real-time), Resend (email), AWS S3 (assets), Paystack / Monnify (payments), MapLibre GL (maps)

### Common Commands (`package.json`)
```bash
npm run dev              # Start Next.js dev server (http://localhost:3000)
npm run build            # Production build
npm run lint             # ESLint
npm run test             # Native Node test runner (tsx --test lib/*.test.ts)
npm run test:integration # Integration tests (tsx --test lib/*.integration.test.ts)
npm run contract:emit    # Regenerate src/prisma/contract.json & contract.d.ts after editing contract.prisma
```

---

## 3. Repository Structure

```text
├── app/
│   ├── (resident)/      # Resident-facing pages (/, /market, /feed, /profile, /checkout, etc.)
│   ├── (hq)/hq/         # System Admin HQ Command (/hq, /hq/verticals, /hq/tenants, etc.)
│   ├── (admin)/         # School & admin portals
│   ├── admin/           # Legacy/vertical admin routes
│   ├── business/        # Business registration & OS dashboards
│   ├── actions/         # Next.js Server Actions (commerce, auth, newsfeed, org, onboarding, payment)
│   ├── api/             # Route handlers (NextAuth [...nextauth], webhooks, assets, etc.)
│   ├── login/           # Login page & LoginForm
│   ├── register/        # Registration page & RegisterForm
│   └── welcome/         # Post-signup 2-step onboarding wizard
├── components/
│   ├── cityos/          # Shared & resident UI components (CityMarket, CityFeed, CreatePost, etc.)
│   ├── shell/           # ResidentShell (navigation, city picker, cart/notifications)
│   ├── hq/              # HQ admin components
│   ├── retail/          # ShopOS / retail components
│   └── ui/              # Shared UI primitives
├── lib/
│   ├── actions/         # Core server actions (tenant.ts, verticals-config.ts, business.ts, etc.)
│   ├── auth.ts          # NextAuth configuration (Google OAuth + Credentials)
│   ├── identity.ts      # Canonical Person & PersonIdentifier resolution
│   ├── rbac.ts          # Server-side role guards (requireSystemAdmin, etc.)
│   ├── password.ts      # scrypt password hashing & timing-safe verification
│   ├── verticals-constants.ts # Pilot & vertical feature flags
│   ├── city-areas.ts    # Canonical Calabar neighborhood zones
│   ├── mapping/         # Distance, routing, Calabar coverage
│   └── voice/           # Gemini-powered voice assistant tools & planner
├── src/prisma/
│   ├── contract.prisma  # CANONICAL database schema (source of truth)
│   ├── contract.json    # Generated runtime IR (do not edit)
│   ├── contract.d.ts    # Generated TypeScript types (do not edit)
│   └── db.ts            # Prisma 8 Postgres runtime client
├── prisma.config.ts     # Prisma Next CLI config
├── middleware.ts        # Subdomain routing, protected prefixes, onboarding redirect
├── scripts/             # Seeders, image syncs, and operational scripts
└── docs/                # Architecture, data-architecture, security, ledger, payments docs
```

---

## 4. Database & Prisma 8 Rules

- **Schema Source of Truth:** `src/prisma/contract.prisma`. Never edit `contract.json` or `contract.d.ts` by hand; run `npm run contract:emit` after schema changes.
- **Runtime Client (`src/prisma/db.ts`):**
  - Uses `postgres<Contract>({ contractJson, url: process.env['DATABASE_URL']!, extensions: [pgvector], verifyMarker: false })`.
  - `verifyMarker: false` is set intentionally: Prisma 8 caches a rejected `verifyMarkerPromise` for the lifetime of the process/lambda, so a single transient connection timeout would otherwise break all subsequent queries with `CONTRACT.MARKER_READ_FAILED`.
- **Supabase Pooler Ports:**
  - `DATABASE_URL` in serverless/production (Vercel) should use the **transaction-mode pooler** on port **`6543`** (`?pgbouncer=true`) to avoid hitting session-mode `max clients reached` (`EMAXCONNSESSION`).
  - `DIRECT_URL` uses the **session-mode pooler** on port **`5432`** for migrations/DDL.

---

## 5. Canonical Identity, Auth & Tenancy

### Identity & Auth (`lib/auth.ts`, `lib/identity.ts`, `app/actions/auth.ts`)
- **Person**: Universal human identity.
- **PersonIdentifier**: Maps `EMAIL` and `PHONE` (`normalizedValue`) to `personId`.
- **Account**: Stores `passwordHash` (scrypt) and `isActive`. OAuth-first users have `Account` without `passwordHash`.
- **ResidentProfile**: Stores `onboardingComplete`, `phone`, `avatarUrl`, `interests`, `defaultDeliveryAddress`.
- **Auth Providers**:
  - `CredentialsProvider`: Email or phone + password.
  - `GoogleProvider`: Enabled when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are configured. Callback URI is `<NEXTAUTH_URL>/api/auth/callback/google`.
- **Onboarding Gate (`middleware.ts`)**: Signed-in users with `onboardingComplete === false` are redirected to `/welcome` (except on `/welcome`, `/profile`, `/business`, `/api/`, etc.).
- **Security Rule**: Actor identity is always derived from `getServerSession(authOptions)`. Never trust client-supplied `userId`, `personId`, or `cashierId`.

### Tenancy & RBAC (`lib/actions/tenant.ts`, `lib/rbac.ts`)
- **Organization**: Primary tenant boundary (`RETAIL`, `RESTAURANT`, `SERVICES`, `SCHOOL`, `HOTEL`, `HEALTHCARE`, `EVENT_ORGANIZER`, `LOGISTICS`, etc.).
- **Membership & MembershipRole**: Links `Person` to `Organization` with `OrgRole` (`OWNER`, `MANAGER`, `STAFF`, `ADMIN`, etc.).
- **Location**: Physical branches of an `Organization` bound to a `City`.
- Always validate org access with `requireMembership(organizationId)` and admin access with `requireSystemAdmin()`.

---

## 6. Verticals & Pilot Mode (`lib/verticals-constants.ts`)

Platform verticals (`jobs`, `houses`, `shops`, `food`, `services`, `events`, `citypay`) are governed by:
1. Database override in `DiscoveryListing` (`slug: 'platform-verticals-config'`), managed via `/hq/verticals`.
2. Static fallback in `lib/verticals-constants.ts`:
   - `PILOT_SHOP_ONLY_MODE = true` (when `true`, `/` renders `<CityMarket />` directly and non-shop verticals show `<VerticalPausedNotice />`).
   - `BUSINESS_CREATION_ENABLED = false` (pauses `/create`).

---

## 7. Coding & Security Conventions (`AGENTS.md`)

- **Smallest Correct Change:** Do not refactor unrelated files or verticals.
- **Server Authority:** Calculate all financial totals, inventory deductions, and authorization checks on the server.
- **Transactions & Concurrency:** Multi-step mutations must use `db.transaction()`. Assert stock/balance constraints inside the transaction.
- **Strict TypeScript:** Do not suppress errors with `@ts-ignore` or `as any`.
- **Validation:** Run `npm run test` and `npm run build` after changes.

---

## 8. Environment Variables & Git Remotes

- **`.env`** (gitignored): Holds `DATABASE_URL`, `DIRECT_URL`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- **Templates:** `.env.example`, `.env.staging.example`, `.env.test.example`.
- **Additional Production Vars:** `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_APEX_DOMAIN`, `PAYSTACK_SECRET_KEY`, `MONNIFY_*`, `GEMINI_API_KEY`, `ASSEMBLYAI_API_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_BUCKET_NAME`, `PUSHER_*`, `WHATSAPP_*`, `TERMII_*`.
- **Git Remotes:**
  - `origin`: `https://github.com/gocreativeglobal-max/cityos.git` (`main`)
  - `codestar`: `https://github.com/codestar-x/cityos.git` (`main`)
  - `cityconnect`: `https://github.com/divine-create/cityconnect.git` (`master`)
