import ExcelJS, { type TableProperties } from "exceljs";

export interface WorkbookApplication {
  company: string | null;
  role: string | null;
  location: string | null;
  jobUrl: string | null;
  dateApplied: string | null;
  status: string | null;
  lastUpdated: string | null;
  nextStep: string | null;
  contact: string | null;
  notes: string | null;
}

export interface ApprovedWorkbookCandidate {
  id: string;
  candidate: WorkbookApplication;
  proposalType: "new_application" | "status_update";
  selectedMatchCandidateId: string | null;
  targetCandidate: WorkbookApplication | null;
}

export interface WorkbookMatchRow {
  rowNumber: number;
  company: string;
  role: string;
  dateApplied: string;
}

export interface WorkbookExportConflict {
  candidateId: string;
  company: string;
  role: string;
  proposalType: "new_application" | "status_update";
  reason: string;
  matchingRows: WorkbookMatchRow[];
}

export type WorkbookResolution =
  | { action: "append" }
  | { action: "skip" }
  | { action: "update"; rowNumber: number };

export interface WorkbookExportResult {
  conflicts: WorkbookExportConflict[];
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
}

interface ImportedTableModel extends TableProperties {
  tableRef?: string;
  autoFilterRef?: string;
}

interface ImportedTable extends ExcelJS.Table {
  model: ImportedTableModel;
}

const SHEET_NAME = "Sheet1";
const WORKBOOK_FIELDS: Readonly<Record<string, keyof WorkbookApplication>> = {
  Company: "company",
  Role: "role",
  Location: "location",
  "Job URL": "jobUrl",
  "Date Applied": "dateApplied",
  Status: "status",
  "Last Updated": "lastUpdated",
  "Next Step": "nextStep",
  Contact: "contact",
  Notes: "notes",
};

const UPDATE_FIELDS: readonly (keyof WorkbookApplication)[] = [
  "location",
  "jobUrl",
  "status",
  "lastUpdated",
  "nextStep",
  "contact",
  "notes",
];

export function loadWorkbook(buffer: ArrayBuffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  return workbook.xlsx.load(buffer);
}

export async function writeWorkbook(
  workbook: ExcelJS.Workbook,
): Promise<ArrayBuffer> {
  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer).slice().buffer;
}

export function applyApprovedCandidates(
  workbook: ExcelJS.Workbook,
  candidates: readonly ApprovedWorkbookCandidate[],
  resolutions: Readonly<Record<string, WorkbookResolution>>,
): WorkbookExportResult {
  const worksheet = workbook.getWorksheet(SHEET_NAME);
  if (!worksheet) {
    throw new Error(`The workbook must contain a "${SHEET_NAME}" worksheet.`);
  }

  const headerColumns = readHeaderColumns(worksheet);
  const result: WorkbookExportResult = {
    conflicts: [],
    added: 0,
    updated: 0,
    duplicates: 0,
    skipped: 0,
  };

  for (const candidate of candidates) {
    if (candidate.proposalType === "new_application") {
      planNewApplication(
        worksheet,
        headerColumns,
        candidate,
        resolutions,
        result,
      );
    } else {
      planStatusUpdate(
        worksheet,
        headerColumns,
        candidate,
        resolutions,
        result,
      );
    }
  }

  return result;
}

function readHeaderColumns(worksheet: ExcelJS.Worksheet): Map<string, number> {
  const headerColumns = new Map<string, number>();
  const headerRow = worksheet.getRow(1);
  for (let column = 1; column <= worksheet.columnCount; column += 1) {
    const header = normalize(headerRow.getCell(column).text);
    if (header) {
      if (headerColumns.has(header)) {
        throw new Error(`The "${SHEET_NAME}" worksheet has duplicate headers.`);
      }
      headerColumns.set(header, column);
    }
  }

  const missingHeaders = Object.keys(WORKBOOK_FIELDS).filter(
    (header) => !headerColumns.has(normalize(header)),
  );
  if (missingHeaders.length > 0) {
    throw new Error(
      `The "${SHEET_NAME}" worksheet is missing required columns: ${missingHeaders.join(", ")}.`,
    );
  }
  prepareApplicationsTable(worksheet);
  return headerColumns;
}

function planNewApplication(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  candidate: ApprovedWorkbookCandidate,
  resolutions: Readonly<Record<string, WorkbookResolution>>,
  result: WorkbookExportResult,
): void {
  const exactMatches = findRows(
    worksheet,
    headerColumns,
    candidate.candidate,
    true,
  );
  if (exactMatches.length > 0) {
    result.duplicates += 1;
    return;
  }

  const possibleMatches = findRows(
    worksheet,
    headerColumns,
    candidate.candidate,
    false,
  );
  const identityComplete = hasCompleteIdentity(candidate.candidate);
  if (possibleMatches.length > 0 || !identityComplete) {
    const resolution = resolutions[candidate.id];
    if (!resolution) {
      result.conflicts.push(
        makeConflict(
          candidate,
          possibleMatches,
          identityComplete
            ? "A company-and-role match exists with a different or missing application date."
            : "Company, role, and date are needed to rule out an existing application.",
        ),
      );
      return;
    }
    if (resolution.action === "skip") {
      result.skipped += 1;
      return;
    }
    if (resolution.action !== "append") {
      throw new Error("Choose whether to append or skip this new application.");
    }
  }

  appendApplication(worksheet, headerColumns, candidate.candidate);
  result.added += 1;
}

function planStatusUpdate(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  candidate: ApprovedWorkbookCandidate,
  resolutions: Readonly<Record<string, WorkbookResolution>>,
  result: WorkbookExportResult,
): void {
  const target = candidate.targetCandidate;
  const possibleMatches = target
    ? findRows(worksheet, headerColumns, target, false)
    : [];
  const exactMatches = target?.dateApplied
    ? findRows(worksheet, headerColumns, target, true)
    : possibleMatches;
  const matches = exactMatches.length > 0 ? exactMatches : possibleMatches;
  const canChooseAutomatically =
    exactMatches.length === 1 ||
    (possibleMatches.length === 1 && !target?.dateApplied);

  if (canChooseAutomatically) {
    updateApplicationRow(
      worksheet,
      headerColumns,
      matches[0].rowNumber,
      candidate.candidate,
    );
    result.updated += 1;
    return;
  }

  const resolution = resolutions[candidate.id];
  if (!resolution) {
    result.conflicts.push(
      makeConflict(
        candidate,
        matches,
        target
          ? matches.length === 0
            ? "The approved application was not found in the workbook."
            : exactMatches.length === 0
              ? "Only the company and role match; confirm which workbook row to update."
              : "More than one workbook row could match this status update."
          : "The approved update does not have a resolvable approved application.",
      ),
    );
    return;
  }
  if (resolution.action === "skip") {
    result.skipped += 1;
    return;
  }
  if (resolution.action === "append") {
    appendApplication(
      worksheet,
      headerColumns,
      mergeApplication(target, candidate.candidate),
    );
    result.added += 1;
    return;
  }

  if (!matches.some((row) => row.rowNumber === resolution.rowNumber)) {
    throw new Error("Choose a workbook row shown for this status update.");
  }
  updateApplicationRow(
    worksheet,
    headerColumns,
    resolution.rowNumber,
    candidate.candidate,
  );
  result.updated += 1;
}

function findRows(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  candidate: WorkbookApplication,
  requireDate: boolean,
): WorkbookMatchRow[] {
  const company = normalize(candidate.company);
  const role = normalize(candidate.role);
  if (!company || !role) {
    return [];
  }

  const dateApplied = normalizeDate(candidate.dateApplied);
  if (requireDate && !dateApplied) {
    return [];
  }
  const rows: WorkbookMatchRow[] = [];
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = readRowApplication(worksheet, headerColumns, rowNumber);
    if (normalize(row.company) !== company || normalize(row.role) !== role) {
      continue;
    }
    if (
      requireDate &&
      dateApplied &&
      normalizeDate(row.dateApplied) !== dateApplied
    ) {
      continue;
    }
    rows.push({
      rowNumber,
      company: row.company ?? "",
      role: row.role ?? "",
      dateApplied: row.dateApplied ?? "",
    });
  }
  return rows;
}

function readRowApplication(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  rowNumber: number,
): WorkbookApplication {
  const row = worksheet.getRow(rowNumber);
  const application = {} as WorkbookApplication;
  for (const [header, field] of Object.entries(WORKBOOK_FIELDS)) {
    const value = row.getCell(headerColumns.get(normalize(header))!).value;
    application[field] = cellValueToString(value, field);
  }
  return application;
}

function appendApplication(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  application: WorkbookApplication,
): void {
  const table = getApplicationsTable(worksheet);
  let lastUsedRow = 1;
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (row.hasValues) {
      lastUsedRow = Math.max(lastUsedRow, rowNumber);
    }
  });
  const tableEndRow = table ? getTableEndRow(table) : 1;
  const rowNumber = Math.max(lastUsedRow + 1, tableEndRow);
  const row = worksheet.getRow(rowNumber);
  const templateRow = worksheet.getRow(rowNumber - 1);
  if (row.height === undefined) {
    row.height = templateRow.height;
  }
  for (let column = 1; column <= worksheet.columnCount; column += 1) {
    const targetCell = row.getCell(column);
    const templateCell = templateRow.getCell(column);
    if (
      Object.keys(targetCell.style).length === 0 &&
      Object.keys(templateCell.style).length > 0
    ) {
      targetCell.style = structuredClone(templateCell.style);
    }
  }

  for (const [header, field] of Object.entries(WORKBOOK_FIELDS)) {
    const column = headerColumns.get(normalize(header));
    if (column) {
      row.getCell(column).value = cellValueForField(field, application[field]);
    }
  }
  extendApplicationsTable(worksheet, table, rowNumber);
}

function updateApplicationRow(
  worksheet: ExcelJS.Worksheet,
  headerColumns: Map<string, number>,
  rowNumber: number,
  update: WorkbookApplication,
): void {
  const row = worksheet.getRow(rowNumber);
  for (const field of UPDATE_FIELDS) {
    const value = update[field];
    if (value === null) {
      continue;
    }
    const header = Object.entries(WORKBOOK_FIELDS).find(
      ([, mappedField]) => mappedField === field,
    )?.[0];
    const column = header ? headerColumns.get(normalize(header)) : undefined;
    if (column) {
      row.getCell(column).value = cellValueForField(field, value);
    }
  }
}

function cellValueForField(
  field: keyof WorkbookApplication,
  value: string | null,
): ExcelJS.CellValue {
  if (
    value &&
    (field === "dateApplied" || field === "lastUpdated") &&
    isIsoDate(value)
  ) {
    return new Date(`${value}T00:00:00.000Z`);
  }
  return value;
}

function cellValueToString(
  value: ExcelJS.CellValue,
  field: keyof WorkbookApplication,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") {
      return value.text;
    }
    if ("result" in value) {
      return cellValueToString(value.result as ExcelJS.CellValue, field);
    }
    return null;
  }
  if (
    typeof value === "number" &&
    (field === "dateApplied" || field === "lastUpdated")
  ) {
    const excelDate = new Date(Date.UTC(1899, 11, 30) + value * 86_400_000);
    return Number.isFinite(excelDate.getTime())
      ? excelDate.toISOString().slice(0, 10)
      : String(value);
  }
  return String(value);
}

function mergeApplication(
  target: WorkbookApplication | null,
  update: WorkbookApplication,
): WorkbookApplication {
  const merged: WorkbookApplication = {
    company: target?.company ?? null,
    role: target?.role ?? null,
    location: target?.location ?? null,
    jobUrl: target?.jobUrl ?? null,
    dateApplied: target?.dateApplied ?? null,
    status: target?.status ?? null,
    lastUpdated: target?.lastUpdated ?? null,
    nextStep: target?.nextStep ?? null,
    contact: target?.contact ?? null,
    notes: target?.notes ?? null,
  };
  for (const field of UPDATE_FIELDS) {
    if (update[field] !== null) {
      merged[field] = update[field];
    }
  }
  return merged;
}

function makeConflict(
  candidate: ApprovedWorkbookCandidate,
  matchingRows: WorkbookMatchRow[],
  reason: string,
): WorkbookExportConflict {
  return {
    candidateId: candidate.id,
    company:
      candidate.candidate.company ?? candidate.targetCandidate?.company ?? "",
    role: candidate.candidate.role ?? candidate.targetCandidate?.role ?? "",
    proposalType: candidate.proposalType,
    reason,
    matchingRows,
  };
}

function hasCompleteIdentity(
  candidate: WorkbookApplication | null,
): candidate is WorkbookApplication {
  return Boolean(
    candidate?.company?.trim() &&
    candidate.role?.trim() &&
    candidate.dateApplied &&
    isIsoDate(candidate.dateApplied),
  );
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function normalizeDate(value: string | null): string {
  if (!value) {
    return "";
  }
  const trimmed = value.trim();
  return isIsoDate(trimmed) ? trimmed : normalize(trimmed);
}

function normalize(value: string | null): string {
  return (
    value?.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() ?? ""
  );
}

function prepareApplicationsTable(worksheet: ExcelJS.Worksheet): void {
  const table = getApplicationsTable(worksheet);
  if (!table) {
    return;
  }
  const columnsMatch =
    table.columns.length === Object.keys(WORKBOOK_FIELDS).length &&
    table.columns.every(
      (column, index) =>
        normalize(column.name) ===
        normalize(worksheet.getRow(1).getCell(index + 1).text),
    );
  if (columnsMatch) {
    table.headerRow = true;
  }
}

function getApplicationsTable(
  worksheet: ExcelJS.Worksheet,
): ImportedTableModel | null {
  const table = worksheet.getTable("Applications");
  return table ? (table as ImportedTable).model : null;
}

function getTableEndRow(table: ImportedTableModel): number {
  const tableRef = table.tableRef;
  const range = tableRef
    ? /^(\$?[A-Z]+\$?\d+):(\$?[A-Z]+\$?)(\d+)$/i.exec(tableRef)
    : null;
  if (!range) {
    throw new Error(
      'The "Applications" table has an unsupported range and cannot be safely extended.',
    );
  }
  return Number(range[3]);
}

function extendApplicationsTable(
  worksheet: ExcelJS.Worksheet,
  table: ImportedTableModel | null,
  rowNumber: number,
): void {
  if (!table || !table.tableRef) {
    return;
  }
  const range = /^(\$?[A-Z]+\$?\d+):(\$?[A-Z]+\$?)(\d+)$/i.exec(table.tableRef);
  if (!range) {
    throw new Error(
      'The "Applications" table has an unsupported range and cannot be safely extended.',
    );
  }
  const endRow = Math.max(Number(range[3]), rowNumber);
  table.tableRef = `${range[1]}:${range[2]}${endRow}`;
  if (table.autoFilterRef) {
    table.autoFilterRef = `${range[1]}:${range[2]}${endRow}`;
  }
}
