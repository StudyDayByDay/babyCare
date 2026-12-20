# 编译给云函数用的精简静态 ffmpeg（linux/amd64）。
# 只开白噪音处理用到的组件，成品约几 MB，远小于云函数 50MB 代码包上限。
# 用法见 scripts/build-ffmpeg.sh。
FROM alpine:3.20 AS build

ARG FFMPEG_VERSION=7.1.1

RUN apk add --no-cache build-base curl xz nasm

RUN curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" -o /tmp/ffmpeg.tar.xz \
  && mkdir -p /src \
  && tar -xJf /tmp/ffmpeg.tar.xz -C /src --strip-components=1 \
  && rm /tmp/ffmpeg.tar.xz

WORKDIR /src

RUN ./configure \
    --disable-everything \
    --disable-doc \
    --disable-debug \
    --disable-network \
    --disable-autodetect \
    --disable-avdevice \
    --disable-swscale \
    --enable-small \
    --enable-static \
    --disable-shared \
    --extra-ldflags="-static" \
    --enable-protocol=file,pipe \
    --enable-demuxer=mov,mp3,wav,aac,flac \
    --enable-decoder=aac,mp3,mp3float,pcm_s16le,pcm_s16be,pcm_s24le,pcm_f32le,alac,flac \
    --enable-encoder=aac,pcm_s16le \
    --enable-muxer=mp4,ipod,mov,wav,null \
    --enable-filter=aresample,aformat,silenceremove,loudnorm,anull,abuffer,abuffersink \
    --enable-parser=aac,mpegaudio \
    --enable-swresample \
    --enable-avfilter \
  && make -j"$(nproc)" ffmpeg \
  && strip ffmpeg \
  && cp ffmpeg /out-ffmpeg

FROM scratch
COPY --from=build /out-ffmpeg /ffmpeg
