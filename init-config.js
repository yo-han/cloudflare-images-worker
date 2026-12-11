const fs = require("node:fs");
const readline = require("node:readline");
const { parse } = require("dotenv");
const {
  REQUIRED_FIELDS,
  WRANGLER_PATH,
  renderConfig,
} = require("./update-config");

function formatEnvLine(name, value) {
  for (const quote of ["", "'", '"', "`"]) {
    const line = name + "=" + quote + value + quote;
    if (parse(line)[name] === value) {
      return line;
    }
  }
  throw new Error(name + " cannot be saved in .env");
}

async function init() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answers = rl[Symbol.asyncIterator]();
  async function ask(prompt) {
    rl.setPrompt(prompt);
    rl.prompt();
    const answer = await answers.next();
    if (answer.done) {
      throw new Error(
        "Configuration setup ended before all settings were entered",
      );
    }
    return answer.value.trim();
  }

  try {
    console.log("Welcome to the Cloudflare Worker configuration setup!");
    const values = {};
    for (const [name, description] of REQUIRED_FIELDS) {
      values[name] = await ask("Enter " + description + " (" + name + "): ");
    }
    values.UPLOAD_FROM_SOURCE = await ask(
      "Upload from source (true/false, default false): ",
    );

    const rateLimit = (
      await ask("Do you want to enable rate limiting? (yes/no, default no): ")
    ).toLowerCase();
    values.RATELIMIT_ENABLED = rateLimit;
    if (rateLimit === "yes" || rateLimit === "no") {
      values.RATELIMIT_ENABLED = String(rateLimit === "yes");
    }
    if (values.RATELIMIT_ENABLED === "true") {
      values.RATE_LIMIT_NAMESPACE_ID = await ask(
        "Enter the rate limit namespace ID: ",
      );
    }

    const toml = renderConfig(values);
    const env = Object.entries(values)
      .map(([name, value]) => formatEnvLine(name, value))
      .join("\n");

    fs.writeFileSync(".env", env + "\n");
    fs.writeFileSync(WRANGLER_PATH, toml);
    console.log(".env file has been created successfully.");
    console.log("wrangler.toml has been updated successfully.");
    console.log(
      "Configuration complete. You can now build and deploy your worker.",
    );
    console.log(
      "Set the Cloudflare API token as a Worker secret: npx wrangler secret put API_TOKEN (see the README when upgrading from a plain variable)",
    );
  } finally {
    rl.close();
  }
}

init().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
