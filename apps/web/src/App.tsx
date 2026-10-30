import { useEffect, useState } from "react";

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
}

export default function App() {
  const [settings, setSettings] = useState<ScanSettings | null>(null);
  const [latestScan, setLatestScan] = useState<ScanRun | null>(null);
  const [gmailStatus, setGmailStatus] = useState<GmailStatus | null>(null);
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
  const [notice, setNotice] = useState<string | null>(null);
  const successfulCheckpoint =
    settings?.lastSuccessfulScanEndAt ??
    (latestScan?.status === "completed" ? latestScan.windowEnd : null);
  const isInitialDateLocked = Boolean(successfulCheckpoint);

  useEffect(() => {
    let active = true;

    async function loadState() {
      try {
        const [settingsResponse, scanResponse, gmailResponse] =
          await Promise.all([
            fetch("/api/settings"),
            fetch("/api/scans/latest"),
            fetch("/api/gmail/status"),
          ]);
        if (!settingsResponse.ok || !scanResponse.ok || !gmailResponse.ok) {
          throw new Error("Could not load local ApplyFlow data.");
        }

        const settingsBody = (await settingsResponse.json()) as {
          settings: ScanSettings | null;
        };
        const scanBody = (await scanResponse.json()) as {
          scan: ScanRun | null;
        };
        const gmailBody = (await gmailResponse.json()) as GmailStatus;
        if (active) {
          setSettings(settingsBody.settings);
          setLatestScan(scanBody.scan);
          setGmailStatus(gmailBody);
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
            };
          }
        | ApiError;
      if (!response.ok || !("result" in body)) {
        await refreshLatestScan();
        throw new Error(
          "error" in body ? body.error : "The inbox scan could not start.",
        );
      }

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
          <p className="inline-status" role="status">
            Scan in progress. Your saved checkpoint will update only after all
            fetched messages and extraction results are safely stored.
          </p>
        )}
        {error && (
          <p className="inline-status error-status" role="alert">
            {error}
          </p>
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

      <p className="privacy-note">
        Gmail access is read-only. Review candidates before any workbook
        changes; this build does not modify your workbook.
      </p>
    </main>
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
