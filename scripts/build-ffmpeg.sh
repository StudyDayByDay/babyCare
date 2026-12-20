#!/usr/bin/env bash
# 编译云函数 soundApi 用的精简版 Linux ffmpeg，输出到 cloudfunctions/soundApi/bin/ffmpeg。
# 需要本机 Docker 在运行（linux/amd64 容器）。二进制不入 git，上传 soundApi 前跑一次即可。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/cloudfunctions/soundApi/bin"

if ! docker info >/dev/null 2>&1; then
  echo "Docker 没有运行，请先打开 Docker Desktop。" >&2
  exit 1
fi

rm -rf "$OUT"
mkdir -p "$OUT"

docker buildx build \
  --platform linux/amd64 \
  --build-arg FFMPEG_VERSION=7.1.1 \
  -f "$ROOT/scripts/ffmpeg.Dockerfile" \
  --output "type=local,dest=$OUT" \
  "$ROOT/scripts"

if [ ! -f "$OUT/ffmpeg" ]; then
  echo "没有生成 $OUT/ffmpeg" >&2
  exit 1
fi
chmod +x "$OUT/ffmpeg"

echo "已生成 $OUT/ffmpeg"
ls -lh "$OUT/ffmpeg"
VERSION_LINE="$(docker run --rm --platform linux/amd64 -v "$OUT:/bin:ro" alpine:3.20 /bin/ffmpeg -hide_banner -version 2>&1 | sed -n '1p')"
echo "$VERSION_LINE"
