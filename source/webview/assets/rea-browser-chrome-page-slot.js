// The official Chrome page surface was removed on 2026-11-19. Original tab
// content (tab-content / detached page) still imports these names; every
// browser tab is the original in-app page, so each call takes the native path
// at once and never waits for a per-route profile snapshot. Before this, a
// route whose snapshot was not yet "embedded" unmounted the original webview
// host and skipped its visibility sync (see research/2026-11-19-browser-project-profile).
const EMBEDDED = Object.freeze({kind:"embedded",ready:true});

export function chromePageChoice() { return EMBEDDED; }
export const readChromePageChoice = () => EMBEDDED;
export async function readChromePageChoiceForRoute() { return EMBEDDED; }
export function waitChromePageSurface() { return Promise.reject(Error("浏览器标签只使用内置页面。")); }
export function chromePageTransferDescriptor() { return null; }
export async function acceptChromePageTransfer() { throw Error("浏览器标签只使用内置页面。"); }
export function subscribeChromePageRoute() { return () => {}; }
export function focusChromePageOrNative(_route,focusNative) { return focusNative?.(); }
export function syncChromePageNativeGuest(_host,_webviewRef,_route,syncNative) { return syncNative(); }
export function ChromePageSlot({children}) { return children ?? null; }
