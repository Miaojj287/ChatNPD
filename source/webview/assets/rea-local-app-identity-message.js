import {okt as OriginalMessage,YNt as jsxRuntime,tkt as initializeIntl} from "./app-shared-2cae01273bae.js";

/** These messages name the application displaying local controls and recovery. */
export const LOCAL_APP_IDENTITY_MESSAGE_IDS=Object.freeze([
  "settings.appearance.uiFontSize.description",
  "settings.agent.permissionsMode.fullAccess.confirm.body",
  "settings.general.appearance.dockIcon.chatGPT.ariaLabel",
  "appServerCrash.recoveryTitle",
  "appServerCrash.configurationRecoveryDescription",
  "appServerCrash.recoveryDescription",
]);
const ids=new Set(LOCAL_APP_IDENTITY_MESSAGE_IDS);
export function localAppIdentityChunks(chunks,id){
  if(!ids.has(id))return chunks;
  const replace=chunk=>typeof chunk==="string"?chunk.replace(/\bChatGPT\b/g,"ChatNPD"):chunk;
  return Array.isArray(chunks)?chunks.map(replace):replace(chunks);
}
const hasValues=values=>values!=null&&Object.keys(values).length>0;
export function formatLocalAppIdentityMessage(intl,descriptor,values){
  const result=intl.formatMessage(descriptor,values);
  return hasValues(values)?result:localAppIdentityChunks(result,descriptor?.id);
}
export function LocalAppIdentityMessage(props){
  initializeIntl();
  if(!ids.has(props.id)||hasValues(props.values)||props.children!=null)return jsxRuntime().jsx(OriginalMessage,props);
  return jsxRuntime().jsx(OriginalMessage,{...props,children:chunks=>localAppIdentityChunks(chunks,props.id)});
}
