"use strict";

// Chromium 148 DownloadQuery filters/sorters over observed DownloadItem facts.
// Regexes use the native RE2 wrapper directly, without its JS-syntax translator.
const { domainToUnicode } = require("node:url");
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const FILTERS = Object.freeze(["id", "query", "state", "exists", "opened", "filename", "url", "finalUrl", "mime", "paused", "bytesReceived", "totalBytes", "totalBytesGreater", "totalBytesLess", "startTime", "endTime", "startedBefore", "startedAfter", "endedBefore", "endedAfter", "filenameRegex", "urlRegex", "finalUrlRegex"]);
const SORTS = Object.freeze(["bytesReceived", "endTime", "exists", "filename", "mime", "paused", "startTime", "state", "totalBytes", "url", "finalUrl"]);
const STRINGS = new Set(["filename", "url", "finalUrl", "mime", "startTime", "endTime", "startedBefore", "startedAfter", "endedBefore", "endedAfter"]);
const NUMBERS = new Set(["bytesReceived", "totalBytes", "totalBytesGreater", "totalBytesLess"]);
const BOOLEANS = new Set(["exists", "opened", "paused"]);
const REGEXES = new Map([["filenameRegex", "filename"], ["urlRegex", "url"], ["finalUrlRegex", "finalUrl"]]);
const NO_TIME_MS = -11644473600000; // Native base::Time() is 1601-01-01 UTC.
const NO_TIME_ISO = "1601-01-01T00:00:00.000Z";
const failure = (code, message) => Object.assign(Error(message), { code });

function validate(details) {
  const input = details ?? {};
  if (typeof input !== "object" || Array.isArray(input)) throw failure("download_query_invalid", "Download query must be an object");
  const query = {};
  for (const key of Object.keys(input)) {
    if (![...FILTERS, "limit", "orderBy"].includes(key)) throw failure("download_query_unsupported", "Download query field is unavailable: " + key);
    const value = input[key];
    if (value === undefined) continue;
    if (key === "id" || key === "limit") {
      if (!Number.isInteger(value) || value < 0 || value > 2147483647) throw failure("download_query_invalid", "Invalid download query " + key);
    } else if (STRINGS.has(key) || REGEXES.has(key)) {
      if (typeof value !== "string" || value.length > (REGEXES.has(key) ? 8192 : 32768)) throw failure("download_query_invalid", "Invalid download query " + key);
    } else if (NUMBERS.has(key)) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw failure("download_query_invalid", "Invalid download query " + key);
    } else if (BOOLEANS.has(key)) {
      if (typeof value !== "boolean") throw failure("download_query_invalid", "Invalid download query " + key);
    } else if (key === "state") {
      if (!["in_progress", "complete", "interrupted"].includes(value)) throw failure("download_query_invalid", "Invalid download query state");
    } else if (key === "query") {
      if (!Array.isArray(value) || value.length > 256 || value.some(term => typeof term !== "string" || term.length > 8192) || value.reduce((length, term) => length + term.length, 0) > 65536) throw failure("download_query_invalid", "Invalid download text query");
    } else if (key === "orderBy") {
      if (!Array.isArray(value) || value.length > 64 || value.some(term => typeof term !== "string" || term && !SORTS.includes(term[0] === "-" ? term.slice(1) : term))) throw failure("download_query_invalid", "Invalid download query orderBy");
    }
    query[key] = Array.isArray(value) ? value.slice() : value;
  }
  return query;
}

// URLFormatter is a browser boundary. This fallback supplies safe display text
// for ordinary URLs; a native formatter may be injected for exact locale rules.
function displayUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { return raw; }
  url.username = ""; url.password = "";
  const unicodeHost = domainToUnicode(url.hostname);
  let display = url.href;
  if (unicodeHost) display = display.replace(url.hostname, unicodeHost);
  try {
    const decoded = decodeURI(display);
    if (![...decoded].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) display = decoded;
  } catch { /* Preserve malformed escapes as their raw URL text. */ }
  return display;
}

function createTextSearch({ locale, maxComparisons = 1000000 } = {}) {
  const collator = new Intl.Collator(locale, { usage: "search", sensitivity: "base", ignorePunctuation: false });
  const segmenter = new Intl.Segmenter(locale, { granularity: "grapheme" });
  const ascii = value => [...value].every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) <= 126);
  return (term, text, budget) => {
    if (!term) return true;
    const compare = candidate => {
      if (++budget.comparisons > maxComparisons) throw failure("download_query_complexity", "Download text query exceeds its comparison budget; narrow the query");
      return collator.compare(term, candidate) === 0;
    };
    if (ascii(term) && ascii(text)) {
      for (let start = 0; start + term.length <= text.length; start++) if (compare(text.slice(start, start + term.length))) return true;
      return false;
    }
    const offsets = [...segmenter.segment(text)].map(segment => segment.index); offsets.push(text.length);
    for (let start = 0; start + 1 < offsets.length; start++) {
      for (let end = start + 1; end < offsets.length; end++) if (compare(text.slice(offsets[start], offsets[end]))) return true;
    }
    return false;
  };
}

function createDownloadQuery({ getValue = row => row.value ?? row, getNativeField = (row, key) => row.native?.[key], formatUrl = displayUrl, textSearch, locale, maxComparisons } = {}) {
  const searchText = textSearch ?? createTextSearch({ locale, maxComparisons });
  const unavailable = field => { throw failure("download_query_metadata", "Native download metadata is unavailable for " + field); };
  function field(row, key) {
    const value = getValue(row);
    if (!value || typeof value !== "object") throw failure("download_query_metadata", "Native download record is unavailable");
    if (key === "url" && getNativeField(row, "originalUrlKnown") === false) return unavailable("original URL");
    if (key === "endTime" && value.endTime === undefined) {
      const ms = getNativeField(row, "endTimeMs");
      if (ms === null) return NO_TIME_ISO;
      if (typeof ms === "number" && Number.isFinite(ms)) return new Date(ms).toISOString();
      return unavailable(key);
    }
    if (!own(value, key) || value[key] === undefined) return unavailable(key);
    const result = value[key];
    if ((STRINGS.has(key) || key === "state") && typeof result !== "string" || BOOLEANS.has(key) && typeof result !== "boolean" || (NUMBERS.has(key) || key === "id") && (typeof result !== "number" || !Number.isFinite(result))) return unavailable(key);
    return result;
  }
  function sortField(row, key) {
    if (key === "state") {
      const numeric = getNativeField(row, "stateNumeric");
      if (!Number.isInteger(numeric) || numeric < 0 || numeric > 3) return unavailable("native state order");
      return numeric;
    }
    if (key === "endTime") {
      const ms = getNativeField(row, "endTimeMs");
      if (ms === null) return NO_TIME_MS;
      if (typeof ms === "number" && Number.isFinite(ms)) return ms;
    }
    const result = field(row, key);
    if (key === "startTime" || key === "endTime") {
      const ms = Date.parse(result); return Number.isFinite(ms) ? ms : unavailable(key);
    }
    return result;
  }
  function search(rows, details) {
    if (!Array.isArray(rows)) throw failure("download_query_metadata", "Native download results must be an array");
    const query = validate(details), patterns = new Map(), budget = { comparisons: 0 };
    try {
      if ([...REGEXES.keys()].some(key => own(query, key))) {
        const { WrappedRE2 } = require("./rea-extension-download-query-vendor/re2-wasm-1.0.2/build/wasm/re2.js");
        for (const [key] of REGEXES) if (own(query, key)) {
          let pattern;
          try { pattern = new WrappedRE2(query[key], false, false, false); } catch { throw failure("download_query_regex", "RE2 could not compile " + key); }
          patterns.set(key, pattern);
          if (!pattern.ok()) throw failure("download_query_regex", "Invalid RE2 download query " + key);
        }
      }
      const immediate = ["id", "state", "filename", "exists", "opened", "paused", "bytesReceived", "totalBytes", "totalBytesGreater", "totalBytesLess", "filenameRegex"];
      const filters = Object.keys(query).filter(key => key !== "limit" && key !== "orderBy").sort((a, b) => {
        const rank = key => immediate.includes(key) ? immediate.indexOf(key) : immediate.length;
        return rank(a) - rank(b);
      });
      const selected = rows.filter(row => {
        let missingMetadata;
        for (const key of filters) {
          const wanted = query[key];
          try {
          if (REGEXES.has(key)) {
            const result = patterns.get(key).match(field(row, REGEXES.get(key)), 0, false);
            if (result.index < 0) return false;
          } else if (key === "query") {
            if (!wanted.length) continue;
            // Chromium 148 applies each term literally, including a leading '-'.
            const original = field(row, "url"), final = field(row, "finalUrl"), filename = field(row, "filename");
            const texts = [...new Set([original, final, formatUrl(original), formatUrl(final), filename])];
            if (!wanted.every(term => texts.some(text => searchText(term, text, budget)))) return false;
          } else if (key === "totalBytesGreater") {
            if (!(field(row, "totalBytes") > wanted)) return false;
          } else if (key === "totalBytesLess") {
            if (!(field(row, "totalBytes") < wanted)) return false;
          } else if (["startedBefore", "startedAfter", "endedBefore", "endedAfter"].includes(key)) {
            const actual = field(row, key.startsWith("started") ? "startTime" : "endTime");
            if (!(key.endsWith("Before") ? actual < wanted : actual > wanted)) return false;
          } else if (key === "state") {
            const numeric = getNativeField(row, "stateNumeric");
            // 148 StateEnumFromString chooses CANCELLED (2), the first native
            // state exported as "interrupted". Keep that observed distinction.
            if (numeric === undefined) return unavailable("native state filter");
            const actual = numeric === ({ in_progress: 0, complete: 1, interrupted: 2 })[wanted];
            if (!actual) return false;
          } else if (field(row, key) !== wanted) return false;
          } catch (error) {
            if (error.code !== "download_query_metadata") throw error;
            // An unrelated old history record must not block an id/filename
            // lookup merely because it has no MIME/original URL observation.
            missingMetadata ??= error;
          }
        }
        if (missingMetadata) throw missingMetadata;
        return true;
      });
      const sorters = (query.orderBy ?? []).filter(Boolean).map(term => ({ key: term[0] === "-" ? term.slice(1) : term, direction: term[0] === "-" ? -1 : 1 }));
      if (sorters.length) {
        // Validate sortable facts even if sorting a singleton never compares it.
        const keys = [...new Set(sorters.map(sorter => sorter.key))];
        const cache = new Map(selected.map(row => [row, Object.fromEntries(keys.map(key => [key, sortField(row, key)]))]));
        selected.sort((left, right) => {
          for (const { key, direction } of sorters) {
            const a = cache.get(left)[key], b = cache.get(right)[key];
            const comparison = typeof a === "string" && key !== "filename" ? Buffer.compare(Buffer.from(a), Buffer.from(b)) : a < b ? -1 : a > b ? 1 : 0;
            if (comparison) return comparison * direction;
          }
          return field(left, "id") - field(right, "id");
        });
      }
      const limit = query.limit ?? 1000;
      return limit === 0 ? selected : selected.slice(0, limit);
    } finally { for (const pattern of patterns.values()) pattern.delete(); }
  }
  return { validate, search };
}

module.exports = { createDownloadQuery, validate, FILTERS, SORTS };
