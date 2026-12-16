# 小熊老师快速体验与测试环境（网页端 `/teacher/`）

为了让你在小熊老师每次改提示词、调判停、换模型或加功能后都能**几秒内刷新开麦体验**（不用等 iPad Xcode 编译重签），提供两套互不冲突的体验环境，配合网页端内置的 `?debug=1` 调试栏使用。

---

## 一、网页端 `?debug=1` 调试栏

用浏览器访问 `/teacher/?debug=1`（普通 `/teacher/` 或 Android App 内完全隐藏，不影响孩子）：

- **版本与能力徽章**：显示服务端当前运行的 `分支@commit`、模型名、ASR / TTS / 声纹开关状态，确认测的是刚更新的版本。
- **实时麦克风诊断与切换**：显示当前使用的麦克风设备名、实时音量（dB）、触发门槛和音频状态；支持在底栏直接切换麦克风设备（如从合盖 Mac 内置麦切到外置耳机麦）及开关浏览器 AEC。
- **每轮实时耗时**：每说完一句，页面底部直接显示该轮的服务端耗时拆解（开口延迟、识别、声纹、看图、模型首段、合成首段、段数、重试、结束原因），并保留最近 10 轮历史（纯数字，不含对话内容）。
- **前端判停即时切换**：可在 `300ms / 500ms / 800ms / 1200ms` 间切换 `endAfterMs`，同一会话里直接对比响应速度和抢话手感。
- **快捷按钮**：`重开会话`（立刻断连重开，方便测记忆续接和开场）、`复制诊断`（复制版本、参数和最近 5 轮纯数字耗时，直接发给开发排查）。

---

## 二、环境 A：本机热重启体验台（Mac，0 秒等待）

适合正在写代码、频繁调提示词和交互时在 Mac 浏览器里立刻体验。

1. 在仓库根目录运行：

   ```bash
   scripts/teacher-dev.sh
   ```

   如果在 worktree 里运行、不想再建一份 `.env`，可以直接复用主仓库的 `.env`：

   ```bash
   scripts/teacher-dev.sh --env /path/to/main-repo/server/.env
   ```

   （也可以直接进入 `server/` 运行 `npm run dev`，同样使用 Node 22 原生 `--watch` 自动重启。）

2. Mac 浏览器打开：

   ```text
   http://127.0.0.1:8787/teacher/?debug=1
   ```

   - `127.0.0.1` 免 HTTPS 直接可用麦克风；首次打开用 `.env` 里的 `PARENT_BOOTSTRAP_TOKEN`（家长密钥）连上并建一个测试孩子即可。
   - 改 `server/src/` 后服务端 1 秒自动重启；改 `web/teacher/` 后直接刷新浏览器生效。
   - 默认数据存放在独立的 `server/data-dev/`，不碰正式数据。

3. **临时用手机 / iPad Safari 连这台 Mac 开麦**（浏览器要求 HTTPS 才给麦克风）：另开一个终端运行：

   ```bash
   cloudflared tunnel --url http://127.0.0.1:8787
   ```

   把终端打印的 `https://xxxx.trycloudflare.com/teacher/?debug=1` 发到手机/iPad 打开即可。

---

## 三、环境 B：线上独立测试服（Nginx + tmux，跟踪 `main`）

在你现有的服务器上独立开一个测试实例（单独目录 `~/ai-mentor-dev`、端口 `8788`、tmux 会话 `littlebear-dev`、独立数据目录），**完全不影响家里正在用的正式服务和数据**。

### 1. 首次在服务器初始化（只需做一次）

```bash
# 1）单独拉一份测试目录（默认跟踪 main）
git clone https://github.com/Pana/ai-mentor.git ~/ai-mentor-dev
cd ~/ai-mentor-dev/server
npm ci --omit=dev

# 2）准备独立的 .env（可从正式服复制后修改）
cp .env.example .env
# 建议：
# - MODEL_* / VOLC_* 填和正式服一样的密钥
# - PARENT_BOOTSTRAP_TOKEN 单独生成一个测试专用密钥（至少 24 位）
# - 不要开启 TEACHER_LOG=1
```

### 2. 加一个独立的 Nginx `server` 块（推荐子域名，如 `dev.你的域名`）

使用独立子域名时，`/teacher/`、`/v1/teacher` WebSocket、`/parent/` 都无需任何路径前缀改造：

```nginx
server {
    listen 443 ssl http2;
    server_name dev.example.com;

    # 你的 HTTPS 证书（例如 certbot / acme.sh 签发）
    ssl_certificate     /etc/letsencrypt/live/dev.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/dev.example.com/privkey.pem;

    client_max_body_size 50m;

    # 语音老师 WebSocket
    location = /v1/teacher {
        proxy_pass http://127.0.0.1:8788;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
        proxy_buffering off;
    }

    # 网页和其余 API
    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
}
```

检查并重载 Nginx：

```bash
sudo nginx -t && sudo nginx -s reload
```

### 3. 日常一键更新（改完合入 `main` 后）

**方式 1：直接在你的 Mac 上一行远程更新（最省事）**

```bash
SSH_TARGET=user@your-server ./scripts/update-tmux-dev.sh
```

**方式 2：在服务器上运行**

```bash
cd ~/ai-mentor-dev && ./scripts/update-tmux-dev.sh
```

脚本会自动完成：
1. `git fetch` 并更新到最新 `origin/main`；
2. 仅当 `package-lock.json` 变化时跑 `npm ci --omit=dev`（平时 3–5 秒完成）；
3. 优雅停止并重建 tmux 会话 `littlebear-dev`（端口 `8788`，数据目录 `server/data-dev`）；
4. 探活 `http://127.0.0.1:8788/health` 并打印当前 `main@commit`。

常用查看日志命令（服务器上）：

```bash
tmux attach -t littlebear-dev   # 查看实时日志（按 Ctrl+B 再按 D 退出，不会停服务）
```

如需自定义目录、端口、tmux 名称或临时试跑某个功能分支，直接通过环境变量覆盖：

```bash
SSH_TARGET=user@your-server BRANCH=teacher-dev-preview ./scripts/update-tmux-dev.sh
```

### 4. 在 iPhone / iPad 上像 App 一样随时打开

1. 用 Safari 打开 `https://dev.你的域名/teacher/?debug=1`；
2. 点地址栏左侧“网站设置”把麦克风改为“允许”；
3. 点底部分享按钮 → **添加到主屏幕**（起名“小熊测试”）。

以后每次跑完一键更新脚本，点开桌面图标刷新一下就是最新版本。
