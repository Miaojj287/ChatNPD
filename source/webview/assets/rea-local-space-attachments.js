/** Durable copies of user-selected local files, owned by an immutable page ID. */
import { AttachmentSha256 } from './rea-local-space-sha256.js';
export const ATTACHMENT_DATABASE = 'rea.local-space-attachments.v1';
const HASH_CHUNK_BYTES = 1024 * 1024;
const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const owner = value => typeof value === 'string' && value.length > 0;
const meta = row => ({ id:row.id, pageId:row.pageId, name:row.name, type:row.type,
  size:row.size, sha256:row.sha256, createdAt:row.createdAt, lastModified:row.lastModified });
const valid = row => row?.version === 1 && uuid(row.id) && owner(row.pageId)
  && typeof row.name === 'string' && row.name.length > 0
  && typeof row.type === 'string'
  && Number.isSafeInteger(row.size) && row.size >= 0
  && typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256);
const canceled = () => new DOMException('页面已变化，附件操作已取消', 'AbortError');

export class LocalSpaceAttachmentStore {
  constructor({ indexedDB = globalThis.indexedDB, crypto = globalThis.crypto } = {}) {
    this.indexedDB = indexedDB; this.crypto = crypto; this.connection = null;
  }
  open() {
    if (this.connection) return this.connection;
    if (!this.indexedDB || typeof this.crypto?.randomUUID !== 'function') return Promise.reject(Error('此环境无法保存本地附件'));
    const connection = new Promise((resolve,reject) => {
      let abandoned=false;
      const request = this.indexedDB.open(ATTACHMENT_DATABASE,1);
      request.onupgradeneeded = () => {
        const files = request.result.createObjectStore('files',{keyPath:'id'});
        files.createIndex('pageId','pageId',{unique:false});
      };
      request.onerror = () => { abandoned=true; reject(request.error ?? Error('本地附件存储无法打开')); };
      request.onblocked = () => { abandoned=true; reject(Error('另一窗口正在升级附件存储，请关闭后重试')); };
      request.onsuccess = () => {
        const database = request.result;
        if(abandoned){database.close();return;}
        const clear = () => { if (this.connection === connection) this.connection = null; };
        database.onversionchange = () => { database.close(); clear(); };
        database.onclose = clear;
        resolve(database);
      };
    });
    this.connection = connection;
    void connection.catch(() => { if (this.connection === connection) this.connection = null; });
    return connection;
  }
  async transaction(mode, operation) {
    const database = await this.open();
    return new Promise((resolve,reject) => {
      const transaction = database.transaction('files',mode), files = transaction.objectStore('files');
      let result, failure;
      const abort = error => { failure = error; try { transaction.abort(); } catch {} };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure ?? transaction.error ?? Error('附件保存未完成'));
      transaction.onerror = () => { failure ??= transaction.error; };
      try { operation(files,value=>{result=value;},abort); } catch(error) { abort(error); }
    });
  }
  async digest(blob, isCurrent = () => true) {
    const digest = new AttachmentSha256(); let observed = 0;
    for(let offset=0;offset<blob.size;offset+=HASH_CHUNK_BYTES){
      if(!isCurrent())throw canceled();
      const bytes=new Uint8Array(await blob.slice(offset,offset+HASH_CHUNK_BYTES).arrayBuffer());
      observed+=bytes.length;digest.update(bytes);
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(!isCurrent())throw canceled();
    if(observed!==blob.size)throw Error('文件读取不完整，未保存附件');
    return digest.digest();
  }
  async add(pageId, files, isCurrent = () => true) {
    if (!owner(pageId) || !Array.isArray(files) || files.length === 0) throw Error('请选择文件和有效页面');
    const rows=[];
    for (const file of files) {
      if (!isCurrent()) throw canceled();
      if (!(file instanceof Blob) || !Number.isSafeInteger(file.size) || file.size < 0)
        throw Error('无法读取所选文件');
      const name = String(file.name ?? '附件') || '附件';
      const type = String(file.type ?? '');
      const blob = new Blob([file],{type});
      rows.push({version:1,id:this.crypto.randomUUID(),pageId,name,type,size:blob.size,
        sha256:await this.digest(blob,isCurrent),createdAt:new Date().toISOString(),
        lastModified:Number.isFinite(file.lastModified)?file.lastModified:null,blob});
    }
    if (!isCurrent()) throw canceled();
    const entries = await this.transaction('readwrite',(store,done,abort)=>{
      if(!isCurrent())throw canceled();
      let final;
      for(const row of rows)final=store.add(row);
      final.onsuccess=()=>{if(!isCurrent())abort(canceled());};
      done(rows.map(meta));
    });
    try{
      for(const entry of entries)await this.read(pageId,entry,isCurrent);
      return entries;
    }catch(error){await this.remove(pageId,entries.map(entry=>entry.id));throw error;}
  }
  async list(pageId) {
    if (!owner(pageId)) throw Error('附件页面无效');
    return this.transaction('readonly',(store,done)=>{
      const entries=[],request=store.index('pageId').openCursor(pageId);done(entries);
      request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;const row=cursor.value;
        entries.push(valid(row)?{...meta(row),available:true}:{id:uuid(row.id)?row.id:null,pageId,name:'无法读取的本地附件',available:false});cursor.continue();};
    });
  }
  async read(pageId, entry, isCurrent = () => true) {
    if (!owner(pageId) || !uuid(entry?.id)) throw Error('附件标识无效');
    const row=await this.transaction('readonly',(store,done)=>{
      const request=store.get(entry.id); request.onsuccess=()=>done(request.result);
    });
    if (!valid(row) || row.pageId !== pageId || row.sha256 !== entry.sha256 || row.size !== entry.size
      || !(row.blob instanceof Blob) || row.blob.size !== row.size) throw Error('本地附件不存在或已变化');
    if (await this.digest(row.blob,isCurrent) !== row.sha256) throw Error('本地附件完整性检查失败；原始文件未被改动');
    const previewLength=/\.(txt|md|csv|tsv|log|json|xml|js|mjs|ts|tsx|jsx|css|py|sh|yml|yaml|svg)$/i.test(row.name)?TEXT_PREVIEW_BYTES:12;
    return {metadata:meta(row),blob:row.blob,bytes:new Uint8Array(await row.blob.slice(0,previewLength).arrayBuffer())};
  }
  async remove(pageId, ids) {
    if (!owner(pageId) || !Array.isArray(ids) || ids.some(id=>!uuid(id))) throw Error('附件标识无效');
    return this.transaction('readwrite',(store,done)=>{
      let count=0; done(0);
      for (const id of new Set(ids)) {
        const request=store.get(id);
        request.onsuccess=()=>{if(request.result?.pageId===pageId){store.delete(id);done(++count);}};
      }
    });
  }
  async removePages(pageIds) {
    const removed=new Set(pageIds);
    return this.transaction('readwrite',(store,done)=>{
      let count=0; done(0); const request=store.index('pageId').openKeyCursor();
      request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;
        if(removed.has(cursor.key)){store.delete(cursor.primaryKey);done(++count);}cursor.continue();};
    });
  }
  async removeOrphans(isLivePage) {
    return this.transaction('readwrite',(store,done,abort)=>{
      let count=0; done(0); const request=store.index('pageId').openKeyCursor();
      request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;
        try { if(isLivePage(cursor.key)===false){store.delete(cursor.primaryKey);done(++count);}cursor.continue(); }
        catch(error){abort(error);} };
    });
  }
}

export function localAttachmentPreview(entry, bytes) {
  const start=Array.from(bytes.subarray(0,12)), text=String.fromCharCode(...start);
  const image=start[0]===0x89&&text.slice(1,4)==='PNG'?'image/png'
    :start[0]===0xff&&start[1]===0xd8&&start[2]===0xff?'image/jpeg'
    :text.startsWith('GIF87a')||text.startsWith('GIF89a')?'image/gif'
    :text.startsWith('RIFF')&&text.slice(8,12)==='WEBP'?'image/webp':null;
  if(image)return{kind:'image',mimeType:image};
  if(/\.(txt|md|csv|tsv|log|json|xml|js|mjs|ts|tsx|jsx|css|py|sh|yml|yaml|svg)$/i.test(entry.name)) {
    const truncated=entry.size>bytes.length;
    try{return{kind:'text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:truncated}),truncated,shownBytes:bytes.length};}catch{}
  }
  return{kind:'download',message:'此格式请下载后使用本机应用打开；保存的完整文件内容保持保留'};
}

export async function pickLocalSpaceFiles() {
  const original=await import('./browser-file-attachments-8d4b5d03a2c9.js');
  original.a();
  return original.o({allowMultiple:true});
}
