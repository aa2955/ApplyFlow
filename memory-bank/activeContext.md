# Active Context: ApplyFlow

## Current Focus & Recent Work
- **Gemini Extraction Diagnostics & Recovery**:
  - PRs #34 and #35 addressed issues with Gemini extraction token truncation and surfaced response diagnostics.
  - Handled cases where responses were truncated by output token limits (`MAX_OUTPUT_TOKENS` / `RETRY_MAX_OUTPUT_TOKENS`), providing previews and retry options.
- **OAuth Token Expiry Recovery & Deadlock Prevention**:
  - Resolved issue where expired Gmail refresh tokens (`invalid_grant`) and revoked tokens caused unrecoverable `502 Bad Gateway` errors across scan and disconnect endpoints.
  - Implemented `GmailReconnectRequiredError`, `isInvalidOAuthTokenError`, graceful token cleanup on invalid grant during access token requests, clean disconnection when tokens are already revoked, and automatic UI connection status refresh on scan error.
- **Node.js Environment & Native Modules**:
  - The local development environment uses Node.js v26.13.1.
  - Native bindings for `better-sqlite3` have been recompiled successfully against this Node version to ensure clean test execution and database runtime.
- **Memory Bank Initialization**:
  - Initialized `.clinerules/memory-bank.md` rules and the full set of documentation files in `memory-bank/` to support persistent AI workflow context.

## Active Decisions & Considerations
1. **Gemini Extraction Limits**:
   - Initial extraction uses `MAX_OUTPUT_TOKENS = 2,048`. On invalid JSON response, it retries with `RETRY_MAX_OUTPUT_TOKENS = 4,096`.
   - Truncated output diagnostics are exposed to the review API and UI to help troubleshoot edge cases without exposing sensitive tokens or failing silently.
2. **Local Spreadsheet Schema Compatibility**:
   - Current export specifically expects a `Sheet1` worksheet with standard headers: `Company`, `Role`, `Location`, `Job URL`, `Date Applied`, `Status`, `Last Updated`, `Next Step`, `Contact`, `Notes`.
   - Duplicate rows in the workbook are flagged for user resolution (append, update existing row, skip).
3. **Browser Compatibility**:
   - File System Access API is supported natively in Chromium-based browsers (Chrome, Edge). Firefox and Safari do not support directory pickers with write access; users on those browsers are informed of this requirement.

## Next Steps
- Verify continuous passing of all automated tests and type checks.
- Continue monitoring extraction quality across various job boards (e.g. Workday, Greenhouse, Lever, Ashby, LinkedIn confirmation emails).
- Consider prospective features outlined in `docs/architecture.md`, such as extended workbook templates or optional local backup export.
