"""Builds the Android app, with a JDK and Google's own tools and nothing else. See `android/README.md`.

    python android/build.py --record                                       after a change, notes which version it is
    python android/build.py                                                eater.apk, signed with the owner's key
    python android/build.py --send                                         and gives it to the site to offer
    python android/build.py --try https://10.0.2.2:8443 --trust ca.pem     one to try on an emulator

The first is what a phone takes as an update of the one it has, as long as the key is the same. That is made
the first time, in KEY below, and is never in here.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TOOLS = Path.home() / "Android"  # where tools.ps1 puts them
KEY = Path.home() / "Documents/Eater Map signing key"
MADE = HERE / "made.json"  # the version, and what it is made of, which each build of the site checks
ORIGIN = "https://eater.chrisj.uk"
MIN_SDK, SDK, BUILD_TOOLS = 34, 36, "36.0.0"
ALIAS = "eater"
SITE_GETS = "repos/chrisJuresh/eater-map-data/contents/android"  # private, and read by scripts/fetch-data.mjs


def run(*command: object) -> None:
    done = subprocess.run([str(part) for part in command], capture_output=True, text=True, errors="replace")
    if done.returncode:
        sys.exit(f"{Path(str(command[0])).name} failed\n{done.stdout}{done.stderr}")


def parts() -> str:
    """A digest of all that goes into the app. The site's build makes the same one."""
    done = subprocess.run(["node", "scripts/android-app.mjs"], cwd=ROOT, capture_output=True, text=True)
    if done.returncode:
        sys.exit(f"The digest could not be made\n{done.stderr}")
    return done.stdout.strip()


def ask(*command: str) -> bytes:
    done = subprocess.run(command, cwd=ROOT, capture_output=True)
    if done.returncode:
        sys.exit(f"{command[0]} failed\n{done.stderr.decode(errors='replace')}")
    return done.stdout


def mark(version: int, of: str) -> str:
    """What the site finds in the file, as `madeOf` in scripts/android-app.mjs."""
    return f"eater-map {version} {of}"


def record() -> None:
    """Phones take nothing but a later version than the last that was sent, even to go back on that one."""
    made, now = json.loads(MADE.read_text("utf-8")), parts()
    names = ask("gh", "api", SITE_GETS, "--jq", ".[].name").decode().split()
    last = max((int(found[1]) for name in names if (found := re.fullmatch(r"eater-map-(\d+)\.apk", name))), default=0)
    version = made["version"]
    if version <= last:
        file = ask("gh", "api", f"{SITE_GETS}/eater-map-{last}.apk", "-H", "Accept: application/vnd.github.raw")
        version = last if mark(last, now).encode() in file else last + 1
    if made == {"version": version, "parts": now}:
        print(f"Nothing has changed since version {version}")
        return
    MADE.write_text(json.dumps({"version": version, "parts": now}, indent=2) + "\n", "utf-8", newline="\n")
    print(f"This is version {version}. Phones have it once it is sent and the site is released.")


def signing_key(folder: Path) -> tuple[Path, Path]:
    """The key and the file with its password, made if there is neither."""
    key, password = folder / "eater.p12", folder / "password"
    if key.exists() and password.exists():
        return key, password
    if key.exists() or password.exists():
        sys.exit(f"{folder} has only one of {key.name} and {password.name}, and both are needed")
    folder.mkdir(parents=True, exist_ok=True)
    password.write_text(secrets.token_urlsafe(32), "ascii")
    run(TOOLS / "jdk/bin/keytool", "-genkeypair", "-keystore", key, "-storetype", "PKCS12",
        "-storepass:file", password, "-alias", ALIAS, "-dname", "CN=Eater Map",
        "-keyalg", "RSA", "-keysize", 4096, "-validity", 36500)
    print(f"Made the signing key in {folder}. Keep a copy of both files: without them no later version\n"
          "installs over this one, and the app has to be removed first.")
    return key, password


def build(out: Path, key: Path, password: Path, origin: str, trust: Path | None, version: int, of: str, work: Path) -> None:
    tools, platform = TOOLS / "sdk/build-tools" / BUILD_TOOLS, TOOLS / f"sdk/platforms/android-{SDK}/android.jar"
    manifest = (HERE / "AndroidManifest.xml").read_text("utf-8")
    shutil.copytree(HERE / "res", work / "res")
    shutil.copy(ROOT / "static/icons/icon-maskable-512.png", work / "res/drawable/icon.png")
    if trust:  # a certificate of one's own, which only this build believes
        (work / "res/raw").mkdir()
        (work / "res/xml").mkdir()
        shutil.copy(trust, work / "res/raw/trust.pem")
        (work / "res/xml/network.xml").write_text(
            '<network-security-config><base-config><trust-anchors><certificates src="system"/>'
            '<certificates src="@raw/trust"/></trust-anchors></base-config></network-security-config>', "utf-8")
        manifest = manifest.replace(
            "<application", '<application android:debuggable="true" android:networkSecurityConfig="@xml/network"')
    (work / "AndroidManifest.xml").write_text(manifest, "utf-8")

    run(tools / "aapt2", "compile", "--dir", work / "res", "-o", work / "res.zip")
    run(tools / "aapt2", "link", "-I", platform, "--manifest", work / "AndroidManifest.xml", "--java", work / "java",
        "--min-sdk-version", MIN_SDK, "--target-sdk-version", SDK, "--version-code", version,
        "--version-name", version, "-o", work / "bare.apk", work / "res.zip")
    (work / "java/uk/chrisj/eater/Built.java").write_text(
        "package uk.chrisj.eater;\n\nfinal class Built {\n"
        f'    static final String ORIGIN = "{origin}";\n    static final boolean DEBUG = {str(bool(trust)).lower()};\n'
        f"    static final int VERSION = {version};\n}}\n",
        "utf-8")
    sources = [*(HERE / "src").rglob("*.java"), *(work / "java").rglob("*.java")]
    run(TOOLS / "jdk/bin/javac", "-encoding", "utf-8", "-Xlint:all,-serial", "-Werror", "--release", 17,
        "-classpath", platform, "-d", work / "classes", *sources)
    run(TOOLS / "jdk/bin/java", "-cp", tools / "lib/d8.jar", "com.android.tools.r8.D8", "--release",
        "--min-api", MIN_SDK, "--lib", platform, "--output", work, *(work / "classes").rglob("*.class"))
    with zipfile.ZipFile(work / "bare.apk", "a", zipfile.ZIP_DEFLATED) as apk:
        apk.write(work / "classes.dex", "classes.dex")
        # As it is, for the site to find in the file: scripts/android-app.mjs.
        apk.writestr("parts", mark(version, of), zipfile.ZIP_STORED)
    run(tools / "zipalign", "-f", 4, work / "bare.apk", work / "aligned.apk")
    run(TOOLS / "jdk/bin/java", "-jar", tools / "lib/apksigner.jar", "sign", "--ks", key, "--ks-key-alias", ALIAS,
        "--ks-pass", f"file:{password}", "--v4-signing-enabled", "false", "--out", work / "signed.apk", work / "aligned.apk")
    shutil.copyfile(work / "signed.apk", out)


def send(apk: Path, version: int) -> None:
    """To where the site's next build has it from. GitHub refuses a version that is there already."""
    name = f"eater-map-{version}.apk"
    body = {"message": f"Android app, version {version}", "content": base64.b64encode(apk.read_bytes()).decode()}
    done = subprocess.run(["gh", "api", "-X", "PUT", f"{SITE_GETS}/{name}", "--input", "-", "--silent"],
                          input=json.dumps(body), capture_output=True, text=True)
    if done.returncode:
        sys.exit(f"{name} was not sent. A version that is there already stays: change nothing, or --record.\n{done.stderr}")
    print(f"Sent {name}. Phones have it once the site is released.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python android/build.py")
    parser.add_argument("--out", type=Path, default=HERE / "build/eater.apk")
    parser.add_argument("--key", type=Path, help=f"the folder of the signing key; default {KEY}")
    parser.add_argument("--try", dest="origin", help="https://name[:port] of a site to try it on")
    parser.add_argument("--trust", type=Path, help="with --try, the certificate that site goes by")
    parser.add_argument("--send", action="store_true", help="give it to the site, which offers it from its next build on")
    parser.add_argument("--version", type=int, help="with --try, to have one that is later than another")
    parser.add_argument("--record", action="store_true", help="note which version the app is now, after a change")
    args = parser.parse_args(argv)
    if args.record:
        record()
        return 0
    if bool(args.origin) != bool(args.trust):
        parser.error("--try and --trust go together")
    if args.send and (args.origin or args.key):
        parser.error("only the one with the owner's key goes on the site")
    if args.origin and not re.fullmatch(r"https://[a-z0-9.-]+(:\d+)?", args.origin):
        parser.error("--try is https:// and a name")
    if args.version and not args.trust:
        parser.error("--version goes with --try")
    made, now = json.loads(MADE.read_text("utf-8")), parts()
    if made["parts"] != now and not args.trust:
        sys.exit("The app has changed: --record that first")
    version = args.version or made["version"]
    if args.send:
        # Or two that were made apart could be the same version.
        ask("git", "fetch", "-q", "origin", "development")
        if json.loads(ask("git", "show", "origin/development:android/made.json")) != made:
            sys.exit("Land it first: `development` has another version of the app")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    # Nobody's phone gets one of those to try.
    key, password = signing_key(args.key or (args.out.parent / "try-key" if args.trust else KEY))
    with tempfile.TemporaryDirectory() as work:
        build(args.out, key, password, args.origin or ORIGIN, args.trust, version, now, Path(work))
    print(args.out)
    if args.send:
        send(args.out, version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
