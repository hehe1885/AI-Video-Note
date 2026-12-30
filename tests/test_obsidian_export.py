import json
from pathlib import Path
from urllib.parse import quote, unquote
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from backend import main, obsidian_export
from backend.transcript import TranscriptSegment
from backend.video_processor import SubtitleResult, VideoProcessor


def write_vault_config(vault, data):
    path = vault / ".obsidian" / "app.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


@pytest.mark.parametrize("settings,mode,folder", [
    ({}, "vault_root", ""),
    ({"attachmentFolderPath": ""}, "vault_root", ""),
    ({"attachmentFolderPath": "/"}, "vault_root", ""),
    ({"attachmentFolderPath": "./"}, "note_folder", ""),
    ({"attachmentFolderPath": "./attachments"}, "note_subfolder", "attachments"),
    ({"attachmentFolderPath": "picture"}, "specified_folder", "picture"),
    ({"attachmentFolderPath": "assets/img"}, "specified_folder", "assets/img"),
])
def test_detect_attachment_config(tmp_path, settings, mode, folder):
    write_vault_config(tmp_path, settings)
    response = TestClient(main.app).post("/api/obsidian/detect-config", json={
        "vault": str(tmp_path), "note_folder": "摄影教程/色彩基础",
    })
    assert response.status_code == 200, response.text
    detected = response.json()
    assert detected["config_loaded"]
    assert (detected["attachment_mode"], detected["attachment_folder"]) == (mode, folder)
    notes = tmp_path / "摄影教程/色彩基础"
    assert Path(detected["note_directory"]) == notes
    parent = notes if mode in {"note_folder", "note_subfolder"} else tmp_path
    assert Path(detected["attachment_directory"]) == parent / folder
    assert not notes.exists()


@pytest.mark.parametrize("contents,loaded", [
    (None, False), ("{}", True), ("{broken", False), ("[]", False),
    ('{"attachmentFolderPath":42,"newLinkFormat":[],"useMarkdownLinks":"true"}', True),
])
def test_vault_defaults_on_missing_or_invalid_config(tmp_path, contents, loaded):
    if contents is not None:
        (tmp_path / ".obsidian").mkdir()
        (tmp_path / ".obsidian/app.json").write_text(contents, encoding="utf-8")
    folders, config = obsidian_export.resolve_export(str(tmp_path), follow_obsidian_config=True)
    assert folders == (tmp_path, tmp_path, tmp_path)
    assert config == obsidian_export.VaultConfig(config_loaded=loaded)


@pytest.mark.parametrize("attachment,folder", [
    ("/", ""),
    ("./", "摄影教程/色彩基础"),
    ("./screen shots", "摄影教程/色彩基础/screen shots"),
    ("assets/screen shots", "assets/screen shots"),
])
@pytest.mark.parametrize("link_format", ["shortest", "absolute", "relative"])
@pytest.mark.parametrize("markdown", [False, True])
def test_all_vault_settings_combinations(tmp_path, attachment, folder, link_format, markdown):
    vault = tmp_path / "vault"
    vault.mkdir()
    note_folder = "摄影教程/色彩基础"
    write_vault_config(vault, {
        "attachmentFolderPath": attachment, "newLinkFormat": link_format, "useMarkdownLinks": markdown,
    })
    frame = tmp_path / "AI frame (青山).jpg"
    frame.write_bytes(b"image")
    content = (
        "![青山](<./frames/AI frame (青山).jpg>)\n\n"
        "![重复](FRAMES/ai%20frame%20%28%e9%9d%92%e5%b1%b1%29.JPG)\n\n"
        "![参考][frame]\n\n[frame]: images/AI%20frame%20%28%E9%9D%92%E5%B1%B1%29.jpg\n\n"
        "![[frames/AI frame (青山).jpg|320]]"
    )
    warnings = []
    note = obsidian_export.export_note(content, "青山", [frame], vault=str(vault),
        note_folder=note_folder, follow_obsidian_config=True, warnings=warnings)
    assert note == vault / note_folder / "青山.md"
    image, = (vault / folder).glob("video-*.jpg")
    assert image.read_bytes() == b"image"
    paths = {
        "shortest": image.name,
        "absolute": image.relative_to(vault).as_posix(),
        "relative": {
            "/": "../../" + image.name, "./": image.name, "./screen shots": "screen shots/" + image.name,
            "assets/screen shots": "../../assets/screen shots/" + image.name,
        }[attachment],
    }
    saved = note.read_text(encoding="utf-8")
    assert not warnings
    assert "frames/" not in saved.lower() and "images/" not in saved.lower()
    if markdown:
        url = quote(paths[link_format], safe="/")
        assert f"![青山]({url})" in saved
        assert f"![重复]({url})" in saved
        assert f"[frame]: {url}" in saved
    else:
        assert saved.count(f"![[{paths[link_format]}]]") == 4
        assert "|320" not in saved


@pytest.mark.parametrize("markdown", [True, False])
def test_shortest_falls_back_to_vault_path_if_name_is_in_use(tmp_path, monkeypatch, markdown):
    token = UUID(int=1)
    monkeypatch.setattr(obsidian_export.uuid, "uuid4", lambda: token)
    image_name = f"video-{token.hex}-1.jpg"
    (tmp_path / image_name.upper()).write_bytes(b"other")
    source = tmp_path / "frame.jpg"
    source.write_bytes(b"image")
    note = obsidian_export.export_note("![图](frames/frame.jpg)", "note", [source], vault=str(tmp_path),
        attachment_mode="specified_folder", attachment_folder="picture", link_format="shortest",
        use_markdown_links=markdown)
    link = f"![图](picture/{image_name})" if markdown else f"![[picture/{image_name}]]"
    assert note.read_text(encoding="utf-8") == link


def test_title_first_then_deduplicate_or_explicitly_overwrite(tmp_path):
    first = obsidian_export.export_note("first", "clean title", [], vault=str(tmp_path))
    assert first.name == "clean title.md"
    second = obsidian_export.export_note("second", "clean title", [], vault=str(tmp_path))
    assert second != first and second.stem.startswith("clean title-")
    assert first.read_text(encoding="utf-8") == "first"
    assert obsidian_export.export_note("third", "clean title", [], vault=str(tmp_path), overwrite=True) == first
    assert first.read_text(encoding="utf-8") == "third"


def test_missing_screenshot_link_is_reported(tmp_path):
    warnings = []
    obsidian_export.export_note("![图](./FRAMES/missing%20frame.jpg)", "note", [],
                               vault=str(tmp_path), warnings=warnings)
    assert len(warnings) == 1 and "missing%20frame.jpg" in warnings[0]


@pytest.mark.parametrize("mode,expected", [
    ("vault_root", ""),
    ("note_folder", "学习/视频"),
    ("note_subfolder", "学习/视频/pictures"),
    ("specified_folder", "pictures"),
])
def test_four_attachment_modes_create_independent_notes(tmp_path, mode, expected):
    vault = tmp_path / "仓库"
    vault.mkdir()
    source = tmp_path / "frame 1.png"
    source.write_bytes(b"image bytes")
    body = "---\ntags: [video-note]\n---\n# 笔记\n\n![截图](./frames/frame 1.png)"
    note = obsidian_export.export_note(body, "视频标题", [source], vault=str(vault),
        note_folder="学习/视频", attachment_mode=mode, attachment_folder="pictures")
    assert note.parent == vault / "学习" / "视频"
    content = note.read_text(encoding="utf-8")
    reference = content.split("![截图](", 1)[1].split(")", 1)[0]
    image = (note.parent / unquote(reference)).resolve()
    assert image.parent == (vault / expected).resolve()
    assert image.read_bytes() == b"image bytes"
    # Saved notes keep working after the task's original screenshot is removed.
    source.unlink()
    assert image.is_file()
    second = obsidian_export.export_note("# 第二份", "视频标题", [], vault=str(vault),
        note_folder="学习/视频", attachment_mode=mode, attachment_folder="pictures")
    assert second != note
    assert note.read_text(encoding="utf-8") == content


@pytest.mark.parametrize("note_folder,mode,images", [
    ("../outside", "vault_root", ""),
    ("", "specified_folder", "../outside"),
    ("", "note_subfolder", ""),
    ("", "specified_folder", "D:/outside"),
    ("/absolute", "vault_root", ""),
])
def test_export_rejects_paths_outside_vault(tmp_path, note_folder, mode, images):
    with pytest.raises(ValueError):
        obsidian_export.resolve_folders(str(tmp_path), note_folder, mode, images)


def test_failed_export_cleans_up_new_attachments(tmp_path):
    source = tmp_path / "source.png"
    source.write_bytes(b"image")
    vault = tmp_path / "vault"
    vault.mkdir()
    with pytest.raises(FileNotFoundError):
        obsidian_export.export_note("# note", "title", [source, tmp_path / "missing.png"], vault=str(vault))
    assert not list(vault.rglob("*.png"))
    assert not list(vault.rglob("*.md"))


def test_invalid_obsidian_settings_rejected_before_task_creation(monkeypatch):
    monkeypatch.setattr(main, "tasks", {})
    client = TestClient(main.app)
    for settings in (None, {"vault": "relative/path"}):
        payload = {"video_url": "https://www.youtube.com/watch?v=abc", "summary_style": "obsidian", "llm_config": {}}
        if settings is not None:
            payload["obsidian"] = settings
        response = client.post("/api/summarize", json=payload)
        assert response.status_code == 422
        assert not main.tasks


@pytest.mark.asyncio
@pytest.mark.parametrize("attachment_mode", ["vault_root", "note_folder", "note_subfolder", "specified_folder", "follow"])
@pytest.mark.parametrize("style", ["obsidian", "learning"])
@pytest.mark.parametrize("properties", [True, False])
async def test_generated_obsidian_note_uses_custom_prompt_and_saves_to_vault(tmp_path, monkeypatch, attachment_mode, style, properties):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    vault = tmp_path / "vault"
    vault.mkdir()
    obsidian = {"vault": str(vault), "note_folder": "视频"}
    if attachment_mode == "follow":
        write_vault_config(vault, {
            "attachmentFolderPath": "picture", "newLinkFormat": "relative", "useMarkdownLinks": True,
        })
        obsidian["follow_obsidian_config"] = True
    else:
        obsidian["attachment_mode"] = attachment_mode
    processor = VideoProcessor(workspace)
    received = {}
    frame = workspace / "test-obsidian" / "frames" / "frame.png"

    async def preview(*args, **kwargs):
        return workspace / "preview.mp4"

    async def frames(*args, **kwargs):
        frame.parent.mkdir(parents=True, exist_ok=True)
        frame.write_bytes(b"screenshot")
        return {2.0: frame}

    async def info(*args, **kwargs):
        return {"title": "示例：视频", "source": "youtube", "duration": 30, "owner": "作者"}

    async def subtitles(*args, **kwargs):
        return SubtitleResult([TranscriptSegment(0, 5, "内容")], "zh", "platform_subtitle")

    class Summarizer:
        def __init__(self, **kwargs):
            pass

        def describe_effort(self, *args):
            return "auto"

        async def _complete(self, *args, **kwargs):
            return '{"shots":[{"time":2,"caption":"截图","anchor":"内容"}]}'

        async def generate_summary(self, *args, **kwargs):
            received.update(kwargs)
            return "# 示例\n\n> [!note] 重点\n\n[[核心概念]]"

    monkeypatch.setattr(processor, "get_video_info", info)
    monkeypatch.setattr(processor, "fetch_subtitles", subtitles)
    monkeypatch.setattr(processor, "download_preview_video", preview)
    monkeypatch.setattr(processor, "extract_frames_at", frames)
    monkeypatch.setattr(main, "video_processor", processor)
    monkeypatch.setattr(main, "WORKSPACE_DIR", workspace)
    monkeypatch.setattr(main, "LLMSummarizer", Summarizer)
    monkeypatch.setattr(main, "tasks", {"test-obsidian": main.new_task()})
    (workspace / "test-obsidian").mkdir()
    request = main.SummarizeRequest(video_url="https://www.youtube.com/watch?v=abc",
        summary_style=style, custom_prompt="添加复习问题", include_screenshots=True, obsidian_properties=properties,
        obsidian=obsidian,
        llm_config={"api_key": "fake-test-key"})
    await main.process_video_task("test-obsidian", request)
    task = main.tasks["test-obsidian"]
    assert task["status"] == "completed", task.get("error")
    assert received["custom_prompt"] == "添加复习问题"
    assert "[[VIDEO_SHOT_0]]" in received["note_instructions"]
    assert "[[VIDEO_SHOT_0]]" not in received["custom_prompt"]
    assert received["style"] == style
    if style != "obsidian":
        assert received["obsidian_mode"] is True
    path = Path(task["result"]["obsidian_path"])
    assert path.parent == vault / "视频"
    saved = path.read_text(encoding="utf-8")
    assert saved.startswith('---\ntitle: "示例：视频"') is properties
    assert "[[核心概念]]" in saved
    assert ('source:' in saved) is properties
    image_ref = saved.split("![截图 · 00:02](", 1)[1].split(")", 1)[0]
    copied = (path.parent / unquote(image_ref)).resolve()
    assert copied.is_relative_to(vault)
    if attachment_mode == "follow":
        assert copied.parent == vault / "picture"
    assert copied.read_bytes() == b"screenshot"
    frame.unlink()
    assert copied.is_file()
