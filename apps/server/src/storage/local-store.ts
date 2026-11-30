import {
  getDefaultDatabasePath,
  openApplyFlowDatabase,
  type ApplyFlowDatabase,
} from "./database.js";

export interface ScanSettings {
  initialScanAt: string;
  lastSuccessfulScanEndAt: string | null;
  updatedAt: string;
}

export class InitialScanDateEditError extends Error {
  constructor(readonly reason: "successful_scan" | "scan_running") {
    super(
      reason === "successful_scan"
        ? "The initial scan date is locked after the first successful scan."
        : "The initial scan date cannot be changed while a scan is in progress.",
    );
    this.name = "InitialScanDateEditError";
  }
}

export interface ScanRun {
  id: string;
  startedAt: string;
  windowStart: string;
  windowEnd: string;
}

export type ScanRunStatus = "running" | "completed" | "failed";

export interface StoredScanRun extends ScanRun {
  status: ScanRunStatus;
  completedAt: string | null;
  failureCode: string | null;
  totalMessages: number;
  processedMessages: number;
  currentStage: string;
}

export interface SourceMessage {
  gmailMessageId: string;
  receivedAt: string;
  sender: string;
  subject: string;
  snippet: string;
  bodyText: string;
  fetchedAt: string;
}

export interface ApplicationCandidate {
  company: string | null;
  role: string | null;
  location: string | null;
  jobUrl: string | null;
  dateApplied: string | null;
  status: ApplicationStatus | null;
  lastUpdated: string | null;
  nextStep: string | null;
  contact: string | null;
  notes: string | null;
}

export type ApplicationStatus =
  | "Saved"
  | "Applied"
  | "Assessment"
  | "Interview"
  | "Offer"
  | "Rejected"
  | "Withdrawn"
  | "On Hold";

export type CandidateReviewStatus = "pending" | "approved" | "dismissed";

export interface StoredCandidate {
  id: string;
  sourceGmailMessageId: string;
  candidate: ApplicationCandidate;
  proposalType: CandidateProposalType;
  matchResult: CandidateMatchResult;
  selectedMatchCandidateId: string | null;
  reviewStatus: CandidateReviewStatus;
  createdAt: string;
  updatedAt: string;
}

export type CandidateProposalType = "new_application" | "status_update";

export interface CandidateMatch {
  candidateId: string;
  company: string | null;
  role: string | null;
  companySimilarity: number;
  roleSimilarity: number;
  score: number;
}

export interface CandidateMatchResult {
  status: "not_evaluated" | "no_match" | "matched" | "ambiguous";
  reason: string;
  candidates: CandidateMatch[];
}

export interface CandidateCounts {
  pending: number;
  approved: number;
  dismissed: number;
}

export interface ExtractionResult {
  schemaVersion: 2;
  kind: CandidateProposalType | "unrelated";
  candidate: ApplicationCandidate | null;
}

export class CandidateNotPendingError extends Error {
  constructor(id: string) {
    super(`No pending candidate exists with id "${id}".`);
    this.name = "CandidateNotPendingError";
  }
}

export class CandidateMatchResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateMatchResolutionError";
  }
}

export class CandidateValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateValidationError";
  }
}

export class LocalStore {
  constructor(private readonly database: ApplyFlowDatabase) {}

  close(): void {
    this.database.close();
  }

  getSettings(): ScanSettings | null {
    const row = this.database
      .prepare(
        `SELECT initial_scan_at AS initialScanAt,
                last_successful_scan_end_at AS lastSuccessfulScanEndAt,
                updated_at AS updatedAt
         FROM app_settings
         WHERE id = 1`,
      )
      .get() as ScanSettings | undefined;

    return row ?? null;
  }

  getLatestScanRun(): StoredScanRun | null {
    const row = this.database
      .prepare(
        `SELECT id,
                started_at AS startedAt,
                window_start AS windowStart,
                window_end AS windowEnd,
                status,
                completed_at AS completedAt,
                failure_code AS failureCode,
                total_messages AS totalMessages,
                processed_messages AS processedMessages,
                current_stage AS currentStage
         FROM scan_runs
         ORDER BY started_at DESC, id DESC
         LIMIT 1`,
      )
      .get() as StoredScanRun | undefined;

    return row ?? null;
  }

  initializeSettings(initialScanAt: string, updatedAt: string): void {
    validateTimestamp(initialScanAt, "initialScanAt");
    validateTimestamp(updatedAt, "updatedAt");

    this.database
      .prepare(
        `INSERT INTO app_settings (id, initial_scan_at, last_successful_scan_end_at, updated_at)
         VALUES (1, ?, NULL, ?)`,
      )
      .run(initialScanAt, updatedAt);
  }

  updateInitialScanAt(initialScanAt: string, updatedAt: string): void {
    validateTimestamp(initialScanAt, "initialScanAt");
    validateTimestamp(updatedAt, "updatedAt");

    this.database.transaction(() => {
      const settings = this.getSettings();
      if (!settings) {
        throw new Error("Initialize scan settings before editing the date.");
      }
      if (settings.lastSuccessfulScanEndAt !== null) {
        throw new InitialScanDateEditError("successful_scan");
      }

      const activeScan = this.database
        .prepare("SELECT id FROM scan_runs WHERE status = 'running' LIMIT 1")
        .get();
      if (activeScan) {
        throw new InitialScanDateEditError("scan_running");
      }

      const result = this.database
        .prepare(
          `UPDATE app_settings
           SET initial_scan_at = ?, updated_at = ?
           WHERE id = 1 AND last_successful_scan_end_at IS NULL`,
        )
        .run(initialScanAt, updatedAt);
      if (result.changes !== 1) {
        throw new InitialScanDateEditError("successful_scan");
      }
    })();
  }

  beginScan(scan: ScanRun): void {
    validateTimestamp(scan.startedAt, "startedAt");
    validateTimestamp(scan.windowStart, "windowStart");
    validateTimestamp(scan.windowEnd, "windowEnd");
    if (scan.windowStart > scan.windowEnd) {
      throw new Error("A scan window cannot end before it starts.");
    }

    this.database.transaction(() => {
      const settings = this.getSettings();
      if (!settings) {
        throw new Error("Initialize scan settings before starting a scan.");
      }

      const expectedWindowStart =
        settings.lastSuccessfulScanEndAt ?? settings.initialScanAt;
      if (scan.windowStart !== expectedWindowStart) {
        throw new Error(
          "A scan must start at the initial scan date or saved checkpoint.",
        );
      }

      const activeScan = this.database
        .prepare("SELECT id FROM scan_runs WHERE status = 'running' LIMIT 1")
        .get();
      if (activeScan) {
        throw new Error("A scan is already in progress.");
      }

      this.database
        .prepare(
          `INSERT INTO scan_runs (id, started_at, window_start, window_end, status)
           VALUES (?, ?, ?, ?, 'running')`,
        )
        .run(scan.id, scan.startedAt, scan.windowStart, scan.windowEnd);
    })();
  }

  storeFetchedMessages(messages: readonly SourceMessage[]): number {
    const insertMessage = this.database.prepare(
      `INSERT INTO source_messages
         (gmail_message_id, received_at, sender, subject, snippet, body_text, fetched_at)
       VALUES (@gmailMessageId, @receivedAt, @sender, @subject, @snippet, @bodyText, @fetchedAt)
       ON CONFLICT(gmail_message_id) DO NOTHING`,
    );

    return this.database.transaction(() => {
      let inserted = 0;
      for (const message of messages) {
        validateTimestamp(message.receivedAt, "receivedAt");
        validateTimestamp(message.fetchedAt, "fetchedAt");
        inserted += insertMessage.run(message).changes;
      }
      return inserted;
    })();
  }

  updateScanProgress(
    scanId: string,
    totalMessages: number,
    processedMessages: number,
    currentStage: string,
  ): void {
    this.database
      .prepare(
        `UPDATE scan_runs
         SET total_messages = ?, processed_messages = ?, current_stage = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(totalMessages, processedMessages, currentStage, scanId);
  }

  completeScan(scanId: string, completedAt: string): void {
    validateTimestamp(completedAt, "completedAt");

    this.database.transaction(() => {
      const run = this.database
        .prepare(
          `SELECT window_end AS windowEnd
           FROM scan_runs
           WHERE id = ? AND status = 'running'`,
        )
        .get(scanId) as { windowEnd: string } | undefined;

      if (!run) {
        throw new Error(`No running scan exists with id "${scanId}".`);
      }

      const currentSettings = this.getSettings();
      if (
        currentSettings?.lastSuccessfulScanEndAt &&
        run.windowEnd < currentSettings.lastSuccessfulScanEndAt
      ) {
        throw new Error(
          "A scan cannot move the successful checkpoint backwards.",
        );
      }

      const result = this.database
        .prepare(
          `UPDATE scan_runs
           SET status = 'completed', completed_at = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(completedAt, scanId);
      if (result.changes !== 1) {
        throw new Error(`Could not complete scan "${scanId}".`);
      }

      const updatedSettings = this.database
        .prepare(
          `UPDATE app_settings
           SET last_successful_scan_end_at = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(run.windowEnd, completedAt);
      if (updatedSettings.changes !== 1) {
        throw new Error(
          "Scan settings are missing; the checkpoint was not advanced.",
        );
      }
    })();
  }

  failScan(scanId: string, failureCode: string, failedAt: string): void {
    validateTimestamp(failedAt, "failedAt");
    if (!/^[a-z0-9_]{1,64}$/.test(failureCode)) {
      throw new Error("failureCode must be a short lowercase identifier.");
    }

    const result = this.database
      .prepare(
        `UPDATE scan_runs
         SET status = 'failed', completed_at = ?, failure_code = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(failedAt, failureCode, scanId);

    if (result.changes !== 1) {
      throw new Error(`No running scan exists with id "${scanId}".`);
    }
  }

  recoverInterruptedScans(recoveredAt: string): number {
    validateTimestamp(recoveredAt, "recoveredAt");

    return this.database
      .prepare(
        `UPDATE scan_runs
         SET status = 'failed', completed_at = ?, failure_code = 'interrupted'
         WHERE status = 'running'`,
      )
      .run(recoveredAt).changes;
  }

  getSourceMessage(gmailMessageId: string): SourceMessage | null {
    const row = this.database
      .prepare(
        `SELECT gmail_message_id AS gmailMessageId,
                received_at AS receivedAt,
                sender,
                subject,
                snippet,
                body_text AS bodyText,
                fetched_at AS fetchedAt
         FROM source_messages
         WHERE gmail_message_id = ?`,
      )
      .get(gmailMessageId) as SourceMessage | undefined;

    return row ?? null;
  }

  addCandidate(
    id: string,
    sourceGmailMessageId: string,
    candidate: ApplicationCandidate,
    createdAt: string,
  ): void {
    validateTimestamp(createdAt, "createdAt");
    this.database
      .prepare(
        `INSERT INTO application_candidates
           (id, source_gmail_message_id, candidate_json, review_status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        id,
        sourceGmailMessageId,
        serializeCandidate(candidate),
        createdAt,
        createdAt,
      );
  }

  getPendingCandidates(): StoredCandidate[] {
    const rows = this.database
      .prepare(
        `SELECT id,
                source_gmail_message_id AS sourceGmailMessageId,
                candidate_json AS candidateJson,
                proposal_type AS proposalType,
                match_result_json AS matchResultJson,
                selected_match_candidate_id AS selectedMatchCandidateId,
                review_status AS reviewStatus,
                created_at AS createdAt,
                updated_at AS updatedAt
         FROM application_candidates
         WHERE review_status = 'pending'
         ORDER BY created_at, id`,
      )
      .all() as Array<
      Omit<StoredCandidate, "candidate" | "matchResult"> & {
        candidateJson: string;
        matchResultJson: string;
      }
    >;

    return rows.map(({ candidateJson, matchResultJson, ...row }) => ({
      ...row,
      candidate: parseCandidate(candidateJson),
      matchResult: parseMatchResult(matchResultJson),
    }));
  }

  getApprovedApplications(): StoredCandidate[] {
    const rows = this.database
      .prepare(
        `SELECT id,
                source_gmail_message_id AS sourceGmailMessageId,
                candidate_json AS candidateJson,
                proposal_type AS proposalType,
                match_result_json AS matchResultJson,
                selected_match_candidate_id AS selectedMatchCandidateId,
                review_status AS reviewStatus,
                created_at AS createdAt,
                updated_at AS updatedAt
         FROM application_candidates
         WHERE review_status = 'approved'
         ORDER BY created_at, id`,
      )
      .all() as Array<
      Omit<StoredCandidate, "candidate" | "matchResult"> & {
        candidateJson: string;
        matchResultJson: string;
      }
    >;

    return rows.map(({ candidateJson, matchResultJson, ...row }) => ({
      ...row,
      candidate: parseCandidate(candidateJson),
      matchResult: parseMatchResult(matchResultJson),
    }));
  }

  getApprovedCandidates(): StoredCandidate[] {
    return this.getCandidatesByStatus("approved");
  }

  getCandidateCounts(): CandidateCounts {
    const rows = this.database
      .prepare(
        `SELECT review_status AS reviewStatus, COUNT(*) AS count
         FROM application_candidates
         GROUP BY review_status`,
      )
      .all() as Array<{ reviewStatus: CandidateReviewStatus; count: number }>;
    const counts: CandidateCounts = { pending: 0, approved: 0, dismissed: 0 };
    for (const row of rows) {
      counts[row.reviewStatus] = row.count;
    }
    return counts;
  }

  hasMessageExtraction(gmailMessageId: string): boolean {
    return Boolean(
      this.database
        .prepare(
          "SELECT 1 FROM message_extractions WHERE source_gmail_message_id = ?",
        )
        .get(gmailMessageId),
    );
  }

  recordMessageExtraction(
    gmailMessageId: string,
    result: ExtractionResult,
    matchResult: CandidateMatchResult,
    candidateId: string,
    extractedAt: string,
  ): boolean {
    validateTimestamp(extractedAt, "extractedAt");
    const candidateJson =
      result.kind !== "unrelated" && result.candidate
        ? serializeCandidate(result.candidate)
        : null;
    if (
      result.schemaVersion !== 2 ||
      !["new_application", "status_update", "unrelated"].includes(
        result.kind,
      ) ||
      (result.kind !== "unrelated" && !result.candidate) ||
      (result.kind === "unrelated" && result.candidate)
    ) {
      throw new Error("Extraction result does not match schema version 2.");
    }

    return this.database.transaction(() => {
      if (this.hasMessageExtraction(gmailMessageId)) {
        return false;
      }

      this.database
        .prepare(
          `INSERT INTO message_extractions
             (source_gmail_message_id, schema_version, application_related, candidate_json, extracted_at)
           VALUES (?, 2, ?, ?, ?)`,
        )
        .run(
          gmailMessageId,
          result.kind === "unrelated" ? 0 : 1,
          candidateJson,
          extractedAt,
        );

      if (result.kind !== "unrelated" && result.candidate) {
        this.database
          .prepare(
            `INSERT INTO application_candidates
               (id, source_gmail_message_id, candidate_json, proposal_type, match_result_json, review_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
          )
          .run(
            candidateId,
            gmailMessageId,
            candidateJson,
            result.kind,
            JSON.stringify(matchResult),
            extractedAt,
            extractedAt,
          );
      }

      return true;
    })();
  }

  updatePendingCandidate(
    id: string,
    candidate: ApplicationCandidate,
    matchResult: CandidateMatchResult,
    updatedAt: string,
  ): void {
    validateTimestamp(updatedAt, "updatedAt");
    const candidateJson = serializeCandidate(candidate);
    const result = this.database
      .prepare(
        `UPDATE application_candidates
         SET candidate_json = ?, match_result_json = ?,
             selected_match_candidate_id = NULL, updated_at = ?
         WHERE id = ? AND review_status = 'pending'`,
      )
      .run(candidateJson, serializeMatchResult(matchResult), updatedAt, id);

    if (result.changes !== 1) {
      throw new CandidateNotPendingError(id);
    }
  }

  decideCandidate(
    id: string,
    reviewStatus: Exclude<CandidateReviewStatus, "pending">,
    updatedAt: string,
    selectedMatchCandidateId?: string,
  ): void {
    validateTimestamp(updatedAt, "updatedAt");
    this.database.transaction(() => {
      const current = this.database
        .prepare(
          `SELECT proposal_type AS proposalType,
                  match_result_json AS matchResultJson
           FROM application_candidates
           WHERE id = ? AND review_status = 'pending'`,
        )
        .get(id) as
        | { proposalType: CandidateProposalType; matchResultJson: string }
        | undefined;
      if (!current) {
        throw new CandidateNotPendingError(id);
      }

      let selectedId: string | null = null;
      if (
        reviewStatus === "approved" &&
        current.proposalType === "status_update"
      ) {
        const matchResult = parseMatchResult(current.matchResultJson);
        if (
          matchResult.status !== "matched" &&
          matchResult.status !== "ambiguous"
        ) {
          throw new CandidateMatchResolutionError(
            "A status update must match an approved application before it can be approved.",
          );
        }
        if (matchResult.status === "ambiguous" && !selectedMatchCandidateId) {
          throw new CandidateMatchResolutionError(
            "Choose which application this update belongs to before approving it.",
          );
        }
        selectedId =
          selectedMatchCandidateId ??
          (matchResult.status === "matched"
            ? matchResult.candidates[0]?.candidateId
            : null) ??
          null;
        if (
          selectedId &&
          !matchResult.candidates.some(
            (match) => match.candidateId === selectedId,
          )
        ) {
          throw new CandidateMatchResolutionError(
            "Choose an application from the proposed match list.",
          );
        }
        if (selectedId) {
          const target = this.database
            .prepare(
              `SELECT 1
               FROM application_candidates
               WHERE id = ? AND proposal_type = 'new_application'
                 AND review_status = 'approved'`,
            )
            .get(selectedId);
          if (!target) {
            throw new CandidateMatchResolutionError(
              "The selected application is no longer available for matching.",
            );
          }
        }
      } else if (selectedMatchCandidateId) {
        throw new CandidateMatchResolutionError(
          "A match can only be selected for a status update.",
        );
      }

      const result = this.database
        .prepare(
          `UPDATE application_candidates
           SET review_status = ?, selected_match_candidate_id = ?, updated_at = ?
           WHERE id = ? AND review_status = 'pending'`,
        )
        .run(reviewStatus, selectedId, updatedAt, id);
      if (result.changes !== 1) {
        throw new CandidateNotPendingError(id);
      }
    })();
  }

  private getCandidatesByStatus(
    reviewStatus: CandidateReviewStatus,
  ): StoredCandidate[] {
    const rows = this.database
      .prepare(
        `SELECT id,
                source_gmail_message_id AS sourceGmailMessageId,
                candidate_json AS candidateJson,
                proposal_type AS proposalType,
                match_result_json AS matchResultJson,
                selected_match_candidate_id AS selectedMatchCandidateId,
                review_status AS reviewStatus,
                created_at AS createdAt,
                updated_at AS updatedAt
         FROM application_candidates
         WHERE review_status = ?
         ORDER BY created_at, id`,
      )
      .all(reviewStatus) as Array<
      Omit<StoredCandidate, "candidate" | "matchResult"> & {
        candidateJson: string;
        matchResultJson: string;
      }
    >;

    return rows.map(({ candidateJson, matchResultJson, ...row }) => ({
      ...row,
      candidate: parseCandidate(candidateJson),
      matchResult: parseMatchResult(matchResultJson),
    }));
  }
}

export function openLocalStore(
  databasePath = getDefaultDatabasePath(),
): LocalStore {
  return new LocalStore(openApplyFlowDatabase(databasePath));
}

export function validateApplicationCandidate(
  value: unknown,
): ApplicationCandidate {
  try {
    return parseCandidate(serializeCandidate(value));
  } catch (error) {
    if (error instanceof Error) {
      throw new CandidateValidationError(error.message);
    }
    throw error;
  }
}

function validateTimestamp(value: string, field: string): void {
  const milliseconds = Date.parse(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    Number.isNaN(milliseconds) ||
    new Date(milliseconds).toISOString() !== value
  ) {
    throw new Error(`${field} must be a valid UTC ISO timestamp.`);
  }
}

const candidateFields = [
  "company",
  "role",
  "location",
  "jobUrl",
  "dateApplied",
  "status",
  "lastUpdated",
  "nextStep",
  "contact",
  "notes",
] as const;

const applicationStatuses: readonly ApplicationStatus[] = [
  "Saved",
  "Applied",
  "Assessment",
  "Interview",
  "Offer",
  "Rejected",
  "Withdrawn",
  "On Hold",
];

function parseMatchResult(value: string): CandidateMatchResult {
  let result: unknown;
  try {
    result = JSON.parse(value);
  } catch {
    throw new Error("Stored candidate match data is not valid JSON.");
  }
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new Error("Stored candidate match data is not an object.");
  }
  const record = result as Record<string, unknown>;
  if (
    !["not_evaluated", "no_match", "matched", "ambiguous"].includes(
      String(record.status),
    ) ||
    typeof record.reason !== "string" ||
    !Array.isArray(record.candidates) ||
    !record.candidates.every(
      (match) =>
        typeof match === "object" &&
        match !== null &&
        !Array.isArray(match) &&
        typeof match.candidateId === "string" &&
        (match.company === null || typeof match.company === "string") &&
        (match.role === null || typeof match.role === "string") &&
        typeof match.companySimilarity === "number" &&
        match.companySimilarity >= 0 &&
        match.companySimilarity <= 1 &&
        typeof match.roleSimilarity === "number" &&
        match.roleSimilarity >= 0 &&
        match.roleSimilarity <= 1 &&
        typeof match.score === "number" &&
        match.score >= 0 &&
        match.score <= 1,
    )
  ) {
    throw new Error("Stored candidate match data is invalid.");
  }
  return {
    status: record.status as CandidateMatchResult["status"],
    reason: record.reason,
    candidates: record.candidates as CandidateMatchResult["candidates"],
  };
}

function serializeMatchResult(result: CandidateMatchResult): string {
  parseMatchResult(JSON.stringify(result));
  return JSON.stringify(result);
}

function serializeCandidate(candidate: unknown): string {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    throw new Error("Candidate data must be an object.");
  }

  const record = candidate as Record<string, unknown>;
  if (
    Object.keys(record).some(
      (field) =>
        !candidateFields.some((candidateField) => candidateField === field),
    )
  ) {
    throw new Error("Candidate data contains an unsupported field.");
  }

  for (const field of candidateFields) {
    const value = record[field];
    if (value !== null && typeof value !== "string") {
      throw new Error(`Candidate field "${field}" must be a string or null.`);
    }
  }

  if (
    record.status !== null &&
    !applicationStatuses.some((status) => status === record.status)
  ) {
    throw new Error(
      "Candidate status must use one of the configured workbook values.",
    );
  }

  return JSON.stringify(candidate);
}

function parseCandidate(value: string): ApplicationCandidate {
  let candidate: unknown;
  try {
    candidate = JSON.parse(value);
  } catch {
    throw new Error("Stored candidate data is not valid JSON.");
  }

  serializeCandidate(candidate);
  return candidate as ApplicationCandidate;
}
