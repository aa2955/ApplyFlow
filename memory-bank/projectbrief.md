# Project Brief: ApplyFlow

## Project Overview
ApplyFlow is a local-first, privacy-focused personal job application tracking assistant. It scans a user's Gmail inbox on demand for job application updates, extracts structured candidate data using Google's Gemini models, lets the user review and curate the findings in a web UI, and writes approved additions or updates directly into the user's personal Excel workbook (`.xlsx`).

## Core Goals
1. **Automate Job Application Ingestion**: Eliminate manual copy-pasting of job applications, interview invitations, assessments, and rejections from emails into spreadsheets.
2. **Local-First & Privacy Preserving**: Protect sensitive personal emails, OAuth credentials, and job search records by keeping data on the user's local machine (loopback API, local SQLite, OS credential store). Email text is pre-filtered locally before sending bounded content (<= 8,000 characters) to Gemini.
3. **User in Control (Review Queue)**: No changes are written automatically to the user's tracker. The user inspects extracted application data and proposed updates, edits fields if needed, and explicitly approves or dismisses candidates.
4. **Direct Excel Workbook Updates**: Write directly to a user-supplied `.xlsx` file using browser File System Access API and ExcelJS while preserving existing worksheet formatting, column layouts, and styles.

## Key Requirements & Scope Boundaries
- **Scan Engine**: On-demand (not automated background polling). Starts at a user-configured initial date and resumes from the last successful scan checkpoint. An incomplete or failed scan must never advance the checkpoint.
- **Gmail Integration**: Read-only OAuth with loopback redirect. Rate-limited and paced (>= 1s between requests) with exponential backoff and jitter. Fetched messages are cached locally in SQLite to prevent redundant downloads.
- **AI Extraction**: Local regex filtering for relevant keywords before invoking Gemini. Structured JSON output schema validation. Support for retry with larger token limits and diagnostic preview on truncated responses.
- **Matching Logic**: Status updates must match an already approved application with strict similarity thresholds (>= 0.85 combined score, >= 0.80 for both company and role). Ambiguous matches (>= 0.75) require explicit manual resolution. Unmatched status updates cannot be approved.
- **Workbook Integration**: User supplies an Excel file with a `Sheet1` worksheet containing expected column headers (Company, Role, Location, Job URL, Date Applied, Status, Last Updated, Next Step, Contact, Notes). Supports conflict resolution (append, update row, skip).
- **Out of Scope for Initial Version**:
  - Workbook import into the local database (exports are one-way updates to Excel).
  - Background/scheduled scanning or continuous email monitoring.
  - Multi-user hosting or public cloud deployments.
  - Daily networking digest (noted as future enhancement in architecture docs).
