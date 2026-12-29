#!/usr/bin/env python3
"""Prepare release versions without changing dependency resolutions (Python 3.11+)."""

import argparse
import json
import os
from pathlib import Path
import re
import tomllib


VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-dev\.(0|[1-9][0-9]*))?")


def validate_version(version):
    if not VERSION.fullmatch(version):
        raise ValueError("version must be X.Y.Z or X.Y.Z-dev.N, without leading zeroes")
    return version


def workspace_version(root):
    manifest = tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8"))
    return validate_version(manifest["workspace"]["package"]["version"])


def set_version(root, version, build_number=0, public_key=""):
    """Keep the Rust workspace, local NSH modules and app on one version."""
    validate_version(version)
    if not 0 <= build_number <= 0xffffffff:
        raise ValueError("build number is outside the NSH build number range")
    manifest_path = root / "Cargo.toml"
    manifest_text = manifest_path.read_text(encoding="utf-8")
    manifest = tomllib.loads(manifest_text)
    old_version = workspace_version(root)
    members = set()
    for pattern in manifest["workspace"]["members"]:
        for member in root.glob(pattern):
            package = tomllib.loads((member / "Cargo.toml").read_text(encoding="utf-8"))["package"]
            if package.get("version") == {"workspace": True}:
                members.add(package["name"])
    if not members:
        raise ValueError("no packages inherit the workspace version")

    lock_path = root / "Cargo.lock"
    lock_text = lock_path.read_text(encoding="utf-8")
    blocks = re.split(r"(?m)(?=^\[\[package\]\]$)", lock_text)
    found = set()
    for index, block in enumerate(blocks):
        if not block.startswith("[[package]]"):
            continue
        package = tomllib.loads(block)["package"][0]
        if package["name"] not in members or "source" in package:
            continue
        if package["name"] in found or package["version"] != old_version:
            raise ValueError(f"inconsistent lockfile version for {package['name']}")
        found.add(package["name"])
        blocks[index], count = re.subn(
            r'(?m)^version = "[^"\n]+"$', f'version = "{version}"', block, count=1
        )
        if count != 1:
            raise ValueError(f"cannot update lockfile version for {package['name']}")
    if found != members:
        raise ValueError(f"workspace packages missing from Cargo.lock: {sorted(members - found)}")

    new_lock_text = "".join(blocks)
    # Cargo may qualify dependency references when packages share a name.
    for name in members:
        new_lock_text = new_lock_text.replace(f'"{name} {old_version}"', f'"{name} {version}"')
    section = re.search(r"(?ms)^\[workspace\.package\][^\n]*\n.*?(?=^\[|\Z)", manifest_text)
    if section is None:
        raise ValueError("cannot find workspace.package")
    new_section, count = re.subn(
        r'(?m)^(version\s*=\s*)"[^"\n]+"',
        lambda match: match[1] + f'"{version}"',
        section[0],
        count=1,
    )
    if count != 1:
        raise ValueError("cannot find workspace.package.version")
    new_manifest_text = manifest_text[:section.start()] + new_section + manifest_text[section.end():]
    # Validate all release files before writing any of them.
    tomllib.loads(new_manifest_text)
    tomllib.loads(new_lock_text)
    app_path = root / "nsh.json"
    app = json.loads(app_path.read_text(encoding="utf-8"))
    if app["version"] != old_version:
        raise ValueError("nsh.json and the workspace have different versions")
    nsh_lock_path = root / "nsh.lock"
    nsh_lock = json.loads(nsh_lock_path.read_text(encoding="utf-8"))
    for package in nsh_lock["packages"]:
        if "path" in package and package["name"] in members:
            if package["version"] != old_version:
                raise ValueError(f"inconsistent nsh.lock version for {package['name']}")
            package["version"] = version
    app["version"] = version
    if public_key.strip():
        app["updater"]["publicKey"] = public_key.strip()
    if build_number:
        app["build"] = build_number
    manifest_path.write_text(new_manifest_text, encoding="utf-8")
    lock_path.write_text(new_lock_text, encoding="utf-8")
    nsh_lock_path.write_text(json.dumps(nsh_lock, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    app_path.write_text(json.dumps(app, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def release_plan(version, event, ref, run_number):
    validate_version(version)
    if event == "push" and ref.startswith("refs/tags/"):
        tag = ref.removeprefix("refs/tags/")
        if not re.fullmatch(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", tag):
            raise ValueError("formal releases require a vX.Y.Z tag")
        if tag != f"v{version}":
            raise ValueError(f"tag {tag} does not match Cargo version {version}; run release.py set first")
        prerelease = False
    elif event == "workflow_dispatch":
        if not re.fullmatch(r"[1-9][0-9]*", run_number):
            raise ValueError("GITHUB_RUN_NUMBER must be a positive integer")
        base = version.split("-")[0]
        if "-" not in version:
            major, minor, patch = map(int, base.split("."))
            base = f"{major}.{minor}.{patch + 1}"
        version = f"{base}-dev.{run_number}"
        tag = f"v{version}"
        prerelease = True
    else:
        raise ValueError("only formal tags and manual packaging are supported")
    return {
        "version": version,
        "tag": tag,
        "name": f"Roam {version}",
        "prerelease": str(prerelease).lower(),
        "make_latest": str(not prerelease).lower(),
        "publish": str(event == "push").lower(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("set", help="set the next development target or formal release version").add_argument("version")
    commands.add_parser("prepare", help="generate and apply the version for a GitHub Actions run")
    args = parser.parse_args()
    try:
        if args.command == "set":
            set_version(args.root, args.version, int(os.environ.get("GITHUB_RUN_NUMBER", "0")), os.environ.get("NSH_UPDATE_PUBLIC_KEY", ""))
            print(f"Workspace version: {args.version}")
        else:
            plan = release_plan(
                workspace_version(args.root),
                os.environ.get("GITHUB_EVENT_NAME", ""),
                os.environ.get("GITHUB_REF", ""),
                os.environ.get("GITHUB_RUN_NUMBER", ""),
            )
            set_version(args.root, plan["version"], int(os.environ.get("GITHUB_RUN_NUMBER", "0")), os.environ.get("NSH_UPDATE_PUBLIC_KEY", ""))
            if output := os.environ.get("GITHUB_OUTPUT"):
                with Path(output).open("a", encoding="utf-8") as file:
                    for key, value in plan.items():
                        file.write(f"{key}={value}\n")
            print(json.dumps(plan, indent=2))
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"release: {error}\n")


if __name__ == "__main__":
    main()
