// Turns the single-file build into the hosted form: a small index.html, the heavy data and art in
// separate files, and a service worker (sw.js) so the installed web app opens without a connection.
//
//   1. copy the fresh single-file build over index.html
//   2. node tools/split.mjs
//   3. node tests/smoke.mjs        (optional but recommended)
//   4. commit and push everything, including assets/, data/ and sw.js
//
// The single-file and APK copies are not touched: this only rewrites the hosted copy in this folder.
// It changes no app code beyond three declarations (BOOKS, XREF_TEXT and embedded pictures/sound),
// and stops with an error if the build no longer has the shape it expects.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = (...a) => path.join(ROOT, ...a);
const sha = b => crypto.createHash("sha1").update(b).digest("hex").slice(0, 12);
const die = m => { console.error("split: " + m); process.exit(1); };
const MB = n => (n / 1048576).toFixed(2) + " MB";

let html = fs.readFileSync(P("index.html"), "utf8");
if(html.includes('name="tafsir-split"')) die("index.html is already split. Copy a fresh single-file build over it first.");
const before = Buffer.byteLength(html);

for(const d of ["assets", "data"]){ fs.rmSync(P(d), { recursive:true, force:true }); fs.mkdirSync(P(d)); }
const files = new Set();                                 // everything the service worker stores
const write = (rel, buf) => { fs.writeFileSync(P(rel), buf); files.add(rel); return rel; };

// ---- 1. book data and cross-reference text: one file each, loaded when first needed ----
const lazy = {};                                         // name -> { key: file }
{ const m = /const BOOKS = \{\n((?:  [A-Z0-9]{3}:\{ inter:.*\n)+)\};/.exec(html);
  if(!m) die("could not find the BOOKS table (const BOOKS = { MAT:{ inter:… }, … };)");
  lazy.books = {};
  for(const line of m[1].trimEnd().split("\n")){
    const code = line.slice(2, 5), body = line.slice(6).replace(/,\s*$/, "");
    const js = `__fill("books",{${code}:${body}});\n`;
    lazy.books[code] = write(`data/${code.toLowerCase()}.${sha(js)}.js`, js); }
  html = html.replace(m[0], () => `const BOOKS = __lazy("books", __FILES.books);`); }
{ const m = /^const XREF_TEXT = (\{.*\});[ \t]*$/m.exec(html);
  if(!m) die("could not find the cross-reference text (const XREF_TEXT = {…};)");
  const js = `__fill("xref",${m[1]});\n`, f = write(`data/xref.${sha(js)}.js`, js);
  lazy.xref = Object.fromEntries(Object.keys(JSON.parse(m[1])).map(k => [k, f]));
  html = html.replace(m[0], () => `const XREF_TEXT = __lazy("xref", __FILES.xref);`); }

// ---- 2. embedded pictures and sound (not fonts): real files, fetched only when a screen uses them ----
const EXT = { "image/webp":"webp", "image/png":"png", "image/jpeg":"jpg", "audio/mpeg":"mp3" };
let media = 0;
html = html.replace(/data:(image\/(?:webp|png|jpeg)|audio\/mpeg);base64,([A-Za-z0-9+\/]+=*)/g, (all, type, b64) => {
  if(b64.length < 4096) return all;                      // small icons stay inline
  const buf = Buffer.from(b64, "base64"); media++;
  return write(`assets/${sha(buf)}.${EXT[type]}`, buf); });
if(!media) die("found no embedded pictures or sound to move out");

// ---- 3. the loader, placed just before the app's own script ----
// BOOKS and XREF_TEXT keep working as plain objects. On a first visit the book being read loads before
// the app starts, the rest loads shortly after the first screen, and anything asked for earlier is
// fetched on the spot.
const loader = `<script>
var __FILES=${JSON.stringify(lazy)}, __LZ={h:{},p:{}};
function __fill(n,d){ var h=__LZ.h[n], p=__LZ.p[n]||(__LZ.p[n]={}); for(var k in d){ p[k]=d[k];
  if(h) Object.defineProperty(h,k,{value:d[k],enumerable:true,configurable:true,writable:true}); } }
function __sync(f){ try{ var x=new XMLHttpRequest(); x.open("GET",f,false); x.send(); if(x.status===200) (0,eval)(x.responseText); }catch(e){} }
function __lazy(n,files){ var h=__LZ.h[n]={}, p=__LZ.p[n]||{};
  Object.keys(files).forEach(function(k){ if(k in p){ h[k]=p[k]; return; }
    Object.defineProperty(h,k,{enumerable:true,configurable:true,get:function(){ __sync(files[k]);
      var d=Object.getOwnPropertyDescriptor(h,k); return d.get ? undefined : d.value; }}); });
  return h; }
(function(){ var b="MAT"; try{ b=(JSON.parse(localStorage.getItem("tafsirProto")||"{}")||{}).book||b; }catch(e){}
  var first={}, n, k; first[__FILES.books[b]||__FILES.books.MAT]=1;
  // Once the service worker holds the app, every data file is on the phone: load them all now, so nothing
  // waits on a connection later (a blocking request cannot be answered from the phone's copy).
  if(navigator.serviceWorker && navigator.serviceWorker.controller) for(n in __FILES) for(k in __FILES[n]) first[__FILES[n][k]]=1;
  Object.keys(first).forEach(function(f){ document.write('<script src="'+f+'"><\\/script>'); }); })();
addEventListener("load",function(){ setTimeout(function(){ var want={};
  for(var n in __FILES) for(var k in __FILES[n]) if(!(k in (__LZ.p[n]||{}))) want[__FILES[n][k]]=1;
  Object.keys(want).forEach(function(f){ var s=document.createElement("script"); s.src=f; s.async=true; document.head.appendChild(s); }); },1500);
  if("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function(){}); });
</script>
`;
{ const at = html.lastIndexOf("<script>", html.indexOf('const BOOKS = __lazy("books"'));
  if(at < 0) die("could not find the app's <script> block");
  html = html.slice(0, at) + loader + html.slice(at); }

// ---- 4. mark the page as split, then write it and the service worker ----
{ const tag = '<meta charset="UTF-8">'; if(!html.includes(tag)) die("could not find " + tag);
  const version = sha(html + [...files].sort().join("\n"));
  html = html.replace(tag, () => `${tag}\n<meta name="tafsir-split" content="${version}">`);
  fs.writeFileSync(P("index.html"), html);
  const shell = ["index.html", "manifest.webmanifest", ...fs.readdirSync(ROOT).filter(f => /^icon-.*\.png$/.test(f))];
  const sw = fs.readFileSync(P("tools", "sw.template.js"), "utf8")
    .replace("__VERSION__", version).replace("__FILES__", JSON.stringify([...shell, ...[...files].sort()]));
  fs.writeFileSync(P("sw.js"), sw);

  const size = f => fs.statSync(P(f)).size, sum = pre => [...files].filter(f => f.startsWith(pre)).reduce((a, f) => a + size(f), 0);
  console.log(`split ${version}: index.html ${MB(before)} -> ${MB(size("index.html"))}`);
  console.log(`  data/    ${[...files].filter(f => f.startsWith("data/")).length} files, ${MB(sum("data/"))}`);
  console.log(`  assets/  ${[...files].filter(f => f.startsWith("assets/")).length} files, ${MB(sum("assets/"))} (from ${media} embedded pictures and clips)`);
  console.log(`  sw.js    stores ${shell.length + files.size} files for offline use`); }
