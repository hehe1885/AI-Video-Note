"""Conservative Markdown fixes shared by note generation and export."""
from __future__ import annotations
import re
from html import unescape
from pathlib import Path
from unicodedata import normalize
from urllib.parse import quote, unquote
from markdown_it import MarkdownIt
from markdown_it.common.utils import normalizeReference

_BOLD = re.compile(r'(?<![\\*])\*\*(?![\s*])((?:(?!\*\*)[^\n])+?)(?<![\s*])\*\*(?!\*)')
_INLINE_CODE = re.compile(r'(`+)([\s\S]*?)(?<!`)\1(?!`)')
_MATH = re.compile(r'(?<!\\)\$\$[\s\S]*?\$\$|(?<![\\$])\$(?![\s$])(?:\\.|[^$\n\\])+?\$(?!\$)|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)')
_DESTINATION = re.compile(r'(?<=\]\()(?:\\.|[^()\n]|\([^()\n]*\))*?(?=\))')


def transform_prose(content, transform, protect_destinations=False, preserve_image_markup=False):
    """Preserve code, HTML blocks, YAML properties and math byte for byte."""
    offsets = [0]
    for line in content.splitlines(keepends=True): offsets.append(offsets[-1] + len(line))
    spans = []
    for token in MarkdownIt('commonmark').parse(content):
        if token.type in {'fence', 'code_block', 'html_block'} and token.map:
            spans.append((offsets[token.map[0]], offsets[token.map[1]]))
    frontmatter = re.match(r'\A---[ \t]*\r?\n.*?^---[ \t]*(?:\r?\n|$)', content, re.M | re.S)
    if frontmatter: spans.append(frontmatter.span())
    destinations = [match.span() for match in _DESTINATION.finditer(content)]
    if preserve_image_markup:
        destinations.extend(match.span() for pattern in (_IMAGE_LINK, _IMAGE_REFERENCE)
                            for match in pattern.finditer(content))
    for pattern in (_INLINE_CODE, _MATH):
        spans.extend(match.span() for match in pattern.finditer(content)
                     if not any(left <= match.start() and match.end() <= right
                                for left, right in destinations))
    if protect_destinations: spans.extend(destinations)
    merged = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]: merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else: merged.append((start, end))
    result, cursor = [], 0
    for start, end in merged:
        result.extend((transform(content[cursor:start]), content[start:end]))
        cursor = end
    result.append(transform(content[cursor:]))
    return ''.join(result)


def normalize_bold_spacing(content):
    def fix(prose):
        return _BOLD.sub(lambda match: match.group() + (
            ' ' if match.end() < len(prose) and prose[match.end()].isalnum() else ''), prose)
    return transform_prose(content, fix, protect_destinations=True, preserve_image_markup=True)


_ALT = r'(?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\])*'
_LINK_SPACE = r'[ \t]*(?:\r?\n[ \t]*)?'
_TITLE = r'''(?:(?:[ \t]+|[ \t]*\r?\n[ \t]*)(?:"(?:\\.|[^"\n])*"|'(?:\\.|[^'\n])*'|\([^()\n]*\)))?'''
_IMAGE_LINK = re.compile(
    rf'(?<!\\)!\[\[(?P<wiki>[^\]\n|]+)(?:\|(?P<alias>[^\]\n]*))?\]\]'
    rf'|(?<!\\)!\[(?P<alt>{_ALT})\]\({_LINK_SPACE}(?:<(?P<angled>[^>\n]+)>|'
    rf'(?P<bare>(?:\\.|[^\\()\n]|\([^()\n]*\))+?))(?P<title>{_TITLE}){_LINK_SPACE}\)'
)
_REFERENCE_DEFINITION = re.compile(
    rf'^(?:[ \t]{{0,3}}>[ \t]?)*[ \t]{{0,3}}\[(?P<label>[^\]\n]+)\]:{_LINK_SPACE}'
    rf'(?:<(?P<angled>[^>\n]+)>|(?P<bare>[^\n]+?))(?P<title>{_TITLE})[ \t]*(?=\r?$)', re.M
)
_IMAGE_REFERENCE = re.compile(rf'(?<!\\)!\[(?!\[)(?P<alt>{_ALT})\](?:\[(?P<label>[^\]\n]*)\])?(?!\()')
_FRAME_SOURCE = re.compile(r'^(?:\./)?(?:frames|images)/(?:[^/]+/)*([^/]+)$', re.I)


def _frame_names(source):
    original = unescape(source.strip())
    for value in (original, unquote(original)):
        value = re.sub(r'\\([()[\] ])', r'\1', value).replace('\\', '/')
        frame = _FRAME_SOURCE.fullmatch(value)
        if frame:
            yield frame[1]


def frame_name_key(name):
    return normalize('NFC', name).casefold()


def referenced_frame_names(content):
    """Find task screenshot names even when the model changes case or URL encoding."""
    names = set()

    def collect(prose):
        for pattern in (_IMAGE_LINK, _REFERENCE_DEFINITION):
            for match in pattern.finditer(prose):
                source = match.groupdict().get('wiki') or match['angled'] or match['bare']
                names.update(frame_name_key(name) for name in _frame_names(source))
        return prose

    transform_prose(content, collect, preserve_image_markup=True)
    return names


def rewrite_frame_links(content, destinations, *, use_markdown_links=True, warnings=None):
    """Rewrite local screenshot references using their exported paths."""
    by_casefolded_name = {}
    for name in destinations:
        key = frame_name_key(name)
        by_casefolded_name[key] = name if key not in by_casefolded_name else None
    unmatched = set()

    def resolve(source):
        frame_name = None
        for frame_name in _frame_names(source):
            name = (frame_name if frame_name in destinations
                    else by_casefolded_name.get(frame_name_key(frame_name)))
            if name is not None:
                return destinations[name]
        if frame_name is not None:
            unmatched.add(source)
        return None

    def render(path, alt, title=''):
        if not use_markdown_links:
            return f'![[{path}]]'
        url = quote(path, safe='/')
        return f'![{alt}]({url}{title})'

    # CommonMark resolves reference definitions document-wide, including forward references.
    references = {}
    if not use_markdown_links:
        environment = {}
        MarkdownIt('commonmark').parse(content, environment)
        references.update(environment.get('references', {}))

    def rewrite_prose(prose):
        def reference(match):
            definition = references.get(normalizeReference(match['label'] or match['alt']))
            if definition:
                path = resolve(definition['href'])
                if path is not None:
                    return render(path, match['alt'])
            return match[0]

        def definition(match):
            group = 'angled' if match['angled'] is not None else 'bare'
            path = resolve(match[group])
            if path is None:
                return match[0]
            start, end = match.span(group)
            return match[0][:start - match.start()] + quote(path, safe='/') + match[0][end - match.start():]

        def inline(match):
            source = match['wiki'] or match['angled'] or match['bare']
            path = resolve(source)
            if path is None:
                return match[0]
            alt = match['alt']
            if alt is None:
                alt = match['alias'] or Path(source).stem
                alt = alt.replace('[', r'\[').replace(']', r'\]')
            return render(path, alt, match['title'] or '')

        prose = _IMAGE_LINK.sub(inline, prose)
        if references:
            prose = _IMAGE_REFERENCE.sub(reference, prose)
        return _REFERENCE_DEFINITION.sub(definition, prose)

    rewritten = transform_prose(content, rewrite_prose, preserve_image_markup=True)
    if warnings is not None and unmatched:
        warnings.append('Obsidian 图片引用未找到对应截图：' + '、'.join(sorted(unmatched)))
    return rewritten
