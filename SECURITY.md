# Security

## Model
- The API binds to `127.0.0.1` by default. Set `OBSIDIAN_HOST` only behind your own network controls.
- Optional bearer token: `OBSIDIAN_API_TOKEN` (constant-time comparison). `/api/health` stays open.
- CORS is allowed only for `http://localhost:*` / `http://127.0.0.1:*` origins.
- Uploads are capped (`OBSIDIAN_MAX_UPLOAD_MB`, default 256), binary content is rejected, and trace content is parsed as data only. Nothing from a trace is executed or rendered as HTML.
- The MCP server is read-only and may only read files under `OBSIDIAN_MCP_ROOTS` (realpath-checked, so symlinks cannot escape).
- Every response sends a strict Content-Security-Policy, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- Public demo mode (`OBSIDIAN_READONLY=1`) refuses uploads/deletes and rate-limits `/api/*` (default 240/min per client). See docs/guides/DEPLOY.md.
- No telemetry, analytics, cookies or third-party network requests.

## Sensitive data
Kernel traces reveal process names, timing and system structure. They are stored unencrypted under `.data/`. Delete traces you no longer need (`DELETE /api/traces/:id` or the library's delete button).

## Reporting
Please open a private security advisory on the repository.
