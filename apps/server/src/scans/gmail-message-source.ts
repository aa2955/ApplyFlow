import type { MessagePageSource, ScanWindow } from "./scan-service.js";
import type { SourceMessage } from "../storage/local-store.js";

const GMAIL_API_ROOT = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_BODY_CHARS = 20_000;
const MAX_SNIPPET_CHARS = 1_000;

type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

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
  constructor(
    private readonly getAccessToken: () => Promise<string>,
    private readonly fetcher: Fetcher = fetch,
  ) {}

  async *fetchPages(
    window: ScanWindow,
  ): AsyncIterable<readonly SourceMessage[]> {
    const start = Date.parse(window.windowStart);
    const end = Date.parse(window.windowEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      throw new GmailMessageSourceError("The Gmail scan window is invalid.");
    }

    const accessToken = await this.getAccessToken();
    const query = buildDateQuery(start, end);
    let pageToken: string | null = null;
    const usedPageTokens = new Set<string>();

    do {
      const page = await this.listMessages(accessToken, query, pageToken);
      const messages: SourceMessage[] = [];
      for (const listedMessage of page.messages) {
        try {
          const message = await this.getMessage(accessToken, listedMessage.id);
          const receivedAtMs = Number(message.internalDate);
          if (receivedAtMs < start || receivedAtMs > end) {
            continue;
          }
          messages.push(normalizeMessage(message, new Date().toISOString()));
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
    accessToken: string,
    query: string,
    pageToken: string | null,
  ): Promise<ListedPage> {
    const url = new URL(`${GMAIL_API_ROOT}/messages`);
    url.searchParams.set("q", query);
    url.searchParams.set("maxResults", "500");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const result = await this.requestJson(url, accessToken);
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

  private async getMessage(
    accessToken: string,
    messageId: string,
  ): Promise<GmailMessage> {
    const url = new URL(
      `${GMAIL_API_ROOT}/messages/${encodeURIComponent(messageId)}`,
    );
    url.searchParams.set("format", "full");
    const result = await this.requestJson(url, accessToken);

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

  private async requestJson(url: URL, accessToken: string): Promise<unknown> {
    const response = await this.fetcher(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new GmailMessageSourceError(
        `Gmail API request failed with status ${response.status}.`,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new GmailMessageSourceError(
        "Gmail returned a response that was not valid JSON.",
      );
    }
  }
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
