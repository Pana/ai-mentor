#!/usr/bin/env bash
# 线上独立测试环境（Nginx + tmux）一键更新脚本，默认跟踪 main 分支。
# 独立目录、独立端口（默认 8788）、独立 DATA_DIR 与独立 tmux 会话，不触碰正式环境。
#
# 用法 1（直接在服务器上运行）：
#   ./scripts/update-tmux-dev.sh
#
# 用法 2（在 Mac 上远程一键触发，无需先手动 SSH 登录）：
#   SSH_TARGET=user@your-server ./scripts/update-tmux-dev.sh
#
# 常用环境变量（均有默认值）：
#   BRANCH=main                       # 跟踪分支
#   APP_DIR=$HOME/ai-mentor-dev       # 测试环境仓库目录
#   TMUX_SESSION=littlebear-dev       # tmux 会话名
#   PORT=8788                         # 监听端口（与正式服 8787 错开）
#   HOST=127.0.0.1                    # 监听地址（由 Nginx 反代）
#   DATA_DIR=$APP_DIR/server/data-dev # 测试环境独立数据目录
#
# 可选参数：
#   --reset         若测试目录有本地残留改动，强制 reset --hard 到 origin/$BRANCH
#   --install       强制重新运行 npm ci --omit=dev（默认仅在 package-lock.json 变化时安装）
#   --skip-install  跳过 npm ci
set -euo pipefail

# 若在 Mac 上设置了 SSH_TARGET，把本脚本和配置直接通过 SSH 送到服务器执行。
if [[ -n "${SSH_TARGET:-}" ]]; then
  target="$SSH_TARGET"
  remote_env=()
  for var in BRANCH APP_DIR TMUX_SESSION PORT HOST DATA_DIR; do
    if [[ -n "${!var:-}" ]]; then
      remote_env+=("$(printf '%s=%q' "$var" "${!var}")")
    fi
  done
  remote_args=""
  if [[ $# -gt 0 ]]; then
    printf -v remote_args ' %q' "$@"
  fi
  echo ">>> 正在通过 SSH 更新测试服：$target"
  exec ssh "$target" "${remote_env[*]} bash -s --${remote_args}" < "$0"
fi

reset_hard=0
force_install=0
skip_install=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset) reset_hard=1; shift ;;
    --install) force_install=1; shift ;;
    --skip-install) skip_install=1; shift ;;
    -h|--help)
      sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数：$1（使用 --help 查看用法）" >&2
      exit 1
      ;;
  esac
done

BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-$HOME/ai-mentor-dev}"
TMUX_SESSION="${TMUX_SESSION:-littlebear-dev}"
PORT="${PORT:-8788}"
HOST="${HOST:-127.0.0.1}"
DATA_DIR="${DATA_DIR:-$APP_DIR/server/data-dev}"

for cmd in git node npm tmux curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "缺少依赖命令：$cmd" >&2
    exit 1
  fi
done

node_major="$(node -p "process.versions.node.split('.')[0]")"
if (( node_major < 22 )); then
  echo "需要 Node.js 22+，当前为 $(node -v)" >&2
  exit 1
fi

if [[ ! -d "$APP_DIR/.git" ]]; then
  echo "找不到测试环境仓库：$APP_DIR" >&2
  echo "请先按 docs/dev-preview.md 完成首次初始化（git clone 到 $APP_DIR 并配置 server/.env）。" >&2
  exit 1
fi

env_file="$APP_DIR/server/.env"
if [[ ! -f "$env_file" ]]; then
  echo "找不到测试环境配置文件：$env_file" >&2
  echo "请先准备独立的 server/.env（参考 docs/dev-preview.md）。" >&2
  exit 1
fi

cd "$APP_DIR"

if [[ $reset_hard -eq 0 ]] && [[ -n "$(git status --porcelain)" ]]; then
  echo "测试目录 $APP_DIR 存在未提交改动，已中止以防误覆盖。" >&2
  echo "如确认丢弃这些改动，请加 --reset 参数重新运行。" >&2
  exit 1
fi

echo ">>> [1/4] 拉取分支 origin/$BRANCH …"
git fetch origin "$BRANCH"
if [[ $reset_hard -eq 1 ]]; then
  git checkout -B "$BRANCH" "origin/$BRANCH"
  git reset --hard "origin/$BRANCH"
else
  git checkout "$BRANCH"
  git pull --ff-only origin "$BRANCH"
fi

commit="$(git rev-parse --short HEAD)"
subject="$(git log -1 --format=%s)"
echo "    当前版本：${BRANCH}@${commit} — ${subject}"

echo ">>> [2/4] 检查服务端依赖 …"
lock_file="$APP_DIR/server/package-lock.json"
stamp_file="$APP_DIR/server/node_modules/.littlebear-lock.sha256"
lock_hash=""
if command -v sha256sum >/dev/null 2>&1; then
  lock_hash="$(sha256sum "$lock_file" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  lock_hash="$(shasum -a 256 "$lock_file" | awk '{print $1}')"
fi

need_install=0
if [[ $skip_install -eq 1 ]]; then
  echo "    已跳过 npm ci（--skip-install）"
elif [[ $force_install -eq 1 ]] || [[ ! -d "$APP_DIR/server/node_modules" ]]; then
  need_install=1
elif [[ -n "$lock_hash" ]] && [[ ! -f "$stamp_file" || "$(cat "$stamp_file" 2>/dev/null || true)" != "$lock_hash" ]]; then
  need_install=1
fi

if [[ $need_install -eq 1 ]]; then
  (cd "$APP_DIR/server" && npm ci --omit=dev)
  if [[ -n "$lock_hash" ]] && [[ -d "$APP_DIR/server/node_modules" ]]; then
    printf '%s\n' "$lock_hash" > "$stamp_file"
  fi
else
  echo "    package-lock.json 未变化，复用现有 node_modules"
fi

echo ">>> [3/4] 重启 tmux 会话：${TMUX_SESSION}（${HOST}:${PORT}）…"
mkdir -p "$DATA_DIR"
if tmux has-session -t "$TMUX_SESSION" 2>/dev/null; then
  tmux send-keys -t "$TMUX_SESSION" C-c || true
  for _ in 1 2 3 4 5 6; do
    sleep 0.5
    tmux has-session -t "$TMUX_SESSION" 2>/dev/null || break
  done
  tmux kill-session -t "$TMUX_SESSION" 2>/dev/null || true
fi

start_cmd="$(printf 'cd %q && exec env HOST=%q PORT=%q DATA_DIR=%q node --env-file=.env src/index.mjs' \
  "$APP_DIR/server" "$HOST" "$PORT" "$DATA_DIR")"
tmux new-session -d -s "$TMUX_SESSION" "$start_cmd"

echo ">>> [4/4] 检查健康状态 http://127.0.0.1:${PORT}/health …"
ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 1 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.5
done

if [[ $ready -ne 1 ]]; then
  echo "服务未能在 15 秒内通过 /health 检查！最近日志如下：" >&2
  tmux capture-pane -pt "$TMUX_SESSION" -S -30 2>/dev/null || true
  exit 1
fi

cat <<DONE

✅ 测试服更新成功！
  版本：${BRANCH}@${commit}
  监听：http://${HOST}:${PORT}（数据目录：${DATA_DIR}）
  日志：tmux attach -t ${TMUX_SESSION}（按 Ctrl+B 然后 D 退出不关服务）
  体验：刷新你的测试域名 /teacher/?debug=1 即可体验最新版

DONE
