import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createPrettyPiServer } from "../server/app.ts";
import {
  hasParentDirectorySegment,
  hasWindowsStreamSegment,
  isExistingPathWithinRoots,
  isLocalRequestAllowed,
  isLoopbackUrl,
  isSafeRasterImageMimeType,
  isWindowsUncOrDevicePath,
} from "../server/security.ts";
import { listDirectories } from "../server/workspace-files.ts";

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

    assert.equal(isWindowsUncOrDevicePath("\\\\attacker.example\\share\\x"), true);
    assert.equal(isWindowsUncOrDevicePath("\\\\?\\C:\\Windows\\win.ini"), true);
    assert.equal(isWindowsUncOrDevicePath("\\\\.\\pipe\\test"), true);
    assert.equal(isWindowsUncOrDevicePath("\\/attacker.example/share"), true);
    assert.equal(isWindowsUncOrDevicePath("/\\attacker.example/share"), true);
    assert.equal(isWindowsUncOrDevicePath("C:\\repo\\src\\index.ts"), false);
    assert.equal(isWindowsUncOrDevicePath("/workspace/src/index.ts"), false);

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
      assert.equal(isExistingPathWithinRoots("\\\\192.0.2.1\\share\\file.txt", [tmpRoot]), false);
      assert.equal(isExistingPathWithinRoots(`${inner}\0.png`, [tmpRoot]), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("blocks cross-site static subresource fetches while allowing top-level document navigations", () => {
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "no-cors",
          "sec-fetch-dest": "image",
        }),
        false,
      ),
      false,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "sec-fetch-site": "same-site",
          "sec-fetch-mode": "cors",
          "sec-fetch-dest": "empty",
        }),
        false,
      ),
      false,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        }),
        false,
      ),
      true,
    );
    assert.equal(
      isLocalRequestAllowed(
        fakeReq({
          host: "127.0.0.1:31415",
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "script",
        }),
        false,
      ),
      true,
    );
  });

  it("rejects encoded UNC/device/stream paths in static serving and directory listing without filesystem probing", async () => {
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), "pretty-pi-static-"));
    fs.writeFileSync(path.join(tmpStatic, "index.html"), "<!doctype html><title>ok</title>", "utf8");
    const app = createPrettyPiServer({ staticDir: tmpStatic });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const addr = app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const t0 = Date.now();
      const uncRes = await fetch(`${base}/%5c%5c192.0.2.1%5cshare%5cprobe.png`);
      await uncRes.text();
      assert.equal(uncRes.status, 400);
      assert.ok(Date.now() - t0 < 2_000, "UNC static request should fail immediately without SMB I/O");

      const driveRes = await fetch(`${base}/C:/Windows/win.ini`);
      await driveRes.text();
      assert.equal(driveRes.status, 404);

      const adsRes = await fetch(`${base}/index.html::$DATA`);
      await adsRes.text();
      assert.equal(adsRes.status, 404);

      const okRes = await fetch(`${base}/`);
      await okRes.text();
      assert.equal(okRes.status, 200);

      // listDirectories ignores UNC targets immediately without SMB I/O and falls back safely to homedir
      const t1 = Date.now();
      const dirListing = listDirectories("\\\\192.0.2.1\\share\\probe");
      assert.ok(Date.now() - t1 < 2_000, "UNC listDirectories should fail immediately without SMB I/O");
      assert.equal(dirListing.currentPath, path.resolve(os.homedir()));
    } finally {
      await app.close();
      fs.rmSync(tmpStatic, { recursive: true, force: true });
    }
  });
});
