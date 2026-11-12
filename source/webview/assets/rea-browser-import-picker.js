import { YNt as jsxRuntime, XVt as reactRuntime } from "./app-shared-2cae01273bae.js";

// The original importer has its own profile discovery and consent flow.
// Render the extra local picker only when its actual fallback owns that action.
export function LocalBrowserImportPicker({ button: Button, disabled, onChoose }) {
  const R = reactRuntime(), J = jsxRuntime();
  const [supported, setSupported] = R.useState(false);
  R.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => window.electronBridge?.reaBrowserImport?.capabilities?.())
      .then(value => { if (active) setSupported(value?.chooseSupported === true); })
      .catch(() => { if (active) setSupported(false); });
    return () => { active = false; };
  }, []);
  if (!supported) return null;
  return J.jsx(Button, { color: "secondary", size: "toolbar", disabled,
    onClick: async () => {
      try { await onChoose(); } catch (error) { window.alert(error?.message || "无法选择浏览器配置文件夹，请重试。"); }
    }, children: "选择配置文件夹…" });
}
