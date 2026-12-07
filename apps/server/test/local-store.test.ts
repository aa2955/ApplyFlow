import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getDefaultDatabasePath,
  openApplyFlowDatabase,
} from "../src/storage/database.js";
import {
  InitialScanDateEditError,
  openLocalStore,
  type ApplicationCandidate,
  type LocalStore,
  type SourceMessage,
} from "../src/storage/local-store.js";

const initialAt = "2026-10-01T00:00:00.000Z";
const runStartedAt = "2026-10-29T12:00:00.000Z";
const windowEnd = "2026-10-29T13:00:00.000Z";

describe("local persistence", () => {
  let directory: string;
  let store: LocalStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "applyflow-test-"));
    store = openLocalStore(join(directory, "applyflow.sqlite"));
  });

  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates the database directory and applies schema migrations once", () => {
    const databasePath = join(directory, "nested", "applyflow.sqlite");
    const database = openApplyFlowDatabase(databasePath);

    expect(database.pragma("user_version", { simple: true })).toBe(5);
    database.close();

    const reopened = openApplyFlowDatabase(databasePath);
    expect(reopened.pragma("user_version", { simple: true })).toBe(5);
    reopened.close();
  });

  it("rejects a database schema created by a newer application version", () => {
    const databasePath = join(directory, "future.sqlite");
    const database = openApplyFlowDatabase(databasePath);
    database.pragma("user_version = 6");
    database.close();

    expect(() => openApplyFlowDatabase(databasePath)).toThrow(
      "Database schema version 6 is newer than this application supports.",
    );
  });

  it("chooses an OS-local application data directory", () => {
    expect(
      getDefaultDatabasePath("win32", {
        LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      }),
    ).toBe("C:\\Users\\me\\AppData\\Local\\ApplyFlow\\applyflow.sqlite");
    expect(getDefaultDatabasePath("darwin", {}, "/Users/me")).toBe(
      "/Users/me/Library/Application Support/ApplyFlow/applyflow.sqlite",
    );
    expect(
      getDefaultDatabasePath("linux", { XDG_DATA_HOME: "/home/me/.data" }),
    ).toBe("/home/me/.data/applyflow/applyflow.sqlite");
  });

  it("persists settings and advances the checkpoint only after scan completion", () => {
    store.initializeSettings(initialAt, runStartedAt);
    expect(store.getSettings()).toEqual({
      initialScanAt: initialAt,
      lastSuccessfulScanEndAt: null,
      updatedAt: runStartedAt,
    });

    store.beginScan({
      id: "successful-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();

    store.completeScan("successful-scan", "2026-10-29T13:01:00.000Z");
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBe(windowEnd);
  });

  it("allows editing the initial scan date before the first successful scan", () => {
    const updatedAt = "2026-10-10T12:00:00.000Z";
    const newInitialAt = "2026-09-15T00:00:00.000Z";
    store.initializeSettings(initialAt, runStartedAt);

    store.updateInitialScanAt(newInitialAt, updatedAt);

    expect(store.getSettings()).toEqual({
      initialScanAt: newInitialAt,
      lastSuccessfulScanEndAt: null,
      updatedAt,
    });
  });

  it("prevents editing the date while a scan is running", () => {
    store.initializeSettings(initialAt, runStartedAt);
    store.beginScan({
      id: "running-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });

    expect(() =>
      store.updateInitialScanAt(
        "2026-09-15T00:00:00.000Z",
        "2026-10-29T12:30:00.000Z",
      ),
    ).toThrow(InitialScanDateEditError);
    expect(store.getSettings()?.initialScanAt).toBe(initialAt);
  });

  it("locks the initial scan date after the first successful scan", () => {
    store.initializeSettings(initialAt, runStartedAt);
    store.beginScan({
      id: "successful-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });
    store.completeScan("successful-scan", "2026-10-29T13:01:00.000Z");

    expect(() =>
      store.updateInitialScanAt(
        "2026-09-15T00:00:00.000Z",
        "2026-10-29T14:00:00.000Z",
      ),
    ).toThrow(InitialScanDateEditError);
    expect(store.getSettings()?.initialScanAt).toBe(initialAt);
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBe(windowEnd);
  });

  it("keeps the previous checkpoint when a scan fails", () => {
    store.initializeSettings(initialAt, runStartedAt);
    store.beginScan({
      id: "failed-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });

    store.failScan(
      "failed-scan",
      "gmail_page_failed",
      "2026-10-29T12:30:00.000Z",
    );

    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
    expect(() => store.completeScan("failed-scan", windowEnd)).toThrow(
      'No running scan exists with id "failed-scan".',
    );
  });

  it("requires a later scan to start at the saved checkpoint", () => {
    store.initializeSettings(initialAt, runStartedAt);
    store.beginScan({
      id: "first-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });
    store.completeScan("first-scan", "2026-10-29T13:01:00.000Z");

    expect(() =>
      store.beginScan({
        id: "older-scan",
        startedAt: "2026-10-29T14:00:00.000Z",
        windowStart: initialAt,
        windowEnd: "2026-10-29T14:00:00.000Z",
      }),
    ).toThrow(
      "A scan must start at the initial scan date or saved checkpoint.",
    );

    store.beginScan({
      id: "next-scan",
      startedAt: "2026-10-29T14:00:00.000Z",
      windowStart: windowEnd,
      windowEnd: "2026-10-29T14:00:00.000Z",
    });
    store.completeScan("next-scan", "2026-10-29T14:01:00.000Z");
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBe(
      "2026-10-29T14:00:00.000Z",
    );
  });

  it("recovers interrupted scans without advancing the checkpoint", () => {
    store.initializeSettings(initialAt, runStartedAt);
    store.beginScan({
      id: "interrupted-scan",
      startedAt: runStartedAt,
      windowStart: initialAt,
      windowEnd,
    });
    store.close();
    store = openLocalStore(join(directory, "applyflow.sqlite"));

    expect(store.recoverInterruptedScans("2026-10-29T14:00:00.000Z")).toBe(1);
    expect(store.recoverInterruptedScans("2026-10-29T14:00:01.000Z")).toBe(0);
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
    expect(() =>
      store.beginScan({
        id: "retry-scan",
        startedAt: "2026-10-29T14:01:00.000Z",
        windowStart: initialAt,
        windowEnd: "2026-10-29T14:01:00.000Z",
      }),
    ).not.toThrow();
  });

  it("deduplicates message IDs and rolls back an invalid page atomically", () => {
    store.initializeSettings(initialAt, runStartedAt);
    const message = createMessage("gmail-1");

    expect(store.storeFetchedMessages([message, message])).toBe(1);
    expect(store.storeFetchedMessages([message])).toBe(0);
    expect(store.getSourceMessage("gmail-1")).toEqual(message);
    expect(store.getSourceMessage("missing-message")).toBeNull();

    expect(() =>
      store.storeFetchedMessages([
        createMessage("gmail-2"),
        { ...createMessage("gmail-3"), receivedAt: "not-a-date" },
      ]),
    ).toThrow("receivedAt must be a valid UTC ISO timestamp.");

    expect(() =>
      store.addCandidate(
        "candidate-2",
        "gmail-2",
        createCandidate(),
        runStartedAt,
      ),
    ).toThrow();
  });

  it("persists review candidates and only allows pending candidates to be edited", () => {
    store.storeFetchedMessages([createMessage("gmail-1")]);
    store.addCandidate(
      "candidate-1",
      "gmail-1",
      createCandidate(),
      runStartedAt,
    );

    const editedCandidate = { ...createCandidate(), company: "Example Corp" };
    store.updatePendingCandidate(
      "candidate-1",
      editedCandidate,
      {
        status: "not_evaluated",
        reason: "New application.",
        candidates: [],
      },
      windowEnd,
    );
    expect(store.getPendingCandidates()[0]).toMatchObject({
      id: "candidate-1",
      sourceGmailMessageId: "gmail-1",
      candidate: editedCandidate,
      proposalType: "new_application",
      matchResult: { status: "not_evaluated" },
      reviewStatus: "pending",
    });

    store.decideCandidate(
      "candidate-1",
      "approved",
      "2026-10-29T14:00:00.000Z",
    );
    expect(store.getPendingCandidates()).toEqual([]);
    expect(() =>
      store.updatePendingCandidate(
        "candidate-1",
        createCandidate(),
        {
          status: "not_evaluated",
          reason: "New application.",
          candidates: [],
        },
        windowEnd,
      ),
    ).toThrow('No pending candidate exists with id "candidate-1".');

    store.storeFetchedMessages([createMessage("gmail-dismissed")]);
    store.addCandidate(
      "dismissed-candidate",
      "gmail-dismissed",
      createCandidate(),
      windowEnd,
    );
    store.decideCandidate(
      "dismissed-candidate",
      "dismissed",
      "2026-10-29T15:00:00.000Z",
    );
    expect(store.getCandidateCounts()).toEqual({
      pending: 0,
      approved: 1,
      dismissed: 1,
    });
    expect(store.getApprovedCandidates().map(({ id }) => id)).toEqual([
      "candidate-1",
    ]);
  });

  it("persists an extraction and candidate atomically and skips duplicate results", () => {
    const message = createMessage("gmail-extracted");
    store.storeFetchedMessages([message]);
    const result = {
      schemaVersion: 2 as const,
      kind: "new_application" as const,
      candidate: { ...createCandidate(), company: "Example Corp" },
    };
    const matchResult = {
      status: "not_evaluated" as const,
      reason: "Test new application",
      candidates: [],
    };

    expect(
      store.recordMessageExtraction(
        message.gmailMessageId,
        result,
        matchResult,
        "extracted-candidate",
        runStartedAt,
      ),
    ).toBe(true);
    expect(
      store.recordMessageExtraction(
        message.gmailMessageId,
        result,
        matchResult,
        "duplicate-candidate",
        windowEnd,
      ),
    ).toBe(false);
    expect(store.hasMessageExtraction(message.gmailMessageId)).toBe(true);
    expect(store.getPendingCandidates()).toMatchObject([
      {
        id: "extracted-candidate",
        sourceGmailMessageId: message.gmailMessageId,
        candidate: result.candidate,
      },
    ]);

    store.storeFetchedMessages([createMessage("gmail-rollback")]);
    store.addCandidate(
      "conflicting-candidate",
      "gmail-rollback",
      createCandidate(),
      runStartedAt,
    );
    expect(() =>
      store.recordMessageExtraction(
        "gmail-rollback",
        result,
        matchResult,
        "conflicting-candidate",
        windowEnd,
      ),
    ).toThrow();
    expect(store.hasMessageExtraction("gmail-rollback")).toBe(false);
  });

  it("does not approve a status update without a proposed application match", () => {
    const message = createMessage("gmail-unmatched-update");
    store.storeFetchedMessages([message]);
    store.recordMessageExtraction(
      message.gmailMessageId,
      {
        schemaVersion: 2,
        kind: "status_update",
        candidate: { ...createCandidate(), status: "Interview" },
      },
      {
        status: "no_match",
        reason: "No approved application was similar enough.",
        candidates: [],
      },
      "unmatched-status-update",
      runStartedAt,
    );

    expect(() =>
      store.decideCandidate("unmatched-status-update", "approved", windowEnd),
    ).toThrow(
      "A status update must match an approved application before it can be approved.",
    );
    expect(store.getPendingCandidates()).toMatchObject([
      {
        id: "unmatched-status-update",
        reviewStatus: "pending",
      },
    ]);
  });

  it("retains settings and pending candidates after closing and reopening the database", () => {
    const databasePath = join(directory, "persistent.sqlite");
    store.close();
    store = openLocalStore(databasePath);
    store.initializeSettings(initialAt, runStartedAt);
    store.storeFetchedMessages([createMessage("gmail-persisted")]);
    store.addCandidate(
      "candidate-persisted",
      "gmail-persisted",
      createCandidate(),
      runStartedAt,
    );
    store.close();

    store = openLocalStore(databasePath);

    expect(store.getSettings()?.initialScanAt).toBe(initialAt);
    expect(store.getPendingCandidates()).toMatchObject([
      {
        id: "candidate-persisted",
        sourceGmailMessageId: "gmail-persisted",
        reviewStatus: "pending",
      },
    ]);
  });
});

function createMessage(gmailMessageId: string): SourceMessage {
  return {
    gmailMessageId,
    receivedAt: windowEnd,
    sender: "recruiting@example.com",
    subject: "Application received",
    snippet: "We received your application.",
    bodyText: "We received your application for Example Corp.",
    fetchedAt: windowEnd,
  };
}

function createCandidate(): ApplicationCandidate {
  return {
    company: null,
    role: null,
    location: null,
    jobUrl: null,
    dateApplied: null,
    status: "Applied",
    lastUpdated: null,
    nextStep: null,
    contact: null,
    notes: null,
  };
}
