# PhotoMind — semantic photo search

Search your own photos using natural-language descriptions such as “a sunset on the beach”. The application is cloud-hosted; no local model download or local runtime is needed.

## Architecture
- Static browser UI.
- Cloudflare Worker API.
- Cloudflare Workers AI `@cf/google/embeddinggemma-2` for shared text/image embeddings.
- Cloudflare R2 for original image objects and Vectorize for nearest-neighbour search.
- 768-dimensional image and text vectors share one space. Media is sent to the model as base64 data URIs.

## Free-tier caveat
Cloudflare offers free allowances, not unlimited free compute/storage. Check current account quotas before uploading large libraries. Photos are private user data: this starter requires an access secret before enabling upload/search endpoints.

## Deploy
Create R2 bucket `photomind-images`, Vectorize index `photomind-vectors` (768 dimensions, cosine), bind R2/Vectorize/AI to the Worker, and set `APP_SECRET`. GitHub Actions can deploy after `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are added as repository secrets.

## Status
Initial cloud-first scaffold. A deployed app requires your Cloudflare account bindings and secrets.