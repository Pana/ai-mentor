#!/usr/bin/env bash
# Downloads the speaker model for 小熊老师's voiceprint (只听孩子的声音): 3D-Speaker CAM++, Chinese, 16 kHz,
# about 28 MB, Apache-2.0, from the sherpa-onnx releases on GitHub. It is not kept in git.
# Usage: scripts/fetch-speaker-model.sh [target]   (default: server/data/models/speaker-campplus.onnx)
# On the server, put it at $DATA_DIR/models/speaker-campplus.onnx, or set SPEAKER_MODEL to where it is.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
target="${1:-$root/server/data/models/speaker-campplus.onnx}"
url="https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"
sha256="e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"

mkdir -p "$(dirname "$target")"
# A temporary file of this run only, next to the target so the final rename is atomic; removed if anything fails.
tmp="$(mktemp "$target.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
curl -fL --retry 3 -o "$tmp" "$url"
actual="$( (command -v sha256sum >/dev/null && sha256sum "$tmp" || shasum -a 256 "$tmp") | cut -d' ' -f1)"
if [[ "$actual" != "$sha256" ]]; then
  echo "校验失败：下载的文件 sha256 是 $actual，应为 $sha256" >&2
  exit 1
fi
chmod 644 "$tmp"
mv -f "$tmp" "$target"
trap - EXIT
echo "声纹模型已保存：$target"
