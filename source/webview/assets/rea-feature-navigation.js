import { YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";
const icon = name => function FeatureIcon({className, style, ...props}) {
  const url = new URL(`./rea-feature-icons/${name}.svg`, import.meta.url).href;
  return jsxRuntime().jsx("span", {...props, "aria-hidden":true, className,
    style:{display:"inline-block",width:24,height:24,flexShrink:0,backgroundColor:"currentColor",mask:`url("${url}") center / contain no-repeat`,WebkitMask:`url("${url}") center / contain no-repeat`,...style}});
};
export const SkillsIcon = icon("skills"), ChannelsIcon = icon("channels");

export function capabilityModeForLocation(location) {
  if (location?.pathname === "/skills" || location?.pathname?.startsWith("/skills/")) return "skills";
  if (location?.pathname === "/plugins" || location?.pathname?.startsWith("/plugins/")) return "plugins";
  return location?.state?.chatnpdCapabilityMode === "plugins" ? "plugins" : "skills";
}

export function capabilitySectionForLocation(location) {
  const section = new URLSearchParams(location?.search || "").get("section");
  const mode = capabilityModeForLocation(location);
  const allowed = mode === "skills" ? ["category", "skill"] : ["cli", "mcp"];
  if (allowed.includes(section)) return section;
  return mode === "plugins" ? "mcp" : "home";
}

export function capabilityDestination(location, { mode = capabilityModeForLocation(location), section = "home", category, search, native } = {}) {
  const params = new URLSearchParams();
  if (section !== "home") params.set("section", section);
  if (category) params.set("category", category);
  const query = search === undefined ? new URLSearchParams(location?.search || "").get("search") : search;
  if (query) params.set("search", query);
  const useNative = false;
  return {
    to: { pathname: mode === "plugins" ? "/plugins" : "/skills", search: `?${params.toString()}` },
    state: { ...location?.state, chatnpdCapabilityMode: mode, chatnpdOriginalDirectory: useNative, initialTab: mode, sidebarPrimaryContent: true },
  };
}
export function featureRail(primary, plugin, {navigate, pathname, capabilityMode}) {
  const active = route => pathname === route || pathname?.startsWith(route + "/");
  const item = (id,label,Icon,route) => ({id,label,icon:Icon,largeIcon:Icon,railIcons:{default:Icon,selected:Icon},visibleByDefault:true,
    isCurrentDestination:route==="/skills"?active(route)||capabilityMode==="skills"&&!active('/plugins'):active(route),hasUnreadActivity:false,alwaysNavigate:true,onSelect:()=>navigate(route,{state:route==="/skills"?{chatnpdCapabilityMode:"skills",chatnpdOriginalDirectory:false,initialTab:"skills",sidebarPrimaryContent:true}:undefined})});
  const destinations=(primary??[]).map(x=>x.id==='builtin:automations'?{...x,alwaysNavigate:true,onSelect:()=>navigate('/scheduled',{state:{sidebarArea:'scheduled',sidebarPrimaryContent:true}})}:x).filter(x=>!['chatnpd:skills','chatnpd:channels',plugin?.id].includes(x.id));
  const skills=item('chatnpd:skills','技能',SkillsIcon,'/skills');
  const channels=item('chatnpd:channels','消息频道',ChannelsIcon,'/settings/message-channels');
  destinations.push(skills,channels);
  return {primary:destinations,plugin:plugin?{...plugin,label:'插件',alwaysNavigate:true,onSelect:()=>navigate('/plugins',{state:{chatnpdCapabilityMode:'plugins',chatnpdOriginalDirectory:false,initialTab:'plugins',sidebarPrimaryContent:true}}),isCurrentDestination:active('/plugins')||capabilityMode==='plugins'&&!active('/skills')}:plugin};
}
