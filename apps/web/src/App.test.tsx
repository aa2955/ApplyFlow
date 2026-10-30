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
  it("shows setup and an explicit not-configured message when checking inbox", async () => {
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
          return Response.json({ settings: null });
        }
        if (url === "/api/scans/latest") {
          return Response.json({ scan: null });
        }
        if (url === "/api/scans") {
          return Response.json(
            {
              error:
                "Gmail scanning is not configured yet. Your local settings are safe; no messages were scanned.",
            },
            { status: 503 },
          );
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

    fireEvent.click(await screen.findByRole("button", { name: "Check inbox" }));

    expect(
      await screen.findByText(/Gmail scanning is not configured yet/),
    ).toHaveAttribute("role", "alert");
    expect(fetch).toHaveBeenCalledWith(
      "/api/scans",
      expect.objectContaining({ method: "POST" }),
    );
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
        throw new Error(`Unexpected request: ${String(input)}`);
      }),
    );

    render(<App />);

    expect(await screen.findByText(/Start date saved:/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Last scan/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Completed/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check inbox" })).toBeEnabled();
  });
});
