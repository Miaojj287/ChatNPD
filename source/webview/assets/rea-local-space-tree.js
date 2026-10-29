/** Inert local page hierarchy. No storage, GUI, model or service access. */
export function normalizePageTree(space) {
  const ids = new Set(space.pages.map(page => page.id));
  const parents = new Map(space.pages.map(page => [page.id,
    typeof page.parentPageId === 'string' && ids.has(page.parentPageId) && page.parentPageId !== page.id
      ? page.parentPageId : null]));
  // A malformed cycle has no authoritative parent. Make each cycle member a
  // root, leaving its own children attached and every record/content intact.
  for (const id of ids) {
    const chain = [], positions = new Map(); let cursor = id;
    while (cursor != null && !positions.has(cursor)) {
      positions.set(cursor, chain.length); chain.push(cursor); cursor = parents.get(cursor);
    }
    if (cursor != null) for (const member of chain.slice(positions.get(cursor))) parents.set(member, null);
  }
  return { ...space, pages: space.pages.map(page => ({ ...page, parentPageId: parents.get(page.id) ?? null })),
    collapsedPageIds: [...new Set(Array.isArray(space.collapsedPageIds)
      ? space.collapsedPageIds.filter(id => typeof id === 'string' && ids.has(id)) : [])] };
}
export function pageAncestors(space, pageId) {
  const pages = new Map(space.pages.map(page => [page.id, page])), result = [], seen = new Set([pageId]);
  let parent = pages.get(pageId)?.parentPageId;
  while (parent != null && !seen.has(parent)) {
    seen.add(parent); const page = pages.get(parent); if (!page) break;
    result.unshift(page); parent = page.parentPageId;
  }
  return result;
}
export function pageSubtree(space, pageId) {
  const children = new Map();
  for (const page of space.pages) {
    const siblings = children.get(page.parentPageId) ?? []; siblings.push(page); children.set(page.parentPageId, siblings);
  }
  const ids = new Set(), pending = [pageId];
  while (pending.length) {
    const id = pending.pop(); if (ids.has(id)) continue; ids.add(id);
    for (const child of children.get(id) ?? []) pending.push(child.id);
  }
  return space.pages.filter(page => ids.has(page.id));
}
export function pageArchiveBlocker(space, page) {
  if (space?.archivedAt) return { kind: 'space', entry: space };
  if (!space || !page) return null;
  const blocked = [...pageAncestors(space, page.id), page].find(entry => entry.archivedAt);
  return blocked ? { kind: 'page', entry: blocked } : null;
}
export function parentCandidates(space, pageId) {
  const excluded = new Set(pageSubtree(space, pageId).map(page => page.id));
  return space.pages.filter(page => !excluded.has(page.id) && !pageArchiveBlocker(space, page));
}
export function setPageParent(space, pageId, parentId) {
  const page = space.pages.find(entry => entry.id === pageId);
  if (!page || pageArchiveBlocker(space, page)) return { ok: false, reason: 'archived' };
  if (parentId != null && !parentCandidates(space, pageId).some(entry => entry.id === parentId))
    return { ok: false, reason: 'invalid-parent' };
  const collapsed = new Set(space.collapsedPageIds ?? []);
  for (const ancestor of parentId == null ? [] : [...pageAncestors(space, parentId), { id: parentId }]) collapsed.delete(ancestor.id);
  return { ok: true, space: { ...space, collapsedPageIds: [...collapsed],
    pages: space.pages.map(entry => entry.id === pageId ? { ...entry, parentPageId: parentId } : entry) } };
}
export function visiblePageTree(space, orderSiblings) {
  const active = space.pages.filter(page => !pageArchiveBlocker(space, page)), children = new Map();
  for (const page of active) {
    const siblings = children.get(page.parentPageId) ?? []; siblings.push(page); children.set(page.parentPageId, siblings);
  }
  const collapsed = new Set(space.collapsedPageIds ?? []), result = [], seen = new Set();
  const pending = orderSiblings(children.get(null) ?? []).map(page => ({ page, depth: 0 })).reverse();
  while (pending.length) {
    const { page, depth } = pending.pop(); if (seen.has(page.id)) continue; seen.add(page.id);
    const nested = orderSiblings(children.get(page.id) ?? []), expanded = !collapsed.has(page.id);
    result.push({ page, depth, hasChildren: nested.length > 0, expanded });
    if (expanded) for (const child of [...nested].reverse()) pending.push({ page: child, depth: depth + 1 });
  }
  return result;
}
export function movePageTree(data, sourceId, pageId, destinationId, limit = 500) {
  const source = data.spaces.find(space => space.id === sourceId), destination = data.spaces.find(space => space.id === destinationId);
  const page = source?.pages.find(entry => entry.id === pageId);
  if (!source || !destination || source === destination || !page || pageArchiveBlocker(source, page) || destination.archivedAt)
    return { ok: false, reason: 'unavailable' };
  const moving = pageSubtree(source, pageId), movedIds = new Set(moving.map(entry => entry.id));
  if (destination.pages.length + moving.length > limit) return { ok: false, reason: 'capacity' };
  if (destination.pages.some(entry => movedIds.has(entry.id))) return { ok: false, reason: 'identity-conflict' };
  const collapsed = source.collapsedPageIds ?? [];
  const spaces = data.spaces.map(space => space.id === source.id
    ? { ...space, pages: space.pages.filter(entry => !movedIds.has(entry.id)), collapsedPageIds: collapsed.filter(id => !movedIds.has(id)) }
    : space.id === destination.id ? { ...space,
      pages: [...space.pages, ...moving.map(entry => entry.id === pageId ? { ...entry, parentPageId: null } : entry)],
      collapsedPageIds: [...new Set([...(space.collapsedPageIds ?? []), ...collapsed.filter(id => movedIds.has(id))])] }
      : space);
  return { ok: true, spaces, movedIds: [...movedIds] };
}
export function deletePageTree(space, pageId) {
  const ids = new Set(pageSubtree(space, pageId).map(page => page.id));
  return { ...space, pages: space.pages.filter(page => !ids.has(page.id)),
    collapsedPageIds: (space.collapsedPageIds ?? []).filter(id => !ids.has(id)) };
}
