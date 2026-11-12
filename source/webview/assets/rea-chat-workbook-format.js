import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles,
  GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";

const FORMATS = new Map([[0,"General"],[1,"0"],[2,"0.00"],[3,"#,##0"],[4,"#,##0.00"],[9,"0%"],[10,"0.00%"]]);
const address = value => {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value ?? "");
  if (!match) return null;
  let column = 0; for (const char of match[1]) column = column * 26 + char.charCodeAt(0) - 64;
  const row = Number(match[2]); return row <= 1048576 && column <= 16384 ? {row,column} : null;
};

/** Review a literal existing rectangular range; no cells are synthesized. */
export function workbookNumberFormatEdit(model, { sheetPart, startCell, endCell, numberFormatId }) {
  const cap = model?.workbookFormatting;
  if (model?.kind !== "xlsx" || cap?.version !== 1 || cap.status !== "available"
    || cap.maxRangeCells !== 128 || cap.maxEdits !== 16 || !FORMATS.has(numberFormatId)
    || !cap.formats.some(format => format.id === numberFormatId && format.code === FORMATS.get(numberFormatId))) throw Error("当前工作簿的数字格式目录无法核对");
  const sheet = cap.sheets.find(sheet => sheet.part === sheetPart), first = address(startCell), last = address(endCell);
  if (!sheet || !first || !last) throw Error("请选择同一工作表已有的起止单元格");
  const r1 = Math.min(first.row,last.row), r2 = Math.max(first.row,last.row), c1 = Math.min(first.column,last.column), c2 = Math.max(first.column,last.column);
  const count = (r2-r1+1)*(c2-c1+1);
  if (count > cap.maxRangeCells) throw Error("范围最多128个已有单元格");
  const rows = model.fields.filter(field => field.part === sheetPart && field.numberFormat?.available === true && sheet.fieldIds.includes(field.id));
  const selected = rows.filter(field => { const at = address(field.numberFormat.cell); return at && r1<=at.row && at.row<=r2 && c1<=at.column && at.column<=c2; });
  if (selected.length !== count) throw Error("范围必须全部是已有普通数值或公式；合并、保护、条件格式、缺失及特殊区域保持只读");
  return { edit: {range:{sheetPart,startCell,endCell},numberFormatId}, count, fieldIds:selected.map(field=>field.id),
    label:sheet.label+" · "+startCell+(startCell===endCell?"":":"+endCell) };
}

/** The existing Office editor owns dirty state and the version submission.
 * These are the same original Dropdown/Menu/Button controls, with actual
 * model-backed ranges and no replacement spreadsheet canvas. */
export function createWorkbookNumberFormatControls({ React }) {
  const h = React.createElement;
  return function WorkbookNumberFormatControls({ model, selectedField, editing, disabled, pendingCount, onPrepare, onClear }) {
    initializeButton(); initializeButtonStyles(); initializeMenu();
    const cap=model?.workbookFormatting;
    const eligible=model.fields.filter(field=>field.part===selectedField?.part&&field.numberFormat?.available===true);
    const first=eligible[0]?.numberFormat.cell;
    const [start,setStart]=React.useState(selectedField?.numberFormat?.available?selectedField.numberFormat.cell:first),
      [end,setEnd]=React.useState(selectedField?.numberFormat?.available?selectedField.numberFormat.cell:first),
      [format,setFormat]=React.useState(FORMATS.has(selectedField?.numberFormat?.numberFormatId)?selectedField.numberFormat.numberFormatId:2),
      [opened,setOpened]=React.useState(null),[error,setError]=React.useState("");
    if(cap?.status!=="available"||!eligible.length) return cap?.status==="unavailable"?h("p",{className:"text-xs text-tertiary"},cap.reason):null;
    const choices=eligible.map(field=>({id:field.numberFormat.cell,label:field.label}));
    const startCell=choices.some(row=>row.id===start)?start:first,endCell=choices.some(row=>row.id===end)?end:first;
    let reviewed=null,problem="";
    try{reviewed=workbookNumberFormatEdit(model,{sheetPart:selectedField.part,startCell,endCell,numberFormatId:format});}catch(failure){problem=failure.message;}
    const dropdown=(key,label,value,rows,set)=>h(Dropdown,{open:opened===key,onOpenChange:open=>setOpened(open?key:null),disabled,contentWidth:"menuBounded",
      triggerButton:h(Button,{color:"secondary",disabled,"aria-label":label,children:rows.find(row=>row.id===value)?.label??label}),
      children:h(Menu.RadioGroup,{value:String(value),children:rows.map(row=>h(Menu.RadioItem,{key:String(row.id),value:String(row.id),onSelect:()=>{set(row.id);setOpened(null);setError("");},children:row.label}))})});
    return h("div",{className:"flex min-w-0 flex-col gap-2","data-chatnpd-workbook-number-format":selectedField.part},
      h("p",{className:"text-xs text-tertiary"},"已有数字格式："+(selectedField.numberFormat?.code??"此单元格格式未声明")),
      editing?h(React.Fragment,null,
        h("div",{className:"flex flex-wrap items-center gap-2"},dropdown("start","数字格式范围起点",startCell,choices,setStart),dropdown("end","数字格式范围终点",endCell,choices,setEnd),
          dropdown("format","选择数字显示格式",format,cap.formats.map(format=>({id:format.id,label:format.label})),setFormat)),
        reviewed?h("p",{className:"text-xs text-tertiary"},reviewed.label+" · "+reviewed.count+"个已有单元格；只改数字显示格式，原值与其它样式保持。")
          :h("p",{className:"text-xs text-tertiary",role:"status"},problem),
        h("div",{className:"flex items-center gap-2"},h(Button,{color:"secondary",disabled:disabled||!reviewed||pendingCount>=16,"aria-label":"准备数字格式修改",onClick:()=>{
          try{onPrepare(workbookNumberFormatEdit(model,{sheetPart:selectedField.part,startCell,endCell,numberFormatId:format}).edit);setError("");}catch(failure){setError(failure.message);}},children:"准备格式修改"}),
          pendingCount?h(Button,{color:"secondary",disabled,onClick:()=>{onClear();setError("");},children:"撤销本次格式"}):null),
        pendingCount?h("p",{className:"text-xs text-tertiary",role:"status"},"已准备"+pendingCount+"项数字格式修改，保存新版本后写入。") :null,
        error?h("p",{className:"text-sm text-danger",role:"alert"},error):null):null);
  };
}
