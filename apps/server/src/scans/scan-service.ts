import { randomUUID } from "node:crypto";
import {
  type LocalStore,
  type ScanRun,
  type SourceMessage,
} from "../storage/local-store.js";
import {
  GeminiExtractionError,
  type MessageExtractor,
} from "./gemini-extractor.js";
import { matchApplicationUpdate } from "./application-matcher.js";
import type { CandidateMatchResult } from "../storage/local-store.js";

export interface ScanWindow {
  windowStart: string;
  windowEnd: string;
}

export interface MessagePageSource {
  fetchPages(window: ScanWindow): AsyncIterable<readonly SourceMessage[]>;
}

export interface ScanResult {
  scan: ScanRun;
  pagesStored: number;
  messagesStored: number;
}

export class ScanNotConfiguredError extends Error {
  constructor() {
    super("Choose an initial scan date before checking the inbox.");
    this.name = "ScanNotConfiguredError";
  }
}

export class ScanAlreadyRunningError extends Error {
  constructor() {
    super("A scan is already in progress.");
    this.name = "ScanAlreadyRunningError";
  }
}

export class ScanExecutionError extends Error {
  constructor(
    readonly scanId: string,
    options: ErrorOptions,
  ) {
    super(
      "The inbox scan failed. The saved checkpoint was not advanced.",
      options,
    );
    this.name = "ScanExecutionError";
  }
}

export class ScanService {
  constructor(
    private readonly store: LocalStore,
    private readonly pageSource: MessagePageSource,
    private readonly extractor?: MessageExtractor,
    private readonly now: () => Date = () => new Date(),
    private readonly createId: () => string = randomUUID,
  ) {}

  async run(): Promise<ScanResult> {
    const startedAt = this.now().toISOString();
    const settings = this.store.getSettings();
    if (!settings) {
      throw new ScanNotConfiguredError();
    }

    const scan: ScanRun = {
      id: this.createId(),
      startedAt,
      windowStart: settings.lastSuccessfulScanEndAt ?? settings.initialScanAt,
      windowEnd: startedAt,
    };

    try {
      this.store.beginScan(scan);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "A scan is already in progress."
      ) {
        throw new ScanAlreadyRunningError();
      }

      throw error;
    }

    let pagesStored = 0;
    let messagesStored = 0;

    try {
      for await (const page of this.pageSource.fetchPages(scan)) {
        messagesStored += this.store.storeFetchedMessages(page);
        pagesStored += 1;
        if (this.extractor) {
          for (const message of page) {
            if (this.store.hasMessageExtraction(message.gmailMessageId)) {
              continue;
            }
            const result = await this.extractor.extract(message);
            if (result) {
              const matchResult: CandidateMatchResult =
                result.kind === "status_update" && result.candidate
                  ? matchApplicationUpdate(
                      result.candidate,
                      this.store.getApprovedApplications(),
                    )
                  : {
                      status: "not_evaluated",
                      reason:
                        result.kind === "new_application"
                          ? "New application event; no existing-application match was proposed."
                          : "Unrelated email; no application match was evaluated.",
                      candidates: [],
                    };
              this.store.recordMessageExtraction(
                message.gmailMessageId,
                result,
                matchResult,
                this.createId(),
                this.now().toISOString(),
              );
            }
          }
        }
      }

      this.store.completeScan(scan.id, this.now().toISOString());
      return { scan, pagesStored, messagesStored };
    } catch (error) {
      try {
        this.store.failScan(
          scan.id,
          error instanceof GeminiExtractionError ? error.code : "scan_failed",
          this.now().toISOString(),
        );
      } catch (stateError) {
        throw new AggregateError(
          [error, stateError],
          "The scan failed and its failure state could not be saved.",
          { cause: stateError },
        );
      }

      throw new ScanExecutionError(scan.id, { cause: error });
    }
  }
}
