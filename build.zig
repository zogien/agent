const std = @import("std");

// 包清单是版本声明的仓库层权威;代码侧唯一拷贝在 packages/base/src/version.zig。两者一致性由
// runtime_arm_smoke 的 --expected-version 在 `zig build test` 中用真实二进制强制。
pub const manifest = @import("build.zig.zon");

const agentcore = @import("build/agentcore.zig");
const release = @import("build/release.zig");
const docs = @import("build/docs.zig");
const spawn_serial = @import("build/spawn_serial.zig");
const test_git_env = @import("build/test_git_env.zig");
const checks = @import("build/checks.zig");

comptime {
    if (!std.mem.eql(u8, manifest.version, @import("packages/base/src/version.zig").semver))
        @compileError("AgentCore version mirrors are out of date. Run python scripts/check_version_state.py --sync.");
}

// highlight-zig 轻量高亮库(Y2:已取代 tree-sitter 做 diff 高亮)。纯 Zig + 嵌入 rules_blob.zlib,
// 零 C 依赖,200+ 语言。位于 lib/highlight-zig(独立 repo github.com/shuzuan-org/highlight-zig),
// 是 packages/base 包声明的依赖;主构建经 base 包取 metacodes-base、platform 和同一个 hl 模块
// (doc/BASE_PACKAGE.md)。tree-sitter 已于 2026-07-13 整体移除。
var g_code_mod: ?*std.Build.Module = null;
var g_lean_kernel_sha256: ?[]const u8 = null;
var g_sandbox_helper_install: ?*std.Build.Step = null;
var g_sandbox_helper_path: ?[]const u8 = null;
fn addHl(b: *std.Build, mod: *std.Build.Module) void {
    addHlWithProjectHarnessActuation(b, mod, false);
}

fn hlModule(b: *std.Build) *std.Build.Module {
    return baseModule(b).import_table.get("hl").?;
}

var g_base_package: ?*std.Build.Dependency = null;
fn basePackage(b: *std.Build) *std.Build.Dependency {
    if (g_base_package == null) g_base_package = b.dependency("metacodes_base", .{});
    return g_base_package.?;
}

fn baseModule(b: *std.Build) *std.Build.Module {
    return basePackage(b).module("metacodes-base");
}

fn codeModule(b: *std.Build) *std.Build.Module {
    if (g_code_mod == null) {
        const code = b.createModule(.{ .root_source_file = b.path("packages/base/src/code/runtime.zig"), .link_libc = true });
        // vendor/quickjs holds upstream bytes plus patches/*.patch; the engine
        // is compiled from the verified, patched tree the stage script writes.
        const quickjs = stageQuickJsSources(b);
        code.addIncludePath(quickjs);
        code.addIncludePath(b.path("packages/base/src/code"));
        // Searched after the libc headers: only fills <sys/time.h> where the
        // C runtime lacks it (Windows MSVC).
        code.addAfterIncludePath(b.path("packages/base/src/code/compat"));
        // The embedded engine and bridge are private implementation details;
        // AgentCore shared libraries export only their declared public ABI.
        const code_flags: []const []const u8 = &.{ "-std=gnu11", "-D_GNU_SOURCE", "-DCONFIG_VERSION=\"2025-09-13\"", "-DMETACODES_NO_ATOMICS", "-fwrapv", "-fvisibility=hidden", "-fno-sanitize=function", "-include", agentcore.portableSourcePath(b, "packages/base/src/code/quickjs_port.h") };
        code.addCSourceFiles(.{
            .root = quickjs,
            .files = &.{ "quickjs.c", "cutils.c", "dtoa.c", "libregexp.c", "libunicode.c" },
            .flags = code_flags,
        });
        code.addCSourceFile(.{ .file = b.path("packages/base/src/code/bridge.c"), .flags = code_flags });
        g_code_mod = code;
    }
    return g_code_mod.?;
}

var g_project_harness_mods: [2]?*std.Build.Module = .{ null, null };
fn addProjectHarnessOptions(b: *std.Build, mod: *std.Build.Module, evaluation_shadow: bool) void {
    const slot = &g_project_harness_mods[@intFromBool(evaluation_shadow)];
    if (slot.* == null) {
        const project_harness_options = b.addOptions();
        project_harness_options.addOption(bool, "evaluation_shadow", evaluation_shadow);
        project_harness_options.addOption(?[]const u8, "lean_kernel_expected_sha256", g_lean_kernel_sha256);
        // AgentCore pins no Lean archive, so it never downloads the kernel.
        project_harness_options.addOption(?[]const u8, "lean_kernel_archive_name", null);
        project_harness_options.addOption(?[]const u8, "lean_kernel_archive_sha256", null);
        project_harness_options.addOption(?u64, "lean_kernel_archive_bytes", null);
        slot.* = project_harness_options.createModule();
    }
    mod.addImport("project_harness_build_options", slot.*.?);
}

/// Project-Harness actuation is an artifact property, never a runtime switch.
/// Every ordinary product/test/library root is compiled enforced.  The sole
/// shadow artifact is wired explicitly below and is not part of `install`.
fn addHlWithProjectHarnessActuation(
    b: *std.Build,
    mod: *std.Build.Module,
    evaluation_shadow: bool,
) void {
    mod.addImport("hl", hlModule(b));
    mod.addImport("code_runtime", codeModule(b));
    addPlatform(b, mod); // platform 底座与 hl 同套模块（凡编译 app 代码者都需要）
    addProjectHarnessOptions(b, mod, evaluation_shadow);
}

// platform —— 可移植系统抽象层(sync/process/fs/signal/rng/paths)。作为命名模块暴露,
// 让 test:lsp 隔离模块(根在 packages/coding/src/lsp/,无法相对 import 上层 ../platform/)也能用。
pub fn addPlatform(b: *std.Build, mod: *std.Build.Module) void {
    mod.addImport("platform", basePackage(b).module("platform"));
}

const lower_packages = [_][]const u8{ "base", "lsp", "ai", "kernel", "guard", "jev", "telemetry", "coding", "session", "teamwork" };
const lower_package_deps = [lower_packages.len][]const []const u8{
    &.{},
    &.{"base"},
    &.{"base"},
    &.{ "base", "ai" },
    &.{ "base", "ai", "kernel" },
    &.{ "base", "ai", "guard" },
    &.{ "base", "ai", "kernel", "guard" },
    &.{ "base", "lsp", "ai", "kernel", "guard", "jev", "telemetry" },
    &.{ "base", "lsp", "ai", "kernel", "guard", "jev", "telemetry", "coding" },
    &.{ "base", "ai", "kernel", "guard", "coding" },
};
const PackageModules = [lower_packages.len]*std.Build.Module;
var g_package_modules: [2]?PackageModules = .{ null, null };

pub fn packageIndex(name: []const u8) usize {
    for (lower_packages, 0..) |package, index| {
        if (std.mem.eql(u8, package, name)) return index;
    }
    @panic("unknown package");
}

fn packageRoot(b: *std.Build, index: usize) std.Build.LazyPath {
    return b.path(b.fmt("packages/{s}/src/root.zig", .{lower_packages[index]}));
}

pub fn packageModules(b: *std.Build, evaluation_shadow: bool) PackageModules {
    const slot = &g_package_modules[@intFromBool(evaluation_shadow)];
    if (slot.*) |modules| return modules;
    var modules: PackageModules = undefined;
    for (&modules, 0..) |*module, index| {
        if (index == packageIndex("base")) {
            module.* = baseModule(b);
            continue;
        }
        module.* = b.createModule(.{ .root_source_file = packageRoot(b, index) });
        wirePackageFile(b, module.*, index, modules[0..index], evaluation_shadow);
    }
    slot.* = modules;
    return modules;
}

fn wirePackageFile(
    b: *std.Build,
    mod: *std.Build.Module,
    index: usize,
    lower: []const *std.Build.Module,
    evaluation_shadow: bool,
) void {
    for (lower_package_deps[index]) |dep_name| {
        const dep_index = packageIndex(dep_name);
        std.debug.assert(dep_index < lower.len);
        mod.addImport(b.fmt("metacodes-{s}", .{dep_name}), lower[dep_index]);
    }
    addPlatform(b, mod);
    const name = lower_packages[index];
    const coding = std.mem.eql(u8, name, "coding");
    if (coding or std.mem.eql(u8, name, "base")) mod.addImport("hl", hlModule(b));
    if (coding or std.mem.eql(u8, name, "kernel")) mod.addImport("code_runtime", codeModule(b));
    if (coding or std.mem.eql(u8, name, "guard")) addProjectHarnessOptions(b, mod, evaluation_shadow);
}

fn addPackageFileImports(b: *std.Build, mod: *std.Build.Module, package: []const u8) void {
    const index = packageIndex(package);
    const modules = packageModules(b, false);
    wirePackageFile(b, mod, index, modules[0..index], false);
}

fn addPackages(b: *std.Build, mod: *std.Build.Module, evaluation_shadow: bool) void {
    const modules = packageModules(b, evaluation_shadow);
    for (modules, lower_packages) |dependency, name| {
        mod.addImport(b.fmt("metacodes-{s}", .{name}), dependency);
    }
}

fn addAgentCorePackages(b: *std.Build, mod: *std.Build.Module) void {
    const modules = packageModules(b, false);
    for (modules, lower_packages) |dependency, name| {
        if (std.mem.eql(u8, name, "lsp") or
            std.mem.eql(u8, name, "jev") or
            std.mem.eql(u8, name, "telemetry")) continue;
        mod.addImport(b.fmt("metacodes-{s}", .{name}), dependency);
    }
}

/// Every Zig test executable that can run on Windows shares the same legacy
/// `/tmp` compatibility prerequisite. Keep that policy at test-run creation so
/// new isolated suites cannot silently forget it.
fn addInternal(b: *std.Build, mod: *std.Build.Module, evaluation_shadow: bool) *std.Build.Module {
    const internal = internalModule(b, mod, evaluation_shadow);
    mod.addImport("metacodes-internal", internal);
    return internal;
}

fn internalModule(b: *std.Build, mod: *std.Build.Module, evaluation_shadow: bool) *std.Build.Module {
    const internal = b.createModule(.{
        .root_source_file = b.path("src/internal.zig"),
        .target = mod.resolved_target,
        .optimize = mod.optimize,
        .link_libc = mod.link_libc,
    });
    addPackages(b, internal, evaluation_shadow);
    return internal;
}

pub fn scrubTestGitEnv(run: *std.Build.Step.Run) void {
    const b = run.step.owner;
    test_git_env.scrubTestGitMap(b.allocator, b.graph.io, run.getEnvMap()) catch @panic("OOM");
}

pub fn addTestRunArtifact(
    b: *std.Build,
    artifact: *std.Build.Step.Compile,
) *std.Build.Step.Run {
    const run = b.addRunArtifact(artifact);
    scrubTestGitEnv(run);
    // A test gate must execute on every invocation; a warm build cache may
    // skip recompilation but never test execution. Zig 0.16 re-runs .zig_test
    // steps regardless, but state the doctrine here so a future caching change
    // cannot silently turn cached test binaries into stale green evidence.
    run.has_side_effects = true;
    run.setEnvironmentVariable("METACODES_KG_AUTOSTART", "0");
    if (sourcePath(b, artifact.root_module)) |root| {
        run.setEnvironmentVariable("METACODES_TEST_ROOT", std.fs.path.dirnamePosix(root) orelse "");
    }
    if (g_sandbox_helper_install) |install| {
        run.step.dependOn(install);
        run.setEnvironmentVariable("METACODES_SANDBOX_HELPER", g_sandbox_helper_path.?);
    }
    return run;
}

pub fn addRecordedTest(b: *std.Build, options: std.Build.TestOptions) *std.Build.Step.Compile {
    var recorded = options;
    const is_platform_root = if (sourcePath(b, recorded.root_module)) |root|
        std.mem.eql(u8, root, "packages/base/src/platform/platform.zig")
    else
        false;
    if (is_platform_root) recorded.root_module.addImport("platform", recorded.root_module) else addPlatform(b, recorded.root_module);
    recorded.test_runner = .{ .path = b.path("scripts/recording_test_runner.zig"), .mode = .server };
    return b.addTest(recorded);
}

fn compileInTurn(b: *std.Build, optimize: std.builtin.OptimizeMode, compiles: []const *std.Build.Step.Compile) void {
    const host = b.graph.host.result;
    if (host.os.tag != .linux or host.cpu.arch != .aarch64) return;
    if (optimize == .Debug or compiles.len < 2) return;
    for (compiles[0 .. compiles.len - 1], compiles[1..]) |earlier, later| later.step.dependOn(&earlier.step);
}

/// A nested `zig build` is part of the caller's build graph, so it must honor
/// the caller-selected local and global caches instead of creating an implicit
/// second cache under the consumer fixture.
fn addBasePackageConsumer(b: *std.Build) *std.Build.Step {
    const tree = b.addWriteFiles();
    _ = tree.addCopyDirectory(b.path("packages/base"), "packages/base", .{});
    _ = tree.addCopyDirectory(b.path("lib/highlight-zig"), "lib/highlight-zig", .{});
    _ = tree.addCopyDirectory(b.path("tests/base_package_consumer"), "consumer", .{});
    const run = b.addSystemCommand(&.{ b.graph.zig_exe, "build", "run" });
    addNestedBuildCacheArgs(b, run);
    run.addArg("--build-file");
    run.addFileArg(tree.getDirectory().path(b, "consumer/build.zig"));
    return &run.step;
}

pub fn addNestedBuildCacheArgs(b: *std.Build, run: *std.Build.Step.Run) void {
    run.addArgs(&.{
        "--cache-dir",
        b.cache_root.path orelse ".",
        "--global-cache-dir",
        b.graph.global_cache_root.path orelse ".",
    });
}

const TinyKgBinaryInput = union(enum) {
    disabled,
    unavailable,
    bundled: BundledTinyKg,
    explicit: struct {
        path: []const u8,
        sha256: []const u8,
    },
};

const BundledTinyKg = struct {
    key: []const u8,
    path: []const u8,
    sha256: []const u8,
    target_family: []const u8,
};

const BundleTableEntry = struct {
    key: []const u8,
    role: []const u8,
    path: []const u8,
    sha256: []const u8,
    targets: []const []const u8,
};

/// The second, independently committed copy of the bundle digests.
/// `tinykg:stage` hands the digest below to `scripts/stage_tinykg_binary.py`,
/// which compares it with `vendor/tinykg/manifest.json` before staging a byte,
/// so editing the manifest alone cannot change what a build installs. Reading
/// the digest out of that same manifest would make the comparison attest to
/// itself. `scripts/build_tinykg_bundle.py` regenerates everything between the
/// markers, which must stay on their own lines.
// tinykg-bundle-table:begin
const tinykg_bundle_table = [_]BundleTableEntry{
    .{ .key = "macos-aarch64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-macos-aarch64", .sha256 = "f9edb69425b653478f86198769e63e038bc1514d32c31cd9fd32abe1b84a420f", .targets = &.{"aarch64-macos"} },
    .{ .key = "macos-aarch64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-macos-aarch64", .sha256 = "6ed68eb49a7c93081d7f2df1fce61600444f495e81647dea9a14c866f5e3b140", .targets = &.{"aarch64-macos"} },
    .{ .key = "macos-x86_64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-macos-x86_64", .sha256 = "5daa5476991c40d8dfeb37dff809dbd060d147367e94cffc2146d6606fd928ea", .targets = &.{"x86_64-macos"} },
    .{ .key = "macos-x86_64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-macos-x86_64", .sha256 = "1244fdd7f14a67f1078b50f482542919f0c7699155eccfd4e8151ab114b51a6b", .targets = &.{"x86_64-macos"} },
    .{ .key = "linux-x86_64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-linux-x86_64", .sha256 = "6ff8346aa0c5e9a9cf10cfa3357bfa2767699bf4735c8fd2e12d39cc12ee1521", .targets = &.{"x86_64-linux"} },
    .{ .key = "linux-x86_64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-linux-x86_64", .sha256 = "5d8f11e3bfe96a3845aa6d1166ac9341a59b622f355dc5de1c27675f0c5e5614", .targets = &.{"x86_64-linux"} },
    .{ .key = "linux-aarch64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-linux-aarch64", .sha256 = "2f601a8d27eba6956f61e87da84f83ad3a247db111233de0d74031bbff87fca0", .targets = &.{"aarch64-linux"} },
    .{ .key = "linux-aarch64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-linux-aarch64", .sha256 = "a5132e77776c607328b5dd7b59b7af643fd406b0ae031dff062d144ac774a3eb", .targets = &.{"aarch64-linux"} },
    .{ .key = "windows-x86_64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-windows-x86_64.exe", .sha256 = "2130dbf74be571eedb2f3a99d975a690e4b41cced5a55321e01662163f11a71b", .targets = &.{"x86_64-windows"} },
    .{ .key = "windows-x86_64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-windows-x86_64.exe", .sha256 = "276372433d64c2961efc52f7679722fafdeba52e05bb20a572fff047538689cf", .targets = &.{"x86_64-windows"} },
    .{ .key = "windows-aarch64", .role = "cli", .path = "vendor/tinykg/bin/tinykg-windows-aarch64.exe", .sha256 = "55811e7caf1b8e1220589ac2e192a7c88e7b6a4b8eb8b7da571ebd398ad43d31", .targets = &.{"aarch64-windows"} },
    .{ .key = "windows-aarch64-daemon", .role = "daemon", .path = "vendor/tinykg/bin/tinykgd-windows-aarch64.exe", .sha256 = "4f5caca07dd3bbf9a0b8165916d40886e309460e9fd726d016e37df458b12a9b", .targets = &.{"aarch64-windows"} },
};
// tinykg-bundle-table:end

fn bundledTinyKgForTarget(b: *std.Build, target: std.Target, role: []const u8) ?BundledTinyKg {
    const family = b.fmt("{s}-{s}", .{ @tagName(target.cpu.arch), @tagName(target.os.tag) });
    var selected: ?BundledTinyKg = null;
    for (tinykg_bundle_table) |entry| {
        if (!std.mem.eql(u8, entry.role, role)) continue;
        for (entry.targets) |candidate| {
            if (!std.mem.eql(u8, candidate, family)) continue;
            if (selected != null) @panic("duplicate TinyKG target/role ownership");
            if (!isLowerSha256(entry.sha256)) @panic("invalid TinyKG bundle table SHA-256");
            selected = .{
                .key = entry.key,
                .path = entry.path,
                .sha256 = entry.sha256,
                .target_family = candidate,
            };
        }
    }
    return selected;
}

fn isLowerSha256(value: []const u8) bool {
    return isLowerHex(value, 64);
}

fn isLowerHex(value: []const u8, len: usize) bool {
    if (value.len != len) return false;
    for (value) |byte| {
        if (!std.ascii.isDigit(byte) and !(byte >= 'a' and byte <= 'f')) return false;
    }
    return true;
}

const RipgrepBundleInfo = struct {
    version: []const u8,
    revision: []const u8,
    sha256: ?[]const u8,
    /// Repository-relative path of the vendored binary for this target.
    path: ?[]const u8,
};

/// Hands the repository-pinned ripgrep to a test process: the tests that must
/// run against exactly the manifest-pinned binary (Grep's argv contract, #460)
/// read it from here instead of whatever `rg` is on PATH, and check the digest
/// before using it. A target without a vendored binary says so explicitly
/// (`unavailable`, not an empty value Windows may drop), so a test can tell a
/// missing pin from missing wiring.
fn wirePinnedRipgrepTestInput(b: *std.Build, run: *std.Build.Step.Run, ripgrep: RipgrepBundleInfo) void {
    const path = ripgrep.path orelse {
        run.setEnvironmentVariable("METACODES_TEST_PINNED_RG", "unavailable");
        return;
    };
    run.setEnvironmentVariable("METACODES_TEST_PINNED_RG", b.pathFromRoot(b.fmt("vendor/ripgrep/{s}", .{path})));
    run.setEnvironmentVariable("METACODES_TEST_PINNED_RG_SHA256", ripgrep.sha256.?);
}

/// `vendor/ripgrep/manifest.json` names the upstream release and, per target,
/// the vendored binary's digest; a target without one resolves rg from the
/// environment and carries no expectation.
fn ripgrepBundleInfo(b: *std.Build, target: std.Target) RipgrepBundleInfo {
    const Manifest = struct {
        artifacts: []const struct { sha256: []const u8, path: []const u8, targets: []const []const u8 },
        upstream_release: []const u8,
        upstream_revision: []const u8,
    };
    const parsed = parseJsonFile(b, Manifest, "vendor/ripgrep/manifest.json");
    const family = b.fmt("{s}-{s}", .{ @tagName(target.cpu.arch), @tagName(target.os.tag) });
    var sha256: ?[]const u8 = null;
    var path: ?[]const u8 = null;
    for (parsed.artifacts) |artifact| {
        for (artifact.targets) |candidate| {
            if (std.mem.eql(u8, candidate, family)) {
                sha256 = artifact.sha256;
                path = artifact.path;
            }
        }
    }
    return .{ .version = parsed.upstream_release, .revision = parsed.upstream_revision, .sha256 = sha256, .path = path };
}

const TinyKgContractInfo = struct { version: []const u8, source_commit: []const u8 };

fn tinyKgContractInfo(b: *std.Build) TinyKgContractInfo {
    const contract = parseJsonFile(b, struct { tinykg_version: []const u8 }, "deps/tinykg.json");
    const bundle = parseJsonFile(b, struct { source_commit: []const u8 }, "vendor/tinykg/manifest.json");
    return .{ .version = contract.tinykg_version, .source_commit = bundle.source_commit };
}

/// Configure-time read of a repository JSON document into `T`; the strings
/// stay alive in the build allocator. Unknown fields are ignored so a manifest
/// can grow without touching the build identity.
/// Verifies `vendor/quickjs` against its manifest and writes the patched engine
/// tree (`scripts/stage_quickjs_sources.py`). Every manifest-pinned file is an
/// input, so editing a source or a patch re-runs the stage.
fn stageQuickJsSources(b: *std.Build) std.Build.LazyPath {
    const Pinned = struct { path: []const u8 };
    const pinned = parseJsonFile(b, struct { files: []const Pinned, patches: []const Pinned }, "vendor/quickjs/manifest.json");
    const stage = b.addSystemCommand(&.{if (@import("builtin").os.tag == .windows) "python" else "python3"});
    stage.addFileArg(b.path("scripts/stage_quickjs_sources.py"));
    stage.addArg("--out");
    const out = stage.addOutputDirectoryArg("quickjs");
    agentcore.isolatePortableStagingHome(stage, "quickjs-stage");
    stage.addFileInput(b.path("vendor/quickjs/manifest.json"));
    for (pinned.files) |item| stage.addFileInput(b.path(b.fmt("vendor/quickjs/{s}", .{item.path})));
    for (pinned.patches) |item| stage.addFileInput(b.path(b.fmt("vendor/quickjs/{s}", .{item.path})));
    return out;
}

fn shipsSandboxHelper(target: std.Target) bool {
    return target.os.tag == .linux or target.os.tag == .macos;
}

pub fn parseJsonFile(b: *std.Build, comptime T: type, path: []const u8) T {
    const bytes = b.build_root.handle.readFileAlloc(b.graph.io, path, b.allocator, .limited(1024 * 1024)) catch |err|
        std.debug.panic("cannot read {s}: {t}", .{ path, err });
    return std.json.parseFromSliceLeaky(T, b.allocator, bytes, .{ .ignore_unknown_fields = true }) catch |err|
        std.debug.panic("invalid {s}: {t}", .{ path, err });
}

/// TinyKG is an external, manually maintained native artifact. Normal builds
/// select one manifest-pinned repository asset; an explicit override still
/// requires path and operator-observed digest together. Ambient binaries and
/// stale checkouts remain unrepresentable in the build graph.
fn tinyKgBinaryInput(b: *std.Build, target: std.Target) TinyKgBinaryInput {
    const legacy = b.option(bool, "tinykg", "Deprecated compatibility flag; only false is accepted");
    if (legacy == true) @panic("-Dtinykg=true was removed; use -Dtinykg-bin=<absolute path> and -Dtinykg-sha256=<digest>");

    const bundled_option = b.option(bool, "tinykg-bundled", "Install the checked-in target-specific TinyKG binary (default true)");
    if (legacy != null and bundled_option != null) @panic("-Dtinykg and -Dtinykg-bundled cannot be combined");

    const path = b.option([]const u8, "tinykg-bin", "Absolute path to a maintainer-supplied TinyKG CLI override (CLI-only)");
    const sha256 = b.option([]const u8, "tinykg-sha256", "Observed SHA-256 of the TinyKG CLI override (CLI-only)");
    if (path == null and sha256 == null) {
        const enabled = bundled_option orelse if (legacy) |value| value else true;
        if (!enabled) return .disabled;
        return if (bundledTinyKgForTarget(b, target, "cli")) |bundle| .{ .bundled = bundle } else .unavailable;
    }
    const resolved_path = path orelse @panic("-Dtinykg-bin and -Dtinykg-sha256 must be supplied together");
    const resolved_sha256 = sha256 orelse @panic("-Dtinykg-bin and -Dtinykg-sha256 must be supplied together");
    if (!std.fs.path.isAbsolute(resolved_path)) @panic("-Dtinykg-bin must be an absolute path");
    if (!isLowerSha256(resolved_sha256)) @panic("-Dtinykg-sha256 must be 64 lowercase hex characters");
    return .{ .explicit = .{ .path = resolved_path, .sha256 = resolved_sha256 } };
}

pub const StagedTinyKg = struct {
    install_step: *std.Build.Step,
    artifact: std.Build.LazyPath,
    /// `tinykg.provenance.json`, which the AgentCore bundle ships beside it.
    receipt: std.Build.LazyPath,
    installed_path: []const u8,
    source_sha256: []const u8,
};

pub const StagedTinyKgd = struct {
    install_step: *std.Build.Step,
    /// `vendor/tinykg/tinykgd.provenance.json`, which the release unit ships.
    receipt_install_step: *std.Build.Step,
    artifact: std.Build.LazyPath,
    receipt: std.Build.LazyPath,
    installed_path: []const u8,
    source_sha256: []const u8,
};

pub fn wireTinyKgTestInput(run: *std.Build.Step.Run, staged: ?StagedTinyKg) void {
    const tinykg = staged orelse return;
    run.step.dependOn(tinykg.install_step);
    run.setEnvironmentVariable("METACODES_TEST_TINYKG_BIN", tinykg.installed_path);
}

fn wireTinyKgdTestInput(run: *std.Build.Step.Run, staged: ?StagedTinyKgd) void {
    const daemon = staged orelse return;
    run.step.dependOn(daemon.install_step);
    run.setEnvironmentVariable("METACODES_TEST_TINYKGD_BIN", daemon.installed_path);
}

/// `-Dlean-kernels`: whether this build compiles the two Lean governance
/// kernels from this checkout and installs them into `<prefix>/libexec/metacodes`.
/// `auto` does so whenever a native Lean toolchain (`lake`) is found, so a
/// machine with elan runs every kernel-gated test with no configuration; `on`
/// fails the build instead of skipping when it is not; `off` never builds them.
pub const LeanKernelsMode = enum { auto, on, off };

const StagedLeanKernel = struct {
    install_step: *std.Build.Step,
    installed_path: []const u8,
    /// The test-only variable that hands the kernel to the test process; the
    /// digest comes from the provenance sidecar installed beside it
    /// (packages/guard/src/formal/test_kernel.zig).
    path_variable: []const u8,
};

pub const StagedLeanKernelArtifacts = struct {
    bin: std.Build.LazyPath,
    provenance: std.Build.LazyPath,
    receipt: std.Build.LazyPath,
};

pub const StagedLeanKernels = struct {
    kernel: ?StagedLeanKernel = null,
    artifacts: ?StagedLeanKernelArtifacts = null,
    unavailable_reason: ?[]const u8 = null,
};

fn wireLeanKernelTestInputs(run: *std.Build.Step.Run, staged: StagedLeanKernels) void {
    const kernel = staged.kernel orelse return;
    run.step.dependOn(kernel.install_step);
    run.setEnvironmentVariable(kernel.path_variable, kernel.installed_path);
}

/// The `lake` the kernel scripts run: `$LAKE`, else PATH, else elan's default
/// `~/.elan/bin` (`%USERPROFILE%\.elan\bin` on Windows, where cmd and
/// PowerShell set no HOME). The toolchain is the only shared input; every
/// kernel it builds lands in this build's own prefix.
fn findLake(b: *std.Build) ?[]const u8 {
    const env = &b.graph.environ_map;
    if (env.get("LAKE")) |lake| if (lake.len != 0) return lake;
    const home = env.get("HOME") orelse
        (if (b.graph.host.result.os.tag == .windows) env.get("USERPROFILE") else null) orelse
        return b.findProgram(&.{"lake"}, &.{}) catch null;
    return b.findProgram(&.{"lake"}, &.{b.pathJoin(&.{ home, ".elan", "bin" })}) catch null;
}

/// The pinned toolchain's own `lake` behind elan's proxy: `elan which lake`
/// inside control-plane/lean resolves its lean-toolchain pin. The native
/// project-Harness suites pin every artifact they run by digest and refuse a
/// multi-link file, which the proxy is. Null when `lake` is not elan's (a
/// `$LAKE` or PATH lake is used as found) or elan cannot answer.
fn toolchainLake(b: *std.Build, lake: []const u8) ?[]const u8 {
    const dir = std.fs.path.dirname(lake) orelse return null;
    const elan_name = if (b.graph.host.result.os.tag == .windows) "elan.exe" else "elan";
    const elan = b.pathJoin(&.{ dir, elan_name });
    const result = std.process.run(b.allocator, b.graph.io, .{
        .argv = &.{ elan, "which", "lake" },
        .cwd = .{ .path = b.pathFromRoot("control-plane/lean") },
    }) catch return null;
    switch (result.term) {
        .exited => |code| if (code != 0) return null,
        else => return null,
    }
    const path = std.mem.trim(u8, result.stdout, " \t\r\n");
    return if (path.len == 0) null else path;
}

/// The bash the kernel scripts run under. On Windows it must be Git Bash
/// (MSYS2): the scripts take Windows paths and build a Windows kernel, but the
/// `bash` cmd finds first is often WSL's launcher (System32\bash.exe or the
/// WindowsApps alias), whose Linux shell can do neither. The first other
/// bash.exe on PATH wins, else the one Git for Windows ships beside `git`.
fn findBash(b: *std.Build) ?[]const u8 {
    if (b.graph.host.result.os.tag != .windows) return "bash";
    const io = b.graph.io;
    if (b.graph.environ_map.get("PATH")) |path| {
        var dirs = std.mem.tokenizeScalar(u8, path, ';');
        while (dirs.next()) |raw_dir| {
            const dir = std.mem.trimEnd(u8, raw_dir, "\\/");
            const base = std.fs.path.basenameWindows(dir);
            if (std.ascii.eqlIgnoreCase(base, "System32") or std.ascii.eqlIgnoreCase(base, "WindowsApps")) continue;
            const candidate = b.pathJoin(&.{ dir, "bash.exe" });
            std.Io.Dir.accessAbsolute(io, candidate, .{}) catch continue;
            return candidate;
        }
    }
    // Git for Windows: <root>\cmd\git.exe or <root>\mingw64\bin\git.exe, with
    // the bash launcher at <root>\bin\bash.exe.
    const git = b.findProgram(&.{"git"}, &.{}) catch return null;
    var root = std.fs.path.dirnameWindows(git);
    for (0..3) |_| {
        const dir = root orelse return null;
        const candidate = b.pathJoin(&.{ dir, "bin", "bash.exe" });
        if (std.Io.Dir.accessAbsolute(io, candidate, .{})) |_| return candidate else |_| {}
        root = std.fs.path.dirnameWindows(dir);
    }
    return null;
}

/// `<bash> <script> --lake <lake>`, with an empty pipe for stdin. A Run step
/// with output-file arguments gets stdin and stdout "ignored", which Zig 0.16
/// realises on Windows as one shared \Device\Null handle in both slots; the
/// MSYS runtime behind Git Bash makes stderr distinct from stdout but not
/// stdin. The first `$(...)` then closes the shared handle, and every native
/// program started in a later command substitution inherits a dead or reused
/// stdin: the elan `lake` proxy failed with "The handle is invalid (os error
/// 6)" or "The request is not supported (os error 50)", and MSYS tools with
/// EBADF (#180).
fn addKernelScript(b: *std.Build, bash: []const u8, name: []const u8, home_name: []const u8, script: []const u8, lake: []const u8) *std.Build.Step.Run {
    const run = b.addSystemCommand(&.{bash});
    run.setName(name);
    run.setStdIn(.{ .bytes = "" });
    agentcore.isolateStagingHome(run, home_name);
    const env = &b.graph.environ_map;
    if (env.get("ELAN_HOME")) |elan_home| {
        if (elan_home.len != 0) run.setEnvironmentVariable("ELAN_HOME", elan_home);
    } else if (env.get("HOME") orelse (if (b.graph.host.result.os.tag == .windows) env.get("USERPROFILE") else null)) |user_home| {
        if (user_home.len != 0) run.setEnvironmentVariable("ELAN_HOME", b.pathJoin(&.{ user_home, ".elan" }));
    }
    run.addFileArg(b.path(script));
    run.addArgs(&.{ "--lake", lake });
    return run;
}

/// Every source the kernels are built from, so the cached build reruns exactly
/// when one of them changes. `.lake` holds Lake's own products and is skipped.
fn addLeanSourceInputs(b: *std.Build, run: *std.Build.Step.Run) void {
    run.addFileInput(b.path("scripts/check_kernel_self_contained.py"));
    const root = "control-plane/lean";
    var dir = b.build_root.handle.openDir(b.graph.io, root, .{
        .iterate = true,
        .follow_symlinks = false,
    }) catch |err| std.debug.panic("cannot scan {s}: {t}", .{ root, err });
    defer dir.close(b.graph.io);
    var walker = dir.walkSelectively(b.allocator) catch @panic("OOM");
    defer walker.deinit();
    while (walker.next(b.graph.io) catch |err|
        std.debug.panic("cannot enumerate {s}: {t}", .{ root, err })) |entry|
    {
        switch (entry.kind) {
            .directory => if (!std.mem.eql(u8, entry.basename, ".lake"))
                walker.enter(b.graph.io, entry) catch |err|
                    std.debug.panic("cannot enter {s}/{s}: {t}", .{ root, entry.path, err }),
            .file => run.addFileInput(b.path(b.fmt("{s}/{s}", .{ root, entry.path }))),
            else => {},
        }
    }
}

fn leanKernelRunsOn(target: std.Target, host: std.Target) bool {
    if (target.os.tag != host.os.tag) return false;
    if (target.cpu.arch == host.cpu.arch) return true;
    return target.os.tag == .windows and target.cpu.arch == .aarch64 and host.cpu.arch == .x86_64;
}

/// Builds both kernels with their own scripts (axiom audit + native smoke +
/// provenance sidecar) into cached outputs and installs them, sidecars
/// included, at `<prefix>/libexec/metacodes` — the layout the executable
/// resolves adjacent kernels from. A kernel the operator already supplies via
/// `METACODES_TEST_<KIND>_KERNEL_PATH` is left to that variable.
fn stageLeanKernels(
    b: *std.Build,
    mode: LeanKernelsMode,
    target: std.Build.ResolvedTarget,
    stage_step: *std.Build.Step,
) StagedLeanKernels {
    if (mode == .off) {
        stage_step.dependOn(&b.addFail("kernels:stage is disabled by -Dlean-kernels=off").step);
        return .{ .unavailable_reason = "disabled by -Dlean-kernels=off" };
    }
    const host = b.graph.host.result;
    const unavailable: ?[]const u8 = if (!leanKernelRunsOn(target.result, host))
        "Lean kernels are native host executables; this build targets another platform"
    else if (findLake(b) == null)
        "no Lean toolchain: set LAKE, put lake on PATH, or install elan (~/.elan/bin/lake)"
    else if (findBash(b) == null)
        "no Git Bash: the kernel scripts need Git for Windows' bash.exe on PATH or beside git (WSL's bash cannot build a Windows kernel)"
    else
        null;
    if (unavailable) |reason| {
        const fail = &b.addFail(b.fmt("kernels:stage: {s}", .{reason})).step;
        stage_step.dependOn(fail);
        if (mode == .auto) return .{ .unavailable_reason = reason };
        // -Dlean-kernels=on: every wired test run that would have needed a
        // staged kernel inherits the failure instead of skipping.
        const env = &b.graph.environ_map;
        return .{
            .kernel = if (env.get("METACODES_TEST_LEAN_KERNEL_PATH") != null) null else .{
                .install_step = fail,
                .installed_path = "",
                .path_variable = "METACODES_TEST_LEAN_KERNEL_PATH",
            },
            .unavailable_reason = reason,
        };
    }
    const lake = findLake(b).?;
    const bash = findBash(b).?;
    const dir: std.Build.InstallDir = .{ .custom = "libexec/metacodes" };
    const exe_suffix = if (target.result.os.tag == .windows) ".exe" else "";
    const kernel_name = b.fmt("metacodes-lean-kernel{s}", .{exe_suffix});

    const kernel = addKernelScript(b, bash, "build lean kernel", "lean-kernel", "scripts/build-lean-kernel.sh", lake);
    const kernel_bin = kernel.addOutputFileArg(kernel_name);
    const kernel_provenance = kernel.addOutputFileArg(b.fmt("{s}.provenance.json", .{kernel_name}));
    const kernel_receipt = kernel.addOutputFileArg(b.fmt("{s}.build-receipt.json", .{kernel_name}));
    addLeanSourceInputs(b, kernel);

    const install_kernel = b.addInstallFileWithDir(kernel_bin, dir, kernel_name);
    const install_provenance = b.addInstallFileWithDir(kernel_provenance, dir, b.fmt("{s}.provenance.json", .{kernel_name}));
    const install_receipt = b.addInstallFileWithDir(kernel_receipt, dir, b.fmt("{s}.build-receipt.json", .{kernel_name}));
    install_kernel.step.dependOn(&install_provenance.step);
    install_kernel.step.dependOn(&install_receipt.step);
    stage_step.dependOn(&install_kernel.step);

    const env = &b.graph.environ_map;
    return .{
        .kernel = if (env.get("METACODES_TEST_LEAN_KERNEL_PATH") != null) null else .{
            .install_step = &install_kernel.step,
            .installed_path = b.getInstallPath(dir, kernel_name),
            .path_variable = "METACODES_TEST_LEAN_KERNEL_PATH",
        },
        .artifacts = .{
            .bin = kernel_bin,
            .provenance = kernel_provenance,
            .receipt = kernel_receipt,
        },
    };
}

const aggregate_test_exclusions = [_][]const u8{
    // Has a dedicated ABI artifact/consumer gate with a different module graph.
    "component/agentcore_abi_test.zig",
    // Dedicated AgentCore ABI DNS-abort L2 test (imports agentcore-abi + agentcore-sdk + metacodes-core).
    "component/agentcore_dns_abort_test.zig",
    // Consumes AgentCore wrapper modules (session_budget/mcp_session/
    // model_skill_tool) through metacodes-core (lib.zig root). The aggregate
    // suite imports cc (main.zig root); one compilation cannot own the same
    // src files under both roots, so this file gets its own module graph.
    "component/tool_dispatcher_metadata_test.zig",
};

fn isListed(list: []const []const u8, path: []const u8) bool {
    for (list) |item| {
        if (std.mem.eql(u8, path, item)) return true;
    }
    return false;
}

fn countAggregateImport(source: []const u8, expected_line: []const u8) usize {
    var count: usize = 0;
    var lines = std.mem.splitScalar(u8, source, '\n');
    while (lines.next()) |line| {
        if (std.mem.eql(u8, std.mem.trim(u8, line, " \t\r"), expected_line)) {
            count = std.math.add(usize, count, 1) catch @panic("integration inventory count overflow");
        }
    }
    return count;
}

const AggregateRoot = struct { dir: []const u8, prefix: []const u8 };

/// Fail during build-graph construction if a new component/integration test
/// is not wired into its aggregate suite. The old one-artifact-per-file graph
/// discovered new files implicitly; aggregation is much faster, but needs this
/// explicit guard so the speedup can never silently reduce coverage.
fn validateAggregateTestInventory(b: *std.Build) void {
    validateSuiteInventory(b, "tests/integration_suite.zig", &.{
        .{ .dir = "tests/component", .prefix = "component" },
        .{ .dir = "tests/integration", .prefix = "integration" },
    }, &aggregate_test_exclusions);
    for (aggregate_test_exclusions) |excluded| {
        const path = b.fmt("tests/{s}", .{excluded});
        const stat = b.build_root.handle.statFile(b.graph.io, path, .{
            .follow_symlinks = false,
        }) catch |err| std.debug.panic("dedicated test exclusion is missing: {s}: {t}", .{ path, err });
        if (stat.kind != .file) std.debug.panic("dedicated test exclusion is not a regular file: {s}", .{path});
    }
}

fn validateSuiteInventory(
    b: *std.Build,
    inventory: []const u8,
    roots: []const AggregateRoot,
    exclusions: []const []const u8,
) void {
    const suite = b.build_root.handle.readFileAlloc(
        b.graph.io,
        inventory,
        b.allocator,
        .limited(1024 * 1024),
    ) catch |err| std.debug.panic("cannot read aggregate test inventory {s}: {t}", .{ inventory, err });

    for (roots) |root| {
        var dir = b.build_root.handle.openDir(b.graph.io, root.dir, .{
            .iterate = true,
            .follow_symlinks = false,
        }) catch |err| std.debug.panic("cannot scan {s}: {t}", .{ root.dir, err });
        defer dir.close(b.graph.io);
        var walker = dir.walk(b.allocator) catch |err|
            std.debug.panic("cannot walk {s}: {t}", .{ root.dir, err });
        defer walker.deinit();

        while (walker.next(b.graph.io) catch |err|
            std.debug.panic("cannot enumerate {s}: {t}", .{ root.dir, err })) |entry|
        {
            const kind = if (entry.kind == .unknown)
                (entry.dir.statFile(b.graph.io, entry.basename, .{ .follow_symlinks = false }) catch |err|
                    std.debug.panic("cannot stat {s}/{s}: {t}", .{ root.dir, entry.path, err })).kind
            else
                entry.kind;
            if (kind != .file or !std.mem.endsWith(u8, entry.basename, "_test.zig")) continue;
            const path = b.fmt("{s}/{s}", .{ root.prefix, entry.path });
            std.mem.replaceScalar(u8, path, '\\', '/');
            const expected_line = b.fmt("_ = @import(\"{s}\");", .{path});
            const occurrences = countAggregateImport(suite, expected_line);
            if (isListed(exclusions, path)) {
                if (occurrences != 0) std.debug.panic(
                    "dedicated test {s} must not also appear in {s}",
                    .{ path, inventory },
                );
            } else if (occurrences != 1) {
                std.debug.panic(
                    "{s} requires exactly one @import for {s}; found {}",
                    .{ inventory, path, occurrences },
                );
            }
        }
    }
}

pub fn agentcoreRustTarget(target: std.Target) ?[]const u8 {
    if (target.os.tag == .windows) {
        if (target.cpu.arch == .x86_64) return switch (target.abi) {
            .msvc => "x86_64-pc-windows-msvc",
            .gnu => "x86_64-pc-windows-gnu",
            else => null,
        };
        if (target.cpu.arch == .aarch64) return switch (target.abi) {
            .msvc => "aarch64-pc-windows-msvc",
            .gnu => "aarch64-pc-windows-gnullvm",
            else => null,
        };
    }
    if (target.cpu.arch == .x86_64 and target.os.tag == .linux and target.abi == .gnu)
        return "x86_64-unknown-linux-gnu";
    if (target.cpu.arch == .aarch64 and target.os.tag == .linux and target.abi == .gnu)
        return "aarch64-unknown-linux-gnu";
    if (target.cpu.arch == .x86_64 and target.os.tag == .macos) return "x86_64-apple-darwin";
    if (target.cpu.arch == .aarch64 and target.os.tag == .macos) return "aarch64-apple-darwin";
    return null;
}

const AgentCoreAbiModuleOptions = struct {
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.OptimizeMode,
    strip: bool,
    types_mod: *std.Build.Module,
    protocol_mod: *std.Build.Module,
};

/// Create a fresh AgentCore ABI module for one artifact policy. Tests and the
/// distributable library deliberately use distinct module instances: strip is
/// a delivery concern and must never leak into in-tree test executables.
pub fn createAgentCoreAbiModule(b: *std.Build, options: AgentCoreAbiModuleOptions) *std.Build.Module {
    const mod = b.createModule(.{
        .root_source_file = b.path("packages/agentcore/abi_v1.zig"),
        .target = options.target,
        .optimize = options.optimize,
        .strip = options.strip,
        .link_libc = true,
    });
    addHl(b, mod);
    addAgentCorePackages(b, mod);
    mod.addImport("metask_agentcore_types", options.types_mod);
    mod.addImport("metask_agentcore_protocol", options.protocol_mod);
    const abi_options = b.addOptions();
    abi_options.addOption(bool, "export_entry", true);
    mod.addOptions("agentcore_abi_options", abi_options);
    if (options.target.result.os.tag == .windows)
        mod.linkSystemLibrary("advapi32", .{ .use_pkg_config = .no });
    if (options.target.result.os.tag == .windows and options.target.result.abi == .msvc)
        mod.addCSourceFile(.{ .file = b.path("packages/agentcore/windows_msvc_crt_shims.c"), .flags = &.{"-std=c11"} });
    if (options.target.result.os.tag == .windows and options.target.result.abi == .gnu)
        mod.addCSourceFile(.{ .file = b.path("packages/agentcore/windows_gnu_crt_shims.c"), .flags = &.{"-std=c11"} });
    return mod;
}

/// src/lib.zig, the whole metacodes-core graph. Its suite compiles every
/// declaration (`refAllDecls`), so a green build also proves that the library
/// never reaches the UI layer.
fn createCoreModule(
    b: *std.Build,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.OptimizeMode,
) *std.Build.Module {
    const mod = b.createModule(.{
        .root_source_file = b.path("src/lib.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addHl(b, mod);
    addPackages(b, mod, false);
    return mod;
}

fn createIntegrationModule(
    b: *std.Build,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.OptimizeMode,
    harness: *std.Build.Module,
    support: *std.Build.Module,
    implementation: *std.Build.Module,
    mock_mcp_server: std.Build.LazyPath,
) *std.Build.Module {
    const mod = b.createModule(.{
        .root_source_file = b.path("tests/integration_suite.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    const options = b.addOptions();
    options.addOptionPath("mock_mcp_server", mock_mcp_server);
    options.addOptionPath("mock_mcp_http_script", b.path("tests/_harness/mock_mcp_http_server.py"));
    options.addOptionPath("mock_mcp_auth_script", b.path("tests/_harness/mock_mcp_auth_server.py"));
    mod.addOptions("integration_options", options);
    mod.addImport("harness", harness);
    mod.addImport("test_core", support);
    mod.addImport("metacodes-core", implementation);
    addPlatform(b, mod);
    return mod;
}

/// The complete metacodes-core suite as one test executable whose tests
/// scripts/sharded_test_runner.zig partitions deterministically. `test:lib`
/// builds it at the invocation's -Doptimize and `gate:pr` at ReleaseSafe; both
/// come from here, so at equal optimize they are one compilation.
fn addCoreSuite(
    b: *std.Build,
    name: []const u8,
    root_module: *std.Build.Module,
    tfilter: ?[]const u8,
) *std.Build.Step.Compile {
    return b.addTest(.{
        .name = name,
        .root_module = root_module,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        .test_runner = .{
            .path = b.path("scripts/sharded_test_runner.zig"),
            .mode = .simple,
        },
    });
}

fn packageTestModule(
    b: *std.Build,
    index: usize,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.OptimizeMode,
) *std.Build.Module {
    const mod = b.createModule(.{
        .root_source_file = packageRoot(b, index),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    const modules = packageModules(b, false);
    wirePackageFile(b, mod, index, modules[0..index], false);
    return mod;
}

const CoreSuite = struct {
    compile: *std.Build.Step.Compile,
    shards: u8,
    isolated_home: bool = false,
};

fn resolvesStateRoot(package: []const u8) bool {
    return std.mem.eql(u8, package, "session");
}

/// The core suite is one test executable per lower package, rooted at the
/// package's own module, plus `src/lib.zig`: a test only runs in the module
/// that owns its file. `coding` holds most of the tests and takes the shards.
fn addCoreSuites(
    b: *std.Build,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.OptimizeMode,
    facade: *std.Build.Module,
    tfilter: ?[]const u8,
    shards: u8,
) [lower_packages.len + 1]CoreSuite {
    var suites: [lower_packages.len + 1]CoreSuite = undefined;
    for (lower_packages, 0..) |name, index| {
        suites[index] = .{
            .compile = addCoreSuite(b, b.fmt("metacodes-{s}-test", .{name}), packageTestModule(b, index, target, optimize), tfilter),
            .shards = if (std.mem.eql(u8, name, "coding")) shards else 1,
            .isolated_home = resolvesStateRoot(name),
        };
    }
    suites[lower_packages.len] = .{ .compile = addCoreSuite(b, "metacodes-core-test", facade, tfilter), .shards = 1 };
    return suites;
}

const StagedMockLsp = struct {
    install_step: *std.Build.Step,
    installed_path: []const u8,
};

fn wireMockLspTestInput(run: *std.Build.Step.Run, staged: StagedMockLsp) void {
    run.step.dependOn(staged.install_step);
    run.setEnvironmentVariable("METACODES_TEST_MOCK_LSP_BIN", staged.installed_path);
}

fn addCoreSuitesRun(
    b: *std.Build,
    name: []const u8,
    suites: []const CoreSuite,
    reporter: *std.Build.Step.Compile,
    lean_kernels: StagedLeanKernels,
    mock_lsp: StagedMockLsp,
) *std.Build.Step {
    const step = b.allocator.create(std.Build.Step) catch @panic("OOM");
    step.* = .init(.{ .id = .custom, .name = name, .owner = b });
    for (suites) |suite| step.dependOn(addCoreSuiteRun(b, suite, reporter, lean_kernels, mock_lsp));
    return step;
}

/// Runs `suite` as `shards` processes that each execute only their own
/// partition. The returned step is the reporter, which accepts the captured
/// reports only when together they cover exactly the compiled test inventory.
fn addCoreSuiteRun(
    b: *std.Build,
    core_suite: CoreSuite,
    reporter: *std.Build.Step.Compile,
    lean_kernels: StagedLeanKernels,
    mock_lsp: StagedMockLsp,
) *std.Build.Step {
    const suite = core_suite.compile;
    const shards = core_suite.shards;
    const reports = b.allocator.alloc(std.Build.LazyPath, shards) catch @panic("OOM");
    for (reports, 0..) |*report, shard_index| {
        const run_shard = addTestRunArtifact(b, suite);
        if (core_suite.isolated_home) agentcore.isolateHome(run_shard, b.fmt("{s}-{t}-shard-{}", .{ suite.name, suite.root_module.optimize.?, shard_index }));
        // captureStdOut would otherwise make the Run step cacheable. A test
        // gate must execute on every invocation; cached reports are evidence
        // from an earlier repository/environment state, not current feedback.
        run_shard.has_side_effects = true;
        run_shard.setEnvironmentVariable("METACODES_TEST_SHARD_COUNT", b.fmt("{}", .{shards}));
        run_shard.setEnvironmentVariable("METACODES_TEST_SHARD_INDEX", b.fmt("{}", .{shard_index}));
        run_shard.expectExitCode(0);
        wireLeanKernelTestInputs(run_shard, lean_kernels);
        if (std.mem.eql(u8, suite.name, "metacodes-lsp-test")) wireMockLspTestInput(run_shard, mock_lsp);
        report.* = run_shard.captureStdOut(.{
            .basename = b.fmt("{s}-shard-{}.txt", .{ suite.name, shard_index }),
        });
    }
    const run_reporter = b.addRunArtifact(reporter);
    for (reports) |report| run_reporter.addFileArg(report);
    return &run_reporter.step;
}

pub fn needsCoffTlsDataSections(target: std.Target) bool {
    return target.os.tag == .windows and target.cpu.arch == .aarch64 and target.abi == .msvc;
}

pub fn build(b: *std.Build) void {
    b.graph.io = spawn_serial.serialized(b.graph.io);
    validateAggregateTestInventory(b);
    // The System-One advisor is on only where a service is named (#474: the CLI
    // no longer takes a built-in one), and a developer's shell may name one.
    // Every step this build runs — test binaries, the product they spawn, the
    // Python suites — must not consult it: its answers would steer recall from
    // a machine outside the test, and the test's state would leave it. Run
    // steps without their own environment use this map, and
    // setEnvironmentVariable starts from a copy of it, so one entry covers
    // all; set before any step copies it.
    // `off`, not an empty value: Windows cannot be relied on to pass one.
    b.graph.environ_map.put("METACODES_JEV_URL", "off") catch @panic("OOM");
    // Tests isolate the product with a temporary HOME, but `CODEX_HOME` names
    // an absolute directory that a temporary HOME does not move: left in place,
    // every App a test builds would load the developer's Codex Skills and start
    // the MCP servers in its config.toml (doc/SKILLS_AND_MCP.md).
    _ = b.graph.environ_map.orderedRemove("CODEX_HOME");
    const target = b.standardTargetOptions(.{
        .default_target = if (b.graph.host.result.os.tag == .windows)
            .{ .os_tag = .windows, .abi = .msvc }
        else
            .{},
    });
    const target_was_explicit = b.user_input_options.contains("target");
    const optimize = b.standardOptimizeOption(.{});
    g_lean_kernel_sha256 = b.option([]const u8, "lean-kernel-sha256", "SHA-256 of the adjacent Lean governance kernel");
    if (g_lean_kernel_sha256) |value| if (!isLowerSha256(value))
        @panic("-Dlean-kernel-sha256 must be 64 lowercase hex characters");
    // TinyKG source remains outside the Metacodes graph. Normal builds select a
    // checked-in, manifest-pinned target binary. A maintainer may override it
    // with an absolute path plus digest. Native staging validates version and a
    // fresh store; cross staging validates digest, format, arch, and version bytes.
    const tinykg_input = tinyKgBinaryInput(b, target.result);
    const tfilter = b.option([]const u8, "tfilter", "test filter");
    const lib_test_shards = b.option(u8, "lib-test-shards", "Parallel metacodes-core test shards (1-64)") orelse 4;
    if (lib_test_shards == 0 or lib_test_shards > 64) @panic("-Dlib-test-shards must be between 1 and 64");
    const integration_test_shards = b.option(u8, "integration-test-shards", "Parallel component/integration test shards (1-64)") orelse 8;
    if (integration_test_shards == 0 or integration_test_shards > 64) @panic("-Dintegration-test-shards must be between 1 and 64");
    const agentcore_strip = b.option(bool, "agentcore-strip", "Strip AgentCore library debug information") orelse (optimize != .Debug);

    // A small trusted executor opens native tool files inside the platform
    // sandbox and passes the resulting fd back. Library hosts receive the
    // same helper in their bundle; neither path depends on Python or PATH.
    const sandbox_helper_step = b.step("sandbox:helper", "Build and install the native filesystem sandbox helper (Linux and macOS)");
    const sandbox_helper_exe: ?*std.Build.Step.Compile = if (shipsSandboxHelper(target.result)) helper: {
        const sandbox_helper_mod = b.createModule(.{
            .root_source_file = b.path("packages/guard/src/sandbox_helper_root.zig"),
            .target = target,
            .optimize = .ReleaseSafe,
            .link_libc = true,
            .strip = true,
        });
        addPackageFileImports(b, sandbox_helper_mod, "guard");
        const exe_helper = b.addExecutable(.{
            .name = "metacodes-fs-helper",
            .root_module = sandbox_helper_mod,
        });
        const install_sandbox_helper = b.addInstallArtifact(exe_helper, .{ .pdb_dir = .disabled });
        g_sandbox_helper_install = &install_sandbox_helper.step;
        g_sandbox_helper_path = b.getInstallPath(.bin, exe_helper.out_filename);
        sandbox_helper_step.dependOn(&install_sandbox_helper.step);
        break :helper exe_helper;
    } else helper: {
        sandbox_helper_step.dependOn(&b.addFail("the filesystem sandbox helper is built only for Linux and macOS").step);
        break :helper null;
    };

    var staged_tinykg: ?StagedTinyKg = null;
    var staged_tinykgd: ?StagedTinyKgd = null;
    const tinykg_stage_step = b.step("tinykg:stage", "Validate and install the selected TinyKG binary");
    switch (tinykg_input) {
        .disabled => tinykg_stage_step.dependOn(&b.addFail(
            "tinykg:stage is disabled by -Dtinykg-bundled=false or legacy -Dtinykg=false",
        ).step),
        .unavailable => tinykg_stage_step.dependOn(&b.addFail(
            "the checked-in TinyKG bundle does not support this target; use a native explicit -Dtinykg-bin/-Dtinykg-sha256 override",
        ).step),
        .bundled => |input| {
            const python = if (@import("builtin").os.tag == .windows) "python" else "python3";
            const stage = b.addSystemCommand(&.{python});
            stage.addFileArg(b.path("scripts/stage_tinykg_binary.py"));
            stage.addArgs(&.{ "bundled", "--binary" });
            stage.addFileArg(b.path(input.path));
            stage.addArgs(&.{"--manifest"});
            stage.addFileArg(b.path("vendor/tinykg/manifest.json"));
            stage.addArgs(&.{
                "--bundle-key",
                input.key,
                "--expected-sha256",
                input.sha256,
                "--target-family",
                input.target_family,
            });
            const host_bundle = bundledTinyKgForTarget(b, b.graph.host.result, "cli");
            if (host_bundle != null and std.mem.eql(u8, host_bundle.?.key, input.key)) {
                stage.addArg("--runtime-probe");
            }
            stage.addArgs(&.{"--contract"});
            stage.addFileArg(b.path("deps/tinykg.json"));
            stage.addArgs(&.{
                "--target",
                target.result.zigTriple(b.allocator) catch @panic("OOM"),
                "--output",
            });
            const bin_name = if (target.result.os.tag == .windows) "tinykg.exe" else "tinykg";
            const staged_binary = stage.addOutputFileArg(bin_name);
            stage.addArg("--receipt");
            const staged_receipt = stage.addOutputFileArg("tinykg.provenance.json");
            agentcore.isolatePortableStagingHome(stage, "tinykg-stage");
            const install_binary = b.addInstallFileWithDir(
                staged_binary,
                .{ .custom = "vendor/tinykg" },
                bin_name,
            );
            const install_receipt = b.addInstallFileWithDir(
                staged_receipt,
                .{ .custom = "vendor/tinykg" },
                "tinykg.provenance.json",
            );
            tinykg_stage_step.dependOn(&install_binary.step);
            tinykg_stage_step.dependOn(&install_receipt.step);
            staged_tinykg = .{
                .install_step = &install_binary.step,
                .artifact = staged_binary,
                .receipt = staged_receipt,
                .installed_path = b.getInstallPath(.{ .custom = "vendor/tinykg" }, bin_name),
                .source_sha256 = input.sha256,
            };
            if (bundledTinyKgForTarget(b, target.result, "daemon")) |daemon| {
                const daemon_stage = b.addSystemCommand(&.{python});
                daemon_stage.addFileArg(b.path("scripts/stage_tinykg_binary.py"));
                daemon_stage.addArgs(&.{ "bundled", "--binary" });
                const daemon_path = b.path(daemon.path);
                daemon_stage.addFileArg(daemon_path);
                daemon_stage.addArgs(&.{"--manifest"});
                daemon_stage.addFileArg(b.path("vendor/tinykg/manifest.json"));
                daemon_stage.addArgs(&.{ "--bundle-key", daemon.key, "--expected-sha256", daemon.sha256, "--target-family", daemon.target_family, "--role", "daemon" });
                if (bundledTinyKgForTarget(b, b.graph.host.result, "daemon")) |host_daemon| if (std.mem.eql(u8, host_daemon.key, daemon.key)) daemon_stage.addArg("--runtime-probe");
                daemon_stage.addArg("--contract");
                daemon_stage.addFileArg(b.path("deps/tinykg.json"));
                daemon_stage.addArgs(&.{ "--target", target.result.zigTriple(b.allocator) catch @panic("OOM"), "--output" });
                const daemon_name = if (target.result.os.tag == .windows) "tinykgd.exe" else "tinykgd";
                const staged_daemon = daemon_stage.addOutputFileArg(daemon_name);
                daemon_stage.addArg("--receipt");
                const staged_daemon_receipt = daemon_stage.addOutputFileArg("tinykgd.provenance.json");
                agentcore.isolatePortableStagingHome(daemon_stage, "tinykgd-stage");
                const install_daemon = b.addInstallFileWithDir(staged_daemon, .{ .custom = "vendor/tinykg" }, daemon_name);
                const install_daemon_receipt = b.addInstallFileWithDir(staged_daemon_receipt, .{ .custom = "vendor/tinykg" }, "tinykgd.provenance.json");
                // Not part of the default (development) install step; the
                // release layout ships it (`release:stage`, manifest v2), and
                // `tinykg:stage` plus the test wiring stage it everywhere else.
                tinykg_stage_step.dependOn(&install_daemon.step);
                tinykg_stage_step.dependOn(&install_daemon_receipt.step);
                staged_tinykgd = .{ .install_step = &install_daemon.step, .receipt_install_step = &install_daemon_receipt.step, .artifact = staged_daemon, .receipt = staged_daemon_receipt, .installed_path = b.getInstallPath(.{ .custom = "vendor/tinykg" }, daemon_name), .source_sha256 = daemon.sha256 };
            }
        },
        .explicit => |input| {
            if (target.result.os.tag != b.graph.host.result.os.tag or
                target.result.cpu.arch != b.graph.host.result.cpu.arch or
                target.result.abi != b.graph.host.result.abi)
            {
                @panic("a TinyKG binary can only be staged on its native target runner");
            }
            const python = if (@import("builtin").os.tag == .windows) "python" else "python3";
            const stage = b.addSystemCommand(&.{python});
            stage.addFileArg(b.path("scripts/stage_tinykg_binary.py"));
            stage.addArgs(&.{ "explicit", "--binary" });
            stage.addFileArg(.{ .cwd_relative = input.path });
            stage.addArgs(&.{ "--expected-sha256", input.sha256, "--contract" });
            stage.addFileArg(b.path("deps/tinykg.json"));
            stage.addArgs(&.{
                "--target",
                target.result.zigTriple(b.allocator) catch @panic("OOM"),
                "--output",
            });
            const bin_name = if (target.result.os.tag == .windows) "tinykg.exe" else "tinykg";
            const staged_binary = stage.addOutputFileArg(bin_name);
            stage.addArg("--receipt");
            const staged_receipt = stage.addOutputFileArg("tinykg.provenance.json");
            agentcore.isolatePortableStagingHome(stage, "tinykg-stage");
            const install_binary = b.addInstallFileWithDir(
                staged_binary,
                .{ .custom = "vendor/tinykg" },
                bin_name,
            );
            const install_receipt = b.addInstallFileWithDir(
                staged_receipt,
                .{ .custom = "vendor/tinykg" },
                "tinykg.provenance.json",
            );
            tinykg_stage_step.dependOn(&install_binary.step);
            tinykg_stage_step.dependOn(&install_receipt.step);
            staged_tinykg = .{
                .install_step = &install_binary.step,
                .artifact = staged_binary,
                .receipt = staged_receipt,
                .installed_path = b.getInstallPath(.{ .custom = "vendor/tinykg" }, bin_name),
                .source_sha256 = input.sha256,
            };
        },
    }

    // The TinyKG service an embedding Host names in
    // `RuntimeSettingsV1.kg_service_executable`. It finds tinykg and tinykgd in
    // the `vendor/tinykg` that `tinykg:stage` installs beside its `bin`.
    const kgd_mod = b.createModule(.{
        .root_source_file = b.path("packages/coding/src/kgd_main.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
        .strip = agentcore_strip,
    });
    addPackageFileImports(b, kgd_mod, "coding");
    const kgd_exe = b.addExecutable(.{ .name = "metacodes-kgd", .root_module = kgd_mod });
    kgd_exe.link_data_sections = needsCoffTlsDataSections(target.result);
    const install_kgd = b.addInstallArtifact(kgd_exe, .{ .pdb_dir = .disabled });
    const kgd_step = b.step("kgd", "Build metacodes-kgd, the TinyKG service a Host can start, and stage TinyKG beside it");
    kgd_step.dependOn(&install_kgd.step);
    kgd_step.dependOn(tinykg_stage_step);

    // ── Lean governance kernels (scripts/install.sh, kernel-gated tests) ───
    // Built from this checkout's own control-plane/lean, so an install and the
    // kernels it runs are always the same version. The release layout still
    // ships none (release/LAYOUT.md); `kernels:stage` is what scripts/install.sh
    // and the test steps below use.
    const lean_kernels_mode = b.option(
        LeanKernelsMode,
        "lean-kernels",
        "Build and install the Lean governance kernels for tests and scripts/install.sh: auto (when lake is found, default), on (fail without lake), off",
    ) orelse .auto;
    const kernels_stage_step = b.step(
        "kernels:stage",
        "Build both Lean kernels from this checkout and install them into <prefix>/libexec/metacodes",
    );
    const staged_lean_kernels = stageLeanKernels(b, lean_kernels_mode, target, kernels_stage_step);

    const ripgrep_bundle = ripgrepBundleInfo(b, target.result);
    const release_docs_step = release.add(b);
    const test_core_mod = b.createModule(.{
        .root_source_file = b.path("tests/helpers/test_core.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, addInternal(b, test_core_mod, false));
    const test_harness_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/mock_sse_server.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, test_harness_mod); // harness socket 层走 platform/net(POSIX+Winsock 双后端)
    // mock MCP server 二进制：测试专用，只装这个 artifact 即可运行 aggregate
    // integration；测试不应依赖全局 install step，否则会顺带冷编译 release/debug/replay。
    const mock_mcp_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/mock_mcp_server.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, mock_mcp_mod);
    // Keep the calibrated MCP fixture byte-identical. The MSVC helper
    // needs the same POSIX CRT aliases as the native SDK.
    if (target.result.os.tag == .windows and target.result.abi == .msvc) {
        mock_mcp_mod.addCSourceFile(.{ .file = b.path("packages/agentcore/windows_msvc_crt_shims.c"), .flags = &.{"-std=c11"} });
    }
    const mock_mcp_exe = b.addExecutable(.{
        .name = "mock_mcp_server",
        .root_module = mock_mcp_mod,
    });
    mock_mcp_exe.link_data_sections = needsCoffTlsDataSections(target.result);
    const install_mock_mcp = b.addInstallArtifact(mock_mcp_exe, .{});

    const mock_lsp_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/mock_lsp_server.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, mock_lsp_mod);
    const mock_lsp_exe = b.addExecutable(.{
        .name = "mock_lsp_server",
        .root_module = mock_lsp_mod,
    });
    const install_mock_lsp = b.addInstallArtifact(mock_lsp_exe, .{});
    const staged_mock_lsp: StagedMockLsp = .{
        .install_step = &install_mock_lsp.step,
        .installed_path = b.getInstallPath(.bin, mock_lsp_exe.out_filename),
    };

    // selfexe_probe 二进制:相邻产物解析的进程级探针(adjacent_symlink_test 把它复制成
    // <prefix>/bin/metacodes 后经 symlink 启动)。只链 platform + toolchain,不拖整个 app 图。
    const toolchain_probe_mod = b.createModule(.{
        .root_source_file = b.path("packages/base/src/util/toolchain.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, toolchain_probe_mod);
    const selfexe_probe_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/selfexe_probe.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, selfexe_probe_mod);
    selfexe_probe_mod.addImport("toolchain", toolchain_probe_mod);
    const selfexe_probe_exe = b.addExecutable(.{
        .name = "selfexe_probe",
        .root_module = selfexe_probe_mod,
    });
    const install_selfexe_probe = b.addInstallArtifact(selfexe_probe_exe, .{});

    const handover_probe_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/handover_probe.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, handover_probe_mod);
    const handover_probe_exe = b.addExecutable(.{
        .name = "handover_probe",
        .root_module = handover_probe_mod,
    });
    const install_handover_probe = b.addInstallArtifact(handover_probe_exe, .{});

    const threaded_io_sigio_probe_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/threaded_io_sigio_probe.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, threaded_io_sigio_probe_mod);
    const threaded_io_sigio_probe_exe = b.addExecutable(.{
        .name = "threaded_io_sigio_probe",
        .root_module = threaded_io_sigio_probe_mod,
    });
    const install_threaded_io_sigio_probe = b.addInstallArtifact(threaded_io_sigio_probe_exe, .{});

    // replay_server 二进制(Stage 7):从 cassette 起 mock,供 e2e replay。测试专用。
    // 三端可编:曾经的三个 Windows blocker 已清(socket server→platform/net、
    // args→iterateAllocator、cassette 文件 IO→pfs)。
    const replay_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/replay_server.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    replay_mod.addImport("harness", test_harness_mod); // 共享模块(perf,见上)
    const replay_cassette_mod = b.createModule(.{
        .root_source_file = b.path("tests/_harness/cassette.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPlatform(b, replay_cassette_mod); // 文件 IO 走 pfs
    replay_mod.addImport("cassette", replay_cassette_mod);
    addPlatform(b, replay_mod); // stdout/stderr 走可移植 pfs
    const replay_exe = b.addExecutable(.{
        .name = "replay_server",
        .root_module = replay_mod,
    });
    const install_replay = b.addInstallArtifact(replay_exe, .{});
    const test_harness_step = b.step("test:harness", "Install the test harness binaries: mock_mcp_server, replay_server, selfexe_probe and handover_probe");
    test_harness_step.dependOn(&install_mock_mcp.step);
    test_harness_step.dependOn(&install_mock_lsp.step);
    test_harness_step.dependOn(&install_replay.step);
    test_harness_step.dependOn(&install_selfexe_probe.step);
    test_harness_step.dependOn(&install_handover_probe.step);
    test_harness_step.dependOn(&install_threaded_io_sigio_probe.step);

    // ── metacodes-core 可复用库 module(root=src/lib.zig,UI 图不可达)──────────
    // 供其他 Zig 项目经 build.zig.zon 依赖 `@import("metacodes-core")`。
    // 经 tools/* 用 highlight-zig 高亮 module → 必须 addHl。
    const core_mod = b.addModule("metacodes-core", .{
        .root_source_file = b.path("src/lib.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addHl(b, core_mod);
    addPackages(b, core_mod, false);

    // HTTP status is an open wire value. This host-native syntax gate keeps the
    // std.http.Status interpretation authority in packages/ai/src/api/http_status.zig.
    const http_status_gate_mod = b.createModule(.{
        .root_source_file = b.path("scripts/http_status_boundary_gate.zig"),
        .target = b.graph.host,
        .optimize = .ReleaseSafe,
    });
    const http_status_gate_exe = b.addExecutable(.{
        .name = "http-status-boundary-gate",
        .root_module = http_status_gate_mod,
    });
    const http_status_gate_run = b.addRunArtifact(http_status_gate_exe);
    http_status_gate_run.setCwd(b.path("."));
    http_status_gate_run.addArg(".");
    agentcore.isolateHome(http_status_gate_run, "http-status-boundary-gate");
    const http_status_gate_unit = addRecordedTest(b, .{
        .name = "http-status-boundary-gate-unit",
        .root_module = http_status_gate_mod,
    });
    const http_status_gate_step = b.step(
        "http-status:gate",
        "Enforce the unique HTTP response status boundary",
    );
    http_status_gate_step.dependOn(&http_status_gate_run.step);
    const http_status_gate_unit_run = addTestRunArtifact(b, http_status_gate_unit);
    agentcore.isolateHome(http_status_gate_unit_run, "http-status-boundary-gate-unit");
    http_status_gate_step.dependOn(&http_status_gate_unit_run.step);

    const agentcore_outputs = agentcore.add(b, .{
        .target = target,
        .target_was_explicit = target_was_explicit,
        .optimize = optimize,
        .tfilter = tfilter,
        .agentcore_strip = agentcore_strip,
        .core_mod = core_mod,
        .test_harness_mod = test_harness_mod,
        .test_core_mod = test_core_mod,
        .tinykg_stage_step = tinykg_stage_step,
        .sandbox_helper_exe = sandbox_helper_exe,
        .kgd_exe = kgd_exe,
        .tinykg = staged_tinykg,
        .tinykgd = staged_tinykgd,
        .http_status_gate_step = http_status_gate_step,
    });
    const agentcore_abi_test_mod = agentcore_outputs.agentcore_abi_test_mod;
    const agentcore_sdk_mod = agentcore_outputs.agentcore_sdk_mod;
    const agentcore_package_test_step = agentcore_outputs.agentcore_package_test_step;
    const agentcore_shared_lib = agentcore_outputs.agentcore_shared_lib;
    const install_agentcore_sources = agentcore_outputs.install_agentcore_sources;
    const agentcore_install_root_abs = agentcore_outputs.agentcore_install_root_abs;
    const agentcore_gate_step = agentcore_outputs.agentcore_gate_step;
    const agentcore_archive_test_cmd = agentcore_outputs.agentcore_archive_test_cmd;

    // test:lib —— 编译库全图(refAllDeclsRecursive),绿即证库与 UI 物理隔离。
    const core_test_mod = createCoreModule(b, target, optimize);
    const core_suites = addCoreSuites(b, target, optimize, core_test_mod, tfilter, lib_test_shards);
    const core_shard_reporter = b.addExecutable(.{
        .name = "metacodes-core-shard-reporter",
        .root_module = b.createModule(.{
            .root_source_file = b.path("scripts/sharded_test_reporter.zig"),
            .target = b.graph.host,
            .optimize = .ReleaseSafe,
        }),
    });
    const core_test_step = b.step("test:lib", "Run the complete metacodes-core suite in checked deterministic shards");
    core_test_step.dependOn(addCoreSuitesRun(b, "core suites", &core_suites, core_shard_reporter, staged_lean_kernels, staged_mock_lsp));

    const core_test_monolithic_step = b.step("test:lib-monolithic", "Run the complete metacodes-core suite with one diagnostic process per package");
    for (core_suites) |suite| {
        const core_monolithic_run = addTestRunArtifact(b, suite.compile);
        if (suite.isolated_home) agentcore.isolateHome(core_monolithic_run, b.fmt("{s}-monolithic", .{suite.compile.name}));
        core_monolithic_run.setEnvironmentVariable("METACODES_TEST_SHARD_COUNT", "1");
        core_monolithic_run.setEnvironmentVariable("METACODES_TEST_SHARD_INDEX", "0");
        wireLeanKernelTestInputs(core_monolithic_run, staged_lean_kernels);
        if (std.mem.eql(u8, suite.compile.name, "metacodes-lsp-test")) wireMockLspTestInput(core_monolithic_run, staged_mock_lsp);
        core_test_monolithic_step.dependOn(&core_monolithic_run.step);
    }

    const shard_runner_module = b.createModule(.{
        .root_source_file = b.path("scripts/sharded_test_runner.zig"),
        .target = b.graph.host,
        .optimize = .ReleaseSafe,
    });
    addPlatform(b, shard_runner_module);
    const shard_runner_tests = b.addTest(.{
        .root_module = shard_runner_module,
    });
    const shard_reporter_tests = addRecordedTest(b, .{
        .root_module = b.createModule(.{
            .root_source_file = b.path("scripts/sharded_test_reporter.zig"),
            .target = b.graph.host,
            .optimize = .ReleaseSafe,
        }),
    });
    const core_shard_harness_step = b.step("test:lib-shard-harness", "Test core shard partition and aggregate fail-closed checks");
    const shard_runner_run = b.addRunArtifact(shard_runner_tests);
    scrubTestGitEnv(shard_runner_run);
    core_shard_harness_step.dependOn(&shard_runner_run.step);
    core_shard_harness_step.dependOn(&addTestRunArtifact(b, shard_reporter_tests).step);

    // Diagnostic companion to test:lib. It runs the identical test graph and
    // semantics, but emits per-test timings plus slow-test buckets/top-N so
    // performance work is driven by evidence instead of guessed timeouts.
    const core_test_times_step = b.step("test:lib-times", "Run metacodes-core tests with per-test timing diagnostics");
    for (core_suites) |suite| {
        const core_timed_test = b.addTest(.{
            .name = b.fmt("{s}-times", .{suite.compile.name}),
            .root_module = suite.compile.root_module,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
            .test_runner = .{
                .path = b.path("scripts/time_test_runner.zig"),
                .mode = .simple,
            },
        });
        const core_timed_run = addTestRunArtifact(b, core_timed_test);
        if (suite.isolated_home) agentcore.isolateHome(core_timed_run, core_timed_test.name);
        wireLeanKernelTestInputs(core_timed_run, staged_lean_kernels);
        if (std.mem.eql(u8, suite.compile.name, "metacodes-lsp-test")) wireMockLspTestInput(core_timed_run, staged_mock_lsp);
        core_test_times_step.dependOn(&core_timed_run.step);
    }
    core_test_step.dependOn(http_status_gate_step);

    // test:mcp —— #405: the shared MCP client alone, with no CLI, AgentCore or
    // AgentLoop in its graph. Same shape and reason as test:provider below; its
    // tests also run in the main suites, this is the proof of independence.
    const mcp_test_mod = b.createModule(.{
        .root_source_file = b.path("packages/coding/src/mcp_test_root.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPackageFileImports(b, mcp_test_mod, "coding");
    const mcp_test = addRecordedTest(b, .{
        .name = "mcp-test",
        .root_module = mcp_test_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    const mcp_test_step = b.step("test:mcp", "Test the shared MCP client in isolation (#405)");
    mcp_test_step.dependOn(&addTestRunArtifact(b, mcp_test).step);

    // test:provider —— issue #16 provider offer kernel, in isolation.
    // Compiles the subsystem from a narrow root, which proves it *builds*
    // standalone. It does not enforce the import boundary — the module root is
    // `src/`, so any file under it is importable — that is
    // `subsystem:boundary`'s job. `test` runs it: left to be run by hand, this
    // root and the picker's came to compile the whole application, then
    // stopped compiling, and nothing noticed. It is also the only root that
    // reaches `provider/capability_matrix_test.zig`.
    const provider_test_mod = b.createModule(.{
        .root_source_file = b.path("packages/ai/src/provider_test_root.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    addPackageFileImports(b, provider_test_mod, "ai");
    const provider_test = addRecordedTest(b, .{ .name = "provider-test", .root_module = provider_test_mod });
    const provider_test_step = b.step("test:provider", "Test the provider offer kernel in isolation (issue #16)");
    provider_test_step.dependOn(&addTestRunArtifact(b, provider_test).step);

    // subsystem:boundary —— the provider kernel and the MCP client
    // may import only what their doc comments say, and so may every file they
    // reach; nothing metacodes-core reaches from `src/lib.zig` may import the
    // application side beyond a baseline that only shrinks (#448), and no
    // file under `apps/cli/src/daemon/` or `apps/cli/src/web/` may import the AgentLoop beyond
    // another such baseline (#445). The
    // compile-from-a-narrow-root gates and `test:lib` cannot enforce it: their
    // module root is `src/`, so any file under it is importable, and lazy
    // analysis skips imports in code nothing calls. This checks the rule where
    // the rule lives, in the source.
    const subsystem_boundary_mod = b.createModule(.{
        .root_source_file = b.path("scripts/subsystem_boundary_gate.zig"),
        .target = b.graph.host,
        .optimize = .ReleaseSafe,
    });
    const subsystem_boundary_exe = b.addExecutable(.{
        .name = "subsystem-boundary-gate",
        .root_module = subsystem_boundary_mod,
    });
    const subsystem_boundary_run = b.addRunArtifact(subsystem_boundary_exe);
    subsystem_boundary_run.setCwd(b.path("."));
    subsystem_boundary_run.addArg(".");
    const subsystem_boundary_unit = addRecordedTest(b, .{
        .name = "subsystem-boundary-gate-unit",
        .root_module = subsystem_boundary_mod,
    });
    const subsystem_boundary_step = b.step(
        "subsystem:boundary",
        "Enforce the provider, MCP client, metacodes-core and host import boundaries (#16, #405, #445, #448)",
    );
    subsystem_boundary_step.dependOn(&subsystem_boundary_run.step);
    subsystem_boundary_step.dependOn(&addTestRunArtifact(b, subsystem_boundary_unit).step);

    // test:platform —— 可移植抽象层(sync/process/fs/signal/rng/paths)。platform 成独立命名模块后
    // 其测试不再聚合进 cc-test，故独立入口，并由 `test` 依赖。fork 真子进程的测试需
    // METACODES_PROC_TEST=1,`test` 里不设 —— 并行的 build runner 下 fork 会崩(见 process.zig
    // `procSpawnTestsEnabled`);它们由 CI 的 "Native platform modules" 用独立 `zig test` 跑。
    const platform_test_mod = b.createModule(.{
        .root_source_file = b.path("packages/base/src/platform/platform.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    const platform_test = addRecordedTest(b, .{ .name = "platform-test", .root_module = platform_test_mod });
    const platform_test_step = b.step("test:platform", "Test the portable platform abstraction layer");
    const platform_test_run = addTestRunArtifact(b, platform_test);
    platform_test_step.dependOn(&platform_test_run.step);

    // example —— 独立消费者,经 module 用库跑一轮 agent loop(见 example/main.zig)。
    const example_mod = b.createModule(.{
        .root_source_file = b.path("example/main.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    example_mod.addImport("metacodes-core", core_mod);
    addPlatform(b, example_mod);
    // 注:不在 example_mod 上 addHl —— hl module 随 core_mod 传入,无需重复接。
    const example_exe = b.addExecutable(.{ .name = "example", .root_module = example_mod });
    const example_step = b.step("example", "Build & run the metacodes-core example");
    example_step.dependOn(&b.addRunArtifact(example_exe).step);

    // Zero-provider paired microbenchmark for the once-per-generation plugin
    // snapshot/inventory cost. This is a performance regression gate, not
    // coding-quality evidence (see doc/PLUGIN_EVALUATION.md).
    const plugin_bench_mod = b.createModule(.{
        .root_source_file = b.path("scripts/plugin_snapshot_bench.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    plugin_bench_mod.addImport("metacodes-core", core_mod);
    const plugin_bench_exe = b.addExecutable(.{
        .name = "plugin-snapshot-bench",
        .root_module = plugin_bench_mod,
    });
    const plugin_bench_step = b.step(
        "plugin:bench",
        "Run the zero-provider immutable plugin snapshot regression benchmark",
    );
    plugin_bench_step.dependOn(&b.addRunArtifact(plugin_bench_exe).step);

    const session_bench_mod = b.createModule(.{
        .root_source_file = b.path("scripts/saved_session_bench.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    session_bench_mod.addImport("metacodes-core", core_mod);
    const session_bench_run = b.addRunArtifact(b.addExecutable(.{ .name = "saved-session-bench", .root_module = session_bench_mod }));
    if (b.args) |args| session_bench_run.addArgs(args);
    b.step("session:bench", "Time reading a saved session of 1000, 5000 and 20000 messages, and its content id alone (-- <an empty directory>)").dependOn(&session_bench_run.step);

    // Load benchmark for the sealed gateway (doc/SEALED_GATEWAY_SCALE_DESIGN.md
    // §10): in-process mock model, N concurrent clients, Steps per second and
    // gateway overhead percentiles. No provider is called.
    const sealed_bench_mod = b.createModule(.{
        .root_source_file = b.path("scripts/sealed_gateway_bench.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    sealed_bench_mod.addImport("metacodes-core", core_mod);
    addPlatform(b, sealed_bench_mod);
    const sealed_bench_exe = b.addExecutable(.{
        .name = "sealed-gateway-bench",
        .root_module = sealed_bench_mod,
    });
    const sealed_bench_run = b.addRunArtifact(sealed_bench_exe);
    if (b.args) |args| sealed_bench_run.addArgs(args);
    const sealed_bench_step = b.step(
        "sealed:bench",
        "Run the sealed gateway load benchmark (mock model; --concurrency/--runs/--steps/--latency-ms)",
    );
    sealed_bench_step.dependOn(&sealed_bench_run.step);

    // `test` is exactly its three parts; nothing else is wired into it
    // (scripts/tests/test_gate_manifest.py checks this). CI runs the parts on
    // separate runners, so a check wired straight into `test` would run on no
    // CI runner at all (doc/CI_DESIGN.md §4).
    // `test:units` is the unit and component test binaries and the
    // repository's script unit suites; `test:integration` is the integration
    // suite (in its shards) and the spikes; `test:product` drives the built product end to end (the evaluation
    // harness, the smokes, the daemon and the TinyKG transport).
    const test_step = b.step("test", "Run tests");
    const units_test_step = b.step("test:units", "Run the unit and component test binaries and the script unit suites (part of `test`)");
    const integration_test_step = b.step("test:integration", "Run Core integration tests and standalone harnesses (part of `test`)");
    const product_test_step = b.step("test:product", "Run the built product end to end: AgentCore runtime smokes (part of `test`)");
    const product_runtime_step = b.step("test:product-runtime", "Run product runtime smokes");
    product_test_step.dependOn(product_runtime_step);
    test_step.dependOn(units_test_step);
    test_step.dependOn(integration_test_step);
    test_step.dependOn(product_test_step);
    const facade_test_step = b.step("test:facade", "Run the facade package's tests: src/lib.zig and src/internal.zig (part of `test:units`)");
    units_test_step.dependOn(facade_test_step);
    const package_test_steps = [lower_packages.len]*std.Build.Step{
        b.step("test:base", "Run the base package's inline tests, the platform and release-contract roots and the out-of-repo package consumer (part of `test:units`)"),
        b.step("test:lsp", "Run the lsp package's inline tests (part of `test:units`)"),
        b.step("test:ai", "Run the ai package's inline tests and the provider root (part of `test:units`)"),
        b.step("test:kernel", "Run the kernel package's tests, fake provider and fake tools only (part of `test:units`)"),
        b.step("test:guard", "Run the guard package's inline tests (part of `test:units`)"),
        b.step("test:jev", "Run the jev package's inline tests (part of `test:units`)"),
        b.step("test:telemetry", "Run the telemetry package's inline tests (part of `test:units`)"),
        b.step("test:coding", "Run the coding package's inline tests and the MCP root (part of `test:units`)"),
        b.step("test:session", "Run the session package's inline tests (part of `test:units`)"),
        b.step("test:teamwork", "Run the teamwork package's inline tests (part of `test:units`)"),
    };
    for (package_test_steps) |package_test_step| units_test_step.dependOn(package_test_step);
    units_test_step.dependOn(&agentcore_archive_test_cmd.step);
    units_test_step.dependOn(http_status_gate_step);
    units_test_step.dependOn(subsystem_boundary_step);
    units_test_step.dependOn(provider_test_step);
    units_test_step.dependOn(mcp_test_step);
    units_test_step.dependOn(platform_test_step);
    package_test_steps[packageIndex("base")].dependOn(addBasePackageConsumer(b));
    const tinykg_contract_test_cmd = b.addSystemCommand(&.{
        if (@import("builtin").os.tag == .windows) "python" else "python3",
        "-m",
        "unittest",
        "scripts.tests.test_stage_tinykg_binary",
        "scripts.tests.test_build_tinykg_bundle",
        "-v",
    });
    const tinykg_contract_test_step = b.step(
        "test:tinykg-binary",
        "Test the bundled and explicit manually maintained TinyKG boundary",
    );
    tinykg_contract_test_step.dependOn(&tinykg_contract_test_cmd.step);
    units_test_step.dependOn(&tinykg_contract_test_cmd.step);

    // QuickJS is upstream bytes plus patches/*.patch: the verifier fails on a
    // drifted, undeclared or edited file and on a patch that no longer applies.
    const quickjs_sources_test_cmd = b.addSystemCommand(&.{
        if (@import("builtin").os.tag == .windows) "python" else "python3",
        "-m",
        "unittest",
        "scripts.tests.test_stage_quickjs_sources",
        "-v",
    });
    const quickjs_sources_test_step = b.step(
        "test:quickjs-sources",
        "Verify the vendored QuickJS sources, patches and manifest",
    );
    quickjs_sources_test_step.dependOn(&quickjs_sources_test_cmd.step);
    units_test_step.dependOn(&quickjs_sources_test_cmd.step);

    // The trajectory audit itself only runs against a real ~/.metacodes, which
    // CI does not have - but its parsing does not need one, and two defects in
    // it were caught by these tests rather than by the real data (which
    // happened not to exercise them).
    const audit_test_cmd = b.addSystemCommand(&.{
        if (@import("builtin").os.tag == .windows) "python" else "python3",
        "-m",
        "unittest",
        "scripts.tests.test_audit_trajectories",
        "-v",
    });
    const audit_test_step = b.step(
        "test:trajectory-audit",
        "Test the session-transcript audit (parsing, pairing, privacy)",
    );
    audit_test_step.dependOn(&audit_test_cmd.step);
    units_test_step.dependOn(&audit_test_cmd.step);
    const docs_outputs = docs.add(b, .{
        .release_docs_step = release_docs_step,
        .units_test_step = units_test_step,
    });
    const doc_check_step = docs_outputs.doc_check_step;
    const checks_outputs = checks.add(b, .{
        .target = target,
        .optimize = optimize,
        .units_test_step = units_test_step,
    });
    const io_threaded_test_cmd = checks_outputs.io_threaded_test_cmd;
    const thread_stack_test_cmd = checks_outputs.thread_stack_test_cmd;
    const terminal_io_test_cmd = checks_outputs.terminal_io_test_cmd;
    const builtin_egress_test_cmd = checks_outputs.builtin_egress_test_cmd;
    const http_answer_test_cmd = checks_outputs.http_answer_test_cmd;
    const keep_server_open_test_cmd = checks_outputs.keep_server_open_test_cmd;
    const project_rules_gate_test_cmd = checks_outputs.project_rules_gate_test_cmd;
    const sandbox_routes_test_cmd = checks_outputs.sandbox_routes_test_cmd;
    const model_name_test_cmd = checks_outputs.model_name_test_cmd;
    const test_ids_check_cmd = checks_outputs.test_ids_check_cmd;
    const windows_path_env_test_cmd = checks_outputs.windows_path_env_test_cmd;
    const gate_fmt = b.addFmt(.{ .paths = &.{ "build.zig", "build", "src", "packages", "tests" }, .check = true });
    const gate_coverage = if (@import("builtin").os.tag == .windows)
        b.addSystemCommand(&.{ "cmd", "/C", "echo scripts/test_coverage_audit.sh is bash-only; skipped on Windows" })
    else
        b.addSystemCommand(&.{"scripts/test_coverage_audit.sh"});
    // The checklist ends with `git diff --check`; the aggregate gate runs it too,
    // so the one advertised command really is the whole list.
    const gate_diff_check = b.addSystemCommand(&.{ "git", "diff", "--check" });
    // The checklist runs `zig build test` and `zig build test:lib
    // -Doptimize=ReleaseSafe`, but one invocation has one -Doptimize. So the
    // full suite runs at the invocation's (Debug by default) while the gate owns
    // a ReleaseSafe build of the core suite: the same compilation as that
    // checklist command, so either warms the cache for the other, and none extra
    // when the invocation already is ReleaseSafe.
    const gate_core_suite = if (optimize == .ReleaseSafe) core_test_step else addCoreSuitesRun(
        b,
        "ReleaseSafe core suites",
        &addCoreSuites(b, target, .ReleaseSafe, createCoreModule(b, target, .ReleaseSafe), tfilter, lib_test_shards),
        core_shard_reporter,
        staged_lean_kernels,
        staged_mock_lsp,
    );
    // gate:static —— the guards that only read the source (#587). Inside
    // gate:pr they ran beside every compile and test step, and the build
    // runner has no fail-fast, so a guard that fails in seconds on its own was
    // reported only at the end of the whole gate. The checklist and every CI
    // gate leg run this first; gate:pr still includes it.
    const gate_static_step = b.step("gate:static", "Run the source-level guards alone: fmt, the boundary gates, the discipline scans, git diff --check");
    gate_static_step.dependOn(&gate_fmt.step);
    // The boundary gates' scans only: their self-tests are test binaries,
    // which bring in the fs-helper install (`addTestRunArtifact`), and run
    // in `test:units` with the rest of the suite.
    gate_static_step.dependOn(&http_status_gate_run.step);
    gate_static_step.dependOn(&subsystem_boundary_run.step);
    gate_static_step.dependOn(&io_threaded_test_cmd.step);
    gate_static_step.dependOn(&thread_stack_test_cmd.step);
    gate_static_step.dependOn(&terminal_io_test_cmd.step);
    gate_static_step.dependOn(&builtin_egress_test_cmd.step);
    gate_static_step.dependOn(&http_answer_test_cmd.step);
    gate_static_step.dependOn(&keep_server_open_test_cmd.step);
    gate_static_step.dependOn(&project_rules_gate_test_cmd.step);
    gate_static_step.dependOn(&sandbox_routes_test_cmd.step);
    gate_static_step.dependOn(&model_name_test_cmd.step);
    gate_static_step.dependOn(&test_ids_check_cmd.step);
    gate_static_step.dependOn(&windows_path_env_test_cmd.step);
    const path_fold_table_check = b.addSystemCommand(&.{
        if (@import("builtin").os.tag == .windows) "python" else "python3",
        "scripts/gen_path_fold_table.py",
        "--check",
    });
    const path_fold_table_step = b.step("test:path-fold-table", "Test that the path name fold table is byte for byte what scripts/gen_path_fold_table.py writes");
    path_fold_table_step.dependOn(&path_fold_table_check.step);
    gate_static_step.dependOn(&path_fold_table_check.step);
    gate_static_step.dependOn(&gate_diff_check.step);
    const update_contract = b.option(bool, "update-contract", "test:contract: rewrite the snapshots under tests/contract instead of comparing") orelse false;
    const contract_step = b.step("test:contract", "Compare the external contracts with their snapshots under tests/contract: ABI, Zig API, provider requests, events, on-disk formats");
    const zig_api_snapshot_tool = b.addExecutable(.{
        .name = "zig-api-snapshot",
        .root_module = b.createModule(.{
            .root_source_file = b.path("tests/contract/zig_api.zig"),
            .target = b.graph.host,
            .optimize = .ReleaseSafe,
        }),
    });
    const zig_api_snapshot = b.addRunArtifact(zig_api_snapshot_tool);
    zig_api_snapshot.has_side_effects = true;
    zig_api_snapshot.setCwd(b.path("."));
    zig_api_snapshot.addArgs(&.{ "src/lib.zig", "metacodes-core", "tests/contract", "zig_api/metacodes-core.txt", manifest.version, manifest.minimum_zig_version });
    if (update_contract) zig_api_snapshot.addArg("--update");
    gate_static_step.dependOn(&zig_api_snapshot.step);
    units_test_step.dependOn(&zig_api_snapshot.step);
    contract_step.dependOn(&zig_api_snapshot.step);

    const agentcore_h = b.addTranslateC(.{
        .root_source_file = b.path("sdk/metask/agentcore.h"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    const contract_mod = b.createModule(.{
        .root_source_file = b.path("tests/contract/contract_test.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
        .strip = true,
    });
    contract_mod.addImport("harness", test_harness_mod);
    contract_mod.addImport("test_core", test_core_mod);
    contract_mod.addImport("agentcore_h", agentcore_h.createModule());
    contract_mod.addImport("agentcore_binary", b.createModule(.{ .root_source_file = b.path("scripts/agentcore_binary.zig") }));
    contract_mod.addImport("agentcore-sdk", agentcore_sdk_mod);
    const projection_mod = b.createModule(.{
        .root_source_file = b.path("tests/contract/agentcore_projection.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    projection_mod.addImport("agentcore_h", agentcore_h.createModule());
    projection_mod.addImport("agentcore-sdk", agentcore_sdk_mod);
    const projection_test = addRecordedTest(b, .{
        .name = "agentcore-projection",
        .root_module = projection_mod,
    });
    b.step("test:agentcore-projection", "Compare the C projection with the normative Zig ABI schema").dependOn(&addTestRunArtifact(b, projection_test).step);
    addPlatform(b, contract_mod);
    const contract_test = addRecordedTest(b, .{
        .name = "contract",
        .root_module = contract_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    const contract_run = addTestRunArtifact(b, contract_test);
    agentcore.isolateHome(contract_run, "contract");
    contract_run.setCwd(b.path("."));
    contract_run.setEnvironmentVariable("TZ", "UTC");
    contract_run.setEnvironmentVariable("SHELL", "/bin/sh");
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_ROOT", b.pathFromRoot("tests/contract"));
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_UPDATE", if (update_contract) "1" else "0");
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_VERSION", manifest.version);
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_AGENTCORE_HEADER", b.pathFromRoot("sdk/metask/agentcore.h"));
    const contract_agentcore_shared = b.addInstallArtifact(agentcore_shared_lib, .{
        .dest_dir = .{ .override = .{ .custom = "contract" } },
        .implib_dir = .disabled,
        .pdb_dir = .disabled,
        .h_dir = .disabled,
    });
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_AGENTCORE_SHARED", b.getInstallPath(.{ .custom = "contract" }, agentcore_shared_lib.out_filename));
    contract_run.step.dependOn(&contract_agentcore_shared.step);
    const contract_c_consumer_mod = b.createModule(.{
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    contract_c_consumer_mod.addCSourceFile(.{
        .file = b.path("tests/agentcore_artifact_consumer/consumer.c"),
        .flags = &.{ "-std=c11", "-DMETASK_AGENTCORE_CONSUMER_DYNAMIC=1" },
    });
    contract_c_consumer_mod.addIncludePath(.{ .cwd_relative = b.pathJoin(&.{ agentcore_install_root_abs, "include" }) });
    if (target.result.os.tag == .windows) contract_c_consumer_mod.linkSystemLibrary("ws2_32", .{ .use_pkg_config = .no });
    if (target.result.os.tag == .linux) contract_c_consumer_mod.linkSystemLibrary("dl", .{ .use_pkg_config = .no });
    const contract_c_consumer = b.addExecutable(.{ .name = "agentcore-contract-c-consumer", .root_module = contract_c_consumer_mod });
    contract_c_consumer.step.dependOn(install_agentcore_sources);
    const install_contract_c_consumer = b.addInstallArtifact(contract_c_consumer, .{
        .dest_dir = .{ .override = .{ .custom = "contract" } },
    });
    contract_run.setEnvironmentVariable("METACODES_CONTRACT_C_CONSUMER", b.getInstallPath(.{ .custom = "contract" }, contract_c_consumer.out_filename));
    contract_run.step.dependOn(&install_contract_c_consumer.step);
    contract_step.dependOn(&contract_run.step);

    const contract_units = addRecordedTest(b, .{
        .name = "contract-units",
        .root_module = b.createModule(.{
            .root_source_file = b.path("tests/contract/units.zig"),
            .target = target,
            .optimize = optimize,
        }),
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    units_test_step.dependOn(&addTestRunArtifact(b, contract_units).step);
    const gate_pr_step = b.step("gate:pr", "Run the AGENTS.md pre-submit checklist");
    gate_pr_step.dependOn(gate_static_step);
    gate_pr_step.dependOn(test_step);
    gate_pr_step.dependOn(gate_core_suite);
    gate_pr_step.dependOn(&gate_coverage.step);
    gate_pr_step.dependOn(doc_check_step);
    units_test_step.dependOn(core_test_step);

    // Two independent Metacodes processes share one authenticated StoreActor.
    // This is the runtime actuator for the daemon transport control plane.
    const internal_test = addRecordedTest(b, .{
        .name = "internal-test",
        .root_module = test_core_mod.import_table.get("metacodes-internal").?,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    facade_test_step.dependOn(&core_suites[lower_packages.len].compile.step);
    facade_test_step.dependOn(&addTestRunArtifact(b, internal_test).step);
    var package_tests: [lower_packages.len]*std.Build.Step.Compile = undefined;
    for (lower_packages, package_test_steps, 0..) |name, package_test_step, index| {
        const package_test = addRecordedTest(b, .{
            .name = b.fmt("{s}-test", .{name}),
            .root_module = packageTestModule(b, index, target, optimize),
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        package_tests[index] = package_test;
        const package_test_run = addTestRunArtifact(b, package_test);
        if (resolvesStateRoot(name)) agentcore.isolateHome(package_test_run, package_test.name);
        wireTinyKgTestInput(package_test_run, staged_tinykg);
        wireTinyKgdTestInput(package_test_run, staged_tinykgd);
        wireLeanKernelTestInputs(package_test_run, staged_lean_kernels);
        if (std.mem.eql(u8, name, "lsp")) wireMockLspTestInput(package_test_run, staged_mock_lsp);
        package_test_step.dependOn(&package_test_run.step);
    }

    const kg_transport_probe_mod = b.createModule(.{
        .root_source_file = b.path("tests/helpers/kg_daemon_transport_probe.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    kg_transport_probe_mod.addImport("metacodes-core", core_mod);
    kg_transport_probe_mod.addImport("test_core", test_core_mod);
    addPlatform(b, kg_transport_probe_mod);
    const kg_transport_probe = b.addExecutable(.{
        .name = "kg-daemon-transport-probe",
        .root_module = kg_transport_probe_mod,
    });
    const kg_transport_runtime = b.addSystemCommand(&.{
        if (@import("builtin").os.tag == .windows) "python" else "python3",
        "scripts/test_kg_daemon_transport.py",
        "--probe",
    });
    kg_transport_runtime.addArtifactArg(kg_transport_probe);
    const kg_transport_step = b.step("test:kg-daemon-transport", "Run authenticated shared-Store daemon transport L2");
    kg_transport_step.dependOn(&kg_transport_runtime.step);
    product_runtime_step.dependOn(&kg_transport_runtime.step);

    // ------------------------------------------------------------------
    // Extra test step: spike / standalone harness files under tests/
    // Each file is compiled as an independent test artifact so main src
    // stays clean. Add new files here as they land.
    // ------------------------------------------------------------------
    const spike_step = b.step("test:spike", "Run spike / harness tests");
    const spike_files = [_][]const u8{
        "tests/unit/stream_reader_spike.zig",
        "tests/_harness/mock_sse_server.zig",
    };
    for (spike_files) |f| {
        // mock_sse_server 复用共享 harness 模块做 root(它就是同一份编译);其余 spike 各自建。
        const shared_harness = std.mem.endsWith(u8, f, "mock_sse_server.zig");
        const m = if (shared_harness) test_harness_mod else b.createModule(.{
            .root_source_file = b.path(f),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        if (!shared_harness) addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "spike",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        const run_t = addTestRunArtifact(b, t);
        spike_step.dependOn(&run_t.step);
    }
    const integration_suite_mod = createIntegrationModule(b, target, optimize, test_harness_mod, test_core_mod, core_mod, mock_mcp_exe.getEmittedBin());
    const integration_suite_test = b.addTest(.{
        .name = "integration-suite",
        .root_module = integration_suite_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        .test_runner = .{
            .path = b.path("scripts/sharded_test_runner.zig"),
            .mode = .simple,
        },
    });
    const integration_reports = b.allocator.alloc(std.Build.LazyPath, integration_test_shards) catch @panic("OOM");
    for (0..integration_test_shards) |shard_index| {
        const run_shard = addTestRunArtifact(b, integration_suite_test);
        agentcore.isolateHome(run_shard, b.fmt("integration-shard-{}", .{shard_index}));
        run_shard.has_side_effects = true;
        run_shard.setEnvironmentVariable("METACODES_TEST_SHARD_COUNT", b.fmt("{}", .{integration_test_shards}));
        run_shard.setEnvironmentVariable("METACODES_TEST_SHARD_INDEX", b.fmt("{}", .{shard_index}));
        run_shard.expectExitCode(0);
        run_shard.step.dependOn(&install_mock_mcp.step);
        run_shard.step.dependOn(&install_selfexe_probe.step);
        run_shard.step.dependOn(&install_handover_probe.step);
        run_shard.step.dependOn(&install_threaded_io_sigio_probe.step);
        wireTinyKgTestInput(run_shard, staged_tinykg);
        wireTinyKgdTestInput(run_shard, staged_tinykgd);
        wireLeanKernelTestInputs(run_shard, staged_lean_kernels);
        wirePinnedRipgrepTestInput(b, run_shard, ripgrep_bundle);
        integration_reports[shard_index] = run_shard.captureStdOut(.{
            .basename = b.fmt("integration-test-shard-{}.txt", .{shard_index}),
        });
    }
    const run_integration_reporter = b.addRunArtifact(core_shard_reporter);
    for (integration_reports) |report| run_integration_reporter.addFileArg(report);
    spike_step.dependOn(&run_integration_reporter.step);

    const integration_monolithic_run = addTestRunArtifact(b, integration_suite_test);
    agentcore.isolateHome(integration_monolithic_run, "integration-suite-monolithic");
    integration_monolithic_run.setEnvironmentVariable("METACODES_TEST_SHARD_COUNT", "1");
    integration_monolithic_run.setEnvironmentVariable("METACODES_TEST_SHARD_INDEX", "0");
    integration_monolithic_run.step.dependOn(&install_mock_mcp.step);
    integration_monolithic_run.step.dependOn(&install_selfexe_probe.step);
    integration_monolithic_run.step.dependOn(&install_handover_probe.step);
    integration_monolithic_run.step.dependOn(&install_threaded_io_sigio_probe.step);
    wireTinyKgTestInput(integration_monolithic_run, staged_tinykg);
    wireTinyKgdTestInput(integration_monolithic_run, staged_tinykgd);
    wireLeanKernelTestInputs(integration_monolithic_run, staged_lean_kernels);
    wirePinnedRipgrepTestInput(b, integration_monolithic_run, ripgrep_bundle);
    const integration_monolithic_step = b.step("test:integration-monolithic", "Run the Core integration suite in one process");
    integration_monolithic_step.dependOn(&integration_monolithic_run.step);

    const integration_timed_test = b.addTest(.{
        .name = "integration-suite-times",
        .root_module = integration_suite_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        .test_runner = .{
            .path = b.path("scripts/time_test_runner.zig"),
            .mode = .simple,
        },
    });
    const integration_timed_run = addTestRunArtifact(b, integration_timed_test);
    agentcore.isolateHome(integration_timed_run, integration_timed_test.name);
    integration_timed_run.step.dependOn(&install_mock_mcp.step);
    integration_timed_run.step.dependOn(&install_selfexe_probe.step);
    integration_timed_run.step.dependOn(&install_handover_probe.step);
    integration_timed_run.step.dependOn(&install_threaded_io_sigio_probe.step);
    wireTinyKgTestInput(integration_timed_run, staged_tinykg);
    wireTinyKgdTestInput(integration_timed_run, staged_tinykgd);
    wireLeanKernelTestInputs(integration_timed_run, staged_lean_kernels);
    wirePinnedRipgrepTestInput(b, integration_timed_run, ripgrep_bundle);
    const integration_times_step = b.step("test:integration-times", "Run aggregate component/integration tests with per-test timings");
    integration_times_step.dependOn(&integration_timed_run.step);

    const core_integration_step = b.step("test:core-integration", "Run Core integration tests against the library");
    core_integration_step.dependOn(&run_integration_reporter.step);

    // ToolDispatcher metadata 验收(issue #5):直接消费 AgentCore 包装层
    // (session_budget/mcp_session/model_skill_tool)与 metacodes-core 目录的
    // 组合。cc(main.zig 根)与 metacodes-core(lib.zig 根)不能共存于同一个
    // 编译图,故此文件从 aggregate 套件排除(见 aggregate_test_exclusions),
    // 走独立 artifact 并挂进主 test gate。
    const dispatcher_metadata_mod = b.createModule(.{
        .root_source_file = b.path("tests/component/tool_dispatcher_metadata_test.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    dispatcher_metadata_mod.addImport("harness", test_harness_mod);
    dispatcher_metadata_mod.addImport("metacodes-core", core_mod);
    dispatcher_metadata_mod.addImport("test_core", test_core_mod);
    dispatcher_metadata_mod.addImport("agentcore-abi", agentcore_abi_test_mod);
    addPlatform(b, dispatcher_metadata_mod);
    const dispatcher_metadata_test = addRecordedTest(b, .{
        .name = "tool-dispatcher-metadata",
        .root_module = dispatcher_metadata_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    const dispatcher_metadata_run = addTestRunArtifact(b, dispatcher_metadata_test);
    agentcore.isolateHome(dispatcher_metadata_run, "tool-dispatcher-metadata");
    const dispatcher_metadata_step = b.step("test:dispatcher-metadata", "Run the ToolDispatcher metadata acceptance suite");
    dispatcher_metadata_step.dependOn(&dispatcher_metadata_run.step);
    agentcore_package_test_step.dependOn(&dispatcher_metadata_run.step);
    units_test_step.dependOn(&dispatcher_metadata_run.step);

    const agentcore_dns_abort_mod = b.createModule(.{
        .root_source_file = b.path("tests/component/agentcore_dns_abort_test.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    agentcore_dns_abort_mod.addImport("harness", test_harness_mod);
    agentcore_dns_abort_mod.addImport("metacodes-core", core_mod);
    agentcore_dns_abort_mod.addImport("agentcore-abi", agentcore_abi_test_mod);
    agentcore_dns_abort_mod.addImport("agentcore-sdk", agentcore_outputs.agentcore_sdk_mod);
    addPlatform(b, agentcore_dns_abort_mod);
    const agentcore_dns_abort_test = addRecordedTest(b, .{
        .name = "agentcore-dns-abort",
        .root_module = agentcore_dns_abort_mod,
        .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
    });
    compileInTurn(b, optimize, &.{
        agentcore_dns_abort_test,
        dispatcher_metadata_test,
        agentcore_outputs.agentcore_abi_test,
        agentcore_outputs.agentcore_contract_test,
    });
    compileInTurn(b, optimize, &.{ agentcore_shared_lib, agentcore_outputs.agentcore_lib });
    compileInTurn(b, optimize, &.{
        package_tests[packageIndex("coding")],
        integration_suite_test,
    });
    const agentcore_dns_abort_run = addTestRunArtifact(b, agentcore_dns_abort_test);
    agentcore.isolateHome(agentcore_dns_abort_run, "agentcore-dns-abort");
    const agentcore_dns_abort_step = b.step("test:agentcore-dns-abort", "Run the AgentCore ABI DNS-abort cancellation L2 suite");
    agentcore_dns_abort_step.dependOn(&agentcore_dns_abort_run.step);
    agentcore_package_test_step.dependOn(&agentcore_dns_abort_run.step);
    units_test_step.dependOn(&agentcore_dns_abort_run.step);

    // Focused Skill Runtime gate. Keep this work independently
    // runnable instead of forcing every unrelated spike/component artifact
    // through the broad `test` graph.
    const skill_runtime_step = b.step(
        "test:skill-runtime",
        "Run the Skill Runtime integration tests",
    );
    const skill_runtime_files = [_][]const u8{
        "tests/integration/skills_e2e_test.zig",
        "tests/component/skill_fork_test.zig",
    };
    for (skill_runtime_files) |f| {
        const m = b.createModule(.{
            .root_source_file = b.path(f),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        m.addImport("harness", test_harness_mod);
        m.addImport("metacodes-core", core_mod);
        m.addImport("test_core", test_core_mod);
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "skill-runtime",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        const run_t = addTestRunArtifact(b, t);
        skill_runtime_step.dependOn(&run_t.step);
    }
    for ([_][]const u8{ "coding", "guard" }) |package| {
        const skill_runtime_unit = addRecordedTest(b, .{
            .name = b.fmt("skill-runtime-unit-{s}", .{package}),
            .root_module = packageTestModule(b, packageIndex(package), target, optimize),
            .filters = &.{
                "skills.runtime",
                "skills.active",
                "skills.skill",
                "skills.tool_pool_filter",
            },
        });
        skill_runtime_step.dependOn(&addTestRunArtifact(b, skill_runtime_unit).step);
    }

    integration_test_step.dependOn(spike_step);

    const new_step = b.step("test:new", "Run focused Core integration tests (use -Dtfilter)");
    const focused_test_files = [_][]const u8{
        "tests/component/add_dir_test.zig",
        "tests/component/agent_background_test.zig",
        "tests/component/agent_session_host_tools_test.zig",
        "tests/component/agent_session_tools_test.zig",
        "tests/component/agent_session_ui_test.zig",
        "tests/component/answer_queue_test.zig",
        "tests/component/auth_test.zig",
        "tests/component/auto_compact_request_test.zig",
        "tests/component/background_main_test.zig",
        "tests/component/base_url_flag_test.zig",
        "tests/component/cache_break_test.zig",
        "tests/component/capability_gate_test.zig",
        "tests/component/compact_summary_test.zig",
        "tests/component/compound_perm_test.zig",
        "tests/component/credential_read_masking_test.zig",
        "tests/component/connection_keepalive_test.zig",
        "tests/component/diagnostics_test.zig",
        "tests/component/dialect_matrix_test.zig",
        "tests/component/execute_code_test.zig",
        "tests/component/gemini_provider_test.zig",
        "tests/component/goal_state_test.zig",
        "tests/component/harnessmm_test.zig",
        "tests/component/http_error_test.zig",
        "tests/component/kg_task_projection_test.zig",
        "tests/component/microcompact_test.zig",
        "tests/component/openai_provider_test.zig",
        "tests/component/plugin_process_test.zig",
        "tests/component/plugin_runtime_test.zig",
        "tests/component/prompt_override_test.zig",
        "tests/component/protected_skill_inject_test.zig",
        "tests/component/provider_vtable_test.zig",
        "tests/component/read_artifact_failure_test.zig",
        "tests/component/read_state_test.zig",
        "tests/component/recovery_allowance_test.zig",
        "tests/component/rule_author_test.zig",
        "tests/component/schema_validation_test.zig",
        "tests/component/sealed_publication_test.zig",
        "tests/component/self_evolution_test.zig",
        "tests/component/session_autotitle_test.zig",
        "tests/component/session_migrate_test.zig",
        "tests/component/signed_thinking_test.zig",
        "tests/component/skill_fileref_test.zig",
        "tests/component/stream_retry_test.zig",
        "tests/component/subagent_agentdef_fields_test.zig",
        "tests/component/suspend_resume_test.zig",
        "tests/component/swarm_dag_test.zig",
        "tests/component/swarm_process_test.zig",
        "tests/component/swarm_security_test.zig",
        "tests/component/swarm_tools_test.zig",
        "tests/component/task_batch_test.zig",
        "tests/component/task_error_test.zig",
        "tests/component/teammate_runtime_test.zig",
        "tests/component/tool_concurrency_test.zig",
        "tests/component/tool_loop_breaker_test.zig",
        "tests/component/tool_result_storage_test.zig",
        "tests/component/tool_schema_coverage_test.zig",
        "tests/component/tool_smoke_test.zig",
        "tests/component/transcript_roundtrip_test.zig",
        "tests/component/ui_backend_test.zig",
        "tests/component/ui_multifrontend_test.zig",
        "tests/component/user_context_inject_test.zig",
        "tests/component/weak_model_test.zig",
    };
    for (focused_test_files) |path| {
        const module = b.createModule(.{
            .root_source_file = b.path(path),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        module.addImport("harness", test_harness_mod);
        module.addImport("metacodes-core", core_mod);
        module.addImport("test_core", test_core_mod);
        addPlatform(b, module);
        const focused_test = b.addTest(.{
            .name = "core-l2",
            .root_module = module,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        const run_focused = addTestRunArtifact(b, focused_test);
        agentcore.isolateHome(run_focused, b.pathJoin(&.{ focused_test.name, path }));
        new_step.dependOn(&run_focused.step);
    }

    // 五个 AgentDef 运行字段的聚焦门；开发时无需编译整套 component artifacts。
    const agentdef_fields_step = b.step("test:agentdef-fields", "Run AgentDef runtime field L2/L3 tests");
    {
        const m = b.createModule(.{
            .root_source_file = b.path("tests/component/subagent_agentdef_fields_test.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        m.addImport("harness", test_harness_mod);
        m.addImport("metacodes-core", core_mod);
        m.addImport("test_core", test_core_mod);
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "agentdef-fields",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        agentdef_fields_step.dependOn(&addTestRunArtifact(b, t).step);
    }

    const sigio_cancel_step = b.step("test:sigio-cancel", "Run standalone subprocess tests for threadedIo SIGIO cancellation");
    {
        const m = b.createModule(.{
            .root_source_file = b.path("tests/component/threaded_io_sigio_test.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "sigio-cancel",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
        });
        const run_t = addTestRunArtifact(b, t);
        run_t.step.dependOn(&install_threaded_io_sigio_probe.step);
        sigio_cancel_step.dependOn(&run_t.step);
    }

    // test:mem —— 记忆系统 L2 组件测试(隔离 artifact,绕开主套件 integration 挂起)。
    // 通道 A:user_context_inject;通道 B:memdir_inject。MockServer 断言端到端进请求体。
    const mem_step = b.step("test:mem", "Run memory-system L2 component tests (isolated)");
    {
        const mem_files = [_][]const u8{
            "tests/component/user_context_inject_test.zig",
            "tests/component/memdir_inject_test.zig",
        };
        for (mem_files) |f| {
            const m = b.createModule(.{
                .root_source_file = b.path(f),
                .target = target,
                .optimize = optimize,
                .link_libc = true,
            });
            m.addImport("harness", test_harness_mod); // 共享模块(见 integ 循环前注释:perf)
            m.addImport("metacodes-core", core_mod);
            m.addImport("test_core", test_core_mod);
            addPlatform(b, m); // 测试文件用 platform 的可移植 env/net 封装
            const t = addRecordedTest(b, .{
                .name = "mem-l2",
                .root_module = m,
                .filters = if (tfilter) |filter_text| &.{filter_text} else &.{},
            });
            mem_step.dependOn(&addTestRunArtifact(b, t).step);
        }
    }

    // 专用的知识治理闭环反馈门：只编译 Kg 自动召回、真实 API prompt 和真 TinyKG
    // KgContext 纵切，避免 rule-control 为三个测试冷编译整个 test:spike 图。
    const kg_governance_step = b.step("test:kg-governance", "Run TinyKG evidence/freshness governance L2 tests");
    {
        const m = b.createModule(.{
            .root_source_file = b.path("tests/component/kg_integration_test.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        m.addImport("harness", test_harness_mod);
        m.addImport("metacodes-core", core_mod);
        m.addImport("test_core", test_core_mod);
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "kg-governance-l2",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{"L2 KG governance:"},
        });
        const run_t = addTestRunArtifact(b, t);
        wireTinyKgTestInput(run_t, staged_tinykg);
        wireTinyKgdTestInput(run_t, staged_tinykgd);
        kg_governance_step.dependOn(&run_t.step);
    }

    // Focused feedback actuator for the execution-grounded ontology loop. The
    // rule controller observes this exact production L2 instead of accepting a
    // manifest or prompt claim as proof of runtime wiring.
    const kg_ontology_feedback_step = b.step("test:kg-ontology-feedback", "Run host-execution to TinyKG ontology feedback L2");
    {
        const m = b.createModule(.{
            .root_source_file = b.path("tests/component/kg_integration_test.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        m.addImport("harness", test_harness_mod);
        m.addImport("metacodes-core", core_mod);
        m.addImport("test_core", test_core_mod);
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "kg-ontology-feedback-l2",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{"L2 KG ontology feedback:"},
        });
        const run_t = addTestRunArtifact(b, t);
        wireTinyKgTestInput(run_t, staged_tinykg);
        wireTinyKgdTestInput(run_t, staged_tinykgd);
        kg_ontology_feedback_step.dependOn(&run_t.step);
    }

    // Focused feedback actuator for the read side of the ontology loop: a new
    // task claim must receive verified, execution-grounded history before the
    // next model request can perform work.
    const kg_experience_feedback_step = b.step("test:kg-experience-feedback", "Run TinyKG prior-execution decision feedback L2");
    {
        const m = b.createModule(.{
            .root_source_file = b.path("tests/component/kg_integration_test.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        });
        m.addImport("harness", test_harness_mod);
        m.addImport("metacodes-core", core_mod);
        m.addImport("test_core", test_core_mod);
        addPlatform(b, m);
        const t = addRecordedTest(b, .{
            .name = "kg-experience-feedback-l2",
            .root_module = m,
            .filters = if (tfilter) |filter_text| &.{filter_text} else &.{"L2 KG experience feedback:"},
        });
        const run_t = addTestRunArtifact(b, t);
        wireTinyKgTestInput(run_t, staged_tinykg);
        wireTinyKgdTestInput(run_t, staged_tinykgd);
        kg_experience_feedback_step.dependOn(&run_t.step);
    }

    const windows_gate_step = b.step("windows:gate", "Run Windows platform and native AgentCore tests");
    if (target.result.os.tag == .windows) {
        windows_gate_step.dependOn(platform_test_step);
        windows_gate_step.dependOn(package_test_steps[packageIndex("lsp")]);
        windows_gate_step.dependOn(agentcore_gate_step);
    } else {
        windows_gate_step.dependOn(&b.addFail("windows:gate requires a Windows target").step);
    }

    _ = b.addFmt(.{
        .paths = &.{ "src/", "packages/" },
        .exclude_paths = &.{},
    });

    agentcore.requireIsolatedHomes(b, agentcore_outputs.agentcore_gate_step);
    addLayerCheck(b, gate_static_step, units_test_step);
    agentcore.relativizeCCompilePaths(b);
    scrubSystemTestCommands(b);
}

fn scrubSystemTestCommands(b: *std.Build) void {
    for (b.top_level_steps.keys(), b.top_level_steps.values()) |name, top| {
        if (!std.mem.startsWith(u8, name, "test:")) continue;
        for (top.step.dependencies.items) |step| {
            const run = step.cast(std.Build.Step.Run) orelse continue;
            if (run.argv.items[0] == .bytes) scrubTestGitEnv(run);
        }
    }
}

fn addLayerCheck(b: *std.Build, gate_static_step: *std.Build.Step, units_test_step: *std.Build.Step) void {
    const wiring = b.addWriteFiles().add("layer_wiring.tsv", layerWiring(b));
    const layer_mod = b.createModule(.{
        .root_source_file = b.path("scripts/layer_gate.zig"),
        .target = b.graph.host,
        .optimize = .ReleaseSafe,
    });
    const layer_exe = b.addExecutable(.{ .name = "layer-gate", .root_module = layer_mod });
    const layer_run = b.addRunArtifact(layer_exe);
    layer_run.setCwd(b.path("."));
    layer_run.addArg(".");
    layer_run.addFileArg(wiring);
    if (b.option([]const u8, "layer-base", "Git ref whose layer_baseline.zon and kernel_budget layer:check may not exceed")) |base| {
        layer_run.addArgs(&.{ "--base", base });
    }
    layer_run.addFileInput(b.path("layers.zon"));
    layer_run.addFileInput(b.path("layer_baseline.zon"));
    layer_run.has_side_effects = true;
    const layer_unit = addRecordedTest(b, .{ .name = "layer-gate-unit", .root_module = layer_mod });
    const layer_step = b.step("layer:check", "Enforce layers.zon: owned files, downward imports, no package cycles, module wiring, a shrinking baseline");
    layer_step.dependOn(&layer_run.step);
    layer_step.dependOn(&addTestRunArtifact(b, layer_unit).step);
    gate_static_step.dependOn(&layer_run.step);
    units_test_step.dependOn(layer_step);

    const baseline_run = b.addRunArtifact(layer_exe);
    baseline_run.setCwd(b.path("."));
    baseline_run.addArg(".");
    baseline_run.addFileArg(wiring);
    baseline_run.addArg("--print-baseline");
    baseline_run.has_side_effects = true;
    b.step("layer:baseline", "Print the layer_baseline.zon that matches the tree").dependOn(&baseline_run.step);
}

fn layerWiring(b: *std.Build) []const u8 {
    var lines: std.ArrayList([]const u8) = .empty;
    var seen_steps: std.AutoHashMapUnmanaged(*std.Build.Step, void) = .empty;
    var seen_modules: std.AutoHashMapUnmanaged(*std.Build.Module, void) = .empty;
    var pending: std.ArrayList(*std.Build.Step) = .empty;
    for (b.top_level_steps.values()) |top| pending.append(b.allocator, &top.step) catch @panic("OOM");
    for (b.modules.values()) |module| addModuleWiring(b, module, &seen_modules, &lines);
    while (pending.pop()) |step| {
        if ((seen_steps.getOrPut(b.allocator, step) catch @panic("OOM")).found_existing) continue;
        pending.appendSlice(b.allocator, step.dependencies.items) catch @panic("OOM");
        const compile = step.cast(std.Build.Step.Compile) orelse continue;
        addModuleWiring(b, compile.root_module, &seen_modules, &lines);
    }
    std.mem.sort([]const u8, lines.items, {}, struct {
        fn lessThan(_: void, left: []const u8, right: []const u8) bool {
            return std.mem.lessThan(u8, left, right);
        }
    }.lessThan);
    return std.mem.join(b.allocator, "", lines.items) catch @panic("OOM");
}

fn addModuleWiring(
    b: *std.Build,
    module: *std.Build.Module,
    seen: *std.AutoHashMapUnmanaged(*std.Build.Module, void),
    lines: *std.ArrayList([]const u8),
) void {
    if ((seen.getOrPut(b.allocator, module) catch @panic("OOM")).found_existing) return;
    const root = sourcePath(b, module);
    if (root) |path| lines.append(b.allocator, b.fmt("module\t{s}\n", .{path})) catch @panic("OOM");
    for (module.import_table.keys(), module.import_table.values()) |name, imported| {
        if (root) |path| {
            if (sourcePath(b, imported)) |target| {
                lines.append(b.allocator, b.fmt("import\t{s}\t{s}\t{s}\n", .{ path, name, target })) catch @panic("OOM");
            }
        }
        addModuleWiring(b, imported, seen, lines);
    }
}

fn sourcePath(b: *std.Build, module: *std.Build.Module) ?[]const u8 {
    const file = module.root_source_file orelse return null;
    const repo_path = switch (file) {
        .src_path => |source| if (source.owner == b) source.sub_path else dependencyRepoPath(b, source.owner, source.sub_path) orelse return null,
        .dependency => |source| dependencyRepoPath(b, source.dependency.builder, source.sub_path) orelse return null,
        else => return null,
    };
    return std.mem.replaceOwned(u8, b.allocator, repo_path, "\\", "/") catch @panic("OOM");
}

fn dependencyRepoPath(b: *std.Build, owner: *std.Build, sub_path: []const u8) ?[]const u8 {
    const absolute = owner.build_root.join(b.allocator, &.{sub_path}) catch @panic("OOM");
    const repo_path = std.fs.path.relative(b.allocator, ".", &b.graph.environ_map, b.build_root.path orelse ".", absolute) catch @panic("OOM");
    if (std.fs.path.isAbsolute(repo_path) or std.mem.startsWith(u8, repo_path, "..")) return null;
    return repo_path;
}
