// @vitest-environment node

import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  applyApprovedCandidates,
  loadWorkbook,
  writeWorkbook,
  type ApprovedWorkbookCandidate,
  type WorkbookApplication,
} from "./workbook-export";

const headers = [
  "Company",
  "Role",
  "Location",
  "Job URL",
  "Date Applied",
  "Status",
  "Last Updated",
  "Next Step",
  "Contact",
  "Notes",
];

function createWorkbook(): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Sheet1");
  worksheet.addRow(headers);
  const styleRow = worksheet.addRow(Array(headers.length).fill(null));
  styleRow.getCell(1).font = { name: "Arial", size: 10 };
  styleRow.getCell(5).numFmt = "yyyy-mm-dd";
  return workbook;
}

function application(
  overrides: Partial<WorkbookApplication> = {},
): WorkbookApplication {
  return {
    company: "Example Corp",
    role: "Software Engineer",
    location: "Remote",
    jobUrl: "https://example.test/jobs/1",
    dateApplied: "2026-10-01",
    status: "Applied",
    lastUpdated: null,
    nextStep: null,
    contact: null,
    notes: null,
    ...overrides,
  };
}

function approvedCandidate(
  id: string,
  candidate: WorkbookApplication = application(),
  extras: Partial<ApprovedWorkbookCandidate> = {},
): ApprovedWorkbookCandidate {
  return {
    id,
    candidate,
    proposalType: "new_application",
    selectedMatchCandidateId: null,
    targetCandidate: null,
    ...extras,
  };
}

function addWorkbookApplication(
  workbook: ExcelJS.Workbook,
  value: WorkbookApplication,
): number {
  const worksheet = workbook.getWorksheet("Sheet1")!;
  const row = worksheet.addRow([
    value.company,
    value.role,
    value.location,
    value.jobUrl,
    value.dateApplied ? new Date(`${value.dateApplied}T00:00:00.000Z`) : null,
    value.status,
    value.lastUpdated,
    value.nextStep,
    value.contact,
    value.notes,
  ]);
  return row.number;
}

describe("approved workbook export", () => {
  it("maps approved applications to the existing headers and preserves row styles", async () => {
    const workbook = createWorkbook();
    const result = applyApprovedCandidates(
      workbook,
      [approvedCandidate("candidate-1")],
      {},
    );
    const worksheet = workbook.getWorksheet("Sheet1")!;

    expect(result).toMatchObject({
      conflicts: [],
      added: 1,
      updated: 0,
      duplicates: 0,
    });
    const addedRow = worksheet.getRow(2);
    expect(addedRow.getCell(1).value).toBe("Example Corp");
    expect(addedRow.getCell(2).value).toBe("Software Engineer");
    expect(addedRow.getCell(5).value).toBeInstanceOf(Date);
    expect(addedRow.getCell(6).value).toBe("Applied");
    expect(addedRow.getCell(1).font.name).toBe("Arial");
    expect(addedRow.getCell(5).numFmt).toBe("yyyy-mm-dd");

    const bytes = await writeWorkbook(workbook);
    const reloaded = await loadWorkbook(bytes);
    expect(
      reloaded.getWorksheet("Sheet1")?.getRow(2).getCell(1).font.name,
    ).toBe("Arial");
  });

  it("extends the Applications table while retaining its header and style", async () => {
    const workbook = createWorkbook();
    const worksheet = workbook.getWorksheet("Sheet1")!;
    worksheet.addTable({
      name: "Applications",
      ref: "A1:J2",
      headerRow: true,
      columns: headers.map((name) => ({ name })),
      rows: [
        [
          "Existing Corp",
          "Developer",
          null,
          null,
          null,
          "Applied",
          null,
          null,
          null,
          null,
        ],
      ],
    });
    const table = worksheet.getTable("Applications");
    const importedTable = table as ExcelJS.Table & {
      model: { headerRow: boolean; tableRef?: string };
    };
    importedTable.model.headerRow = false;

    const result = applyApprovedCandidates(
      workbook,
      [
        approvedCandidate(
          "candidate-table",
          application({ company: "New Corp", role: "Designer" }),
        ),
      ],
      {},
    );

    expect(result.added).toBe(1);
    expect(worksheet.getRow(3).getCell(1).value).toBe("New Corp");
    expect(importedTable.model.headerRow).toBe(true);
    expect(importedTable.model.tableRef).toBe("A1:J3");

    const bytes = await writeWorkbook(workbook);
    const reloaded = await loadWorkbook(bytes);
    const reloadedTable = reloaded
      .getWorksheet("Sheet1")!
      .getTable("Applications");
    const reloadedImportedTable = reloadedTable as ExcelJS.Table & {
      model: { headerRow: boolean; tableRef?: string };
    };
    expect(reloadedImportedTable.model.headerRow).toBe(true);
    expect(reloadedImportedTable.model.tableRef).toBe("A1:J3");
  });

  it("skips an exact company, role, and date duplicate", () => {
    const workbook = createWorkbook();
    addWorkbookApplication(workbook, application());

    const result = applyApprovedCandidates(
      workbook,
      [approvedCandidate("candidate-duplicate")],
      {},
    );

    expect(result).toMatchObject({
      added: 0,
      duplicates: 1,
      conflicts: [],
    });
  });

  it("asks before appending a possible duplicate and applies the user's choice", () => {
    const workbook = createWorkbook();
    addWorkbookApplication(
      workbook,
      application({ dateApplied: "2026-09-30" }),
    );
    const candidate = approvedCandidate(
      "candidate-partial",
      application({ dateApplied: "2026-10-01" }),
    );

    const preview = applyApprovedCandidates(workbook, [candidate], {});
    expect(preview.conflicts).toMatchObject([
      {
        candidateId: "candidate-partial",
        reason: expect.stringContaining("different or missing"),
        matchingRows: [{ rowNumber: 3 }],
      },
    ]);

    const confirmed = applyApprovedCandidates(workbook, [candidate], {
      "candidate-partial": { action: "append" },
    });
    expect(confirmed).toMatchObject({ added: 1, conflicts: [] });
  });

  it("updates a uniquely matched status row without clearing unspecified values", () => {
    const workbook = createWorkbook();
    const target = application({ notes: "Keep this note" });
    addWorkbookApplication(workbook, target);
    const update = approvedCandidate(
      "status-1",
      application({
        status: "Interview",
        lastUpdated: "2026-10-20",
        notes: null,
      }),
      {
        proposalType: "status_update",
        selectedMatchCandidateId: "application-1",
        targetCandidate: target,
      },
    );

    const result = applyApprovedCandidates(workbook, [update], {});
    const row = workbook.getWorksheet("Sheet1")!.getRow(3);

    expect(result).toMatchObject({ updated: 1, conflicts: [] });
    expect(row.getCell(6).value).toBe("Interview");
    expect(row.getCell(7).value).toBeInstanceOf(Date);
    expect(row.getCell(10).value).toBe("Keep this note");
  });

  it("requires a row choice when a status update has multiple exact matches", () => {
    const workbook = createWorkbook();
    const target = application();
    addWorkbookApplication(workbook, target);
    addWorkbookApplication(workbook, target);
    const update = approvedCandidate(
      "status-ambiguous",
      application({ status: "Interview" }),
      {
        proposalType: "status_update",
        selectedMatchCandidateId: "application-1",
        targetCandidate: target,
      },
    );

    const preview = applyApprovedCandidates(workbook, [update], {});
    expect(
      preview.conflicts[0]?.matchingRows.map((row) => row.rowNumber),
    ).toEqual([3, 4]);

    const confirmed = applyApprovedCandidates(workbook, [update], {
      "status-ambiguous": { action: "update", rowNumber: 4 },
    });
    expect(confirmed.updated).toBe(1);
    expect(workbook.getWorksheet("Sheet1")?.getRow(4).getCell(6).value).toBe(
      "Interview",
    );
    expect(workbook.getWorksheet("Sheet1")?.getRow(3).getCell(6).value).toBe(
      "Applied",
    );
  });

  it("rejects a workbook without the expected sheet or columns", () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Applications").addRow(headers);
    expect(() =>
      applyApprovedCandidates(workbook, [approvedCandidate("candidate-1")], {}),
    ).toThrow('must contain a "Sheet1" worksheet');
  });
});
