"""Save independent notes and attachments using the vault's link settings."""
from __future__ import annotations

import json
import os
import shutil
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from .note_markdown import normalize_bold_spacing, rewrite_frame_links

AttachmentMode = Literal["vault_root", "note_folder", "note_subfolder", "specified_folder"]
LinkFormat = Literal["shortest", "absolute", "relative"]


@dataclass(frozen=True)
class VaultConfig:
    attachment_mode: AttachmentMode = "vault_root"
    attachment_folder: str = ""
    link_format: LinkFormat = "shortest"
    use_markdown_links: bool = False
    config_loaded: bool = False


def _inside(root: Path, path: Path) -> Path:
    resolved = path.resolve()
    if not resolved.is_relative_to(root):
        raise ValueError("笔记和附件必须位于 Obsidian 仓库内")
    return resolved


def _relative_folder(value: str) -> Path:
    # Accept both separators even when validating on another platform.
    value = value.strip().replace("\\", "/")
    path = Path(value)
    if value.startswith("/") or path.is_absolute() or ":" in value or ".." in path.parts or "\x00" in value:
        raise ValueError("仓库内文件夹请填写相对路径，不能使用绝对路径或 ..")
    return path


def _vault_root(vault: str) -> Path:
    root = Path(vault.strip()).expanduser()
    if not vault.strip() or not root.is_absolute() or not root.is_dir():
        raise ValueError("请选择已存在的 Obsidian 仓库文件夹，填写完整绝对路径")
    return root.resolve()


def _read_vault_config(root: Path) -> VaultConfig:
    try:
        app_json = _inside(root, root / ".obsidian" / "app.json")
        data = json.loads(app_json.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError, RuntimeError):
        return VaultConfig()
    if not isinstance(data, dict):
        return VaultConfig()

    mode, folder = "vault_root", ""
    attachment = data.get("attachmentFolderPath")
    if isinstance(attachment, str):
        attachment = attachment.strip().replace("\\", "/")
        if attachment == "./":
            mode = "note_folder"
        elif attachment not in ("", "/"):
            note_relative = attachment.startswith("./")
            candidate = attachment[2:] if note_relative else attachment
            try:
                _relative_folder(candidate)
            except ValueError:
                pass
            else:
                mode = "note_subfolder" if note_relative else "specified_folder"
                folder = candidate
    link_format = data.get("newLinkFormat")
    if link_format not in ("shortest", "absolute", "relative"):
        link_format = "shortest"
    return VaultConfig(mode, folder, link_format, data.get("useMarkdownLinks") is True, True)


def _resolve_folders(root: Path, note_folder: str, attachment_mode: AttachmentMode,
                     attachment_folder: str) -> tuple[Path, Path, Path]:
    notes = _inside(root, root / _relative_folder(note_folder))
    if attachment_mode == "vault_root":
        images = root
    elif attachment_mode == "note_folder":
        images = notes
    elif attachment_mode in {"note_subfolder", "specified_folder"}:
        if not attachment_folder.strip():
            raise ValueError("请填写附件子文件夹或指定文件夹")
        parent = notes if attachment_mode == "note_subfolder" else root
        images = _inside(root, parent / _relative_folder(attachment_folder))
    else:
        raise ValueError("不支持的附件保存方式")
    for folder in (notes, images):
        if folder.exists() and not folder.is_dir():
            raise ValueError(f"保存位置不是文件夹：{folder}")
    return root, notes, images


def resolve_folders(vault: str, note_folder: str, attachment_mode: AttachmentMode,
                    attachment_folder: str) -> tuple[Path, Path, Path]:
    return _resolve_folders(_vault_root(vault), note_folder, attachment_mode, attachment_folder)


def resolve_export(vault: str, note_folder: str = "", attachment_mode: AttachmentMode = "note_subfolder",
                   attachment_folder: str = "attachments", follow_obsidian_config: bool = False,
                   link_format: LinkFormat | None = None,
                   use_markdown_links: bool | None = None) -> tuple[tuple[Path, Path, Path], VaultConfig]:
    root = _vault_root(vault)
    config = (_read_vault_config(root) if follow_obsidian_config else
              VaultConfig(attachment_mode, attachment_folder, "relative", True))
    config = VaultConfig(
        config.attachment_mode, config.attachment_folder, link_format or config.link_format,
        config.use_markdown_links if use_markdown_links is None else use_markdown_links,
        config.config_loaded,
    )
    return _resolve_folders(root, note_folder, config.attachment_mode, config.attachment_folder), config


def _link_paths(root: Path, notes: Path, images: dict[str, Path], link_format: LinkFormat) -> dict[str, str]:
    if link_format == "relative":
        return {name: Path(os.path.relpath(target, notes)).as_posix() for name, target in images.items()}
    if link_format == "absolute":
        return {name: target.relative_to(root).as_posix() for name, target in images.items()}
    targets = {target.name.casefold(): target for target in images.values()}
    duplicates = set()
    if targets:
        for folder, _, files in os.walk(root):
            for filename in files:
                key = filename.casefold()
                if key in targets and Path(folder) / filename != targets[key]:
                    duplicates.add(key)
    return {name: target.relative_to(root).as_posix() if target.name.casefold() in duplicates else target.name
            for name, target in images.items()}


def _write_note(notes: Path, stem: str, token: str, content: str, overwrite: bool,
                created: list[Path]) -> tuple[Path, int]:
    preferred = notes / f"{stem}.md"
    if not overwrite:
        for path in (preferred, notes / f"{stem}-{token}.md"):
            try:
                output = path.open("x", encoding="utf-8")
            except FileExistsError:
                continue
            created.append(path)
            with output:
                output.write(content)
                inode = os.fstat(output.fileno()).st_ino
            return path, inode
        raise FileExistsError("无法创建不重复的 Obsidian 笔记名称")

    # Publish an overwrite only after the entire replacement has been written.
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=notes, delete=False) as output:
        pending = Path(output.name)
        created.append(pending)
        output.write(content)
        inode = os.fstat(output.fileno()).st_ino
    os.replace(pending, preferred)
    created[-1] = preferred
    return preferred, inode


def export_note(content: str, stem: str, screenshots: list[Path], *, vault: str,
                note_folder: str = "", attachment_mode: AttachmentMode = "note_subfolder",
                attachment_folder: str = "attachments", follow_obsidian_config: bool = False,
                link_format: LinkFormat | None = None, use_markdown_links: bool | None = None,
                overwrite: bool = False, created_files: list[Path] | None = None,
                warnings: list[str] | None = None, note_metadata: dict | None = None) -> Path:
    (root, notes, images), config = resolve_export(
        vault, note_folder, attachment_mode, attachment_folder, follow_obsidian_config,
        link_format, use_markdown_links,
    )
    notes.mkdir(parents=True, exist_ok=True)
    if screenshots:
        images.mkdir(parents=True, exist_ok=True)
    _inside(root, notes)
    _inside(root, images)
    token = uuid.uuid4().hex
    # The caller sanitizes the video title; enforce a basename here as well.
    if not stem or Path(stem).name != stem or "/" in stem or "\\" in stem:
        raise ValueError("无效的笔记文件名")
    created: list[Path] = []
    destinations = {}
    try:
        for index, source in enumerate(dict.fromkeys(screenshots), start=1):
            target = _inside(root, images / f"video-{token}-{index}{source.suffix}")
            with target.open("xb") as destination:
                created.append(target)
                with source.open("rb") as image:
                    shutil.copyfileobj(image, destination)
            destinations[source.name] = target
        paths = _link_paths(root, notes, destinations, config.link_format)
        content = rewrite_frame_links(normalize_bold_spacing(content), paths,
                                      use_markdown_links=config.use_markdown_links, warnings=warnings)
        note_path, inode = _write_note(notes, stem, token, content, overwrite, created)
    except Exception:
        for path in reversed(created):
            path.unlink(missing_ok=True)
        raise
    if created_files is not None:
        created_files.extend(created)
    if note_metadata is not None:
        note_metadata["obsidian_note_inode"] = inode
    return note_path
