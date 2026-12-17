const agentcore = @import("agentcore");

pub fn main() !void {
    _ = try agentcore.Api.discover();
}
