"use strict";
// The loopback Work gateway owns transport/authentication. This resolver only
// maps the selected public model ID to this app's exact private connection.
const { reasoningForModel } = require("./rea-model-reasoning.cjs");
const fail = message => Object.assign(Error(message), { code: "WORK_MODEL_UNAVAILABLE" });
function createWorkModelRouting({ catalog, loadDefaultSettings = () => ({}), readDefaultKey = () => "" } = {}) {
  if (!catalog?.resolveWorkModel || !catalog?.workModels) throw fail("模型目录尚未加载");
  return {
    async resolveRequest(body) {
      if (!body || typeof body !== "object" || typeof body.model !== "string") throw fail("模型请求标识无效");
      let value, expected;
      if (body.model.startsWith("chatnpd_")) {
        value = catalog.resolveWorkModel(body.model);
        expected = JSON.stringify(value.settings);
      } else {
        const settings = loadDefaultSettings();
        if (!settings.model || settings.model !== body.model || !settings.baseUrl) throw fail("所选模型不存在，请重新选择");
        value = catalog.resolveLegacyDefaultModel?.(body.model);
        if (!value) {
          const enabled = catalog.workModels().some(row => row.providerId === "default" && row.model === settings.model);
          if (!enabled) throw fail("默认模型已停用，请重新选择");
          value = { settings, key: readDefaultKey() };
        }
        expected = JSON.stringify(value.settings);
      }
      const { settings, key } = value;
      return { baseUrl: settings.baseUrl, wireApi: settings.wireApi, model: settings.model, configurationRevision:settings.configurationRevision??null, providerRevision:settings.providerRevision??null, providerType:settings.providerType??null, protocolOrigin:settings.protocolOrigin??null, protocolCapabilities:settings.protocolCapabilities??null, maxOutputTokens:settings.maxOutputTokens??null,outputTokenParameter:settings.outputTokenParameter??null,contextWindow:settings.contextWindow??null,key,
        body: (() => { const requested = body.reasoning?.effort ?? null;
          const supported = settings.reasoningEfforts ?? [];
          const configured = reasoningForModel(settings, supported.includes(requested) ? requested : null);
          const next = { ...body, model: settings.model }; delete next.reasoning_effort;
          if (configured.reasoningEffort != null) next.reasoning = { ...body.reasoning, effort: configured.reasoningEffort };
          else delete next.reasoning;
          return next; })(), assertCurrent() {
          const resolved = body.model.startsWith("chatnpd_") ? catalog.resolveWorkModel(body.model)
            : catalog.resolveLegacyDefaultModel?.(body.model) ?? { settings: loadDefaultSettings(), key: readDefaultKey() };
          if (JSON.stringify(resolved.settings) !== expected || resolved.key !== key) throw fail("模型连接在本回合中变化，结果未确认，请重新发起请求");
        } };
    },
    sync: () => catalog.syncWorkCatalog(), catalogPath: catalog.workCatalogPath,
  };
}
module.exports = { createWorkModelRouting };
