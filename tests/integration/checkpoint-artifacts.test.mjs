import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sdk from "../../sdk/node/index.js";
import { startMockProvider } from "../../sdk/node/test/mock_provider.js";

const payload = Array.from({ length: 6 }, (_, i) => String(i).repeat(16000)).join("");
const digest = createHash("sha256").update(payload).digest("hex");
const stream = {
  name: "Stream",
  handler(_, { sink }) {
    assert.equal(sink.write(Buffer.from(payload)), "ok");
    return { status: "ok", media: "text_utf8" };
  },
};

function store(stateDir, id) {
  return path.join(stateDir, "agentcore", "sessions", id, "tool-results", "sha256");
}

function options(workspace, baseUrl) {
  return { workspace, baseUrl, apiKey: "test-key", permissionMode: "full_access" };
}

async function withSessionHost(root, stateDir, script, run) {
  const provider = await startMockProvider(script);
  try {
    const runtime = new sdk.Runtime({ settings: { stateDir }, hostStreamTools: [stream] });
    try {
      await run(runtime, options(root, provider.baseUrl));
    } finally {
      runtime.close();
    }
  } finally {
    await provider.close();
  }
}

if (process.argv[2] === "export") {
  const root = process.argv[3];
  const script = [["tool", "Stream", {}], ["echo"]];
  await withSessionHost(root, path.join(root, "source"), script, async (runtime, host) => {
    const session = runtime.session("mock-model", host);
    const receipt = JSON.parse((await session.run("stream")).text.slice("saw: ".length));
    assert.equal(receipt.projection, "artifact");
    assert.equal(receipt.sha256, digest);
    const { session_id } = session.describe();
    const { data } = session.exportCheckpoint();
    session.close();
    fs.writeFileSync(path.join(root, "checkpoint.bin"), data);
    fs.writeFileSync(path.join(root, "metadata.json"), JSON.stringify({ session_id, artifact_id: receipt.artifact_id }));
  });
} else {
  test("ReadArtifact recovers a large tool result after a checkpoint moves to a new stateDir", async t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "checkpoint-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), "export", root], { timeout: 30000 });
    const { session_id, artifact_id } = JSON.parse(fs.readFileSync(path.join(root, "metadata.json"), "utf8"));
    const stateDir = path.join(root, "destination");
    const destination = store(stateDir, session_id);
    const file = digest + ".blob";
    fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(store(path.join(root, "source"), session_id), file), path.join(destination, file));
    fs.rmSync(path.join(root, "source"), { recursive: true });

    const script = [];
    for (let offset = 0; offset < payload.length; offset += 16000) {
      script.push(["tool", "ReadArtifact", { artifact_id, offset, limit: 16000 }], ["echo"]);
    }
    await withSessionHost(root, stateDir, script, async (runtime, host) => {
      const checkpoint = fs.readFileSync(path.join(root, "checkpoint.bin"));
      const session = runtime.restoreSession({ ...host, checkpoint });
      assert.equal(session.describe().session_id, session_id);
      assert.equal("artifacts" in session.describe(), false);
      let recovered = "";
      for (let offset = 0; offset < payload.length; offset += 16000) {
        const result = await session.run("read next chunk");
        recovered += JSON.parse(result.text.slice("saw: ".length)).data;
      }
      assert.equal(recovered, payload);
      session.close();
    });
  });
}
