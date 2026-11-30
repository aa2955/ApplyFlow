import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { randomBytes } from "node:crypto";
import {
  CodeChallengeMethod,
  OAuth2Client,
  type Credentials,
  type GenerateAuthUrlOpts,
  type GetTokenOptions,
} from "google-auth-library";
import type { CredentialStore } from "./credential-store.js";

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
}

export interface GmailOAuthStatus {
  available: boolean;
  status:
    "unconfigured" | "disconnected" | "authorizing" | "connected" | "error";
}

export interface OAuthClient {
  generateCodeVerifierAsync(): Promise<{
    codeVerifier: string;
    codeChallenge?: string;
  }>;
  generateAuthUrl(options: GenerateAuthUrlOpts): string;
  getToken(options: GetTokenOptions): Promise<{ tokens: Credentials }>;
  setCredentials(credentials: Credentials): void;
  getAccessToken(): Promise<{ token?: string | null }>;
  revokeToken(token: string): Promise<unknown>;
  credentials: Credentials;
}

type OAuthClientFactory = (redirectUri?: string) => OAuthClient;

interface PendingAuthorization {
  state: string;
  codeVerifier: string;
  callbackReceived: boolean;
  client: OAuthClient;
  server: Server;
  timeout: NodeJS.Timeout;
}

export class AuthorizationInProgressError extends Error {
  constructor() {
    super("A Gmail authorization flow is already in progress.");
    this.name = "AuthorizationInProgressError";
  }
}

export class GmailNotConnectedError extends Error {
  constructor() {
    super("Connect a Gmail account before requesting Gmail access.");
    this.name = "GmailNotConnectedError";
  }
}

export class GmailReconnectRequiredError extends Error {
  constructor(
    message = "Your Gmail authorization expired or was revoked. Reconnect Gmail and try again.",
  ) {
    super(message);
    this.name = "GmailReconnectRequiredError";
  }
}

export class InvalidGmailAddressError extends Error {
  constructor() {
    super("Enter a valid email address for the Google sign-in hint.");
    this.name = "InvalidGmailAddressError";
  }
}

export class GmailOAuthService {
  private pending: PendingAuthorization | null = null;
  private isStarting = false;
  private lastStatus: GmailOAuthStatus["status"] = "disconnected";

  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly credentialStore: CredentialStore,
    private readonly createClient: OAuthClientFactory = (redirectUri) =>
      new OAuth2Client(config.clientId, config.clientSecret, redirectUri),
  ) {}

  async getStatus(): Promise<GmailOAuthStatus> {
    if (this.pending || this.isStarting) {
      return { available: true, status: "authorizing" };
    }

    if (this.lastStatus === "error") {
      return { available: true, status: "error" };
    }

    const stored = await this.credentialStore.read();
    if (!stored) {
      this.lastStatus = "disconnected";
      return { available: true, status: "disconnected" };
    }

    try {
      parseStoredCredentials(stored);
    } catch {
      this.lastStatus = "error";
      return { available: true, status: "error" };
    }
    this.lastStatus = "connected";
    return { available: true, status: "connected" };
  }

  async startAuthorization(
    loginHint: string,
  ): Promise<{ authorizationUrl: string }> {
    if (this.pending || this.isStarting) {
      throw new AuthorizationInProgressError();
    }

    const email = loginHint.trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new InvalidGmailAddressError();
    }

    this.isStarting = true;
    let server: Server | undefined;

    try {
      server = createServer((request, response) => {
        void this.handleCallback(request, response);
      });
      await listenOnLoopback(server);
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error(
          "Could not open the local Gmail authorization callback.",
        );
      }

      const redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
      const client = this.createClient(redirectUri);
      const { codeVerifier, codeChallenge } =
        await client.generateCodeVerifierAsync();
      if (!codeVerifier || !codeChallenge) {
        throw new Error("Could not generate the Gmail OAuth PKCE challenge.");
      }
      const state = randomBytes(32).toString("base64url");
      const authorizationUrl = client.generateAuthUrl({
        access_type: "offline",
        include_granted_scopes: true,
        login_hint: email,
        prompt: "consent",
        scope: [GMAIL_READONLY_SCOPE],
        state,
        code_challenge_method: CodeChallengeMethod.S256,
        code_challenge: codeChallenge,
      });

      const pending: PendingAuthorization = {
        state,
        codeVerifier,
        callbackReceived: false,
        client,
        server,
        timeout: setTimeout(() => {
          this.finishAuthorization("error");
        }, CALLBACK_TIMEOUT_MS),
      };
      pending.timeout.unref();
      this.pending = pending;
      this.lastStatus = "authorizing";

      return { authorizationUrl };
    } catch (error) {
      if (server?.listening) {
        server.close();
      }
      this.lastStatus = "error";
      throw error;
    } finally {
      this.isStarting = false;
    }
  }

  async getAccessToken(): Promise<string> {
    const stored = await this.credentialStore.read();
    if (!stored) {
      throw new GmailNotConnectedError();
    }

    const client = this.createClient();
    client.setCredentials(parseStoredCredentials(stored));
    let token: string | null | undefined;
    try {
      const response = await client.getAccessToken();
      token = response.token;
    } catch (error) {
      if (isInvalidOAuthTokenError(error)) {
        await this.credentialStore.delete().catch(() => undefined);
        this.lastStatus = "error";
        throw new GmailReconnectRequiredError();
      }
      throw error;
    }
    if (!token) {
      throw new Error("Google did not return a usable Gmail access token.");
    }

    await this.credentialStore.write(JSON.stringify(client.credentials));
    return token;
  }

  async disconnect(): Promise<void> {
    const stored = await this.credentialStore.read();
    if (!stored) {
      this.lastStatus = "disconnected";
      return;
    }

    let credentials: Credentials;
    try {
      credentials = parseStoredCredentials(stored);
    } catch {
      await this.credentialStore.delete();
      this.lastStatus = "disconnected";
      return;
    }

    if (credentials.refresh_token) {
      const client = this.createClient();
      try {
        await client.revokeToken(credentials.refresh_token);
      } catch (error) {
        if (!isInvalidOAuthTokenError(error)) {
          throw error;
        }
      }
    }

    await this.credentialStore.delete();
    this.lastStatus = "disconnected";
  }

  close(): void {
    this.finishAuthorization("error");
  }

  private async handleCallback(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const pending = this.pending;
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (
      request.method !== "GET" ||
      requestUrl.pathname !== "/oauth2callback" ||
      !pending
    ) {
      sendCallbackPage(
        response,
        404,
        "This authorization request is not active.",
      );
      return;
    }

    if (requestUrl.searchParams.get("state") !== pending.state) {
      sendCallbackPage(
        response,
        400,
        "The authorization response could not be verified. Return to ApplyFlow and try again.",
      );
      return;
    }

    if (pending.callbackReceived) {
      sendCallbackPage(
        response,
        409,
        "This authorization response has already been received.",
      );
      return;
    }
    pending.callbackReceived = true;

    if (requestUrl.searchParams.has("error")) {
      sendCallbackPage(
        response,
        400,
        "Google authorization was not completed. You can close this window.",
      );
      this.finishAuthorization("error");
      return;
    }

    const code = requestUrl.searchParams.get("code");
    if (!code) {
      sendCallbackPage(
        response,
        400,
        "Google did not return an authorization code.",
      );
      this.finishAuthorization("error");
      return;
    }

    try {
      const { tokens } = await pending.client.getToken({
        code,
        codeVerifier: pending.codeVerifier,
      });
      if (this.pending !== pending) {
        throw new Error("The Gmail authorization request is no longer active.");
      }
      if (!tokens.refresh_token) {
        throw new Error("Google did not return an offline refresh token.");
      }

      await this.credentialStore.write(JSON.stringify(tokens));
      sendCallbackPage(
        response,
        200,
        "Gmail is connected to ApplyFlow. You can close this window.",
      );
      this.finishAuthorization("connected");
    } catch {
      sendCallbackPage(
        response,
        502,
        "Gmail could not be connected. Return to ApplyFlow and try again.",
      );
      this.finishAuthorization("error");
    }
  }

  private finishAuthorization(status: "connected" | "error"): void {
    const pending = this.pending;
    if (pending) {
      clearTimeout(pending.timeout);
      pending.server.close();
      this.pending = null;
    }
    this.lastStatus = status;
  }
}

export function getGoogleOAuthConfig(
  environment: NodeJS.ProcessEnv,
): GoogleOAuthConfig | null {
  const clientId = environment.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = environment.GOOGLE_OAUTH_CLIENT_SECRET?.trim();

  if (!clientId && !clientSecret) {
    return null;
  }
  if (!clientId || !clientSecret) {
    throw new Error(
      "Set both GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in apps/server/.env.local.",
    );
  }

  return { clientId, clientSecret };
}

export function isInvalidOAuthTokenError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as {
    message?: string;
    response?: { data?: unknown };
    data?: unknown;
  };
  const message =
    typeof candidate.message === "string" ? candidate.message.toLowerCase() : "";
  const data = candidate.response?.data ?? candidate.data;
  const dataError =
    data &&
    typeof data === "object" &&
    "error" in data &&
    typeof (data as { error?: unknown }).error === "string"
      ? (data as { error: string }).error.toLowerCase()
      : "";
  return (
    message.includes("invalid_grant") ||
    message.includes("invalid_token") ||
    dataError === "invalid_grant" ||
    dataError === "invalid_token"
  );
}

function parseStoredCredentials(value: string): Credentials {
  let credentials: unknown;
  try {
    credentials = JSON.parse(value);
  } catch {
    throw new Error(
      "Stored Gmail credentials are invalid. Disconnect and reconnect Gmail.",
    );
  }

  if (
    typeof credentials !== "object" ||
    credentials === null ||
    !("refresh_token" in credentials) ||
    typeof credentials.refresh_token !== "string"
  ) {
    throw new Error(
      "Stored Gmail credentials are invalid. Disconnect and reconnect Gmail.",
    );
  }

  return credentials as Credentials;
}

function listenOnLoopback(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

function sendCallbackPage(
  response: ServerResponse,
  statusCode: number,
  message: string,
): void {
  const escapedMessage = message
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
  response.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>ApplyFlow Gmail</title><body><p>${escapedMessage}</p></body></html>`,
  );
}
