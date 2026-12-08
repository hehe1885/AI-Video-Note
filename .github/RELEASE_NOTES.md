# 1.1.0

- 新增 4 档字幕 AI 校对模式切换（关闭 / 仅笔记 / 仅字幕 / 全部开启），灵活控制是否进行 AI 字幕复核。
- 优化笔记生成、字幕校对、AI 截图规划/审核/裁剪、B 站多 P 字幕拉取、历史列表读取与公式渲染的并发调度与流水线并行，大幅提升整体处理速度且不损失生成质量。
- 强化工作区目录隔离、DPAPI 凭据加解密与熵校验、Windows 保留文件名清洗及网络 Cookie 边界保护。
- 修复长任务并发轮询竞态、Windows 日志锁死重复写入、GPU/CUDA 回退状态污染、字幕人工核对与中英文切换还原等大量稳定性问题。

- Added a 4-mode AI subtitle proofreading toggle (Off / Notes only / Transcripts only / Both) for flexible review control.
- Parallelized note synthesis and hierarchical merging, subtitle review detection, AI screenshot planning/verification/cropping, multi-part Bilibili subtitle fetching, history index caching, and batch formula rendering for significant lossless speedups.
- Hardened workspace isolation, DPAPI secret encryption and entropy validation, Windows reserved filename sanitization, and per-platform cookie boundaries.
- Fixed concurrency polling races, Windows log-rollover duplication under file locks, GPU/CUDA fallback poisoning, transcript review UI glitches, and EN/ZH localization round-tripping.

## 中文

AI Video Note：把视频和音频整理成笔记的本地桌面工具，支持中英文界面。

- 视频链接与本地媒体输入、字幕提取和本地语音识别。
- API / Agent 笔记生成、时间线、截图及多种导出格式。
- 长任务进度保存、历史记录、材料复用和缓存管理。

首次使用请自行配置 AI 通道，并按需下载语音识别模型。发布包不包含个人配置、登录凭据、历史任务或预装模型。安装说明见仓库中的 `README.md`。

[通过 Ko-fi 支持开发](https://ko-fi.com/hehe1885)

## English

AI Video Note is a local desktop tool for turning video and audio into notes, with Chinese and English interfaces.

- Video links and local media, subtitle extraction and local speech recognition.
- API / Agent note generation, timestamps, screenshots and multiple export formats.
- Saved progress for long tasks, history, material reuse and cache management.

Configure your own AI connection and download speech recognition models as needed. The distribution contains no personal settings, account credentials, historical tasks or preinstalled models. See `README.en.md` in the repository for setup instructions.

[Support development on Ko-fi](https://ko-fi.com/hehe1885)
