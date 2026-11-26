"""Bounded DOCX body reader. Input is the uploaded byte snapshot, never a path."""
import io
import json
import re
import stat
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_FILE = 10 * 1024 * 1024
MAX_ENTRY = 12 * 1024 * 1024
MAX_TOTAL = 24 * 1024 * 1024
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
TRIM = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def fail(code):
    raise ValueError(code)


def read_segments(body):
    if not body or len(body) > MAX_FILE:
        fail("REQUIREMENT_SOURCE_SIZE_INVALID")
    if not body.startswith(b"PK\x03\x04"):
        fail("REQUIREMENT_DOCX_INVALID_ZIP")
    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except (zipfile.BadZipFile, OSError):
        fail("REQUIREMENT_DOCX_INVALID_ZIP")
    with archive:
        entries = archive.infolist()
        if not entries or len(entries) > 256:
            fail("REQUIREMENT_DOCX_LIMIT_EXCEEDED")
        names = set()
        expanded = 0
        for entry in entries:
            name = entry.filename
            if not name or "\\" in name or name.startswith("/") or re.match(r"^[a-z]:", name, re.I) or any(part in (".", "..") for part in name.split("/")):
                fail("REQUIREMENT_DOCX_UNSAFE_ENTRY")
            low = name.lower()
            if low in names:
                fail("REQUIREMENT_DOCX_DUPLICATE_ENTRY")
            names.add(low)
            if stat.S_IFMT(entry.external_attr >> 16) == stat.S_IFLNK:
                fail("REQUIREMENT_DOCX_UNSAFE_ENTRY")
            if entry.flag_bits & 1 or entry.compress_type not in (0, 8):
                fail("REQUIREMENT_DOCX_UNSUPPORTED_COMPRESSION")
            if entry.file_size > MAX_ENTRY or (entry.compress_size and entry.file_size / entry.compress_size > 200):
                fail("REQUIREMENT_DOCX_LIMIT_EXCEEDED")
            expanded += entry.file_size
            if expanded > MAX_TOTAL:
                fail("REQUIREMENT_DOCX_LIMIT_EXCEEDED")
        if "word/vbaProject.bin" in archive.namelist():
            fail("REQUIREMENT_DOCX_MACRO_UNSUPPORTED")
        if "word/document.xml" not in archive.namelist() or "[Content_Types].xml" not in archive.namelist():
            fail("REQUIREMENT_DOCX_MAIN_MISSING")
        try:
            xml = archive.read("word/document.xml")
        except (zipfile.BadZipFile, RuntimeError, OSError, ValueError):
            fail("REQUIREMENT_DOCX_INTEGRITY_FAILED")
    try:
        xml_text = xml.decode("utf-8", "strict")
    except UnicodeDecodeError:
        fail("REQUIREMENT_DOCX_XML_INVALID")
    if re.search(r"<!DOCTYPE|<!ENTITY|<\?xml-stylesheet", xml_text, re.I):
        fail("REQUIREMENT_DOCX_XML_UNSAFE")
    segments = []
    in_body = False
    seen_body = False
    table_depth = paragraph = table = row = cell = 0
    current_paragraph = None
    current_cell = None
    try:
        for event, elem in ET.iterparse(io.BytesIO(xml), events=("start", "end")):
            if not elem.tag.startswith(WORD):
                continue
            name = elem.tag[len(WORD):]
            if event == "start":
                if name == "body":
                    in_body = seen_body = True
                    continue
                if not in_body:
                    continue
                if name == "tbl":
                    table_depth += 1
                    if table_depth == 1:
                        table += 1
                        row = 0
                elif name == "tr" and table_depth == 1:
                    row += 1
                    cell = 0
                elif name == "tc" and table_depth == 1:
                    cell += 1
                    current_cell = {"table": table, "row": row, "cell": cell, "paragraphs": []}
                elif name == "p" and table_depth <= 1:
                    current_paragraph = []
                elif name == "tab" and current_paragraph is not None:
                    current_paragraph.append("\t")
                elif name == "br" and current_paragraph is not None:
                    current_paragraph.append("\n")
            else:
                if not in_body:
                    continue
                if name == "t" and current_paragraph is not None:
                    current_paragraph.append("".join(elem.itertext()))
                elif name == "p" and current_paragraph is not None and table_depth <= 1:
                    value = "".join(current_paragraph).strip(TRIM)
                    if table_depth == 1 and current_cell is not None:
                        if value:
                            current_cell["paragraphs"].append(value)
                    else:
                        paragraph += 1
                        if value:
                            segments.append({"kind": "paragraph", "location": {"paragraph": paragraph}, "text": value})
                    current_paragraph = None
                elif name == "tc" and table_depth == 1 and current_cell is not None:
                    value = "\n".join(current_cell["paragraphs"])
                    if value:
                        segments.append({"kind": "table_cell", "location": {"table": table, "row": row, "cell": cell}, "text": value})
                    current_cell = None
                elif name == "tbl":
                    table_depth -= 1
                elif name == "body":
                    in_body = False
    except ET.ParseError:
        fail("REQUIREMENT_DOCX_XML_INVALID")
    if not seen_body:
        fail("REQUIREMENT_DOCX_BODY_MISSING")
    return segments


def main():
    try:
        body = sys.stdin.buffer.read(MAX_FILE + 1)
        result = {"status": "OK", "segments": read_segments(body)}
    except ValueError as error:
        code = str(error)
        if not re.fullmatch(r"REQUIREMENT_[A-Z0-9_]+", code):
            code = "REQUIREMENT_PYTHON_READ_FAILED"
        result = {"status": "ERROR", "code": code}
    except Exception:
        result = {"status": "ERROR", "code": "REQUIREMENT_PYTHON_READ_FAILED"}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


if __name__ == "__main__":
    main()
