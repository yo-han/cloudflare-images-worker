const fs = require("node:fs");
const path = require("node:path");

const WRANGLER_PATH = path.join(__dirname, "wrangler.toml");
const RATE_LIMIT_BINDING =
  /^# BEGIN RATE LIMIT BINDING\r?\n[\s\S]*?^# END RATE LIMIT BINDING\r?\n(?:\r?\n)?/m;

const REQUIRED_FIELDS = [
  ["WORKER_NAME", "The name of your Cloudflare Worker"],
  ["BUCKET", "The name of your Cloudflare R2 bucket"],
  ["ACCOUNT_ID", "Your Cloudflare account ID"],
  ["ACCOUNT_HASH", "Your Cloudflare account hash"],
  ["LIVE_SOURCE_URL", "The live source URL"],
  ["LIVE_PUBLIC_DOMAIN", "The live public domain"],
  ["CACHE_KEY_PREFIX", "Cache key prefix"],
];

const EXAMPLE_URLS = {
  LIVE_SOURCE_URL: "https://cdn.example.com/path",
  LIVE_PUBLIC_DOMAIN: "https://cf.example.com",
};

function readBoolean(env, name) {
  const value = env[name]?.trim();
  if (!value || value === "false") {
    return false;
  }
  if (value === "true") {
    return true;
  }
  throw new Error(name + " must be true or false");
}

function validPublicMount(pathname) {
  const path = pathname.replace(/\/+$/, "");
  try {
    // Validate percent escapes without interpreting escaped slashes as separators.
    decodeURI(path);
    return !/\/\/|%2f|%5c/i.test(path);
  } catch {
    return false;
  }
}

function validateConfig(env) {
  const config = {};
  for (const [name] of REQUIRED_FIELDS) {
    const value = env[name]?.trim();
    if (!value || /^<[^<>]+>$/.test(value)) {
      throw new Error(name + " is required");
    }
    config[name] = value;
  }

  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.BUCKET)) {
    throw new Error(
      "BUCKET must be a valid R2 bucket name: 3–63 lowercase letters, digits or hyphens, starting and ending with a letter or digit",
    );
  }

  for (const [name, example] of Object.entries(EXAMPLE_URLS)) {
    const value = config[name];
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
      throw new Error(name + " must be an absolute HTTP(S) URL");
    }
    const url = new URL(value);
    if (url.href.replace(/\/+$/, "") === example) {
      throw new Error(name + " must replace the example URL");
    }
    if (name === "LIVE_PUBLIC_DOMAIN" && !validPublicMount(url.pathname)) {
      throw new Error("LIVE_PUBLIC_DOMAIN has an invalid public path prefix");
    }
  }

  config.RATELIMIT_ENABLED = readBoolean(env, "RATELIMIT_ENABLED");
  config.UPLOAD_FROM_SOURCE = readBoolean(env, "UPLOAD_FROM_SOURCE");
  if (config.RATELIMIT_ENABLED) {
    const namespaceId = env.RATE_LIMIT_NAMESPACE_ID?.trim();
    if (!/^[1-9]\d*$/.test(namespaceId ?? "")) {
      throw new Error(
        "RATELIMIT_ENABLED=true requires RATE_LIMIT_NAMESPACE_ID (a positive integer)",
      );
    }
    config.RATE_LIMIT_NAMESPACE_ID = namespaceId;
  }
  return config;
}

// Template placeholders stand for whole TOML values. API_TOKEN and
// CACHE_PURGE_TOKEN stay out of this config and are managed as Worker secrets.
function renderWranglerToml(template, env) {
  const config = validateConfig(env);
  if (!RATE_LIMIT_BINDING.test(template)) {
    throw new Error("wrangler.toml.tpl has no rate limiting binding block");
  }
  const toml = config.RATELIMIT_ENABLED
    ? template
    : template.replace(RATE_LIMIT_BINDING, "");

  return toml.replace(/<([A-Z][A-Z_]+)>/g, (placeholder, name) => {
    if (!Object.hasOwn(config, name)) {
      throw new Error("Unknown Wrangler template placeholder " + placeholder);
    }
    // JSON string escapes are TOML basic string escapes, with DEL escaped separately.
    return JSON.stringify(config[name]).replace(/\u007f/g, "\\u007f");
  });
}

function renderConfig(env) {
  const template = fs.readFileSync(WRANGLER_PATH + ".tpl", "utf8");
  return renderWranglerToml(template, env);
}

if (require.main === module) {
  try {
    require("dotenv").config();
    fs.writeFileSync(WRANGLER_PATH, renderConfig(process.env));
    console.log("wrangler.toml has been updated with values from .env");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  REQUIRED_FIELDS,
  WRANGLER_PATH,
  renderConfig,
  renderWranglerToml,
};
