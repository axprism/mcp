# AxPrism MCP Server

A [Model Context Protocol](https://modelcontextprotocol.io) server that exposes the **[AxPrism](https://axprism.com)** API as tools for AI assistants — **Cursor**, **Claude Desktop**, **ChatGPT**, and any MCP-compatible client.

AxPrism is an institutional XBRL platform: normalized SEC EDGAR + ESEF + EDINET + Tadawul filings, with first-class **AAOIFI Shariah compliance screening** across five rulesets. This server lets an LLM call the API directly to answer questions like *"Is Visa halal under AAOIFI?"*, *"Show Apple's latest income statement"*, or *"Screen the S&P universe for halal companies with revenue over $10B."*

## Tools

| Tool | AxPrism endpoint | What it does |
|------|------------------|--------------|
| `get_compliance` | `GET /api/v1/compliance/{ticker}` | Shariah verdict (halal / haram / questionable) for a ticker, with ratios + reasoning. |
| `screen_compliance` | `POST /api/v1/compliance/screen` | Batch compliance verdicts for up to 50 tickers in one call. |
| `get_financials` | `GET /api/v1/financials/{ticker}` | Normalized income statement / balance sheet / cash flow (US, EU, JP, MY). |
| `get_profile` | `GET /api/v1/profile/{ticker}` | Company metadata: name, CIK, ISIN, exchange, SIC, activity screen. |
| `screen_securities` | `GET /api/v1/screener` | Filter a universe by revenue, market cap, ratios, and Shariah verdict. |
| `search_filings` | `GET /api/v1/text/search` | Full-text search across filing text blocks / MD&A / footnotes. |
| `search_symbols` | `GET /api/v1/symbols` | Resolve a company name or partial ticker to covered symbols. |
| `get_pricing` | `GET /api/v1/pricing` | Public pricing tiers and limits (no API key required). |
| `list_rulesets` | `GET /api/v1/rulesets` | Supported Shariah standards (aaoifi, msci, dji, ftse, saudi) and thresholds. |

## Requirements

- Node.js >= 18

## Install & build

```bash
cd mcp
npm install
npm run build
```

This compiles TypeScript to `dist/`. The executable entry point is `dist/index.js` (also exposed as the `axprism-mcp` bin).

## Configuration

The server reads two environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `AXPRISM_API_KEY` | `axmd_demo_try_axprism_2024` (public demo key) | Sent as the `X-API-Key` header. |
| `AXPRISM_BASE_URL` | `https://axprism.com` | API origin. |
| `AXPRISM_TIMEOUT_MS` | `30000` | Per-attempt request timeout. |
| `AXPRISM_MAX_RETRIES` | `2` | Retries on transient errors only (network error, timeout, HTTP 502/503/504). 4xx, including 429, is never retried. `0` disables. Max 5. |
| `AXPRISM_RETRY_BASE_MS` | `250` | Backoff base, doubled per retry with jitter, capped at 10 s. |

The demo key works out of the box for trying it out. Get your own key at [axprism.com](https://axprism.com).

## Public remote MCP (Streamable HTTP)

The hosted server is:

**https://qelorum.com/mcp**

Discovery: **https://qelorum.com/.well-known/mcp.json** (no login). Docs: **https://qelorum.com/developers#mcp**.

`initialize` and `tools/list` do not require a key. Tool calls other than `get_pricing` and `list_rulesets` send `X-API-Key`. Shariah/AAOIFI tools use the same plan gates as the REST API (Compliance & Research, not Information).

Cursor / Claude remote config:

```json
{
  "mcpServers": {
    "qelorum": {
      "url": "https://qelorum.com/mcp",
      "headers": {
        "X-API-Key": "axmd_live_••••"
      }
    }
  }
}
```

Handshake check:

```bash
curl -sS -X POST "https://qelorum.com/mcp" \
  -H "Accept: application/json" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

## Run it (stdio)

```bash
AXPRISM_API_KEY=axmd_demo_try_axprism_2024 node dist/index.js
```

The server speaks MCP over **stdio**, so you normally don't run it by hand — your MCP client launches it. Configs below.

### Quick smoke test

A standalone test performs the full MCP handshake and calls the live API with the demo key:

```bash
npm run build && node smoke-test.mjs
```

Expected: 9 tools listed, `AAPL → halal`, `V → haram`.

---

## Client setup (copy-paste)

> Replace `/ABSOLUTE/PATH/TO/mcp` with the absolute path to this directory, and swap in your own key for production.
>
> **Tip:** `@axprism/mcp` is published on npm, so the easiest setup is the `npx @axprism/mcp` form below — no local checkout or build required. The local-build configs remain available if you prefer to run from source.

### Cursor

Global: `~/.cursor/mcp.json` — or per-project: `.cursor/mcp.json`

**Using this local build:**

```json
{
  "mcpServers": {
    "axprism": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/mcp/dist/index.js"],
      "env": {
        "AXPRISM_API_KEY": "axmd_demo_try_axprism_2024"
      }
    }
  }
}
```

**Using the published npm package (recommended):**

```json
{
  "mcpServers": {
    "axprism": {
      "command": "npx",
      "args": ["-y", "@axprism/mcp"],
      "env": {
        "AXPRISM_API_KEY": "axmd_demo_try_axprism_2024"
      }
    }
  }
}
```

Then in Cursor: **Settings → MCP** → confirm `axprism` shows the 9 tools as enabled.

### Claude Desktop

Edit `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

**Using the local build (works today):**

```json
{
  "mcpServers": {
    "axprism": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/mcp/dist/index.js"],
      "env": {
        "AXPRISM_API_KEY": "axmd_demo_try_axprism_2024"
      }
    }
  }
}
```

**Or use the published npm package** — set `"command": "npx"`, `"args": ["-y", "@axprism/mcp"]` (no local checkout needed). Restart Claude Desktop, then look for the tools/plug icon.

### Generic stdio client

Any MCP client that supports stdio transport can launch:

```bash
command: node
args:    ["/ABSOLUTE/PATH/TO/mcp/dist/index.js"]
env:     { "AXPRISM_API_KEY": "axmd_demo_try_axprism_2024" }
```

### ChatGPT

ChatGPT supports MCP connectors in Developer mode / via the desktop app's connector settings. Point a new stdio connector at the same `command` / `args` / `env` shown above. (Exact UI varies by ChatGPT release.)

---

## Publishing `@axprism/mcp` to npm

This package is **not** published automatically — you publish it under your own npm account/org. Steps:

1. **Claim the scope/name.** `@axprism` is a scoped name, so you need an npm org (or user) named `axprism`. Create the org at <https://www.npmjs.com/org/create> (free for public packages), or change `"name"` in `package.json` to one you own.

2. **Log in / get a token.** Use the rotation steps in [`sdk/PUBLISHING.md`](../sdk/PUBLISHING.md) (GCP secret `npm-publish-token`, token name `axprism-publish-YYYY`). Do not put the token in the repo.

3. **Build & verify the tarball contents:**
   ```bash
   npm run build
   npm pack --dry-run   # should list dist/, README.md, LICENSE only
   ```

4. **Publish (scoped packages must be explicitly public):**
   ```bash
   npm publish --access public
   ```

5. **Verify & bump.** Confirm at `https://www.npmjs.com/package/@axprism/mcp`. For subsequent releases, bump the version (`npm version patch|minor|major`) before publishing again.

After publishing, users can skip the local build entirely and use the `npx @axprism/mcp` config shown above.

## License

MIT — see [LICENSE](./LICENSE).
