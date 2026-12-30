import sys
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from backend import folder_picker, main

def fake_tk(monkeypatch, response):
    events=[]
    class Root:
        def withdraw(self): events.append("withdraw")
        def attributes(self,*args): events.append(args)
        def destroy(self): events.append("destroy")
    def askdirectory(**kwargs):
        events.append(kwargs)
        if isinstance(response,Exception): raise response
        return response
    monkeypatch.setitem(sys.modules,"tkinter",SimpleNamespace(Tk=Root,filedialog=SimpleNamespace(askdirectory=askdirectory)))
    return events

def test_native_selection_and_cancel(tmp_path,monkeypatch):
    events=fake_tk(monkeypatch,str(tmp_path))
    assert folder_picker.choose_directory(str(tmp_path),language="en")==str(tmp_path.resolve())
    assert events[-1]=="destroy"
    options=events[-2]
    assert options["initialdir"]==str(tmp_path) and options["mustexist"] is True
    assert options["title"]=="Select note save folder"
    fake_tk(monkeypatch,"")
    assert folder_picker.choose_directory()==""

def test_failure_releases_dialog_lock(monkeypatch):
    events=fake_tk(monkeypatch,RuntimeError("dialog unavailable"))
    with pytest.raises(RuntimeError):folder_picker.choose_directory()
    assert events[-1]=="destroy" and not folder_picker._dialog_lock.locked()
    fake_tk(monkeypatch,"")
    assert folder_picker.choose_directory()==""

def test_busy_picker_does_not_open_another_window(monkeypatch):
    folder_picker._dialog_lock.acquire()
    try:
        with pytest.raises(folder_picker.PickerBusyError):folder_picker.choose_directory()
    finally:folder_picker._dialog_lock.release()

@pytest.mark.asyncio
async def test_selection_api_cancel_success_and_errors(tmp_path,monkeypatch):
    monkeypatch.setattr(main,"WORKSPACE_DIR",tmp_path)
    for value in ["",str(tmp_path)]:
        monkeypatch.setattr(folder_picker,"choose_directory",lambda *a,**kw:value)
        result=await main.select_note_directory(main.NoteDirectorySelection())
        assert result=={"directory":value,"cancelled":not bool(value)}
    for error,status in [(folder_picker.PickerBusyError("busy"),409),(RuntimeError("broken"),503)]:
        def fail(*a,**kw):raise error
        monkeypatch.setattr(folder_picker,"choose_directory",fail)
        with pytest.raises(HTTPException) as info:await main.select_note_directory(main.NoteDirectorySelection())
        assert info.value.status_code==status


@pytest.mark.parametrize("selection", ["subfolder", "root", "outside", "cancel"])
async def test_select_obsidian_note_folder_relative_to_vault(tmp_path, monkeypatch, selection):
    vault = tmp_path / "仓库"
    notes = vault / "摄影教程" / "色彩基础"
    notes.mkdir(parents=True)
    outside = tmp_path / "仓库备份"
    outside.mkdir()
    directories = {"subfolder": str(notes), "root": str(vault), "outside": str(outside), "cancel": ""}
    events = fake_tk(monkeypatch, directories[selection])
    request = main.NoteDirectorySelection(vault=str(vault), current_directory="摄影教程/色彩基础")

    if selection == "outside":
        with pytest.raises(HTTPException) as error:
            await main.select_note_directory(request)
        assert error.value.status_code == 422
    else:
        result = await main.select_note_directory(request)
        assert result["cancelled"] == (selection == "cancel")
        if selection == "cancel":
            assert "relative_directory" not in result
        else:
            assert result["relative_directory"] == ("摄影教程/色彩基础" if selection == "subfolder" else "")
    assert events[-2]["initialdir"] == str(notes)


async def test_obsidian_picker_falls_back_to_vault_for_invalid_initial_folder(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    events = fake_tk(monkeypatch, "")
    await main.select_note_directory(main.NoteDirectorySelection(vault=str(vault), current_directory="../outside"))
    assert events[-2]["initialdir"] == str(vault)


@pytest.mark.parametrize("relative_to_note", [False, True])
@pytest.mark.parametrize("selection", ["inside", "base", "outside"])
async def test_select_obsidian_attachment_folder(tmp_path, monkeypatch, relative_to_note, selection):
    vault = tmp_path / "vault"
    notes = vault / "notes"
    base = notes if relative_to_note else vault
    attachment = base / "图片" / "照片"
    attachment.mkdir(parents=True)
    outside = vault / "shared" if relative_to_note else tmp_path / "elsewhere"
    outside.mkdir()
    paths = {"inside": attachment, "base": base, "outside": outside}
    events = fake_tk(monkeypatch, str(paths[selection]))
    request = main.NoteDirectorySelection(vault=str(vault), base_folder="notes" if relative_to_note else "")

    if selection == "inside":
        result = await main.select_note_directory(request)
        assert result["relative_directory"] == "图片/照片"
    else:
        with pytest.raises(HTTPException) as error:
            await main.select_note_directory(request)
        assert error.value.status_code == 422
    assert events[-2]["initialdir"] == str(base)
    assert events[-2]["title"] == "选择附件文件夹"
