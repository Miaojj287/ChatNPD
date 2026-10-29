"use strict";

/** Original dictation pages feed their saved audio into the shared local engine. */
function install(electron, {getEngine}) {
  function engineFor(event) {
    const engine=getEngine();
    if(!engine)throw Error("本机听写组件尚未准备完成，请稍候重试");
    engine.trusted(event);return engine;
  }
  for(const [name,method] of [["prepare","prepareAudio"],["start","startAudio"],["push","pushAudio"],["finish","finishAudio"],["cancel","cancelAudio"]]) {
    electron.ipcMain.handle("rea:dictation-audio:"+name,async(event,value)=>{
      const engine=engineFor(event),result=await engine[method](event.sender,value);
      engine.trusted(event);return result;
    });
  }
  electron.ipcMain.handle("rea:dictation-audio:status",async event=>{
    const engine=engineFor(event),status=await engine.audioStatus();engine.trusted(event);return status;
  });
}
module.exports={install};
