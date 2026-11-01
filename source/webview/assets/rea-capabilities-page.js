import { XVt as reactRuntime, YNt as jsxRuntime, GSt as useLocation, qSt as useNavigate } from "./app-shared-2cae01273bae.js";
import { capabilityModeForLocation } from "./rea-feature-navigation.js";
import { createSkillsWorkbench } from "./rea-skills-workbench.js";
import { createPluginsWorkbench } from "./rea-plugins-workbench.js";

const workbenches = new WeakMap();
function components(React) {
  let value = workbenches.get(React);
  if (!value) { value = { skills: createSkillsWorkbench({ React }), plugins: createPluginsWorkbench({ React }) }; workbenches.set(React, value); }
  return value;
}
function styles(J) {
  return J.jsx("link", { rel: "stylesheet", href: new URL("./rea-plugins-workbench.css", import.meta.url).href, precedence: "default" });
}

// Keep the original page route and sidebar shell, replace its mixed directory.
export function capabilitiesPage(_NativeSkillsPage) {
  return function CapabilitiesPage() {
    const React = reactRuntime(), J = jsxRuntime(), location = useLocation(), navigate = useNavigate();
    const mode = capabilityModeForLocation(location), Page = components(React)[mode].Page;
    const hostId = location.state?.initialHostId ?? "local";
    return J.jsxs(React.Fragment, { children: [styles(J), J.jsx("div", {
      className: "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden", "data-chatnpd-workbench-page": mode,
      children: J.jsx(Page, { hostId, location, navigate, onOpenMcps: () => navigate("/settings/mcp-settings") }),
    })] });
  };
}

export function CapabilitiesSidebar({ hostId = "local", sidebarTriggerState = "app-shell", layout, icons }) {
  const React = reactRuntime(), J = jsxRuntime(), location = useLocation(), navigate = useNavigate();
  const mode = capabilityModeForLocation(location), Sidebar = components(React)[mode].Sidebar;
  return J.jsx(Sidebar, { hostId, sidebarTriggerState, layout, icons, location, navigate });
}
