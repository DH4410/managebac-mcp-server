#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, ".env"), quiet: true });

let Tunnel;
try {
  ({ Tunnel } = await import("cloudflared"));
} catch {
  console.error(
    "The `cloudflared` package isn't installed yet. Run:\n\n  npm install cloudflared\n\nthen re-run `npm run chatgpt`.",
  );
  process.exit(1);
}

const port = Number.parseInt(process.env.MCP_HTTP_PORT ?? "", 10) || 3939;
const token = process.env.MCP_HTTP_TOKEN?.trim() || randomBytes(24).toString("hex");

console.log("Starting ManageBac MCP server (HTTP mode)...");

const child = spawn(
  process.execPath,
  [path.join(root, "dist", "index.js")],
  {
    cwd: root,
    env: {
      ...process.env,
      MCP_TRANSPORT: "http",
      MCP_HTTP_PORT: String(port),
      MCP_HTTP_TOKEN: token,
    },
    stdio: ["ignore", "inherit", "pipe"],
  },
);

let serverReady = false;
let serverFailed = false;
child.stderr.on("data", (chunk) => {
  const text = chunk.toString();
  process.stderr.write(text);
  if (text.includes("connected (http)")) {
    serverReady = true;
  }
});

child.on("exit", (code) => {
  if (!serverReady) {
    serverFailed = true;
  }
  console.error(`managebac-mcp server exited (code ${code})`);
  if (code !== 0) {
    process.exit(code ?? 1);
  }
});

await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverReady) {
      clearInterval(check);
      resolve();
    } else if (serverFailed) {
      clearInterval(check);
      reject(new Error("managebac-mcp server failed to start"));
    }
  }, 100);
});

console.log("Starting Cloudflare quick tunnel...");
const tunnel = Tunnel.quick(`http://localhost:${port}`);

tunnel.once("url", (url) => {
  console.log("\n=================================================");
  console.log(" ChatGPT connector settings");
  console.log("=================================================");
  console.log(` URL:   ${url}/mcp`);
  console.log(` Auth:  Bearer token`);
  console.log(` Token: ${token}`);
  console.log("=================================================");
  console.log(" Keep this window open while ChatGPT should have access.");
  console.log(" This URL changes every time you run this command.");
  console.log(" Press Ctrl+C to stop.\n");
});

tunnel.on("error", (error) => {
  console.error("Tunnel error:", error);
});

function shutdown() {
  console.log("\nStopping tunnel and server...");
  tunnel.stop();
  child.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
