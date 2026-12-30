import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { getDefaultLocalModel, isAllowedLocalModel, listLocalModels } from "../server/local-models.ts";

describe("Local-Only Model Catalog Enforcement", () => {
  it("filters out cloud and LAN providers and retains only loopback providers", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-models-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "models.json"),
        JSON.stringify({
          providers: {
            "local-qwen": {
              baseUrl: "http://127.0.0.1:18080/v1",
              api: "openai-completions",
              models: [
                { id: "gotenks-large", reasoning: true, input: ["text"], contextWindow: 163840, maxTokens: 65536 },
                { id: "goten-vision-small", reasoning: true, input: ["text", "image"], contextWindow: 65536, maxTokens: 32768 },
              ],
            },
            "cloud-openai": {
              baseUrl: "https://api.openai.com/v1",
              api: "openai-completions",
              models: [{ id: "gpt-5", reasoning: true, input: ["text"] }],
            },
            "lan-box": {
              baseUrl: "http://192.168.1.99:8080/v1",
              api: "openai-completions",
              models: [{ id: "lan-model", reasoning: false, input: ["text"] }],
            },
          },
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "settings.json"),
        JSON.stringify({
          defaultProvider: "local-qwen",
          defaultModel: "gotenks-large",
          modelThinkingLevels: {
            "local-qwen/gotenks-large": "low",
          },
        }),
      );

      const models = listLocalModels(tmpDir);
      assert.equal(models.length, 2);
      assert.equal(models.every((m) => m.provider === "local-qwen"), true);
      assert.equal(models.find((m) => m.id === "goten-vision-small")?.vision, true);

      assert.equal(isAllowedLocalModel("local-qwen", "gotenks-large", tmpDir), true);
      assert.equal(isAllowedLocalModel("cloud-openai", "gpt-5", tmpDir), false);
      assert.equal(isAllowedLocalModel("lan-box", "lan-model", tmpDir), false);

      const def = getDefaultLocalModel(tmpDir);
      assert.deepEqual(def, {
        provider: "local-qwen",
        id: "gotenks-large",
        thinkingLevel: "low",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
