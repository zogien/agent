import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { stageMain } from "./stage-main.mjs";

test("Zig resolves the requested target relative to the SDK and checks explicit bundles", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentcore-zig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "sdk");
  const version = "0.1.0-fork.1";
  const metadata = stageMain(root, version);
  const packageJson = path.join(root, "package.json");
  writeFileSync(packageJson, JSON.stringify(metadata));
  const sdk = createRequire(packageJson)("./index.js");
  const entry = sdk.packages["win32-arm64"];
  const nested = path.join(root, "node_modules", entry.package);
  const external = path.join(dir, "external SDK");
  const contract = {
    binary_abi_version: 1,
    binary_abi_revision: sdk.ABI_REVISION,
    binary_abi_table_size: 144,
    binary_abi_status: "experimental",
  };
  const run = (...args) => spawnSync(process.execPath, [path.join(root, "location.js"), ...args], {
    cwd: dir, encoding: "utf8",
  });
  function install(directory, overrides = {}) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({
      version,
      target: { id: entry.target },
      contract,
      shared_library: { path: "lib/metask_agentcore.dll" },
      ...overrides,
    }));
  }
  function reject(args, message) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  reject(["x86_64-windows-gnu"], /Unsupported AgentCore target/);
  reject([entry.target], /agent-sdk-win32-arm64 is not installed/);
  install(nested);
  assert.equal(run(entry.target).stdout, nested);
  install(external);
  assert.equal(run(entry.target, external).stdout, external);
  install(external, { target: { id: "x86_64-windows-msvc" } });
  reject([entry.target, external], /found x86_64-windows-msvc/);
  install(external, { version: "0.1.0-fork.2" });
  reject([entry.target, external], /found aarch64-windows-msvc@0.1.0-fork.2/);
  for (const [field, invalid] of Object.entries({
    binary_abi_version: 2,
    binary_abi_revision: 0,
    binary_abi_table_size: 160,
    binary_abi_status: "stable",
  })) {
    install(external, { contract: { ...contract, [field]: invalid } });
    reject([entry.target, external], new RegExp(field));
  }
  install(nested, { contract: { ...contract, binary_abi_table_size: undefined } });
  reject([entry.target], /binary_abi_table_size/);
});
