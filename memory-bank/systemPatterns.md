# System Patterns: ApplyFlow

## Architecture Overview
ApplyFlow is designed as a local modular monolith consisting of:
- **Web Frontend (`apps/web`)**: Single-page application built with React, TypeScript, and Vite.
- **Local API Server (`apps/server`)**: Local HTTP server running Fastify and TypeScript on `127.0.0.1:3001`.
- **Local SQLite Store**: Handled by `better-sqlite3`, persisting settings, scan runs, messages, extractions, and review candidates in the OS-local application data directory (`%LOCALAPPDATA%\ApplyFlow` on Windows).
- **Client-Side Workbook Engine**: Implemented in `apps/web` with ExcelJS and the browser's File System Access API, preserving workbook bytes and directory access in the browser sandbox.

## Component Boundary Diagram

```mermaid
flowchart LR
  subgraph LocalMachine["User's Computer"]
    UI["Browser UI<br/>React + TypeScript<br/>Port 5173"]
    API["Local API<br/>Fastify (127.0.0.1:3001)"]
    Store["Persistence<br/>better-sqlite3"]
    DB[("SQLite DB<br/>OS AppData")]
    WorkbookAdapter["Client Workbook Adapter<br/>ExcelJS + File System Access API"]
    Workbook[("User's .xlsx File")]
  end

  Gmail["Google Gmail API<br/>(OAuth, read-only)"]
  Gemini["Google Gemini API<br/>(Structured Extraction)"]

  UI -->|"REST API (/api/*)"| API
  UI --> WorkbookAdapter
  WorkbookAdapter --> Workbook
  API --> Store
  Store --> DB
  API -->|"GmailMessagePageSource"| Gmail
  API -->|"GeminiExtractionService"| Gemini
```

## Key Technical Decisions & Patterns

### 1. Adapter Pattern for External Dependencies
External APIs and stores are wrapped in cleanly isolated services:
- **`GmailMessagePageSource`**: Encapsulates Gmail REST API calls, pagination tokens, header parsing, body decoding (prefers plain text, cleans HTML fallback to max 20k chars), pacing (1s minimum interval), and rate-limit backoff.
- **`GmailOAuthService`**: Handles desktop OAuth 2.0 loopback server, code exchange, token refresh, and credential storage in system keychain via `keytar`.
- **`GeminiExtractionService`**: Pre-filters emails with regex, strips sensitive structures, formats extraction prompts, validates JSON responses against schema, and manages token limits with retry.
- **`LocalStore`**: Manages SQLite connections, PRAGMA setup (WAL mode, foreign keys), schema migrations (`applyMigrations`), transactional writes, and queries.

### 2. Checkpoint & Failure Recovery Integrity
- Scans are strictly bounded `[windowStart, windowEnd]`.
- **Two-Phase Scan Execution**:
  - Phase 1 (Listing): Resolves all message pages in the window, sets `total_messages`, and sets scan stage to `'extracting'`.
  - Phase 2 (Extracting): Sequentially runs local regex filtering, Gemini structured extraction, and updates `processed_messages` atomically in SQLite after each message. The UI polls `GET /api/scans/latest` every second to render a live progress bar.
- Messages are saved to SQLite with Gmail message ID deduplication.
- If a scan fails (network failure, Gemini quota limit, process crash), the scan run is marked `failed` and the checkpoint is **never** advanced.
- When a new scan runs or the server restarts, interrupted scans are cleaned up; previously downloaded messages are reused from SQLite without hitting the Gmail API again.

### 3. Application Matching Algorithm (`application-matcher.ts`)
To connect incoming status updates (e.g. "We'd like to interview you") to existing applications:
- Scored against all approved `new_application` candidates in the store.
- Calculates token similarity for company and role using Jaccard-like normalized token sets.
- Score formula: `score = (companySimilarity * 0.6) + (roleSimilarity * 0.4)`.
- **Thresholds**:
  - `APPLICATION_MATCH_THRESHOLD = 0.85`
  - `AMBIGUOUS_MATCH_THRESHOLD = 0.75`
  - `REQUIRED_FIELD_SIMILARITY = 0.80` (both company and role individually must reach 80%)
  - `MATCH_MARGIN = 0.10` (if second best candidate is within 0.10 of top candidate, flagged as ambiguous)
- Matches are classified into:
  - `matched`: Exactly one confident match.
  - `ambiguous`: Multiple close candidates; user must select target.
  - `no_match`: Below threshold; user must manually select or cannot approve.

### 4. Browser-Side Workbook Operations (`workbook-export.ts` & `workbook-access.ts`)
- Workbook files never cross the HTTP network to the server.
- Uses `window.showDirectoryPicker` to obtain read/write permissions for a directory.
- Directory handles are serialized in IndexedDB (`applyflow-workbook-access`) to persist permissions across sessions.
- Direct row-level updates and additions are performed using `ExcelJS`, updating cell values while preserving existing row formatting, table ranges (`tableRef`), and worksheet filters.
