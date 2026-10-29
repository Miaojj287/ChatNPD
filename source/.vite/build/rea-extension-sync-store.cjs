"use strict";
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const QUOTAS = Object.freeze({ QUOTA_BYTES: 102400, QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512,
  MAX_WRITE_OPERATIONS_PER_MINUTE: 120, MAX_WRITE_OPERATIONS_PER_HOUR: 1800, MAX_SUSTAINED_WRITE_OPERATIONS_PER_MINUTE: 1000000 });
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
function dictionary(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function validate(values) {
  if (!dictionary(values)) throw TypeError("Storage items must be an object");
  const keys = Object.keys(values); if (keys.length > QUOTAS.MAX_ITEMS) throw Error("MAX_ITEMS quota exceeded");
  let bytes = 0;
  for (const key of keys) {
    const encoded = JSON.stringify(values[key]); if (encoded === undefined) throw TypeError("Storage values must be JSON serializable");
    const size = Buffer.byteLength(key) + Buffer.byteLength(encoded);
    if (size > QUOTAS.QUOTA_BYTES_PER_ITEM) throw Error("QUOTA_BYTES_PER_ITEM quota exceeded"); bytes += size;
  }
  if (bytes > QUOTAS.QUOTA_BYTES) throw Error("QUOTA_BYTES quota exceeded"); return bytes;
}
function fileFor(home, id) {
  if (!/^[a-p]{32}$/.test(id)) throw Error("Invalid extension identity");
  return path.join(home, "browser-extensions", "sync-settings", id, "state.json");
}
function empty(values = {}) { validate(values); return { version: 1, revision: 0, accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS", writes: [], values: clone(values) }; }
function read(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false }); if (!info) return empty();
  if (!info.isFile() || info.isSymbolicLink() || info.size > 512 * 1024) throw Error("Invalid sync settings file");
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !["TRUSTED_CONTEXTS", "TRUSTED_AND_UNTRUSTED_CONTEXTS"].includes(value.accessLevel) ||
      !Array.isArray(value.writes) || value.writes.length > QUOTAS.MAX_WRITE_OPERATIONS_PER_HOUR || value.writes.some(n => !Number.isSafeInteger(n) || n < 0)) throw Error("Invalid sync settings file");
  validate(value.values); return value;
}
function write(file, value) {
  const root = path.dirname(file); fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(root) !== root || !fs.lstatSync(root).isDirectory()) throw Error("Invalid sync settings directory");
  const temporary = file + "." + randomUUID() + ".tmp";
  try { fs.writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
}
function createStore({ home, now = Date.now, persist = write, notify = () => {} }) {
  function call(id, trusted, method, args = []) {
    if (!Array.isArray(args) || args.length > 1) throw TypeError("Invalid storage arguments");
    const file = fileFor(home, id), state = read(file), input = args[0];
    if (!trusted && state.accessLevel === "TRUSTED_CONTEXTS") throw Error("Access to storage is not allowed from this context");
    function keys(value, defaults = false) {
      if (value == null) return Object.keys(state.values);
      if (typeof value === "string") return [value];
      if (Array.isArray(value) && value.every(k => typeof k === "string")) return value;
      if (defaults && dictionary(value)) return Object.keys(value);
      throw TypeError("Storage keys must be a string, string array, or null");
    }
    if (method === "get") {
      const result = Object.create(null); for (const key of keys(input, true)) {
        if (own(state.values, key)) result[key] = state.values[key]; else if (dictionary(input)) result[key] = input[key];
      } return clone(result);
    }
    if (method === "getKeys") { if (args.length) throw TypeError("getKeys does not accept arguments"); return Object.keys(state.values); }
    if (method === "getBytesInUse") return keys(input).reduce((size, key) => size + (own(state.values, key) ? Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(state.values[key])) : 0), 0);
    const next = clone(state), changes = Object.create(null);
    if (method === "setAccessLevel") {
      if (!trusted || !dictionary(input) || !["TRUSTED_CONTEXTS", "TRUSTED_AND_UNTRUSTED_CONTEXTS"].includes(input.accessLevel)) throw Error("Invalid storage access level or context");
      next.accessLevel = input.accessLevel;
    } else if (["set", "remove", "clear"].includes(method)) {
      if (method === "set") {
        if (!dictionary(input)) throw TypeError("Storage items must be an object");
        for (const key of Object.keys(input)) {
          const existed = own(state.values, key), value = clone(input[key]);
          if (!existed || JSON.stringify(state.values[key]) !== JSON.stringify(value)) {
            changes[key] = { ...(existed ? { oldValue: state.values[key] } : {}), newValue: value };
            Object.defineProperty(next.values, key, { value, writable: true, enumerable: true, configurable: true });
          }
        }
      } else {
        if (method === "clear" && args.length) throw TypeError("clear does not accept arguments");
        if (method === "remove" && (args.length !== 1 || input == null)) throw TypeError("Storage remove requires keys");
        for (const key of method === "clear" ? Object.keys(state.values) : keys(input)) if (own(state.values, key)) { changes[key] = { oldValue: state.values[key] }; delete next.values[key]; }
      }
      validate(next.values); const at = now(); next.writes = next.writes.filter(n => n > at - 3600000);
      if (next.writes.filter(n => n > at - 60000).length >= QUOTAS.MAX_WRITE_OPERATIONS_PER_MINUTE) throw Error("MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded");
      if (next.writes.length >= QUOTAS.MAX_WRITE_OPERATIONS_PER_HOUR) throw Error("MAX_WRITE_OPERATIONS_PER_HOUR quota exceeded"); next.writes.push(at);
    } else throw Error("Unsupported sync storage method");
    next.revision++; persist(file, next);
    if (Object.keys(changes).length) notify(id, { revision: next.revision, changes: clone(changes), accessLevel: next.accessLevel });
    return undefined;
  }
  return { call, read: id => read(fileFor(home, id)) };
}
module.exports = { createStore, fileFor, read, write, empty, validate, QUOTAS };
