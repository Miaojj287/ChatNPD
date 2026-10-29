/** Draft ownership for the existing voice-settings dictionary component. */
export function createDictationDictionaryEditorState(normalize){
  let draft=null,storedSignature=null,version=0,mounted=true,saveHandler=null,queue=Promise.resolve(),tail=null;
  const signature=words=>JSON.stringify(normalize(words??[]));
  function sync(rendered,stored){draft=rendered;storedSignature=signature(stored);}
  function edit(next){version++;draft=next;return next;}
  function setSaveHandler(handler){saveHandler=handler;}
  function requestSave(value){return saveHandler?.(value);}
  function save(input,words,persist){
    const ownVersion=version,ownDraft=draft,key=JSON.stringify(words);
    let record=tail;
    if(!record||record.signature!==key){
      record={signature:key,promise:null};
      record.promise=queue.then(persist).then(()=>{storedSignature=key;});
      queue=record.promise.catch(()=>{});tail=record;
      record.promise.finally(()=>{if(tail===record)tail=null;}).catch(()=>{});
    }
    return record.promise.then(()=>({
      applicable:mounted&&version===ownVersion&&draft===ownDraft,
      // The new empty row stays available while the user continues typing.
      nextDraft:input.some(word=>word.trim().length===0)?input:null,
    }));
  }
  function unsavedDraft(){
    if(draft==null)return null;
    const key=signature(draft);
    return key!==storedSignature||tail!=null&&key!==tail.signature?draft:null;
  }
  function flush(){mounted=false;const value=unsavedDraft();if(value!=null)return requestSave(value);}
  return {sync,edit,setSaveHandler,requestSave,save,unsavedDraft,flush,setMounted(value){mounted=value;}};
}
