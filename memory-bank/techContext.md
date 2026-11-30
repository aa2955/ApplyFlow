# Tech Context: ApplyFlow

## Technology Stack

### Monorepo Structure
- Managed with **npm workspaces**.
  - `apps/server`: Fastify backend API.
  - `apps/web`: React / Vite frontend application.
  - Root: Coordinated scripts, shared ESLint, TypeScript base configuration, Prettier.

### Backend (`apps/server`)
- **Runtime**: Node.js `>=22.12.0` (active version in environment: Node 26.x).
- **Web Framework**: Fastify (`fastify` ^5.2.0).
- **Database & Persistence**: `better-sqlite3` (^11.8.0).
  - Storage location: `%LOCALAPPDATA%\ApplyFlow\applyflow.sqlite` (Windows), `~/.local/share/ApplyFlow/applyflow.sqlite` (Linux), `~/Library/Application Support/ApplyFlow/applyflow.sqlite` (macOS).
- **Security / Keychain**: `keytar` (^7.9.0) for saving Gmail refresh tokens securely in OS credential manager.
- **Google APIs**:
  - `googleapis` (^144.0.0) for OAuth2 client handling and Gmail API integration.
  - Native `fetch` calling Google Gemini REST API (`generativelanguage.googleapis.com`) with models like `gemini-2.5-flash`.
- **Environment**: Managed via `apps/server/.env.local` (ignored in Git).

### Frontend (`apps/web`)
- **UI Framework**: React 19 (`react` ^19.0.0, `react-dom` ^19.0.0).
- **Build Tool**: Vite (`vite` ^6.1.0).
- **Spreadsheet Manipulation**: `exceljs` (^4.4.0).
- **File System Integration**: HTML5 File System Access API (`showDirectoryPicker`, `FileSystemDirectoryHandle`), backed by client-side IndexedDB (`idb` or native IndexedDB API) for handle persistence.
- **Styling**: Pure CSS with responsive modular design (`styles.css`).

### Development & Tooling
- **Language**: TypeScript (`typescript` ^5.8.3, `tsconfig.base.json`, project-specific `tsconfig.json`).
- **Testing**: Vitest (`vitest` ^5.0.5) across all workspaces. JSDOM for frontend testing (`jsdom` ^26.0.0, `@testing-library/react` ^16.2.0).
- **Linting & Formatting**:
  - ESLint 9/10 flat config (`eslint.config.js`, `@eslint/js`, `typescript-eslint`).
  - Prettier (`prettier` ^3.6.2).
- **Concurrently**: Orchestrates simultaneous frontend and backend servers during `npm run dev`.

## Environment Setup & Configuration

### Prerequisites
- Node.js 22.12 or newer
- npm 10 or newer

### Local Configuration (`apps/server/.env.local`)
```env
# Google Cloud Desktop OAuth 2.0 Credentials
GMAIL_CLIENT_ID=your-client-id.apps.googleusercontent.com
GMAIL_CLIENT_SECRET=your-client-secret

# Google Gemini API
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-2.5-flash # Defaults to gemini-2.5-flash if omitted
```

## Useful Commands
- `npm run dev`: Starts both frontend (port 5173) and backend API (port 3001) concurrently.
- `npm test`: Runs Vitest across all workspace packages (`apps/server` and `apps/web`).
- `npm run typecheck`: Runs TypeScript checks on all workspaces.
- `npm run lint`: Executes ESLint across the codebase.
- `npm run format:check`: Validates formatting with Prettier.
- `npm run check`: Runs lint, typecheck, test, and format:check in sequence.
- `npm run build`: Compiles production assets for web and server.
- `npm rebuild better-sqlite3`: Recompiles native SQLite bindings against the active Node.js version.
