import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const sourceWriter = {
    write: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  };
  const sourceHandle = {
    getFile: vi.fn(async () => ({
      arrayBuffer: async () => new ArrayBuffer(0),
    })),
    createWritable: vi.fn(async () => sourceWriter),
  };
  const directoryHandle = {
    getFileHandle: vi.fn(async (name: string) => {
      if (name === "tracker-workbook.xlsx") {
        return sourceHandle;
      }
      throw new DOMException("Not found", "NotFoundError");
    }),
  };
  return {
    applyApprovedCandidates: vi.fn(),
    chooseWorkbookDirectory: vi.fn(async () => directoryHandle),
    directoryHandle,
    ensureWorkbookPermission: vi.fn(async () => undefined),
    isDirectoryPickerSupported: vi.fn(() => true),
    listWorkbookNames: vi.fn(async () => ["tracker-workbook.xlsx"]),
    loadWorkbook: vi.fn(async () => ({})),
    loadWorkbookSelection: vi.fn(async () => null),
    sourceHandle,
    sourceWriter,
    saveWorkbookSelection: vi.fn(async () => undefined),
    writeWorkbook: vi.fn(async () => new ArrayBuffer(8)),
  };
});

vi.mock("./workbook-access", () => ({
  chooseWorkbookDirectory: mocks.chooseWorkbookDirectory,
  ensureWorkbookPermission: mocks.ensureWorkbookPermission,
  isDirectoryPickerSupported: mocks.isDirectoryPickerSupported,
  listWorkbookNames: mocks.listWorkbookNames,
  loadWorkbookSelection: mocks.loadWorkbookSelection,
  saveWorkbookSelection: mocks.saveWorkbookSelection,
}));

vi.mock("./workbook-export", () => ({
  applyApprovedCandidates: mocks.applyApprovedCandidates,
  loadWorkbook: mocks.loadWorkbook,
  writeWorkbook: mocks.writeWorkbook,
}));

import App from "./App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function installFetchMock(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/candidates/approved-1" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          candidate: Record<string, unknown>;
        };
        return Response.json({
          candidate: {
            ...reviewCandidate,
            candidate: body.candidate,
          },
        });
      }
      if (
        url === "/api/candidates/approved-1/decision" &&
        init?.method === "POST"
      ) {
        return Response.json({
          status: "approved",
          counts: { pending: 0, approved: 1, dismissed: 0 },
        });
      }
      switch (url) {
        case "/api/settings":
          return Response.json({ settings: null });
        case "/api/scans/latest":
          return Response.json({ scan: null });
        case "/api/gmail/status":
          return Response.json({
            available: false,
            scanAvailable: false,
            geminiConfigured: false,
            status: "unconfigured",
          });
        case "/api/candidates":
          return Response.json({
            candidates: [reviewCandidate],
            counts: { pending: 1, approved: 1, dismissed: 0 },
          });
        case "/api/candidates/approved":
          return Response.json({
            candidates: [
              {
                id: "approved-1",
                candidate: {
                  company: "Example Corp",
                  role: "Engineer",
                  location: null,
                  jobUrl: null,
                  dateApplied: "2026-10-01",
                  status: "Applied",
                  lastUpdated: null,
                  nextStep: null,
                  contact: null,
                  notes: null,
                },
                proposalType: "new_application",
                selectedMatchCandidateId: null,
                targetCandidate: null,
              },
            ],
          });
        default:
          throw new Error(`Unexpected request: ${url}`);
      }
    }),
  );
}

const reviewCandidate = {
  id: "approved-1",
  updatedAt: "2026-10-01T12:00:00.000Z",
  sourceGmailMessageId: "gmail-message-1",
  candidate: {
    company: "Example Corp",
    role: "Engineer",
    location: null,
    jobUrl: null,
    dateApplied: "2026-10-01",
    status: "Applied",
    lastUpdated: null,
    nextStep: null,
    contact: null,
    notes: null,
  },
  proposalType: "new_application",
  matchResult: {
    status: "not_evaluated",
    reason: "New application.",
    candidates: [],
  },
  selectedMatchCandidateId: null,
  sourceMessage: {
    sender: "recruiting@example.com",
    subject: "Application received",
    receivedAt: "2026-10-01T12:00:00.000Z",
    snippet: "We received your application.",
    bodyText: "We received your application.",
  },
};

async function selectWorkbook(): Promise<void> {
  fireEvent.click(
    await screen.findByRole("button", { name: "Choose workbook folder" }),
  );
  const workbookSelect = await screen.findByLabelText("Workbook");
  fireEvent.change(workbookSelect, {
    target: { value: "tracker-workbook.xlsx" },
  });
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Export approved applications" }),
    ).toBeEnabled();
  });
}

describe("workbook export UI", () => {
  it("lets the user edit every application field and saves those edits before approval", async () => {
    installFetchMock();
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit fields" }));
    fireEvent.change(screen.getByLabelText("Company"), {
      target: { value: "Updated Corp" },
    });
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "Senior Engineer" },
    });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "New York" },
    });
    fireEvent.change(screen.getByLabelText("Job URL"), {
      target: { value: "https://example.test/role" },
    });
    fireEvent.change(screen.getByLabelText("Date applied"), {
      target: { value: "2026-10-02" },
    });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "Interview" },
    });
    fireEvent.change(screen.getByLabelText("Last updated"), {
      target: { value: "2026-10-03" },
    });
    fireEvent.change(screen.getByLabelText("Next step"), {
      target: { value: "Schedule interview" },
    });
    fireEvent.change(screen.getByLabelText("Contact"), {
      target: { value: "Recruiter" },
    });
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "Reviewed carefully" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Save edits & approve" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Approve" }),
      ).not.toBeInTheDocument();
    });

    const fetchMock = vi.mocked(fetch);
    const updateCallIndex = fetchMock.mock.calls.findIndex(
      ([url, init]) =>
        String(url) === "/api/candidates/approved-1" && init?.method === "PUT",
    );
    const decisionCallIndex = fetchMock.mock.calls.findIndex(
      ([url, init]) =>
        String(url) === "/api/candidates/approved-1/decision" &&
        init?.method === "POST",
    );
    expect(updateCallIndex).toBeGreaterThan(-1);
    expect(decisionCallIndex).toBeGreaterThan(updateCallIndex);
    expect(
      JSON.parse(String(fetchMock.mock.calls[updateCallIndex][1]?.body)),
    ).toEqual({
      candidate: {
        company: "Updated Corp",
        role: "Senior Engineer",
        location: "New York",
        jobUrl: "https://example.test/role",
        dateApplied: "2026-10-02",
        status: "Interview",
        lastUpdated: "2026-10-03",
        nextStep: "Schedule interview",
        contact: "Recruiter",
        notes: "Reviewed carefully",
      },
    });
  });

  it("updates the selected workbook directly after user approval", async () => {
    installFetchMock();
    mocks.applyApprovedCandidates.mockReturnValue({
      conflicts: [],
      added: 1,
      updated: 0,
      duplicates: 0,
      skipped: 0,
    });

    render(<App />);
    await selectWorkbook();
    fireEvent.click(
      screen.getByRole("button", { name: "Export approved applications" }),
    );

    expect(
      await screen.findByText(/Updated "tracker-workbook\.xlsx"/),
    ).toBeInTheDocument();
    expect(mocks.sourceHandle.createWritable).toHaveBeenCalledWith({
      keepExistingData: false,
    });
    expect(mocks.sourceWriter.write).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
    );
    expect(mocks.sourceWriter.close).toHaveBeenCalledOnce();
    expect(mocks.directoryHandle.getFileHandle).toHaveBeenCalledWith(
      "tracker-workbook.xlsx",
    );
    expect(mocks.saveWorkbookSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        workbookName: "tracker-workbook.xlsx",
      }),
    );
    expect(mocks.saveWorkbookSelection).toHaveBeenCalledTimes(1);
  });

  it("requires a user resolution before exporting a possible match", async () => {
    installFetchMock();
    mocks.applyApprovedCandidates
      .mockReturnValueOnce({
        conflicts: [
          {
            candidateId: "approved-1",
            company: "Example Corp",
            role: "Engineer",
            proposalType: "new_application",
            reason: "A possible duplicate exists.",
            matchingRows: [
              {
                rowNumber: 2,
                company: "Example Corp",
                role: "Engineer",
                dateApplied: "2026-09-30",
              },
            ],
          },
        ],
        added: 0,
        updated: 0,
        duplicates: 0,
        skipped: 0,
      })
      .mockReturnValueOnce({
        conflicts: [],
        added: 1,
        updated: 0,
        duplicates: 0,
        skipped: 0,
      });

    render(<App />);
    await selectWorkbook();
    fireEvent.click(
      screen.getByRole("button", { name: "Export approved applications" }),
    );

    const resolution = await screen.findByLabelText("Resolution");
    const continueButton = screen.getByRole("button", {
      name: "Continue export",
    });
    expect(continueButton).toBeDisabled();
    fireEvent.change(resolution, { target: { value: "append" } });
    expect(continueButton).toBeEnabled();
    fireEvent.click(continueButton);

    expect(
      await screen.findByText(/Updated "tracker-workbook\.xlsx"/),
    ).toBeInTheDocument();
    expect(mocks.applyApprovedCandidates).toHaveBeenCalledTimes(2);
  });

  it("aborts an unsuccessful write to the selected workbook", async () => {
    installFetchMock();
    mocks.applyApprovedCandidates.mockReturnValue({
      conflicts: [],
      added: 1,
      updated: 0,
      duplicates: 0,
      skipped: 0,
    });
    const writeError = new Error("Simulated workbook write failure.");
    mocks.sourceWriter.write.mockRejectedValueOnce(writeError);

    render(<App />);
    await selectWorkbook();
    fireEvent.click(
      screen.getByRole("button", { name: "Export approved applications" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Simulated workbook write failure.",
    );
    expect(mocks.sourceWriter.abort).toHaveBeenCalledWith(writeError);
    expect(mocks.sourceWriter.close).not.toHaveBeenCalled();
  });

  it("explains how to retry if the workbook changed on disk", async () => {
    installFetchMock();
    mocks.applyApprovedCandidates.mockReturnValue({
      conflicts: [],
      added: 1,
      updated: 0,
      duplicates: 0,
      skipped: 0,
    });
    const writeError = new DOMException(
      "An operation that depends on state cached in an interface object was made but the state had changed since it was read from disk.",
      "InvalidStateError",
    );
    mocks.sourceWriter.write.mockRejectedValueOnce(writeError);

    render(<App />);
    await selectWorkbook();
    fireEvent.click(
      screen.getByRole("button", { name: "Export approved applications" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The workbook changed on disk",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "choose the folder and workbook again and retry",
    );
    expect(mocks.sourceWriter.abort).toHaveBeenCalledWith(writeError);
    expect(mocks.sourceWriter.close).not.toHaveBeenCalled();
  });
});
