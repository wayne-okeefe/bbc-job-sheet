const utf8 = new TextEncoder();
export const decodeText = bytes => new TextDecoder("utf-8",{fatal:true}).decode(bytes);

function parameters(iv, label) {
  return {name:"AES-GCM", iv, additionalData:utf8.encode("bbc-share-v1/" + label), tagLength:128};
}
export async function unlockKey(phrase, salt) {
  const words = phrase.trim().toLowerCase().split(/[\s-]+/).join(" ");
  const password = await crypto.subtle.importKey("raw", utf8.encode(words), "PBKDF2", false, ["deriveKey"]);
  const saltBytes = Uint8Array.from(atob(salt), c => c.charCodeAt(0));
  return crypto.subtle.deriveKey({name:"PBKDF2",salt:saltBytes,iterations:600000,hash:"SHA-256"}, password,
    {name:"AES-GCM",length:256}, false, ["encrypt","decrypt"]);
}
export function openBytes(key, label, value) {
  const data = new Uint8Array(value);
  return crypto.subtle.decrypt(parameters(data.subarray(0,12),label), key, data.subarray(12));
}
async function sealBytes(key, label, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(parameters(iv,label), key, value);
  const result = new Uint8Array(iv.length + ciphertext.byteLength);
  result.set(iv); result.set(new Uint8Array(ciphertext),iv.length);
  return result.buffer;
}
export class DeviceStore {
  constructor(key, namespace, sheetId) {
    this.key = key;
    this.namespace = namespace;
    this.sheetId = sheetId;
  }
  async open() {
    if (!this.connection) {
      this.connection = new Promise((resolve,reject) => {
        const request = indexedDB.open("bbc-private-checklist-" + this.namespace,1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("sheets");
          request.result.createObjectStore("files");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Device storage is busy."));
      });
    }
    return this.connection;
  }
  close() {
    this.connection?.then(db => db.close()).catch(() => {});
  }
  async read(store, id) {
    if (store !== "sheets" && store !== "files") throw new Error("Unknown store.");
    const db = await this.open();
    const record = await new Promise((resolve,reject) => {
      const request = db.transaction(store).objectStore(store).get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!record) return null;
    const bytes = await openBytes(this.key,store+"/"+id,record.bytes);
    return store === "sheets" ? {revision:record.revision,model:JSON.parse(decodeText(bytes))} : bytes;
  }
  async write({model,revision,files}) {
    if (model.id !== this.sheetId) throw new Error("Unknown sheet.");
    const id = model.id;
    const encryptedModel = await sealBytes(this.key,"sheets/"+id,utf8.encode(JSON.stringify(model)));
    const encryptedFiles = await Promise.all(files.map(async ([fileId,bytes]) => {
      const name = id+"/"+fileId;
      return [name,{bytes:await sealBytes(this.key,"files/"+name,bytes)}];
    }));
    const present = new Set(model.references.flatMap(group => group.items.map(item => id+"/"+item.id)));
    const db = await this.open();
    return new Promise((resolve,reject) => {
      let conflict = false;
      const tx = db.transaction(["sheets","files"],"readwrite");
      const sheets = tx.objectStore("sheets"), attachments = tx.objectStore("files");
      const current = sheets.get(id);
      current.onsuccess = () => {
        if ((current.result?.revision || 0) !== revision) {
          conflict = true; tx.abort(); return;
        }
        for (const [name,value] of encryptedFiles) attachments.put(value,name);
        const keys = attachments.openKeyCursor(IDBKeyRange.bound(id+"/",id+"/\uffff"));
        keys.onsuccess = () => {
          const cursor = keys.result;
          if (!cursor) return;
          if (!present.has(cursor.key)) attachments.delete(cursor.key);
          cursor.continue();
        };
        sheets.put({revision:revision+1,bytes:encryptedModel},id);
      };
      tx.oncomplete = () => resolve(revision+1);
      tx.onabort = () => reject(new Error(conflict ? "Another tab saved this sheet" : "Device storage could not save the changes."));
    });
  }
}
