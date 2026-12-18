from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if os.environ.get("METACODES_PY_SDK_TEST_INSTALLED") != "1":
    sys.path.insert(0, str(ROOT / "sdk/python/src"))

import metacodes  # noqa: E402
from metacodes import _native  # noqa: E402

KGD = "metacodes-kgd.exe" if sys.platform == "win32" else "metacodes-kgd"


class KgServiceExecutableTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, True)

    def touch(self, *parts: str) -> Path:
        path = self.root.joinpath(*parts)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")
        return path

    def test_a_bundle_keeps_the_service_in_bin_beside_lib(self) -> None:
        library = self.touch("lib", _native._library_file_name())
        kgd = self.touch("bin", KGD)
        self.assertEqual(metacodes.kg_service_executable(str(library)), str(kgd.resolve()))

    def test_a_wheel_keeps_the_service_beside_the_library(self) -> None:
        library = self.touch("_lib", _native._library_file_name())
        kgd = self.touch("_lib", KGD)
        self.assertEqual(metacodes.kg_service_executable(str(library)), str(kgd.resolve()))

    @unittest.skipUnless(os.environ.get("METACODES_PY_SDK_TEST_INSTALLED") == "1", "requires an installed wheel")
    def test_installed_wheel_loads_its_own_library_and_helpers(self) -> None:
        package = Path(metacodes.__file__).resolve().parent
        self.assertTrue(package.is_relative_to(Path(sys.prefix).resolve()))
        self.assertEqual(_native.load().path.resolve(), package / "_lib" / _native._library_file_name())
        self.assertEqual(metacodes.kg_service_executable(), str(package / "_lib" / KGD))
        suffix = ".exe" if sys.platform == "win32" else ""
        tools = ("_lib/rg", "_lib/metacodes-kgd", "_lib/metacodes-fs-helper", "vendor/tinykg/tinykg", "vendor/tinykg/tinykgd")
        for tool in tools:
            path = package / (tool + suffix)
            self.assertTrue(path.is_file() and os.access(path, os.X_OK), path)

    def test_none_without_the_service_or_the_library(self) -> None:
        library = self.root / "lib" / _native._library_file_name()
        self.assertIsNone(metacodes.kg_service_executable(str(library)))
        self.touch("lib", _native._library_file_name())
        self.assertIsNone(metacodes.kg_service_executable(str(library)))


if __name__ == "__main__":
    unittest.main()
