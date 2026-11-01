import * as initial from "./app-initial-feb30b196d11.js";
import * as primary from "./app-primary-7d7313419f84.js";
import MoreIcon from "./more-horizontal-CbAsBQAd-b8a8c4acc9fa.js";
import { t as UserMessage, n as initializeUserMessage,
  reaOriginalUserMessageEditor as UserMessageEditor,
  reaOriginalUserMessageEditorInit as initializeUserMessageEditor } from "./user-message-c555ee9110f1.js";
import { et as AssistantActions, nt as initializeAssistantActions } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { reaOriginalSourcesButton as OriginalSourcesButton, reaOriginalSourcesButtonInit as initializeSourcesButton } from "./chatgpt-conversation-turn-content-2b28a90ef308.js";
import { reaOriginalWebSourceRow as WebSourceRow, reaOriginalWebSourceRowInit as initializeWebSourceRow,
  reaOriginalSourceGroup as SourceGroup, reaOriginalSourceGroupInit as initializeSourceGroup } from "./chatgpt-sources-side-panel-tab-a09af7ba30aa.js";
import { t as SummaryComponents, n as initializeSummaryComponents } from "./thread-summary-panel-components-89c22ed84819.js";
import { t as EntitySheetHeader, n as initializeEntitySheetHeader } from "./entity-sheet-header-8febf0497156.js";
import { collectChatPanelSources } from "./rea-chat-citations.js";
import {
  GN as Menu,
  UN as Dropdown,
  XN as initializeMenu,
  T6 as Button,
  tkt as initializeButton,
  D6 as initializeButtonStyles,
  aX as initializeIcons,
  NB as Tooltip,
  cH as RetryIcon,
  fU as PreviousIcon,
  hU as NextIcon,
  jD as EditIcon,
  cU as Chevron,
  qV as FeedbackSubmitIcon,
} from "./app-shared-2cae01273bae.js";

// The visual tree, editor mount, automatic line layout, actions, and glyphs
// below are the shipped components. Local callbacks own Chat data and I/O.
export function createOriginalChatUI({ React, originalInitial = initial, originalPrimary = primary }) {
  const h = React.createElement;
  originalInitial.an();
  originalInitial.Rt();
  originalInitial.Lbn();
  originalInitial.Obn();
  originalInitial.jXn();
  originalInitial.dWt();
  initializeMenu();
  initializeButton();
  initializeButtonStyles();
  initializeIcons();
  const Shell = originalInitial.in;
  const useLayout = originalInitial.zt;
  const Plus = originalInitial.kXn;
  const Send = originalInitial.Dbn;
  const StopIcon = originalInitial.jbn;
  const ComposerTransition = originalInitial.Fbn.ComposerTransition;
  const ComposerExpansion = originalPrimary.reaOriginalComposerExpansion;
  const ComposerExpansionControl = originalPrimary.reaOriginalComposerExpansionControl;
  const Hero = originalPrimary.reaOriginalChatHero;
  const HomeLayout = originalPrimary.reaOriginalHomeLayout;
  if (typeof Hero !== "function" || typeof HomeLayout !== "function") {
    throw new Error("Original Chat hero/layout exports are unavailable");
  }
  originalPrimary.reaOriginalChatHeroInit();
  originalPrimary.reaOriginalHomeLayoutInit();
  originalPrimary.reaOriginalTranscriptInit();
  originalPrimary.reaOriginalRoleHeadingInit();
  originalPrimary.reaOriginalHomeModeHeaderInit();
  originalPrimary.reaOriginalComposerExpansionInit();
  initializeUserMessage();
  const Transcript = originalPrimary.DR;
  const RoleHeading = originalPrimary.TR;
  const ModeHeader = originalPrimary.reaOriginalHomeModeHeader;

  function PrimaryAction({ busy = false, stopping = false, disabled = false, submitReady = true, onSubmit, onStop, ariaLabel }) {
    return h(Send, {
      ariaLabel: ariaLabel ?? (busy ? "停止" : "发送"),
      type: "button",
      Icon: busy ? StopIcon : undefined,
      isLoading: stopping,
      disabled: disabled || (busy ? typeof onStop !== "function" : !submitReady),
      onClick: busy ? onStop : onSubmit,
    });
  }

  function AttachmentAction({ disabled = false, onImages, onFiles, items = [], side = "top", align = "start" }) {
    const [open, setOpen] = React.useState(false);
    const entries = [
      ...(onImages ? [{ id: "images", label: "添加图片", onSelect: onImages }] : []),
      ...(onFiles ? [{ id: "files", label: "添加文件", onSelect: onFiles }] : []),
      ...items,
    ];
    return h(Dropdown, {
      open,
      onOpenChange: setOpen,
      disabled: disabled || entries.length === 0,
      side,
      align,
      contentWidth: "menuBounded",
      triggerButton: h(Plus, {
        active: open,
        disabled: disabled || entries.length === 0,
        // HGt only consumes onOpen; Radix's injected event props are not
        // forwarded by that original component. Its own click opens the menu.
        onOpen: () => setOpen(true),
      }),
      children: entries.map(row => h(Menu.Item, {
        key: row.id,
        disabled: disabled || row.disabled,
        Icon: row.Icon,
        onSelect: () => { setOpen(false); row.onSelect?.(); },
        children: row.label,
      })),
    });
  }

  function ModelTrigger({ model, disabled = false, onClick, ref, ...triggerProps }) {
    return h(Button, {
      ...triggerProps,
      ref,
      type: "button",
      color: "ghost",
      size: "composer",
      disabled,
      onClick,
      "aria-label": "选择聊天模型",
      children: [model || "请选择模型", h(Chevron, { key: "chevron", className: "icon-xs" })],
    });
  }

  function NavigationActions({ onHistory, onNewChat, disabled = false, Icon = MoreIcon, trigger, side = "bottom" }) {
    const [open, setOpen] = React.useState(false);
    return h(Dropdown, {
      open,
      onOpenChange: setOpen,
      disabled,
      side,
      align: "end",
      triggerButton: trigger || h(Button, {
        color: "ghost",
        size: "toolbar",
        disabled,
        type: "button",
        "aria-label": "聊天操作",
        children: Icon ? h(Icon, { className: "icon-xs" }) : "聊天",
      }),
      children: [
        onHistory && h(Menu.Item, { key: "history", onSelect: () => { setOpen(false); onHistory(); }, children: "聊天历史" }),
        onNewChat && h(Menu.Item, { key: "new", onSelect: () => { setOpen(false); onNewChat(); }, children: "新会话" }),
      ].filter(Boolean),
    });
  }

  function OriginalChatActions({ kind = "attachments", ...props }) {
    if (kind === "primary") return h(PrimaryAction, props);
    if (kind === "model") return h(ModelTrigger, props);
    if (kind === "navigation") return h(NavigationActions, props);
    return h(AttachmentAction, props);
  }

  function EditableUserMessage({ message, threadId, variant, disabled = false, isCurrent,
    onSubmit, onSelectVariant, onError }) {
    const [editing, setEditing] = React.useState(false);
    const [submitting, setSubmitting] = React.useState(false);
    const container = React.useRef(null), editInput = React.useRef(null), editDraft = React.useRef(null);
    const submittingRef = React.useRef(false);
    const text = typeof message?.text === "string" ? message.text : "";
    const ids = Array.isArray(variant?.variantIds) ? variant.variantIds : [];
    const index = variant?.activeVariantIndex;
    const validMessage = message?.role === "user" && typeof message.id === "string" && typeof threadId === "string" && !!threadId;
    const canEdit = validMessage && typeof onSubmit === "function";
    const hasVariants = validMessage && typeof onSelectVariant === "function" && ids.length > 1 && Number.isSafeInteger(index)
      && index >= 0 && index < ids.length && ids[index] === message.id;
    const locked = disabled || submitting;
    const report = error => onError?.(error?.message || "提问操作未完成，请重试");
    const checkCurrent = () => {
      if (!validMessage || isCurrent?.() !== true || !container.current?.isConnected
        || container.current.closest("article[data-message-id]")?.dataset.messageId !== message.id) {
        throw Error("当前提问已改变，请返回这条提问后操作");
      }
    };
    React.useLayoutEffect(() => { setEditing(false); editDraft.current = null; editInput.current = null; }, [threadId, message?.id]);
    if (message?.role !== "user") return null;
    const beginEdit = () => {
      if (locked) return;
      try { checkCurrent(); editDraft.current = { message: text }; setEditing(true); }
      catch (error) { report(error); }
    };
    const cancelEdit = () => {
      if (submittingRef.current) return;
      editDraft.current = null; editInput.current = null; setEditing(false);
    };
    const submitEdit = async editedText => {
      if (disabled || submittingRef.current) return;
      try {
        checkCurrent();
        if (typeof editedText !== "string") throw Error("编辑的提问格式无效，请重试");
        submittingRef.current = true; setSubmitting(true);
        const result = await onSubmit(message.id, editedText);
        if (result !== false) { editDraft.current = null; setEditing(false); }
      } catch (error) { report(error); }
      finally { submittingRef.current = false; setSubmitting(false); }
    };
    const selectVariant = async id => {
      if (locked || typeof id !== "string" || !ids.includes(id)) return;
      try { checkCurrent(); await onSelectVariant(id); } catch (error) { report(error); }
    };
    let content;
    if (editing) {
      initializeUserMessageEditor();
      // Et owns a distinct original editor, its Escape handler and its two
      // submit/cancel controls. No bottom-composer draft or turn edit-store is
      // populated; the callback creates the selected user's new branch.
      content = h("div", { className: "w-full p-px", inert: locked || undefined, "aria-busy": submitting || undefined },
        h(UserMessageEditor, { initialMessage: text, allowEmptyMessage: !!(message.images?.length || message.files?.length),
          cwd: null, hostId: "local", enablePlainMessageRichTextEditing: false, enableChatGptSystemHints: false,
          onCancel: cancelEdit, onDraftChange: value => { editDraft.current = value; },
          onEditInputMount: element => {
            editInput.current = element;
            queueMicrotask(() => { if (element?.isConnected && editInput.current === element) element.focus({ preventScroll: true }); });
          }, onSubmit: submitEdit }));
    } else {
      const actions = canEdit || hasVariants ? h("span", { className: "inline-flex items-center gap-0.5", "data-markdown-copy": "exclude", "data-thread-find-skip": true },
        hasVariants ? h("span", { className: "flex items-center gap-0.5 text-xs text-secondary select-none" },
          h(Button, { color: "ghost", size: "icon", disabled: locked || index === 0, "aria-label": "上一版提问",
            onClick: () => void selectVariant(ids[index - 1]), children: h(PreviousIcon, {}) }),
          `${index + 1}/${ids.length}`,
          h(Button, { color: "ghost", size: "icon", disabled: locked || index === ids.length - 1, "aria-label": "下一版提问",
            onClick: () => void selectVariant(ids[index + 1]), children: h(NextIcon, {}) })) : null,
        canEdit ? h(Tooltip, { cloneCustomTrigger: true, tooltipContent: "编辑消息", children: h(Button, {
          className: "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0", color: "ghost", size: "icon",
          disabled: locked, "aria-label": "编辑消息", onClick: beginEdit, children: h(EditIcon, { className: "icon-xs" }),
        }) }) : null) : null;
      content = h(UserMessage, { message: text, isAeonFormatted: false, hostId: "local", threadId,
        copyPlainTextFromSource: true, additionalActions: actions });
    }
    return h("div", { ref: container, className: "min-w-0 w-full", "data-chatnpd-editable-user-message": message.id,
      "data-chatnpd-find-unit": message.id, "data-content-search-unit-key": `${message.id}:body` }, content);
  }

  function ReplyActions({ message, contentRef, isCurrent, disabled = false, alwaysShowActions = true, onError, onFork, forkDisabled = false }) {
    const copySnapshot = React.useRef(null);
    const [forking, setForking] = React.useState(false);
    const copyable = Boolean(message?.text?.trim() || message?.dynamicContent);
    const fork = typeof onFork === "function" ? async () => {
      if (forkDisabled || forking || isCurrent?.() !== true) return;
      setForking(true);
      try { await onFork(message.id); }
      catch (error) { onError?.(error.message || "分支聊天未能打开，请在最近列表查看或重试"); }
      finally { setForking(false); }
    } : undefined;
    if (disabled || message?.role !== "assistant" || message.status === "streaming") return null;
    initializeAssistantActions();
    originalInitial.Cmt();
    const captureCopy = event => {
      if (!copyable) return;
      copySnapshot.current = null;
      try {
        const element = contentRef?.current;
        if (isCurrent?.() !== true || !element?.isConnected
          || element.closest("article[data-message-id]")?.dataset.messageId !== message.id) {
          throw Error("当前回复已改变，请返回该回复后复制");
        }
        const snapshot = originalInitial.bmt(element);
        if (!snapshot?.plainText?.trim() && !snapshot?.htmlText?.trim()) throw Error("当前回复暂时没有可复制的内容");
        copySnapshot.current = snapshot;
      } catch (error) {
        event.preventDefault(); event.stopPropagation();
        onError?.(error.message || "复制未完成，请重试");
      }
    };
    return h("div", { className: "contents", "data-markdown-copy": "exclude", onClickCapture: captureCopy },
      h(AssistantActions, {
        alwaysShowActions,
        onFork: fork, forkDisabled, isForking: forking, forkLabel: "从这里新建分支聊天",
        // Enable the original copy control for native-only replies too. Its
        // getters copy the current rendered body, never this fallback label.
        copyText: message.text?.trim() || (copyable ? "回复" : null),
        getCopyText: () => copySnapshot.current?.plainText ?? "",
        getCopyHtml: () => copySnapshot.current?.htmlText ?? null,
      }));
  }

  function SourcesButton({ message, sourceContext = [], isCurrent, disabled = false, onOpen, onError }) {
    if (message?.role !== "assistant" || typeof onOpen !== "function") return null;
    const sources = collectChatPanelSources(message, sourceContext);
    if (!sources.length) return null;
    initializeSourcesButton();
    return h("div", { className: "contents", inert: disabled || undefined }, h(OriginalSourcesButton, {
      sources,
      sourceCount: sources.length,
      onOpen: title => {
        if (disabled || isCurrent?.() !== true) { onError?.("当前回复已改变，请返回该回复后查看来源"); return; }
        onOpen({ messageId: message.id, title });
      },
    }));
  }

  function SourcesPanel({ message, threadId, sourceContext = [], shouldBlockExternalEgress = false }) {
    if (message?.role !== "assistant" || typeof threadId !== "string" || !threadId) return null;
    const sources = collectChatPanelSources(message, sourceContext);
    if (!sources.length) return null;
    initializeWebSourceRow(); initializeSourceGroup(); initializeSummaryComponents();
    const rows = sources.map(source => ({ ...source, kind: "web", key: source.url,
      ...(Number.isFinite(source.pubDate) ? { publishedAt: source.pubDate * 1000 } : {}) }));
    const groups = [
      { key: "web", label: "本次资料", showHeading: true, showCount: true, sources: rows.filter(source => !source.prior) },
      { key: "prior-web", label: "此前资料", showHeading: true, showCount: true, sources: rows.filter(source => source.prior) },
    ].filter(group => group.sources.length);
    // Only the original data-driven viewport, groups and web rows are used.
    // The account-bound dr/supplemental source query layer is not mounted.
    return h(SummaryComponents.SourcesSidePanel, {}, ...groups.map(group => h(SourceGroup, {
      key: group.key, conversationId: threadId, group, presentation: "side-panel", isLoading: false,
      children: source => h(WebSourceRow, { key: source.url, source, shouldBlockExternalEgress }),
    })));
  }

  function SourcesPanelHost({ open = false, title = "来源", onClose, children,
    portalContainer, placement = "floating", width = 300 }) {
    const panelRef = React.useRef(null);
    const returnFocus = React.useRef(null);
    const closeRef = React.useRef(onClose);
    closeRef.current = onClose;
    // Snapshot before the original header's ref focuses its close button.
    const openingFocus = React.useMemo(() => open ? globalThis.document?.activeElement : null, [open]);
    React.useEffect(() => {
      if (!open) return;
      returnFocus.current = openingFocus;
      const document = panelRef.current?.ownerDocument ?? globalThis.document;
      const dismiss = event => {
        if (event.key !== "Escape" || event.defaultPrevented || typeof closeRef.current !== "function") return;
        event.preventDefault(); event.stopPropagation(); closeRef.current();
      };
      document?.addEventListener("keydown", dismiss);
      return () => {
        document?.removeEventListener("keydown", dismiss);
        const target = returnFocus.current;
        const focus = document?.activeElement;
        if (target?.isConnected && (focus === document.body || panelRef.current?.contains(focus))) {
          target.focus?.({ preventScroll: true });
        }
        returnFocus.current = null;
      };
    }, [open, openingFocus]);
    initializeSummaryComponents(); initializeEntitySheetHeader();
    return h(SummaryComponents.Root, { shouldShow: open, fillHeight: true, placement, width, portalContainer },
      h(SummaryComponents.Content, { variant: "sources", scrollable: false, className: "h-full",
        "aria-label": title || "来源" },
      h("div", { ref: panelRef, className: "flex h-full min-h-0 flex-col", "data-chatnpd-sources-panel": true },
        h(EntitySheetHeader, { autoFocusClose: open, closeLabel: "关闭来源", isTransparent: false,
          title: h("h2", { className: "truncate text-sm font-semibold", children: title || "来源" }),
          onClose }),
        h("div", { className: "min-h-0 flex-1", children }))));
  }

  function RetryActions({ message, variant, disabled = false, modelOptions = [], currentSelection,
    onRegenerate, onSelectVariant, isCurrent, onError }) {
    const [open, setOpen] = React.useState(false);
    const [feedback, setFeedback] = React.useState("");
    const unavailable = disabled || message?.role !== "assistant" || message.status === "streaming";
    const ids = Array.isArray(variant?.variantIds) ? variant.variantIds : [];
    const index = variant?.activeVariantIndex;
    const hasVariants = typeof onSelectVariant === "function" && ids.length > 1 && Number.isSafeInteger(index)
      && index >= 0 && index < ids.length && ids[index] === message?.id;
    const canRegenerate = typeof onRegenerate === "function";
    const modelRows = [], seenModels = new Set();
    for (const row of Array.isArray(modelOptions) ? modelOptions : []) {
      if (row?.enabled === false || row?.providerEnabled === false || typeof row?.model !== "string" || !row.model.trim()) continue;
      const providerId = row.selection?.providerId ?? row.providerId, modelId = row.selection?.modelId ?? row.id;
      if (typeof providerId !== "string" || !providerId || typeof modelId !== "string" || !modelId
        || row.providerId != null && row.providerId !== providerId || row.id != null && row.id !== modelId) continue;
      const key = JSON.stringify([providerId, modelId]);
      if (seenModels.has(key)) continue;
      seenModels.add(key);
      modelRows.push({ key, model: row.model, providerName: row.providerName,
        selection: { providerId, modelId } });
    }
    const selectionKey = currentSelection ? JSON.stringify([currentSelection.providerId, currentSelection.modelId]) : null;
    const selectedModel = modelRows.find(row => row.key === selectionKey);
    const labelFor = row => modelRows.some(other => other.model === row.model && other.selection.providerId !== row.selection.providerId)
      && typeof row.providerName === "string" && row.providerName ? `${row.model} · ${row.providerName}` : row.model;
    React.useEffect(() => { if (unavailable) setOpen(false); }, [unavailable]);
    if (message?.role !== "assistant" || message.status === "streaming" || !canRegenerate && !hasVariants) return null;
    const invoke = async callback => {
      if (unavailable || isCurrent?.() !== true) { onError?.("当前回复已改变，请返回该回复后操作"); return; }
      try { await callback(); } catch (error) { onError?.(error?.message || "操作未完成，请重试"); }
    };
    return h(React.Fragment, {},
      canRegenerate && h(Dropdown, { open, onOpenChange: next => { if (!unavailable) setOpen(next); },
        disabled: unavailable, side: "top", contentWidth: "panel",
        triggerButton: h(Tooltip, { cloneCustomTrigger: true, tooltipContent: "重试…",
          children: h(Button, { color: "ghost", size: "icon", disabled: unavailable,
            "aria-label": "重新生成回复", children: h(RetryIcon, {}) }) }),
        children: [
          h("form", { key: "feedback", className: "flex items-center", onSubmit: event => {
            event.preventDefault();
            const text = feedback.trim();
            if (!text || unavailable) return;
            void invoke(async () => {
              setOpen(false); setFeedback("");
              await onRegenerate(message.id, selectedModel?.selection, text);
            });
          }, children: [
            h(Menu.Input, { key: "input", name: "contextual-retry-feedback", "aria-label": "要求修改回答",
              placeholder: "要求修改回答", value: feedback, maxLength: 1024 * 1024,
              onChange: event => setFeedback(event.target.value) }),
            h(Button, { key: "submit", color: "ghost", size: "icon", type: "submit",
              disabled: unavailable || !feedback.trim(), "aria-label": "提交修改要求",
              children: h(FeedbackSubmitIcon, {}) }),
          ] }),
          h(Menu.Separator, { key: "feedback-separator" }),
          h(Menu.Item, { key: "retry", disabled: unavailable, onSelect: () => {
            setOpen(false); void invoke(() => onRegenerate(message.id, selectedModel?.selection));
          }, children: [h(Menu.ItemIcon, { key: "icon", children: h(RetryIcon, {}) }), "重新生成",
            selectedModel ? h("span", { key: "model", className: "text-tertiary", children: ` • ${labelFor(selectedModel)}` }) : null] }),
          ...modelRows.filter(row => row.key !== selectionKey).map(row => h(Menu.Item, {
            key: row.key, disabled: unavailable, onSelect: () => {
              setOpen(false); void invoke(() => onRegenerate(message.id, row.selection));
            }, children: [h(Menu.ItemIcon, { key: "icon", children: h(RetryIcon, {}) }), `使用 ${labelFor(row)}`],
          })),
        ] }),
      hasVariants && h("div", { className: "flex items-center gap-0.5 text-xs text-secondary select-none" },
        h(Button, { color: "ghost", size: "icon", disabled: unavailable || index === 0,
          "aria-label": "上一版回复", onClick: () => void invoke(() => onSelectVariant(ids[index - 1])),
          children: h(PreviousIcon, {}) }),
        `${index + 1}/${ids.length}`,
        h(Button, { color: "ghost", size: "icon", disabled: unavailable || index === ids.length - 1,
          "aria-label": "下一版回复", onClick: () => void invoke(() => onSelectVariant(ids[index + 1])),
          children: h(NextIcon, {}) })));
  }

  function Composer({ composerController, conversationId = null, surface = "home", disabled = false, busy = false,
    submitReady = true, queueReady = false, composerLayoutMode = "multiline", callbacks = {}, slots = {}, placeholder = "使用 ChatNPD",
    focusRequestNonce, disableAutoFocus = false, interaction, bodyRef, footerRef, actionsRef }) {
    if (!composerController?.view) throw new Error("Original Chat composer requires its shipped controller");
    const hasVisibleAttachments = slots.hasVisibleAttachments ?? Boolean(slots.attachments);
    const layoutState = useLayout({ composerController, composerLayoutMode, hasVisibleAttachments, isVoiceLayoutActive: false });
    const ready = submitReady && !disabled && (!busy || queueReady);
    const submit = timestamp => {
      if (ready) return callbacks.onSubmit?.(composerController.getText(), timestamp);
    };
    const editor = {
      composerController,
      ariaLabel: placeholder,
      placeholder,
      submitReady: ready,
      isFocusComposerTarget: true,
      allowRemoteImages: false,
      disableAutoFocus,
      focusRequestNonce,
      onSubmit: submit,
      onUserInput: event => callbacks.onChange?.(composerController.getText(), event),
      onMentionActivate: callbacks.onMentionActivate,
      onSuggestionHandler: callbacks.onSuggestionHandler,
    };
    const surfacePlacement = surface === "home" ? { kind: "home", mode: "chat", chromeMode: "standalone" } : { kind: "thread" };
    // Original zXr supplies homeMode and K4n's zoom-aware, isolated layout
    // group here. Shell alone loses that context when switching modes.
    // Preserve the shipped expansion context, resize handling, selection focus,
    // and expanded editor's Enter policy around the same controller and shell.
    return h(ComposerExpansion, { composerController, enabled: !disabled, layout: layoutState.layout },
      h(ComposerTransition, { placement: surfacePlacement }, h(Shell, {
      layoutState,
      editor,
      surfacePlacement,
      inputInert: disabled,
      isInteractionBlocked: disabled,
      interaction,
      bodyRef,
      footerRef,
      actionsRef,
      header: slots.header,
      inputIntegrations: slots.inputIntegrations,
      attachments: slots.attachments,
      attachmentRef: slots.attachmentRef,
      hasVisibleAttachments,
      replyContext: slots.replyContext,
      leadingActions: slots.leadingActions,
      expandedUtilityControls: slots.expandedUtilityControls,
      modelControl: slots.modelControl,
      secondaryActions: slots.secondaryActions,
      expansionControl: h(ComposerExpansionControl, {}),
      primaryAction: slots.primaryAction ?? h(PrimaryAction, { busy, disabled, submitReady: ready, onSubmit: () => submit(), onStop: callbacks.onStop }),
    })));
  }

  function Home({ headline = "今天有什么想法？", composer, conversationContent, conversationId = null, hero, busy = false, ...slots }) {
    if (conversationContent != null) return h("div", {
      // The shipped Hgi caller reserves the header and constrains the content
      // with min-h-0 flex-1. Transcript's h-full needs that remaining-space box.
      className: "min-h-0 flex-1",
      "data-chatnpd-transcript-viewport": true,
      children: h(Transcript, {
      key: conversationId,
      active: true, autoLoadHistory: false, composerFade: true,
      scrollOrigin: "bottom", responseSpacer: null,
      scrollToBottomButton: { isWorking: busy },
      // Transcript already supplies the original Ex width around its footer.
      footer: composer,
      children: conversationContent,
      }),
    });
    return h("div", {
      // Exact original shared-home caller and width classes. jmi itself
      // returns `contents` when it is not showing an enterprise flow.
      className: "group/home-composer-layout relative flex min-h-0 w-full flex-1 flex-col pt-6 max-sm:flex-auto max-sm:shrink-0 sm:pt-0",
      children: h(HomeLayout, {
        ...slots,
        usesSharedHomeComposer: true,
        hero: hero ?? h("div", {
          className: "mx-auto min-w-0 px-panel w-[min(100%,var(--thread-content-max-width))]",
          children: h(Hero, { conversationId, headline, isTemporaryChat: false, leadingAccessory: null }),
        }),
        composer: composer == null ? null : h("div", { className: originalInitial.cWt, children: composer }),
        conversationContent,
      }),
    });
  }

  return Object.freeze({ Composer, Home, Hero, Transcript, RoleHeading, ModeHeader, UserMessage, EditableUserMessage, ReplyActions, RetryActions, SourcesButton, SourcesPanel, SourcesPanelHost, OriginalChatActions, AttachmentAction, PrimaryAction, ModelTrigger, NavigationActions,
    MoreIcon, primitives: originalInitial.Fbn });
}

export const createOriginalChatUi = createOriginalChatUI;
export { MoreIcon };
