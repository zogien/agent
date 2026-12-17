import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, mainPackage, packageTarballs } from "./release-metadata.mjs";

export function stageMain(root, version) {
  mkdirSync(root);
  const packages = packageTarballs(version);
  const byHost = Object.fromEntries(config.platforms.map(({ os, cpu, target }, index) => [
    `${os}-${cpu}`,
    { package: packages[index].name, target },
  ]));
  writeFileSync(path.join(root, "platforms.json"), `${JSON.stringify(byHost, null, 2)}\n`);
  writeFileSync(path.join(root, "build.zig.zon"), `.{
    .name = .agent_sdk,
    .version = "${version}",
    .fingerprint = 0x8e35bc02117da159,
    .minimum_zig_version = "0.16.0",
    .paths = .{ "build.zig", "build.zig.zon", "bundle.zig", "package.json", "platforms.json", "location.js", "binding.js", "checkpoint.js", "mcp.js" },
}
`);
  const files = {
    "index.js": "./main/index.js",
    "index.d.ts": "./main/index.d.ts",
    "location.js": "./main/location.js",
    "build.zig": "./main/build.zig",
    "bundle.zig": "../../sdk/zig/build.zig",
    "binding.js": "../../sdk/node/index.js",
    "binding.d.ts": "../../sdk/node/index.d.ts",
    "checkpoint.js": "../../sdk/node/checkpoint.js",
    "mcp.js": "../../sdk/node/mcp.js",
    "README.md": "./main/README.md",
  };
  for (const [file, source] of Object.entries(files)) {
    copyFileSync(new URL(source, import.meta.url), path.join(root, file));
  }
  return {
    name: mainPackage,
    version,
    description:
      "AgentCore SDK: prebuilt bundles of the embeddable agent runtime (C ABI library, header, Zig and Rust bindings)",
    main: "index.js",
    types: "index.d.ts",
    exports: {
      ".": { types: "./index.d.ts", default: "./index.js" },
      "./package.json": "./package.json",
    },
    files: [...Object.keys(files), "platforms.json", "build.zig.zon"],
    keywords: ["agent", "agent-runtime", "agentcore", "sdk", "c-abi", "zig"],
    engines: { node: ">=18" },
    optionalDependencies: Object.fromEntries(Object.values(byHost).map(entry => [entry.package, version])),
  };
}
