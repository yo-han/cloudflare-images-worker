const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function runInit(cwd, answers) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['init-config.js'], { cwd, timeout: 3000 });
    let pending = '';
    let stderr = '';
    let answerIndex = 0;

    child.stdout.setEncoding('utf8').on('data', (text) => {
      pending += text;
      const promptEnd = pending.indexOf(': ');
      if (promptEnd === -1 || answerIndex === answers.length) {
        return;
      }

      // readline needs the next question to be active before it can read its answer.
      pending = pending.slice(promptEnd + 2);
      child.stdin.write(`${answers[answerIndex++]}\n`);
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

it('keeps existing config files when init receives an invalid rate-limit namespace', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-init-'));
  try {
    for (const file of ['init-config.js', 'update-config.js', 'wrangler.toml.tpl']) {
      fs.copyFileSync(path.join(__dirname, '../..', file), path.join(temp, file));
    }
    const previousEnv = 'WORKER_NAME=existing-worker\n';
    const previousToml = 'name = "existing-worker"\n';
    fs.writeFileSync(path.join(temp, '.env'), previousEnv);
    fs.writeFileSync(path.join(temp, 'wrangler.toml'), previousToml);

    const result = await runInit(temp, [
      'new-worker', 'images', 'account-id', 'account-hash',
      'https://origin.example', 'https://images.example', 'cache', 'false',
      'yes', 'invalid-namespace',
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('RATELIMIT_ENABLED=true requires RATE_LIMIT_NAMESPACE_ID');
    expect(fs.readFileSync(path.join(temp, '.env'), 'utf8')).toBe(previousEnv);
    expect(fs.readFileSync(path.join(temp, 'wrangler.toml'), 'utf8')).toBe(previousToml);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
