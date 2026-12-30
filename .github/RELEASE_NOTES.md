# 1.2.0

## Obsidian 导出

- 可跟随仓库的附件位置、Wiki 或 Markdown 链接语法及路径格式，也可手动设置。
- 支持选择仓库、笔记和附件文件夹，并预览保存位置。
- 修复多级笔记目录的截图引用，统一处理大小写、URL 编码及重复引用。笔记默认以标题命名，重名时才追加去重后缀。

## 转写与安装

- Whisper 支持自动检测、锁定中文或锁定英语。随包 CLI 新增视频编码和字幕校对模式参数。
- Windows x64 安装包的语言选择窗口显示中英文提示。

下载 `AI-Video-Note-1.2.0-Setup-x64.exe` 安装。可使用同名 `.sha256` 文件校验下载。

## Changes in 1.2.0

- Read Obsidian vault settings for attachments and links, with manual overrides and folder pickers.
- Fix screenshot links in nested note folders and use the video title as the default filename.
- Add Whisper language selection and CLI switches for video encoding and subtitle review.
- Show bilingual language selection instructions in Windows Setup.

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
