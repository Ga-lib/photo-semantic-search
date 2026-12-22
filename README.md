# PhotoMind — semantic photo search

Search a private photo library with descriptions such as “a sunset on the beach”. No local model, PC, or terminal is needed after deployment.

## Architecture
- Static browser interface served by the Cloudflare Worker.
- Cloudflare Workers AI, model @cf/google/embeddinggemma-2, creates both image and text embeddings in the same vector space.
- Cloudflare Vectorize performs nearest-neighbour search.
- Cloudflare R2 stores original photos.
- Cloudflare Access protects the API and image routes using JWT validation.

## Cloudflare setup (free-tier prototype)
1. Create a Cloudflare account. Check current Workers AI, Vectorize and R2 quotas before importing a large library; free allowances are limited.
2. Create an R2 bucket named photomind-images.
3. Create a Vectorize index named photomind-vectors with 768 dimensions and cosine distance.
4. Create a Worker from this repository and bind Workers AI as AI, the R2 bucket as PHOTOS, and the Vectorize index as VECTORS. The included wrangler.jsonc documents these bindings.
5. Create a Cloudflare Access self-hosted application for the Worker hostname. Set Worker variables ACCESS_TEAM_DOMAIN (for example https://your-team.cloudflareaccess.com) and ACCESS_AUD (the Access application AUD tag). Restrict the Access policy to your own email.
6. Add GitHub repository secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. The token needs permission to deploy Workers and manage the required resources. Run the manual Deploy PhotoMind workflow after setup.

## Privacy and limits
- The browser app is protected by Cloudflare Access; do not remove the JWT checks from the Worker.
- Only JPG, PNG and WebP images up to 5 MB are accepted.
- The demo currently has no delete/export UI. Do not upload sensitive images until you have reviewed your Cloudflare account's data and retention settings.
- Cloudflare Workers AI includes 10,000 Neurons/day at no charge; the allowance resets daily at 00:00 UTC. Requests fail when the free allowance is exhausted. Do not upgrade to Workers Paid or add a payment method for this project.

## Quality checks
The PhotoMind checks workflow validates the Worker JavaScript and Wrangler configuration on every push and pull request.

## Status
Cloud-first implementation pushed. It is not live until the Cloudflare bucket, vector index, bindings, Access policy, and GitHub deployment secrets are configured.