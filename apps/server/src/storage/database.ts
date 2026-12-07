import Database from "better-sqlite3";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix, win32 } from "node:path";

const migrations = [
  `
    CREATE TABLE app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      initial_scan_at TEXT NOT NULL,
      last_successful_scan_end_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE scan_runs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
      completed_at TEXT,
      failure_code TEXT,
      CHECK (window_start <= window_end)
    );

    CREATE TABLE source_messages (
      gmail_message_id TEXT PRIMARY KEY,
      received_at TEXT NOT NULL,
      sender TEXT NOT NULL,
      subject TEXT NOT NULL,
      snippet TEXT NOT NULL,
      body_text TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE application_candidates (
      id TEXT PRIMARY KEY,
      source_gmail_message_id TEXT NOT NULL
        REFERENCES source_messages(gmail_message_id),
      candidate_json TEXT NOT NULL CHECK (json_valid(candidate_json)),
      review_status TEXT NOT NULL
        CHECK (review_status IN ('pending', 'approved', 'dismissed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX application_candidates_review_status_idx
      ON application_candidates(review_status, created_at);
  `,
  `
    CREATE TABLE message_extractions (
      source_gmail_message_id TEXT PRIMARY KEY
        REFERENCES source_messages(gmail_message_id),
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      application_related INTEGER NOT NULL
        CHECK (application_related IN (0, 1)),
      candidate_json TEXT CHECK (
        candidate_json IS NULL OR json_valid(candidate_json)
      ),
      extracted_at TEXT NOT NULL,
      CHECK (
        (application_related = 1 AND candidate_json IS NOT NULL) OR
        (application_related = 0 AND candidate_json IS NULL)
      )
    );
  `,
  `
    ALTER TABLE message_extractions RENAME TO message_extractions_legacy;

    CREATE TABLE message_extractions (
      source_gmail_message_id TEXT PRIMARY KEY
        REFERENCES source_messages(gmail_message_id),
      schema_version INTEGER NOT NULL CHECK (schema_version IN (1, 2)),
      application_related INTEGER NOT NULL
        CHECK (application_related IN (0, 1)),
      candidate_json TEXT CHECK (
        candidate_json IS NULL OR json_valid(candidate_json)
      ),
      extracted_at TEXT NOT NULL,
      CHECK (
        (application_related = 1 AND candidate_json IS NOT NULL) OR
        (application_related = 0 AND candidate_json IS NULL)
      )
    );

    INSERT INTO message_extractions
      (source_gmail_message_id, schema_version, application_related, candidate_json, extracted_at)
    SELECT source_gmail_message_id, schema_version, application_related, candidate_json, extracted_at
    FROM message_extractions_legacy;

    DROP TABLE message_extractions_legacy;

    ALTER TABLE application_candidates
      ADD COLUMN proposal_type TEXT NOT NULL DEFAULT 'new_application'
        CHECK (proposal_type IN ('new_application', 'status_update'));
    ALTER TABLE application_candidates
      ADD COLUMN match_result_json TEXT NOT NULL
        DEFAULT '{"status":"not_evaluated","reason":"Existing candidate; matching has not been run.","candidates":[]}'
        CHECK (json_valid(match_result_json));
  `,
  `
    ALTER TABLE application_candidates
      ADD COLUMN selected_match_candidate_id TEXT
        REFERENCES application_candidates(id);
  `,
  `
    ALTER TABLE scan_runs ADD COLUMN total_messages INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE scan_runs ADD COLUMN processed_messages INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE scan_runs ADD COLUMN current_stage TEXT NOT NULL DEFAULT 'listing';
  `,
];

export type ApplyFlowDatabase = Database.Database;

export function getDefaultDatabasePath(
  platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory = homedir(),
): string {
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA;
    if (!localAppData) {
      throw new Error("LOCALAPPDATA is required to locate ApplyFlow data.");
    }

    return win32.join(localAppData, "ApplyFlow", "applyflow.sqlite");
  }

  if (platform === "darwin") {
    return posix.join(
      homeDirectory,
      "Library",
      "Application Support",
      "ApplyFlow",
      "applyflow.sqlite",
    );
  }

  const dataHome =
    environment.XDG_DATA_HOME || posix.join(homeDirectory, ".local", "share");
  if (!posix.isAbsolute(dataHome)) {
    throw new Error("XDG_DATA_HOME must be an absolute path.");
  }

  return posix.join(dataHome, "applyflow", "applyflow.sqlite");
}

export function openApplyFlowDatabase(databasePath: string): ApplyFlowDatabase {
  const databaseDirectory = dirname(databasePath);
  mkdirSync(databaseDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(databaseDirectory, 0o700);
  }

  const database = new Database(databasePath);

  try {
    if (process.platform !== "win32") {
      chmodSync(databasePath, 0o600);
    }
    database.pragma("foreign_keys = ON");
    database.pragma("journal_mode = WAL");
    database.pragma("busy_timeout = 5000");
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function migrate(database: ApplyFlowDatabase): void {
  const currentVersion = database.pragma("user_version", {
    simple: true,
  }) as number;

  if (currentVersion > migrations.length) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than this application supports.`,
    );
  }

  for (let index = currentVersion; index < migrations.length; index += 1) {
    const version = index + 1;
    database.transaction(() => {
      database.exec(migrations[index]);
      database.pragma(`user_version = ${version}`);
    })();
  }
}
