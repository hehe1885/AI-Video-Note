import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from backend import (
    agent_auto,
    agent_queue,
    ai_screenshots,
    main,
    prompt_rules,
    screenshot_crop as crop,
    transcript_review as review,
    vision_screenshots as vision,
)
from backend.ai_screenshots import ScreenshotPoint
from backend.transcript import TranscriptSegment
from backend.video_processor import VideoProcessor


@pytest.mark.parametrize(
    "mode,output,expected",
    [
        ("none", "note", False),
        ("none", "transcript", False),
        ("note", "note", True),
        ("note", "transcript", False),
        ("transcript", "note", False),
        ("transcript", "transcript", True),
        ("both", "note", True),
        ("both", "transcript", True),
        (None, "note", True),
        (None, "transcript", True),
    ],
)
def test_review_enabled_for_all_modes(mode, output, expected):
    assert review.review_enabled_for(mode, output) is expected


def test_request_models_default_to_both_and_accept_all_review_modes():
    assert main.SummarizeRequest(llm_config={}).transcript_review_mode == "both"
    assert main.TranscribeRequest().transcript_review_mode == "both"
    for mode in ("none", "note", "transcript", "both"):
        assert main.SummarizeRequest(llm_config={}, transcript_review_mode=mode).transcript_review_mode == mode
        assert main.TranscribeRequest(transcript_review_mode=mode).transcript_review_mode == mode


def test_build_agent_prompt_respects_transcript_review_mode():
    note_enabled = prompt_rules.build_agent_prompt(
        {"output": "note", "transcript_review_mode": "note", "note_language": "zh-CN"}
    )
    note_disabled = prompt_rules.build_agent_prompt(
        {"output": "note", "transcript_review_mode": "transcript", "note_language": "zh-CN"}
    )
    assert "report_agent_transcript_issues" in note_enabled
    assert "report_agent_transcript_issues" not in note_disabled


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode,output,expect_review",
    [
        ("none", "transcript", False),
        ("note", "transcript", False),
        ("transcript", "transcript", True),
        ("both", "transcript", True),
        ("none", "note", False),
        ("transcript", "note", False),
        ("note", "note", True),
        ("both", "note", True),
    ],
)
async def test_api_pipeline_respects_transcript_review_mode(tmp_path, monkeypatch, mode, output, expect_review):
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "notify_task", lambda *args: None)
    monkeypatch.setattr(main, "archive_note", lambda *args, **kwargs: None)

    processor = VideoProcessor(tmp_path)

    async def fake_info(*args, **kwargs):
        return {
            "title": "Mode test",
            "source": "youtube",
            "duration": 10,
            "subtitles": {
                "zh": [
                    {
                        "ext": "vtt",
                        "data": "WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n这是测试字幕内容。\n",
                    }
                ]
            },
        }

    monkeypatch.setattr(processor, "get_video_info", fake_info)
    monkeypatch.setattr(main, "video_processor", processor)

    review_calls = []

    async def fake_transcript_output(runtime, task_id, request, segments, title, resume_dir=None):
        review_calls.append("transcript")
        return segments

    monkeypatch.setattr(review, "review_transcript_output", fake_transcript_output)

    class FakeModel:
        warnings = []

        def __init__(self, **kwargs):
            pass

        def describe_effort(self, *args):
            return "test"

        async def review_transcript(self, runtime, task_id, segments, title, resume_directory=None, should_abort=None):
            review_calls.append("note")
            return segments

        async def generate_summary(self, *args, **kwargs):
            return "# Note\n\n这是测试字幕内容。"

    monkeypatch.setattr(main, "LLMSummarizer", FakeModel)
    monkeypatch.setattr(main, "resolve_llm_credentials", lambda **kwargs: ("fake-key", "fixture"))

    task_id = f"mode-{mode}-{output}"
    (tmp_path / task_id).mkdir()
    main.tasks[task_id] = main.new_task(task_id=task_id)
    request = main.SummarizeRequest(
        video_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        output=output,
        transcript_review_mode=mode,
        llm_config={},
    )
    await main.process_video_task(task_id, request)
    task = main.tasks[task_id]
    assert task["status"] == "completed", task.get("error")
    assert len(review_calls) == (1 if expect_review else 0)


@pytest.mark.asyncio
async def test_agent_queue_skips_review_gate_when_disabled(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "notify_task", lambda *args: None)
    monkeypatch.setattr(main, "archive_note", lambda *args, **kwargs: None)
    task_id = "agent-no-review"
    directory = main.task_directory(task_id)
    directory.mkdir(parents=True)
    main.tasks[task_id] = main.new_task(status="processing", task_id=task_id)
    request = main.SummarizeRequest(
        output="note",
        generation_mode="agent",
        agent_execution="manual",
        transcript_review_mode="none",
        llm_config={},
    )
    segments = [TranscriptSegment(0, 5, "测试文本")]
    (directory / "transcript.json").write_text(
        json.dumps({"language": "zh", "source": "faster_whisper", "segments": [s.to_dict() for s in segments]}),
        encoding="utf-8",
    )
    await agent_queue.prepare(task_id, request, "测试", {"duration": 5}, segments)
    job = agent_queue.read_job(task_id)
    assert job["requires_transcript_review"] is False
    packet = await agent_queue.get_packet(task_id)
    assert "report_agent_transcript_issues" not in packet["prompt"]
    claim = await agent_queue.claim_job(task_id, agent_queue.Claim(agent_name="test"))
    result = await agent_queue.finish(task_id, agent_queue.Result(claim_token=claim["claim_token"], markdown="# Note\n\nBody"))
    assert result["status"] == "completed"


@pytest.mark.asyncio
async def test_verify_screenshots_runs_api_batches_concurrently_with_deterministic_order(tmp_path):
    points = [ScreenshotPoint(t, f"Point {i}", f"Source {i}") for i, t in enumerate((10, 30, 50, 70, 90, 110, 130, 150, 170))]
    frames = {}
    for stamp in vision.candidate_times(points, 200):
        path = tmp_path / f"{stamp:.2f}.jpg"
        Image.new("RGB", (64, 48), (int(stamp) % 255, (int(stamp * 3)) % 255, 80)).save(path, format="JPEG", quality=85)
        frames[stamp] = path

    active = 0
    peak = 0

    class ConcurrentModel:
        async def _complete(self, content, **kwargs):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            try:
                await asyncio.sleep(0.06)
                text = content[0]["text"]
                import re
                ids = sorted({int(match) for match in re.findall(r"\bid=(\d+), candidate=", text)})
                return json.dumps({"choices": [{"id": i, "candidate": 2, "caption": f"Verified {i}", "reason": "selected"} for i in ids]})
            finally:
                active -= 1

    started = time.monotonic()
    accepted, selected = await vision.verify_screenshots(ConcurrentModel(), points, frames, 200)
    elapsed = time.monotonic() - started
    assert peak >= 2
    assert elapsed < 0.16
    assert [p.speech_time for p in accepted] == [p.time for p in points]
    assert len(selected) == len(points)


@pytest.mark.asyncio
async def test_crop_screenshots_runs_api_points_concurrently_and_caches_original_url(tmp_path, monkeypatch):
    points = [ScreenshotPoint(t, f"Point {i}", f"Source {i}") for i, t in enumerate((10, 20, 30, 40))]
    frames = {}
    for i, point in enumerate(points):
        path = tmp_path / f"frame_{i}.jpg"
        Image.new("RGB", (400, 300), (40 + i * 20, 80, 120)).save(path, format="JPEG", quality=85)
        frames[point.time] = path

    encode_calls = []
    real_image_url = vision.image_url

    def counting_image_url(path):
        encode_calls.append(Path(path).name)
        return real_image_url(path)

    monkeypatch.setattr(vision, "image_url", counting_image_url)

    active = 0
    peak = 0

    class ConcurrentCropModel:
        async def _complete(self, content, **kwargs):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            try:
                await asyncio.sleep(0.05)
                prompt = content[0]["text"]
                if "图片1是全图" in prompt:
                    return json.dumps({"approved": True, "context_complete": True, "clearly_better": True, "reason": "ok"})
                return json.dumps({"box": [0.2, 0.1, 0.8, 0.9], "context_complete": True, "clearly_better": True, "reason": "focus"})
            finally:
                active -= 1

    audit = []
    out_points, out_frames = await crop.crop_screenshots(ConcurrentCropModel(), points, frames, audit=audit)
    assert peak >= 2
    assert len(out_points) == 4
    assert [row["frame_time"] for row in audit] == [10, 20, 30, 40]
    assert all("-crop-" in out_frames[t].name for t in (10, 20, 30, 40))
    # Each original frame should only be encoded once (reused between proposal and comparison).
    for i in range(4):
        assert encode_calls.count(f"frame_{i}.jpg") == 1


@pytest.mark.asyncio
async def test_extract_frames_at_cpu_decodes_forward_without_redundant_seeks(tmp_path):
    import av

    video_path = tmp_path / "sample.mp4"
    with av.open(str(video_path), mode="w") as container:
        stream = container.add_stream("mpeg4", rate=10)
        stream.width = 160
        stream.height = 120
        stream.pix_fmt = "yuv420p"
        for i in range(60):
            frame = av.VideoFrame.from_image(Image.new("RGB", (160, 120), (i * 4 % 255, 80, 120)))
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)

    processor = VideoProcessor(tmp_path)
    task_id = "forward-decode"
    (tmp_path / task_id).mkdir()
    timestamps = [1.0, 2.0, 3.0, 4.0, 5.0]
    extracted = processor._extract_frames_at_cpu(video_path, task_id, timestamps)
    assert sorted(extracted) == timestamps
    assert all(path.is_file() for path in extracted.values())
