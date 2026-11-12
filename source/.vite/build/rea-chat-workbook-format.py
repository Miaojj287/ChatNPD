"""Bounded XLSX number-format edits over existing cells and existing cell XFs.

Loaded before rea-chat-office-edit.py in the same isolated worker. Its XML,
archive, coordinate and source helpers are resolved only when called.
"""
WORKBOOK_NUMBER_FORMATS = [
    (0, "General", "常规"), (1, "0", "整数"), (2, "0.00", "数字（2位小数）"),
    (3, "#,##0", "千位分隔整数"), (4, "#,##0.00", "千位分隔（2位小数）"),
    (9, "0%", "百分比整数"), (10, "0.00%", "百分比（2位小数）"),
]

def _wf_int(value, limit, description):
    if not isinstance(value, str) or not re.fullmatch(r"0|[1-9]\d*", value) or int(value) >= limit:
        fail(description + "无法核对，数字格式未修改")
    return int(value)

def _wf_rect(value):
    if not isinstance(value, str): return None
    ends = value.split(":")
    bounds = [cell_coordinate(end) for end in ends]
    if len(bounds) not in [1, 2] or any(bound is None for bound in bounds): return None
    a, b = bounds[0], bounds[-1]
    return min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])

def _wf_context(parts, fields):
    if any("vba" in name.lower() and name.lower().endswith(".bin") for name in parts):
        fail("包含宏的工作簿数字格式保持只读")
    if "xl/styles.xml" not in parts: fail("这份工作簿没有可核对的已有样式目录")
    source, root, prefixes = xml(parts["xl/styles.xml"])
    namespace = "{" + NS["xlsx"] + "}"
    if root.tag != namespace + "styleSheet": fail("工作簿样式根类型无法核对")
    groups = root.findall(namespace + "cellXfs")
    group_spans = segments(source, local(prefixes, NS["xlsx"], "cellXfs"))
    if len(groups) != 1 or len(group_spans) != 1: fail("工作簿已有单元格样式目录无法核对")
    group = groups[0]
    xfs = list(group)
    xf_spans = segments(group_spans[0].group(0), local(prefixes, NS["xlsx"], "xf"))
    if not 1 <= len(xfs) <= 4096 or any(node.tag != namespace + "xf" for node in xfs) or len(xfs) != len(xf_spans):
        fail("工作簿已有单元格样式数量或原文范围无法核对")
    if group.get("count") is not None and _wf_int(group.get("count"), 8193, "样式数量") != len(xfs):
        fail("工作簿已有样式数量与原记录不一致")
    formats = {number: code for number, code, _ in WORKBOOK_NUMBER_FORMATS}
    custom = root.findall(namespace + "numFmts")
    if len(custom) > 1: fail("工作簿数字格式目录重复")
    if custom:
        for node in custom[0]:
            index = _wf_int(node.get("numFmtId", ""), 65536, "数字格式编号")
            code = node.get("formatCode")
            if not isinstance(code, str) or len(code) > 2048 or index in formats:
                fail("工作簿自定义数字格式无法核对")
            formats[index] = code
    styles = []
    for node in xfs:
        number = _wf_int(node.get("numFmtId", "0"), 65536, "单元格数字格式")
        styles.append({"node": node, "numberFormatId": number, "code": formats.get(number)})
    field_map = {field["id"]: field for field in fields}
    sheets, eligible = {}, []
    for part, label in workbook_sheets(parts):
        sheet_source, sheet, sheet_prefixes = xml(parts[part])
        cells = list(sheet.iter(namespace + "c"))
        spans = segments(sheet_source, local(sheet_prefixes, NS["xlsx"], "c"))
        if len(cells) != len(spans): fail("工作表已有单元格范围无法核对")
        parents = {child: parent for parent in sheet.iter() for child in parent}
        blocked, unknown = [], False
        for node in sheet.iter():
            refs = [node.get("ref")] if node.tag == namespace + "mergeCell" else node.get("sqref", "").split() if node.tag == namespace + "conditionalFormatting" else []
            for ref in refs:
                rect = _wf_rect(ref)
                if rect is None: unknown = True
                else: blocked.append(rect)
        if len(blocked) > 1024: unknown = True
        columns = []
        for node in sheet.iter(namespace + "col"):
            if node.get("style") is None: continue
            start = _wf_int(node.get("min", ""), 16385, "列起点")
            end = _wf_int(node.get("max", ""), 16385, "列终点")
            if start < 1 or end < start: fail("列样式范围无法核对")
            columns.append((start, end, _wf_int(node.get("style"), len(xfs), "列样式")))
        if len(columns) > 1024: fail("列样式范围过多")
        indexed = {}
        for node, span in zip(cells, spans):
            address = node.get("r", "")
            field = field_map.get(part + ":cell:" + address)
            point = cell_coordinate(address)
            if field is None or point is None: fail("已有单元格与字段归属无法核对")
            index = 0
            if node.get("s") is not None: index = _wf_int(node.get("s"), len(xfs), "单元格样式")
            else:
                row = parents.get(node)
                if row is not None and row.tag == namespace + "row" and row.get("customFormat") in ["1", "true"] and row.get("s") is not None:
                    index = _wf_int(row.get("s"), len(xfs), "行样式")
                else:
                    matches = [style for start, end, style in columns if start <= point[1] <= end]
                    if len(set(matches)) > 1: fail("重叠列样式无法核对")
                    if matches: index = matches[0]
            allowed = field["editable"] and field["type"] in ["number", "formula"] and not unknown
            allowed = allowed and not any(r1 <= point[0] <= r2 and c1 <= point[1] <= c2 for r1, c1, r2, c2 in blocked)
            allowed = allowed and not (set(node.attrib) - {"r", "s", "t"})
            field["numberFormat"] = {"available": bool(allowed), "cell": address, "styleIndex": index,
                "numberFormatId": styles[index]["numberFormatId"], "code": styles[index]["code"]}
            indexed[address] = {"node": node, "span": span, "field": field, "styleIndex": index}
            if allowed: eligible.append(field["id"])
        sheets[part] = {"part": part, "label": label, "source": sheet_source, "cells": indexed}
    return {"source": source, "prefixes": prefixes, "groupSpan": group_spans[0], "xfSpans": xf_spans,
        "styles": styles, "sheets": sheets, "eligible": eligible}

def workbook_number_format_model(parts, fields):
    try:
        context = _wf_context(parts, fields)
        return {"version": 1, "status": "available" if context["eligible"] else "unavailable",
            "reason": "" if context["eligible"] else "没有可编辑数字格式的已有普通单元格",
            "formats": [{"id": number, "code": code, "label": label} for number, code, label in WORKBOOK_NUMBER_FORMATS],
            "maxRangeCells": 128, "maxEdits": 16,
            "sheets": [{"part": sheet["part"], "label": sheet["label"], "fieldIds": [cell["field"]["id"] for cell in sheet["cells"].values() if cell["field"]["numberFormat"]["available"]]} for sheet in context["sheets"].values()]}
    except ValueError:
        for field in fields: field.pop("numberFormat", None)
        return {"version": 1, "status": "unavailable", "reason": "已有样式、合并区域或范围暂无法精确核对，数字格式保持只读", "formats": [], "sheets": [], "maxRangeCells": 128, "maxEdits": 16}

def _wf_attribute(opening, key, value):
    # Only the unqualified OOXML attribute is changed; a foreign prefix such
    # as vendor:numFmtId remains part of the original opaque style metadata.
    pattern = r"(?<!\S)" + re.escape(key) + r"\s*=\s*(['\"])(.*?)\1"
    matches = list(re.finditer(pattern, opening))
    if len(matches) > 1: fail("Office样式属性重复，未保存格式")
    if matches:
        match = matches[0]
        return opening[:match.start()] + key + "=" + match[1] + str(value) + match[1] + opening[match.end():]
    end = re.search(r"\s*/?>$", opening)
    if end is None: fail("Office样式入口无法核对")
    return opening[:end.start()] + " " + key + '="' + str(value) + '"' + opening[end.start():]

def apply_workbook_number_formats(parts, fields, edits):
    if not isinstance(edits, list) or len(edits) > 16: fail("数字格式修改最多16项")
    if not edits: return dict(parts), False
    context = _wf_context(parts, fields)
    targets = {}
    permitted = {number for number, _, _ in WORKBOOK_NUMBER_FORMATS}
    for edit in edits:
        if not isinstance(edit, dict) or set(edit) != {"range", "numberFormatId"} or type(edit.get("numberFormatId")) is not int or edit["numberFormatId"] not in permitted:
            fail("数字格式必须来自本次已有原格式目录")
        area = edit["range"]
        if not isinstance(area, dict) or set(area) != {"sheetPart", "startCell", "endCell"} or area.get("sheetPart") not in context["sheets"]:
            fail("数字格式范围不属于当前工作簿")
        if any(not isinstance(area.get(key), str) or not re.fullmatch(r"[A-Z]{1,3}[1-9]\d{0,6}", area[key]) for key in ["startCell", "endCell"]):
            fail("请选择当前工作表已有的范围起止单元格")
        rect = _wf_rect(area["startCell"] + ":" + area["endCell"])
        if rect is None or (rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1) > 128: fail("数字格式范围最多128个已有单元格")
        sheet = context["sheets"][area["sheetPart"]]
        selected = []
        for address, cell in sheet["cells"].items():
            row, column = cell_coordinate(address)
            if rect[0] <= row <= rect[2] and rect[1] <= column <= rect[3]: selected.append((address, cell))
        if len(selected) != (rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1) or any(not cell["field"]["numberFormat"]["available"] for _, cell in selected):
            fail("范围必须全部是已有普通数值或公式单元格，合并、保护、条件格式及特殊区域保持只读")
        for address, _ in selected: targets[(area["sheetPart"], address)] = edit["numberFormatId"]
    new_parts, added, replacements, registered = dict(parts), [], {}, {}
    original_styles = [span.group(0) for span in context["xfSpans"]]
    for (part, address), number in targets.items():
        cell = context["sheets"][part]["cells"][address]
        style = context["styles"][cell["styleIndex"]]
        if style["numberFormatId"] == number and (number == 0 or style["node"].get("applyNumberFormat") not in ["0", "false"]): continue
        key = (cell["styleIndex"], number)
        if key not in registered:
            raw = original_styles[cell["styleIndex"]]
            opening = re.match(r"<[^<>]+>", raw)
            head = _wf_attribute(_wf_attribute(opening[0], "numFmtId", number), "applyNumberFormat", 1)
            clone = head + raw[opening.end():]
            catalog = original_styles + added
            if clone in catalog: registered[key] = catalog.index(clone)
            else: registered[key] = len(catalog); added.append(clone)
        raw = cell["span"].group(0)
        opening = re.match(r"<[^<>]+>", raw)
        updated = _wf_attribute(opening[0], "s", registered[key]) + raw[opening.end():]
        if updated != raw: replacements.setdefault(part, []).append((cell["span"].start(), cell["span"].end(), updated))
    if not replacements: return new_parts, False
    if added:
        span = context["groupSpan"]
        raw = span.group(0)
        opening = re.match(r"<[^<>]+>", raw)
        closing = re.search(r"</[^<>]+>\s*$", raw)
        if closing is None: fail("已有样式目录结尾无法核对")
        updated = _wf_attribute(opening[0], "count", len(original_styles) + len(added)) + raw[opening.end():closing.start()] + "".join(added) + raw[closing.start():]
        new_parts["xl/styles.xml"] = (context["source"][:span.start()] + updated + context["source"][span.end():]).encode("utf-8")
        xml(new_parts["xl/styles.xml"])
    for part, edits_for_part in replacements.items():
        source = context["sheets"][part]["source"]
        for start, end, raw in sorted(edits_for_part, reverse=True): source = source[:start] + raw + source[end:]
        new_parts[part] = source.encode("utf-8")
        xml(new_parts[part])
    return new_parts, True
