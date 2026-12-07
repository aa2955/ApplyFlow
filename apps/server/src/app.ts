import Fastify from "fastify";
import {
  ScanAlreadyRunningError,
  ScanExecutionError,
  ScanNotConfiguredError,
  ScanService,
  type MessagePageSource,
} from "./scans/scan-service.js";
import {
  AuthorizationInProgressError,
  GmailNotConnectedError,
  GmailOAuthService,
  GmailReconnectRequiredError,
  InvalidGmailAddressError,
} from "./auth/gmail-oauth.js";
import {
  CandidateMatchResolutionError,
  CandidateNotPendingError,
  CandidateValidationError,
  InitialScanDateEditError,
  validateApplicationCandidate,
  type LocalStore,
} from "./storage/local-store.js";
import {
  GeminiExtractionError,
  type MessageExtractor,
} from "./scans/gemini-extractor.js";
import { GmailMessageSourceError } from "./scans/gmail-message-source.js";
import { matchApplicationUpdate } from "./scans/application-matcher.js";

export interface AppOptions {
  store?: LocalStore;
  messagePageSource?: MessagePageSource;
  extractor?: MessageExtractor;
  gmailOAuth?: GmailOAuthService | null;
}

export function createApp(options: AppOptions = {}) {
  const app = Fastify({ logger: true });

  app.get("/api/health", async () => ({ status: "ok" }));

  app.get("/api/gmail/status", async () => {
    if (!options.gmailOAuth) {
      return {
        available: false,
        scanAvailable: Boolean(options.messagePageSource && options.extractor),
        geminiConfigured: Boolean(options.extractor),
        status: "unconfigured" as const,
      };
    }

    return {
      ...(await options.gmailOAuth.getStatus()),
      scanAvailable: Boolean(options.messagePageSource && options.extractor),
      geminiConfigured: Boolean(options.extractor),
    };
  });

  app.post<{ Body: { email?: string } }>(
    "/api/gmail/oauth/start",
    async (request, reply) => {
      if (!options.gmailOAuth) {
        return reply.code(503).send({
          error:
            "Gmail OAuth is not configured. Add your local OAuth client settings and restart ApplyFlow.",
        });
      }

      try {
        if (typeof request.body?.email !== "string") {
          throw new InvalidGmailAddressError();
        }
        return await options.gmailOAuth.startAuthorization(request.body.email);
      } catch (error) {
        if (error instanceof InvalidGmailAddressError) {
          return reply.code(400).send({ error: error.message });
        }
        if (error instanceof AuthorizationInProgressError) {
          return reply.code(409).send({ error: error.message });
        }
        return reply.code(502).send({
          error:
            "Could not start Gmail authorization. Check the local OAuth configuration and try again.",
        });
      }
    },
  );

  app.post("/api/gmail/disconnect", async (_request, reply) => {
    if (!options.gmailOAuth) {
      return reply.code(503).send({
        error: "Gmail OAuth is not configured.",
      });
    }

    try {
      await options.gmailOAuth.disconnect();
      return { status: "disconnected" as const };
    } catch {
      return reply.code(502).send({
        error:
          "Google could not revoke the Gmail connection. The local credential was kept so you can retry.",
      });
    }
  });

  if (options.gmailOAuth) {
    app.addHook("onClose", async () => {
      options.gmailOAuth?.close();
    });
  }

  if (options.store) {
    const store = options.store;
    app.addHook("onClose", async () => {
      store.close();
    });

    app.get("/api/settings", async () => ({
      settings: store.getSettings(),
    }));

    app.post<{ Body: { initialScanAt?: string } }>(
      "/api/settings",
      async (request, reply) => {
        const { initialScanAt } = request.body ?? {};
        if (typeof initialScanAt !== "string") {
          return reply
            .code(400)
            .send({ error: "Provide an initial scan date." });
        }

        try {
          store.initializeSettings(initialScanAt, new Date().toISOString());
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.includes("UNIQUE constraint failed")
          ) {
            return reply
              .code(409)
              .send({ error: "The initial scan date has already been saved." });
          }
          if (
            error instanceof Error &&
            error.message.includes("initialScanAt")
          ) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }

        return reply.code(201).send({ settings: store.getSettings() });
      },
    );

    app.put<{ Body: { initialScanAt?: string } }>(
      "/api/settings",
      async (request, reply) => {
        const { initialScanAt } = request.body ?? {};
        if (typeof initialScanAt !== "string") {
          return reply
            .code(400)
            .send({ error: "Provide an initial scan date." });
        }
        if (!store.getSettings()) {
          return reply
            .code(404)
            .send({ error: "Save an initial scan date before editing it." });
        }

        try {
          store.updateInitialScanAt(initialScanAt, new Date().toISOString());
        } catch (error) {
          if (error instanceof InitialScanDateEditError) {
            return reply.code(409).send({ error: error.message });
          }
          if (
            error instanceof Error &&
            error.message.includes("initialScanAt")
          ) {
            return reply.code(400).send({ error: error.message });
          }
          throw error;
        }

        return { settings: store.getSettings() };
      },
    );

    app.get("/api/scans/latest", async () => ({
      scan: store.getLatestScanRun(),
    }));

    app.get("/api/candidates", async () => ({
      candidates: store.getPendingCandidates().map((candidate) => {
        const sourceMessage = store.getSourceMessage(
          candidate.sourceGmailMessageId,
        );
        if (!sourceMessage) {
          throw new Error(
            `Source message "${candidate.sourceGmailMessageId}" is missing for candidate "${candidate.id}".`,
          );
        }
        return { ...candidate, sourceMessage };
      }),
      counts: store.getCandidateCounts(),
    }));

    app.get("/api/candidates/approved", async () => {
      const candidates = store.getApprovedCandidates();
      const byId = new Map(
        candidates.map((candidate) => [candidate.id, candidate]),
      );
      return {
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          candidate: candidate.candidate,
          proposalType: candidate.proposalType,
          selectedMatchCandidateId: candidate.selectedMatchCandidateId,
          targetCandidate: candidate.selectedMatchCandidateId
            ? (byId.get(candidate.selectedMatchCandidateId)?.candidate ?? null)
            : null,
        })),
      };
    });

    app.put<{
      Params: { id: string };
      Body: { candidate?: unknown };
    }>("/api/candidates/:id", async (request, reply) => {
      let candidate;
      try {
        candidate = validateApplicationCandidate(request.body?.candidate);
      } catch (error) {
        if (error instanceof CandidateValidationError) {
          return reply.code(400).send({ error: error.message });
        }
        throw error;
      }

      const current = store
        .getPendingCandidates()
        .find((item) => item.id === request.params.id);
      if (!current) {
        return reply.code(404).send({
          error: `No pending candidate exists with id "${request.params.id}".`,
        });
      }
      const matchResult =
        current.proposalType === "status_update"
          ? matchApplicationUpdate(candidate, store.getApprovedApplications())
          : {
              status: "not_evaluated" as const,
              reason:
                "New application event; no existing-application match was proposed.",
              candidates: [],
            };

      try {
        store.updatePendingCandidate(
          current.id,
          candidate,
          matchResult,
          new Date().toISOString(),
        );
      } catch (error) {
        if (error instanceof CandidateNotPendingError) {
          return reply.code(404).send({ error: error.message });
        }
        throw error;
      }

      const updated = store
        .getPendingCandidates()
        .find((item) => item.id === current.id);
      if (!updated) {
        throw new Error(`Updated candidate "${current.id}" was not found.`);
      }
      const sourceMessage = store.getSourceMessage(
        updated.sourceGmailMessageId,
      );
      if (!sourceMessage) {
        throw new Error(
          `Source message "${updated.sourceGmailMessageId}" is missing for candidate "${updated.id}".`,
        );
      }
      return { candidate: { ...updated, sourceMessage } };
    });

    app.post<{
      Params: { id: string };
      Body: {
        reviewStatus?: string;
        selectedMatchCandidateId?: string;
      };
    }>("/api/candidates/:id/decision", async (request, reply) => {
      const reviewStatus = request.body?.reviewStatus;
      if (reviewStatus !== "approved" && reviewStatus !== "dismissed") {
        return reply
          .code(400)
          .send({ error: "Choose approved or dismissed for this candidate." });
      }
      const selectedMatchCandidateId = request.body?.selectedMatchCandidateId;
      if (
        selectedMatchCandidateId !== undefined &&
        typeof selectedMatchCandidateId !== "string"
      ) {
        return reply.code(400).send({
          error: "Choose an application from the proposed match list.",
        });
      }

      try {
        store.decideCandidate(
          request.params.id,
          reviewStatus,
          new Date().toISOString(),
          selectedMatchCandidateId,
        );
      } catch (error) {
        if (error instanceof CandidateNotPendingError) {
          return reply.code(404).send({ error: error.message });
        }
        if (error instanceof CandidateMatchResolutionError) {
          return reply.code(409).send({ error: error.message });
        }
        throw error;
      }
      return {
        status: reviewStatus,
        counts: store.getCandidateCounts(),
      };
    });

    app.post("/api/scans", async (request, reply) => {
      if (!options.messagePageSource) {
        return reply.code(503).send({
          error:
            "Gmail message retrieval is not configured yet. Your local settings are safe; no messages were scanned.",
        });
      }
      if (!options.extractor) {
        return reply.code(503).send({
          error:
            "Gemini extraction is not configured. Add GEMINI_API_KEY to apps/server/.env.local and restart ApplyFlow; no scan was started.",
        });
      }

      if (options.gmailOAuth) {
        const gmailStatus = await options.gmailOAuth.getStatus();
        if (gmailStatus.status !== "connected") {
          return reply.code(409).send({
            error: "Connect Gmail before checking the inbox.",
          });
        }
      }

      const service = new ScanService(
        store,
        options.messagePageSource,
        options.extractor,
      );
      try {
        return { result: await service.run() };
      } catch (error) {
        if (error instanceof ScanNotConfiguredError) {
          return reply.code(409).send({ error: error.message });
        }
        if (error instanceof ScanAlreadyRunningError) {
          return reply.code(409).send({ error: error.message });
        }
        if (error instanceof ScanExecutionError) {
          if (
            error.cause instanceof GmailReconnectRequiredError ||
            error.cause instanceof GmailNotConnectedError
          ) {
            request.log.warn(
              { scanId: error.scanId, causeName: error.cause.name },
              "Inbox scan stopped: Gmail reconnection required",
            );
            return reply.code(409).send({
              error: error.cause.message,
              scanId: error.scanId,
            });
          }

          request.log.error(
            {
              scanId: error.scanId,
              failureCode:
                error.cause instanceof GeminiExtractionError
                  ? error.cause.code
                  : error.cause instanceof GmailMessageSourceError
                    ? "gmail_source_error"
                    : "scan_failed",
              causeName:
                error.cause instanceof Error
                  ? error.cause.name
                  : "UnknownError",
            },
            "Inbox scan failed",
          );
          const responsePreview =
            error.cause instanceof GeminiExtractionError
              ? error.cause.responsePreview
              : undefined;
          const responsePreviewTruncated =
            error.cause instanceof GeminiExtractionError
              ? error.cause.responsePreviewTruncated
              : undefined;
          return reply.code(502).send({
            error:
              error.cause instanceof GeminiExtractionError
                ? error.cause.message
                : error.cause instanceof GmailMessageSourceError
                  ? error.cause.message
                  : error.message,
            scanId: error.scanId,
            ...(responsePreview === undefined
              ? {}
              : { responsePreview, responsePreviewTruncated }),
            geminiOutputs: error.geminiOutputs,
            omittedGeminiOutputCount: error.omittedGeminiOutputCount,
          });
        }
        throw error;
      }
    });
  }

  return app;
}
