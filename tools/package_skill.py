"""Build a clean, portable skill without user pages, jobs or results."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
files = [
    "SKILL.md", "scripts/inspect.js", "start-relay.cmd", "relay.ps1",
    "figma-plugin/manifest.json", "figma-plugin/code.js", "figma-plugin/ui.html",
    "tools/relay_client.ps1", "tools/relay_client.py", "tools/extract.py",
    "tools/extract.js", "tools/build.py", "tools/plugin_runtime.js",
    "scripts/run.py", "scripts/actions.js", "references/actions.md",
    "tools/stage_author.py", "tools/stage_gen.py", "tools/stage_resources.py",
    "tools/stage_role.py", "tools/stage_scene.py", "tools/build_asset_center.js",
    "tools/mock_figma.js", "tools/make_relay.py", "tools/relay_main.js",
    "tools/ui.html", "tools/package_skill.py",
]

if __name__ == "__main__":
    out = root / "web2figma.zip"
    with ZipFile(out, "w", ZIP_DEFLATED) as archive:
        archive.writestr("web2figma/pages/", b"")
        for name in files:
            archive.write(root / name, "web2figma/" + name)
    print(out)
