"use strict";

// Process-local development state. No saved provider or credential writes.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createBoundedMetadataSink } = require("./rea-responses-recording.cjs");
let controller = null, sink = null, configured = false;

function configureResponsesObserverDevelopment({ requested, expectedCwd, providerHome, recordingDirectory } = {}) {
  if (configured) return;
  configured = true;
  if (requested !== true || typeof expectedCwd !== "string" || !path.isAbsolute(expectedCwd) ||
      typeof providerHome !== "string" || !path.isAbsolute(providerHome) ||
      typeof recordingDirectory !== "string" || !path.isAbsolute(recordingDirectory)) return;
  const { createResponsesDevelopmentController } = require("./rea-responses-development.cjs");
  sink = createBoundedMetadataSink({ directory: recordingDirectory });
  controller = createResponsesDevelopmentController({
    requested: true, providerHome, expectedCwd,
    readSettings: async () => {
      const value = JSON.parse(await fs.readFile(path.join(providerHome, "rea-provider.json"), "utf8"));
      return { wireApi: value.wireApi, baseUrl: value.baseUrl };
    },
    onMetadata: value => sink.record(value),
    onStatus: value => sink.record({ at: new Date().toISOString(), source: "responses-observer-development", phase: "controller-status", ...value })
  });
  require("./rea-native-lifetime.cjs").ownCleanup(() => { closeResponsesObserver().catch(() => {}); });
}

async function getResponsesObserverConfigOverrides(context, createMetadataTransport) {
  if (controller == null) return [];
  try { return await controller.getConfigOverrides(context, createMetadataTransport); }
  catch { return []; }
}

function bindResponsesObserverChild(child) {
  if (controller == null) return { status: "not-observed", requiresDirectRestart: false };
  try { return controller.bindChild(child); }
  catch { return { status: "mismatch", requiresDirectRestart: true }; }
}

async function discardUnboundResponsesObserver() {
  await controller?.discardUnbound();
}

async function retireResponsesObserverCandidate(connection) {
  const child = connection?.proc;
  if (child == null || typeof child.once !== "function" || typeof connection.close !== "function") {
    throw new Error("Responses observer candidate ownership is unavailable");
  }
  // The wrapper supplies only its just-created candidate, before initialization.
  // A different already-bound CLI is never closed by the controller.
  const exited = child.exitCode != null || child.signalCode != null ? Promise.resolve()
    : new Promise(resolve => child.once("exit", resolve));
  connection.close();
  await exited;
  await discardUnboundResponsesObserver();
}

async function closeResponsesObserver() {
  try { await controller?.close(); }
  finally { await sink?.close(); }
}

function responsesObserverSnapshot() {
  return { configured, observer: controller?.snapshot() ?? { enabled: false, state: "disabled" },
    recording: sink?.snapshot() ?? null };
}

module.exports = { configureResponsesObserverDevelopment, getResponsesObserverConfigOverrides,
  bindResponsesObserverChild, discardUnboundResponsesObserver, retireResponsesObserverCandidate,
  closeResponsesObserver, responsesObserverSnapshot };
