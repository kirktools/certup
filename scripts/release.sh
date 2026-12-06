#!/usr/bin/env bash
# Interactive Release CLI (invoked via `pnpm release`).
# Bumps package.json version (when changed), creates a git tag vX.Y.Z, and pushes
# to trigger .github/workflows/release.yml. Supports --dry-run.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$ROOT"

die() { printf '错误：%s\n' "$*" >&2; exit 1; }

confirm() {
  local prompt=$1 reply=""
  if [[ ! -t 0 ]]; then
    die '当前非交互终端，已取消发版。'
  fi
  printf '%s [y/N] ' "$prompt" >&2
  read -r reply
  [[ $reply =~ ^[Yy]$ ]]
}

show_help() {
  cat <<'EOF'
用法：
  pnpm release [patch|minor|major|X.Y.Z]           # 默认 patch；检查并展示摘要，输入 y 确认后打 tag 并推送触发 Release
  pnpm release --dry-run [patch|minor|major|X.Y.Z] # 预演版本计算与本地检查，不修改文件或推送 Git
EOF
}

dry_run=0
bump=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --) ;;
    --dry-run) dry_run=1 ;;
    -h|--help) show_help; exit 0 ;;
    patch|minor|major|[0-9]*.[0-9]*.[0-9]*)
      [[ -z $bump ]] || die "重复指定版本参数：$1"
      bump=$1
      ;;
    *)
      die "未知参数：$1（用法见 pnpm release --help）"
      ;;
  esac
  shift
done

: "${bump:=patch}"

current_version=$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')
next_version=$(python3 - "$current_version" "$bump" <<'PY'
import re, sys

cur, bump = sys.argv[1], sys.argv[2]
m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", cur)
if not m:
    sys.exit(f"package.json 当前版本号不合法: {cur}")
major, minor, patch = map(int, m.groups())

if bump == "patch":
    print(f"{major}.{minor}.{patch + 1}")
elif bump == "minor":
    print(f"{major}.{minor + 1}.0")
elif bump == "major":
    print(f"{major + 1}.0.0")
elif re.fullmatch(r"\d+\.\d+\.\d+", bump):
    print(bump)
else:
    sys.exit(f"不支持的版本参数: {bump}")
PY
)

tag="v$next_version"
branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || printf 'HEAD')

if git rev-parse "$tag" >/dev/null 2>&1; then
  die "标签 $tag 已存在，请指定其他版本号"
fi

dirty=0
if [[ -n $(git status --porcelain) ]]; then
  dirty=1
fi

if (( ! dry_run && dirty )); then
  die '当前 Git 工作区有未提交改动，请先提交或暂存后再执行正式 release（或先用 pnpm release --dry-run 预演）'
fi

printf '==> 运行完整自检、构建与测试 (pnpm check)\n' >&2
pnpm check >&2

cat <<EOF

================ Release 确认 ================
  当前分支:   $branch
  当前版本:   $current_version
  目标版本:   $next_version (tag: $tag)
  工作区状态: $( (( dirty )) && printf '有未提交改动（仅 dry-run 允许）' || printf '干净' )
  后续动作:   $( [[ $next_version == "$current_version" ]] && printf "保持 package.json -> 打标签 %s -> 推送触发 Release" "$tag" || printf "更新 package.json -> 提交 -> 打标签 %s -> 推送触发 Release" "$tag" )
==============================================
EOF

if (( dry_run )); then
  printf '[DRY-RUN 完成] 未修改 package.json，未创建提交、标签或推送。\n'
  exit 0
fi

if ! confirm "确认发布 $tag 到 GitHub 吗？"; then
  printf '已取消发版，本地与远端均未做任何变更。\n'
  exit 0
fi

if [[ $next_version != "$current_version" ]]; then
  python3 - "$next_version" <<'PY'
import json, pathlib, sys

path = pathlib.Path("package.json")
data = json.loads(path.read_text(encoding="utf-8"))
data["version"] = sys.argv[1]
path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
PY

  git add package.json
  git commit -m "chore(release): $tag"
fi

git tag -a "$tag" -m "Release $tag"
git push origin HEAD --follow-tags

printf '\n[OK] 已推送 %s，GitHub Actions 将自动创建 GitHub Release 并通过 Trusted Publishing 发布到 npm。\n' "$tag"
