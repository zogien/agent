import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from scripts.check_binding_parity import ROOT, check, inventory


class BindingParityTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for filename in (
            "scripts/check_binding_parity.py",
            "sdk/metask/agentcore.h", "sdk/python/abi-coverage.json",
            "sdk/python/src/metacodes/_client.py", "sdk/python/src/metacodes/__init__.py",
        ):
            destination = self.root / filename
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / filename, destination)

        self.manifest = self.root / "sdk/python/abi-coverage.json"

    def test_current_coverage(self):
        self.assertEqual(check(self.root), [])

    def run_parity_cli(self):
        flags = []
        if sys.version_info >= (3, 10):
            flags = ["-X", "warn_default_encoding", "-W", "error::EncodingWarning"]
        return subprocess.run(
            [sys.executable, *flags, "scripts/check_binding_parity.py"], cwd=self.root,
            env={**os.environ, "LC_ALL": "C", "PYTHONUTF8": "0", "PYTHONIOENCODING": "utf-8"},
            capture_output=True, encoding="utf-8",
        )

    def test_cli_reads_utf8_files_in_c_locale(self):
        result = self.run_parity_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "Binding parity OK")

    def test_callback_constant_requires_public_export(self):
        path = self.root / "sdk/python/src/metacodes/__init__.py"
        source = path.read_text(encoding="utf-8").replace("    HOST_REJECTED,\n", "")
        path.write_text(source, encoding="utf-8")
        self.assertIn("python HOST_REJECTED: unknown API or invalid deferral 'HOST_REJECTED'", check(self.root))

    def test_new_model_profile_field_requires_manifest_entry(self):
        path = self.root / "sdk/metask/agentcore.h"
        end = "} metask_agentcore_model_profile_v1;"
        header = path.read_text(encoding="utf-8").replace(end, "    uint64_t new_limit;\n" + end)
        path.write_text(header, encoding="utf-8")
        key = "model_profile_v1.new_limit"
        self.assertEqual(check(self.root), [f"python {key}: missing from manifest"])

    def test_missing_model_capability_manifest_field(self):
        key = "model_capability_v1.profile"
        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        del manifest[key]
        self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
        self.assertEqual(check(self.root), [f"python {key}: missing from manifest"])

    def test_every_run_options_field_is_required(self):
        header = (self.root / "sdk/metask/agentcore.h").read_text(encoding="utf-8")
        _, configs, *_ = inventory(header)
        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        for field in configs["run_options_v1"]:
            key = f"run_options_v1.{field}"
            with self.subTest(key=key):
                self.manifest.write_text(json.dumps({k: v for k, v in manifest.items() if k != key}), encoding="utf-8")
                self.assertEqual(check(self.root), [f"python {key}: missing from manifest"])

    def assert_new_team_entry_is_missing(self, declaration):
        path = self.root / "sdk/metask/agentcore.h"
        header = path.read_text(encoding="utf-8").replace(
            "} metask_agentcore_team_api_v1;",
            f"    {declaration}\n}} metask_agentcore_team_api_v1;",
        ).replace("ASSERT_SIZE(metask_agentcore_team_api_v1, 24)", "ASSERT_SIZE(metask_agentcore_team_api_v1, 32)")
        path.write_text(header, encoding="utf-8")
        result = self.run_parity_cli()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("python team.poll_once: missing from manifest", result.stderr.splitlines())

    def test_new_typedef_entry(self):
        self.assert_new_team_entry_is_missing("metask_agentcore_team_poll_fn_v1 poll_once;")

    def test_new_inline_function_pointer_entry(self):
        self.assert_new_team_entry_is_missing(
            "uint32_t (*poll_once)(metask_agentcore_session *, metask_agentcore_owned_bytes_v1 *,\n"
            "                          metask_agentcore_owned_bytes_v1 *);"
        )

    def test_new_status_output_field_and_scalar(self):
        path = self.root / "sdk/metask/agentcore.h"
        header = path.read_text(encoding="utf-8")
        header += "\n#define METASK_AGENTCORE_UI_PENDING 4u\n"
        header = header.replace("} metask_agentcore_run_result_v1;",
                                "    uint64_t new_count;\n} metask_agentcore_run_result_v1;")
        header = header.replace("(*metask_agentcore_session_run_input_fn_v1)(",
                                "(*metask_agentcore_session_run_input_fn_v1)(uint32_t,")
        path.write_text(header, encoding="utf-8")
        errors = check(self.root)
        for key in ("UI_PENDING", "run_result_v1.new_count", "session.run_input.arg1", "session.run_input.arg3"):
            self.assertIn(f"python {key}: missing from manifest", errors)

    def test_unknown_api(self):
        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        manifest["session.run_input"] = "Runtime.run"
        self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
        self.assertTrue(any(error.startswith("python session.run_input: unknown API") for error in check(self.root)))

    def test_missing_native_call(self):
        path = self.root / "sdk/python/src/metacodes/_client.py"
        source = path.read_text(encoding="utf-8").replace(".run_input(", ".removed_call(")
        path.write_text(source, encoding="utf-8")
        self.assertIn("python session.run_input: missing native call", check(self.root))
