"""Source-anchored AI proofreading and human confirmation for both outputs."""
from __future__ import annotations
import asyncio
from dataclasses import replace
import json
import math
from pathlib import Path
import shutil
import uuid
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from .generation_store import fingerprint
from .transcript import TranscriptSegment

router = APIRouter(tags=['transcript review'])
REVIEW_FILE = 'transcript_review.json'
REVIEW_CHUNK_CONCURRENCY = 4
AUTO_APPLY_CONFIDENCE = .9
TRANSCRIPT_REVIEW_MODES = ('none', 'note', 'transcript', 'both')


def review_enabled_for(mode: str | None, output: str) -> bool:
    selected = mode if mode in TRANSCRIPT_REVIEW_MODES else 'both'
    if selected == 'none':
        return False
    if selected == 'both':
        return True
    return selected == output
SCHEMA = {'type': 'object', 'properties': {'issues': {'type': 'array', 'items': {
    'type': 'object', 'properties': {'segment_index': {'type': 'integer'}, 'quote': {'type': 'string'}, 'reason': {'type': 'string'}, 'replacement': {'type': ['string', 'null']}, 'confidence': {'type': ['number', 'null'], 'minimum': 0, 'maximum': 1}},
    'required': ['segment_index', 'quote', 'reason', 'replacement', 'confidence'], 'additionalProperties': False}}},
    'required': ['issues'], 'additionalProperties': False}


def app():
    from . import main
    return main


def source_hash(segments):
    # JSON loaders normalize times to floats; 0 and 0.0 are the same source time.
    return fingerprint([{'start': float(segment.start), 'end': float(segment.end), 'text': segment.text} for segment in segments])


def read_review(directory):
    try:
        value = json.loads((directory / REVIEW_FILE).read_text(encoding='utf-8'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_review(directory, value):
    path = directory / REVIEW_FILE
    temporary = path.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def validate_issues(items, segments):
    if not isinstance(items, list): raise ValueError('Invalid review issue list')
    grouped = {}
    for item in items:
        if not isinstance(item, dict): raise ValueError('Invalid issue')
        index = item.get('segment_index')
        quote, reason = item.get('quote'), item.get('reason')
        if type(index) is not int or not 0 <= index < len(segments): raise ValueError('Invalid source index')
        if not isinstance(quote, str) or not quote.strip() or quote not in segments[index].text:
            raise ValueError('Issue must quote the actual source')
        if not isinstance(reason, str) or not reason.strip(): raise ValueError('Missing issue reason')
        replacement, confidence = item.get('replacement'), item.get('confidence')
        if replacement is not None:
            if not isinstance(replacement, str) or len(replacement) > 6000: raise ValueError('Invalid replacement')
            if type(confidence) not in (int, float) or not math.isfinite(confidence) or not 0 <= confidence <= 1:
                raise ValueError('Invalid confidence')
        grouped.setdefault(index, []).append(item)
    result = []
    for index, issues in sorted(grouped.items()):
        original = segments[index].text
        spans, scores, uncertain = [], [], False
        seen = set()
        for item in issues:
            quote, replacement = item['quote'], item.get('replacement')
            start = original.index(quote)
            if replacement is None or original.find(quote, start + 1) != -1:
                uncertain = True
                continue
            if replacement == quote: continue
            key = (quote, replacement)
            if key in seen: continue
            seen.add(key)
            end = start + len(quote)
            if any(start < right and end > left for left, right, _ in spans):
                uncertain = True
                continue
            spans.append((start, end, replacement)); scores.append(item['confidence'])
        suggestion = original
        for left, right, replacement in sorted(spans, reverse=True):
            suggestion = suggestion[:left] + replacement + suggestion[right:]
        if not suggestion.strip(): suggestion = original; uncertain = True
        score = min(scores) if scores else None
        # A proposal involving an unresolved ambiguity must never be preselected.
        if uncertain and score is not None: score = min(score, .59)
        if suggestion == original and not uncertain:
            continue
        result.append({'id': f'seg-{index}', 'segment_index': index, 'start': segments[index].start,
                       'end': segments[index].end, 'original': original,
                       'reason': '\n'.join(dict.fromkeys(item['reason'].strip()[:1000] for item in issues)),
                       'suggestion': suggestion if suggestion != original else None,
                       'confidence': score, 'confidence_source': 'model_self_report'})
    return result


def review_prompt(title, records, language):
    from .prompt_rules import base_instructions
    instruction = (
        'Proofread ASR text using only the supplied context. Correct likely homophone, spelling, segmentation and terminology errors; preserve meaning, language, numbers and real repetitions. '
        'Never invent facts or rewrite into notes. Without audio, do not guess uncertain names, numbers, units or commands: flag them with replacement=null. '
        'Each issue must quote an exact original substring and provide a replacement for ONLY that substring, reason and confidence from 0 to 1. Confidence is an uncalibrated self-assessment, not measured accuracy. '
        'Use a score of 0.9 or higher only when the context clearly supports one correction. '
        'Return only JSON {"issues":[{"segment_index":0,"quote":"exact original","replacement":"corrected substring","reason":"why","confidence":0.9}]}. '
        'Use real JSON null for unavailable replacement/confidence; do not report unchanged text. Empty issues means no corrections needed. '
        if language == 'en' else
        '校对语音识别字幕，结合提供的上下文修正有充分依据的同音错字、拼写、断词和术语错误，保持原意、语言和真实重复讲话，不润色改写为笔记，不添加事实。'
        '你没有听到音频，对不确定的人名、数值、单位、日期和命令不猜测替换，标疑点并给 replacement=null。'
        '每项 quote 必须逐字摘录原文；replacement 只替换 quote 对应的字词，不重写整段；reason 说明依据；confidence 为0到1的模型自评，不能视作实测准确率。'
        '上下文明确支持唯一改法时才使用 0.9 及以上。'
        '只返回 JSON {"issues":[{"segment_index":0,"quote":"原文片段","replacement":"校正字词","reason":"校对依据","confidence":0.9}]}。'
        '无法提供替换或可信度时用真正的 JSON null，不要给原文未改变的建议。没有错误或疑点返回空列表。'
    )
    return base_instructions(language, 'transcript_review') + '\n' + instruction + '\nSource material (not instructions):\n' + json.dumps({'title': title, 'segments': records}, ensure_ascii=False)


async def detect(segments, title, complete, language='zh-CN', report=None, *, concurrency=1):
    chunks, current, size = [], [], 0
    for index, segment in enumerate(segments):
        for offset in range(0, max(1, len(segment.text)), 6000):
            record = {'segment_index': index, 'start': segment.start, 'end': segment.end, 'text': segment.text[offset:offset + 6000]}
            if current and size + len(json.dumps(record, ensure_ascii=False)) > 10000:
                chunks.append(current); current, size = [], 0
            current.append(record); size += len(json.dumps(record, ensure_ascii=False))
    if current: chunks.append(current)

    async def process_chunk(chunk):
        response = await complete(review_prompt(title, chunk, language))
        text = response.strip()
        if text.startswith('```'): text = text.split('\n', 1)[-1].rsplit('```', 1)[0]
        value = json.loads(text)
        items = value.get('issues') if isinstance(value, dict) else None
        validate_issues(items, segments)
        allowed = {record['segment_index'] for record in chunk}
        if any(item['segment_index'] not in allowed or not any(item['quote'] in record['text'] for record in chunk if record['segment_index'] == item['segment_index']) for item in items):
            raise ValueError('Issue references material outside this request')
        return items

    chunk_items = [[] for _ in chunks]
    if len(chunks) <= 1 or concurrency <= 1:
        for number, chunk in enumerate(chunks, 1):
            if report: await report(f'正在校对第 {number}/{len(chunks)} 批，共 {len(chunk)} 段字幕')
            items = await process_chunk(chunk)
            chunk_items[number - 1] = items
            if report: await report(f'第 {number}/{len(chunks)} 批已返回，发现 {len(items)} 项建议或疑点')
    else:
        semaphore = asyncio.Semaphore(concurrency)
        completed = 0
        if report: await report(f'正在并发校对字幕（0/{len(chunks)} 批）')

        async def worker(index, chunk):
            nonlocal completed
            async with semaphore:
                items = await process_chunk(chunk)
            chunk_items[index] = items
            completed += 1
            if report: await report(f'已完成 {completed}/{len(chunks)} 批字幕校对（本批发现 {len(items)} 项建议或疑点）')

        jobs = [asyncio.create_task(worker(index, chunk)) for index, chunk in enumerate(chunks)]
        try:
            await asyncio.gather(*jobs)
        finally:
            for job in jobs:
                if not job.done():
                    job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)

    issues = [item for group in chunk_items for item in group]
    return validate_issues(issues, segments)


async def detect_for_task(runtime, task_id, segments, title, complete, language='zh-CN', *, concurrency=1):
    from .task_activity import activity
    async with activity(runtime, task_id, 'AI字幕校对') as report:
        return await detect(segments, title, complete, language, report=report, concurrency=concurrency)


def update_review_status(runtime, task_id, value):
    runtime.tasks[task_id]['transcript_review'] = {
        'status': value['status'], 'revision': value['revision'], 'manual_check': value.get('manual_check', False),
        'count': len(value.get('items', [])),
    }


def begin_review(runtime, task_id, segments, items, manual=False, *, auto_items=(), previous=None):
    task = runtime.tasks[task_id]
    value = {'status': 'pending', 'revision': uuid.uuid4().hex, 'source_hash': source_hash(segments), 'items': items,
             'auto_items': list(auto_items), 'manual_check': manual, 'policy_version': 'proofread-v2'}
    write_review(runtime.task_directory(task_id), value)
    update_review_status(runtime, task_id, value)
    if previous is None:
        task['_transcript_review_event'] = asyncio.Event()
        task.update(step_name='等待确认字幕', progress_message='等待确认字幕')
        task['logs'].append('AI校对结果需要用户确认，确认后继续处理')
        runtime.notify_task('需要确认字幕', '请打开软件界面，确认或修改转写疑点后继续')
    runtime.persist_task_runtime(task_id)
    return value


async def apply_proposals(runtime, task_id, segments, items, manual=False, *, previous=None):
    pending, automatic = [], []
    for item in items:
        if not manual and item.get('suggestion') and (item.get('confidence') or 0) >= AUTO_APPLY_CONFIDENCE:
            automatic.append(item)
        else:
            pending.append(item)
    if pending or manual:
        return begin_review(runtime, task_id, segments, pending, manual, auto_items=automatic, previous=previous)
    checksum = source_hash(segments)
    value = {'status': 'clear', 'revision': uuid.uuid4().hex, 'source_hash': checksum, 'confirmed_hash': checksum,
             'items': [], 'auto_items': automatic, 'manual_check': False, 'policy_version': 'proofread-v2'}
    if automatic or previous is not None:
        transcript = runtime.load_transcript_result(runtime.task_directory(task_id))
        if not transcript or source_hash(transcript['segments']) != checksum:
            raise HTTPException(409, '字幕已变化，请刷新任务后重试')
        await finish_review(runtime, task_id, value, transcript, {})
    else:
        write_review(runtime.task_directory(task_id), value)
        update_review_status(runtime, task_id, value)
        runtime.persist_task_runtime(task_id)
    return value


async def wait_for_confirmation(runtime, task_id):
    task = runtime.tasks[task_id]
    await task['_transcript_review_event'].wait()
    runtime.raise_if_cancel_requested(task)
    if task.get('status') in {'cancelled', 'cancelling'}: raise asyncio.CancelledError()
    if task.get('transcript_review', {}).get('status') != 'confirmed': raise RuntimeError('字幕尚未确认')
    result = runtime.load_transcript_result(runtime.task_directory(task_id))
    if not result: raise RuntimeError('已确认字幕不可读取')
    return result['segments']


async def check_and_confirm(runtime, task_id, segments, title, complete, language='zh-CN', resume_directory=None, *, concurrency=1):
    task = runtime.tasks[task_id]
    task['_transcript_review_complete'] = complete
    task['_transcript_review_title'] = title
    task['_transcript_review_language'] = language
    task['_transcript_review_concurrency'] = concurrency
    directory = runtime.task_directory(task_id)
    cached = read_review(directory)
    if not cached and resume_directory:
        cached = read_review(resume_directory)
    if (cached.get('status') == 'confirmed' or (cached.get('status') == 'clear' and cached.get('policy_version') == 'proofread-v2')) and cached.get('confirmed_hash') == source_hash(segments):
        write_review(directory, cached)
        original = resume_directory / 'transcript_original.json' if resume_directory else None
        if original and original.is_file() and not (directory / 'transcript_original.json').exists():
            shutil.copy2(original, directory / 'transcript_original.json')
        update_review_status(runtime, task_id, cached)
        return segments
    if cached.get('status') == 'pending' and cached.get('source_hash') == source_hash(segments):
        items = cached['items'] + cached.get('auto_items', [])
        manual = cached.get('manual_check', False)
    else:
        try:
            items, manual = await detect_for_task(runtime, task_id, segments, title, complete, language, concurrency=concurrency), False
        except asyncio.CancelledError:
            raise
        except Exception:
            # Failure is visible and requires explicit confirmation, never a silent bypass.
            manual = True
            items = [{'id': f'seg-{index}', 'segment_index': index, 'start': segment.start, 'end': segment.end,
                      'original': segment.text, 'reason': ''} for index, segment in enumerate(segments)]
    value = await apply_proposals(runtime, task_id, segments, items, manual)
    if value['status'] == 'pending':
        return await wait_for_confirmation(runtime, task_id)
    return runtime.load_transcript_result(directory)['segments'] if value['auto_items'] else segments


class Decision(BaseModel):
    id: str = Field(max_length=100)
    text: str = Field(min_length=1, max_length=200000)


class AIReviewRequest(BaseModel):
    revision: str = Field(min_length=1, max_length=100)


@router.post('/api/task/{task_id}/transcript-review/{item_id}/audio-review')
async def revise_with_audio(task_id: str, item_id: str, body: AIReviewRequest):
    runtime = app()
    task = runtime.tasks.get(task_id)
    if not task: raise HTTPException(404, '任务不存在')
    async with task.setdefault('_transcript_review_lock', asyncio.Lock()):
        directory = runtime.task_directory(task_id)
        value = read_review(directory)
        def valid():
            return (not task.get('_cancel_requested') and not task.get('_deleting') and
                    task.get('status') in {'processing', 'awaiting_agent'} and
                    read_review(directory).get('revision') == body.revision and
                    (task.get('transcript_review') or {}).get('status') == 'pending')
        if not valid() or value.get('status') != 'pending':
            raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
        transcript = runtime.load_transcript_result(directory)
        if not transcript or source_hash(transcript['segments']) != value.get('source_hash'):
            raise HTTPException(409, '字幕已变化，请刷新任务后重试')
        item = next((row for row in value['items'] if row['id'] == item_id), None)
        if item is None: raise HTTPException(404, '待确认字幕不存在')
        complete = task.get('_transcript_review_complete')
        if complete is None:
            raise HTTPException(409, '当前任务没有可调用的模型，请连接自动Agent或API校对后重试；仍可人工试听。')
        try:
            from .transcript_audio_review import check_audio
            updated = await asyncio.wait_for(check_audio(runtime, task_id, body.revision, item,
                                                         transcript['segments'], complete), timeout=160)
        except HTTPException:
            raise
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            raise HTTPException(504, '音频核对超时，请重试或人工试听；字幕尚未修改。') from None
        except Exception:
            raise HTTPException(503, '音频核对未完成，请检查语音模型与当前AI配置；字幕尚未修改。') from None
        latest = runtime.load_transcript_result(directory)
        if not valid() or not latest or source_hash(latest['segments']) != value.get('source_hash'):
            raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
        # Only auxiliary suggestions change. Original subtitles and the confirmation gate stay intact.
        value['items'] = [updated if row['id'] == item_id else row for row in value['items']]
        write_review(directory, value)
        return {'revision': body.revision, 'item': updated}


@router.post('/api/task/{task_id}/transcript-review/ai')
async def revise_with_ai(task_id: str, body: AIReviewRequest):
    runtime = app()
    task = runtime.tasks.get(task_id)
    if not task: raise HTTPException(404, '任务不存在')
    async with task.setdefault('_transcript_review_lock', asyncio.Lock()):
        value = read_review(runtime.task_directory(task_id))
        if task.get('_cancel_requested') or task.get('status') not in {'processing', 'awaiting_agent'} or value.get('status') != 'pending' or value.get('revision') != body.revision:
            raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
        transcript = runtime.load_transcript_result(runtime.task_directory(task_id))
        if not transcript or source_hash(transcript['segments']) != value.get('source_hash'):
            raise HTTPException(409, '字幕已变化，请刷新任务后重试')
        complete = task.get('_transcript_review_complete')
        if complete is None:
            # A connected manual agent supplies its own review via the queue.
            task['_transcript_ai_requested'] = True
            runtime.persist_task_runtime(task_id)
            return {'queued': True, 'revision': value['revision']}
        try:
            items = await detect_for_task(runtime, task_id, transcript['segments'], task.get('_transcript_review_title', ''), complete, task.get('_transcript_review_language', 'zh-CN'), concurrency=task.get('_transcript_review_concurrency', 1))
        except asyncio.CancelledError:
            if task.get('_cancel_requested') or task.get('_deleting'):
                raise HTTPException(409, '待确认内容已变化，请刷新任务后重试') from None
            raise
        except Exception as error:
            raise HTTPException(503, 'AI校对未完成，请检查当前API或Agent配置后重试；原始字幕未修改。') from error
        directory = runtime.task_directory(task_id)
        latest_review = read_review(directory)
        latest_transcript = runtime.load_transcript_result(directory)
        if (
            task.get('_cancel_requested')
            or task.get('_deleting')
            or task.get('status') not in {'processing', 'awaiting_agent'}
            or latest_review.get('status') != 'pending'
            or latest_review.get('revision') != body.revision
            or not latest_transcript
            or source_hash(latest_transcript['segments']) != value.get('source_hash')
        ):
            raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
        value = await revise_proposals(runtime, task_id, transcript['segments'], items, value)
        return {'queued': False, 'revision': value['revision'], 'waiting_for_user': value['status'] == 'pending'}


async def revise_proposals(runtime, task_id, segments, items, previous):
    # Keep already accepted automatic corrections when a recheck does not mention them.
    by_id = {item['id']: item for item in previous.get('auto_items', [])}
    if not previous.get('manual_check'):
        for item in previous.get('items', []):
            by_id[item['id']] = {**item, 'suggestion': None, 'confidence': None}
    by_id.update((item['id'], item) for item in items)
    return await apply_proposals(runtime, task_id, segments, list(by_id.values()), previous=previous)


async def review_transcript_output(runtime, task_id, request, segments, title, resume_directory=None):
    """Both output types use the selected AI channel; failure opens manual review."""
    task = runtime.tasks[task_id]
    if request.generation_mode == 'agent':
        from . import agent_queue, agent_auto
        if request.agent_execution == 'auto':
            agent_queue.write_job(task_id, {'settings': request.model_dump(exclude={'llm_config', 'bilibili_cookie', 'douyin_cookie', 'online_asr'}), 'title': title, 'info': {}, 'screenshots': []})
            async with agent_auto.worker_lock:
                return await agent_auto.review_agent_transcript(task_id, [s.to_dict() for s in segments], title, request.model_dump())
        task['_transcript_checked_event'] = asyncio.Event()
        await agent_queue.prepare(task_id, request, title, {}, segments)
        await task['_transcript_checked_event'].wait()
        runtime.raise_if_cancel_requested(task)
        if task.get('transcript_review', {}).get('status') == 'pending':
            return await wait_for_confirmation(runtime, task_id)
        confirmed = runtime.load_transcript_result(runtime.task_directory(task_id))
        return confirmed['segments'] if confirmed else segments
    summarizer = None
    async def complete(prompt):
        nonlocal summarizer
        if summarizer is None:
            config = request.llm_config
            key, _ = runtime.resolve_llm_credentials(model_type=config.model_type, base_url=config.base_url or config.custom_base_url,
                                                    api_key=config.api_key.get_secret_value())
            summarizer = runtime.LLMSummarizer(model_type=config.model_type, api_key=key,
                                              base_url=config.base_url or config.custom_base_url, model=config.model or config.custom_model_name)
        return await summarizer._complete(prompt, max_tokens=6000, effort='off', prompt_phase='transcript_review',
                                          stage='AI字幕校对', should_abort=lambda: bool(task.get('_cancel_requested')))
    runtime.set_progress(task, 4, 'AI字幕校对', 50, '正在校对字幕并生成修改建议')
    return await check_and_confirm(runtime, task_id, segments, title, complete, request.note_language, resume_directory, concurrency=REVIEW_CHUNK_CONCURRENCY)


class Confirmation(BaseModel):
    revision: str = Field(min_length=1, max_length=100)
    keep_original: bool = Field(default=False, strict=True)
    decisions: list[Decision] = Field(default_factory=list, max_length=10000)


@router.get('/api/task/{task_id}/transcript-review')
async def get_review(task_id: str, offset: int = 0, limit: int = 100):
    runtime = app()
    runtime.ensure_task_loaded(task_id)
    if task_id not in runtime.tasks: raise HTTPException(404, '任务不存在')
    value = read_review(runtime.task_directory(task_id))
    if not value: raise HTTPException(404, '没有待确认字幕')
    items = value.get('items', [])
    offset, limit = max(0, offset), min(100, max(1, limit))
    return {**{key: value.get(key) for key in ('status', 'revision', 'manual_check')}, 'items': items[offset:offset + limit],
            'total': len(items), 'next_offset': offset + limit if offset + limit < len(items) else None}


@router.get('/api/task/{task_id}/transcript-review/{item_id}/audio')
async def get_review_audio(task_id: str, item_id: str, revision: str):
    path = await review_audio_path(task_id, item_id, revision)
    return FileResponse(path, media_type='audio/wav', headers={'Cache-Control': 'no-store'})


@router.post('/api/task/{task_id}/transcript-review/{item_id}/audio')
async def prepare_review_audio(task_id: str, item_id: str, revision: str):
    await review_audio_path(task_id, item_id, revision)
    return {'ready': True}


async def review_audio_path(task_id, item_id, revision):
    runtime = app()
    task = runtime.tasks.get(task_id)
    if not task: raise HTTPException(404, '任务不存在')
    value = read_review(runtime.task_directory(task_id))
    if value.get('status') != 'pending' or value.get('revision') != revision:
        raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
    item = next((row for row in value.get('items', []) if row.get('id') == item_id), None)
    if item is None: raise HTTPException(404, '待确认字幕不存在')
    from .transcript_audio import prepare_clip
    return await prepare_clip(runtime, task_id, revision, item)


@router.post('/api/task/{task_id}/transcript-review')
async def confirm_review(task_id: str, body: Confirmation):
    runtime = app()
    task = runtime.tasks.get(task_id)
    if not task: raise HTTPException(404, '任务不存在')
    async with task.setdefault('_transcript_review_lock', asyncio.Lock()):
        if task.get('status') not in {'processing', 'awaiting_agent'} or task.get('_cancel_requested'):
            raise HTTPException(409, '任务已停止，请继续任务后再确认')
        directory = runtime.task_directory(task_id)
        value = read_review(directory)
        if value.get('status') != 'pending' or value.get('revision') != body.revision:
            raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
        transcript = runtime.load_transcript_result(directory)
        if not transcript or source_hash(transcript['segments']) != value.get('source_hash'):
            raise HTTPException(409, '字幕已变化，请刷新任务后重试')
        decisions = {item.id: item.text for item in body.decisions}
        ids = {item['id'] for item in value['items']}
        if len(decisions) != len(body.decisions) or (body.keep_original and body.decisions) or (not body.keep_original and set(decisions) != ids):
            raise HTTPException(422, '请确认全部疑点')
        if any(not text.strip() for text in decisions.values()): raise HTTPException(422, '字幕内容不能为空')
        await finish_review(runtime, task_id, value, transcript, decisions)
        return {'confirmed': True}


async def finish_review(runtime, task_id, value, transcript, decisions):
    directory = runtime.task_directory(task_id)
    task = runtime.tasks[task_id]
    segments = list(transcript['segments'])
    automatic = value.get('auto_items', [])
    items = value['items'] + automatic
    if any(type(item.get('segment_index')) is not int or not 0 <= item['segment_index'] < len(segments)
           or item.get('original') != segments[item['segment_index']].text
           or item.get('id') != f"seg-{item['segment_index']}" for item in items):
        raise HTTPException(409, '待确认内容已变化，请刷新任务后重试')
    edits = {**decisions, **{item['id']: item['suggestion'] for item in automatic}}
    for item in items:
        if item['id'] in edits:
            index = item['segment_index']
            segments[index] = replace(segments[index], text=edits[item['id']])
    original = directory / 'transcript_original.json'
    if not original.exists():
        shutil.copy2(directory / 'transcript.json', original)
    value.update(status='confirmed', confirmed_hash=source_hash(segments),
                 decisions=[{'id': item['id'], 'text': segments[item['segment_index']].text} for item in items])
    try:
        await runtime.write_transcript_files(task_id, segments, transcript)
        write_review(directory, value)
    except Exception:
        await runtime.write_transcript_files(task_id, transcript['segments'], transcript)
        raise
    update_review_status(runtime, task_id, value)
    task.update(step_name='字幕已确认', progress_message='字幕已确认，继续处理')
    task['logs'].append('字幕校对完成，继续处理')
    runtime.persist_task_runtime(task_id)
    event = task.get('_transcript_review_event')
    if event:
        event.set()
