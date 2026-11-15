import * as initial from "./app-initial-feb30b196d11.js";
import * as primary from "./app-primary-7d7313419f84.js";
import { reaOriginalComposerWorkingStatus as ComposerWorkingStatus,
  initializeOriginalComposerWorkingStatus } from "./composer-content-75731baf379a.js";
import { chatComposerInputStatus } from "./rea-chat-composer-status.js";
import MoreIcon from "./more-horizontal-CbAsBQAd-b8a8c4acc9fa.js";
import { t as UserMessage, n as initializeUserMessage,
  reaOriginalUserMessageEditor as UserMessageEditor,
  reaOriginalUserMessageEditorInit as initializeUserMessageEditor } from "./user-message-c555ee9110f1.js";
import { et as AssistantActions, nt as initializeAssistantActions } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { reaOriginalSourcesButton as OriginalSourcesButton, reaOriginalSourcesButtonInit as initializeSourcesButton } from "./chatgpt-conversation-turn-content-2b28a90ef308.js";
import { reaOriginalWebSourceRow as WebSourceRow, reaOriginalWebSourceRowInit as initializeWebSourceRow,
  reaOriginalSourceGroup as SourceGroup, reaOriginalSourceGroupInit as initializeSourceGroup } from "./chatgpt-sources-side-panel-tab-a09af7ba30aa.js";
import { QP as FileSourceIcon, $P as initializeFileSourceIcon } from "./app-shared-2cae01273bae.js";
import PluginSourceIcon from "./lucide-plug-1cabc3251d122b1d.js";
import { t as SummaryComponents, n as initializeSummaryComponents } from "./thread-summary-panel-components-89c22ed84819.js";
import { t as EntitySheetHeader, n as initializeEntitySheetHeader } from "./entity-sheet-header-8febf0497156.js";
import { collectChatPanelSources } from "./rea-chat-citations.js";
import { USE_ORIGINAL_SOURCES_PANEL, projectOriginalReplySources, originalSourceCount, originalButtonSources,
  citedReplyLinks, searchResultSection, createOriginalSourcesViewport } from "./rea-chat-original-sources.js";
import { sourceFileFromThread } from "./rea-chat-source-records.js";
import { FileDetails } from "./rea-chat-attachment-cards.js";
import { ChatOfficePreview } from "./rea-chat-office.js";
import { activeLocalChatId } from "./rea-chat-navigation.js";
import { openLocalChat } from "./rea-chat-navigation.js";
import { ContextSourcePreview } from "./rea-chat-context-source-preview.js";
import { ReadAloudButton, ReplyRating } from "./rea-chat-read-aloud.js";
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
  DG as ThinkLongerIcon,
  $W as WithoutSearchIcon,
  XW as WithSearchIcon,
  fU as PreviousIcon,
  hU as NextIcon,
  jD as EditIcon,
  cU as Chevron,
  qV as FeedbackSubmitIcon,
  OJ as SkillSourceIcon,
  TH as MemorySourceIcon,
  UH as PastChatSourceIcon,
  vx as MoreActionsTrigger,
  yx as initializeMoreActionsTrigger,
  FH as BranchIcon,
  okt as Message,
  dkt as useIntl,
  tkt as initializeIntl,
} from "./app-shared-2cae01273bae.js";
import { n as relativeDayLabel, t as calendarDayDifference, a as initializeTimestamps } from "./timestamps-85bd12c0e1b2.js";
import { PROMPT_EDIT_RULE, USE_ORIGINAL_REGENERATE_MENU, promptEditable, replyUsedWebSearch, thinkLongerEffort } from "./rea-chat-original-reply-rules.js";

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
  initializeOriginalComposerWorkingStatus();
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
      // Original hii: the stop control shows its loading state, and accepts
      // no second click, from Stop until the stream ends.
      disabled: disabled || (busy ? stopping || typeof onStop !== "function" : !submitReady),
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

  function EditableUserMessage({ message, threadId, variant, disabled = false, isCurrent, latestPrompt = false,
    onSubmit, onSelectVariant, onError }) {
    const [editing, setEditing] = React.useState(false);
    const [submitting, setSubmitting] = React.useState(false);
    const container = React.useRef(null), editInput = React.useRef(null), editDraft = React.useRef(null);
    const submittingRef = React.useRef(false);
    const text = typeof message?.text === "string" ? message.text : "";
    const ids = Array.isArray(variant?.variantIds) ? variant.variantIds : [];
    const index = variant?.activeVariantIndex;
    const validMessage = message?.role === "user" && typeof message.id === "string" && typeof threadId === "string" && !!threadId;
    // Original edit gate (rea-chat-original-reply-rules.js promptEditable).
    const canEdit = validMessage && typeof onSubmit === "function" && promptEditable(message, { latestPrompt, rule: PROMPT_EDIT_RULE });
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
      if (locked || !canEdit) return;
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

  // Original eT timestamp label (tT): the reply's update/create time, relative
  // day within this year, otherwise the compact date with year.
  function ReplyTimestampItem({ timeMs }) {
    const intl = useIntl();
    const date = new Date(timeMs), now = new Date();
    let label;
    if (date.getFullYear() !== now.getFullYear()) {
      const parts = Object.fromEntries(intl.formatDateToParts(date, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
        .map(({ type, value }) => [type, value]));
      const values = { month: parts.month, day: parts.day, year: parts.year, hour: parts.hour, minute: parts.minute };
      label = parts.dayPeriod
        ? h(Message, { id: "datetime.compact", defaultMessage: "{month} {day} {year}, {hour}:{minute} {dayPeriod}", values: { ...values, dayPeriod: parts.dayPeriod } })
        : h(Message, { id: "datetime.compact.24h", defaultMessage: "{month} {day} {year}, {hour}:{minute}", values });
    } else {
      const days = calendarDayDifference(now, date);
      const day = days === 0 || days === 1 ? relativeDayLabel(intl, -days)
        : days <= now.getDay() && days > now.getDay() - 7 ? intl.formatDate(date, { weekday: "long" })
          : intl.formatDate(date, { month: "short", day: "numeric" });
      label = h(Message, { id: "conversation-turn.timestamp-label", defaultMessage: "{date}, {time}",
        values: { date: day, time: intl.formatTime(date, { hour: "numeric", minute: "2-digit" }) } });
    }
    return h(Menu.Item, { variant: "label", children: label });
  }

  // Original eT overflow ("更多操作"): timestamp label, 查看来源, 在新聊天中创建分支.
  // Page/project save, favorites and Work-mode branching are account features.
  function ReplyMoreActions({ timeMs = null, onViewSources, onBranch, branchDisabled = false }) {
    const intl = useIntl();
    if (onViewSources == null && onBranch == null) return null;
    const label = intl.formatMessage({ id: "chatgptConversations.messageActions.more", defaultMessage: "More actions",
      description: "Short accessible label and tooltip for the overflow menu beneath a completed ChatGPT assistant response." });
    return h(Dropdown, { side: "top", triggerButton: h(MoreActionsTrigger, { label, size: "xs" }), children: [
      Number.isFinite(timeMs) ? h(ReplyTimestampItem, { key: "time", timeMs }) : null,
      // eT uses the same shipped glyph (TH) for 查看来源.
      onViewSources == null ? null : h(Menu.Item, { key: "sources", leftIcon: h(MemorySourceIcon, {}), onSelect: onViewSources,
        children: h(Message, { id: "chatgptConversations.messageActions.viewSources", defaultMessage: "View sources" }) }),
      onBranch == null ? null : h(Menu.Item, { key: "branch", disabled: branchDisabled, leftIcon: h(BranchIcon, {}), onSelect: () => onBranch(),
        children: h(Message, { id: "chatgptConversations.messageActions.branchInNewChat", defaultMessage: "Branch in new chat" }) }),
    ] });
  }

  // Original ED assembles one uC row: copy, persistent regenerate/version
  // control (yD), overflow menu (eT), trailing sources button (oS).
  function ReplyActions({ threadId = null, message, contentRef, isCurrent, disabled = false, alwaysShowActions = true, onError, onFork, forkDisabled = false,
    variant, modelOptions, currentSelection, busy = false, onRegenerate, onSelectVariant, sourceContext = [], onOpenSources, sentAtMs = null }) {
    initializeIntl(); initializeMoreActionsTrigger(); initializeTimestamps();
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
      // Only the copy control snapshots the body; regenerate, menu and source
      // slots (and their portalled menus) are not copy clicks.
      if (!copyable || !event.currentTarget.contains(event.target) || event.target.closest?.("[data-chatnpd-reply-action]")) return;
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
    const replySources = typeof onOpenSources === "function" ? sourcesForReply(message, sourceContext) : null;
    const panelSources = replySources?.panel ?? [];
    const openSources = title => {
      if (isCurrent?.() !== true) { onError?.("当前回复已改变，请返回该回复后查看来源"); return; }
      onOpenSources({ messageId: message.id, title });
    };
    // _F: the sources button is the trailing action; without it, sources the
    // panel can still list are reachable from the overflow menu.
    const slot = (key, child) => h("span", { key, className: "contents", "data-chatnpd-reply-action": key }, child);
    const sourcesAction = replySources?.count ? h(SourcesButton, { message, sources: replySources.button, sourceCount: replySources.count, isCurrent,
      onOpen: selection => onOpenSources(selection), onError }) : null;
    const viewSources = !sourcesAction && panelSources.length ? () => openSources(undefined) : undefined;
    const timeMs = Number.isFinite(message.completedAt) ? message.completedAt : Number.isFinite(message.createdAt) ? message.createdAt : null;
    return h("div", { className: "contents", "data-markdown-copy": "exclude", onClickCapture: captureCopy },
      h(AssistantActions, {
        alwaysShowActions, tooltipSide: "bottom",
        onFork: fork, forkDisabled, isForking: forking, forkLabel: "从这里新建分支聊天",
        // Enable the original copy control for native-only replies too. Its
        // getters copy the current rendered body, never this fallback label.
        copyText: message.text?.trim() || (copyable ? "回复" : null),
        getCopyText: () => copySnapshot.current?.plainText ?? "",
        getCopyHtml: () => copySnapshot.current?.htmlText ?? null,
        // ED passes the assistant item's sentAtMs into uC's hover timestamp;
        // the caller supplies the reply's completedAt/createdAt.
        sentAtMs: Number.isFinite(sentAtMs) ? sentAtMs : null,
        additionalActions: [slot("rating", h(ReplyRating, { threadId, message, onError })), slot("read-aloud", h(ReadAloudButton, { message, contentRef, onError }))],
        persistentAdditionalActions: [slot("regenerate", h(RetryActions, { message, variant, modelOptions, currentSelection, disabled: busy,
          isCurrent, onRegenerate, onSelectVariant, onError }))],
        overflowActions: fork || viewSources ? slot("more", h(ReplyMoreActions, { timeMs, onViewSources: viewSources, onBranch: fork,
          branchDisabled: forkDisabled || forking })) : undefined,
        trailingActions: sourcesAction ? [slot("sources", sourcesAction)] : undefined,
      }));
  }

  function countedSources(message, sources) {
    const cited = citedReplyLinks(message);
    return sources.filter(source => !source.prior && searchResultSection(source, cited) !== "more");
  }
  // One adapter feeds the panel and the button. Original path: per-turn
  // records (projectOriginalReplySources); the button counts them with _F xF
  // and receives the _Tr web list. Legacy path: the earlier rules.
  function sourcesForReply(message, sourceContext) {
    if (!USE_ORIGINAL_SOURCES_PANEL) {
      const panel = contextSources(message, sourceContext), counted = countedSources(message, panel);
      return { panel, button: counted, count: counted.length };
    }
    const panel = originalReplySources(message, sourceContext);
    return { panel, button: originalButtonSources(panel), count: originalSourceCount(panel) };
  }

  function SourcesButton({ message, sourceContext = [], sources: given, sourceCount: givenCount, isCurrent, disabled = false, onOpen, onError }) {
    if (message?.role !== "assistant" || typeof onOpen !== "function") return null;
    const computed = given == null ? sourcesForReply(message, sourceContext) : null;
    const sources = given ?? computed.button, count = givenCount ?? computed?.count ?? sources.length;
    if (!count) return null;
    initializeSourcesButton();
    return h("div", { className: "contents", inert: disabled || undefined }, h(OriginalSourcesButton, {
      sources,
      sourceCount: Math.max(count, 1),
      onOpen: title => {
        if (disabled || isCurrent?.() !== true) { onError?.("当前回复已改变，请返回该回复后查看来源"); return; }
        onOpen({ messageId: message.id, title });
      },
    }));
  }

  // Unopened search results are "more" (citedReplyLinks/searchResultSection
  // in rea-chat-original-sources.js; original hTr/xF).
  const originalNormalizers = () => {
    originalInitial.Aan(); originalInitial.reaOriginalSkillSourcesInit();
    return { memorySources: originalInitial.Nan, skillSources: originalInitial.reaOriginalSkillSources };
  };
  function contextSources(message, sourceContext) {
    return collectChatPanelSources(message, sourceContext, originalNormalizers());
  }
  function originalReplySources(message, sourceContext) {
    return projectOriginalReplySources(message, sourceContext, originalNormalizers());
  }
  const OriginalSourcesViewport = createOriginalSourcesViewport({ React });

  function SourcesPanel({ message, threadId, sourceContext = [], shouldBlockExternalEgress = false,
    isCurrent = () => activeLocalChatId() === threadId }) {
    const [filePreview, setFilePreview] = React.useState(null), [officePreview, setOfficePreview] = React.useState(false),
      [sourceError, setSourceError] = React.useState(null), [openingFile, setOpeningFile] = React.useState(null), [contextPreview, setContextPreview] = React.useState(null);
    const owner = React.useRef(null); owner.current = { threadId, messageId: message?.id, isCurrent };
    const mounted = React.useRef(false), generation = React.useRef(0);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
    React.useEffect(() => { generation.current++; setFilePreview(null); setOfficePreview(false); setSourceError(null); setOpeningFile(null); setContextPreview(null); }, [threadId,message?.id]);
    const openContext = async (source, navigate = false) => {
      const active = owner.current, current = ++generation.current;
      const valid = () => mounted.current && generation.current === current && owner.current.threadId === active.threadId
        && owner.current.messageId === active.messageId && owner.current.isCurrent?.() === true;
      if (!valid()) return;
      setOpeningFile(source.key); setSourceError(null);
      try {
        let observation = null;
        if (source.localContext) {
          const read = globalThis.electronBridge?.reaChat?.readContextSource;
          if (typeof read !== "function") throw Error("本地来源读取入口尚未加载。");
          observation = await read({ id: active.threadId, replyMessageId: active.messageId, sourceMessageId: source.localMessageId,
            observationIndex: source.observationIndex, sourceKey: source.key });
          if (!valid()) return;
          if (observation.source?.key !== source.key) throw Error("读取结果不属于当前来源。");
        }
        if (navigate) {
          if (!observation?.openTarget) throw Error("原聊天已归档、运行或改变；当时读取的内容仍可在来源中查看。");
          const result = await openLocalChat(observation.openTarget.id, undefined, { focusMessageId: observation.openTarget.messageId });
          if (result === false) throw Error("请先保存或取消当前编辑，再打开原聊天。");
        } else setContextPreview({ source, observation });
      } catch (error) { if (valid()) setSourceError(error.message ?? "来源暂时无法读取，原记录保留。"); }
      finally { if (valid()) setOpeningFile(null); }
    };
    const openFile = async source => {
      const active = owner.current, current = ++generation.current;
      const valid = () => mounted.current && generation.current === current && owner.current.threadId === active.threadId
        && owner.current.messageId === active.messageId && owner.current.isCurrent?.() === true;
      if (!valid()) return;
      setOpeningFile(source.key); setSourceError(null);
      try {
        const read = globalThis.electronBridge?.reaChat?.read;
        if (typeof read !== "function") throw Error("当前聊天的文件读取入口不可用。");
        const thread = await read(active.threadId);
        if (!valid() || thread?.id !== active.threadId) return;
        const file = sourceFileFromThread(thread,source);
        setOfficePreview(false); setFilePreview(file);
      } catch (error) { if (valid()) setSourceError(error.message ?? "文件来源不可读取，原记录保留。"); }
      finally { if (valid()) setOpeningFile(null); }
    };
    if (message?.role !== "assistant" || typeof threadId !== "string" || !threadId) return null;
    initializeWebSourceRow(); initializeSourceGroup(); initializeFileSourceIcon(); initializeSummaryComponents();
    // ChatNPD rows for provided files, local memory/skill reads and executed
    // tools: their open actions (file, Office and context previews) are local.
    const chatRow = source => h(SummaryComponents.SourceDetails, { key: source.key, presentation: "side-panel", label: source.label,
      icon: source.kind === "file-source" ? h(FileSourceIcon,{fileName:source.fileName,mimeType:source.mimeType,size:16})
        : source.kind === "skill" ? h(SkillSourceIcon,{className:"icon-sm"}) : source.kind === "memory" ? h(source.conversationContextType === "past_conversation" ? PastChatSourceIcon : MemorySourceIcon,{className:"icon-sm"}) : h(PluginSourceIcon,{className:"icon-sm"}),
      meta: source.kind === "file-source" ? openingFile === source.key ? "正在读取原文件…" : "提供给聊天的文件"
        : ["memory", "skill"].includes(source.kind) ? openingFile === source.key ? "正在读取来源…" : `${source.prior ? "此前读取 · " : ""}${source.localContext ? source.kind === "skill" ? "已读取的技能" : source.conversationContextType === "past_conversation" ? "已读取的过去聊天" : "已读取的本地记忆" : "服务来源引用"}`
          : `${source.connection} · 已执行工具`,
      onOpen: !openingFile ? source.kind === "file-source" ? () => { void openFile(source); } : ["memory", "skill"].includes(source.kind) ? () => { void openContext(source); } : undefined : undefined });
    const legacyViewport = () => {
      const sources = contextSources(message, sourceContext);
      const cited = citedReplyLinks(message);
      const rows = sources.map(source => ["file-source", "plugin", "memory", "skill"].includes(source.kind) ? source : ({ ...source, kind: "web", key: source.url,
        ...(searchResultSection(source, cited) ? { section: "more" } : {}),
        ...(Number.isFinite(source.pubDate) ? { publishedAt: source.pubDate * 1000 } : {}) }));
      const groups = [
        { key: "memory", label: "记忆与过去聊天", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "memory") },
        { key: "skills", label: "技能", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "skill") },
        { key: "files", label: "提供的文件", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "file-source") },
        { key: "tools", label: "工具来源", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "plugin" && !source.prior) },
        { key: "web", label: "本次资料", showHeading: false, showCount: false, sources: rows.filter(source => source.kind === "web" && !source.prior && source.section !== "more") },
        { key: "more", label: "更多", showHeading: true, showCount: false, sources: rows.filter(source => source.kind === "web" && !source.prior && source.section === "more") },
        { key: "prior-web", label: "此前资料", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "web" && source.prior) },
        { key: "prior-tools", label: "此前工具来源", showHeading: true, showCount: true, sources: rows.filter(source => source.kind === "plugin" && source.prior) },
      ].filter(group => group.sources.length);
      if (!groups.length) return null;
      // Legacy: the original viewport, groups and rows with ChatNPD grouping.
      return h(SummaryComponents.SourcesSidePanel, {}, ...groups.map(group => h(SourceGroup, {
        key: group.key, conversationId: threadId, group, presentation: "side-panel", isLoading: false,
        children: source => source.kind === "web" ? h(WebSourceRow, { key: source.key, source, shouldBlockExternalEgress }) : chatRow(source),
      })));
    };
    // Original path: dr (sources side panel) over this reply's per-turn records.
    const content = USE_ORIGINAL_SOURCES_PANEL
      ? h(OriginalSourcesViewport, { sources: originalReplySources(message, sourceContext), conversationId: threadId, resetKey: message.id,
        shouldBlockExternalEgress, renderRow: chatRow, renderFallback: legacyViewport })
      : legacyViewport();
    if (content == null) return null;
    const jsx = (type,props,key) => h(type,key === undefined ? props : { ...props,key });
    const closeFile = () => { setOfficePreview(false); setFilePreview(null); };
    const viewport = h(React.Fragment, {}, content, sourceError ? h("p",{role:"status",className:"px-4 py-2 text-sm text-danger"},sourceError) : null);
    return h(React.Fragment,{},viewport,contextPreview ? h(ContextSourcePreview, { React, ...contextPreview, onClose: () => setContextPreview(null),
      onOpenPast: () => { void openContext(contextPreview.source, true); } }) : null,filePreview ? officePreview
      ? h(ChatOfficePreview,{React,jsx,jsxs:jsx,file:filePreview,onClose:closeFile})
      : h(FileDetails,{React,jsx,jsxs:jsx,file:filePreview,onClose:closeFile,onOpenOffice:()=>setOfficePreview(true)}) : null);
  }

  function SourcesPanelHost({ open = false, title = "来源", closeLabel = "关闭来源", onClose, children,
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
        h(EntitySheetHeader, { autoFocusClose: open, closeLabel, isTransparent: false,
          title: h("h2", { className: "truncate text-sm font-semibold", children: title || "来源" }),
          onClose }),
        h("div", { className: "min-h-0 flex-1", children }))));
  }

  function RetryActions({ message, variant, disabled = false, modelOptions = [], currentSelection,
    onRegenerate, onSelectVariant, isCurrent, onError }) {
    initializeIntl();
    const intl = useIntl();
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
        reasoningEfforts: Array.isArray(row.reasoningEfforts) ? row.reasoningEfforts : [],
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
    // Original dD, adapted to ChatNPD models: feedback input, Try again • the
    // reply's model, Use <other enabled model>, Think longer (the highest
    // reasoning effort the reply's model lists), Search / Don't search the
    // web (the opposite of what this reply did). Strings are the original
    // intl messages (zh-CN: 要求修改回复, 重试 • 模型, 思考更久, 搜索网页 …).
    function originalMenuItems() {
      const regenerate = (selection, feedbackText, options) => {
        setOpen(false);
        void invoke(() => options ? onRegenerate(message.id, selection, feedbackText, options) : onRegenerate(message.id, selection, feedbackText));
      };
      const feedbackLabel = intl.formatMessage({ id: "chatgptConversations.regenerate.feedback", defaultMessage: "Ask to change response",
        description: "Placeholder and accessible label for the freeform feedback input in the menu beneath a ChatGPT response. Submitting asks ChatGPT to generate a new response reflecting this feedback." });
      const submitLabel = intl.formatMessage({ id: "chatgptConversations.regenerate.submit", defaultMessage: "Submit",
        description: "Accessible label for submitting freeform feedback in the ChatGPT response regeneration menu" });
      const otherModels = modelRows.filter(row => row.key !== selectionKey);
      const effort = selectedModel ? thinkLongerEffort(selectedModel, message) : null;
      const usedWeb = replyUsedWebSearch(message);
      return [
        h("form", { key: "feedback", className: "flex items-center", onSubmit: event => {
          event.preventDefault();
          const text = feedback.trim();
          if (!text || unavailable) return;
          setFeedback("");
          regenerate(selectedModel?.selection, text);
        }, children: [
          h(Menu.Input, { key: "input", name: "contextual-retry-feedback", "aria-label": feedbackLabel,
            placeholder: feedbackLabel, value: feedback, maxLength: 1024 * 1024,
            onChange: event => setFeedback(event.target.value) }),
          h(Button, { key: "submit", color: "ghost", size: "icon", type: "submit",
            disabled: unavailable || !feedback.trim(), "aria-label": submitLabel,
            children: h(FeedbackSubmitIcon, {}) }),
        ] }),
        h(Menu.Separator, { key: "feedback-separator" }),
        h(Menu.Item, { key: "retry", disabled: unavailable, onSelect: () => regenerate(selectedModel?.selection), children: [
          h(Menu.ItemIcon, { key: "icon", children: h(RetryIcon, {}) }),
          selectedModel ? h(Message, { key: "label", id: "chatgptConversations.regenerate.tryAgain", defaultMessage: "Try again<model> • {modelName}</model>",
            values: { modelName: labelFor(selectedModel), model: chunks => h("span", { className: "text-tertiary" }, chunks) } })
            : h(Message, { key: "label", id: "chatgptConversations.regenerate.tryAgainWithoutModel", defaultMessage: "Try again" }),
        ] }),
        ...otherModels.map(row => h(Menu.Item, { key: row.key, disabled: unavailable, onSelect: () => regenerate(row.selection), children: [
          h(Menu.ItemIcon, { key: "icon", children: h(RetryIcon, {}) }),
          h(Message, { key: "label", id: "chatgptConversations.regenerate.useThinking", defaultMessage: "Use {modelLabel}", values: { modelLabel: labelFor(row) } }),
        ] })),
        otherModels.length ? h(Menu.Separator, { key: "models-separator" }) : null,
        effort ? h(Menu.Item, { key: "think-longer", disabled: unavailable, "data-chatnpd-regenerate": "think-longer",
          onSelect: () => regenerate(selectedModel.selection, undefined, { effort }), children: [
            h(Menu.ItemIcon, { key: "icon", children: h(ThinkLongerIcon, {}) }),
            h(Message, { key: "label", id: "chatgptConversations.regenerate.thinkLonger", defaultMessage: "Think longer" }),
          ] }) : null,
        h(Menu.Item, { key: "web-search", disabled: unavailable, "data-chatnpd-regenerate": usedWeb ? "without-search" : "with-search",
          onSelect: () => regenerate(selectedModel?.selection, undefined, { webSearch: !usedWeb }), children: [
            h(Menu.ItemIcon, { key: "icon", children: usedWeb ? h(WithoutSearchIcon, {}) : h(WithSearchIcon, {}) }),
            usedWeb ? h(Message, { key: "label", id: "chatgptConversations.regenerate.withoutSearch", defaultMessage: "Don't search the web" })
              : h(Message, { key: "label", id: "chatgptConversations.regenerate.withSearch", defaultMessage: "Search the web" }),
          ] }),
      ];
    }
    return h(React.Fragment, {},
      canRegenerate && h(Dropdown, { open, onOpenChange: next => { if (!unavailable) setOpen(next); },
        disabled: unavailable, side: "top", contentWidth: "panel",
        triggerButton: h(Tooltip, { cloneCustomTrigger: true, tooltipContent: "重试…",
          children: h(Button, { color: "ghost", size: "icon", disabled: unavailable,
            "aria-label": "重新生成回复", children: h(RetryIcon, {}) }) }),
        children: USE_ORIGINAL_REGENERATE_MENU ? originalMenuItems() : [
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

  function Composer({ composerController, conversationId = null, message = null, surface = "home", disabled = false, busy = false,
    submitReady = true, queueReady = false, composerLayoutMode = "multiline", callbacks = {}, slots = {}, placeholder = "使用 ChatNPD",
    focusRequestNonce, disableAutoFocus = false, interaction, bodyRef, footerRef, actionsRef }) {
    if (!composerController?.view) throw new Error("Original Chat composer requires its shipped controller");
    const hasVisibleAttachments = slots.hasVisibleAttachments ?? Boolean(slots.attachments);
    const layoutState = useLayout({ composerController, composerLayoutMode, hasVisibleAttachments, isVoiceLayoutActive: false });
    const { floatingComposerPresentation } = React.useContext(originalInitial.Gbn);
    const inputStatus = chatComposerInputStatus(message, { placeholder, compact: floatingComposerPresentation?.isCompact === true });
    const ready = submitReady && !disabled && (!busy || queueReady);
    const submit = timestamp => {
      if (ready) return callbacks.onSubmit?.(composerController.getText(), timestamp);
    };
    const editor = {
      composerController,
      ariaLabel: placeholder,
      placeholder: inputStatus.placeholder,
      workingStartedAtMs: inputStatus.workingStartedAtMs,
      placeholderContent: inputStatus.showProgress ? h(ComposerWorkingStatus, {
        startedAtMs: inputStatus.workingStartedAtMs, heading: inputStatus.heading,
      }) : null,
      accessibleStatus: inputStatus.showProgress ? inputStatus.heading ?? "正在思考…" : null,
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

  function Home({ headline = "今天有什么想法？", composer, conversationContent, conversationId = null, hero, busy = false, isTemporaryChat = false, ...slots }) {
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
          children: h(Hero, { conversationId, headline, isTemporaryChat, leadingAccessory: null }),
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
