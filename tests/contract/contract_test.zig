const std = @import("std");
const harness = @import("harness");
const cc = @import("test_core");
const golden = @import("golden.zig");
const normalize = @import("normalize.zig");
const abi = @import("abi.zig");
const prefix = @import("prefix.zig");

const testing = std.testing;
const io = testing.io;

test {
    _ = @import("agentcore_projection.zig");
}

const Env = struct {
    contract_root: []const u8,
    agentcore_header: []const u8,
    agentcore_shared: []const u8,
    c_consumer: []const u8,
    version: []const u8,
    mode: golden.Mode,

    fn load() !Env {
        return .{
            .contract_root = try required("METACODES_CONTRACT_ROOT"),
            .agentcore_header = try required("METACODES_CONTRACT_AGENTCORE_HEADER"),
            .agentcore_shared = try required("METACODES_CONTRACT_AGENTCORE_SHARED"),
            .c_consumer = try required("METACODES_CONTRACT_C_CONSUMER"),
            .version = try required("METACODES_CONTRACT_VERSION"),
            .mode = if (std.c.getenv("METACODES_CONTRACT_UPDATE")) |raw|
                if (std.mem.eql(u8, std.mem.span(raw), "1")) .update else .check
            else
                .check,
        };
    }

    fn required(name: [:0]const u8) ![]const u8 {
        const raw = std.c.getenv(name) orelse {
            std.debug.print("{s} is not set; run the suite through zig build test:contract\n", .{name});
            return error.MissingContractEnvironment;
        };
        return std.mem.span(raw);
    }

    fn store(env: Env) golden.Store {
        return .{ .io = io, .root = env.contract_root, .mode = env.mode };
    }
};

const Checker = struct {
    store: golden.Store,
    failures: usize = 0,

    fn expect(checker: *Checker, a: std.mem.Allocator, rel_path: []const u8, actual: []const u8) !void {
        checker.store.expect(a, rel_path, actual) catch |err| switch (err) {
            error.ContractDrift, error.ContractSnapshotMissing => checker.failures += 1,
            else => return err,
        };
    }

    fn finish(checker: Checker) !void {
        if (checker.failures > 0) return error.ContractDrift;
    }
};

test "AgentCore C ABI: header declarations, struct layouts and constants" {
    const env = try Env.load();
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const header = try std.Io.Dir.cwd().readFileAlloc(io, env.agentcore_header, a, .limited(16 << 20));
    try env.store().expect(a, "abi/agentcore_h.txt", try abi.layout(a, header));
}

test "AgentCore C ABI: symbols the shared library exports" {
    const env = try Env.load();
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, env.agentcore_shared, a, .limited(1 << 30));
    try env.store().expect(a, "abi/exports.txt", try abi.exports(a, bytes));
}

test "AgentCore C ABI: a C consumer built from the shipped header alone runs against the shared library" {
    const env = try Env.load();
    var scratch: Scratch = undefined;
    try scratch.init();
    defer scratch.deinit();
    const a = scratch.arena();
    var argv: std.ArrayList(?[*:0]const u8) = .empty;
    for ([_][]const u8{ env.c_consumer, env.agentcore_shared }) |arg| try argv.append(a, (try a.dupeZ(u8, arg)).ptr);
    try argv.append(a, null);
    const out = try cc.tools_common.spawnCaptureWithStderrTimed(argv.items, a, null, 120_000, null, cc.tools_common.MAX_SPAWN_CAPTURE_BYTES, scratch.work);
    var text: std.ArrayList(u8) = .empty;
    try text.print(a, "$ agentcore-contract-c-consumer <AGENTCORE_SHARED>\nexit: {d}\n--- stdout\n{s}--- stderr\n{s}", .{ out.exit_code, out.stdout, out.stderr });
    const rules: normalize.Rules = .{ .literals = try literals(&scratch, env, &.{.{ .needle = env.agentcore_shared, .placeholder = "<AGENTCORE_SHARED>" }}) };
    try env.store().expect(a, "abi/c_consumer.txt", try normalize.apply(a, text.items, rules));
}

const Scratch = struct {
    arena_state: std.heap.ArenaAllocator,
    root: []const u8,
    spelled_root: []const u8,
    home: []const u8,
    state: []const u8,
    work: []const u8,
    today_before: [2]normalize.Literal,

    var counter: std.atomic.Value(u32) = .init(0);

    fn init(self: *Scratch) !void {
        self.arena_state = std.heap.ArenaAllocator.init(testing.allocator);
        errdefer self.arena_state.deinit();
        const a = self.arena_state.allocator();
        self.spelled_root = try std.fmt.allocPrint(a, "/tmp/metacodes-contract-{d}-{d}", .{ std.c.getpid(), counter.fetchAdd(1, .monotonic) });
        std.Io.Dir.cwd().deleteTree(io, self.spelled_root) catch {};
        for ([_][]const u8{ "home", "state", "work" }) |sub| {
            try std.Io.Dir.cwd().createDirPath(io, try std.fs.path.join(a, &.{ self.spelled_root, sub }));
        }
        self.root = try std.Io.Dir.cwd().realPathFileAlloc(io, self.spelled_root, a);
        self.home = try std.fs.path.join(a, &.{ self.root, "home" });
        self.state = try std.fs.path.join(a, &.{ self.root, "state" });
        self.work = try std.fs.path.join(a, &.{ self.root, "work" });
        self.today_before = try todayLiterals(a);
    }

    fn deinit(self: *Scratch) void {
        std.Io.Dir.cwd().deleteTree(io, self.spelled_root) catch {};
        self.arena_state.deinit();
    }

    fn arena(self: *Scratch) std.mem.Allocator {
        return self.arena_state.allocator();
    }
};

const weekdays = [_][]const u8{ "Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday" };

fn todayLiterals(a: std.mem.Allocator) ![2]normalize.Literal {
    const seconds = std.Io.Clock.real.now(io).toSeconds();
    const day = (std.time.epoch.EpochSeconds{ .secs = @intCast(seconds) }).getEpochDay();
    const year_day = day.calculateYearDay();
    const month_day = year_day.calculateMonthDay();
    const date = try std.fmt.allocPrint(a, "{d}-{d:0>2}-{d:0>2}", .{ year_day.year, month_day.month.numeric(), month_day.day_index + 1 });
    return .{
        .{ .needle = try std.fmt.allocPrint(a, "{s} ({s})", .{ date, weekdays[day.day % 7] }), .placeholder = "<DATE>" },
        .{ .needle = date, .placeholder = "<DATE>" },
    };
}

fn environmentLiterals(a: std.mem.Allocator) ![2]normalize.Literal {
    var uts: std.c.utsname = undefined;
    if (std.c.uname(&uts) != 0) return error.UnameFailed;
    const sysname = std.mem.sliceTo(&uts.sysname, 0);
    const release = std.mem.sliceTo(&uts.release, 0);
    return .{
        .{ .needle = try std.fmt.allocPrint(a, "Platform: {s}", .{try std.ascii.allocLowerString(a, sysname)}), .placeholder = "Platform: <PLATFORM>" },
        .{ .needle = try std.fmt.allocPrint(a, "OS Version: {s} {s}", .{ sysname, release }), .placeholder = "OS Version: <OS_VERSION>" },
    };
}

fn literals(scratch: *Scratch, env: Env, extra: []const normalize.Literal) ![]const normalize.Literal {
    const a = scratch.arena();
    var list: std.ArrayList(normalize.Literal) = .empty;
    try list.appendSlice(a, &scratch.today_before);
    try list.appendSlice(a, &try todayLiterals(a));
    try list.appendSlice(a, &try environmentLiterals(a));
    try list.appendSlice(a, &.{
        .{ .needle = scratch.root, .placeholder = "<ROOT>" },
        .{ .needle = scratch.spelled_root, .placeholder = "<ROOT>" },
        .{ .needle = env.version, .placeholder = "<VERSION>" },
    });
    try list.appendSlice(a, extra);
    return list.items;
}

fn loadCassette(a: std.mem.Allocator, dir: []const u8) ![]const []const u8 {
    var bodies: std.ArrayList([]const u8) = .empty;
    var index: usize = 1;
    while (true) : (index += 1) {
        const path = try std.fmt.allocPrint(a, "{s}/sse-{d:0>3}.txt", .{ dir, index });
        const body = std.Io.Dir.cwd().readFileAlloc(io, path, a, .limited(16 << 20)) catch |err| switch (err) {
            error.FileNotFound => break,
            else => return err,
        };
        try bodies.append(a, body);
    }
    if (bodies.items.len == 0) return error.EmptyCassette;
    return bodies.items;
}

fn renderRequest(a: std.mem.Allocator, raw: []const u8) ![]const u8 {
    const split = std.mem.indexOf(u8, raw, "\r\n\r\n") orelse return error.MalformedRequest;
    var out: std.ArrayList(u8) = .empty;
    var lines = std.mem.splitSequence(u8, raw[0..split], "\r\n");
    while (lines.next()) |line| {
        if (std.mem.indexOfScalar(u8, line, ':')) |colon| {
            const name = line[0..colon];
            if (std.ascii.eqlIgnoreCase(name, "host") or std.ascii.eqlIgnoreCase(name, "content-length") or std.ascii.eqlIgnoreCase(name, "transfer-encoding")) continue;
        }
        try out.print(a, "{s}\n", .{line});
    }
    try out.append(a, '\n');
    try out.appendSlice(a, try normalize.splitJson(a, try requestBody(a, raw)));
    return out.items;
}

fn requestBody(a: std.mem.Allocator, raw: []const u8) ![]const u8 {
    const split = std.mem.indexOf(u8, raw, "\r\n\r\n") orelse return error.MalformedRequest;
    var lines = std.mem.splitSequence(u8, raw[0..split], "\r\n");
    const body = raw[split + 4 ..];
    while (lines.next()) |line| {
        const colon = std.mem.indexOfScalar(u8, line, ':') orelse continue;
        if (std.ascii.eqlIgnoreCase(line[0..colon], "transfer-encoding") and std.mem.indexOf(u8, line, "chunked") != null) return dechunk(a, body);
    }
    return body;
}

fn checkPromptReuse(checker: *Checker, a: std.mem.Allocator, expected_dir: []const u8, server: *harness.MockServer, continuations: ?[]const prefix.Continuation) !void {
    var bodies: std.ArrayList([]const u8) = .empty;
    for (0..server.requestCount()) |index| try bodies.append(a, try requestBody(a, server.requestAt(index).?.raw));
    const links = continuations orelse try consecutive(a, bodies.items.len);
    for (links) |link| {
        if (link.from == 0 or link.from >= link.to or link.to > bodies.items.len) {
            std.debug.print("{s}: continuation request-{d:0>3} -> request-{d:0>3} names a request the run did not send ({d} sent)\n", .{ expected_dir, link.from, link.to, bodies.items.len });
            checker.failures += 1;
            continue;
        }
        const found = try prefix.firstBreak(a, bodies.items[link.from - 1], bodies.items[link.to - 1], link.reuse) orelse continue;
        std.debug.print("{s}: request-{d:0>3} does not keep request-{d:0>3}'s prompt as its prefix ({s}): {s}\n", .{ expected_dir, link.to, link.from, @tagName(link.reuse), try prefix.describe(a, found) });
        checker.failures += 1;
    }
}

fn consecutive(a: std.mem.Allocator, count: usize) ![]const prefix.Continuation {
    var links: std.ArrayList(prefix.Continuation) = .empty;
    for (1..@max(count, 1)) |from| try links.append(a, .{ .from = from, .to = from + 1 });
    return links.items;
}

fn dechunk(a: std.mem.Allocator, body: []const u8) ![]const u8 {
    var out: std.ArrayList(u8) = .empty;
    var rest = body;
    while (true) {
        const eol = std.mem.indexOf(u8, rest, "\r\n") orelse return error.MalformedChunk;
        const size = try std.fmt.parseInt(usize, rest[0..eol], 16);
        rest = rest[eol + 2 ..];
        if (size == 0) break;
        if (rest.len < size + 2) return error.MalformedChunk;
        try out.appendSlice(a, rest[0..size]);
        rest = rest[size + 2 ..];
    }
    return out.items;
}

fn copyTree(a: std.mem.Allocator, from: []const u8, to: []const u8, substitutions: []const normalize.Literal) !void {
    var dir = std.Io.Dir.cwd().openDir(io, from, .{ .iterate = true }) catch |err| switch (err) {
        error.FileNotFound => return,
        else => return err,
    };
    defer dir.close(io);
    var walker = try dir.walk(a);
    defer walker.deinit();
    while (try walker.next(io)) |entry| {
        const target = try std.fs.path.join(a, &.{ to, entry.path });
        switch (entry.kind) {
            .directory => try std.Io.Dir.cwd().createDirPath(io, target),
            .file => {
                var bytes = try entry.dir.readFileAlloc(io, entry.basename, a, .limited(16 << 20));
                for (substitutions) |rule| bytes = try std.mem.replaceOwned(u8, a, bytes, rule.needle, rule.placeholder);
                if (std.fs.path.dirname(target)) |parent| try std.Io.Dir.cwd().createDirPath(io, parent);
                try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = target, .data = bytes });
            },
            else => return error.UnsupportedFixtureEntry,
        }
    }
}

test "on-disk session written by an earlier build reads back the same" {
    const env = try Env.load();
    var scratch: Scratch = undefined;
    try scratch.init();
    defer scratch.deinit();
    const a = scratch.arena();
    const fixture = try std.fs.path.join(a, &.{ env.contract_root, "state_fixture" });
    const cwd_hash = cc.transcript.hashCwd(scratch.work);
    const project = try std.fs.path.join(a, &.{ scratch.state, "projects", &cwd_hash });
    try copyTree(a, try std.fs.path.join(a, &.{ fixture, "projects", "PROJECT" }), project, &.{});

    var out: std.ArrayList(u8) = .empty;
    const sessions = try cc.transcript.listSessions(scratch.work, .{ .path = scratch.state }, a);
    std.mem.sort(cc.transcript.SessionListEntry, sessions, {}, struct {
        fn lt(_: void, lhs: cc.transcript.SessionListEntry, rhs: cc.transcript.SessionListEntry) bool {
            return std.mem.lessThan(u8, lhs.id, rhs.id);
        }
    }.lt);
    for (sessions) |entry| {
        try out.print(a, "session {s}\ntitle: {s}\nmodel: {s}\nmessages: {d}\n", .{ entry.id, entry.title, entry.model, entry.message_count });
        var conversation = cc.conversation.Conversation.init(testing.allocator);
        defer conversation.deinit();
        try cc.transcript.loadTranscript(&conversation, entry.path, testing.allocator);
        try out.print(a, "compact_boundary: {d}\ncompact_summary: {s}\n", .{ conversation.compact_boundary, conversation.compact_summary orelse "null" });
        for (conversation.messages.items) |*message| {
            var aw: std.Io.Writer.Allocating = .init(a);
            try cc.transcript.Writer.renderMessageJson(&aw.writer, message);
            try out.print(a, "{s}\n", .{aw.written()});
        }
    }
    try env.store().expect(a, "state_fixture/read-back.txt", out.items);
}

const sdk = @import("agentcore-sdk");
const wire = sdk.types;
const psync = @import("platform").sync;

const abi_scenario = "abi_session";

const AbiEvents = struct {
    mutex: psync.Mutex = .{},
    bytes: std.ArrayList(u8) = .empty,

    fn event(raw: ?*anyopaque, _: ?*const wire.RunContextV1, payload: wire.BytesViewV1) callconv(.c) u32 {
        const self: *AbiEvents = @ptrCast(@alignCast(raw.?));
        const bytes = sdk.borrowedBytes(payload) catch return wire.EVENT_CONTINUE;
        self.mutex.lock();
        defer self.mutex.unlock();
        self.bytes.appendSlice(std.heap.c_allocator, bytes) catch {};
        self.bytes.append(std.heap.c_allocator, '\n') catch {};
        return wire.EVENT_CONTINUE;
    }

    fn take(self: *AbiEvents, a: std.mem.Allocator) ![]const u8 {
        self.mutex.lock();
        defer self.mutex.unlock();
        const out = try a.dupe(u8, self.bytes.items);
        self.bytes.clearRetainingCapacity();
        return out;
    }
};

const CheckpointBytes = struct {
    bytes: std.ArrayList(u8) = .empty,
    read_offset: usize = 0,

    fn sink(self: *CheckpointBytes) wire.CheckpointSinkV1 {
        var result = std.mem.zeroes(wire.CheckpointSinkV1);
        result.struct_size = @sizeOf(wire.CheckpointSinkV1);
        result.ctx = self;
        result.write = write;
        return result;
    }

    fn source(self: *CheckpointBytes) wire.CheckpointSourceV1 {
        self.read_offset = 0;
        var result = std.mem.zeroes(wire.CheckpointSourceV1);
        result.struct_size = @sizeOf(wire.CheckpointSourceV1);
        result.ctx = self;
        result.read = read;
        return result;
    }

    fn write(raw: ?*anyopaque, chunk: wire.BytesViewV1) callconv(.c) u32 {
        const self: *CheckpointBytes = @ptrCast(@alignCast(raw.?));
        const part = sdk.borrowedBytes(chunk) catch return wire.CHECKPOINT_IO_FATAL;
        self.bytes.appendSlice(std.heap.c_allocator, part) catch return wire.CHECKPOINT_IO_FATAL;
        return wire.CHECKPOINT_IO_OK;
    }

    fn read(raw: ?*anyopaque, destination: ?[*]u8, capacity: u64, out_len: ?*u64) callconv(.c) u32 {
        const self: *CheckpointBytes = @ptrCast(@alignCast(raw.?));
        const remaining = self.bytes.items[self.read_offset..];
        const count: usize = @min(@as(usize, @intCast(capacity)), remaining.len);
        if (count > 0) @memcpy(destination.?[0..count], remaining[0..count]);
        self.read_offset += count;
        out_len.?.* = count;
        return wire.CHECKPOINT_IO_OK;
    }
};

fn checkpointLimits() wire.CheckpointLimitsV1 {
    var limits = std.mem.zeroes(wire.CheckpointLimitsV1);
    limits.struct_size = @sizeOf(wire.CheckpointLimitsV1);
    limits.hard_bytes = 16 * 1024 * 1024;
    limits.max_section_bytes = 8 * 1024 * 1024;
    limits.max_string_bytes = 1024 * 1024;
    limits.max_messages = 1024;
    limits.max_blocks_per_message = 64;
    limits.chunk_bytes = 4096;
    return limits;
}

fn expectOk(api: sdk.Api, diagnostic: *wire.OwnedBytesV1, status: u32, what: []const u8) !void {
    if (status == wire.STATUS_OK) return;
    const text = sdk.borrowedBytes(.{ .ptr = diagnostic.ptr, .len = diagnostic.len }) catch "";
    std.debug.print("AgentCore {s} returned status {d}: {s}\n", .{ what, status, text });
    api.bufferRelease()(diagnostic);
    return error.AgentCoreCallFailed;
}

fn runAbiText(api: sdk.Api, session: ?*wire.SessionHandle, run_id: u64, prompt: []const u8, diagnostic: *wire.OwnedBytesV1) !wire.RunResultV1 {
    var options = std.mem.zeroes(wire.RunOptionsV1);
    options.struct_size = @sizeOf(wire.RunOptionsV1);
    options.max_turns = 4;
    var result = std.mem.zeroes(wire.RunResultV1);
    try expectOk(api, diagnostic, api.session().runText(session, run_id, sdk.bytesView(prompt), &options, &result, diagnostic), "runText");
    return result;
}

test "AgentCore ABI: CoreEvents and requests of a Run, and restoring a checkpoint an earlier build exported" {
    const env = try Env.load();
    var checker: Checker = .{ .store = env.store() };
    var scratch: Scratch = undefined;
    try scratch.init();
    defer scratch.deinit();
    const a = scratch.arena();
    const dir = try std.fs.path.join(a, &.{ env.contract_root, "scenarios", abi_scenario });
    try copyTree(a, try std.fs.path.join(a, &.{ dir, "work" }), scratch.work, &.{});
    const server = try harness.MockServer.startCassette(try loadCassette(a, dir), 0);
    defer server.stop();
    const base_url = try server.urlOwned(a);

    var library = try std.DynLib.open(env.agentcore_shared);
    defer library.close();
    const get_api = library.lookup(*const fn (u32) callconv(.c) ?*const anyopaque, "metask_agentcore_get_api") orelse return error.MissingDiscoverySymbol;
    const api = try sdk.Api.validate(get_api(wire.ABI_VERSION_V1));

    var diagnostic = std.mem.zeroes(wire.OwnedBytesV1);
    var runtime_config = std.mem.zeroes(wire.RuntimeConfigV1);
    runtime_config.struct_size = @sizeOf(wire.RuntimeConfigV1);
    var runtime: ?*wire.RuntimeHandle = null;
    try expectOk(api, &diagnostic, api.runtime().create()(&runtime_config, null, &runtime, &diagnostic), "runtime.create");
    defer _ = api.runtime().destroy()(runtime, &diagnostic);

    var host = std.mem.zeroes(wire.SessionHostConfigV1);
    host.struct_size = @sizeOf(wire.SessionHostConfigV1);
    host.provider_kind_code = wire.PROVIDER_ANTHROPIC;
    host.permission_mode_code = wire.PERMISSION_FULL_ACCESS;
    host.shell_policy_code = wire.SHELL_DISABLED;
    host.api_key = sdk.bytesView("sk-contract");
    host.base_url = sdk.bytesView(base_url);
    host.workspace_root = sdk.bytesView(scratch.work);
    host.workspace_home = sdk.bytesView(scratch.home);
    var session_config = std.mem.zeroes(wire.SessionCreateConfigV1);
    session_config.struct_size = @sizeOf(wire.SessionCreateConfigV1);
    session_config.host = &host;
    session_config.model = sdk.bytesView("claude-sonnet-4-20250514");
    var events: AbiEvents = .{};
    defer events.bytes.deinit(std.heap.c_allocator);
    var callbacks = std.mem.zeroes(wire.SessionCallbacksV1);
    callbacks.struct_size = @sizeOf(wire.SessionCallbacksV1);
    callbacks.ctx = &events;
    callbacks.on_event = AbiEvents.event;

    var session: ?*wire.SessionHandle = null;
    try expectOk(api, &diagnostic, api.session().create()(runtime, &session_config, &callbacks, &session, &diagnostic), "session.create");
    const first = try runAbiText(api, session, 1, "read the notes", &diagnostic);
    const first_events = try events.take(a);

    var exported: CheckpointBytes = .{};
    defer exported.bytes.deinit(std.heap.c_allocator);
    var limits = checkpointLimits();
    var sink = exported.sink();
    var export_config = std.mem.zeroes(wire.CheckpointExportConfigV1);
    export_config.struct_size = @sizeOf(wire.CheckpointExportConfigV1);
    export_config.limits = &limits;
    export_config.sink = &sink;
    var export_result = std.mem.zeroes(wire.CheckpointExportResultV1);
    try expectOk(api, &diagnostic, api.sessionControl().exportCheckpoint()(session, &export_config, &export_result, &diagnostic), "exportCheckpoint");
    try expectOk(api, &diagnostic, api.session().destroy()(session, &diagnostic), "session.destroy");
    session = null;

    const fixture_path = try std.fs.path.join(a, &.{ dir, "checkpoint.bin" });
    const fixture = std.Io.Dir.cwd().readFileAlloc(io, fixture_path, a, .limited(16 << 20)) catch |err| switch (err) {
        error.FileNotFound => blk: {
            if (env.mode != .update) {
                std.debug.print("contract fixture missing: {s}\n", .{fixture_path});
                return error.ContractSnapshotMissing;
            }
            try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = fixture_path, .data = exported.bytes.items });
            break :blk try a.dupe(u8, exported.bytes.items);
        },
        else => return err,
    };
    var stored: CheckpointBytes = .{};
    defer stored.bytes.deinit(std.heap.c_allocator);
    try stored.bytes.appendSlice(std.heap.c_allocator, fixture);
    var source = stored.source();
    var restore_config = std.mem.zeroes(wire.SessionRestoreConfigV1);
    restore_config.struct_size = @sizeOf(wire.SessionRestoreConfigV1);
    restore_config.host = &host;
    restore_config.source = &source;
    restore_config.limits = &limits;
    var restore_report = std.mem.zeroes(wire.OwnedBytesV1);
    try expectOk(api, &diagnostic, api.sessionControl().restore()(runtime, &restore_config, &callbacks, &session, &restore_report, &diagnostic), "restore");
    const report = try a.dupe(u8, try sdk.borrowedBytes(.{ .ptr = restore_report.ptr, .len = restore_report.len }));
    api.bufferRelease()(&restore_report);
    const second = try runAbiText(api, session, 2, "what did the notes say?", &diagnostic);
    const second_events = try events.take(a);
    try expectOk(api, &diagnostic, api.session().destroy()(session, &diagnostic), "session.destroy");

    const provider = try std.fmt.allocPrint(a, "127.0.0.1:{d}", .{server.port});
    const rules: normalize.Rules = .{ .literals = try literals(&scratch, env, &.{.{ .needle = provider, .placeholder = "<PROVIDER>" }}) };
    const expected_dir = try std.fmt.allocPrint(a, "scenarios/{s}/expected", .{abi_scenario});
    if (env.mode == .update) try std.Io.Dir.cwd().deleteTree(io, try std.fs.path.join(a, &.{ env.contract_root, expected_dir }));
    var results: std.ArrayList(u8) = .empty;
    try results.print(a, "run: stop_reason {d}, turns {d}, tool_calls {d}\n", .{ first.stop_reason_code, first.turns, first.tool_calls });
    try results.print(a, "export: generation {d}\n", .{export_result.checkpoint_generation});
    try results.print(a, "restore report: {s}\n", .{report});
    try results.print(a, "run after restore: stop_reason {d}, turns {d}, tool_calls {d}\n", .{ second.stop_reason_code, second.turns, second.tool_calls });
    try checker.expect(a, try std.fs.path.join(a, &.{ expected_dir, "results.txt" }), try normalize.apply(a, results.items, rules));
    try checker.expect(a, try std.fs.path.join(a, &.{ expected_dir, "events-run.jsonl" }), try normalize.apply(a, first_events, rules));
    try checker.expect(a, try std.fs.path.join(a, &.{ expected_dir, "events-after-restore.jsonl" }), try normalize.apply(a, second_events, rules));
    for (0..server.requestCount()) |index| {
        const text = try renderRequest(a, server.requestAt(index).?.raw);
        const name = try std.fmt.allocPrint(a, "request-{d:0>3}.txt", .{index + 1});
        try checker.expect(a, try std.fs.path.join(a, &.{ expected_dir, name }), try normalize.apply(a, text, rules));
    }
    try checkPromptReuse(&checker, a, expected_dir, server, &.{.{ .from = 1, .to = 2 }});
    try checker.finish();
}
