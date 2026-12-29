import json
import re
import unittest

from _paths import ENGINE, ROOT

import texnotes


class PackageTest(unittest.TestCase):
    def test_version_is_semver(self):
        self.assertRegex(texnotes.__version__, r"^\d+\.\d+\.\d+$")

    def test_version_is_the_same_everywhere(self):
        for name in ("package.json", "version.json"):
            data = json.loads((ROOT / name).read_text(encoding="utf-8"))
            self.assertEqual(data["version"], texnotes.__version__, name)

    def test_manifest_lists_every_engine_file(self):
        manifest = json.loads((ENGINE / "manifest.json").read_text(encoding="utf-8"))
        on_disk = sorted(
            p.relative_to(ENGINE).as_posix()
            for p in ENGINE.rglob("*")
            if p.suffix in {".py", ".json"} and p.name != "manifest.json" and "__pycache__" not in p.parts
        )
        self.assertEqual(sorted(manifest["files"]), on_disk)

    def test_engine_uses_only_the_standard_library(self):
        # The engine must import under Pyodide without downloading packages.
        allowed = set(__import__("sys").stdlib_module_names) | {"texnotes"}
        pattern = re.compile(r"^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))", re.M)
        for path in (ENGINE / "texnotes").rglob("*.py"):
            for match in pattern.finditer(path.read_text(encoding="utf-8")):
                module = (match.group(1) or match.group(2)).split(".")[0]
                if module:  # relative imports give an empty name
                    self.assertIn(module, allowed, f"{path.name} imports {module}")


if __name__ == "__main__":
    unittest.main()
