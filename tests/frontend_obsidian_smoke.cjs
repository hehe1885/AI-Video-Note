const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.join(__dirname, '..', 'frontend');
const page = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
const nodes = new Map([...page.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, {
    value: '', checked: false, hidden: false, disabled: false, textContent: '', dataset: {}
}]));
let timerCallback;
let detectedRequest;
const sandbox = {
    document: {
        addEventListener() {},
        getElementById: id => nodes.get(id),
        querySelector: selector => selector.includes('outputMode') ? {value: 'note'} : null,
    },
    window: {addEventListener() {}},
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
const sources = ['api.js', 'tasks.js', 'settings.js', 'script.js'].map(name =>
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
    console.log('Obsidian detection, manual overrides, and Whisper language reach submission');
})().catch(error => { console.error(error); process.exitCode = 1; });
