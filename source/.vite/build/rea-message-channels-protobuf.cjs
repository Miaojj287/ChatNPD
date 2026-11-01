"use strict";
// Feishu pbbp2 Frame wire layout, verified against larksuite/node-sdk.
// This bounded codec preserves uint64 identifiers as BigInt and skips unknown fields.
const LIMIT = 1024 * 1024;
function varint(value) {
  let n = BigInt(value ?? 0); if (n < 0n || n > 0xffffffffffffffffn) throw Error("Invalid protobuf integer");
  const out = []; do { let b = Number(n & 127n); n >>= 7n; out.push(b | (n ? 128 : 0)); } while (n);
  return Buffer.from(out);
}
function fields(buffer) {
  const b = Buffer.from(buffer); if (b.length > LIMIT) throw Error("Frame too large");
  let p = 0; const out = [];
  const read = () => { let n = 0n; for (let i = 0; i < 10; i++) { if (p >= b.length) throw Error("Truncated frame"); const c = b[p++]; n |= BigInt(c & 127) << BigInt(i * 7); if (!(c & 128)) return n; } throw Error("Invalid varint"); };
  while (p < b.length) {
    const tag = Number(read()), wire = tag & 7, field = tag >>> 3; if (!field) throw Error("Invalid field");
    if (wire === 0) out.push([field, read()]);
    else if (wire === 2) { const n = Number(read()); if (!Number.isSafeInteger(n) || n > LIMIT || p + n > b.length) throw Error("Truncated bytes"); out.push([field,b.subarray(p,p+n)]); p += n; }
    else if (wire === 1 || wire === 5) { p += wire === 1 ? 8 : 4; if (p > b.length) throw Error("Truncated fixed field"); }
    else throw Error("Unsupported wire type");
  } return out;
}
const bytes = (id, v) => { const b = Buffer.from(v); return Buffer.concat([varint(id*8+2),varint(b.length),b]); };
function encode(frame) {
  const out = [1,2,3,4].map((id,i) => Buffer.concat([varint(id*8),varint(frame[["SeqID","LogID","service","method"][i]] ?? 0)]));
  for (const h of frame.headers ?? []) out.push(bytes(5,Buffer.concat([bytes(1,h.key),bytes(2,h.value)])));
  for (const [id,key] of [[6,"payloadEncoding"],[7,"payloadType"],[8,"payload"],[9,"LogIDNew"]]) if (frame[key] != null) out.push(bytes(id,frame[key]));
  const b=Buffer.concat(out);if(b.length>LIMIT)throw Error("Frame too large");return b;
}
function decode(buffer) {
  const out={headers:[]};
  for(const [id,value] of fields(buffer)) {
    if(id<=4) { if(typeof value!=="bigint")throw Error("Invalid numeric field");out[["SeqID","LogID","service","method"][id-1]]=id<3?value:Number(value); }
    else if(id===5) { const h={};for(const [k,v] of fields(value)) if(k===1||k===2)h[k===1?"key":"value"]=v.toString("utf8");if(typeof h.key!=="string"||typeof h.value!=="string")throw Error("Invalid header");out.headers.push(h); }
    else if(id>=6&&id<=9)out[{6:"payloadEncoding",7:"payloadType",8:"payload",9:"LogIDNew"}[id]]=id===8?value:value.toString("utf8");
  } if(["SeqID","LogID","service","method"].some(k=>out[k]==null))throw Error("Missing frame fields");return out;
}
module.exports={encode,decode};
