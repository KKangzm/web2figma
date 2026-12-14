"""Use the existing local Web2Figma queue, or compile a job for offline testing."""
import argparse
import base64
import json
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import relay_client as relay


def compile_job(q):
    action = q["action"]
    if action not in ("inspect", "frame", "clone", "edit", "preview", "asset-center"):
        raise ValueError("Unknown action")
    if not q.get("file") or not q.get("pageId"):
        raise ValueError("file and pageId required")
    src = ROOT / ("tools/build_asset_center.js" if action == "asset-center" else "scripts/actions.js")
    code = "const request = " + json.dumps(q, ensure_ascii=True, allow_nan=False) + ";\n"
    code += """if (figma.root.name !== request.file || figma.currentPage.id !== request.pageId)
  throw new Error("File or page changed");\n"""
    return dict(id=uuid.uuid4().hex, type="script", title=action, code=code + src.read_text(encoding="utf8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("request", type=Path, help="UTF-8 JSON, see references/actions.md")
    parser.add_argument("--offline", type=Path, help="write job only, outside live queue")
    args = parser.parse_args()
    q = json.loads(args.request.read_text(encoding="utf-8-sig"))
    job = compile_job(q)
    if args.offline:
        if args.offline.resolve().parent in [(ROOT / d).resolve() for d in ("queue", "running", "results")]:
            raise ValueError("Use a separate test directory")
        with args.offline.open("x", encoding="utf8") as out:
            json.dump(job, out)
        return 0
    status = relay.status(ROOT)
    if not status.get("connected") or status.get("busy") or any(status.get(k) != q[k] for k in ("file","pageId")):
        print(json.dumps(dict(ok=False, submitted=False, status=status)))
        return 1
    jid = relay.submit(ROOT, job)
    print("submitted", jid, file=sys.stderr, flush=True)
    result = relay.wait(ROOT, jid)
    if result.get("ok") and q["action"] == "preview":
        path = ROOT / "results" / (jid + ".png")
        data = base64.b64decode(result["value"], validate=True)
        with path.open("xb") as f:
            f.write(data)
        result["value"] = str(path)
    print(json.dumps(dict(result, jobId=jid), ensure_ascii=False))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    sys.exit(main())
