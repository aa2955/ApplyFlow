import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GmailMessagePageSource } from "../src/scans/gmail-message-source.js";
import { ScanService } from "../src/scans/scan-service.js";
import {
  openLocalStore,
  type SourceMessage,
} from "../src/storage/local-store.js";

const window = {
  windowStart: "2026-10-01T00:00:00.000Z",
  windowEnd: "2026-10-02T00:00:00.000Z",
};

function clock() {
  let time = Date.parse(window.windowEnd);
  return {
    now: () => time,
    sleep: vi.fn(async (ms: number) => {
      time += ms;
    }),
    random: () => 0.5,
  };
}

function limited(
  reason = "rateLimitExceeded",
  status = 403,
  retryAfter?: string,
) {
  return Response.json(
    { error: { errors: [{ reason }] } },
    {
      status,
      headers: retryAfter ? { "retry-after": retryAfter } : {},
    },
  );
}

function message(id: string) {
  return Response.json({
    id,
    internalDate: String(Date.parse(window.windowStart)),
    payload: { mimeType: "text/plain", body: { data: "" } },
  });
}

async function collect(source: GmailMessagePageSource) {
  const messages: SourceMessage[] = [];
  for await (const page of source.fetchPages(window)) messages.push(...page);
  return messages;
}

describe("Gmail pacing and rate-limit recovery", () => {
  it("spaces list, retrieval, and subsequent scan requests at least one second apart", async () => {
    const timing = clock();
    const started: number[] = [];
    const source = new GmailMessagePageSource(
      async () => "token",
      async (input) => {
        started.push(timing.now());
        return new URL(String(input)).pathname.endsWith("/messages")
          ? Response.json({ messages: [{ id: "one" }, { id: "two" }] })
          : message(new URL(String(input)).pathname.split("/").at(-1)!);
      },
      timing,
    );
    await collect(source);
    await collect(source);
    expect(started).toHaveLength(6);
    expect(started.slice(1).map((time, i) => time - started[i])).toEqual([
      1000, 1000, 1000, 1000, 1000,
    ]);
  });

  it.each([
    [403, "rateLimitExceeded"],
    [403, "userRateLimitExceeded"],
    [429, "unknown"],
  ])(
    "recovers from HTTP %s %s with increasing jittered delays",
    async (status, reason) => {
      const timing = clock();
      const fetcher = vi
        .fn()
        .mockImplementationOnce(async () => limited(reason, status))
        .mockImplementationOnce(async () => limited(reason, status))
        .mockResolvedValueOnce(Response.json({ messages: [] }));
      const getToken = vi.fn(async () => "token");
      await collect(new GmailMessagePageSource(getToken, fetcher, timing));
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(getToken).toHaveBeenCalledTimes(3);
      expect(timing.sleep.mock.calls.map(([ms]) => ms)).toEqual([1500, 2500]);
    },
  );

  it("retries the same message without relisting or duplicating results", async () => {
    const timing = clock();
    const requests: string[] = [];
    const tokens = vi.fn(async () => `token-${requests.length}`);
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      if (requests.length === 1)
        return Response.json({ messages: [{ id: "one" }] });
      if (requests.length === 2) return limited();
      return message("one");
    });
    const result = await collect(
      new GmailMessagePageSource(tokens, fetcher, timing),
    );
    expect(result.map((item) => item.gmailMessageId)).toEqual(["one"]);
    expect(requests).toHaveLength(3);
    expect(requests[1]).toBe(requests[2]);
    expect(tokens).toHaveBeenCalledTimes(3);
    expect(timing.sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 1500]);
  });

  it("stops after six retries and preserves safe error context", async () => {
    const timing = clock();
    const fetcher = vi.fn(async () => limited());
    await expect(
      collect(new GmailMessagePageSource(async () => "token", fetcher, timing)),
    ).rejects.toThrow(
      "HTTP 403 while listing messages (reason: rateLimitExceeded). Automatic retries stopped.",
    );
    expect(fetcher).toHaveBeenCalledTimes(7);
    expect(timing.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      1500, 2500, 4500, 8500, 16500, 32500,
    ]);
  });

  it.each(["10", "Fri, 02 Oct 2026 00:00:10 GMT"])(
    "honors Retry-After %s",
    async (header) => {
      const timing = clock();
      const fetcher = vi
        .fn()
        .mockImplementationOnce(async () =>
          limited("rateLimitExceeded", 403, header),
        )
        .mockResolvedValueOnce(Response.json({ messages: [] }));
      await collect(
        new GmailMessagePageSource(async () => "token", fetcher, timing),
      );
      expect(timing.sleep).toHaveBeenCalledWith(10_000);
    },
  );

  it("does not retry early when Retry-After exceeds the bounded wait", async () => {
    const timing = clock();
    const fetcher = vi.fn(async () => limited("rateLimitExceeded", 403, "120"));
    await expect(
      collect(new GmailMessagePageSource(async () => "token", fetcher, timing)),
    ).rejects.toThrow("Automatic retries stopped");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(timing.sleep).not.toHaveBeenCalled();
  });

  it.each([
    "insufficientPermissions",
    "domainPolicy",
    "dailyLimitExceeded",
    "unknown",
  ])("does not retry non-transient 403 reason %s", async (reason) => {
    const fetcher = vi.fn(async () => limited(reason));
    await expect(
      collect(
        new GmailMessagePageSource(async () => "token", fetcher, clock()),
      ),
    ).rejects.toThrow("HTTP 403 while listing messages");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reuses persisted messages after failure, processes cached text, and advances only on success", async () => {
    const directory = mkdtempSync(join(tmpdir(), "applyflow-gmail-retry-"));
    const path = join(directory, "test.sqlite");
    let store = openLocalStore(path);
    try {
      store.initializeSettings(window.windowStart, window.windowStart);
      let throttled = true;
      const fetched: string[] = [];
      const fetcher = vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/messages")) {
          return Response.json({ messages: [{ id: "one" }, { id: "two" }] });
        }
        const id = url.pathname.split("/").at(-1)!;
        fetched.push(id);
        return id === "two" && throttled ? limited() : message(id);
      });
      const createSource = () =>
        new GmailMessagePageSource(async () => "token", fetcher, {
          ...clock(),
          getStoredMessage: (id) => store.getSourceMessage(id),
        });
      await expect(
        new ScanService(
          store,
          createSource(),
          undefined,
          () => new Date(window.windowEnd),
        ).run(),
      ).rejects.toThrow("checkpoint was not advanced");
      expect(store.getSettings()?.lastSuccessfulScanEndAt).toBeNull();
      expect(store.getSourceMessage("one")).not.toBeNull();
      expect(store.getSourceMessage("two")).toBeNull();
      expect(store.getLatestScanRun()).toMatchObject({
        status: "failed",
        failureCode: "gmail_source_error",
      });

      store.close();
      store = openLocalStore(path);
      throttled = false;
      fetched.length = 0;
      const extract = vi.fn(async () => null);
      const retryEnd = new Date(Date.parse(window.windowEnd) + 1_000);
      const result = await new ScanService(
        store,
        createSource(),
        { extract },
        () => retryEnd,
      ).run();
      expect(fetched).toEqual(["two"]);
      expect(extract.mock.calls).toHaveLength(2);
      expect(result.messagesStored).toBe(1);
      expect(store.getSettings()?.lastSuccessfulScanEndAt).toBe(
        retryEnd.toISOString(),
      );
      expect(store.getLatestScanRun()?.status).toBe("completed");
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("still filters cached messages against exact scan boundaries", async () => {
    const cached: SourceMessage = {
      gmailMessageId: "one",
      receivedAt: "2026-09-30T23:59:59.999Z",
      sender: "",
      subject: "",
      snippet: "",
      bodyText: "",
      fetchedAt: window.windowEnd,
    };
    const fetcher = vi.fn(async () =>
      Response.json({ messages: [{ id: "one" }] }),
    );
    expect(
      await collect(
        new GmailMessagePageSource(async () => "token", fetcher, {
          ...clock(),
          getStoredMessage: () => cached,
        }),
      ),
    ).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
