# Avatar upload and HTTP errors (web)

## Production WAF finding

CloudFront WAF `AWSManagedRulesCommonRuleSet` / `SizeRestrictions_BODY` (~8 KB) blocked `POST /api/me/avatar` for larger bodies. Auth, routing, and S3 were fine. The SPA wrongly showed “Unable to connect…”.

Owner decision: keep WAF as-is. Clients must compress; do not raise WAF or add paid upload infra in this change.

## Limits

- Product max: Laravel `max_upload_kb` (default 2048), shown in UI.
- Edge body ceiling: optional `avatar.max_request_body_kb` from `GET /api/game/rules`, with `VITE_AVATAR_MAX_REQUEST_BODY_KB` as bootstrap. Production tip: `8`.
- File budget ≈ `min(product, edge - multipart overhead, 75% of edge)` → ~6 KB for an 8 KB edge.

## HTTP client

`ApiClient` never maps HTTP/HTML/invalid JSON to `errors:offline`. Offline is reserved for real `fetch` transport failures. See `src/shared/lib/api/httpError.ts`.
