# ThreeRT VFX website

The site serves an interactive WebGPU gallery at [vfx.threert.dev](https://vfx.threert.dev). Its Worker reads a fixed list of demo objects from the private `threert` R2 bucket. The site makes those objects public through its own domain. Other bucket contents stay outside the site's routes.

Run commands from the repository root with Node.js 24.12 or later.

## First release

1. Check out the branch containing the site and run `npm ci`. Sign in to GitHub CLI with `gh auth login` as an administrator of `threert/addons`.
2. Extract both media archives into the same directory. Pass the resulting `media` folder to the commands below. It should contain `covers`, `fx`, `frontier`, `live`, `motion` and `world`. The default path is `sites/vfx/.cache/media`.
3. Check the Cloudflare account ID in [wrangler.json](wrangler.json). The account must hold the active `threert.dev` zone and the existing `threert` bucket. Leave the bucket private. Check that `vfx.threert.dev` is available or already points to `threert-vfx`.
4. Create scoped API tokens and put them in the ignored `.env.local` at the repository root. Keep the token values out of commits, terminal history, chat and CI logs.

| Variable | Permissions |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Workers R2 Storage Edit in the target account |
| `CLOUDFLARE_DEPLOY_TOKEN` | Workers R2 Storage Read and Workers Scripts Edit in the account, Zone Read and Workers Routes Edit on `threert.dev` |

```dotenv
CLOUDFLARE_API_TOKEN=<upload-token>
CLOUDFLARE_DEPLOY_TOKEN=<deployment-token>
```

Use two tokens to keep upload permission off CI. If the deploy token is omitted, setup uses the first token for both roles and stores that token in GitHub. In that case it needs all permissions above.

```sh
npm run verify-local:vfx -- /path/to/media
npm run setup:vfx -- /path/to/media
```

Setup checks the account, custom domain ownership and local checksums. It uploads missing objects under `vfx/<sha256>/<relative-path>`, verifies every remote file by reading it back, and sets or replaces the repository secret `VFX_CLOUDFLARE_API_TOKEN` through GitHub CLI on standard input. Rerunning it skips existing valid objects. It stops on a mismatch and never deletes objects. A successful setup leaves production unchanged until deployment.

If different people administer storage and GitHub, the storage owner can run `npm run upload:vfx -- /path/to/media` with only the storage token. The repository administrator can then add the deploy token as `VFX_CLOUDFLARE_API_TOKEN` under **Settings → Secrets and variables → Actions**. To verify with the deploy token outside CI, set it as `CLOUDFLARE_API_TOKEN` and run `npm run verify:vfx`.

## Release and rollback

The [VFX website workflow](../../.github/workflows/vfx.yml) builds and tests pull requests without credentials. Every push to `main` checks the domain and reads the media manifest back from R2 before deploying the static site and Worker. The first deploy binds the custom domain and provisions TLS. The final step tests the live homepage, effect detail, cover and scripts. Missing media or credentials fail before publishing.

After setup, merge the PR or run **Actions → VFX website → Run workflow** from `main`. For a new domain, certificate issuance can outlast the smoke test. Rerun `node sites/vfx/smoke.mjs` once DNS and TLS are ready. Revert a release on `main` to restore its code and manifest. Keep older content-addressed objects available for rollbacks.

## Local development

```sh
npm ci
npm run test:vfx
npm run dev:vfx
```

Open [the local library](http://127.0.0.1:4173) in a WebGPU browser. The preview reads `sites/vfx/.cache/media` first and fetches missing media from production. Before the first deployment, place the extracted media at that path. The build and tests can run without downloads or credentials.

Edit the catalog and parameter definitions in `model.mjs` and `ports/*/params.mjs`. The renderer is bundled from the site and workspace packages. Each effect has a direct URL with an HTML description and parameter ranges. Demo media, browser captures, credentials and generated site bundles stay out of Git.
