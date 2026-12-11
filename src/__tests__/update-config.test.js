// Plain JS: update-config.js is a CommonJS build script outside the TypeScript
// project. Renders the real wrangler.toml.tpl from disk, so a template edit that
// breaks the rate limiting configuration fails here.
const fs = require("fs");
const path = require("path");
const { renderWranglerToml } = require("../../update-config");

const template = fs.readFileSync(
  path.join(__dirname, "../../wrangler.toml.tpl"),
  "utf8",
);

const baseEnv = {
  WORKER_NAME: "image-proxy",
  BUCKET: "image-cache",
  CACHE_KEY_PREFIX: "img",
  API_TOKEN: "token",
  ACCOUNT_ID: "account",
  ACCOUNT_HASH: "hash",
  LIVE_SOURCE_URL: "https://source.example",
  LIVE_PUBLIC_DOMAIN: "https://image.example",
  RATELIMIT_ENABLED: "false",
  UPLOAD_FROM_SOURCE: "false",
};

describe("renderWranglerToml", () => {
  beforeAll(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("omits the rate limiting binding when the feature is disabled", () => {
    const toml = renderWranglerToml(template, {
      ...baseEnv,
      RATE_LIMIT_NAMESPACE_ID: "1001",
    });

    expect(toml).not.toContain("[[ratelimits]]");
    expect(toml).not.toContain("<RATE_LIMIT_NAMESPACE_ID>");
    expect(toml).toContain('name = "image-proxy"');
    expect(toml).toContain('bucket_name = "image-cache"');
    expect(toml).toContain('CACHE_KEY_PREFIX = "img"');
    expect(toml).toContain("RATELIMIT_ENABLED = false");
  });

  it.each([undefined, "not-a-namespace", "0"])(
    "rejects invalid rate-limit namespace %s",
    (namespaceId) => {
      expect(() =>
        renderWranglerToml(template, {
          ...baseEnv,
          RATELIMIT_ENABLED: "true",
          RATE_LIMIT_NAMESPACE_ID: namespaceId,
          KV_NAMESPACE_ID: "old-kv-namespace",
        }),
      ).toThrow("RATELIMIT_ENABLED=true requires RATE_LIMIT_NAMESPACE_ID");
    },
  );

  it("configures a native binding at 1000 requests per minute when enabled", () => {
    const toml = renderWranglerToml(template, {
      ...baseEnv,
      RATELIMIT_ENABLED: "true",
      RATE_LIMIT_NAMESPACE_ID: "1001",
    });

    expect(toml).toContain("RATELIMIT_ENABLED = true");
    expect(toml).toContain('name = "RATE_LIMITER"');
    expect(toml).toContain('namespace_id = "1001"');
    expect(toml).toContain("[ratelimits.simple]");
    expect(toml).toContain("limit = 1000");
    expect(toml).toContain("period = 60");
    expect(toml).not.toContain("kv_namespaces");
  });

  // API_TOKEN is a Worker secret. As a [vars] entry it would sit in plaintext in
  // wrangler.toml and the dashboard.
  it("never renders API_TOKEN into [vars], even when it is set", () => {
    const toml = renderWranglerToml(template, {
      ...baseEnv,
      API_TOKEN: "sentinel-images-credential",
    });

    expect(toml).not.toMatch(/^\s*API_TOKEN\s*=/m);
    expect(toml).not.toContain("<cloudflare-api-token>");
    expect(toml).not.toContain("sentinel-images-credential");
  });

  it.each([
    ["WORKER_NAME", undefined, "WORKER_NAME is required"],
    ["ACCOUNT_HASH", "   ", "ACCOUNT_HASH is required"],
    ["BUCKET", "<bucket_name>", "BUCKET is required"],
    [
      "LIVE_SOURCE_URL",
      "ftp://source.example",
      "LIVE_SOURCE_URL must be an absolute HTTP(S) URL",
    ],
    [
      "LIVE_SOURCE_URL",
      "https://cdn.example.com/path/",
      "LIVE_SOURCE_URL must replace the example URL",
    ],
    [
      "LIVE_SOURCE_URL",
      "https://cdn.example.com/path",
      "LIVE_SOURCE_URL must replace the example URL",
    ],
    [
      "LIVE_PUBLIC_DOMAIN",
      "images.example",
      "LIVE_PUBLIC_DOMAIN must be an absolute HTTP(S) URL",
    ],
    ["RATELIMIT_ENABLED", "tru", "RATELIMIT_ENABLED must be true or false"],
    ["UPLOAD_FROM_SOURCE", "yes", "UPLOAD_FROM_SOURCE must be true or false"],
  ])("rejects invalid %s before rendering", (key, value, message) => {
    expect(() =>
      renderWranglerToml(template, { ...baseEnv, [key]: value }),
    ).toThrow(message);
  });

  it.each([
    "Invalid Bucket",
    "ab",
    "-images",
    "images-",
    "images_backup",
    "a".repeat(64),
  ])("rejects invalid R2 bucket name %s", (bucket) =>
    expect(() =>
      renderWranglerToml(template, { ...baseEnv, BUCKET: bucket }),
    ).toThrow("BUCKET must be a valid R2 bucket name"),
  );

  it.each(["a-b", "a".repeat(63)])(
    "accepts R2 bucket name %s at the length boundary",
    (bucket) => {
      expect(
        renderWranglerToml(template, { ...baseEnv, BUCKET: bucket }),
      ).toContain(`bucket_name = "${bucket}"`);
    },
  );

  it.each([undefined, ""])(
    "keeps optional switches disabled when their value is %p",
    (value) => {
      const toml = renderWranglerToml(template, {
        ...baseEnv,
        RATE_LIMIT_NAMESPACE_ID: undefined,
        RATELIMIT_ENABLED: value,
        UPLOAD_FROM_SOURCE: value,
      });

      expect(toml).toContain("RATELIMIT_ENABLED = false");
      expect(toml).toContain("UPLOAD_FROM_SOURCE = false");
      expect(toml).not.toContain("[[ratelimits]]");
    },
  );

  it.each(["/a//b", "/a%2Fb", "/a%5Cb", "/bad%zz"])(
    "rejects invalid public mount %s",
    (mount) => {
      expect(() =>
        renderWranglerToml(template, {
          ...baseEnv,
          LIVE_PUBLIC_DOMAIN: `https://images.example${mount}`,
        }),
      ).toThrow("LIVE_PUBLIC_DOMAIN has an invalid public path prefix");
    },
  );

  it("writes literal values containing TOML quotes, backslashes and replacement characters", () => {
    const toml = renderWranglerToml(template, {
      ...baseEnv,
      CACHE_KEY_PREFIX: 'cache"$&\\nested',
    });

    expect(toml).toContain('CACHE_KEY_PREFIX = "cache\\"$&\\\\nested"');
  });
});
