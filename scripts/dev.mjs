import { spawn } from "node:child_process";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const tsxCli = path.join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
const viteCli = path.join(rootDir, "node_modules", "vite", "bin", "vite.js");

const children = [];

function start(name, args) {
  const child = spawn(process.execPath, args, {
    cwd: rootDir,
    stdio: "inherit",
    env: { ...process.env, PRETTY_PI_DEV: "1" },
  });
  children.push(child);
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
    shutdown(code ?? 0);
  });
  return child;
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("server", [tsxCli, "watch", "server/index.ts"]);
start("client", [viteCli, "--host", "127.0.0.1", "--port", "5173"]);
