# RFC: Migrating ApplyFlow to a Hosted, Multi-Tenant SaaS for Non-Technical Users

## 1. Executive Summary

ApplyFlow was originally designed as a single-user, local-first desktop application. It runs a local Fastify API server on loopback (`127.0.0.1`), stores data in an OS-local SQLite database (`better-sqlite3`), secures OAuth tokens via the OS keychain (`keytar`), requires a user-supplied Gemini API key in a `.env.local` file, and uses the browser's HTML5 File System Access API (`window.showDirectoryPicker`) to edit an `.xlsx` workbook on the user's hard drive.

To allow **non-technical users** to use ApplyFlow seamlessly on the web without installing Node.js, entering API keys, or configuring developer consoles, ApplyFlow must transition to a **hosted, multi-tenant cloud application**.

This document outlines the architectural changes, security and compliance requirements, trade-offs, and a phased implementation roadmap to achieve this transition.

---

## 2. Comparison: Current Local vs. Hosted SaaS

| Component | Current Local Architecture | Hosted Multi-Tenant SaaS |
| :--- | :--- | :--- |
| **User Identity** | Implicit (single user running on local OS) | Managed User Accounts (Supabase Auth / Clerk / Auth0) |
| **Database** | Embedded SQLite (`better-sqlite3`) on `%LOCALAPPDATA%` | Managed PostgreSQL (Supabase / Neon / AWS RDS) with RLS |
| **OAuth Flow** | Desktop Loopback (`127.0.0.1:random_port`) | Web Server Redirect (`https://api.applyflow.app/api/auth/callback`) |
| **Credential Storage** | Local OS Keychain via `keytar` | Encrypted Database Columns (AES-256-GCM / KMS / Vault) |
| **Gemini AI Access** | "Bring Your Own Key" (stored in `.env.local`) | Managed Centralized API Key with per-user rate limits / quotas |
| **Workbook Handling** | Browser File System Access API (`showDirectoryPicker`) | 1. Direct browser file download (`.xlsx`)<br/>2. Google Sheets API integration |
| **Browser Support** | Chrome / Edge only (Chromium requirement) | Universal (Chrome, Safari, Firefox, iOS, Android) |
| **Deployment** | Local terminal (`npm run dev`) | Vercel / Cloudflare (Frontend) + Render / Railway / Fly.io (Backend) |

---

## 3. Core Architectural Pillars

### Pillar 1: Multi-Tenant Identity and Database Migration

#### 1.1 Transitioning from SQLite to PostgreSQL
SQLite does not support concurrent multi-tenant writes or distributed cloud hosting. The backend persistence layer (`apps/server/src/storage/`) must be abstracted and migrated to PostgreSQL.

- **Object-Relational Mapping (ORM)**: Adopt Prisma or Drizzle ORM to maintain type safety across database interactions.
- **Tenant Isolation**: Every database table will require a `user_id UUID NOT NULL` column referencing `users(id)`.
- **Row Level Security (RLS)**: Configure PostgreSQL RLS policies to guarantee that queries can only select, update, or delete records belonging to the authenticated tenant:
  ```sql
  CREATE POLICY user_tenant_isolation ON review_candidates
    FOR ALL
    USING (user_id = auth.uid());
  ```

#### 1.2 Table Schema Evolution
The existing schemas must be expanded:
- `users`: `id`, `email`, `created_at`, `plan_tier`, `monthly_quota_used`
- `settings`: `user_id` (PK/FK), `initial_scan_date`, `initial_scan_date_locked`
- `user_credentials`: `user_id` (PK/FK), `encrypted_refresh_token`, `token_iv`, `token_tag`, `updated_at`
- `scan_runs`: `id`, `user_id`, `started_at`, `completed_at`, `status`, `failure_code`, `total_messages`, `processed_messages`, `current_stage`
- `fetched_messages`: `user_id`, `message_id`, `internal_date`, `subject`, `from_header`, `snippet`
- `review_candidates`: `id`, `user_id`, `company`, `role`, `status`, `confidence`, `resolution`

### Pillar 2: Centralized OAuth & Zero-Config Setup for Users

#### 2.1 Web Server OAuth Flow
Non-developers cannot create a Google Cloud Project or download `credentials.json`. 
- The hosted app registers a single, verified **Google Cloud OAuth 2.0 Web Client**.
- The redirect URI points to the cloud backend (e.g., `https://api.applyflow.app/api/auth/google/callback`).
- The user clicks **"Connect Gmail"**, approves Google's standard consent screen, and is redirected back to ApplyFlow.

#### 2.2 Secure Server-Side Token Encryption
Since `keytar` only functions on an individual user's operating system, refresh tokens must be securely stored in the cloud:
- Implement an envelope encryption service using **AES-256-GCM**.
- Store the master encryption key in AWS KMS, Google Cloud KMS, or managed secret stores.
- The backend decrypts the token in memory only when executing a scan on behalf of that user.

#### 2.3 Google Verification & CASA Tier 2 Compliance (Important)
- The Gmail scope `https://www.googleapis.com/auth/gmail.readonly` is classified by Google as a **Restricted Scope**.
- To make a hosted app public for non-developer users (without showing an alarming *"This app is unverified / unsafe"* screen or being capped at 100 test users), Google requires:
  1. A public Privacy Policy and Terms of Service.
  2. A YouTube video demonstration of the app's OAuth flow.
  3. Annual **CASA Tier 2 Security Assessment** (Cloud Application Security Assessment) by an authorized third-party auditor.

### Pillar 3: Centralized Gemini Extraction & Cost Protection

Non-technical users cannot obtain a Google Gemini API key. ApplyFlow must host the AI extraction capabilities centrally.

#### 3.1 Centralized API Gateway
- The backend uses a single centralized `GEMINI_API_KEY` provided via environment configuration.
- Email contents continue to be pre-filtered locally on the backend with regex to discard irrelevant emails before calling Gemini.

#### 3.2 Abuse Prevention & Rate Limiting
Because Gemini incurs usage fees, unconstrained scanning by users could lead to financial exhaustion:
- **Redis Rate Limiting**: Track requests using Redis / Upstash (e.g., sliding window of max 5 scans per day for free users).
- **Batch Capping**: Limit scans to a maximum of 100 relevant messages per scan.
- **Subscription Tiers (Stripe)**:
  - *Free Tier*: Up to 50 email extractions / month.
  - *Pro Tier ($5/mo)*: Unlimited scans, faster processing, priority queue.

#### 3.3 Privacy & Data Minimization
To reduce liability and respect user privacy:
- Never persist raw email bodies permanently in the cloud database.
- Once Gemini extracts candidate details (Company, Role, Status), immediately discard the full email text, storing only minimal metadata (`from`, `subject`, date, snippet).

### Pillar 4: Universal Spreadsheet Export (Non-Dev & Safari Friendly)

The browser File System Access API (`showDirectoryPicker`) fails for hosted apps because:
1. It is only supported on Chromium browsers (fails completely on Safari, Firefox, and mobile).
2. Users frequently find filesystem permission dialogs confusing or untrustworthy.

#### Solution A: In-Browser Direct `.xlsx` Download (Immediate)
- Retain `ExcelJS` in the frontend client.
- When the user clicks **"Export Approved Applications"**, the app loads or templates a clean workbook in memory and triggers a standard browser download (`Job_Applications_Tracker.xlsx`).
- Works universally across all modern browsers, including Safari and mobile browsers.

#### Solution B: Google Sheets API Integration (Cloud Native)
- Since the user is already authenticated with Google for Gmail, request the incremental scope `https://www.googleapis.com/auth/spreadsheets`.
- Allow the user to select an existing Google Sheet or create a new "Job Tracker" Google Sheet in their Google Drive.
- Write approved applications directly to their cloud spreadsheet.


---

## 4. Step-by-Step Implementation Roadmap

```mermaid
flowchart TD
    P1[Phase 1: Universal Client Export] --> P2[Phase 2: PostgreSQL Persistence]
    P2 --> P3[Phase 3: Web Auth & Hosted OAuth]
    P3 --> P4[Phase 4: Centralized AI & Quotas]
    P4 --> P5[Phase 5: Cloud Deployment & Google Verification]
```

### Phase 1: Universal Client Export (Low Friction / High Value)
- **Goal**: Make workbook export work without requiring Chromium directory picker permissions.
- **Changes**:
  - Add a **"Download .xlsx"** button in `apps/web/src/App.tsx`.
  - Use `ExcelJS` client-side buffer generation + Blob download (`saveAs`).
  - Supports non-Chromium users immediately.

### Phase 2: PostgreSQL Persistence Adapter
- **Goal**: Decouple the backend from embedded SQLite.
- **Changes**:
  - Create a database repository abstraction (`StoreInterface`).
  - Implement a PostgreSQL store adapter (via Drizzle or Prisma) alongside `local-store.ts`.
  - Introduce migration scripts for PostgreSQL with `user_id` multi-tenant keys.

### Phase 3: Web Auth & Hosted OAuth
- **Goal**: Provide user sign-in and centralized Google OAuth.
- **Changes**:
  - Integrate Supabase Auth or Clerk into `apps/web`.
  - Replace desktop loopback OAuth in `apps/server/src/auth/` with an HTTP callback route (`/api/auth/google/callback`).
  - Implement AES-256-GCM encryption for stored user tokens in PostgreSQL.

### Phase 4: Centralized Gemini AI & Quotas
- **Goal**: Remove `GEMINI_API_KEY` configuration requirement for end users.
- **Changes**:
  - Move Gemini key to backend service environment.
  - Implement Redis token bucket / sliding window rate limiting.
  - Add usage counter display in the frontend UI ("X / Y extractions remaining this month").

### Phase 5: Cloud Deployment & Google CASA Verification
- **Goal**: Launch public web application.
- **Changes**:
  - Deploy frontend to Vercel/Cloudflare Pages.
  - Deploy backend container to Fly.io or AWS ECS.
  - Deploy managed PostgreSQL & Redis.
  - Complete Google Cloud Console App Verification and CASA Tier 2 security review.

---

## 5. Security & Privacy Guarantees

For a hosted version to gain user trust:
1. **Zero Storage of Unrelated Emails**: Scans process emails in ephemeral memory; only confirmed job application candidate metadata is stored.
2. **Encrypted at Rest**: All Google refresh tokens are encrypted using AES-256 with keys managed independently of the database.
3. **Transparent Revocation**: Users can disconnect their Gmail account at any time, which immediately revokes Google tokens and purges all stored credentials and candidate history.

