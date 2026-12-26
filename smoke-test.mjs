// Lightweight stdio MCP smoke test: spawns the built server, performs the
// JSON-RPC handshake, lists tools, and calls a few tools against the live API
// with the public demo key. Not part of the published package.
import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["dist/index.js"], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, AXPRISM_API_KEY: process.env.AXPRISM_API_KEY || "axmd_demo_try_axprism_2024" },
});

let buf = "";
const pending = new Map();
child.stdout.on("data", (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

function textOf(res) {
  const c = res?.result?.content?.[0]?.text ?? "";
  return c;
}

const init = await rpc("initialize", {
  protocolVersion: "2024-11-05",
  capabilities: {},
  clientInfo: { name: "smoke-test", version: "0.0.0" },
});
console.log("initialize ->", init.result?.serverInfo);
notify("notifications/initialized", {});

const tools = await rpc("tools/list", {});
console.log("\nTOOLS (" + tools.result.tools.length + "):");
for (const t of tools.result.tools) console.log("  -", t.name);

async function callTool(name, args) {
  const res = await rpc("tools/call", { name, arguments: args });
  const txt = textOf(res);
  console.log(`\n=== ${name}(${JSON.stringify(args)}) ${res.result?.isError ? "[isError]" : ""} ===`);
  console.log(txt.slice(0, 400));
  return txt;
}

const aapl = await callTool("get_compliance", { ticker: "AAPL" });
const v = await callTool("get_compliance", { ticker: "V" });
await callTool("get_pricing", {});
await callTool("get_compliance", { ticker: "ZZZZNOTAREALTICKER" }); // error-path check

const aaplVerdict = (JSON.parse(aapl).verdict || "").toLowerCase();
const vVerdict = (JSON.parse(v).verdict || "").toLowerCase();
console.log("\nASSERTIONS:");
console.log("  AAPL verdict =", aaplVerdict, aaplVerdict === "halal" ? "OK" : "UNEXPECTED");
console.log("  V    verdict =", vVerdict, vVerdict === "haram" ? "OK" : "UNEXPECTED");

child.kill();
process.exit(aaplVerdict === "halal" && vVerdict === "haram" ? 0 : 2);
