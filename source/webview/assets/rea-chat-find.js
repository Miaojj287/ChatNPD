import { rCt as useRouteScope } from './app-shared-2cae01273bae.js';
import { CQn as RouteScope, az as initializeSearch, Ksn as readSearchText,
  vz as registerSearch, hz as preferSearchDomain, sz as openFind, YR as findInputId, uz as refreshSearch,
  ZR as findOpenState, PR as closeFind, oz as nextMatch, lz as previousMatch } from './app-initial-feb30b196d11.js';
import { Xn as initializeFindBar, Yn as FindBar } from './app-primary-7d7313419f84.js';
import { i as initializeSearchSource, r as createSearchSource, t as initializeHighlights, n as useHighlights } from './use-conversation-search-highlights-80babec62e55.js';
import { t as handleFindKeyboard } from './find-keyboard-b19bdad621e0.js';

export const chatSearchUnitKey = messageId => `${messageId}:body`;
export function collectChatSearchTurns(container, messages, readText = readSearchText) {
  if (!container) return [];
  const units = new Map([...container.querySelectorAll('[data-chatnpd-find-unit]')]
    .map(element => [element.getAttribute('data-chatnpd-find-unit'), element]));
  return messages.flatMap(message => {
    const element = units.get(message.id);
    if (!element || !element.isConnected) return [];
    const text = readText(element);
    return text.trim() ? [{ turnKey: message.id, units: [{ unitId: 'body', text }] }] : [];
  });
}

export function useChatFind(React, { containerRef, contextId, messages, enabled }) {
  initializeSearch(); initializeFindBar(); initializeSearchSource(); initializeHighlights();
  const scope = useRouteScope(RouteScope);
  const current = React.useRef(messages); current.current = messages;
  const source = React.useMemo(() => createSearchSource({ contextId,
    getTurns: () => collectChatSearchTurns(containerRef.current, current.current),
    scrollAdapter: {
      getTurnContainer: id => [...containerRef.current?.querySelectorAll('article[data-message-id]') ?? []]
        .find(element => element.getAttribute('data-message-id') === id) ?? null,
      scrollToTurn: async (id, options) => {
        if (options?.signal?.aborted) return;
        const element = [...containerRef.current?.querySelectorAll('article[data-message-id]') ?? []]
          .find(element => element.getAttribute('data-message-id') === id);
        element?.scrollIntoView({ block: 'center' });
      },
    },
  }), [contextId, containerRef]);
  React.useEffect(() => {
    if (!enabled) return;
    const dispose = registerSearch(scope, { conversationSource: source }, { orchestrationId: contextId, isDefault: true, closeOnDispose: true });
    preferSearchDomain(scope, 'conversation', contextId);
    return dispose;
  }, [scope, source, contextId, enabled]);
  const changed = React.useCallback(() => refreshSearch(scope, { source }), [scope, source]);
  useHighlights({ containerRef, contextId, onContentChange: changed });
  React.useEffect(changed, [messages, changed]);
  const open = React.useCallback(() => {
    if (!enabled) return;
    preferSearchDomain(scope, 'conversation', contextId); openFind(scope);
    requestAnimationFrame(() => {
      const input = document.getElementById(scope.get(findInputId));
      input?.focus(); input?.select?.();
    });
  }, [scope, enabled, contextId]);
  React.useEffect(() => {
    if (!enabled) return;
    const keyboard = event => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      const inBar = target?.closest('[data-content-search-bar]');
      if (target && target !== document.body && !inBar && !containerRef.current?.contains(target)) return;
      if (!inBar && target?.closest('[role=dialog],[role=alertdialog],[data-artifact-search-surface]')) return;
      handleFindKeyboard(event, { enabled: true, open: scope.get(findOpenState), onOpen: open,
        onNext: () => nextMatch(scope), onPrevious: () => previousMatch(scope), onClose: () => closeFind(scope) });
    };
    document.addEventListener('keydown', keyboard, true);
    return () => document.removeEventListener('keydown', keyboard, true);
  }, [scope, enabled, containerRef, open]);
  return { open, Surface: FindBar.Surface };
}
