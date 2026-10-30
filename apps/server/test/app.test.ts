import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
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

  afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    rmSync(directory, { recursive: true, force: true });
  });

  function createTestApp(
    messagePageSource?: Parameters<typeof createApp>[0]["messagePageSource"],
  ) {
    store = openLocalStore(join(directory, "applyflow.sqlite"));
    const app = createApp({ store, messagePageSource });
    apps.push(app);
    return app;
  }

  it("returns an API status", async () => {
    const app = createApp();
    apps.push(app);
    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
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
      "Gmail scanning is not configured yet",
    );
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
