"""Bounded, offline OOXML field edits. Only an in-memory ZIP is read/written."""
import base64, datetime, decimal, io, json, posixpath, re, sys, zipfile
import xml.etree.ElementTree as ET

MAX_ZIP = 10 * 1024 * 1024
MAX_XML = 8 * 1024 * 1024
MAX_TEXT = 512 * 1024
MAX_FORMULA = 4096
FORMULA_FUNCTIONS = {"SUM": (1, 255), "AVERAGE": (1, 255), "MIN": (1, 255), "MAX": (1, 255), "COUNT": (1, 255),
    "COUNTA": (1, 255), "IF": (2, 3), "IFERROR": (2, 2), "ROUND": (2, 2), "ROUNDUP": (2, 2), "ROUNDDOWN": (2, 2),
    "ABS": (1, 1), "AND": (1, 255), "OR": (1, 255), "NOT": (1, 1), "PRODUCT": (1, 255), "SUMPRODUCT": (1, 255)}
NS = {
    "docx": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "xlsx": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "pptx": "http://schemas.openxmlformats.org/drawingml/2006/main",
}

def fail(message):
    raise ValueError(message)

def text(value):
    if not isinstance(value, str) or len(value.encode("utf-8")) > MAX_TEXT or any(ord(c) < 32 and c not in "\n\t\r" for c in value):
        fail("Office文字无效或超出512 KiB限制")
    return value

def xml(part):
    if len(part) > MAX_XML:
        fail("Office XML部分超过8 MiB限制")
    try:
        source = part.decode("utf-8-sig")
    except UnicodeDecodeError:
        fail("此Office XML编码暂不支持编辑，原件保持")
    if re.search(r"<!DOCTYPE|<!ENTITY", source, re.I):
        fail("此Office文档包含不支持的XML声明，原件保持")
    if re.search(r"<\?xml[^>]*encoding\s*=\s*['\"](?!utf-8['\"])[^'\"]+", source, re.I):
        fail("此Office XML编码暂不支持编辑，原件保持")
    root = ET.fromstring(source)
    prefixes = {}
    for match in re.finditer(r"\bxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(['\"])(.*?)\2", source):
        key = match.group(1) or ""
        if key in prefixes and prefixes[key] != match.group(3):
            fail("Office XML命名空间重绑定暂不支持编辑")
        prefixes[key] = match.group(3)
    return source, root, prefixes

def local(prefixes, namespace, name):
    names = [(p + ":" if p else "") + name for p, uri in prefixes.items() if uri == namespace]
    if not names:
        fail("Office XML元素命名空间无法核对")
    return names

def escape(value):
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

def cell_coordinate(value):
    match = re.fullmatch(r"\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})", value)
    if not match: return None
    column = 0
    for char in match[1].upper(): column = column * 26 + ord(char) - 64
    row = int(match[2])
    return (row, column) if row <= 1048576 and column <= 16384 else None

def formula_supported(value, sheet_names):
    """Validate a finite local expression grammar; never evaluate a formula."""
    if not isinstance(value, str) or not value.startswith("=") or len(value) > MAX_FORMULA or not value[1:].strip(): return False
    source, at, tokens = value[1:], 0, []
    while at < len(source):
        if source[at].isspace(): at += 1; continue
        rest = source[at:]
        sheet_match = re.match(r"(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!", rest)
        sheet = None
        if sheet_match:
            sheet = sheet_match[1].replace("''", "'") if sheet_match[1] is not None else sheet_match[2]
            if sheet not in sheet_names: return False
            at += sheet_match.end(); rest = source[at:]
        ref = re.match(r"\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}(?![A-Za-z0-9_.])", rest)
        if ref and cell_coordinate(ref[0]):
            tokens.append(("ref", (sheet, ref[0]))); at += ref.end()
        elif sheet is not None: return False
        else:
            number = re.match(r"(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?", rest)
            literal = re.match(r'"(?:[^"\x00-\x1f]|"")*"', rest)
            name = re.match(r"[A-Za-z_][A-Za-z0-9_.]*", rest)
            operator = re.match(r"<=|>=|<>|[+*/^%(),:=<>-]", rest)
            if number:
                try:
                    if abs(decimal.Decimal(number[0])) > decimal.Decimal("1e308"): return False
                except decimal.InvalidOperation: return False
                tokens.append(("scalar", number[0])); at += number.end()
            elif literal: tokens.append(("scalar", literal[0])); at += literal.end()
            elif name: tokens.append(("name", name[0].upper())); at += name.end()
            elif operator: tokens.append((operator[0], operator[0])); at += operator.end()
            else: return False
        if len(tokens) > 1024: return False
    position = 0
    precedences = {"=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "+": 2, "-": 2, "*": 3, "/": 3, "^": 4}
    def take(kind):
        nonlocal position
        if position >= len(tokens) or tokens[position][0] != kind: raise ValueError("formula")
        result = tokens[position][1]; position += 1; return result
    def expression(minimum=0, depth=0):
        nonlocal position
        if depth > 32 or position >= len(tokens): raise ValueError("formula")
        kind, current = tokens[position]
        if kind in ["+", "-"]: position += 1; expression(5, depth + 1)
        elif kind == "(": position += 1; expression(0, depth + 1); take(")")
        elif kind == "ref":
            position += 1
            if position < len(tokens) and tokens[position][0] == ":":
                position += 1; end = take("ref")
                if end[0] is not None and end[0] != current[0]: raise ValueError("range")
        elif kind == "scalar": position += 1
        elif kind == "name":
            position += 1
            if current in ["TRUE", "FALSE"] and (position == len(tokens) or tokens[position][0] != "("): pass
            else:
                if current not in FORMULA_FUNCTIONS: raise ValueError("function")
                take("("); count = 0
                if position < len(tokens) and tokens[position][0] != ")":
                    while True:
                        expression(0, depth + 1); count += 1
                        if position >= len(tokens) or tokens[position][0] != ",": break
                        position += 1
                take(")"); lower, upper = FORMULA_FUNCTIONS[current]
                if count < lower or count > upper: raise ValueError("arguments")
        else: raise ValueError("formula")
        while position < len(tokens) and tokens[position][0] == "%": position += 1
        while position < len(tokens) and tokens[position][0] in precedences and precedences[tokens[position][0]] >= minimum:
            operator = tokens[position][0]; position += 1; expression(precedences[operator] + 1, depth + 1)
    try: expression(); return position == len(tokens)
    except (ValueError, RecursionError): return False

def ordinary_formula(node, sheet_names, parts):
    formula = node.find("{" + NS["xlsx"] + "}f")
    if formula is None: return False
    if any("vba" in name.lower() and name.lower().endswith(".bin") for name in parts): return False
    if list(formula) or set(formula.attrib) - {"t"} or formula.get("t", "normal") != "normal": return False
    if set(node.attrib) - {"r", "s", "t"} or node.get("t", "n") not in ["n", "b", "e", "str"]: return False
    if any(child.tag not in ["{" + NS["xlsx"] + "}f", "{" + NS["xlsx"] + "}v"] for child in node): return False
    return formula_supported("=" + (formula.text or ""), sheet_names)

def segments(source, names):
    expression = "|".join(re.escape(n) for n in names)
    return list(re.finditer(r"<(?P<tag>" + expression + r")(?P<attrs>\s[^<>]*?)?\s*(?:/\s*>|>(?P<body>[\s\S]*?)</(?P=tag)\s*>)", source))

def fields_for_text(part, data, kind, label):
    source, root, prefixes = xml(data)
    namespace = NS[kind]
    nodes = list(root.iter("{" + namespace + "}t"))
    spans = segments(source, local(prefixes, namespace, "t"))
    if len(spans) != len(nodes):
        fail("Office文字元素无法精确映射，原件保持")
    fields = []
    parents = {child: parent for parent in root.iter() for child in parent}
    for index, (node, span) in enumerate(zip(nodes, spans)):
        if list(node):
            fail("Office文字嵌套暂不支持编辑")
        value = node.text or ""
        parent, readonly = parents.get(node), False
        while parent is not None:
            readonly = readonly or parent.tag.split("}")[-1] in ["fld", "fldSimple", "ins", "del", "sdt", "moveFrom", "moveTo"]
            parent = parents.get(parent)
        fields.append({"id": part + ":text:" + str(index), "part": part, "label": label + " · 文字 " + str(index + 1), "value": value, "type": "text", "editable": not readonly,
            "note": "字段、内容控件或修订中的文字保持只读" if readonly else ""})
    return fields

def archive(data):
    if len(data) < 1 or len(data) > MAX_ZIP:
        fail("Office原件须在10 MiB以内")
    value = zipfile.ZipFile(io.BytesIO(data))
    infos = value.infolist()
    if len(infos) > 5000 or sum(i.file_size for i in infos) > 64 * 1024 * 1024:
        fail("Office归档超出可编辑大小范围")
    names = [i.filename for i in infos]
    if len(set(names)) != len(names):
        fail("Office归档包含重名部分，原件保持")
    for info in infos:
        if info.flag_bits & 1 or info.compress_type not in [zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED] or info.filename.startswith("/") or ".." in info.filename.split("/") or "\\" in info.filename:
            fail("此Office归档格式暂不支持编辑，原件保持")
        if info.filename.startswith("_xmlsignatures/"):
            fail("已签名Office文档保持只读")
    parts = {i.filename: value.read(i) for i in infos}
    return value, infos, parts

def workbook_sheets(parts):
    _, workbook, _ = xml(parts["xl/workbook.xml"])
    _, relations, _ = xml(parts["xl/_rels/workbook.xml.rels"])
    targets = {}
    for row in relations:
        if row.get("TargetMode") == "External":
            continue
        target = row.get("Target", "")
        target = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))
        if not target.startswith("xl/worksheets/") or ".." in target.split("/"):
            continue
        targets[row.get("Id")] = target
    rows = []
    for sheet in workbook.iter("{" + NS["xlsx"] + "}sheet"):
        key = sheet.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
        part = targets.get(key)
        if part and part in parts:
            rows.append((part, sheet.get("name", "工作表")))
    return rows

def workbook_fields(parts):
    shared = []
    if "xl/sharedStrings.xml" in parts:
        _, root, _ = xml(parts["xl/sharedStrings.xml"])
        for item in root:
            texts = list(item.iter("{" + NS["xlsx"] + "}t"))
            shared.append(("".join(t.text or "" for t in texts), len(texts) > 1 or any(n.tag == "{" + NS["xlsx"] + "}r" for n in item)))
    fields = []
    namespace = NS["xlsx"]
    sheets = workbook_sheets(parts)
    sheet_names = set(label for _, label in sheets)
    for part, label in sheets:
        source, root, prefixes = xml(parts[part])
        if any(row.tag == "{" + namespace + "}sheetProtection" for row in root):
            fail("受保护工作表保持只读")
        nodes = list(root.iter("{" + namespace + "}c"))
        spans = segments(source, local(prefixes, namespace, "c"))
        if len(nodes) != len(spans):
            fail("工作表单元格无法精确映射")
        special_ranges, unknown_range = [], False
        for node in nodes:
            formula = node.find("{" + namespace + "}f")
            if formula is None or formula.get("ref") is None: continue
            ends = formula.get("ref").split(":")
            bounds = [cell_coordinate(end) for end in ends]
            if len(bounds) not in [1, 2] or any(bound is None for bound in bounds): unknown_range = True
            else:
                start, end = bounds[0], bounds[-1]
                special_ranges.append((min(start[0], end[0]), min(start[1], end[1]), max(start[0], end[0]), max(start[1], end[1])))
        addresses = set()
        for index, node in enumerate(nodes):
            address = node.get("r", "")
            if not re.fullmatch(r"[A-Z]{1,3}[1-9]\d{0,6}", address) or address in addresses:
                fail("工作表单元格标识无法核对")
            addresses.add(address)
            formula = node.find("{" + namespace + "}f")
            raw = node.findtext("{" + namespace + "}v", "")
            kind = node.get("t", "n")
            readonly, note = formula is not None, "" if formula is None else "特殊或未支持的公式保持只读；缓存值不表示本机已经重算"
            value, field_type = raw, "number"
            if formula is not None:
                value, field_type = "=" + (formula.text or ""), "formula"
                readonly = not ordinary_formula(node, sheet_names, parts)
                if not readonly: note = "可编辑已有普通公式（以=开头）；保存后旧结果失效，需由支持的Office应用重算"
            elif kind == "s":
                try: value, rich = shared[int(raw)]
                except (ValueError, IndexError): fail("工作表共享文字索引无效")
                readonly = readonly or rich
                note = note or ("富文字单元格保持只读" if rich else "")
                field_type = "text"
            elif kind == "inlineStr":
                strings = list(node.iter("{" + namespace + "}t"))
                value, field_type = "".join(t.text or "" for t in strings), "text"
                rich = len(strings) > 1 or any(n.tag == "{" + namespace + "}r" for n in node.iter())
                readonly = readonly or rich
                note = note or ("富文字单元格保持只读" if rich else "")
            elif kind == "b": field_type = "boolean"
            elif kind == "d": field_type = "date"
            elif kind in ["e", "str"]:
                readonly, field_type, note = True, "text", note or "此单元格结果保持只读"
            elif kind != "n":
                readonly, field_type, note = True, "text", "此单元格类型保持只读"
            coordinate = cell_coordinate(address)
            in_special_range = coordinate is not None and any(r1 <= coordinate[0] <= r2 and c1 <= coordinate[1] <= c2 for r1, c1, r2, c2 in special_ranges)
            if unknown_range or coordinate is None or in_special_range:
                readonly, note = True, "数组、共享或特殊公式范围及未知单元格标识保持只读"
            field = {"id": part + ":cell:" + address, "part": part, "label": label + " · " + address,
                "value": value, "type": field_type, "editable": not readonly, "note": note}
            if formula is not None:
                field.update(formula=value, cachedValue=raw, calculationStatus="cached-from-file" if raw else "pending-recalculation")
            elif in_special_range:
                field.update(type="formula-result", cachedValue=value, calculationStatus="cached-from-file" if value else "pending-recalculation")
            fields.append(field)
    return fields

def workbook_calculation(parts, fields):
    _, root, _ = xml(parts["xl/workbook.xml"])
    settings = root.find("{" + NS["xlsx"] + "}calcPr")
    pending = settings is not None and (settings.get("calcCompleted") in ["0", "false"] or settings.get("forceFullCalc") in ["1", "true"] or settings.get("fullCalcOnLoad") in ["1", "true"])
    formulas = [field for field in fields if field.get("type") == "formula"]
    results = [field for field in fields if field.get("type") in ["formula", "formula-result"]]
    pending = bool(formulas) and (pending or any(not field.get("cachedValue") for field in results))
    for field in results:
        if pending: field["calculationStatus"] = "pending-recalculation"
    return {"version": 1, "status": "pending-recalculation" if pending else "cached-from-file" if formulas else "no-formulas",
        "formulaCount": len(formulas), "formulaResultCount": len(results) - len(formulas), "cachedResultCount": sum(bool(field.get("cachedValue")) for field in results),
        "editableFormulaCount": sum(field["editable"] for field in formulas), "recalculated": False, "engine": "not-run",
        "mode": settings.get("calcMode", "auto") if settings is not None else "auto",
        "note": "公式文本和原文件缓存分别保留；本机字段编辑器不运行公式计算，待重算结果不当作已计算值。"}

def presentation_slides(parts):
    _, root, _ = xml(parts["ppt/presentation.xml"])
    _, relations, _ = xml(parts["ppt/_rels/presentation.xml.rels"])
    targets = {}
    for row in relations:
        if row.get("TargetMode") == "External": continue
        target = row.get("Target", "")
        target = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("ppt", target))
        if re.fullmatch(r"ppt/slides/slide[1-9]\d*\.xml", target) and target in parts: targets[row.get("Id")] = target
    slides = []
    for node in root.iter("{http://schemas.openxmlformats.org/presentationml/2006/main}sldId"):
        key = node.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
        if key not in targets: fail("幻灯片顺序与原件关系无法核对")
        slides.append(targets[key])
    if len(set(slides)) != len(slides): fail("幻灯片关系存在重复，原件保持")
    return slides

def presentation_fields(parts):
    """Project actual slide order and text-run owners; never rewrite the tree."""
    drawing = "{" + NS["pptx"] + "}"
    presentation = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
    fields, slides = [], []
    for slide_index, part in enumerate(presentation_slides(parts)):
        _, root, _ = xml(parts[part])
        if root.tag != presentation + "sld": fail("幻灯片根类型与原件关系不一致")
        owned = fields_for_text(part, parts[part], "pptx", "幻灯片 " + str(slide_index + 1))
        parents = {child: parent for parent in root.iter() for child in parent}
        text_nodes = list(root.iter(drawing + "t"))
        hidden = root.get("show", "1") in ["0", "false", "off"]
        for text_index, (field, node) in enumerate(zip(owned, text_nodes)):
            shape, paragraph, run, cell = None, None, None, None
            cursor = parents.get(node)
            while cursor is not None:
                if paragraph is None and cursor.tag == drawing + "p": paragraph = cursor
                if run is None and cursor.tag in [drawing + "r", drawing + "fld"]: run = cursor
                if cell is None and cursor.tag == drawing + "tc": cell = cursor
                if cursor.tag in [presentation + "sp", presentation + "graphicFrame", presentation + "grpSp"]:
                    shape = cursor; break
                cursor = parents.get(cursor)
            owner = shape if shape is not None else root
            non_visual = owner.find(".//" + presentation + "cNvPr") if shape is not None else None
            shape_id = non_visual.get("id") if non_visual is not None else None
            shape_name = non_visual.get("name") if non_visual is not None else None
            if shape_name is not None: shape_name = shape_name[:180]
            paragraphs = list(owner.iter(drawing + "p"))
            paragraph_index = paragraphs.index(paragraph) if paragraph in paragraphs else None
            runs = [child for child in paragraph] if paragraph is not None else []
            runs = [child for child in runs if child.tag in [drawing + "r", drawing + "fld"]]
            run_index = runs.index(run) if run in runs else None
            table_cell = None
            if cell is not None:
                table_row = parents.get(cell)
                table = parents.get(table_row)
                if table_row is not None and table is not None and table_row.tag == drawing + "tr" and table.tag == drawing + "tbl":
                    rows = list(table.findall(drawing + "tr"))
                    cells = list(table_row.findall(drawing + "tc"))
                    table_cell = {"row": rows.index(table_row), "column": cells.index(cell)}
            shape_kind = "unknown" if shape is None else "shape" if shape.tag == presentation + "sp" else "table" if table_cell is not None else "graphic" if shape.tag == presentation + "graphicFrame" else "group"
            owner_label = shape_name or ("对象 " + shape_id if shape_id else "已有文字")
            location = " · 段落 " + str(paragraph_index + 1) if paragraph_index is not None else ""
            if table_cell is not None: location = " · 单元格 " + str(table_cell["row"] + 1) + "," + str(table_cell["column"] + 1) + location
            location += " · 片段 " + str(run_index + 1) if run_index is not None else " · 文字 " + str(text_index + 1)
            field.update({"slidePart": part, "slideIndex": slide_index, "shapeId": shape_id, "shapeName": shape_name,
                "shapeKind": shape_kind, "paragraphIndex": paragraph_index, "runIndex": run_index, "tableCell": table_cell,
                "label": "幻灯片 " + str(slide_index + 1) + " · " + owner_label + location})
        slide_label = "幻灯片 " + str(slide_index + 1) + (" · 隐藏" if hidden else "")
        slides.append({"id": part, "index": slide_index, "label": slide_label, "hidden": hidden,
            "fieldIds": [field["id"] for field in owned], "editableCount": sum(field["editable"] for field in owned)})
        fields.extend(owned)
    return fields, {"version": 1, "slideOrder": "original-presentation-relationships", "slides": slides,
        "structureEditing": False, "note": "按原页面顺序定位已有对象、段落及文字片段；隐藏页状态、字体样式、图形几何、表格、媒体与备注保持原结构。"}

def model(parts, kind):
    if "[Content_Types].xml" not in parts:
        fail("Office原件缺少格式目录")
    xml(parts["[Content_Types].xml"])
    if kind == "docx":
        if "word/document.xml" not in parts: fail("原件不是DOCX文档")
        if "word/settings.xml" in parts:
            _, settings, _ = xml(parts["word/settings.xml"])
            if any(n.tag.endswith("}documentProtection") and n.get("{" + NS[kind] + "}enforcement") in ["1", "true", "on"] for n in settings.iter()):
                fail("受保护Word文档保持只读")
        _, body, _ = xml(parts["word/document.xml"])
        if any(n.tag == "{" + NS[kind] + "}fldChar" for n in body.iter()):
            fail("正文包含复杂字段的Word文档暂保持只读")
        fields = fields_for_text("word/document.xml", parts["word/document.xml"], kind, "正文")
        scope = "编辑正文中已有文字片段；段落、文字样式、表格和媒体结构保留。页眉页脚、批注、修订及布局不在本次编辑范围。"
    elif kind == "pptx":
        if "ppt/presentation.xml" not in parts: fail("原件不是PPTX演示文稿")
        fields, presentation_model = presentation_fields(parts)
        scope = "按原页面顺序选择幻灯片，定位对象、段落与已有文字片段并编辑；文字样式、主题、版式、图形、表格、媒体及备注结构保留。新增页面、图表数据和云协作不在本次编辑范围。"
    elif kind == "xlsx":
        if "xl/workbook.xml" not in parts: fail("原件不是XLSX工作簿")
        fields = workbook_fields(parts)
        scope = "编辑已有普通单元格值及受支持的已有普通公式；可对有界已有数值范围设置数字显示格式，其它样式和工作表结构保持。数字格式不替换原值或公式；合并、保护、条件格式及特殊区域保持只读，含公式的工作簿保存后缓存失效，需在支持重算的Office应用中更新结果。"
    else: fail("此Office格式暂不支持编辑")
    if len(fields) > 3000 or sum(len(f["value"].encode("utf-8")) for f in fields) > MAX_TEXT:
        fail("Office文字编辑范围超过3000字段或512 KiB")
    if not any(f["editable"] for f in fields): fail("此Office原件没有可编辑的已有字段")
    result = {"version": 1, "kind": kind, "fields": fields, "scope": scope}
    if kind == "xlsx":
        result["calculation"] = workbook_calculation(parts, fields)
        result["workbookFormatting"] = workbook_number_format_model(parts, fields)
    if kind == "pptx": result["presentation"] = presentation_model
    return result

def apply_text(part, data, kind, changes):
    source, _, prefixes = xml(data)
    replacements = []
    for index, span in enumerate(segments(source, local(prefixes, NS[kind], "t"))):
        key = part + ":text:" + str(index)
        if key not in changes: continue
        value = text(changes[key])
        attrs = span.group("attrs") or ""
        if not re.search(r"\bxml:space\s*=", attrs): attrs += ' xml:space="preserve"'
        tag = span.group("tag")
        replacements.append((span.start(), span.end(), "<" + tag + attrs + ">" + escape(value) + "</" + tag + ">"))
    for start, end, value in reversed(replacements): source = source[:start] + value + source[end:]
    ET.fromstring(source)
    return source.encode("utf-8")

def apply_cells(part, data, changes, invalidate):
    source, root, prefixes = xml(data)
    names = local(prefixes, NS["xlsx"], "c")
    nodes, spans = list(root.iter("{" + NS["xlsx"] + "}c")), segments(source, names)
    prefix = names[0][:-1]
    replacements = []
    result_ranges = []
    for node in nodes:
        formula = node.find("{" + NS["xlsx"] + "}f")
        if formula is None or formula.get("ref") is None: continue
        bounds = [cell_coordinate(value) for value in formula.get("ref").split(":")]
        if len(bounds) in [1, 2] and all(bound is not None for bound in bounds):
            start, end = bounds[0], bounds[-1]
            result_ranges.append((min(start[0], end[0]), min(start[1], end[1]), max(start[0], end[0]), max(start[1], end[1])))
    for node, span in zip(nodes, spans):
        key = part + ":cell:" + node.get("r", "")
        raw = span.group(0)
        if key not in changes:
            coordinate = cell_coordinate(node.get("r", ""))
            cached_result = node.find("{" + NS["xlsx"] + "}f") is not None or coordinate is not None and any(r1 <= coordinate[0] <= r2 and c1 <= coordinate[1] <= c2 for r1, c1, r2, c2 in result_ranges)
            if invalidate and cached_result:
                for name in local(prefixes, NS["xlsx"], "v") + local(prefixes, NS["xlsx"], "is"):
                    raw = re.sub(r"<" + re.escape(name) + r"\b[^>]*(?:/\s*>|>[\s\S]*?</" + re.escape(name) + r"\s*>)", "", raw)
                if raw != span.group(0): replacements.append((span.start(), span.end(), raw))
            continue
        value = text(changes[key])
        formula = node.find("{" + NS["xlsx"] + "}f")
        if formula is not None:
            if not value.startswith("="): fail("已有公式须以=开头；不能用结果值覆盖公式")
            formula_spans = segments(raw, local(prefixes, NS["xlsx"], "f"))
            if len(formula_spans) != 1: fail("公式原文字段无法精确映射")
            formula_span = formula_spans[0]
            formula_tag = formula_span.group("tag")
            replacement = "<" + formula_tag + (formula_span.group("attrs") or "") + ">" + escape(value[1:]) + "</" + formula_tag + ">"
            raw = raw[:formula_span.start()] + replacement + raw[formula_span.end():]
            for name in local(prefixes, NS["xlsx"], "v"):
                raw = re.sub(r"<" + re.escape(name) + r"\b[^>]*(?:/\s*>|>[\s\S]*?</" + re.escape(name) + r"\s*>)", "", raw)
            # The previous result type describes the discarded cache. Formula
            # input stays a formula and lets the calculation engine determine
            # its next result type; no numeric result is invented here.
            opening = re.match(r"<[^<>]+>", raw)
            if not opening: fail("公式单元格入口无法核对")
            clean_open = re.sub(r"\s+t\s*=\s*(['\"])[\s\S]*?\1", "", opening[0])
            raw = clean_open + raw[opening.end():]
            replacements.append((span.start(), span.end(), raw))
            continue
        kind = node.get("t", "n")
        attrs = span.group("attrs") or ""
        attrs = re.sub(r"\s+t\s*=\s*(['\"])[\s\S]*?\1", "", attrs)
        body = span.group("body") or ""
        for name in local(prefixes, NS["xlsx"], "v") + local(prefixes, NS["xlsx"], "is"):
            body = re.sub(r"<" + re.escape(name) + r"\b[^>]*(?:/\s*>|>[\s\S]*?</" + re.escape(name) + r"\s*>)", "", body)
        if kind in ["s", "inlineStr"]:
            attrs += ' t="inlineStr"'
            replacement = "<" + prefix + 'is><' + prefix + 't xml:space="preserve">' + escape(value) + "</" + prefix + "t></" + prefix + "is>"
        elif kind == "b":
            if value not in ["0", "1"]: fail("布尔单元格只能保存0或1")
            attrs += ' t="b"'; replacement = "<" + prefix + "v>" + value + "</" + prefix + "v>"
        elif kind == "d":
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?", value): fail("日期单元格须为原ISO日期格式")
            try: datetime.datetime.fromisoformat(value.rstrip("Z"))
            except ValueError: fail("日期单元格须为有效ISO日期")
            attrs += ' t="d"'; replacement = "<" + prefix + "v>" + value + "</" + prefix + "v>"
        else:
            if value and not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?", value): fail("数值单元格须为实际数值，不能替换成文字或公式")
            if value and (not decimal.Decimal(value).is_finite() or abs(decimal.Decimal(value)) > decimal.Decimal("1e308")): fail("数值单元格超出Office支持范围")
            replacement = "<" + prefix + "v>" + value + "</" + prefix + "v>" if value else ""
        tag = span.group("tag")
        replacements.append((span.start(), span.end(), "<" + tag + attrs + ">" + replacement + body + "</" + tag + ">"))
    if not replacements: return data
    for start, end, value in reversed(replacements): source = source[:start] + value + source[end:]
    ET.fromstring(source)
    return source.encode("utf-8")

def recalculate(data):
    source, root, prefixes = xml(data)
    name = local(prefixes, NS["xlsx"], "calcPr")[0]
    found = segments(source, [name])
    if len(found) > 1: fail("工作簿计算设置无法核对")
    if found:
        span = found[0]; attrs = span.group("attrs") or ""
        attrs = re.sub(r"\s+(?:fullCalcOnLoad|forceFullCalc|calcCompleted)\s*=\s*(['\"])[\s\S]*?\1", "", attrs)
        replacement = "<" + name + attrs + ' fullCalcOnLoad="1" forceFullCalc="1" calcCompleted="0"/>'
        source = source[:span.start()] + replacement + source[span.end():]
    else:
        closing = re.search(r"</(?:[A-Za-z_][\w.-]*:)?workbook\s*>\s*$", source)
        if not closing: fail("工作簿根元素无法核对")
        source = source[:closing.start()] + "<" + name + ' fullCalcOnLoad="1" forceFullCalc="1" calcCompleted="0"/>' + source[closing.start():]
    ET.fromstring(source)
    return source.encode("utf-8")

def remove_elements(data, namespace, tag_name, predicate):
    source, root, prefixes = xml(data)
    nodes, spans = list(root.iter("{" + namespace + "}" + tag_name)), segments(source, local(prefixes, namespace, tag_name))
    if len(nodes) != len(spans): fail("工作簿计算关系无法精确映射")
    removed = [span for node, span in zip(nodes, spans) if predicate(node)]
    if not removed: return data
    for span in reversed(removed): source = source[:span.start()] + source[span.end():]
    ET.fromstring(source)
    return source.encode("utf-8")

def invalidate_calculation_chain(parts):
    relations_part = "xl/_rels/workbook.xml.rels"
    _, relations, _ = xml(parts[relations_part])
    relation_type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain"
    rows = [row for row in relations if row.get("Type") == relation_type]
    removed = set()
    for row in rows:
        target = row.get("Target", "")
        target = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))
        if row.get("TargetMode") == "External" or target not in parts or not re.fullmatch(r"xl/[A-Za-z0-9_./-]+\.xml", target) or ".." in target.split("/"):
            fail("旧计算链关系无法核对，公式修改未保存")
        _, chain, _ = xml(parts[target])
        if chain.tag != "{" + NS["xlsx"] + "}calcChain": fail("旧计算链格式无法核对，原件保持")
        removed.add(target)
    if "xl/calcChain.xml" in parts and "xl/calcChain.xml" not in removed: fail("旧计算链缺少正式关系，原件保持")
    if not removed: return dict(parts), []
    new_parts = {name: data for name, data in parts.items() if name not in removed}
    new_parts[relations_part] = remove_elements(parts[relations_part], "http://schemas.openxmlformats.org/package/2006/relationships", "Relationship", lambda row: row.get("Type") == relation_type)
    new_parts["[Content_Types].xml"] = remove_elements(parts["[Content_Types].xml"], "http://schemas.openxmlformats.org/package/2006/content-types", "Override", lambda row: row.get("PartName", "").lstrip("/") in removed)
    return new_parts, sorted(removed)

def main():
    request = json.loads(sys.stdin.buffer.read(16 * 1024 * 1024))
    if request.get("operation") not in ["read", "edit"]: fail("Office编辑操作无效")
    data = base64.b64decode(request.get("base64", ""), validate=True)
    kind = request.get("kind")
    value, infos, parts = archive(data)
    initial = model(parts, kind)
    if request["operation"] == "read": return {"model": initial}
    proposed = request.get("content")
    allowed_keys = {"version", "kind", "fields", "numberFormats"} if kind == "xlsx" else {"version", "kind", "fields"}
    if not isinstance(proposed, dict) or not {"version", "kind", "fields"}.issubset(proposed) or set(proposed) - allowed_keys or proposed.get("version") != 1 or proposed.get("kind") != kind or not isinstance(proposed.get("fields"), list):
        fail("Office保存字段无效")
    originals = {f["id"]: f for f in initial["fields"]}
    changes, seen = {}, set()
    for field in proposed["fields"]:
        if not isinstance(field, dict) or set(field) != {"id", "value"} or field.get("id") not in originals or field["id"] in seen:
            fail("Office保存字段不属于当前原件")
        seen.add(field["id"])
        old = originals[field["id"]]
        if not old["editable"]: fail("特殊公式或专用字段保持只读")
        new = text(field["value"])
        if old.get("type") == "formula" and not formula_supported(new, set(label for _, label in workbook_sheets(parts))):
            fail("此公式超出已有普通本地公式编辑范围，修改未保存")
        if new != old["value"]: changes[field["id"]] = new
    if sum(len(f["value"].encode("utf-8")) for f in proposed["fields"]) > MAX_TEXT: fail("Office文字保存超过512 KiB")
    new_parts, format_changed = apply_workbook_number_formats(parts, initial["fields"], proposed.get("numberFormats", [])) if kind == "xlsx" else (dict(parts), False)
    if not changes and not format_changed: return {"model": initial, "base64": base64.b64encode(data).decode(), "changedParts": [], "unchanged": True}
    removed_parts = []
    affected = set(originals[key]["part"] for key in changes)
    if kind == "xlsx":
        for part, _ in workbook_sheets(parts): new_parts[part] = apply_cells(part, new_parts[part], changes, True)
        if any(field.get("type") == "formula" for field in initial["fields"]):
            new_parts["xl/workbook.xml"] = recalculate(parts["xl/workbook.xml"])
            new_parts, removed_parts = invalidate_calculation_chain(new_parts)
    else:
        for part in affected: new_parts[part] = apply_text(part, parts[part], kind, changes)
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as output:
        output.comment = value.comment
        for info in infos:
            if info.filename in new_parts: output.writestr(info, new_parts[info.filename])
    encoded = result.getvalue()
    if len(encoded) > MAX_ZIP: fail("编辑后的Office文件超过10 MiB，未保存")
    changed_parts = [name for name in parts if name in new_parts and parts[name] != new_parts[name]]
    updated_model = model(new_parts, kind)
    return {"model": updated_model, "base64": base64.b64encode(encoded).decode(), "changedParts": changed_parts,
        "removedParts": removed_parts, "originalPartCount": len(parts), "unchangedPartCount": len(parts) - len(changed_parts) - len(removed_parts),
        "requiresRecalculation": kind == "xlsx" and updated_model.get("calculation", {}).get("formulaCount", 0) > 0}

try:
    print(json.dumps({"ok": True, "result": main()}, ensure_ascii=False, separators=(",", ":")))
except Exception as error:
    print(json.dumps({"ok": False, "error": str(error) if isinstance(error, ValueError) else "此Office原件暂时无法精确编辑，原件保持"}, ensure_ascii=False))
    sys.exit(0)
