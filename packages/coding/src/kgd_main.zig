//! `metacodes-kgd`: the TinyKG service executable (kg/kgd/command.zig).
const std = @import("std");
const builtin = @import("builtin");
const command = @import("kg/kgd/command.zig");

pub fn main(init: std.process.Init) !void {
    @import("platform").signal.ignoreBrokenPipe();
    const arena = init.arena.allocator();
    var it = if (builtin.os.tag == .windows)
        try std.process.Args.iterateAllocator(init.minimal.args, arena)
    else
        std.process.Args.iterate(init.minimal.args);
    defer it.deinit();
    _ = it.next();
    var args: std.ArrayList([]const u8) = .empty;
    while (it.next()) |arg| try args.append(arena, arg);
    // The service runs until stopped, so it allocates from the general-purpose
    // allocator rather than the process arena.
    std.process.exit(command.run(init.gpa, command.parse(args.items)));
}
