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


def python_calls(source):
    calls = {f"{table}.{field}" for table, field in re.findall(r"\.api\.(\w+)\.contents\.(\w+)\s*\(", source)}
    calls.update("transcript." + field for field in re.findall(
        r"self\._transcript\(self\._lib\.api\.transcript\.contents\.(\w+),", source))
    calls.update(f"{table}.{field}" for table, field in re.findall(
        r"self\._(?:session_json|transcript_call)\(\"[^\"]+\", self\._lib\.api\.(\w+)\.contents\.(\w+),", source))
    calls.update(f"{table}.{field}" for table, field in re.findall(
        r"self\._destroy_handle\(self\._lib\.api\.(\w+)\.contents\.(\w+),", source))
    calls.update(f"{table}.{field}" for table, field in re.findall(
        r"slot = n\.optional_slot\(self\._lib\.api\.(\w+)\.contents, \"(\w+)\"\)", source))
    for name, table in set(re.findall(r"^ +(\w+) = self\._lib\.api\.(\w+)\.contents$", source, re.M)):
        calls.update(f"{table}.{field}" for field in re.findall(rf"\b{name}\.(\w+)\(", source))
    return calls


def check(root=ROOT):
    tables, configs, inputs, layouts, parameters, constants = inventory((root / "sdk/metask/agentcore.h").read_text(encoding="utf-8"))
    slots = {f"{table}.{field}" for table, fields in tables.items() for field in fields}
    keys = slots | inputs | parameters | constants
    keys.update(f"{name}.{field}" for name, fields in {**configs, **layouts}.items() for field in fields)
    keys.add("session_set_run_policy.host_command")
    apis = python_apis(root)
    calls = python_calls((root / "sdk/python/src/metacodes/_client.py").read_text(encoding="utf-8"))
    manifest = json.loads((root / "sdk/python/abi-coverage.json").read_text(encoding="utf-8"))
    errors = []
    for key in sorted(keys ^ manifest.keys()):
        errors.append(f"python {key}: " + ("missing from manifest" if key in keys else "absent from header"))
    for key, target in manifest.items():
        if isinstance(target, dict) and set(target) == {"deferred"}:
            reason = target["deferred"]
            if isinstance(reason, str) and reason.strip() and reason != "#14":
                continue
        if not isinstance(target, str) or target not in apis:
            errors.append(f"python {key}: unknown API or invalid deferral {target!r}")
        elif key in slots and key not in calls:
            errors.append(f"python {key}: missing native call")
    return errors


if __name__ == "__main__":
    failures = check()
    if failures:
        sys.exit("\n".join(failures))
    print("Binding parity OK")
