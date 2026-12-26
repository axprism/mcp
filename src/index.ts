#!/usr/bin/env node
/**
 * AxPrism MCP server — entry point.
 *
 * Exposes the AxPrism API (Shariah compliance, normalized financials, company
 * profiles, screening, and full-text filing search) as Model Context Protocol
 * tools over stdio, for use in Cursor, Claude Desktop, ChatGPT and any other
 * MCP-compatible client.
 */

import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AxPrismClient, loadConfig } from "./client.js";
import { registerTools } from "./tools.js";

export { AxPrismClient, loadConfig } from "./client.js";
export { registerTools } from "./tools.js";

export function createServer(client?: AxPrismClient): McpServer {
  const axprism = client ?? new AxPrismClient(loadConfig());
  const server = new McpServer({
    name: "axprism",
    version: "0.2.1",
  });
  registerTools(server, axprism);
  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Log to stderr only — stdout is reserved for the MCP protocol stream.
  console.error("AxPrism MCP server running on stdio");
}

// Only auto-start when run as a CLI, not when imported (e.g. for tests).
const isMain = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    console.error("Fatal error starting AxPrism MCP server:", err);
    process.exit(1);
  });
}
