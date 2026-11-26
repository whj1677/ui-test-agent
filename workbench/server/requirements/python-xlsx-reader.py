"""Bounded XLSX reader: consumes a byte snapshot and never opens Office."""
import datetime
import hashlib
import io
import json
import math
import posixpath
import re
import stat
import sys
import warnings
import zipfile
from pathlib import Path

MAX_INPUT = 10 * 1024 * 1024
MAX_ENTRY = 24 * 1024 * 1024
MAX_EXPANDED = 64 * 1024 * 1024
MAX_ENTRIES = 1024
MAX_SHEETS = 100
MAX_ROWS = 20000
MAX_COLUMNS = 1024
MAX_CELLS = 200000
MAX_ISSUES = 10000
MAX_XML_NODES = 2000000
MAX_OUTPUT = 32 * 1024 * 1024
CELL_REF = re.compile(r'^([A-Z]{1,3})([1-9][0-9]*)$')
SHEET_NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
WHEELS = {
    'openpyxl-3.1.5-py2.py3-none-any.whl': '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2',
    'et_xmlfile-2.0.0-py3-none-any.whl': '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa',
    'defusedxml-0.7.1-py2.py3-none-any.whl': 'a352e7e428770286cc899e2542b6cdaedb2b4953ff269a210103ec58f6198a61',
}


class XlsxFailure(ValueError):
    pass


def fail(code):
    raise XlsxFailure(code)


def load_dependencies():
    wheel_dir = Path(__file__).resolve().parents[3] / 'runtime' / 'python' / 'wheels'
    for name, expected in WHEELS.items():
        file = wheel_dir / name
        try:
            if file.is_symlink() or not file.is_file() or file.stat().st_size > 16 * 1024 * 1024 or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
                fail('XLSX_WHEELS_INVALID')
        except OSError:
            fail('XLSX_WHEELS_INVALID')
        sys.path.insert(0, str(file))
    try:
        import openpyxl
        import openpyxl.xml
        from defusedxml import ElementTree as safe_xml
        if openpyxl.__version__ != '3.1.5' or not openpyxl.xml.DEFUSEDXML:
            fail('XLSX_WHEELS_INVALID')
        return openpyxl, safe_xml
    except ImportError:
        fail('XLSX_WHEELS_INVALID')


def coordinate(value):
    match = CELL_REF.fullmatch(value or '')
    if not match:
        fail('XLSX_XML_INVALID')
    column = 0
    for char in match.group(1):
        column = column * 26 + ord(char) - 64
    row = int(match.group(2))
    if row > MAX_ROWS or column > MAX_COLUMNS:
        fail('XLSX_LIMIT_EXCEEDED')
    return row, column


def merge_area(value):
    parts = (value or '').split(':')
    if len(parts) == 1:
        parts.append(parts[0])
    if len(parts) != 2:
        fail('XLSX_XML_INVALID')
    row1, col1 = coordinate(parts[0])
    row2, col2 = coordinate(parts[1])
    if row1 > row2 or col1 > col2:
        fail('XLSX_XML_INVALID')
    area = (row2 - row1 + 1) * (col2 - col1 + 1)
    if area > MAX_CELLS:
        fail('XLSX_LIMIT_EXCEEDED')
    return area


def preflight(body, safe_xml):
    if not body or len(body) > MAX_INPUT:
        fail('XLSX_SOURCE_SIZE_INVALID')
    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except (zipfile.BadZipFile, OSError):
        fail('XLSX_INVALID_ZIP')
    flags = set()
    try:
        with archive:
            infos = archive.infolist()
            if not infos or len(infos) > MAX_ENTRIES:
                fail('XLSX_LIMIT_EXCEEDED')
            names = set()
            total = nodes = cells = merge_cells = 0
            sheets = 0
            for info in infos:
                name = info.filename
                if not name or '\\' in name or name.startswith('/') or re.match(r'^[a-z]:', name, re.I) or any(p in ('.', '..') for p in name.split('/')):
                    fail('XLSX_ZIP_UNSAFE')
                low = name.lower()
                if low in names or stat.S_IFMT(info.external_attr >> 16) == stat.S_IFLNK:
                    fail('XLSX_ZIP_UNSAFE')
                names.add(low)
                if info.flag_bits & 1:
                    fail('XLSX_ENCRYPTED_UNSUPPORTED')
                if info.compress_type not in (0, 8):
                    fail('XLSX_COMPRESSION_UNSUPPORTED')
                if info.file_size > MAX_ENTRY or (info.file_size and (not info.compress_size or info.file_size > info.compress_size * 200)):
                    fail('XLSX_LIMIT_EXCEEDED')
                total += info.file_size
                if total > MAX_EXPANDED:
                    fail('XLSX_LIMIT_EXCEEDED')
                if low.endswith('vbaproject.bin') or low.startswith('xl/macrosheets/'):
                    fail('XLSX_MACRO_UNSUPPORTED')
                if low.startswith('xl/externallinks/'):
                    flags.add('XLSX_EXTERNAL_LINKS_UNREAD')
                if low.startswith('xl/media/'):
                    flags.add('XLSX_IMAGES_UNREAD')
                if low.startswith('xl/charts/'):
                    flags.add('XLSX_CHARTS_UNREAD')
                if low.startswith('xl/drawings/') and low.endswith('.xml'):
                    flags.add('XLSX_DRAWINGS_UNREAD')
                if low.startswith('xl/embeddings/'):
                    flags.add('XLSX_EMBEDDED_OBJECTS_UNREAD')
                if not (low.endswith('.xml') or low.endswith('.rels')):
                    continue
                worksheet = low.startswith('xl/worksheets/') and '/' not in low[len('xl/worksheets/'):] and low.endswith('.xml')
                if worksheet:
                    sheets += 1
                    if sheets > MAX_SHEETS:
                        fail('XLSX_LIMIT_EXCEEDED')
                current_row = current_col = last_row = 0
                seen = set()
                try:
                    with archive.open(info) as stream:
                        for event, elem in safe_xml.iterparse(stream, events=('start', 'end'), forbid_dtd=True, forbid_entities=True, forbid_external=True):
                            if event == 'start':
                                nodes += 1
                                if nodes > MAX_XML_NODES:
                                    fail('XLSX_LIMIT_EXCEEDED')
                                local = elem.tag.rsplit('}', 1)[-1] if isinstance(elem.tag, str) else ''
                                if local == 'Relationship' and str(elem.get('TargetMode', '')).lower() == 'external':
                                    flags.add('XLSX_EXTERNAL_LINKS_UNREAD')
                                if worksheet and elem.tag == SHEET_NS + 'row':
                                    raw = elem.get('r')
                                    try:
                                        current_row = int(raw) if raw is not None else current_row + 1
                                    except ValueError:
                                        fail('XLSX_XML_INVALID')
                                    if not 1 <= current_row <= MAX_ROWS:
                                        fail('XLSX_LIMIT_EXCEEDED')
                                    if current_row <= last_row:
                                        fail('XLSX_XML_INVALID')
                                    last_row = current_row
                                    current_col = 0
                                elif worksheet and elem.tag == SHEET_NS + 'c':
                                    ref = elem.get('r')
                                    if ref:
                                        row, column = coordinate(ref)
                                        if row != current_row:
                                            fail('XLSX_XML_INVALID')
                                        current_col = column
                                    else:
                                        current_col += 1
                                        row, column = current_row, current_col
                                    if not 1 <= row <= MAX_ROWS or not 1 <= column <= MAX_COLUMNS:
                                        fail('XLSX_LIMIT_EXCEEDED')
                                    if (row, column) in seen:
                                        fail('XLSX_XML_INVALID')
                                    seen.add((row, column))
                                    cells += 1
                                    if cells > MAX_CELLS:
                                        fail('XLSX_LIMIT_EXCEEDED')
                                elif worksheet and elem.tag == SHEET_NS + 'mergeCell':
                                    merge_cells += merge_area(elem.get('ref'))
                                    if merge_cells > MAX_CELLS:
                                        fail('XLSX_LIMIT_EXCEEDED')
                            else:
                                elem.clear()
                except XlsxFailure:
                    raise
                except Exception:
                    fail('XLSX_XML_UNSAFE_OR_INVALID')
            if '[content_types].xml' not in names or 'xl/workbook.xml' not in names or not sheets:
                fail('XLSX_INVALID_WORKBOOK')
    except XlsxFailure:
        raise
    except (zipfile.BadZipFile, OSError, RuntimeError, EOFError):
        fail('XLSX_INTEGRITY_FAILED')
    return flags


def original_rich_text_cells(body, safe_xml):
    """Retain rich-run identity that openpyxl can collapse to plain text."""
    rel_ns = '{http://schemas.openxmlformats.org/package/2006/relationships}'
    office_rel = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
    try:
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            workbook = safe_xml.fromstring(archive.read('xl/workbook.xml'), forbid_dtd=True, forbid_entities=True, forbid_external=True)
            relations = safe_xml.fromstring(archive.read('xl/_rels/workbook.xml.rels'), forbid_dtd=True, forbid_entities=True, forbid_external=True)
            # openpyxl silently renames duplicate worksheet titles.  Validate
            # the names in the source XML before loading so source locations
            # can never refer to a title invented by the parser.
            seen_sheet_names = set()
            for sheet in workbook.findall('.//' + SHEET_NS + 'sheet'):
                title = sheet.get('name')
                if (not title or not title.strip() or len(title.encode('utf-16-le')) // 2 > 31 or
                    re.search(r"[\\*?:/\[\]\x00-\x1f]", title) or title.startswith("'") or title.endswith("'")):
                    fail('XLSX_SHEET_NAME_INVALID')
                folded = title.casefold()
                if folded in seen_sheet_names:
                    fail('XLSX_SHEET_NAME_DUPLICATE')
                seen_sheet_names.add(folded)
            targets = {}
            shared_path = None
            for rel in relations.findall(rel_ns + 'Relationship'):
                if str(rel.get('TargetMode', '')).lower() == 'external':
                    continue
                target = rel.get('Target') or ''
                if '\\' in target or ':' in target:
                    fail('XLSX_ZIP_UNSAFE')
                target = target.lstrip('/')
                if not target.startswith('xl/'):
                    target = posixpath.join('xl', target)
                target = posixpath.normpath(target)
                if not target.startswith('xl/'):
                    fail('XLSX_ZIP_UNSAFE')
                kind = (rel.get('Type') or '').rsplit('/', 1)[-1]
                if kind == 'worksheet':
                    targets[rel.get('Id')] = target
                elif kind == 'sharedStrings':
                    shared_path = target
            rich_shared = set()
            if shared_path:
                index = -1
                within = rich = False
                with archive.open(shared_path) as stream:
                    for event, elem in safe_xml.iterparse(stream, events=('start', 'end'), forbid_dtd=True, forbid_entities=True, forbid_external=True):
                        if event == 'start' and elem.tag == SHEET_NS + 'si':
                            index += 1
                            within, rich = True, False
                        elif event == 'start' and within and elem.tag == SHEET_NS + 'r':
                            rich = True
                        elif event == 'end':
                            if elem.tag == SHEET_NS + 'si':
                                if rich:
                                    rich_shared.add(index)
                                within = False
                            elem.clear()
            result = {}
            for sheet in workbook.findall('.//' + SHEET_NS + 'sheet'):
                name, relation = sheet.get('name'), sheet.get(office_rel + 'id')
                target = targets.get(relation)
                if not target:
                    continue  # Non-worksheet sheets are not treated as cell facts.
                found = set()
                row = column = 0
                cell = None
                with archive.open(target) as stream:
                    for event, elem in safe_xml.iterparse(stream, events=('start', 'end'), forbid_dtd=True, forbid_entities=True, forbid_external=True):
                        if event == 'start' and elem.tag == SHEET_NS + 'row':
                            row = int(elem.get('r')) if elem.get('r') is not None else row + 1
                            column = 0
                        elif event == 'start' and elem.tag == SHEET_NS + 'c':
                            ref = elem.get('r')
                            if ref:
                                _, column = coordinate(ref)
                            else:
                                column += 1
                            cell = {'row': row, 'column': column, 'type': elem.get('t'), 'rich': False, 'value': None}
                        elif event == 'start' and cell and elem.tag == SHEET_NS + 'r' and cell['type'] == 'inlineStr':
                            cell['rich'] = True
                        elif event == 'end':
                            if cell and elem.tag == SHEET_NS + 'v':
                                cell['value'] = elem.text
                            elif cell and elem.tag == SHEET_NS + 'c':
                                value = cell['value']
                                if cell['type'] == 's' and not shared_path:
                                    fail('XLSX_XML_UNSAFE_OR_INVALID')
                                if cell['rich'] or (cell['type'] == 's' and value and value.isdecimal() and int(value) in rich_shared):
                                    found.add((cell['row'], cell['column']))
                                cell = None
                            elem.clear()
                result[name] = found
            return result
    except XlsxFailure:
        raise
    except Exception:
        fail('XLSX_XML_UNSAFE_OR_INVALID')


def cell_value(cell, openpyxl):
    from openpyxl.cell.rich_text import CellRichText
    value = cell.value
    if cell.data_type == 'f':
        text = value if isinstance(value, str) else getattr(value, 'text', '')
        return 'formula', text if isinstance(text, str) else ''
    if cell.data_type == 'e':
        return 'error', str(value or '')
    if value is None:
        return ('string', '') if cell.data_type in ('s', 'inlineStr', 'str') else None
    if isinstance(value, bool):
        return 'boolean', value
    if isinstance(value, datetime.datetime):
        return 'date', value.isoformat(timespec='milliseconds')
    if isinstance(value, datetime.date):
        return 'date', value.isoformat()
    if isinstance(value, (datetime.time, datetime.timedelta)):
        return 'unsupported', ''
    if isinstance(value, (int, float)):
        if not math.isfinite(value):
            return 'unsupported', ''
        if isinstance(value, int) and abs(value) > 9007199254740991:
            return 'unsupported', ''
        return 'number', value
    if isinstance(value, CellRichText):
        return 'rich_text', str(value)
    if isinstance(value, str):
        return ('hyperlink' if cell.hyperlink else 'string'), value
    return 'unsupported', ''


def read_workbook(body, openpyxl, safe_xml):
    flags = preflight(body, safe_xml)
    rich_cells = original_rich_text_cells(body, safe_xml)
    # Drawings are explicitly marked unread; avoid image rendering/Pillow and
    # never rewrite the original workbook or fetch an external target.
    import openpyxl.reader.excel as excel_reader
    excel_reader.find_images = lambda _archive, _path: ([], [])
    issues = []
    truncated = False
    def issue(code, **context):
        nonlocal truncated
        if len(issues) < MAX_ISSUES:
            issues.append({'code': code, **context})
        elif not truncated:
            issues.append({'code': 'XLSX_ISSUES_TRUNCATED'})
            truncated = True
    for flag in sorted(flags):
        issue(flag)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            book = openpyxl.load_workbook(io.BytesIO(body), data_only=False, keep_links=False, read_only=False, rich_text=True)
    except Exception:
        fail('XLSX_READ_FAILED')
    if not book.worksheets or len(book.worksheets) > MAX_SHEETS:
        fail('XLSX_LIMIT_EXCEEDED')
    sheets = []
    for sheet in book.worksheets:
        name = sheet.title
        if sheet.sheet_state not in ('visible', 'hidden', 'veryHidden'):
            fail('XLSX_READ_FAILED')
        if sheet.sheet_state != 'visible':
            issue('XLSX_HIDDEN_SHEET', sheet=name)
        hidden_columns = set()
        for dim in sheet.column_dimensions.values():
            if dim.hidden:
                low = dim.min or openpyxl.utils.column_index_from_string(dim.index)
                high = dim.max or low
                if low < 1 or high > MAX_COLUMNS:
                    fail('XLSX_LIMIT_EXCEEDED')
                hidden_columns.update(range(low, high + 1))
        if hidden_columns:
            issue('XLSX_HIDDEN_COLUMNS_PRESENT', sheet=name)
        if len(sheet.conditional_formatting):
            issue('XLSX_CONDITIONAL_FORMATTING_UNREAD', sheet=name)
        if sheet.data_validations and sheet.data_validations.dataValidation:
            issue('XLSX_DATA_VALIDATION_UNREAD', sheet=name)
        if sheet.print_area or sheet.print_title_rows or sheet.print_title_cols or sheet.print_options or sheet.page_setup:
            # openpyxl creates default objects; print configuration with no
            # explicit attributes should not create a false coverage gap.
            defaults={'orientation':'portrait','scale':100,'fitToHeight':1,'fitToWidth':1,'horizontalDpi':4294967295,'verticalDpi':4294967295}
            if sheet.print_area or sheet.print_title_rows or sheet.print_title_cols or any(v is not None for v in vars(sheet.print_options).values()) or any(v is not None and v!=defaults.get(k) for k, v in vars(sheet.page_setup).items() if not k.startswith('_')):
                issue('XLSX_PRINT_LAYOUT_UNREAD', sheet=name)
        merges = sorted(str(value) for value in sheet.merged_cells.ranges)
        if merges:
            issue('XLSX_MERGED_CELLS', sheet=name)
        grouped = {}
        for (row, column), cell in sorted(sheet._cells.items()):
            if not 1 <= row <= MAX_ROWS or not 1 <= column <= MAX_COLUMNS:
                fail('XLSX_LIMIT_EXCEEDED')
            entry = grouped.setdefault(row, {'number': row, 'hidden': bool(sheet.row_dimensions[row].hidden), 'column_count': 0, 'cells': []})
            entry['column_count'] = max(entry['column_count'], column)
            if cell.__class__.__name__ == 'MergedCell':
                continue
            context = {'sheet': name, 'row': row, 'column': column}
            if cell.hyperlink:
                issue('XLSX_HYPERLINK_TARGET_UNREAD', **context)
            if cell.comment:
                issue('XLSX_COMMENTS_UNREAD', **context)
            value = cell_value(cell, openpyxl)
            if value is None:
                continue
            kind, text = value
            if (row, column) in rich_cells.get(name, set()) and kind == 'string':
                kind = 'rich_text'
            if kind == 'formula':
                issue('XLSX_FORMULA_UNEVALUATED', **context)
            elif kind == 'error':
                issue('XLSX_CELL_ERROR', **context)
            elif kind == 'unsupported':
                issue('XLSX_CELL_UNSUPPORTED', **context)
                if isinstance(cell.value, int) and not isinstance(cell.value, bool) and abs(cell.value) > 9007199254740991:
                    issue('XLSX_NUMBER_PRECISION_UNSAFE', **context)
            if kind == 'date' and isinstance(cell.value, datetime.datetime) and cell.value.tzinfo is None:
                issue('XLSX_DATE_TIMEZONE_UNSPECIFIED', **context)
            if kind == 'number' and cell.number_format not in ('General', 'general'):
                issue('XLSX_NUMBER_DISPLAY_FORMAT_UNREAD', **context)
            entry['cells'].append({'column': column, 'kind': kind, 'value': text, 'hidden': column in hidden_columns})
        rows = [grouped[number] for number in sorted(grouped)]
        if any(row['hidden'] for row in rows):
            issue('XLSX_HIDDEN_ROWS_PRESENT', sheet=name)
        column_count = max((row['column_count'] for row in rows if row['cells']), default=0)
        sheets.append({'name': name, 'state': sheet.sheet_state, 'column_count': column_count, 'rows': rows, 'merges': merges})
    book.close()
    return {'sheets': sheets, 'issues': issues}


def main():
    try:
        openpyxl, safe_xml = load_dependencies()
        result = {'status': 'OK', **read_workbook(sys.stdin.buffer.read(MAX_INPUT + 1), openpyxl, safe_xml)}
        encoded = json.dumps(result, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
        if len(encoded) > MAX_OUTPUT:
            fail('XLSX_OUTPUT_LIMIT')
    except XlsxFailure as error:
        code = str(error)
        if not re.fullmatch(r'XLSX_[A-Z0-9_]+', code):
            code = 'XLSX_READ_FAILED'
        encoded = json.dumps({'status': 'ERROR', 'code': code}).encode('utf-8')
    except Exception:
        encoded = b'{"status":"ERROR","code":"XLSX_READ_FAILED"}'
    sys.stdout.buffer.write(encoded)


if __name__ == '__main__':
    main()
