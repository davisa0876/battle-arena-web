# AWS web deployment

Manual deployment of the React build to S3 and CloudFront with GitHub Actions.
Workflow: [`.github/workflows/deploy-aws.yml`](../.github/workflows/deploy-aws.yml) (**Deploy web to AWS**).

Static hosting (S3 + CloudFront SPA) is **already deployed**. Realtime WebSocket is **CREATE_COMPLETE**. Laravel API Lambdas have been used for migrate/init; **CloudFront `/api*` path routing (CP-08) and full production smoke remain pending**. See infra `docs/aws/AWS_DEPLOYMENT_CHECKPOINT.md`.

## Existing AWS resources

Created manually; the workflow does not create or change AWS resources.

| Item | Value |
|---|---|
| Region | `us-east-1` |
| S3 bucket | `battle-arena-production-web-555703939808-us-east-1-an` |
| CloudFront distribution | `E1D1NEBK0D9NVR` |
| Public URL | https://d1khw7zf8fdoya.cloudfront.net |
| Deployment role | `arn:aws:iam::555703939808:role/BattleArena-Web-Deploy` |
| Allowed branch | `main` |

CloudFront is configured with HTTPS, Origin Access Control (private bucket), `index.html` as default root object, and error responses mapping 403 and 404 to the SPA.

These identifiers are set in the workflow's `env` block. They are not secrets, but this repository is public, so they are publicly visible.

## OIDC trust policy

The workflow logs in with GitHub's OIDC token. No AWS access keys exist in GitHub.

This repository was created after GitHub switched new repositories to **immutable subject claims**, and the GitHub API reports `use_immutable_subject: true`. The token subject therefore includes the owner and repository IDs:

```
repo:davisa0876@136485069/battle-arena-web@1469340881:ref:refs/heads/main
```

The role's trust policy must match that exact value. A policy written for `repo:davisa0876/battle-arena-web:ref:refs/heads/main` will be rejected. Expected conditions:

```json
"Condition": {
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:sub": "repo:davisa0876@136485069/battle-arena-web@1469340881:ref:refs/heads/main"
  }
}
```

Check it in the AWS console under **IAM → Roles → BattleArena-Web-Deploy → Trust relationships** before the first run. To see GitHub's current prefix:

```bash
curl https://api.github.com/repos/davisa0876/battle-arena-web/actions/oidc/customization/sub
```

If the login fails, the step **Explain an OIDC failure** prints only the `sub` and `aud` claims. The token is never printed.

Do not add `environment:` to the deploy job without updating the trust policy: it changes the subject to `...:environment:<name>`.

## Required permissions

The workflow uses:

- GitHub: `contents: read`; the deploy job also has `id-token: write`.
- AWS role: `s3:PutObject` on the bucket objects and `cloudfront:CreateInvalidation` on the distribution.

`s3:DeleteObject`, `s3:ListBucket` and `cloudfront:GetInvalidation` are not needed.

## GitHub configuration

No secrets are required.

| Repository variable | Required | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | No. **Leave unset for now.** | Public HTTPS base URL of the production API, without a trailing slash. |

Set it later under **Settings → Secrets and variables → Actions → Variables**. Vite writes the value into the public JavaScript bundle, so never put a secret in any `VITE_` variable. The build fails if the value is not `https://` or points to a local address.

The WebSocket address needs no variable: the web app receives `ws_url` from the API with each realtime ticket.

### While `VITE_API_BASE_URL` is unset

The development default (`http://localhost:8000`) applies only to the dev server. A production build calls same-origin paths such as `/api/me`. CloudFront answers those with the SPA fallback (or an error for non-GET requests), so the app treats the visitor as signed out and shows its normal error messages. This is expected; no data or login is simulated.

## Running a deployment

1. Merge the workflow into `main`. GitHub shows the **Run workflow** button only for workflows on the default branch.
2. Confirm the OIDC trust policy (above).
3. Open **Actions → Deploy web to AWS → Run workflow**, keep branch `main`, and run it.

| Job | Steps |
|---|---|
| Test and build | branch check, `npm ci`, lint, typecheck, tests, production build, local-address check, artifact |
| Upload, invalidate and verify | OIDC login, S3 upload, one CloudFront invalidation (`/*`), public verification |

A run from any other branch fails in the first step. Only one deployment runs at a time.

## Cache headers

| Files | `Cache-Control` |
|---|---|
| `assets/*` (content-hashed) | `public, max-age=31536000, immutable` |
| Other files from `public/` (stable names) | `public, max-age=3600` |
| `index.html` | `no-cache` |

Upload order is hashed assets, then public files, then `index.html`, so the live page never references a file that is not there yet.

## Validation

The workflow runs `scripts/deploy/verify-deployment.sh`, which retries until the new `index.html` is served and then checks that:

- `index.html` matches the build and is marked `no-cache`;
- every built file is served byte for byte, JavaScript, CSS, SVG and audio have suitable content types, and hashed assets are immutable;
- `/creatures`, `/login`, `/pvp` and `/creatures/example` return the application.

Manual check in a browser: open the public URL, reload on `/creatures`, confirm that styles, images and the favicon load, and expect API-backed content to show errors.

The verification can be repeated from any machine that has the same build:

```bash
bash scripts/deploy/verify-deployment.sh dist https://d1khw7zf8fdoya.cloudfront.net
```

Builds are not guaranteed identical across machines, so prefer the artifact (`web-dist`) from the workflow run.

## Rollback

Revert the change on `main` and run the workflow again. Old hashed assets remain in the bucket, and `index.html` is replaced.

## CloudFront API integration (CP-08)

See [CLOUDFRONT_API_INTEGRATION.md](./CLOUDFRONT_API_INTEGRATION.md) and `battle-arena-infra/docs/aws/OWNER_MANUAL_AWS_CHECKLIST.md` §4.

Recommended: path behaviours `/api*` and `/sanctum*` to the API Gateway HTTP API on this distribution; leave `VITE_API_BASE_URL` unset for same-origin calls; fix SPA error responses so they do not mask API JSON statuses.

## Current limitations

- Backend not yet wired on CloudFront (owner CP-08). Until then, login/catalog/PvE/realtime fail on the public URL as expected.
- Nothing is deleted from the bucket. Old hashed assets and removed public files accumulate; clean them up manually with a more privileged identity if needed.
- Public files with stable names can stay in browser caches for up to one hour after a deployment.
- The CloudFront 403/404 mapping still returns the SPA for unknown paths until the owner applies CP-08 behaviours.
- The invalidation is requested but not awaited; the verification step waits for the new content instead.
- Deployment is manual; there is no staging environment.
