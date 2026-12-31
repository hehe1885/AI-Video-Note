let visionCapability = 'unknown';
let visionCheckTimer = null;
let visionCheckToken = 0;
let lastVisionIdentity = '';
let visionPreference = false;
let cropPreference = false;
let visionForceRefresh = false;
const selectedRecentTaskIds = new Set();
let deletableRecentTaskIds = [];
let historyDeletionBusy = false;
let lastRecentTitleKey = "";
const API_BASE = '/api';

async function loadVideoCodecCapabilities(refresh=false) {
    const select=byId('videoEncoding'), status=byId('videoCodecStatus'), retry=byId('videoCodecRetry');
    if (!select || !status) return;
    const preferred=select.value==='size' || prefs.global.video_encoding==='size';
    select.disabled=true;
    select.options[1].disabled=true;
    select.value='compatibility';
    window.videoCodecAvailable=false;
    status.textContent='正在检测 HEVC 硬件编解码能力…';
    if(retry) retry.disabled=true;
    try {
        const response=await fetchWithTimeout(`${API_BASE}/video-codecs?refresh=${refresh}`,{cache:'no-store'},35000);
        const data=await readResponse(response,'编码能力检测失败');
        window.videoCodecAvailable=!!data.available;
        select.options[1].disabled=!data.available;
        if(data.available && preferred) select.value='size';
        const hardware=data.available?'HEVC 硬件编解码可用。':'未验证到可用的 HEVC 硬件编解码，可能是硬件不支持或驱动不可用；体积优先已禁用。';
        const extension=data.hevc_extension===true?'已安装 HEVC 扩展。':data.hevc_extension===false?'未安装 HEVC 扩展；Windows 自带播放器可能无法播放 H.265，可安装 HEVC Video Extensions。软件截图使用内置解码器，不依赖该扩展。':'无法确认 HEVC 扩展是否安装；软件截图不依赖该扩展。';
        status.textContent=hardware+' '+extension;
    } catch(error) {
        status.textContent='编码能力检测失败，体积优先已禁用；可点击重新检测。';
    } finally {
        select.disabled=false;
        if(retry) retry.disabled=false;
    }
}
const POLL_DELAY_MS = 2000;
const POLL_TIMEOUT_MS = 12000;
const MAX_POLL_ERRORS = 5;
const CUSTOM_MODEL_ID = '__custom__';
// 档案下拉里自定义档案的取值前缀（内置 Provider 直接用 provider 名）。
const CUSTOM_PROFILE_PREFIX = 'custom:';
// 所有偏好集中在一个命名空间对象里写入，"浏览器存储中没有任何密钥"因此是
// 单个函数（persistPrefs）的性质，而不是 13 个散装键的逐处审查结果。
const PREFS_KEY = 'vtn_prefs';
const PREFS_SCHEMA = 3;
const PREFS_DEBOUNCE_MS = 250;
// 旧版本每个设置一个散装键，仅用于一次性迁移，读取后立即删除。
const LEGACY_PREFERENCE_KEYS = [
    'llm_provider',
    'llm_model_id',
    'llm_model',
    'custom_base_url',
    'custom_model_name',
    'whisper_model',
    'screenshot_interval',
    'include_screenshots',
    'use_gpu', 'gpu_backend',
    'summary_style', 'ai_commentary', 'ai_commentary_position', 'note_language', 'timeline_mode', 'source_link_position', 'text_detail',
    'processing_mode',
    'reasoning_effort',
    'theme'
];
const LEGACY_WHISPER_CONFIRM_PREFIX = 'whisper_confirm_';
// 字段名命中即拒绝写入浏览器存储（API Key 只允许待在当前页面内存中）。
const SECRET_FIELD_PATTERN = /key|token|secret|sessdata|jct|buvid|authorization|cookie/i;
const LEGACY_SENSITIVE_KEYS = [
    'custom_api_key',
    'bili_sessdata',
    'bili_jct',
    'bili_buvid3',
    'deepseek_api_key',
    'openai_api_key',
    'qwen_api_key',
    'zhipu_api_key',
    'moonshot_api_key',
    'save_api_key',
    'llm_api_key'
];

const PROVIDER_CONFIG = {
    deepseek: {
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        defaultModel: 'deepseek-flash',
        models: [
            ['deepseek-flash', 'DeepSeek V4.1 Flash'],
            ['deepseek-v4-pro', 'DeepSeek V4 Pro'],
            // 旧名仍可调用（官方已把它并到 V4.1-Flash 并按 Flash 计价），留着是为了
            // 不砸掉已存过这个 ID 的档案：下拉里找不到值会跳去「手动输入」并清空输入框
            ['deepseek-v4-flash', 'DeepSeek V4 Flash（旧名 · 已并入 V4.1）']
        ]
    },
    openai: {
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        defaultModel: 'gpt-5.6-terra',
        models: [
            ['gpt-5.6-sol', 'GPT-5.6 Sol'],
            ['gpt-5.6-terra', 'GPT-5.6 Terra'],
            ['gpt-5.6-luna', 'GPT-5.6 Luna']
        ]
    },
    glm: {
        name: '智谱 GLM',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        defaultModel: 'glm-4.7-flash',
        models: [
            ['glm-5.3', 'GLM-5.3'],
            ['glm-5.2', 'GLM-5.2'],
            ['glm-4.7-flash', 'GLM-4.7-Flash（免费）'],
            ['glm-4.5-flash', 'GLM-4.5-Flash（已下线 · 自动转 4.7）']
        ]
    },
    qwen: {
        name: '通义千问',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        defaultModel: 'qwen3.7-plus',
        models: [
            ['qwen3.8-max', 'Qwen3.8 Max'],
            ['qwen3.7-plus', 'Qwen3.7 Plus'],
            ['qwen3.8-flash', 'Qwen3.8 Flash'],
            ['qwen3.7-max', 'Qwen3.7 Max（旧版）'],
            ['qwen3.7-flash', 'Qwen3.7 Flash（旧版）']
        ]
    },
    moonshot: {
        name: '月之暗面 Kimi',
        baseUrl: 'https://api.moonshot.cn/v1',
        defaultModel: 'kimi-k3',
        models: [
            ['kimi-k3', 'Kimi K3'],
            ['kimi-k2.6', 'Kimi K2.6'],
            ['kimi-k2.7-code-highspeed', 'Kimi K2.7 Code Highspeed']
        ]
    },
    custom: {
        name: '自定义接口',
        baseUrl: '',
        defaultModel: CUSTOM_MODEL_ID,
        models: []
    }
};

const LEGACY_PROVIDER_MAP = {
    deepseek: 'deepseek',
    openai: 'openai',
    openai_gpt4: 'openai',
    openai_gpt35: 'openai',
    qwen: 'qwen',
    glm: 'glm',
    moonshot: 'moonshot',
    custom: 'custom'
};

let currentTaskId = null;
// Retain the task's materials until the user chooses a different source.
let sourceTaskId = null;
let sourceFilename = '';
let currentTaskStatus = '';
let currentMarkdown = '';
let currentHtml = '';
// 后端下发的下载名（含视频标题与 B 站分 P 名），空串时回退成时间戳名
let currentDownloadName = '';
let pollTimer = null;
let pollErrorCount = 0;
let isSubmitting = false;
let isTaskActive = false;
let isDownloading = false;
let isCancelling = false;
let cancellationTaskId = null;
let taskViewSequence = 0;
// 结果区当前展示的是字幕稿还是笔记：标题、按钮文案与进度步数都跟着它走
let isTranscriptTask = false;
let elapsedTimer = null;
let elapsedBaseSeconds = 0;
let elapsedSyncedAt = 0;
let prefs = defaultPrefs();
let persistTimer = null;
let persistJob = null;

document.addEventListener('DOMContentLoaded', async () => {
    window.__aiVideoNoteReady = false;
    // Capture base Chinese Whisper labels synchronously before i18n's setTimeout(0) translates options.
    safeStep(snapshotWhisperLabels, '缓存模型标签');
    await loadWorkspacePreferences();
    // 每一步单独容错：即使浏览器里残留旧版缓存的 HTML（元素缺失），
    // 也只影响对应功能，不会让整页按钮全部失效。
    safeStep(removeLegacySecrets, '清理旧数据');
    safeStep(initPreferences, '读取偏好设置');
    safeStep(bindEvents, '绑定页面事件');
    bindListener('videoEncoding','change',persistGlobals);
    bindListener('videoCodecRetry','click',()=>loadVideoCodecCapabilities(true));
    safeStep(toggleSourceType, '初始化来源切换');
    safeStep(applyServiceState, '显示本机服务地址');
    safeStep(applyMcpAccess, '初始化 MCP 接入信息');
    loadAppVersion();
    loadVideoCodecCapabilities();
    loadRecentTasks(true);
    const linkedTask = new URLSearchParams(location.search).get("task");
    if (linkedTask) openRecentTask(linkedTask);
    // 启动自检更新：晚几秒再发，别跟首屏请求抢路；失败静默，托盘里有手动入口
    window.setTimeout(runStartupUpdateCheck, 2500);
    window.__aiVideoNoteReady = true;
    document.querySelectorAll('.script-failure-banner').forEach((banner) => banner.remove());
    window.dispatchEvent(new Event('preferences-ready'));
});

function safeStep(action, label) {
    try {
        action();
    } catch (error) {
        console.error(`[AI Video Note] ${label} 初始化失败：`, error);
    }
}

function applyServiceState() {
    // 地址由页面自己填：静态 HTML 里写死 localhost:8000 会在第二个实例（8001 起）上说谎，
    // 而 location 在页面加载时就已知，不用等健康检查回来。
    const element = byId('serviceState');
    if (element && window.location.host) {
        element.textContent = `本机服务 · ${window.location.host}`;
    }
}

function renderAgentAccessState(state) {
    const element = byId('agentConnectionState');
    if (!element) return;
    const tr = text => window.AIVideoNoteI18n?.translate(text) || text;
    const lines = [];
    const addLine = (text, active) => lines.push({text, active: Boolean(active)});
    for (const client of (state.clients || []).slice(-3)) {
        const status = client.connected ? '已连接' : client.recent ? '最近调用' : '已识别，当前空闲';
        addLine(`MCP · ${client.name} · ${tr(status)}`, client.connected);
    }
    if (state.unknown_connected || (!state.clients?.length && (state.recent || state.active_requests > 0))) {
        addLine(`MCP · ${tr('未知客户端')} · ${tr(state.connected > 0 ? '已连接' : '最近调用')}`, state.connected > 0);
    }
    for (const client of (state.skill_clients || []).slice(-3)) {
        const name = client.name || tr('未知 Agent（未提供名称）');
        const status = client.active_requests > 0 ? '正在调用' : client.recent ? '最近调用' : '已识别，当前空闲';
        addLine(`Skill · ${name} · ${tr(status)}`, client.active_requests > 0);
    }
    const local = state.local_agents?.[state.local_agents.length - 1];
    if (local) addLine(`${tr('本机命令行')} · ${local.name} · ${tr(local.running ? '正在处理' : '已完成调用')}`, local.running);
    if (!lines.length) {
        element.textContent = tr('尚未检测到 Agent 调用');
        return;
    }
    element.replaceChildren(...lines.map((line, index) => {
        const row = document.createElement('span');
        row.className = line.active ? 'agent-access-line active' : 'agent-access-line';
        row.textContent = (index ? '\n' : '') + line.text;
        return row;
    }));
}

async function refreshMcpConnectionState() {
    const element = byId('mcpConnectionState');
    if (!element || document.hidden) return;
    try {
        const response = await fetch(`${API_BASE}/mcp/activity`, { cache: 'no-store' });
        if (!response.ok) throw new Error('Unavailable');
        const state = await response.json();
        renderAgentAccessState(state);
        const clients = Array.isArray(state.clients) ? state.clients : [];
        const names = (items) => items.map(c => c.name + (c.version ? ` (${c.version})` : '')).join('、');
        const connectedClients = clients.filter(c => c.connected);
        const recentClients = clients.filter(c => !c.connected && c.recent !== false);
        const tr = text => window.AIVideoNoteI18n?.translate(text) || text;
        const connected = state.connected > 0;
        element.classList.toggle('connected', connected || Boolean(state.recent));
        if (connected) {
            const label = names(connectedClients);
            element.textContent = label
                ? tr('正在连接：') + label + (state.unknown_connected ? '、' + tr('未知客户端') : '')
                : 'MCP 正在连接（未知客户端）';
        } else if (recentClients.length) {
            element.textContent = tr('最近活跃：') + names(recentClients);
        } else if (clients.length) {
            element.textContent = tr('已识别客户端：') + names(clients) + tr('（按需连接，当前空闲）');
        } else if (state.local_agents?.length) {
            const local = state.local_agents[state.local_agents.length - 1];
            element.classList.toggle('connected', local.running);
            element.textContent = tr(local.running ? '本机命令行正在处理：' : '本机命令行已处理任务：') + local.name + tr('（不通过 MCP 连接）');
        } else {
            element.textContent = state.active_requests > 0 ? '客户端正在访问 MCP'
                : state.recent ? '客户端最近活跃（过去 1 分钟）'
                : state.last_activity ? '暂无持续连接（HTTP 客户端按需访问）' : '未检测到客户端连接';
        }
    } catch {
        const overview = byId('agentConnectionState');
        if (overview) overview.textContent = window.AIVideoNoteI18n?.translate('暂时无法读取 Agent 接入状态') || '暂时无法读取 Agent 接入状态';
        element.classList.remove('connected');
        element.textContent = '暂时无法读取 MCP 连接状态';
    }
}

document.addEventListener('DOMContentLoaded', () => {
    refreshMcpConnectionState();
    window.setInterval(refreshMcpConnectionState, 5000);
});

async function loadAppVersion() {
    try {
        const response = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
        const data = await readResponse(response, '读取版本失败');
        if (data.version) {
            // 端口跟着版本一起露出来：本机同时跑着两个实例、或用户开的是上一个实例
            // 留下的地址时，这是唯一能一眼对上的东西
            const port = window.location.port ? ` · 端口 ${window.location.port}` : '';
            byId('appVersion').textContent = `v${data.version}${port}`;
        }
        const downloadDefault = byId('videoDownloadDefault');
        if (data.video_download_default_directory) {
            const path = document.createElement('span');
            path.setAttribute('data-no-i18n', '');
            path.textContent = data.video_download_default_directory;
            downloadDefault.replaceChildren(document.createTextNode('默认位置：'), path,
                document.createTextNode('（视频文件集中保存）'));
        } else {
            downloadDefault.textContent = '默认位置：workspace 下的 video 文件夹（重启软件后可显示完整路径）';
        }
        applyMcpAccess(data.dependencies?.mcp_streamable_http ?? data.dependencies?.mcp_sse);
    } catch {
        // 保留 HTML 中的构建版本，服务短暂未就绪不影响页面使用。
    }
}

function mcpSseUrl() {
    return `${location.origin}/mcp/${byId("mcpTransport")?.value === "sse" ? "sse" : "http"}`;
}

function mcpJsonConfig() {
    return JSON.stringify(
        { mcpServers: { "AI-Video-Note": { type: byId("mcpTransport")?.value === "sse" ? "sse" : "http", url: mcpSseUrl() } } },
        null,
        2
    );
}

// 只有后端明确说 mcp 没挂上才提示"连不通"；老后端没这个字段时按可用显示。
function applyMcpAccess(mcpSse) {
    const url = byId('mcpSseUrl');
    if (url) url.textContent = mcpSseUrl();
    const unavailable = byId('mcpUnavailable');
    if (unavailable) unavailable.hidden = mcpSse !== false;
    // 芯片和提示条都要等后端确认 MCP 真挂上了才出现，否则等于承诺一个连不通的地址
    const chip = byId('mcpStatusChip');
    if (chip) chip.hidden = mcpSse !== true;
}

async function copyTextToClipboard(text, successLabel) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            copyTextFallback(text);
        }
        showToast(successLabel, 'success');
    } catch {
        try {
            copyTextFallback(text);
            showToast(successLabel, 'success');
        } catch (error) {
            showToast(`复制失败：${error.message}`, 'error');
        }
    }
}

function bindEvents() {
    if (byId('youtubeLoginBtn')) bindYouTubeCredentials();
    if (byId('onlineAsrProvider')) {
        updateOnlineASRFields();
        bindListener('onlineAsrProvider', 'change', () => updateOnlineASRFields(true));
    }
    bindListener('exportAgentPromptBtn', 'click', () => {
        if (!isAgentMode()) return;
        refreshAgentPromptPreview();
        byId('agentPromptDialog').showModal();
    });
    bindListener('agentPromptConnection', 'change', refreshAgentPromptPreview);
    window.addEventListener('ui-language-changed', () => {
        if (byId('agentPromptDialog')?.open) refreshAgentPromptPreview();
    });
    bindListener('copyAgentPromptBtn', 'click', () =>
        copyTextToClipboard(byId('agentPromptPreview').value, '提示词已复制'));
    bindListener('downloadAgentPromptBtn', 'click', () => {
        const prompt = byId('agentPromptPreview').value;
        const connection = byId('agentPromptConnection').value;
        triggerBlobDownload(new Blob([prompt], {type: 'text/plain;charset=utf-8'}), '.txt', `ai-video-note-agent-${connection}.txt`);
    });
    initSelectPickers();
    bindListener('generationMode', 'change', () => { persistGlobals(); updateGenerationSettings(); scheduleVisionCheck(); });
    bindListener('copyAgentPacketBtn', 'click', copyAgentPacket);
    bindListener('importAgentResultBtn', 'click', importAgentResult);
    bindListener('resetConfigBtn', 'click', resetPreferences);
    bindListener('submitBtn', 'click', () => startSummary({
        resumeCurrent: Boolean(currentTaskId && sourceTaskId === currentTaskId),
        generationAction: currentTaskId && sourceTaskId === currentTaskId && ['failed', 'cancelled'].includes(currentTaskStatus)
            ? 'continue' : 'regenerate'
    }));
    bindListener('restartBtn', 'click', () => startSummary({ forceRestart: true }));
    document.querySelectorAll('input[name="outputMode"]').forEach((input) => {
        input.addEventListener('change', handleOutputModeChange);
    });
    bindListener('cancelTaskBtn', 'click', cancelCurrentTask);
    bindListener('retryPreferencesBtn', 'click', retryWorkspacePreferencesSave);
    bindListener('reloadPreferencesBtn', 'click', () => {
        if (window.confirm('重新读取会放弃本页尚未保存的设置，继续吗？')) window.location.reload();
    });
    bindListener('reconnectTaskBtn', 'click', reconnectCurrentTask);
    bindListener('downloadMdBtn', 'click', downloadSummary);
    bindListener('exportSubtitleBtn', 'click', exportSubtitle);
    bindListener('copyNoteBtn', 'click', copyFullNote);
    bindListener('formatSelect', 'change', handleNoteFormatChange);
    bindListener('refreshRecentTasksBtn', 'click', () => loadRecentTasks());
    bindListener('loadMoreHistoryBtn', 'click', () => loadRecentTasks(false, true));
    bindListener('historySearch', 'input', () => {
        // Invalidate an in-flight response immediately, before the debounce fires.
        historyRequestSequence++;
        window.clearTimeout(historySearchTimer);
        historySearchTimer = window.setTimeout(changeHistoryFilters, 300);
    });
    for (const id of ['historyStatus','historyOutput','historyStartDate','historyEndDate']) bindListener(id,'change',changeHistoryFilters);
    bindListener('clearHistoryFiltersBtn','click',()=>{
        for(const id of ['historySearch','historyStatus','historyOutput','historyStartDate','historyEndDate']) byId(id).value='';
        changeHistoryFilters();
    });
    bindListener('exportSettingsBtn','click',exportSettingsBackup);
    bindListener('restoreSettingsBtn','click',chooseSettingsBackupFile);
    bindListener('settingsBackupFile','change',readSettingsBackupFile);
    bindListener('deleteSelectedTasksBtn', 'click', () => deleteRecentTaskIds([...selectedRecentTaskIds]));
    bindListener('selectAllRecentTasks', 'change', () => {
        selectedRecentTaskIds.clear();
        if (byId('selectAllRecentTasks').checked) deletableRecentTaskIds.forEach(id => selectedRecentTaskIds.add(id));
        syncRecentSelection();
    });
    const recentTaskList = byId('recentTaskList');
    if (recentTaskList) {
        recentTaskList.addEventListener('change', (event) => {
            const id = event.target.dataset.selectTaskId;
            if (!id) return;
            if (event.target.checked) selectedRecentTaskIds.add(id); else selectedRecentTaskIds.delete(id);
            syncRecentSelection();
        });
        recentTaskList.addEventListener('click', (event) => {
            const deleteButton = event.target.closest('[data-delete-task-id]');
            if (deleteButton) {
                deleteStoppedTask(deleteButton.dataset.deleteTaskId);
                return;
            }
            const cancelButton = event.target.closest('[data-cancel-task-id]');
            if (cancelButton) {
                cancelTaskById?.(cancelButton.dataset.cancelTaskId);
                return;
            }
            const button = event.target.closest('[data-task-id]');
            if (button) openRecentTask(button.dataset.taskId);
        });
    }
    bindListener('llmProfile', 'change', handleProfileChange);
    bindListener('llmProfile', 'change', updateRenameVisibility);
    bindListener('renameProfileBtn', 'click', handleProfileRenameClick);
    bindListener('llmModel', 'change', handleModelChange);
    bindListener('llmTestBtn', 'click', testLlmConnection);
    bindListener('diagBtn', 'click', runDiagnostics);
    bindListener('logRetentionDays', 'change', saveLogRetention);
    loadLogRetention();
    bindListener('autostartEnabled', 'change', saveAutostartSetting);
    bindListener('viewLogsBtn', 'click', openAppLog);
    loadAutostartSetting();
    bindListener('updateIgnoreBtn', 'click', ignoreUpdateOffer);
    bindListener('updateCancelBtn', 'click', dismissUpdateOffer);
    bindListener('saveKeyBtn', 'click', saveApiKey);
    bindListener('clearKeyBtn', 'click', clearSavedKey);
    bindListener('customProfileAddBtn', 'click', addCustomProfile);
    bindListener('customProfileDeleteBtn', 'click', deleteCustomProfile);
    bindListener('downloadModelBtn', 'click', () => controlModelDownload('start'));
    bindListener('pauseModelDownloadBtn', 'click', () => controlModelDownload('pause'));
    bindListener('resumeModelDownloadBtn', 'click', () => controlModelDownload('resume'));
    bindListener('checkEnvironmentBtn', 'click', () => checkProjectEnvironment());
    bindListener('repairEnvironmentBtn', 'click', repairProjectEnvironment);
    pollModelDownload();
    bindListener('manualModelBtn', 'click', manualImportWhisperModel);
    bindListener('saveModelDirectoryBtn', 'click', () => saveModelDirectory(false));
    bindListener('resetModelDirectoryBtn', 'click', () => saveModelDirectory(true));
    bindListener('deleteModelBtn', 'click', deleteSelectedModel);
    bindListener('whisperModel', 'change', renderSelectedModelPaths);
    bindListener('retryModelStatusBtn', 'click', refreshWhisperModelHints);
    bindListener('mcpTransport', 'change', () => {
        prefs.ui.mcp_transport = byId('mcpTransport').value;
        persistPrefs();
        const url = byId('mcpSseUrl');
        if (url) url.textContent = mcpSseUrl();
    });
    bindListener('copyMcpUrlBtn', 'click', () => copyTextToClipboard(mcpSseUrl(), 'MCP 地址已复制'));
    bindListener('copyMcpConfigBtn', 'click', () =>
        copyTextToClipboard(mcpJsonConfig(), 'MCP 配置已复制，到客户端粘贴导入即可'));
    bindListener('sourceType', 'change', () => {
        toggleSourceType();
        toggleScreenshotSettings();
        resetSubmitLabel(true);
    });
    bindPreferenceAutoSave();
    const videoUrl = byId('videoUrl');
    if (videoUrl) {
        videoUrl.addEventListener('input', () => {
            resetSubmitLabel(true);
            updateClearVideoUrlButton();
            window.clearTimeout(biliHintDebounce);
            biliHintDebounce = window.setTimeout(() => updateBiliHint(), 300);
            scheduleBiliPagesPreview();
        });
        videoUrl.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.isComposing && !byId('updateModal')?.open) startSummary();
        });
    }
    bindListener('clearVideoUrlBtn', 'click', clearVideoUrlForNextTask);
    updateClearVideoUrlButton();
    bindListener('biliHintScanBtn', 'click', startBiliLogin);
    bindListener('biliHintManualBtn', 'click', revealBiliCredentials);
    bindListener('douyinLoginBtn', 'click', startDouyinLogin);
    bindListener('biliHintDismissBtn', 'click', dismissBiliHint);
    bindListener('biliPagesAllBtn', 'click', () => setBiliPagesSelection('all'));
    bindListener('biliPagesNoneBtn', 'click', () => setBiliPagesSelection('none'));
    bindListener('biliPagesInvertBtn', 'click', () => setBiliPagesSelection('invert'));
    initBiliLogin();
    bindListener('screenshotDensity', 'change', toggleScreenshotSettings);
    bindListener('visionScreenshots', 'change', () => { visionPreference = byId('visionScreenshots').checked; updateVisionCheckbox(); persistGlobals(); });
    bindListener('autoCropScreenshots', 'change', () => { cropPreference = byId('autoCropScreenshots').checked; persistGlobals(); });
    bindListener('retryVisionCheckBtn', 'click', () => { visionForceRefresh = true; lastVisionIdentity = ''; scheduleVisionCheck(); });
    ['llmProfile', 'llmModel', 'customModelName', 'customBaseUrl', 'apiKey'].forEach(id => {
        bindListener(id, 'input', scheduleVisionCheck);
        bindListener(id, 'change', scheduleVisionCheck);
    });
    bindListener('timedScreenshots', 'change', () => { toggleScreenshotSettings(); persistGlobals(); });
    bindListener('screenshotInterval', 'change', persistGlobals);
    bindListener('localFile', 'change', () => {
        updateFileInfo();
        resetSubmitLabel(true);
    });
    initThemeControl();
    byId('videoUrl')?.addEventListener('input', () => { sourceDraftDirty = true; });
    byId('localFile')?.addEventListener('change', () => {
        sourceDraftDirty = Boolean(byId('localFile')?.files?.length);
    });
    if (typeof window !== 'undefined') {
        window.addEventListener('ui-language-changed', () => syncDocumentTitle());
        window.addEventListener('resize', () => {
            if (typeof syncRecentTaskListHeight === 'function') syncRecentTaskListHeight();
        });
        syncDocumentTitle();
    }
    window.addEventListener('beforeunload', () => {
        stopPolling();
        stopElapsedTimer();
        stopDouyinLoginPolling();
        stopManualImportPolling();
        stopBackgroundTaskSync();
    });
}

function bindListener(id, event, handler) {
    const element = byId(id);
    if (element) {
        element.addEventListener(event, handler);
    } else {
        console.warn(`[AI Video Note] 页面缺少元素 #${id}，已跳过对应事件绑定`);
    }
}

function byId(id) {
    return document.getElementById(id);
}

const TASK_STATUS_LABELS = {
    uploaded: '待处理',
    pending: '准备中',
    queued: '排队中',
    processing: '处理中',
    awaiting_agent: '等待 agent 生成',
    cancelling: '取消中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消'
};

// 已结束 + 尚未开始处理的任务可以直接删；运行中的任务（queued/processing）只能先取消
const DELETABLE_TASK_STATUSES = ['completed', 'failed', 'cancelled', 'uploaded', 'pending'];

// 后端给的 elapsed_seconds 从提交起算（含排队），未结束的任务本地继续按秒推进，
// 不必为此多打一轮 /api/tasks
const LIVE_TASK_STATUSES = ['pending', 'queued', 'processing', 'cancelling'];
// 上传后一直没提交的任务：elapsed 同样从创建起算，显示出来只是个虚构的数字，不如不提
const NO_ELAPSED_TASK_STATUSES = ['uploaded'];
let sourceDraftDirty = false;
let recentTaskRows = new Map();
let recentTasksSyncedAt = 0;
let recentTasksElapsedTimer = null;
const BACKGROUND_TASK_SYNC_MS = 2000;
const MAX_BACKGROUND_SYNC_ERRORS = 5;
let backgroundTaskSyncTimer = null;
let backgroundTaskSyncBusy = false;
let backgroundTaskSyncErrors = 0;
let backgroundTaskSnapshot = new Map();

function stopBackgroundTaskSync() {
    if (backgroundTaskSyncTimer !== null) {
        window.clearTimeout(backgroundTaskSyncTimer);
        backgroundTaskSyncTimer = null;
    }
}

function scheduleBackgroundTaskSync(delay = BACKGROUND_TASK_SYNC_MS) {
    stopBackgroundTaskSync();
    backgroundTaskSyncTimer = window.setTimeout(() => {
        backgroundTaskSyncTimer = null;
        syncActiveTasks();
    }, delay);
}
window.scheduleBackgroundTaskSync = scheduleBackgroundTaskSync;

function syncDocumentTitle() {
    if (typeof document === 'undefined') return;
    const trText = (text, ...args) => (typeof formatConcurrencyText === 'function'
        ? formatConcurrencyText(text, ...args)
        : (window.AIVideoNoteI18n?.translate?.(text) || text));
    const baseTitle = window.AIVideoNoteI18n?.translate?.('AI Video Note - 本地视频笔记') || 'AI Video Note - 本地视频笔记';
    if (typeof window !== 'undefined' && window.hasPendingTranscriptReview?.()) {
        document.title = `${trText('【待核对字幕】')}${baseTitle}`;
        return;
    }
    const count = typeof activeTaskCount === 'function' ? activeTaskCount() : 0;
    const limit = Math.max(1, typeof maxConcurrentTasks !== 'undefined' ? (Number(maxConcurrentTasks) || 3) : 3);
    if (count > 0) {
        document.title = `${trText('（正在处理 {0}/{1}）', count, limit)}${baseTitle}`;
        return;
    }
    document.title = baseTitle;
}
if (typeof window !== 'undefined') window.syncDocumentTitle = syncDocumentTitle;

function updateClearVideoUrlButton() {
    const btn = byId('clearVideoUrlBtn');
    const input = byId('videoUrl');
    if (!btn || !input) return;
    btn.hidden = isLocalSource() || !input.value.trim();
    const limitReached = typeof atConcurrentTaskLimit === 'function' && atConcurrentTaskLimit();
    btn.disabled = Boolean((typeof isSubmitting !== 'undefined' && isSubmitting) || limitReached);
}

function clearVideoUrlForNextTask(event) {
    event?.preventDefault?.();
    const input = byId('videoUrl');
    if (!input) return;
    input.value = '';
    sourceDraftDirty = true;
    biliPagesToken += 1;
    window.clearTimeout(biliPagesDebounce);
    hideBiliPagesPanel();
    resetSubmitLabel(true);
    updateBiliHint();
    updateClearVideoUrlButton();
    input.focus?.();
}

function renderActiveTasksBadge() {
    syncDocumentTitle();
    const badge = byId('activeTasksBadge');
    if (!badge) return;
    const count = activeTaskCount();
    const limit = Math.max(1, Number(maxConcurrentTasks) || DEFAULT_MAX_CONCURRENT_TASKS);
    badge.hidden = count <= 0;
    badge.textContent = count > 0 ? formatConcurrencyText('正在处理 {0}/{1}', count, limit) : '';
}

function syncCurrentRecentTaskHighlight() {
    recentTaskRows.forEach((entry, id) => {
        entry.row?.classList?.toggle?.('is-current', Boolean(currentTaskId && id === currentTaskId));
    });
}

function recentTaskStatusInfo(task) {
    const reviewPending = task?.transcript_review?.status === 'pending'
        && ['processing', 'awaiting_agent'].includes(task?.status);
    if (reviewPending) {
        return { cls: 'review_pending', text: formatConcurrencyText('待确认字幕') };
    }
    const rawLabel = TASK_STATUS_LABELS[task?.status] || task?.step_name || '未知';
    const baseLabel = window.AIVideoNoteI18n?.translate?.(rawLabel) || rawLabel;
    const progress = Number(task?.progress);
    if (task?.status === 'processing' && Number.isFinite(progress) && progress > 0 && progress < 100) {
        return { cls: task.status || '', text: `${baseLabel} ${Math.round(progress)}%` };
    }
    return { cls: task?.status || '', text: baseLabel };
}

function applyRecentTaskStatus(statusEl, task) {
    if (!statusEl) return;
    const info = recentTaskStatusInfo(task);
    statusEl.className = `recent-task-status ${info.cls}`.trim();
    statusEl.textContent = info.text;
}

function updateLiveHistoryRows(activeRows) {
    const now = Date.now() / 1000;
    const byIdMap = new Map((activeRows || []).map(item => [item.task_id, {...item, _syncedAt: item._syncedAt ?? now}]));
    if (Array.isArray(historyItems) && historyItems.length) {
        historyItems = historyItems.map(item => {
            const live = byIdMap.get(item?.task_id);
            return live ? {...item, ...live} : item;
        });
    }
    recentTaskRows.forEach((entry, taskId) => {
        const live = byIdMap.get(taskId);
        if (!live) return;
        entry.task = {...entry.task, ...live};
        entry.meta.textContent = recentTaskMetaText(entry.task, now);
        applyRecentTaskStatus(entry.status, entry.task);
        if (entry.cancelBtn) {
            const cancelling = entry.task.status === 'cancelling'
                || (typeof backgroundCancellingIds !== 'undefined' && backgroundCancellingIds.has(taskId))
                || (typeof cancellationTaskId !== 'undefined' && cancellationTaskId === taskId);
            entry.cancelBtn.disabled = Boolean(cancelling);
        }
    });
    armRecentTasksElapsedTicker();
    syncRecentTaskListHeight();
}

function reconcileActiveTasksFromHistory(tasks, options = {}) {
    const rows = Array.isArray(tasks) ? tasks : [];
    const prevActiveSize = activeTasksMap.size;
    const liveIds = new Set();
    for (const task of rows) {
        if (!task?.task_id) continue;
        if (isLiveTaskStatus(task.status)) {
            liveIds.add(task.task_id);
            const prev = activeTasksMap.get(task.task_id) || {};
            activeTasksMap.set(task.task_id, {...prev, ...task});
            backgroundTaskSnapshot.set(task.task_id, {
                status: task.status,
                reviewStatus: task.transcript_review?.status || '',
                title: task.title || task.video_title || task.task_id
            });
        } else {
            activeTasksMap.delete(task.task_id);
            backgroundTaskSnapshot.delete(task.task_id);
            window.clearTranscriptReviewTask?.(task.task_id);
        }
    }
    if (options.authoritative) {
        for (const existingId of Array.from(activeTasksMap.keys())) {
            if (!liveIds.has(existingId)) {
                activeTasksMap.delete(existingId);
                backgroundTaskSnapshot.delete(existingId);
            }
        }
    }
    if (prevActiveSize > 0 || activeTasksMap.size > 0) {
        syncConcurrencyControls();
        if (!isSubmitting) resetSubmitLabel();
    }
    renderActiveTasksBadge();
    window.syncTranscriptReviewBatch?.(rows, { prune: Boolean(options.authoritative) });
    if (hasAnyActiveTask()) {
        if (backgroundTaskSyncTimer === null && !backgroundTaskSyncBusy) scheduleBackgroundTaskSync();
    } else {
        stopBackgroundTaskSync();
    }
}

async function syncActiveTasks() {
    if (backgroundTaskSyncBusy) return;
    backgroundTaskSyncBusy = true;
    let staleResync = false;
    const startEpoch = typeof activeTasksMutationEpoch !== 'undefined' ? activeTasksMutationEpoch : 0;
    try {
        const response = await fetchWithTimeout(`${API_BASE}/tasks?status=active&limit=20`, {cache: 'no-store'}, 15000);
        const data = await readResponse(response, '同步运行中任务失败');
        if (data.max_concurrent_tasks !== undefined) setMaxConcurrentTasks(data.max_concurrent_tasks);
        if (typeof activeTasksMutationEpoch !== 'undefined' && activeTasksMutationEpoch !== startEpoch) {
            staleResync = true;
            return;
        }
        const syncedNow = Date.now() / 1000;
        const activeRows = (Array.isArray(data.tasks) ? data.tasks : []).map(task => ({...task, _syncedAt: syncedNow}));
        const activeById = new Map(activeRows.map(item => [item.task_id, item]));
        const finishedItems = [];
        let changed = false;

        for (const [prevId, prevInfo] of backgroundTaskSnapshot.entries()) {
            if (!activeById.has(prevId)) {
                finishedItems.push({task_id: prevId, ...prevInfo});
                changed = true;
            }
        }
        for (const task of activeRows) {
            const prev = backgroundTaskSnapshot.get(task.task_id);
            const reviewStatus = task.transcript_review?.status || '';
            if (!prev || prev.status !== task.status || prev.reviewStatus !== reviewStatus) {
                changed = true;
            }
        }

        backgroundTaskSnapshot = new Map(activeRows.map(task => [task.task_id, {
            status: task.status,
            reviewStatus: task.transcript_review?.status || '',
            title: task.title || task.video_title || task.task_id
        }]));

        // Server rows are compact (no source_url / filename): keep what this tab recorded at
        // submission time, otherwise the duplicate-submission guard forgets the source.
        const previousRows = new Map(activeTasksMap);
        activeTasksMap.clear();
        activeRows.forEach(task => {
            if (task?.task_id && isLiveTaskStatus(task.status)) {
                activeTasksMap.set(task.task_id, {...(previousRows.get(task.task_id) || {}), ...task});
            }
        });
        syncConcurrencyControls();
        if (!isSubmitting) resetSubmitLabel();
        renderActiveTasksBadge();
        updateLiveHistoryRows(activeRows);
        window.syncTranscriptReviewBatch?.(activeRows, { prune: true });

        if (changed) await loadRecentTasks(true);

        backgroundTaskSyncErrors = 0;
        for (const finished of finishedItems) {
            if (finished.task_id === currentTaskId) {
                if (typeof schedulePoll === 'function') schedulePoll(currentTaskId, 0);
                continue;
            }
            let latest = historyItems.find(item => item.task_id === finished.task_id);
            if (!latest) {
                try {
                    const detailResp = await fetchWithTimeout(`${API_BASE}/task/${encodeURIComponent(finished.task_id)}`, {cache: 'no-store'}, 10000);
                    if (detailResp?.ok) latest = await detailResp.json();
                } catch { /* ignore fallback lookup failure */ }
            }
            const title = latest?.title || latest?.result?.title || finished.title || finished.task_id;
            if (latest?.status === 'completed') {
                showToast(formatConcurrencyText('后台任务已完成：{0}', title), 'success');
            } else if (latest?.status === 'failed') {
                showToast(formatConcurrencyText('后台任务未完成：{0}', title), 'warning');
            }
        }
    } catch {
        backgroundTaskSyncErrors += 1;
    } finally {
        backgroundTaskSyncBusy = false;
        if (staleResync) {
            scheduleBackgroundTaskSync(300);
        } else if (hasAnyActiveTask() && backgroundTaskSyncErrors < MAX_BACKGROUND_SYNC_ERRORS) {
            scheduleBackgroundTaskSync();
        } else {
            stopBackgroundTaskSync();
        }
    }
}

function recentTaskMetaText(task, nowSeconds) {
    const created = formatTaskDate(task.created_at);
    if (NO_ELAPSED_TASK_STATUSES.includes(task.status)) return created;
    const live = LIVE_TASK_STATUSES.includes(task.status);
    const base = Number(task.elapsed_seconds) || 0;
    const syncedAt = Number.isFinite(Number(task?._syncedAt)) ? Number(task._syncedAt) : recentTasksSyncedAt;
    const elapsed = formatElapsedCompact(live ? base + Math.max(0, nowSeconds - syncedAt) : base);
    if (!elapsed) return created;
    return [created, `${live ? '已用时' : '共耗时'} ${elapsed}`].filter(Boolean).join(' · ');
}

function armRecentTasksElapsedTicker() {
    const hasLive = Array.from(recentTaskRows.values()).some(
        (row) => LIVE_TASK_STATUSES.includes(row.task.status)
    );
    if (!hasLive) {
        if (recentTasksElapsedTimer !== null) window.clearInterval(recentTasksElapsedTimer);
        recentTasksElapsedTimer = null;
        return;
    }
    if (recentTasksElapsedTimer !== null) return;
    recentTasksElapsedTimer = window.setInterval(() => {
        const now = Date.now() / 1000;
        recentTaskRows.forEach((row) => {
            row.meta.textContent = recentTaskMetaText(row.task, now);
        });
    }, 1000);
}

let historyItems = [];
let historyNextOffset = 0;
let historyHasMore = false;
let historyRequestSequence = 0;
let historyLoading = false;
let historySearchTimer = null;

function changeHistoryFilters() {
    window.clearTimeout(historySearchTimer);
    selectedRecentTaskIds.clear();
    return loadRecentTasks(false);
}

async function loadRecentTasks(silent = false, append = false) {
    if (append && (historyLoading || !historyHasMore)) return;
    const sequence = ++historyRequestSequence;
    historyLoading = true;
    byId('refreshRecentTasksBtn').disabled = true;
    byId('loadMoreHistoryBtn').disabled = true;
    const fields = {q: byId('historySearch')?.value || '', status: byId('historyStatus')?.value || '',
        output: byId('historyOutput')?.value || '', start_date: byId('historyStartDate')?.value || '',
        end_date: byId('historyEndDate')?.value || '', utc_offset: -new Date().getTimezoneOffset(),
        offset: append ? historyNextOffset : 0, limit: 20};
    const query = Object.entries(fields).map(([key,value])=>`${key}=${encodeURIComponent(value)}`).join('&');
    try {
        const response = await fetch(`${API_BASE}/tasks?${query}`, {cache: 'no-store'});
        const data = await readResponse(response, '读取最近任务失败');
        if (sequence !== historyRequestSequence) return;
        backgroundTaskSyncErrors = 0;
        if (data.max_concurrent_tasks !== undefined && typeof setMaxConcurrentTasks === 'function') {
            setMaxConcurrentTasks(data.max_concurrent_tasks);
        }
        const syncedNow = Date.now() / 1000;
        const page = (Array.isArray(data.tasks) ? data.tasks : []).map(task => ({...task, _syncedAt: syncedNow}));
        if (append) {
            historyItems = historyItems.map(task => {
                if (!LIVE_TASK_STATUSES.includes(task.status)) return task;
                const syncedAt = Number.isFinite(Number(task?._syncedAt)) ? Number(task._syncedAt) : recentTasksSyncedAt;
                const elapsed = Math.max(0, syncedNow - syncedAt);
                return {...task, elapsed_seconds: (Number(task.elapsed_seconds) || 0) + elapsed, _syncedAt: syncedNow};
            });
        }
        historyItems = append ? Array.from(new Map([...historyItems, ...page].map(task=>[task.task_id,task])).values()) : page;
        historyHasMore = data.has_more === true;
        historyNextOffset = Number(data.next_offset) || historyItems.length;
        const unfilteredTop = !append && !fields.q && !fields.status && !fields.output && !fields.start_date && !fields.end_date && !historyHasMore;
        if (typeof reconcileActiveTasksFromHistory === 'function') {
            reconcileActiveTasksFromHistory(page, { authoritative: unfilteredTop });
        }
        renderRecentTasks(historyItems);
        byId('historyCount').textContent = `已显示 ${historyItems.length} / 共 ${data.total ?? historyItems.length} 条`;
        byId('loadMoreHistoryBtn').hidden = !historyHasMore;
        byId('historyEmpty').hidden = historyItems.length !== 0;
    } catch (error) {
        if (sequence === historyRequestSequence && !silent) showToast(error.message, 'error');
    } finally {
        if (sequence === historyRequestSequence) {
            historyLoading = false;
            byId('refreshRecentTasksBtn').disabled = false;
            byId('loadMoreHistoryBtn').disabled = false;
        }
    }
}


function renderRecentTasks(tasks) {
    window.AIVideoNoteMotion?.prepareTasks(tasks);
    const panel = byId('recentTasksPanel');
    const list = byId('recentTaskList');
    list.replaceChildren();
    panel.hidden = false;
    recentTasksSyncedAt = Date.now() / 1000;
    recentTaskRows = new Map();
    deletableRecentTaskIds = tasks.filter(task => DELETABLE_TASK_STATUSES.includes(task.status)).map(task => task.task_id);
    for (const id of selectedRecentTaskIds) if (!deletableRecentTaskIds.includes(id)) selectedRecentTaskIds.delete(id);
    tasks.forEach((rawTask, index) => {
        const liveTask = typeof activeTasksMap !== 'undefined' ? activeTasksMap.get(rawTask.task_id) : null;
        const task = liveTask ? {...rawTask, ...liveTask} : rawTask;
        const row = document.createElement('div');
        row.className = 'recent-task-row';
        if (currentTaskId && task.task_id === currentTaskId) row.classList?.add?.('is-current');
        const select = document.createElement('input');
        select.type = 'checkbox';
        select.dataset.selectTaskId = task.task_id;
        select.checked = selectedRecentTaskIds.has(task.task_id);
        select.disabled = historyDeletionBusy || !DELETABLE_TASK_STATUSES.includes(task.status);
        select.setAttribute('aria-label', `选择任务：${task.title || task.task_id}`);
        row.append(select);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'recent-task-item';
        button.dataset.taskId = task.task_id;

        const title = document.createElement('strong');
        if (task.output === 'transcript') {
            // 标签放最前：长标题被省略号截断时，仍能看出这是一条字幕稿
            const kind = document.createElement('span');
            kind.className = 'recent-task-kind';
            kind.textContent = window.AIVideoNoteI18n?.translate?.('转录') || '转录';
            title.append(kind);
        }
        title.append(task.title || window.AIVideoNoteI18n?.translate?.('未命名任务') || '未命名任务');
        const meta = document.createElement('span');
        meta.textContent = recentTaskMetaText(task, recentTasksSyncedAt);
        const status = document.createElement('em');
        if (typeof applyRecentTaskStatus === 'function') {
            applyRecentTaskStatus(status, task);
        } else {
            status.className = `recent-task-status ${task.status || ''}`;
            status.textContent = TASK_STATUS_LABELS[task.status] || task.step_name || '未知';
        }
        const text = document.createElement('span');
        text.className = 'recent-task-text';
        text.append(title, meta);
        button.append(text, status);
        row.append(button);
        let cancelButton = null;
        // 排队中/处理中只能取消（后端拒绝删除运行中的任务）；未开始的任务可以直接删掉，
        // 否则上传后放弃的孤儿任务会永久占着最近任务列表
        if (DELETABLE_TASK_STATUSES.includes(task.status)) {
            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.disabled = historyDeletionBusy;
            deleteButton.className = 'recent-task-delete';
            deleteButton.dataset.deleteTaskId = task.task_id;
            const statusLabel = `${TASK_STATUS_LABELS[task.status] || ''}任务`;
            deleteButton.title = `删除${statusLabel}`;
            deleteButton.setAttribute('aria-label', `删除${statusLabel}：${task.title || '未命名任务'}`);
            deleteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 10v6m4-6v6"/></svg>';
            row.append(deleteButton);
        } else if (['queued', 'processing', 'awaiting_agent', 'cancelling'].includes(task.status)) {
            cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            const cancelling = task.status === 'cancelling'
                || (typeof backgroundCancellingIds !== 'undefined' && backgroundCancellingIds.has(task.task_id))
                || (typeof cancellationTaskId !== 'undefined' && cancellationTaskId === task.task_id);
            cancelButton.disabled = Boolean(cancelling);
            cancelButton.className = 'recent-task-cancel';
            cancelButton.dataset.cancelTaskId = task.task_id;
            const cancelTitle = typeof formatConcurrencyText === 'function'
                ? formatConcurrencyText('取消运行中的任务')
                : '取消运行中的任务';
            cancelButton.title = cancelTitle;
            cancelButton.setAttribute('aria-label', `${cancelTitle}：${task.title || '未命名任务'}`);
            cancelButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 9h6v6H9z"/></svg>';
            row.append(cancelButton);
        }
        recentTaskRows.set(task.task_id, { row, meta, status, cancelBtn: cancelButton, task });
        window.AIVideoNoteMotion?.decorateTask(row, status, task, index);
        list.append(row);
    });
    syncRecentSelection();
    if (typeof syncCurrentRecentTaskHighlight === 'function') syncCurrentRecentTaskHighlight();
    if (typeof renderActiveTasksBadge === 'function') renderActiveTasksBadge();
    armRecentTasksElapsedTicker();
    syncRecentTaskListHeight();
}

function syncRecentTaskListHeight() {
    const list = byId('recentTaskList');
    if (!list?.style) return;
    const rows = Array.from(list.children || []).filter(el => el?.classList?.contains?.('recent-task-row')
        || String(el?.className || '').split(/\s+/).includes('recent-task-row'));
    if (!rows.length || typeof rows[0]?.getBoundingClientRect !== 'function') {
        list.style.removeProperty?.('--recent-task-list-max-height');
        return;
    }
    if (rows.length <= 3) {
        // Keep 1-3 rows unclipped even under fractional DPI scaling.
        list.style.setProperty?.('--recent-task-list-max-height', 'none');
        return;
    }
    const borderTop = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? (parseFloat(window.getComputedStyle(list).borderTopWidth) || 0)
        : 1;
    const threeRowsHeight = rows.slice(0, 3).reduce((sum, row) => sum + (row.getBoundingClientRect().height || 0), 0);
    if (threeRowsHeight > 0) {
        const nextValue = `${Math.ceil(borderTop + threeRowsHeight)}px`;
        if (list.style.getPropertyValue?.('--recent-task-list-max-height') !== nextValue) {
            list.style.setProperty?.('--recent-task-list-max-height', nextValue);
        }
    }
}

function syncRecentSelection() {
    const count = selectedRecentTaskIds.size;
    byId('deleteSelectedTasksBtn').textContent = `删除所选（${count}）`;
    byId('deleteSelectedTasksBtn').disabled = historyDeletionBusy || !count;
    const all = byId('selectAllRecentTasks');
    all.disabled = historyDeletionBusy || !deletableRecentTaskIds.length;
    all.checked = !!count && count === deletableRecentTaskIds.length;
    all.indeterminate = count > 0 && count < deletableRecentTaskIds.length;
    document.querySelectorAll('[data-select-task-id]').forEach(input => {
        input.checked = selectedRecentTaskIds.has(input.dataset.selectTaskId);
        input.disabled = historyDeletionBusy || !deletableRecentTaskIds.includes(input.dataset.selectTaskId);
    });
}

async function deleteStoppedTask(taskId) { await deleteRecentTaskIds([taskId]); }

async function deleteRecentTaskIds(ids) {
    if (historyDeletionBusy || !ids.length) return;
    if (!window.confirm(`确定删除 ${ids.length} 个任务及其保存文件吗？将清理任务音频、字幕、截图、关联的下载视频、归档笔记及此任务生成的 Obsidian 笔记与图片，删除后无法恢复。共享视频也会删除，其他历史任务需要时将重新下载；浏览器另存的副本需手动删除。`)) return;
    historyDeletionBusy = true;
    syncRecentSelection();
    try {
        const response = await fetch(`${API_BASE}/tasks/delete`, {
            method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({task_ids: ids})
        });
        const data = await readResponse(response, '删除任务失败');
        for (const id of data.deleted || []) selectedRecentTaskIds.delete(id);
        if ((data.deleted || []).includes(currentTaskId)) {
            resetTaskView();
            byId('progressArea').hidden = true;
            byId('resultArea').hidden = true;
        }
        const failures = data.failed || [];
        showToast(failures.length ? `已删除 ${(data.deleted || []).length} 个；${failures.length} 个未删除：${failures.map(item => item.error).join('；')}` : `已删除 ${(data.deleted || []).length} 个任务及保存文件`, failures.length ? 'warning' : 'success');
    } catch (error) { showToast(`删除失败：${error.message}`, 'error'); }
    finally {
        historyDeletionBusy = false;
        await loadRecentTasks(true);
        syncRecentSelection();
    }
}

function formatTaskDate(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).format(date);
}

function formatElapsedCompact(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    if (!total) return '';
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours) return `${hours}时${minutes}分`;
    if (minutes) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
}

let recentTaskRequestSequence = 0;
async function openRecentTask(taskId) {
    const requestSequence = ++recentTaskRequestSequence;
    const viewSequence = taskViewSequence;
    let selectedView = viewSequence;
    try {
        const response = await fetch(`${API_BASE}/task/${encodeURIComponent(taskId)}`, {
            cache: 'no-store'
        });
        const task = await readResponse(response, '读取任务失败');
        if (requestSequence !== recentTaskRequestSequence || viewSequence !== taskViewSequence) return;
        const liveSelected = typeof isLiveTaskStatus === 'function'
            ? isLiveTaskStatus(task.status)
            : ['pending', 'queued', 'processing', 'cancelling', 'awaiting_agent'].includes(task.status);
        const keepPendingDraft = Boolean(
            liveSelected
            && ((typeof sourceDraftDirty !== 'undefined' && sourceDraftDirty) || byId('localFile')?.files?.length)
        );
        resetTaskView();
        selectedView = taskViewSequence;
        currentTaskId = taskId;
        if (typeof upsertActiveTaskState === 'function') upsertActiveTaskState(taskId, task);
        if (typeof syncCurrentRecentTaskHighlight === 'function') syncCurrentRecentTaskHighlight();
        if (!keepPendingDraft) {
            sourceTaskId = taskId;
            sourceFilename = task.source_url ? '' : (task.uploaded_filename || '');
            byId('localFile').value = '';
            sourceDraftDirty = false;
            if (task.generation_mode === "agent") {
                byId("generationMode").value = "agent";
                updateGenerationSettings();
                if (task.note_format) byId("formatSelect").value = task.note_format;
            }
            if (task.source_url) {
                byId('sourceType').value = 'url';
                byId('videoUrl').value = task.source_url;
            } else if (task.uploaded_filename) {
                const filename = task.uploaded_filename || '';
                byId('sourceType').value = /\.(srt|vtt)$/i.test(filename) ? 'subtitle'
                    : /\.(mp3|m4a|wav|flac|aac|ogg|opus|wma)$/i.test(filename) ? 'audio' : 'local';
            }
            toggleSourceType();
            toggleScreenshotSettings();
            updateObsidianSettings();
            toggleImageLayout();
        }
        updateProgress(task.progress || 0);
        updateStep(task.step || 0);
        setTranscriptTaskView(task.output === 'transcript');
        renderTaskAdvisory(task.advisory, task.screenshot_warning);
        renderAgentRunInfo(task.agent_runtime);
        if (Array.isArray(task.logs)) updateLogs(task.logs);

        if (task.status === 'completed') {
            if (byId('agentResultPanel')) byId('agentResultPanel').hidden = !task.agent_runtime;
            if (task.agent_runtime) showAgentRunSummary(task);
            await completeTask(task.result, task.elapsed_seconds, task.download_name);
            if (requestSequence !== recentTaskRequestSequence || taskId !== currentTaskId || selectedView !== taskViewSequence) return;
        } else if (window.syncTranscriptReview?.(taskId, task)) {
            startElapsedTimer(task.elapsed_seconds);
            if (typeof window.getPendingTranscriptReviewTaskId === 'function'
                && window.getPendingTranscriptReviewTaskId() === taskId) {
                window.openTranscriptReview?.();
            }
            schedulePoll(taskId);
            if (typeof scheduleBackgroundTaskSync === 'function') scheduleBackgroundTaskSync();
        } else if (task.status === 'awaiting_agent') {
            if (task.agent_auto_running) startElapsedTimer(task.elapsed_seconds);
            else stopElapsedTimer(task.elapsed_seconds);
            showAgentWaiting(task);
            schedulePoll(taskId, 0);
            if (typeof scheduleBackgroundTaskSync === 'function') scheduleBackgroundTaskSync();
        } else if (['pending', 'queued', 'processing', 'cancelling'].includes(task.status)) {
            setTaskActive(true);
            startElapsedTimer(task.elapsed_seconds);
            setTaskState('processing', TASK_STATUS_LABELS[task.status]);
            byId('networkState').textContent = task.status === 'cancelling'
                ? '等待当前步骤停止'
                : '已连接到运行任务';
            schedulePoll(taskId, 0);
            if (typeof scheduleBackgroundTaskSync === 'function') scheduleBackgroundTaskSync();
        } else {
            showStoppedTask(task);
        }
        window.syncTranscriptReviewNotice?.();
        byId('progressArea').scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'start' });
    } catch (error) {
        if (requestSequence !== recentTaskRequestSequence || selectedView !== taskViewSequence) return;
        showToast(error.message, 'error');
        loadRecentTasks(true);
    }
}

function showStoppedTask(task) {
    stopElapsedTimer(task.elapsed_seconds);
    setTaskActive(false);
    const cancelled = task.status === 'cancelled';
    setTaskState(cancelled ? 'cancelled' : 'failed', TASK_STATUS_LABELS[task.status] || '已停止');
    byId('taskError').hidden = false;
    byId('taskErrorMessage').textContent = task.error || (cancelled
        ? '任务已取消；可以复用已有中间文件重新生成。'
        : '任务未完成；可以从已有中间文件继续。');
    byId('restartBtn').disabled = false;
    byId('networkState').textContent = '历史任务';
    if (typeof atConcurrentTaskLimit === 'function' && atConcurrentTaskLimit()) {
        resetSubmitLabel();
    } else if (!isSubmitting) {
        setSubmitButton(false, '继续生成');
    }
}

function isLocalSource() { return ['local', 'audio', 'subtitle'].includes(byId('sourceType').value); }

function toggleSourceType() {
    const sourceType = byId('sourceType').value;
    byId('localFile').accept = sourceType === 'subtitle' ? '.srt,.vtt' :
        sourceType === 'audio' ? 'audio/*,.mp3,.m4a,.wav,.flac,.aac,.ogg,.opus,.wma' : 'video/*,audio/*';
    const isLocal = isLocalSource();
    byId('urlField').hidden = isLocal;
    byId('fileField').hidden = !isLocal;
    updateFileInfo();
    updateBiliHint();
    if (isLocal) {
        hideBiliPagesPanel();
    } else {
        scheduleBiliPagesPreview();
    }
    updateClearVideoUrlButton();
}

// ---- 输出类型：生成笔记 / 仅转录字幕 ----
// 仅转录仍提交到 /api/summarize + output=transcript，而不是 /api/transcribe：
// 后者是 agent 取原料的路线，任务不进网页端「最近任务」。
function selectedOutputMode() {
    return document.querySelector?.('input[name="outputMode"]:checked')?.value || 'note';
}

function isTranscriptMode() {
    return selectedOutputMode() === 'transcript';
}

function selectedNoteFormat() {
    return byId('formatSelect').value || 'markdown';
}

function isObsidianNote() {
    return !isTranscriptMode() && selectedNoteFormat() === 'obsidian';
}

function handleNoteFormatChange() {
    applyOutputMode();
    persistGlobals();
}

function handleOutputModeChange() {
    // Native grid interpolation shares one layout update; no cloned panels,
    // crossfades, or competing requestAnimationFrame loops.
    applyOutputMode();
    persistGlobals();
}

// 程序化切换输出类型（例如从字幕稿转去生成笔记），保持界面与偏好和单选一致
function setOutputMode(mode) {
    const input = document.querySelector(`input[name="outputMode"][value="${mode}"]`);
    if (!input || input.checked) return;
    input.checked = true;
    window.AIVideoNoteMotion?.cancelPanel(byId('sourceModeContent'));
    applyOutputMode();
    persistGlobals();
}

function normalizeAiCommentaryPosition(position, legacyEnabled = false) {
    if (['none', 'start', 'end'].includes(position)) return position;
    return legacyEnabled === true || legacyEnabled === 'true' ? 'end' : 'none';
}

function selectedAiCommentaryPosition() {
    return normalizeAiCommentaryPosition(byId('aiCommentary').value);
}

function updateSummaryStyleHint() {
    const hints = {
        faithful: '按主题整理原视频的要点、例子与细节，去掉口头重复；不承诺逐字记录。',
        concise: '适合先快速了解视频，提炼主要观点与结论，省略大量细节。',
        detailed: '先整理视频内容，再单独追加 AI 点评；点评属于模型判断，不代表视频原话。',
        learning: '适合课程与自学：以文字讲清概念、原理和例子，再附复习问题；图片辅助理解。',
        tutorial: '适合跟着操作：用文字说明每步怎么做、参数、结果及注意事项；图片辅助对照。',
        cards: '适合积累知识：把概念、结论和方法拆成可独立阅读的小卡片。',
        outline: '适合梳理结构：输出 Markdown 层级大纲，展现主题及其分支关系。',
        meeting: '适合会议和讨论：提取议题、明确结论及待办，不编造负责人和日期。'
    };
    byId('summaryStyleHint').textContent = (hints[byId('summaryStyle').value] || hints.faithful) + ' 图片数量由配图设置独立控制，风格不决定是否有图。';
}

function updateGenerationSettings() {
    const agent = isAgentMode();
    const exportPrompt = byId('exportAgentPromptBtn');
    if (exportPrompt) exportPrompt.hidden = !agent || isTranscriptMode();
    if (byId('reasoningEffortField')) byId('reasoningEffortField').hidden = agent;
    for (const id of ['apiModelSettings', 'apiConnectionSettings']) {
        const element = byId(id);
        if (element) element.hidden = agent;
    }
    const group = byId('agentExecutionSettings');
    if (group) group.hidden = !agent;
    const executionHint = byId('agentExecutionHint');
    if (executionHint) executionHint.textContent = byId('agentExecution')?.value === 'auto'
        ? '在网页选择参数、提交素材并下载笔记，软件自动调用 agent 客户端。使用前需启动所选客户端并完成登录，可以挂在后台；无需在 agent 中对话，也无需连接 MCP。'
        : '在 Agent 聊天中发送视频链接；接入方法见下方「Agent 聊天接入」。';
    const cli = byId('agentCliSettings');
    if (cli) cli.hidden = byId('agentExecution')?.value !== 'auto';
    const custom = byId('agentCommandField');
    if (custom) custom.hidden = byId('agentProvider')?.value !== 'custom';
    const modelSettings = byId('agentModelSettings');
    if (modelSettings) modelSettings.hidden = false;
    if (byId('agentEffortField')) byId('agentEffortField').hidden = byId('agentProvider')?.value !== 'codex';
    const connection = byId('agentChatConnectionSection');
    if (connection) {
        connection.hidden = !agent || byId('agentExecution')?.value === 'auto';
        connection.open = agent && !connection.hidden;
    }
}

function applyOutputMode() {
    updateGenerationSettings();
    const transcript = isTranscriptMode();
    for (const id of ['sidebarNoteSettings', 'sourceNoteSettings', 'sidebarScreenshotSettings']) {
        const region = byId(id);
        if (region) region.inert = transcript;
    }
    toggleScreenshotSettings();
    updateObsidianSettings();
    if (byId('reasoningEffortField')) byId('reasoningEffortField').hidden = isAgentMode();
    const hint = byId('outputModeHint');
    if (hint) {
        // Preserve natural text height while its wrapper opens and closes.
        const hintRegion = byId('transcriptModeHintRegion');
        if (hintRegion) hintRegion.inert = !transcript;
        const reviewEnabled = isTranscriptReviewEnabledFor('transcript');
        hint.textContent = reviewEnabled
            ? '仅转录字幕：识别后会调用 AI 校对，模型与接入方式可在左侧「AI接入设置」配置。需要人工核对时，确认疑点后再导出带时间轴的字幕。'
            : '仅转录字幕：已关闭字幕模式 AI 核对，识别完成后将直接导出带时间轴的字幕，无需调用模型或填写 API Key。';
    }
    toggleImageLayout();
    toggleScreenshotSettings();
    resetSubmitLabel();
}

let obsidianConfigRequest = '';
let obsidianConfigTimer;

function updateObsidianSettings() {
    const visible = selectedNoteFormat() === "obsidian";
    byId("noteSaveSettings").hidden = visible;
    byId('obsidianSettings').hidden = !visible;
    const followConfig = byId('obsidianFollowConfig').checked;
    byId('obsidianManualConfig').hidden = followConfig;
    const vault = byId('obsidianVault').value.trim();
    const noteFolder = byId('obsidianNoteFolder').value.trim();
    const preview = byId('obsidianPathPreview');
    preview.hidden = !vault;
    if (visible && followConfig && vault) {
        const body = JSON.stringify({vault, note_folder: noteFolder});
        if (body === obsidianConfigRequest) return;
        obsidianConfigRequest = body;
        preview.textContent = '正在读取 Obsidian 仓库设置…';
        clearTimeout(obsidianConfigTimer);
        // Compare the timer as well as the path, which may be entered again.
        const timer = setTimeout(async () => {
            try {
                const response = await fetchWithTimeout(`${API_BASE}/obsidian/detect-config`, {
                    method: 'POST', headers: {'Content-Type': 'application/json'}, body
                }, 5000);
                const config = await readResponse(response, '无法检测 Obsidian 仓库设置');
                if (timer !== obsidianConfigTimer) return;
                const syntax = config.use_markdown_links ? '标准 Markdown' : 'Wiki 双链';
                const format = {shortest: '最短路径', absolute: '仓库根目录路径', relative: '笔记目录相对路径'};
                const lines = [
                    '笔记保存位置：' + config.note_directory,
                    '图片保存位置：' + config.attachment_directory,
                    '图片链接：' + syntax + ' · ' + format[config.link_format]
                ];
                if (!config.config_loaded) lines.push('未读取到 app.json，使用 Obsidian 默认设置。');
                preview.textContent = lines.join('\n');
            } catch (error) {
                if (timer !== obsidianConfigTimer) return;
                obsidianConfigRequest = '';
                preview.textContent = error.message || '无法检测 Obsidian 仓库设置';
            }
        }, 300);
        obsidianConfigTimer = timer;
        return;
    }
    obsidianConfigRequest = '';
    clearTimeout(obsidianConfigTimer);
    obsidianConfigTimer = undefined;
    const mode = byId('obsidianAttachmentMode').value;
    const subfolder = mode === 'note_subfolder';
    byId('obsidianAttachmentFolderField').hidden = !subfolder && mode !== 'specified_folder';
    byId('obsidianAttachmentFolderLabel').textContent = subfolder ? '附件子文件夹' : '附件文件夹路径';
    byId('obsidianAttachmentFolderHint').textContent = subfolder
        ? '相对于笔记所在文件夹。' : '相对于仓库根目录。';
    const separator = vault.includes('\\') ? '\\' : '/';
    const join = (base, relative) => relative.trim()
        ? `${base.replace(/[\\/]+$/, '')}${separator}${relative.trim().replace(/[\\/]/g, separator)}` : base;
    const notes = join(vault, noteFolder);
    const images = mode === 'vault_root' ? vault : mode === 'note_folder' ? notes
        : join(subfolder ? notes : vault, byId('obsidianAttachmentFolder').value);
    preview.textContent = vault
        ? `笔记保存位置：${notes}\n图片保存位置：${images}` : '';
}

let biliHintDebounce = null;
let biliPromptDismissed = false;
let douyinLoginTimer = null;
let douyinCookies = null;

function isBilibiliUrl(value) {
    return /bilibili\.com|b23\.tv|BV[0-9A-Za-z]{10}/.test(value);
}

function isDouyinUrl(value) {
    return /(^|\.)douyin\.com|iesdouyin\.com/.test(value);
}

function hasBiliCredentials() {
    return Boolean(
        biliSavedLogin || byId('sessdata').value.trim()
        || byId('biliJct').value.trim()
        || byId('buvid3').value.trim()
    );
}

// ---- Whisper 未缓存确认的降噪逻辑 ----
// 1) 明显走平台字幕、用不到 Whisper 的提交不弹；
// 2) 已确认过一次下载的模型长期不再弹（localStorage 记忆；下拉框仍保留“未缓存”提示）。
function taskWillLikelyUseSubtitles(request) {
    if (!request || ['local', 'audio', 'subtitle'].includes(request.sourceType)) return false;
    if (isBilibiliUrl(request.videoUrl) && hasBiliCredentials()) return true;
    if (isDouyinUrl(request.videoUrl) && douyinCookies) return true;
    return false;
}

function whisperDownloadConfirmed(modelId) {
    return prefs.confirmations.whisper_download[modelId] === true;
}

function rememberWhisperDownloadConfirm(modelId) {
    prefs.confirmations.whisper_download[modelId] = true;
    persistPrefs();
}

function updateBiliHint(forceShow = false) {
    const value = byId('videoUrl').value.trim();
    const notLocal = !isLocalSource();
    const isBili = notLocal && isBilibiliUrl(value);
    const isDouyin = notLocal && isDouyinUrl(value);
    const hint = byId('biliHint');
    const actions = byId('biliHintActions');
    const biliScanButton = byId('biliHintScanBtn');
    const biliManualButton = byId('biliHintManualBtn');
    // 兼容旧版缓存的 HTML：提示条元素缺失时静默跳过，不影响其他功能
    if (!hint || !actions || !biliScanButton || !biliManualButton) return;
    const douyinButton = byId('douyinLoginBtn');
    const douyinStatus = byId('douyinLoginStatus');
    if (douyinButton) douyinButton.hidden = true;
    if (douyinStatus) douyinStatus.textContent = '';
    if (forceShow || (isBili && !hasBiliCredentials() && !biliPromptDismissed)) {
        byId('biliHintTitle').textContent = '检测到 B 站链接';
        byId('biliHintDesc').textContent = '填写访问凭据可优先使用 AI 字幕，无需等待本地转写。';
        actions.hidden = false;
        biliScanButton.hidden = false;
        biliManualButton.hidden = false;
        hint.hidden = false;
    } else if (forceShow || (isDouyin && !biliPromptDismissed)) {
        byId('biliHintTitle').textContent = '检测到抖音链接';
        byId('biliHintDesc').textContent = '先尝试直接解析；如果需要验证，可在本机浏览器完成后重试。';
        actions.hidden = false;
        biliScanButton.hidden = true;
        biliManualButton.hidden = true;
        if (douyinButton) douyinButton.hidden = false;
        hint.hidden = false;
    } else {
        hint.hidden = true;
    }
}

function revealBiliCredentials() {
    updateBiliHint(true);
    const section = byId('credentialsSection');
    section.open = true;
    const manual = section.querySelector('.credential-manual');
    if (manual) manual.open = true;
    section.scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'nearest' });
    byId('sessdata').focus();
}

function dismissBiliHint() {
    biliPromptDismissed = true;
    updateBiliHint();
}

// ---- B 站分 P 勾选面板 ----
// 多分 P 链接在提交前显式决定转写范围：**默认一个都不勾**，要用户主动勾。
// 42 P 的课误点「开始生成」就是几十小时的转写，代价远大于多点几下。
// 只有链接里已经表达过意图时才预勾（?p=N 勾该 P）。勾选结果总是随请求下发
// bilibili_pages（全选也下发），否则「URL 带 ?p=N + 勾了全部」会落回只转该 P。
// 预览是尽力而为：接口失败就藏面板，提交行为退回原来的 URL 规则。
let biliPagesDebounce = null;
let biliPagesToken = 0;
let biliPagesCurrent = null; // { url, payload }
const biliPagesCache = new Map();

function scheduleBiliPagesPreview() {
    window.clearTimeout(biliPagesDebounce);
    biliPagesDebounce = window.setTimeout(loadBiliPagesPanel, 500);
}

async function loadBiliPagesPanel() {
    window.clearTimeout(biliPagesDebounce);
    biliPagesDebounce = null;
    const notLocal = !isLocalSource();
    const normalized = notLocal ? normalizeVideoInput(byId('videoUrl').value) : null;
    if (!normalized || !isBilibiliUrl(normalized)) {
        hideBiliPagesPanel();
        return;
    }
    if (biliPagesCurrent && biliPagesCurrent.url === normalized) return;
    if (!biliPagesCache.has(normalized)) {
        const token = ++biliPagesToken;
        const payload = await fetchBiliPages(normalized);
        if (token !== biliPagesToken) return;
        if (isLocalSource() || normalizeVideoInput(byId('videoUrl').value) !== normalized) return;
        if (!payload) {
            hideBiliPagesPanel();
            return;
        }
        biliPagesCache.set(normalized, payload);
    }
    renderBiliPagesPanel(normalized, biliPagesCache.get(normalized));
}

async function fetchBiliPages(url) {
    const body = { video_url: url };
    const sessdata = byId('sessdata').value.trim();
    if (sessdata) {
        body.bilibili_cookie = {
            sessdata,
            bili_jct: byId('biliJct').value.trim(),
            buvid3: byId('buvid3').value.trim()
        };
    }
    try {
        const response = await fetch(`${API_BASE}/bili-pages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
}

function renderBiliPagesPanel(url, payload) {
    const panel = byId('biliPagesPanel');
    const list = byId('biliPagesList');
    if (!panel || !list) return;
    if (!payload || !Array.isArray(payload.pages) || payload.pages.length <= 1) {
        hideBiliPagesPanel();
        return;
    }
    // 默认勾选优先级：上次任务显式勾选的分 P > 链接 ?p=N > 不勾。
    // 重新处理同一视频时沿用上次范围，不用重新勾一遍（后端按链接匹配返回）。
    const previousPages = Array.isArray(payload.previous_pages)
        ? payload.previous_pages.map(Number).filter(Number.isInteger)
        : [];
    const previousSet = new Set(previousPages);
    const pinned = urlPageParam(url);
    list.innerHTML = '';
    payload.pages.forEach((page) => {
        const item = document.createElement('label');
        item.className = 'bili-page-item';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = String(page.page);
        checkbox.checked = previousSet.size
            ? previousSet.has(page.page)
            : page.page === pinned;
        checkbox.addEventListener('change', updateBiliPagesSummary);
        const index = document.createElement('span');
        index.className = 'bili-page-index';
        index.textContent = `P${page.page}`;
        const name = document.createElement('span');
        name.className = 'bili-page-name';
        name.textContent = page.part;
        name.title = page.part;
        item.append(checkbox, index, name);
        const duration = formatPageDuration(page.duration);
        if (duration) {
            const time = document.createElement('span');
            time.className = 'bili-page-duration';
            time.textContent = duration;
            item.append(time);
        }
        list.append(item);
    });
    biliPagesCurrent = { url, payload };
    panel.hidden = false;
    updateBiliPagesSummary();
}

function hideBiliPagesPanel() {
    window.clearTimeout(biliPagesDebounce);
    biliPagesDebounce = null;
    biliPagesToken += 1;
    const panel = byId('biliPagesPanel');
    if (panel) panel.hidden = true;
    biliPagesCurrent = null;
}

function setBiliPagesSelection(mode) {
    const boxes = byId('biliPagesList').querySelectorAll('input[type="checkbox"]');
    boxes.forEach((box) => {
        if (mode === 'invert') {
            box.checked = !box.checked;
        } else {
            box.checked = mode === 'all';
        }
    });
    updateBiliPagesSummary();
}

function updateBiliPagesSummary() {
    const panel = byId('biliPagesPanel');
    if (!panel || panel.hidden || !biliPagesCurrent) return;
    const durations = new Map(
        (biliPagesCurrent.payload.pages || []).map((page) => [
            Number(page.page),
            Number(page.duration) || 0,
        ])
    );
    const rows = Array.from(byId('biliPagesList').querySelectorAll('.bili-page-item'));
    let selected = 0;
    let selectedSeconds = 0;
    let totalSeconds = 0;
    rows.forEach((row) => {
        const box = row.querySelector('input[type="checkbox"]');
        const seconds = durations.get(Number(box.value)) || 0;
        totalSeconds += seconds;
        row.classList.toggle('is-checked', box.checked);
        if (box.checked) {
            selected += 1;
            selectedSeconds += seconds;
        }
    });
    const scope = selected === 0
        ? '未勾选任何分 P'
        : selected === rows.length
            ? `已全选，合计 ${formatPageDuration(totalSeconds) || '未知'}`
            : `已选 ${selected}/${rows.length} 个，合计 ${formatPageDuration(selectedSeconds) || '未知'}`;
    byId('biliPagesSummary').textContent = `共 ${rows.length} 个分 P · ${scope}`;
}

function biliPagesPanelVisible() {
    const panel = byId('biliPagesPanel');
    return Boolean(panel && !panel.hidden);
}

function checkedBiliPages() {
    return Array.from(byId('biliPagesList').querySelectorAll('input[type="checkbox"]:checked'))
        .map((box) => parseInt(box.value, 10))
        .filter((value) => Number.isFinite(value));
}

function urlPageParam(url) {
    try {
        const value = parseInt(new URL(url).searchParams.get('p'), 10);
        return Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
        return 0;
    }
}

function formatPageDuration(seconds) {
    const total = Math.round(Number(seconds) || 0);
    if (total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
}

let biliLoginTimer = null;
let biliLoginGeneration = 0;
let biliLoginPollGeneration = null;
let biliSavedLogin = false;

function initSelectPickers() {
    if (!window.CSS?.supports('appearance', 'base-select')) return;
    const prepare = (event) => {
        const select = event.target?.closest?.('select');
        if (!select || select.disabled || select.multiple || select.hasAttribute('size')) return;
        prepareSelectPicker(select);
    };
    document.addEventListener('pointerdown', prepare);
    document.addEventListener('keydown', (event) => {
        if (['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(event.key)) prepare(event);
    });
}

function prepareSelectPicker(select) {
    let bounds = select.getBoundingClientRect();
    // Keep a useful amount of space below the trigger before the browser opens it.
    if (window.innerHeight - bounds.bottom < 172 && !select.matches(':open')) {
        select.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
        bounds = select.getBoundingClientRect();
    }
    const available = Math.max(44, window.innerHeight - bounds.bottom - 12);
    select.style.setProperty('--select-picker-space', `${available}px`);
}

function initBiliLogin() {
    bindListener('biliLoginBtn', 'click', startBiliLogin);
    bindListener('biliLoginCancelBtn', 'click', cancelBiliLogin);
    bindListener('biliLogoutBtn', 'click', logoutBili);
    bindListener('biliSaveLoginBtn', 'click', () => saveBiliLogin().catch(error => showToast(error.message, 'error')));
    refreshBiliSavedLogin();
}

async function startBiliLogin() {
    const section = byId('credentialsSection');
    section.open = true;
    section.scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'nearest' });
    if (biliLoginTimer || byId('biliLoginBtn').disabled) {
        if (!byId('biliQrPanel').hidden) {
            byId('biliQrPanel').scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'nearest' });
        }
        return;
    }
    const generation = ++biliLoginGeneration;
    byId('biliLoginBtn').disabled = true;
    byId('biliLoginStatus').textContent = '正在获取二维码…';
    try {
        const response = await fetch(`${API_BASE}/bili-login/start`, { method: 'POST' });
        const data = await readResponse(response, '启动扫码登录失败');
        if (generation !== biliLoginGeneration) return;
        if (!data.ok) {
            stopBiliLoginPolling();
            showToast(data.error || data.message || '启动失败', 'error');
            return;
        }
        if (data.state === 'ready' && data.cookies) {
            // 该浏览器配置已登录过：直接回填，无需等待弹窗
            fillBiliCredentials(data.cookies);
            await saveBiliLogin();
            await cancelBiliLogin();
            await refreshBiliSavedLogin();
            return;
        }
        byId('biliQrImage').src = data.qr_image || '';
        byId('biliQrPanel').hidden = !data.qr_image;
        if (data.qr_image) {
            byId('biliQrPanel').scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'nearest' });
        }
        byId('biliLoginStatus').textContent = data.state === 'waiting' && data.qr_image ? '' : (data.message || '');
        byId('biliLoginCancelBtn').hidden = false;
        byId('biliLoginBtn').disabled = true;
        biliLoginTimer = window.setInterval(pollBiliLogin, 2000);
        pollBiliLogin();
    } catch (error) {
        if (generation !== biliLoginGeneration) return;
        stopBiliLoginPolling();
        showToast(`启动失败：${error.message}`, 'error');
    }
}

function fillBiliCredentials(cookies) {
    byId('sessdata').value = cookies.sessdata || '';
    byId('biliJct').value = cookies.bili_jct || '';
    byId('buvid3').value = cookies.buvid3 || '';
    const section = byId('credentialsSection');
    section.open = true;
    section.scrollIntoView({ behavior: window.AIVideoNoteMotion?.scrollBehavior() || 'smooth', block: 'nearest' });
    showToast('B 站凭据已导入并填入下方表单', 'success');
    updateBiliHint();
}

async function pollBiliLogin() {
    const generation = biliLoginGeneration;
    if (biliLoginTimer === null || biliLoginPollGeneration === generation) return;
    biliLoginPollGeneration = generation;
    try {
        const response = await fetch(`${API_BASE}/bili-login/status`, { cache: 'no-store' });
        const data = await readResponse(response, '读取登录状态失败');
        if (generation !== biliLoginGeneration) return;
        byId('biliLoginStatus').textContent = data.state === 'waiting' && !byId('biliQrPanel').hidden ? '' : (data.message || '');
        if (data.state === 'ready' && data.cookies) {
            stopBiliLoginPolling();
            fillBiliCredentials(data.cookies);
            try {
                await saveBiliLogin();
                await cancelBiliLogin();
                await refreshBiliSavedLogin();
            } catch (saveError) {
                const msg = saveError?.message || '保存登录状态失败';
                byId('biliLoginStatus').textContent = msg;
                showToast(msg, 'error');
            }
        } else if (['failed', 'timeout'].includes(data.state)) {
            stopBiliLoginPolling();
            byId('biliLoginStatus').textContent = data.message || '导入失败';
            showToast(data.message || '导入失败', 'error');
        }
    } catch {
        if (generation !== biliLoginGeneration) return;
        // 瞬时失败不停止轮询，避免扫码成功后错过回填
        byId('biliLoginStatus').textContent = '状态读取失败，正在重试…';
    } finally {
        if (biliLoginPollGeneration === generation) biliLoginPollGeneration = null;
    }
}

function stopBiliLoginPolling() {
    biliLoginGeneration += 1;
    if (biliLoginTimer !== null) {
        window.clearInterval(biliLoginTimer);
        biliLoginTimer = null;
    }
    byId('biliLoginBtn').disabled = false;
    byId('biliLoginCancelBtn').hidden = true;
    byId('biliQrPanel').hidden = true;
    byId('biliQrImage').removeAttribute('src');
    byId('biliLoginStatus').textContent = '';
}

async function cancelBiliLogin() {
    stopBiliLoginPolling();
    try {
        await fetch(`${API_BASE}/bili-login/cancel`, { method: 'POST' });
    } catch {
        // 后端不可达时忽略，浏览器窗口由用户自行关闭
    }
}

async function startDouyinLogin() {
    if (douyinLoginTimer) return;
    const button = byId('douyinLoginBtn');
    const status = byId('douyinLoginStatus');
    button.disabled = true;
    status.textContent = '正在打开抖音浏览器…';
    try {
        const response = await fetch(`${API_BASE}/douyin-login/start`, { method: 'POST' });
        const data = await readResponse(response, '启动抖音浏览器失败');
        if (!data.ok) {
            status.textContent = data.error || data.message || '启动失败';
            button.disabled = false;
            return;
        }
        status.textContent = data.message || '请在弹出的浏览器中完成登录或验证';
        douyinLoginTimer = window.setInterval(pollDouyinLogin, 2000);
        pollDouyinLogin();
    } catch (error) {
        status.textContent = `启动失败：${error.message}`;
        button.disabled = false;
    }
}

async function pollDouyinLogin() {
    try {
        const response = await fetch(`${API_BASE}/douyin-login/status`, { cache: 'no-store' });
        const data = await readResponse(response, '读取抖音浏览器状态失败');
        byId('douyinLoginStatus').textContent = data.message || '';
        if (data.state === 'ready' && data.cookies) {
            douyinCookies = data.cookies;
            stopDouyinLoginPolling();
            showToast('抖音浏览器验证完成，下一次提交会携带本机登录态', 'success');
        } else if (['failed', 'timeout'].includes(data.state)) {
            stopDouyinLoginPolling();
        }
    } catch {
        byId('douyinLoginStatus').textContent = '状态读取失败，正在重试…';
    }
}

function stopDouyinLoginPolling() {
    if (douyinLoginTimer !== null) {
        window.clearInterval(douyinLoginTimer);
        douyinLoginTimer = null;
    }
    byId('douyinLoginBtn').disabled = false;
}

function renderHistoryFileName() {
    const file = byId('localFile')?.files?.[0];
    const name = isLocalSource() && !file && sourceTaskId === currentTaskId ? sourceFilename : '';
    byId('fileField')?.classList?.toggle('has-history-file', Boolean(name));
    const label = byId('localFileName');
    if (label) { label.textContent = name; label.title = name; }
    return name;
}

function updateFileInfo() {
    const historyName = renderHistoryFileName();
    if (!isLocalSource()) {
        byId('fileInfo').textContent = '支持常见视频链接；平台字幕可用时优先读取';
        return;
    }
    const file = byId('localFile').files[0];
    byId('fileInfo').textContent = file
        ? `${file.name} · ${formatBytes(file.size)}`
        : historyName || (byId('sourceType').value === 'subtitle' ? '支持 SRT、VTT 字幕文件，最大 10 MB' : '支持常见视频格式及 MP3、WAV、M4A、FLAC 等音频；不限制文件大小')
}

function timedScreenshotEnabled() { return byId('timedScreenshots').checked; }
function screenshotsEnabled() { if (['audio', 'subtitle'].includes(byId('sourceType').value)) return false; return timedScreenshotEnabled() || selectedScreenshotDensity() !== 'none'; }

function updateVisionCheckbox() {
    const blocked = isTranscriptMode() || ['audio', 'subtitle'].includes(byId('sourceType').value) || timedScreenshotEnabled() || selectedScreenshotDensity() === 'none';
    const queueFull = (typeof atConcurrentTaskLimit === 'function' ? atConcurrentTaskLimit() : isTaskActive) || isSubmitting;
    byId('visionScreenshotSettings').hidden = ['audio', 'subtitle'].includes(byId('sourceType').value);
    byId('visionCapabilityHint').dataset.state = visionCapability;
    byId('retryVisionCheckBtn').hidden = isAgentMode();
    byId('retryVisionCheckBtn').disabled = queueFull || blocked || isAgentMode();
    byId('visionScreenshots').disabled = queueFull || blocked || (!isAgentMode() && visionCapability !== 'supported');
    byId('visionScreenshots').checked = !blocked && (isAgentMode() || visionCapability === 'supported') && visionPreference;
    if (byId('autoCropScreenshotSettings')) byId('autoCropScreenshotSettings').hidden = ['audio', 'subtitle'].includes(byId('sourceType').value);
    if (byId('autoCropScreenshots')) {
        byId('autoCropScreenshots').disabled = queueFull || !byId('visionScreenshots').checked || byId('visionScreenshots').disabled;
        byId('autoCropScreenshots').checked = !blocked && byId('visionScreenshots').checked && cropPreference;
    }
}

function scheduleVisionCheck() {
    if (isAgentMode()) {
        if (visionCheckTimer !== null) window.clearTimeout(visionCheckTimer);
        ++visionCheckToken; visionCheckTimer = null; lastVisionIdentity = "";
        visionCapability = "unknown"; updateVisionCheckbox();
        byId("visionCapabilityHint").textContent = "Agent 模式需使用支持图片的客户端模型。";
        return;
    }
    updateVisionCheckbox();
    if (isTranscriptMode() || ['audio', 'subtitle'].includes(byId('sourceType').value) || timedScreenshotEnabled() || selectedScreenshotDensity() === 'none') {
        if (visionCheckTimer !== null) window.clearTimeout(visionCheckTimer);
        visionCheckTimer = null;
        lastVisionIdentity = '';
        ++visionCheckToken;
        visionCapability = 'unknown';
        byId('visionCapabilityHint').textContent = timedScreenshotEnabled() ? '定时截图不启用视觉核对；请选择 AI 配图后检测' : '选择 AI 配图后检测所选模型的视觉能力';
        updateVisionCheckbox();
        return;
    }
    const model = getSelectedModelConfig();
    const key = typedApiKey();
    const identity = JSON.stringify([model?.provider, model?.baseUrl, model?.model, key, hasReusableKey()]);
    if (identity === lastVisionIdentity) return;
    if (visionCheckTimer !== null) window.clearTimeout(visionCheckTimer);
    lastVisionIdentity = identity;
    const token = ++visionCheckToken;
    visionCapability = 'unknown';
    updateVisionCheckbox();
    const hint = byId('visionCapabilityHint');
    if (!model?.model || !model?.baseUrl || (!key && !hasReusableKey())) {
        hint.textContent = '请先配置所选模型及 API Key，才能检测视觉能力';
        return;
    }
    hint.textContent = '正在检测所选模型的视觉能力…';
    visionCheckTimer = window.setTimeout(async () => {
        visionCheckTimer = null;
        const force = visionForceRefresh;
        visionForceRefresh = false;
        try {
            const response = await fetchWithTimeout(`${API_BASE}/llm-vision${force ? '?refresh=true' : ''}`, {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({model_type: model.provider, base_url: model.baseUrl, model: model.model, ...(key ? {api_key: key} : {})})
            }, 30000);
            const data = await readResponse(response, '视觉能力检测失败');
            if (token !== visionCheckToken) return;
            visionCapability = data.supported === true ? 'supported' : (data.state || 'unknown');
            hint.textContent = data.message || '暂时无法确认所选模型是否支持视觉识别';
        } catch {
            if (token !== visionCheckToken) return;
            visionCapability = 'error';
            hint.textContent = '视觉能力检测失败，请检查连接后重新检测';
        }
        updateVisionCheckbox();
    }, 800);
}

function toggleScreenshotSettings() {
    const noPictures = ['audio', 'subtitle'].includes(byId('sourceType').value);
    byId('screenshotDensityField').hidden = noPictures;
    byId('timedScreenshotSettings').hidden = noPictures;
    scheduleVisionCheck();
    byId('screenshotIntervalField').hidden = !timedScreenshotEnabled();
    byId('screenshotDensity').disabled = (typeof atConcurrentTaskLimit === 'function' ? atConcurrentTaskLimit() : isTaskActive) || isSubmitting || timedScreenshotEnabled();
    byId('screenshotVideoSettings').hidden = !screenshotsEnabled() || isLocalSource();
    updateFileInfo();
}

const WHISPER_MODEL_SIZES = {
    base: '~142MB',
    small: '~466MB',
    medium: '~1.5GB',
    'large-v3': '~3.1GB',
    turbo: '~1.6GB',
    'belle-turbo-zh': '~0.8GB'
};

let whisperFallbackNotified = false;

function modelOptionLabel(baseLabel, modelId, status, compatible = true, runtimeStatus = null) {
    const size = WHISPER_MODEL_SIZES[modelId];
    const sizeLabel = size ? `，约 ${size.replace(/^~/, '')}` : '';
    let label;
    if (status === 'cached') label = `${baseLabel}（已安装${sizeLabel}）`;
    else if (status === 'incomplete') label = `${baseLabel}（下载未完成${sizeLabel}）`;
    else if (status === 'missing') label = `${baseLabel}（未安装${sizeLabel}）`;
    else if (status === 'unsupported') label = `${baseLabel}（请重启软件以更新状态${sizeLabel}）`;
    else label = size ? `${baseLabel}（约 ${size.replace(/^~/, '')}）` : baseLabel;
    if (!compatible || status === 'incompatible') return `${label} · 请关闭 GPU 加速后选择`;
    if (status === 'cached' && ['missing', 'incomplete'].includes(runtimeStatus)) return `${label} · 当前加速格式需下载`;
    return label;
}

function snapshotWhisperLabels() {
    Array.from(byId('whisperModel').options).forEach((option) => {
        option.dataset.baseLabel = option.dataset.baseLabel || option.textContent;
        option.textContent = modelOptionLabel(option.dataset.baseLabel, option.value, 'unknown');
    });
}

function selectedGpuBackend() {
    return byId('useGpu').checked ? 'auto' : 'cuda';
}

function updateGpuSettings() {
    refreshGpuDetected();
    Array.from(byId('whisperModel').options).forEach((option) => {
        option.disabled = false;
        option.textContent = modelOptionLabel(option.dataset.baseLabel || option.textContent, option.value, 'unknown', !option.disabled);
    });
}

async function refreshWhisperModelHints() {
    const backend = selectedGpuBackend();
    try {
        const response = await fetch(`${API_BASE}/whisper-models?gpu_backend=${backend}`, { cache: 'no-store' });
        const data = await readResponse(response, '读取模型状态失败');
        if (backend !== selectedGpuBackend()) return;
        renderModelStorage(data);
        const returnedIds = new Set((data.models || []).map(model => model.id));
        const outdated = Array.from(byId('whisperModel').options).some(option => !returnedIds.has(option.value));
        byId('modelStatusNotice').hidden = !outdated;
        byId('modelStatusHint').textContent = outdated ? '当前后台版本较旧，请通过 start.bat 重新启动软件。' : '';
        const byIdMap = {};
        (data.models || []).forEach((model) => { byIdMap[model.id] = model; });
        Array.from(byId('whisperModel').options).forEach((option) => {
            const model = byIdMap[option.value];
            const baseLabel = option.dataset.baseLabel || option.textContent;
            const status = model ? (model.installation_status || (model.status === 'unsupported' ? 'unknown' : model.status)) : 'unsupported';
            option.disabled = model ? (model.compatible === false || model.status === 'unsupported') : option.disabled;
            option.dataset.status = model?.status || 'unknown';
            option.textContent = modelOptionLabel(baseLabel, option.value, status, !option.disabled && model?.compatible !== false, model?.status) + (model?.acceleration_note ? ` · ${model.acceleration_note}` : '');
        });
    } catch {
        if (backend !== selectedGpuBackend()) return;
        byId('modelStatusNotice').hidden = false;
        byId('modelStatusHint').textContent = '模型下载状态读取失败，请点击重新读取。';
        // Never keep a stale "downloaded" label after status refresh fails.
        Array.from(byId('whisperModel').options).forEach((option) => {
            option.dataset.status = 'unknown';
            option.textContent = modelOptionLabel(option.dataset.baseLabel || option.textContent, option.value, 'unknown', !option.disabled);
        });
    }
}

let modelStorageState = null;
let modelStorageBusy = false;

function renderModelStorage(data) {
    modelStorageState = data;
    byId('modelDirectoryCurrent').textContent = data.directory || '未读取到路径';
    byId('modelDirectoryDefault').textContent = data.default_directory || '未读取到路径';
    const input = byId('modelDirectory');
    if (!input.dataset.loaded) {
        input.value = data.directory === data.default_directory ? '' : (data.directory || '');
        input.dataset.loaded = 'true';
    }
    renderSelectedModelPaths();
}

function renderSelectedModelPaths() {
    const model = modelStorageState?.models?.find((item) => item.id === byId('whisperModel').value);
    const paths = model?.managed_paths || [];
    byId('selectedModelPaths').textContent = paths.length
        ? `所选模型文件夹：\n${paths.join('\n')}`
        : (model?.status === 'cached' ? '所选模型使用其他位置的共享缓存，请在原位置管理。' : '当前下载文件夹内没有所选模型。');
    const anyActive = typeof hasAnyActiveTask === 'function' ? hasAnyActiveTask() : isTaskActive;
    byId('deleteModelBtn').disabled = modelStorageBusy || anyActive || isSubmitting || !paths.length;
    ['modelDirectory', 'saveModelDirectoryBtn', 'resetModelDirectoryBtn'].forEach((id) => {
        byId(id).disabled = modelStorageBusy || anyActive || isSubmitting;
    });
}

async function saveModelDirectory(reset) {
    const anyActive = typeof hasAnyActiveTask === 'function' ? hasAnyActiveTask() : isTaskActive;
    if (modelStorageBusy || anyActive || isSubmitting) {
        if (anyActive) {
            const msg = typeof formatConcurrencyText === 'function'
                ? formatConcurrencyText('请等待当前任务结束后再保存或删除模型')
                : '请等待当前任务结束后再保存或删除模型';
            showToast(msg, 'info');
        }
        return;
    }
    modelStorageBusy = true;
    renderSelectedModelPaths();
    try {
        const response = await fetch(`${API_BASE}/whisper-models/directory`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ directory: reset ? '' : byId('modelDirectory').value.trim() })
        });
        const data = await readResponse(response, '保存模型位置失败');
        byId('modelDirectory').value = data.directory === data.default_directory ? '' : data.directory;
        renderModelStorage(data);
        await refreshWhisperModelHints();
        showToast('模型位置已保存，原位置的文件已保留', 'success');
    } catch (error) {
        showToast(error.message || '保存模型位置失败', 'error');
    } finally {
        modelStorageBusy = false;
        renderSelectedModelPaths();
    }
}

async function deleteSelectedModel() {
    const anyActive = typeof hasAnyActiveTask === 'function' ? hasAnyActiveTask() : isTaskActive;
    if (modelStorageBusy || anyActive || isSubmitting) {
        if (anyActive) {
            const msg = typeof formatConcurrencyText === 'function'
                ? formatConcurrencyText('请等待当前任务结束后再保存或删除模型')
                : '请等待当前任务结束后再保存或删除模型';
            showToast(msg, 'info');
        }
        return;
    }
    const model = byId('whisperModel').value;
    const paths = modelStorageState?.models?.find((item) => item.id === model)?.managed_paths || [];
    if (!paths.length || !window.confirm(`确定删除模型「${model}」吗？以下文件夹将被永久删除：\n\n${paths.join('\n')}\n\n再次使用时需要重新下载或导入。`)) return;
    modelStorageBusy = true;
    renderSelectedModelPaths();
    try {
        const response = await fetch(`${API_BASE}/whisper-models/${encodeURIComponent(model)}`, { method: 'DELETE' });
        const data = await readResponse(response, '删除模型失败');
        delete prefs.confirmations.whisper_download[model];
        persistPrefs();
        renderModelStorage(data);
        showToast('所选模型已删除', 'success');
    } catch (error) {
        showToast(error.message || '删除模型失败', 'error');
    } finally {
        modelStorageBusy = false;
        await refreshWhisperModelHints();
        renderSelectedModelPaths();
    }
}

function formatBytes(bytes) {
    if (!bytes) return '0 MB';
    return `${(bytes / 1024 / 1024).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

// ---- Whisper 模型手动导入（大模型下载慢/反复失败时的替代方案）----
// 约定：把该模型的权重文件放入 workspace/_model_cache/manual/{model}/，
// 后端实时扫描该目录，放入后自动识别为「已缓存」。
// 需要哪些文件、去哪个仓库下载由 /api/whisper-models/manual-folder 给出
// （词表文件名各仓库不统一，vocabulary.txt / vocabulary.json 都算数）。
const MANUAL_IMPORT_POLL_MS = 5000;
const MANUAL_IMPORT_POLL_MAX_TICKS = 24; // 约 2 分钟后停止轮询
let manualImportPollTimer = null;
let manualImportPollRemaining = 0;

function stopManualImportPolling() {
    if (manualImportPollTimer) {
        window.clearInterval(manualImportPollTimer);
        manualImportPollTimer = null;
    }
}

function startManualImportPolling(modelId) {
    stopManualImportPolling();
    manualImportPollRemaining = MANUAL_IMPORT_POLL_MAX_TICKS;
    manualImportPollTimer = window.setInterval(async () => {
        manualImportPollRemaining -= 1;
        const anyActive = typeof hasAnyActiveTask === 'function' ? hasAnyActiveTask() : isTaskActive;
        if (anyActive || manualImportPollRemaining <= 0) {
            stopManualImportPolling();
            return;
        }
        await refreshWhisperModelHints();
        const option = byId('whisperModel').selectedOptions[0];
        if (option && option.value === modelId && option.dataset.status === 'cached') {
            stopManualImportPolling();
            showToast(`已识别手动导入的模型文件（${modelId}）`, 'success');
        }
    }, MANUAL_IMPORT_POLL_MS);
}

async function requestManualImportGuide(modelId, openFolder) {
    const response = await fetch(`${API_BASE}/whisper-models/manual-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, open: openFolder, gpu_backend: selectedGpuBackend() })
    });
    return readResponse(response, '读取模型导入信息失败');
}

async function manualImportWhisperModel() {
    const option = byId('whisperModel').selectedOptions[0];
    if (!option) return;
    const modelId = option.value;
    const modelLabel = (option.dataset.baseLabel || option.textContent).split('（')[0];
    let guide;
    try {
        // 文件清单与仓库地址以后端为准：词表文件名各仓库不统一，turbo 系也不在 Systran 仓
        guide = await requestManualImportGuide(modelId, false);
    } catch (error) {
        showToast(error.message || '读取模型导入信息失败', 'error');
        return;
    }
    showManualImportDialog(modelId, modelLabel, guide);
}

function showManualImportDialog(modelId, modelLabel, guide) {
    document.getElementById('manualImportDialog')?.remove();
    const dialog = document.createElement('dialog');
    dialog.id = 'manualImportDialog';
    dialog.className = 'manual-import-dialog';
    dialog.setAttribute('aria-labelledby', 'manualImportTitle');
    const add = (parent, tag, text, className) => {
        const element = document.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        parent.append(element);
        return element;
    };
    const content = add(dialog, 'div', '', 'manual-import-content');
    add(content, 'h3', `手动导入模型 · ${modelLabel}`).id = 'manualImportTitle';
    add(content, 'p', '按下面的步骤下载文件，再放入对应文件夹。所有路径、地址和文件名均可选中复制。');
    const steps = add(content, 'ol', '', 'manual-import-steps');
    [
        '打开对应组件的下载页，在文件列表中找到下方列出的文件。点击文件名进入详情页，再点击下载按钮；不要使用“网页另存为”。',
        '下载清单中的所有必需文件，保留原始文件名和扩展名。清单含“或”时选择其中一种，例如 vocabulary.txt 或 vocabulary.json；不要下载成网页文件，也不要给文件名加上 (1)。',
        '打开导入文件夹，把下载好的文件直接放入对应路径。不要再套一层模型文件夹；如果下载的是压缩包，先解压。多个组件要分别放到各自路径。',
        '回到软件，点击“检查安装状态”。识别成功后，模型下拉框会显示已安装；选择该模型即可开始转写，无需重启软件。'
    ].forEach(text => add(steps, 'li', text));
    guide.folders.forEach((folder, index) => {
        const section = add(content, 'section', '', 'manual-import-component');
        add(section, 'h4', `${index + 1}. ${folder.label}`);
        add(section, 'p', '需要下载的文件');
        add(section, 'pre', folder.files.join(' / '));
        const row = (label, value, link) => {
            add(section, 'p', label);
            const controls = add(section, 'div', '', 'manual-import-value');
            const field = add(controls, 'input', '');
            field.value = value;
            field.readOnly = true;
            field.setAttribute('aria-label', label);
            const copy = add(controls, 'button', '复制', 'button secondary compact-button');
            copy.type = 'button';
            copy.onclick = () => copyTextToClipboard(value, '已复制');
            if (link) {
                const anchor = add(section, 'a', '打开下载页');
                anchor.href = value; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
            }
        };
        row('下载地址', folder.download_url, true);
        row('文件放入位置', folder.path, false);
    });
    add(content, 'p', '未识别时：确认全部文件已下载完成、文件名未改变、没有多套一层文件夹，并且文件不为 0 KB。下载失败可重新下载缺失文件，再检查安装状态。');
    const actions = add(content, 'div', '', 'modal-actions');
    const open = add(actions, 'button', '打开导入文件夹', 'button secondary');
    open.type = 'button';
    open.onclick = async () => {
        open.disabled = true;
        try {
            const data = await requestManualImportGuide(modelId, true);
            showToast(data.opened ? '已打开导入文件夹' : '无法自动打开，请复制上方路径到文件资源管理器地址栏', data.opened ? 'success' : 'info');
            startManualImportPolling(modelId);
        } catch (error) { showToast(error.message || '打开模型文件夹失败', 'error'); }
        finally { open.disabled = false; }
    };
    const check = add(actions, 'button', '检查安装状态', 'button secondary');
    check.type = 'button';
    check.onclick = async () => {
        check.disabled = true;
        try {
            await refreshWhisperModelHints();
            const option = [...byId('whisperModel').options].find(item => item.value === modelId);
            const installed = option?.dataset.status === 'cached';
            showToast(installed ? '模型已安装，可以开始转写' : '尚未识别完整模型，请按上方说明检查文件', installed ? 'success' : 'info');
        } catch (error) { showToast(error.message || '检查安装状态失败', 'error'); }
        finally { check.disabled = false; }
    };
    const close = add(actions, 'button', '关闭', 'button primary');
    close.type = 'button'; close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => { dialog.remove(); byId('manualModelBtn')?.focus(); });
    document.body.append(dialog);
    dialog.showModal();
    startManualImportPolling(modelId);
}

function selectedScreenshotDensity() {
    const value = byId('screenshotDensity').value;
    return ['none', 'few', 'medium', 'many'].includes(value) ? value : 'none';
}

function selectedProcessingMode() {
    const value = byId('processingMode')?.value || document.querySelector('input[name="processingMode"]:checked')?.value;
    return value === 'reuse' ? 'reuse' : 'restart';
}

function selectedTranscriptReviewMode() {
    const value = byId('transcriptReviewMode')?.value;
    return ['none', 'note', 'transcript', 'both'].includes(value) ? value : 'both';
}

function isTranscriptReviewEnabledFor(outputMode = selectedOutputMode()) {
    const mode = selectedTranscriptReviewMode();
    if (mode === 'none') return false;
    if (mode === 'both') return true;
    return mode === outputMode;
}

function findDuplicateRunningTask(request, resumeTaskId, restartSourceId) {
    if (resumeTaskId || restartSourceId || typeof activeTasksMap === 'undefined') return null;
    const isActiveSlot = status => (typeof isRunningSlotStatus === 'function'
        ? isRunningSlotStatus(status)
        : ['pending', 'queued', 'processing', 'cancelling'].includes(status));
    if (['local', 'audio', 'subtitle'].includes(request.sourceType)) {
        const filename = request.file?.name || '';
        const size = request.file?.size;
        if (!filename) return null;
        for (const item of activeTasksMap.values()) {
            if (!isActiveSlot(item?.status)) continue;
            const itemName = item.filename || item.uploaded_filename || '';
            if ((itemName && itemName === filename && (size === undefined || item.file_size === undefined || item.file_size === size))
                || (!itemName && !item.source_url && item.title === filename)) {
                return item;
            }
        }
        return null;
    }
    const norm = raw => (typeof normalizeVideoInput === 'function' ? (normalizeVideoInput(raw) || raw) : raw);
    const targetUrl = norm(request.videoUrl);
    if (!targetUrl) return null;
    const pagesKey = typeof biliPagesCurrent !== 'undefined' && biliPagesCurrent && biliPagesPanelVisible()
        ? checkedBiliPages().slice().sort((a, b) => a - b).join(',')
        : '';
    for (const item of activeTasksMap.values()) {
        if (!isActiveSlot(item?.status) || !item?.source_url) continue;
        if (norm(item.source_url) === targetUrl && (item.pages_key || '') === pagesKey) {
            return item;
        }
    }
    return null;
}

async function startSummary(options = {}) {
    if (typeof settingsRecoveryBusy !== 'undefined' && settingsRecoveryBusy) return;
    const fmt = (text, ...args) => (typeof formatConcurrencyText === 'function'
        ? formatConcurrencyText(text, ...args)
        : (window.AIVideoNoteI18n?.translate?.(text) || text));
    const slotFull = typeof atConcurrentTaskLimit === 'function' ? atConcurrentTaskLimit() : isTaskActive;
    if (isSubmitting) {
        showToast(fmt('正在提交任务，请稍候'), 'info');
        return;
    }
    if (slotFull) {
        const limit = typeof maxConcurrentTasks !== 'undefined' ? maxConcurrentTasks : 3;
        showToast(fmt('最多同时处理 {0} 个任务，请等待其中一个完成后再提交', limit), 'info');
        return;
    }
    flushPendingPrefs();   // 本次提交用的设置必须同步落盘，不能留在防抖里
    if (options.outputMode) setOutputMode(options.outputMode);

    const runningCurrent = typeof isRunningSlotStatus === 'function'
        ? isRunningSlotStatus(currentTaskStatus)
        : ['pending', 'queued', 'processing', 'cancelling'].includes(currentTaskStatus);
    const canReuseCurrentTask = Boolean(
        currentTaskId
        && !isTaskActive
        && !runningCurrent
        && ['completed', 'failed', 'cancelled'].includes(currentTaskStatus)
    );
    const resumeTaskId = options.resumeCurrent && canReuseCurrentTask ? currentTaskId : null;
    const selectedMode = selectedProcessingMode();
    const forceRestart = Boolean(options.forceRestart || (!resumeTaskId && selectedMode === 'restart'));
    const restartSourceId = forceRestart && canReuseCurrentTask && sourceTaskId === currentTaskId
        && ['local', 'audio', 'subtitle'].includes(byId('sourceType').value)
        && !byId('localFile').files[0] ? currentTaskId : null;
    const request = validateAndBuildRequestBase(resumeTaskId || restartSourceId);
    if (!request) return;
    const duplicateRunning = findDuplicateRunningTask(request, resumeTaskId, restartSourceId);
    if (duplicateRunning && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm(fmt('当前来源已有任务正在处理中，确定要重复提交吗？'))) {
            showToast(fmt('已取消重复提交；可清空链接后输入下一个视频'), 'info');
            return;
        }
    }
    // 所选 Whisper 模型未完整缓存时，先确认下载（新用户首次使用）。
    // 以下情况跳过确认：复用转录/续跑（不用 Whisper）、明显走平台字幕的提交
    // （B 站已填凭据、抖音已验证）、已在任意会话确认过该模型下载的用户
    // （localStorage 长期记忆——前端无法预知本次是否真的会用到 Whisper，
    // 弹窗只负责首次告知下载体积，此后交任务内下载/失败提示）。
    if (!resumeTaskId && forceRestart && !taskWillLikelyUseSubtitles(request)) {
        const whisperOption = byId('whisperModel').selectedOptions[0];
        const status = whisperOption ? whisperOption.dataset.status : 'missing';
        const modelId = whisperOption ? whisperOption.value : '';
        if (
            whisperOption
            && status
            && status !== 'cached'
            && modelId
            && !whisperDownloadConfirmed(modelId)
        ) {
            const modelLabel = (whisperOption.dataset.baseLabel || whisperOption.textContent).split('（')[0];
            const size = WHISPER_MODEL_SIZES[modelId] || '';
            const message = status === 'incomplete'
                ? `所选模型「${modelLabel}」缓存不完整，将自动补全缺失文件（约 ${size}）。是否继续？`
                : `当前缺少所选模型「${modelLabel}」。首次使用需下载约 ${size}（下载完成后自动开始转写）。是否继续？`;
            if (!window.confirm(message)) {
                showToast('已取消，任务未提交', 'info');
                return;
            }
            rememberWhisperDownloadConfirm(modelId);
        }
    }

    // B 站链接且未填写凭据时，询问是否先补充（AI 字幕需要登录态）
    if (
        !biliPromptDismissed
        && !['local', 'audio', 'subtitle'].includes(request.sourceType)
        && isBilibiliUrl(request.videoUrl)
        && !hasBiliCredentials()
    ) {
        updateBiliHint(true);
        if (window.confirm('检测到 B 站链接。填写访问凭据可优先使用 AI 字幕（更快、更准确）。是否现在填写？')) {
            revealBiliCredentials();
            return;
        }
        biliPromptDismissed = true;
        updateBiliHint();
    }

    const submissionFilename = request.file?.name || ((resumeTaskId || restartSourceId) ? sourceFilename : '');
    const submissionTaskId = currentTaskId;
    const submissionView = taskViewSequence;
    const ownsSubmissionView = () => submissionTaskId === currentTaskId && submissionView === taskViewSequence;
    setSubmitting(true, ['local', 'audio', 'subtitle'].includes(request.sourceType) ? '正在上传' : '正在提交');

    try {
        const videoUrl = request.videoUrl;
        let uploadTaskId = null;
        const config = buildSummarizeConfig(
            videoUrl, uploadTaskId, resumeTaskId, forceRestart, request.transcriptOnly
        );
        config.generation_action = options.generationAction === 'continue' ? 'continue' : 'regenerate';
        if (restartSourceId) config.source_task_id = restartSourceId;

        if (['local', 'audio', 'subtitle'].includes(request.sourceType) && !resumeTaskId && !restartSourceId) {
            addLog(request.sourceType === 'audio' ? '正在上传音频' : '正在上传本地视频');
            // 仅转录不会走截图阶段，上传时就不必让后端保留视频轨
            const wantScreenshots = !request.transcriptOnly && screenshotsEnabled();
            const uploadResult = await uploadLocalFile(request.file, wantScreenshots);
            // 文件位置由 upload_task_id 的任务记录携带；video_url 只放网络链接
            uploadTaskId = uploadResult.task_id;
            config.upload_task_id = uploadTaskId;
            if (ownsSubmissionView()) addLog(`上传完成：${uploadResult.filename || request.file.name}`, 'success');
        }

        if (ownsSubmissionView()) addLog(request.transcriptOnly
            ? '正在提交转写任务（只到字幕稿为止，不调用大模型）'
            : `正在提交总结任务 · ${request.modelConfig.name}`);
        const response = await fetch(`${API_BASE}/summarize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        const data = await readResponse(response, '提交任务失败');

        if (!data.task_id) throw new Error('后端未返回任务 ID');
        if (typeof sourceDraftDirty !== 'undefined') sourceDraftDirty = false;
        if (typeof upsertActiveTaskState === 'function') {
            const pagesKey = typeof biliPagesCurrent !== 'undefined' && biliPagesCurrent && biliPagesPanelVisible()
                ? checkedBiliPages().slice().sort((a, b) => a - b).join(',')
                : '';
            upsertActiveTaskState(data.task_id, {
                task_id: data.task_id,
                status: 'pending',
                progress: 0,
                title: submissionFilename || videoUrl || data.task_id,
                source_url: videoUrl || null,
                filename: request.file?.name || null,
                file_size: request.file?.size,
                pages_key: pagesKey,
                created_at: new Date().toISOString()
            });
        }
        if (typeof updateClearVideoUrlButton === 'function') updateClearVideoUrlButton();
        if (typeof scheduleBackgroundTaskSync === 'function') scheduleBackgroundTaskSync(300);
        if (!ownsSubmissionView()) {
            loadRecentTasks(true);
            return;
        }
        resetTaskView();
        currentTaskId = data.task_id;
        sourceTaskId = data.task_id;
        sourceFilename = submissionFilename;
        if (typeof syncCurrentRecentTaskHighlight === 'function') syncCurrentRecentTaskHighlight();
        updateFileInfo();
        setTranscriptTaskView(request.transcriptOnly);
        loadRecentTasks(true);
        if (data.reused_task_id) addLog(`已复用任务 ${data.reused_task_id} 的中间结果`, 'success');
        addLog(`任务已创建：${currentTaskId}`, 'success');
        setTaskActive(true);
        startElapsedTimer(0);
        setTaskState('processing', '处理中');
        setSubmitting(false, '开始生成');
        resetSubmitLabel();
        schedulePoll(currentTaskId, 0);
    } catch (error) {
        if (!ownsSubmissionView()) return;
        setSubmitting(false);
        const liveCurrent = typeof isLiveTaskStatus === 'function'
            ? isLiveTaskStatus(currentTaskStatus)
            : ['pending', 'queued', 'processing', 'cancelling', 'awaiting_agent'].includes(currentTaskStatus);
        const preserveViewedTask = Boolean(
            (resumeTaskId && currentMarkdown)
            || (!resumeTaskId && submissionTaskId && (isTaskActive || liveCurrent || currentTaskStatus === 'completed'))
        );
        if (preserveViewedTask) {
            resetSubmitLabel();
            showToast(error.message || '提交失败，请确认本地后端已启动', 'error');
        } else {
            failTask(error.message || '提交失败，请确认本地后端已启动');
        }
    } finally {
        if (isSubmitting) {
            setSubmitting(false, '开始生成');
            if (byId('restartBtn')) {
                byId('restartBtn').disabled = typeof atConcurrentTaskLimit === 'function' ? atConcurrentTaskLimit() : isTaskActive;
            }
            resetSubmitLabel();
        }
    }
}

function validateAndBuildRequestBase(resumeTaskId = null) {
    const sourceType = byId('sourceType').value;
    const transcriptOnly = isTranscriptMode();
    const modelConfig = isAgentMode() ? {name: "agent"} : getSelectedModelConfig();
    const apiKey = typedApiKey();
    if (!transcriptOnly && isObsidianNote()) {
        if (!byId('obsidianVault').value.trim()) return validationError('请填写 Obsidian 仓库的完整路径');
        const mode = byId('obsidianAttachmentMode').value;
        if (!byId('obsidianFollowConfig').checked && ['note_subfolder', 'specified_folder'].includes(mode) &&
            !byId('obsidianAttachmentFolder').value.trim()) {
            return validationError('请填写图片保存文件夹');
        }
    }

    if (!transcriptOnly && !['audio', 'subtitle'].includes(byId('sourceType').value) && timedScreenshotEnabled()) {
        const interval = Number(byId('screenshotInterval').value);
        if (!Number.isInteger(interval) || interval < 1 || interval > 86400) return validationError('截图间隔请输入 1～86400 之间的整数秒数');
    }

    // Skip AI channel validation when transcript-only mode has AI subtitle proofreading disabled.
    const needsAiChannel = !transcriptOnly || isTranscriptReviewEnabledFor('transcript');
    if (needsAiChannel && !isAgentMode()) {
        if (!modelConfig) return validationError('请选择有效的模型档案');
        if (!modelConfig.model) return validationError('请输入模型 ID');
        if (!modelConfig.baseUrl) return validationError('请输入 API Base URL');
        if (!apiKey && !hasReusableKey()) {
            return validationError(`请输入「${modelConfig.profileLabel}」的 API Key，或点「保存到本机」后复用`);
        }
    }

    if (['local', 'audio', 'subtitle'].includes(sourceType)) {
        const file = byId('localFile').files[0];
        if (resumeTaskId) return { sourceType, file: null, videoUrl: '', modelConfig, transcriptOnly };
        if (!file) return validationError('请选择本地视频或音频文件');
        if (sourceType === 'subtitle' && !/\.(srt|vtt)$/i.test(file.name)) return validationError('请选择 SRT 或 VTT 字幕文件');
        if (sourceType === 'audio' && !/\.(mp3|m4a|wav|flac|aac|ogg|opus|wma)$/i.test(file.name)) return validationError('请选择 MP3、M4A、WAV、FLAC、AAC、OGG、OPUS 或 WMA 音频文件');
        return { sourceType, file, videoUrl: '', modelConfig, transcriptOnly };
    }

    const videoUrl = normalizeVideoInput(byId('videoUrl').value);
    if (!videoUrl) return validationError('请输入有效链接，或包含 B 站链接 / BV 号的分享文本');
    byId('videoUrl').value = videoUrl;
    if (biliPagesPanelVisible() && !checkedBiliPages().length) {
        return validationError('请至少勾选一个分 P');
    }
    return { sourceType, file: null, videoUrl, modelConfig, transcriptOnly };
}

// 宽松识别：完整 http(s) 链接原样返回；否则从分享文本提取 B 站/抖音链接（可缺省 scheme），
// 或裸 BV/av 号补全为视频页 URL；无法识别返回 null。与后端 normalize_video_input 同语义。
function normalizeVideoInput(raw) {
    const value = (raw || '').trim();
    if (!value) return null;
    try {
        const parsed = new URL(value);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return value;
    } catch { /* 非完整链接，走下方提取 */ }
    const link = value.match(/(?:https?:\/\/)?(?:www\.|m\.|v\.)?(?:bilibili\.com|b23\.tv|douyin\.com|iesdouyin\.com|youtube\.com|youtu\.be)\/\S+/i);
    if (link) {
        const cleaned = link[0].replace(/[.,;:!?。，；：！？、）】」』”/]+$/, '');
        return cleaned.startsWith('http') ? cleaned : `https://${cleaned}`;
    }
    const bv = value.match(/BV[0-9A-Za-z]{10}/);
    if (bv) return `https://www.bilibili.com/video/${bv[0]}`;
    const av = value.match(/av(\d+)/i);
    if (av) return `https://www.bilibili.com/video/av${av[1]}`;
    return null;
}

function validationError(message) {
    showToast(message, 'error');
    return null;
}

function updateOnlineASRFields(resetCredentials = false) {
    const provider = byId('onlineAsrProvider').value;
    byId('onlineAsrFields').hidden = !provider;
    byId('localAsrFields').hidden = Boolean(provider);
    byId('onlineAsrEndpoint').hidden = provider !== 'openai';
    if (resetCredentials) {
        byId('onlineAsrKey').value = '';
        byId('onlineAsrModel').value = '';
    }
    byId('onlineAsrHint').textContent = provider === 'tencent'
        ? '腾讯云凭据格式为 SecretId:SecretKey'
        : '在线转写会将需要识别的音频发送给所选服务。';
}

function bindYouTubeCredentials() {
    const start = byId('youtubeLoginBtn');
    const cancel = byId('youtubeCancelBtn');
    const clear = byId('youtubeClearBtn');
    const importButton = byId('youtubeImportBtn');
    const fileInput = byId('youtubeCookieFile');
    const status = byId('youtubeStatus');
    let timer;
    let generation = 0;
    const setBusy = (busy, signingIn = false) => {
        start.disabled = clear.disabled = importButton.disabled = fileInput.disabled = busy;
        cancel.hidden = !signingIn;
    };
    const request = async (path, options) => readResponse(
        await fetch(`${API_BASE}/${path}`, options), 'YouTube 凭据操作失败'
    );
    const showSaved = saved => {
        status.textContent = saved ? 'YouTube 凭据已保存' : '尚未保存 YouTube 凭据';
    };
    const finish = message => {
        clearTimeout(timer);
        generation += 1;
        setBusy(false);
        status.textContent = message;
    };
    const poll = async (current, result) => {
        if (current !== generation) return;
        if (result.saved) {
            finish('YouTube 凭据已保存');
        } else if (!result.ok || ['ready', 'failed', 'timeout'].includes(result.state)) {
            finish(result.save_error || result.error || result.message || 'YouTube 凭据操作失败');
        } else {
            status.textContent = '请在登录窗口完成 YouTube 登录';
            timer = setTimeout(async () => {
                try {
                    await poll(current, await request('youtube-login/status'));
                } catch (error) {
                    if (current === generation) finish(error.message);
                }
            }, 1800);
        }
    };
    start.addEventListener('click', async () => {
        const current = ++generation;
        setBusy(true, true);
        cancel.disabled = true;
        try {
            await poll(current, await request('youtube-login/start', {method: 'POST'}));
        } catch (error) {
            finish(error.message);
        } finally {
            cancel.disabled = false;
        }
    });
    cancel.addEventListener('click', async () => {
        finish('');
        try {
            await request('youtube-login/cancel', {method: 'POST'});
            showSaved((await request('youtube-credentials')).saved);
        } catch (error) {
            finish(error.message);
        }
    });
    clear.addEventListener('click', async () => {
        try {
            await request('youtube-credentials', {method: 'DELETE'});
            showSaved(false);
        } catch (error) {
            finish(error.message);
        }
    });
    importButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file) return;
        setBusy(true);
        status.textContent = '正在导入 YouTube 凭据…';
        try {
            if (file.size > 256000) throw new Error('YouTube 凭据操作失败');
            showSaved((await request('youtube-credentials', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({cookies_txt: await file.text()})
            })).saved);
        } catch (error) {
            finish(error.message);
        } finally {
            fileInput.value = '';
            setBusy(false);
        }
    });
    request('youtube-credentials').then(result => {
        if (!status.textContent) showSaved(result.saved);
    }).catch(() => {});
}

function buildRecognitionSettings(forceRestart) {
    return {
        prefer_subtitles: true,
        whisper_model: byId('whisperModel').value,
        whisper_language: byId('whisperLanguage').value || 'auto',
        use_gpu: byId('useGpu').checked,
        gpu_backend: selectedGpuBackend(),
        processing_mode: forceRestart ? 'restart' : 'reuse',
        transcript_review_mode: selectedTranscriptReviewMode()
    };
}

function buildNoteGenerationSettings(agent) {
    const config = {};
    const audio = ['audio', 'subtitle'].includes(byId('sourceType').value);
    const timed = !audio && timedScreenshotEnabled();
    const density = audio || timed ? 'none' : selectedScreenshotDensity();
    const vision = agent ? visionPreference : visionCapability === 'supported' && byId('visionScreenshots').checked;
    config.vision_screenshots = density !== 'none' && vision;
    config.auto_crop_screenshots = config.vision_screenshots === true && cropPreference;
    config.timed_screenshots = timed;
    config.screenshot_density = density;
    config.include_screenshots = screenshotsEnabled();
    if (timed) config.screenshot_interval = Number(byId('screenshotInterval').value);
    config.video_resolution = Number(byId('videoResolution').value) || 720;
    config.video_encoding = byId('videoEncoding')?.value || 'compatibility';
    config.video_download_directory = byId('videoDownloadDirectory').value.trim();
    config.timeline_mode = byId('timelineMode').value || 'all';
    config.source_link_position = byId('sourceLinkPosition').value || 'end';
    config.text_detail = byId('textDetail').value || 'detailed';
    config.note_format = selectedNoteFormat();
    const obsidian = isObsidianNote();
    config.note_save_directory = obsidian ? '' : byId('noteSaveDirectory').value.trim();
    config.summary_style = byId('summaryStyle').value;
    config.note_language = byId('noteLanguage').value;
    config.ai_commentary_position = selectedAiCommentaryPosition();
    config.ai_commentary = config.ai_commentary_position !== 'none';
    config.custom_prompt = byId('customPrompt').value.trim();
    config.obsidian_tags = obsidian && byId('obsidianTags').checked;
    config.obsidian_callouts = obsidian && byId('obsidianCallouts').checked;
    if (obsidian) {
        const follow = byId('obsidianFollowConfig').checked;
        config.obsidian_properties = byId('obsidianProperties').checked;
        config.obsidian = {
            vault: byId('obsidianVault').value.trim(),
            note_folder: byId('obsidianNoteFolder').value.trim(),
            follow_obsidian_config: follow,
            ...(!follow && {
                attachment_mode: byId('obsidianAttachmentMode').value,
                attachment_folder: byId('obsidianAttachmentFolder').value.trim(),
                link_format: byId('obsidianLinkFormat').value || 'relative',
                use_markdown_links: byId('obsidianLinkSyntax').value !== 'wiki'
            })
        };
    }
    return config;
}

function buildAgentPrompt(connection) {
    const settings = {
        ...buildRecognitionSettings(selectedProcessingMode() === 'restart'),
        ...buildNoteGenerationSettings(true)
    };
    const translate = text => window.AIVideoNoteI18n?.translate?.(text) ?? text;
    const text = (message, ...values) => translate(message).replace(/\{(\d+)\}/g, (_, index) => values[index]);
    const option = (id, value) => {
        const choice = [...byId(id).options].find(item => item.value === String(value));
        return choice ? translate(choice.textContent.trim()) : String(value);
    };
    const route = connection === 'skill'
        ? text('使用已安装的 AI Video Note Skill，按下面的要求创建 Agent 笔记任务。')
        : text('通过地址为 {0} 的 AI Video Note MCP 连接创建 Agent 笔记任务。请把下面的要求作为任务设置提交。', mcpSseUrl());
    const note = [
        text('笔记内容'),
        text('用{0}撰写笔记，采用“{1}”风格，文字详略选“{2}”。',
            option('noteLanguage', settings.note_language), option('summaryStyle', settings.summary_style),
            option('textDetail', settings.text_detail)),
        settings.timeline_mode === 'none'
            ? text('笔记中不添加时间线。')
            : text('笔记里的时间线位置选“{0}”。', option('timelineMode', settings.timeline_mode)),
        text({
            none: '不添加 AI 点评。',
            start: '在笔记开头单独添加 AI 点评。',
            end: '在笔记末尾单独添加 AI 点评。'
        }[settings.ai_commentary_position]),
        text({
            none: '不添加视频链接。',
            start: '把原视频链接放在笔记开头。',
            end: '把原视频链接放在笔记末尾。'
        }[settings.source_link_position])
    ];
    const recognition = [
        text('字幕与转写'),
        settings.processing_mode === 'reuse'
            ? text('优先复用已有字幕。没有时获取平台字幕，必要时进行语音识别。')
            : text('重新获取平台字幕，没有字幕时重新识别音频。'),
        text('AI 字幕核对选“{0}”。导出的字幕保留原始时间轴。',
            option('transcriptReviewMode', settings.transcript_review_mode))
    ];
    const asrProvider = byId('onlineAsrProvider')?.value;
    if (byId('sourceType').value === 'subtitle') {
        recognition.push(text('使用导入的字幕和原始时间轴。'));
    } else if (asrProvider) {
        recognition.push(text('使用 {0} 进行在线转写。', option('onlineAsrProvider', asrProvider)));
    } else {
        recognition.push(text('本地转写使用 Whisper 的 {0} 模型，转写语种选“{1}”。',
            settings.whisper_model, option('whisperLanguage', settings.whisper_language)),
        settings.use_gpu ? text('启用转写的显卡加速，由软件自动选择显卡。') : text('转写使用 CPU。'));
    }
    const screenshots = [text('配图与视频')];
    if (settings.timed_screenshots) {
        screenshots.push(text('从视频开头每隔 {0} 秒截一张图，不使用 AI 选图、视觉核对或自动裁剪。', settings.screenshot_interval));
    } else if (settings.include_screenshots) {
        screenshots.push(
            text('按字幕由 AI 选图，配图密度为“{0}”，不定时截图。', option('screenshotDensity', settings.screenshot_density)),
            settings.vision_screenshots ? text('逐张视觉核对候选截图。') : text('关闭候选截图的视觉核对。'),
            settings.auto_crop_screenshots ? text('允许保守地自动裁剪选中的截图。') : text('保留截图全图。')
        );
    } else {
        screenshots.push(text('笔记中不插入截图。'));
    }
    screenshots.push(
        text('截图用的视频编码选“{0}”，下载清晰度上限为 {1}p。',
            option('videoEncoding', settings.video_encoding), settings.video_resolution),
        settings.video_download_directory
            ? text('把视频下载到“{0}”。', settings.video_download_directory)
            : text('使用软件默认的视频下载文件夹。')
    );
    const output = [text('保存与导出'), text('将笔记导出为“{0}”。', option('formatSelect', settings.note_format))];
    const obsidian = settings.obsidian;
    if (obsidian) {
        output.push(
            obsidian.vault ? text('使用 Obsidian 仓库“{0}”。', obsidian.vault) : text('请先向我确认 Obsidian 仓库位置。'),
            obsidian.note_folder ? text('将笔记存到仓库内的 {0} 文件夹。', obsidian.note_folder) : text('将笔记存到仓库根目录。')
        );
        if (obsidian.follow_obsidian_config) {
            output.push(text('图片存放位置、链接语法和链接路径格式跟随 Obsidian 仓库设置。'));
        } else {
            output.push(text('图片存放位置选“{0}”。', option('obsidianAttachmentMode', obsidian.attachment_mode)));
            if (['note_subfolder', 'specified_folder'].includes(obsidian.attachment_mode) && obsidian.attachment_folder) {
                output.push(text('附件文件夹填写“{0}”。', obsidian.attachment_folder));
            }
            output.push(text('图片链接用{0}语法，路径选“{1}”。',
                option('obsidianLinkSyntax', obsidian.use_markdown_links ? 'markdown' : 'wiki'),
                option('obsidianLinkFormat', obsidian.link_format)));
        }
        output.push([
            settings.obsidian_tags ? text('添加主题标签。') : text('不添加主题标签。'),
            settings.obsidian_callouts ? text('使用提示块。') : text('不使用提示块。'),
            settings.obsidian_properties ? text('生成笔记属性。') : text('不生成笔记属性。')
        ].join(window.AIVideoNoteI18n?.language === 'en' ? ' ' : ''));
    } else {
        output.push(settings.note_save_directory ? text('将笔记保存到“{0}”。', settings.note_save_directory)
            : text('使用软件默认的笔记保存文件夹。'));
    }
    const sections = [
        text('请使用 AI Video Note 生成笔记。使用我提供的视频来源。如果我还没提供，请先询问。'),
        route,
        note.join('\n'),
        recognition.join('\n'),
        screenshots.join('\n'),
        output.join('\n')
    ];
    if (settings.custom_prompt) sections.push(text('我的补充要求') + '\n' + settings.custom_prompt);
    sections.push(text('等素材准备好后领取任务，读完全部字幕，再按这些要求校对、配图和撰写。软件要求人工确认时请先暂停。提交笔记后，告诉我保存位置或提供下载链接。'));
    return sections.join('\n\n') + '\n';
}

function refreshAgentPromptPreview() {
    byId('agentPromptPreview').value = buildAgentPrompt(byId('agentPromptConnection').value);
}

function buildSummarizeConfig(
    videoUrl, uploadTaskId, resumeTaskId = null, forceRestart = false, transcriptOnly = false
) {
    const config = {video_url: videoUrl, ...buildRecognitionSettings(forceRestart)};
    const provider = byId('onlineAsrProvider')?.value;
    if (provider && byId('sourceType').value !== 'subtitle') {
        config.online_asr = {
            provider,
            api_key: byId('onlineAsrKey').value.trim(),
            base_url: provider === 'openai' ? byId('onlineAsrUrl').value.trim() : '',
            model: byId('onlineAsrModel').value.trim()
        };
    }
    // 分 P 面板可见时显式下发勾选页码（全选也下发：显式指定优先于 URL ?p=N 规则）
    if (videoUrl && biliPagesPanelVisible()) {
        const pages = checkedBiliPages();
        if (pages.length) config.bilibili_pages = pages;
    }

    if (transcriptOnly) {
        config.output = 'transcript';
        config.generation_mode = isAgentMode() ? 'agent' : 'api';
        config.note_language = byId('noteLanguage').value || 'zh-CN';
        if (!isTranscriptReviewEnabledFor('transcript')) {
            config.llm_config = {};
        } else if (isAgentMode()) {
            Object.assign(config, agentExecutionConfig());
            config.llm_config = {};
        } else {
            const channel = getSelectedModelConfig();
            config.llm_config = {model_type: channel.provider, base_url: channel.baseUrl, model: channel.model};
            const key = typedApiKey();
            if (key) config.llm_config.api_key = key;
        }
    } else {
        const modelConfig = isAgentMode() ? {} : getSelectedModelConfig();
        const typedKey = isAgentMode() ? "" : typedApiKey();
        const llmConfig = {
            model_type: modelConfig.provider,
            base_url: modelConfig.baseUrl,
            model: modelConfig.model
        };
        if (typedKey) llmConfig.api_key = typedKey;
        Object.assign(config, buildNoteGenerationSettings(isAgentMode()));
        config.reasoning_effort = byId('reasoningEffort').value;
        config.generation_mode = isAgentMode() ? "agent" : "api";
        if (isAgentMode()) Object.assign(config, agentExecutionConfig());
        config.llm_config = isAgentMode() ? {} : llmConfig;
    }

    // 平台字幕（B 站 AI 字幕 / 抖音）两条路都要靠凭据，与是否调用大模型无关
    const sessdata = byId('sessdata').value.trim();
    if (sessdata) {
        config.bilibili_cookie = {
            sessdata,
            bili_jct: byId('biliJct').value.trim(),
            buvid3: byId('buvid3').value.trim()
        };
    }
    if (douyinCookies) {
        config.douyin_cookie = douyinCookies;
    }
    if (uploadTaskId) config.upload_task_id = uploadTaskId;
    if (resumeTaskId && !forceRestart) config.resume_task_id = resumeTaskId;
    return config;
}

async function uploadLocalFile(file, includeScreenshots = false) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('retain_media', 'true');
    formData.append('include_screenshots', includeScreenshots ? '1' : '0');
    const response = await fetch(`${API_BASE}/upload`, { method: 'POST', body: formData });
    return readResponse(response, '上传失败');
}

function updateProgress(rawProgress) {
    const progress = Math.min(100, Math.max(0, Number(rawProgress) || 0));
    byId('progressFill').style.width = `${progress}%`;
    byId('progressPercent').textContent = `${Math.round(progress)}%`;
    const progressBar = document.querySelector('[role="progressbar"]');
    progressBar.setAttribute('aria-valuenow', String(Math.round(progress)));
}

function updateStep(rawStep) {
    const activeStep = Number(rawStep) || 0;
    document.querySelectorAll('.progress-steps .step').forEach((step, index) => {
        const number = index + 1;
        step.classList.toggle('completed', number < activeStep || activeStep > 6);
        step.classList.toggle('active', number === activeStep);
    });
    byId('progressArea').classList.toggle('llm-active', activeStep === 6 && isTaskActive);
}

function renderTaskAdvisory(message, screenshotWarning = '') {
    const warning = byId('taskScreenshotWarning');
    warning.textContent = screenshotWarning || '';
    warning.hidden = !warning.textContent;
    const advisory = byId('taskAdvisory');
    advisory.textContent = typeof message === 'string' ? message : '';
    advisory.hidden = !advisory.textContent;
}

function clearLogs() {
    byId('logArea').replaceChildren(createLogEntry('等待任务开始'));
}

function addLog(message, type = 'info') {
    const logArea = byId('logArea');
    logArea.appendChild(createLogEntry(message, type, true));
    logArea.scrollTop = logArea.scrollHeight;
}

function updateLogs(logs) {
    const logArea = byId('logArea');
    logArea.replaceChildren(...logs.map((log) => createLogEntry(String(log))));
    logArea.scrollTop = logArea.scrollHeight;
    if (
        !whisperFallbackNotified
        && logs.some((log) => String(log).includes('已自动降级'))
    ) {
        whisperFallbackNotified = true;
        showToast('注意：所选 Whisper 模型未缓存或无法加载，已自动降级为已缓存的模型', 'info');
        // 降级说明本次实际使用了 base，顺手刷新下拉框状态
        refreshWhisperModelHints();
    }
}

function createLogEntry(message, type = 'info', includeTime = false) {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    entry.textContent = includeTime ? `[${new Date().toLocaleTimeString()}] ${message}` : message;
    return entry;
}

async function runDiagnostics() {
    const button = byId('diagBtn');
    const report = byId('diagReport');
    button.disabled = true;
    button.textContent = '自检中…';
    report.hidden = false;
    report.textContent = '正在自检（本机端口 / 系统代理 / DNS / 直连对比，约几秒）…';
    try {
        const [healthVerdict, payload] = await Promise.all([
            probeHealth(),
            fetchWithTimeout(`${API_BASE}/diagnostics`, {}, 20000)
                .then((response) => readResponse(response, '自检请求失败'))
                .catch((error) => ({ ok: false, error: error.message })),
        ]);
        renderDiagnostics(report, payload, healthVerdict);
    } finally {
        button.disabled = false;
        button.textContent = '本机自检';
    }
}

function formatDiagnosticsText(payload, healthVerdict) {
    const lines = [];
    if (payload && payload.ok) {
        const checks = payload.checks || {};
        const service = checks.service || {};
        lines.push(`服务：AI Video Note v${service.version}（PID ${service.pid}，端口 ${service.port}，已运行 ${service.uptime_s} 秒）`);
        const loopback = checks.loopback_http || {};
        lines.push(`本机应答：${loopback.ok
            ? `HTTP ${loopback.status}，${loopback.is_ours ? '是本程序' : '不是本程序！'}`
            : `无应答（${loopback.error || '未知'}）`}`);
        const winsock = checks.winsock || {};
        lines.push(`Winsock：${winsock.ok ? `正常（试绑端口 ${winsock.port}）` : `异常（${winsock.error}）`}`);
        const proxy = checks.system_proxy || {};
        const registry = proxy.registry || {};
        lines.push(`系统代理：环境变量 ${proxy.env || '无'}；Windows 注册表 ${registry.available
            ? (registry.enabled
                ? `已启用 ${registry.server}${registry.listening === false ? '（那个端口上没有进程在听！）' : ''}`
                : '未启用')
            : '读不到'}`);
        Object.entries(checks.dns || {}).forEach(([host, entry]) => {
            lines.push(`DNS ${host}：${entry.ok ? entry.addresses.join(' / ') : `失败（${entry.error}）`}`);
        });
        const describe = (probe) => (probe && probe.ok ? `通（HTTP ${probe.status}）` : `不通（${(probe && probe.error) || '未知'}）`);
        const outbound = checks.outbound || {};
        lines.push(`直连 api.deepseek.com：${describe(outbound.direct)}`);
        lines.push(`走系统代理：${describe(outbound.with_system_proxy)}`);
        lines.push(`扫码登录可用调试端口：${checks.cdp_ports_free} 个`);
        (payload.hints || []).forEach((hint) => lines.push(`→ ${hint}`));
    } else {
        lines.push(`自检请求失败：${(payload && payload.error) || '未知原因'}`);
        lines.push(`本机探测：${healthVerdict}`);
    }
    return lines.join('\n');
}

function renderDiagnostics(report, payload, healthVerdict) {
    report.textContent = formatDiagnosticsText(payload, healthVerdict);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'button ghost compact-button';
    copy.textContent = '复制报告';
    copy.addEventListener('click', () => {
        copyTextToClipboard(report.textContent, '自检报告已复制');
    });
    report.appendChild(document.createElement('br'));
    report.appendChild(copy);
}

let updateOffer = null;

async function loadAutostartSetting() {
    const input = byId('autostartEnabled');
    const status = byId('autostartStatus');
    if (!input) return;
    try {
        const data = await readResponse(await fetchWithTimeout(`${API_BASE}/autostart`, {}, 10000), '读取开机自启动设置失败');
        input.checked = Boolean(data.enabled);
        input.dataset.savedEnabled = String(input.checked);
        input.disabled = !data.supported;
        if (status) status.textContent = data.supported ? '' : '当前系统暂不支持开机自启动';
    } catch (_error) {
        if (status) status.textContent = '读取开机自启动设置失败，请刷新重试';
    }
}

async function saveAutostartSetting() {
    const input = byId('autostartEnabled');
    const status = byId('autostartStatus');
    if (!input || input.disabled) return;
    const previous = input.dataset.savedEnabled === 'true';
    input.disabled = true;
    try {
        const data = await readResponse(await fetchWithTimeout(`${API_BASE}/autostart`, {
            method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({enabled: input.checked})
        }, 10000), '设置开机自启动失败');
        input.checked = Boolean(data.enabled);
        input.dataset.savedEnabled = String(input.checked);
        if (status) status.textContent = '已保存';
    } catch (_error) {
        input.checked = previous;
        if (status) status.textContent = '设置开机自启动失败，请重试';
    } finally { input.disabled = false; }
}

async function openAppLog() {
    const button = byId('viewLogsBtn');
    const status = byId('viewLogsStatus');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
        await readResponse(await fetchWithTimeout(`${API_BASE}/log/open`, {method: 'POST'}, 10000), '打开日志失败');
        if (status) status.textContent = '';
    } catch (_error) {
        if (status) status.textContent = '无法打开日志，请确认日志已生成后重试';
    } finally { button.disabled = false; }
}

async function loadLogRetention() {
    const input = byId('logRetentionDays');
    if (!input) return;
    try {
        const data = await readResponse(await fetchWithTimeout(`${API_BASE}/log-settings`, {}, 10000), '读取日志设置失败');
        input.value = data.days;
        input.dataset.savedDays = String(data.days);
        input.disabled = false;
    } catch (_error) {
        if (byId('logRetentionStatus')) byId('logRetentionStatus').textContent = '读取日志设置失败，请刷新重试';
    }
}

async function saveLogRetention() {
    const input = byId('logRetentionDays');
    const status = byId('logRetentionStatus');
    if (!input || input.disabled) return;
    if (!input.checkValidity()) { input.reportValidity(); return; }
    input.disabled = true;
    try {
        const data = await readResponse(await fetchWithTimeout(`${API_BASE}/log-settings`, {
            method: 'PUT', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({days: Number(input.value)})
        }, 10000), '保存日志设置失败');
        input.value = data.days;
        input.dataset.savedDays = String(data.days);
        if (status) status.textContent = '已保存';
    } catch (_error) {
        input.value = input.dataset.savedDays || '2';
        if (status) status.textContent = '保存日志设置失败，请重试';
    } finally { input.disabled = false; }
}

function renderUpdateReleaseLinks() {
    const github = byId('updateGithubLink');
    if (github) github.hidden = false;
}

let updatePreviousFocus = null;

function renderUpdateOffer() {
    renderUpdateReleaseLinks();
    if (!updateOffer) return;
    const data = updateOffer;
    const language = window.AIVideoNoteI18n?.language || document.documentElement.lang || 'zh-CN';
    const english = language === 'en';
    const notes = data.notes ? data.notes.trim().slice(0, 300) : '';
    const sourceName = data.source_name || (data.source === 'gitee' ? 'Gitee' : 'GitHub');
    byId('updateTitle').textContent = english ? 'New version available' : '发现新版本';
    byId('updateBody').textContent = english
        ? `New version ${data.latest_version} available (current v${data.current_version}).`
            + (notes ? `\n\nRelease notes (excerpt):\n${notes}` : '')
            + `\n\nUpdate source: ${sourceName}. Choose a website below to download the new version.`
        : `发现新版本 ${data.latest_version}（当前 v${data.current_version}）。`
            + (notes ? `\n\n更新内容（节选）：\n${notes}` : '')
            + `\n\n更新来源：${sourceName}。点击下方网站按钮，下载新版本后按发布说明更新。`;
    byId('updateIgnoreBtn').textContent = english ? 'Ignore this update' : '忽略本次更新';
    byId('updateCancelBtn').textContent = english ? 'Cancel' : '取消';
}

function restoreUpdateFocus() {
    const previous = updatePreviousFocus;
    updatePreviousFocus = null;
    if (previous?.isConnected) previous.focus();
}

function showUpdateOffer() {
    const dialog = byId('updateModal');
    if (!dialog.dataset.initialized) {
        dialog.addEventListener('close', () => {
            if (dialog.open) return;
            dialog.hidden = true;
            restoreUpdateFocus();
        });
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
            const controls = [...dialog.querySelectorAll('a[href], button:not([disabled]), [tabindex]')]
                .filter(node => node.tabIndex >= 0 && node.getClientRects().length);
            const first = controls[0], last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault(); last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault(); first?.focus();
            }
        });
        dialog.dataset.initialized = 'true';
    }
    renderUpdateOffer();
    if (!dialog.open) {
        updatePreviousFocus = document.activeElement;
        dialog.hidden = false;
        dialog.showModal();
        byId('updateGithubLink').focus();
    }
}

async function runStartupUpdateCheck() {
    try {
        const language = window.AIVideoNoteI18n?.language || document.documentElement.lang || 'zh-CN';
        const response = await fetchWithTimeout(`${API_BASE}/update/check?language=${encodeURIComponent(language === 'en' ? 'en' : 'zh-CN')}`, {}, 10000);
        const data = await readResponse(response, '检查更新失败');
        if (!data.ok || !data.update_available) return;
        const ignored = (prefs.update && prefs.update.ignored_version) || '';
        if (ignored && ignored === data.latest_version) return;
        updateOffer = data;
        // Render using the current language after the request, not its starting language.
        showUpdateOffer();
    } catch {
        // 启动自检失败不打扰：网络常态问题，托盘菜单里随时可以手动检查
    }
}

function ignoreUpdateOffer() {
    if (updateOffer && updateOffer.latest_version) {
        prefs.update = prefs.update || {};
        prefs.update.ignored_version = updateOffer.latest_version;
        schedulePersist(persistPrefs);
    }
    dismissUpdateOffer();
}

function dismissUpdateOffer() {
    const dialog = byId('updateModal');
    if (dialog.open) dialog.close();
    dialog.hidden = true;
    restoreUpdateFocus();
}

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    byId('toastRegion').appendChild(toast);
    window.setTimeout(() => window.AIVideoNoteMotion ? window.AIVideoNoteMotion.dismissToast(toast) : toast.remove(), 4200);
}


// Each page owns a connection. Closing the last page lets the launcher exit.
let browserSessionSocket = null;
let browserSessionLeaving = false;
function connectBrowserSession() {
    browserSessionLeaving = false;
    if (browserSessionSocket && browserSessionSocket.readyState < 2) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${location.host}/api/browser-session`);
    browserSessionSocket = socket;
    socket.onclose = () => {
        if (browserSessionSocket !== socket) return;
        browserSessionSocket = null;
        if (!browserSessionLeaving) window.setTimeout(connectBrowserSession, 1000);
    };
}
window.addEventListener('pageshow', connectBrowserSession);
window.addEventListener('pagehide', () => {
    if (typeof flushPendingPrefs === 'function') flushPendingPrefs({ keepalive: true });
    browserSessionLeaving = true;
    if (browserSessionSocket) browserSessionSocket.close();
});


let modelDownloadJob = {status:'idle'};
let downloadPollTimer = null;
async function controlModelDownload(action) {
    try {
        const backend = selectedGpuBackend();
        const payload = action === 'resume' ? {model:modelDownloadJob.model,gpu_backend:modelDownloadJob.backend} : {model:byId('whisperModel').value,gpu_backend:backend};
        const response = await fetch(`${API_BASE}/model-download${action === 'pause' ? '/pause' : ''}`, {
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
        });
        await readResponse(response, '下载操作失败');
        await pollModelDownload();
    } catch (error) { byId('modelDownloadProgress').textContent = error.message; }
}
async function pollModelDownload() {
    clearTimeout(downloadPollTimer);
    try {
        const response = await fetch(`${API_BASE}/model-download`,{cache:'no-store'});
        if (!response.ok) {
            downloadPollTimer = setTimeout(pollModelDownload, 5000);
            return;
        }
        const previous = modelDownloadJob.status;
        modelDownloadJob = await response.json();
        const job = modelDownloadJob;
        const active = ['downloading','pausing'].includes(job.status);
        byId('downloadModelBtn').disabled = active;
        byId('pauseModelDownloadBtn').hidden = !active;
        byId('pauseModelDownloadBtn').disabled = job.status === 'pausing';
        byId('resumeModelDownloadBtn').hidden = !['paused','failed'].includes(job.status);
        const labels = {idle:'',downloading:'下载中',pausing:'正在暂停…',paused:'已暂停，继续时会保留下载进度',completed:'模型下载完成',failed:'下载失败'};
        const progress = active && job.file ? `：${job.file}（当前文件 ${job.percent == null ? '大小未知' : job.percent + '%'}，${(job.received / 1048576).toFixed(1)} MB）` : '';
        byId('modelDownloadProgress').textContent = (labels[job.status] || '') + progress + (job.error ? '：' + job.error : '');
        if (previous !== job.status && ['completed','paused','failed'].includes(job.status)) await refreshWhisperModelHints();
        downloadPollTimer = setTimeout(pollModelDownload, active ? 1000 : 5000);
    } catch (_) { downloadPollTimer = setTimeout(pollModelDownload,5000); }
}
let environmentPollTimer = null;
async function checkProjectEnvironment() {
    clearTimeout(environmentPollTimer);
    try {
        const response = await fetch(`${API_BASE}/environment`,{cache:'no-store'});
        const data = await readResponse(response, '环境检查失败');
        const running = data.repair.status === 'running';
        byId('repairEnvironmentBtn').disabled = running || !data.can_repair;
        const lines = data.checks.map(item => `${item.ok ? '✓' : '✗'} ${item.name}：${item.detail}`);
        if (data.repair.status !== 'idle') {
            lines.push('',{running:'正在修复…',completed:'修复完成，请关闭页面后重新启动软件。',failed:'修复失败，请检查下方信息后重试。'}[data.repair.status] || '');
            lines.push(...data.repair.log.slice(-8));
        }
        byId('environmentResult').textContent = lines.join('\n');
        if (running) environmentPollTimer = setTimeout(checkProjectEnvironment,1000);
    } catch (error) { byId('environmentResult').textContent = error.message; }
}
async function repairProjectEnvironment() {
    byId('repairEnvironmentBtn').disabled = true;
    try {
        const response = await fetch(`${API_BASE}/environment/repair`,{method:'POST'});
        await readResponse(response, '无法开始修复');
        await checkProjectEnvironment();
    } catch (error) {
        byId('environmentResult').textContent = error.message;
        byId('repairEnvironmentBtn').disabled = false;
    }
}


function isAgentMode() { return byId('generationMode')?.value === 'agent'; }
function showAgentWaiting(task = {}) {
    if (task?.task_id && typeof upsertActiveTaskState === 'function') upsertActiveTaskState(task.task_id, task);
    setTaskActive(false);
    byId('agentResultPanel').hidden = false;
    if (byId('agentAutomaticActions')) byId('agentAutomaticActions').hidden = Boolean(task.agent_auto_running);
    if (byId('agentManualFallback')) byId('agentManualFallback').hidden = false;
    byId('taskAdvisory').hidden = !(task.advisory || task.screenshot_warning);
    const waitingMessage = byId('agentWaitingMessage');
    if (waitingMessage) {
        waitingMessage.textContent = task.agent_auto_running
            ? 'agent 正在后台自动处理，完成后会显示笔记和下载按钮，无需复制任务包或手动导入。'
            : '材料已准备好，请在已连接 MCP 的 agent 中说“处理待生成笔记”，结果会自动回到网页。';
    }
    byId('cancelTaskBtn').hidden = false;
    byId('cancelTaskBtn').disabled = false;
    setTaskState('awaiting_agent', task.agent_auto_running ? 'agent 正在自动生成' : '等待 agent 生成');
    if (byId('agentAutoRetryBtn')) byId('agentAutoRetryBtn').disabled = Boolean(task.agent_auto_running);
    byId('networkState').textContent = '材料已准备好';
    if (!isSubmitting && !(typeof atConcurrentTaskLimit === 'function' && atConcurrentTaskLimit())) setSubmitButton(false, '提交新任务');
}
async function copyAgentPacket() {
    const taskId = currentTaskId;
    try {
        let offset = 0, packet, segments = [];
        do {
            const response = await fetch(`${API_BASE}/agent/jobs/${encodeURIComponent(taskId)}?offset=${offset}&limit=500`, {cache:'no-store'});
            packet = await readResponse(response, '读取任务材料失败');
            segments.push(...packet.segments); offset = packet.next_offset;
        } while (offset !== null && offset !== undefined);
        const text = `任务 ID：${taskId}\n标题：${packet.title}\n\n${packet.prompt}\n\n设置：${JSON.stringify(packet.settings, null, 2)}\n\n字幕资料：\n${segments.map(s => `[${s.start}-${s.end}秒] ${s.text}`).join('\n')}\n\n截图引用：${JSON.stringify(packet.screenshots)}\n候选截图分组：${JSON.stringify(packet.candidate_groups || [])}\n\n完成后将笔记正文粘贴到网页中的同一任务并提交。`;
        await copyTextToClipboard(text, '任务包已复制');
    } catch (error) { showToast(error.message, 'error'); }
}
async function importAgentResult() {
    const taskId = currentTaskId;
    const markdown = byId('agentResultText').value.trim();
    if (!markdown) { showToast('请先填写笔记正文', 'error'); return; }
    byId('importAgentResultBtn').disabled = true;
    try {
        const response = await fetch(`${API_BASE}/agent/jobs/${encodeURIComponent(taskId)}/import`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({markdown})});
        await readResponse(response, '导入结果失败');
        if (taskId === currentTaskId) await openRecentTask(taskId);
    } catch (error) { showToast(error.message, 'error'); }
    finally { byId('importAgentResultBtn').disabled = false; }
}

// The native tray runs outside the browser, so send the UI preference to it.
window.syncNativeLanguage = async function(language) {
    try {
        await fetch(`${API_BASE}/ui/language`, {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({language})
        });
    } catch (error) {
        console.debug('Native language sync unavailable', error);
    }
};

function agentExecutionConfig(options = {}) {
    const execution = options.forceAuto ? 'auto' : (byId('agentExecution')?.value || 'manual');
    const provider = byId('agentProvider')?.value || 'codex';
    if (execution === 'auto' && ((byId('agentModel')?.value === '__custom__' && !selectedAgentModel()) || !/^(?:[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,127})?$/.test(selectedAgentModel()))) throw new Error('请填写有效的模型 ID');
    let command = [];
    if (execution === 'auto' && provider === 'custom') {
        try { command = JSON.parse(byId('agentCommand').value); } catch { throw new Error('命令参数必须是 JSON 字符串数组'); }
        if (!Array.isArray(command) || !command.length || !command.every(a => typeof a === 'string' && a)) throw new Error('命令参数必须是 JSON 字符串数组');
        if (selectedAgentModel() && !command.some(arg => arg.includes('{model}'))) throw new Error('自定义命令指定模型时，请在参数列表中使用 {model}');
    }
    return {agent_execution: execution, agent_provider: provider, agent_command: command, agent_model: execution === 'auto' ? selectedAgentModel() : '', agent_reasoning_effort: provider === 'codex' && execution === 'auto' ? byId('agentReasoningEffort')?.value || 'default' : 'default'};
}
async function checkAgentRuntime() {
    try {
        const response = await fetch(`${API_BASE}/agent/runtime`, {cache:'no-store'});
        const data = await readResponse(response, '检测 agent 失败');
        agentModelCatalogs = data.agent_models || {codex: data.codex_models || []};
        agentModelCatalog = agentModelCatalogs[byId('agentProvider')?.value || 'codex'] || [];
        renderAgentModelOptions(selectedAgentModel(), byId('agentReasoningEffort')?.value || 'default');
        const status = byId('agentRuntimeStatus');
        status.replaceChildren();
        for (const [key, name] of [['codex', 'Codex'], ['claude', 'Claude Code（命令行版）'], ['antigravity', 'Antigravity CLI'], ['qwen', 'Qwen Code']]) {
            const item = document.createElement('span');
            item.className = 'agent-runtime-item';
            item.textContent = name + ': ' + (data[key] ? '已检测到' : '未检测到');
            status.appendChild(item);
        }
    } catch (error) { byId('agentRuntimeStatus').textContent = error.message; }
}
async function retryAgentAuto() {
    const taskId = currentTaskId;
    byId('agentAutoRetryBtn').disabled = true;
    try {
        const config = agentExecutionConfig({ forceAuto: true });
        const response = await fetch(`${API_BASE}/agent/jobs/${encodeURIComponent(taskId)}/auto`, {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(config)
        });
        await readResponse(response, '启动自动处理失败');
        showToast('已启动自动处理，结果会回到网页', 'success');
    } catch (error) { showToast(error.message, 'error'); }
    finally { byId('agentAutoRetryBtn').disabled = false; }
}
document.addEventListener('DOMContentLoaded', () => {
    for (const id of ['agentExecution','agentCommand','agentCustomModel','agentReasoningEffort']) bindListener(id, 'change', () => {persistGlobals(); updateGenerationSettings();});
    bindListener('agentProvider', 'change', switchAgentModelProvider);
    bindListener('agentModel', 'change', () => { updateAgentModelFields(); persistGlobals(); });
    bindListener('checkAgentRuntimeBtn','click',checkAgentRuntime);
    checkAgentRuntime();
    bindListener('agentAutoRetryBtn','click',retryAgentAuto);
});

async function refreshBiliSavedLogin() {
    try {
        const response = await fetch(`${API_BASE}/bili-credentials`, {cache:'no-store'});
        const data = await readResponse(response, '读取登录状态失败');
        biliSavedLogin = Boolean(data.saved);
        byId('biliLogoutBtn').hidden = !biliSavedLogin;
        byId('biliLoginStatus').textContent = biliSavedLogin ? '已保存登录状态（本机）' : '';
        updateBiliHint();
    } catch (error) { byId('biliLoginStatus').textContent = error.message; }
}
async function saveBiliLogin() {
    const credentials = {sessdata:byId('sessdata').value.trim(), bili_jct:byId('biliJct').value.trim(), buvid3:byId('buvid3').value.trim()};
    if (!credentials.sessdata) throw new Error('请先扫码登录或填写 SESSDATA');
    const response = await fetch(`${API_BASE}/bili-credentials`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials)});
    await readResponse(response, '保存登录状态失败');
    await refreshBiliSavedLogin();
}
async function logoutBili() {
    const button = byId('biliLogoutBtn'); button.disabled = true;
    try {
        await cancelBiliLogin();
        const response = await fetch(`${API_BASE}/bili-credentials`, {method:'DELETE'});
        await readResponse(response, '退出登录失败');
        for (const id of ['sessdata','biliJct','buvid3']) byId(id).value = '';
        biliSavedLogin = false;
        await refreshBiliSavedLogin();
        showToast('已退出登录并清除本机凭据', 'success');
    } catch (error) {showToast(error.message, 'error');}
    finally {button.disabled = false;}
}

window.addEventListener('ui-language-changed', (event) => {
    renderUpdateOffer();
    renderNoteSaveLocation();
    syncDocumentTitle();
    renderActiveTasksBadge();
    if (!isSubmitting) resetSubmitLabel();
    if (Array.isArray(historyItems) && historyItems.length) renderRecentTasks(historyItems);
    if (!byId('noteLanguage')) return;
    if (event.detail?.userInitiated || !prefs.global.note_language) {
        const language = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
        byId('noteLanguage').value = language;
        if (event.detail?.userInitiated) {
            prefs.global.note_language = language;
            persistPrefs();
        }
    }
});

let agentModelCatalog = [];
let agentModelCatalogs = {};
let activeAgentModelProvider = 'codex';
function switchAgentModelProvider() {
    prefs.global.agent_models ||= {};
    prefs.global.agent_models[activeAgentModelProvider] = {model:selectedAgentModel(), effort:byId('agentReasoningEffort')?.value || 'default'};
    activeAgentModelProvider = byId('agentProvider').value;
    agentModelCatalog = agentModelCatalogs[activeAgentModelProvider] || [];
    const saved = prefs.global.agent_models[activeAgentModelProvider] || {};
    renderAgentModelOptions(saved.model || '', saved.effort || 'default');
    persistGlobals();
    updateGenerationSettings();
}
const AGENT_EFFORTS = ['minimal','low','medium','high','xhigh','max','ultra'];
function selectedAgentModel() {
    const choice = byId('agentModel')?.value || '';
    return choice === '__custom__' ? (byId('agentCustomModel')?.value || '').trim() : choice;
}
function renderAgentModelOptions(model = '', effort = 'default') {
    const select = byId('agentModel');
    if (!select) return;
    agentModelCatalog = agentModelCatalogs[byId('agentProvider')?.value || 'codex'] || [];
    const catalog = agentModelCatalog.filter(m => m && typeof m.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,127}$/.test(m.id));
    select.innerHTML = '<option value="">客户端默认模型</option>' + catalog.map(m => `<option data-no-i18n value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`).join('') + '<option value="__custom__">手动填写模型 ID</option>';
    select.value = !model ? '' : catalog.some(m => m.id === model) ? model : '__custom__';
    if (byId('agentCustomModel')) byId('agentCustomModel').value = model;
    updateAgentModelFields(effort);
    const hint = byId('agentModelHint');
    if (hint) hint.textContent = catalog.length
        ? '已读取本机模型名称；列表不代表账号权限，实际可用性由客户端确认。'
        : '未读取到模型列表，可手动填写模型 ID，或使用客户端默认模型。';
}
function updateAgentModelFields(effort = byId('agentReasoningEffort')?.value || 'default') {
    const field = byId('agentCustomModelField');
    if (field) field.hidden = byId('agentModel')?.value !== '__custom__';
    const select = byId('agentReasoningEffort');
    if (!select) return;
    const current = agentModelCatalog.find(m => m.id === selectedAgentModel());
    const allowed = current?.reasoning_efforts?.length ? AGENT_EFFORTS.filter(e => current.reasoning_efforts.includes(e)) : AGENT_EFFORTS;
    select.innerHTML = '<option value="default">客户端默认</option>' + allowed.map(e => `<option value="${e}">${e}</option>`).join('');
    select.value = allowed.includes(effort) ? effort : 'default';
}
function showAgentRunSummary(task) {
    byId('agentResultPanel').hidden = false;
    byId('agentWaitingMessage').textContent = task.status === 'completed'
        ? 'agent 处理已完成，笔记和下载文件已就绪。'
        : 'agent 本次处理已停止，可查看运行记录。';
    if (byId('agentAutomaticActions')) byId('agentAutomaticActions').hidden = true;
    if (byId('agentManualFallback')) byId('agentManualFallback').hidden = true;
}

function renderAgentRunInfo(runtime) {
    const panel = byId('agentRunInfo');
    if (!panel) return;
    panel.hidden = !runtime;
    if (!runtime) { panel.textContent = ''; return; }
    const unknown = ['starting','running'].includes(runtime.state) ? '等待客户端报告' : '未报告';
    const requestedEffort = runtime.requested_reasoning_effort === 'default' || !runtime.requested_reasoning_effort ? '客户端默认' : runtime.requested_reasoning_effort;
    const reportedEffort = runtime.reported_reasoning_effort === 'none' ? 'none（未启用额外推理）' : runtime.reported_reasoning_effort || unknown;
    const effort = (value, raw) => runtime.provider === 'Codex'
        ? `<span class="agent-effort-inline"><span>推理强度</span>：<span${raw ? ' data-no-i18n' : ''}>${escapeHtml(value)}</span></span>` : '';
    const requestedModel = runtime.requested_model ? `<span data-no-i18n>${escapeHtml(runtime.requested_model)}</span>` : '<span>客户端默认</span>';
    const reportedModel = runtime.reported_model ? `<span data-no-i18n>${escapeHtml(runtime.reported_model)}</span>` : `<span>${escapeHtml(unknown)}</span>`;
    panel.innerHTML = `<strong>agent 后台处理</strong><dl class="agent-model-details">`
        + `<div><dt>请求模型</dt><dd>${requestedModel}${effort(requestedEffort, Boolean(runtime.requested_reasoning_effort && runtime.requested_reasoning_effort !== 'default'))}</dd></div>`
        + `<div><dt>客户端报告模型</dt><dd>${reportedModel}${effort(reportedEffort, Boolean(runtime.reported_reasoning_effort && runtime.reported_reasoning_effort !== 'none'))}</dd></div></dl>`
        + `<small class="agent-current-stage"><span data-no-i18n>${escapeHtml(runtime.provider || 'Agent')}</span> · <span>${escapeHtml(runtime.stage || '笔记生成')}</span></small>`;

}
