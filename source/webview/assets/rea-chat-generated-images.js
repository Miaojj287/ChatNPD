import { GeneratedImageGallery } from "./generated-image-gallery-3c4e79912cb4.js";
import { zVt as ErrorBoundary, VVt as initializeErrorBoundary, PXn as ComposerScope,
  reaOriginalBlobDownload, reaOriginalImageDataBlob } from "./app-initial-feb30b196d11.js";
import { lCt as ScopeProvider } from "./app-shared-2cae01273bae.js";
import { t as ImageLoadingState, n as initializeImageLoadingState } from "./image-loading-state-d2e61c0538a5.js";

export function ChatGeneratedImages({React,message,threadId}) {
  const h=React.createElement;
  const records=message.generatedImages ?? [];
  const pending = message.status === "streaming" && message.activity?.tools?.some(tool=>tool.name==="image_generation_call"&&tool.status==="in_progress");
  if (!records.length && !message.generatedImageError && !pending) return null;
  initializeErrorBoundary();
  if(pending)initializeImageLoadingState();
  const images=records.filter(image=>image.generated===true&&image.localMessageId===message.id&&image.requestId===message.requestId).map(image=>({
    id:image.id,type:"generated-image",status:image.error||!image.dataUrl?"failed":"completed",src:image.dataUrl,previewSrc:image.dataUrl,
    chatGptDisplayTitle:image.name,chatGptMessageId:message.id,width:image.width,height:image.height,
    localSource:image,downloadName:image.name,
  }));
  const download=image=>{
    const source=records.find(record=>record.id===image.id && record.localMessageId===message.id && record.requestId===message.requestId);
    if (!source?.dataUrl) return;
    reaOriginalBlobDownload(reaOriginalImageDataBlob(source.dataUrl),source.name);
  };
  return h("div",{className:"my-3 min-w-0","data-chatnpd-generated-images":message.id},
    pending && !images.some(image=>image.src) ? h(ImageLoadingState,{ariaLabel:"正在生成图片…",generationStartedAtMs:message.activity?.startedAt,isAnimating:true}):null,
    images.some(image=>image.src)?h(ErrorBoundary,{name:"Chat image results",resetKey:images.map(image=>image.id).join(","),
      fallback:h("p",{role:"status",className:"text-sm text-tertiary"},"图片结果暂时无法显示，已保存的原件保留。")},
      h(ScopeProvider,{scope:ComposerScope,value:{kind:"local",clientThreadId:`local:${threadId}`,routeConversationId:null}},h(GeneratedImageGallery,{images:images.filter(image=>image.src),conversationId:threadId,messageId:message.id,turnId:message.requestId,
        layout:"thumbnails",enableCanvas:false,enableImageEditor:false,showEditButton:false,canShareImage:()=>false,
        onImageDownload:download}))) : null,
    records.some(image=>image.error||!image.dataUrl)?h("p",{role:"status",className:"text-sm text-tertiary"},"部分图片原件不可读取，原结果记录保留。") : null,
    message.generatedImageError?h("p",{role:"status",className:"text-sm text-tertiary"},message.generatedImageError):null);
}
