/** Root recovery must work before the application scope and locale catalog load. */
const catalogs={
  "zh-CN":Object.freeze({
    "appServerCrash.recoveryTitle":"ChatNPD 遇到了问题",
    "errorRecovery.retryDescription":"出了点问题。请重试以继续",
    "codex.errorBoundary.goHome":"重试",
  }),
  "zh-TW":Object.freeze({
    "appServerCrash.recoveryTitle":"ChatNPD 遇到問題",
    "errorRecovery.retryDescription":"發生錯誤。請再試一次以繼續",
    "codex.errorBoundary.goHome":"再試一次",
  }),
  "en-US":Object.freeze({
    "appServerCrash.recoveryTitle":"ChatNPD hit a snag",
    "errorRecovery.retryDescription":"Something went wrong. Try again to continue",
    "codex.errorBoundary.goHome":"Try again",
  }),
};
export const DEFAULT_LOCAL_RECOVERY_COPY=Object.freeze({locale:"zh-CN",messages:catalogs["zh-CN"]});
export function localRecoveryCopy(locale="zh-CN"){
  const value=String(locale).replaceAll("_","-").toLowerCase();
  const selected=/^zh-(?:tw|hk|mo|hant)(?:-|$)/.test(value)?"zh-TW":value.startsWith("zh")?"zh-CN":"en-US";
  return selected==="zh-CN"?DEFAULT_LOCAL_RECOVERY_COPY:Object.freeze({locale:selected,messages:catalogs[selected]});
}
