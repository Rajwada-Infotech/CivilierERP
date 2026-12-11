<div align="center">

# CivilierERP

**One system for the whole life of a construction company —
from the first land enquiry to the last flat handed over.**

Built by [Rajwada Infotech](https://rajwadainfotech.com), Kolkata.

[![Status](https://img.shields.io/badge/status-in%20active%20development-orange)](#where-things-stand)
[![License](https://img.shields.io/badge/license-proprietary-red)](#license)
[![Web](https://img.shields.io/badge/web-React%2018%20%C2%B7%20Vite%208%20%C2%B7%20TypeScript-1f6feb)](#under-the-hood)
[![API](https://img.shields.io/badge/api-Node%2024%20%C2%B7%20Express%205%20%C2%B7%20SQL%20Server-2ea44f)](#under-the-hood)
[![Mobile](https://img.shields.io/badge/mobile-10%20Expo%20apps-6f42c1)](#ten-apps-in-the-field)

</div>

---

Construction firms usually run on a patchwork: a spreadsheet for the BOQ, a ledger package for accounts, WhatsApp
for site progress, a drawer of paper for land deeds. CivilierERP replaces the patchwork with one database, one set of
approvals and one audit trail — on the web for the office, and on ten purpose-built mobile apps for the people on
site, at the gate and in the field.

## What it runs

| | |
|---|---|
| **Land & Legal** | Land enquiries raised under a project, deed-registry searches office by office and year by year, title chains, due diligence, two-level deed approval, registration with instalment payments, and post-registration mutation and tax. Every list is a Setup master, so it adapts to any state's registration offices. |
| **Engineering & Civil Work DPR** | BOQs, work orders and work done; floor, flat and room masters; work allocation drawn on blueprints; daily activity reporting with photos, checkpoints and quality checks. |
| **Material** | Requests, quotations with an L1 chart, purchase orders, GRN, issues and returns, stock and transfers, debit notes, vehicle in/out, expense booking. |
| **Finance** | Invoices, payments and receipts, on-account adjustments, fund transfers, bank reconciliation, journal vouchers, trial balance, balance sheet, P&L and year-end close. |
| **CRM & Sales** | Leads and campaigns, applications, bookings, agreements and legal milestones, project auto-setup, and a portal for customers to follow their own flat. |
| **People** | Employees, attendance with GPS punches and week-offs, payroll, and an employee self-service app. |
| **Everything around it** | Follow-up tasks, loans, fixed assets, maintenance and service tickets, security and intercom, supplier and customer portals, reports and dashboards. |

Behind all of it sit the same few rules: role and page rights checked on the server for every request, multi-level
approvals that move documents from Draft to Pending to Approved or Rejected, document numbers issued per financial
year, and an activity log of who did what, from which device.

## Under the hood

```
   Web app (React + Vite)          10 mobile apps (Expo / React Native)
              \                                  /
               \      REST  +  Socket.IO        /
                ▼                              ▼
              Express API  ·  background worker  (Node 24)
                   │                         │
            SQL Server                     Redis
     (all business data,           (cache, rate limits,
      numbered migrations)          token blacklist)
```

| Layer | Built with |
|---|---|
| Web | React 18, TypeScript, Vite 8, Tailwind CSS, shadcn/ui (Radix), TanStack Query and Table |
| API | Node 24, Express 5, Socket.IO for live updates, a separate worker for scheduled jobs |
| Data | Microsoft SQL Server through `mssql`, schema changes as numbered SQL migrations (umzug) |
| Cache | Redis via `ioredis` — caching, rate limiting, signed-out tokens |
| Mobile | Expo SDK 58, built with EAS |
| Quality | Vitest for the web app, Jest for the API, CodeQL and Snyk in CI |
| Delivery | Docker Compose, Nginx with Let's Encrypt, GitHub Actions |

The web app follows one visual language — the **drawing sheet**: ink on paper, ruled boxes, square corners — in five
themes (Dark, Light, Glass, BW and Sage). [docs/DESIGN.md](docs/DESIGN.md) is the guide for any new page.

## Up and running in five minutes

You need **Node 24** (see `.nvmrc`), **SQL Server 2019+** and **Redis 7+**. Docker covers the last two if you'd
rather not install them.

```bash
git clone https://github.com/Rajwada-Infotech/CivilierERP.git
cd CivilierERP

npm install                     # the web app
npm --prefix backend install    # the API

cp .env.example .env                    # web: VITE_ variables only, nothing secret
cp backend/.env.example backend/.env    # API: database, Redis, JWT — never commit this

npm --prefix backend run migrate        # bring the database schema up to date
npm run dev:all                         # web on :8080, API on :5001
```

The web dev server proxies `/api` to the backend and waits out backend restarts instead of failing, so you can pull
and keep working. Prefer containers? `docker compose up --build` starts the API, SQL Server, Redis and Nginx together.

> Anything in the root `.env` is baked into the browser bundle. Secrets belong in `backend/.env` only.

### The commands you'll actually use

| Command | What it does |
|---|---|
| `npm run dev:all` | Web and API together, with hot reload |
| `npm run typecheck` · `npm run lint` | TypeScript and ESLint for the web app |
| `npm test` · `npm --prefix backend test` | Vitest for the web app, Jest for the API |
| `npm --prefix backend run migrate:status` | Which migrations are applied and which are pending |
| `npm --prefix backend run migrate:next` | The next free migration number, before you write one |
| `npm run build` | Production build of the web app |

## Ten apps in the field

Every app lives under `mobile/`, talks to the same API and is built and published on its own.

| Folder | App | For |
|---|---|---|
| `mobile/admin` | CivilierERP Admin | Approvals and administration on the go |
| `mobile/finance-material` | CivilierERP | Requests, POs, GRN and vehicle in/out |
| `mobile/cwd` | Civilier Work DPR | Allocation, transfer and daily site reporting |
| `mobile/crm` | Civilier CRM | The sales and CRM team |
| `mobile/maintenance` | Civilier Home | Customers: their flat, payments and service requests |
| `mobile/employee` | Employee Portal | Attendance, week-offs and leave |
| `mobile/follow-up` | Civilier Follow-Up | Tasks and recurring updates |
| `mobile/fixed-asset` | Civilier Fixed Asset | Asset register and tagging |
| `mobile/security-intercom` | Civilier Security | Guards, security admins and residents |
| `mobile/supplier` | CivilierERP Supplier | Vendors: their orders and deliveries |

```bash
cd mobile/cwd && npm install && npx expo start
```

Android builds come from EAS (`eas.json` in each app); `scripts/deploy-mobile-apks.sh` builds the set and the
releases are offered from the web app's *Download Android App* page.

## Finding your way around

```
CivilierERP/
├── src/                 the web app
│   ├── pages/           one folder per module — finance, material, legal, civilworkdpr, CRM, hrpayroll …
│   ├── components/      shared UI: the sheet, data tables, dialogs, layout
│   ├── api/             typed clients for every backend route
│   └── lib/ · hooks/    helpers shared across pages
├── backend/             the API
│   ├── routes/          one file per area, mounted under /api
│   ├── services/        the business logic routes share
│   ├── middleware/      auth, page rights, rate limits, activity audit
│   ├── migrations/      numbered SQL, applied in order by migrate.js
│   ├── worker.js        scheduled jobs: task periods and reminders, legal overdue alerts
│   └── test/            Jest
├── mobile/              the ten Expo apps
├── docs/                deployment, design guide, audit reports
└── docker-compose.yml   the full stack, with nginx.conf
```

## Working on it

- **Branch from `dev`**, keep one concern per change, and say in the commit what now works — not what you touched.
- **Every schema change is a migration.** Take the next number from `migrate:next`, make the script safe to run
  twice, and never edit one that has already shipped.
- **Rights are enforced on the server.** Hiding a button is not access control; check the page right in the route.
- **No secrets in the repo**, in logs or in screenshots. `.env.example` files hold placeholders only.
- **Production ships from `main`** through GitHub Actions; [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) walks through
  the servers, releases and smoke tests.

## Where things stand

CivilierERP is in active development and in daily use, with modules moving onto the drawing-sheet design one at a
time. Expect the web app and API to change weekly; database changes always arrive as migrations.

## Security

Found a vulnerability? Please don't open an issue. Write to **info@rajwadainfotech.com** with what you found, how to
reproduce it and what it exposes, and we'll coordinate a fix before anything is made public. See
[SECURITY.md](SECURITY.md).

## Contact

**Rajwada Infotech** · [rajwadainfotech.com](https://rajwadainfotech.com) · info@rajwadainfotech.com · +91 98314 06285
Windsor Greens Apartment, 26 Mahamaya Mandir Road, Mahamayatala, Kolkata 700084, West Bengal, India

## License

Proprietary. Copyright Rajwada Infotech, all rights reserved. Copying, distributing or modifying any part of this
software without written permission from Rajwada Infotech is prohibited. For licensing, write to
info@rajwadainfotech.com.
