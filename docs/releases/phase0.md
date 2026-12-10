# 阶段 0 测试版本：收口与基线

2026-12-11。属于 [开发计划](../voice-teacher-dev-plan.md) 的阶段 0。目标是把已经合并、还没上线的功能一次部署出去，再用几天真实使用测出基线。

## 这个版本包含什么

| 功能 | 来自 | 在哪儿看 |
| --- | --- | --- |
| 小熊的长期记忆：孩子档案、各科知识点、最近 10 次对话摘要 | PR 54 | 孩子第二次聊时，小熊能接上次的话 |
| 作业题绝不给答案（服务端检查），练习题答错 3 次可以揭晓 | PR 56 | 讲题时 |
| 家长端“最近的对话”（只有摘要，可以逐条删除） | PR 58 | iPhone 家长端、Android 家长端 |
| 每轮分段耗时日志 `[teacher timing]`（只有数字，没有孩子的话） | PR 60 | 服务器日志 |
| 声纹：只听孩子的声音（家长开启，孩子在平板上录 3 句） | PR 52 | 家长端开关；需要下面的模型文件和密钥 |
| 耗时汇总脚本 `scripts/teacher-timing-report.mjs` | 本阶段 | 你把日志发给我，或者在服务器上自己跑 |

Android 版本号：1.1.0-alpha.4（versionCode 6）。

## 一、服务端部署（你来做）

需要 Node 22 以上。数据库会在启动时自动从当前版本升级到第 11 版，升级不能回退，所以**先备份**。

```bash
# 1. 停服务后备份数据目录（数据库用的是 WAL，停了再拷最稳）
cp -a "$DATA_DIR" "$DATA_DIR.bak-20261211"

# 2. 更新代码和依赖（sherpa-onnx-node 是声纹用的可选依赖，会随 npm ci 装上）
git pull origin main
cd server && npm ci && npm test

# 3. 下载声纹模型（约 28 MB，脚本会校验 sha256）
../scripts/fetch-speaker-model.sh "$DATA_DIR/models/speaker-campplus.onnx"
```

4. 编辑 `server/.env`：
   - 新增 `VOICEPRINT_KEY`：用 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成。这个值**不要放进 DATA_DIR，也不要进备份**；换了它，所有孩子都要重新录声纹。
   - `SPEAKER_THRESHOLD` 先保持默认 0.5，等阶段 1 的录音数据出来再调。
   - 确认**没有** `TEACHER_LOG=1`（它会把孩子的原话打进日志）。
   - 确认 `TEACHER_MODEL_THINKING` 没设或是 `disabled`（DeepSeek 默认会开思考，慢约 1 秒）。

5. 按你平时的方式重启服务。

**部署后请运行下面几条，把输出发给我**（都不含孩子的话）：

```bash
# 数据库版本，应为 11
sqlite3 "file:$DATA_DIR/littlebear.db?mode=ro" 'PRAGMA user_version'
```

```bash
# 声纹依赖能否加载，应打印 ok
cd server && node -e "require('sherpa-onnx-node'); console.log('ok')"
```

```bash
# 声纹模型文件在不在
ls -l "$DATA_DIR/models/speaker-campplus.onnx"
```

和小熊聊过一两句后：

```bash
# 应能看到 [teacher timing] 行，把服务日志换成你的日志来源
grep 'teacher timing' <服务日志> | tail -5
```

**回滚**：停服务，`git checkout` 回上一个版本，把 `$DATA_DIR.bak-20261211` 拷回 `$DATA_DIR`，再启动。

## 二、Android（你上传，我已经打好包）

- 更新包在你 Mac 上主仓库的 `artifacts/android-updates/`（不进 git）：`latest.json` 和 `5b575c342908ccd0c80ec4692035560bfb4fd7bc88c7abf4d6821aea959354a1.apk`（约 31 MB，debug 签名，和设备上已装的一致）。把这两个文件上传到服务器的 Android 更新目录（`ANDROID_UPDATE_DIR`，默认 `$DATA_DIR/android-updates`）。
- 小米手机：家长设置 → 检查更新。
- 小米 Pad：连上 Mac 时我直接用 adb 装；不方便连线的话也可以走检查更新。

## 三、iPad 和 iPhone（我来装）

- 用 USB 连上 Mac，我装最新版本。免费开发者账号的版本 7 天后会失效，要重装。
- 首次安装后在 设置 → 通用 → VPN 与设备管理 里信任开发者。
- iPad 是几个开发会话共用的，别的会话可能装上别的版本。测之前确认一下：家长端能看到“最近的对话”，就说明是这个版本。

## 四、你来测

让孩子和小熊正常聊 3–5 次，每次 5–10 分钟，内容尽量覆盖下面几类。不用刻意，平时怎么用就怎么用。

| 场景 | 看什么 |
| --- | --- |
| 讲一道作业题 | 小熊不给答案，一步步引导；孩子答错时不会说“对” |
| 背一首古诗 / 认几个生字 | 读音对不对，白板有没有跟着声音走 |
| 随便问（好奇心问题） | 回答是否自然，长度是否合适 |
| 第二天再聊 | 小熊记得上次聊过什么 |
| 家长端“最近的对话” | 有摘要（不是原话），可以删除 |
| 开声纹（家长端打开，孩子录 3 句） | 大人在旁边说话，小熊不理；孩子说话照常回应 |
| 小熊说话时孩子插话、咳嗽 | 插话会停下来回答；咳嗽后把那句话重说一遍 |

另外请记下你的主观感受：哪几次觉得小熊“反应慢”、“抢话”、“没听清”，大概在什么时候。这些和日志对照着看最有用。

## 五、测完发给我

1. 这几天的耗时日志：

   ```bash
   grep 'teacher timing' <服务日志> > teacher-timing.log
   ```

   或者直接在服务器上跑汇总：

   ```bash
   node scripts/teacher-timing-report.mjs teacher-timing.log
   ```

   日志里只有数字和结果，没有孩子的话。

2. 上面表格里每个场景的结果（正常 / 有问题，有问题的话说一下现象）。
3. 你的主观感受记录。

我据此写阶段 0 的基线报告：孩子感受到的延迟 P50/P95、慢在哪一段、各种结束原因的占比，作为阶段 2 优化前后的对照。
