import Fastify from "fastify";
import {
  ScanAlreadyRunningError,
  ScanExecutionError,
  ScanNotConfiguredError,
  ScanService,
  type MessagePageSource,
} from "./scans/scan-service.js";
import type { LocalStore } from "./storage/local-store.js";

export interface AppOptions {
  store?: LocalStore;
  messagePageSource?: MessagePageSource;
}

export function createApp(options: AppOptions = {}) {
  const app = Fastify({ logger: true });

  app.get("/api/health", async () => ({ status: "ok" }));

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

    app.get("/api/scans/latest", async () => ({
      scan: store.getLatestScanRun(),
    }));

    app.post("/api/scans", async (request, reply) => {
      if (!options.messagePageSource) {
        return reply.code(503).send({
          error:
            "Gmail scanning is not configured yet. Your local settings are safe; no messages were scanned.",
        });
      }

      const service = new ScanService(store, options.messagePageSource);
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
              causeName:
                error.cause instanceof Error
                  ? error.cause.name
                  : "UnknownError",
            },
            "Inbox scan failed",
          );
          return reply.code(502).send({
            error: error.message,
            scanId: error.scanId,
          });
        }
        throw error;
      }
    });
  }

  return app;
}
