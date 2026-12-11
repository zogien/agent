//! Command line of `metacodes-kgd`, the executable an embedding Host names in
//! `RuntimeSettingsV1.kg_service_executable`. It takes the arguments of the
//! CLI's `metacodes kgd` and `metacodes kg install`.

const std = @import("std");
const state_root = @import("metacodes-base").util.state_root;
const install = @import("install.zig");
const runtime = @import("runtime.zig");

pub const usage =
    \\usage: metacodes-kgd [--state-dir <dir>] kgd [--config <path>] [--store <path>]
    \\       metacodes-kgd [--state-dir <dir>] kg install [--config <path>] [--store <path>] [--port <port>]
    \\
;

pub const Invalid = struct {
    reason: []const u8,
    arg: []const u8 = "",
};

pub const Parsed = union(enum) {
    help,
    invalid: Invalid,
    kgd: struct { state_dir: ?[]const u8, options: runtime.LoadOptions },
    install: struct { state_dir: ?[]const u8, options: install.Options },
};

/// `args` excludes the program name.
pub fn parse(args: []const []const u8) Parsed {
    var index: usize = 0;
    var state_dir: ?[]const u8 = null;
    while (index < args.len) {
        const arg = args[index];
        if (std.mem.startsWith(u8, arg, "--state-dir=")) {
            state_dir = arg["--state-dir=".len..];
            index += 1;
        } else if (std.mem.eql(u8, arg, "--state-dir")) {
            if (index + 1 >= args.len) return .{ .invalid = .{ .reason = "--state-dir needs a directory" } };
            state_dir = args[index + 1];
            index += 2;
        } else break;
        if (state_dir.?.len == 0) return .{ .invalid = .{ .reason = "--state-dir needs a directory" } };
    }
    if (index >= args.len) return .help;
    const command = args[index];
    const rest = args[index + 1 ..];
    if (std.mem.eql(u8, command, "--help") or std.mem.eql(u8, command, "-h")) return .help;
    if (std.mem.eql(u8, command, "kgd")) return parseKgd(state_dir, rest);
    if (std.mem.eql(u8, command, "kg")) {
        if (rest.len == 0 or !std.mem.eql(u8, rest[0], "install"))
            return .{ .invalid = .{ .reason = "unknown kg subcommand", .arg = if (rest.len == 0) "" else rest[0] } };
        return parseInstall(state_dir, rest[1..]);
    }
    return .{ .invalid = .{ .reason = "unknown command", .arg = command } };
}

fn parseKgd(state_dir: ?[]const u8, args: []const []const u8) Parsed {
    var options: runtime.LoadOptions = .{};
    var index: usize = 0;
    while (index < args.len) : (index += 2) {
        const flag = args[index];
        const value = if (index + 1 < args.len) args[index + 1] else "";
        if (std.mem.eql(u8, flag, "--config")) {
            if (value.len == 0) return .{ .invalid = .{ .reason = "--config needs a path" } };
            options.config_path = value;
        } else if (std.mem.eql(u8, flag, "--store")) {
            if (value.len == 0) return .{ .invalid = .{ .reason = "--store needs a path" } };
            options.store_override = value;
        } else return .{ .invalid = .{ .reason = "unknown kgd argument", .arg = flag } };
    }
    return .{ .kgd = .{ .state_dir = state_dir, .options = options } };
}

fn parseInstall(state_dir: ?[]const u8, args: []const []const u8) Parsed {
    var options: install.Options = .{};
    var index: usize = 0;
    while (index < args.len) : (index += 2) {
        const flag = args[index];
        const value = if (index + 1 < args.len) args[index + 1] else "";
        if (std.mem.eql(u8, flag, "--config")) {
            if (value.len == 0) return .{ .invalid = .{ .reason = "--config needs a path" } };
            options.config_path = value;
        } else if (std.mem.eql(u8, flag, "--store")) {
            if (value.len == 0) return .{ .invalid = .{ .reason = "--store needs a path" } };
            options.store_path = value;
        } else if (std.mem.eql(u8, flag, "--port")) {
            const port = std.fmt.parseInt(u16, value, 10) catch 0;
            if (port == 0) return .{ .invalid = .{ .reason = "--port must be a number between 1 and 65535" } };
            options.port = port;
        } else return .{ .invalid = .{ .reason = "unknown kg install argument", .arg = flag } };
    }
    return .{ .install = .{ .state_dir = state_dir, .options = options } };
}

/// Runs the parsed command and returns the process exit code.
pub fn run(allocator: std.mem.Allocator, parsed: Parsed) u8 {
    switch (parsed) {
        .help => {
            std.debug.print("{s}", .{usage});
            return 0;
        },
        .invalid => |invalid| {
            if (invalid.arg.len > 0)
                std.debug.print("error: {s} '{s}'\n{s}", .{ invalid.reason, invalid.arg, usage })
            else
                std.debug.print("error: {s}\n{s}", .{ invalid.reason, usage });
            return 2;
        },
        .kgd => |kgd| {
            const root = resolveRoot(kgd.state_dir) orelse return 2;
            var config = runtime.loadConfig(allocator, root, kgd.options) catch |err| {
                std.debug.print("error: cannot read the TinyKG configuration ({s}){s}\n", .{ @errorName(err), kgdHint(err) });
                return 1;
            };
            defer config.deinit(allocator);
            return runtime.serve(allocator, config);
        },
        .install => |request| {
            const root = resolveRoot(request.state_dir) orelse return 2;
            var outcome = install.run(allocator, root, request.options) catch |err| {
                std.debug.print("error: kg install failed ({s}){s}\n", .{ @errorName(err), installHint(err) });
                return 1;
            };
            defer outcome.deinit(allocator);
            std.debug.print("TinyKG configured.\n  store:   {s}{s}\n  config:  {s} (0600{s})\n  url:     {s}\n  build:   {s}\n", .{
                outcome.store_path,
                if (outcome.created_store) " (created)" else "",
                outcome.config_path,
                if (outcome.reused_api_key) ", existing key kept" else ", new key",
                outcome.url,
                outcome.build_id[0..],
            });
            return 0;
        },
    }
}

fn resolveRoot(state_dir: ?[]const u8) ?[]const u8 {
    if (state_dir) |dir| state_root.setFlagOverride(dir) catch |err| {
        std.debug.print("error: --state-dir must be an absolute directory ({s})\n", .{@errorName(err)});
        return null;
    };
    const resolved = state_root.resolve() catch |err| {
        std.debug.print("error: cannot resolve the state root ({s}); pass --state-dir <dir> or set {s}\n", .{ @errorName(err), state_root.env_variable });
        return null;
    };
    return resolved.path;
}

fn kgdHint(err: anyerror) []const u8 {
    return switch (err) {
        error.ConfigUnreadable => "; run `metacodes-kgd kg install` first",
        error.ConfigUnsafe => "; the configuration must be a regular non-symlink file with mode 0600",
        error.BinariesMissing => "; tinykg and tinykgd are not in vendor/tinykg beside this executable's directory",
        else => "",
    };
}

fn installHint(err: anyerror) []const u8 {
    return switch (err) {
        error.BinariesMissing => "; tinykg and tinykgd are not in vendor/tinykg beside this executable's directory",
        error.NoHome => "; pass --state-dir <dir>",
        else => "",
    };
}

test "parse: the argv a Session's autostart passes, with and without a configuration" {
    const plain = parse(&.{ "--state-dir", "/s", "kgd" });
    try std.testing.expectEqualStrings("/s", plain.kgd.state_dir.?);
    try std.testing.expectEqual(@as(?[]const u8, null), plain.kgd.options.config_path);
    const custom = parse(&.{ "--state-dir", "/s", "kgd", "--config", "/c.json" });
    try std.testing.expectEqualStrings("/c.json", custom.kgd.options.config_path.?);
}

test "parse: kg install takes the CLI's flags" {
    const parsed = parse(&.{ "--state-dir=/s", "kg", "install", "--store", "/k.kg", "--port", "7071" });
    try std.testing.expectEqualStrings("/s", parsed.install.state_dir.?);
    try std.testing.expectEqualStrings("/k.kg", parsed.install.options.store_path.?);
    try std.testing.expectEqual(@as(?u16, 7071), parsed.install.options.port);
}

test "parse: missing values and unknown words are usage errors" {
    try std.testing.expect(parse(&.{}) == .help);
    try std.testing.expect(parse(&.{"--state-dir"}) == .invalid);
    try std.testing.expect(parse(&.{ "--state-dir=", "kgd" }) == .invalid);
    try std.testing.expect(parse(&.{ "kgd", "--port", "1" }) == .invalid);
    try std.testing.expect(parse(&.{ "kgd", "--config" }) == .invalid);
    try std.testing.expect(parse(&.{ "kg", "install", "--port", "0" }) == .invalid);
    try std.testing.expect(parse(&.{ "kg", "status" }) == .invalid);
    try std.testing.expect(parse(&.{"serve"}) == .invalid);
}
