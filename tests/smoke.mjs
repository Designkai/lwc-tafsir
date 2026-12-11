// Smoke test for the hosted app, in a real browser (Playwright Chromium).
//   node tests/smoke.mjs [folder]      folder defaults to the repository root
// Works on the single-file build and on the split build made by tools/split.mjs.
// On a split build (sw.js present) it also checks first-load weight and that the
// app runs with the server switched off.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");   // require() also finds a global install

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const SPLIT = fs.existsSync(path.join(ROOT, "sw.js"));
const TYPES = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mp3":"audio/mpeg",
  ".webp":"image/webp", ".png":"image/png", ".jpg":"image/jpeg", ".webmanifest":"application/manifest+json" };

let fails = 0;
const A = (cond, msg) => { if(!cond) fails++; console.log((cond ? "ok   - " : "FAIL - ") + msg); };

function serve(){
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname); if(p.endsWith("/")) p += "index.html";
    const f = path.join(ROOT, p);
    if(!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()){ res.writeHead(404); return res.end(); }
    const size = fs.statSync(f).size, h = { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Accept-Ranges":"bytes", "Cache-Control":"no-cache" };
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if(m){ const a = +m[1], b = m[2] ? Math.min(+m[2], size-1) : size-1;
      res.writeHead(206, { ...h, "Content-Range":`bytes ${a}-${b}/${size}`, "Content-Length": b-a+1 });
      return fs.createReadStream(f, { start:a, end:b }).pipe(res); }
    res.writeHead(200, { ...h, "Content-Length": size }); fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, "127.0.0.1", () => r(srv)));
}

const THEMES = ["illum","royal","vellum","teal","terracotta","sage","cm","spring","dark","classic"];

// The checks every build must pass. `tag` says which phase is running.
async function checks(page, tag, errors){
  const n0 = errors.length;
  A(await page.evaluate(() => typeof APP_VERSION === "string" && !!document.querySelector("#view-home").innerHTML.trim()), `${tag}: app starts and the home view has content`);
  for(const bk of ["MAT","LUK"]){
    const r = await page.evaluate(b => { if(S.book !== b) setBook(b); gotoReader(1,1);
      const rd = document.querySelector("#view-reader"); const reader = rd.classList.contains("active") ? rd.innerText.length : 0;
      gotoStudy(1,1); const greek = /[Ͱ-Ͽἀ-῿]/.test(document.querySelector("#view-study").innerText);
      gotoMs(1,1); const ms = document.querySelector("#view-ms").innerText.length;
      return { reader, greek, ms, book:S.book }; }, bk);
    A(r.book === bk && r.reader > 200, `${tag}: ${bk} chapter 1 opens in the reader (${r.reader} characters)`);
    A(r.greek, `${tag}: ${bk} Study view shows Greek`);
    A(r.ms > 200, `${tag}: ${bk} Manuscript view has content`);
  }
  A(await page.evaluate(() => typeof XREF_TEXT.dari.MRK["1"]["1"] === "string"), `${tag}: cross-reference text is available`);
  await page.evaluate(() => { setBook("MAT"); gotoReader(1,1); });
  for(const th of THEMES){ await page.evaluate(t => setTheme(t), th); await page.waitForTimeout(150); }
  await page.evaluate(() => setTheme("illum"));
  const png = await page.evaluate(async () => { const b = await makeVerseImage(1,1); return b ? b.size : 0; });
  A(png > 10000, `${tag}: share picture renders (${png} bytes)`);
  const audio = src => page.evaluate(s => new Promise(res => { const a = new Audio(s); a.onloadedmetadata = () => res(a.duration); a.onerror = () => res(0); setTimeout(() => res(-1), 15000); }), src);
  A(await audio(await page.evaluate(() => TOUR_AUDIO.english["0"])) > 0, `${tag}: tour narration clip loads`);
  const narr = await page.evaluate(() => NARRATION.MAT["1"].dari.file);
  A(await audio(narr) > 0, `${tag}: chapter narration ${narr} loads`);
  await page.waitForTimeout(500);
  A(errors.length === n0, `${tag}: no script errors or failed requests` + (errors.length > n0 ? "\n       " + errors.slice(n0, n0+8).join("\n       ") : ""));
}

const srv = await serve(), base = `http://127.0.0.1:${srv.address().port}/`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport:{ width:412, height:915 }, deviceScaleFactor:1 });
const page = await ctx.newPage();
const errors = []; let bytes = 0, loaded = false;
page.on("pageerror", e => errors.push("error: " + e.message));
page.on("console", m => { if(m.type() === "error") errors.push("console: " + m.text()); });
page.on("requestfailed", r => { if(!/ERR_ABORTED/.test(r.failure()?.errorText || "")) errors.push("failed: " + r.url().slice(base.length) + " " + r.failure()?.errorText); });
page.on("response", async r => { if(r.status() >= 400) errors.push(r.status() + ": " + r.url().slice(base.length));
  if(!loaded){ const l = +(await r.headerValue("content-length") || 0); if(!loaded) bytes += l; } });

// First visit: record what has to arrive before the page's load event, then mark the tour as seen.
await page.goto(base, { waitUntil:"load" }); loaded = true;
console.log(`info - first visit downloads ${(bytes/1048576).toFixed(2)} MB before the load event (${SPLIT ? "split" : "single-file"} build)`);
if(SPLIT) A(bytes < 7*1048576, "first visit stays under 7 MB before the load event (the single-file build needs 17.9 MB)");
await page.evaluate(() => { S.tutVer = TUT_VER; S.tut = true; persist(); });
await page.reload({ waitUntil:"load" });
await checks(page, "online", errors);

if(SPLIT){
  const ready = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready;
    for(let i = 0; i < 600 && !(await (await fetch("sw-status")).json().catch(() => ({}))).complete; i++) await new Promise(s => setTimeout(s, 200));
    return (await (await fetch("sw-status")).json()); });
  A(ready.complete, `service worker has stored the whole app (${ready.files} files)`);
  await page.reload({ waitUntil:"load" });                 // now controlled by the service worker
  await new Promise(r => srv.close(r)); srv.closeAllConnections?.();
  await page.reload({ waitUntil:"load" });
  await checks(page, "server off", errors);
}

await browser.close(); if(srv.listening) srv.close();
console.log(fails ? `\n${fails} check(s) FAILED` : "\nall checks passed");
process.exit(fails ? 1 : 0);
