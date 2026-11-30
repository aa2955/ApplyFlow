import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  GmailOAuthService,
  GmailReconnectRequiredError,
} from "../src/auth/gmail-oauth.js";
import { GeminiExtractionError } from "../src/scans/gemini-extractor.js";
import { GmailMessageSourceError } from "../src/scans/gmail-message-source.js";
import {
  openLocalStore,
  type LocalStore,
  type SourceMessage,
} from "../src/storage/local-store.js";

const initialScanAt = "2026-10-01T00:00:00.000Z";
const message: SourceMessage = {
  gmailMessageId: "gmail-message-1",
  receivedAt: "2026-10-29T12:00:00.000Z",
  sender: "recruiting@example.com",
  subject: "Application received",
  snippet: "We received your application.",
  bodyText: "We received your application.",
  fetchedAt: "2026-10-29T12:00:00.000Z",
};

describe("API", () => {
  let directory: string;
  let store: LocalStore | undefined;
  let apps: Array<ReturnType<typeof createApp>>;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "applyflow-api-test-"));
    store = undefined;
    apps = [];
  });

  it("requires Gemini before starting a Gmail scan", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [message];
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(503);
    expect(response.json().error).toContain("Add GEMINI_API_KEY");
    expect(store.getLatestScanRun()).toBeNull();
  });

  it("reports Gemini provider errors and keeps the scan checkpoint unchanged", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [message];
        },
      },
      extractor: {
        async extract() {
          throw new GeminiExtractionError(
            "gemini_quota",
            "Gemini's quota or rate limit was reached. Wait and retry the inbox scan.",
          );
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(502);
    expect(response.json().error).toContain("quota or rate limit");
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
    expect(store.getSourceMessage(message.gmailMessageId)).toEqual(message);
    expect(store.getLatestScanRun()).toMatchObject({
      status: "failed",
      failureCode: "gemini_quota",
    });
  });

  it("returns a bounded Gemini response preview for local diagnostics", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [message];
        },
      },
      extractor: {
        async extract(_message, onResponse) {
          onResponse?.({
            attempt: 1,
            text: '{"schemaVersion":1}',
            truncated: false,
            finishReason: "STOP",
            blockReason: null,
            textPartCount: 1,
          });
          throw new GeminiExtractionError(
            "gemini_invalid_response",
            "Gemini returned extraction data that failed validation.",
            undefined,
            { text: '{"schemaVersion":1}', truncated: false },
          );
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: "Gemini returned extraction data that failed validation.",
      responsePreview: '{"schemaVersion":1}',
      responsePreviewTruncated: false,
      geminiOutputs: [
        {
          gmailMessageId: message.gmailMessageId,
          subject: message.subject,
          receivedAt: message.receivedAt,
          attempt: 1,
          text: '{"schemaVersion":1}',
          truncated: false,
          finishReason: "STOP",
          blockReason: null,
          textPartCount: 1,
        },
      ],
    });
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
  });

  it("reports Gmail source errors and records a specific scan failure code", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [];
          throw new GmailMessageSourceError(
            "Gmail returned HTTP 403 while retrieving a message (reason: insufficientPermissions).",
          );
        },
      },
      extractor: {
        async extract() {
          return null;
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe(
      "Gmail returned HTTP 403 while retrieving a message (reason: insufficientPermissions).",
    );
    expect(store.getLatestScanRun()).toMatchObject({
      status: "failed",
      failureCode: "gmail_source_error",
    });
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
  });

  it("stops scan with 409 and records gmail_auth_expired when Gmail authorization expires", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [];
          throw new GmailReconnectRequiredError();
        },
      },
      extractor: {
        async extract() {
          return null;
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain(
      "authorization expired or was revoked",
    );
    expect(store.getLatestScanRun()).toMatchObject({
      status: "failed",
      failureCode: "gmail_auth_expired",
    });
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
  });

  it("reuses completed per-message extractions when an incomplete scan is retried", async () => {
    const laterMessage = {
      ...message,
      gmailMessageId: "gmail-message-2",
      subject: "Interview invitation",
      snippet: "Your interview is scheduled.",
      bodyText: "We would like to schedule your interview.",
    };
    let extractionCalls = 0;
    let failLaterMessage = true;
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [message, laterMessage];
        },
      },
      extractor: {
        async extract() {
          extractionCalls += 1;
          if (extractionCalls === 2 && failLaterMessage) {
            failLaterMessage = false;
            throw new GeminiExtractionError(
              "gemini_quota",
              "Gemini's quota or rate limit was reached.",
            );
          }
          return {
            schemaVersion: 2,
            kind: "status_update",
            candidate: {
              company: "Example Corp",
              role: "Engineer",
              location: null,
              jobUrl: null,
              dateApplied: null,
              status: "Interview",
              lastUpdated: null,
              nextStep: null,
              contact: null,
              notes: null,
            },
          };
        },
      },
    });
    apps.push(app);

    const failedResponse = await app.inject({
      method: "POST",
      url: "/api/scans",
    });
    expect(failedResponse.statusCode).toBe(502);
    expect(store.getPendingCandidates()).toHaveLength(1);

    const retryResponse = await app.inject({
      method: "POST",
      url: "/api/scans",
    });
    expect(retryResponse.statusCode).toBe(200);
    expect(extractionCalls).toBe(3);
    expect(store.getPendingCandidates()).toHaveLength(2);
    expect(store.getSettings()?.lastSuccessfulScanEndAt).toBe(
      retryResponse.json().result.scan.windowEnd,
    );
  });

  it("saves status updates with a conservative match to an approved application", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    store.storeFetchedMessages([message]);
    store.addCandidate(
      "approved-application",
      message.gmailMessageId,
      {
        company: "Example Corp",
        role: "Software Engineer",
        location: null,
        jobUrl: null,
        dateApplied: null,
        status: "Applied",
        lastUpdated: null,
        nextStep: null,
        contact: null,
        notes: null,
      },
      message.receivedAt,
    );
    store.decideCandidate(
      "approved-application",
      "approved",
      message.receivedAt,
    );

    const updateMessage = {
      ...message,
      gmailMessageId: "gmail-status-update",
      subject: "Interview invitation",
      snippet: "Your interview is scheduled.",
      bodyText: "We would like to schedule your interview.",
    };
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [updateMessage];
        },
      },
      extractor: {
        async extract() {
          return {
            schemaVersion: 2,
            kind: "status_update",
            candidate: {
              company: "Example Inc",
              role: "Software Engineer",
              location: null,
              jobUrl: null,
              dateApplied: null,
              status: "Interview",
              lastUpdated: null,
              nextStep: null,
              contact: null,
              notes: null,
            },
          };
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(200);
    expect(store.getPendingCandidates()).toMatchObject([
      {
        sourceGmailMessageId: updateMessage.gmailMessageId,
        proposalType: "status_update",
        matchResult: {
          status: "matched",
          candidates: [{ candidateId: "approved-application", score: 1 }],
        },
      },
    ]);
    expect(store.getApprovedApplications()[0].candidate.status).toBe("Applied");
  });

  it("serves source context and requires a target choice before approving an ambiguous update", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const sourceOne = { ...message, gmailMessageId: "gmail-app-1" };
    const sourceTwo = { ...message, gmailMessageId: "gmail-app-2" };
    const updateSource = { ...message, gmailMessageId: "gmail-update" };
    store.storeFetchedMessages([sourceOne, sourceTwo, updateSource]);
    const application = {
      company: "Example Corp",
      role: "Software Engineer",
      location: null,
      jobUrl: null,
      dateApplied: null,
      status: "Applied" as const,
      lastUpdated: null,
      nextStep: null,
      contact: null,
      notes: null,
    };
    store.addCandidate(
      "application-1",
      sourceOne.gmailMessageId,
      application,
      message.receivedAt,
    );
    store.addCandidate(
      "application-2",
      sourceTwo.gmailMessageId,
      application,
      message.receivedAt,
    );
    store.decideCandidate("application-1", "approved", message.receivedAt);
    store.decideCandidate("application-2", "approved", message.receivedAt);
    store.recordMessageExtraction(
      updateSource.gmailMessageId,
      {
        schemaVersion: 2,
        kind: "status_update",
        candidate: {
          ...application,
          company: "Unrecognized Company",
          status: "Interview",
        },
      },
      {
        status: "no_match",
        reason: "No approved application was similar enough.",
        candidates: [],
      },
      "status-proposal",
      message.receivedAt,
    );
    const app = createApp({ store });
    apps.push(app);

    const queueResponse = await app.inject({
      method: "GET",
      url: "/api/candidates",
    });
    expect(queueResponse.statusCode).toBe(200);
    expect(queueResponse.json()).toMatchObject({
      counts: { pending: 1, approved: 2, dismissed: 0 },
      candidates: [
        {
          id: "status-proposal",
          proposalType: "status_update",
          sourceMessage: {
            subject: updateSource.subject,
            sender: updateSource.sender,
            snippet: updateSource.snippet,
          },
        },
      ],
    });

    const edited = await app.inject({
      method: "PUT",
      url: "/api/candidates/status-proposal",
      payload: {
        candidate: { ...application, status: "Interview" },
      },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().candidate).toMatchObject({
      candidate: { company: "Example Corp", status: "Interview" },
      matchResult: {
        status: "ambiguous",
        candidates: [
          { candidateId: "application-1" },
          { candidateId: "application-2" },
        ],
      },
    });

    const missingChoice = await app.inject({
      method: "POST",
      url: "/api/candidates/status-proposal/decision",
      payload: { reviewStatus: "approved" },
    });
    expect(missingChoice.statusCode).toBe(409);
    expect(store.getPendingCandidates()).toHaveLength(1);

    const approved = await app.inject({
      method: "POST",
      url: "/api/candidates/status-proposal/decision",
      payload: {
        reviewStatus: "approved",
        selectedMatchCandidateId: "application-2",
      },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      status: "approved",
      counts: { pending: 0, approved: 3, dismissed: 0 },
    });
    expect(
      store
        .getApprovedCandidates()
        .find((candidate) => candidate.id === "status-proposal"),
    ).toMatchObject({
      id: "status-proposal",
      selectedMatchCandidateId: "application-2",
      reviewStatus: "approved",
    });

    const exportResponse = await app.inject({
      method: "GET",
      url: "/api/candidates/approved",
    });
    expect(exportResponse.statusCode).toBe(200);
    const exportedStatusProposal = exportResponse
      .json()
      .candidates.find(
        (candidate: { id: string }) => candidate.id === "status-proposal",
      );
    expect(exportedStatusProposal).toMatchObject({
      id: "status-proposal",
      proposalType: "status_update",
      selectedMatchCandidateId: "application-2",
      candidate: { company: "Example Corp", status: "Interview" },
      targetCandidate: {
        company: "Example Corp",
        role: "Software Engineer",
      },
    });
    expect(JSON.stringify(exportResponse.json())).not.toContain(
      updateSource.bodyText,
    );
  });

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    rmSync(directory, { recursive: true, force: true });
  });

  function createTestApp(
    messagePageSource?: Parameters<typeof createApp>[0]["messagePageSource"],
  ) {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    const app = createApp({
      store,
      messagePageSource,
      extractor: {
        async extract() {
          return null;
        },
      },
    });
    apps.push(app);
    return app;
  }

  it("returns an API status", async () => {
    const app = createApp();
    apps.push(app);
    const [healthResponse, gmailResponse] = await Promise.all([
      app.inject({ method: "GET", url: "/api/health" }),
      app.inject({ method: "GET", url: "/api/gmail/status" }),
    ]);

    expect(healthResponse.statusCode).toBe(200);
    expect(healthResponse.json()).toEqual({ status: "ok" });
    expect(gmailResponse.statusCode).toBe(200);
    expect(gmailResponse.json()).toEqual({
      available: false,
      scanAvailable: false,
      geminiConfigured: false,
      status: "unconfigured",
    });
  });

  it("rejects an invalid Gmail account email before starting OAuth", async () => {
    const app = createApp({
      gmailOAuth: new GmailOAuthService(
        { clientId: "client-id", clientSecret: "client-secret" },
        {
          async read() {
            return null;
          },
          async write() {},
          async delete() {
            return false;
          },
        },
        () => {
          throw new Error(
            "OAuth client should not be created for invalid input.",
          );
        },
      ),
    });
    apps.push(app);

    const response = await app.inject({
      method: "POST",
      url: "/api/gmail/oauth/start",
      payload: { email: "not-an-email" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Enter a valid email address for the Google sign-in hint.",
    });
  });

  it("saves the initial scan date and returns a conflict if setup is repeated", async () => {
    const app = createTestApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/settings",
      payload: { initialScanAt },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().settings).toMatchObject({
      initialScanAt,
      lastSuccessfulScanEndAt: null,
    });

    const repeatedResponse = await app.inject({
      method: "POST",
      url: "/api/settings",
      payload: { initialScanAt },
    });
    expect(repeatedResponse.statusCode).toBe(409);
  });

  it("updates the initial scan date before the first successful scan", async () => {
    const app = createTestApp();
    await app.inject({
      method: "POST",
      url: "/api/settings",
      payload: { initialScanAt },
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { initialScanAt: "2026-09-15T00:00:00.000Z" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().settings).toMatchObject({
      initialScanAt: "2026-09-15T00:00:00.000Z",
      lastSuccessfulScanEndAt: null,
    });
  });

  it("rejects initial scan date edits after the first successful scan", async () => {
    const app = createTestApp();
    store?.initializeSettings(initialScanAt, message.receivedAt);
    store?.beginScan({
      id: "successful-scan",
      startedAt: message.receivedAt,
      windowStart: initialScanAt,
      windowEnd: "2026-10-29T13:00:00.000Z",
    });
    store?.completeScan("successful-scan", "2026-10-29T13:01:00.000Z");

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { initialScanAt: "2026-09-15T00:00:00.000Z" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain(
      "locked after the first successful scan",
    );
  });

  it("runs a paged scan, persists messages, and advances the checkpoint on success", async () => {
    const app = createTestApp({
      async *fetchPages(window) {
        expect(window.windowStart).toBe(initialScanAt);
        expect(window.windowEnd).toBeTruthy();
        yield [message];
        yield [message];
      },
    });
    store?.initializeSettings(initialScanAt, message.receivedAt);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(200);
    expect(response.json().result).toMatchObject({
      pagesStored: 2,
      messagesStored: 1,
      scan: { windowStart: initialScanAt },
    });
    expect(store?.getSettings()?.lastSuccessfulScanEndAt).toBe(
      response.json().result.scan.windowEnd,
    );
    expect(store?.getLatestScanRun()?.status).toBe("completed");
  });

  it("returns bounded Gemini text outputs without persisting them", async () => {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      messagePageSource: {
        async *fetchPages() {
          yield [message];
        },
      },
      extractor: {
        async extract(_message, onResponse) {
          onResponse?.({
            attempt: 1,
            text: '{"kind":"new_application"}',
            truncated: false,
            finishReason: "STOP",
            blockReason: null,
            textPartCount: 1,
          });
          return null;
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(200);
    expect(response.json().result).toMatchObject({
      geminiOutputs: [
        {
          gmailMessageId: message.gmailMessageId,
          subject: message.subject,
          receivedAt: message.receivedAt,
          attempt: 1,
          text: '{"kind":"new_application"}',
          truncated: false,
          finishReason: "STOP",
          blockReason: null,
          textPartCount: 1,
        },
      ],
      omittedGeminiOutputCount: 0,
    });
    expect(store.getSourceMessage(message.gmailMessageId)).toEqual(message);
    expect(store.hasMessageExtraction(message.gmailMessageId)).toBe(false);
  });

  it("rejects a second scan while the first scan is still running", async () => {
    let releasePage: (() => void) | undefined;
    let markPageStarted: (() => void) | undefined;
    const pageStarted = new Promise<void>((resolve) => {
      markPageStarted = resolve;
    });
    const pageGate = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    const app = createTestApp({
      async *fetchPages() {
        markPageStarted?.();
        await pageGate;
        yield [];
      },
    });
    store?.initializeSettings(initialScanAt, message.receivedAt);

    const firstScan = app.inject({ method: "POST", url: "/api/scans" });
    await pageStarted;
    const secondResponse = await app.inject({
      method: "POST",
      url: "/api/scans",
    });
    releasePage?.();

    expect(secondResponse.statusCode).toBe(409);
    expect((await firstScan).statusCode).toBe(200);
  });

  it("preserves the checkpoint and fetched messages if a later page fails", async () => {
    const app = createTestApp({
      async *fetchPages() {
        yield [message];
        throw new Error("simulated page failure");
      },
    });
    store?.initializeSettings(initialScanAt, message.receivedAt);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: "The inbox scan failed. The saved checkpoint was not advanced.",
    });
    expect(store?.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
    expect(store?.getSourceMessage(message.gmailMessageId)).toEqual(message);
    expect(store?.getLatestScanRun()).toMatchObject({
      status: "failed",
      failureCode: "scan_failed",
    });
  });

  it("does not claim to scan when no Gmail page source is configured", async () => {
    const app = createTestApp();

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(503);
    expect(response.json().error).toContain(
      "Gmail message retrieval is not configured yet",
    );
  });

  it("does not start a scan when Gmail is configured but disconnected", async () => {
    let fetched = false;
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    store.initializeSettings(initialScanAt, message.receivedAt);
    const app = createApp({
      store,
      gmailOAuth: new GmailOAuthService(
        { clientId: "client-id", clientSecret: "client-secret" },
        {
          async read() {
            return null;
          },
          async write() {},
          async delete() {
            return false;
          },
        },
      ),
      messagePageSource: {
        async *fetchPages() {
          fetched = true;
          yield [];
        },
      },
      extractor: {
        async extract() {
          return null;
        },
      },
    });
    apps.push(app);

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe(
      "Connect Gmail before checking the inbox.",
    );
    expect(fetched).toBe(false);
    expect(store.getLatestScanRun()).toBeNull();
  });

  it("requires setup before scanning", async () => {
    const app = createTestApp({ async *fetchPages() {} });

    const response = await app.inject({ method: "POST", url: "/api/scans" });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe(
      "Choose an initial scan date before checking the inbox.",
    );
  });
});
