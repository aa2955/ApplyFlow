# Product Context: ApplyFlow

## Why ApplyFlow Exists
Job hunting involves dozens to hundreds of applications submitted across different job portals, recruiter platforms, and career sites. Maintaining a spreadsheet tracker by hand is tedious and prone to falling out of date, leading to forgotten interview invitations or lost application history. However, existing SaaS trackers often require uploading personal email tokens or entire inboxes to third-party cloud servers.

ApplyFlow solves this with a **local-only, single-user desktop application** that respects user privacy and keeps the user in total control of their spreadsheet data.

## Problems Solved
- **Tedious Manual Data Entry**: Automatically extracts company name, role title, location, posting URL, application date, and status from incoming emails.
- **Privacy & Token Leakage Concerns**: Operates strictly on `127.0.0.1`. Credentials and refresh tokens are stored in the operating system's native keychain (via keytar), not in source control, SQLite, or browser local storage.
- **Messy Spreadsheet Disruption**: Updates are non-destructive. ExcelJS respects the user's custom formatting, table definitions, and styles in their own `.xlsx` file.
- **False Positives / Bad AI Hallucinations**: Every extracted record sits in a local review queue. Users can edit extracted fields, select matching applications for ambiguous status updates, or dismiss non-job emails.

## User Workflows

```
┌─────────────────┐       ┌─────────────────┐       ┌─────────────────┐       ┌─────────────────┐
│   1. Setup      │  ──>  │  2. Scan Inbox  │  ──>  │ 3. Review Queue │  ──>  │ 4. Export .xlsx │
│ - Initial Date  │       │ - On-demand     │       │ - Edit fields   │       │ - Chrome/Edge   │
│ - Gmail OAuth   │       │ - Date window   │       │ - Approve /     │       │   Folder picker │
│ - Gemini API key│       │ - Cached msgs   │       │   Dismiss       │       │ - Resolve clash │
└─────────────────┘       └─────────────────┘       └─────────────────┘       └─────────────────┘
```

### 1. Setup
- The user configures an initial scan start date (editable until the first successful scan).
- The user initiates Gmail OAuth via loopback redirect and provides a Gemini API key in `apps/server/.env.local`.

### 2. Inbox Scanning
- The user clicks **Check inbox**.
- The server retrieves messages received between the last checkpoint (or initial date) and the scan start timestamp.
- Pacing ensures API limits are respected; transient rate limits are retried with exponential backoff.
- Fetched messages are cached in SQLite.
- Content is pre-filtered locally: only emails containing job-related keywords are sent to Gemini (bounded to 8,000 characters).

### 3. Candidate Review Queue
- Extracted records appear in the web interface as either:
  - **New Application**: A freshly identified job submission.
  - **Status Update**: An update to an existing application (e.g., interview scheduled, assessment sent, offer, rejection).
- Status updates automatically attempt to match approved applications based on company and role token similarity.
- Unmatched or ambiguous updates prompt the user to manually associate them with an approved application before approval.
- Users can edit any field before approving or dismissing.

### 4. Excel Workbook Export
- In Chrome or Edge (using the File System Access API), the user selects the folder containing their job tracker workbook.
- ApplyFlow remembers the folder handle in IndexedDB across reloads.
- The user picks their `.xlsx` workbook.
- ApplyFlow analyzes the approved candidates against rows in `Sheet1`.
- Any duplicates or conflicts trigger interactive resolution choices (append, update row, skip).
- The updated workbook is saved back to the file system.
