import type { MessagePageSource, ScanWindow } from "./scan-service.js";
import type { SourceMessage } from "../storage/local-store.js";

const GMAIL_API_ROOT = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_BODY_CHARS = 20_000;
const MAX_SNIPPET_CHARS = 1_000;
const MAX_ERROR_BODY_BYTES = 8_192;
const GMAIL_ERROR_REASONS = new Set([
  "accessNotConfigured",
  "dailyLimitExceeded",
  "domainPolicy",
  "failedPrecondition",
  "forbidden",
  "insufficientPermissions",
  "mailServiceNotEnabled",
  "rateLimitExceeded",
  "userRateLimitExceeded",
]);

type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface GmailSourceOptions {
  getStoredMessage?: (messageId: string) => SourceMessage | null;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
}

const REQUEST_INTERVAL_MS = 1_000;
const MAX_RATE_LIMIT_RETRIES = 6;
const MAX_RETRY_DELAY_MS = 64_000;

interface ListedMessage {
  id: string;
}

interface ListedPage {
  messages: ListedMessage[];
  nextPageToken: string | null;
}

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailBody {
  data?: string;
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: GmailBody;
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  internalDate: string;
  snippet?: string;
  payload: GmailPart & { headers?: GmailHeader[] };
}

export class GmailMessageSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmailMessageSourceError";
  }
}

export class GmailMessagePageSource implements MessagePageSource {
  private nextRequestAt = 0;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly random: () => number;

  constructor(
    private readonly getAccessToken: () => Promise<string>,
    private readonly fetcher: Fetcher = fetch,
    private readonly options: GmailSourceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  async *fetchPages(
    window: ScanWindow,
  ): AsyncIterable<readonly SourceMessage[]> {
    const start = Date.parse(window.windowStart);
    const end = Date.parse(window.windowEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      throw new GmailMessageSourceError("The Gmail scan window is invalid.");
    }

    const query = buildDateQuery(start, end);
    let pageToken: string | null = null;
    const usedPageTokens = new Set<string>();

    do {
      const page = await this.listMessages(query, pageToken);
      const messages: SourceMessage[] = [];
      for (const listedMessage of page.messages) {
        try {
          const message =
            this.options.getStoredMessage?.(listedMessage.id) ??
            normalizeMessage(
              await this.getMessage(listedMessage.id),
              new Date(this.now()).toISOString(),
            );
          const receivedAtMs = Date.parse(message.receivedAt);
          if (receivedAtMs < start || receivedAtMs > end) {
            continue;
          }
          messages.push(message);
        } catch (error) {
          if (messages.length > 0) {
            yield messages;
          }
          throw error;
        }
      }

      yield messages;
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (usedPageTokens.has(pageToken)) {
          throw new GmailMessageSourceError(
            "Gmail returned a repeated pagination token.",
          );
        }
        usedPageTokens.add(pageToken);
      }
    } while (pageToken);
  }

  private async listMessages(
    query: string,
    pageToken: string | null,
  ): Promise<ListedPage> {
    const url = new URL(`${GMAIL_API_ROOT}/messages`);
    url.searchParams.set("q", query);
    url.searchParams.set("maxResults", "500");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const result = await this.requestJson(url, "listing messages");
    if (!isRecord(result)) {
      throw new GmailMessageSourceError(
        "Gmail returned an invalid message-list response.",
      );
    }

    const rawMessages = result.messages ?? [];
    if (!Array.isArray(rawMessages)) {
      throw new GmailMessageSourceError(
        "Gmail returned an invalid message list.",
      );
    }
    const messages = rawMessages.map((message): ListedMessage => {
      if (!isRecord(message) || typeof message.id !== "string" || !message.id) {
        throw new GmailMessageSourceError(
          "Gmail returned a message without a valid ID.",
        );
      }
      return { id: message.id };
    });

    const nextPageToken = result.nextPageToken;
    if (
      nextPageToken !== undefined &&
      (typeof nextPageToken !== "string" || nextPageToken.length === 0)
    ) {
      throw new GmailMessageSourceError(
        "Gmail returned an invalid pagination token.",
      );
    }

    return {
      messages,
      nextPageToken: typeof nextPageToken === "string" ? nextPageToken : null,
    };
  }

  private async getMessage(messageId: string): Promise<GmailMessage> {
    const url = new URL(
      `${GMAIL_API_ROOT}/messages/${encodeURIComponent(messageId)}`,
    );
    url.searchParams.set("format", "full");
    const result = await this.requestJson(url, "retrieving a message");

    if (
      !isRecord(result) ||
      result.id !== messageId ||
      typeof result.internalDate !== "string" ||
      !/^\d+$/.test(result.internalDate) ||
      !Number.isFinite(Number(result.internalDate)) ||
      !isGmailPart(result.payload)
    ) {
      throw new GmailMessageSourceError(
        "Gmail returned an invalid message response.",
      );
    }
    if (result.snippet !== undefined && typeof result.snippet !== "string") {
      throw new GmailMessageSourceError(
        "Gmail returned an invalid message snippet.",
      );
    }

    return {
      id: result.id,
      internalDate: result.internalDate,
      snippet: result.snippet as string | undefined,
      payload: result.payload,
    };
  }

  private async requestJson(url: URL, operation: string): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const waitMs = this.nextRequestAt - this.now();
      if (waitMs > 0) await this.sleep(waitMs);
      // Resolve credentials again after waits so long scans can refresh expired tokens.
      const accessToken = await this.getAccessToken();
      this.nextRequestAt = this.now() + REQUEST_INTERVAL_MS;
      let response: Response;
      try {
        response = await this.fetcher(url, {
          headers: { authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        const timedOut =
          error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError");
        throw new GmailMessageSourceError(
          timedOut
            ? `Timed out while ${operation} from Gmail. Check your connection and retry.`
            : `Could not reach Gmail while ${operation}. Check your connection and retry.`,
        );
      }
      if (!response.ok) {
        const reason = await readGmailErrorReason(response);
        const rateLimited =
          response.status === 429 ||
          (response.status === 403 &&
            (reason === "rateLimitExceeded" ||
              reason === "userRateLimitExceeded"));
        if (rateLimited && attempt < MAX_RATE_LIMIT_RETRIES) {
          const delay = Math.min(
            1_000 * 2 ** attempt + Math.floor(this.random() * 1_000),
            MAX_RETRY_DELAY_MS,
          );
          const retryAfter = readRetryAfter(
            response.headers.get("retry-after"),
            this.now(),
          );
          // Do not retry earlier than Google's requested delay, or keep a scan waiting indefinitely.
          if (retryAfter <= MAX_RETRY_DELAY_MS) {
            this.nextRequestAt = Math.max(
              this.nextRequestAt,
              this.now() + Math.max(delay, retryAfter),
            );
            continue;
          }
        }
        throw new GmailMessageSourceError(
          `Gmail returned HTTP ${response.status} while ${operation}${reason ? ` (reason: ${reason})` : ""}.${rateLimited ? " Automatic retries stopped. Wait a few minutes before checking the inbox again; the checkpoint was not advanced." : ""}`,
        );
      }
      try {
        return await response.json();
      } catch {
        throw new GmailMessageSourceError(
          `Gmail returned a response that was not valid JSON while ${operation}.`,
        );
      }
    }
  }
}

function readRetryAfter(value: string | null, now: number): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

async function readGmailErrorReason(
  response: Response,
): Promise<string | null> {
  if (!response.body) {
    return null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ERROR_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }

    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isRecord(payload) || !isRecord(payload.error)) {
      return null;
    }
    const errors = payload.error.errors;
    if (!Array.isArray(errors)) {
      return null;
    }
    for (const error of errors) {
      if (
        isRecord(error) &&
        typeof error.reason === "string" &&
        GMAIL_ERROR_REASONS.has(error.reason)
      ) {
        return error.reason;
      }
    }
  } catch {
    // A malformed or unreadable provider response must not replace the safe HTTP error.
  } finally {
    reader.releaseLock();
  }
  return null;
}

function buildDateQuery(startMs: number, endMs: number): string {
  const after = Math.floor(startMs / 1000) - 1;
  const before = Math.floor(endMs / 1000) + 1;
  return `after:${after} before:${before}`;
}

function normalizeMessage(
  message: GmailMessage,
  fetchedAt: string,
): SourceMessage {
  const headers = message.payload.headers ?? [];
  const receivedAt = new Date(Number(message.internalDate)).toISOString();
  const bodyText = getMessageBody(message.payload).slice(0, MAX_BODY_CHARS);
  const snippet = (message.snippet ?? bodyText)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SNIPPET_CHARS);

  return {
    gmailMessageId: message.id,
    receivedAt,
    sender: getHeader(headers, "from"),
    subject: getHeader(headers, "subject"),
    snippet,
    bodyText,
    fetchedAt,
  };
}

function getHeader(headers: GmailHeader[], name: string): string {
  const value = headers.find(
    (header) => header.name.toLowerCase() === name,
  )?.value;
  return (value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 2_000);
}

function getMessageBody(part: GmailPart): string {
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  collectBodyParts(part, textParts, htmlParts);
  if (textParts.length > 0) {
    return textParts.join("\n").trim().slice(0, MAX_BODY_CHARS);
  }
  return htmlParts
    .map(htmlToText)
    .filter(Boolean)
    .join("\n")
    .trim()
    .slice(0, MAX_BODY_CHARS);
}

function collectBodyParts(
  part: GmailPart,
  textParts: string[],
  htmlParts: string[],
): void {
  if (part.filename) {
    return;
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      collectBodyParts(child, textParts, htmlParts);
    }
    return;
  }
  if (part.mimeType !== "text/plain" && part.mimeType !== "text/html") {
    return;
  }
  const data = part.body?.data;
  if (!data) {
    return;
  }
  const decoded = decodeBody(
    data,
    getHeader(part.headers ?? [], "content-type"),
  );
  if (part.mimeType === "text/plain") {
    textParts.push(decoded);
  } else {
    htmlParts.push(decoded);
  }
}

function decodeBody(data: string, contentType: string): string {
  if (!/^[\w\-+/=]*$/.test(data)) {
    throw new GmailMessageSourceError(
      "Gmail returned an invalid encoded message body.",
    );
  }
  const bytes = Buffer.from(data, "base64url");
  const charset = contentType.match(/charset\s*=\s*"?([^;"\s]+)/i)?.[1];
  if (!charset) {
    return bytes.toString("utf8");
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<br\s*\/?>|<\/(?:div|p|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " "),
  )
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .trim();
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi,
    (entity, value: string) => {
      const normalized = value.toLowerCase();
      if (normalized === "amp") return "&";
      if (normalized === "lt") return "<";
      if (normalized === "gt") return ">";
      if (normalized === "quot") return '"';
      if (normalized === "apos") return "'";
      if (normalized === "nbsp") return " ";
      const codePoint = normalized.startsWith("#x")
        ? Number.parseInt(normalized.slice(2), 16)
        : Number.parseInt(normalized.slice(1), 10);
      return Number.isInteger(codePoint) &&
        codePoint > 0 &&
        codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGmailPart(value: unknown): value is GmailMessage["payload"] {
  if (!isRecord(value)) {
    return false;
  }
  if (value.mimeType !== undefined && typeof value.mimeType !== "string") {
    return false;
  }
  if (value.filename !== undefined && typeof value.filename !== "string") {
    return false;
  }
  if (
    value.headers !== undefined &&
    (!Array.isArray(value.headers) ||
      value.headers.some(
        (header) =>
          !isRecord(header) ||
          typeof header.name !== "string" ||
          typeof header.value !== "string",
      ))
  ) {
    return false;
  }
  if (
    value.body !== undefined &&
    (!isRecord(value.body) ||
      (value.body.data !== undefined && typeof value.body.data !== "string"))
  ) {
    return false;
  }
  return (
    value.parts === undefined ||
    (Array.isArray(value.parts) && value.parts.every(isGmailPart))
  );
}
