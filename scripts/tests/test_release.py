import importlib.util
import json
import os
from pathlib import Path
import tempfile
import tomllib
import unittest
import subprocess
import sys


spec = importlib.util.spec_from_file_location("release", Path(__file__).resolve().parents[1] / "release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleasePlanTests(unittest.TestCase):
    def test_manual_builds_are_unique_ordered_and_not_latest(self):
        first = release.release_plan("0.2.0-dev.0", "workflow_dispatch", "refs/heads/main", "101")
        second = release.release_plan("0.2.0-dev.0", "workflow_dispatch", "refs/heads/main", "102")
        self.assertEqual(first["version"], "0.2.0-dev.101")
        self.assertEqual(second["tag"], "v0.2.0-dev.102")
        self.assertEqual(first["prerelease"], "true")
        self.assertEqual(first["make_latest"], "false")
        self.assertEqual(first["publish"], "false")
        self.assertEqual(first, release.release_plan("0.2.0-dev.0", "workflow_dispatch", "refs/heads/main", "101"))

    def test_manual_build_of_release_commit_produces_development_artifacts(self):
        plan = release.release_plan("0.2.0", "workflow_dispatch", "refs/heads/main", "103")
        self.assertEqual(plan["version"], "0.2.1-dev.103")
        self.assertEqual(plan["prerelease"], "true")

    def test_formal_tag_is_latest_and_preserves_version(self):
        plan = release.release_plan("0.2.0", "push", "refs/tags/v0.2.0", "104")
        self.assertEqual(plan["version"], "0.2.0")
        self.assertEqual(plan["prerelease"], "false")
        self.assertEqual(plan["make_latest"], "true")

    def test_manual_runs_only_produce_artifacts_even_on_a_tag(self):
        for ref in ("refs/heads/main", "refs/heads/feature", "refs/tags/v0.2.0"):
            plan = release.release_plan("0.2.0", "workflow_dispatch", ref, "105")
            self.assertEqual(plan["version"], "0.2.1-dev.105")
            self.assertEqual(plan["publish"], "false")

    def test_mismatched_or_non_formal_tags_are_rejected(self):
        for version, tag in (
            ("0.2.0", "v0.3.0"),
            ("0.2.0-dev.0", "v0.2.0"),
            ("0.2.0-dev.101", "v0.2.0-dev.101"),
            ("0.2.0", "v0.02.0"),
        ):
            with self.subTest(version=version, tag=tag), self.assertRaises(ValueError):
                release.release_plan(version, "push", f"refs/tags/{tag}", "106")

    def test_other_events_and_invalid_numbers_are_rejected(self):
        for event, ref, number in (
            ("push", "refs/heads/feature", "107"),
            ("pull_request", "refs/pull/1/merge", "107"),
            ("push", "refs/heads/main", "107"),
            ("workflow_dispatch", "refs/heads/main", ""),
            ("workflow_dispatch", "refs/heads/main", "0"),
            ("workflow_dispatch", "refs/heads/main", "001"),
        ):
            with self.subTest(event=event, ref=ref, number=number), self.assertRaises(ValueError):
                release.release_plan("0.2.0", event, ref, number)


class WorkspaceVersionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "Cargo.toml").write_text(
            '# Keep this comment.\n[workspace]\nmembers = ["crates/roam-core", "ext/roam-native"]\n\n'
            '[workspace.package]\nversion = "0.1.0"\nedition = "2024"\n', encoding="utf-8"
        )
        for name in ("roam-native", "roam-core"):
            member = self.root / ("ext" if name == "roam-native" else "crates") / name
            member.mkdir(parents=True)
            (member / "Cargo.toml").write_text(
                f'[package]\nname = "{name}"\nversion.workspace = true\n', encoding="utf-8"
            )
        (self.root / "nsh.json").write_text(
            json.dumps({"name": "Roam", "version": "0.1.0", "build": 1, "updater": {"github": "yoogoc/roam"}, "dependencies": {"roam-native": {"path": "ext/roam-native"}}}),
            encoding="utf-8",
        )
        (self.root / "nsh.lock").write_text(
            json.dumps({"version": 2, "packages": [
                {"name": "roam-native", "version": "0.1.0", "path": "ext/roam-native"},
                {"name": "nsh-opendal", "version": "0.0.2", "source": "crates.io"},
            ]}), encoding="utf-8",
        )
        self.dependency = (
            '[[package]]\nname = "dependency"\nversion = "0.1.0"\n'
            'source = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "unchanged"\n'
        )
        (self.root / "Cargo.lock").write_text(
            '# Lockfile comment.\nversion = 4\n\n'
            '[[package]]\nname = "roam-native"\nversion = "0.1.0"\n'
            'dependencies = ["roam-core 0.1.0"]\n\n'
            '[[package]]\nname = "roam-core"\nversion = "0.1.0"\n\n' + self.dependency,
            encoding="utf-8",
        )
        release.set_version(self.root, "0.1.0")

    def test_versions_and_qualified_references_change_without_dependency_updates(self):
        release.set_version(self.root, "0.2.0-dev.101")
        manifest = (self.root / "Cargo.toml").read_text(encoding="utf-8")
        lock = (self.root / "Cargo.lock").read_text(encoding="utf-8")
        self.assertTrue(manifest.startswith("# Keep this comment."))
        self.assertEqual(release.workspace_version(self.root), "0.2.0-dev.101")
        self.assertIn(self.dependency, lock)
        packages = tomllib.loads(lock)["package"]
        self.assertEqual([p["version"] for p in packages[:2]], ["0.2.0-dev.101"] * 2)
        self.assertEqual(packages[0]["dependencies"], ["roam-core 0.2.0-dev.101"])
        release.set_version(self.root, "0.2.0")
        self.assertEqual(release.workspace_version(self.root), "0.2.0")

    def test_same_version_is_idempotent(self):
        before = self.contents()
        release.set_version(self.root, "0.1.0")
        self.assertEqual(before, self.contents())

    def test_invalid_versions_leave_files_unchanged(self):
        for version in ("v0.2.0", "0.02.0", "0.2", "0.2.0-dev.01", "0.2.0-dev.1２", "0.2.0\nmalicious"):
            before = self.contents()
            with self.subTest(version=version), self.assertRaises(ValueError):
                release.set_version(self.root, version)
            self.assertEqual(before, self.contents())

    def test_nsh_version_and_build_match_the_workspace_and_preserve_modules(self):
        release.set_version(self.root, "0.2.0-dev.101", 101)
        app = json.loads((self.root / "nsh.json").read_text(encoding="utf-8"))
        self.assertEqual(app["version"], release.workspace_version(self.root))
        self.assertEqual(app["build"], 101)
        packages = json.loads((self.root / "nsh.lock").read_text(encoding="utf-8"))["packages"]
        self.assertEqual([pkg["version"] for pkg in packages], ["0.2.0-dev.101", "0.0.2"])
        self.assertEqual(app["dependencies"]["roam-native"]["path"], "ext/roam-native")
        before = self.contents()
        with self.assertRaises(ValueError):
            release.set_version(self.root, "0.2.0", 2**32)
        self.assertEqual(before, self.contents())

    def test_release_embeds_the_public_key_and_preserves_github_source(self):
        release.set_version(self.root, "0.2.0", 12, "fixture-public-key\n")
        app = json.loads((self.root / "nsh.json").read_text(encoding="utf-8"))
        self.assertEqual(app["updater"], {"github": "yoogoc/roam", "publicKey": "fixture-public-key"})

    def test_mismatched_native_version_leaves_files_unchanged(self):
        lock = self.root / "nsh.lock"
        lock.write_text(lock.read_text().replace("0.1.0", "0.8.0"))
        before = self.contents()
        with self.assertRaisesRegex(ValueError, "nsh.lock"):
            release.set_version(self.root, "0.2.0")
        self.assertEqual(before, self.contents())

    def test_mismatched_nsh_version_leaves_files_unchanged(self):
        (self.root / "nsh.json").write_text('{"version": "0.8.0"}', encoding="utf-8")
        before = self.contents()
        with self.assertRaisesRegex(ValueError, "different versions"):
            release.set_version(self.root, "0.2.0")
        self.assertEqual(before, self.contents())

    def test_cli_prepare_writes_outputs_and_invalid_tags_do_not_modify_files(self):
        environment = dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REF="refs/heads/main", GITHUB_RUN_NUMBER="101")
        output = self.root / "github-output"
        environment["GITHUB_OUTPUT"] = str(output)
        command = [sys.executable, str(spec.origin), "--root", str(self.root), "prepare"]
        result = subprocess.run(command, env=environment, capture_output=True, text=True, check=True)
        plan = json.loads(result.stdout)
        self.assertEqual(release.workspace_version(self.root), "0.1.1-dev.101")
        self.assertIn("make_latest=false\n", output.read_text())
        self.assertEqual(plan["tag"], "v0.1.1-dev.101")
        environment["GITHUB_EVENT_NAME"] = "push"
        environment["GITHUB_REF"] = "refs/tags/v0.1.0"
        before = self.contents()
        result = subprocess.run(command, env=environment, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match", result.stderr)
        self.assertEqual(before, self.contents())

    def test_missing_or_inconsistent_lock_entries_leave_files_unchanged(self):
        lock_path = self.root / "Cargo.lock"
        original = lock_path.read_text(encoding="utf-8")
        for replacement in ("roam-other", "roam-core"):
            lock_path.write_text(original.replace('name = "roam-native"', f'name = "{replacement}"'), encoding="utf-8")
            before = self.contents()
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                release.set_version(self.root, "0.2.0")
            self.assertEqual(before, self.contents())
        lock_path.write_text(original.replace('version = "0.1.0"', 'version = "0.1.1"', 1), encoding="utf-8")
        before = self.contents()
        with self.assertRaises(ValueError):
            release.set_version(self.root, "0.2.0")
        self.assertEqual(before, self.contents())

    def contents(self):
        return tuple((self.root / name).read_bytes() for name in ("Cargo.toml", "Cargo.lock", "nsh.json", "nsh.lock"))


if __name__ == "__main__":
    unittest.main()
