name = <WORKER_NAME>
main = "./src/index.ts"
compatibility_date = "2022-06-30"

# BEGIN RATE LIMIT BINDING
[[ratelimits]]
name = "RATE_LIMITER"
namespace_id = <RATE_LIMIT_NAMESPACE_ID>

[ratelimits.simple]
limit = 1000
period = 60
# END RATE LIMIT BINDING

# API_TOKEN is a Worker secret, not a var: npx wrangler secret put API_TOKEN
[vars]
ACCOUNT_ID = <ACCOUNT_ID>
ACCOUNT_HASH = <ACCOUNT_HASH>
LIVE_SOURCE_URL = <LIVE_SOURCE_URL>
LIVE_PUBLIC_DOMAIN = <LIVE_PUBLIC_DOMAIN>
CACHE_KEY_PREFIX = <CACHE_KEY_PREFIX>
RATELIMIT_ENABLED = <RATELIMIT_ENABLED>
UPLOAD_FROM_SOURCE = <UPLOAD_FROM_SOURCE>

[[ r2_buckets ]]
binding = "R2_IMAGES_BUCKET"
bucket_name = <BUCKET>
