import json
import wave

import httpx
import pytest
from fastapi.testclient import TestClient

from backend import main, online_asr
from backend.config_store import ConfigStore
from backend.transcript import TranscriptSegment
from backend.video_processor import SubtitleResult, VideoProcessor
from backend.youtube_login import YouTubeLoginManager, YouTubeLoginSession


def test_youtube_credentials_are_scoped_and_never_returned(tmp_path, monkeypatch):
    store = ConfigStore(tmp_path)
    monkeypatch.setattr(main, "config_store", store)
    cookies = (
        ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tfixture-login\n"
        ".youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\tfixture-auth\n"
        ".example.com\tTRUE\t/\tTRUE\t0\tSESSION\tother-private-cookie\n"
    )
    client = TestClient(main.app)
    result = client.post("/api/youtube-credentials", json={"cookies_txt": cookies})
    assert result.status_code == 200, result.text
    assert result.json()["cookie_count"] == 2
    assert result.json()["has_login_cookies"]
    assert "fixture-auth" not in client.get("/api/youtube-credentials").text
    saved = store.load_youtube_credentials()
    path = VideoProcessor._write_cookie_file(saved, VideoProcessor._cookie_domain_for_url("https://youtu.be/example"))
    try:
        jar = path.read_text("utf-8")
        assert "fixture-auth" in jar
        assert "other-private-cookie" not in jar
    finally:
        path.unlink()
    assert client.delete("/api/youtube-credentials").json() == {"saved": False}
    assert store.load_youtube_credentials() is None


def test_invalid_secret_payload_is_not_echoed():
    response = TestClient(main.app).post("/api/summarize", json={
        "llm_config": {}, "online_asr": {"provider": "unknown", "api_key": "fixture-secret-value"},
    })
    assert response.status_code == 422
    assert "fixture-secret-value" not in response.text


@pytest.mark.asyncio
async def test_browser_login_saves_credentials_after_youtube_session_is_ready(tmp_path, monkeypatch):
    import time

    store = ConfigStore(tmp_path)
    manager = YouTubeLoginManager(tmp_path, lambda cookies: store.save_youtube_credentials(cookies, source="browser"))
    manager.session = YouTubeLoginSession("Edge", tmp_path / "_youtube_profile", 9353, time.time())
    cookies = ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tfixture-login\n"

    async def fetch():
        return cookies, 1

    async def settle(result):
        return result

    async def cancel():
        return {"ok": True}

    monkeypatch.setattr(manager, "_alive", lambda: True)
    monkeypatch.setattr(manager, "_fetch_logged_in_cookies", fetch)
    monkeypatch.setattr(manager, "_settle_logged_in_cookies", settle)
    monkeypatch.setattr(manager, "cancel", cancel)
    status = await manager.status()
    assert status["state"] == "ready" and status["saved"]
    assert store.youtube_credentials_status()["source"] == "browser"
    assert store.load_youtube_credentials()["cookies_txt"] == "# Netscape HTTP Cookie File\n" + cookies
    assert "fixture-login" not in json.dumps(status)


@pytest.mark.asyncio
async def test_youtube_task_reads_saved_credentials_for_metadata_and_subtitles(tmp_path, monkeypatch):
    store = ConfigStore(tmp_path)
    store.save_youtube_credentials(".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tfixture-login\n")
    cookies = store.load_youtube_credentials()
    seen = []

    async def metadata(url, cookie, **kwargs):
        seen.append(("metadata", cookie))
        return {"title": "YouTube fixture", "source": "youtube", "duration": 2}

    async def subtitles(url, info, cookie, **kwargs):
        seen.append(("subtitles", cookie))
        return SubtitleResult([TranscriptSegment(0, 1, "YouTube text")], "en", "platform_subtitle")

    monkeypatch.setattr(main, "config_store", store)
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main.video_processor, "get_video_info", metadata)
    monkeypatch.setattr(main.video_processor, "fetch_subtitles", subtitles)
    task_id = "youtube-fixture"
    main.task_directory(task_id).mkdir(parents=True)
    main.tasks[task_id] = main.new_task(task_id=task_id)
    request = main.SummarizeRequest(video_url="https://www.youtube.com/watch?v=example",
        output="transcript", transcript_review_mode="none", llm_config={})
    await main.process_video_task(task_id, request)
    assert main.tasks[task_id]["status"] == "completed", main.tasks[task_id].get("error")
    assert seen == [("metadata", cookies), ("subtitles", cookies)]
    assert "fixture-login" not in (main.task_directory(task_id) / "transcript.json").read_text("utf-8")


@pytest.mark.asyncio
async def test_online_asr_is_used_by_the_transcript_task(tmp_path, monkeypatch):
    from io import BytesIO
    from starlette.datastructures import UploadFile

    async def cloud(media_path, **settings):
        assert media_path.read_bytes() == b"audio fixture"
        assert settings["api_key"] == "fixture-secret"
        assert settings["provider"] == "openai"
        return dict(segments=[TranscriptSegment(0.1, 0.8, "cloud transcript")],
                    model="whisper-1", requested_model="whisper-1", device="云端",
                    language="en", duration=1)

    async def local(*args, **kwargs):
        pytest.fail("An online task must not run local ASR")

    async def info(*args, **kwargs):
        return {"title": "fixture", "source": "local", "duration": 1}

    async def run_task(task_id, request):
        await main.process_video_task(task_id, request)

    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "running_jobs", {})
    monkeypatch.setattr(main.config_store, "load_bili_credentials", lambda: None)
    monkeypatch.setattr(main.video_processor, "get_video_info", info)
    monkeypatch.setattr(main, "run_transcription", local)
    monkeypatch.setattr(main, "run_queued_video_task", run_task)
    monkeypatch.setattr(online_asr, "transcribe", cloud)
    upload = await main.upload_video(UploadFile(filename="voice.wav", file=BytesIO(b"audio fixture")), None, False)
    request = main.SummarizeRequest(upload_task_id=upload["task_id"], output="transcript",
        transcript_review_mode="none", llm_config={}, online_asr={"provider": "openai", "api_key": "fixture-secret"})
    task_id = (await main.submit_video_task(request, origin="web"))["task_id"]
    await main.running_jobs[task_id]
    assert main.tasks[task_id]["status"] == "completed", main.tasks[task_id].get("error")
    assert main.tasks[task_id]["result"]["transcript_source"] == "online_openai"
    assert main.load_transcript_result(main.task_directory(task_id))["segments"][0].text == "cloud transcript"
    assert "fixture-secret" not in json.dumps(main.read_task_manifest(task_id))


@pytest.mark.asyncio
@pytest.mark.parametrize("provider, key", [
    ("openai", "fixture-key"), ("dashscope", "fixture-key"), ("tencent", "id:fixture-key"),
])
async def test_cloud_asr_sends_audio_and_preserves_service_timestamps(tmp_path, monkeypatch, provider, key):
    source = tmp_path / "voice.wav"
    with wave.open(str(source), "wb") as recording:
        recording.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        recording.writeframes(b"\x00\x01" * 16000)
    seen = []

    def respond(request):
        host, path = request.url.host, request.url.path
        seen.append((host, path))
        if host == "fixture.invalid" and path == "/audio/transcriptions":
            assert "audio/mpeg" in request.content.decode("latin-1")
            assert request.headers["Authorization"] == "Bearer fixture-key"
            return httpx.Response(200, json={"segments": [{"start": 0.1, "end": 0.8, "text": "hello"}]})
        if path == "/api/v1/uploads":
            return httpx.Response(200, json={"data": {"upload_host": "https://fixture-oss.invalid", "upload_dir": "tmp"}})
        if host == "fixture-oss.invalid":
            assert "audio/mpeg" in request.content.decode("latin-1")
            assert "Authorization" not in request.headers
            return httpx.Response(200)
        if path == "/api/v1/services/audio/asr/transcription":
            return httpx.Response(200, json={"output": {"task_id": "dash-job"}})
        if path == "/api/v1/tasks/dash-job":
            return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED", "results": [
                {"transcription_url": "https://fixture-oss.invalid/result.json"}]}})
        if request.headers.get("X-TC-Action") == "CreateRecTask":
            assert request.headers["Authorization"].startswith("TC3-HMAC-SHA256 ")
            assert json.loads(request.content)["DataLen"] > 0
            return httpx.Response(200, json={"Response": {"Data": {"TaskId": 123}}})
        assert request.headers["X-TC-Action"] == "DescribeTaskStatus"
        return httpx.Response(200, json={"Response": {"Data": {"Status": 2, "ResultDetail": [
            {"StartMs": 100, "EndMs": 800, "FinalSentence": "hello"}]}}})

    def use_transport(self, timeout):
        self._client = httpx.AsyncClient(transport=httpx.MockTransport(respond), timeout=timeout)

    monkeypatch.setattr(online_asr._Http, "__init__", use_transport)
    monkeypatch.setattr(online_asr, "_fetch_json", lambda url: {"transcripts": [{"sentences": [
        {"begin_time": 100, "end_time": 800, "text": "hello"}]}]})
    result = await online_asr.transcribe(source, provider=provider, base_url="https://fixture.invalid",
                                         model="", api_key=key, work_dir=tmp_path)
    assert [(item.start, item.end, item.text) for item in result["segments"]] == [(0.1, 0.8, "hello")]
    assert {"openai": 1, "dashscope": 4, "tencent": 2}[provider] == len(seen)
    assert not (tmp_path / "online_chunks").exists()
