# ApplyFlow

ApplyFlow is a local-first personal job application tracker. It scans Gmail for application-related messages on demand, lets you review extracted details, and writes approved changes directly to your selected Excel workbook.

The repository contains the local application foundation, Gmail read-only OAuth, on-demand paginated message retrieval, Gemini-backed candidate extraction, a local candidate review queue, and approved `.xlsx` workbook export. Workbook import is not implemented.

## Technology

- React and TypeScript for the browser UI
- Vite for frontend development and builds
- Node.js and Fastify for the local API
- npm workspaces for the frontend and API packages

The API binds to `127.0.0.1` by default. The Vite development server proxies `/api` requests to it; no public service or deployment is configured.

## Requirements

- Node.js 22.12 or newer
- npm 10 or newer

## Getting started

```sh
npm install
npm run dev
```

Open the URL printed by Vite (normally `http://localhost:5173`). The API is available at `http://127.0.0.1:3001`; its health endpoint is `http://127.0.0.1:3001/api/health`.

## Repository checks

```sh
npm run check
npm run build
```

`check` runs linting, TypeScript checks, tests, and formatting validation.

## CI and build artifacts

Pull requests to `dev` run the CI checks. Pushes to `dev` produce a
development build artifact; `v*` version tags produce a production build
artifact. These workflows build and retain the frontend and API output only;
they do not deploy to a host. See [the CI and build artifact policy](.github/DEPLOYMENT.md)
for retention and repository-setting guidance.

## Privacy and local data

- Never commit OAuth credentials, access tokens, API keys, or personal email content.
- Keep secrets in ignored local environment/configuration files; commit only non-secret examples such as `.env.example`.
- Gmail refresh credentials are stored in the operating system credential manager, not SQLite or the browser. Linux requires an available Secret Service provider.
- SQLite stores local settings, scan state, fetched-message context, and review candidates in the operating system's application-data directory (on Windows, `%LOCALAPPDATA%\ApplyFlow\applyflow.sqlite`). The API recovers interrupted scans at startup. The database is not encrypted by SQLite itself.
- Only likely job-application email text is sent to Gemini after local keyword filtering, bounded to 8,000 characters. Attachments and unrelated messages are not sent. Gemini free-tier data handling and quotas must be revisited before production use.
- Workbook drafts and populated exports are personal data. Store them outside version control.
- Gmail access is read-only and user-authorized. Scans are on-demand, fetch message metadata and bounded text bodies within the saved date window, and store fetched messages locally. Likely relevant text is sent to Gemini only after local filtering.

## Gmail OAuth setup (local)

Gmail OAuth is optional and requires credentials from your own Google Cloud
project. ApplyFlow does not create Google Cloud resources, enable APIs, change
consent settings, or alter billing.

1. In your Google Cloud project, enable the Gmail API, configure the OAuth
   consent screen for your account, and create an OAuth client ID for a
   **Desktop app**. Add your account as a test user if Google requires it.
2. Copy `apps/server/.env.example` to `apps/server/.env.local` and add your
   OAuth client ID and client secret. The local env file is ignored by Git.
3. Restart ApplyFlow, enter the Gmail address you want Google to suggest, and
   select **Connect Gmail**. The address is sent only to the local API as
   Google's `login_hint`; it is not saved, and Google may still let you choose
   another account. Open the authorization link and grant the requested Gmail
   read-only permission. The callback uses a temporary loopback port on
   `127.0.0.1`; the refresh credential is saved in your operating system's
   credential manager.
4. Add your Gemini API key as `GEMINI_API_KEY` in the same ignored
   `apps/server/.env.local` file (optionally set `GEMINI_MODEL`; it defaults to
   `gemini-2.5-flash`), then restart ApplyFlow. The key stays on the server and
   is never sent to the browser. The prototype uses Gemini's free tier; review
   Google's current terms and quotas before production use.
5. Use **Disconnect Gmail** in ApplyFlow to revoke the grant and remove the
   locally saved credential. If Google cannot revoke it, ApplyFlow keeps the
   local credential so you can retry.

The client ID and secret are read only by the local API and are never sent to
the browser. Do not paste credentials or authorization URLs into issues or
commits. Once Gmail and Gemini are configured, **Check inbox** retrieves
messages from the initial date or saved successful checkpoint through the
scan's captured end time. Gmail requests are paced at least one second apart,
including pagination and retries. HTTP 429 and recognized HTTP 403 rate-limit
errors are retried up to six times with exponential backoff and jitter.
`Retry-After` is honored up to 64 seconds; longer requested waits stop the scan
instead of retrying early. Permission and policy errors are not retried.
Large first scans can take several minutes. If retries are exhausted, wait a
few minutes before checking again. Subsequent scans reuse locally stored
messages by Gmail ID, while still processing any unfinished extractions;
completed extractions are not repeated. This avoids downloading the same
message bodies again after a failed scan. No Google Cloud quotas or billing
settings are changed.
Results are paginated, filtered to exact window boundaries, and normalized to
sender, subject, received date, snippet, and up to 20,000 characters of text.
Messages are stored locally before extraction. Likely job-application messages
are sent to Gemini with sender, subject, received time, and at most 8,000
characters of text; attachments and nonmatching messages are excluded. Results
are schema-validated and persisted locally as review candidates. The review
queue shows the source email, extracted fields, and match evidence; users can
edit, approve, or dismiss each proposal. Later interview/status emails become
separate update proposals; matching is limited to approved applications and
uses company and role similarity with a documented threshold. Ambiguous
matches require an explicit target selection, and unmatched status updates
cannot be approved. Approval remains separate from workbook export: use the
Excel workbook section to select the folder containing the `.xlsx` tracker,
choose the workbook, then explicitly export approved applications. ApplyFlow
supports the `Sheet1` template with Company, Role, Location, Job URL, Date
Applied, Status, Last Updated, Next Step, Contact, and Notes columns. In
Chrome or Edge, the selected folder permission is remembered locally. Exports
update the selected workbook directly. Exact
Company/Role/Date Applied duplicates are skipped. Potential duplicates and
uncertain status-update row matches require a user choice before writing.
Workbook bytes and browser file handles stay on the user's computer. Approved
changes are written only after the user explicitly starts an export. A
provider, quota, network, or validation failure keeps fetched messages and
already extracted candidates, but does not advance the checkpoint.

## Planned workflow

The first scan starts at a date chosen during setup. That date can be edited until the first successful scan; afterward it is locked, and subsequent on-demand scans continue from the saved checkpoint. Extracted candidates are preserved in a local review queue for editing, approval, or dismissal; later messages remain separate proposals and must match an approved application before approval.

The workbook is supplied by the user and is excluded from version control.
ApplyFlow preserves the existing workbook's layout and formatting when adding
approved applications or updating clear matches; this repository does not
include a starter workbook.

See [the architecture and scope](docs/architecture.md) for the proposed component design, implementation order, and the separately recorded future networking-digest idea.
