# Cloudflare Image Proxy Worker

To prevent exorbitant Cloudflare bills, I developed this worker after several unsuccessful attempts with other repositories. The major advantage of this solution is that you can use Cloudflare image resizing without incurring excessive costs.

### How it works

- For each request, the worker checks if the image is available in your Cloudflare R2 bucket in the requested variation.
- On a cache miss, the Worker fetches the configured variant from Cloudflare Images and caches that response in R2.
- If variant delivery returns 404 and the Images API confirms that the image is missing, the Worker can upload it from its configured live source URL. An existing image with an unavailable variant is not uploaded again.

This approach significantly reduces the number of image transformations performed by Cloudflare, thereby minimizing costs while still leveraging Cloudflare's powerful image resizing capabilities.

### Disclaimer

While this worker is designed to help manage costs, bugs can happen and unforeseen issues may arise. Always monitor your usage and costs when implementing any new solution.

## Table of Contents

- [Features](#features)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage](#usage)
- [Development](#development)
- [Deployment](#deployment)
- [Contributing](#contributing)
- [License](#license)

## Features

- Proxy images from a source URL to Cloudflare's CDN
- Cache images using Cloudflare R2 for improved performance
- Optional rate limiting to prevent abuse
- TypeScript support for improved developer experience
- Easy configuration and deployment process

## Prerequisites

Before you begin, ensure you have met the following requirements:

- Node.js (v22.12.0 or later)
- npm (v10 or later)
- A Cloudflare account with Workers and R2 enabled
- Cloudflare API token with appropriate permissions
- Cloudflare R2 bucket set up for image caching

## Installation

1. Clone the repository:

   ```
   git clone https://github.com/yourusername/cloudflare-image-proxy-worker.git
   cd cloudflare-image-proxy-worker
   ```

2. Install dependencies:
   ```
   npm install
   ```

## Configuration

1. Run the initialization script:

   ```
   npm run init
   ```

2. Follow the prompts to enter your Cloudflare configuration details. This will create a `.env` file and update your `wrangler.toml` file.

3. (Optional) Manually edit the `.env` file to adjust any settings.

4. In Cloudflare Images, create a variant named `2048x0` and choose **Strip all
   metadata** in the **Metadata** dropdown (`metadata: none` in the API).
   The Worker uses that name for URLs without dimensions. Use the same metadata
   setting for any other variants served by this Worker.
   [Cloudflare variant settings](https://developers.cloudflare.com/images/optimization/hosted-images/create-variants/#metadata-options)

Rate limiting is optional. To enable it, set `RATELIMIT_ENABLED=true` and
`RATE_LIMIT_NAMESPACE_ID` to a positive integer unique within your Cloudflare
account (for example `1001`). The Worker uses the native Cloudflare rate limiting
binding with an approximate limit of 1,000 requests per IP per 60 seconds per
Cloudflare location. When the feature is off, the generated config has no rate
limiting binding.

**Upgrading from KV rate limiting:** Replace `KV_NAMESPACE_ID` with
`RATE_LIMIT_NAMESPACE_ID` in your configuration before deploying with rate limiting
enabled. The new limiter does not use or migrate the old KV counters.

The configuration scripts require `WORKER_NAME`, `BUCKET`, `ACCOUNT_ID`,
`ACCOUNT_HASH`, `CACHE_KEY_PREFIX`, `LIVE_SOURCE_URL` and `LIVE_PUBLIC_DOMAIN`.
An R2 bucket name uses 3–63 lowercase letters, digits or hyphens and starts
and ends with a letter or digit.
Use an absolute HTTP or HTTPS URL for both URL settings. Set the optional
`UPLOAD_FROM_SOURCE` and `RATELIMIT_ENABLED` switches to `true` or `false`.
An unset or blank switch leaves the corresponding feature disabled.

`API_TOKEN` is a Worker secret and is never written to `wrangler.toml`. Set it with `npx wrangler secret put API_TOKEN`.

**Cache purge authorization:** To enable `DELETE`, set a separate, strong Worker secret with
`npx wrangler secret put CACHE_PURGE_TOKEN` and update purge callers to send
`Authorization: Bearer <CACHE_PURGE_TOKEN>`. Keep the token out of public clients, the
repository and `wrangler.toml`. Missing or invalid authorization returns 401. If the
Worker has no purge secret, it returns 503 for purge requests. Image GET requests stay public.

**Upgrading a deployment that has `API_TOKEN` as a plain variable:** `wrangler deploy` overrides dashboard variables with the ones in `wrangler.toml` (unless `keep_vars = true`), while secrets are kept. Delete the `API_TOKEN` variable in the dashboard, add the secret with `npx wrangler secret put API_TOKEN`, then deploy. Until the secret exists, uploads to Cloudflare Images fail.

## Usage

Once deployed, the Worker serves URLs with or without a size suffix:

```
https://your-worker-subdomain.workers.dev/north/ridge.png
https://your-worker-subdomain.workers.dev/north/ridge-400x300.png
```

The first request uses `2048x0`. For a `-WxH` suffix, the Worker uses the
Cloudflare Images variant named `WxH`, such as `400x300` in the second request.
When source uploads are enabled and the image is missing, both examples use
`north/ridge.png` under the configured source URL.

If `LIVE_PUBLIC_DOMAIN` includes a directory such as
`https://cdn.example.com/images/`, that directory is a public mount point.
On that origin, the Worker removes the prefix from GET and DELETE paths
before looking up the image. Upload redirects include the prefix once.
Route the full pathname to the Worker. If a proxy previously stripped the
mount point, update that route so image paths starting with the same directory
keep their identity. Use ordinary path segments separated by single slashes.

### Image IDs and migration

Simple IDs containing only letters, digits, hyphens and underscores keep their
Cloudflare Images ID. The names `batch_token`, `keys`, `stats` and `variants`
use the hashed ID because Cloudflare reserves their API routes.
For these names and other image paths, the ID is `~p_` plus the first
20 bytes of the SHA-256 digest encoded as unpadded base64url. The digest input
is the path stem without a leading slash, extension or variant suffix. Each
segment is percent-encoded separately. GET and purge use the same ID. As before,
the extension identifies the source format and is not part of the Images ID.

The final `-WxH` suffix is reserved for variants, including when its characters
are percent-encoded. For a literal filename such as `ridge-200x150.png`, append
an explicit variant, for example `ridge-200x150-2048x0.png`.

Re-import existing images with a reserved ID or with an ID produced by flattening
a nested path or replacing punctuation under the new ID. If source uploads are
enabled and the file is available at its original path, the Worker can populate
the new ID on demand. The Worker does not fall back to the ambiguous legacy ID.
If a previously flattened ID also belongs to a simple path, verify the existing
Cloudflare Images object for that simple path and replace it if needed. Purge
its cached variants even if the upstream object is correct, since an older Worker
could have cached the other path's bytes under that same ID.

To compute a custom ID for a decoded path stem such as `north/ridge`:

```sh
node -e 'const { createHash } = require("node:crypto"); const stem = process.argv[1].split("/").map(encodeURIComponent).join("/"); console.log("~p_" + createHash("sha256").update(stem).digest().subarray(0, 20).toString("base64url"));' 'north/ridge'
```

**Response:**

The image response will be a binary if it is found on R2 or Cloudflare Images. If it's needed to be uploaded from the source url you will be redirect to the new path of the image on your configured live domain:

```
# Without variant
https://cdn.example.com/id.extension

# With a size suffix
https://cdn.example.com/id-400x300.extension
```

**Other requests:**

- `DELETE /<id>.<ext>` switches that image to a new cache generation and removes variants found in inactive generations. New requests use only the active generation, even if an earlier GET finishes writing after the purge. If cleanup fails, another DELETE can remove the remaining objects. Use purge after the image in Cloudflare Images has been replaced or its variants changed. While Cloudflare Images still holds the image, a GET does not read `LIVE_SOURCE_URL`, so a changed source file is not picked up by a purge alone.
- `GET /robots.txt` returns an empty 200.

Other methods on `/robots.txt` return 405 with `Allow: GET`.

**Upgrading the image cache:** The Worker reads and purges the `v2` namespace only. Older
cache objects may contain original uploads with metadata even under numeric variant keys.
The first request for each variant after upgrading fetches it from Cloudflare Images and
warms the new cache. Legacy objects remain in R2 until you remove them separately.

The Worker looks up a generation marker in R2 for each image request. Keep
`<CACHE_KEY_PREFIX>/cache-generations/v2/` out of lifecycle expiration so a
purged generation cannot become active again. Late writes to older generations
remain under `<CACHE_KEY_PREFIX>/v2/` and are eligible for lifecycle cleanup.
Workers running a version from before generation-aware purges can still read
those late writes during a gradual deployment or rollback.

### R2 cache retention

The Worker treats cached objects as expired 365 days after R2 recorded their
upload. It fetches and caches a fresh variant when an expired object is requested.
For storage cleanup even when images are no longer requested, configure an
[R2 lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
that expires objects after 365 days. Scope the rule to
`<CACHE_KEY_PREFIX>/v2/` so it does not affect unrelated data in the bucket.

With `BUCKET` and `CACHE_KEY_PREFIX` set in your shell:

```sh
npx wrangler r2 bucket lifecycle add "$BUCKET" image-cache-v2 "${CACHE_KEY_PREFIX}/v2/" --expire-days 365
```

## Development

Jest 30.5.2 and its coverage dependencies still request vulnerable glob/minimatch
major versions. The npm overrides in `package.json` select glob 14.0.7+ for glob
9–14.0.6 and minimatch 11.0.10+ for minimatch 7–11.0.9, addressing
[GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4),
[GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c), and
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).
Older, unaffected major versions and future patched releases are outside these
overrides. Remove the overrides when upstream dependency ranges accept patched
versions; verify `npm audit`, `npm test -- --runInBand`, and
`npm run test:coverage -- --runInBand` when updating them. These packages are
development tools and are not bundled into the Worker.

Run the TypeScript, Jest and cache-warmer checks before committing:

```sh
npm run typecheck
npm test
python3 -B -m unittest discover -s tests
```

The compiler setup follows the [ts-jest TypeScript 7 guide](https://kulshekhar.github.io/ts-jest/docs/next/guides/typescript-7): `@typescript/native` aliases TypeScript 7 and provides `tsc`, while `typescript` aliases `@typescript/typescript6` to supply the JavaScript compiler API required by ts-jest. `npx tsc6` runs that compatibility compiler explicitly. Jest transforms use isolated modules; `npm run typecheck` is the authoritative project type check.

After configuring `.env`, start the local development server:

```sh
npm run dev
```

The command regenerates `wrangler.toml` and starts Wrangler locally. Put any
secrets you need for local uploads or cache purge in `.dev.vars`.

## Deployment

To deploy the worker to Cloudflare:

```
npm run deploy
```

This script will update the configuration, build the worker, and deploy it to your Cloudflare account.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This project is licensed under the [MIT License](LICENSE).
