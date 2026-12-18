from __future__ import annotations

import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import agentcore_contract as contract  # noqa: E402
import agentcore_release as release  # noqa: E402
import release_archive  # noqa: E402
import release_common as common  # noqa: E402

spec = importlib.util.spec_from_file_location("build_wheel", ROOT / "sdk/python/build_wheel.py")
build_wheel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build_wheel)

DIGEST = "a" * 64
TARGET = "riscv64-linux-gnu"
TAG = "manylinux_2_28_riscv64"


def git(cwd: Path, *argv: str) -> str:
    return subprocess.run(["git", *argv], cwd=str(cwd), capture_output=True, text=True, check=True).stdout.strip()


def write_tree(root: Path, version: str = "0.13.0-dev", revision: int = 26) -> None:
    files = {
        contract.PY_PROJECT: f'[project]\nname = "metacodes"\nversion = "{contract.python_version(version)}"\n',
        contract.PY_INIT: f'__version__ = "{contract.python_version(version)}"\n',
        contract.NODE_PACKAGE: json.dumps({"name": "metacodes", "version": contract.node_version(version)}, indent=2) + "\n",
        contract.LEDGER: contract.dump_ledger(contract.Ledger()),
        contract.ABI_AUTHORITY: f"pub const ABI_VERSION_V1: u32 = 1;\npub const ABI_REVISION: u32 = {revision};\n",
        "sdk/metask/agentcore.h": f"#define METASK_AGENTCORE_ABI_REVISION {revision}u\n",
        "sdk/rust/src/raw.rs": f"pub const METASK_AGENTCORE_ABI_REVISION: u32 = {revision};\n",
        "sdk/python/src/metacodes/_native.py": f"ABI_REVISION = {revision}\n",
        "sdk/python/README.md": "# metacodes\n",
        "sdk/node/index.js": f"const ABI_REVISION = {revision};\n",
        "LICENSE": "MIT\n",
        common.VERSION_ZIG: f'pub const semver = "{version}";\n',
        common.ZON: f'.{{\n    .version = "{version}",\n}}\n',
    }
    for rel, text in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))


class Tree(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "repo"
        self.root.mkdir()
        write_tree(self.root)
        git(self.root, "init", "-q", "-b", "main")
        git(self.root, "config", "user.email", "test@metacodes.local")
        git(self.root, "config", "user.name", "metacodes-test")
        git(self.root, "config", "commit.gpgsign", "false")
        git(self.root, "config", "tag.gpgsign", "false")
        self.commit("chore: init")
        self.addCleanup(self._tmp.cleanup)

    def commit(self, message: str) -> str:
        git(self.root, "add", "-A")
        git(self.root, "commit", "-q", "-m", message)
        return git(self.root, "rev-parse", "HEAD")


class VersionMappingTest(unittest.TestCase):
    def test_a_release_is_itself_in_every_ecosystem(self) -> None:
        self.assertEqual(contract.python_version("0.13.0"), "0.13.0")
        self.assertEqual(contract.node_version("0.13.0"), "0.13.0")
        self.assertEqual(contract.python_version("0.13.0-dev"), "0.13.0.dev0")
        self.assertEqual(contract.node_version("0.13.0-dev"), "0.13.0-dev.0")

    def test_other_shapes_are_not_agentcore_versions(self) -> None:
        for bad in ("0.13", "0.13.0-rc.1", "0.13.0+abc", "v0.13.0", "00.1.0"):
            with self.subTest(bad), self.assertRaises(common.CutError):
                contract.parse(bad)
        for bad in ("0.13.0-rc.1", "0.13.0-dev", "0.13.0+0123456789ab", "0.13.0-dev+short"):
            with self.subTest(bad), self.assertRaises(common.CutError):
                contract.base_of_built(bad)
        self.assertEqual(contract.base_of_built("0.13.0"), ("0.13.0", False))
        self.assertEqual(contract.base_of_built("0.13.0-dev+0123456789ab.dirty"), ("0.13.0", True))


class LedgerTest(unittest.TestCase):
    def entry(self, version="0.13.0", revision=26, digest=DIGEST, mains=("0.10.0",)) -> contract.Release:
        return contract.Release(version, 1, revision, digest, mains)

    def test_a_round_trip(self) -> None:
        ledger = contract.Ledger((self.entry(), self.entry("0.14.0", 27, "b" * 64, ("0.11.0", "0.11.1"))))
        self.assertEqual(contract.parse_ledger(contract.dump_ledger(ledger)), ledger)
        self.assertEqual(ledger.by_main_release("0.11.1").version, "0.14.0")
        self.assertEqual(ledger.by_version("0.14.0").built_by, "0.11.0")

    def test_the_real_ledger_is_valid(self) -> None:
        contract.load_ledger(ROOT)

    def test_refusals(self) -> None:
        cases = (
            ((self.entry("0.13.0-dev"),), "not a final"),
            ((self.entry("0.13.0+abc"),), "not a final"),
            ((self.entry(digest="short"),), "input digest"),
            ((self.entry(revision=0),), "ABI version and revision"),
            ((self.entry(mains=()),), "names no main-project"),
            ((self.entry(mains=("0.10.0-dev",)),), "not a final"),
            ((self.entry(), self.entry("0.13.0", digest="b" * 64, mains=("0.11.0",))), "does not follow"),
            ((self.entry(), self.entry("0.13.1", digest=DIGEST, mains=("0.11.0",))), "unchanged AgentCore keeps its version"),
            ((self.entry(), self.entry("0.13.1", digest="b" * 64, mains=("0.10.0",))), "out of order"),
            ((self.entry(revision=27), self.entry("0.14.0", 26, "b" * 64, ("0.11.0",))), "lowers the ABI revision"),
            ((self.entry(), self.entry("0.13.1", 27, "b" * 64, ("0.11.0",))), "needs at least a minor"),
        )
        for releases, message in cases:
            with self.subTest(message), self.assertRaisesRegex(common.CutError, message):
                contract.validated(contract.Ledger(releases))

    def test_a_malformed_file_is_refused(self) -> None:
        for text in ("not json", "[]", '{"schema": "other", "releases": []}', json.dumps({"schema": contract.LEDGER_SCHEMA, "releases": [{"version": "0.13.0"}]})):
            with self.subTest(text), self.assertRaises(common.CutError):
                contract.parse_ledger(text)

    def test_released_entries_only_grow(self) -> None:
        older = contract.Ledger((self.entry(),))
        self.assertIsNone(contract.is_prefix_of(older, older))
        self.assertIsNone(contract.is_prefix_of(older, older.carrying(older.latest, "0.10.1")))
        self.assertIsNone(contract.is_prefix_of(older, older.appended(self.entry("0.14.0", 26, "b" * 64, ("0.11.0",)))))
        self.assertIn("dropped", contract.is_prefix_of(older, contract.Ledger()))
        self.assertIn("changed", contract.is_prefix_of(older, contract.Ledger((self.entry(revision=27),))))
        self.assertIn("changed", contract.is_prefix_of(older, contract.Ledger((self.entry(mains=("0.10.1",)),))))


class StateTest(Tree):
    def test_a_declared_version_synchronizes_all_consumers(self):
        contract.set_sdk_version(self.root, "0.16.1-fork.2")
        self.assertEqual(contract.sdk_version(self.root), "0.16.1-fork.2")
        self.assertEqual(contract.package_version_findings(self.root), [])
        self.assertIn('semver = "0.16.1-fork.2"', (self.root / common.VERSION_ZIG).read_text())
        self.assertEqual(json.loads((self.root / contract.NODE_PACKAGE).read_text())["version"], "0.16.1-fork.2")
        self.assertIn('version = "0.16.1+fork.2"', (self.root / contract.PY_PROJECT).read_text())
        self.assertEqual(release.state_findings(self.root, ["HEAD"]), [])

    def test_a_fork_tag_must_match_the_declaration(self):
        git(self.root, "tag", "fork/v0.16.1-fork.2")
        self.assertIn("HEAD has fork tags", "\\n".join(release.state_findings(self.root, ["HEAD"])))

    def test_migrating_the_ledger_retains_history_validation(self):
        entry = contract.Release("0.13.0", 1, 26, DIGEST, ("0.10.0",))
        ledger = contract.Ledger((entry,))
        old = self.root / "sdk/agentcore-releases.json"
        old.write_text(contract.dump_ledger(ledger), encoding="utf-8")
        current = self.root / contract.LEDGER
        current.unlink()
        original = self.commit("upstream release before layout migration")
        old.rename(current)
        self.commit("move release ledger")
        self.assertEqual(release.ledger_at(self.root, original), ledger)
        self.assertEqual(release.ledger_at(self.root, "HEAD"), ledger)
        self.assertEqual(release.state_findings(self.root, [original]), [])
        current.write_text(contract.dump_ledger(contract.Ledger()), encoding="utf-8")
        self.assertIn("dropped a release", "\\n".join(release.state_findings(self.root, [original])))


class BundleContentsTest(unittest.TestCase):
    def bundle(self, **fixture) -> tuple:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = release_archive._sdk_fixture(Path(tmp.name), "linux", TARGET, **fixture)
        return path, json.loads((path / "manifest.json").read_text(encoding="utf-8"))

    def check(self, **fixture) -> None:
        path, manifest = self.bundle(**fixture)
        contract.check_bundle_contents(manifest, lambda rel: (path / rel).read_bytes())

    def test_a_consistent_bundle_passes(self) -> None:
        self.check()
        self.check(version="0.13.0")

    def test_each_member_that_disagrees_is_refused(self) -> None:
        cases = (
            ("include/metask/agentcore.h", "#define METASK_AGENTCORE_ABI_REVISION 25u\n", "ABI revision mismatch"),
            ("bindings/zig/src/types.zig", "pub const ABI_REVISION: u32 = 25;\n", "ABI revision mismatch"),
            ("bindings/rust/src/raw.rs", "pub const METASK_AGENTCORE_ABI_REVISION: u32 = 25;\n", "ABI revision mismatch"),
            ("bindings/zig/build.zig.zon", '.{\n    .version = "9.9.9",\n}\n', "version mismatch"),
            ("bindings/rust/Cargo.toml", '[package]\nversion = "9.9.9"\n', "version mismatch"),
            ("bindings/rust/Cargo.lock", 'version = "9.9.9"\n', "version mismatch"),
            ("README.md", "# metask-agentcore 9.9.9\n\nRevision 26 x.\n", "does not name version"),
            # The stale delivery document the issue names.
            ("README.md", "# metask-agentcore 0.1.0-dev+0123456789ab\n\nRevision 18 exposes one 64-byte root.\n", "describes ABI revision"),
            ("README.md", "# metask-agentcore 0.1.0-dev+0123456789ab\n\nNo revision stated.\n", "describes ABI revision"),
        )
        for rel, text, message in cases:
            with self.subTest(rel=rel, message=message), self.assertRaisesRegex(common.CutError, message):
                self.check(overrides={rel: text})

    def test_crlf_members_from_a_windows_checkout_pass(self) -> None:
        self.check(overrides={"include/metask/agentcore.h": "// header\r\n#define METASK_AGENTCORE_ABI_REVISION 26u\r\n"})

    def test_a_bad_version_shape_is_refused(self) -> None:
        with self.assertRaisesRegex(common.CutError, "invalid AgentCore bundle version"):
            self.check(version="0.13.0-rc.1")

    def test_a_development_version_must_name_its_commit(self) -> None:
        with self.assertRaisesRegex(common.CutError, "does not name its source commit"):
            self.check(commit="f" * 40)

    def test_an_unpinned_library_is_refused(self) -> None:
        path, manifest = self.bundle()
        manifest["files"] = [f for f in manifest["files"] if not f["path"].startswith("lib/")]
        with self.assertRaisesRegex(common.CutError, "not pinned"):
            contract.check_bundle_contents(manifest, lambda rel: (path / rel).read_bytes())

    def test_the_archive_refuses_an_inconsistent_bundle(self) -> None:
        path, _ = self.bundle(overrides={"bindings/zig/src/types.zig": "pub const ABI_REVISION: u32 = 25;\n"})
        with tempfile.TemporaryDirectory() as out, self.assertRaisesRegex(ValueError, "ABI revision mismatch"):
            release_archive.write_archive(path, Path(out), None)


class PackageInputsTest(Tree):
    """The issue's case: the wheel's version comes from the checkout and its
    library from a supplied bundle."""

    def setUp(self) -> None:
        super().setUp()
        self.out = Path(self._tmp.name) / "out"
        self.head = git(self.root, "rev-parse", "HEAD")
        self.bundles = Path(self._tmp.name) / "bundles"

    def dev_bundle(self, base: str = "0.13.0", commit: str = "", revision: int = 26, **fixture) -> Path:
        commit = commit or self.head
        self.bundles.mkdir(exist_ok=True)
        where = Path(tempfile.mkdtemp(dir=self.bundles))
        return release_archive._sdk_fixture(where, "linux", TARGET, version=f"{base}-dev+{commit[:12]}", commit=commit, revision=revision, architecture="riscv64", **fixture)

    def stable_bundle(self, version: str = "0.13.0", revision: int = 26) -> Path:
        self.bundles.mkdir(exist_ok=True)
        where = Path(tempfile.mkdtemp(dir=self.bundles))
        return release_archive._sdk_fixture(where, "linux", TARGET, version=version, commit=self.head, revision=revision, architecture="riscv64")

    def build(self, bundle: Path, formal: bool = False) -> Path:
        return build_wheel.build(bundle, self.out, "", formal=formal, root=self.root)

    def test_a_matching_bundle_builds_and_the_wheel_carries_its_version(self) -> None:
        wheel = self.build(self.dev_bundle())
        self.assertEqual(wheel.name, f"metacodes-0.13.0.dev0-py3-none-{TAG}.whl")
        with zipfile.ZipFile(wheel) as archive:
            self.assertIn("\nVersion: 0.13.0.dev0\n", archive.read("metacodes-0.13.0.dev0.dist-info/METADATA").decode("utf-8"))

    def test_the_wheel_keeps_kgd_beside_the_library_and_tinykg_beside_lib(self) -> None:
        members = {
            "bin/rg": "rg\n",
            "bin/ripgrep-LICENSE-MIT": "MIT\n",
            "bin/metacodes-kgd": "kgd\n",
            "vendor/tinykg/tinykg": "tinykg\n",
            "vendor/tinykg/tinykg.provenance.json": "{}\n",
            "licenses/tinykg-LICENSE": "Apache-2.0\n",
        }
        bundle = self.dev_bundle(overrides=members)
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["runtime_assets"] = [{"name": "tinykg", "path": "vendor/tinykg/tinykg"}]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with zipfile.ZipFile(self.build(bundle)) as archive:
            modes = {info.filename: (info.external_attr >> 16) & 0o777 for info in archive.infolist()}
        self.assertEqual(modes["metacodes/_lib/metacodes-kgd"], 0o755)
        self.assertEqual(modes["metacodes/_lib/rg"], 0o755)
        self.assertEqual(modes["metacodes/_lib/ripgrep-LICENSE-MIT"], 0o644)
        self.assertEqual(modes["metacodes/vendor/tinykg/tinykg"], 0o755)
        self.assertEqual(modes["metacodes/vendor/tinykg/tinykg.provenance.json"], 0o644)
        self.assertEqual(modes["metacodes/licenses/tinykg-LICENSE"], 0o644)

    def test_a_bundle_of_another_version_is_refused(self) -> None:
        with self.assertRaisesRegex(SystemExit, "the bundle is AgentCore 0.12.0"):
            self.build(self.dev_bundle("0.12.0"))

    def test_a_release_bundle_in_a_development_checkout_is_refused(self) -> None:
        with self.assertRaisesRegex(SystemExit, "this checkout is 0.13.0-dev"):
            self.build(self.stable_bundle())

    def test_a_bundle_of_another_abi_is_refused(self) -> None:
        with self.assertRaisesRegex(SystemExit, "implements ABI revision 25"):
            self.build(self.dev_bundle(revision=25))

    def test_a_bundle_of_another_commit_is_refused(self) -> None:
        with self.assertRaisesRegex(SystemExit, "was built from"):
            self.build(self.dev_bundle(commit="f" * 40))

    def test_a_tampered_library_is_refused(self) -> None:
        bundle = self.dev_bundle()
        (bundle / "lib" / "libmetask_agentcore.so").write_bytes(b"another library")
        with self.assertRaisesRegex(SystemExit, "SHA-256 mismatch"):
            self.build(bundle)

    def test_a_formal_package_refuses_a_development_bundle(self) -> None:
        with self.assertRaisesRegex(SystemExit, "not a tagged AgentCore fork release"):
            self.build(self.dev_bundle(), formal=True)

    def test_a_fork_wheel_requires_the_clean_tagged_checkout(self) -> None:
        version = "0.13.0-fork.2"
        contract.set_sdk_version(self.root, version)
        self.head = self.commit("prepare AgentCore version")
        bundle = self.stable_bundle(version)
        with self.assertRaisesRegex(SystemExit, "requires tag"):
            self.build(bundle, formal=True)
        git(self.root, "tag", f"fork/v{version}")
        result = self.build(bundle, formal=True)
        self.assertEqual(result.name, f"metacodes-0.13.0+fork.2-py3-none-{TAG}.whl")
        self.assertEqual(
            result.with_suffix(".whl.sha256").read_bytes(),
            f"{release_archive.sha256_file(result)}  {result.name}\n".encode("ascii"),
        )
        (self.root / "LICENSE").write_text("changed", encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "clean bundle"):
            self.build(bundle, formal=True)

    def test_the_library_itself_must_report_the_revision(self) -> None:
        bundle = self.dev_bundle()
        with self.assertRaisesRegex(common.CutError, "reports ABI v1 revision 25"):
            release.verify_package_inputs(bundle, self.root, probe=lambda _: (1, 25))
        release.verify_package_inputs(bundle, self.root, probe=lambda _: (1, 26))

    def test_a_host_that_can_run_the_target_must_load_it(self) -> None:
        bundle = self.dev_bundle()
        with mock.patch.object(release, "host_runs", return_value=True), self.assertRaises(OSError):
            release.verify_package_inputs(bundle, self.root)  # the fixture is not a library

    def test_host_runs_compares_the_machine(self) -> None:
        self.assertFalse(release.host_runs({"architecture": "riscv64", "os": "linux"}))
        with mock.patch("platform.machine", return_value="arm64"), mock.patch("platform.system", return_value="Darwin"):
            self.assertTrue(release.host_runs({"architecture": "aarch64", "os": "macos"}))
            self.assertFalse(release.host_runs({"architecture": "x86_64", "os": "macos"}))


@unittest.skipIf(shutil.which("node") is None, "node is not installed")
class NodeBundleTest(unittest.TestCase):
    """sdk/node/scripts/verify_bundle.js, as build.js calls it."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.package = Path(self._tmp.name) / "package"
        self.package.mkdir()
        self.declare("0.13.0-dev.0", 26)

    def declare(self, version: str, revision: int) -> None:
        (self.package / "package.json").write_text(json.dumps({"version": version}), encoding="utf-8")
        (self.package / "index.js").write_text(f"const ABI_REVISION = {revision};\n", encoding="utf-8")

    def verify(self, bundle: Path, release_flag: bool = False) -> subprocess.CompletedProcess:
        script = (
            "const { verifyBundle } = require(process.argv[1]);"
            "verifyBundle(process.argv[2], { release: process.argv[3] === 'release', packageRoot: process.argv[4] });"
        )
        return subprocess.run(
            ["node", "-e", script, str(ROOT / "sdk" / "node" / "scripts" / "verify_bundle.js"), str(bundle), "release" if release_flag else "dev", str(self.package)],
            capture_output=True,
            text=True,
        )

    def bundle(self, **fixture) -> Path:
        return release_archive._sdk_fixture(Path(tempfile.mkdtemp(dir=self._tmp.name)), "linux", TARGET, **fixture)

    def test_a_matching_bundle_passes(self) -> None:
        self.assertEqual(self.verify(self.bundle(version="0.13.0-dev+0123456789ab")).returncode, 0)
        self.declare("0.13.0", 26)
        proc = self.verify(self.bundle(version="0.13.0"), release_flag=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.declare("0.13.0-fork.2", 26)
        proc = self.verify(self.bundle(version="0.13.0-fork.2"), release_flag=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_refusals(self) -> None:
        proc = self.verify(self.bundle(version="0.12.0-dev+0123456789ab"))
        self.assertIn("package.json says 0.13.0-dev.0", proc.stderr)
        proc = self.verify(self.bundle(version="0.13.0-dev+0123456789ab", revision=25))
        self.assertIn("implements ABI revision 25", proc.stderr)
        proc = self.verify(self.bundle(version="0.13.0-dev+0123456789ab"), release_flag=True)
        self.assertIn("cannot go into a formal release", proc.stderr)
        tampered = self.bundle(version="0.13.0-dev+0123456789ab")
        (tampered / "lib" / "libmetask_agentcore.so").write_bytes(b"another")
        self.assertIn("not the file its manifest pins", self.verify(tampered).stderr)


class WheelPlatformTest(unittest.TestCase):
    def test_wheel_platforms_distinguish_all_six_sdk_targets(self):
        for architecture, mac, win in (("x86_64", "x86_64", "amd64"), ("aarch64", "arm64", "arm64")):
            for os_name, abi, triple, expected in (
                ("linux", "gnu", "linux.5.10...6.19-gnu.2.31", f"manylinux_2_31_{architecture}"),
                ("macos", "none", "macos.13.0...15.6-none", f"macosx_13_0_{mac}"),
                ("windows", "msvc", "windows.win10...win11_dt-msvc", f"win_{win}"),
            ):
                target = dict(architecture=architecture, os=os_name, abi=abi, zig_target=f"{architecture}-{triple}")
                with self.subTest(target=target):
                    self.assertEqual(build_wheel.platform_tag(target), expected)


class ForkReleaseWorkflowTest(unittest.TestCase):
    def setUp(self):
        try:
            import yaml
        except ImportError:  # requirements-dev.txt
            self.skipTest("PyYAML is not installed")
        self.workflow = yaml.safe_load((ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8"))
        self.jobs = self.workflow["jobs"]
        self.publish = self.jobs["publish"]["steps"]

    def test_release_publishes_the_pushed_fork_tag(self):
        self.assertEqual(self.workflow.get("on", self.workflow.get(True)), {"push": {"tags": ["fork/v*-fork.*"]}})
        publish = next(step for step in self.publish if step.get("name") == "Create GitHub release")
        self.assertEqual(publish["env"]["RELEASE_TAG"], "${{ github.ref_name }}")
        self.assertIn('gh release create "$RELEASE_TAG" --verify-tag', publish["run"])

    def test_release_keeps_wheels_out_of_the_npm_archive_inputs(self):
        sdk = self.jobs["sdk"]["steps"]
        build = next(step["run"] for step in sdk if "build_wheel.py" in step.get("run", ""))
        self.assertIn("--release", build)
        upload = next(step["with"] for step in sdk if step.get("with", {}).get("path") == "zig-out/wheels/")
        name = upload["name"].replace("${{ matrix.target }}", "x86_64-linux-gnu")
        self.assertEqual(upload["if-no-files-found"], "error")
        downloads = [step["with"] for step in self.publish if "download-artifact" in step.get("uses", "")]
        self.assertTrue(any(Path(name).match(item["pattern"]) and item["path"] == "dist" for item in downloads))
        for step in self.jobs["pack-npm"]["steps"]:
            if "download-artifact" in step.get("uses", ""):
                self.assertFalse(Path(name).match(step["with"]["pattern"]))

    def test_wheel_verification_rejects_missing_damaged_and_mispaired_files(self):
        check = next(step for step in self.publish if step.get("working-directory") == "dist")
        self.assertEqual(check["shell"], "python")
        with tempfile.TemporaryDirectory() as tmp:
            def verify():
                return subprocess.run([sys.executable, "-I", "-c", check["run"]], cwd=tmp, capture_output=True)

            for target in self.jobs["sdk"]["strategy"]["matrix"]["include"]:
                wheel = Path(tmp) / f"metacodes-{target['target']}.whl"
                wheel.write_bytes(wheel.name.encode())
                checksum = f"{release_archive.sha256_file(wheel)}  {wheel.name}\n"
                wheel.with_suffix(".whl.sha256").write_bytes(checksum.encode())
            good = verify()
            self.assertEqual(good.returncode, 0, good.stderr)
            first, other, *_ = sorted(Path(tmp).glob("*.whl"))
            sidecar = first.with_suffix(".whl.sha256")
            original = sidecar.read_bytes()
            sidecar.unlink()
            self.assertNotEqual(verify().returncode, 0)
            sidecar.write_bytes(other.with_suffix(".whl.sha256").read_bytes())
            self.assertNotEqual(verify().returncode, 0)
            sidecar.write_bytes(original)
            first.write_bytes(b"corrupt")
            self.assertNotEqual(verify().returncode, 0)
            first.unlink()
            self.assertNotEqual(verify().returncode, 0)


class LockedBundleTest(unittest.TestCase):
    """A lock entry fetches exactly the bundle it pins, or nothing."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.published = self.tmp / "published"
        self.archive = self.make_archive()

    def make_archive(self, git_facts=None, **fixture) -> Path:
        where = Path(tempfile.mkdtemp(dir=self.tmp))
        options = {"overrides": {"lib/libmetask_agentcore.a": "static\n"}}
        options.update(fixture)
        bundle = release_archive._sdk_fixture(where, "linux", TARGET, **options)
        (bundle / "lib" / "libmetask_agentcore.so").chmod(0o755)
        manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
        manifest["build"] = {"optimize": "ReleaseSafe", "strip": True}
        (bundle / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        archive, _ = release_archive.write_archive(bundle, where / "dist", git_facts)
        return archive

    def candidates(self, *archives: Path):
        def found(pin, work):
            self.assertEqual(pin.commit, release_archive.COMMIT)
            for archive in archives:
                copy = Path(tempfile.mkdtemp(dir=work)) / archive.name
                shutil.copyfile(archive, copy)
                yield copy
        return found

    def lock(self, **changes) -> release.Lock:
        entry = release.lock_of(self.archive, release.REPOSITORY).as_json()
        entry.update(changes)
        return release.parse_lock(entry)

    def test_a_development_archive_locks_by_commit_and_fetches_back(self) -> None:
        entry = release.lock_of(self.archive.parent, release.REPOSITORY).as_json()
        self.assertEqual(entry, {
            "schema": release.LOCK_SCHEMA,
            "repository": "zogien/agent",
            "commit": release_archive.COMMIT,
            "target": TARGET,
            "abi_revision": 26,
            "sha256": release_archive.sha256_file(self.archive),
        })
        bundle = release.fetch_bundle(release.parse_lock(entry), self.tmp / "out", self.candidates(self.archive))
        self.assertEqual(bundle, self.tmp / "out" / f"metask-agentcore-0.1.0-dev+0123456789ab-{TARGET}")
        release_archive.load_bundle(bundle)
        self.assertTrue(os.access(bundle / "lib" / "libmetask_agentcore.so", os.X_OK))
        self.assertFalse(os.access(bundle / "README.md", os.X_OK))
        self.assertEqual(release.fetch_bundle(release.parse_lock(entry), self.tmp / "out", self.candidates(self.archive)), bundle)

    def test_fork_release_lock_downloads_the_fork_tag(self) -> None:
        version = "0.17.0-fork.3"
        facts = release_archive.GitFacts(release_archive.COMMIT, (f"fork/v{version}",))
        archive = self.make_archive(git_facts=facts, version=version)
        lock = release.lock_of(archive, release.REPOSITORY)
        self.assertEqual(lock.pin.version, "0.17.0-fork.3")
        with mock.patch.object(subprocess, "run") as download:
            self.assertEqual(list(release.gh_candidates(lock.pin, self.tmp)), [self.tmp / archive.name])
        download.assert_called_once_with(
            ["gh", "release", "download", "fork/v0.17.0-fork.3", "-R", "zogien/agent",
             "--pattern", archive.name, "--dir", str(self.tmp), "--clobber"],
            check=True,
        )

    def waiting(self, *answers):
        """Candidates that answer in turn (archives, or an error to raise), and a fake clock."""
        calls, naps, now = [], [], [0.0]

        def found(pin, work):
            answer = answers[min(len(calls), len(answers) - 1)]
            calls.append(answer)
            if isinstance(answer, Exception):
                raise answer
            yield from self.candidates(*answer)(pin, work)

        def sleep(seconds):
            naps.append(seconds)
            now[0] += seconds
        return found, calls, naps, dict(sleep=sleep, clock=lambda: now[0])

    def test_the_uploading_job_waits_for_its_bundle_to_be_listed(self) -> None:
        refused = release.DownloadRefused("listed but could not be downloaded")
        found, calls, naps, timing = self.waiting((), refused, (self.archive,))
        with mock.patch("sys.stderr", new_callable=io.StringIO) as err:
            bundle = release.fetch_bundle(self.lock(), self.tmp / "out", found, wait=60, **timing)
        release_archive.load_bundle(bundle)
        self.assertEqual((len(calls), naps), (3, [2.0, 4.0]))
        self.assertIn("nothing was published; asking again in 2s", err.getvalue())
        self.assertIn("could not be downloaded; asking again in 4s", err.getvalue())

    def test_waiting_is_bounded_and_ends_with_the_original_refusal(self) -> None:
        found, calls, naps, timing = self.waiting(())
        with mock.patch("sys.stderr", new_callable=io.StringIO):
            with self.assertRaisesRegex(common.CutError, "nothing was published"):
                release.fetch_bundle(self.lock(), self.tmp / "out", found, wait=60, **timing)
        self.assertEqual((len(calls), naps), (6, [2.0, 4.0, 8.0, 16.0, 30.0]))
        found, calls, naps, timing = self.waiting(())
        with self.assertRaisesRegex(common.CutError, "nothing was published"):
            release.fetch_bundle(self.lock(), self.tmp / "out", found, **timing)
        self.assertEqual((len(calls), naps), (1, []))

    def test_waiting_never_accepts_other_bytes(self) -> None:
        rebuilt = self.make_archive(overrides={"lib/libmetask_agentcore.a": "rebuilt\n"})
        found, calls, naps, timing = self.waiting((rebuilt,), (self.archive,))
        with self.assertRaisesRegex(common.CutError, f"{re.escape(rebuilt.name)} has "):
            release.fetch_bundle(self.lock(), self.tmp / "out", found, wait=60, **timing)
        self.assertEqual((len(calls), naps), (1, []))

        def other_bytes_then_refused(pin, work):
            calls.append(None)
            yield from self.candidates(rebuilt)(pin, work)
            raise release.DownloadRefused("another run could not be downloaded")
        calls.clear()
        with self.assertRaisesRegex(common.CutError, f"{re.escape(rebuilt.name)} has .*could not be downloaded") as raised:
            release.fetch_bundle(self.lock(), self.tmp / "out", other_bytes_then_refused, wait=60, **timing)
        self.assertNotIsInstance(raised.exception, release.DownloadRefused)
        self.assertEqual((len(calls), naps), (1, []))

    def test_only_the_locked_bytes_are_accepted(self) -> None:
        rebuilt = self.make_archive(overrides={"lib/libmetask_agentcore.a": "rebuilt\n"})
        bundle = release.fetch_bundle(self.lock(), self.tmp / "out", self.candidates(rebuilt, self.archive))
        self.assertEqual((bundle / "lib" / "libmetask_agentcore.a").read_text(encoding="utf-8"), "static\n")
        with self.assertRaisesRegex(common.CutError, f"has the locked SHA-256 .*{re.escape(rebuilt.name)} has "):
            release.fetch_bundle(self.lock(), self.tmp / "out", self.candidates(rebuilt))
        with self.assertRaisesRegex(common.CutError, "nothing was published"):
            release.fetch_bundle(self.lock(), self.tmp / "out", self.candidates())

    def test_the_lock_pins_target_revision_and_commit(self) -> None:
        cases = (
            ({"abi_revision": 27}, "lock pins revision 27"),
            ({"target": "x86_64-linux-gnu"}, "the lock for x86_64-linux-gnu"),
            ({"commit": "f" * 40}, "not the development build of f{40}"),
        )
        for changes, message in cases:
            with self.subTest(changes=changes), self.assertRaisesRegex(common.CutError, message):
                release.unpack_locked(self.archive, self.lock(**changes), self.tmp / "out")
        self.assertFalse((self.tmp / "out" / f"metask-agentcore-0.1.0-dev+0123456789ab-{TARGET}").exists())

    def test_a_lock_entry_has_one_exact_shape(self) -> None:
        entry = self.lock().as_json()
        cases = (
            (dict(entry, version="0.18.0"), "exactly"),
            ({k: v for k, v in entry.items() if k != "commit"}, "exactly"),
            (dict(entry, extra=1), "exactly"),
            (dict(entry, schema="v0"), "schema"),
            (dict(entry, commit="0123456789ab"), "full 40-hex"),
            (dict({k: v for k, v in entry.items() if k != "commit"}, version="0.18.1-dev"), "released X.Y.Z"),
            (dict(entry, abi_revision=True), "positive integer"),
            (dict(entry, sha256="A" * 64), "64 lowercase hex"),
            (dict(entry, repository="metacodes"), "OWNER/NAME"),
        )
        for data, message in cases:
            with self.subTest(data=data), self.assertRaisesRegex(common.CutError, message):
                release.parse_lock(data)

    def test_the_consumer_links_against_the_fetched_bundle(self) -> None:
        bundle = release.fetch_bundle(self.lock(), self.tmp / "out", self.candidates(self.archive))
        argv = release.consumer_link_argv(bundle, "zig", ROOT)
        self.assertEqual(argv[:5], ["zig", "build", "--build-file", str(ROOT / "tests/agentcore_artifact_consumer/build.zig"), "link"])
        self.assertIn(f"-Dbundle-root={bundle}", argv)
        self.assertIn("-Dlibrary-file=libmetask_agentcore.a", argv)
        self.assertIn("-Dshared-library-file=libmetask_agentcore.so", argv)
        self.assertIn("-Doptimize=ReleaseSafe", argv)
        self.assertIn("-Dexpected-strip=true", argv)
