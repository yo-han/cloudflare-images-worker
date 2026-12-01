const fs = require('fs');
const path = require('path');

const RATE_LIMIT_BINDING = /^# BEGIN RATE LIMIT BINDING\r?\n[\s\S]*?^# END RATE LIMIT BINDING\r?\n(?:\r?\n)?/m;

/**
 * Renders wrangler.toml from the template and a set of configuration values.
 *
 * The native rate limiting binding is included only when rate limiting is enabled.
 * It requires a positive integer namespace ID.
 *
 * API_TOKEN is never rendered: it is a Worker secret (`wrangler secret put
 * API_TOKEN`). As a var it would sit in plaintext in wrangler.toml and the
 * dashboard.
 * @param {string} template - Contents of wrangler.toml.tpl.
 * @param {Record<string, string | undefined>} env - Configuration values (e.g. from .env).
 * @returns {string} The rendered wrangler.toml.
 */
function renderWranglerToml(template, env) {
  const rateLimitEnabled = env.RATELIMIT_ENABLED === 'true';
  const namespaceId = env.RATE_LIMIT_NAMESPACE_ID;
  if (rateLimitEnabled && !/^[1-9]\d*$/.test(namespaceId ?? '')) {
    throw new Error('RATELIMIT_ENABLED=true requires RATE_LIMIT_NAMESPACE_ID (a positive integer)');
  }

  if (!RATE_LIMIT_BINDING.test(template)) {
    throw new Error('wrangler.toml.tpl has no rate limiting binding block');
  }
  let toml = rateLimitEnabled ? template : template.replace(RATE_LIMIT_BINDING, '');

  const replacements = {
    '<account_id>': env.ACCOUNT_ID,
    '<account_hash>': env.ACCOUNT_HASH,
    'https://cdn.example.com/path/': env.LIVE_SOURCE_URL,
    'https://cf.example.com': env.LIVE_PUBLIC_DOMAIN,
    '<worker_name>': env.WORKER_NAME,
    '<bucket_name>': env.BUCKET,
    '<cachekey_prefix>': env.CACHE_KEY_PREFIX,
    '<rate_limit_namespace_id>': namespaceId,
    '<rate_limit>': rateLimitEnabled ? 'true' : 'false',
    '<upload_from_source>': env.UPLOAD_FROM_SOURCE === 'true' ? 'true' : 'false'
  };

  for (const [placeholder, value] of Object.entries(replacements)) {
    if (!toml.includes(placeholder)) {
      continue;
    }
    if (!value) {
      console.warn(`Warning: ${placeholder} is not set in .env file`);
      continue;
    }
    toml = toml.replace(placeholder, value);
  }

  return toml;
}

if (require.main === module) {
  require('dotenv').config();
  const tomlPath = path.join(__dirname, 'wrangler.toml');
  const template = fs.readFileSync(`${tomlPath}.tpl`, 'utf8');
  fs.writeFileSync(tomlPath, renderWranglerToml(template, process.env));
  console.log('wrangler.toml has been updated with values from .env');
}

module.exports = { renderWranglerToml };
