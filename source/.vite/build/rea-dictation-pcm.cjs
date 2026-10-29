"use strict";

function audioFormat(value) {
  const rate = value?.sampleRate;
  if (value?.inputMode !== "pcm" || value.channels !== 1 || typeof rate !== "number" ||
      !Number.isFinite(rate) || rate < 8000 || rate > 192000) throw Error("本机听写音频格式无效");
  return { inputMode:"pcm", sampleRate:rate, channels:1 };
}

function audioPacket(value, expectedSequence) {
  if (!value || !Number.isSafeInteger(value.sequence) || value.sequence !== expectedSequence) throw Error("本机听写音频顺序无效");
  let bytes;
  if (Buffer.isBuffer(value.pcm)) bytes = value.pcm;
  else if (value.pcm instanceof Uint8Array) bytes = Buffer.from(value.pcm.buffer, value.pcm.byteOffset, value.pcm.byteLength);
  else if (value.pcm instanceof ArrayBuffer) bytes = Buffer.from(value.pcm);
  else throw Error("本机听写音频数据无效");
  if (!bytes.length || bytes.length > 32768 || bytes.length % 4 !== 0) throw Error("本机听写音频数据无效");
  return JSON.stringify({type:"audio",sequence:value.sequence,data:bytes.toString("base64")})+"\n";
}

module.exports = {audioFormat,audioPacket};
