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

interface ApiError {
  error?: string;
}

export default function App() {
  const [settings, setSettings] = useState<ScanSettings | null>(null);
  const [latestScan, setLatestScan] = useState<ScanRun | null>(null);
  const [initialScanDate, setInitialScanDate] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadState() {
      try {
        const [settingsResponse, scanResponse] = await Promise.all([
          fetch("/api/settings"),
          fetch("/api/scans/latest"),
        ]);
        if (!settingsResponse.ok || !scanResponse.ok) {
          throw new Error("Could not load local ApplyFlow data.");
        }

        const settingsBody = (await settingsResponse.json()) as {
          settings: ScanSettings | null;
        };
        const scanBody = (await scanResponse.json()) as {
          scan: ScanRun | null;
        };
        if (active) {
          setSettings(settingsBody.settings);
          setLatestScan(scanBody.scan);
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

  async function saveSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setIsSaving(true);

    try {
      const response = await fetch("/api/settings", {
        method: "POST",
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
      setNotice("Your initial scan date is saved on this computer.");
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
              disabled={isLoading || Boolean(settings)}
              onChange={(event) => setInitialScanDate(event.target.value)}
            />
            {!settings && (
              <button type="submit" disabled={isLoading || isSaving}>
                {isSaving ? "Saving…" : "Save start date"}
              </button>
            )}
          </div>
          {settings && (
            <p className="saved-note">
              Start date saved: {formatDate(settings.initialScanAt)}
            </p>
          )}
        </form>

        <div className="divider" />

        <div className="section-heading scan-heading">
          <div>
            <p className="eyebrow">ON-DEMAND SCAN</p>
            <h2>Check your inbox</h2>
          </div>
          <button
            className="primary-button"
            type="button"
            disabled={!settings || isLoading || isScanning}
            onClick={() => void checkInbox()}
          >
            {isScanning ? "Checking…" : "Check inbox"}
          </button>
        </div>

        <p className="field-help scan-help">
          Scans only run when you ask. Gmail connection and message scanning are
          not set up yet.
        </p>

        {isScanning && (
          <p className="inline-status" role="status">
            Scan in progress. Your saved checkpoint will update only after all
            fetched pages are safely stored.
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
        Gmail, candidate review, and workbook export are being built in separate
        steps. This build does not connect to Gmail or send email.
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
