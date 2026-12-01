# Flowcode Prospect Review

Enter a company name or website to research its public activities and see where a dynamic QR code could help. Each brief links findings and suggested uses to the source passages a reviewer can inspect. [Open the live app](https://flowcode-iota.vercel.app/investigations).

## Try a run

Sign in with Google or the separately shared reviewer code. Type a company name, select its domain, and start Quick research. Browse Current activity, Flowcode fit, and Evidence. Follow a citation to check the claim against the publisher. History reopens a saved investigation without another provider call.

**Michaels case study.** Quick surfaced an existing scan-to-order experience in the Knit & Sew Shop. Flowcode could help Michaels compare scans across fabric samples. Deep surfaced different opportunities, including a proposed Kids Club sign linking parents to the holiday event schedule. Quick returned six findings and Deep returned ten, with three possible uses in each brief. The full write-up includes the original sources and explains which ideas still need verification. [Read the Michaels write-up (PDF)](docs/Flowcode-Prospect-Review-Full-Writeup.pdf)

## How it works

Quick uses Exa to find activities and opens up to eight initial activity URLs. Deep repeats the baseline discovery and adds independent Exa and Perplexity searches, selecting up to sixteen. Claude verifies identity, extracts activities and checks exact source passages. The application stage connects a documented physical setting with a customer action. Missing evidence can trigger a targeted search for an official destination. Some runs produce useful findings without a supported application. [Architecture and tradeoffs](ARCHITECTURE.md) · [Assignment](GOALS.md)

## Run locally

Use Node 24 and Bun 1.3.13. Install with `bun install --frozen-lockfile` and copy `.env.example` to `.env.local`. Apply the SQL migrations in filename order to a dedicated Supabase project. Set the project URL, publishable key and server-side worker credentials. Set the app origin to your exact local origin. Enable the Google provider and allow the app’s `/auth/callback` redirect. Reviewer access uses a dedicated email and server-side account password, with an optional separate reviewer code.

Run `bun run dev`. For research, set `FLOWCODE_HOSTED_WORKER=enabled` to process after submission or run the separate worker with its environment supplied. Vercel production also has a protected scheduled drain. `bun run verify` runs lint, types, unit and database tests, the production build, HTTP checks, and the worker build.

## Operating at scale

Use a pool of workers claiming leased jobs from Postgres. Limit concurrent calls per provider and track queue age, elapsed time, provider spend and accepted findings by mode. Start with Quick and reserve Deep for material coverage gaps. Schedule refreshes at known campaign deadlines and revisit undated activities periodically. Reuse unchanged source captures by URL and content hash. Sample reports across industries and check whether citations support both the physical placement and the visitor action. These are production expansion steps. The demo runs company research on demand.
