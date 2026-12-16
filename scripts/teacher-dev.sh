#!/usr/bin/env bash
# 本机一键启动小熊老师热重启体验台（Mac 浏览器访问 http://127.0.0.1:8787/teacher/?debug=1）。
# 改 server/src/ 下的代码 1 秒自动重启；改 web/teacher/ 下的页面直接刷新浏览器生效。
#
# 用法：
#   scripts/teacher-dev.sh
#   PORT=8788 DATA_DIR=/tmp/littlebear-dev scripts/teacher-dev.sh
#   scripts/teacher-dev.sh --env /path/to/server/.env
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
env_file="$root/server/.env"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)
      env_file="${2:?--env 需要提供 .env 文件路径}"
      shift 2
      ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数：$1（使用 --help 查看用法）" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$env_file" ]]; then
  # Worktree 下经常还没单独拷一份 .env，尝试提示主仓库里的 .env 路径。
  common_git="$(git -C "$root" rev-parse --git-common-dir 2>/dev/null || true)"
  main_env=""
  if [[ -n "$common_git" ]]; then
    main_root="$(cd "$root" && cd "$common_git/.." && pwd)"
    [[ -f "$main_root/server/.env" ]] && main_env="$main_root/server/.env"
  fi
  echo "找不到配置文件：$env_file" >&2
  if [[ -n "$main_env" ]]; then
    echo "可以直接复用主仓库配置：" >&2
    echo "  scripts/teacher-dev.sh --env \"$main_env\"" >&2
  else
    echo "请先复制模板并填写模型和语音密钥：" >&2
    echo "  cp \"$root/server/.env.example\" \"$root/server/.env\"" >&2
  fi
  exit 1
fi

if [[ ! -d "$root/server/node_modules" ]]; then
  echo "正在安装 server 依赖（首次运行）…"
  (cd "$root/server" && npm ci)
fi

host="${HOST:-127.0.0.1}"
port="${PORT:-8787}"
data_dir="${DATA_DIR:-$root/server/data-dev}"
mkdir -p "$data_dir"

branch="$(git -C "$root" rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'local')"
commit="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || echo '')"

cat <<INFO

小熊老师本机热重启体验台
  版本：${branch}${commit:+@$commit}
  配置：${env_file}
  数据：${data_dir}（独立于默认 data/）

  体验地址（Mac 浏览器直接开麦，无需 HTTPS）：
    http://${host}:${port}/teacher/?debug=1

  若要用手机 / iPad Safari 连本机开麦（需要 HTTPS），可另开终端执行：
    cloudflared tunnel --url http://${host}:${port}

  按 Ctrl+C 停止。改 server/src/ 自动重启，改 web/teacher/ 直接刷新浏览器。

INFO

cd "$root/server"
exec env HOST="$host" PORT="$port" DATA_DIR="$data_dir" \
  node --watch --watch-path=src --env-file="$env_file" src/index.mjs
