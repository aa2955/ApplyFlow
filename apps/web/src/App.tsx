import { useEffect, useState } from "react";
import type {
  ApprovedWorkbookCandidate,
  WorkbookExportConflict,
  WorkbookResolution,
} from "./workbook-export";
import {
  chooseWorkbookDirectory,
  ensureWorkbookPermission,
  isDirectoryPickerSupported,
  listWorkbookNames,
  loadWorkbookSelection,
  saveWorkbookSelection,
  type WorkbookSelection,
} from "./workbook-access";

interface ScanSettings {
  initialScanAt: string;
  lastSuccessfulScanEndAt: string | null;
  updatedAt: string;
}

interface ScanRun {
  id: string;
  startedAt: string;
  windowStart: string;
  windowEnd: string;
  status: "running" | "completed" | "failed";
  completedAt: string | null;
  failureCode: string | null;
  totalMessages: number;
  processedMessages: number;
  currentStage: string;
}

interface GmailStatus {
  available: boolean;
  scanAvailable: boolean;
  geminiConfigured: boolean;
  status:
    "unconfigured" | "disconnected" | "authorizing" | "connected" | "error";
}

interface ApiError {
  error?: string;
  geminiOutputs?: GeminiOutput[];
  omittedGeminiOutputCount?: number;
  responsePreview?: string;
  responsePreviewTruncated?: boolean;
}

interface GeminiOutput {
  gmailMessageId: string;
  subject: string;
  receivedAt: string;
  attempt: number;
  text: string;
  truncated: boolean;
  finishReason: string | null;
  blockReason: string | null;
  textPartCount: number;
}

type ApplicationStatus =
  | "Saved"
  | "Applied"
  | "Assessment"
  | "Interview"
  | "Offer"
  | "Rejected"
  | "Withdrawn"
  | "On Hold";

interface ApplicationCandidate {
  company: string | null;
  role: string | null;
  location: string | null;
  jobUrl: string | null;
  dateApplied: string | null;
  status: ApplicationStatus | null;
  lastUpdated: string | null;
  nextStep: string | null;
  contact: string | null;
  notes: string | null;
}

interface CandidateMatch {
  candidateId: string;
  company: string | null;
  role: string | null;
  companySimilarity: number;
  roleSimilarity: number;
  score: number;
}

interface ReviewCandidate {
  id: string;
  updatedAt: string;
  sourceGmailMessageId: string;
  candidate: ApplicationCandidate;
  proposalType: "new_application" | "status_update";
  matchResult: {
    status: "not_evaluated" | "no_match" | "matched" | "ambiguous";
    reason: string;
    candidates: CandidateMatch[];
  };
  selectedMatchCandidateId: string | null;
  sourceMessage: {
    sender: string;
    subject: string;
    receivedAt: string;
    snippet: string;
    bodyText: string;
  };
}

interface CandidateCounts {
  pending: number;
  approved: number;
  dismissed: number;
}

interface CandidateQueueResponse {
  candidates: ReviewCandidate[];
  counts: CandidateCounts;
}

interface ApprovedCandidatesResponse {
  candidates: ApprovedWorkbookCandidate[];
}

const APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  "Saved",
  "Applied",
  "Assessment",
  "Interview",
  "Offer",
  "Rejected",
  "Withdrawn",
  "On Hold",
];

export default function App() {
  const [settings, setSettings] = useState<ScanSettings | null>(null);
  const [latestScan, setLatestScan] = useState<ScanRun | null>(null);
  const [gmailStatus, setGmailStatus] = useState<GmailStatus | null>(null);
  const [reviewCandidates, setReviewCandidates] = useState<ReviewCandidate[]>(
    [],
  );
  const [candidateCounts, setCandidateCounts] = useState<CandidateCounts>({
    pending: 0,
    approved: 0,
    dismissed: 0,
  });
  const [reviewActionId, setReviewActionId] = useState<string | null>(null);
  const [workbookSelection, setWorkbookSelection] =
    useState<WorkbookSelection | null>(null);
  const [workbookDirectory, setWorkbookDirectory] =
    useState<FileSystemDirectoryHandle | null>(null);
  const [workbookNames, setWorkbookNames] = useState<string[]>([]);
  const [workbookError, setWorkbookError] = useState<string | null>(null);
  const [workbookNotice, setWorkbookNotice] = useState<string | null>(null);
  const [workbookBusy, setWorkbookBusy] = useState(false);
  const [exportConflicts, setExportConflicts] = useState<
    WorkbookExportConflict[]
  >([]);
  const [exportResolutions, setExportResolutions] = useState<
    Record<string, string>
  >({});
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [gmailEmail, setGmailEmail] = useState("");
  const [initialScanDate, setInitialScanDate] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isEditingDate, setIsEditingDate] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [geminiOutputs, setGeminiOutputs] = useState<GeminiOutput[]>([]);
  const [omittedGeminiOutputCount, setOmittedGeminiOutputCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isScanning) {
      return;
    }
    const interval = setInterval(() => {
      void refreshLatestScan();
    }, 1000);
    return () => clearInterval(interval);
  }, [isScanning]);
  const successfulCheckpoint =
    settings?.lastSuccessfulScanEndAt ??
    (latestScan?.status === "completed" ? latestScan.windowEnd : null);
  const isInitialDateLocked = Boolean(successfulCheckpoint);

  useEffect(() => {
    let active = true;

    async function loadState() {
      try {
        const [
          settingsResponse,
          scanResponse,
          gmailResponse,
          candidatesResponse,
        ] = await Promise.all([
          fetch("/api/settings"),
          fetch("/api/scans/latest"),
          fetch("/api/gmail/status"),
          fetch("/api/candidates"),
        ]);
        if (
          !settingsResponse.ok ||
          !scanResponse.ok ||
          !gmailResponse.ok ||
          !candidatesResponse.ok
        ) {
          throw new Error("Could not load local ApplyFlow data.");
        }

        const settingsBody = (await settingsResponse.json()) as {
          settings: ScanSettings | null;
        };
        const scanBody = (await scanResponse.json()) as {
          scan: ScanRun | null;
        };
        const gmailBody = (await gmailResponse.json()) as GmailStatus;
        const candidatesBody =
          (await candidatesResponse.json()) as CandidateQueueResponse;
        if (active) {
          setSettings(settingsBody.settings);
          setLatestScan(scanBody.scan);
          setGmailStatus(gmailBody);
          setReviewCandidates(candidatesBody.candidates);
          setCandidateCounts(candidatesBody.counts);
          setInitialScanDate(
            settingsBody.settings
              ? toLocalDateInput(settingsBody.settings.initialScanAt)
              : "",
          );
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Could not load local ApplyFlow data.",
          );
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void loadState();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (gmailStatus?.status !== "authorizing") {
      return;
    }

    let active = true;
    let timeout: ReturnType<typeof setTimeout>;

    async function refreshAuthorizationStatus() {
      try {
        const response = await fetch("/api/gmail/status");
        if (!response.ok) {
          throw new Error("Could not check the Gmail connection status.");
        }
        const status = (await response.json()) as GmailStatus;
        if (!active) {
          return;
        }
        setGmailStatus(status);
        if (status.status === "authorizing") {
          timeout = setTimeout(() => {
            void refreshAuthorizationStatus();
          }, 1200);
        } else {
          setAuthorizationUrl(null);
          if (status.status === "connected") {
            setNotice(
              "Gmail is connected. You can scan your inbox whenever you are ready.",
            );
          } else {
            setError(
              "Gmail authorization did not complete. You can try connecting again.",
            );
          }
        }
      } catch {
        if (active) {
          setAuthorizationUrl(null);
          setGmailStatus((current) =>
            current ? { ...current, status: "error" } : current,
          );
          setError("Could not check the Gmail connection status.");
        }
      }
    }

    timeout = setTimeout(() => {
      void refreshAuthorizationStatus();
    }, 1200);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [gmailStatus?.status]);

  useEffect(() => {
    let active = true;
    if (!isDirectoryPickerSupported()) {
      return () => {
        active = false;
      };
    }

    void loadWorkbookSelection()
      .then(async (selection) => {
        if (!active || !selection) {
          return;
        }
        setWorkbookDirectory(selection.directoryHandle);
        setWorkbookSelection(selection);
        if (
          (await selection.directoryHandle.queryPermission({
            mode: "readwrite",
          })) === "granted"
        ) {
          const names = await listWorkbookNames(selection.directoryHandle);
          if (active) {
            setWorkbookNames(names);
            if (!names.includes(selection.workbookName)) {
              setWorkbookError(
                "The saved workbook is no longer in the selected folder. Choose the folder and workbook again.",
              );
            }
          }
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setWorkbookError(
            loadError instanceof Error
              ? loadError.message
              : "Could not restore workbook access.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  async function saveSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setIsSaving(true);
    const isEditing = settings !== null;

    try {
      const response = await fetch("/api/settings", {
        method: isEditing ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          initialScanAt: toUtcTimestamp(initialScanDate),
        }),
      });
      const body = (await response.json()) as
        { settings: ScanSettings } | ApiError;
      if (!response.ok || !("settings" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not save your scan setup.",
        );
      }

      setSettings(body.settings);
      setInitialScanDate(toLocalDateInput(body.settings.initialScanAt));
      setIsEditingDate(false);
      setNotice(
        isEditing
          ? "Your initial scan date was updated on this computer."
          : "Your initial scan date is saved on this computer.",
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save your scan setup.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  function cancelDateEdit() {
    if (settings) {
      setInitialScanDate(toLocalDateInput(settings.initialScanAt));
    }
    setIsEditingDate(false);
    setError(null);
    setNotice(null);
  }

  async function checkInbox() {
    setError(null);
    setGeminiOutputs([]);
    setOmittedGeminiOutputCount(0);
    setNotice(null);
    setIsScanning(true);

    try {
      const response = await fetch("/api/scans", { method: "POST" });
      const body = (await response.json()) as
        | {
            result: {
              pagesStored: number;
              messagesStored: number;
              scan: ScanRun;
              geminiOutputs: GeminiOutput[];
              omittedGeminiOutputCount: number;
            };
          }
        | ApiError;
      if (!response.ok || !("result" in body)) {
        setGeminiOutputs(
          "geminiOutputs" in body ? (body.geminiOutputs ?? []) : [],
        );
        setOmittedGeminiOutputCount(
          "omittedGeminiOutputCount" in body
            ? (body.omittedGeminiOutputCount ?? 0)
            : 0,
        );
        await refreshLatestScan();
        try {
          const statusRes = await fetch("/api/gmail/status");
          if (statusRes.ok) {
            const status = (await statusRes.json()) as GmailStatus;
            setGmailStatus(status);
          }
        } catch {
          // ignore
        }
        throw new Error(
          "error" in body && typeof body.error === "string"
            ? body.error
            : "The inbox scan could not start.",
        );
      }

      setGeminiOutputs(body.result.geminiOutputs);
      setOmittedGeminiOutputCount(body.result.omittedGeminiOutputCount);
      setLatestScan(body.result.scan);
      setSettings((current) =>
        current
          ? {
              ...current,
              lastSuccessfulScanEndAt: body.result.scan.windowEnd,
              updatedAt: body.result.scan.completedAt ?? current.updatedAt,
            }
          : current,
      );
      try {
        await refreshCandidates();
      } catch {
        setError(
          "The scan completed, but the review queue could not be refreshed.",
        );
      }
      setNotice(
        `Scan complete. Saved ${body.result.messagesStored} new message(s) from ${body.result.pagesStored} page(s).`,
      );
    } catch (scanError) {
      setError(
        scanError instanceof Error
          ? scanError.message
          : "The inbox scan could not be completed.",
      );
    } finally {
      setIsScanning(false);
    }
  }

  async function connectGmail(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setIsConnecting(true);

    try {
      const response = await fetch("/api/gmail/oauth/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: gmailEmail.trim() }),
      });
      const body = (await response.json()) as
        { authorizationUrl: string } | ApiError;
      if (!response.ok || !("authorizationUrl" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not start Gmail authorization.",
        );
      }
      setAuthorizationUrl(body.authorizationUrl);
      setGmailStatus((current) =>
        current ? { ...current, status: "authorizing" } : current,
      );
      setNotice(
        "Open the secure Google sign-in link to authorize read-only access.",
      );
    } catch (connectError) {
      setError(
        connectError instanceof Error
          ? connectError.message
          : "Could not start Gmail authorization.",
      );
    } finally {
      setIsConnecting(false);
    }
  }

  async function disconnectGmail() {
    setError(null);
    setNotice(null);
    setIsDisconnecting(true);

    try {
      const response = await fetch("/api/gmail/disconnect", {
        method: "POST",
      });
      const body = (await response.json()) as { status: string } | ApiError;
      if (!response.ok || !("status" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not disconnect Gmail.",
        );
      }
      setAuthorizationUrl(null);
      setGmailStatus((current) =>
        current ? { ...current, status: "disconnected" } : current,
      );
      setNotice("The Gmail connection was removed from this computer.");
    } catch (disconnectError) {
      setError(
        disconnectError instanceof Error
          ? disconnectError.message
          : "Could not disconnect Gmail.",
      );
    } finally {
      setIsDisconnecting(false);
    }
  }

  async function refreshLatestScan() {
    const response = await fetch("/api/scans/latest");
    if (response.ok) {
      const body = (await response.json()) as { scan: ScanRun | null };
      setLatestScan(body.scan);
    }
  }

  async function refreshCandidates(): Promise<void> {
    const response = await fetch("/api/candidates");
    if (!response.ok) {
      throw new Error("Could not refresh the candidate review queue.");
    }
    const body = (await response.json()) as CandidateQueueResponse;
    setReviewCandidates(body.candidates);
    setCandidateCounts(body.counts);
  }

  async function saveReviewCandidate(
    id: string,
    candidate: ApplicationCandidate,
  ): Promise<boolean> {
    setError(null);
    setNotice(null);
    setReviewActionId(id);
    try {
      const response = await fetch(
        `/api/candidates/${encodeURIComponent(id)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ candidate }),
        },
      );
      const body = (await response.json()) as
        { candidate: ReviewCandidate } | ApiError;
      if (!response.ok || !("candidate" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not save this candidate.",
        );
      }
      setReviewCandidates((current) =>
        current.map((item) => (item.id === id ? body.candidate : item)),
      );
      setNotice(
        "Candidate details saved; any status-update match was recalculated.",
      );
      return true;
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save this candidate.",
      );
      return false;
    } finally {
      setReviewActionId(null);
    }
  }

  async function decideReviewCandidate(
    id: string,
    reviewStatus: "approved" | "dismissed",
    selectedMatchCandidateId?: string,
  ): Promise<void> {
    setError(null);
    setNotice(null);
    setReviewActionId(id);
    try {
      const response = await fetch(
        `/api/candidates/${encodeURIComponent(id)}/decision`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reviewStatus, selectedMatchCandidateId }),
        },
      );
      const body = (await response.json()) as
        | { status: "approved" | "dismissed"; counts: CandidateCounts }
        | ApiError;
      if (!response.ok || !("counts" in body)) {
        throw new Error(
          "error" in body ? body.error : "Could not save your review decision.",
        );
      }
      setReviewCandidates((current) =>
        current.filter((candidate) => candidate.id !== id),
      );
      setCandidateCounts(body.counts);
      setNotice(
        body.status === "approved"
          ? "Candidate approved and saved locally. No workbook was changed."
          : "Candidate dismissed and saved locally.",
      );
    } catch (decisionError) {
      setError(
        decisionError instanceof Error
          ? decisionError.message
          : "Could not save your review decision.",
      );
    } finally {
      setReviewActionId(null);
    }
  }

  async function chooseWorkbookFolder(): Promise<void> {
    setWorkbookError(null);
    setWorkbookNotice(null);
    setWorkbookBusy(true);
    try {
      const directoryHandle = await chooseWorkbookDirectory();
      await ensureWorkbookPermission(directoryHandle);
      const names = await listWorkbookNames(directoryHandle);
      if (names.length === 0) {
        throw new Error(
          "No .xlsx workbooks were found in that folder. Choose the folder containing your tracker workbook.",
        );
      }
      setWorkbookDirectory(directoryHandle);
      setWorkbookSelection(null);
      setWorkbookNames(names);
      setExportConflicts([]);
      setExportResolutions({});
    } catch (selectionError) {
      if (
        selectionError instanceof DOMException &&
        selectionError.name === "AbortError"
      ) {
        return;
      }
      setWorkbookError(
        selectionError instanceof Error
          ? selectionError.message
          : "Could not access the selected workbook folder.",
      );
    } finally {
      setWorkbookBusy(false);
    }
  }

  async function selectWorkbook(workbookName: string): Promise<void> {
    if (!workbookDirectory || !workbookName) {
      setWorkbookSelection(null);
      return;
    }
    const selection: WorkbookSelection = {
      directoryHandle: workbookDirectory,
      workbookName,
    };
    setWorkbookError(null);
    setWorkbookNotice(null);
    setWorkbookBusy(true);
    try {
      await saveWorkbookSelection(selection);
      setWorkbookSelection(selection);
      setExportConflicts([]);
      setExportResolutions({});
    } catch (selectionError) {
      setWorkbookError(
        selectionError instanceof Error
          ? selectionError.message
          : "Could not save the selected workbook.",
      );
    } finally {
      setWorkbookBusy(false);
    }
  }

  async function exportApprovedWorkbook(): Promise<void> {
    if (!workbookSelection) {
      return;
    }
    setWorkbookError(null);
    setWorkbookNotice(null);
    setWorkbookBusy(true);
    try {
      const { directoryHandle } = workbookSelection;
      await ensureWorkbookPermission(directoryHandle);
      const response = await fetch("/api/candidates/approved");
      const body = (await response.json()) as
        ApprovedCandidatesResponse | ApiError;
      if (!response.ok || !("candidates" in body)) {
        throw new Error(
          "error" in body && body.error
            ? body.error
            : "Could not load approved applications for export.",
        );
      }
      if (body.candidates.length === 0) {
        setExportConflicts([]);
        setExportResolutions({});
        setWorkbookNotice("There are no approved applications to export.");
        return;
      }

      const { applyApprovedCandidates, loadWorkbook, writeWorkbook } =
        await import("./workbook-export");
      const inputHandle = await directoryHandle.getFileHandle(
        workbookSelection.workbookName,
      );
      const inputFile = await inputHandle.getFile();
      const workbook = await loadWorkbook(await inputFile.arrayBuffer());
      const result = applyApprovedCandidates(
        workbook,
        body.candidates,
        parseExportResolutions(exportResolutions),
      );
      if (result.conflicts.length > 0) {
        setExportConflicts(result.conflicts);
        setWorkbookNotice(
          "Review the possible workbook matches below before exporting.",
        );
        return;
      }
      setExportConflicts([]);
      setExportResolutions({});
      if (result.added + result.updated === 0) {
        setWorkbookNotice(
          `No workbook changes were needed. ${result.duplicates} exact duplicate${result.duplicates === 1 ? "" : "s"} skipped; ${result.skipped} item${result.skipped === 1 ? "" : "s"} skipped by you.`,
        );
        return;
      }

      let writable: FileSystemWritableFileStream | null = null;
      try {
        writable = await inputHandle.createWritable({
          keepExistingData: false,
        });
        await writable.write(await writeWorkbook(workbook));
        await writable.close();
      } catch (writeError) {
        if (writable) {
          try {
            await writable.abort(writeError);
          } catch (abortError) {
            throw new AggregateError(
              [writeError, abortError],
              `The workbook update failed and could not be safely rolled back. Check "${workbookSelection.workbookName}" before retrying.`,
              { cause: abortError },
            );
          }
        }
        if (isWorkbookStateConflict(writeError)) {
          throw new Error(
            "The workbook changed on disk while ApplyFlow was preparing the update. Close it in Excel or wait for cloud sync to finish, then choose the folder and workbook again and retry. ApplyFlow did not save the export.",
            { cause: writeError },
          );
        }
        throw writeError;
      }

      setWorkbookNotice(
        `Updated "${workbookSelection.workbookName}" with ${result.added} new application${result.added === 1 ? "" : "s"} and ${result.updated} update${result.updated === 1 ? "" : "s"}. ${result.duplicates} exact duplicate${result.duplicates === 1 ? "" : "s"} skipped.`,
      );
    } catch (exportError) {
      setWorkbookError(
        exportError instanceof Error
          ? exportError.message
          : "Could not export approved applications.",
      );
    } finally {
      setWorkbookBusy(false);
    }
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">YOUR PRIVATE JOB SEARCH</p>
          <h1>ApplyFlow</h1>
        </div>
        <span className="local-badge">
          <span aria-hidden="true" className="local-indicator" />
          Stored locally
        </span>
      </header>

      <section className="welcome-card" aria-labelledby="welcome-title">
        <p className="eyebrow">A calmer way to keep track</p>
        <h2 id="welcome-title">Your next opportunity, organized.</h2>
        <p>
          Set a starting point for your job-search inbox. ApplyFlow keeps scan
          progress on this computer and won&apos;t change your workbook without
          your approval.
        </p>
      </section>

      <section className="setup-card" aria-labelledby="setup-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">GETTING STARTED</p>
            <h2 id="setup-title">Choose where to begin</h2>
          </div>
          <span className="step-number" aria-hidden="true">
            1
          </span>
        </div>

        <form onSubmit={saveSetup}>
          <label htmlFor="initial-scan-date">First scan date</label>
          <p className="field-help">
            Choose the earliest date to include when your inbox connection is
            ready.
          </p>
          <div className="setup-controls">
            <input
              id="initial-scan-date"
              type="date"
              required
              value={initialScanDate}
              disabled={
                isLoading ||
                isInitialDateLocked ||
                (settings !== null && !isEditingDate) ||
                isScanning ||
                latestScan?.status === "running"
              }
              onChange={(event) => setInitialScanDate(event.target.value)}
            />
            {!settings && (
              <button type="submit" disabled={isLoading || isSaving}>
                {isSaving ? "Saving…" : "Save start date"}
              </button>
            )}
            {settings && isEditingDate && (
              <>
                <button type="submit" disabled={isLoading || isSaving}>
                  {isSaving ? "Saving…" : "Save date"}
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={cancelDateEdit}
                >
                  Cancel
                </button>
              </>
            )}
            {settings && !isEditingDate && !isInitialDateLocked && (
              <button
                type="button"
                disabled={
                  isLoading || isScanning || latestScan?.status === "running"
                }
                onClick={() => setIsEditingDate(true)}
              >
                Edit date
              </button>
            )}
          </div>
          {settings && (
            <p className="saved-note">
              {isInitialDateLocked
                ? `Start date locked: ${formatDate(settings.initialScanAt)}`
                : `Start date saved: ${formatDate(settings.initialScanAt)}`}
            </p>
          )}
          {settings && isInitialDateLocked && (
            <p className="field-help">
              The first successful scan locks this date. Later scans resume from
              the saved checkpoint: {formatDateTime(successfulCheckpoint ?? "")}
              .
            </p>
          )}
        </form>

        <div className="divider" />

        <div className="section-heading">
          <div>
            <p className="eyebrow">READ-ONLY ACCESS</p>
            <h2>Connect Gmail</h2>
          </div>
          <span
            className={`connection-badge connection-${gmailStatus?.status ?? "loading"}`}
            role="status"
          >
            {gmailStatus?.status === "connected"
              ? "Connected"
              : gmailStatus?.status === "authorizing"
                ? "Waiting for Google"
                : gmailStatus?.status === "error"
                  ? "Needs attention"
                  : gmailStatus?.status === "unconfigured"
                    ? "Not configured"
                    : gmailStatus?.status === "disconnected"
                      ? "Not connected"
                      : "Loading"}
          </span>
        </div>

        {gmailStatus?.status === "connected" ? (
          <div className="connection-details">
            <p className="field-help">
              ApplyFlow has read-only permission. Disconnecting revokes the
              Google grant and removes its saved credential from this computer.
            </p>
            <button
              type="button"
              disabled={isDisconnecting}
              onClick={() => void disconnectGmail()}
            >
              {isDisconnecting ? "Disconnecting…" : "Disconnect Gmail"}
            </button>
          </div>
        ) : gmailStatus?.available ? (
          <div className="connection-details">
            <p className="field-help">
              Enter the account you want Google to suggest. This address is used
              only as a sign-in hint and is not saved by ApplyFlow.
            </p>
            <form
              className="connection-form"
              onSubmit={(event) => void connectGmail(event)}
            >
              <div className="email-field">
                <label htmlFor="gmail-email">Gmail address</label>
                <input
                  id="gmail-email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={gmailEmail}
                  disabled={
                    isLoading ||
                    isConnecting ||
                    gmailStatus.status === "authorizing"
                  }
                  onChange={(event) => setGmailEmail(event.target.value)}
                />
              </div>
              <button
                type="submit"
                disabled={
                  isLoading ||
                  isConnecting ||
                  gmailStatus.status === "authorizing"
                }
              >
                {isConnecting || gmailStatus.status === "authorizing"
                  ? "Waiting for Google…"
                  : "Connect Gmail"}
              </button>
            </form>
            {authorizationUrl && (
              <a
                className="authorization-link"
                href={authorizationUrl}
                target="_blank"
                rel="noreferrer"
              >
                Continue to Google authorization
              </a>
            )}
          </div>
        ) : (
          <p className="field-help connection-details">
            To enable connection, add your own Google OAuth client ID and secret
            to the ignored <code>apps/server/.env.local</code> file, then
            restart ApplyFlow. See the Gmail setup instructions in the README.
          </p>
        )}

        <div className="divider" />
        <div className="section-heading scan-heading">
          <div>
            <p className="eyebrow">ON-DEMAND SCAN</p>
            <h2>Check your inbox</h2>
          </div>
          <button
            className="primary-button"
            type="button"
            disabled={
              !settings ||
              !gmailStatus?.scanAvailable ||
              gmailStatus.status !== "connected" ||
              isLoading ||
              isEditingDate ||
              isScanning
            }
            onClick={() => void checkInbox()}
          >
            {isScanning ? "Checking…" : "Check inbox"}
          </button>
        </div>

        <p className="field-help scan-help">
          {gmailStatus?.status === "connected"
            ? gmailStatus.scanAvailable
              ? "Scans only run when you ask. ApplyFlow will not change your workbook without approval."
              : gmailStatus.geminiConfigured
                ? "Gmail message retrieval is not available in this setup. No emails will be scanned."
                : "Add GEMINI_API_KEY to apps/server/.env.local and restart ApplyFlow to enable extraction."
            : "Connect Gmail to enable scanning. Scans will only run when you ask."}
        </p>

        <p className="field-help scan-help">
          When you scan, ApplyFlow first filters messages locally and sends only
          likely job-application email text (up to 8,000 characters) to Gemini
          for extraction. Attachments and unrelated messages are not sent.
          Gemini free-tier data handling and quotas apply; this is accepted for
          the prototype and must be revisited before production.
        </p>

        {isScanning && (
          <div className="inline-status" role="status">
            <p>
              Scan in progress ({latestScan?.totalMessages ? `${Math.round((latestScan.processedMessages / Math.max(1, latestScan.totalMessages)) * 100)}%` : "listing..."}):
              Processed {latestScan?.processedMessages ?? 0} of {latestScan?.totalMessages ?? 0} messages.
            </p>
            <div style={{ background: "#e2e8f0", borderRadius: "4px", height: "8px", width: "100%", marginTop: "8px", overflow: "hidden" }}>
              <div style={{
                background: "#2563eb",
                height: "100%",
                width: `${latestScan?.totalMessages ? (latestScan.processedMessages / latestScan.totalMessages) * 100 : 0}%`,
                transition: "width 0.3s ease",
              }} />
            </div>
          </div>
        )}
        {error && (
          <p className="inline-status error-status" role="alert">
            {error}
          </p>
        )}
        {error && geminiOutputs.length > 0 && (
          <div className="inline-status error-status" role="status">
            <strong>Gemini diagnosis</strong>
            <p>
              Last response: attempt{" "}
              {geminiOutputs[geminiOutputs.length - 1].attempt}
              {" · "}finish reason:{" "}
              {geminiOutputs[geminiOutputs.length - 1].finishReason ??
                "not provided"}
              {" · "}block reason:{" "}
              {geminiOutputs[geminiOutputs.length - 1].blockReason ??
                "not provided"}
              {" · "}text parts:{" "}
              {geminiOutputs[geminiOutputs.length - 1].textPartCount}
            </p>
            <p>
              {geminiOutputs[geminiOutputs.length - 1].text.length === 0
                ? "Gemini returned no text."
                : geminiOutputs[geminiOutputs.length - 1].text.trim().length ===
                    0
                  ? `Gemini returned whitespace only (${geminiOutputs[geminiOutputs.length - 1].text.length} characters).`
                  : "Gemini returned text, shown in the local-only response details below."}
            </p>
          </div>
        )}
        {(geminiOutputs.length > 0 || omittedGeminiOutputCount > 0) && (
          <div className="gemini-response-preview">
            <h3>Gemini output (local only)</h3>
            <p>
              These are the model’s raw text responses. They may contain details
              from the emails sent to Gemini. They are held in this page only
              and are not saved by ApplyFlow.
            </p>
            {geminiOutputs.map((output, index) => (
              <details key={`${output.gmailMessageId}-${index}`}>
                <summary>
                  {output.subject || "Email"} —{" "}
                  {formatDateTime(output.receivedAt)}
                </summary>
                <p>
                  Attempt {output.attempt} · finish reason:{" "}
                  {output.finishReason ?? "not provided"} · block reason:{" "}
                  {output.blockReason ?? "not provided"} · text parts:{" "}
                  {output.textPartCount}
                </p>
                <pre>{formatGeminiResponseText(output.text)}</pre>
                {output.truncated && (
                  <p>The response was truncated to 4,000 characters.</p>
                )}
              </details>
            ))}
            {omittedGeminiOutputCount > 0 && (
              <p>
                {omittedGeminiOutputCount} additional response(s) were omitted
                to keep the local result bounded.
              </p>
            )}
          </div>
        )}
        {notice && (
          <p className="inline-status success-status" role="status">
            {notice}
          </p>
        )}
        {latestScan && (
          <div className="last-scan">
            <span>Last scan</span>
            <strong>
              {latestScan.status === "completed"
                ? `Completed ${formatDateTime(latestScan.completedAt ?? latestScan.windowEnd)}`
                : latestScan.status === "running"
                  ? "In progress"
                  : "Failed — checkpoint unchanged"}
            </strong>
          </div>
        )}
      </section>

      <section className="review-card" aria-labelledby="review-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">YOUR REVIEW</p>
            <h2 id="review-title">Application candidates</h2>
          </div>
          <span
            className="review-count"
            aria-label={`${candidateCounts.pending} pending`}
          >
            {candidateCounts.pending} pending
          </span>
        </div>
        <div className="review-summary" aria-label="Review totals">
          <span>Approved: {candidateCounts.approved}</span>
          <span>Dismissed: {candidateCounts.dismissed}</span>
        </div>
        <div className="workbook-export">
          <div>
            <h3>Excel workbook</h3>
            <p className="field-help">
              Apply approved changes directly to your selected workbook.
            </p>
          </div>
          {isDirectoryPickerSupported() ? (
            <>
              <div className="workbook-controls">
                <button
                  type="button"
                  disabled={workbookBusy}
                  onClick={() => void chooseWorkbookFolder()}
                >
                  {workbookSelection
                    ? "Change workbook folder"
                    : "Choose workbook folder"}
                </button>
                {workbookDirectory && workbookNames.length > 0 && (
                  <div className="workbook-select">
                    <label htmlFor="workbook-name">Workbook</label>
                    <select
                      id="workbook-name"
                      value={workbookSelection?.workbookName ?? ""}
                      disabled={workbookBusy}
                      onChange={(event) =>
                        void selectWorkbook(event.target.value)
                      }
                    >
                      <option value="">Select an .xlsx workbook</option>
                      {workbookNames.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <button
                  className="primary-button"
                  type="button"
                  disabled={
                    workbookBusy ||
                    !workbookSelection ||
                    candidateCounts.approved === 0 ||
                    exportConflicts.some(
                      (conflict) => !exportResolutions[conflict.candidateId],
                    )
                  }
                  onClick={() => void exportApprovedWorkbook()}
                >
                  {workbookBusy
                    ? "Working…"
                    : exportConflicts.length > 0
                      ? "Continue export"
                      : "Export approved applications"}
                </button>
              </div>
              {exportConflicts.length > 0 && (
                <div className="export-conflicts">
                  <h4>Review workbook matches</h4>
                  <p className="field-help">
                    Choose how each uncertain match should be handled before
                    continuing.
                  </p>
                  {exportConflicts.map((conflict) => (
                    <div className="export-conflict" key={conflict.candidateId}>
                      <strong>
                        {conflict.company || "Unknown company"}
                        {conflict.role ? ` · ${conflict.role}` : ""}
                      </strong>
                      <p>{conflict.reason}</p>
                      {conflict.matchingRows.map((row) => (
                        <p className="field-help" key={row.rowNumber}>
                          Row {row.rowNumber}: {row.company} · {row.role}
                          {row.dateApplied ? ` · ${row.dateApplied}` : ""}
                        </p>
                      ))}
                      <label
                        htmlFor={`export-resolution-${conflict.candidateId}`}
                      >
                        Resolution
                      </label>
                      <select
                        id={`export-resolution-${conflict.candidateId}`}
                        value={exportResolutions[conflict.candidateId] ?? ""}
                        disabled={workbookBusy}
                        onChange={(event) =>
                          setExportResolutions((current) => ({
                            ...current,
                            [conflict.candidateId]: event.target.value,
                          }))
                        }
                      >
                        <option value="">Choose an action</option>
                        {conflict.proposalType === "new_application" && (
                          <option value="append">
                            Append as a new application
                          </option>
                        )}
                        {conflict.proposalType === "status_update" &&
                          conflict.matchingRows.length === 0 && (
                            <option value="append">
                              Add this update as a new row
                            </option>
                          )}
                        {conflict.proposalType === "status_update" &&
                          conflict.matchingRows.map((row) => (
                            <option
                              key={row.rowNumber}
                              value={`update:${row.rowNumber}`}
                            >
                              Update workbook row {row.rowNumber}
                            </option>
                          ))}
                        <option value="skip">Skip this candidate</option>
                      </select>
                    </div>
                  ))}
                </div>
              )}
              {workbookError && (
                <p className="inline-status error-status" role="alert">
                  {workbookError}
                </p>
              )}
              {workbookNotice && (
                <p className="inline-status success-status" role="status">
                  {workbookNotice}
                </p>
              )}
            </>
          ) : (
            <p className="inline-status">
              Workbook export needs the file and folder picker in Chrome or
              Edge. Your approved applications remain saved locally.
            </p>
          )}
        </div>
        {reviewCandidates.length === 0 ? (
          <p className="field-help empty-review">
            {isLoading
              ? "Loading saved review candidates…"
              : "No candidates are waiting for review. New scan results will appear here."}
          </p>
        ) : (
          <div className="candidate-list">
            {reviewCandidates.map((candidate) => (
              <ReviewCandidateCard
                key={`${candidate.id}-${candidate.updatedAt}`}
                candidate={candidate}
                disabled={reviewActionId !== null}
                saving={reviewActionId === candidate.id}
                onSave={(updated) => saveReviewCandidate(candidate.id, updated)}
                onDecision={(status, selectedId) =>
                  void decideReviewCandidate(candidate.id, status, selectedId)
                }
              />
            ))}
          </div>
        )}
      </section>

      <p className="privacy-note">
        Gmail access is read-only. Approved workbook changes are written
        directly to your selected local workbook.
      </p>
    </main>
  );
}

function isWorkbookStateConflict(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "InvalidStateError") {
    return true;
  }
  return (
    error instanceof Error &&
    error.message.includes(
      "state cached in an interface object was made but the state had changed since it was read from disk",
    )
  );
}

function parseExportResolutions(
  resolutions: Readonly<Record<string, string>>,
): Record<string, WorkbookResolution> {
  const parsed: Record<string, WorkbookResolution> = {};
  for (const [candidateId, value] of Object.entries(resolutions)) {
    if (value === "append" || value === "skip") {
      parsed[candidateId] = { action: value };
      continue;
    }
    const updateMatch = /^update:(\d+)$/.exec(value);
    if (updateMatch) {
      parsed[candidateId] = {
        action: "update",
        rowNumber: Number(updateMatch[1]),
      };
    }
  }
  return parsed;
}

function ReviewCandidateCard({
  candidate,
  disabled,
  saving,
  onSave,
  onDecision,
}: {
  candidate: ReviewCandidate;
  disabled: boolean;
  saving: boolean;
  onSave: (candidate: ApplicationCandidate) => Promise<boolean>;
  onDecision: (
    status: "approved" | "dismissed",
    selectedMatchCandidateId?: string,
  ) => void;
}) {
  const [draft, setDraft] = useState(candidate.candidate);
  const [isEditing, setIsEditing] = useState(false);
  const initialMatch =
    candidate.selectedMatchCandidateId ??
    (candidate.matchResult.status === "matched"
      ? candidate.matchResult.candidates[0]?.candidateId
      : undefined);
  const [selectedMatchCandidateId, setSelectedMatchCandidateId] = useState(
    initialMatch ?? "",
  );

  function updateField(field: keyof ApplicationCandidate, value: string): void {
    setDraft((current) => ({ ...current, [field]: value || null }));
  }

  const hasDraftChanges = Object.keys(draft).some(
    (field) =>
      draft[field as keyof ApplicationCandidate] !==
      candidate.candidate[field as keyof ApplicationCandidate],
  );
  const canApprove =
    candidate.proposalType !== "status_update" ||
    (candidate.matchResult.status === "matched" &&
      candidate.matchResult.candidates.length > 0) ||
    (candidate.matchResult.status === "ambiguous" &&
      Boolean(selectedMatchCandidateId));

  return (
    <article className="candidate-card">
      <div className="candidate-heading">
        <div>
          <span className={`proposal-badge proposal-${candidate.proposalType}`}>
            {candidate.proposalType === "new_application"
              ? "New application"
              : "Status update"}
          </span>
          <h3>
            {draft.company || "Company not identified"}
            {draft.role ? ` · ${draft.role}` : ""}
          </h3>
        </div>
        {candidate.proposalType === "status_update" && (
          <span className={`match-badge match-${candidate.matchResult.status}`}>
            {candidate.matchResult.status.replace("_", " ")}
          </span>
        )}
      </div>

      <div className="source-context">
        <strong>{candidate.sourceMessage.subject || "(no subject)"}</strong>
        <span>
          {candidate.sourceMessage.sender} ·{" "}
          {formatDateTime(candidate.sourceMessage.receivedAt)}
        </span>
        <p>{candidate.sourceMessage.snippet}</p>
        <details>
          <summary>View source email</summary>
          <p className="source-body">{candidate.sourceMessage.bodyText}</p>
        </details>
      </div>

      {candidate.proposalType === "status_update" && (
        <div className="match-explanation">
          <p>{candidate.matchResult.reason}</p>
          {candidate.matchResult.candidates.length > 0 && (
            <ul>
              {candidate.matchResult.candidates.map((match) => (
                <li key={match.candidateId}>
                  {(match.company || "Unknown company") +
                    (match.role ? ` · ${match.role}` : "")}
                  {`: company ${Math.round(match.companySimilarity * 100)}%, role ${Math.round(match.roleSimilarity * 100)}%, combined ${Math.round(match.score * 100)}%`}
                </li>
              ))}
            </ul>
          )}
          {candidate.matchResult.status === "ambiguous" && (
            <div className="match-choice">
              <label htmlFor={`match-${candidate.id}`}>
                Choose the existing application for this update
              </label>
              <select
                id={`match-${candidate.id}`}
                value={selectedMatchCandidateId}
                disabled={disabled}
                onChange={(event) =>
                  setSelectedMatchCandidateId(event.target.value)
                }
              >
                <option value="">Select an application</option>
                {candidate.matchResult.candidates.map((match) => (
                  <option key={match.candidateId} value={match.candidateId}>
                    {(match.company || "Unknown company") +
                      (match.role ? ` · ${match.role}` : "")}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      <div className="candidate-edit-heading">
        <h4>Application details</h4>
        {!isEditing && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setIsEditing(true)}
          >
            Edit fields
          </button>
        )}
      </div>

      <div className="candidate-fields">
        <CandidateTextField
          candidateId={candidate.id}
          field="company"
          label="Company"
          value={draft.company}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="role"
          label="Role"
          value={draft.role}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="location"
          label="Location"
          value={draft.location}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="jobUrl"
          label="Job URL"
          value={draft.jobUrl}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="dateApplied"
          label="Date applied"
          value={draft.dateApplied}
          onChange={updateField}
          disabled={disabled || !isEditing}
          type="date"
        />
        <div className="candidate-field">
          <label htmlFor={`status-${candidate.id}`}>Status</label>
          <select
            id={`status-${candidate.id}`}
            value={draft.status ?? ""}
            disabled={disabled || !isEditing}
            onChange={(event) => updateField("status", event.target.value)}
          >
            <option value="">Not specified</option>
            {APPLICATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>
        <CandidateTextField
          candidateId={candidate.id}
          field="lastUpdated"
          label="Last updated"
          value={draft.lastUpdated}
          onChange={updateField}
          disabled={disabled || !isEditing}
          type="date"
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="nextStep"
          label="Next step"
          value={draft.nextStep}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <CandidateTextField
          candidateId={candidate.id}
          field="contact"
          label="Contact"
          value={draft.contact}
          onChange={updateField}
          disabled={disabled || !isEditing}
        />
        <div className="candidate-field candidate-notes">
          <label htmlFor={`notes-${candidate.id}`}>Notes</label>
          <textarea
            id={`notes-${candidate.id}`}
            value={draft.notes ?? ""}
            disabled={disabled || !isEditing}
            rows={3}
            onChange={(event) => updateField("notes", event.target.value)}
          />
        </div>
      </div>

      <div className="candidate-actions">
        {isEditing && (
          <>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setDraft(candidate.candidate);
                setIsEditing(false);
              }}
            >
              Cancel edits
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                void onSave(draft).then((saved) => {
                  if (saved) {
                    setIsEditing(false);
                  }
                });
              }}
            >
              {saving ? "Saving…" : "Save edits"}
            </button>
          </>
        )}
        <button
          className="primary-button"
          type="button"
          disabled={disabled || !canApprove}
          onClick={() => {
            const approve = async () => {
              if (hasDraftChanges && !(await onSave(draft))) {
                return;
              }
              onDecision("approved", selectedMatchCandidateId || undefined);
            };
            void approve();
          }}
        >
          {hasDraftChanges ? "Save edits & approve" : "Approve"}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onDecision("dismissed")}
        >
          Dismiss
        </button>
      </div>
    </article>
  );
}

function CandidateTextField({
  candidateId,
  field,
  label,
  value,
  onChange,
  disabled,
  type = "text",
}: {
  candidateId: string;
  field: keyof ApplicationCandidate;
  label: string;
  value: string | null;
  onChange: (field: keyof ApplicationCandidate, value: string) => void;
  disabled: boolean;
  type?: "text" | "date";
}) {
  const id = `${candidateId}-${field}`;
  return (
    <div className="candidate-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(field, event.target.value)}
      />
    </div>
  );
}

function toUtcTimestamp(localDate: string): string {
  const [year, month, day] = localDate.split("-").map(Number);
  return new Date(year, month - 1, day).toISOString();
}

function toLocalDateInput(timestamp: string): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDate(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatDateTime(timestamp: string): string {
  return new Date(timestamp).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatGeminiResponseText(text: string): string {
  const characters = Array.from(text);
  if (characters.length === 0) {
    return "(empty response; 0 characters)";
  }
  if (!characters.every((character) => /\s/u.test(character))) {
    return text;
  }

  const visibleWhitespace = characters
    .map((character) => {
      if (character === " ") return "␠";
      if (character === "\t") return "⇥";
      if (character === "\n") return "↵\n";
      if (character === "\r") return "␍";
      return `⟦U+${character.codePointAt(0)!.toString(16).toUpperCase()}⟧`;
    })
    .join("");
  return `${visibleWhitespace}\n(whitespace-only; ${characters.length} characters)`;
}
