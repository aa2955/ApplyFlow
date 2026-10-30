# ApplyFlow

ApplyFlow is a local-first personal job application tracker. Its planned workflow is to scan Gmail for application-related messages, let you review extracted details, and update your own Excel workbook.

The repository currently contains the application foundation and the first local setup/on-demand scan orchestration slice. Gmail access, Gemini extraction, candidate review, and workbook workflows are not implemented yet.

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
- SQLite stores local settings, scan state, fetched-message context, and review candidates in the operating system's application-data directory (on Windows, `%LOCALAPPDATA%\ApplyFlow\applyflow.sqlite`). The API recovers interrupted scans at startup. The database is not encrypted by SQLite itself.
- Only send the minimum relevant email text to Gemini after the integration is implemented. Gemini free-tier data handling and quotas must be revisited before production use.
- Workbook drafts and populated exports are personal data. Store them outside version control.
- Gmail access is intended to be read-only and scans are user-initiated. The setup screen and scan orchestration are present, but Gmail is not connected yet; the app will explicitly report that no messages were scanned.

## Planned workflow

The first scan will start at a date chosen during setup. Subsequent on-demand scans will continue from a saved checkpoint. Extracted candidates will be reviewed before writing; later messages will update an existing company/role only when the match is clear. Message IDs will be used for deduplication, and failed or incomplete scans must not advance the checkpoint.

The workbook will be supplied by the user. ApplyFlow should preserve its layout and formatting when adding approved applications or updating clear matches; this repository does not include a starter workbook.

See [the architecture and scope](docs/architecture.md) for the proposed component design, implementation order, and the separately recorded future networking-digest idea.
