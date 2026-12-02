# CloudFront API integration (CP-08)

Status: **engineering prep complete; CloudFront console path routing + smoke are owner-only and not yet verified.**

Companion: [AWS_DEPLOYMENT.md](./AWS_DEPLOYMENT.md), API `docs/AWS_SERVERLESS.md` / `docs/API_PRODUCTION_DEPLOY.md`, infra `docs/aws/OWNER_MANUAL_AWS_CHECKLIST.md`.

## Decision (D3)

Route `/api/*` and `/sanctum/*` through the **existing** CloudFront distribution (no second distribution, no extra paid CDN). WebSocket stays on API Gateway (`wss://…`); clients receive `ws_url` with each ticket.

## Why the SPA error mapping must change

CloudFront maps 403/404 → `index.html` (SPA) on the default behaviour. If `/api/*` uses that mapping, Laravel 404/403 responses become HTML with status 200 and break clients.

**Required:** API/sanctum behaviours must **not** use the SPA error mapping. Prefer CachingDisabled + direct API origin responses. Keep SPA fallback only on the default behaviour, ideally via a viewer-request rewrite that skips paths starting with `/api` and `/sanctum` and skips hashed `/assets/`.

## Web app configuration

| Setting | Production value |
|---|---|
| `VITE_API_BASE_URL` | **Unset** (same-origin `/api`… under CloudFront) |
| Cookie auth | Same site as the page origin (`SESSION_SECURE_COOKIE=true`) |
| WebSocket | From API ticket payload (`ws_url`), not a Vite env |

Rebuild/redeploy web after CloudFront behaviours exist.

## API configuration (SAM parameters)

| Parameter | Guidance |
|---|---|
| `AppUrl` | `https://d1khw7zf8fdoya.cloudfront.net` (or custom host) |
| `FrontendOrigins` | Same origin(s), comma-separated `https://…` |
| `PublicWebSocketUrl` | Realtime `wss://3sz6nrg8e9.execute-api.us-east-1.amazonaws.com/prod` |
| `SanctumStatefulDomains` | Browser host only (`d1khw7zf8fdoya.cloudfront.net`) |
| `OpenApiServerUrl` | HTTP API **execute-api** origin (not CloudFront) for Swagger Try-it-out |

If cookie sessions fail while bearer works, check SameSite, secure cookies, and stateful domains before changing CORS.

## Swagger / OpenAPI via CloudFront

- Until CP-08 is verified, document and test Try-it-out against the execute-api origin.
- After path routing works, browser clients use same-origin `/api`; Swagger UI may still point at execute-api via `OPENAPI_SERVER_URL` unless the owner deliberately changes it.
- Do not publicly enable/disable production API docs without approval (`API_DOCS_ENABLED`).

## Mobile

Bearer tokens are unaffected by CloudFront path routing. Point the mobile API base URL at the same HTTPS origin (CloudFront or custom domain).

## Validation (after owner wiring)

1. `GET /api/health` through CloudFront → JSON 200 (not `index.html`).
2. Unknown `/api/…` → JSON 404 with API envelope (not SPA).
3. Web cookie login + CSRF (`/sanctum/csrf-cookie`).
4. Mobile bearer login.
5. SPA deep links (`/creatures`, `/login`) still load `index.html`.
6. Optional: `/api/documentation` / `/api/swagger.json` only if docs remain enabled.
