/** Resolve the literal source actually saved in a closed visualization fence.
 * Decoded HTML is not a coordinate in the original escaped JSON text. */
export function inlineVisualizationSourceSpan(source, html) {
  if (typeof source !== "string" || typeof html !== "string" || !html || source.length > 4 * 1024 * 1024) return null;
  const matches = [], opening = /^ {0,3}(`{3,}|~{3,})visualization[ \t]*\r?\n/gm;
  let start;
  while ((start = opening.exec(source))) {
    const fence = start[1], contentStart = opening.lastIndex;
    const closing = /^ {0,3}([`~]+)[ \t]*(?:\r?\n|$)/gm;
    closing.lastIndex = contentStart;
    let end;
    while ((end = closing.exec(source))) if (end[1].length >= fence.length && [...end[1]].every(c => c === fence[0])) break;
    if (!end) break;
    opening.lastIndex = closing.lastIndex;
    const content = source.slice(contentStart, end.index);
    let parsed;
    try { parsed = JSON.parse(content); } catch { continue; }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object" || parsed.html !== html
      || parsed.title !== undefined && (typeof parsed.title !== "string" || parsed.title.length > 200)
      || Object.keys(parsed).some(k => !["html", "title"].includes(k))) continue;
    // Tokenize JSON strings with escapes intact. Only a top-level html property
    // can identify the literal span; duplicate properties remain ambiguous.
    const strings = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/g;
    const literals = []; let token, depth = 0, cursor = 0, htmlProperties = 0;
    while ((token = strings.exec(content))) {
      for (const char of content.slice(cursor, token.index)) {
        if (char === "{" || char === "[") depth++;
        else if (char === "}" || char === "]") depth--;
      }
      cursor = strings.lastIndex;
      let name;
      try { name = JSON.parse(token[0]); } catch { continue; }
      if (depth !== 1 || name !== "html") continue;
      const rest = content.slice(strings.lastIndex), colon = /^\s*:\s*/.exec(rest);
      if (!colon) continue;
      htmlProperties++;
      const valueStart = strings.lastIndex + colon[0].length;
      strings.lastIndex = valueStart;
      const value = strings.exec(content);
      if (!value || value.index !== valueStart) break;
      cursor = strings.lastIndex;
      try { if (JSON.parse(value[0]) === html) literals.push({ start: contentStart + value.index,
        end: contentStart + strings.lastIndex, fragment: value[0] }); } catch {}
    }
    if (htmlProperties === 1 && literals.length === 1) matches.push(literals[0]);
  }
  return matches.length === 1 ? matches[0] : null;
}
