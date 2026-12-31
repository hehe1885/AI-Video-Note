from io import BytesIO
from zipfile import ZipFile
import pytest
from fastapi.testclient import TestClient

from backend import main
from backend.docx_export import markdown_to_docx
from backend.note_export import save_note_export
from backend.word_export import build_word_document


def test_official_word_export_has_editable_formula_and_saved_docx(tmp_path):
    source = "# 标题\n\n公式 $x^2$。"
    content = markdown_to_docx(source, tmp_path, style="gongwen")
    with ZipFile(BytesIO(content)) as document:
        xml = document.read("word/document.xml").decode("utf-8")
        assert "<m:oMath" in xml
        assert "标题" in xml
    output = save_note_export("示例", source, tmp_path, tmp_path / "out", "docx-gongwen")
    assert output.suffix == ".docx"
    with ZipFile(output) as document:
        assert b"<m:oMath" in document.read("word/document.xml")


def test_normal_word_has_inline_and_block_native_equations(tmp_path):
    source = r"Inline $x^2$ and `$code$`." + "\n\n" + r"$$\frac{1}{2}$$"
    with ZipFile(BytesIO(build_word_document(source, tmp_path))) as document:
        xml = document.read("word/document.xml")
        assert xml.count(b"<m:oMath>") == 2
        assert b"$code$" in xml


@pytest.mark.parametrize("format", ["docx", "docx-gongwen"])
def test_word_download_contains_editable_equations(format, tmp_path, monkeypatch):
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {"example": {"status": "completed", "result": {"title": "Example"}}})
    task = main.task_directory("example")
    task.mkdir(parents=True)
    (task / "notes.md").write_text("# Example\n\nEquation $x^2$.", encoding="utf-8")
    result = TestClient(main.app).get(f"/api/download/example?format={format}")
    assert result.status_code == 200
    assert result.headers["content-disposition"].endswith(".docx")
    with ZipFile(BytesIO(result.content)) as document:
        assert b"<m:oMath" in document.read("word/document.xml")
