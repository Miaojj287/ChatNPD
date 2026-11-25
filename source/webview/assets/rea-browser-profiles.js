import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButtons,
  UN as Dropdown, GN as Menu, XN as initializeMenus } from "./app-shared-2cae01273bae.js";
import { R2t as Input, V2t as initializeInputs, Ust as originalBrowserPages } from "./app-initial-feb30b196d11.js";
import { t as SettingsGroup, n as initializeGroups } from "./settings-group-9a5866f53fd1.js";
import { t as DialogShell, n as initializeDialog } from "./dialog-shell-54895648cec3.js";
import { createBrowserProfilesController, addLocalBrowserProfile, browserProfileSelectedId,
  browserProfileContextLabel } from "./rea-browser-profiles-state.js";

const DIALOG_EVENT = "chatnpd-browser-profile-dialog";
const NAVIGATION_EVENT = "chatnpd-browser-profile-navigation";
const COLORS = ["blue","teal","green","purple","pink","orange","red","gray"];
const colorNames = {blue:"蓝色",teal:"青色",green:"绿色",purple:"紫色",pink:"粉色",orange:"橙色",red:"红色",gray:"灰色"};
const moreIcon = new URL("./ellipsis-9e39f0de3171.svg",import.meta.url).href;
let profilesContext;
const api = () => globalThis.electronBridge?.reaBrowserProfiles;
const localProfiles = data => (data?.profiles ?? []).filter(profile => profile.browserKind !== "chrome");
const selectedProfile = data => localProfiles(data).find(profile => profile.id === browserProfileSelectedId(data));
const ready = (state,operation) => !!state.data && !state.busy && typeof api()?.[operation] === "function";
const canAdd = state => ready(state,"create") && localProfiles(state.data).length < (state.data.maxProfiles ?? 50);

function ensureStyles() {
  if (document.querySelector("link[data-chatnpd-browser-profiles-style]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet"; link.href = new URL("./rea-browser-profiles.css",import.meta.url).href;
  link.dataset.chatnpdBrowserProfilesStyle = "true"; document.head.appendChild(link);
}
function runtime() {
  initializeButtons(); initializeMenus(); initializeInputs(); initializeGroups(); initializeDialog();
  return {R:reactRuntime(),J:jsxRuntime()};
}
function profileContext() { return profilesContext ??= reactRuntime().createContext(null); }
function contextFor(conversationId,browserTabId) {
  return typeof conversationId === "string" && typeof browserTabId === "string" && conversationId && browserTabId
    ? {route:{conversationId,browserTabId}} : {};
}
function sameRoute(left,right) {
  return !!left && !!right && left.conversationId === right.conversationId && left.browserTabId === right.browserTabId;
}
function routeFor(state,snapshot = state.data) { return state.route ?? snapshot?.tabRoute ?? state.controller.getState().data?.tabRoute; }
function publishSnapshot(state,snapshot,selectionChanged = false,navigation) {
  const route = routeFor(state,snapshot);
  if (route) window.dispatchEvent(new CustomEvent(NAVIGATION_EVENT,{detail:{route,snapshot,selectionChanged,navigation}}));
}
function requestDialog(mode,route,options = {}) {
  window.dispatchEvent(new CustomEvent(DIALOG_EVENT,{detail:{...options,mode,route}}));
}
function useProfiles({conversationId,browserTabId} = {}) {
  const R = reactRuntime(),bridge = api();
  const [state,setState] = R.useState({data:null,busy:"loading",error:"",notice:""});
  const controller = R.useMemo(() => createBrowserProfilesController({bridge,
    context:contextFor(conversationId,browserTabId),onState:setState}),[bridge,conversationId,browserTabId]);
  R.useEffect(() => {
    ensureStyles(); void controller.mount(); let unsubscribePage,lastURL;
    const navigation = event => {
      const route = contextFor(conversationId,browserTabId).route ?? controller.getState().data?.tabRoute;
      if (event.detail?.snapshot && sameRoute(route,event.detail.route)) controller.acceptSnapshot(event.detail.snapshot);
    };
    window.addEventListener(NAVIGATION_EVENT,navigation);
    if (conversationId && browserTabId && typeof originalBrowserPages?.subscribe === "function") {
      unsubscribePage = originalBrowserPages.subscribe(() => {
        const url = originalBrowserPages.getSnapshot?.(conversationId,browserTabId)?.url;
        if (url === lastURL) return; lastURL = url; void controller.refresh({quiet:true});
      });
    }
    return () => {
      window.removeEventListener(NAVIGATION_EVENT,navigation);
      if (typeof unsubscribePage === "function") unsubscribePage();
      controller.unmount();
    };
  },[controller,conversationId,browserTabId]);
  const route = contextFor(conversationId,browserTabId).route ?? state.data?.tabRoute ?? null;
  const data = route && state.data?.tabRoute && !sameRoute(route,state.data.tabRoute) ? null : state.data;
  return {...state,data,controller,route,available:typeof bridge?.list === "function"};
}
function Feedback({state,initialError = ""}) {
  const J = jsxRuntime(),error = state.error || initialError;
  return J.jsxs("div",{className:"rea-browser-profiles-feedback",children:[
    error ? J.jsxs("div",{role:"alert",className:"rea-browser-profiles-error",children:[
      J.jsx("p",{children:error}),
      J.jsx(Button,{type:"button",color:"ghost",size:"compact",disabled:!!state.busy,
        onClick:() => state.controller.refresh(),children:"刷新重试"})
    ]}) : null,
    state.notice ? J.jsx("p",{role:"status",className:"rea-browser-profiles-note",children:state.notice}) : null
  ]});
}
async function selectProfile(state,profile) {
  const result = await state.controller.run("select",{id:profile.id});
  if (!result) return null;
  const snapshot = result.snapshot ?? result;
  if (browserProfileSelectedId(snapshot) === profile.id) {
    publishSnapshot(state,snapshot,true);
    state.controller.notice("已切换到“"+profile.name+"”。");
  } else state.controller.error("无法确认资料切换，请刷新后重试。");
  return result;
}
function blankTab(route) {
  if (!route) return false;
  const url = originalBrowserPages?.getSnapshot?.(route.conversationId,route.browserTabId)?.url;
  return !url || /^about:/.test(url);
}
async function addProfile(state,openDialog) {
  const result = await addLocalBrowserProfile(state.controller);
  if (!result?.profile) return;
  publishSnapshot(state,result.snapshot,false);
  const name = result.profile.name;
  // Like Chrome's add-profile flow, name and colour are offered right away in
  // the existing customize dialog; the profile itself already exists.
  const offer = () => { if (typeof openDialog === "function") openDialog("customize",{profileId:result.profile.id,added:true}); };
  // A blank Tab starts using the new profile at once; a Tab showing a page
  // keeps it until the user picks the new row (switching reloads the page).
  if (!result.selected && blankTab(state.route)) {
    const selected = await selectProfile(state,result.profile);
    if (selected) { state.controller.notice("已添加并切换到“"+name+"”。名称和颜色可在“自定义资料…”中修改。"); offer(); return; }
  }
  state.controller.notice(result.selected ? "已添加并切换到“"+name+"”。" :
    "已添加“"+name+"”。在上方列表点它，当前标签即改用此资料；名称和颜色可随后修改。");
  offer();
}
const PROFILE_COLORS = new Set(["blue","teal","green","purple","pink","orange","red","gray"]);
function profileInitial(name) {
  const text = String(name ?? "").trim();
  const first = text ? Array.from(text)[0] : "?";
  return /[a-z]/.test(first) ? first.toUpperCase() : first;
}
// Chrome-style profile capsule: the profile's own colour as fill, a round
// initial on the left and the profile name in white.
export function BrowserProfileChip({profile,label,as = "span",onClick,title}) {
  const J = jsxRuntime(),name = profile?.name ?? label ?? "浏览器资料";
  const color = PROFILE_COLORS.has(profile?.color) ? profile.color : "gray";
  const children = [
    J.jsx("span",{className:"rea-browser-profile-chip-avatar","aria-hidden":true,children:profileInitial(name)},"avatar"),
    J.jsx("span",{className:"rea-browser-profile-chip-name",children:name},"name")
  ];
  return as === "button"
    ? J.jsx("button",{type:"button",className:"rea-browser-profile-chip no-drag","data-rea-profile-color":color,
        "data-browser-sidebar-skip-address-commit":"true",title,"aria-label":title,onClick,children})
    : J.jsx("span",{className:"rea-browser-profile-chip","data-rea-profile-color":color,title,children});
}
function ProfileIdentity({state}) {
  const J = jsxRuntime(),profile = selectedProfile(state.data);
  return J.jsxs("div",{className:"rea-browser-profile-identity",children:[
    J.jsx(BrowserProfileChip,{profile,label:state.busy ? "正在读取资料…" : "浏览器资料"}),
    J.jsx("span",{className:"rea-browser-profiles-note",children:browserProfileContextLabel(state.data)})
  ]});
}
function ProfileMenuContent({state,route}) {
  const {R,J} = runtime();
  if (!state.available || !route) return null;
  const profile = selectedProfile(state.data),selectedId = browserProfileSelectedId(state.data);
  const others = localProfiles(state.data).filter(row => row.id !== selectedId);
  const showDialog = (mode,options) => {state.controller.clearFeedback();requestDialog(mode,route,options);};
  return J.jsxs(R.Fragment,{children:[
    J.jsx(Menu.Separator,{},"profile-start"),
    J.jsx(Menu.Message,{children:J.jsx(ProfileIdentity,{state})},"profile-current"),
    J.jsx(Menu.Item,{disabled:!profile || !!state.busy,
      onSelect:() => showDialog("customize",{profileId:profile.id}),children:"自定义资料…"},"profile-customize"),
    others.length ? J.jsx(Menu.Separator,{},"profile-others-start") : null,
    others.length ? J.jsx("div",{className:"rea-browser-profile-menu-list",children:
      J.jsx(Menu.RadioGroup,{value:selectedId,children:others.map(row => J.jsx(Menu.RadioItem,{
        value:row.id,disabled:!ready(state,"select"),
        onSelect:event => {event.preventDefault();void selectProfile(state,row);},
        children:row.name
      },row.id))})},"profile-others") : null,
    J.jsx(Menu.Separator,{},"profile-actions-start"),
    J.jsx(Menu.Item,{disabled:!canAdd(state),onSelect:() => {void addProfile(state,showDialog);},children:"添加资料"},"profile-add"),
    J.jsx(Menu.Item,{disabled:!state.data || ["create","update","remove","select"].includes(state.busy),onSelect:() => showDialog("manage"),children:"管理资料…"},"profile-manage"),
    state.notice ? J.jsx(Menu.Message,{children:J.jsx("span",{role:"status",className:"rea-browser-profiles-note",children:state.notice})},"profile-notice") : null,
    state.error ? J.jsx(Menu.Message,{children:J.jsx("span",{role:"alert",className:"rea-browser-profiles-error",children:state.error})},"profile-error") : null,
    state.error ? J.jsx(Menu.Item,{disabled:!!state.busy,onSelect:event => {event.preventDefault();void state.controller.refresh();},children:"刷新资料"},"profile-retry") : null
  ]});
}
function StandaloneProfileMenu({conversationId,browserTabId}) {
  const {J} = runtime(),state = useProfiles({conversationId,browserTabId});
  return J.jsx(ProfileMenuContent,{state,route:state.route});
}
export function BrowserProfileMenuItems({conversationId,browserTabId} = {}) {
  const {R,J} = runtime(),context = R.useContext(profileContext());
  const explicit = contextFor(conversationId,browserTabId).route;
  if (context && (!explicit || sameRoute(explicit,context.route))) return J.jsx(ProfileMenuContent,context);
  return explicit ? J.jsx(StandaloneProfileMenu,{conversationId,browserTabId}) : null;
}
function AppearanceFields({state,profile,draft,setDraft}) {
  const {R,J} = runtime(),id = R.useId();
  const colors = (state.data?.colors ?? COLORS).filter(color => COLORS.includes(color));
  return J.jsxs("div",{className:"rea-browser-profiles-appearance",children:[
    J.jsxs("label",{className:"rea-browser-profiles-field",children:[
      J.jsx("span",{className:"rea-browser-profiles-field-label",children:"名称（可选）"}),
      J.jsx(Input,{variant:"outlined",autoFocus:true,value:draft.name,maxLength:64,disabled:!!state.busy,
        placeholder:profile.name,"aria-label":"资料名称",
        onChange:event => setDraft(previous => ({...previous,name:event.target.value}))})
    ]}),
    J.jsxs("fieldset",{className:"rea-browser-profiles-field",disabled:!!state.busy,children:[
      J.jsx("legend",{className:"rea-browser-profiles-field-label",children:"颜色"}),
      J.jsx("div",{className:"rea-browser-profiles-colors",children:colors.map(color => J.jsxs("label",{
        className:"rea-browser-profiles-color-choice",children:[
          J.jsx("input",{type:"radio",name:"profile-color-"+id,value:color,checked:draft.color === color,
            "aria-label":colorNames[color],onChange:() => setDraft(previous => ({...previous,color}))}),
          J.jsx("span",{"data-color":color,"aria-hidden":true,title:colorNames[color]})
        ]},color))})
    ]})
  ]});
}
function ManagementRows({state,onCustomize}) {
  const {J} = runtime(),selectedId = browserProfileSelectedId(state.data);
  if (!state.data) return J.jsx("p",{role:"status",className:"rea-browser-profiles-note",children:state.busy === "loading" ? "正在读取资料…" : "暂时无法读取资料。"});
  return J.jsx("div",{className:"rea-browser-profiles-list",children:localProfiles(state.data).map(profile =>
    J.jsxs("div",{className:"rea-browser-profiles-row",children:[
      J.jsxs("div",{className:"rea-browser-profiles-copy",children:[
        J.jsx(BrowserProfileChip,{profile}),
        profile.id === selectedId ? J.jsx("span",{className:"rea-browser-profiles-note",children:"当前资料"}) : null
      ]}),
      J.jsx(Dropdown,{align:"end",contentWidth:"menuBounded",
        triggerButton:J.jsx(Button,{type:"button",color:"ghost",size:"toolbar",uniform:true,disabled:!!state.busy,
          "aria-label":"“"+profile.name+"”的资料操作",children:J.jsx("span",{className:"rea-browser-profile-more-icon",
            style:{"--rea-browser-profile-icon":"url("+moreIcon+")"},"aria-hidden":true})}),
        children:[
          J.jsx(Menu.Item,{onSelect:() => onCustomize(profile),children:"自定义资料…"},"customize"),
          !profile.isDefault && profile.id !== "default" ? J.jsx(Menu.Item,{disabled:!ready(state,"remove"),onSelect:async() => {
            const result = await state.controller.run("remove",{id:profile.id});
            if (result && !result.cancelled) {
              const snapshot = result.snapshot ?? result;
              publishSnapshot(state,snapshot,snapshot.selectionChange?.requiresEmbeddedRebuild === true);
              state.controller.notice("资料已删除。");
            }
          },children:"删除资料…"},"delete") : null
        ]})
    ]},profile.id))});
}
function BrowserProfilesManagerContent({state,onClose,initialMode = "manage",profileId,added = false,initialError = ""}) {
  const {R,J} = runtime();
  const startMode = initialMode === "customize" ? "customize" : "manage";
  const [mode,setMode] = R.useState(startMode),[editingId,setEditingId] = R.useState(profileId ?? null);
  const [draft,setDraft] = R.useState({name:"",color:"blue"});
  const profile = localProfiles(state.data).find(row => row.id === (editingId ?? browserProfileSelectedId(state.data)));
  R.useEffect(() => {
    if (mode === "customize" && profile) setDraft({name:profile.name,color:COLORS.includes(profile.color) ? profile.color : "blue"});
  },[mode,profile?.id]);
  const customize = row => {state.controller.clearFeedback();setEditingId(row.id);setMode("customize");};
  const preventsClose = ["update","remove"].includes(state.busy);
  const finish = async() => {
    if (preventsClose) return;
    if (mode === "customize" && state.busy && state.busy !== "loading") {onClose();return;}
    if (mode === "customize" && profile) {
      const name = draft.name.trim() || profile.name;
      if (name !== profile.name || draft.color !== (COLORS.includes(profile.color) ? profile.color : "blue")) {
        const result = await state.controller.run("update",{id:profile.id,name,color:draft.color});
        if (!result) return;
        publishSnapshot(state,result.snapshot ?? result);
      }
      if (startMode === "manage") {setMode("manage");setEditingId(null);return;}
    }
    onClose();
  };
  return J.jsx(DialogShell,{title:mode === "customize" ? "自定义资料" : "管理资料",
    subtitle:mode === "customize" ? added ? "资料已添加。名称和颜色可随时修改。" : "修改名称和颜色。" : "在每个标签的三点菜单中切换资料。",
    size:"small",onClose,isDismissalDisabled:preventsClose,onSubmit:finish,
    footer:J.jsx(Button,{type:"button",color:"primary",disabled:preventsClose,
      loading:state.busy === "update",onClick:finish,children:"完成"}),
    children:J.jsxs("div",{className:"rea-browser-profiles-manager","data-chatnpd-browser-profiles-manager":mode,children:[
      mode === "customize" ? profile ? J.jsx(AppearanceFields,{state,profile,draft,setDraft}) :
        J.jsx("p",{role:"status",className:"rea-browser-profiles-note",children:state.busy ? "正在读取资料…" : "此资料已不可用。"}) :
        J.jsx(ManagementRows,{state,onCustomize:customize}),
      J.jsx(Feedback,{state,initialError})
    ]})});
}
function StandaloneProfileManager(props) {
  const J = jsxRuntime(),state = useProfiles(props);
  return J.jsx(BrowserProfilesManagerContent,{...props,state});
}
export function BrowserProfilesManagerDialog(props) {
  const {R,J} = runtime(),shared = R.useContext(profileContext());
  const route = contextFor(props.conversationId,props.browserTabId).route;
  const state = props.state ?? (shared && sameRoute(route,shared.route) ? shared.state : null);
  // Toolbar and settings dialogs reuse the list and operation owner that the
  // user just opened. No second controller, subscription, or blank loading UI.
  return state ? J.jsx(BrowserProfilesManagerContent,{...props,state}) : J.jsx(StandaloneProfileManager,props);
}

export function BrowserProfileDialogHost({conversationId,browserTabId}) {
  const {R,J} = runtime(),route = contextFor(conversationId,browserTabId).route;
  const [dialog,setDialog] = R.useState(null);
  R.useEffect(() => {
    const open = event => {
      if (sameRoute(route,event.detail?.route) && ["manage","customize","list"].includes(event.detail?.mode)) setDialog(event.detail);
    };
    window.addEventListener(DIALOG_EVENT,open);
    return () => window.removeEventListener(DIALOG_EVENT,open);
  },[conversationId,browserTabId]);
  return dialog ? J.jsx(BrowserProfilesManagerDialog,{initialMode:dialog.mode,profileId:dialog.profileId,
    added:dialog.added,initialError:dialog.initialError,conversationId,browserTabId,onClose:() => setDialog(null)},
    dialog.mode+":"+String(dialog.profileId ?? "")) : null;
}
export function BrowserProfilesSettingsSection() {
  const {R,J} = runtime(),state = useProfiles(),[dialog,setDialog] = R.useState(null);
  if (!state.available) return null;
  const showDialog = (mode,options = {}) => {state.controller.clearFeedback();setDialog({...options,mode});};
  return J.jsxs(R.Fragment,{children:[
    J.jsxs(SettingsGroup,{"data-chatnpd-browser-profiles-settings":"",children:[
      J.jsx(SettingsGroup.Header,{title:"浏览器资料",subtitle:"各套资料分别保存网站登录和浏览数据。"}),
      J.jsx(SettingsGroup.Content,{children:J.jsxs("div",{className:"rea-browser-profiles-settings-content",children:[
        J.jsx(ProfileIdentity,{state}),
        J.jsxs("div",{className:"rea-browser-profiles-settings-actions",children:[
          J.jsx(Button,{type:"button",color:"ghost",size:"toolbar",disabled:!canAdd(state),
            onClick:() => addProfile(state,showDialog),children:"添加资料"}),
          J.jsx(Button,{type:"button",color:"ghost",size:"toolbar",disabled:!state.data || ["create","update","remove","select"].includes(state.busy),
            onClick:() => showDialog("manage"),children:"管理资料"})
        ]}),
        J.jsx(Feedback,{state})
      ]})})
    ]}),
    dialog ? J.jsx(BrowserProfilesManagerDialog,{state,initialMode:dialog.mode,profileId:dialog.profileId,added:dialog.added,
      initialError:dialog.initialError,conversationId:state.route?.conversationId,browserTabId:state.route?.browserTabId,
      onClose:() => setDialog(null)},dialog.mode+":"+String(dialog.profileId ?? "")) : null
  ]});
}
// Existing callers keep this export while choices live in the original menu.
export function BrowserProfileToolbarButton() { return null; }
// Wraps the original browser options dropdown in the toolbar: the current
// Tab's profile capsule sits before the "⋯" button and opens that menu.
export function BrowserProfileToolbarChip({children,onOpen}) {
  const {R,J} = runtime(),context = R.useContext(profileContext());
  const state = context?.state,profile = state?.data ? selectedProfile(state.data) : null;
  if (!context?.route || !state?.available || !profile) return children ?? null;
  const title = "浏览器资料："+profile.name+"（"+browserProfileContextLabel(state.data)+"）";
  return J.jsxs(R.Fragment,{children:[
    J.jsx(BrowserProfileChip,{profile,as:"button",title,onClick:event => {event.stopPropagation();onOpen?.();}}),
    children
  ]});
}
export function BrowserProfileToolbar({children,conversationId,browserTabId}) {
  const {R,J} = runtime(),state = useProfiles({conversationId,browserTabId}),route = state.route;
  return J.jsx(profileContext().Provider,{value:{state,route},children:J.jsxs(R.Fragment,{children:[
    children,
    route ? J.jsx(BrowserProfileDialogHost,{conversationId:route.conversationId,browserTabId:route.browserTabId},JSON.stringify(route)) : null
  ]})});
}
// Only an explicit Session reset for this route remounts the original page.
export function BrowserProfileExternalPage({children,conversationId,browserTabId}) {
  const {R,J} = runtime();
  const [generation,setGeneration] = R.useState(0);
  R.useEffect(() => {
    const route = contextFor(conversationId,browserTabId).route;
    const rebuild = event => {
      if (sameRoute(route,event.detail?.route) && event.detail.selectionChanged === true &&
        event.detail.snapshot?.selectionChange?.requiresEmbeddedRebuild === true) setGeneration(value => value+1);
    };
    window.addEventListener(NAVIGATION_EVENT,rebuild);
    return () => window.removeEventListener(NAVIGATION_EVENT,rebuild);
  },[conversationId,browserTabId]);
  return J.jsx(R.Fragment,{children},generation || undefined);
}
