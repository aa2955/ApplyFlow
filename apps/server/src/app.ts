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
  InvalidGmailAddressError,
  GmailOAuthService,
} from "./auth/gmail-oauth.js";
import {
  InitialScanDateEditError,
  type LocalStore,
} from "./storage/local-store.js";
import {
  GeminiExtractionError,
  type MessageExtractor,
} from "./scans/gemini-extractor.js";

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
          request.log.error(
            {
              scanId: error.scanId,
              failureCode:
                error.cause instanceof GeminiExtractionError
                  ? error.cause.code
                  : "scan_failed",
              causeName:
                error.cause instanceof Error
                  ? error.cause.name
                  : "UnknownError",
            },
            "Inbox scan failed",
          );
          return reply.code(502).send({
            error:
              error.cause instanceof GeminiExtractionError
                ? error.cause.message
                : error.message,
            scanId: error.scanId,
          });
        }
        throw error;
      }
    });
  }

  return app;
}
