import { createApp } from "./app.js";
import { config } from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SystemCredentialStore } from "./auth/credential-store.js";
import { getGoogleOAuthConfig, GmailOAuthService } from "./auth/gmail-oauth.js";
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
const app = createApp({ store, gmailOAuth });
const port = Number(process.env.PORT ?? 3001);

try {
  await app.listen({ host: "127.0.0.1", port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
