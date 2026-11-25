"use strict";

// The official Chrome / Google account browser backend was removed on
// 2026-11-19. The original main chain still asks this module whether a route
// belongs to that backend (`activeIntegration()?.…`); with no integration every
// page is the original in-app (embedded) page.
function resolveBrowserBackend() { return "embedded"; }
function activeIntegration() { return null; }
module.exports = { resolveBrowserBackend, activeIntegration };
