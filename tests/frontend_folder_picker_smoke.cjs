const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const front=path.join(__dirname,'../frontend');
const page=fs.readFileSync(path.join(front,'index.html'),'utf8');
const nodes=new Map([...page.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,{value:'',disabled:false,hidden:false,textContent:''}]));
let saved=0,requests=0,next={directory:'D:/Notes',cancelled:false},failure=false;
let requestBody;
const sandbox={console,URL,setTimeout,clearTimeout,document:{getElementById:id=>nodes.get(id),querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}},window:{addEventListener(){}},fetch:async(url,opts)=>{
    requests++;assert.equal(url,'/api/note-directory/select');assert.equal(opts.method,'POST');
    requestBody = JSON.parse(opts.body);
    assert.equal(nodes.get('chooseNoteDirectoryBtn').disabled,true);
    if(failure)throw new Error('offline');
    return {ok:true,json:async()=>next};
}};
vm.createContext(sandbox);vm.runInContext(['api.js','tasks.js','settings.js','gpu-runtime.js','script.js','note-view.js'].map(name => fs.readFileSync(path.join(front,name),'utf8')).join('\n'),sandbox);
const run=code=>vm.runInContext(code,sandbox);
sandbox.saved=()=>saved++;
run('persistGlobals=()=>saved();showToast=()=>{}');
(async()=>{
    assert.ok(page.includes('id="noteSaveDirectory" type="hidden"'));
    await run('chooseNoteSaveDirectory()');
    assert.equal(nodes.get('noteSaveDirectory').value,'D:/Notes');assert.equal(saved,1);
    assert.equal(nodes.get('noteSaveDirectoryLabel').textContent,'D:/Notes');
    assert.equal(nodes.get('chooseNoteDirectoryBtn').disabled,false);
    next={cancelled:true,directory:''};await run('chooseNoteSaveDirectory()');
    assert.equal(nodes.get('noteSaveDirectory').value,'D:/Notes');assert.equal(saved,1);
    failure=true;await run('chooseNoteSaveDirectory()');
    assert.equal(nodes.get('noteSaveDirectory').value,'D:/Notes');assert.equal(nodes.get('chooseNoteDirectoryBtn').disabled,false);
    run('resetNoteSaveDirectory()');assert.equal(saved,2);assert.equal(nodes.get('noteSaveDirectory').value,'');
    assert.equal(nodes.get('resetNoteDirectoryBtn').hidden,true);
    run('currentTaskId="t1"; isTaskActive=true; renderNoteSaveLocation();');
    await run('chooseNoteSaveDirectory()');
    assert.equal(requests,4,'Directory picker stays available while under the 3-task limit');
    run(`upsertActiveTaskState('t1',{status:'processing'});upsertActiveTaskState('t2',{status:'processing'});upsertActiveTaskState('t3',{status:'processing'});`);
    assert.equal(nodes.get('chooseNoteDirectoryBtn').disabled,true,'Directory picker disables at the 3-task limit');
    await run('chooseNoteSaveDirectory()');
    assert.equal(requests,4,'Directory picker refuses requests when 3 tasks are active');
    run('resetNoteSaveDirectory()');assert.equal(saved,2);
    run(`removeActiveTaskState('t3');`);
    assert.equal(nodes.get('chooseNoteDirectoryBtn').disabled,false,'Directory picker re-enables below the 3-task limit');
    console.log('Native folder picker UI: selection, cancel, failure, reset and task guard passed');

    failure = false;
    let previews = 0;
    sandbox.refreshPreview = () => previews++;
    run('updateObsidianSettings = refreshPreview');
    const vault = nodes.get('obsidianVault');
    const noteFolder = nodes.get('obsidianNoteFolder');
    const button = nodes.get('chooseObsidianNoteFolderBtn');
    const initialRequestCount = requests;
    await run("chooseNoteSaveDirectory('obsidianNoteFolder')");
    assert.equal(requests, initialRequestCount, 'Select the vault before opening the note folder picker');

    vault.value = 'D:/Notes';
    noteFolder.value = '旧目录';
    next = {directory: 'D:/Notes/摄影教程/色彩基础', relative_directory: '摄影教程/色彩基础', cancelled: false};
    const choosing = run("chooseNoteSaveDirectory('obsidianNoteFolder')");
    assert.equal(button.disabled, true);
    await choosing;
    assert.deepEqual(requestBody, {current_directory: '旧目录', vault: 'D:/Notes', language: 'zh-CN'});
    assert.equal(noteFolder.value, '摄影教程/色彩基础');
    assert.equal(vault.value, 'D:/Notes');
    assert.equal(previews, 1);
    assert.equal(saved, 3);
    assert.equal(button.disabled, false);

    next = {directory: '', cancelled: true};
    await run("chooseNoteSaveDirectory('obsidianNoteFolder')");
    assert.equal(noteFolder.value, '摄影教程/色彩基础');
    assert.equal(saved, 3);

    next = {directory: 'D:/Notes', relative_directory: '', cancelled: false};
    await run("chooseNoteSaveDirectory('obsidianNoteFolder')");
    assert.equal(noteFolder.value, '', 'Selecting the vault root clears the relative folder');
    assert.equal(previews, 2);
    assert.equal(saved, 4);
    console.log('Obsidian note picker keeps the relative path, handles cancel and root, and refreshes the preview');

    noteFolder.value = '摄影教程/色彩基础';
    nodes.get('obsidianAttachmentMode').value = 'note_subfolder';
    nodes.get('obsidianAttachmentFolder').value = 'attachments';
    nodes.get('obsidianFollowConfig').checked = true;
    const beforeAttachmentPicker = requests;
    await run("chooseNoteSaveDirectory('obsidianAttachmentFolder')");
    assert.equal(requests, beforeAttachmentPicker, 'Attachment picking is available in manual mode only');

    nodes.get('obsidianFollowConfig').checked = false;
    next = {directory: 'D:/Notes/摄影教程/色彩基础/图片', relative_directory: '图片', cancelled: false};
    await run("chooseNoteSaveDirectory('obsidianAttachmentFolder')");
    assert.deepEqual(requestBody, {
        vault: 'D:/Notes', base_folder: '摄影教程/色彩基础', current_directory: 'attachments', language: 'zh-CN'
    });
    assert.equal(nodes.get('obsidianAttachmentFolder').value, '图片');

    nodes.get('obsidianAttachmentMode').value = 'specified_folder';
    next = {directory: 'D:/Notes/Pictures/Video', relative_directory: 'Pictures/Video', cancelled: false};
    await run("chooseNoteSaveDirectory('obsidianAttachmentFolder')");
    assert.equal(requestBody.base_folder, '');
    assert.equal(nodes.get('obsidianAttachmentFolder').value, 'Pictures/Video');
    assert.equal(noteFolder.value, '摄影教程/色彩基础');
    assert.equal(previews, 4);
    assert.equal(saved, 6);
    console.log('Manual attachment picker uses the selected note folder or vault root');
})().catch(error=>{console.error(error);process.exitCode=1;});
