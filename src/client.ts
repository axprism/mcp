/**
 * Thin HTTP client for the AxPrism API.
 *
 * Reads configuration from the environment:
 *   AXPRISM_API_KEY  – sent as the `X-API-Key` header (defaults to the public demo key)
 *   AXPRISM_BASE_URL – API origin (defaults to https://axprism.com)
 *   AXPRISM_TIMEOUT_MS   – per-attempt request timeout (default 30000)
 *   AXPRISM_MAX_RETRIES  – retries on transient errors only (default 2, max 5; 0 disables)
 *   AXPRISM_RETRY_BASE_MS – backoff base, doubled per retry with jitter (default 250)
 */

export const DEMO_API_KEY = "axmd_demo_try_axprism_2024";
export const DEFAULT_BASE_URL = "https://axprism.com";

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RETRIES = 2;
export const MAX_RETRIES_CAP = 5;
export const DEFAULT_RETRY_BASE_MS = 250;
/** Only these HTTP statuses are retried. 4xx (incl. 429) are tool errors, never retried. */
export const RETRYABLE_STATUS = new Set([502, 503, 504]);

export interface AxPrismConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function loadConfig(): AxPrismConfig {
  const apiKey = process.env.AXPRISM_API_KEY?.trim() || DEMO_API_KEY;
  let baseUrl = process.env.AXPRISM_BASE_URL?.trim() || DEFAULT_BASE_URL;
  // Normalize: strip a trailing slash so path joins are predictable.
  baseUrl = baseUrl.replace(/\/+$/, "");
  return {
    apiKey,
    baseUrl,
    timeoutMs: intEnv("AXPRISM_TIMEOUT_MS", DEFAULT_TIMEOUT_MS, 1, 600_000),
    maxRetries: intEnv("AXPRISM_MAX_RETRIES", DEFAULT_MAX_RETRIES, 0, MAX_RETRIES_CAP),
    retryBaseMs: intEnv("AXPRISM_RETRY_BASE_MS", DEFAULT_RETRY_BASE_MS, 0, 10_000),
  };
}

/** A query value of undefined/null/"" is dropped so we only send meaningful params. */
export type QueryParams = Record<string, string | number | boolean | undefined | null>;

/** Raised when the API responds with a non-2xx status. Carries a human-readable message. */
export class AxPrismApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "AxPrismApiError";
  }
}

function describeStatus(status: number, serverMsg?: string): string {
  const base: Record<number, string> = {
    400: "Bad request — check the parameters you supplied.",
    401: "Unauthorized — the AXPRISM_API_KEY is missing or invalid.",
    402: "Payment required — your plan does not include this endpoint, or your quota is exhausted. Upgrade at https://axprism.com/pricing.",
    403: "Forbidden — your API key is not permitted to access this resource (tier or scope restriction).",
    404: "Not found — the ticker/resource does not exist or is not covered by AxPrism.",
    429: "Rate limited — too many requests. Slow down or upgrade your plan for a higher daily limit.",
    500: "AxPrism server error — please retry shortly.",
    502: "AxPrism upstream error — please retry shortly.",
    503: "AxPrism is temporarily unavailable — please retry shortly.",
  };
  const friendly = base[status] ?? `Request failed with HTTP ${status}.`;
  return serverMsg ? `${friendly} (server: ${serverMsg})` : friendly;
}

export class AxPrismClient {
  constructor(private readonly config: AxPrismConfig) {}

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  private buildUrl(path: string, query?: QueryParams): string {
    const url = new URL(path.startsWith("/") ? path : `/${path}`, this.config.baseUrl);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  /**
   * Perform a GET request and parse JSON. `requireAuth` controls whether the
   * API key header is attached (public endpoints like /pricing don't need it).
   */
  async get<T = unknown>(
    path: string,
    query?: QueryParams,
    opts: { requireAuth?: boolean } = {},
  ): Promise<T> {
    return this.request<T>("GET", path, { query, requireAuth: opts.requireAuth });
  }

  async post<T = unknown>(
    path: string,
    body?: unknown,
    opts: { requireAuth?: boolean } = {},
  ): Promise<T> {
    return this.request<T>("POST", path, { body, requireAuth: opts.requireAuth });
  }

  private async request<T>(
    method: string,
    path: string,
    opts: { query?: QueryParams; body?: unknown; requireAuth?: boolean },
  ): Promise<T> {
    const requireAuth = opts.requireAuth ?? true;
    const url = this.buildUrl(path, opts.query);

    const headers: Record<string, string> = { Accept: "application/json" };
    if (requireAuth) headers["X-API-Key"] = this.config.apiKey;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";

    const { maxRetries, timeoutMs, retryBaseMs } = this.config;
    let res: Response | undefined;
    let text = "";
    let lastNetworkError: AxPrismApiError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) await sleep(backoffMs(attempt, retryBaseMs));
      // One per-attempt signal covers fetch headers and response body read.
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        res = await fetch(url, {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal,
        });
      } catch (err) {
        lastNetworkError = networkOrTimeoutError(err, this.config.baseUrl, timeoutMs);
        res = undefined;
        continue; // network errors and timeouts are transient
      }
      if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
        await res.arrayBuffer().catch(() => undefined); // drain before retrying
        continue;
      }
      try {
        // Body hang must retry like a network timeout (signal still armed).
        text = await res.text();
      } catch (err) {
        lastNetworkError = networkOrTimeoutError(err, this.config.baseUrl, timeoutMs);
        res = undefined;
        continue;
      }
      break;
    }
    if (!res) throw lastNetworkError!;

    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      const serverMsg = extractServerMessage(parsed);
      throw new AxPrismApiError(res.status, describeStatus(res.status, serverMsg), parsed);
    }

    return parsed as T;
  }
}

function networkOrTimeoutError(
  err: unknown,
  baseUrl: string,
  timeoutMs: number,
): AxPrismApiError {
  const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
  return new AxPrismApiError(
    0,
    timedOut
      ? `Request to AxPrism (${baseUrl}) timed out after ${timeoutMs} ms.`
      : `Network error reaching AxPrism (${baseUrl}): ${
          err instanceof Error ? err.message : String(err)
        }`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with jitter in [0.5, 1.0) of the doubled base, capped at 10 s. */
export function backoffMs(attempt: number, baseMs: number): number {
  const raw = baseMs * 2 ** (attempt - 1);
  return Math.min(10_000, Math.floor(raw * (0.5 + Math.random() * 0.5)));
}

function extractServerMessage(body: unknown): string | undefined {
  if (!body) return undefined;
  if (typeof body === "string") return body.slice(0, 300);
  if (typeof body === "object") {
    const obj = body as Record<string, unknown>;
    const detail = obj.detail ?? obj.error ?? obj.message;
    if (typeof detail === "string") return detail.slice(0, 300);
    if (detail) return JSON.stringify(detail).slice(0, 300);
  }
  return undefined;
}
