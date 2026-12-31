const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.join(__dirname, '..', 'frontend');
const page = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
const nodes = new Map([...page.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, {
    value: '', checked: false, hidden: false, disabled: false, textContent: '', dataset: {}, setAttribute() {}
}]));
for (const [, id, body] of page.matchAll(/<select\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    nodes.get(id).options = [...body.matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)]
        .map(([, value, textContent]) => ({value, textContent}));
}
let timerCallback;
let detectedRequest;
const sandbox = {
    document: {
        addEventListener() {},
        documentElement: {},
        getElementById: id => nodes.get(id),
        querySelector: selector => selector.includes('outputMode') ? {value: 'note'} : null,
    },
    window: {addEventListener() {}, dispatchEvent() {}},
    navigator: {language: 'zh-CN'},
    CustomEvent: class {},
    location: {origin: 'http://127.0.0.1:8765'},
    setTimeout(callback) { timerCallback = callback; return Symbol('timer'); },
    clearTimeout() {},
    detectVault: async (url, options) => {
        detectedRequest = [url, JSON.parse(options.body)];
        return {
            ok: true,
            json: async () => ({
                config_loaded: true,
                note_directory: 'D:/Notes/Vault/摄影教程/色彩基础',
                attachment_directory: 'D:/Notes/Vault/picture',
                link_format: 'relative',
                use_markdown_links: true,
            }),
        };
    },
};
vm.createContext(sandbox);
const sources = ['locales/en.js', 'i18n.js', 'api.js', 'tasks.js', 'settings.js', 'script.js'].map(name =>
    fs.readFileSync(path.join(frontend, name), 'utf8'));
vm.runInContext(sources.join('\n'), sandbox);
const run = code => vm.runInContext(code, sandbox);
const set = (id, value) => { nodes.get(id).value = value; };

(async () => {
    assert.equal(run('defaultPrefs().global.obsidian_follow_config'), true);
    nodes.get('obsidianFollowConfig').checked = true;
    set('formatSelect', 'obsidian');
    set('summaryStyle', 'faithful');
    set('obsidianVault', 'D:/Notes/Vault');
    set('obsidianNoteFolder', '摄影教程/色彩基础');
    set('whisperLanguage', 'zh');
    run("getSelectedModelConfig = () => ({provider:'custom', baseUrl:'http://localhost/v1', model:'test'});"
        + " typedApiKey = () => ''; biliPagesPanelVisible = () => false;"
        + " fetchWithTimeout = detectVault; updateObsidianSettings()");
    assert.equal(nodes.get('obsidianManualConfig').hidden, true);
    await timerCallback();
    assert.ok(detectedRequest[0].endsWith('/api/obsidian/detect-config'));
    assert.deepEqual(detectedRequest[1], {vault: 'D:/Notes/Vault', note_folder: '摄影教程/色彩基础'});
    assert.match(nodes.get('obsidianPathPreview').textContent, /picture\n图片链接：标准 Markdown · 笔记目录相对路径/);
    const config = JSON.parse(run("JSON.stringify(buildSummarizeConfig('https://example.com/video', null))"));
    assert.deepEqual(config.obsidian, {...detectedRequest[1], follow_obsidian_config: true});
    assert.equal(config.whisper_language, 'zh');

    nodes.get('obsidianFollowConfig').checked = false;
    set('obsidianAttachmentMode', 'note_folder');
    set('obsidianLinkFormat', 'absolute');
    set('obsidianLinkSyntax', 'wiki');
    run('updateObsidianSettings()');
    assert.equal(nodes.get('obsidianManualConfig').hidden, false);
    const manual = JSON.parse(run("JSON.stringify(buildSummarizeConfig('https://example.com/video', null).obsidian)"));
    assert.equal(manual.follow_obsidian_config, false);
    assert.equal(manual.attachment_mode, 'note_folder');
    assert.equal(manual.link_format, 'absolute');
    assert.equal(manual.use_markdown_links, false);

    const promptInSidebar = /<details[^>]+id="aiAccessSettings"[^>]*>[\s\S]*?<button[^>]+id="exportAgentPromptBtn"[^>]+hidden\s*>\s*导出提示词<\/button>\s*<details[^>]+id="agentChatConnectionSection"/;
    assert.ok(promptInSidebar.test(page), 'Prompt export is above the Agent chat connection disclosure');
    set('generationMode', 'api');
    run('updateGenerationSettings()');
    assert.equal(nodes.get('exportAgentPromptBtn').hidden, true);
    set('generationMode', 'agent');
    set('agentExecution', 'manual');
    run('updateGenerationSettings()');
    assert.equal(nodes.get('exportAgentPromptBtn').hidden, false);
    set('agentExecution', 'auto');
    run('updateGenerationSettings()');
    assert.equal(nodes.get('agentChatConnectionSection').hidden, true);
    assert.equal(nodes.get('exportAgentPromptBtn').hidden, false);
    set('processingMode', 'reuse');
    set('transcriptReviewMode', 'note');
    set('noteLanguage', 'zh-CN');
    set('timelineMode', 'none');
    set('aiCommentary', 'end');
    set('sourceLinkPosition', 'start');
    set('textDetail', 'brief');
    set('whisperModel', 'turbo');
    set('screenshotDensity', 'medium');
    set('videoEncoding', 'size');
    set('videoResolution', '1080');
    set('videoDownloadDirectory', 'D:/Videos');
    set('customPrompt', '解释原理\n保留用户提供的例子。');
    set('obsidianAttachmentMode', 'specified_folder');
    set('obsidianAttachmentFolder', 'picture');
    set('sessdata', 'sensitive-cookie');
    set('mcpTransport', 'sse');
    nodes.get('useGpu').checked = true;
    nodes.get('obsidianCallouts').checked = true;
    run('visionPreference = true; cropPreference = true');
    const mcp = run("buildAgentPrompt('mcp')");
    const skill = run("buildAgentPrompt('skill')");
    assert.match(mcp, /127\.0\.0\.1:8765\/mcp\/sse/);
    assert.match(skill, /使用已安装的 AI Video Note Skill/);
    assert.doesNotMatch(skill, /\/mcp\//);
    for (const prompt of [mcp, skill]) {
        assert.doesNotMatch(prompt, /[\x60{}]|^#|create_agent_note_job|--settings-file|sensitive-cookie|llm_config/m);
        for (const phrase of [
            '用中文撰写笔记', '详细笔记', '简略', '笔记中不添加时间线', '在笔记末尾单独添加 AI 点评',
            '把原视频链接放在笔记开头', '复用已有字幕', '仅笔记模式开启', '原始时间轴',
            'Whisper 的 turbo 模型', '锁定中文', '显卡加速', '配图密度为“中等”', '视觉核对',
            '允许保守地自动裁剪', '优先 H.265', '1080p', 'D:/Videos', 'Obsidian 笔记',
            'D:/Notes/Vault', '摄影教程/色彩基础', '指定的文件夹', '附件文件夹填写“picture”',
            'Wiki 双链', '仓库根目录路径', '不添加主题标签', '使用提示块', '不生成笔记属性',
            nodes.get('customPrompt').value
        ]) assert.ok(prompt.includes(phrase), phrase);
    }
    assert.equal(mcp.split('\n\n').slice(2).join('\n\n'), skill.split('\n\n').slice(2).join('\n\n'));

    nodes.get('obsidianFollowConfig').checked = true;
    nodes.get('timedScreenshots').checked = true;
    set('screenshotInterval', '45');
    const timed = run("buildAgentPrompt('skill')");
    assert.match(timed, /每隔 45 秒截一张图，不使用 AI 选图、视觉核对或自动裁剪/);
    assert.match(timed, /跟随 Obsidian 仓库设置/);
    assert.doesNotMatch(timed, /配图密度|附件文件夹填写/);

    set('customPrompt', 'Explain the theory.\nKeep the original examples.');
    set('obsidianNoteFolder', 'Photography/Color');
    run("window.AIVideoNoteI18n.setLanguage('en', false)");
    const englishMcp = run("buildAgentPrompt('mcp')");
    const englishSkill = run("buildAgentPrompt('skill')");
    assert.match(englishMcp, /Use the AI Video Note MCP connection/);
    assert.match(englishSkill, /Use the installed AI Video Note Skill/);
    for (const prompt of [englishMcp, englishSkill]) {
        assert.doesNotMatch(prompt, /[\x60{}\u4e00-\u9fff]|^#|--settings-file/m);
        for (const phrase of [
            'Write the note in Chinese', 'Detailed notes', 'AI commentary section at the end',
            'Whisper turbo', 'Force Chinese', 'every 45 seconds', 'Photography/Color',
            'Follow the Obsidian vault settings', nodes.get('customPrompt').value
        ]) assert.ok(prompt.includes(phrase), phrase);
    }
    set('formatSelect', 'docx');
    set('noteSaveDirectory', 'D:/Notes/Exported');
    const word = run("buildAgentPrompt('skill')");
    assert.match(word, /Word.*\.docx/);
    assert.match(word, /Save the note to “D:\/Notes\/Exported”/);
    assert.doesNotMatch(word, /Obsidian/);
    console.log('Natural-language prompt export passes in Chinese and English for MCP and Skill');
})().catch(error => { console.error(error); process.exitCode = 1; });
