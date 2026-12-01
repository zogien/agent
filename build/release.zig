const std = @import("std");
const root = @import("../build.zig");

pub fn add(b: *std.Build) *std.Build.Step {
    const release_documents = root.parseJsonFile(b, struct {
        schema: []const u8,
        files: []const struct { source: []const u8, destination: []const u8 },
    }, "release/documents.json");
    if (!std.mem.eql(u8, release_documents.schema, "metacodes.release-documents/v1"))
        @panic("unsupported release documents manifest");
    const release_docs_step = b.step("release:docs", "Stage only release documents and licences, without compiling the product");
    for (release_documents.files) |document| {
        const destination = std.mem.replaceOwned(u8, b.allocator, document.destination, "{version}", root.manifest.version) catch @panic("OOM");
        const install_document = b.addInstallFileWithDir(b.path(document.source), .prefix, destination);
        release_docs_step.dependOn(&install_document.step);
    }
    return release_docs_step;
}
