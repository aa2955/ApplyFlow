import { describe, expect, it, vi } from "vitest";
import {
  GmailMessagePageSource,
  GmailMessageSourceError,
} from "../src/scans/gmail-message-source.js";

const window = {
  windowStart: "2026-10-01T00:00:00.000Z",
  windowEnd: "2026-10-02T00:00:00.000Z",
};

describe("GmailMessagePageSource", () => {
  it("retrieves and normalizes all messages across pages using a bounded date query", async () => {
    const requests: URL[] = [];
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requests.push(url);
      if (url.pathname.endsWith("/messages")) {
        return url.searchParams.get("pageToken") === "page-2"
          ? Response.json({
              messages: [{ id: "message-2" }],
            })
          : Response.json({
              messages: [{ id: "message-1" }],
              nextPageToken: "page-2",
              resultSizeEstimate: 2,
            });
      }
      const messageId = url.pathname.split("/").at(-1);
      return Response.json(
        createGmailMessage(
          messageId ?? "missing",
          Date.parse("2026-10-01T12:00:00.000Z"),
        ),
      );
    });
    const source = new GmailMessagePageSource(
      async () => "local-access-token",
      fetcher,
    );

    const pages = await collectPages(source, window);

    expect(pages).toHaveLength(2);
    expect(pages.flat()).toMatchObject([
      {
        gmailMessageId: "message-1",
        receivedAt: "2026-10-01T12:00:00.000Z",
        sender: "Hiring <jobs@example.com>",
        subject: "Application received",
        bodyText: "We received your application.",
      },
      {
        gmailMessageId: "message-2",
        subject: "Application received",
      },
    ]);
    expect(requests[0].searchParams.get("q")).toBe(
      `after:${Math.floor(Date.parse(window.windowStart) / 1000) - 1} before:${Math.floor(Date.parse(window.windowEnd) / 1000) + 1}`,
    );
    expect(requests[3].searchParams.get("format")).toBe("full");
    expect(requests[2].searchParams.get("pageToken")).toBe("page-2");
    for (const call of fetcher.mock.calls) {
      expect(call[1]?.headers).toEqual({
        authorization: "Bearer local-access-token",
      });
    }
  });

  it("filters results to the exact inclusive scan-window boundaries", async () => {
    const timestamps = [
      Date.parse(window.windowStart) - 1,
      Date.parse(window.windowStart),
      Date.parse(window.windowEnd),
      Date.parse(window.windowEnd) + 1,
    ];
    const source = new GmailMessagePageSource(
      async () => "token",
      async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/messages")) {
          return Response.json({
            messages: timestamps.map((_, index) => ({
              id: `message-${index}`,
            })),
          });
        }
        const id = new URL(String(input)).pathname.split("/").at(-1) ?? "";
        const index = Number(id.replace("message-", ""));
        return Response.json(createGmailMessage(id, timestamps[index]));
      },
    );

    const pages = await collectPages(source, window);

    expect(pages.flat().map((message) => message.gmailMessageId)).toEqual([
      "message-1",
      "message-2",
    ]);
  });

  it("prefers plain text, converts HTML fallback safely, and limits stored body length", async () => {
    const plainMessage = createGmailMessage(
      "plain",
      Date.parse("2026-10-01T12:00:00.000Z"),
    );
    plainMessage.payload.parts = [
      {
        mimeType: "text/plain",
        body: { data: encode("A".repeat(25_000)) },
      },
      {
        mimeType: "text/html",
        body: { data: encode("<p>Fallback content</p>") },
      },
    ];
    const htmlMessage = createGmailMessage(
      "html",
      Date.parse("2026-10-01T12:00:00.000Z"),
    );
    htmlMessage.payload.parts = [
      {
        mimeType: "text/html",
        body: {
          data: encode(
            "<p>Hello&nbsp;world &amp; welcome</p><script>do not retain</script>",
          ),
        },
      },
    ];
    const source = new GmailMessagePageSource(
      async () => "token",
      async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/messages")) {
          return Response.json({ messages: [{ id: "plain" }, { id: "html" }] });
        }
        const id = url.pathname.split("/").at(-1) ?? "";
        return Response.json(id === "plain" ? plainMessage : htmlMessage);
      },
    );

    const messages = (await collectPages(source, window)).flat();

    expect(messages[0].bodyText).toHaveLength(20_000);
    expect(messages[0].bodyText).toMatch(/^A/);
    expect(messages[1].bodyText).toBe("Hello world & welcome");
  });

  it("fails explicitly for malformed list and message responses", async () => {
    const malformedList = new GmailMessagePageSource(
      async () => "token",
      async () => Response.json({ messages: [{ threadId: "without-id" }] }),
    );
    await expect(collectPages(malformedList, window)).rejects.toThrow(
      GmailMessageSourceError,
    );

    const malformedMessage = new GmailMessagePageSource(
      async () => "token",
      async (input) =>
        new URL(String(input)).pathname.endsWith("/messages")
          ? Response.json({ messages: [{ id: "message-1" }] })
          : Response.json({ id: "message-1", payload: {} }),
    );
    await expect(collectPages(malformedMessage, window)).rejects.toThrow(
      "invalid message response",
    );
  });

  it("yields already normalized messages before reporting a later retrieval failure", async () => {
    const source = new GmailMessagePageSource(
      async () => "token",
      async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/messages")) {
          return Response.json({
            messages: [{ id: "stored-message" }, { id: "failed-message" }],
          });
        }
        if (url.pathname.endsWith("/failed-message")) {
          return new Response(null, { status: 500 });
        }
        return Response.json(
          createGmailMessage(
            "stored-message",
            Date.parse("2026-10-01T12:00:00.000Z"),
          ),
        );
      },
    );
    const yielded: string[] = [];

    await expect(async () => {
      for await (const page of source.fetchPages(window)) {
        yielded.push(...page.map((message) => message.gmailMessageId));
      }
    }).rejects.toThrow("HTTP 500 while retrieving a message");

    expect(yielded).toEqual(["stored-message"]);
  });

  it("fails explicitly on API errors, invalid JSON, and repeated pagination tokens", async () => {
    const apiFailure = new GmailMessagePageSource(
      async () => "token",
      async () => new Response(null, { status: 403 }),
    );
    await expect(collectPages(apiFailure, window)).rejects.toThrow(
      "HTTP 403 while listing messages",
    );

    const malformedJson = new GmailMessagePageSource(
      async () => "token",
      async () =>
        new Response("{", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    await expect(collectPages(malformedJson, window)).rejects.toThrow(
      "not valid JSON",
    );

    const repeatedToken = new GmailMessagePageSource(
      async () => "token",
      async () => Response.json({ messages: [], nextPageToken: "same-token" }),
    );
    await expect(collectPages(repeatedToken, window)).rejects.toThrow(
      "repeated pagination token",
    );
  });

  it("reports an allowlisted Gmail reason without exposing provider details", async () => {
    const source = sourceWithRetrievalError(
      JSON.stringify({
        error: {
          message: "Private email text and secret-access-token",
          errors: [
            {
              reason: "insufficientPermissions",
              message: "Private email text and secret-access-token",
            },
          ],
        },
      }),
    );

    const message = await collectPages(source, window).catch(
      (error: Error) => error.message,
    );

    expect(message).toBe(
      "Gmail returned HTTP 403 while retrieving a message (reason: insufficientPermissions).",
    );
  });

  it.each([
    ["unknown reason", '{"error":{"errors":[{"reason":"private-data"}]}}'],
    ["malformed JSON", '{"error":{"errors":'],
    ["unexpected shape", '{"error":{"reason":"forbidden"}}'],
    [
      "oversized response",
      JSON.stringify({
        error: {
          errors: [{ reason: "forbidden" }],
          message: "private-data".repeat(1_000),
        },
      }),
    ],
  ])("does not expose an %s in the Gmail error", async (_, body) => {
    const message = await collectPages(
      sourceWithRetrievalError(body),
      window,
    ).catch((error: Error) => error.message);

    expect(message).toBe("Gmail returned HTTP 403 while retrieving a message.");
    expect(message).not.toContain("private-data");
  });

  it("reports safe operation context for Gmail connectivity failures", async () => {
    const source = new GmailMessagePageSource(
      async () => "secret-access-token",
      async () => {
        throw new TypeError("fetch failed: secret-access-token");
      },
    );

    let error: unknown;
    try {
      await collectPages(source, window);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(GmailMessageSourceError);
    if (error instanceof Error) {
      expect(error.message).toContain(
        "Could not reach Gmail while listing messages",
      );
      expect(error.message).not.toContain("secret-access-token");
      expect(error.message).not.toContain("fetch failed");
    }
  });
});

function sourceWithRetrievalError(body: string): GmailMessagePageSource {
  return new GmailMessagePageSource(
    async () => "secret-access-token",
    async (input) =>
      new URL(String(input)).pathname.endsWith("/messages")
        ? Response.json({ messages: [{ id: "private-message-id" }] })
        : new Response(body, { status: 403 }),
  );
}

async function collectPages(
  source: GmailMessagePageSource,
  requestedWindow: typeof window,
) {
  const pages = [];
  for await (const page of source.fetchPages(requestedWindow)) {
    pages.push(page);
  }
  return pages;
}

function createGmailMessage(id: string, internalDate: number) {
  return {
    id,
    internalDate: String(internalDate),
    snippet: "Application received",
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        { name: "From", value: "Hiring <jobs@example.com>" },
        { name: "Subject", value: "Application received" },
      ],
      parts: [
        {
          mimeType: "text/plain",
          headers: [
            { name: "Content-Type", value: "text/plain; charset=UTF-8" },
          ],
          body: { data: encode("We received your application.") },
        },
        {
          mimeType: "text/html",
          body: { data: encode("<p>HTML application copy</p>") },
        },
      ],
    },
  };
}

function encode(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}
