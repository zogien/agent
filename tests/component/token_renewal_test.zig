const std = @import("std");
const harness = @import("harness");
const cc = @import("test_core");

const ACCESS_1 = "fake-renewal-access-0001";
const ACCESS_2 = "fake-renewal-access-0002";

const MESSAGES_FINAL =
    "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_2\",\"role\":\"assistant\",\"model\":\"x\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}\n\n" ++
    "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n" ++
    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"done\"}}\n\n" ++
    "data: {\"type\":\"content_block_stop\",\"index\":0}\n\n" ++
    "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\n" ++
    "data: {\"type\":\"message_stop\"}\n\n";

const CHAT_FINAL =
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"done\"},\"finish_reason\":null}]}\n\n" ++
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":1}}\n\n" ++
    "data: [DONE]\n\n";

const Wire = enum { messages, chat_completions };

fn requestLine(server: *harness.MockServer, index: usize) []const u8 {
    const captured = server.requestAt(index) orelse return "";
    const end = std.mem.indexOf(u8, captured.raw, "\r\n") orelse captured.raw.len;
    return captured.raw[0..end];
}

fn bearer(server: *harness.MockServer, index: usize) []const u8 {
    const captured = server.requestAt(index) orelse return "";
    var lines = std.mem.splitSequence(u8, captured.raw, "\r\n");
    while (lines.next()) |line| {
        if (line.len == 0) break;
        const colon = std.mem.indexOfScalar(u8, line, ':') orelse continue;
        if (!std.ascii.eqlIgnoreCase(std.mem.trim(u8, line[0..colon], " "), "authorization")) continue;
        const value = std.mem.trim(u8, line[colon + 1 ..], " ");
        if (!std.mem.startsWith(u8, value, "Bearer ")) return "";
        return value["Bearer ".len..];
    }
    return "";
}

fn expectRequest(server: *harness.MockServer, index: usize, path: []const u8, token: ?[]const u8) !void {
    const line = requestLine(server, index);
    errdefer std.debug.print("request {d}: {s}\n", .{ index, line });
    try std.testing.expect(std.mem.startsWith(u8, line, "POST "));
    try std.testing.expect(std.mem.startsWith(u8, line["POST ".len..], path));
    if (token) |expected| try std.testing.expectEqualStrings(expected, bearer(server, index));
}

fn messagesPath(wire: Wire) []const u8 {
    return switch (wire) {
        .messages => "/v1/messages",
        .chat_completions => "/v1/chat/completions",
    };
}

fn finalAnswer(wire: Wire) []const u8 {
    return switch (wire) {
        .messages => MESSAGES_FINAL,
        .chat_completions => CHAT_FINAL,
    };
}

const Renewal = struct {
    calls: usize = 0,

    fn beforeSend(ctx: *anyopaque, allocator: std.mem.Allocator, token: []const u8) anyerror!?[]u8 {
        const self: *Renewal = @ptrCast(@alignCast(ctx));
        try std.testing.expectEqualStrings(ACCESS_1, token);
        self.calls += 1;
        if (self.calls == 1) return null;
        return try allocator.dupe(u8, ACCESS_2);
    }
};

fn checkRenewal(comptime wire: Wire) !void {
    const a = std.testing.allocator;
    const answer = finalAnswer(wire);
    const server = try harness.MockServer.startCassette(&.{ answer, answer }, 0);
    defer server.stop();
    var io = @import("platform").signal.threadedIo(a, .{});
    defer io.deinit();
    const url = try std.fmt.allocPrint(a, "http://127.0.0.1:{d}{s}", .{ server.port, messagesPath(wire) });
    defer a.free(url);
    var client = switch (wire) {
        .messages => cc.client_mod.Client.initWithBaseUrl(a, io.io(), ACCESS_1, "model", url),
        .chat_completions => cc.api_openai.OpenAIClient.init(a, io.io(), ACCESS_1, "model", url),
    };
    defer client.deinit();
    var renewal: Renewal = .{};
    client.token_refresh.setRenewal(.{ .ctx = &renewal, .run = Renewal.beforeSend });
    const messages = [_]cc.types_mod.ApiMessage{
        .{ .role = .user, .content = &.{.{ .text = "hello" }} },
    };
    for ([_][]const u8{ ACCESS_1, ACCESS_2 }, 0..) |expected, index| {
        var response = try client.provider().sendStream(&messages, null, null, null, null, null, "");
        defer response.deinit();
        try expectRequest(server, index, messagesPath(wire), expected);
    }
    try std.testing.expectEqual(@as(usize, 2), server.requestCount());
    try std.testing.expectEqual(@as(usize, 2), renewal.calls);
}

test "L2 token renewal: Messages renews between requests" {
    try checkRenewal(.messages);
}

test "L2 token renewal: Chat Completions renews between requests" {
    try checkRenewal(.chat_completions);
}
