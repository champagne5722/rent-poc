#!/usr/bin/env python3
"""CI：PR 內每個非合併 commit 都必須有流程紀錄 trailer，沒有就失敗。

正本在共用流程 tools/commit-record/template/，由 scripts/project_setup.py init 複製到各 repo 的
.github/scripts/commit_record_check.py；project_setup check 比對兩份一致。不要在各 repo 改這份。

trailer 名稱讀 repo 的 .claude/playbook-adapter.json 的 commit_record_trailer，沒寫用 Playbook-Record。
有流程紀錄代表 commit 經過本機的閘門；雲端對話的閘門不會跑，所以雲端做的 commit 會在這裡失敗。
小修正得在 PR 加 commit-record-exempt 標籤豁免（由工作流程傳入 EXEMPT=1）。

環境變數：BASE_SHA、HEAD_SHA（必填），EXEMPT（選填）。只用 python3 標準函式庫。
"""
import json
import os
import subprocess
import sys

DEFAULT_KEY = "Playbook-Record"


def trailer_key(root="."):
    try:
        with open(os.path.join(root, ".claude", "playbook-adapter.json"), encoding="utf-8") as f:
            key = json.load(f).get("commit_record_trailer")
        return key if isinstance(key, str) and key.strip() else DEFAULT_KEY
    except (OSError, ValueError, AttributeError):
        return DEFAULT_KEY


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def missing(base, head, key):
    out = []
    for sha in git("rev-list", "--no-merges", f"{base}..{head}").split():
        trailers = git("log", "-1", "--format=%(trailers:only,unfold)", sha)
        if not any(line.split(":", 1)[0].strip() == key for line in trailers.splitlines() if ":" in line):
            out.append((sha, git("log", "-1", "--format=%s", sha).strip()))
    return out


def main():
    base, head = os.environ.get("BASE_SHA"), os.environ.get("HEAD_SHA")
    if not base or not head:
        print("::error::缺 BASE_SHA 或 HEAD_SHA")
        return 1
    key = trailer_key()
    try:
        miss = missing(base, head, key)
    except subprocess.CalledProcessError as e:
        print(f"::error::讀不到 commit：{e.stderr.strip()}")
        return 1
    if not miss:
        print(f"通過：每個 commit 都有 {key}")
        return 0
    for sha, title in miss:
        print(f"::error::{sha[:10]} 沒有 {key}：{title}")
    if os.environ.get("EXEMPT") == "1":
        print(f"有 commit-record-exempt 標籤，{len(miss)} 個 commit 沒有 {key} 也放行")
        return 0
    print(f"{len(miss)} 個 commit 沒有經過本機的閘門。雲端對話的閘門不會跑，這些變更要在本機重做（見共用流程 docs/cloud.md）。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
