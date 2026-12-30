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

- **Loopback-only binding**: `server/index.ts` binds exclusively to `127.0.0.1` — never `0.0.0.0` or LAN interfaces.
- **DNS rebinding protection**: `isLocalRequestAllowed()` rejects any request whose `Host` header is missing, malformed, or not a loopback hostname (`localhost`, `127.0.0.1`, `::1`).
- **CSRF protection**: Mutating API calls reject cross-origin `Origin` headers, non-`same-origin` `Sec-Fetch-Site` headers, and classic HTML simple-form `Content-Type` values (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`).
- **Strict offline CSP**: Served HTML enforces `default-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'`. All fonts (`Inter Variable`, `JetBrains Mono Variable`, `KaTeX`), brand assets, and syntax-highlighting grammars are bundled locally — no CDNs, telemetry, analytics, or update checks.

### Inference and Content Controls

- **Local-only model catalog**: `server/local-models.ts` retains only providers in `~/.pi/agent/models.json` whose `baseUrl` resolves to a loopback address. Attempts to create a session or switch to any non-loopback model are rejected with `403`.
- **Raster-only image allowlist**: Image attachments and `data:` URL rendering allow only `image/png`, `image/jpeg`, `image/webp`, and `image/gif`, blocking `image/svg+xml` to eliminate script-bearing SVG payloads.
- **Canonical path containment**: Both `@` workspace file search (`server/workspace-files.ts`) and static asset serving (`serveStatic` in `server/app.ts`) verify paths using `realpathSync`, rejecting `..` parent traversal, symlink escapes, and Windows NTFS alternate data streams.

### Workspace Trust

Pretty Pi delegates project-level trust directly to Pi's native `ProjectTrustStore` (`~/.pi/agent/trust.json`). Opening a folder containing project-local `.pi/` extensions or settings (or inheriting `.agents/skills` from an ancestor folder) keeps those resources disabled until you explicitly approve the folder via the trust banner or toggle it in **Settings → Pi Harness Details**.

## Dependency Hygiene

Pretty Pi uses npm `overrides` to keep transitive dependencies patched while keeping the Pi SDK packages pinned to match your local Pi CLI version. Run `npm audit` and `npm test` after any dependency update to confirm zero known vulnerabilities and passing security regressions.
