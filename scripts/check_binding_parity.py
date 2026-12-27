import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIGS = (
    "runtime_config_v1", "session_host_config_v1", "session_create_config_v1",
    "model_capability_v1", "model_profile_v1", "run_options_v1", "run_input_v1",
)


CONSTANT_GROUPS = (
    "EVENT_", "UI_", "HOST_", "CHECKPOINT_IO_", "MCP_EXCHANGE_", "MCP_NOTIFY_",
    "ABORT_", "PLUGIN_LAYER_", "RUN_CHECKPOINT_", "RUN_RESULT_", "RUN_JOURNAL_",
    "SKILL_STATE_", "TRANSCRIPT_OUTCOME_", "TRANSCRIPT_ERROR_",
)


NODE_DEFERRALS = {
    f"{table}.{field}"
    for table, fields in {
        "agents": "list",
        "auth": "begin_login cancel_login complete_login import_token_response logout poll_login release_login status submit_login_input",
        "jobs": "cancel describe list take_due",
        "kg": "plan_view status sync",
        "mcp": "begin_login cancel_login edit_configuration list_configuration logout poll_login release_login submit_login_input",
        "models": "list_offers resolve_selection usage_quota validate_selection",
        "provider": "add_custom describe list probe remove_custom set_default",
        "runtime": "lock_process_spawn unlock_process_spawn",
        "session": "request_background run_shell",
        "session_control": "reload_hooks export_increment rollback_for_retry set_reasoning_effort set_additional_directories",
        "skill": "set_overrides",
        "team": "deliver_message read_inbox take_spawn",
        "teamwork": "interview prepare snapshot start",
    }.items()
    for field in fields.split()
} | {"session_create_config_v1.run_control_flags", "session_control.export_increment.arg4", "session_control.export_increment.arg5"}


def scalar_parameters(table, body, signatures, aggregates):
    keys = set()
    for declaration in body.split(";"):
        match = re.fullmatch(r"\s*(metask_agentcore_\w+_fn_v1)\s+(\w+)\s*", declaration)
        if match:
            signature, name = match.groups()
            arguments = signatures[signature]
        else:
            inline = re.search(r"\(\s*\*\s*(\w+)\s*\)\s*\((.*?)\)", declaration, re.S)
            if not inline:
                continue
            name, arguments = inline.groups()
        for position, argument in enumerate(arguments.split(","), 1):
            if argument.strip() != "void" and aggregates.isdisjoint(re.findall(r"\w+", argument)):
                keys.add(f"{table}.{name}.arg{position}")
    return keys


def inventory(header):
    header = re.sub(r"/\*.*?\*/|//[^\n]*", " ", header, flags=re.S)
    structs = {name: body for body, name in re.findall(
        r"typedef\s+struct(?:\s+\w+)?\s*\{([^{}]*)\}\s*metask_agentcore_(\w+)\s*;", header
    )}
    aggregates = {"metask_agentcore_" + name for name in structs}
    aggregates.update(re.findall(r"typedef\s+struct\s+\w+\s+(\w+)\s*;", header))
    signatures = dict(re.findall(
        r"typedef\s+[\w\s*]+?\(\s*\*\s*(metask_agentcore_\w+_fn_v1)\s*\)\s*\((.*?)\)\s*;", header, re.S
    ))
    tables = {}
    parameters = set()
    for table in re.findall(r"const metask_agentcore_(\w+)_api_v1\s*\*", structs["api_v1"]):
        fields = declarations(structs[table + "_api_v1"])
        parameters.update(scalar_parameters(table, structs[table + "_api_v1"], signatures, aggregates))
        tables[table] = fields - {"struct_size", "reserved0"}
    configs = {name: declarations(structs[name]) for name in CONFIGS}
    inputs = set(re.findall(r"^#define METASK_AGENTCORE_(RUN_INPUT_\w+)\s", header, flags=re.M))
    layouts = {name: declarations(body) for name, body in structs.items()
               if name not in CONFIGS and name != "api_v1" and not name.endswith("_api_v1")}
    constants = {name for name in re.findall(r"^#define METASK_AGENTCORE_(\w+)\s", header, re.M)
                 if name.startswith(CONSTANT_GROUPS)}
    return tables, configs, inputs, layouts, parameters, constants


def declarations(body):
    fields = set()
    for declaration in body.split(";"):
        declaration = declaration.strip()
        if not declaration:
            continue
        if "(" in declaration:
            field = re.fullmatch(r"[\w\s*]+\(\s*\*\s*(\w+)\s*\)\s*\(.*\)", declaration, re.S)
        else:
            field = re.fullmatch(r"[\w\s*]+?\b(\w+)\s*(?:\[\s*\w+\s*\])?", declaration)
        if not field:
            raise ValueError(f"unrecognized ABI member declaration: {declaration}")
        fields.add(field[1])
    return fields


def scoped(source, prefix):
    match = re.search(prefix + r"\s*\{(.*?)^\}", source, re.M | re.S)
    return match[1] if match else ""


def typed_binding(root, language, tables, configs, inputs):
    zig = language == "zig"
    raw = (root / ("sdk/zig/types.zig" if zig else "sdk/rust/src/raw.rs")).read_text(encoding="utf-8")
    wrapper = (root / ("sdk/zig/root.zig" if zig else "sdk/rust/src/lib.rs")).read_text(encoding="utf-8")
    missing = []
    layouts = {**configs, **{table + "_api_v1": fields for table, fields in tables.items()}}
    for name, fields in layouts.items():
        title = "".join(word.title() for word in name.split("_"))
        prefix = f"pub const {title} = extern struct" if zig else f"pub struct metask_agentcore_{name}"
        body = scoped(raw, prefix)
        declared = set(re.findall(r"^\s*(?:pub )?(\w+):", body, re.M))
        if zig and name == "mcp_server_v1" and "namespace" in declared:
            declared.add("namespace_")
        missing.extend(f"{name}.{field}" for field in fields - declared)
        if name.endswith("_api_v1"):
            prefix = f"pub const {title[:-2]} = struct" if zig else f"impl {title[:-2]}"
            access = r"return self\.raw\.(\w+)(?:\.\?)?;" if zig else r"self\.table\(\)\.(\w+)"
            exposed = set(re.findall(access, scoped(wrapper, prefix)))
            optional = r'optionalSlot\(self\.raw, "(\w+)"\)' if zig else r"optional_slot!\(self\.raw\.as_ptr\(\), (\w+)\)"
            exposed.update(re.findall(optional, scoped(wrapper, prefix)))
            missing.extend(f"{title[:-2]}.{field}" for field in fields - exposed)
    constants = set(re.findall(r"pub const (?:METASK_AGENTCORE_)?([A-Z][A-Z0-9_]+):", raw))
    return missing + sorted(inputs - constants)


def python_apis(root):
    source = (root / "sdk/python/src/metacodes/_client.py").read_text(encoding="utf-8")
    package = (root / "sdk/python/src/metacodes/__init__.py").read_text(encoding="utf-8")
    imports = {
        name.asname or name.name
        for statement in ast.parse(package).body if isinstance(statement, ast.ImportFrom)
        for name in statement.names
    }
    result = {name for name in imports if name.isupper()}
    for cls in ast.parse(source).body:
        if isinstance(cls, ast.FunctionDef) and cls.name in imports:
            result.add(cls.name)
        if not isinstance(cls, ast.ClassDef):
            continue
        for method in cls.body:
            if isinstance(method, ast.AnnAssign) and isinstance(method.target, ast.Name):
                result.add(f"{cls.name}.{method.target.id}")
            if isinstance(method, ast.FunctionDef):
                name = f"{cls.name}.{method.name}"
                result.add(name)
                result.update(f"{name}.{arg.arg}" for arg in method.args.args + method.args.kwonlyargs)
    return result


def node_apis(root):
    source = (root / "sdk/node/index.js").read_text(encoding="utf-8")
    types = (root / "sdk/node/index.d.ts").read_text(encoding="utf-8")
    exported = scoped(source, r"module\.exports\s*=")
    result = set(re.findall(r"^  ([A-Z][A-Z0-9_]+),", exported, re.M))
    result.intersection_update(re.findall(r"^export const (\w+):", types, re.M))
    functions = set(re.findall(r"^export function (\w+)", types, re.M))
    result.update(functions.intersection(re.findall(r"^  (\w+),", exported, re.M),
                                         re.findall(r"^function (\w+)\(", source, re.M)))
    for interface in ("RunResult", "Checkpoint", "CheckpointLimits", "ToolCallContext"):
        body = scoped(types, "export interface " + interface)
        result.update(f"{interface}.{field}" for field in re.findall(r"^  (\w+)\??:", body, re.M))
    for cls in ("Runtime", "Session", "UiRequest", "ToolError"):
        body = scoped(source, "class " + cls + r"(?: extends \w+)?")
        result.update(f"{cls}.{method}" for method in re.findall(r"^  (?:async )?(\w+)\(", body, re.M))
        if cls not in ("Runtime", "Session"):
            continue
        options_types = ("RuntimeOptions",) if cls == "Runtime" else ("SessionOptions", "RunOptions")
        for options in options_types:
            for field in re.findall(r"^  (\w+)\??:", scoped(types, "export interface " + options), re.M):
                if re.search(r"\b" + field + r"\b", body):
                    result.add(f"{options}.{field}")
    return result


def check(root=ROOT):
    tables, configs, inputs, layouts, parameters, constants = inventory((root / "sdk/metask/agentcore.h").read_text(encoding="utf-8"))
    keys = {f"{name}.{field}" for name, fields in {**tables, **configs}.items() for field in fields} | inputs
    required_node = keys
    keys = keys | parameters | constants | {f"{name}.{field}" for name, fields in layouts.items() for field in fields}
    keys.add("session_set_run_policy.host_command")
    errors = []
    for language in ("zig", "rust"):
        errors.extend(f"{language} missing {key}" for key in typed_binding(root, language, tables, {**configs, **layouts}, inputs | constants))
    for language, apis in (("node", node_apis(root)), ("python", python_apis(root))):
        source_path = root / ("sdk/node/src/addon.c" if language == "node" else "sdk/python/src/metacodes/_client.py")
        source = source_path.read_text(encoding="utf-8")
        # A node slot is called, or passed to the function that calls it.
        access = r"g_api->(\w+)->(\w+)\s*[()]" if language == "node" else r"\.api\.(\w+)\.contents\.(\w+)\s*\("
        calls = {f"{table}.{field}" for table, field in re.findall(access, source)}
        if language == "python":
            calls.update("transcript." + field for field in re.findall(
                r"self\._transcript\(self\._lib\.api\.transcript\.contents\.(\w+),", source))
            calls.update(f"{table}.{field}" for table, field in re.findall(
                r"self\._(?:session_json|transcript_call)\(\"[^\"]+\", self\._lib\.api\.(\w+)\.contents\.(\w+),", source))
            calls.update(f"{table}.{field}" for table, field in re.findall(
                r"self\._destroy_handle\(self\._lib\.api\.(\w+)\.contents\.(\w+),", source))
            calls.update(f"{table}.{field}" for table, field in re.findall(
                r"slot = n\.optional_slot\(self\._lib\.api\.(\w+)\.contents, \"(\w+)\"\)", source))
        else:
            # A slot picked into a local and then called.
            for picked in re.findall(r"_fn_v1 slot = ([^;]+);", source):
                calls.update(f"{table}.{field}" for table, field in re.findall(r"g_api->(\w+)->(\w+)", picked))
        # A table picked into a local, whose slots are then called.
        local, arrow = ((r"_api_v1 \*(\w+) = g_api->(\w+);", "->") if language == "node" else
                        (r"^ +(\w+) = self\._lib\.api\.(\w+)\.contents$", r"\."))
        for name, table in set(re.findall(local, source, re.M)):
            calls.update(f"{table}.{field}" for field in re.findall(rf"\b{name}{arrow}(\w+)" + ("[()]" if language == "node" else r"\("), source))
        manifest = json.loads((root / f"sdk/{language}/abi-coverage.json").read_text(encoding="utf-8"))
        for key in sorted(keys ^ manifest.keys()):
            errors.append(f"{language} {key}: " + ("missing from manifest" if key in keys else "absent from header"))
        for key, target in manifest.items():
            if isinstance(target, dict) and set(target) == {"deferred"}:
                reason = target["deferred"]
                if (language == "python" or key not in required_node or key in NODE_DEFERRALS) and isinstance(reason, str) and reason.strip() and reason != "#14":
                    continue
            if not isinstance(target, str) or target not in apis:
                errors.append(f"{language} {key}: unknown API or invalid deferral {target!r}")
            elif key in required_node and key.partition(".")[0] in tables and key not in calls:
                errors.append(f"{language} {key}: missing native call")
    return errors


if __name__ == "__main__":
    failures = check()
    if failures:
        sys.exit("\n".join(failures))
    print("Binding parity OK")
