import { afterEach, describe, expect, it } from "vitest";
import {
  GMAIL_READONLY_SCOPE,
  GmailOAuthService,
  GmailReconnectRequiredError,
  getGoogleOAuthConfig,
  type OAuthClient,
} from "../src/auth/gmail-oauth.js";
import type { CredentialStore } from "../src/auth/credential-store.js";

class MemoryCredentialStore implements CredentialStore {
  value: string | null = null;

  async read(): Promise<string | null> {
    return this.value;
  }

  async write(value: string): Promise<void> {
    this.value = value;
  }

  async delete(): Promise<boolean> {
    const existed = this.value !== null;
    this.value = null;
    return existed;
  }
}

describe("Gmail OAuth", () => {
  let service: GmailOAuthService | undefined;

  afterEach(() => {
    service?.close();
    service = undefined;
  });

  it("requests only the Gmail read-only scope with state and PKCE", async () => {
    const { credentialStore, fakeClient, createService } = createOAuthHarness();
    service = createService();

    const { authorizationUrl } =
      await service.startAuthorization("jobs@example.com");
    const authorization = new URL(authorizationUrl);

    expect(authorization.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(authorization.searchParams.get("login_hint")).toBe(
      "jobs@example.com",
    );
    expect(authorization.searchParams.get("access_type")).toBe("offline");
    expect(authorization.searchParams.get("state")).toBeTruthy();
    expect(authorization.searchParams.get("code_challenge")).toBe(
      "pkce-challenge",
    );
    expect(authorization.searchParams.get("code_challenge_method")).toBe(
      "S256",
    );
    expect(authorization.searchParams.get("redirect_uri")).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/,
    );
    expect(await credentialStore.read()).toBeNull();
    expect(fakeClient.tokenRequest).toBeNull();
  });

  it("validates callback state before exchanging a code and stores tokens securely", async () => {
    const { credentialStore, fakeClient, createService } = createOAuthHarness();
    service = createService();

    const { authorizationUrl } =
      await service.startAuthorization("jobs@example.com");
    const authorization = new URL(authorizationUrl);
    const redirectUri = authorization.searchParams.get("redirect_uri");
    const state = authorization.searchParams.get("state");
    if (!redirectUri || !state) {
      throw new Error(
        "OAuth authorization URL is missing callback parameters.",
      );
    }

    const invalidStateResponse = await fetch(
      `${redirectUri}?state=wrong&code=authorization-code`,
    );
    expect(invalidStateResponse.status).toBe(400);
    expect(fakeClient.tokenRequest).toBeNull();
    expect(await credentialStore.read()).toBeNull();

    const callbackResponse = await fetch(
      `${redirectUri}?state=${encodeURIComponent(state)}&code=authorization-code`,
    );
    expect(callbackResponse.status).toBe(200);
    expect(await callbackResponse.text()).toContain("Gmail is connected");
    expect(fakeClient.tokenRequest).toEqual({
      code: "authorization-code",
      codeVerifier: "pkce-verifier",
    });
    expect(await service.getStatus()).toEqual({
      available: true,
      status: "connected",
    });
    expect(await credentialStore.read()).toContain("refresh-token");
  });

  it("does not store credentials when Google does not issue a refresh token", async () => {
    const { credentialStore, createService } = createOAuthHarness({
      refreshToken: undefined,
    });
    service = createService();

    const { authorizationUrl } =
      await service.startAuthorization("jobs@example.com");
    const authorization = new URL(authorizationUrl);
    const redirectUri = authorization.searchParams.get("redirect_uri");
    const state = authorization.searchParams.get("state");
    if (!redirectUri || !state) {
      throw new Error(
        "OAuth authorization URL is missing callback parameters.",
      );
    }

    const response = await fetch(
      `${redirectUri}?state=${encodeURIComponent(state)}&code=authorization-code`,
    );

    expect(response.status).toBe(502);
    expect(await credentialStore.read()).toBeNull();
    expect(await service.getStatus()).toEqual({
      available: true,
      status: "error",
    });
  });

  it("rejects an invalid email before opening an authorization server", async () => {
    const { createService } = createOAuthHarness();
    service = createService();

    await expect(service.startAuthorization("not-an-email")).rejects.toThrow(
      "Enter a valid email address",
    );
  });

  it("revokes the saved refresh token before deleting the local credential", async () => {
    const { credentialStore, fakeClient, createService } = createOAuthHarness();
    service = createService();
    await credentialStore.write(
      JSON.stringify({
        access_token: "access-token-secret",
        refresh_token: "refresh-token-secret",
        expiry_date: Date.now() + 60_000,
      }),
    );

    await service.disconnect();

    expect(fakeClient.revokedToken).toBe("refresh-token-secret");
    expect(await credentialStore.read()).toBeNull();
    expect(await service.getStatus()).toEqual({
      available: true,
      status: "disconnected",
    });
  });

  it("refreshes access through the OAuth client and preserves the refresh token", async () => {
    const { credentialStore, createService } = createOAuthHarness();
    service = createService();
    await credentialStore.write(
      JSON.stringify({ refresh_token: "refresh-token-secret" }),
    );

    await expect(service.getAccessToken()).resolves.toBe("access-token-secret");

    expect(JSON.parse((await credentialStore.read()) ?? "{}")).toMatchObject({
      access_token: "access-token-secret",
      refresh_token: "refresh-token-secret",
    });
  });

  it("reports invalid local credentials without returning their contents", async () => {
    const { credentialStore, createService } = createOAuthHarness();
    service = createService();
    await credentialStore.write("not-json");

    await expect(service.getStatus()).resolves.toEqual({
      available: true,
      status: "error",
    });
    await expect(service.disconnect()).resolves.toBeUndefined();
    expect(await credentialStore.read()).toBeNull();
  });

  it("reports credential-manager failures instead of treating them as disconnected", async () => {
    const unavailableStore: CredentialStore = {
      async read() {
        throw new Error("Credential manager is unavailable.");
      },
      async write() {},
      async delete() {
        return false;
      },
    };
    service = new GmailOAuthService(
      { clientId: "client-id", clientSecret: "client-secret" },
      unavailableStore,
    );

    await expect(service.getStatus()).rejects.toThrow(
      "Credential manager is unavailable.",
    );
  });

  it("keeps local credentials if Google revocation fails", async () => {
    const { credentialStore, createService } = createOAuthHarness({
      revokeFailure: true,
    });
    service = createService();
    const stored = JSON.stringify({ refresh_token: "refresh-token-secret" });
    await credentialStore.write(stored);

    await expect(service.disconnect()).rejects.toThrow("Google revoke failed.");
    expect(await credentialStore.read()).toBe(stored);
  });

  it("cleans up dead credentials and throws GmailReconnectRequiredError when refresh token has expired (invalid_grant)", async () => {
    const error = new Error("invalid_grant");
    (error as unknown as { response: { data: unknown; status: number } }).response = {
      data: { error: "invalid_grant" },
      status: 400,
    };
    const { credentialStore, createService } = createOAuthHarness({
      getAccessTokenFailure: error,
    });
    service = createService();
    await credentialStore.write(
      JSON.stringify({ refresh_token: "expired-refresh-token" }),
    );

    await expect(service.getAccessToken()).rejects.toThrow(
      GmailReconnectRequiredError,
    );
    expect(await credentialStore.read()).toBeNull();
    expect(await service.getStatus()).toEqual({
      available: true,
      status: "error",
    });
  });

  it("disconnects cleanly when the refresh token is already revoked or invalid (invalid_token)", async () => {
    const error = new Error("invalid_token");
    (error as unknown as { response: { data: unknown; status: number } }).response = {
      data: { error: "invalid_token" },
      status: 400,
    };
    const { credentialStore, createService } = createOAuthHarness({
      revokeTokenError: error,
    });
    service = createService();
    await credentialStore.write(
      JSON.stringify({ refresh_token: "already-revoked-token" }),
    );

    await service.disconnect();

    expect(await credentialStore.read()).toBeNull();
    expect(await service.getStatus()).toEqual({
      available: true,
      status: "disconnected",
    });
  });

  it("requires both local OAuth client values but accepts neither when unconfigured", () => {
    expect(getGoogleOAuthConfig({})).toBeNull();
    expect(() =>
      getGoogleOAuthConfig({ GOOGLE_OAUTH_CLIENT_ID: "client-id" }),
    ).toThrow("Set both GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET");
    expect(
      getGoogleOAuthConfig({
        GOOGLE_OAUTH_CLIENT_ID: " client-id ",
        GOOGLE_OAUTH_CLIENT_SECRET: " client-secret ",
      }),
    ).toEqual({ clientId: "client-id", clientSecret: "client-secret" });
  });
});

function createOAuthHarness(
  options: {
    refreshToken?: string;
    revokeFailure?: boolean;
    getAccessTokenFailure?: Error;
    revokeTokenError?: Error;
  } = {},
) {
  const credentialStore = new MemoryCredentialStore();
  const fakeClient: OAuthClient & {
    redirectUri: string | null;
    tokenRequest: { code: string; codeVerifier?: string } | null;
    revokedToken: string | null;
  } = {
    redirectUri: null,
    tokenRequest: null,
    revokedToken: null,
    credentials: {},
    async generateCodeVerifierAsync() {
      return {
        codeVerifier: "pkce-verifier",
        codeChallenge: "pkce-challenge",
      };
    },
    generateAuthUrl(authorizationOptions) {
      const url = new URL("https://accounts.google.test/o/oauth2/v2/auth");
      if (this.redirectUri) {
        url.searchParams.set("redirect_uri", this.redirectUri);
      }
      for (const [key, value] of Object.entries(authorizationOptions)) {
        if (value !== undefined) {
          url.searchParams.set(
            key,
            Array.isArray(value) ? value.join(" ") : String(value),
          );
        }
      }
      return url.toString();
    },
    async getToken(tokenRequest) {
      this.tokenRequest = tokenRequest;
      const refreshToken = Object.hasOwn(options, "refreshToken")
        ? options.refreshToken
        : "refresh-token-secret";
      const tokens = {
        access_token: "access-token-secret",
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
        expiry_date: Date.now() + 60_000,
      };
      return { tokens };
    },
    setCredentials(credentials) {
      this.credentials = credentials;
    },
    async getAccessToken() {
      if (options.getAccessTokenFailure) {
        throw options.getAccessTokenFailure;
      }
      this.credentials.access_token = "access-token-secret";
      return { token: "access-token-secret" };
    },
    async revokeToken(token) {
      this.revokedToken = token;
      if (options.revokeTokenError) {
        throw options.revokeTokenError;
      }
      if (options.revokeFailure) {
        throw new Error("Google revoke failed.");
      }
      return { success: true };
    },
  };
  const createService = () =>
    new GmailOAuthService(
      { clientId: "client-id", clientSecret: "client-secret" },
      credentialStore,
      (redirectUri) => {
        fakeClient.redirectUri = redirectUri ?? null;
        return fakeClient;
      },
    );

  return { credentialStore, fakeClient, createService };
}
