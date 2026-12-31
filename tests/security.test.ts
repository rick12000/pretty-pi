import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  hasParentDirectorySegment,
  hasWindowsStreamSegment,
  isExistingPathWithinRoots,
  isLocalRequestAllowed,
  isLoopbackUrl,
  isSafeRasterImageMimeType,
} from "../server/security.ts";

function fakeReq(headers: Record<string, string>, method = "GET"): IncomingMessage {
  return { headers, method } as unknown as IncomingMessage;
}

describe("Offline & Localhost Security Boundaries", () => {
  it("accepts only loopback URLs for model inference", () => {
    assert.equal(isLoopbackUrl("http://127.0.0.1:18080/v1"), true);
    assert.equal(isLoopbackUrl("http://localhost:8080/v1"), true);
    assert.equal(isLoopbackUrl("http://[::1]:11434/v1"), true);
    assert.equal(isLoopbackUrl("https://api.openai.com/v1"), false);
    assert.equal(isLoopbackUrl("https://api.anthropic.com/v1"), false);
    assert.equal(isLoopbackUrl("http://192.168.1.50:8080/v1"), false);
    assert.equal(isLoopbackUrl("file:///etc/passwd"), false);
    assert.equal(isLoopbackUrl("not-a-url"), false);
  });

  it("blocks DNS rebinding via non-loopback Host headers", () => {
    assert.equal(isLocalRequestAllowed(fakeReq({ host: "127.0.0.1:31415" }), true), true);
    assert.equal(isLocalRequestAllowed(fakeReq({ host: "localhost:31415" }), true), true);
    assert.equal(isLocalRequestAllowed(fakeReq({ host: "[::1]:31415" }), true), true);
    assert.equal(isLocalRequestAllowed(fakeReq({ host: "evil.com:31415" }), true), false);
    assert.equal(isLocalRequestAllowed(fakeReq({ host: "192.168.1.10:31415" }), true), false);
    assert.equal(isLocalRequestAllowed(fakeReq({}), true), false);
  });

  it("blocks cross-origin browser API requests", () => {
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          origin: "http://127.0.0.1:31415",
          "sec-fetch-site": "same-origin",
        }),
        true,
      ),
      true,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        }),
        true,
      ),
      false,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "sec-fetch-site": "same-site",
        }),
        true,
      ),
      false,
    );
    // Reject simple-form CSRF Content-Types on mutating API calls
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "content-type": "application/x-www-form-urlencoded",
        }, "POST"),
        true,
      ),
      false,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "content-type": "application/json",
        }, "POST"),
        true,
      ),
      true,
    );
    // Cross-port loopback origin is blocked unless PRETTY_PI_DEV=1
    const prevDev = process.env.PRETTY_PI_DEV;
    delete process.env.PRETTY_PI_DEV;
    try {
      assert.equal(
        isLocalRequestAllowed(
          fakeReq({
            host: "127.0.0.1:31415",
            origin: "http://127.0.0.1:5173",
          }),
          true,
        ),
        false,
      );
      process.env.PRETTY_PI_DEV = "1";
      assert.equal(
        isLocalRequestAllowed(
          fakeReq({
            host: "127.0.0.1:31415",
            origin: "http://127.0.0.1:5173",
          }),
          true,
        ),
        true,
      );
      assert.equal(
        isLocalRequestAllowed(
          fakeReq({
            host: "127.0.0.1:31415",
            origin: "http://evil.localhost:31415",
          }),
          true,
        ),
        false,
      );
    } finally {
      if (prevDev === undefined) delete process.env.PRETTY_PI_DEV;
      else process.env.PRETTY_PI_DEV = prevDev;
    }
  });

  it("allows only safe raster image MIME types and rejects SVG", () => {
    assert.equal(isSafeRasterImageMimeType("image/png"), true);
    assert.equal(isSafeRasterImageMimeType("image/jpeg"), true);
    assert.equal(isSafeRasterImageMimeType("image/webp"), true);
    assert.equal(isSafeRasterImageMimeType("image/gif"), true);
    assert.equal(isSafeRasterImageMimeType("image/svg+xml"), false);
    assert.equal(isSafeRasterImageMimeType("text/html"), false);
  });

  it("blocks parent directory traversal and NTFS alternate data streams", () => {
    assert.equal(hasParentDirectorySegment("/workspace/../etc/passwd"), true);
    assert.equal(hasParentDirectorySegment("C:\\repo\\..\\secret.txt"), true);
    assert.equal(hasParentDirectorySegment("C:\\repo\\src\\index.ts"), false);

    assert.equal(hasWindowsStreamSegment("C:\\repo\\file.txt:$DATA"), true);
    assert.equal(hasWindowsStreamSegment("C:\\repo\\dir::$INDEX_ALLOCATION"), true);
    assert.equal(hasWindowsStreamSegment("C:\\repo\\file.txt"), false);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-sec-"));
    try {
      const inner = path.join(tmpRoot, "inside.txt");
      fs.writeFileSync(inner, "ok");
      assert.equal(isExistingPathWithinRoots(inner, [tmpRoot]), true);
      assert.equal(
        isExistingPathWithinRoots(`${tmpRoot}${path.sep}..${path.sep}${path.basename(tmpRoot)}${path.sep}inside.txt`, [tmpRoot]),
        false,
      );
      assert.equal(isExistingPathWithinRoots(os.tmpdir(), [tmpRoot]), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
