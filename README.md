# Zero Waste Food Network

A clean, mobile-friendly web application connecting people and organizations with surplus edible food (**Donors**) to **NGOs and community groups** (**Recipients**) that can redistribute it.

## Architecture
- **`public/`**: Plain HTML, CSS, and JavaScript frontend (`index.html`, `styles.css`, `db.js`, `app.js`, `_headers`).
  - Automatically connects to `/api/*` (**Netlify Functions + Netlify Database**) when deployed with backend functions, and falls back to browser **IndexedDB / localStorage** during static-only local preview.
- **`netlify/database/migrations/`**: SQL migrations for **Netlify Database (Postgres)** (`20261204180000_init_schema.sql`, `20261204180100_seed_initial_data.sql`, `20261216140000_otp_hardening.sql`).
- **`netlify/functions/`**: Serverless API endpoints (`snapshot.mts`, `auth.mts`, `listings.mts`, `requests.mts`, `admin.mts`) using `@netlify/database` and `@netlify/functions`.
- **`lib/`**: Shared server-side PBKDF2-SHA256 password hashing, HMAC-signed `HttpOnly` session cookies (`auth.mts`), and privacy-scoped data projection (`snapshot.mts`).

## Deploying with Real SMS OTP + Netlify Database
1. Ensure your Netlify team is on a plan that supports **Netlify Database** (Credit-based plans).
2. Install dependencies locally if testing with `netlify dev` (requires Node.js `>=20.12.2`):
   ```bash
   npm install
   ```
3. Configure environment variables in **Netlify Project configuration → Environment variables** (scoped to **Functions**):
   - `SESSION_SECRET`: random 32+ character string for signing session cookies
   - `ADMIN_SETUP_KEY`: secret key required for first-time coordinator setup (`#admin-setup`)
   - **Real SMS OTP (Twilio Verify — recommended)**:
     - `TWILIO_ACCOUNT_SID`
     - `TWILIO_AUTH_TOKEN`
     - `TWILIO_VERIFY_SERVICE_SID`
   - *Alternative (Twilio Programmable SMS instead of Verify)*: set `TWILIO_FROM_NUMBER` instead of `TWILIO_VERIFY_SERVICE_SID`.
   - *(Optional, dev only)*: `OTP_ALLOW_SIMULATION=true` only if testing locally without Twilio.
4. Push this repository to GitHub/GitLab and link it to your Netlify project (`zero-waste-food-network`) for Continuous Deployment. Netlify will install `@netlify/database`, provision Postgres, apply `netlify/database/migrations/`, and deploy `netlify/functions/` + `public/`.

## Local Static Preview (No Node.js Required)
Run `serve.ps1` (serves `public/` at `http://localhost:8765/` using the local IndexedDB fallback).
