import {DeviceStore, decodeText, openBytes, unlockKey} from "./device.js";

const el = id => document.getElementById(id);
let session = null, attempt = 0;
async function fetchBytes(path) {
  const response = await fetch(path,{credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer"});
  if (!response.ok) throw new Error("The job sheet is unavailable. Check the link with Wayne.");
  return response.arrayBuffer();
}
function lockSheet() {
  attempt++;
  if (session) {
    session.port.close(); session.store.close(); session.frame.remove(); session = null;
  }
  el("workspace").hidden = true; el("gate").hidden = false;
  el("code").type = "password"; el("code").value = "";
  el("show").setAttribute("aria-pressed","false"); el("show").textContent = "Show";
  el("open").disabled = false; el("message").textContent = "";
}
async function reply(active, message) {
  const {number,method,args} = message;
  if (session !== active) return;
  try {
    let result;
    if (method === "open") { await active.store.open(); result = true; }
    else if (method === "read") result = await active.store.read(args.store,args.id);
    else if (method === "save") result = await active.store.write(args);
    else if (method === "media") {
      const filename = active.files[args.id];
      if (filename && /^[a-f0-9]{32}\.bin$/.test(filename)) {
        const path = "data/"+filename;
        result = await openBytes(active.key,path,await fetchBytes("./"+path));
      } else result = null;
    } else throw new Error("Unknown operation.");
    if (session === active) active.port.postMessage({number,result},result instanceof ArrayBuffer ? [result] : []);
  } catch (error) {
    if (session === active) active.port.postMessage({number,error:error.message || "Unable to complete this operation."});
  }
}
function showSheet(bundle,key,namespace) {
  const frame = document.createElement("iframe");
  frame.title = "BBC job sheet";
  frame.setAttribute("sandbox","allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox");
  frame.setAttribute("allow","fullscreen");
  frame.referrerPolicy = "no-referrer";
  const channel = new MessageChannel();
  const active = {frame,key,files:bundle.files,port:channel.port1,store:new DeviceStore(key,namespace,bundle.id)};
  session = active;
  active.port.onmessage = event => reply(active,event.data);
  frame.addEventListener("load",() => {
    if (session === active) frame.contentWindow.postMessage({type:"bbc-private-port",hash:location.hash},"*",[channel.port2]);
  },{once:true});
  frame.srcdoc = bundle.html;
  el("gate").hidden = true; el("workspace").hidden = false;
  el("frame-slot").append(frame);
  el("code").value = ""; el("message").textContent = "";
}
el("show").addEventListener("click",() => {
  const reveal = el("code").type === "password";
  el("code").type = reveal ? "text" : "password";
  el("show").setAttribute("aria-pressed",String(reveal)); el("show").textContent = reveal ? "Hide" : "Show";
});
el("lock").addEventListener("click",() => {lockSheet();el("code").focus();});
el("unlock").addEventListener("submit",async event => {
  event.preventDefault();
  if (el("open").disabled) return;
  const run = ++attempt;
  el("open").disabled = true; el("message").textContent = "Opening the job sheet…";
  try {
    if (!globalThis.crypto?.subtle) throw new Error("Use the HTTPS link in a current browser to open the sheet.");
    const [configBytes,packed] = await Promise.all([fetchBytes("./lock.json"),fetchBytes("./sheet.bin")]);
    const config = JSON.parse(decodeText(configBytes));
    const key = await unlockKey(el("code").value,config.salt);
    let bytes;
    try { bytes = await openBytes(key,"sheet.bin",packed); }
    catch { throw new Error("That passphrase didn’t unlock the sheet. Check the words and try again."); }
    if (run === attempt) showSheet(JSON.parse(decodeText(bytes)),key,config.salt);
  } catch (error) {
    if (run === attempt) {el("message").textContent = error.message || "Unable to open the sheet.";el("code").focus();}
  } finally { if (run === attempt) el("open").disabled = false; }
});
window.addEventListener("pagehide",lockSheet);
