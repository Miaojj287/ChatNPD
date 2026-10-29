import {prepareLocalAudio,releaseLocalAudio,supportsLocalAudioTranscription} from "./rea-dictation-blob.js";

const captures=new WeakMap(),nativeReservations=new WeakSet();
export function isOriginalDictationAudio(request){return request!=null && nativeReservations.has(request);}
export function getOriginalDictationAudio(analytics){return analytics && captures.get(analytics);}

/** Reserve the shared engine while an original composer/pet captures its audio. */
export async function prepareOriginalDictationCapture(capture,analytics) {
  if(!supportsLocalAudioTranscription())return null;
  const request=await prepareLocalAudio(analytics.attemptId);
  capture.options.reaLocalAudio=request;captures.set(analytics,request);nativeReservations.add(request);
  const release=()=>{void releaseLocalAudio(request);};
  capture.cancellation.promise.then(release,release);
  if(capture.cancelled){await releaseLocalAudio(request);throw new DOMException("Recording cancelled","AbortError");}
  return request;
}
