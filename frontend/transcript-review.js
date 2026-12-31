// Human confirmation owns transcript edits; polling never overwrites an open editor.
(() => {
    let view = null;
    let previousFocus = null;
    let deferredTaskId = null;
    const pendingQueue = new Map();
    const node = id => document.getElementById(id);
    const defaultNoticeKey = node('transcriptReviewNoticeText')?.textContent?.trim() || '';
    const defaultOpenBtnKey = node('openTranscriptReviewBtn')?.textContent?.trim() || '';
    const tr = (text, ...args) => {
        const template = window.AIVideoNoteI18n?.translate?.(text) || text;
        return args.length
            ? template.replace(/\{(\d+)\}/g, (match, idx) => {
                const i = Number(idx);
                return i < args.length ? String(args[i] ?? '') : match;
            })
            : template;
    };
    const modal = () => node('transcriptReviewModal');
    const current = state => Boolean(state) && view === state;
    const isPendingTask = task => task?.transcript_review?.status === 'pending' && ['processing', 'awaiting_agent'].includes(task?.status);
    function taskLabel(taskId, task = null) {
        const active = typeof activeTasksMap !== 'undefined' && activeTasksMap instanceof Map ? activeTasksMap.get(taskId) : null;
        const recent = typeof recentTaskRows !== 'undefined' && recentTaskRows instanceof Map
            ? recentTaskRows.get(taskId)?.task : null;
        // The single-task status payload has no top-level title: try every source in turn
        // instead of stopping at the first object, or the header degrades to a raw task id.
        for (const source of [task, task?.result, active, active?.result, recent, pendingQueue.get(taskId)]) {
            const label = source?.video_title || source?.title || source?.filename || source?.source_label;
            if (label) return String(label);
        }
        return String(taskId || '');
    }
    function waitingCountBehindHead() {
        if (!view) return 0;
        let count = 0;
        for (const id of pendingQueue.keys()) {
            if (id !== view.taskId) count += 1;
        }
        return count;
    }
    function updateModalHeader() {
        const taskNameNode = node('transcriptReviewTaskName');
        if (taskNameNode) {
            const label = view ? taskLabel(view.taskId, view.task) : '';
            taskNameNode.textContent = label;
            taskNameNode.hidden = !view || !label;
        }
        const queueHintNode = node('transcriptReviewQueueHint');
        if (queueHintNode) {
            const waiting = waitingCountBehindHead();
            queueHintNode.hidden = waiting <= 0;
            queueHintNode.textContent = waiting > 0
                ? tr('还有 {0} 个视频排队等待核对字幕，提交当前核对后将自动弹出下一条。', waiting)
                : '';
        }
    }
    function syncNotice() {
        const notice = node('transcriptReviewNotice');
        const finish = () => {
            if (typeof window !== 'undefined') window.syncDocumentTitle?.();
        };
        if (!notice) { finish(); return; }
        const textNode = node('transcriptReviewNoticeText');
        const openBtn = node('openTranscriptReviewBtn');
        if (!view) {
            notice.hidden = true;
            if (textNode && defaultNoticeKey) textNode.textContent = tr(defaultNoticeKey);
            if (openBtn && defaultOpenBtnKey) openBtn.textContent = tr(defaultOpenBtnKey);
            finish();
            return;
        }
        notice.hidden = false;
        const headLabel = taskLabel(view.taskId, view.task);
        const viewingId = typeof currentTaskId === 'string' ? currentTaskId : '';
        const waitingBehindHead = Boolean(viewingId && viewingId !== view.taskId && pendingQueue.has(viewingId));
        if (waitingBehindHead) {
            if (textNode) {
                textNode.textContent = tr('当前视频字幕有待确认内容；请先提交前一条视频（{0}）的字幕核对。', headLabel);
            }
            if (openBtn) openBtn.textContent = tr('前往核对当前待确认字幕');
            finish();
            return;
        }
        if (textNode) {
            if (deferredTaskId === view.taskId || (viewingId && viewingId !== view.taskId)) {
                textNode.textContent = tr('「{0}」字幕有待确认内容，点击继续核对。', headLabel);
            } else if (defaultNoticeKey) {
                textNode.textContent = tr(defaultNoticeKey);
            }
        }
        if (openBtn) {
            openBtn.textContent = viewingId && viewingId !== view.taskId
                ? tr('前往核对当前待确认字幕')
                : tr(defaultOpenBtnKey || '前往核对当前待确认字幕');
        }
        finish();
    }
    function closeModal() {
        stopAudio();
        if (modal()) modal().hidden = true;
        previousFocus?.focus?.({preventScroll: true});
    }
    function promoteNext() {
        if (view || pendingQueue.size === 0) {
            updateModalHeader();
            syncNotice();
            return false;
        }
        // Submission order, not discovery order: the earliest created task goes first.
        // Entries without a timestamp keep their insertion order (stable sort).
        const stamp = entry => String(entry.task?.created_at || '');
        const nextEntry = [...pendingQueue.values()].sort((a, b) => {
            const left = stamp(a), right = stamp(b);
            return left && right ? left.localeCompare(right) : 0;
        })[0];
        if (!nextEntry) return false;
        deferredTaskId = null;
        view = {
            taskId: nextEntry.taskId,
            revision: nextEntry.revision,
            task: nextEntry.task || null,
            loaded: false,
            loading: false,
            pendingDrafts: null,
            accepted: null
        };
        node('transcriptReviewItems')?.replaceChildren();
        open();
        return true;
    }
    function stopAudio(state = view, release = false) {
        if (!state) return;
        state.audio?.forEach(record => {
            record.requestVersion = (record.requestVersion || 0) + 1;
            record.player.pause();
            updateAudio(record);
            if (release && record.url) {
                record.player.removeAttribute('src'); record.player.load();
                record.url = null;
            }
        });
    }
    function hide() {
        if (view) deferredTaskId = view.taskId;
        closeModal();
        syncNotice();
    }
    function setModalControlDisabled(disabled) {
        ['transcriptReviewLaterBtn', 'transcriptReviewKeepBtn', 'transcriptReviewApplyBtn'].forEach(id => {
            if (node(id)) node(id).disabled = disabled;
        });
    }
    function setModalAuxDisabled(disabled) {
        ['transcriptReviewAudioBtn', 'transcriptReviewAiBtn'].forEach(id => {
            if (node(id)) node(id).disabled = disabled;
        });
    }
    function clearTask(taskId) {
        if (!taskId) return;
        pendingQueue.delete(taskId);
        if (view?.taskId === taskId) {
            stopAudio(view, true);
            view = null;
            deferredTaskId = null;
            closeModal();
            setModalControlDisabled(false);
            setModalAuxDisabled(false);
            promoteNext();
            return;
        }
        updateModalHeader();
        syncNotice();
    }
    function reset(targetTaskId = null) {
        if (targetTaskId) {
            clearTask(targetTaskId);
            return;
        }
        pendingQueue.clear();
        stopAudio(view, true);
        view = null;
        deferredTaskId = null;
        closeModal();
        setModalControlDisabled(false);
        setModalAuxDisabled(false);
        updateModalHeader();
        syncNotice();
    }
    function stamp(seconds) {
        const value = Math.max(0, Math.floor(Number(seconds) || 0));
        return [Math.floor(value / 3600), Math.floor(value % 3600 / 60), value % 60]
            .slice(value >= 3600 ? 0 : 1).map(part => String(part).padStart(2, '0')).join(':');
    }
    function textElement(tag, text, className = '', source = false) {
        const element = document.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        if (source) element.setAttribute('data-no-i18n', '');
        return element;
    }
    const icons = {
        play: '<path d="m9 6 9 6-9 6z" fill="currentColor" stroke="none"/>',
        pause: '<path d="M9 6v12M15 6v12" stroke-width="3"/>',
        volume: '<path d="m11 5-6 4H2v6h3l6 4zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',
        muted: '<path d="m11 5-6 4H2v6h3l6 4zM16 9l6 6M22 9l-6 6"/>'
    };
    function setIcon(button, name, label) {
        button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
        button.setAttribute('aria-label', label);
        button.setAttribute('title', label);
    }
    function updateAudio(record) {
        const player = record.player;
        const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : record.duration;
        const time = record.pendingSeek ?? (Number(player.currentTime) || 0);
        const playing = !player.paused && !player.ended;
        record.controls.dataset.state = playing && player.readyState < 3 ? 'loading' : playing ? 'playing' : 'paused';
        setIcon(record.play, playing ? 'pause' : 'play', playing ? '暂停音频' : '播放音频');
        record.play.setAttribute('aria-pressed', String(playing));
        record.position.textContent = `${stamp(time)} / ${stamp(duration)}`;
        record.seek.max = String(duration);
        record.seek.value = String(Math.min(duration, time));
        record.seek.setAttribute('aria-valuetext', `${stamp(time)} / ${stamp(duration)}`);
        record.seek.style.setProperty('--audio-progress', `${duration ? Math.min(100, time / duration * 100) : 0}%`);
        setIcon(record.mute, player.muted ? 'muted' : 'volume', player.muted ? '取消静音' : '静音');
        record.mute.setAttribute('aria-pressed', String(Boolean(player.muted)));
    }
    async function playAudio(state, record, reload = false) {
        if (!current(state) || state.saving || modal().hidden) return;
        if (!reload && !record.player.paused) { record.player.pause(); return; }
        stopAudio(state);
        const request = record.requestVersion;
        const active = () => current(state) && !modal().hidden;
        record.error.textContent = '';
        record.retry.hidden = true;
        if (reload || record.player.error) {
            record.player.src = record.url;
            record.player.load();
        }
        if (record.player.ended) record.player.currentTime = 0;
        try {
            await record.player.play();
            if (!active()) record.player.pause();
        } catch (error) {
            if (active() && record.requestVersion === request && error.name !== 'AbortError') {
                record.error.textContent = error.name === 'NotAllowedError'
                    ? '音频已准备，请点击播放器播放' : '音频播放失败，请重试';
                record.retry.hidden = error.name === 'NotAllowedError';
            }
        }
        updateAudio(record);
    }
    function updateAccepted(state) {
        const accepted = state.accepted || new Map();
        state.rows?.forEach((row, id) => { row.hidden = accepted.has(id) && !state.showAccepted; });
        const high = node('transcriptReviewHighBtn');
        if (high) {
            high.hidden = !state.items.some(item => item.confidence >= .9 && item.suggestion &&
                item.suggestion !== item.original && !accepted.has(item.id));
        }
        const button = node('transcriptReviewResolvedBtn');
        if (button) {
            button.hidden = !accepted.size;
            button.textContent = `${state.showAccepted ? '收起已采纳项' : '查看已采纳项'} (${accepted.size})`;
        }
    }
    function acceptHigh() {
        const state = view;
        if (!state?.loaded || state.saving || state.aiBusy) return;
        let count = 0;
        state.items.forEach(item => {
            const editor = state.editors.get(item.id);
            if (!Number.isFinite(item.confidence) || item.confidence < .9 || !item.suggestion ||
                item.suggestion === item.original || !editor || state.accepted.has(item.id)) return;
            // An explicit manual correction takes precedence over a bulk suggestion.
            if (editor.value !== item.original && editor.value !== item.suggestion) return;
            editor.value = item.suggestion;
            state.accepted.set(item.id, {original: item.original, text: item.suggestion});
            state.audio.get(item.id)?.player.pause();
            count++;
        });
        state.showAccepted = false;
        updateAccepted(state);
        node('transcriptReviewStatus').textContent = count
            ? `本次已采纳 ${count} 条高可信建议；剩余待核对 ${state.items.length - state.accepted.size} 条。点击“应用修改并继续”后保存。`
            : '没有可批量采纳的新建议；手动修改的内容已保留。';
    }
    async function requestAudio(itemId = null) {
        const state = view;
        if (!state?.loaded || state.saving || state.aiBusy || !current(state)) return;
        const items = state.items.filter(item => itemId ? item.id === itemId :
            !state.accepted.has(item.id) && !item.audio_review &&
            (!item.suggestion || !Number.isFinite(item.confidence) || item.confidence < .9));
        if (!items.length) {
            node('transcriptReviewStatus').textContent = '没有尚未核对的存疑音频。';
            return;
        }
        state.aiBusy = true;
        setModalAuxDisabled(true);
        stopAudio(state);
        let completed = 0;
        try {
            for (const item of items) {
                if (!current(state) || modal().hidden) break;
                node('transcriptReviewStatus').textContent = `正在识别音频并复核 (${completed + 1}/${items.length})…`;
                const data = await readResponse(await fetchWithTimeout(`${API_BASE}/task/${encodeURIComponent(state.taskId)}/transcript-review/${encodeURIComponent(item.id)}/audio-review`, {
                    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({revision: state.revision})
                }, 180000), '音频核对失败');
                if (!current(state)) return;
                if (data.revision !== state.revision || data.item?.id !== item.id || data.item.original !== item.original)
                    throw Error(tr('待确认内容已变化，请刷新任务后重试'));
                const drafts = new Map();
                state.items.forEach(row => {
                    const value = state.editors.get(row.id)?.value;
                    if (value === undefined) return;
                    if (state.accepted.has(row.id) || (value !== row.original && value !== row.suggestion)) {
                        drafts.set(row.id, value);
                    }
                });
                state.items = state.items.map(row => row.id === item.id ? data.item : row);
                stopAudio(state, true);
                render(state);
                drafts.forEach((value, id) => { if (state.editors.has(id)) state.editors.get(id).value = value; });
                completed++;
            }
            if (current(state)) node('transcriptReviewStatus').textContent = `音频复核已完成 (${completed}/${items.length})；请确认建议，字幕尚未修改。`;
        } catch (error) {
            if (current(state)) node('transcriptReviewStatus').textContent = error.message || '音频核对失败';
        } finally {
            state.aiBusy = false;
            if (current(state)) {
                setModalAuxDisabled(false);
            }
        }
    }
    function render(state) {
        const list = node('transcriptReviewItems');
        list.replaceChildren();
        state.editors = new Map();
        state.audio = new Map();
        state.rows = new Map();
        state.accepted ||= new Map();
        state.items.forEach(item => {
            const row = document.createElement('section');
            row.className = 'transcript-review-item';
            const head = document.createElement('div');
            head.className = 'transcript-review-head';
            head.append(textElement('strong', `${stamp(item.start)}–${stamp(item.end)}`, 'transcript-review-time', true));
            const player = document.createElement('audio');
            player.controls = false; player.preload = 'none'; player.hidden = true;
            player.className = 'transcript-review-audio';
            player.setAttribute('aria-label', '对应片段音频');
            const url = `${API_BASE}/task/${encodeURIComponent(state.taskId)}/transcript-review/${encodeURIComponent(item.id)}/audio?revision=${encodeURIComponent(state.revision)}`;
            player.src = url;
            const controls = document.createElement('div');
            controls.className = 'transcript-audio-controls';
            controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', '对应片段音频');
            const play = textElement('button', '', 'transcript-audio-toggle'); play.type = 'button';
            const position = textElement('span', '', 'transcript-audio-position', true);
            const seek = document.createElement('input');
            seek.type = 'range'; seek.min = '0'; seek.step = '0.01'; seek.className = 'transcript-audio-seek';
            seek.setAttribute('aria-label', '音频进度');
            const mute = textElement('button', '', 'transcript-audio-mute'); mute.type = 'button';
            controls.append(play, position, seek, mute);
            head.append(controls); row.append(head, player);
            const comparison = document.createElement('div');
            comparison.className = 'transcript-review-comparison';
            const original = document.createElement('div');
            original.className = 'transcript-review-column';
            original.append(textElement('span', '原始转录', 'transcript-review-label'));
            original.append(textElement('p', item.original, 'transcript-review-original', true));
            const editable = document.createElement('div');
            editable.className = 'transcript-review-column';
            const label = textElement('label', '确认内容（可修改）', 'transcript-review-label');
            const editor = document.createElement('textarea');
            editor.id = `review-edit-${item.segment_index}`;
            const hasSuggestion = typeof item.suggestion === 'string' && item.suggestion !== item.original;
            const confidence = typeof item.confidence === 'number' ? item.confidence : null;
            editor.value = hasSuggestion && confidence >= .9 ? item.suggestion : item.original;
            const accepted = state.accepted.get(item.id);
            if (accepted?.original === item.original) editor.value = accepted.text;
            else state.accepted.delete(item.id);
            editor.rows = 2;
            editor.required = true;
            editor.setAttribute('data-no-i18n', '');
            label.htmlFor = editor.id;
            editable.append(label, editor);
            const grade = confidence === null ? '未评估' : confidence >= .9 ? '高' : confidence >= .6 ? '中' : '低';
            const badge = textElement('span', `AI可信度：${grade}${confidence === null ? '' : ` · ${Math.round(confidence * 100)}%`}`, 'transcript-review-confidence');
            badge.dataset.level = confidence === null ? 'unknown' : confidence >= .9 ? 'high' : confidence >= .6 ? 'medium' : 'low';
            editable.append(badge);
            const actions = document.createElement('div');
            actions.className = 'transcript-review-actions';
            if (item.reason) original.append(textElement('p', item.reason, 'transcript-review-reason', true));
            if (item.audio_review) {
                original.append(textElement('span', '本机音频识别（供模型复核）', 'transcript-review-label'));
                original.append(textElement('p', item.audio_review.text, 'transcript-review-original', true));
            }
            if (hasSuggestion) {
                original.append(textElement('span', 'AI建议', 'transcript-review-label'));
                original.append(textElement('p', item.suggestion, 'transcript-review-suggestion', true));
                const use = textElement('button', '采用AI建议', 'button ghost compact-button');
                use.type = 'button'; use.addEventListener('click', () => {
                    if (state.aiBusy || state.saving) return;
                    editor.value = item.suggestion;
                    if (state.accepted.has(item.id)) state.accepted.set(item.id, {original: item.original, text: editor.value});
                });
                actions.append(use);
            }
            const restore = textElement('button', '保留原文', 'button ghost compact-button');
            restore.type = 'button'; restore.addEventListener('click', () => {
                if (state.aiBusy || state.saving) return;
                editor.value = item.original; state.accepted.delete(item.id); updateAccepted(state);
            });
            actions.append(restore);
            const listen = textElement('button', '识别音频并复核', 'button ghost compact-button');
            listen.type = 'button'; listen.addEventListener('click', () => requestAudio(item.id));
            actions.append(listen);
            editable.append(actions);
            comparison.append(original, editable);
            row.append(comparison);
            const error = textElement('p', '', 'transcript-review-audio-error');
            error.setAttribute('role', 'status');
            const retry = textElement('button', '重试音频', 'button ghost transcript-review-retry');
            retry.type = 'button'; retry.hidden = true;
            row.append(error, retry);
            const record = {player, error, retry, url, controls, play, position, seek, mute,
                duration: Math.max(0, Number(item.end) - Number(item.start)), pendingSeek: null};
            state.audio.set(item.id, record);
            play.addEventListener('click', () => playAudio(state, record));
            retry.addEventListener('click', () => playAudio(state, record, true));
            mute.addEventListener('click', () => { player.muted = !player.muted; updateAudio(record); });
            seek.addEventListener('input', () => {
                const time = Math.max(0, Math.min(Number(seek.max), Number(seek.value) || 0));
                if (player.readyState >= 1) { record.pendingSeek = null; player.currentTime = time; }
                else record.pendingSeek = time;
                updateAudio(record);
            });
            player.addEventListener('loadedmetadata', () => {
                if (record.pendingSeek !== null) {
                    player.currentTime = Math.min(record.pendingSeek, Math.max(0, player.duration - .01));
                    record.pendingSeek = null;
                }
                updateAudio(record);
            });
            player.addEventListener('play', () => {
                if (!current(state) || modal().hidden || state.saving) { player.pause(); return; }
                state.audio.forEach(other => { if (other !== record) other.player.pause(); });
                error.textContent = ''; retry.hidden = true;
                updateAudio(record);
            });
            ['pause', 'playing', 'waiting', 'ended', 'timeupdate', 'durationchange', 'volumechange'].forEach(event =>
                player.addEventListener(event, () => updateAudio(record)));
            player.addEventListener('error', () => {
                if (!current(state) || modal().hidden) return;
                error.textContent = '音频播放失败，请重试'; retry.hidden = false;
                updateAudio(record);
            });
            updateAudio(record);
            state.editors.set(item.id, editor);
            state.rows.set(item.id, row);
            list.append(row);
        });
        node('transcriptReviewDescription').textContent = state.manual
            ? '自动检查未完成。请核对以下字幕，确认原文或修改后继续。'
            : '高可信修正会自动应用。请确认下方存疑的字幕，可保留原文或修改。';
        node('transcriptReviewStatus').textContent = '';
        setModalControlDisabled(false);
        setModalAuxDisabled(Boolean(state.aiBusy));
        state.loaded = true;
        updateAccepted(state);
    }
    async function load(state) {
        if (state.loading) return;
        state.loading = true;
        state.loaded = false;
        node('transcriptReviewStatus').textContent = '正在读取待确认字幕…';
        node('transcriptReviewKeepBtn').disabled = true;
        node('transcriptReviewApplyBtn').disabled = true;
        try {
            const items = [];
            let offset = 0, manual = false;
            do {
                const data = await readResponse(await fetchWithTimeout(`${API_BASE}/task/${encodeURIComponent(state.taskId)}/transcript-review?offset=${offset}&limit=100`, {cache: 'no-store'}, 10000), '读取待确认字幕失败');
                if (!current(state)) return;
                if (data.revision !== state.revision || data.status !== 'pending') throw Error('待确认内容已变化，请刷新任务后重试');
                if (!Array.isArray(data.items)) throw Error('读取待确认字幕失败');
                items.push(...data.items); manual = Boolean(data.manual_check);
                const next = data.next_offset;
                if (next !== null && next !== undefined && (!Number.isInteger(next) || next <= offset)) throw Error('读取待确认字幕失败');
                offset = next;
            } while (offset !== null && offset !== undefined);
            state.items = items; state.manual = manual;
            render(state);
            state.pendingDrafts?.forEach((value, id) => { if (state.editors.has(id)) state.editors.get(id).value = value; });
            state.pendingDrafts = null;
            if (!modal().hidden) node('transcriptReviewItems').querySelector('textarea')?.focus({preventScroll: true});
        } catch (error) {
            if (current(state)) node('transcriptReviewStatus').textContent = error.message || '读取待确认字幕失败';
        } finally { state.loading = false; }
    }
    function open() {
        if (!view) promoteNext();
        if (!view || !modal()) return;
        deferredTaskId = null;
        previousFocus = document.activeElement;
        updateModalHeader();
        modal().hidden = false;
        node('transcriptReviewLaterBtn')?.focus({preventScroll: true});
        if (!view.loaded) load(view);
        else node('transcriptReviewItems').querySelector('textarea')?.focus({preventScroll: true});
        syncNotice();
    }
    function upsertPendingTask(taskId, task) {
        const prev = pendingQueue.get(taskId);
        const active = typeof activeTasksMap !== 'undefined' && activeTasksMap instanceof Map ? activeTasksMap.get(taskId) : null;
        const mergedTask = {
            ...(active || {}),
            ...(prev?.task || {}),
            ...(task || {})
        };
        const entry = {
            taskId,
            revision: task.transcript_review.revision,
            title: taskLabel(taskId, mergedTask),
            task: mergedTask
        };
        pendingQueue.set(taskId, entry);
        if (view?.taskId === taskId) {
            view.task = entry.task;
            if (view.aiBusy) {
                if (task.progress_message && task.progress_message !== '等待确认字幕')
                    node('transcriptReviewStatus').textContent = task.progress_message;
                return;
            }
            if (view.revision !== entry.revision) {
                const pendingDrafts = view.pendingDrafts;
                const accepted = view.accepted;
                stopAudio(view, true);
                view = {
                    taskId,
                    revision: entry.revision,
                    task: entry.task,
                    loaded: false,
                    loading: false,
                    pendingDrafts,
                    accepted
                };
                node('transcriptReviewItems')?.replaceChildren();
                deferredTaskId = null;
                open();
            }
        }
    }
    function sync(taskId, task) {
        const pending = isPendingTask(task);
        if (!pending) {
            clearTask(taskId);
            return false;
        }
        if (!modal()) return false;
        upsertPendingTask(taskId, task);
        if (!view) promoteNext();
        if (taskId === currentTaskId) {
            const stateText = view?.taskId === taskId ? '等待确认字幕' : '排队等待核对字幕';
            if (node('networkState')) node('networkState').textContent = tr(stateText);
            setTaskActive(true);
            setTaskState('processing', stateText);
        }
        updateModalHeader();
        syncNotice();
        return true;
    }
    function syncBatch(tasks, options = {}) {
        const rows = Array.isArray(tasks) ? tasks : [];
        const activeIds = new Set();
        const pendingRows = [];
        for (const task of rows) {
            if (!task?.task_id) continue;
            activeIds.add(task.task_id);
            if (isPendingTask(task)) {
                pendingRows.push(task);
            } else {
                pendingQueue.delete(task.task_id);
            }
        }
        if (options.prune) {
            for (const queuedId of Array.from(pendingQueue.keys())) {
                if (!activeIds.has(queuedId)) pendingQueue.delete(queuedId);
            }
        }
        pendingRows
            .slice()
            .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))
            .forEach(task => upsertPendingTask(task.task_id, task));
        if (view && !pendingQueue.has(view.taskId)) {
            stopAudio(view, true);
            view = null;
            deferredTaskId = null;
            closeModal();
            setModalControlDisabled(false);
            setModalAuxDisabled(false);
        }
        if (!view && modal()) promoteNext();
        if (typeof currentTaskId === 'string' && currentTaskId && pendingQueue.has(currentTaskId)) {
            const stateText = view?.taskId === currentTaskId ? '等待确认字幕' : '排队等待核对字幕';
            if (node('networkState')) node('networkState').textContent = tr(stateText);
            setTaskActive(true);
            setTaskState('processing', stateText);
        }
        updateModalHeader();
        syncNotice();
        return view?.taskId || null;
    }
    async function confirm(keepOriginal) {
        const state = view;
        if (state?.aiBusy) return;
        if (!state?.loaded || state.saving || !current(state)) return;
        if (!keepOriginal) {
            for (const editor of state.editors.values()) {
                if (!editor.value.trim()) {
                    node('transcriptReviewStatus').textContent = '字幕内容不能为空';
                    editor.focus(); editor.reportValidity(); return;
                }
            }
        }
        state.saving = true;
        stopAudio(state);
        node('transcriptReviewLaterBtn').disabled = true;
        node('transcriptReviewKeepBtn').disabled = true;
        node('transcriptReviewApplyBtn').disabled = true;
        const body = {revision: state.revision, keep_original: keepOriginal, decisions: keepOriginal ? [] :
            [...state.editors].map(([id, editor]) => ({id, text: editor.value}))};
        try {
            await readResponse(await fetchWithTimeout(`${API_BASE}/task/${encodeURIComponent(state.taskId)}/transcript-review`, {
                method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
            }, 20000), '确认字幕失败');
            if (!current(state)) return;
            ['transcriptReviewLaterBtn', 'transcriptReviewKeepBtn', 'transcriptReviewApplyBtn'].forEach(id => {
                if (node(id)) node(id).disabled = false;
            });
            clearTask(state.taskId);
            if (state.taskId === currentTaskId) {
                schedulePoll(state.taskId, 0);
            } else {
                window.scheduleBackgroundTaskSync?.(0);
            }
            if (typeof loadRecentTasks === 'function') loadRecentTasks(true);
        } catch (error) {
            if (current(state)) node('transcriptReviewStatus').textContent = error.message || '确认字幕失败，请重试';
        } finally {
            state.saving = false;
            if (current(state)) {
                node('transcriptReviewLaterBtn').disabled = false;
                node('transcriptReviewKeepBtn').disabled = false;
                node('transcriptReviewApplyBtn').disabled = false;
            }
        }
    }
    async function requestAI() {
        const state = view;
        if (!state || !state.loaded || state.saving || state.aiBusy) return;
        state.aiBusy = true;
        setModalAuxDisabled(true);
        node('transcriptReviewStatus').textContent = '正在请求AI校对…';
        const drafts = new Map();
        state.items.forEach(item => {
            const value = state.editors.get(item.id)?.value;
            if (state.accepted.has(item.id) || (value !== item.original && value !== item.suggestion)) drafts.set(item.id, value);
        });
        state.editors.forEach(editor => { editor.readOnly = true; });
        state.pendingDrafts = drafts;
        stopAudio(state);
        try {
            const data = await readResponse(await fetchWithTimeout(`${API_BASE}/task/${encodeURIComponent(state.taskId)}/transcript-review/ai`, {
                method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:state.revision})
            }, 180000), 'AI校对失败');
            if (!current(state)) return;
            if (data.queued) {
                state.pendingDrafts = drafts;
                node('transcriptReviewStatus').textContent = '已记录AI校对请求，请让Agent读取当前任务并提交建议。';
            } else if (data.waiting_for_user === false) {
                clearTask(state.taskId);
                if (state.taskId === currentTaskId) schedulePoll(state.taskId, 0);
                else window.scheduleBackgroundTaskSync?.(0);
            } else {
                state.revision = data.revision;
                stopAudio(state, true);
                await load(state);
                drafts.forEach((value, id) => { if (state.editors.has(id)) state.editors.get(id).value = value; });
            }
        } catch (error) {
            if (current(state)) node('transcriptReviewStatus').textContent = error.message || 'AI校对失败';
        } finally {
            state.aiBusy = false;
            state.editors?.forEach(editor => { editor.readOnly = false; });
            if (current(state)) setModalAuxDisabled(false);
        }
    }
    document.addEventListener('DOMContentLoaded', () => {
        node('transcriptReviewAiBtn')?.addEventListener('click', requestAI);
        node('transcriptReviewHighBtn')?.addEventListener('click', acceptHigh);
        node('transcriptReviewAudioBtn')?.addEventListener('click', () => requestAudio());
        node('transcriptReviewResolvedBtn')?.addEventListener('click', () => {
            if (!view?.loaded || view.saving || view.aiBusy) return;
            view.showAccepted = !view.showAccepted; updateAccepted(view);
        });
        node('openTranscriptReviewBtn')?.addEventListener('click', open);
        node('transcriptReviewKeepBtn')?.addEventListener('click', () => confirm(true));
        node('transcriptReviewApplyBtn')?.addEventListener('click', () => confirm(false));
        node('transcriptReviewLaterBtn')?.addEventListener('click', hide);
        document.addEventListener('keydown', event => {
            if (!modal() || modal().hidden) return;
            if (view?.saving) return;
            if (event.key === 'Escape') { event.preventDefault(); hide(); }
            if (event.key === 'Tab') {
                const focusable = [...modal().querySelectorAll('button:not([disabled]):not([hidden]), textarea, input[type="range"]')];
                const first = focusable[0], last = focusable.at(-1);
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
        });
    });
    window.addEventListener('ui-language-changed', () => {
        updateModalHeader();
        syncNotice();
    });
    window.syncTranscriptReview = sync;
    window.syncTranscriptReviewBatch = syncBatch;
    window.syncTranscriptReviewNotice = syncNotice;
    window.clearTranscriptReviewTask = clearTask;
    window.resetTranscriptReview = reset;
    window.openTranscriptReview = open;
    window.hasPendingTranscriptReview = () => pendingQueue.size > 0 || Boolean(view);
    window.getPendingTranscriptReviewTaskId = () => view?.taskId || null;
})();
