# KathaFlow Studio — Gemini Tasks → Google Sheets → YouTube Auto-Uploader Guide

Zero-billing, zero-fake-data architecture connecting your **Gemini Subscription Scheduled Tasks** to **Google Sheets** and automated **Dual-Project YouTube Data API v3** uploads via **GitHub Actions**.

## Daily Autonomous Flow
1. **Nightly (Gemini Scheduled Task):** Your Gemini Task creates videos + thumbnails, uploads/shares them on Google Drive (set to *"Anyone with the link can view"*), and appends rows into your **Google Sheet (`VideoQueue` tab)** with `Status = Ready`.
2. **Morning 07:37 AM IST (GitHub Actions Cron — `.github/workflows/daily_autopilot.yml`, with `08:12 AM IST` backup):** `worker/sheet_uploader.py` reads all `Ready` rows, downloads each video & thumbnail, routes uploads across **YouTube Project 1 (videos 1–6)** and **YouTube Project 2 (videos 7–11+)**, schedules them at exact IST `publishAt` times, sets custom thumbnails, and writes back `Status = Scheduled` + the real `YouTube Video ID` into the Google Sheet.
3. **24/7 Web Management Dashboard (Vercel / Netlify):** Sign in with Google to view live rows, edit titles/times/links, add or delete rows, sync live YouTube publish statuses, copy your customized Gemini Task Prompt, or trigger the uploader on demand.

---

## Step 1: Create Your Automation Google Sheet (1 Click)
1. Open the dashboard and click **Sign in with Google**.
2. Go to **Sheet Queue** → click **Create Template Sheet** (creates a formatted 12-column Google Sheet with tab `VideoQueue`).
3. Copy your **Spreadsheet ID** from the URL (`https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`).

## Step 2: Set Up Nightly Gemini Scheduled Task
1. Open **Gemini Task Setup** in the dashboard.
2. Fill in your Channel Niche, Language, and Daily Video targets, then click **Copy Gemini Task Prompt**.
3. Paste that prompt into your **Gemini Subscription → Scheduled Actions / Tasks** to run every night.

## Step 3: Free Google Service Account (For Unattended GitHub Actions Worker)
1. In Google Cloud Console (free, no billing required), enable **Google Sheets API**.
2. Create a **Service Account** → create & download a **JSON key**.
3. Copy the service account email (`...@...iam.gserviceaccount.com`) and **Share your Google Sheet** with that email as **Editor**.
4. Add the entire JSON contents as GitHub Secret `GOOGLE_SERVICE_ACCOUNT_JSON`.

## Step 4: Free Dual-Project YouTube Data API v3 Credentials
1. Enable **YouTube Data API v3** in 2 free Google Cloud projects (`Project 1` & `Project 2`) so you get **20,000 free quota units/day** (enough for 11+ daily videos).
2. Create OAuth 2.0 Web Client credentials in each project and add `<YOUR_APP_URL>/api/oauth/callback` as Authorized Redirect URI.
3. Use the **YouTube OAuth2 Refresh Token Helper** inside **Settings & Vault** to generate `YOUTUBE_CLIENT_1_REFRESH_TOKEN` and `YOUTUBE_CLIENT_2_REFRESH_TOKEN`.

## Step 5: Configure Secrets (GitHub Actions + Vercel/Netlify)
Add these secrets to **GitHub → Settings → Secrets → Actions** (and to Vercel/Netlify env vars for dashboard live checks/dispatch):
- `GOOGLE_SHEET_ID`
- `GOOGLE_SHEET_TAB` (default: `VideoQueue`)
- `GOOGLE_SERVICE_ACCOUNT_JSON`
- `GITHUB_PAT` (Personal Access Token with `repo` & `workflow` scopes — needed in Vercel/Netlify)
- `YOUTUBE_CLIENT_1_ID`, `YOUTUBE_CLIENT_1_SECRET`, `YOUTUBE_CLIENT_1_REFRESH_TOKEN`
- `YOUTUBE_CLIENT_2_ID`, `YOUTUBE_CLIENT_2_SECRET`, `YOUTUBE_CLIENT_2_REFRESH_TOKEN`
