/** Independent read-only query used by the three original dictation capabilities. */
export const LOCAL_DICTATION_CAPABILITY_QUERY_KEY=Object.freeze(["chatnpd","dictation","local-audio-capability"]);
const queryClients=new Set();
export function invalidateLocalDictationCapability(){return Promise.all([...queryClients].map(client=>client.invalidateQueries({queryKey:LOCAL_DICTATION_CAPABILITY_QUERY_KEY})));}
const localNames=new Set(["dictation.global","dictation.composer","dictation.chatgpt"]);
export function isLocalDictationCapability(name){return localNames.has(name);}
export function localDictationCapabilityQueryOptions(bridge=globalThis.window?.electronBridge?.reaDictationAudio,queryClient){
  if(queryClient)queryClients.add(queryClient);
  return {queryKey:LOCAL_DICTATION_CAPABILITY_QUERY_KEY,enabled:typeof bridge?.status==="function",retry:false,staleTime:5000,
    refetchInterval:false,refetchOnMount:"always",refetchOnWindowFocus:true,
    queryFn:async()=>{
      if(typeof bridge?.status!=="function")return{localAudioAvailable:false};
      const value=await bridge.status();
      return {...value,localAudioAvailable:value?.localAudioAvailable===true};
    }};
}
