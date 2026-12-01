//! W5 可移植路径/环境（跨平台移植 roadmap，tinykg node 8870）。
//!
//! POSIX 特有的路径/环境常量在 Windows 上不同：
//! - null 设备：`/dev/null` → `NUL`
//! - home：`$HOME` → `$USERPROFILE`（Windows 不设 HOME）
//! - 临时目录：`$TMPDIR` or `/tmp` → `$TEMP` / `$TMP`
//!
//! `std.c.getenv` 本身在 windows-gnu(MSVCRT getenv)可编译，故直接 getenv("HOME") 不是**编译**
//! 阻塞，但在 Windows 上返回 null（HOME 未设）= 运行时行为错误。本模块提供带正确回退的中立入口。

const std = @import("std");
const builtin = @import("builtin");

const is_windows = builtin.os.tag == .windows;

/// null 设备路径（丢弃写入的目标，如子进程 stderr 重定向）。
pub const null_device: [*:0]const u8 = if (is_windows) "NUL" else "/dev/null";

// shell 选择在 core/shell.zig(Windows 系统自带 PowerShell/cmd;Bash 工具装了 Git Bash 时用 Git Bash)。

fn envNonEmpty(name: [*:0]const u8) ?[]const u8 {
    const v = std.c.getenv(name) orelse return null;
    const s = std.mem.span(v);
    return if (s.len > 0) s else null;
}

// Windows 环境块是 UTF-16;窄字符 `getenv` 给的是按进程 ANSI 代码页转过的字节,中文用户名下
// (`C:\Users\张三`)不是 UTF-8——喂给 platform/fs 的宽字符入口会被当成非法 UTF-8 拒掉,而
// 从前的窄字符 `_open`/`_mkdir` 恰好用同一个代码页解回去,所以"看起来能用"。这里改从
// `GetEnvironmentVariableW` 读、转成 UTF-8 写进**每个公开函数自己的静态缓冲**(#121 输入侧)。
// 静态缓冲:homeDir/tempDir 的返回值被调用方长期持有(App 配置),不能借用栈;每次调用都重新
// 读环境(测试会 setEnv 后再调),并发调用写入同样的字节,无害。
var home_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;
var temp_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;
var state_home_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;
var codex_home_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;
var launcher_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;
var git_bash_utf8: if (is_windows) [std.fs.max_path_bytes]u8 else void = undefined;

fn envNonEmptyW(name: [*:0]const u16, out: []u8) ?[]const u8 {
    var wbuf: [std.os.windows.PATH_MAX_WIDE + 1]u16 = undefined;
    const n = GetEnvironmentVariableW(name, &wbuf, wbuf.len);
    if (n == 0 or n >= wbuf.len) return null;
    if (out.len < @as(usize, n) * 3) return null; // utf16LeToUtf8 不做输出边界检查
    const len = std.unicode.utf16LeToUtf8(out, wbuf[0..n]) catch return null;
    return if (len > 0) out[0..len] else null;
}
extern "kernel32" fn GetEnvironmentVariableW(lpName: [*:0]const u16, lpBuffer: [*]u16, nSize: u32) callconv(.winapi) u32;

/// 用户 home 目录。POSIX=$HOME;Windows=$HOME 优先(少见但尊重)否则 $USERPROFILE,UTF-8。
/// 返回 null=均未设(调用方决定 error.NoHome / 兜底)。
pub fn homeDir() ?[]const u8 {
    if (is_windows) {
        if (envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("HOME"), &home_utf8)) |h| return h;
        if (envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("USERPROFILE"), &home_utf8)) |u| return u;
        return null;
    }
    return envNonEmpty("HOME");
}

/// `METACODES_HOME`(util/state_root.zig 的状态根覆盖),UTF-8;空值=未设。
pub fn metacodesHomeEnv() ?[]const u8 {
    if (is_windows) return envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("METACODES_HOME"), &state_home_utf8);
    return envNonEmpty("METACODES_HOME");
}

/// `CODEX_HOME`(Codex CLI 的配置根,缺省 `~/.codex`),UTF-8;空值=未设。只用于读取
/// Codex 的 skills / config.toml 做兼容,metacodes 自己的状态不放在这里。
pub fn codexHomeEnv() ?[]const u8 {
    if (is_windows) return envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("CODEX_HOME"), &codex_home_utf8);
    return envNonEmpty("CODEX_HOME");
}

/// `METACODES_BWRAP`: the bubblewrap executable the Linux sandbox uses
/// instead of `/usr/bin/bwrap` / `/bin/bwrap` (sandbox/bwrap.zig); empty =
/// unset. Linux only: no other platform has the backend.
pub fn bwrapEnv() ?[]const u8 {
    if (builtin.os.tag != .linux) return null;
    return envNonEmpty("METACODES_BWRAP");
}

/// The variable the launcher `metacodes install` writes sets to its own path
/// (`$0`) before it execs the installed executable (app/install.zig
/// `launcherBody`), so messages can name the command the user ran (#482).
pub const launcher_env_name = "METACODES_LAUNCHER";

/// `METACODES_LAUNCHER`, UTF-8. An empty value is unset.
/// Callers must validate the launcher before trusting the value.
pub fn launcherEnv() ?[]const u8 {
    if (is_windows) return envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral(launcher_env_name), &launcher_utf8);
    return envNonEmpty(launcher_env_name);
}

pub const git_bash_env_name = "METACODES_GIT_BASH_PATH";

pub fn gitBashEnv() ?[]const u8 {
    if (!is_windows) return null;
    return envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral(git_bash_env_name), &git_bash_utf8);
}

/// 当前进程完整环境,`KEY=VALUE` UTF-8 串(arena 持有)。MCP stdio server 的子进程环境由此
/// 构造(Claude Code 语义:继承;Codex 语义:按 allowlist 挑选)。Windows 从
/// `GetEnvironmentStringsW` 读(UTF-16 → UTF-8),不走按 ANSI 代码页转码的窄 `environ`。
pub fn environment(arena: std.mem.Allocator) error{OutOfMemory}![]const [:0]const u8 {
    var out: std.ArrayList([:0]const u8) = .empty;
    if (is_windows) {
        const block = GetEnvironmentStringsW() orelse return out.toOwnedSlice(arena);
        defer _ = FreeEnvironmentStringsW(block);
        var index: usize = 0;
        while (block[index] != 0) {
            const start = index;
            while (block[index] != 0) index += 1;
            const utf8 = std.unicode.utf16LeToUtf8AllocZ(arena, block[start..index]) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => null,
            };
            if (utf8) |entry| try out.append(arena, entry);
            index += 1;
        }
        return out.toOwnedSlice(arena);
    }
    var cursor: [*:null]const ?[*:0]const u8 = @ptrCast(std.c.environ);
    while (cursor[0]) |entry| : (cursor += 1) {
        try out.append(arena, try arena.dupeZ(u8, std.mem.span(entry)));
    }
    return out.toOwnedSlice(arena);
}

extern "kernel32" fn GetEnvironmentStringsW() callconv(.winapi) ?[*]u16;
extern "kernel32" fn FreeEnvironmentStringsW(block: [*]u16) callconv(.winapi) c_int;

/// 临时目录。POSIX=$TMPDIR or /tmp;Windows=$TEMP or $TMP or C:\Windows\Temp,UTF-8。
pub fn tempDir() []const u8 {
    if (is_windows) {
        return envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("TEMP"), &temp_utf8) orelse
            envNonEmptyW(std.unicode.utf8ToUtf16LeStringLiteral("TMP"), &temp_utf8) orelse
            "C:\\Windows\\Temp";
    }
    return envNonEmpty("TMPDIR") orelse "/tmp";
}

test "homeDir 在 POSIX 返回 $HOME（测试环境设了 HOME）" {
    if (is_windows) return;
    // CI/本地测试环境 HOME 一般有值；若无则跳过断言（不制造假失败）。
    if (homeDir()) |h| {
        try std.testing.expect(h.len > 0);
    }
}

// 进程环境变量写入(主要测试用:设/清一个 env 再验行为)。POSIX setenv/unsetenv;
// Windows msvcrt _putenv_s(name,value)(空 value = 删除)。
extern "c" fn setenv(name: [*:0]const u8, value: [*:0]const u8, overwrite: c_int) c_int;
extern "c" fn unsetenv(name: [*:0]const u8) c_int;
extern "c" fn _putenv_s(name: [*:0]const u8, value: [*:0]const u8) c_int;

pub fn setEnv(name: [*:0]const u8, value: [*:0]const u8) void {
    if (is_windows) {
        _ = _putenv_s(name, value);
    } else {
        _ = setenv(name, value, 1);
    }
}

pub fn unsetEnv(name: [*:0]const u8) void {
    _ = unsetEnvChecked(name);
}

/// 删除一个环境变量并报告 libc/MSVCRT 是否接受了操作。
///
/// 凭证等安全边界不能沿用 `unsetEnv` 的 best-effort 语义：若删除失败，调用方必须
/// fail closed，而不是继续启动会继承父环境的工具子进程。
pub fn unsetEnvChecked(name: [*:0]const u8) bool {
    if (is_windows) {
        return _putenv_s(name, "") == 0; // 空值 = 删除
    } else {
        return unsetenv(name) == 0;
    }
}

/// 测试 seam(仅测试构建存在;生产构建为 void,不可误用):把 `selfExePath` 观测到的
/// **被调用路径**替换成任意值,用来在进程内复现"经别处 symlink 启动"——macOS 的
/// `_NSGetExecutablePath` 返回的就是 symlink 自身,而 zig 测试二进制永远从真路径起。
/// 串行 test runner 内设置后必须 defer 复位为 null。
pub var test_self_exe_override: if (builtin.is_test) ?[]const u8 else void =
    if (builtin.is_test) null else {};

/// 本进程可执行文件的**被调用路径**(**不依赖 argv[0]**,PATH 裸名启动也可靠)。写进 buf,
/// 返回 slice;失败/不支持平台 → null。macOS `_NSGetExecutablePath` / Linux `/proc/self/exe` /
/// Windows `GetModuleFileNameW`。
///
/// **不解 symlink**:`ln -s <prefix>/bin/metacodes ~/bin/metacodes` 安装后,macOS 返回的是
/// `~/bin/metacodes`(Linux 的 /proc/self/exe 已由内核解好)。凡是要从自身位置推导相邻
/// 产物(bin/rg、libexec/metacodes/<kernel>、vendor/tinykg)的,必须用 `selfExeRealPath`;
/// 本函数只给"再次执行自己"这类不关心物理位置的消费方(swarm teammate fork-exec)。
pub fn selfExePath(buf: []u8) ?[]const u8 {
    if (comptime builtin.is_test) {
        if (test_self_exe_override) |forced| {
            if (forced.len >= buf.len) return null;
            @memcpy(buf[0..forced.len], forced);
            return buf[0..forced.len];
        }
    }
    switch (builtin.os.tag) {
        .macos, .ios => {
            var size: u32 = @intCast(buf.len);
            if (_NSGetExecutablePath(buf.ptr, &size) != 0) return null;
            const len = std.mem.indexOfScalar(u8, buf[0..@min(buf.len, size + 1)], 0) orelse return null;
            return buf[0..len];
        },
        .linux => {
            const n = std.c.readlink("/proc/self/exe", buf.ptr, buf.len);
            if (n <= 0) return null;
            // 恰好塞满 = 可能被截断(readlink 不补 NUL 也不报错)→ 拒绝,勿返回截断路径。
            if (@as(usize, @intCast(n)) >= buf.len) return null;
            return buf[0..@intCast(n)];
        },
        .windows => return windowsModulePath(null, buf),
        else => return null,
    }
}
extern "c" fn _NSGetExecutablePath(buf: [*]u8, size: *u32) c_int;

/// 本进程可执行文件的**物理路径**:`selfExePath` 再经 `fs.finalPath` 解 symlink/junction 与 `.`/`..`
/// (Windows 走 CreateFileW + GetFinalPathNameByHandleW,#140;`fs.realpath` 在 Windows 是词法的,解不开)。
/// 相邻产物定位(toolchain 的 rg / Lean kernel、KgClient 的 vendored tinykg)的唯一入口——
/// 三处解析器共用此函数,不再各自决定要不要解 symlink(2026-09-21 实测:经 ~/bin symlink
/// 启动的 release 布局,rg 与两个 kernel 落到 ~/bin 找不到,只有已 realpath 的 tinykg 命中)。
///
/// 被调用路径必须是**绝对路径**,否则直接返回 null、连 realpath 都不做:相对路径在进程 chdir
/// 之后(swarm `--teammate` 进 worktree)会被按新 cwd 解释——POSIX realpath 失败、Windows
/// `_fullpath` 则"成功"地补全成一个错误的绝对路径——相邻查找就可能捡到别的目录里的 rg /
/// kernel,那比 unresolved 更糟(Codex review 2026-09-21;Windows CI 抓到 `_fullpath` 那一半)。
/// 三个 OS 的 selfExePath 生产实现都返回绝对路径,这条只防测试注入与未来的实现漂移。
///
/// finalPath 失败(路径被删、权限)时**回退到被调用路径**而不是返回 null:退化成旧行为,不让
/// 一次解析故障把所有相邻产物变成 unresolved。selfExePath 本身失败也返回 null。
/// 写进 buf,返回 slice。
pub fn selfExeRealPath(buf: []u8) ?[]const u8 {
    var invoked: [std.fs.max_path_bytes + 1]u8 = undefined;
    const invoked_slice = selfExePath(invoked[0 .. invoked.len - 1]) orelse return null;
    if (!std.fs.path.isAbsolute(invoked_slice)) return null;
    invoked[invoked_slice.len] = 0;
    var resolved_buf: [std.fs.max_path_bytes]u8 = undefined;
    const resolved: []const u8 = if (@import("fs.zig").finalPath(invoked[0..invoked_slice.len :0], &resolved_buf)) |r|
        std.mem.span(r)
    else
        invoked_slice;
    if (resolved.len >= buf.len) return null;
    @memcpy(buf[0..resolved.len], resolved);
    return buf[0..resolved.len];
}
extern "kernel32" fn GetModuleFileNameW(hModule: ?*anyopaque, lpFilename: [*]u16, nSize: u32) callconv(.winapi) u32;

fn windowsModulePath(module: ?*anyopaque, buf: []u8) ?[]const u8 {
    var wide: [std.os.windows.PATH_MAX_WIDE]u16 = undefined;
    const n = GetModuleFileNameW(module, &wide, wide.len);
    if (n == 0 or n >= wide.len) return null;
    const len = std.unicode.calcWtf8Len(wide[0..n]);
    if (len > buf.len) return null;
    return buf[0 .. std.unicode.utf16LeToUtf8(buf, wide[0..n]) catch return null];
}

extern var __ImageBase: u8;
const DlInfo = extern struct {
    filename: ?[*:0]const u8,
    base: ?*anyopaque,
    symbol: ?[*:0]const u8,
    address: ?*anyopaque,
};
extern "c" fn dladdr(address: *const anyopaque, info: *DlInfo) c_int;

pub fn sharedLibraryRealPath(buf: *[std.fs.max_path_bytes]u8) ?[]const u8 {
    if (builtin.output_mode != .Lib or builtin.link_mode != .dynamic) return null;
    var invoked: [std.fs.max_path_bytes]u8 = undefined;
    const path: [*:0]const u8 = switch (builtin.os.tag) {
        .windows => blk: {
            const name = windowsModulePath(&__ImageBase, invoked[0 .. invoked.len - 1]) orelse return null;
            invoked[name.len] = 0;
            break :blk invoked[0..name.len :0].ptr;
        },
        .linux, .macos => blk: {
            var info: DlInfo = undefined;
            if (dladdr(@ptrCast(&sharedLibraryRealPath), &info) == 0) return null;
            const name = info.filename orelse return null;
            if (std.fs.path.isAbsolute(std.mem.span(name))) break :blk name;
            // dladdr reports the name the Host passed to dlopen. A relative
            // name was resolved against the cwd of that moment, which may
            // have changed since, so ask the kernel which file backs this code.
            const mapped = mappedFilePath(@intFromPtr(&sharedLibraryRealPath), invoked[0 .. invoked.len - 1]) orelse return null;
            invoked[mapped.len] = 0;
            break :blk invoked[0..mapped.len :0].ptr;
        },
        else => return null,
    };
    if (!std.fs.path.isAbsolute(std.mem.span(path))) return null;
    return std.mem.span(@import("fs.zig").finalPath(path, buf) orelse return null);
}

extern "c" fn proc_regionfilename(pid: c_int, address: u64, buffer: [*]u8, buffersize: u32) c_int;

/// Path of the file mapped at `address` in this process, as the kernel
/// records it: Linux `/proc/self/maps`, macOS `proc_regionfilename`.
fn mappedFilePath(address: usize, out: []u8) ?[]const u8 {
    switch (builtin.os.tag) {
        .linux => return linuxMappedFilePath(address, out),
        .macos => {
            const size: u32 = @intCast(@min(out.len, std.math.maxInt(u32)));
            const n = proc_regionfilename(std.c.getpid(), address, out.ptr, size);
            if (n <= 0 or n >= size) return null;
            return out[0..@intCast(n)];
        },
        else => return null,
    }
}

fn linuxMappedFilePath(address: usize, out: []u8) ?[]const u8 {
    const fd = std.c.open("/proc/self/maps", .{ .ACCMODE = .RDONLY, .CLOEXEC = true }, @as(std.c.mode_t, 0));
    if (fd < 0) return null;
    defer _ = std.c.close(fd);
    var buf: [8192]u8 = undefined;
    var len: usize = 0;
    while (true) {
        const n = std.c.read(fd, buf[len..].ptr, buf.len - len);
        if (n < 0) return null;
        len += @intCast(n);
        var start: usize = 0;
        while (std.mem.indexOfScalarPos(u8, buf[0..len], start, '\n')) |end| {
            if (mapsLinePath(buf[start..end], address)) |path| return copyPath(path, out);
            start = end + 1;
        }
        if (n == 0) {
            const last = mapsLinePath(buf[start..len], address) orelse return null;
            return copyPath(last, out);
        }
        std.mem.copyForwards(u8, buf[0 .. len - start], buf[start..len]);
        len -= start;
        if (len == buf.len) return null; // one line longer than the buffer
    }
}

/// The pathname of one `/proc/self/maps` line whose range holds `address`.
/// Null for other ranges, anonymous and pseudo mappings such as `[heap]`, and
/// a file deleted after it was mapped.
fn mapsLinePath(line: []const u8, address: usize) ?[]const u8 {
    var fields = std.mem.tokenizeScalar(u8, line, ' ');
    const range = fields.next() orelse return null;
    const dash = std.mem.indexOfScalar(u8, range, '-') orelse return null;
    const low = std.fmt.parseInt(usize, range[0..dash], 16) catch return null;
    const high = std.fmt.parseInt(usize, range[dash + 1 ..], 16) catch return null;
    if (address < low or address >= high) return null;
    for (0..4) |_| _ = fields.next() orelse return null; // perms, offset, device, inode
    const path = fields.rest();
    if (path.len == 0 or path[0] != '/') return null;
    if (std.mem.endsWith(u8, path, " (deleted)")) return null;
    return path;
}

fn copyPath(path: []const u8, out: []u8) ?[]const u8 {
    if (path.len > out.len) return null;
    @memcpy(out[0..path.len], path);
    return out[0..path.len];
}

test "mapsLinePath names the file whose range holds the address" {
    const library = "7f1c2a400000-7f1c2a421000 r-xp 00001000 08:01 1234567                    /opt/sdk/lib/libmetask_agentcore.so";
    try std.testing.expectEqualStrings("/opt/sdk/lib/libmetask_agentcore.so", mapsLinePath(library, 0x7f1c2a400000).?);
    try std.testing.expectEqualStrings("/opt/sdk/lib/libmetask_agentcore.so", mapsLinePath(library, 0x7f1c2a420fff).?);
    try std.testing.expect(mapsLinePath(library, 0x7f1c2a421000) == null);
    try std.testing.expect(mapsLinePath(library, 0x7f1c2a3fffff) == null);
    try std.testing.expectEqualStrings("/home/me/my sdk/lib/x.so", mapsLinePath("1000-2000 r-xp 00000000 08:01 42 /home/me/my sdk/lib/x.so", 0x1800).?);
    try std.testing.expect(mapsLinePath("1000-2000 rw-p 00000000 00:00 0                          [heap]", 0x1800) == null);
    try std.testing.expect(mapsLinePath("1000-2000 rw-p 00000000 00:00 0", 0x1800) == null);
    try std.testing.expect(mapsLinePath("1000-2000 r-xp 00000000 08:01 42 /tmp/x.so (deleted)", 0x1800) == null);
    try std.testing.expect(mapsLinePath("not a mapping", 0x1800) == null);
}

test "mappedFilePath names the file behind this code" {
    if (builtin.os.tag != .linux and builtin.os.tag != .macos) return error.SkipZigTest;
    var out: [std.fs.max_path_bytes]u8 = undefined;
    const mapped = mappedFilePath(@intFromPtr(&mapsLinePath), &out) orelse return error.TestUnexpectedResult;
    try std.testing.expect(std.fs.path.isAbsolute(mapped));
    var exe_buf: [std.fs.max_path_bytes]u8 = undefined;
    const exe = selfExeRealPath(&exe_buf) orelse return error.SkipZigTest;
    try std.testing.expectEqualStrings(std.fs.path.basename(exe), std.fs.path.basename(mapped));
}

/// 当前用户 id。POSIX getuid;Windows 无 uid 概念 → 用 GetCurrentProcessId 做进程私有目录
/// 区分符(job 落盘目录仅需一个每进程/每用户稳定隔离前缀,非安全边界)。
pub fn uid() u32 {
    if (is_windows) return GetCurrentProcessId();
    return std.c.getuid();
}
extern "kernel32" fn GetCurrentProcessId() callconv(.winapi) u32;

pub fn hashCwd(cwd: []const u8) [16]u8 {
    const h = std.hash.XxHash64.hash(0, cwd);
    var out: [16]u8 = undefined;
    _ = std.fmt.bufPrint(&out, "{x:0>16}", .{h}) catch unreachable;
    return out;
}

test "null_device 平台正确" {
    const nd = std.mem.span(null_device);
    if (is_windows) {
        try std.testing.expectEqualStrings("NUL", nd);
    } else {
        try std.testing.expectEqualStrings("/dev/null", nd);
    }
}

test "tempDir 非空" {
    try std.testing.expect(tempDir().len > 0);
}

test "Windows: homeDir/tempDir come back as UTF-8 for a CJK environment value" {
    // #121 输入侧:环境值经 SetEnvironmentVariableW 以 UTF-16 写入(绕开窄字符 _putenv 的
    // 代码页转换),读回必须是 UTF-8 的精确字节,而不是 ANSI 代码页字节。
    if (!is_windows) return error.SkipZigTest;
    const name_w = std.unicode.utf8ToUtf16LeStringLiteral("HOME");
    var saved: [std.os.windows.PATH_MAX_WIDE + 1]u16 = undefined;
    const saved_len = GetEnvironmentVariableW(name_w, &saved, saved.len);
    if (saved_len < saved.len) saved[saved_len] = 0;
    defer _ = SetEnvironmentVariableW(name_w, if (saved_len == 0) null else @ptrCast(&saved));

    const value = "C:\\Users\\张三";
    try std.testing.expect(SetEnvironmentVariableW(name_w, std.unicode.utf8ToUtf16LeStringLiteral(value)) != 0);
    try std.testing.expectEqualStrings(value, homeDir().?);

    const temp_w = std.unicode.utf8ToUtf16LeStringLiteral("TEMP");
    var saved_temp: [std.os.windows.PATH_MAX_WIDE + 1]u16 = undefined;
    const saved_temp_len = GetEnvironmentVariableW(temp_w, &saved_temp, saved_temp.len);
    if (saved_temp_len < saved_temp.len) saved_temp[saved_temp_len] = 0;
    defer _ = SetEnvironmentVariableW(temp_w, if (saved_temp_len == 0) null else @ptrCast(&saved_temp));
    try std.testing.expect(SetEnvironmentVariableW(temp_w, std.unicode.utf8ToUtf16LeStringLiteral("C:\\Users\\张三\\临时")) != 0);
    try std.testing.expectEqualStrings("C:\\Users\\张三\\临时", tempDir());
}
extern "kernel32" fn SetEnvironmentVariableW(lpName: [*:0]const u16, lpValue: ?[*:0]const u16) callconv(.winapi) c_int;

test "selfExeRealPath resolves a symlinked invocation to the physical executable" {
    // Windows 也跑:realpath 现在经句柄解析 symlink/junction(#140)。runner 没有 symlink 特权时
    // 由 symlinkOrSkip 标成 skip;junction 形态由下一个用例覆盖(不需特权)。
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "prefix/bin");
    try tmp.dir.createDirPath(io, "elsewhere");
    try tmp.dir.writeFile(io, .{ .sub_path = "prefix/bin/metacodes", .data = "#!/bin/sh\n" });
    var root_buf: [std.fs.max_path_bytes]u8 = undefined;
    const root = root_buf[0..try tmp.dir.realPath(io, &root_buf)];
    // 物理路径的期望值来自 std(Windows 走 NT 宽字符 API + GetFinalPathNameByHandle),不是被测函数自己。
    var real_buf: [std.fs.max_path_bytes]u8 = undefined;
    const real = real_buf[0..try tmp.dir.realPathFile(io, "prefix/bin/metacodes", &real_buf)];
    try @import("test_support.zig").symlinkOrSkip(tmp.dir, io, real, "elsewhere/metacodes", .{});
    var link_buf: [std.fs.max_path_bytes]u8 = undefined;
    const link = try std.fmt.bufPrint(&link_buf, "{s}/elsewhere/metacodes", .{root});

    test_self_exe_override = link;
    defer test_self_exe_override = null;
    var raw_buf: [std.fs.max_path_bytes]u8 = undefined;
    try std.testing.expectEqualStrings(link, selfExePath(&raw_buf).?);
    var out: [std.fs.max_path_bytes]u8 = undefined;
    try std.testing.expectEqualStrings(real, selfExeRealPath(&out).?);
}

test "selfExeRealPath resolves an invocation through an NTFS junction to the physical executable" {
    // #140 的常见安装形态:`mklink /J`(目录挂载点,不需要特权)。`_fullpath` 是纯词法的,解不开它。
    if (!is_windows) return error.SkipZigTest;
    const io = std.testing.io;
    const a = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "prefix/bin");
    try tmp.dir.writeFile(io, .{ .sub_path = "prefix/bin/metacodes.exe", .data = "MZ" });
    var root_buf: [std.fs.max_path_bytes]u8 = undefined;
    const root = root_buf[0..try tmp.dir.realPath(io, &root_buf)];
    var real_buf: [std.fs.max_path_bytes]u8 = undefined;
    const real = real_buf[0..try tmp.dir.realPathFile(io, "prefix/bin/metacodes.exe", &real_buf)];
    const junction = try std.fmt.allocPrint(a, "{s}\\elsewhere_j", .{root});
    defer a.free(junction);
    const target = try std.fmt.allocPrint(a, "{s}\\prefix", .{root});
    defer a.free(target);
    try @import("test_support.zig").junction(a, junction, target);
    var link_buf: [std.fs.max_path_bytes]u8 = undefined;
    const link = try std.fmt.bufPrint(&link_buf, "{s}\\elsewhere_j\\bin\\metacodes.exe", .{root});

    test_self_exe_override = link;
    defer test_self_exe_override = null;
    var out: [std.fs.max_path_bytes]u8 = undefined;
    const resolved = selfExeRealPath(&out).?;
    try std.testing.expectEqualStrings(real, resolved);
    try std.testing.expect(std.mem.indexOf(u8, resolved, "elsewhere_j") == null);
}

test "selfExeRealPath falls back to the invoked path when realpath fails" {
    // 被调用路径已不存在(安装被删/权限)→ finalPath 失败 → 退回原值,而不是 null。
    const ghost = if (is_windows) "C:\\definitely-missing-metacodes-xyzzy\\bin\\metacodes.exe" else "/definitely-missing-metacodes-xyzzy/bin/metacodes";
    test_self_exe_override = ghost;
    defer test_self_exe_override = null;
    var out: [std.fs.max_path_bytes]u8 = undefined;
    try std.testing.expectEqualStrings(ghost, selfExeRealPath(&out).?);
}

test "selfExeRealPath refuses a relative invoked path before consulting realpath" {
    // 相对路径 = 会随 cwd 漂移的基准 → null。**不能**靠解析失败来拒:Windows 词法 `_wfullpath`
    // 对相对路径会成功补全(CI 2026-09-21 实证),所以先看 isAbsolute。存在的相对路径也一样拒。
    const ghost = if (is_windows) "bin\\definitely-missing-metacodes-xyzzy.exe" else "bin/definitely-missing-metacodes-xyzzy";
    test_self_exe_override = ghost;
    defer test_self_exe_override = null;
    var out: [std.fs.max_path_bytes]u8 = undefined;
    try std.testing.expect(selfExeRealPath(&out) == null);
    // 存在的相对路径(build.zig 在仓库根;测试 cwd = 构建根)同样拒绝,证明拒的是"相对",不是"缺席"。
    test_self_exe_override = "build.zig";
    try std.testing.expect(selfExeRealPath(&out) == null);
}

test "selfExeRealPath of the real test binary is an existing absolute path" {
    var out: [std.fs.max_path_bytes]u8 = undefined;
    const p = selfExeRealPath(&out) orelse return error.SkipZigTest;
    try std.testing.expect(std.fs.path.isAbsolute(p));
    var z: [std.fs.max_path_bytes + 1]u8 = undefined;
    @memcpy(z[0..p.len], p);
    z[p.len] = 0;
    try std.testing.expect(@import("fs.zig").exists(z[0..p.len :0]));
}
