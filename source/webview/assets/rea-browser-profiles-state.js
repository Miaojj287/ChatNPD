// State ownership for the original browser settings and toolbar surfaces.
// Context belongs to a page/window; a global "last used" profile is not its owner.
export function profilePageOwner(snapshot) {
  return snapshot?.tabProfileId ?? snapshot?.windowProfileId ?? "default";
}

export function browserProfileSelectedId(snapshot) {
  return snapshot?.selectedTabProfileId ?? snapshot?.selectedProfileId ?? snapshot?.contextProfileId ?? profilePageOwner(snapshot);
}

export function browserProfileContextLabel(snapshot) {
  return snapshot?.tabRoute || snapshot?.selectedTabProfileId ? "当前标签" : "新标签";
}

export function browserProfileError(error) {
  const message = typeof error?.message === "string" ? error.message : "";
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0,1000)
    || "无法完成浏览器资料操作，请稍后重试。";
}

// Adding a profile is complete before any optional customization is shown.
export async function addLocalBrowserProfile(controller) {
  const previousIds = new Set((controller.getState().data?.profiles ?? []).map(profile => profile.id));
  const created = await controller.run("create",{browserKind:"embedded",automaticName:true});
  if (!created) return null;
  let snapshot = created.snapshot ?? created;
  const additions = (snapshot.profiles ?? []).filter(profile => !previousIds.has(profile.id));
  const id = created.createdProfileId ?? snapshot.createdProfileId ?? (additions.length === 1 ? additions[0].id : null);
  const profile = snapshot.profiles?.find(row => row.id === id);
  if (!profile) {
    controller.error("资料已添加，无法确认新资料，请刷新列表查看。");
    return {snapshot,profile:null,selected:false};
  }
  // Creating local metadata never navigates or starts another account's page.
  // The user selects it explicitly from the current Tab's menu.
  return {snapshot,profile:snapshot.profiles?.find(row => row.id === id) ?? profile,
    selected:browserProfileSelectedId(snapshot) === id};
}

function nativeManagementFeedback(snapshot) {
  const profileId = browserProfileSelectedId(snapshot), row = snapshot.profiles?.find(profile => profile.id === profileId);
  const value = row?.officialChromeAccountState, error = value?.nativeFlow?.managementActionError;
  if (!value || value.schema !== "ChatNPDOfficialChromeAccountState.v1" || value.source !== "official-chrome-runtime" ||
      value.profileId !== profileId || !Number.isSafeInteger(value.engineGeneration) || value.engineGeneration < 1 ||
      !/^[0-9a-f]{64}$/.test(value.nativeProfileOwnerKey ?? "") || !/^Chrome\/\d+(?:\.\d+){1,4}$/.test(value.actualBrowserVersion ?? "") ||
      !error || !/^chrome_account_[a-z0-9_]{1,90}$/.test(error.code ?? "") ||
      typeof error.reason !== "string" || !error.reason.trim() || error.reason.length > 1000 || /[\u0000-\u001f\u007f]/.test(error.reason) ||
      typeof error.managementActionId !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(error.managementActionId)) return "";
  // Feed the existing Menu.Message/Feedback container from the current owned
  // account result. No extra dialog, button, identity label, or login path.
  return error.reason.trim();
}

export function createBrowserProfilesController({ bridge, context = {}, onState = () => {} } = {}) {
  let mounted = false, generation = 0, read = 0, pendingRefresh = false, unsubscribe, refreshTask, otherRouteTimer;
  let state = { data: null, busy: "", refreshing: false, error: "", notice: "" };
  const publish = patch => { state = { ...state, ...patch }; if (mounted) onState(state); };
  const current = ticket => mounted && generation === ticket;
  const inputContext = () => {
    const route = context.route ?? state.data?.tabRoute;
    return route ? { route: { ...route } } : {};
  };
  function accept(value) {
    if (!value || !Number.isSafeInteger(value.revision) || !Array.isArray(value.profiles) ||
      !value.profiles.some(profile => profile.id === "default")) throw Error("浏览器资料列表无效，请刷新后重试。");
    if (state.data && value.revision < state.data.revision) return false;
    // Registry mutations can return the updated rows before the next enriched
    // list refresh. Keep the last explicit launcher capability in that gap;
    // account rows and page/window identity still come from the actual reply.
    const data = !Object.hasOwn(value,"capabilities") && state.data?.capabilities
      ? {...value,capabilities:state.data.capabilities} : value;
    publish({ data, error: nativeManagementFeedback(data) }); return true;
  }
  function matchingSnapshot(value) {
    const route = context.route;
    if (!route) return !value?.tabRoute;
    return value?.tabRoute?.conversationId === route.conversationId && value.tabRoute.browserTabId === route.browserTabId;
  }
  function refresh({ quiet = false } = {}) {
    if (!mounted) return Promise.resolve(null);
    if (state.busy && state.busy !== "loading") { pendingRefresh = true; return Promise.resolve(null); }
    // Every caller shares this read. Notifications cannot continually supersede
    // the initial list or keep a dialog permanently in the loading state.
    if (refreshTask) return refreshTask.promise;
    const task = { ticket: generation, reading: ++read, promise: null, timer: null };
    refreshTask = task;
    publish({ refreshing: true, ...(!state.data ? {busy: "loading"} : {}), ...(!quiet ? {error: ""} : {}) });
    task.promise = (async () => {
      try {
        if (typeof bridge?.list !== "function") throw Error("浏览器资料管理尚未就绪，请稍后重试。");
        const timeout = new Promise((_,reject) => { task.timer = setTimeout(() => reject(Error("资料读取超时，请重试。")),8000); });
        const value = await Promise.race([bridge.list(inputContext()),timeout]);
        if (current(task.ticket) && read === task.reading) accept(value);
        return value;
      } catch (error) {
        if (current(task.ticket) && read === task.reading) publish({error: browserProfileError(error)});
        return null;
      } finally {
        clearTimeout(task.timer);
        if (refreshTask === task) {
          refreshTask = undefined;
          if (current(task.ticket)) publish({refreshing:false,...(state.busy === "loading" ? {busy:""} : {})});
        }
      }
    })();
    return task.promise;
  }
  async function run(op, input = {}) {
    if (!mounted || state.busy && state.busy !== "loading" || !state.data) return null;
    if (!["create","update","open","switch","remove","signIn","openSync","connectDesktopProfile","select"].includes(op) || typeof bridge?.[op] !== "function") {
      publish({ error: "此浏览器资料操作尚未就绪。" }); return null;
    }
    const ticket = generation;
    read++;
    publish({ busy: op, error: "", notice: "" });
    try {
      const value = await bridge[op]({ ...inputContext(), ...input, revision: state.data.revision });
      if (!current(ticket)) return null;
      accept(value?.snapshot ?? value);
      return value;
    } catch (error) {
      if (current(ticket)) publish({ error: browserProfileError(error) });
      return null;
    } finally {
      if (current(ticket)) {
        publish({ busy: "" });
        if (pendingRefresh) { pendingRefresh = false; void refresh({ quiet: true }); }
      }
    }
  }
  return {
    mount() {
      mounted = true; generation++;
      if (typeof bridge?.subscribe === "function") {
        try { unsubscribe = bridge.subscribe(value => {
          // Main already broadcasts an enriched snapshot for its active route.
          // Reuse it without another IPC read or background account probe.
          if (matchingSnapshot(value)) {
            try { if (accept(value)) {read++; if (state.busy === "loading") publish({busy:""});} }
            catch { void refresh({quiet:true}); }
          } else {
            // A snapshot for another Tab only tells this Tab that shared rows
            // changed. Coalesce bursts (every open Tab hears each broadcast)
            // into one quiet read instead of one list call per notification.
            clearTimeout(otherRouteTimer);
            otherRouteTimer = setTimeout(() => { otherRouteTimer = undefined; void refresh({quiet:true}); }, 300);
          }
        }); }
        catch { /* A foreground refresh remains available. */ }
      }
      return refresh();
    },
    unmount() {
      mounted = false; generation++; read++; pendingRefresh = false; clearTimeout(refreshTask?.timer); refreshTask = undefined;
      clearTimeout(otherRouteTimer); otherRouteTimer = undefined;
      if (typeof unsubscribe === "function") unsubscribe();
      unsubscribe = undefined;
    },
    refresh, run,
    acceptSnapshot(value) {
      if (!mounted) return null;
      try {
        // A routed navigation reply supersedes an older in-flight list read.
        read++;
        accept(value?.snapshot ?? value);
        if (state.busy === "loading") publish({ busy: "" });
        return state.data;
      } catch (error) { publish({ error: browserProfileError(error) }); return null; }
    },
    clearFeedback() { publish({ error: "", notice: "" }); },
    error(value) { publish({ error: String(value).slice(0,1000), notice: "" }); },
    notice(value) { publish({ notice: value, error: "" }); },
    getState() { return state; }
  };
}
