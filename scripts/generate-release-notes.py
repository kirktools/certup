#!/usr/bin/env python3
"""Generate categorized Markdown release notes from git commits between tags."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COMMIT_RE = re.compile(r"^(?P<type>[a-z]+)(?:\((?P<scope>[^)]+)\))?(?P<breaking>!)?:\s*(?P<desc>.+)$")


def run_git(*args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def find_previous_tag(current_tag: str) -> str | None:
    tags_raw = run_git("tag", "--list", "v*", "--sort=-version:refname")
    tags = [t for t in tags_raw.splitlines() if t]
    if current_tag in tags:
        idx = tags.index(current_tag)
        return tags[idx + 1] if idx + 1 < len(tags) else None
    return tags[0] if tags else None


def collect_commits(prev_tag: str | None, current_tag: str) -> list[tuple[str, str]]:
    rev_range = f"{prev_tag}..{current_tag}" if prev_tag else current_tag
    raw = run_git("log", rev_range, "--no-merges", "--pretty=format:%h%x09%s")
    commits: list[tuple[str, str]] = []
    for line in raw.splitlines():
        if not line.strip():
            continue
        short_sha, subject = line.split("\t", 1)
        if subject.startswith("chore(release):"):
            continue
        commits.append((short_sha, subject))
    return commits


def build_notes(current_tag: str, repo: str, prev_tag: str | None) -> str:
    commits = collect_commits(prev_tag, current_tag)
    features: list[str] = []
    fixes: list[str] = []
    others: list[str] = []

    for sha, subject in commits:
        sha_link = f"[`{sha}`](https://github.com/{repo}/commit/{sha})"
        match = COMMIT_RE.match(subject)
        if match:
            ctype = match.group("type")
            scope = match.group("scope")
            desc = match.group("desc")
            prefix = f"**{scope}**: " if scope else ""
            entry = f"- {prefix}{desc} ({sha_link})"
            if ctype == "feat":
                features.append(entry)
            elif ctype == "fix":
                fixes.append(entry)
            else:
                others.append(entry)
        else:
            others.append(f"- {subject} ({sha_link})")

    sections: list[str] = []
    if features:
        sections.append("### Features\n\n" + "\n".join(features))
    if fixes:
        sections.append("### Bug Fixes\n\n" + "\n".join(fixes))
    if others:
        sections.append("### Other Changes\n\n" + "\n".join(others))

    if not sections:
        sections.append("### Changes\n\n- Maintenance release.")

    version = current_tag.lstrip("v")
    sections.append(
        "### Install\n\n"
        f"```bash\nnpm install -g @kirktools/certup@{version}\n```"
    )

    if prev_tag:
        sections.append(
            f"**Full Changelog**: https://github.com/{repo}/compare/{prev_tag}...{current_tag}"
        )
    else:
        sections.append(
            f"**Full Changelog**: https://github.com/{repo}/commits/{current_tag}"
        )

    return "\n\n".join(sections) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate GitHub Release notes from git history")
    parser.add_argument("--tag", required=True, help="Current release tag (e.g. v0.1.2)")
    parser.add_argument("--repo", default="kirktools/certup", help="GitHub owner/repo")
    parser.add_argument("--prev-tag", default=None, help="Optional previous tag override")
    parser.add_argument("--output", default=None, help="Output Markdown file path")
    args = parser.parse_args()

    prev_tag = args.prev_tag or find_previous_tag(args.tag)
    notes = build_notes(args.tag, args.repo, prev_tag)

    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(notes, encoding="utf-8")
    else:
        sys.stdout.write(notes)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
