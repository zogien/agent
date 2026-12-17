"use strict";

// Locates the AgentCore SDK bundle installed for a platform.
//
// This package holds no binaries. Each platform's bundle is its own package,
// listed here as an optional dependency, and npm installs the one matching the
// machine. `resolve()` says where that bundle is; it does not load it.

const path = require("node:path");

const { name: packageName, version } = require("./package.json");
const PACKAGES = Object.freeze(require("./platforms.json"));

function isMusl() {
  if (process.platform !== "linux") return false;
  const report = process.report && process.report.getReport();
  return !(report && report.header && report.header.glibcVersionRuntime);
}

function resolve(options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const entry = PACKAGES[`${platform}-${arch}`];
  if (!entry)
    throw new Error(`${packageName} has no bundle for ${platform}-${arch}`);
  if (!options.platform && !options.arch && isMusl())
    throw new Error(
      `${packageName} has no bundle for musl; the Linux bundles are built for glibc`,
    );

  let manifestPath;
  try {
    manifestPath = require.resolve(`${entry.package}/manifest.json`);
  } catch (cause) {
    const error = new Error(
      `${entry.package} is not installed. It is an optional dependency of ${packageName}: ` +
        "reinstall without --omit=optional, or, for a " +
        `platform other than this machine's, install with --os=${platform} --cpu=${arch}.`,
    );
    error.cause = cause;
    throw error;
  }

  const root = path.dirname(manifestPath);
  const manifest = require(manifestPath);
  return {
    package: entry.package,
    target: manifest.target.id,
    version: manifest.version,
    abiRevision: manifest.contract.binary_abi_revision,
    root,
    manifestPath,
    includeDir: path.join(root, "include"),
    libDir: path.join(root, "lib"),
    binDir: path.join(root, "bin"),
    bindingsDir: path.join(root, "bindings"),
    sharedLibrary: path.join(root, manifest.shared_library.path),
    kgServiceExecutable: path.join(root, "bin", platform === "win32" ? "metacodes-kgd.exe" : "metacodes-kgd"),
  };
}

function addonPath(revision) {
  const bundle = resolve();
  if (bundle.abiRevision !== revision) throw new Error('AgentCore platform package ABI revision mismatch');
  return path.join(bundle.root, 'node', 'metacodes.node');
}

function candidateLibraryPaths(explicit) {
  return [explicit ? path.resolve(explicit) : resolve().sharedLibrary];
}

function zigBundleRoot(target, explicit) {
  const key = Object.keys(PACKAGES).find(key => PACKAGES[key].target === target);
  if (!key) {
    const supported = Object.values(PACKAGES).map(entry => entry.target);
    throw new Error(`Unsupported AgentCore target ${target}. Select -Dtarget from ${supported.join(", ")}.`);
  }
  const [platform, arch] = key.split("-");
  const root = explicit ? path.resolve(explicit) : resolve({ platform, arch }).root;
  const manifest = require(path.join(root, "manifest.json"));
  if (manifest.target.id !== target || manifest.version !== version)
    throw new Error(
      `Expected AgentCore ${target}@${version}, found ${manifest.target.id}@${manifest.version} at ${root}`,
    );
  const { ABI_REVISION } = require("./binding");
  const expected = {
    binary_abi_version: 1,
    binary_abi_revision: ABI_REVISION,
    binary_abi_table_size: 144,
    binary_abi_status: "experimental",
  };
  for (const [field, value] of Object.entries(expected)) {
    const actual = manifest.contract?.[field];
    if (actual !== value)
      throw new Error(`Expected AgentCore ${field}=${value}, found ${actual} at ${root}`);
  }
  return root;
}

module.exports = { resolve, packages: PACKAGES, addonPath, candidateLibraryPaths };

if (require.main === module) {
  try {
    process.stdout.write(zigBundleRoot(process.argv[2], process.argv[3]));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
