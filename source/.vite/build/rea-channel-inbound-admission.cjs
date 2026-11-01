"use strict";
// A rejected rule/content request is final; an unconfirmed service failure retains the batch.
const FINAL_ADMISSION_STATUSES=new Set([400,403,404,409]);
const isFinalAdmissionError=error=>FINAL_ADMISSION_STATUSES.has(error?.status);
async function admitChannelEvent(admit,event){
  try{await admit(event);return true;}
  catch(error){if(isFinalAdmissionError(error))return false;throw error;}
}
module.exports={admitChannelEvent,isFinalAdmissionError};
