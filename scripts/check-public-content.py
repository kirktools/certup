#!/usr/bin/env python3
"""Lightweight public-content & build-artifact privacy checker (stdlib only)."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SKIP_DIRS = {
    ".git",
    ".build",
    ".local",
    "dist",
    "node_modules",
}

TEXT_EXTENSIONS = {
    ".cjs",
    ".conf",
    ".js",
    ".json",
    ".md",
    ".mjs",
    ".py",
    ".sh",
    ".svg",
    ".ts",
    ".txt",
    ".yaml",
    ".yml",
}

FORBIDDEN_TRACKED_PATTERNS = [
    (re.compile(r"(^|/)\.local(/|$)"), "本地临时目录 .local/ 禁止纳入 Git 跟踪"),
    (re.compile(r"(^|/)\.build(/|$)"), "临时构建目录 .build/ 禁止纳入 Git 跟踪"),
    (re.compile(r"(^|/)\.env(\.|$)"), "环境配置文件 .env* 禁止纳入 Git 跟踪"),
    (re.compile(r"(^|/).*\.(pem|key|p12|pfx)$", re.IGNORECASE), "私钥/证书文件禁止纳入 Git 跟踪"),
    (re.compile(r"(^|/)id_(rsa|ed25519|ecdsa)(\.pub)?$"), "SSH 密钥文件禁止纳入 Git 跟踪"),
]

# Split sensitive markers so this script itself never triggers secret scanners.
PRIVATE_KEY_RE = re.compile(r"-----BEGIN " + r"[A-Z0-9 ]*PRIVATE KEY-----")

CONTENT_RULES = [
    (re.compile(r"/Users/[A-Za-z0-9._-]+/"), "发现 macOS 本机绝对路径 (/Users/...)"),
    (re.compile(r"C:\\Users\\[A-Za-z0-9._-]+\\"), "发现 Windows 本机绝对路径 (C:\\Users\\...)"),
    (PRIVATE_KEY_RE, "发现私钥内容块"),
    (re.compile(r"\bghp_[A-Za-z0-9]{20,}\b"), "发现疑似 GitHub Personal Access Token"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "发现疑似 GitHub Fine-grained Token"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "发现疑似云服务 Access Key"),
]

REQUIRED_DIST_FILES = [
    "bin/certup.js",
    "index.js",
    "index.d.ts",
]


def is_text_file(path: Path) -> bool:
    if path.suffix.lower() in TEXT_EXTENSIONS:
        return True
    return path.name in {".gitignore", "Dockerfile", "LICENSE", "Makefile"}


def scan_file(path: Path, rel_label: str) -> list[str]:
    errors: list[str] = []
    try:
        raw = path.read_bytes()
    except OSError as exc:
        return [f"{rel_label}: 无法读取 ({exc})"]
    if b"\x00" in raw[:4096]:
        return []
    text = raw.decode("utf-8", errors="replace")
    for lineno, line in enumerate(text.splitlines(), start=1):
        for pattern, message in CONTENT_RULES:
            if pattern.search(line):
                errors.append(f"{rel_label}:{lineno}: {message}")
    return errors


def check_git_index() -> list[str]:
    errors: list[str] = []
    try:
        result = subprocess.run(
            ["git", "ls-files", "-z"],
            cwd=ROOT,
            check=True,
            capture_output=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return errors

    tracked = [p for p in result.stdout.decode("utf-8", errors="replace").split("\x00") if p]
    for rel_path in tracked:
        for pattern, message in FORBIDDEN_TRACKED_PATTERNS:
            if pattern.search(rel_path):
                errors.append(f"git index ({rel_path}): {message}")
    return errors


def check_repo_source() -> list[str]:
    errors = check_git_index()
    self_path = Path(__file__).resolve()

    for path in sorted(ROOT.rglob("*")):
        if not path.is_file() or path.resolve() == self_path:
            continue
        rel = path.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if not is_text_file(path):
            continue
        errors.extend(scan_file(path, rel.as_posix()))

    return errors


def check_dist_artifacts() -> list[str]:
    errors: list[str] = []
    dist_dir = ROOT / "dist"
    if not dist_dir.is_dir():
        return ["dist/: 目录不存在，请先运行 pnpm build"]

    for req in REQUIRED_DIST_FILES:
        target = dist_dir / req
        if not target.is_file() or target.stat().st_size == 0:
            errors.append(f"dist/{req}: 缺少必需构建产物或文件为空")

    for path in sorted(dist_dir.rglob("*")):
        if not path.is_file() or not is_text_file(path):
            continue
        rel = path.relative_to(ROOT)
        errors.extend(scan_file(path, rel.as_posix()))

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="检查仓库公开内容与构建产物是否符合隐私与完整性规范")
    parser.add_argument("--dist", action="store_true", help="仅检查 dist/ 构建产物")
    args = parser.parse_args()

    errors = check_dist_artifacts() if args.dist else check_repo_source()
    scope = "构建产物 (dist/)" if args.dist else "仓库公开内容"

    if errors:
        print(f"[FAIL] {scope} 自检未通过（共 {len(errors)} 项）：", file=sys.stderr)
        for item in errors:
            print(f"  - {item}", file=sys.stderr)
        return 1

    print(f"[OK] {scope} 自检通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
