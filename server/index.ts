// Enforce offline mode globally before any Pi ModelRuntime is constructed so
// built-in cloud catalog/network refreshes never run.
process.env.PI_OFFLINE = "1";

import { createPrettyPiServer } from "./app.js";
import { ensurePiHttpDispatcher } from "./http-dispatcher.js";
import { LOOPBACK_HOST } from "./security.js";

const PORT = Number(process.env.PRETTY_PI_PORT || 31415);

await ensurePiHttpDispatcher();

const { server, close } = createPrettyPiServer();

server.listen(PORT, LOOPBACK_HOST, () => {
  console.log(`[pretty-pi] Local server listening on http://${LOOPBACK_HOST}:${PORT}`);
  console.log("[pretty-pi] Bound strictly to loopback (offline mode).");
});

let shuttingDown = false;
function handleSignal(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[pretty-pi] Received ${signal}, shutting down cleanly...`);
  void close().finally(() => process.exit(0));
}

process.on("SIGINT", () => handleSignal("SIGINT"));
process.on("SIGTERM", () => handleSignal("SIGTERM"));
