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
    expect(fetch).toHaveBeenCalledWith(
      "/api/scans",
      expect.objectContaining({ method: "POST" }),
    );
    expect(screen.queryByRole("button", { name: "Edit date" })).toBeNull();
    expect(screen.getByLabelText("First scan date")).toBeDisabled();
  });
});
