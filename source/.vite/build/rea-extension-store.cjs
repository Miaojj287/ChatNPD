"use strict";
// Read a private Chromium extension ValueStore snapshot without opening LevelDB.
// Its native database is copied intact after validation; no values are logged.
const fs = require("node:fs"), path = require("node:path"), { createHash } = require("node:crypto");
const MAX_BYTES = 128 * 1024 * 1024, MAX_KEYS = 100000;
const utf8 = new TextDecoder("utf-8", { fatal: true });
function invalid() { const error = Error("扩展存储无效或不兼容"); error.reason = "invalid_storage"; throw error; }
function check(value) { if (!value) invalid(); }
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0x82f63b78 ^ c >>> 1 : c >>> 1; return c >>> 0; });
function crc(bytes) { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ c >>> 8; return (c ^ 0xffffffff) >>> 0; }
function masked(bytes) { const c = crc(bytes); return ((c >>> 15 | c << 17) + 0xa282ead8) >>> 0; }
function cursor(bytes) {
  let at = 0;
  return { get at() { return at; }, get remaining() { return bytes.length - at; },
    number() { let value = 0n; for (let shift = 0n; shift <= 63n; shift += 7n) { check(at < bytes.length); const b = bytes[at++]; check(shift !== 63n || b <= 1); value |= BigInt(b & 127) << shift; if (!(b & 128)) { check(value <= BigInt(Number.MAX_SAFE_INTEGER)); return Number(value); } } invalid(); },
    take(length) { check(Number.isSafeInteger(length) && length >= 0 && at + length <= bytes.length); const b = bytes.subarray(at, at + length); at += length; return b; },
    string() { return this.take(this.number()); },
  };
}
function records(bytes) {
  const result = []; let at = 0, fragments = null, size = 0;
  while (at < bytes.length) {
    const end = Math.min(bytes.length, at + 32768 - at % 32768);
    if (end - at < 7) { check(bytes.subarray(at, end).every(b => b === 0)); at = end; continue; }
    const sum = bytes.readUInt32LE(at), length = bytes.readUInt16LE(at + 4), type = bytes[at + 6];
    if (!sum && !length && !type) { check(bytes.subarray(at, end).every(b => b === 0)); at = end; continue; }
    check(type >= 1 && type <= 4 && at + 7 + length <= end);
    const payload = bytes.subarray(at + 7, at + 7 + length);
    check(sum === masked(Buffer.concat([Buffer.from([type]), payload]))); at += 7 + length;
    if (type === 1) { check(fragments === null); result.push(payload); }
    else if (type === 2) { check(fragments === null); fragments = [payload]; size = length; }
    else { check(fragments !== null); size += length; check(size <= MAX_BYTES); fragments.push(payload); if (type === 4) { result.push(Buffer.concat(fragments)); fragments = null; } }
    check(result.length <= MAX_KEYS);
  }
  check(fragments === null); return result;
}
function snappy(bytes) {
  const input = cursor(bytes), size = input.number(); check(size <= 32 * 1024 * 1024);
  const output = Buffer.alloc(size); let at = 0;
  while (input.remaining) {
    const tag = input.take(1)[0], kind = tag & 3; let length, offset;
    if (kind === 0) {
      length = tag >>> 2;
      if (length >= 60) { const n = length - 59; check(n <= 4); const b = input.take(n); length = 0; for (let i = 0; i < n; i++) length += b[i] * 2 ** (8 * i); }
      length++; check(at + length <= size); input.take(length).copy(output, at); at += length;
    } else {
      if (kind === 1) { length = 4 + (tag >>> 2 & 7); offset = (tag & 224) * 8 + input.take(1)[0]; }
      else { length = 1 + (tag >>> 2); offset = kind === 2 ? input.take(2).readUInt16LE() : input.take(4).readUInt32LE(); }
      check(offset > 0 && offset <= at && at + length <= size);
      for (let i = 0; i < length; i++) output[at + i] = output[at + i - offset]; at += length;
    }
  }
  check(at === size); return output;
}
function entries(bytes) {
  check(bytes.length >= 8); const n = bytes.readUInt32LE(bytes.length - 4);
  check(n >= 1 && n <= (bytes.length - 4) / 4); const boundary = bytes.length - (n + 1) * 4;
  const restarts = []; for (let i = 0; i < n; i++) { const offset = bytes.readUInt32LE(boundary + i * 4); check(i === 0 ? offset === 0 : offset > restarts[i - 1]); check(offset < boundary || boundary === 0 && n === 1); restarts.push(offset); }
  const input = cursor(bytes.subarray(0, boundary)), result = [], observedRestarts = new Set(); let previous = Buffer.alloc(0);
  while (input.remaining) {
    const at = input.at, shared = input.number(), unshared = input.number(), length = input.number();
    check(shared <= previous.length && shared + unshared <= 1024 * 1024);
    if (restarts.includes(at)) { check(shared === 0); observedRestarts.add(at); }
    const key = Buffer.concat([previous.subarray(0, shared), input.take(unshared)]), value = input.take(length);
    result.push({ key, value }); previous = key; check(result.length <= MAX_KEYS);
  }
  check(boundary === 0 || restarts.every(x => observedRestarts.has(x))); return result;
}
function table(bytes) {
  check(bytes.length >= 48 && bytes.readBigUInt64LE(bytes.length - 8) === 0xdb4775248b80fb57n);
  const footer = cursor(bytes.subarray(bytes.length - 48, bytes.length - 8));
  const meta = { offset: footer.number(), size: footer.number() }, index = { offset: footer.number(), size: footer.number() };
  check(footer.take(footer.remaining).every(b => b === 0));
  const ranges = [];
  function block(handle) {
    const { offset, size } = handle; check(size <= 32 * 1024 * 1024 && offset + size + 5 <= bytes.length - 48);
    check(!ranges.some(r => offset < r.end && r.start < offset + size + 5)); ranges.push({ start: offset, end: offset + size + 5 });
    const type = bytes[offset + size], raw = bytes.subarray(offset, offset + size);
    check(bytes.readUInt32LE(offset + size + 1) === masked(bytes.subarray(offset, offset + size + 1)));
    check(type === 0 || type === 1); return type === 1 ? snappy(raw) : raw;
  }
  const metas = entries(block(meta)); for (const entry of metas) { const h = cursor(entry.value); const handle = { offset: h.number(), size: h.number() }; check(h.remaining === 0); block(handle); }
  const indices = entries(block(index)), result = [];
  for (const entry of indices) { const h = cursor(entry.value); const handle = { offset: h.number(), size: h.number() }; check(h.remaining === 0); result.push(...entries(block(handle))); check(result.length <= MAX_KEYS); }
  return result;
}
function readStore(directory, { includeValues = false } = {}) {
  let bytesRead = 0; const names = fs.readdirSync(directory);
  check(names.length <= 2000 && names.every(n => /^(CURRENT|LOCK|LOG(?:\.old)?|MANIFEST-\d+|\d+\.(?:ldb|sst|log|dbtmp))$/.test(n)));
  function read(name) { check(names.includes(name)); const file = path.join(directory, name), info = fs.lstatSync(file); check(info.isFile() && !info.isSymbolicLink() && info.size <= 32 * 1024 * 1024); bytesRead += info.size; check(bytesRead <= MAX_BYTES); return fs.readFileSync(file); }
  const current = utf8.decode(read("CURRENT")); check(/^MANIFEST-\d+\n$/.test(current));
  const manifest = records(read(current.trim())), tables = new Map(); let log = null, previousLog = 0;
  for (const record of manifest) {
    const input = cursor(record);
    while (input.remaining) {
      const tag = input.number();
      if (tag === 1) check(utf8.decode(input.string()) === "leveldb.BytewiseComparator");
      else if (tag === 2) log = input.number();
      else if (tag === 9) previousLog = input.number();
      else if (tag === 3 || tag === 4) input.number();
      else if (tag === 5) { check(input.number() < 7); input.string(); }
      else if (tag === 6) { const level = input.number(), number = input.number(); tables.delete(level + ":" + number); }
      else if (tag === 7) { const level = input.number(), number = input.number(), size = input.number(); check(level < 7); input.string(); input.string(); tables.set(level + ":" + number, { number, size }); }
      else invalid();
    }
  }
  check(log !== null); const values = new Map(); let sequence = 0n;
  function value(key, raw, seq, type) {
    check(key.length <= 1024 * 1024 && (type === 0 || type === 1));
    const name = utf8.decode(key), previous = values.get(name);
    if (previous?.seq === seq) check(type === previous.type && raw.equals(previous.raw));
    if (!previous || seq > previous.seq) values.set(name, { seq, type, raw });
    if (seq > sequence) sequence = seq; check(values.size <= MAX_KEYS);
  }
  for (const { number, size } of tables.values()) {
    const prefix = String(number).padStart(6, "0"), choices = [prefix + ".ldb", prefix + ".sst"].filter(n => names.includes(n)); check(choices.length === 1);
    const bytes = read(choices[0]); check(bytes.length === size);
    for (const entry of table(bytes)) { check(entry.key.length >= 8); const trailer = entry.key.readBigUInt64LE(entry.key.length - 8); value(entry.key.subarray(0, -8), entry.value, trailer >> 8n, Number(trailer & 255n)); }
  }
  for (const name of names.filter(n => /^\d+\.log$/.test(n) && (Number(n.split(".")[0]) >= log || Number(n.split(".")[0]) === previousLog)).sort()) {
    for (const record of records(read(name))) {
      check(record.length >= 12); const seq = record.readBigUInt64LE(), count = record.readUInt32LE(8); check(count <= MAX_KEYS && seq + BigInt(count) <= 1n << 56n);
      const input = cursor(record.subarray(12));
      for (let i = 0; i < count; i++) { const type = input.take(1)[0], key = input.string(); check(type === 0 || type === 1); value(key, type === 1 ? input.string() : Buffer.alloc(0), seq + BigInt(i), type); }
      check(input.remaining === 0);
    }
  }
  const hash = createHash("sha256"), decoded = Object.create(null); let keys = 0;
  for (const [name, entry] of [...values].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) if (entry.type === 1) {
    // Chromium stores each Value as JSON. Reject data that its backend may repair.
    try { const value = JSON.parse(utf8.decode(entry.raw)); if (includeValues) decoded[name] = value; } catch { invalid(); }
    hash.update(JSON.stringify([name, utf8.decode(entry.raw)]) + "\n"); keys++;
  }
  return { keys, sequence: sequence.toString(), bytesRead, semanticSha256: hash.digest("hex"), ...(includeValues ? { values: decoded } : {}) };
}
module.exports = { readStore, records, table, snappy, masked };
