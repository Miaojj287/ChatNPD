import { YNt as jsxRuntime, XVt as reactRuntime, GN as Menu, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { reaOriginalModelPowerPicker as OriginalPicker, reaOriginalModelPowerPickerInit as initializePicker } from "./app-primary-7d7313419f84.js";
import { ModelMenuEntry } from "./rea-model-settings.js";
import { currentReasoning, reasoningLevels, REASONING_LEVELS } from "./rea-model-reasoning.js";
import { findChatModel } from "./rea-chat-provider-catalog.js";
export function ChatPowerPicker({ catalog, selection, effort, disabled, onSelectModel, onSelectEffort }) {
  initializePicker(); initializeMenu(); const J=jsxRuntime(), React=reactRuntime(), [open,setOpen]=React.useState(false), [view,setView]=React.useState("simple");
  const model=findChatModel(catalog,selection), chosen=currentReasoning(model,effort), rows=catalog?.enabledModels??[];
  const modelKey=row=>`${row.providerId}/${row.id}`, selectedKey=model?`${model.selection.providerId}/${model.id}`:"";
  const label=row=>rows.some(other=>other.providerId!==row.providerId&&other.model===row.model)?`${row.model} · ${row.providerName}`:row.model;
  const powers=reasoningLevels(model).map((row,index)=>({id:`${selectedKey}:${row.value}`,model:selectedKey,modelLabel:model?.model??"请选择模型",reasoningEffort:row.value,powerSettingIndex:index,isLocked:false,labels:{effort:row.label,model:model?.model}}));
  const selected=powers.find(row=>row.reasoningEffort===chosen)??null;
  const candidate=selected??{id:selectedKey,model:selectedKey,modelLabel:model?.model??"请选择模型",reasoningEffort:"medium"};
  const choose=entry=>{if(!entry||!powers.some(row=>row.id===entry.id))return;onSelectEffort?.(entry.reasoningEffort)};
  const options=rows.map(row=>({id:modelKey(row),label:label(row),selected:modelKey(row)===selectedKey,disabled:false,onSelect:()=>{onSelectModel?.(row.selection);setOpen(false)}}));
  return J.jsx(OriginalPicker,{open,onOpenChange:setOpen,menuView:view,onToggleMenuView:()=>setView(value=>value==="simple"?"advanced":"simple"),disabled,
    triggerConfig:{"aria-label":"选择模型与推理强度",selectedLabel:J.jsxs("span",{className:"flex min-w-0 items-center gap-1",children:[J.jsx("span",{className:"truncate",children:model?label(model):"请选择模型"}),chosen?J.jsx("span",{className:"text-secondary text-xs",children:REASONING_LEVELS.find(row=>row.value===chosen)?.label}):null]}),openLabel:"选择推理强度"},
    selectedLabelCandidate:candidate,selectedPowerSelection:selected,powerSelections:powers,modelListConfig:{options},modelSelectionDisabled:false,powerSelectionDisabled:disabled||!powers.length,
    selectedServiceTier:null,serviceTierOptions:[],onCommitPower:entry=>{choose(entry);setOpen(false)},onSelectPower:choose,onConfirmCurrentSelection:()=>setOpen(false),onSelectComplete:()=>setOpen(false),
    menuFooter:J.jsx(ModelMenuEntry,{Item:Menu.Item,closeMenu:setOpen})});
}
