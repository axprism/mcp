/**
 * Tool definitions for the AxPrism MCP server.
 *
 * Each tool wraps one (or a few) AxPrism REST endpoint(s), validates input with
 * zod, calls the API, and returns a concise, structured text payload suitable
 * for LLM consumption. Errors are caught centrally and returned as readable
 * `isError` results rather than throwing.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AxPrismApiError, AxPrismClient } from "./client.js";

type TextResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function ok(data: unknown): TextResult {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }] };
}

function fail(message: string): TextResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Wrap a handler so API/validation errors become readable tool errors. */
function guard<A>(fn: (args: A) => Promise<TextResult>) {
  return async (args: A): Promise<TextResult> => {
    try {
      return await fn(args);
    } catch (err) {
      if (err instanceof AxPrismApiError) {
        return fail(`AxPrism API error (HTTP ${err.status}): ${err.message}`);
      }
      return fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}

export function registerTools(server: McpServer, client: AxPrismClient): void {
  // ── get_compliance ──────────────────────────────────────────────────────
  server.tool(
    "get_compliance",
    "Get the AAOIFI Shariah compliance verdict (halal / haram / questionable) for a stock ticker. " +
      "Evaluates debt, cash/interest-bearing-securities, and non-permissible-income ratios against the chosen ruleset, " +
      "plus a business-activity screen. Returns the verdict, reason, confidence, and the underlying ratios/provenance.",
    {
      ticker: z.string().describe("Stock ticker or symbol, e.g. 'AAPL', 'V', '2222' (Saudi Aramco)."),
      standard: z
        .string()
        .optional()
        .describe(
          "Compliance standard / ruleset id. One of: aaoifi (default), msci, dji, ftse, saudi. Use list_rulesets to see thresholds.",
        ),
      period: z
        .enum(["annual", "quarterly"])
        .optional()
        .describe("Reporting period basis for the ratios. Default 'annual'."),
    },
    guard(async ({ ticker, standard, period }) => {
      const data = await client.get(`/api/v1/compliance/${encodeURIComponent(ticker)}`, {
        standard,
        ruleset: standard,
        period,
      });
      return ok(data);
    }),
  );

  // ── screen_compliance (batch) ─────────────────────────────────────────────
  server.tool(
    "screen_compliance",
    "Batch Shariah compliance screen: get verdicts for up to 50 tickers in a single call. " +
      "Returns an array of per-ticker results; tickers with no data return an error entry instead of failing the batch.",
    {
      tickers: z
        .array(z.string())
        .min(1)
        .max(50)
        .describe("List of tickers to screen, e.g. ['AAPL','MSFT','V','TSLA']. Max 50."),
      standard: z
        .string()
        .optional()
        .describe("Compliance standard id (aaoifi default, msci, dji, ftse, saudi)."),
      period: z.enum(["annual", "quarterly"]).optional().describe("Reporting period. Default 'annual'."),
    },
    guard(async ({ tickers, standard, period }) => {
      // The batch endpoint expects {"items": [{"ticker": ...}, ...], ...}.
      const data = await client.post(`/api/v1/compliance/screen`, {
        items: tickers.map((ticker) => ({ ticker })),
        ruleset: standard ?? "aaoifi",
        standard: standard ?? "aaoifi",
        period: period ?? "annual",
      });
      return ok(data);
    }),
  );

  // ── get_financials ────────────────────────────────────────────────────────
  server.tool(
    "get_financials",
    "Get normalized financial statements for a ticker. Data is sourced from SEC EDGAR XBRL (US), ESEF (Europe/IFRS), " +
      "EDINET (Japan) and Bursa Malaysia, normalized to a common concept map so companies are comparable across markets.",
    {
      ticker: z.string().describe("Stock ticker or symbol."),
      statement: z
        .enum(["IS", "BS", "CF"])
        .optional()
        .describe("Statement type: IS = income statement (default), BS = balance sheet, CF = cash flow."),
      period: z.enum(["annual", "quarterly"]).optional().describe("Period basis. Default 'annual'."),
      currency: z.string().optional().describe("Target reporting currency, e.g. 'USD' (default), 'EUR', 'JPY'."),
      history: z
        .string()
        .optional()
        .describe("'latest' (default) for the most recent period, or a number of periods of history to include."),
      scale: z
        .number()
        .int()
        .optional()
        .describe("Divide reported values by this factor (e.g. 1000000 to show millions). Default 1."),
    },
    guard(async ({ ticker, statement, period, currency, history, scale }) => {
      const data = await client.get(`/api/v1/financials/${encodeURIComponent(ticker)}`, {
        statement,
        period,
        currency,
        history,
        scale,
      });
      return ok(data);
    }),
  );

  // ── get_profile ─────────────────────────────────────────────────────────
  server.tool(
    "get_profile",
    "Get company profile / metadata for a ticker: legal name, CIK, ISIN, exchange, SIC code, reporting currency, " +
      "and a fast business-activity Shariah indicator (activity_screen). For a full ratio verdict use get_compliance.",
    {
      ticker: z.string().describe("Stock ticker or symbol."),
    },
    guard(async ({ ticker }) => {
      const data = await client.get(`/api/v1/profile/${encodeURIComponent(ticker)}`);
      return ok(data);
    }),
  );

  // ── screen_securities ──────────────────────────────────────────────────────
  server.tool(
    "screen_securities",
    "Screen / filter a universe of tickers by fundamental and Shariah-compliance criteria. " +
      "Returns only tickers matching ALL supplied filters. Financial thresholds are in USD millions unless noted.",
    {
      tickers: z
        .string()
        .optional()
        .describe("Comma-separated tickers to restrict the universe, e.g. 'AAPL,MSFT,V,TSLA'. Omit for the default universe."),
      verdict: z
        .enum(["halal", "haram", "questionable"])
        .optional()
        .describe("Keep only tickers with this Shariah verdict."),
      revenue_min: z.number().optional().describe("Minimum annual revenue (USD millions)."),
      revenue_max: z.number().optional().describe("Maximum annual revenue (USD millions)."),
      market_cap_min: z.number().optional().describe("Minimum market cap (USD millions)."),
      market_cap_max: z.number().optional().describe("Maximum market cap (USD millions)."),
      debt_ratio_max: z.number().optional().describe("Maximum interest-bearing-debt ratio (0-1), e.g. 0.3."),
      income_ratio_max: z.number().optional().describe("Maximum non-permissible-income ratio (0-1), e.g. 0.05."),
      ruleset: z.string().optional().describe("Compliance ruleset id (aaoifi default)."),
      period: z.enum(["annual", "quarterly"]).optional().describe("Period basis. Default 'annual'."),
      limit: z.number().int().min(1).max(500).optional().describe("Max results to return. Default 50."),
    },
    guard(async (args) => {
      const data = await client.get(`/api/v1/screener`, { ...args });
      return ok(data);
    }),
  );

  // ── search_filings ─────────────────────────────────────────────────────────
  server.tool(
    "search_filings",
    "Full-text search across indexed filing text blocks / MD&A / footnotes. Returns ranked hits with snippet highlighting. " +
      "Use this to find where a concept or phrase is discussed in companies' filings.",
    {
      q: z.string().describe("Search query, e.g. 'supply chain risk', 'goodwill impairment'."),
      ticker: z.string().optional().describe("Restrict search to a single company ticker."),
      form: z.string().optional().describe("Restrict to a filing form type, e.g. '10-K', '10-Q', '8-K'."),
      limit: z.number().int().min(1).max(100).optional().describe("Max results. Default 20."),
    },
    guard(async ({ q, ticker, form, limit }) => {
      const data = await client.get(`/api/v1/text/search`, { q, ticker, form, limit });
      return ok(data);
    }),
  );

  // ── search_symbols ─────────────────────────────────────────────────────────
  server.tool(
    "search_symbols",
    "Symbol lookup: find tradable tickers covered by AxPrism by partial ticker or company name " +
      "(e.g. 'apple', 'AAPL', '2222', 'SAP'). Use to resolve a company name to a ticker before calling other tools.",
    {
      q: z.string().describe("Partial ticker or company name to match."),
      universe: z
        .enum(["auto", "suggested", "sec", "all"])
        .optional()
        .describe("Search universe: auto (default), suggested (top 500 large-caps), sec, or all markets."),
      limit: z.number().int().min(1).max(50).optional().describe("Max suggestions. Default 10."),
    },
    guard(async ({ q, universe, limit }) => {
      const data = await client.get(`/api/v1/symbols`, { q, universe, limit });
      return ok(data);
    }),
  );

  // ── get_pricing (no auth) ───────────────────────────────────────────────
  server.tool(
    "get_pricing",
    "Get the public AxPrism pricing tiers: monthly prices, included features, API-key and daily rate limits. No API key required.",
    {},
    guard(async () => {
      const data = await client.get(`/api/v1/pricing`, undefined, { requireAuth: false });
      return ok(data);
    }),
  );

  // ── list_rulesets (no auth) ───────────────────────────────────────────────
  server.tool(
    "list_rulesets",
    "List supported Shariah compliance standards (aaoifi, msci, dji, ftse, saudi) with their debt / cash / income ratio thresholds. " +
      "Use to choose the `standard` parameter for get_compliance / screen_compliance.",
    {},
    guard(async () => {
      const data = await client.get(`/api/v1/rulesets`, undefined, { requireAuth: false });
      return ok(data);
    }),
  );
}
