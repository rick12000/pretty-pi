import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { detectHarnessCapabilities } from "../server/harness-capabilities.ts";
import { getIntegrationsOverview } from "../server/local-models.ts";

describe("Centralized Harness Capabilities Detection", () => {
  it("reports all optional capabilities unavailable on a bare vanilla Pi directory", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-vanilla-"));
    try {
      const caps = detectHarnessCapabilities(tmpDir);
      assert.deepEqual(caps, {
        webAccessControl: {
          available: false,
          hasExtension: false,
          packages: [],
        },
        commandGate: {
          available: false,
        },
        compactionModel: {
          available: false,
        },
      });

      const overview = getIntegrationsOverview(tmpDir);
      assert.deepEqual(overview.capabilities, caps);
      assert.deepEqual(overview.localExtensions, []);
      assert.deepEqual(overview.packages, []);
      assert.deepEqual(overview.skills, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles malformed settings.json safely without throwing", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-corrupt-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "settings.json"), "{not json", "utf8");
      const caps = detectHarnessCapabilities(tmpDir);
      assert.equal(caps.webAccessControl.available, false);
      assert.equal(caps.compactionModel.available, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("detects optional packages via settings.json, npm/node_modules, extensions, and compactionModel", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-full-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "extensions"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "extensions", "no-web-access.ts"), "export default () => {};", "utf8");
      fs.writeFileSync(path.join(tmpDir, "extensions", "command-gate.ts"), "export default () => {};", "utf8");
      fs.mkdirSync(path.join(tmpDir, "npm", "node_modules", "pi-subagents"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "settings.json"),
        JSON.stringify({
          packages: ["npm:pi-web-access"],
          compactionModel: { model: "local-provider/local-model-compact" },
        }),
        "utf8",
      );

      const caps = detectHarnessCapabilities(tmpDir);
      assert.deepEqual(caps, {
        webAccessControl: {
          available: true,
          hasExtension: true,
          packages: ["pi-web-access", "pi-subagents"],
        },
        commandGate: {
          available: true,
        },
        compactionModel: {
          available: true,
          model: "local-provider/local-model-compact",
        },
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps webAccessControl unavailable if only no-web-access.ts exists with no packages installed", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-extonly-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "extensions"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "extensions", "no-web-access.ts"), "export default () => {};", "utf8");

      const caps = detectHarnessCapabilities(tmpDir);
      assert.equal(caps.webAccessControl.available, false);
      assert.equal(caps.webAccessControl.hasExtension, true);
      assert.deepEqual(caps.webAccessControl.packages, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
