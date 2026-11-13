import { t as DocumentCard, n as initializeDocumentCard } from "./document-card-1b41a8e24ebd.js";
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter,
  AN as initializeDialogBody } from "./app-shared-2cae01273bae.js";
import { reaOriginalBlobDownload, reaOriginalImageDataBlob, CC as OriginalMarkdownMedia, TC as initializeMarkdownMedia,
  reaOriginalFileReferenceLink as OriginalFileLink, reaOriginalFileReferenceLinkInit as initializeFileLink } from "./app-initial-feb30b196d11.js";
import { OFFICE_MIME, ChatOfficePreview } from "./rea-chat-office.js";
import { ChatOutputDocumentAction } from "./rea-chat-output-document-edit.js";

// Media outputs use the original markdown media component (image viewer,
// custom video player, audio player) on a local path with the file's own name.
const MEDIA_PATTERNS={image:/\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/i,video:/\.(mp4|webm|ogv)$/i,audio:/\.(aac|flac|m4a|mp3|mp4a|oga|ogg|opus|wav)$/i};
export function outputMediaKind(name){for(const [kind,pattern] of Object.entries(MEDIA_PATTERNS))if(pattern.test(String(name??"")))return kind;return null;}
function mediaDownloadLabel(kind,name){const ext=(/\.([a-z0-9]+)$/i.exec(name)?.[1]??"").toUpperCase();return kind==="image"?"下载图片":kind==="video"?`下载 ${ext} 视频`:`下载 ${ext} 音频`;}
// Every output file renders like an original markdown local-file reference:
// media inline through oes, then the original file link (type icon, opens
// the original viewer or side panel: WorkbookPanel, DocxPreviewPanel,
// PdfPreviewPanel, NotebookPreviewPanel, presentation …, context menu with
// open with / save as / copy path / reveal in Finder).
function ChatOutputFile({React,file,threadId,message,api,fallback,extra}){
  const h=React.createElement,kind=outputMediaKind(file.name),[src,setSrc]=React.useState(null),[error,setError]=React.useState("");
  React.useEffect(()=>{let active=true;setSrc(null);setError("");
    api.outputFileMedia({id:threadId,messageId:message.id,fileId:file.id,sha256:file.sha256}).then(value=>{if(active)setSrc(value?.path??null);}).catch(e=>{if(active)setError(e.message??"回复文件暂不可读取");});
    return()=>{active=false;};},[threadId,message.id,file.id,file.sha256]);
  if(error)return fallback;
  if(!src)return null;
  initializeMarkdownMedia();initializeFileLink();
  return h("div",{className:"my-2 flex min-w-0 flex-col items-start gap-2","data-chatnpd-output-file":kind??"file"},
    kind?h(OriginalMarkdownMedia,{src,alt:file.name,title:file.name,hostId:"local",allowPlayableMedia:true,allowWide:true,downloadFileName:file.name}):null,
    h("div",{className:"flex min-w-0 items-center gap-2"},
      h(OriginalFileLink,{reference:{path:src},cwd:src.replace(/\/[^/]*$/,""),label:kind?mediaDownloadLabel(kind,file.name):file.name,tooltipText:file.name,hostId:"local",openInSidePanel:true}),
      extra??null));
}
const sizeLabel=bytes=>bytes>=1024*1024?`${(bytes/(1024*1024)).toFixed(1)} MiB`:`${(bytes/1024).toFixed(1)} KiB`;
function readableText(file){
  if(file.kind!=="text")return null;
  const data=Uint8Array.from(atob(file.dataUrl.split(",",2)[1]),char=>char.charCodeAt(0));
  let encoding="utf-8",offset=0;
  if(data[0]===255&&data[1]===254){encoding="utf-16le";offset=2;}
  else if(data[0]===254&&data[1]===255){encoding="utf-16be";offset=2;}
  try{const text=new TextDecoder(encoding,{fatal:true}).decode(data.subarray(offset));
    if(text.includes("\0")||/[\x01-\x08\x0b\x0e-\x1f]/.test(text))return null;
    return {text:text.slice(0,200000),excerpt:text.length>200000};
  }catch{return null;}
}

export function ChatOutputFiles({React,message,threadId,api,isCurrent,branchRevision=0,onDocumentSaved}){
  // Files the reply already embeds as ![…](…/name) or […](…/name) are shown
  // in place by the original markdown components; list only the rest.
  const embedded=name=>typeof message.text==="string"&&message.text.includes(`/${name})`);
  const h=React.createElement,files=(message.outputFiles??[]).filter(file=>file.threadId===threadId
    &&file.localMessageId===message.id&&file.requestId===message.requestId&&!embedded(file.name));
  const [preview,setPreview]=React.useState(null),[busy,setBusy]=React.useState(null),[error,setError]=React.useState("");
  const mounted=React.useRef(false),generation=React.useRef(0);
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;};},[]);
  React.useEffect(()=>{generation.current++;setPreview(null);setBusy(null);setError("");},[threadId,message.id]);
  if(!files.length&&!message.outputFileWarnings?.length)return null;
  initializeDocumentCard();initializeButton();initializeButtonStyles();initializeDialogShell();initializeDialogBody();
  const current=file=>mounted.current&&isCurrent?.(file)===true;
  async function open(file,download=false){
    if(busy||!current(file))return;
    const token=++generation.current;setBusy(file.id);setError("");
    try{
      const raw=await api.outputFile({id:threadId,messageId:message.id,fileId:file.id,sha256:file.sha256});
      if(!current(file)||token!==generation.current)return;
      if(raw.id!==file.id||raw.sha256!==file.sha256||raw.requestId!==message.requestId||typeof raw.dataUrl!=="string")throw Error("文件结果已变化，原件未打开");
      if(download)reaOriginalBlobDownload(reaOriginalImageDataBlob(raw.dataUrl),raw.name);
      else setPreview(raw);
    }catch(e){if(mounted.current&&token===generation.current)setError(e.message??"回复文件暂不可读取，原结果记录保留。");}
    finally{if(mounted.current&&token===generation.current)setBusy(null);}
  }
  const close=()=>setPreview(null),text=preview?readableText(preview):null;
  return h(React.Fragment,null,
    h("div",{className:"min-w-0","data-chatnpd-output-files":message.id},...files.map(file=>h(ChatOutputFile,{key:file.id,React,file,threadId,message,api,
      extra:OFFICE_MIME[file.kind]?h(ChatOutputDocumentAction,{React,threadId,message,file,api,isCurrent,branchRevision,onSaved:onDocumentSaved,disabled:busy!=null}):null,
      fallback:h(DocumentCard,{key:file.id,title:file.name,
      actions:h("div",{className:"flex shrink-0 items-center gap-2"},
        h(Button,{color:"secondary",disabled:busy!=null,onClick:()=>void open(file),"aria-label":`查看文件 ${file.name}`,children:busy===file.id?"读取中…":"查看"}),
        h(Button,{color:"secondary",disabled:busy!=null,onClick:()=>void open(file,true),"aria-label":`保存原件 ${file.name}`,children:"保存"}),
        h(ChatOutputDocumentAction,{React,threadId,message,file,api,isCurrent,branchRevision,onSaved:onDocumentSaved,disabled:busy!=null})),
      children:h("p",{className:"px-4 pb-4 text-sm text-secondary"},
        `${OFFICE_MIME[file.kind]?file.kind.toUpperCase():file.kind==="pdf"?"PDF":"文件"} · ${sizeLabel(file.bytes)} · 工具已返回原件`),
    })})),error?h("p",{role:"status",className:"text-sm text-danger"},error):null,
      ...(message.outputFileWarnings??[]).map((warning,index)=>h("p",{key:index,role:"status",className:"text-sm text-tertiary"},warning))),
    preview&&OFFICE_MIME[preview.kind]?h(ChatOfficePreview,{React,jsx:h,jsxs:h,file:preview,onClose:close}):preview?h(DialogShell,{title:preview.name,
      subtitle:`${sizeLabel(preview.bytes)} · 工具返回的原件`,size:"wide",onClose:close,
      footer:h(DialogFooter,{expandSingleButton:false,children:[
        h(Button,{key:"save",color:"secondary",onClick:()=>{if(current(preview))reaOriginalBlobDownload(reaOriginalImageDataBlob(preview.dataUrl),preview.name);},children:"保存原件"}),
        h(Button,{key:"close",color:"ghost",onClick:close,children:"关闭"}),
      ]}),children:h("div",{className:"min-h-0 min-w-0","data-chatnpd-output-file-preview":preview.id},
        text?h("pre",{className:"max-h-96 overflow-auto whitespace-pre-wrap break-words text-size-chat text-default select-text"},text.text)
          :h("p",{className:"text-sm text-secondary"},"已保留文件原件。此格式暂未提供页面预览，可以保存后用对应应用打开。"),
        text?.excerpt?h("p",{className:"text-xs text-tertiary"},"预览为前200,000字符；保存仍是完整原件。"):null,
      )}):null,
  );
}
