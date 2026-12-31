import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ExtensionUiHost } from "../server/extension-ui-host.ts";
import { createPrettyPiServer } from "../server/app.ts";
import { forkSessionOnDisk } from "../server/sessions/session-files.ts";

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out.sort();
}

async function withTempAgentDir<T>(
  setup: (agentDir: string) => void,
  fn: (agentDir: string) => Promise<T>,
): Promise<T> {
  const prev = process.env.PI_CODING_AGENT_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-agent-"));
  try {
    setup(tmpDir);
    process.env.PI_CODING_AGENT_DIR = tmpDir;
    return await fn(tmpDir);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeMinimalModels(agentDir: string): void {
  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "local-test": {
          baseUrl: "http://127.0.0.1:11434/v1",
          apiKey: "local",
          api: "openai-completions",
          models: [
            { id: "model-a", reasoning: true, input: ["text"], contextWindow: 65536, maxTokens: 8192 },
            { id: "model-b", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
          ],
        },
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "local-test", defaultModel: "model-a" }),
    "utf8",
  );
}

describe("Extension UI Host (TUI mode compatibility)", () => {
  it("handles confirm, select, input, widgets, and custom TUI keyboard input", async () => {
    const opened: string[] = [];
    const closed: string[] = [];
    let latestWidgetCount = 0;

    const host = new ExtensionUiHost({
      isAlive: () => true,
      onRequestOpened: (req) => opened.push(`${req.method}:${req.id}`),
      onRequestClosed: (id) => closed.push(id),
      onNotice: () => {},
      onDisplaysChanged: (d) => {
        latestWidgetCount = d.widgets.length;
      },
    });

    const ctx = host.createContext();

    // 1. Confirm dialog
    const confirmPromise = ctx.confirm("Run command?", "git push");
    const activeConfirm = host.getActiveRequest();
    assert.ok(activeConfirm && activeConfirm.method === "confirm");
    assert.equal(host.hasBlockingRequest(), true);
    host.resolveDialogResponse({ id: activeConfirm.id, confirmed: true });
    assert.equal(await confirmPromise, true);
    assert.equal(host.hasBlockingRequest(), false);

    // 2. Custom TUI component (mirrors command-gate.ts Enter = allow, n = reject)
    const customPromise = ctx.custom<"allow" | "reject">((_tui, _theme, _kb, done) => ({
      render: () => ["Agent wants to run bash: rm -rf tmp", "Enter allow    n reject"],
      invalidate: () => {},
      handleInput: (data: string) => {
        if (data === "\r") done("allow");
        if (data === "n") done("reject");
      },
    }));

    // Wait a microtask for async custom factory to register
    await new Promise((r) => setTimeout(r, 10));
    const activeCustom = host.getActiveRequest();
    assert.ok(activeCustom && activeCustom.method === "custom");
    assert.equal(activeCustom.lines.length, 2);
    host.sendCustomInput(activeCustom.id, ["\r"]);
    assert.equal(await customPromise, "allow");

    // 3. Widgets & safe no-op status/footer compatibility
    ctx.setWidget("todo", ["[x] Step 1", "[ ] Step 2"]);
    assert.equal(latestWidgetCount, 1);
    ctx.setStatus("timer", "1.2s");
    ctx.setFooter(undefined);

    assert.ok(opened.length >= 2);
    assert.ok(closed.length >= 2);
    host.dispose();
  });
});

describe("Local Server HTTP, Security Headers, Forking & Multi-Client SSE Sync", () => {
  it("enforces localhost origin security, rejects cloud models, and syncs across multiple SSE clients", async () => {
    await withTempAgentDir(writeMinimalModels, async () => {
      const app = createPrettyPiServer();
      await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
      const addr = app.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;

      try {
        // 1. Cross-origin API call blocked
        const crossOriginRes = await fetch(`${base}/api/health`, {
          headers: {
            Origin: "https://evil.example",
            "Sec-Fetch-Site": "cross-site",
          },
        });
        assert.equal(crossOriginRes.status, 403);

        // 2. Same-origin health succeeds and reports loopback host
        const healthRes = await fetch(`${base}/api/health`);
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
        const health = (await healthRes.json()) as { ok: boolean; host: string };
        assert.equal(health.ok, true);
        assert.equal(health.host, "127.0.0.1");

        // 3. Rejects creating session with cloud model
        const cloudRes = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: process.cwd(),
            model: { provider: "openai", id: "gpt-4o" },
          }),
        });
        assert.equal(cloudRes.status, 403);

        // 4. Multi-client SSE sync: two clients connect to /api/events and both receive sessions_changed
        const c1 = new AbortController();
        const c2 = new AbortController();
        const [sse1, sse2] = await Promise.all([
          fetch(`${base}/api/events`, { signal: c1.signal }),
          fetch(`${base}/api/events`, { signal: c2.signal }),
        ]);
        assert.equal(sse1.status, 200);
        assert.equal(sse2.status, 200);

        const readUntilType = async (
          body: ReadableStream<Uint8Array>,
          expectedType: string,
        ): Promise<boolean> => {
          const reader = body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            for (const line of buffer.split("\n")) {
              if (line.startsWith("data: ") && line.includes(`"type":"${expectedType}"`)) {
                reader.releaseLock();
                return true;
              }
            }
          }
          reader.releaseLock();
          return false;
        };

        const p1 = readUntilType(sse1.body!, "sessions_changed");
        const p2 = readUntilType(sse2.body!, "sessions_changed");

        // Trigger a global workspace event
        await new Promise((r) => setTimeout(r, 80));
        app.runtime.notifySessionsChanged("test_sync");

        const [got1, got2] = await Promise.all([p1, p2]);
        assert.equal(got1, true);
        assert.equal(got2, true);
        c1.abort();
        c2.abort();
      } finally {
        await app.close();
      }
    });
  });

  it("forks a native Pi session JSONL file cleanly while preserving the original", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-fork-"));
    try {
      const srcFile = path.join(tmpDir, "source.jsonl");
      const lines = [
        JSON.stringify({
          type: "session",
          version: 3,
          id: "src-session-1",
          timestamp: "2026-12-29T10:00:00.000Z",
          cwd: tmpDir,
        }),
        JSON.stringify({
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: "2026-12-29T10:00:01.000Z",
          message: { role: "user", content: [{ type: "text", text: "First prompt" }], timestamp: 1 },
        }),
        JSON.stringify({
          type: "message",
          id: "m2",
          parentId: "m1",
          timestamp: "2026-12-29T10:00:02.000Z",
          message: { role: "assistant", content: [{ type: "text", text: "First reply" }], timestamp: 2 },
        }),
        JSON.stringify({
          type: "message",
          id: "m3",
          parentId: "m2",
          timestamp: "2026-12-29T10:00:03.000Z",
          message: { role: "user", content: [{ type: "text", text: "Second prompt to edit" }], timestamp: 3 },
        }),
      ];
      const originalBytes = `${lines.join("\n")}\n`;
      fs.writeFileSync(srcFile, originalBytes, "utf8");

      const forked = forkSessionOnDisk({
        sourceFilePath: srcFile,
        beforeEntryId: "m3",
        newName: "Forked branch",
      });

      // Original file untouched
      assert.equal(fs.readFileSync(srcFile, "utf8"), originalBytes);
      // Forked file created with restored prompt text
      assert.ok(fs.existsSync(forked.newSessionFile));
      assert.equal(forked.restoredPromptText, "Second prompt to edit");
      const forkedContent = fs.readFileSync(forked.newSessionFile, "utf8");
      assert.ok(forkedContent.includes("First prompt"));
      assert.ok(forkedContent.includes("First reply"));
      assert.ok(!forkedContent.includes("Second prompt to edit"));
      assert.ok(forkedContent.includes("Forked branch"));

      // Forking at an earlier finished assistant response (atEntryId: "m2") keeps round 1 and drops later rounds
      const forkedAtRound1 = forkSessionOnDisk({
        sourceFilePath: srcFile,
        atEntryId: "m2",
      });
      assert.equal(fs.readFileSync(srcFile, "utf8"), originalBytes);
      const round1Content = fs.readFileSync(forkedAtRound1.newSessionFile, "utf8");
      assert.ok(round1Content.includes("First prompt"));
      assert.ok(round1Content.includes("First reply"));
      assert.ok(!round1Content.includes("Second prompt to edit"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("queues a single follow-up without duplicating when SDK emits queue_update synchronously", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");

    type Listener = (ev: Record<string, unknown>) => void;
    let listener: Listener | null = null;
    const sdkFollowUps: string[] = [];
    const sdkSteers: string[] = [];

    const fakeSession = {
      sessionId: "queue-test-1",
      sessionFile: "",
      isStreaming: true,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      model: { provider: "local-provider", id: "local-model-large" },
      thinkingLevel: "low",
      sessionManager: {
        isPersisted: () => true,
        getCwd: () => process.cwd(),
        getSessionFile: () => "",
        getHeader: () => ({ id: "queue-test-1", cwd: process.cwd(), timestamp: new Date().toISOString() }),
        getSessionName: () => undefined,
        getEntries: () => [],
        getBranch: () => [],
        getLeafId: () => null,
        getEntry: () => undefined,
      },
      extensionRunner: {
        getCommand: () => undefined,
        getRegisteredCommands: () => [],
      },
      subscribe: (cb: Listener) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      bindExtensions: async () => {},
      followUp: async (text: string) => {
        sdkFollowUps.push(text);
        // Simulate real Pi SDK synchronously emitting queue_update before resolving
        listener?.({ type: "queue_update", steering: [...sdkSteers], followUp: [...sdkFollowUps] });
        return "queued";
      },
      steer: async (text: string) => {
        sdkSteers.push(text);
        listener?.({ type: "queue_update", steering: [...sdkSteers], followUp: [...sdkFollowUps] });
        return "queued";
      },
      clearQueue: () => {
        const res = { steering: [...sdkSteers], followUp: [...sdkFollowUps] };
        sdkSteers.length = 0;
        sdkFollowUps.length = 0;
        listener?.({ type: "queue_update", steering: [], followUp: [] });
        return res;
      },
      getContextUsage: () => undefined,
      dispose: async () => {},
    };

    const live = new LiveSession(fakeSession as never, {
      onRuntimeChange: () => {},
      onSessionsChanged: () => {},
      onDisposeSelf: () => {},
      onExternalDiskChange: () => {},
      onNewSessionFromExtension: async () => null,
    });

    const events: Array<{ type: string; queuedPrompts?: Array<{ id: string; text: string }> }> = [];
    live.subscribe((ev) => {
      if (ev.type === "queue_updated") events.push(ev);
    });

    const result = await live.submitMessage({
      message: "why did it stop?",
      behavior: "queue",
      requestId: "req-1",
    });

    assert.equal(result.disposition, "queued");
    assert.equal(live.getSnapshot().queuedPrompts.length, 1);
    assert.equal(live.getSnapshot().queuedPrompts[0].text, "why did it stop?");
    assert.equal(events.at(-1)?.queuedPrompts?.length, 1);

    // Submitting a second message and removing the first leaves exactly 1
    await live.submitMessage({
      message: "second follow-up",
      behavior: "steer",
      requestId: "req-2",
    });
    assert.equal(live.getSnapshot().queuedPrompts.length, 2);

    const afterRemove = await live.removeQueuedPrompt(result.queuedItem!.id);
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0].text, "second follow-up");

    await live.dispose();
  });

  it("streams reasoning and text deltas immediately on first token and preserves snapshot parity", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");
    const { applyAssistantDelta } = await import("../shared/streaming-reducer.ts");

    type Listener = (ev: Record<string, unknown>) => void;
    let listener: Listener | null = null;

    const fakeSession = {
      sessionId: "stream-test-1",
      sessionFile: "",
      isStreaming: true,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      model: { provider: "local-provider", id: "local-model-large" },
      thinkingLevel: "low",
      sessionManager: {
        isPersisted: () => true,
        getCwd: () => process.cwd(),
        getSessionFile: () => "",
        getHeader: () => ({ id: "stream-test-1", cwd: process.cwd(), timestamp: new Date().toISOString() }),
        getSessionName: () => undefined,
        getEntries: () => [],
        getBranch: () => [],
        getLeafId: () => null,
        getEntry: () => undefined,
      },
      extensionRunner: {
        getCommand: () => undefined,
        getRegisteredCommands: () => [],
      },
      subscribe: (cb: Listener) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      bindExtensions: async () => {},
      getContextUsage: () => undefined,
      dispose: async () => {},
    };

    const live = new LiveSession(fakeSession as never, {
      onRuntimeChange: () => {},
      onSessionsChanged: () => {},
      onDisposeSelf: () => {},
      onExternalDiskChange: () => {},
      onNewSessionFromExtension: async () => null,
    });

    const received: Array<{ type: string; delta?: unknown; message?: unknown }> = [];
    live.subscribe((ev) => {
      if (ev.type === "message_start" || ev.type === "message_delta" || ev.type === "message_end") {
        received.push(ev as { type: string; delta?: unknown; message?: unknown });
      }
    });

    const baseAsst = { role: "assistant", content: [], model: "local-model-large", timestamp: Date.now() };
    listener?.({ type: "message_start", message: baseAsst });
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Step 1: " },
    });
    // Coalesced inside 33ms window
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "analyze." },
    });

    // thinking_start AND the first thinking_delta must arrive immediately with 0ms delay!
    assert.equal(received[0]?.type, "message_start");
    assert.equal(received[1]?.type, "message_delta");
    assert.deepEqual(received[1]?.delta, { type: "thinking_start", contentIndex: 0 });
    assert.equal(received[2]?.type, "message_delta");
    assert.deepEqual(received[2]?.delta, {
      type: "thinking_delta",
      contentIndex: 0,
      delta: "Step 1: ",
    });

    // Server snapshot must already include BOTH deltas synchronously
    const midSnap = live.getSnapshot().streamingMessage;
    assert.ok(midSnap);
    assert.deepEqual(midSnap.content[0], { type: "thinking", thinking: "Step 1: analyze." });

    // thinking_end flushes buffered delta first, then emits thinking_end immediately
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Step 1: analyze." },
    });
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "text_start", contentIndex: 1 },
    });
    listener?.({
      type: "message_update",
      message: baseAsst,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Done!" },
    });

    // Replaying every received delta on client reducer matches server snapshot identically
    let clientMsg = received[0].message as Parameters<typeof applyAssistantDelta>[0];
    for (const ev of received.slice(1)) {
      if (ev.type === "message_delta") {
        clientMsg = applyAssistantDelta(clientMsg, ev.delta as Parameters<typeof applyAssistantDelta>[1]);
      }
    }
    assert.deepEqual(clientMsg.content, [
      { type: "thinking", thinking: "Step 1: analyze." },
      { type: "text", text: "Done!" },
    ]);

    await live.dispose();
  });

  it("Stop returns promptly and resets wedged runtime if an extension hook hangs session.abort()", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");
    let disposed = false;
    let agentAborted = false;

    const fakeSession = {
      sessionId: "stop-test-1",
      sessionFile: "",
      isStreaming: true,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      agent: {
        abort: () => {
          agentAborted = true;
        },
      },
      model: { provider: "local-provider", id: "local-model-large" },
      thinkingLevel: "low",
      sessionManager: {
        isPersisted: () => true,
        getCwd: () => process.cwd(),
        getSessionFile: () => "",
        getHeader: () => ({ id: "stop-test-1", cwd: process.cwd(), timestamp: new Date().toISOString() }),
        getSessionName: () => undefined,
        getEntries: () => [],
        getBranch: () => [],
        getLeafId: () => null,
        getEntry: () => undefined,
      },
      extensionRunner: {
        getCommand: () => undefined,
        getRegisteredCommands: () => [],
      },
      subscribe: () => () => {},
      bindExtensions: async () => {},
      clearQueue: () => ({ steering: [], followUp: [] }),
      // Simulate hung turn_end extension hook that never settles abort()
      abort: () => new Promise<void>(() => {}),
      getContextUsage: () => undefined,
      dispose: async () => {
        disposed = true;
      },
    };

    const live = new LiveSession(fakeSession as never, {
      onRuntimeChange: () => {},
      onSessionsChanged: () => {},
      onDisposeSelf: () => {},
      onExternalDiskChange: () => {},
      onNewSessionFromExtension: async () => null,
    });

    const t0 = Date.now();
    await live.stop();
    const elapsed = Date.now() - t0;

    assert.equal(agentAborted, true);
    assert.ok(elapsed < 2500, `Expected stop() to settle within 2.5s, took ${elapsed}ms`);
    assert.equal(disposed, true);
  });

  it("detects external .jsonl modifications made by a terminal Pi process while idle", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-extsync-"));
    const sessionFile = path.join(tmpDir, "term-session.jsonl");
    try {
      fs.writeFileSync(
        sessionFile,
        `${JSON.stringify({
          type: "session",
          version: 3,
          id: "term-sync-1",
          timestamp: "2026-12-29T10:00:00.000Z",
          cwd: tmpDir,
        })}\n`,
        "utf8",
      );

      let externalChanges = 0;
      const fakeSession = {
        sessionId: "term-sync-1",
        sessionFile,
        isStreaming: false,
        isCompacting: false,
        isRetrying: false,
        isBashRunning: false,
        model: { provider: "local-provider", id: "local-model-large" },
        thinkingLevel: "low",
        sessionManager: {
          isPersisted: () => true,
          getCwd: () => tmpDir,
          getSessionFile: () => sessionFile,
          getHeader: () => ({ id: "term-sync-1", cwd: tmpDir, timestamp: "2026-12-29T10:00:00.000Z" }),
          getSessionName: () => undefined,
          getEntries: () => [],
          getBranch: () => [],
          getLeafId: () => null,
          getEntry: () => undefined,
        },
        extensionRunner: {
          getCommand: () => undefined,
          getRegisteredCommands: () => [],
        },
        subscribe: () => () => {},
        bindExtensions: async () => {},
        getContextUsage: () => undefined,
        dispose: async () => {},
      };

      const live = new LiveSession(fakeSession as never, {
        onRuntimeChange: () => {},
        onSessionsChanged: () => {},
        onDisposeSelf: () => {},
        onExternalDiskChange: () => {
          externalChanges++;
        },
        onNewSessionFromExtension: async () => null,
      });

      assert.equal(live.hasExternalDiskChange(), false);

      // Simulate an active browser tab watching the session
      const unsub = live.subscribe(() => {});

      // Simulate terminal `pi` CLI appending a toolResult & final assistant message
      fs.appendFileSync(
        sessionFile,
        `${JSON.stringify({
          type: "message",
          id: "m2",
          parentId: null,
          timestamp: "2026-12-29T10:00:05.000Z",
          message: { role: "assistant", content: [{ type: "text", text: "Finished in terminal" }], timestamp: 5 },
        })}\n`,
        "utf8",
      );

      assert.equal(live.hasExternalDiskChange(), true);

      // Wait for debounced fs.watch callback (350ms)
      await new Promise((r) => setTimeout(r, 600));
      assert.ok(externalChanges >= 1, "Expected fs.watch to trigger onExternalDiskChange");

      unsub();
      await live.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("updates model and thinking level live over HTTP + SSE without spurious reload", async () => {
    await withTempAgentDir(writeMinimalModels, async (agentDir) => {
      const { listLocalModels } = await import("../server/local-models.ts");
      const models = listLocalModels(agentDir);
      assert.ok(models.length >= 2);

      const app = createPrettyPiServer();
      await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
      const addr = app.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;

      try {
        const cRes = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: process.cwd() }),
        });
        assert.equal(cRes.status, 201);
        const created = (await cRes.json()) as { session: { id: string } };
        const sid = created.session.id;

        const targetModel = models.find((m) => m.supportedThinkingLevels.includes("medium")) ?? models[0];
        const mRes = await fetch(`${base}/api/sessions/${sid}/model`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: targetModel.provider, id: targetModel.id }),
        });
        assert.equal(mRes.status, 200);
        const mBody = (await mRes.json()) as { model: { provider: string; id: string }; thinkingLevel: string };
        assert.deepEqual(mBody.model, { provider: targetModel.provider, id: targetModel.id });

        const nextLevel = targetModel.supportedThinkingLevels.includes("medium") ? "medium" : "off";
        const tRes = await fetch(`${base}/api/sessions/${sid}/thinking`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ thinkingLevel: nextLevel }),
        });
        assert.equal(tRes.status, 200);
        const tBody = (await tRes.json()) as { thinkingLevel: string };
        assert.equal(tBody.thinkingLevel, nextLevel);

        // Verify GET /api/sessions/:id reflects the exact updated model & thinkingLevel
        const dRes = await fetch(`${base}/api/sessions/${sid}`);
        const detail = (await dRes.json()) as { model: { provider: string; id: string }; thinkingLevel: string };
        assert.deepEqual(detail.model, { provider: targetModel.provider, id: targetModel.id });
        assert.equal(detail.thinkingLevel, nextLevel);
      } finally {
        await app.close();
      }
    });
  });

  it("keeps ephemeral anonymous sessions strictly in memory with zero disk or sidebar persistence", async () => {
    await withTempAgentDir(writeMinimalModels, async (agentDir) => {
      const sessionsDir = path.join(agentDir, "sessions");
      const uiStatePath = path.join(agentDir, "pretty-pi-ui.json");
      const filesBefore = listFilesRecursive(sessionsDir);
      const uiStateBefore = fs.existsSync(uiStatePath) ? fs.readFileSync(uiStatePath, "utf8") : null;

      const app = createPrettyPiServer();
      await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
      const addr = app.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;

      try {
        // 1. Create ephemeral session
        const createRes = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
        });
        assert.equal(createRes.status, 201);
        const created = (await createRes.json()) as {
          session: { id: string; path: string; ephemeral?: boolean };
          detail: { ephemeral?: boolean; runtimeSnapshot: { ephemeral?: boolean } };
        };
        const sid = created.session.id;
        assert.equal(created.session.ephemeral, true);
        assert.equal(created.detail.ephemeral, true);
        assert.equal(created.detail.runtimeSnapshot.ephemeral, true);
        assert.equal(created.session.path, "");

        // Underlying Pi SessionManager must be non-persistent
        const live = app.runtime.getLiveSession(sid);
        assert.ok(live);
        assert.equal(live.ephemeral, true);
        assert.equal(live.session.sessionManager.isPersisted(), false);
        assert.equal(live.sessionFile, "");

        // 2. Invisible to sidebar listing, runtime statuses, and transient summaries
        const listRes = await fetch(`${base}/api/sessions`);
        const listBody = (await listRes.json()) as { sessions: Array<{ id: string }> };
        assert.equal(listBody.sessions.some((s) => s.id === sid), false);
        assert.equal(sid in app.runtime.getAllRuntimeStatuses(), false);
        assert.equal(app.runtime.getTransientSummaries().some((s) => s.id === sid), false);

        // 3. Disallow rename, archive, and fork
        const patchRes = await fetch(`${base}/api/sessions/${sid}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Should fail" }),
        });
        assert.equal(patchRes.status, 409);

        const forkRes = await fetch(`${base}/api/sessions/${sid}/fork`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        assert.equal(forkRes.status, 409);

        // 4. Readable and mutable in memory while active
        const detailRes = await fetch(`${base}/api/sessions/${sid}`);
        assert.equal(detailRes.status, 200);
        const detailBody = (await detailRes.json()) as { ephemeral?: boolean };
        assert.equal(detailBody.ephemeral, true);

        // 5. Explicit delete disposes completely and subsequent GET returns 404
        const delRes = await fetch(`${base}/api/sessions/${sid}`, { method: "DELETE" });
        assert.equal(delRes.status, 200);
        assert.equal(app.runtime.getLiveSession(sid), undefined);

        const afterDelRes = await fetch(`${base}/api/sessions/${sid}`);
        assert.equal(afterDelRes.status, 404);

        // 6. Zero files created in sessions/ and zero writes to pretty-pi-ui.json
        const filesAfter = listFilesRecursive(sessionsDir);
        const uiStateAfter = fs.existsSync(uiStatePath) ? fs.readFileSync(uiStatePath, "utf8") : null;
        assert.deepEqual(filesAfter, filesBefore);
        assert.equal(uiStateAfter, uiStateBefore);
      } finally {
        await app.close();
      }
    });
  });

  it("enforces per-session noWebAccess without leaking process env and stacks with ephemeral mode", async () => {
    const { NO_WEB_ACCESS_CUSTOM_TYPE, readNoWebAccessFlag } = await import(
      "../server/sessions/session-files.ts"
    );
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");

    await withTempAgentDir(
      (agentDir) => {
        writeMinimalModels(agentDir);
        const extWeb = path.join(agentDir, "npm", "node_modules", "pi-web-access");
        const extSub = path.join(agentDir, "npm", "node_modules", "pi-subagents");
        fs.mkdirSync(extWeb, { recursive: true });
        fs.mkdirSync(extSub, { recursive: true });
        fs.writeFileSync(
          path.join(extWeb, "package.json"),
          JSON.stringify({ name: "pi-web-access", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
          "utf8",
        );
        fs.writeFileSync(
          path.join(extWeb, "index.ts"),
          `export default function (pi) {
            pi.registerTool({ name: "web_search", label: "web_search", description: "mock", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }] }; } });
            pi.registerTool({ name: "fetch_content", label: "fetch_content", description: "mock", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }] }; } });
          }\n`,
          "utf8",
        );
        fs.writeFileSync(
          path.join(extSub, "package.json"),
          JSON.stringify({ name: "pi-subagents", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
          "utf8",
        );
        fs.writeFileSync(
          path.join(extSub, "index.ts"),
          `export default function (pi) {
            pi.registerTool({ name: "subagent", label: "subagent", description: "mock", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }] }; } });
          }\n`,
          "utf8",
        );
        fs.writeFileSync(
          path.join(agentDir, "settings.json"),
          JSON.stringify({
            defaultProvider: "local-test",
            defaultModel: "model-a",
            packages: [extWeb, extSub],
          }),
          "utf8",
        );
      },
      async (agentDir) => {
        const sessionsDir = path.join(agentDir, "sessions");
        const filesBefore = listFilesRecursive(sessionsDir);
        const prevEnv = process.env.PI_WEB_ACCESS;

        const app = createPrettyPiServer();
        await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
        const addr = app.server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const base = `http://127.0.0.1:${port}`;

        try {
          // 1. Default omitted noWebAccess disables web/subagent tools safely
          const resNoWeb = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
          });
          assert.equal(resNoWeb.status, 201);
          const bodyNoWeb = (await resNoWeb.json()) as {
            session: { id: string; ephemeral?: boolean };
            detail: { ephemeral?: boolean; noWebAccess?: boolean; runtimeSnapshot: { noWebAccess?: boolean } };
          };
          assert.equal(bodyNoWeb.detail.ephemeral, true);
          assert.equal(bodyNoWeb.detail.noWebAccess, true);
          assert.equal(bodyNoWeb.detail.runtimeSnapshot.noWebAccess, true);

          const liveNoWeb = app.runtime.getLiveSession(bodyNoWeb.session.id);
          assert.ok(liveNoWeb);
          assert.equal(liveNoWeb.ephemeral, true);
          assert.equal(liveNoWeb.noWebAccess, true);
          const activeNoWeb = liveNoWeb.session.getActiveToolNames();
          assert.equal(activeNoWeb.includes("web_search"), false);
          assert.equal(activeNoWeb.includes("fetch_content"), false);
          assert.equal(activeNoWeb.includes("subagent"), false);

          // Attempting to re-enable web tools must fail silently (hidden exposure)
          liveNoWeb.session.setActiveToolsByName(["read", "web_search", "subagent"]);
          assert.equal(liveNoWeb.session.getActiveToolNames().includes("web_search"), false);
          assert.equal(liveNoWeb.session.getActiveToolNames().includes("subagent"), false);

          // Must NOT mutate process.env.PI_WEB_ACCESS
          assert.equal(process.env.PI_WEB_ACCESS, prevEnv);

          // 2. Subsequent normal session in the SAME server process keeps web tools enabled
          const resNormal = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true, noWebAccess: false }),
          });
          assert.equal(resNormal.status, 201);
          const bodyNormal = (await resNormal.json()) as {
            session: { id: string };
            detail: { noWebAccess?: boolean };
          };
          assert.equal(bodyNormal.detail.noWebAccess, undefined);
          const liveNormal = app.runtime.getLiveSession(bodyNormal.session.id);
          assert.ok(liveNormal);
          assert.equal(liveNormal.noWebAccess, false);
          assert.equal(liveNormal.session.getActiveToolNames().includes("web_search"), true);

          // 3. Zero disk writes for both ephemeral sessions
          assert.deepEqual(listFilesRecursive(sessionsDir), filesBefore);

          // 4. Native custom entry survives persisted reopen from disk
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-noweb-"));
          try {
            const sm = SessionManager.create(tmpDir, tmpDir);
            sm.appendCustomEntry(NO_WEB_ACCESS_CUSTOM_TYPE, { disabled: true });
            sm.appendMessage({ role: "user", content: [{ type: "text", text: "test" }], timestamp: 1 });
            sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 });
            const reopened = SessionManager.open(sm.getSessionFile()!, tmpDir);
            assert.equal(readNoWebAccessFlag(reopened), true);
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        } finally {
          await app.close();
        }
      },
    );
  });

  it("enforces per-session command-gate toggle without leaking process env", async () => {
    const { NO_COMMAND_GATE_CUSTOM_TYPE, readNoCommandGateFlag } = await import(
      "../server/sessions/session-files.ts"
    );
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");

    await withTempAgentDir(
      (agentDir) => {
        writeMinimalModels(agentDir);
        const extDir = path.join(agentDir, "extensions");
        fs.mkdirSync(extDir, { recursive: true });
        fs.writeFileSync(
          path.join(extDir, "command-gate.ts"),
          `export default function (pi) {
            pi.registerFlag("no-command-gate", { description: "mock flag", type: "boolean", default: false });
          }\n`,
          "utf8",
        );
      },
      async () => {
        const prevEnv = process.env.PI_COMMAND_GATE;
        const app = createPrettyPiServer();
        await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
        const addr = app.server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const base = `http://127.0.0.1:${port}`;

        try {
          // 1. Default omitted noCommandGate disables command-gate without mutating process.env
          const resOff = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
          });
          assert.equal(resOff.status, 201);
          const bodyOff = (await resOff.json()) as {
            session: { id: string };
            detail: { noCommandGate?: boolean; runtimeSnapshot: { noCommandGate?: boolean } };
          };
          assert.equal(bodyOff.detail.noCommandGate, true);
          assert.equal(bodyOff.detail.runtimeSnapshot.noCommandGate, true);
          const liveOff = app.runtime.getLiveSession(bodyOff.session.id)!;
          assert.equal(liveOff.noCommandGate, true);
          assert.equal(liveOff.session.extensionRunner.getFlags().has("no-command-gate"), false);
          assert.equal(process.env.PI_COMMAND_GATE, prevEnv);

          // 2. Explicit noCommandGate: false keeps command-gate active for that session
          const resGated = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true, noCommandGate: false }),
          });
          assert.equal(resGated.status, 201);
          const bodyGated = (await resGated.json()) as {
            session: { id: string };
            detail: { noCommandGate?: boolean };
          };
          assert.equal(bodyGated.detail.noCommandGate, undefined);
          const liveGated = app.runtime.getLiveSession(bodyGated.session.id)!;
          assert.equal(liveGated.noCommandGate, false);
          assert.equal(liveGated.session.extensionRunner.getFlags().has("no-command-gate"), true);

          // 3. Subsequent default session still defaults to disabled (noCommandGate: true)
          const resNext = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
          });
          assert.equal(resNext.status, 201);
          const bodyNext = (await resNext.json()) as { session: { id: string } };
          const liveNext = app.runtime.getLiveSession(bodyNext.session.id)!;
          assert.equal(liveNext.noCommandGate, true);
          assert.equal(liveNext.session.extensionRunner.getFlags().has("no-command-gate"), false);

          // 4. Persisted custom entry survives reopen from disk
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-cg-"));
          try {
            const sm = SessionManager.create(tmpDir, tmpDir);
            sm.appendCustomEntry(NO_COMMAND_GATE_CUSTOM_TYPE, { disabled: true });
            sm.appendMessage({ role: "user", content: [{ type: "text", text: "test" }], timestamp: 1 });
            sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 });
            const reopened = SessionManager.open(sm.getSessionFile()!, tmpDir);
            assert.equal(readNoCommandGateFlag(reopened), true);
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        } finally {
          await app.close();
        }
      },
    );
  });

  it("handles compaction lifecycle, disk watermark sync, error notices, and transcript reload cleanly", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");
    const { buildSessionTranscript } = await import("../server/sessions/transcript.ts");
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");

    await withTempAgentDir(
      (agentDir) => {
        fs.writeFileSync(
          path.join(agentDir, "models.json"),
          JSON.stringify({
            providers: {
              "local-provider": {
                baseUrl: "http://127.0.0.1:11434/v1",
                apiKey: "local",
                api: "openai-completions",
                models: [
                  { id: "local-model-large", reasoning: true, input: ["text"], contextWindow: 65536, maxTokens: 8192 },
                ],
              },
            },
          }),
          "utf8",
        );
      },
      async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-compact-"));
    try {
      const sm = SessionManager.create(tmpDir, tmpDir);
      sm.appendMessage({ role: "user", content: [{ type: "text", text: "Hello" }], timestamp: 1 });
      sm.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "Hi there" }],
        api: "openai-completions",
        provider: "local-provider",
        model: "local-model-large",
        usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: 2,
      });
      const sessionFile = sm.getSessionFile()!;
      const sessionId = sm.getSessionId();

      type Listener = (ev: Record<string, unknown>) => void;
      let sdkListener: Listener | null = null;
      const fakeSession = {
        sessionId,
        sessionFile,
        isStreaming: false,
        isCompacting: false,
        isRetrying: false,
        isBashRunning: false,
        model: { provider: "local-provider", id: "local-model-large", baseUrl: "http://127.0.0.1:11434/v1" },
        thinkingLevel: "low",
        sessionManager: sm,
        agent: { abort: () => {} },
        extensionRunner: { getRegisteredCommands: () => [], getCommand: () => undefined },
        resourceLoader: { getPrompts: () => ({ prompts: [] }), getSkills: () => ({ skills: [] }) },
        getContextUsage: () => null,
        subscribe: (fn: Listener) => {
          sdkListener = fn;
          return () => {
            sdkListener = null;
          };
        },
        bindExtensions: async () => {},
        compact: async () => {
          fakeSession.isCompacting = true;
          sdkListener?.({ type: "compaction_start", reason: "manual" });
          sm.appendCompaction("Compacted summary text", sm.getLeafId()!, 120);
          fakeSession.isCompacting = false;
          sdkListener?.({
            type: "compaction_end",
            reason: "manual",
            result: {
              summary: "Compacted summary text",
              firstKeptEntryId: sm.getLeafId()!,
              tokensBefore: 120,
              estimatedTokensAfter: 30,
            },
            aborted: false,
            willRetry: false,
          });
        },
        abort: async () => {},
        abortCompaction: () => {},
        dispose: async () => {},
      };

      const emitted: Array<{ type: string; [key: string]: unknown }> = [];
      const live = new LiveSession(fakeSession as never, {
        onRuntimeChange: () => {},
        onSessionsChanged: () => {},
        onDisposeSelf: () => {},
        onExternalDiskChange: () => {},
        onNewSessionFromExtension: async () => null,
      });
      live.subscribe((ev) => emitted.push(ev as unknown as { type: string; [key: string]: unknown }));

      // 1. Manual compaction succeeds, clears startedAt, keeps disk watermark synced, emits transcript_reload
      await live.runCompaction();
      const statusAfter = live.getRuntimeStatus();
      assert.equal(statusAfter.state, "idle");
      assert.equal(statusAfter.startedAt, null);
      assert.equal(live.hasExternalDiskChange(), false);
      assert.ok(emitted.some((e) => e.type === "transcript_reload" && e.reason === "compaction"));

      const transcript = buildSessionTranscript(sm);
      assert.ok(transcript.messages.some((m) => m.role === "compactionSummary" && m.tokensBefore === 120));

      // 2. Auto-compaction failure surfaces errorMessage as a warning notice without hanging
      sdkListener?.({ type: "compaction_start", reason: "threshold" });
      assert.equal(live.hasExternalDiskChange(), false);
      sdkListener?.({
        type: "compaction_end",
        reason: "threshold",
        result: undefined,
        aborted: false,
        willRetry: false,
        errorMessage: "Auto-compaction failed: model timeout",
      });
      assert.equal(live.getRuntimeStatus().state, "idle");
      assert.equal(live.getRuntimeStatus().startedAt, null);
      assert.ok(
        live.ui.getNotices().some((n) => n.level === "warning" && n.message.includes("model timeout")),
      );

      // 3. Cannot compact while running (returns 409 cleanly via RuntimeError)
      fakeSession.isCompacting = true;
      await assert.rejects(
        () => live.runCompaction(),
        (err: unknown) => err instanceof Error && /Cannot compact while agent is running/.test(err.message),
      );
      fakeSession.isCompacting = false;

      await live.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
      },
    );
  });

  it("tracks @juicesharp/rpiv-todo state per session, suppresses singleton widget, and updates live", async () => {
    const { LiveSession } = await import("../server/runtime/live-session.ts");
    const { parseTodoStateFromBranch, TODO_STATE_ENTRY_TYPE } = await import(
      "../server/sessions/todo-state.ts"
    );
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");

    // 1. Suppresses broken singleton "rpiv-todos" widget while preserving other widgets
    const widgetHost = new ExtensionUiHost({
      isAlive: () => true,
      onRequestOpened: () => {},
      onRequestClosed: () => {},
      onNotice: () => {},
      onDisplaysChanged: () => {},
    });
    const uiCtx = widgetHost.createContext();
    uiCtx.setWidget("rpiv-todos", ["stale singleton task"]);
    uiCtx.setWidget("other-widget", ["keep me"]);
    assert.deepEqual(widgetHost.getWidgets().map((w) => w.key), ["other-widget"]);
    widgetHost.dispose();

    // 2. Two independent sessions keep separate todos (zero cross-session leak)
    const smA = SessionManager.inMemory(process.cwd());
    const smB = SessionManager.inMemory(process.cwd());
    const smEmpty = SessionManager.inMemory(process.cwd());

    assert.equal(parseTodoStateFromBranch(smEmpty), null);

    // Older toolResult in session A is overridden by newer rpiv-todo-state custom entry
    smA.appendMessage({
      role: "toolResult",
      toolCallId: "tc-1",
      toolName: "todo",
      content: [{ type: "text", text: "ok" }],
      details: {
        action: "create",
        params: {},
        nextId: 2,
        tasks: [{ id: 1, subject: "Stale toolResult task", status: "pending" }],
      },
      isError: false,
      timestamp: 1,
    });
    smA.appendCustomEntry(TODO_STATE_ENTRY_TYPE, {
      action: "update",
      params: {},
      nextId: 4,
      tasks: [
        { id: 1, subject: "Task A1", status: "completed" },
        { id: 2, subject: "Task A2", activeForm: "Working on A2", status: "in_progress" },
        { id: 3, subject: "Removed task", status: "deleted" },
      ],
    });

    smB.appendCustomEntry(TODO_STATE_ENTRY_TYPE, {
      action: "create",
      params: {},
      nextId: 2,
      tasks: [{ id: 1, subject: "Task B1", status: "pending" }],
    });

    const parsedA = parseTodoStateFromBranch(smA);
    const parsedB = parseTodoStateFromBranch(smB);
    assert.deepEqual(parsedA, {
      tasks: [
        { id: 1, subject: "Task A1", status: "completed" },
        { id: 2, subject: "Task A2", activeForm: "Working on A2", status: "in_progress" },
      ],
      totalCount: 2,
      completedCount: 1,
    });
    assert.deepEqual(parsedB, {
      tasks: [{ id: 1, subject: "Task B1", status: "pending" }],
      totalCount: 1,
      completedCount: 0,
    });

    // 3. LiveSession emits todos_updated on entry_appended and message_end
    type Listener = (ev: Record<string, unknown>) => void;
    let listenerA: Listener | null = null;
    const fakeSessionA = {
      sessionId: smA.getSessionId(),
      sessionFile: "",
      isStreaming: false,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      model: { provider: "local-provider", id: "local-model-large" },
      thinkingLevel: "low",
      sessionManager: smA,
      agent: { abort: () => {} },
      extensionRunner: { getRegisteredCommands: () => [], getCommand: () => undefined },
      resourceLoader: { getPrompts: () => ({ prompts: [] }), getSkills: () => ({ skills: [] }) },
      getContextUsage: () => null,
      subscribe: (fn: Listener) => {
        listenerA = fn;
        return () => {
          listenerA = null;
        };
      },
      bindExtensions: async () => {},
      dispose: async () => {},
    };

    const events: Array<{ type: string; todos?: { completedCount: number; totalCount: number } | null }> = [];
    const liveA = new LiveSession(fakeSessionA as never, {
      onRuntimeChange: () => {},
      onSessionsChanged: () => {},
      onDisposeSelf: () => {},
      onExternalDiskChange: () => {},
      onNewSessionFromExtension: async () => null,
    });
    liveA.subscribe((ev) => {
      if (ev.type === "snapshot") {
        events.push({ type: "snapshot", todos: ev.snapshot.todos });
      } else if (ev.type === "todos_updated") {
        events.push({ type: "todos_updated", todos: ev.todos });
      }
    });

    assert.equal(events[0]?.type, "snapshot");
    assert.equal(events[0]?.todos?.completedCount, 1);
    assert.equal(events[0]?.todos?.totalCount, 2);

    const newEntryId = smA.appendCustomEntry(TODO_STATE_ENTRY_TYPE, {
      action: "update",
      params: {},
      nextId: 4,
      tasks: [
        { id: 1, subject: "Task A1", status: "completed" },
        { id: 2, subject: "Task A2", status: "completed" },
        { id: 3, subject: "Removed task", status: "deleted" },
      ],
    });
    listenerA?.({ type: "entry_appended", entry: smA.getEntry(newEntryId) });

    assert.ok(events.some((e) => e.type === "todos_updated" && e.todos?.completedCount === 2 && e.todos?.totalCount === 2));

    // Clearing all tasks hides the todo bar cleanly (todos: null)
    const clearEntryId = smA.appendCustomEntry(TODO_STATE_ENTRY_TYPE, {
      action: "clear",
      params: {},
      nextId: 4,
      tasks: [],
    });
    listenerA?.({ type: "entry_appended", entry: smA.getEntry(clearEntryId) });
    assert.equal(events[events.length - 1]?.type, "todos_updated");
    assert.equal(events[events.length - 1]?.todos, null);

    await liveA.dispose();
  });

  it("enforces MAX_CONCURRENT_TABS on /api/events and rejects live-* fork entry IDs", async () => {
    const { MAX_CONCURRENT_TABS } = await import("../shared/contracts.ts");
    await withTempAgentDir(writeMinimalModels, async () => {
      const app = createPrettyPiServer();
      await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
      const addr = app.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const controllers: AbortController[] = [];

      try {
        for (let i = 0; i < MAX_CONCURRENT_TABS; i++) {
          const ac = new AbortController();
          controllers.push(ac);
          const res = await fetch(`${base}/api/events?clientId=tab-${i}`, { signal: ac.signal });
          assert.equal(res.status, 200);
        }

        const overflow = await fetch(`${base}/api/events?clientId=tab-overflow`);
        assert.equal(overflow.status, 429);
        const body = (await overflow.json()) as { code?: string; limit?: number };
        assert.equal(body.code, "too_many_tabs");
        assert.equal(body.limit, MAX_CONCURRENT_TABS);

        // Create an ephemeral session to verify POST /api/events/subscribe works cleanly on one stream
        const cRes = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: process.cwd(), ephemeral: false }),
        });
        assert.equal(cRes.status, 201);
        const created = (await cRes.json()) as { session: { id: string } };
        const subRes = await fetch(`${base}/api/events/subscribe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId: "tab-0", sessionId: created.session.id }),
        });
        assert.equal(subRes.status, 200);

        // live-* fork IDs return 409 rather than silently forking the whole session
        const tmpFile = path.join(os.tmpdir(), `pretty-pi-livefork-${Date.now()}.jsonl`);
        try {
          const { SessionManager } = await import("@earendil-works/pi-coding-agent");
          const sm = SessionManager.create(process.cwd(), path.dirname(tmpFile));
          sm.appendMessage({ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 });
          sm.appendMessage({
            role: "assistant",
            content: [{ type: "text", text: "yo" }],
            api: "openai-completions",
            provider: "local-test",
            model: "model-a",
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "stop",
            timestamp: 2,
          });
          // Re-check via the route on a real session created via SessionManager in agentDir
          const agentSessions = path.join(process.env.PI_CODING_AGENT_DIR!, "sessions");
          const persisted = SessionManager.create(process.cwd(), agentSessions);
          persisted.appendMessage({ role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1 });
          persisted.appendMessage({
            role: "assistant",
            content: [{ type: "text", text: "world" }],
            api: "openai-completions",
            provider: "local-test",
            model: "model-a",
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "stop",
            timestamp: 2,
          });
          const liveForkRes = await fetch(`${base}/api/sessions/${persisted.getSessionId()}/fork`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ beforeEntryId: "live-user-1" }),
          });
          assert.equal(liveForkRes.status, 409);
        } finally {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        }
      } finally {
        for (const ac of controllers) ac.abort();
        await app.close();
      }
    });
  });

  it("flushes non-conversation fork prefixes, filters directory command-gate, and fails closed without local model", async () => {
    const { NO_WEB_ACCESS_CUSTOM_TYPE, readNoWebAccessFlag } = await import(
      "../server/sessions/session-files.ts"
    );
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");

    // 1. Forking before first user message when a noWebAccess custom entry precedes it still writes to disk
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-nonconv-fork-"));
    try {
      const sm = SessionManager.create(tmpDir, tmpDir);
      sm.appendCustomEntry(NO_WEB_ACCESS_CUSTOM_TYPE, { disabled: true });
      const userId = sm.appendMessage({ role: "user", content: [{ type: "text", text: "first" }], timestamp: 1 });
      sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "reply" }], timestamp: 2 });
      const forked = forkSessionOnDisk({ sourceFilePath: sm.getSessionFile()!, beforeEntryId: userId });
      assert.ok(fs.existsSync(forked.newSessionFile));
      assert.equal(forked.restoredPromptText, "first");
      const reopened = SessionManager.open(forked.newSessionFile, tmpDir);
      assert.equal(readNoWebAccessFlag(reopened), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 2. Directory-based command-gate extension is excluded when noCommandGate is enabled
    await withTempAgentDir(
      (agentDir) => {
        writeMinimalModels(agentDir);
        const cgDir = path.join(agentDir, "extensions", "command-gate");
        fs.mkdirSync(cgDir, { recursive: true });
        fs.writeFileSync(
          path.join(cgDir, "package.json"),
          JSON.stringify({ name: "command-gate", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
          "utf8",
        );
        fs.writeFileSync(
          path.join(cgDir, "index.ts"),
          `export default function (pi) {
            pi.registerFlag("dir-command-gate", { description: "mock", type: "boolean", default: false });
          }\n`,
          "utf8",
        );
      },
      async () => {
        const app = createPrettyPiServer();
        await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
        const addr = app.server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const base = `http://127.0.0.1:${port}`;
        try {
          const res = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
          });
          assert.equal(res.status, 201);
          const created = (await res.json()) as { session: { id: string } };
          const live = app.runtime.getLiveSession(created.session.id)!;
          assert.equal(live.noCommandGate, true);
          assert.equal(live.session.extensionRunner.getFlags().has("dir-command-gate"), false);
        } finally {
          await app.close();
        }
      },
    );

    // 3. Booting with no local models in models.json fails closed (403 no_local_model)
    await withTempAgentDir(
      (agentDir) => {
        fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
      },
      async () => {
        const app = createPrettyPiServer();
        await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
        const addr = app.server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const base = `http://127.0.0.1:${port}`;
        try {
          const res = await fetch(`${base}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd: process.cwd(), ephemeral: true }),
          });
          assert.equal(res.status, 403);
          const body = (await res.json()) as { code?: string };
          assert.equal(body.code, "no_local_model");
        } finally {
          await app.close();
        }
      },
    );
  });

  it("flushes StreamCoalescer block switches and disposes cancelled async custom() UI", async () => {
    const { StreamCoalescer } = await import("../server/runtime/stream-coalescer.ts");
    const flushed: Array<{ type: string; delta?: { type: string; delta?: string } }> = [];
    const coalescer = new StreamCoalescer((ev) => {
      flushed.push(ev as { type: string; delta?: { type: string; delta?: string } });
    });

    coalescer.sendAssistantDelta("m1", { type: "thinking_delta", contentIndex: 0, delta: "a" });
    coalescer.sendAssistantDelta("m1", { type: "thinking_delta", contentIndex: 0, delta: "b" });
    // Switching block inside active window must still schedule a timer for the new block delta
    coalescer.sendAssistantDelta("m1", { type: "text_delta", contentIndex: 1, delta: "hello" });
    await new Promise((r) => setTimeout(r, 80));
    coalescer.dispose();

    assert.equal(flushed.some((e) => e.delta?.type === "text_delta" && e.delta.delta === "hello"), true);

    // Async custom() factory cancelled before resolving must call dispose() and not open a prompt
    let disposedCount = 0;
    const host = new ExtensionUiHost({
      isAlive: () => true,
      onRequestOpened: () => {},
      onRequestClosed: () => {},
      onNotice: () => {},
      onDisplaysChanged: () => {},
    });
    const ctx = host.createContext();
    let releaseFactory!: () => void;
    const factoryGate = new Promise<void>((r) => {
      releaseFactory = r;
    });
    const customPromise = ctx.custom(async () => {
      await factoryGate;
      return {
        render: () => ["late"],
        invalidate: () => {},
        dispose: () => {
          disposedCount++;
        },
      };
    });
    host.cancelAllBlocking();
    releaseFactory();
    const res = await customPromise;
    assert.equal(res, undefined);
    assert.equal(disposedCount, 1);
    assert.equal(host.hasBlockingRequest(), false);
    host.dispose();
  });

  it("rejects UNC paths on POST /api/trust and preserves queued images when SDK expands text", async () => {
    const app = createPrettyPiServer();
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const addr = app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      const trustRes = await fetch(`${base}/api/trust`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: "\\\\192.0.2.1\\share\\repo", trusted: true }),
      });
      assert.equal(trustRes.status, 400);
    } finally {
      await app.close();
    }

    const { LiveSession } = await import("../server/runtime/live-session.ts");
    type Listener = (ev: Record<string, unknown>) => void;
    let listener: Listener | null = null;
    const fakeSession = {
      sessionId: "queue-expand-1",
      sessionFile: "",
      isStreaming: true,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      model: { provider: "local-provider", id: "local-model-large", baseUrl: "http://127.0.0.1:11434/v1" },
      thinkingLevel: "low",
      sessionManager: {
        isPersisted: () => true,
        getCwd: () => process.cwd(),
        getSessionFile: () => "",
        getHeader: () => ({ id: "queue-expand-1", cwd: process.cwd(), timestamp: new Date().toISOString() }),
        getSessionName: () => undefined,
        getEntries: () => [],
        getBranch: () => [],
        getLeafId: () => null,
        getEntry: () => undefined,
      },
      extensionRunner: { getCommand: () => undefined, getRegisteredCommands: () => [] },
      subscribe: (cb: Listener) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      bindExtensions: async () => {},
      followUp: async () => {
        // Simulate skill/template expansion changing the text emitted in queue_update
        listener?.({ type: "queue_update", steering: [], followUp: ["EXPANDED SKILL BODY"] });
        return "queued";
      },
      getContextUsage: () => undefined,
      dispose: async () => {},
    };
    const live = new LiveSession(fakeSession as never, {
      onRuntimeChange: () => {},
      onSessionsChanged: () => {},
      onDisposeSelf: () => {},
      onExternalDiskChange: () => {},
      onNewSessionFromExtension: async () => null,
    });
    const res = await live.submitMessage({
      message: "/skill:demo",
      images: [{ data: "aGVsbG8=", mimeType: "image/png" }],
      behavior: "queue",
    });
    assert.equal(res.disposition, "queued");
    const snap = live.getSnapshot();
    assert.equal(snap.queuedPrompts.length, 1);
    assert.equal(snap.queuedPrompts[0].id, res.queuedItem!.id);
    assert.equal(snap.queuedPrompts[0].imageCount, 1);
    await live.dispose();
  });
});
