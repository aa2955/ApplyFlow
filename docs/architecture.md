# ApplyFlow architecture

## Status and scope

This document records the current product boundary and a proposed architecture
for the first usable version. The product requirements below are confirmed;
the component design is a starting point to review as implementation proceeds,
not a claim that every technical decision is final.

ApplyFlow is a local-only, single-user personal application. Its first usable
version is focused on tracking job applications from the user's Gmail and
writing user-approved updates to the user's own Excel workbook. Gmail scanning
is on demand, not scheduled.

Local-only describes where the app runs and where its working data is kept. It
does not mean that integrations have no external data flow: Gmail access uses
Google APIs, and relevant email text may be sent to Gemini for extraction after
the user configures that integration. These data flows must be visible and
limited to the minimum required.

## Confirmed product requirements

- Gmail access is read-only, bounded by date and job-related search queries
  (not a full inbox ingest), and the user explicitly starts each scan.
- The first scan begins at a date chosen during setup. Later scans resume from
  the last successfully completed checkpoint through the scan time.
- The initial date can be edited until the first successful scan; afterward it
  is locked so it cannot be confused with the active checkpoint.
- Fetched messages and unreviewed candidates are preserved locally. Gmail
  message IDs are used for deduplication.
- An incomplete or failed scan must not advance the checkpoint.
- Gemini extracts candidate application information. The user reviews and
  approves candidates before workbook changes are made.
- Later messages update an existing company/role only when the match is clear.
- The user supplies the workbook. Preserve its layout and formatting, and
  write approved changes directly to it after explicit user action.
- OAuth credentials, tokens, API keys, email content, and workbook data do not
  belong in source control or CI.
- The future daily networking digest described below is not part of this first
  version.

## Proposed component design

Start with a local modular monolith: one browser UI and one loopback-only API,
with clear internal boundaries rather than separately deployed services.

### Proposed tech stack and boundaries

Solid borders show the local application. Dashed borders show external
services or user-selected local files. ExcelJS edits the workbook in the
browser after explicit folder access is granted.

```mermaid
flowchart LR
  subgraph LocalMachine["User's computer"]
    UI["Browser UI<br/>React + TypeScript"]
    DevServer["Frontend toolchain<br/>Vite"]
    API["Local API<br/>Node.js + Fastify<br/>127.0.0.1"]
    Workflows["Application workflows<br/>scan, review, export"]
    GmailAdapter["Gmail adapter"]
    GeminiAdapter["Extraction adapter"]
    WorkbookAdapter["Browser workbook adapter<br/>ExcelJS"]
    Store["Persistence adapter<br/>better-sqlite3"]
    DB[("SQLite database<br/>OS application-data folder")]
    Workbook[("User's .xlsx workbook<br/>local file")]
  end

  Gmail["Google Gmail API<br/>read-only"]
  Gemini["Google Gemini API<br/>minimum relevant email text"]

  UI -->|"local HTTP API"| API
  DevServer -. "serves UI in development" .-> UI
  API --> Workflows
  Workflows --> GmailAdapter
  Workflows --> GeminiAdapter
  Workflows --> WorkbookAdapter
  Workflows --> Store
  GmailAdapter -.->|"OAuth, read-only messages"| Gmail
  GeminiAdapter -.->|"relevant message content"| Gemini
  WorkbookAdapter -.->|"read / update approved rows"| Workbook
  Store --> DB
```

The current React/TypeScript/Vite frontend, Fastify API, and SQLite foundation
fit this proposal. SQLite is local application state, not a hosted database.
The API should continue binding only to loopback. Gmail, Gemini, and workbook
libraries should be behind adapters so their provider-specific details do not
leak into the UI or application workflows.

The current implementation includes editable local scan-date setup until its
first successful scan, Gmail read-only OAuth, two-phase scan orchestration
through an injectable paged-message source, Gmail API pagination and message
normalization, real-time scan progress tracking (stage, total, and processed
message counts), privacy-filtered Gemini extraction with validated versioned
results, conservative status-update matching, local candidate persistence,
checkpoint handling, startup recovery, and a candidate-review UI. The UI
polls active scan progress every second to render a live percentage progress bar,
shows source email context and match evidence, supports editing, and records
explicit approval or dismissal decisions. Ambiguous status updates require
choosing an approved application; unmatched updates cannot be approved.
Approved applications can be exported from Chrome or Edge directly to the
user-selected `.xlsx` workbook. The browser remembers the selected directory
handle in IndexedDB and writes to the selected file after explicit user action.
Gmail message retrieval is enabled only after a user-authorized OAuth
connection.

### Responsibilities

- **Browser UI:** setup, explicit scan initiation, scan progress/errors,
  candidate review/edit/approve/dismiss, and workbook selection/export.
- **API/application workflows:** validate requests and coordinate scanning,
  extraction, candidate review, and approved workbook writes.
- **Gmail adapter:** read messages in the requested date window and expose a
  stable message ID plus only the fields needed by the application.
- **Extraction adapter:** locally filter for likely job-application messages,
  send bounded sender/subject/date/body text to Gemini, and validate the
  versioned response before saving it. Classify new-application versus
  status-update events; status updates are matched against approved
  applications using company/role evidence and retain an explainable match
  result. The API key remains server-side.
- **SQLite persistence:** settings, scan history/checkpoints, atomic scan
  progress metrics (stage, total and processed counts), deduplicated fetched
  messages, and review candidates.
- **Workbook adapter:** use the browser's File System Access API and ExcelJS
  to read the selected `.xlsx`, append or update only approved changes while
  preserving styles and table ranges, and write changes directly to the
  selected workbook after explicit user action.

## Scan and review flow

```mermaid
flowchart TD
  Setup["Configure Gmail and initial scan date"]
  Click["User selects Check inbox"]
  Window["API reads saved checkpoint<br/>and creates scan run"]
  Fetch["Fetch Gmail messages<br/>in the scan window"]
  Persist["Store fetched messages locally<br/>deduplicate by Gmail message ID"]
  Extract["Extract candidate details<br/>from relevant messages"]
  Match["Match status updates to approved applications<br/>company/role threshold; retain reason and source"]
  Save["Validate and persist proposals"]
  ScanDone["Mark scan complete<br/>advance checkpoint"]
  Failed["Mark scan failed/interrupted<br/>keep prior checkpoint"]
  Review["User reviews and edits candidates"]
  Decision{"Approve candidate?"}
  Export["Update a copy of the workbook<br/>track export separately"]
  ExportDone["Record successful export"]
  ExportRetry["Show export failure<br/>keep approval retryable"]
  Dismiss["Dismiss candidate"]

  Setup --> Click --> Window --> Fetch --> Persist --> Extract --> Match --> Save --> ScanDone
  Fetch -. "fetch or extraction failure" .-> Failed
  Extract -. "partial/incomplete scan" .-> Failed
  ScanDone --> Review --> Decision
  Decision -->|"Yes"| Export
  Decision -->|"No"| Dismiss
  Export -->|"success"| ExportDone
  Export -->|"failure"| ExportRetry
  ExportRetry -->|"retry export"| Export
```

1. The user configures the initial scan date and Gmail integration.
2. The user chooses **Check inbox**. The API determines the scan window from
   the initial date or the last successful checkpoint.
3. The scan executes in two distinct phases:
   - **Phase 1 (Listing)**: The Gmail adapter lists all relevant messages in
     the bounded scan window and records `total_messages` with the stage set
     to `extracting`.
   - **Phase 2 (Extracting & Progress Tracking)**: The extractor iterates
     through messages sequentially. Fetched messages are stored locally
     deduplicated by Gmail message ID, and `processed_messages` is updated
     atomically after each message is handled. The frontend polls scan status
     every second to render live percentage progress.
4. The extraction adapter filters messages locally, processes likely relevant
   messages, and persists versioned results and proposals for review.
   Attachments and unrelated messages are not sent to Gemini. Later status
   updates are compared only with approved applications; a clear match requires
   at least 85% combined similarity (company 60%, role 40%) and at least 80%
   similarity in each field. Multiple qualifying matches or weak evidence are
   recorded as ambiguous/no-match with a reason and source Gmail message ID.
   Nothing is silently changed. A failed or partial fetch/extraction run
   remains visible and does not advance the checkpoint. Completed per-message
   extractions are persisted idempotently so retries do not repeat Gemini calls
   for those messages.
5. Once all required messages and candidates for the scan are durably stored,
   persistence marks the scan complete and advances its checkpoint. Review is
   a separate workflow, so pending candidates do not block later scans.
   Startup recovery marks any abandoned running scan as interrupted before
   another scan can begin.
6. The user reviews and edits candidates. Nothing is written to the workbook
   before approval.
7. The workbook adapter applies approved additions and clear matches directly
   to the user's selected workbook. Workbook export results are tracked
   separately from scan completion.

Implementation must make both completion boundaries explicit. A workbook
export failure must be surfaced as an export failure, keep the approved
candidate retryable, and must not be reported as a successful workbook update.
It does not undo a scan that already completed successfully.

## Local data and credentials

Application state belongs in the operating system's per-user application data
directory. The SQLite schema stores email context and is not encrypted by
SQLite. Restrictive filesystem permissions help limit access but are not
encryption. Review encryption-at-rest and retention before treating the app as
production-ready.

Gmail refresh credentials are kept in the operating system credential store
(Windows Credential Manager, macOS Keychain, or Linux Secret Service); they are
not stored in SQLite. OAuth client credentials and the Gemini API key are read
from the ignored local `apps/server/.env.local` file by the API only. Disconnect
revokes and removes the Gmail credential when Google permits it. The Gemini
free-tier data-use tradeoff is accepted for the prototype, but current terms
and quotas must be revisited before production.

The user-provided workbook remains local and is excluded from version control.
The browser stores only the granted directory handle and selected workbook
name in IndexedDB; workbook bytes are read and written locally and are not
sent to the API. CI builds and tests must use synthetic fixtures, never the
user's workbook, Gmail data, or secrets.

## Future idea: daily NYC networking digest

The user would eventually like a separate daily email at 6:00 AM containing
ten curated networking opportunities: early-career professionals, recruiters,
or relevant job postings in New York City, with a personalized suggested
message to request a referral or start a conversation. The user plans to
provide a resume and more detail about skills and qualifications later.

This is a future product idea, not part of the current application scope or an
approved integration. It is distinct from the on-demand Gmail application
tracker. No scheduled workflow, LinkedIn integration, scraping, outbound
LinkedIn message, or email-sending capability is being implemented now.

Before designing that feature, revisit:

- whether 6:00 AM means the user's local timezone and what happens if the
  computer or app is not running;
- whether the workflow must remain entirely on the user's device (a hosted
  scheduler would change the local-only boundary);
- permitted LinkedIn access methods and applicable platform terms, rather
  than assuming automated scraping is available;
- how resume and qualification data are stored and used;
- how recommendations and suggested messages are reviewed before any action;
- the email provider, sending permissions, and any external-service or billing
  changes, which require explicit approval.

Until these decisions are made, treat the digest as a backlog concept only.

## Remaining implementation order

1. Validate export behavior against additional user-supplied workbook layouts
   without committing those workbooks.
2. Revisit security, privacy, retention, recovery, and packaging before
   calling the app production-ready.
3. Consider the daily networking digest separately, only after the user
   provides their resume/qualifications and makes the open product and
   integration decisions above.
