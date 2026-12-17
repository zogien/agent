const std = @import("std");
const bundle = @import("bundle.zig");

pub const link = bundle.link;

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const t = target.result;
    const id = if (t.os.tag == .macos)
        b.fmt("{s}-macos", .{@tagName(t.cpu.arch)})
    else
        b.fmt("{s}-{s}-{s}", .{ @tagName(t.cpu.arch), @tagName(t.os.tag), @tagName(t.abi) });
    const root = b.option([]const u8, "bundle_root", "Path to an unpacked AgentCore SDK for this target");
    const output = b.run(&.{ "node", b.pathFromRoot("location.js"), id, root orelse "" });
    bundle.addBundle(b, target, optimize, std.mem.trimEnd(u8, output, "\r\n"));
}
