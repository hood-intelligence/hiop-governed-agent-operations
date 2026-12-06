import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("Helmet emits security headers on the health endpoint", async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "security-header-test",
      PORT: String(port),
      GOOGLE_CLOUD_PROJECT: "hiop-security-header-test",
      HIOP_APPROVAL_SECRET: "ci-only-test-secret-not-used-for-live-credentials-0001"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let response;
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  try {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (child.exitCode !== null) {
        throw new Error(`Server exited before responding: ${stderr}`);
      }
      try {
        response = await fetch(`http://127.0.0.1:${port}/healthz`);
        break;
      } catch {
        await delay(100);
      }
    }

    assert.ok(response, `Server did not become ready. stderr: ${stderr}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.ok(response.headers.get("strict-transport-security"));
    assert.ok(response.headers.get("content-security-policy"));
  } finally {
    child.kill("SIGTERM");
  }
});
