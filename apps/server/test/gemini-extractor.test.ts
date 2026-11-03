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
    const onResponse = vi.fn();
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async (_input, init) => {
        requestBody = String(init?.body);
        apiKeyHeader = new Headers(init?.headers).get("x-goog-api-key");
        return Response.json({
          candidates: [
            {
              content: { parts: [{ text: JSON.stringify(extractionResult) }] },
              finishReason: "STOP",
            },
          ],
        });
      },
    });

    await expect(
      extractor.extract(
        {
          ...sourceMessage,
          bodyText: `Application details ${"x".repeat(10_000)}`,
        },
        onResponse,
      ),
    ).resolves.toEqual(extractionResult);
    expect(onResponse).toHaveBeenCalledWith({
      attempt: 1,
      text: JSON.stringify(extractionResult),
      truncated: false,
      finishReason: "STOP",
      blockReason: null,
      textPartCount: 1,
    });

    const request = JSON.parse(requestBody) as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
      generationConfig: {
        maxOutputTokens: number;
        thinkingConfig: { thinkingBudget: number };
      };
    };
    expect(request.systemInstruction.parts[0].text).toContain(
      "Set schemaVersion to the integer 2",
    );
    expect(request.systemInstruction.parts[0].text).toContain(
      "exactly these fields: company, role, location, jobUrl, dateApplied, status, lastUpdated, nextStep, contact, notes",
    );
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
    expect(request.generationConfig.maxOutputTokens).toBe(2_048);
    expect(request.generationConfig.thinkingConfig.thinkingBudget).toBe(0);
  });

  it("logs malformed output and retries once with stricter formatting guidance", async () => {
    let requestCount = 0;
    let retryInstruction = "";
    let firstAttemptMaxOutputTokens = 0;
    let retryMaxOutputTokens = 0;
    const validResponse = JSON.stringify(extractionResult);
    const malformedResponse = '{"schemaVersion":2,';
    const onResponse = vi.fn();
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async (_input, init) => {
        requestCount += 1;
        const request = JSON.parse(String(init?.body)) as {
          systemInstruction: { parts: Array<{ text: string }> };
          generationConfig: {
            maxOutputTokens: number;
            thinkingConfig: { thinkingBudget: number };
          };
        };
        expect(request.generationConfig.thinkingConfig.thinkingBudget).toBe(0);
        if (requestCount === 2) {
          retryInstruction = request.systemInstruction.parts[0].text;
          retryMaxOutputTokens = request.generationConfig.maxOutputTokens;
          return Response.json({
            candidates: [
              {
                content: { parts: [{ text: validResponse }] },
                finishReason: "STOP",
              },
            ],
          });
        }
        firstAttemptMaxOutputTokens = request.generationConfig.maxOutputTokens;
        return Response.json({
          candidates: [
            {
              content: { parts: [{ text: malformedResponse }] },
              finishReason: "MAX_TOKENS",
            },
          ],
        });
      },
    });

    await expect(extractor.extract(sourceMessage, onResponse)).resolves.toEqual(
      extractionResult,
    );
    expect(requestCount).toBe(2);
    expect(firstAttemptMaxOutputTokens).toBe(2_048);
    expect(retryMaxOutputTokens).toBe(4_096);
    expect(retryInstruction).toContain("return valid JSON only");
    expect(onResponse).toHaveBeenCalledTimes(2);
    expect(onResponse).toHaveBeenNthCalledWith(1, {
      attempt: 1,
      text: malformedResponse,
      truncated: false,
      finishReason: "MAX_TOKENS",
      blockReason: null,
      textPartCount: 1,
    });
    expect(onResponse).toHaveBeenCalledWith({
      attempt: 2,
      text: validResponse,
      truncated: false,
      finishReason: "STOP",
      blockReason: null,
      textPartCount: 1,
    });
  });

  it("reports the JSON parser failure when both attempts are malformed", async () => {
    const onResponse = vi.fn();
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        Response.json({
          candidates: [
            { content: { parts: [{ text: '{"schemaVersion":2,' }] } },
          ],
        }),
    });

    await expect(
      extractor.extract(sourceMessage, onResponse),
    ).rejects.toMatchObject({
      code: "gemini_invalid_response",
      message: expect.stringContaining("JSON syntax error:"),
      responsePreview: '{"schemaVersion":2,',
    });
    expect(onResponse).toHaveBeenCalledTimes(2);
  });

  it("reports blocked responses with no text parts", async () => {
    const onResponse = vi.fn();
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        Response.json({
          promptFeedback: { blockReason: "SAFETY" },
          candidates: [],
        }),
    });

    await expect(
      extractor.extract(sourceMessage, onResponse),
    ).rejects.toMatchObject({
      code: "gemini_invalid_response",
      message: expect.stringContaining("empty response"),
    });
    expect(onResponse).toHaveBeenNthCalledWith(1, {
      attempt: 1,
      text: "",
      truncated: false,
      finishReason: null,
      blockReason: "SAFETY",
      textPartCount: 0,
    });
    expect(onResponse).toHaveBeenNthCalledWith(2, {
      attempt: 2,
      text: "",
      truncated: false,
      finishReason: null,
      blockReason: "SAFETY",
      textPartCount: 0,
    });
  });

  it("rejects malformed or unsupported extraction output", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      return Response.json({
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
      });
    });
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher,
    });

    await expect(extractor.extract(sourceMessage)).rejects.toMatchObject({
      name: "GeminiExtractionError",
      code: "gemini_invalid_response",
      responsePreview: JSON.stringify({
        ...extractionResult,
        kind: "status_update",
        candidate: {
          ...extractionResult.candidate,
          status: "Maybe",
        },
      }),
      message: expect.stringContaining(
        "candidate.status must be one of Saved, Applied, Assessment, Interview, Offer, Rejected, Withdrawn, On Hold or null",
      ),
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("reports schema validation reasons without exposing email content", async () => {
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
                      schemaVersion: 1,
                    }),
                  },
                ],
              },
            },
          ],
        }),
    });

    let error: unknown;
    try {
      await extractor.extract({
        ...sourceMessage,
        bodyText: "Private email body with application details",
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(GeminiExtractionError);
    if (error instanceof Error) {
      expect(error.message).toContain("schemaVersion must be the integer 2");
      expect(error.message).not.toContain("Private email body");
    }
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

  it("limits the response preview and marks it as truncated", async () => {
    const responseText = JSON.stringify({
      ...extractionResult,
      schemaVersion: 1,
      padding: "x".repeat(5_000),
    });
    const extractor = new GeminiExtractionService({
      apiKey: "test-key",
      fetcher: async () =>
        Response.json({
          candidates: [{ content: { parts: [{ text: responseText }] } }],
        }),
    });

    const onResponse = vi.fn();
    await expect(
      extractor.extract(sourceMessage, onResponse),
    ).rejects.toMatchObject({
      code: "gemini_invalid_response",
      responsePreview: responseText.slice(0, 4_000),
      responsePreviewTruncated: true,
    });
    expect(onResponse).toHaveBeenCalledWith({
      attempt: 1,
      text: responseText.slice(0, 4_000),
      truncated: true,
      finishReason: null,
      blockReason: null,
      textPartCount: 1,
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
