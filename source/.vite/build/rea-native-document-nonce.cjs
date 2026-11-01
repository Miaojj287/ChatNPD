"use strict";
const { randomBytes } = require("node:crypto");

function addScriptNonce(policy, nonce, encoded = false) {
  const token = encoded ? `&#39;nonce-${nonce}&#39;` : `'nonce-${nonce}'`;
  return policy.replace(/(^|;)\s*(script-src(?:-elem)?)\s+/g,
    (prefix, separator, directive) => `${separator} ${directive} ${token} `);
}

/** Only the packaged app entry document reaches this helper. Its sandboxed
 * original DIL runtime uses the same document's nonce for realm scripts. */
async function addNativeDocumentNonce(response) {
  if (response.status !== 200) return response;
  const html = await response.text();
  const pattern = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)("\s*\/?\s*>)/g;
  const matches = [...html.matchAll(pattern)];
  if (matches.length !== 1 || !/(^|;)\s*script-src\s/.test(matches[0][2]))
    throw Error("Packaged app script policy is unavailable");
  const nonce = randomBytes(24).toString("base64");
  const body = html.replace(pattern, (_, before, policy, after) =>
    `${before}${addScriptNonce(policy, nonce, true)}${after}\n    <meta name="chatnpd-native-csp-nonce" content="${nonce}" />`);
  const headers = new Headers(response.headers);
  const headerPolicy = headers.get("Content-Security-Policy");
  if (headerPolicy) headers.set("Content-Security-Policy", addScriptNonce(headerPolicy, nonce));
  headers.delete("Content-Length");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
module.exports = { addNativeDocumentNonce };
