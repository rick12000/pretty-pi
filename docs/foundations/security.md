# Security

Pretty Pi is built around one assumption: **all traffic, assets, and inference stay strictly on `127.0.0.1` with zero external cloud or remote dependencies.**

## Defense-in-Depth Boundary

Every request entering Pretty Pi passes through explicit local-only checks before reaching any API handler or file on disk:

```{mermaid}
flowchart LR
    Req["Incoming Request"] --> Bind["Loopback Bind<br/>127.0.0.1 only"]
    Bind --> Host["Host Check<br/>(blocks DNS rebinding)"]
    Host --> Origin["Origin · Sec-Fetch-Site<br/>&amp; Form-CSRF Check"]
    Origin --> Route{"API or Static?"}
    Route -- "/api/*" --> Policy["Loopback Model Gate<br/>&amp; MIME Allowlist"]
    Route -- "static" --> CSP["realpath Containment<br/>&amp; Strict Offline CSP"]
```

### Network and Origin Isolation

- **Single-user, loopback-only scope**: Pretty Pi is designed for a single-user personal machine (see `design-principles/scope-and-threat-model.md`). `server/index.ts` binds exclusively to `127.0.0.1` — never `0.0.0.0` or LAN interfaces — and is not intended for multi-user hosts or port-forwarded/network-exposed deployments.
- **DNS rebinding protection**: `isLocalRequestAllowed()` rejects any request whose `Host` header is missing, malformed, or not a loopback hostname (`localhost`, `127.0.0.1`, `::1`).
- **CSRF & Fetch Metadata protection**: Mutating API calls reject cross-origin `Origin` headers, non-`same-origin` `Sec-Fetch-Site` headers, and classic HTML simple-form `Content-Type` values (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`). Static asset routes also reject cross-site subresource fetches while permitting direct top-level document navigations.
- **Strict offline CSP**: Served HTML enforces `default-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'`. All fonts (`Inter Variable`, `JetBrains Mono Variable`, `KaTeX`), brand assets, and syntax-highlighting grammars are bundled locally — no CDNs, telemetry, analytics, or update checks.

### Inference and Content Controls

- **Local-only model catalog**: `server/local-models.ts` retains only providers in `~/.pi/agent/models.json` whose `baseUrl` resolves to a loopback address. Attempts to create a session or switch to any non-loopback model are rejected with `403`.
- **Raster-only image allowlist**: Image attachments, `data:` URL rendering, and Markdown `<img>` elements allow only safe base64 raster images (`image/png`, `image/jpeg`, `image/webp`, `image/gif`), blocking SVG payloads and preventing Markdown-driven same-origin HTTP probes.
- **Lexical-first canonical path containment**: Static asset serving (`serveStaticFile` in `server/http-utils.ts`), directory browsing (`server/workspace-files.ts`), and `isExistingPathWithinRoots()` (`server/security.ts`) reject backslashes, NUL bytes, Windows UNC/device paths, parent traversal (`..`), and NTFS alternate data streams—and verify lexical root containment before invoking `fs.realpathSync`, preventing outbound Windows SMB/WebDAV resolution.

### Workspace Trust

Pretty Pi delegates project-level trust directly to Pi's native `ProjectTrustStore` (`~/.pi/agent/trust.json`). Opening a folder containing project-local `.pi/` extensions or settings (or inheriting `.agents/skills` from an ancestor folder) keeps those resources disabled until you explicitly approve the folder via the trust banner or toggle it in **Settings → Pi Harness Details**.

## Dependency Hygiene

Pretty Pi uses npm `overrides` to keep transitive dependencies patched while keeping the Pi SDK packages pinned to match your local Pi CLI version. Run `npm audit` and `npm test` after any dependency update to confirm zero known vulnerabilities and passing security regressions.
