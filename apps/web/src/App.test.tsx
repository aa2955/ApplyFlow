import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App", () => {
  it("shows setup and keeps inbox scanning disabled until Gmail retrieval is ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          if (init?.method === "POST") {
            return Response.json({
              settings: {
                initialScanAt: "2026-10-01T04:00:00.000Z",
                lastSuccessfulScanEndAt: null,
                updatedAt: "2026-10-29T12:00:00.000Z",
              },
            });
          }
          if (init?.method === "PUT") {
            const updatedInitialDate = new Date(2026, 8, 15).toISOString();
            return Response.json({
              settings: {
                initialScanAt: updatedInitialDate,
                lastSuccessfulScanEndAt: null,
                updatedAt: "2026-10-29T12:30:00.000Z",
              },
            });
          }
          return Response.json({ settings: null });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: false,
            scanAvailable: false,
            geminiConfigured: false,
            status: "unconfigured",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "ApplyFlow" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Choose where to begin" }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("First scan date"), {
      target: { value: "2026-10-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save start date" }));

    expect(
      await screen.findByText(
        "Your initial scan date is saved on this computer.",
      ),
    ).toBeInTheDocument();

    expect(screen.getByLabelText("First scan date")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Edit date" }));
    expect(screen.getByLabelText("First scan date")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("First scan date"), {
      target: { value: "2026-09-15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save date" }));
    expect(
      await screen.findByText(
        "Your initial scan date was updated on this computer.",
      ),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          initialScanAt: new Date(2026, 8, 15).toISOString(),
        }),
      }),
    );

    expect(
      await screen.findByRole("button", { name: "Check inbox" }),
    ).toBeDisabled();
    expect(
      screen.getByText(/connect gmail to enable scanning/i),
    ).toBeInTheDocument();
  });

  it("restores saved setup and the latest scan on load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/settings") {
          return Response.json({
            settings: {
              initialScanAt: "2026-10-01T04:00:00.000Z",
              lastSuccessfulScanEndAt: "2026-10-29T12:00:00.000Z",
              updatedAt: "2026-10-29T12:00:00.000Z",
            },
          });
        }
        if (String(input) === "/api/scans/latest") {
          return Response.json({
            scan: {
              id: "scan-1",
              startedAt: "2026-10-29T12:00:00.000Z",
              windowStart: "2026-10-01T04:00:00.000Z",
              windowEnd: "2026-10-29T12:00:00.000Z",
              status: "completed",
              completedAt: "2026-10-29T12:01:00.000Z",
              failureCode: null,
            },
          });
        }
        if (String(input) === "/api/gmail/status") {
          return Response.json({
            available: false,
            scanAvailable: false,
            geminiConfigured: false,
            status: "unconfigured",
          });
        }
        if (String(input) === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        throw new Error(`Unexpected request: ${String(input)}`);
      }),
    );

    render(<App />);

    expect(await screen.findByText(/Start date locked:/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Last scan/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Completed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit date" })).toBeNull();
    expect(screen.getByLabelText("First scan date")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check inbox" })).toBeDisabled();
  });

  it("passes the email as a sign-in hint and displays the Google authorization link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({ settings: null });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: true,
            scanAvailable: false,
            geminiConfigured: true,
            status: "disconnected",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        if (url === "/api/gmail/oauth/start" && init?.method === "POST") {
          return Response.json({
            authorizationUrl: "https://accounts.google.test/authorize",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);
    fireEvent.change(await screen.findByLabelText("Gmail address"), {
      target: { value: "job-search@example.com" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Gmail" }),
    );

    const authorizationLink = await screen.findByRole("link", {
      name: "Continue to Google authorization",
    });
    expect(authorizationLink).toHaveAttribute(
      "href",
      "https://accounts.google.test/authorize",
    );
    expect(authorizationLink).toHaveAttribute("target", "_blank");
    expect(fetch).toHaveBeenCalledWith(
      "/api/gmail/oauth/start",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "job-search@example.com" }),
      }),
    );
    expect(screen.getByRole("button", { name: "Check inbox" })).toBeDisabled();
  });

  it("runs an on-demand scan when Gmail is connected and retrieval is available", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({
            settings: {
              initialScanAt: "2026-10-01T04:00:00.000Z",
              lastSuccessfulScanEndAt: null,
              updatedAt: "2026-10-29T12:00:00.000Z",
            },
          });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: true,
            scanAvailable: true,
            geminiConfigured: true,
            status: "connected",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        if (url === "/api/scans" && init?.method === "POST") {
          return Response.json({
            result: {
              pagesStored: 1,
              messagesStored: 2,
              scan: {
                id: "scan-1",
                startedAt: "2026-10-29T12:00:00.000Z",
                windowStart: "2026-10-01T04:00:00.000Z",
                windowEnd: "2026-10-29T12:00:00.000Z",
                status: "completed",
                completedAt: "2026-10-29T12:01:00.000Z",
                failureCode: null,
              },
              geminiOutputs: [
                {
                  gmailMessageId: "gmail-message-1",
                  subject: "Application received",
                  receivedAt: "2026-10-29T12:00:00.000Z",
                  attempt: 1,
                  text: '{"kind":"new_application"}',
                  truncated: false,
                  finishReason: "STOP",
                  blockReason: null,
                  textPartCount: 1,
                },
              ],
              omittedGeminiOutputCount: 0,
            },
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Check inbox" }));

    expect(
      await screen.findByText(
        "Scan complete. Saved 2 new message(s) from 1 page(s).",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Gemini output (local only)")).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Application received/));
    expect(
      await screen.findByText('{"kind":"new_application"}'),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/scans",
      expect.objectContaining({ method: "POST" }),
    );
    expect(screen.queryByRole("button", { name: "Edit date" })).toBeNull();
    expect(screen.getByLabelText("First scan date")).toBeDisabled();
  });

  it("shows the captured local-only Gemini response after a schema error", async () => {
    const responsePreview = '{"schemaVersion":1,"kind":"unrelated"}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({
            settings: {
              initialScanAt: "2026-10-01T04:00:00.000Z",
              lastSuccessfulScanEndAt: null,
              updatedAt: "2026-10-29T12:00:00.000Z",
            },
          });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: true,
            scanAvailable: true,
            geminiConfigured: true,
            status: "connected",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        if (url === "/api/scans" && init?.method === "POST") {
          return Response.json(
            {
              error: "Gemini returned extraction data that failed validation.",
              responsePreview,
              responsePreviewTruncated: false,
              geminiOutputs: [
                {
                  gmailMessageId: "gmail-message-1",
                  subject: "Application received",
                  receivedAt: "2026-10-29T12:00:00.000Z",
                  attempt: 1,
                  text: responsePreview,
                  truncated: false,
                  finishReason: "STOP",
                  blockReason: null,
                  textPartCount: 1,
                },
              ],
              omittedGeminiOutputCount: 0,
            },
            { status: 502 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Check inbox" }));

    expect(
      await screen.findByText(
        "Gemini returned extraction data that failed validation.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Application received/));
    expect(await screen.findByText(responsePreview)).toBeInTheDocument();
    expect(screen.getByText(/held in this page only/i)).toBeInTheDocument();
  });

  it("makes whitespace-only Gemini output and response metadata visible", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({
            settings: {
              initialScanAt: "2026-10-01T04:00:00.000Z",
              lastSuccessfulScanEndAt: null,
              updatedAt: "2026-10-29T12:00:00.000Z",
            },
          });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: true,
            scanAvailable: true,
            geminiConfigured: true,
            status: "connected",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        if (url === "/api/scans" && init?.method === "POST") {
          return Response.json(
            {
              error:
                "Gemini returned an empty response. The scan checkpoint was not advanced.",
              geminiOutputs: [
                {
                  gmailMessageId: "gmail-message-1",
                  subject: "Application received",
                  receivedAt: "2026-10-29T12:00:00.000Z",
                  attempt: 2,
                  text: "\n \t",
                  truncated: false,
                  finishReason: "SAFETY",
                  blockReason: "SAFETY",
                  textPartCount: 1,
                },
              ],
              omittedGeminiOutputCount: 0,
            },
            { status: 502 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Check inbox" }));

    expect(await screen.findByText("Gemini diagnosis")).toBeInTheDocument();
    expect(
      screen.getByText("Gemini returned whitespace only (3 characters)."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Last response: attempt 2 · finish reason: SAFETY · block reason: SAFETY · text parts: 1/,
      ),
    ).toBeInTheDocument();

    fireEvent.click(await screen.findByText(/Application received/));

    const preview = await screen.findByText(/whitespace-only; 3 characters/);
    expect(preview.textContent).toContain("↵");
    expect(preview.textContent).toContain("␠");
    expect(preview.textContent).toContain("⇥");
    expect(
      screen.getByText(/Attempt 2 · finish reason: SAFETY/),
    ).toBeInTheDocument();
  });

  it("edits and approves a status update only after selecting its ambiguous match", async () => {
    const candidate = createAmbiguousCandidate();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({ settings: null });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          return Response.json({
            available: false,
            scanAvailable: false,
            geminiConfigured: false,
            status: "unconfigured",
          });
        }
        if (url === "/api/candidates") {
          return Response.json({
            candidates: [candidate],
            counts: { pending: 1, approved: 2, dismissed: 0 },
          });
        }
        if (
          url === `/api/candidates/${candidate.id}` &&
          init?.method === "PUT"
        ) {
          const payload = JSON.parse(String(init.body)) as {
            candidate: typeof candidate.candidate;
          };
          return Response.json({
            candidate: {
              ...candidate,
              candidate: payload.candidate,
              updatedAt: "2026-10-29T12:30:00.000Z",
            },
          });
        }
        if (
          url === `/api/candidates/${candidate.id}/decision` &&
          init?.method === "POST"
        ) {
          return Response.json({
            status: "approved",
            counts: { pending: 0, approved: 3, dismissed: 0 },
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);

    expect(await screen.findByText("Application received")).toBeInTheDocument();
    const approveButton = screen.getByRole("button", { name: "Approve" });
    expect(approveButton).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
    fireEvent.change(screen.getByLabelText("Company"), {
      target: { value: "Edited Example Corp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    expect(
      await screen.findByText(
        "Candidate details saved; any status-update match was recalculated.",
      ),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      `/api/candidates/${candidate.id}`,
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining("Edited Example Corp"),
      }),
    );

    fireEvent.change(
      screen.getByLabelText("Choose the existing application for this update"),
      { target: { value: "application-1" } },
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText(
        "Candidate approved and saved locally. No workbook was changed.",
      ),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      `/api/candidates/${candidate.id}/decision`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          reviewStatus: "approved",
          selectedMatchCandidateId: "application-1",
        }),
      }),
    );
    expect(screen.queryByText("Application received")).toBeNull();
  });

  it("updates Gmail connection status to error and surfaces message when scan reports expired authorization", async () => {
    let gmailStatusCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/settings") {
          return Response.json({
            settings: {
              initialScanAt: "2026-10-01T04:00:00.000Z",
              lastSuccessfulScanEndAt: null,
              updatedAt: "2026-10-29T12:00:00.000Z",
            },
          });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/gmail/status") {
          gmailStatusCalls += 1;
          return Response.json({
            available: true,
            scanAvailable: true,
            geminiConfigured: true,
            status: gmailStatusCalls > 1 ? "error" : "connected",
          });
        }
        if (url === "/api/candidates") {
          return Response.json(emptyCandidateQueue());
        }
        if (url === "/api/scans" && init?.method === "POST") {
          return Response.json(
            {
              error:
                "Your Gmail authorization expired or was revoked. Reconnect Gmail and try again.",
            },
            { status: 409 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Check inbox" }));

    expect(
      await screen.findByText(
        "Your Gmail authorization expired or was revoked. Reconnect Gmail and try again.",
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText("Needs attention")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Connect Gmail" }),
    ).toBeInTheDocument();
  });
});

function emptyCandidateQueue() {
  return {
    candidates: [],
    counts: { pending: 0, approved: 0, dismissed: 0 },
  };
}

function createAmbiguousCandidate() {
  return {
    id: "status-proposal",
    updatedAt: "2026-10-29T12:00:00.000Z",
    sourceGmailMessageId: "message-1",
    candidate: {
      company: "Example Corp",
      role: "Software Engineer",
      location: null,
      jobUrl: null,
      dateApplied: null,
      status: "Interview" as const,
      lastUpdated: null,
      nextStep: null,
      contact: null,
      notes: null,
    },
    proposalType: "status_update" as const,
    matchResult: {
      status: "ambiguous" as const,
      reason: "Two possible applications need your review.",
      candidates: [
        {
          candidateId: "application-1",
          company: "Example Corp",
          role: "Software Engineer",
          companySimilarity: 1,
          roleSimilarity: 1,
          score: 1,
        },
        {
          candidateId: "application-2",
          company: "Example Corp",
          role: "Software Engineer",
          companySimilarity: 1,
          roleSimilarity: 1,
          score: 1,
        },
      ],
    },
    selectedMatchCandidateId: null,
    sourceMessage: {
      sender: "recruiting@example.com",
      subject: "Application received",
      receivedAt: "2026-10-29T12:00:00.000Z",
      snippet: "Your interview is scheduled.",
      bodyText: "We would like to schedule your interview.",
    },
  };
}
