"use strict";

/** Apply the original browser's language order to stock Electron networking. */
const MAX_LANGUAGES = 16;
const MAX_LANGUAGE_LENGTH = 64;
const LANGUAGE_TOKEN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

function normalizeLanguages(languages) {
  if (!Array.isArray(languages) || languages.length === 0 || languages.length > MAX_LANGUAGES) {
    throw new TypeError(`Browser languages must contain 1 to ${MAX_LANGUAGES} language tags`);
  }
  const normalized = [];
  const seen = new Set();
  for (const language of languages) {
    if (typeof language !== "string" || language.length > MAX_LANGUAGE_LENGTH || !LANGUAGE_TOKEN.test(language)) {
      throw new TypeError("Browser language must be a bounded language tag");
    }
    const key = language.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(language);
    }
  }
  return normalized;
}

function setPreferredLanguages(session, languages) {
  const normalized = normalizeLanguages(languages);
  if (typeof session?.getUserAgent !== "function" || typeof session?.setUserAgent !== "function") {
    throw new Error("Browser request language settings are unavailable");
  }
  const userAgent = session.getUserAgent();
  if (typeof userAgent !== "string") {
    throw new TypeError("Browser session did not return its User-Agent");
  }
  // Electron supplies HTTP quality values itself. Keep this session's exact UA
  // and leave renderer preferences and existing page/navigation state intact.
  session.setUserAgent(userAgent, normalized.join(","));
}

module.exports = { normalizeLanguages, setPreferredLanguages };
