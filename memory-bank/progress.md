# Progress: ApplyFlow

## Implementation Status

### Core Features Completed
- [x] **Monorepo & Base Setup**: npm workspaces configured for `apps/server` and `apps/web` with TypeScript, Vitest, ESLint, and Prettier.
- [x] **Local SQLite Persistence (`apps/server/src/storage/`)**:
  - Automatic migration runner (`applyMigrations`).
  - Safe OS application data path resolution (`%LOCALAPPDATA%`, `~/.local/share`, `~/Library/Application Support`).
  - WAL mode and atomic transaction handling.
  - Storage of settings, checkpoints, scan runs, fetched messages, and review candidates.
  - Schema migration 5: added atomic scan stage and progress tracking (`total_messages`, `processed_messages`, `current_stage`).
  - Startup recovery for interrupted or orphaned scans.
- [x] **Gmail OAuth & Integration (`apps/server/src/auth/` & `src/scans/`)**:
  - Desktop OAuth 2.0 loopback server on `127.0.0.1`.
  - Secure credential storage in OS keychain via `keytar`.
  - Paced retrieval (>= 1s interval), rate-limit backoff with exponential delay and jitter.
  - Deduplicated caching of fetched messages by Gmail message ID.
  - Graceful token expiration/revocation recovery and error handling.
- [x] **Gemini Extraction (`apps/server/src/scans/gemini-extractor.ts`)**:
  - Local regex pre-filtering for job application relevance.
  - Schema-validated structured extraction into JSON.
  - Token truncation handling and retry with expanded token limit.
  - Extraction diagnostics surfacing for troubleshooting.
- [x] **Candidate Matching (`apps/server/src/scans/application-matcher.ts`)**:
  - Fuzzy token matching combining company similarity (60%) and role similarity (40%).
  - Configurable thresholds for confident match (0.85), minimum field similarity (0.80), and ambiguous detection (0.75 / 0.1 margin).
  - Explicit match resolution for ambiguous or unmatched status updates.
- [x] **Web Review UI (`apps/web/src/App.tsx`)**:
  - Initial scan date configuration and locking.
  - Gmail connection status and scan progress reporting with live 1-second polling and percentage progress bar.
  - Review queue displaying proposed fields, source email snippet, and match evidence.
  - Full editing capabilities for pending candidates.
  - Explicit candidate approval and dismissal workflows.
- [x] **Workbook Export (`apps/web/src/workbook-export.ts` & `src/workbook-access.ts`)**:
  - Chrome / Edge File System Access API integration with directory picker.
  - IndexedDB storage of directory handle.
  - ExcelJS reading and writing to user's `.xlsx` file (`Sheet1`).
  - Table range and styling preservation.
  - Conflict detection and resolution (append, update, skip).

### What's Left to Build / Future Enhancements
- [ ] Support for custom sheet names or user-defined column mappings in Excel workbooks.
- [ ] Workbook import (reading existing workbook rows into SQLite as known approved applications).
- [ ] Daily networking digest (noted in `docs/architecture.md` as a future consideration outside v1).

## Quality & Test Status
- **Backend Tests (`@applyflow/server`)**: 7 test suites, 91 tests passing (`vitest`).
- **Frontend Tests (`@applyflow/web`)**: 3 test suites, 20 tests passing (`vitest`).
- **Native Dependencies**: `better-sqlite3` compiled and verified for active Node environment.
