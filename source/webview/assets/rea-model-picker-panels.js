import { YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";

export function modelPickerPanels(view, footer, models) {
  if (view !== "advanced" || footer == null) return { footer, models };
  // 原控件仅对滑块和标题做淡出，底部内容仍留在隐藏轨道。
  // 模型列表视图把入口放入原 extras 流内，避免覆盖模型行。
  const J = jsxRuntime();
  return { footer: null, models: { ...models, extras: J.jsxs(J.Fragment, {
    children: [models?.extras, J.jsx("div", {
      className: "border-t border-default mt-2 pt-2",
      children: footer,
    })],
  }) } };
}
