# PhotoMind

[![PhotoMind checks](https://github.com/Ga-lib/photo-semantic-search/actions/workflows/checks.yml/badge.svg)](https://github.com/Ga-lib/photo-semantic-search/actions/workflows/checks.yml)

A private photo library you search by describing the picture. No tags and no file names needed.

**Live:** <https://photomind-api.xahangalib19.workers.dev> (press **Try the demo**, no password needed)

![PhotoMind showing a grid of sample pictures](docs/screenshot.png)

The pictures above are generated samples.

## How it works

```mermaid
flowchart LR
  B[Browser resizes the photo] --> W[Cloudflare Worker]
  W -->|preview or search text| M[EmbeddingGemma 2 on Workers AI]
  M -->|768 numbers| V[(Vectorize)]
  W -->|photo and preview| K[(Workers KV)]
```

EmbeddingGemma 2 turns pictures and sentences into vectors in the same space. A search finds the photos whose vectors are closest to the sentence.

| File | Purpose |
| --- | --- |
| `src/index.js` | The Worker API: upload, list, view, search, delete |
| `public/` | Interface in plain HTML, CSS and JavaScript, with security headers in `_headers` |
| `wrangler.jsonc` | Worker name and bindings |
| `demo/` | Sample photos and the one-off Worker that loads them |

## Privacy and security

- Every API call and image needs the app password. Without a password of at least 12 characters the API stays locked.
- The browser redraws photos at up to 2048 px before upload. This removes location and camera data, and it means the original file is **not** kept. Keep your originals somewhere else.
- File types are checked from the file content. Images are served privately and cannot run scripts.
- Each address can make about 300 requests per minute. Demo searches are limited to about 60 per minute for all visitors together.

## Demo library

Visitors can search 24 sample photos without a password. The demo has its own KV namespace and its own vector index, and its routes can only read. It has no way to reach the private library.

The samples in `demo/photos` were published on Unsplash under Creative Commons Zero (2014 to 2017) and come from the [cc0pictures](https://github.com/cslr/cc0pictures) archive. `demo/photos.json` lists each original file.

To load them into another account, put that account's IDs in `demo/wrangler.jsonc`, run `npx wrangler deploy -c demo/wrangler.jsonc`, and open the printed address with `?batch=0`, `1`, `2` and `3`. Then remove the Worker with `npx wrangler delete -c demo/wrangler.jsonc`.

## Free limits

PhotoMind uses only services that the free Workers plan includes. It does not use R2, which needs a payment method.

| Service | Free allowance | What it means here |
| --- | --- | --- |
| Workers KV | 1 GB, 1,000 writes per day | Two writes per photo, so up to 500 uploads per day |
| Vectorize | 5 million stored dimensions | About 6,500 photos |
| Workers AI | A free daily allowance | Shared by uploads and searches |

When a limit is reached, requests fail until it resets. Nothing is charged on the free plan.

## Deploy

**With GitHub Actions.** Add these repository secrets, then run **Actions → Deploy PhotoMind → Run workflow**.

- `CLOUDFLARE_API_TOKEN`: a token that can edit Workers Scripts, Workers KV and Vectorize, and read Workers AI
- `CLOUDFLARE_ACCOUNT_ID`
- `APP_PASSWORD`: optional here, if you set it in the Cloudflare dashboard instead

**From a terminal.**

```bash
npm ci
npx wrangler login
npx wrangler deploy
npx wrangler secret put APP_PASSWORD
```

To use another Cloudflare account, create a KV namespace for each of the two libraries with `npx wrangler kv namespace create`, put the new IDs in `wrangler.jsonc`, and create both indexes with `npx wrangler vectorize create <name> --dimensions=768 --metric=cosine`.

`GET /health` shows `"configured": true` once the password is set.

## Develop

```bash
npm ci
cp .dev.vars.example .dev.vars   # then set a password
npm run dev
npm run lint && npm test
```

Workers AI and Vectorize have no local version, so `npm run dev` needs a Cloudflare login for uploads and search. The tests use fakes and need no account.

## Good to know

- A new photo can take about a minute to show up in search, and after a page reload in the grid.
- Search always returns the closest photos, even when nothing really matches.
- HEIC photos work only in browsers that can open them, such as Safari.

## License

[MIT](LICENSE)
