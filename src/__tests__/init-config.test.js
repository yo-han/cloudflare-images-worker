const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parse } = require("dotenv");

const project = path.resolve(__dirname, "../..");
let temp;

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "worker-init-"));
  for (const file of [
    "init-config.js",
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
});

afterEach(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

function runInit(cwd, answers) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["init-config.js"], {
      cwd,
      timeout: 3000,
    });
    let pending = "";
    let stderr = "";
    let answerIndex = 0;

    child.stdout.setEncoding("utf8").on("data", (text) => {
      pending += text;
      const promptEnd = pending.indexOf(": ");
      if (promptEnd === -1 || answerIndex === answers.length) {
        return;
      }

      // readline needs the next question to be active before it can read its answer.
      pending = pending.slice(promptEnd + 2);
      child.stdin.write(`${answers[answerIndex++]}\n`);
    });
    child.stderr.setEncoding("utf8").on("data", (text) => {
      stderr += text;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

it.each([
  [
    "rate-limit namespace",
    "https://images.example",
    "false",
    "yes",
    "invalid-namespace",
    "RATELIMIT_ENABLED=true requires RATE_LIMIT_NAMESPACE_ID",
  ],
  [
    "public URL",
    "not-a-url",
    "false",
    "no",
    null,
    "LIVE_PUBLIC_DOMAIN must be an absolute HTTP(S) URL",
  ],
  [
    "upload flag",
    "https://images.example",
    "yes",
    "no",
    null,
    "UPLOAD_FROM_SOURCE must be true or false",
  ],
  [
    "rate-limit answer",
    "https://images.example",
    "false",
    "probably",
    null,
    "RATELIMIT_ENABLED must be true or false",
  ],
  [
    "bucket name",
    "https://images.example",
    "false",
    "no",
    null,
    "BUCKET must be a valid R2 bucket name",
    "Invalid Bucket",
  ],
])(
  "keeps existing config files when init receives an invalid %s",
  async (
    _label,
    publicUrl,
    upload,
    rateLimit,
    namespace,
    error,
    bucket = "images",
  ) => {
    const previousEnv = "WORKER_NAME=existing-worker\n";
    const previousToml = 'name = "existing-worker"\n';
    fs.writeFileSync(path.join(temp, ".env"), previousEnv);
    fs.writeFileSync(path.join(temp, "wrangler.toml"), previousToml);

    const result = await runInit(temp, [
      "new-worker",
      bucket,
      "account-id",
      "account-hash",
      "https://origin.example",
      publicUrl,
      "cache",
      upload,
      rateLimit,
      ...(namespace ? [namespace] : []),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(error);
    expect(fs.readFileSync(path.join(temp, ".env"), "utf8")).toBe(previousEnv);
    expect(fs.readFileSync(path.join(temp, "wrangler.toml"), "utf8")).toBe(
      previousToml,
    );
  },
);

it("writes identical Wrangler config through init and update-config", async () => {
  const result = await runInit(temp, [
    "new-worker",
    "images",
    "account-id",
    "account-hash",
    "https://origin.example",
    "https://images.example",
    "cache#images",
    "false",
    "yes",
    "1001",
  ]);

  expect(result.code).toBe(0);
  const env = parse(fs.readFileSync(path.join(temp, ".env")));
  const tomlPath = path.join(temp, "wrangler.toml");
  const initialConfig = fs.readFileSync(tomlPath, "utf8");
  expect(env.CACHE_KEY_PREFIX).toBe("cache#images");
  expect(initialConfig).toContain('CACHE_KEY_PREFIX = "cache#images"');
  expect(initialConfig).toContain('namespace_id = "1001"');

  const updateEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    delete updateEnv[name];
  }
  const update = spawnSync(process.execPath, ["update-config.js"], {
    cwd: temp,
    env: updateEnv,
    encoding: "utf8",
    timeout: 3000,
  });
  expect(update.status).toBe(0);
  expect(fs.readFileSync(tomlPath, "utf8")).toBe(initialConfig);

  const invalidUpdate = spawnSync(process.execPath, ["update-config.js"], {
    cwd: temp,
    env: { ...updateEnv, UPLOAD_FROM_SOURCE: "typo" },
    encoding: "utf8",
    timeout: 3000,
  });
  expect(invalidUpdate.status).toBe(1);
  expect(invalidUpdate.stderr).toContain(
    "UPLOAD_FROM_SOURCE must be true or false",
  );
  expect(fs.readFileSync(tomlPath, "utf8")).toBe(initialConfig);
});

it("disables both optional features when their prompts are left blank", async () => {
  const result = await runInit(temp, [
    "new-worker",
    "images",
    "account-id",
    "account-hash",
    "https://origin.example",
    "https://images.example",
    "cache",
    "",
    "",
  ]);

  expect(result.code).toBe(0);
  const config = fs.readFileSync(path.join(temp, "wrangler.toml"), "utf8");
  expect(config).toContain("UPLOAD_FROM_SOURCE = false");
  expect(config).toContain("RATELIMIT_ENABLED = false");
  expect(config).not.toContain("[[ratelimits]]");
});

it("fails without writing config when interactive input closes early", () => {
  const result = spawnSync(process.execPath, ["init-config.js"], {
    cwd: temp,
    input: "",
    encoding: "utf8",
    timeout: 3000,
  });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Configuration setup ended before all settings were entered",
  );
  expect(fs.existsSync(path.join(temp, ".env"))).toBe(false);
  expect(fs.existsSync(path.join(temp, "wrangler.toml"))).toBe(false);
});
