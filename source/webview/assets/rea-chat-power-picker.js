import { YNt as jsxRuntime, XVt as reactRuntime, GN as Menu, XN as initializeMenu, hD as Banner, gD as initializeBanner, tkt as initializeIntl, dkt as useIntl, qSt as useNavigate, Bst as scopeAtom, rCt as useScope, Oit as toastAtom } from "./app-shared-2cae01273bae.js";
import { reaOriginalModelPowerPicker as OriginalPicker, reaOriginalModelPowerPickerInit as initializePicker } from "./app-primary-7d7313419f84.js";
import { ModelMenuEntry } from "./rea-model-settings.js";
import { currentReasoning, reasoningLevels, REASONING_LEVELS } from "./rea-model-reasoning.js";
import { findChatModel } from "./rea-chat-provider-catalog.js";
// 26.1103 threadProviderBlock / localConversation.modelUnavailable mapped to
// ChatNPD connections: a removed connection is "no longer configured"; a removed
// or disabled model (or disabled connection) is "This model isn't available".
// ChatNPD has no single current provider or organization policy source, so the
// original mismatch and policy variants have no equivalent here.
export function chatThreadModelBlock(catalog, selection, messages = []) {
  if (!catalog || !selection || findChatModel(catalog, selection)) return null;
  const resolved = catalog.selectionAliases?.[`${selection.providerId}/${selection.modelId}`] ?? selection;
  const provider = catalog.providers?.find(row => row.id === resolved.providerId);
  if (provider) return { type: "modelUnavailable", provider: provider.name };
  const known = [...(messages ?? [])].reverse().find(message => message?.modelSelection?.providerId === resolved.providerId && message.providerName)?.providerName;
  return { type: "modelProviderNotConfigured", provider: known || resolved.providerId };
}
export function ChatThreadProviderBlock({ catalog, selection, messages, onChooseModel, chooseDisabled = false }) {
  initializeIntl(); initializeBanner();
  const J = jsxRuntime(), intl = useIntl(), navigate = useNavigate(), block = chatThreadModelBlock(catalog, selection, messages);
  if (!block) return null;
  if (block.type === "modelProviderNotConfigured") return J.jsx(Banner, { role: "alert", stackOnNarrow: true,
    title: intl.formatMessage({ id: "threadProviderBlock.unavailable.title", defaultMessage: "Model provider unavailable", description: "Title when a saved chat's model provider has been removed from configuration" }),
    content: intl.formatMessage({ id: "threadProviderBlock.unavailable.description", defaultMessage: "This chat uses {provider}, which is no longer configured. Restore this provider’s configuration to continue.", description: "Explains that a saved chat cannot continue until its removed model provider is configured again on the selected host; provider is its display name, falling back to its identifier when unavailable" }, { provider: block.provider }),
    primaryCtaText: intl.formatMessage({ id: "threadProviderBlock.openSettings", defaultMessage: "Open provider settings", description: "Open model provider configuration on the host that owns this chat" }),
    onPrimaryCtaClick: () => navigate("/settings/models", { state: { returnToPreviousHistoryEntry: true } }) });
  return J.jsx(Banner, { role: "alert", stackOnNarrow: true,
    content: intl.formatMessage({ id: "localConversation.modelUnavailable.message", defaultMessage: "This model isn’t available", description: "Error shown when the model provider rejects the model selected for this turn." }),
    primaryCtaText: intl.formatMessage({ id: "localConversation.modelUnavailable.chooseModel", defaultMessage: "Choose another model", description: "Button that opens the model list for the conversation where the selected model was rejected." }),
    isPrimaryCtaDisabled: chooseDisabled || typeof onChooseModel !== "function", onPrimaryCtaClick: () => onChooseModel?.() });
}
export function ChatPowerPicker({ catalog, selection, effort, disabled, onSelectModel, onSelectEffort, open: controlledOpen, onOpenChange, pendingImageCount = 0 }) {
  initializePicker(); initializeMenu(); initializeIntl(); const J=jsxRuntime(), React=reactRuntime(), intl=useIntl(), scope=useScope(scopeAtom), [openState,setOpenState]=React.useState(false), [view,setView]=React.useState("simple");
  const open=controlledOpen??openState, setOpen=value=>{setOpenState(value);onOpenChange?.(value);};
  const model=findChatModel(catalog,selection), chosen=currentReasoning(model,effort), rows=catalog?.enabledModels??[];
  const emptyLabel=catalog&&selection&&!model?intl.formatMessage({id:"composer.intelligenceDropdown.modelUnavailable",defaultMessage:"Model unavailable",description:"Label for the disabled model and reasoning control when the chat could not be reopened"}):"请选择模型";
  const modelKey=row=>`${row.providerId}/${row.id}`, selectedKey=model?`${model.selection.providerId}/${model.id}`:"";
  const name=row=>row.displayName||row.model,manyProviders=new Set(rows.map(row=>row.providerId)).size>1;
  const label=row=>rows.some(other=>other.providerId!==row.providerId&&name(other)===name(row))?`${name(row)} · ${row.providerName}`:name(row);
  const powers=reasoningLevels(model).map((row,index)=>({id:`${selectedKey}:${row.value}`,model:selectedKey,modelLabel:model?name(model):"请选择模型",reasoningEffort:row.value,powerSettingIndex:index,isLocked:false,labels:{effort:row.label,model:model?name(model):undefined}}));
  const selected=powers.find(row=>row.reasoningEffort===chosen)??null;
  const candidate=selected??{id:selectedKey,model:selectedKey,modelLabel:model?name(model):emptyLabel,reasoningEffort:"medium"};
  const choose=entry=>{if(!entry||!powers.some(row=>row.id===entry.id))return;onSelectEffort?.(entry.reasoningEffort)};
  const options=rows.map(row=>({id:modelKey(row),label:name(row),subText:manyProviders?row.providerName:undefined,selected:modelKey(row)===selectedKey,disabled:false,onSelect:()=>{if(pendingImageCount>0&&row.supportsImages!==true&&modelKey(row)!==selectedKey){scope.get(toastAtom).warning(intl.formatMessage({id:"composer.unifiedModelPicker.switchWithAttachments",defaultMessage:"Send or remove your attachments before switching",description:"Warning after choosing a different composer or changing between Local and Cloud when the destination cannot accept the current attachments."}));return;}onSelectModel?.(row.selection);setOpen(false)}}));
  return J.jsx(OriginalPicker,{open,onOpenChange:setOpen,menuView:view,onToggleMenuView:()=>setView(value=>value==="simple"?"advanced":"simple"),disabled,
    triggerConfig:{"aria-label":"选择模型与推理强度",selectedLabel:J.jsxs("span",{className:"flex min-w-0 items-center gap-1",children:[J.jsx("span",{className:"truncate",children:model?label(model):emptyLabel}),chosen?J.jsx("span",{className:"text-secondary text-xs",children:REASONING_LEVELS.find(row=>row.value===chosen)?.label}):null]}),openLabel:"选择推理强度"},
    selectedLabelCandidate:candidate,selectedPowerSelection:selected,powerSelections:powers,modelListConfig:{options},modelSelectionDisabled:false,powerSelectionDisabled:disabled||!powers.length,
    selectedServiceTier:null,serviceTierOptions:[],onCommitPower:entry=>{choose(entry);setOpen(false)},onSelectPower:choose,onConfirmCurrentSelection:()=>setOpen(false),onSelectComplete:()=>setOpen(false),
    menuFooter:J.jsx(ModelMenuEntry,{Item:Menu.Item,closeMenu:setOpen})});
}
