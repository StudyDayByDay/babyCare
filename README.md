# 宝宝记录

给家里记喂养、尿布、睡眠、护理、用药和儿保数据的微信小程序。只记录、提醒和导出，不算剂量，也不判断正不正常。

后端是微信云开发。小程序不直接读写数据库，一律走云函数 `babyApi`（白噪音走 `soundApi`），并校验当前用户是不是这个家庭的成员。

## 第一次运行

1. 用微信开发者工具打开本项目，开通云开发。
2. 上传并部署云函数 `babyApi`、`medRemind`，选择云端安装依赖。白噪音用的 `soundApi` 见下面「白噪音」一节。
3. 第一次打开小程序时，`babyApi` 会创建这些集合：`families`、`familyMembers`、`babies`、`records`、`dailySheets`、`medications`、`medDoses`、`subscriptions`、`growthMeasures`、`vaccines`、`sounds`。
4. 在云开发控制台把以上集合的权限改成「所有用户不可读写」。云函数不受这个规则限制，这样别人改不了小程序去直接读孩子的数据。云存储权限改成「仅创建者可读写」。
5. 数据变多之后，建议加索引：`familyMembers.openid`，`families.inviteCode`，`records` / `dailySheets` / `medDoses` 的 `babyId + day`。

`miniprogram/config.js` 的 `envId` 可以留空，开发者工具会用当前选中的云环境。

## 吃药提醒

小程序关着的时候不能像闹钟那样自己响。到点提醒走微信订阅消息，用户每点一次「允许」才能发一条。同一分钟要吃的几种药会合成一条，省次数。

没配置模板时，用药记录和今天的清单仍然可用，只是不会推到服务通知。

1. 在微信公众平台给小程序选一个「用药提醒」类模板，字段用 `thing1`、`time2`、`thing3`。若模板字段不同，改 `cloudfunctions/medRemind/remind.config.js` 里的 `buildData`。
2. 把模板 ID 填到 `miniprogram/config.js` 和 `cloudfunctions/medRemind/remind.config.js`。
3. 上传 `medRemind`。它带每 5 分钟一次的定时触发器。
4. 开发阶段把 `miniprogramState` 改成 `developer`，体验版用 `trial`，上线用 `formal`。

一天 3 次、吃 7 天，大约需要 21 次授权。打开小程序时点「允许吃药提醒」可以继续攒次数。

## 云函数依赖注意

`package.json` 里把间接依赖 `sax` 锁在了 `1.8.1`（直接依赖 + `overrides`）。2026-12-18 发布的 `sax@2.0.0` 需要 Node 22，而云开发 Node 16 运行时装到它会在启动阶段崩溃（`-504002`、`145 code exit unexpected`）。三个云函数都已锁住，上传时选「云端安装依赖」即可；以后升级 `wx-server-sdk` 前先确认它不再拉 `sax@2.0.0`。

## 白噪音（哄睡声音）

把宝宝睡得香的声音录下来，在小程序里上传，手机上处理好后循环播放：去首尾静音、统一音量（-18 dB，峰值不超过 -1.5 dB）、首尾 2 秒等功率交叉淡化，存成一段约 1 分钟的无缝循环 WAV（约 5MB，用手机解码后的采样率，不降噪、不变调）。解码用微信 WebAudio，处理和写 WAV 是本地 JS（`miniprogram/utils/soundDsp.js`），几百毫秒完成；云函数 `soundApi` 只做登记，不受个人版云函数 3 秒超时 / 256MB 内存限制。

播放用两个 `InnerAudioContext` 在循环点前后 2 秒等功率交叉淡化衔接，避免 iOS 上 `loop` 的 100–300 毫秒停顿。只在小程序开着、屏幕亮着时播放；锁屏或切到别的应用会停（正式版个人主体不走后台音频）。支持 15/30/60 分钟或整夜定时、音量调节、改名、删除；同一个家庭共用一份声音列表。

1. 开发者工具上传并部署 `soundApi`（云端安装依赖），再重新上传 `babyApi`（建 `sounds` 集合用）。不需要 ffmpeg，也不用改云函数的超时或内存。
2. 把 `sounds` 设为「所有用户不可读写」，云存储设为「仅创建者可读写」。
3. 微信公众平台「设置 → 服务内容声明 → 用户隐私保护指引」里补充「选中的文件」用途（从聊天选录音用）。
4. 用法：把录音发到微信「文件传输助手」→ 小程序「我的 → 白噪音 → 添加录音 → 从微信聊天选文件」→ 起名 → 手机上解析、上传（约 5MB）完即可播放。支持 m4a/mp3/wav，3 秒–3 分钟（aac 在部分安卓机型上解不了，会提示换格式）。
5. 旧版失败记录（比如之前「雾化机声音」处理超时）点「重试」会下载云端原始录音，在手机上重新处理上传。
6. 本地检查：`node scripts/check-sound.js`（用本机 ffmpeg 把真实录音解成 PCM 喂给 `soundDsp.js`，查响度、峰值、接缝、WAV 头）、`node cloudfunctions/soundApi/lib/sounds.test.js`。

## 导出

「我的 → 导出打印」可以复制近 7 天或 30 天的文字，或生成 xlsx。表格在微信里打开后转发到电脑再打印。

## 小程序头像

源文件是 `design/app-icon.svg`，导出在 `design/app-icon-1024/512/256/144.png`。微信公众平台「设置 → 基本设置 → 小程序头像」上传 `design/app-icon-144.png` 即可。平台会自动加圆角，源文件保持满幅方形。
