"""Install the matching NSH release (CLI and runtime) for GitHub Actions."""
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

# GitHub asset IDs and SHA-256 digests for the upstream v0.11.1 distributions.
VERSION = "0.11.1"
ASSETS = {
    "linux-arm64": (945188315, "e5e0d2682134d42f060d3e081e18db92f96632b795269995d5ddeb85867a2e23"),
    "linux-x86_64": (945188294, "2458511b198e31e2c561a5ca4ac34bc84d0f4bcf3359eff6980d3c23385087b5"),
    "macos-arm64": (945188313, "d9256eac09a4ace10a65efadf1b0251a7bd8da655676c7fa828d42bcad7ecbbd"),
    "macos-x86_64": (945188296, "e55aea7dc651340f83a15d0a3e35955ccd40bd8e31e25bb5a3bed71bae8aa607"),
    "windows-arm64": (945188274, "b78a87133f4de4ce191f59957b5bffda5e6de70e1ff722b3b099801c599d24d2"),
    "windows-x86_64": (945188279, "1fd76c6694523373cdcc0e7fdc9c9c18d3e8d4e8bd88e7c925d0a51134435be6"),
}


def main():
    if json.loads(Path("nsh.json").read_text(encoding="utf-8"))["nsh"] != "=" + VERSION:
        raise SystemExit("NSH version mismatch. Update scripts/setup_nsh.py.")
    system = {"Darwin": "macos", "Windows": "windows", "Linux": "linux"}[platform.system()]
    arch = platform.machine().lower()
    target = system + "-" + {"amd64": "x86_64", "aarch64": "arm64"}.get(arch, arch)
    asset, digest = ASSETS[target]
    windows = system == "windows"
    filename = f"nsh-{target}." + ("zip" if windows else "tar.gz")
    url = f"https://github.com/longbridge/nsh/releases/download/v{VERSION}/{filename}"
    install = Path(".nsh/toolchain").resolve()
    install.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=install.parent) as work:
        archive = Path(work) / filename
        # Hosted runners can exhaust the anonymous API quota on a shared IP.
        # Both download routes must pass the same pinned digest before extraction.
        curl = ["curl", "-fsSL", "--connect-timeout", "15", "--max-time", "300", "--retry", "3",
                "-o", str(archive)]
        if subprocess.run([*curl, url]).returncode:
            api = f"https://api.github.com/repos/longbridge/nsh/releases/assets/{asset}"
            subprocess.run([*curl, "-H", "Accept: application/octet-stream", api], check=True)
        with archive.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise SystemExit("NSH archive failed SHA-256 verification")
        if windows:
            with zipfile.ZipFile(archive) as package:
                package.extractall(work)
        else:
            with tarfile.open(archive) as package:
                package.extractall(work, filter="data")
        binary, = Path(work).glob("**/bin/nsh.exe" if windows else "**/bin/nsh")
        if install.exists():
            raise SystemExit(f"Refusing to overwrite {install}")
        install.mkdir()
        for name in ("bin", "runtime"):
            shutil.move(binary.parent.parent / name, install / name)
    with open(os.environ["GITHUB_PATH"], "a", encoding="utf-8") as output:
        print(install / "bin", file=output)


if __name__ == "__main__":
    main()
