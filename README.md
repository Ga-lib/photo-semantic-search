# PhotoMind — semantic photo search

Search a private photo library with descriptions such as “a sunset on the beach”. No local model, PC, terminal, or Cloudflare dashboard resource creation is required after adding the deployment secrets.

## Architecture
- Static browser interface served by the Cloudflare Worker.
- Cloudflare Workers AI model `@cf/google/embeddinggemma-2` creates image and text embeddings in the same 768-dimensional vector space.
- Cloudflare Vectorize performs nearest-neighbour search.
- Cloudflare R2 stores original photos.
- A private app password protects uploads, search, and image retrieval. The browser keeps it in memory only.

## One-time setup
1. Create a Cloudflare account.
2. Create a Cloudflare API token with permission to deploy Workers, use Workers AI, manage R2 buckets, and manage Vectorize indexes for the selected account.
3. In this GitHub repository, open **Settings → Secrets and variables → Actions** and add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `APP_PASSWORD` (use a long, unique password)
4. Open **Actions → Deploy PhotoMind → Run workflow**.

The workflow creates the R2 bucket and 768-dimensional cosine Vectorize index if they do not already exist, deploys the Worker, and sets the app password as a Worker secret. It is safe to rerun after the resources have been created.

## Using the app
Open the Worker URL shown in the GitHub Actions deployment log. Enter your app password in the Private access field. Upload JPG, PNG, or WebP images (up to 5 MB each), then search with natural language such as “a sunset on the beach”.

## Free-tier and privacy limits
- Workers AI includes a daily free Neurons allowance. Check current account quotas and stop when the free quota is exhausted; do not enable paid billing.
- R2 and Vectorize have separate account limits and may require a payment method depending on Cloudflare's current account rules. Verify the dashboard's current free allowance before uploading a large library.
- The app currently has no delete/export UI. Do not upload sensitive images until you have reviewed your account's data and retention settings.
- Keep `APP_PASSWORD` private. Do not put it in the repository or share it. The UI does not save it.

## Quality checks
GitHub Actions checks JavaScript syntax, Wrangler configuration, and basic Worker routes on every push and pull request.

## Status
Implementation and automated smoke tests are in GitHub. It becomes usable after you add the three Cloudflare secrets and run the manual deployment workflow. No live URL is claimed until deployment succeeds.
