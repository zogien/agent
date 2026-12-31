const std = @import("std");

const FileEntry = struct { path: []const u8, sha256: []const u8 };

const Manifest = struct {
    schema_version: u32,
    vendor: []const u8,
    name: []const u8,
    build: struct { optimize: std.builtin.OptimizeMode },
    files: []const FileEntry,
    target: struct {
        zig_target: []const u8,
        architecture: []const u8,
        os: []const u8,
        abi: []const u8,
    },
    link: struct {
        requires_c_runtime: bool,
        system_libraries: []const []const u8,
        system_frameworks: []const []const u8,
    },
};

fn verifyInput(io: std.Io, dir: std.Io.Dir, relative: []const u8, files: []const FileEntry) !void {
    var expected: ?[]const u8 = null;
    for (files) |entry| {
        if (!std.mem.eql(u8, entry.path, relative)) continue;
        if (expected != null) return error.DuplicateManifestEntry;
        expected = entry.sha256;
    }
    const digest = expected orelse return error.MissingManifestEntry;
    const file = try dir.openFile(io, relative, .{});
    defer file.close(io);
    var buffer: [64 * 1024]u8 = undefined;
    var reader = file.reader(io, &.{});
    var hash = std.Io.Writer.Hashing(std.crypto.hash.sha2.Sha256).init(&buffer);
    _ = try reader.interface.streamRemaining(&hash.writer);
    try hash.writer.flush();
    const actual = std.fmt.bytesToHex(hash.hasher.finalResult(), .lower);
    if (!std.mem.eql(u8, &actual, digest)) return error.Sha256Mismatch;
}

const Deployment = struct {
    name: []const u8,
    minimum: std.SemanticVersion,
    requested: std.SemanticVersion,
};

fn incompatibleDeployment(consumer: std.Target.Query, triple: []const u8) !?Deployment {
    const is_glibc = consumer.os_tag == .linux and consumer.abi == .gnu;
    if (!is_glibc and consumer.os_tag != .macos) return null;
    const producer = try std.Target.Query.parse(.{ .arch_os_abi = triple });
    if (producer.cpu_arch != consumer.cpu_arch or producer.os_tag != consumer.os_tag or producer.abi != consumer.abi)
        return error.TargetMismatch;
    const deployment: Deployment = if (is_glibc) .{
        .name = "glibc",
        .minimum = producer.glibc_version orelse return error.MissingGlibcVersion,
        .requested = consumer.glibc_version.?,
    } else .{
        .name = "macOS",
        .minimum = (producer.os_version_min orelse return error.MissingMacOSVersion).semver,
        .requested = consumer.os_version_min.?.semver,
    };
    return if (deployment.requested.order(deployment.minimum) == .lt) deployment else null;
}

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const package_root = b.pathResolve(&.{ b.build_root.path orelse ".", "../.." });
    addBundle(b, target, optimize, package_root);
}

fn readManifest(b: *std.Build, manifest_path: []const u8) std.json.Parsed(Manifest) {
    const manifest_bytes = std.Io.Dir.cwd().readFileAlloc(
        b.graph.io,
        manifest_path,
        b.allocator,
        .limited(1024 * 1024),
    ) catch @panic("cannot read AgentCore bundle manifest.json");
    return std.json.parseFromSlice(Manifest, b.allocator, manifest_bytes, .{
        .ignore_unknown_fields = true,
        .duplicate_field_behavior = .@"error",
    }) catch @panic("invalid AgentCore bundle manifest.json");
}

fn configureRuntime(exe: *std.Build.Step.Compile, manifest: Manifest) void {
    const target = exe.rootModuleTarget();
    if (target.os.tag == .windows and target.abi == .msvc and
        (manifest.build.optimize == .Debug or manifest.build.optimize == .ReleaseSafe))
        exe.bundle_ubsan_rt = false;
}

pub fn link(exe: *std.Build.Step.Compile, dep: *std.Build.Dependency) void {
    exe.root_module.addImport("agentcore", dep.module("metask_agentcore"));
    const parsed = readManifest(dep.builder, dep.namedLazyPath("manifest").getPath(dep.builder));
    defer parsed.deinit();
    configureRuntime(exe, parsed.value);
}

pub fn addBundle(b: *std.Build, target: std.Build.ResolvedTarget, optimize: std.builtin.OptimizeMode, package_root: []const u8) void {
    const manifest_path = b.pathJoin(&.{ package_root, "manifest.json" });
    b.addNamedLazyPath("manifest", .{ .cwd_relative = manifest_path });
    const parsed = readManifest(b, manifest_path);
    defer parsed.deinit();
    validateManifestIdentity(parsed.value.schema_version, parsed.value.vendor, parsed.value.name) catch
        @panic("unexpected AgentCore bundle manifest identity");

    const consumer_arch = @tagName(target.result.cpu.arch);
    const consumer_os = @tagName(target.result.os.tag);
    const consumer_abi = @tagName(target.result.abi);
    validateTarget(
        consumer_arch,
        consumer_os,
        consumer_abi,
        parsed.value.target.architecture,
        parsed.value.target.os,
        parsed.value.target.abi,
    ) catch
        std.debug.panic(
            "AgentCore bundle target mismatch: consumer={s}-{s}-{s}, bundle={s}-{s}-{s}",
            .{
                consumer_arch,
                consumer_os,
                consumer_abi,
                parsed.value.target.architecture,
                parsed.value.target.os,
                parsed.value.target.abi,
            },
        );

    const triple = parsed.value.target.zig_target;
    const incompatible = incompatibleDeployment(.fromTarget(&target.result), triple) catch |err|
        std.process.fatal("Invalid AgentCore zig_target '{s}': {t}", .{ triple, err });
    if (incompatible) |v|
        std.process.fatal("AgentCore requires {s} {f} or later, requested {f}. Raise -Dtarget or use a compatible SDK.", .{ v.name, v.minimum, v.requested });

    const library = if (target.result.os.tag == .windows)
        "lib/metask_agentcore.lib"
    else
        "lib/libmetask_agentcore.a";
    const dir = std.Io.Dir.cwd().openDir(b.graph.io, package_root, .{}) catch |err|
        std.process.fatal("Cannot open AgentCore bundle '{s}': {t}", .{ package_root, err });
    defer dir.close(b.graph.io);
    const types_file = "bindings/zig/src/types.zig";
    const protocol_file = "bindings/zig/src/protocol.zig";
    const root_file = "bindings/zig/src/root.zig";
    for ([_][]const u8{ library, types_file, protocol_file, root_file, "bindings/zig/src/request_gate.zig" }) |relative| {
        verifyInput(b.graph.io, dir, relative, parsed.value.files) catch |err|
            std.process.fatal("AgentCore integrity check failed for '{s}' in '{s}': {t}", .{ relative, package_root, err });
    }
    const root: std.Build.LazyPath = .{ .cwd_relative = package_root };
    const types = b.createModule(.{
        .root_source_file = root.path(b, types_file),
        .target = target,
        .optimize = optimize,
    });
    const protocol = b.createModule(.{
        .root_source_file = root.path(b, protocol_file),
        .target = target,
        .optimize = optimize,
    });
    const module = b.addModule("metask_agentcore", .{
        .root_source_file = root.path(b, root_file),
        .target = target,
        .optimize = optimize,
    });
    module.addImport("metask_agentcore_types", types);
    module.addImport("metask_agentcore_protocol", protocol);
    module.addObjectFile(root.path(b, library));
    module.link_libc = parsed.value.link.requires_c_runtime;
    for (parsed.value.link.system_libraries) |system_library|
        module.linkSystemLibrary(system_library, .{ .use_pkg_config = .no });
    for (parsed.value.link.system_frameworks) |framework|
        module.linkFramework(framework, .{});

    const check_source = b.addWriteFiles().add("agentcore_package_check.zig",
        \\const agentcore = @import("metask_agentcore");
        \\pub fn main() !void {
        \\    _ = try agentcore.Api.discover();
        \\}
        \\
    );
    const check_module = b.createModule(.{
        .root_source_file = check_source,
        .target = target,
        .optimize = optimize,
    });
    check_module.addImport("metask_agentcore", module);
    const check_exe = b.addExecutable(.{ .name = "metask-agentcore-package-check", .root_module = check_module });
    configureRuntime(check_exe, parsed.value);
    const check_step = b.step("check", "Compile and link a source-free AgentCore Zig consumer");
    check_step.dependOn(&check_exe.step);
}

fn validateTarget(
    consumer_arch: []const u8,
    consumer_os: []const u8,
    consumer_abi: []const u8,
    bundle_arch: []const u8,
    bundle_os: []const u8,
    bundle_abi: []const u8,
) error{TargetMismatch}!void {
    if (!std.mem.eql(u8, consumer_arch, bundle_arch) or
        !std.mem.eql(u8, consumer_os, bundle_os) or
        !std.mem.eql(u8, consumer_abi, bundle_abi))
        return error.TargetMismatch;
}

fn validateManifestIdentity(schema_version: u32, vendor: []const u8, name: []const u8) error{InvalidManifestIdentity}!void {
    if (schema_version != 1 or !std.mem.eql(u8, vendor, "metask") or !std.mem.eql(u8, name, "agentcore"))
        return error.InvalidManifestIdentity;
}

test "bundle target requires matching architecture OS and ABI" {
    try validateTarget("x86_64", "windows", "msvc", "x86_64", "windows", "msvc");
    try std.testing.expectError(
        error.TargetMismatch,
        validateTarget("x86_64", "linux", "gnu", "x86_64", "windows", "msvc"),
    );
}

test "Zig package rejects another manifest identity" {
    try validateManifestIdentity(1, "metask", "agentcore");
    try std.testing.expectError(
        error.InvalidManifestIdentity,
        validateManifestIdentity(1, "metask", "metacodes"),
    );
}

test "static archive and binding inputs require exactly one matching SHA-256" {
    const io = std.testing.io;
    var temp = std.testing.tmpDir(.{});
    defer temp.cleanup();
    const name = "input";
    const entry: FileEntry = .{
        .path = name,
        .sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };
    try temp.dir.writeFile(io, .{ .sub_path = name, .data = "abc" });
    try verifyInput(io, temp.dir, name, &.{entry});
    try std.testing.expectError(error.MissingManifestEntry, verifyInput(io, temp.dir, name, &.{}));
    try std.testing.expectError(error.DuplicateManifestEntry, verifyInput(io, temp.dir, name, &.{ entry, entry }));
    try temp.dir.writeFile(io, .{ .sub_path = name, .data = "modified" });
    try std.testing.expectError(error.Sha256Mismatch, verifyInput(io, temp.dir, name, &.{entry}));
}

test "Linux and macOS deployment versions must meet the producer minimum" {
    const linux = "x86_64-linux.5.10...6.19-gnu.2.31";
    const macos = "aarch64-macos.13.0...15.6-none";
    for ([_]struct { []const u8, []const u8, bool }{
        .{ linux, "x86_64-linux-gnu.2.17", false },
        .{ linux, "x86_64-linux-gnu.2.31", true },
        .{ linux, "x86_64-linux-gnu.2.36", true },
        .{ macos, "aarch64-macos.12.6-none", false },
        .{ macos, "aarch64-macos.13.0-none", true },
        .{ macos, "aarch64-macos.14.0-none", true },
    }) |case| {
        const consumer = try std.Target.Query.parse(.{ .arch_os_abi = case[1] });
        try std.testing.expectEqual(case[2], try incompatibleDeployment(consumer, case[0]) == null);
    }
    const consumer = try std.Target.Query.parse(.{ .arch_os_abi = "x86_64-linux-gnu.2.31" });
    try std.testing.expectError(error.MissingGlibcVersion, incompatibleDeployment(consumer, "x86_64-linux-gnu"));
    try std.testing.expectError(error.TargetMismatch, incompatibleDeployment(consumer, macos));
}
