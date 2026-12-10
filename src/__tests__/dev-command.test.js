const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

it("renders local config before invoking Wrangler dev with the supplied arguments", () => {
  const project = path.resolve(__dirname, "../..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "worker-dev-"));
  try {
    for (const file of [
      "package.json",
      "update-config.js",
      "wrangler.toml.tpl",
    ]) {
      fs.copyFileSync(path.join(project, file), path.join(temp, file));
    }
    fs.symlinkSync(
      path.join(project, "node_modules"),
      path.join(temp, "node_modules"),
      "junction",
    );

    const result = spawnSync("npm", ["run", "dev", "--", "--help"], {
      cwd: temp,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 10_000,
      env: {
        ...process.env,
        WORKER_NAME: "local-dev-regression",
        BUCKET: "local-images",
        ACCOUNT_ID: "00000000000000000000000000000000",
        ACCOUNT_HASH: "local",
        LIVE_SOURCE_URL: "https://origin.example/images/",
        LIVE_PUBLIC_DOMAIN: "https://images.example",
        CACHE_KEY_PREFIX: "local-dev",
        RATELIMIT_ENABLED: "false",
        UPLOAD_FROM_SOURCE: "false",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_LOG_PATH: path.join(temp, "wrangler.log"),
      },
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /wrangler\.toml has been updated[\s\S]*wrangler dev \[script\]/,
    );
    expect(fs.readFileSync(path.join(temp, "wrangler.toml"), "utf8")).toContain(
      'name = "local-dev-regression"',
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}, 15_000);
