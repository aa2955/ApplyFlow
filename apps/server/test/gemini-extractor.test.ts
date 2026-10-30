import { describe, expect, it, vi } from "vitest";
import {
  GeminiExtractionError,
  GeminiExtractionService,
} from "../src/scans/gemini-extractor.js";
import type { SourceMessage } from "../src/storage/local-store.js";

const sourceMessage: SourceMessage = {
  gmailMessageId: "gmail-message-1",
  receivedAt: "2026-10-29T12:00:00.000Z",
  sender: "recruiting@example.com",
  subject: "Application received",
  snippet: "We received your application.",
  bodyText: "We received your application for Example Corp.",
  fetchedAt: "2026-10-29T12:00:00.000Z",
};

const extractionResult = {
  schemaVersion: 2,
  kind: "new_application",
  candidate: {
    company: "Example Corp",
    role: "Engineer",
    location: null,
    jobUrl: "https://example.com/jobs/123",
    dateApplied: "2026-10-28",
    status: "Applied",
    lastUpdated: null,
    nextStep: null,
    contact: null,
    notes: null,
  },
};

describe("Gemini extraction", () => {
  it("filters irrelevant messages locally without calling Gemini", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher,
    });

    await expect(
      extractor.extract({
        ...sourceMessage,
        sender: "accounting@example.com",
        subject: "Your monthly account statement",
        snippet: "Your statement is ready.",
        bodyText: "The balance is unchanged.",
      }),
    ).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends a bounded minimal payload and validates the versioned result", async () => {
    let requestBody = "";
    let apiKeyHeader: string | null = null;
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async (_input, init) => {
        requestBody = String(init?.body);
        apiKeyHeader = new Headers(init?.headers).get("x-goog-api-key");
        return Response.json({
          candidates: [
            {
              content: { parts: [{ text: JSON.stringify(extractionResult) }] },
            },
          ],
        });
      },
    });

    await expect(
      extractor.extract({
        ...sourceMessage,
        bodyText: `Application details ${"x".repeat(10_000)}`,
      }),
    ).resolves.toEqual(extractionResult);

    const request = JSON.parse(requestBody) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
      generationConfig: { maxOutputTokens: number };
    };
    const email = JSON.parse(request.contents[0].parts[0].text) as {
      sender: string;
      subject: string;
      receivedAt: string;
      text: string;
      gmailMessageId?: string;
    };
    expect(email).toEqual({
      sender: sourceMessage.sender,
      subject: sourceMessage.subject,
      receivedAt: sourceMessage.receivedAt,
      text: `Application details ${"x".repeat(8_000 - "Application details ".length)}`,
    });
    expect(email.gmailMessageId).toBeUndefined();
    expect(apiKeyHeader).toBe("test-key");
    expect(request.generationConfig.maxOutputTokens).toBe(768);
  });

  it("rejects malformed or unsupported extraction output", async () => {
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      ...extractionResult,
                      kind: "status_update",
                      candidate: {
                        ...extractionResult.candidate,
                        status: "Maybe",
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
    });

    await expect(extractor.extract(sourceMessage)).rejects.toMatchObject({
      name: "GeminiExtractionError",
      code: "gemini_invalid_response",
    });
  });

  it("accepts a status-update event with unknown candidate fields left empty", async () => {
    const statusUpdate = {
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
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        Response.json({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(statusUpdate) }] } },
          ],
        }),
    });

    await expect(extractor.extract(sourceMessage)).resolves.toEqual(
      statusUpdate,
    );
  });

  it("rejects a provider response that exceeds the response size limit", async () => {
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        new Response(
          JSON.stringify({ candidates: [], padding: "x".repeat(65_000) }),
        ),
    });

    await expect(extractor.extract(sourceMessage)).rejects.toMatchObject({
      code: "gemini_invalid_response",
      message: expect.stringContaining("oversized response"),
    });
  });

  it("returns an explicit quota error without exposing provider response data", async () => {
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        new Response("private provider details", { status: 429 }),
    });

    await expect(extractor.extract(sourceMessage)).rejects.toMatchObject({
      code: "gemini_quota",
      message: expect.stringContaining("quota or rate limit"),
    });
  });

  it("returns an explicit network error", async () => {
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () => {
        throw new Error("offline");
      },
    });

    await expect(extractor.extract(sourceMessage)).rejects.toBeInstanceOf(
      GeminiExtractionError,
    );
    await expect(extractor.extract(sourceMessage)).rejects.toMatchObject({
      code: "gemini_network",
    });
  });
});
