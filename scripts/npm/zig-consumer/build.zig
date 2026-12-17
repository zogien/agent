const std = @import("std");
const agentcore = @import("agentcore");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const dep = b.dependency("agentcore", .{ .target = target, .optimize = optimize });
    const exe = b.addExecutable(.{
        .name = "agentcore-npm-consumer",
        .root_module = b.createModule(.{
            .root_source_file = b.path("main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    agentcore.link(exe, dep);
    b.step("run", "Check the installed AgentCore SDK").dependOn(&b.addRunArtifact(exe).step);
}
