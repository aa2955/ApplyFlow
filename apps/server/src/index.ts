import { createApp } from "./app.js";
import { config } from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SystemCredentialStore } from "./auth/credential-store.js";
import { getGoogleOAuthConfig, GmailOAuthService } from "./auth/gmail-oauth.js";
import { GmailMessagePageSource } from "./scans/gmail-message-source.js";
import { GeminiExtractionService } from "./scans/gemini-extractor.js";
import { openLocalStore } from "./storage/local-store.js";

config({
  path: join(dirname(fileURLToPath(import.meta.url)), "../.env.local"),
  quiet: true,
});

const store = openLocalStore();
store.recoverInterruptedScans(new Date().toISOString());
const oauthConfig = getGoogleOAuthConfig(process.env);
const gmailOAuth = oauthConfig
  ? new GmailOAuthService(oauthConfig, new SystemCredentialStore())
  : null;
const messagePageSource = gmailOAuth
  ? new GmailMessagePageSource(() => gmailOAuth.getAccessToken(), fetch, {
      getStoredMessage: (messageId) => store.getSourceMessage(messageId),
    })
  : undefined;
const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
const extractor = geminiApiKey
  ? new GeminiExtractionService({
      apiKey: geminiApiKey,
      model: process.env.GEMINI_MODEL?.trim() || undefined,
    })
  : undefined;
const app = createApp({ store, gmailOAuth, messagePageSource, extractor });
const port = Number(process.env.PORT ?? 3001);

try {
  await app.listen({ host: "127.0.0.1", port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
