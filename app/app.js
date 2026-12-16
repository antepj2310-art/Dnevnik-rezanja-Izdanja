/* Dnevnik rezanja – Android (WebView) + Firebase */
(() => {
"use strict";
const FB_VER = "10.14.1";
const bridge = window.AndroidBridge || null;
const SM = { 1: ["07:00", "15:00"], 2: ["15:00", "23:00"], 3: ["23:00", "07:00"] };
const DEF_MAS = ["Bodor Laser", "Zinser Plazma"];
const GRUPE = ["Laser", "Plazma", "Ostalo"];
const DEF_ZR = ["Oba stola puna", "Čekanje krana", "Skidanje / nabacivanje table", "Vađenje pozicija iz korpe", "Čekanje table iz regala", "Kvar / servis", "Ostalo"];
const ULOGE = { operater: "Operater", planer: "Planer rezanja", pregled: "Pregled", admin: "Administrator" };
const DAYS = ["Nedjelja", "Ponedjeljak", "Utorak", "Srijeda", "Četvrtak", "Petak", "Subota"];

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const today = () => ymd(new Date());
const hm = m => { m = Math.round(m || 0); return m >= 60 ? Math.floor(m / 60) + " h " + pad(m % 60) + " min" : m + " min"; };
const tmin = t => { if (!t) return null; const [a, b] = t.split(":").map(Number); return a * 60 + b; };
const diff = (a, b) => { a = tmin(a); b = tmin(b); if (a == null || b == null) return null; let d = b - a; if (d < 0) d += 1440; return d; };
const fmtDate = s => { if (!s) return ""; const [y, m, d] = s.split("-"); return d + "." + m + "." + y + "."; };
const dayName = s => { const [y, m, d] = s.split("-").map(Number); return DAYS[new Date(y, m - 1, d).getDay()]; };
const num = v => +String(v ?? "").replace(/[^\d]/g, "") || 0;
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};
function toast(t, ms) { const e = $("#toast"); e.textContent = t; e.classList.add("on"); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove("on"), ms || 2600); }
function pitaj(naslov, tekst, da) {
  return new Promise(res => {
    $("#dlg-t").textContent = naslov; $("#dlg-p").textContent = tekst; $("#dlg-yes").textContent = da || "Da";
    $("#dlg").classList.remove("hide");
    const kraj = v => { $("#dlg").classList.add("hide"); $("#dlg-yes").onclick = $("#dlg-no").onclick = null; res(v); };
    $("#dlg-yes").onclick = () => kraj(true); $("#dlg-no").onclick = () => kraj(false);
  });
}
async function hash(korime, loz) {
  const b = new TextEncoder().encode("dnevnik:" + korime.toLowerCase() + ":" + loz);
  const h = await crypto.subtle.digest("SHA-256", b);
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, "0")).join("");
}

/* ---------------- stanje ---------------- */
const DANA = 60;
const S = { granica: (() => { const d = new Date(); d.setDate(d.getDate() - DANA); return ymd(d); })(), obrisane: [], stare: null, stareUcit: null, F: null, db: null, ja: null, korisnici: [], smjene: [], post: { masine: DEF_MAS, razlozi: DEF_ZR },
  korUcitani: false, smjUcitane: false, view: null, stack: [], cur: null, per: ls.get("dr-per2", "d1"), od: ls.get("dr-od", ""), do_: ls.get("dr-do", ""), uredi: null, nova: null };
const grupaOd = m => (S.post.grupe && S.post.grupe[m]) || (/laser/i.test(m) ? "Laser" : /plazm|autogen/i.test(m) ? "Plazma" : "Ostalo");
const MAS = () => (S.post.masine && S.post.masine.length ? S.post.masine : DEF_MAS);
const ZR = () => (S.post.razlozi && S.post.razlozi.length ? S.post.razlozi : DEF_ZR);
const jeAdmin = () => S.ja && S.ja.uloga === "admin";
const jePlaner = () => S.ja && S.ja.uloga === "planer";
const smijeValidirati = () => S.ja && (S.ja.uloga === "planer" || S.ja.uloga === "admin");
const vidiValidaciju = () => S.ja && S.ja.uloga !== "operater";
const valKey = (r, i) => r.rid || "i" + i;
const nadjiSmjenu = id => S.smjene.find(x => x.id === id) || (S.stare ? S.stare.L.find(x => x.id === id) : null);
// nastavak preko dvije smjene je JEDAN nesting: validacija jednog dijela vrijedi za oba
function valVeza(r) {
  const l = r.nastavakOd || r.preuzeto; if (!l) return null;
  const o = nadjiSmjenu(l.sid); return o && o.val ? o.val[l.rid] || null : null;
}
const valOd = (s, r, i) => (s.val || {})[valKey(r, i)] || valVeza(r) || null;
const valBroj = s => (s.redovi || []).filter((r, i) => valOd(s, r, i)).length;
const jeOperater = () => S.ja && S.ja.uloga === "operater";
const pocetna = () => jeOperater() ? "mn" : "list";
const smijePisati = () => S.ja && (S.ja.uloga === "admin" || S.ja.uloga === "operater");
const ZAKLJ_MIN = 15;   // operater može mijenjati još 15 min nakon kraja smjene
function krajMs(s) {   // kraj smjene (datum + kraj rada; preko ponoći = sljedeći dan)
  if (!s.datum) return 0;
  const [y, m, d] = s.datum.split("-").map(Number), k = tmin(s.kraj || SM[s.smjena || 1][1]), p = tmin(s.pocetak || SM[s.smjena || 1][0]);
  const t = new Date(y, m - 1, d, 0, 0, 0, 0).getTime() + k * 60000;
  return k <= p ? t + 86400000 : t;
}
const zakljucavaU = s => s.zakljucavaU || (krajMs(s) + ZAKLJ_MIN * 60000);
const istekla = s => !!s.datum && Date.now() > zakljucavaU(s);
const uTokuSad = s => s.uToku === true && !istekla(s);
const smijeUredjivati = s => S.ja && (jeAdmin() || S.ja.uloga === "planer" || (S.ja.uloga === "operater" && (!s.id || (s.autorId === S.ja.id && uTokuSad(s)))));  // operater: samo svoju smjenu dok traje
// operater ne mijenja nesting koji je planer već validirao
const zakljucan = (r, i) => S.ja && S.ja.uloga === "operater" && !!valOd(S.cur, r, i);

/* ---------------- navigacija ---------------- */
const VIEWS = ["obr", "login", "uz", "mn", "list", "form", "rep", "vise", "loz", "kor", "pos"];
const NASLOVI = { obr: "Obrisane smjene", mn: "Moji nestinzi", uz: "U toku", login: "Dnevnik rezanja", list: "Dnevnik rezanja", rep: "Izvještaj", vise: "Više", loz: "Promjena lozinke", kor: "Korisnici i uloge", pos: "Mašine i zastoji" };
function show(v, push) {
  if (push !== false && S.view && S.view !== v && S.view !== "login") S.stack.push(S.view);
  if (v === "list" || v === "login" || v === "mn") S.stack = [];
  S.view = v;
  VIEWS.forEach(k => $("#v-" + k).classList.toggle("hide", k !== v));
  const nav = v !== "login";
  $("#nav").classList.toggle("hide", !nav); document.body.classList.toggle("bez-nav", !nav);
  const op = jeOperater();
  $("#n-new").classList.toggle("hide", !smijePisati() || op);
  ["#n-uz", "#n-list", "#n-rep"].forEach(x => $(x).classList.toggle("hide", op));
  ["#n-moja", "#n-mn"].forEach(x => $(x).classList.toggle("hide", !op));
  $("#n-mn").setAttribute("aria-current", v === "mn" ? "page" : "false");
  $("#n-moja").setAttribute("aria-current", v === "form" && op ? "page" : "false");
  $("#n-list").setAttribute("aria-current", v === "list" ? "page" : "false");
  $("#n-uz").setAttribute("aria-current", v === "uz" ? "page" : "false");
  $("#n-rep").setAttribute("aria-current", v === "rep" ? "page" : "false");
  $("#n-vise").setAttribute("aria-current", ["vise", "loz", "kor", "pos", "obr"].includes(v) ? "page" : "false");
  $("#title").textContent = v === "form" ? (S.cur && S.cur.id ? (S.cur.uToku ? "Smjena u toku" : "Smjena") : "Nova smjena") : NASLOVI[v];
  podnaslov();
  if (v === "rep") renderRep();
  if (v === "mn") renderMn();
  if (v === "obr") renderObr();
  if (v === "vise") renderVise();
  if (v === "kor") renderKor();
  if (v === "list") renderList();
  if (v === "uz") renderUz();
  window.scrollTo(0, 0);
}
function podnaslov() {
  let t;
  if (!S.db) t = "Povezujem se…";
  else if (!S.ja) t = "Plazma i laser · evidencija smjena";
  else t = S.ja.ime + " · " + ULOGE[S.ja.uloga] + (S.smjUcitane ? " · " + S.smjene.length + " smjena" : "");
  $("#sub").textContent = t;
}
window.natrag = () => {
  if (!$("#dlg").classList.contains("hide")) { $("#dlg-no").click(); return true; }
  if (S.view === "login" || S.view === "list" || S.view === "mn") return false;
  if (S.view === "form" && S.dirty && smijeUredjivati(S.cur)) {
    pitaj("Nespremljene izmjene", "Imaš upisano nešto što nije spremljeno. Spremiti prije izlaska?", "Spremi").then(async da => {
      if (da && !await spremi(false)) return;
      S.dirty = false; show(S.stack.pop() || pocetna(), false);
    });
    return true;
  }
  show(S.stack.pop() || pocetna(), false); return true;
};
$("#n-list").onclick = () => show("list");
$("#n-uz").onclick = () => show("uz");
$("#n-rep").onclick = () => show("rep");
$("#n-vise").onclick = () => show("vise");
$("#n-new").onclick = () => openForm(null);
$("#n-mn").onclick = () => show("mn");
$("#n-moja").onclick = mojaSmjena;
function mojaSmjena() {
  const jucer = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
  const s = S.smjene.find(x => uTokuSad(x) && x.autorId === S.ja.id && x.datum >= jucer);
  openForm(s || null);
}

/* ---------------- prijava ---------------- */
async function prijava() {
  const u = $("#lg-u").value.trim().toLowerCase(), p = $("#lg-p").value;
  const err = $("#lg-err"); err.textContent = "";
  if (!S.korUcitani) { err.textContent = "Još se spajam na bazu, pričekaj sekundu…"; return; }
  const k = S.korisnici.find(x => x.korime === u);
  if (!k || k.aktivan === false || k.pinHash !== await hash(u, p)) { err.textContent = "Pogrešno korisničko ime ili lozinka."; return; }
  ls.set("dr-ses", { id: k.id, h: k.pinHash });
  $("#lg-p").value = "";
  uloguj(k);
}
function uloguj(k) {
  S.ja = k;
  if (k.uloga === "operater") show("mn"); else { show("list"); if (k.uloga === "planer" || k.uloga === "pregled") show("uz"); }
  if (k.pocetnaLozinka) setTimeout(() => toast("Promijeni početnu lozinku pod Više → Promijeni lozinku", 4500), 600);
}
function odjava() { ls.del("dr-ses"); S.ja = null; show("login"); }
$("#lg-go").onclick = prijava;
$("#lg-p").onkeydown = e => { if (e.key === "Enter") prijava(); };
$("#lg-u").onkeydown = e => { if (e.key === "Enter") $("#lg-p").focus(); };

/* ---------------- obrazac smjene ---------------- */
function autoShift() { const h = new Date().getHours(); return h >= 7 && h < 15 ? 1 : h >= 15 && h < 23 ? 2 : 3; }
const noviRid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function blankRow(m) { return { rid: noviRid(), nesting: "", debljina: "", masina: m, poc: "", kraj: "", tr: "", plan: "", tabla: "" }; }
// pauze u rezanju: r.pauze = [{od:"HH:MM", do:"HH:MM"}], otvorena pauza nema "do"
function pauzaMin(r, doSada) {
  return (r.pauze || []).reduce((a, p) => { const d = diff(p.od, p.do || (doSada ? sadaHM() : null)); return a + (d || 0); }, 0);
}
const naPauzi = r => uRezanju(r) && (r.pauze || []).some(p => !p.do);
function rowMin(r) { const d = diff(r.poc, r.kraj); return d != null ? Math.max(0, d - pauzaMin(r, false)) : num(r.tr); }

function openForm(s) {
  if (s) S.cur = JSON.parse(JSON.stringify(s));
  else {
    const sm = autoShift();
    let dat = today();
    if (sm === 3 && new Date().getHours() < 7) { const d = new Date(); d.setDate(d.getDate() - 1); dat = ymd(d); }
    let ma = normMas(S.ja.masina && MAS().includes(normMas(S.ja.masina)) ? S.ja.masina : ls.get("dr-ma", MAS()[0]));
    if (!MAS().includes(ma)) ma = MAS()[0];
    S.cur = { id: null, operater: S.ja.ime, datum: dat, smjena: sm, pocetak: SM[sm][0], kraj: SM[sm][1], masina: MAS().includes(ma) ? ma : MAS()[0], napomena: "", redovi: [blankRow(ma)], zastoji: [] };
  }
  const c = S.cur, rw = smijeUredjivati(c);
  S.dirty = false;
  if (c.id && c.napomena) c.napSp = c.napSp || c.izmijenjeno || 1;
  $("#f-save").textContent = c.id && (c.uToku !== true || c.autorId !== S.ja.id) ? "Spremi izmjene" : "Završi smjenu";
  $("#f-ma").innerHTML = MAS().concat(MAS().includes(c.masina) ? [] : [c.masina]).map(m => `<option>${esc(m)}</option>`).join("");
  $("#f-op").value = c.operater || ""; $("#f-dat").value = c.datum; $("#f-po").value = c.pocetak || ""; $("#f-kr").value = c.kraj || "";
  $("#f-ma").value = c.masina; $("#f-nap").value = c.napomena || "";
  $("#f-op").disabled = !jeAdmin();
  $("#f-del").classList.toggle("hide", !(c.id && rw));
  $("#f-save").classList.toggle("hide", !rw); $("#f-ro").classList.toggle("hide", rw);
  $("#f-ro").textContent = jeOperater() ? (c.uToku === true && istekla(c) ? "Smjena je zaključana u " + vrijeme(zakljucavaU(c)) + " (15 min nakon kraja smjene) – ako treba nešto ispraviti, javi se planeru." : "Smjena je završena – ako treba nešto ispraviti, javi se planeru.") : "Samo pregled – ovu smjenu mijenja planer ili administrator.";
  $("#f-info").textContent = rw && jeOperater() && c.datum ? "Izmjene moguće do " + vrijeme(zakljucavaU(c)) + (ymd(new Date(zakljucavaU(c))) !== today() ? " (" + fmtDate(ymd(new Date(zakljucavaU(c)))) + ")" : "") : c.id && c.izmijenio ? "Zadnja izmjena: " + c.izmijenio + ", " + fmtDate(ymd(new Date(c.izmijenjeno))) + " " + vrijeme(c.izmijenjeno) : "";
  ["#add-row", "#add-z"].forEach(x => $(x).classList.toggle("hide", !rw));
  setSeg(); renderRows(); renderZ(); show("form");
  $("#v-form").querySelectorAll("input:not([data-val]),select,textarea,.seg button").forEach(e => { if (e.id !== "f-op") e.disabled = !rw; });
  if (rw) zakljucaj();
}
function setSeg() { for (const b of $("#f-sm").children) b.setAttribute("aria-pressed", String(+b.dataset.v === +S.cur.smjena)); }
$("#f-sm").onclick = e => {
  const b = e.target.closest("button"); if (!b || b.disabled) return;
  S.cur.smjena = +b.dataset.v; setSeg();
  $("#f-po").value = S.cur.pocetak = SM[S.cur.smjena][0]; $("#f-kr").value = S.cur.kraj = SM[S.cur.smjena][1];
};
$("#f-op").oninput = e => S.cur.operater = e.target.value;
$("#f-dat").oninput = e => S.cur.datum = e.target.value;
$("#f-po").oninput = e => S.cur.pocetak = e.target.value;
$("#f-kr").oninput = e => S.cur.kraj = e.target.value;
$("#f-nap").oninput = e => { S.cur.napomena = e.target.value; S.cur.napSp = 0; prljavo(null); };
["#f-dat", "#f-po", "#f-kr", "#f-op"].forEach(x => $(x).addEventListener("input", () => { S.dirty = true; }));
$("#f-ma").onchange = e => {
  const old = S.cur.masina; S.cur.masina = e.target.value;
  S.cur.redovi.forEach((r, i) => { if (r.masina === old) { r.masina = S.cur.masina; const s = document.querySelector(`[data-i="${i}"][data-k="masina"]`); if (s) s.value = S.cur.masina; } });
  renderTot(); renderPreuz();
};
function rowHTML(r, i) {
  const ms = MAS().concat(MAS().includes(r.masina) || !r.masina ? [] : [r.masina]);
  return `<div class="card ns">
  <div class="top"><b>Nesting ${i + 1}</b><button class="x" type="button" data-rm="${i}" aria-label="Ukloni nesting">×</button></div>
  <div class="row">
    <div><label>Nesting br.</label><input inputmode="numeric" data-i="${i}" data-k="nesting" value="${esc(r.nesting)}" placeholder="29203"></div>
    <div style="flex:0 1 120px"><label>Debljina (mm)</label><input inputmode="decimal" data-i="${i}" data-k="debljina" value="${esc(r.debljina)}" placeholder="npr. 10"></div>
  </div>
  <div class="vec" id="vec-${i}"></div>
  <div class="row mt">
    <div><label>Početak sječenja</label><input type="time" data-i="${i}" data-k="poc" value="${esc(r.poc)}"></div>
    <div><label>Kraj sječenja</label><input type="time" data-i="${i}" data-k="kraj" value="${esc(r.kraj)}"></div>
  </div>
  <div class="row mt">
    <div><label>Trajanje (min)</label><input inputmode="numeric" data-i="${i}" data-k="tr" value="${esc(r.tr)}" placeholder="ako nema vremena"></div>
    <div><label>Sa plana (min)</label><input inputmode="numeric" data-i="${i}" data-k="plan" value="${esc(r.plan)}"></div>
  </div>
  <div class="row mt">
    <div><label>Oznaka table / šarža</label><input data-i="${i}" data-k="tabla" value="${esc(r.tabla)}" placeholder="15206-3-54"></div>
    <div><label>Mašina</label><select data-i="${i}" data-k="masina">${ms.map(m => `<option${m === r.masina ? " selected" : ""}>${esc(m)}</option>`).join("")}</select></div>
  </div>
  <div class="dur" id="dur-${i}"></div>
  ${smijeUredjivati(S.cur) ? startStopHTML(r, i) : ""}
  ${smijeUredjivati(S.cur) ? `<button class="btn sp w mt" type="button" data-sp="r${i}"></button>` : ""}
  ${vidiValidaciju() && S.cur.id ? valHTML(r, i) : ""}</div>`;
}
const vrijeme = ms => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
function spLabel(el, item, ime) {
  if (!el) return;
  el.classList.toggle("ok", !!item.sp);
  el.textContent = item.sp ? "✓ Spremljeno u " + vrijeme(item.sp) : "Spremi " + ime;
}
function osvjeziSp() {
  S.cur.redovi.forEach((r, i) => spLabel(document.querySelector(`[data-sp="r${i}"]`), r, r.sp === 0 && r.bio ? "izmjenu" : "nesting"));
  S.cur.zastoji.forEach((z, i) => spLabel(document.querySelector(`[data-sp="z${i}"]`), z, z.sp === 0 && z.bio ? "izmjenu" : "zastoj"));
  spLabel($("#f-nap-sp"), { sp: S.cur.napSp }, "napomenu");
}
const sadaHM = () => { const d = new Date(); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
// minute od početka rezanja (preko ponoći također)
const reze = r => { const d = diff(r.poc, sadaHM()); return d == null ? 0 : Math.max(0, d - pauzaMin(r, true)); };
const otvorenaPauza = r => (r.pauze || []).find(p => !p.do);
function zatvoriPauzu(r, t) { const p = otvorenaPauza(r); if (p) p.do = t || sadaHM(); }
const uRezanju = r => !!r.poc && !r.kraj && !num(r.tr);
function startStopHTML(r, i) {
  if (r.predano) return `<div class="predano">↪ Predano sljedećoj smjeni${r.preuzeto ? " · nastavio " + esc(r.preuzeto.ko) + " u " + esc(vrijeme(r.preuzeto.kad)) : " · čeka preuzimanje na mašini " + esc(r.masina || S.cur.masina || "")}</div>`;
  if (uRezanju(r)) return (naPauzi(r)
      ? `<div class="pauza">⏸ Pauza od ${esc(otvorenaPauza(r).od)} · ${hm(diff(otvorenaPauza(r).od, sadaHM()) || 0)}</div>
         <div class="row mt" style="flex-wrap:nowrap"><button class="btn start" type="button" data-nastavi="${i}">▶ Nastavi rezanje</button><button class="btn stop" type="button" data-stop="${i}" style="flex:0 1 40%">■ Završi</button></div>`
      : `<div class="row mt" style="flex-wrap:nowrap"><button class="btn stop" type="button" data-stop="${i}">■ Završi rezanje · ${hm(reze(r))}</button><button class="btn pauzab" type="button" data-pauza="${i}" style="flex:0 1 34%">⏸ Pauza</button></div>`) + `
    <label class="val"><input type="checkbox" data-predaj="${i}"${r.predaj ? " checked" : ""}><span>↪ Nastavak u sljedećoj smjeni</span></label>`;
  if (!r.poc && !r.kraj && !num(r.tr)) return `<button class="btn start w mt" type="button" data-start="${i}">▶ Počni rezanje</button>`;
  if (uRezanju(r)) return `<button class="btn stop w mt" type="button" data-stop="${i}">■ Završi rezanje · reže se ${hm(reze(r))}</button>`;
  return "";
}
function valHTML(r, i) {
  const v = valOd(S.cur, r, i), moze = smijeValidirati() && r.nesting;
  return `<label class="val${v ? " da" : ""}"><input type="checkbox" data-val="${i}"${v ? " checked" : ""}${moze ? "" : " disabled"}>
    <span>${v ? "Validirano u programu · " + esc(v.ko) + ", " + esc(fmtDate(ymd(new Date(v.kad)))) + " " + vrijeme(v.kad) : "Validirano u programu"}</span></label>`;
}
async function postaviVal(kljucevi, da) {
  const F = S.F, p = {};
  for (const k of kljucevi) p["val." + k] = da ? { ko: S.ja.ime, id: S.ja.id, kad: Date.now() } : F.deleteField();
  S.cur.val = Object.assign({}, S.cur.val);
  for (const k of kljucevi) { if (da) S.cur.val[k] = { ko: S.ja.ime, id: S.ja.id, kad: Date.now() }; else delete S.cur.val[k]; }
  renderRows(); valSve();
  try { await Promise.race([F.updateDoc(F.doc(S.db, "smjene", S.cur.id), p), new Promise(r => setTimeout(r, 4000))]); toast(da ? "Označeno kao validirano ✓" : "Validacija uklonjena", 1500); }
  catch (e) { toast("Nije spremljeno: " + e.message, 4000); }
}
function valSve() {
  const b = $("#f-valall"), red = S.cur.redovi.filter(r => r.nesting);
  if (!b) return;
  const vidi = smijeValidirati() && S.cur.id && red.length;
  b.classList.toggle("hide", !vidi); if (!vidi) return;
  const n = valBroj(S.cur);
  b.textContent = n >= red.length ? "✓ Svi nestinzi validirani (" + n + "/" + red.length + ")" : "Validiraj sve nestinge u smjeni (" + n + "/" + red.length + ")";
  b.classList.toggle("ok", n >= red.length);
}
function zakljucaj() {
  S.cur.redovi.forEach((r, i) => { if (zakljucan(r, i)) {
    const k = $("#f-rows").children[i]; if (!k) return;
    k.querySelectorAll("input,select,button").forEach(e => e.disabled = true);
    if (!k.querySelector(".zakl")) { const n = document.createElement("div"); n.className = "zakl"; n.textContent = "🔒 Planer je potvrdio ovaj nesting – za izmjenu se javi planeru"; k.appendChild(n); }
  } });
}
/* gdje je sve ovaj nesting već izrezan (sve smjene, svi operateri) */
function vecIzrezan(broj, osimSmjene, osimRid) {
  const b = String(broj || "").trim(); if (!b) return [];
  const out = [];
  for (const s of S.smjene) if (s.id !== osimSmjene) (s.redovi || []).forEach(r => { if (!r.nastavakOd && String(r.nesting).trim() === b) out.push({ s, r }); });
  // ostali nestinzi u smjeni koja je upravo otvorena (i nespremljeni)
  if (S.cur) S.cur.redovi.forEach(r => { if (r.rid !== osimRid && !r.nastavakOd && String(r.nesting).trim() === b) out.push({ s: S.cur, r }); });
  return out.sort((a, c) => a.s.datum < c.s.datum ? 1 : -1);
}
function updVec(i) {
  const r = S.cur.redovi[i], e = $("#vec-" + i); if (!e) return;
  if (r.nastavakOd) { e.innerHTML = ""; return; }
  const L = vecIzrezan(r.nesting, S.cur.id, r.rid);
  if (!L.length) { e.innerHTML = ""; return; }
  e.innerHTML = `<b>⚠ Nesting ${esc(r.nesting)} je već izrezan ${L.length}×</b>` +
    L.slice(0, 5).map(x => `<div>${esc(fmtDate(x.s.datum))} · ${esc(x.s.smjena)}. smjena · ${esc(x.r.masina || x.s.masina || "")}${x.r.debljina ? " · " + esc(x.r.debljina) + " mm" : ""}${uRezanju(x.r) ? " · reže se sada" : ""}${x.s === S.cur ? " · u ovoj smjeni" : ""}</div>`).join("") +
    (L.length > 5 ? `<div>… i još ${L.length - 5}×</div>` : "") + `<small>Ako se ovaj nesting reže više puta, nastavi normalno.</small>`;
}
function renderRows() {
  $("#f-rows").innerHTML = S.cur.redovi.map(rowHTML).join("") || `<p style="color:var(--mute);text-align:center">Nema nestinga.</p>`;
  S.cur.redovi.forEach((r, i) => { updDur(i); updVec(i); }); renderTot(); osvjeziSp(); renderPreuz();
  if (!smijeUredjivati(S.cur)) $("#f-rows").querySelectorAll("input:not([data-val]),select,button").forEach(e => e.disabled = true);
  else zakljucaj();
  valSve();
}
function updDur(i) {
  const r = S.cur.redovi[i], e = $("#dur-" + i); if (!e) return;
  const d = diff(r.poc, r.kraj), m = rowMin(r), pm = pauzaMin(r, uRezanju(r));
  let t = (r.nastavakOd ? `↩ Nastavak od ${esc(r.nastavakOd.ko)} · ` : "") + (uRezanju(r) ? `Rezanje u toku od <b>${esc(r.poc)}</b>` : m ? `Trajanje: <b>${hm(m)}</b>` + (d != null ? " (" + esc(r.poc) + "–" + esc(r.kraj) + (pm ? ", pauza " + hm(pm) : "") + ")" : "") : "Dodirni ▶ Počni rezanje, ili upiši vrijeme / trajanje ručno");
  if (m && num(r.plan)) { const k = m - num(r.plan); t += ` · plan ${hm(num(r.plan))} · <b style="color:${k > 0 ? "var(--bad)" : "var(--ok)"}">${k > 0 ? "+" : ""}${k} min</b>`; }
  e.innerHTML = t;
}
function prljavo(item) { S.dirty = true; if (item) { if (item.sp) item.bio = true; item.sp = 0; } osvjeziSp(); }
$("#f-rows").addEventListener("input", e => { const t = e.target, i = t.dataset.i; if (i == null) return; S.cur.redovi[i][t.dataset.k] = t.value; updDur(+i); renderTot(); prljavo(S.cur.redovi[i]);
  if (t.dataset.k === "nesting") { clearTimeout(S.vecT); S.vecT = setTimeout(() => updVec(+i), 350); } });
$("#f-rows").addEventListener("change", e => {
  const pd = e.target.dataset.predaj;
  if (pd != null) { const r = S.cur.redovi[+pd]; r.predaj = e.target.checked; r.sp = 0; spremi(false); toast(r.predaj ? "Označeno: nastavlja se u sljedećoj smjeni" : "Oznaka uklonjena", 2000); return; }
  const v = e.target.dataset.val;
  if (v != null) { const i = +v; postaviVal([valKey(S.cur.redovi[i], i)], e.target.checked); return; }
  const t = e.target, i = t.dataset.i; if (i == null) return; S.cur.redovi[i][t.dataset.k] = t.value; renderTot(); prljavo(S.cur.redovi[i]); });
$("#f-rows").addEventListener("click", e => {
  const pz = e.target.closest("[data-pauza],[data-nastavi]");
  if (pz && !pz.disabled) {
    const r = S.cur.redovi[+(pz.dataset.pauza ?? pz.dataset.nastavi)];
    if (pz.dataset.pauza != null) { r.pauze = (r.pauze || []).concat([{ od: sadaHM() }]); toast("Pauza – vrijeme rezanja stoji", 2000); }
    else { zatvoriPauzu(r); toast("Rezanje nastavljeno", 1500); }
    r.sp = 0; renderRows(); spremi(false);
    return;
  }
  const st = e.target.closest("[data-start],[data-stop]");
  if (st && !st.disabled) {
    const i = +(st.dataset.start ?? st.dataset.stop), r = S.cur.redovi[i];
    if (!String(r.nesting).trim()) { toast("Prvo upiši broj nestinga"); const n = document.querySelectorAll(`[data-k="nesting"]`)[i]; if (n) n.focus(); return; }
    if (st.dataset.start != null) r.poc = sadaHM(); else { zatvoriPauzu(r); r.kraj = sadaHM(); }
    r.sp = 0; renderRows(); spremi(false);
    return;
  }
  const s = e.target.closest("[data-sp]");
  if (s) { const r = S.cur.redovi[+s.dataset.sp.slice(1)]; if (!String(r.nesting).trim()) { toast("Upiši broj nestinga"); return; } spremi(false); return; }
  const b = e.target.closest("[data-rm]"); if (!b || b.disabled) return; S.cur.redovi.splice(+b.dataset.rm, 1); S.dirty = true; renderRows();
});
$("#add-row").onclick = () => {
  S.cur.redovi.push(blankRow(S.cur.masina)); renderRows();
  const ins = document.querySelectorAll(`[data-k="nesting"]`); if (ins.length) ins[ins.length - 1].focus();
};
function renderZ() {
  $("#zrs").innerHTML = ZR().map(z => `<option value="${esc(z)}">`).join("");
  $("#f-zas").innerHTML = S.cur.zastoji.map((z, i) => `<div class="card"><div class="row" style="align-items:flex-end;flex-wrap:nowrap">
    <div style="flex:2 1 auto"><label>Razlog</label><input list="zrs" data-z="${i}" data-k="razlog" value="${esc(z.razlog)}" placeholder="Odaberi ili upiši"></div>
    <div style="flex:0 1 90px"><label>Min</label><input inputmode="numeric" data-z="${i}" data-k="min" value="${esc(z.min)}"></div>
    <button class="x" type="button" data-zrm="${i}" aria-label="Ukloni zastoj" style="flex:0 0 44px">×</button></div>
    <button class="btn sp w mt" type="button" data-sp="z${i}"></button></div>`).join("");
  if (!smijeUredjivati(S.cur)) $("#f-zas").querySelectorAll("input,button").forEach(e => e.disabled = true);
  zcnt(); osvjeziSp();
}
function zcnt() { const s = S.cur.zastoji.reduce((a, z) => a + num(z.min), 0); $("#f-zcnt").textContent = s ? "ukupno " + hm(s) : ""; }
$("#f-zas").addEventListener("input", e => { const t = e.target, i = t.dataset.z; if (i == null) return; S.cur.zastoji[i][t.dataset.k] = t.value; zcnt(); prljavo(S.cur.zastoji[i]); });
$("#f-zas").addEventListener("click", e => {
  const s = e.target.closest("[data-sp]");
  if (s) { const z = S.cur.zastoji[+s.dataset.sp.slice(1)]; if (!String(z.razlog).trim() || !num(z.min)) { toast("Upiši razlog i minute"); return; } spremi(false); return; }
  const b = e.target.closest("[data-zrm]"); if (!b || b.disabled) return; S.cur.zastoji.splice(+b.dataset.zrm, 1); S.dirty = true; renderZ();
});
$("#f-valall").onclick = () => {
  const red = S.cur.redovi.map((r, i) => [r, i]).filter(([r]) => r.nesting);
  const svi = valBroj(S.cur) >= red.length;
  if (svi) { pitaj("Ukloniti validaciju?", "Skinuti kvačicu sa svih nestinga u ovoj smjeni?", "Ukloni").then(da => da && postaviVal(red.map(([r, i]) => valKey(r, i)), false)); return; }
  postaviVal(red.filter(([r, i]) => !valOd(S.cur, r, i)).map(([r, i]) => valKey(r, i)), true);
};
$("#f-nap-sp").onclick = () => { if (!(S.cur.napomena || "").trim()) { toast("Napomena je prazna"); return; } spremi(false); };
$("#add-z").onclick = () => { S.cur.zastoji.push({ razlog: "", min: "" }); renderZ(); };

function totals(rows) {
  const t = {}; MAS().forEach(m => t[m] = 0); Object.keys((S.cur && S.cur.ukupno) || {}).forEach(m => t[m] = 0);
  rows.forEach(r => { const m = r.trajanje != null && !r.poc ? +r.trajanje : rowMin(r); const k = r.masina || MAS()[0]; t[k] = (t[k] || 0) + m; });
  return t;
}
function renderTot() {
  const t = totals(S.cur.redovi);
  $("#f-tot").innerHTML = Object.keys(t).map(m => `<div><small>${esc(m)}</small><b>${hm(t[m])}</b></div>`).join("");
  const n = S.cur.redovi.filter(r => r.nesting).length; $("#f-cnt").textContent = n ? n + " upisano" : "";
}
$("#f-cancel").onclick = () => window.natrag();
async function spremi(zavrsi) {
  const c = S.cur;
  if (!(c.operater || "").trim()) { toast("Upiši ime operatera"); return false; }
  if (!c.datum) { toast("Odaberi datum"); return false; }
  if (S.sprema) return false;
  if (jeOperater() && c.id && istekla(c)) { toast("Smjena je zaključana (" + vrijeme(zakljucavaU(c)) + ") – za ispravke se javi planeru", 4000); openForm(c); return false; }
  const sad = Date.now();
  c.redovi.forEach(r => { if (!r.rid) r.rid = noviRid(); });
  const redovi = c.redovi.filter(r => r.nesting || r.poc || r.kraj || r.tr).map(r => { const { bio, ...o } = r; return Object.assign(o, { trajanje: rowMin(r), sp: sad }); });
  const zastoji = c.zastoji.filter(z => z.razlog || z.min).map(z => { const { bio, ...o } = z; return Object.assign(o, { sp: sad }); });
  const svoja = !c.id || c.autorId === S.ja.id;
  // tuđu smjenu u toku (planer/admin ispravlja) ne zatvaramo – to radi operater
  const uToku = zavrsi && svoja ? false : (c.id ? c.uToku === true : true);
  const doc = { operater: c.operater.trim(), datum: c.datum, smjena: c.smjena, pocetak: c.pocetak || "", kraj: c.kraj || "", masina: c.masina,
    napomena: (c.napomena || "").trim(), redovi, zastoji, ukupno: totals(redovi), uToku,
    // operater ne može pomjeriti zaključavanje mijenjanjem kraja rada; planer/admin ga preračunavaju
    zakljucavaU: jeOperater() && c.zakljucavaU ? c.zakljucavaU : krajMs(c) + ZAKLJ_MIN * 60000,
    autorId: c.autorId || S.ja.id, izmijenio: S.ja.ime, izmijenjeno: sad, kreirano: c.kreirano || sad };
  S.sprema = true;
  try {
    const F = S.F;
    const ref = c.id ? F.doc(S.db, "smjene", c.id) : F.doc(F.collection(S.db, "smjene"));
    // merge: ne dira planerove validacije (polje "val")
    const p = F.setDoc(ref, doc, { merge: true });
    // ID i stanje odmah, da sljedeće spremanje ide u ISTU smjenu
    c.id = ref.id; c.autorId = doc.autorId; c.zakljucavaU = doc.zakljucavaU; c.kreirano = doc.kreirano; c.uToku = uToku;
    c.redovi.forEach(r => { if (r.nesting || r.poc || r.kraj || r.tr) { r.sp = sad; delete r.bio; } });
    c.zastoji.forEach(z => { if (z.razlog || z.min) { z.sp = sad; delete z.bio; } });
    if (doc.napomena) c.napSp = sad;
    S.dirty = false;
    // Bez signala zapis ostaje na mobitelu i šalje se čim se veza vrati.
    await Promise.race([p, new Promise(r => setTimeout(r, 4000))]);
    ls.set("dr-ma", doc.masina);
    const off = navigator.onLine === false;
    if (zavrsi) { toast(off ? "Smjena spremljena na mobitel – poslat će se kad bude interneta" : "Smjena završena i spremljena"); show(pocetna()); }
    else { toast(off ? "Spremljeno na mobitel – poslat će se kad bude interneta" : "Spremljeno ✓", 1500); $("#f-del").classList.remove("hide"); $("#title").textContent = "Smjena u toku"; osvjeziSp(); }
    return true;
  } catch (e) { toast("Nije spremljeno: " + (e && e.message || "greška"), 4000); return false; }
  finally { S.sprema = false; }
}
$("#f-save").onclick = async () => {
  const c = S.cur;
  if (c.id && c.autorId === S.ja.id && c.uToku === true) {
    for (const r of c.redovi.filter(r => uRezanju(r) && !r.predaj)) {
      const da = await pitaj("Nesting " + (r.nesting || "") + " se još reže", "Nastavlja li se rezanje u sljedećoj smjeni na ovoj mašini? „Ne“ znači da je rezanje završeno sada.", "Nastavlja se");
      if (da) r.predaj = true; else { zatvoriPauzu(r); r.kraj = sadaHM(); }
    }
    c.redovi.forEach(r => { if (uRezanju(r) && r.predaj) { zatvoriPauzu(r); r.kraj = sadaHM(); r.predano = true; } });
  }
  spremi(true);
};

/* ---------------- preuzimanje nestinga iz prethodne smjene (ista mašina) ---------------- */
function zaPreuzeti() {
  if (!S.cur || !smijeUredjivati(S.cur)) return [];
  const jucer = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
  const vec = new Set(S.cur.redovi.filter(r => r.nastavakOd).map(r => r.nastavakOd.rid));
  const out = [];
  for (const s of S.smjene) {
    if (s.id === S.cur.id || s.datum < jucer) continue;
    (s.redovi || []).forEach(r => {
      if (!r.rid || r.preuzeto || vec.has(r.rid)) return;
      if ((r.masina || s.masina) !== S.cur.masina) return;
      const ceka = r.predano || (uRezanju(r) && (istekla(s) || (r.predaj && !uTokuSad(s))));
      if (ceka) out.push({ s, r });
    });
  }
  return out;
}
function renderPreuz() {
  const e = $("#f-preuz"); if (!e) return;
  const L = S.cur && S.cur.id !== undefined ? zaPreuzeti() : [];
  e.innerHTML = L.map(({ s, r }) => `<div class="card preuz"><b>↪ Preuzmi nesting ${esc(r.nesting)}${r.debljina ? " · " + esc(r.debljina) + " mm" : ""}</b>
    <div>od ${esc(s.operater)} · ${esc(s.smjena)}. smjena · reže se od ${esc(r.poc || "?")}${r.kraj ? " do " + esc(r.kraj) : ""}</div>
    <button class="btn start w mt" type="button" data-preuzmi="${esc(s.id)}|${esc(r.rid)}">▶ Nastavi rezanje</button></div>`).join("");
}
$("#f-preuz").addEventListener("click", async e => {
  const b = e.target.closest("[data-preuzmi]"); if (!b || b.disabled) return;
  b.disabled = true;
  const [sid, rid] = b.dataset.preuzmi.split("|");
  const s = nadjiSmjenu(sid), r = s && (s.redovi || []).find(q => q.rid === rid);
  if (!r) { toast("Nesting više nije dostupan"); renderPreuz(); return; }
  const novi = Object.assign(blankRow(r.masina || s.masina), { nesting: r.nesting, debljina: r.debljina || "", tabla: r.tabla || "", plan: r.plan || "", poc: sadaHM(), nastavakOd: { sid, rid, ko: s.operater } });
  // prazan prvi red nove smjene zamijeni nastavkom
  if (S.cur.redovi.length === 1 && !S.cur.redovi[0].nesting && !S.cur.redovi[0].poc) S.cur.redovi = [];
  S.cur.redovi.push(novi); renderRows();
  if (!await spremi(false)) return;
  // u prethodnoj smjeni: zatvori dio i zapiši ko je preuzeo
  const red = (s.redovi || []).map(q => {
    if (q.rid !== rid) return q;
    const o = Object.assign({}, q, { predano: true, preuzeto: { sid: S.cur.id, rid: novi.rid, ko: S.ja.ime, kad: Date.now() } });
    if (!o.kraj) { o.kraj = s.kraj || sadaHM(); if (o.pauze) { o.pauze = o.pauze.map(p => p.do ? p : Object.assign({}, p, { do: o.kraj })); } }
    o.trajanje = rowMin(o);
    return o;
  });
  const uk = {}; red.forEach(q => { const k = q.masina || s.masina; uk[k] = (uk[k] || 0) + (+q.trajanje || rowMin(q)); });
  try { await Promise.race([S.F.updateDoc(S.F.doc(S.db, "smjene", sid), { redovi: red, ukupno: uk }), new Promise(x => setTimeout(x, 4000))]); toast("Nesting preuzet – rezanje nastavljeno ✓"); }
  catch (x) { toast("Preuzimanje nije zapisano u prethodnoj smjeni: " + x.message, 4000); }
});
$("#f-del").onclick = async () => {
  if (!S.cur.id || !await pitaj("Obrisati smjenu?", "Smjena nestaje iz svih spiskova i izvještaja, ali ostaje u arhivi. Administrator je može vratiti pod Više → Obrisane smjene.", "Obriši")) return;
  try {
    S.F.updateDoc(S.F.doc(S.db, "smjene", S.cur.id), { obrisano: true, obrisao: S.ja.ime, obrisanoKad: Date.now() });
    S.dirty = false; toast("Smjena obrisana"); show(pocetna());
  } catch (e) { toast("Brisanje nije uspjelo"); }
};

/* ---------------- u toku (uživo po vrsti mašine) ---------------- */
function prije(ms) {
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? "upravo sada" : m < 60 ? "prije " + m + " min" : "prije " + Math.floor(m / 60) + " h " + pad(m % 60) + " min";
}
function renderUz() {
  const out = $("#uz-out");
  if (!S.smjUcitane) { out.innerHTML = `<div class="empty">Učitavam…</div>`; return; }
  const jucer = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
  const aktivne = S.smjene.filter(s => uTokuSad(s) && s.datum >= jucer);
  const ops = S.korisnici.filter(k => k.uloga === "operater" && k.aktivan !== false);
  const grupe = GRUPE.filter(g => g !== "Ostalo" || aktivne.some(s => grupaOd(s.masina) === g) || ops.some(k => k.masina && grupaOd(k.masina) === g));
  let html = "";
  for (const g of grupe) {
    const L = aktivne.filter(s => grupaOd(s.masina) === g);
    const dod = ops.filter(k => k.masina && grupaOd(k.masina) === g).map(k => k.ime);
    html += `<div class="grp"><h2><i class="${L.length ? "on" : ""}"></i>${esc(g)} u toku</h2><span>${dod.length ? "Dodijeljeni: " + esc(dod.join(", ")) : ""}</span></div>`;
    if (!L.length) { html += `<div class="card" style="color:var(--mute)">Trenutno nema aktivne smjene${g === "Laser" ? " na laseru" : g === "Plazma" ? " na plazmi" : ""}.</div>`; continue; }
    for (const s of L) {
      const R = s.redovi || [], zad = R.reduce((a, r) => (!a || (r.sp || 0) >= (a.sp || 0)) ? r : a, null);
      const z = (s.zastoji || []).reduce((a, x) => a + num(x.min), 0);
      const staro = s.izmijenjeno && Date.now() - s.izmijenjeno > 4 * 3600 * 1000;
      const zadZ = (s.zastoji || []).slice(-1)[0];
      html += `<button class="card sh live" type="button" data-id="${esc(s.id)}">
        <div class="a"><b>${esc(s.operater)}</b><span class="tag s${esc(s.smjena)}">${esc(s.smjena)}. smjena</span></div>
        <div class="m"><span><strong>${esc(s.masina)}</strong></span><span>${esc(s.pocetak)}–${esc(s.kraj)}</span><span>${esc(fmtDate(s.datum))}</span></div>
        <div class="big"><div><small>Nestinga</small><b>${R.length}</b></div><div><small>Različitih</small><b>${new Set(R.map(r => String(r.nesting).trim())).size}</b></div><div><small>Rezanje</small><b>${hm(shMin(s))}</b></div></div>
        ${R.length ? `<div class="zad">Validirano: <b>${valBroj(s)}/${R.length}</b></div>` : ""}
        ${R.filter(naPauzi).map(r => `<div class="zad" style="color:var(--blue)">⏸ Pauza od ${esc(otvorenaPauza(r).od)} (${hm(diff(otvorenaPauza(r).od, sadaHM()) || 0)}) · nesting <b>${esc(r.nesting)}</b></div>`).join("")}
        ${R.filter(r => uRezanju(r) && !naPauzi(r)).map(r => `<div class="zad" style="color:var(--hot)">▶ Reže se nesting <b style="color:var(--hot)">${esc(r.nesting)}</b>${r.nastavakOd ? " (preuzeto od " + esc(r.nastavakOd.ko) + ")" : ""}${r.debljina ? " · " + esc(r.debljina) + " mm" : ""} · od ${esc(r.poc)} (${hm(reze(r))})</div>`).join("")}
        ${zad ? `<div class="zad">Zadnji nesting: <b>${esc(zad.nesting)}</b>${zad.debljina ? " · " + esc(zad.debljina) + " mm" : ""} · ${esc(prije(zad.sp || s.izmijenjeno))}</div>` : `<div class="zad">Još nema upisanih nestinga</div>`}
        ${z ? `<div class="zad" style="color:var(--hot)">Zastoji ukupno ${hm(z)}${zadZ ? " · zadnji: " + esc(zadZ.razlog) : ""}</div>` : ""}
        ${s.napomena ? `<div class="n">${esc(s.napomena)}</div>` : ""}
        ${staro ? `<div class="stari">Nije ažurirano ${esc(prije(s.izmijenjeno))} – možda operater zaboravio završiti smjenu</div>` : ""}
      </button>`;
    }
  }
  out.innerHTML = html;
}
$("#uz-out").onclick = e => { const b = e.target.closest("[data-id]"); if (!b) return; const s = S.smjene.find(x => x.id === b.dataset.id); if (s) openForm(s); };
setInterval(() => {
  if (S.view === "uz") renderUz();
  if (S.view === "mn" && !$("#mn-q").value) renderMn();
  if (S.view === "form" && S.cur && S.cur.id && jeOperater() && !$("#f-save").classList.contains("hide") && istekla(S.cur)) {
    S.dirty = false; openForm(S.cur); toast("Smjena je zaključana – prošlo je 15 min od kraja smjene", 5000);
  }
  if (S.view === "form" && S.cur) S.cur.redovi.forEach((r, i) => {
    const b = document.querySelector(`[data-stop="${i}"]`);
    if (b && uRezanju(r) && !naPauzi(r)) b.textContent = "■ Završi rezanje · " + hm(reze(r));
    const pz = b && b.closest(".card") && b.closest(".card").querySelector(".pauza");
    if (pz && naPauzi(r)) pz.textContent = "⏸ Pauza od " + otvorenaPauza(r).od + " · " + hm(diff(otvorenaPauza(r).od, sadaHM()) || 0);
  });
}, 30000);

/* ---------------- moji nestinzi (operater) ---------------- */
function renderMn() {
  const out = $("#mn-out");
  if (!S.smjUcitane) { out.innerHTML = `<div class="empty">Učitavam…</div>`; return; }
  const q = $("#mn-q").value.trim();
  const moje = S.smjene.filter(s => s.autorId === S.ja.id);
  const jucer = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); })();
  const aktivna = moje.find(s => uTokuSad(s) && s.datum >= jucer);
  $("#mn-start").textContent = aktivna ? "Nastavi moju smjenu u toku" : "+ Počni novu smjenu";
  let L = [];
  for (const s of moje) (s.redovi || []).forEach((r, i) => L.push({ s, r, i }));
  if (q) L = L.filter(x => String(x.r.nesting).includes(q));
  let html = "";
  if (!L.length) html = q ? `<div class="empty">Nisi rezao nesting „${esc(q)}“.</div>` : `<div class="empty"><h3>Još nemaš izrezanih nestinga</h3>Dodirni gornje dugme i počni smjenu.</div>`;
  let last = "";
  for (const { s, r, i } of L.slice(0, 400)) {
    if (s.datum !== last) { last = s.datum; html += `<div class="day">${esc(dayName(s.datum))}, ${esc(fmtDate(s.datum))}</div>`; }
    html += `<button class="card sh mn" type="button" data-id="${esc(s.id)}">
      <div class="a"><b>Nesting ${esc(r.nesting)}</b>${valOd(s, r, i) ? `<span class="tag" style="background:var(--ok)">✓ potvrđeno</span>` : uRezanju(r) ? `<span class="tag tok">reže se</span>` : ""}</div>
      <div class="m">${uRezanju(r) ? `<span>${naPauzi(r) ? "⏸ pauza" : "⏱ reže se"} od <strong>${esc(r.poc)}</strong> (${hm(reze(r))} rezanja)</span>` : rowMin(r) ? `<span>⏱ <strong>${hm(rowMin(r))}</strong>${r.poc && r.kraj ? " (" + esc(r.poc) + "–" + esc(r.kraj) + ")" : ""}</span>` : ""}${r.debljina ? `<span><strong>${esc(r.debljina)}</strong> mm</span>` : ""}<span>${esc(r.masina || s.masina || "")}</span><span>${esc(s.smjena)}. smjena</span>${r.tabla ? `<span>${esc(r.tabla)}</span>` : ""}</div></button>`;
  }
  if (q) {   // isti broj kod drugih operatera – bez imena i vremena
    const dr = [];
    for (const s of S.smjene) if (s.autorId !== S.ja.id) (s.redovi || []).forEach(r => { if (String(r.nesting).trim() === q) dr.push({ s, r }); });
    if (dr.length) html += `<div class="sect"><h2>Kod drugih operatera</h2><span>${dr.length}×</span></div><div class="card">` +
      dr.map(x => `<div class="li"><div><b>Nesting ${esc(x.r.nesting)}</b><small>${esc(fmtDate(x.s.datum))} · ${esc(x.s.smjena)}. smjena · ${esc(x.r.masina || x.s.masina || "")}</small></div></div>`).join("") + `</div>`;
  }
  out.innerHTML = html;
}
$("#mn-q").oninput = renderMn;
$("#mn-start").onclick = mojaSmjena;
$("#mn-out").onclick = e => { const b = e.target.closest("[data-id]"); if (!b) return; const s = S.smjene.find(x => x.id === b.dataset.id); if (s) openForm(s); };

/* ---------------- lista ---------------- */
const shMin = s => Object.values(s.ukupno || {}).reduce((a, b) => a + (+b || 0), 0);
function renderList() {
  const out = $("#l-out");
  if (!S.smjUcitane) { out.innerHTML = `<div class="empty">Učitavam…</div>`; return; }
  const q = $("#l-q").value.trim().toLowerCase();
  let L = S.smjene;
  $("#l-nv").classList.toggle("hide", !smijeValidirati());
  if (smijeValidirati() && $("#l-nvc").checked) L = L.filter(s => (s.redovi || []).length && valBroj(s) < s.redovi.length);
  if (q) L = L.filter(s => [s.operater, s.napomena, s.masina, ...(s.redovi || []).map(r => r.nesting + " " + r.tabla), ...(s.zastoji || []).map(z => z.razlog)].join(" ").toLowerCase().includes(q));
  if (!L.length) {
    out.innerHTML = q ? `<div class="empty">Nema rezultata za „${esc(q)}“.</div>`
      : `<div class="empty"><h3>Još nema upisanih smjena</h3>${smijePisati() ? "Pritisni <b>+ Nova</b> dolje i upiši prvu." : "Ovdje će se pojaviti smjene koje upišu operateri."}</div>`;
    return;
  }
  let html = "", last = "";
  for (const s of L.slice(0, 300)) {
    if (s.datum !== last) { last = s.datum; html += `<div class="day">${esc(dayName(s.datum))}, ${esc(fmtDate(s.datum))}</div>`; }
    const R = s.redovi || [], z = (s.zastoji || []).reduce((a, x) => a + num(x.min), 0);
    html += `<button class="card sh" type="button" data-id="${esc(s.id)}">
      <div class="a"><b>${esc(s.operater)}</b><span>${uTokuSad(s) ? '<span class="tag tok">u toku</span> ' : ""}<span class="tag s${esc(s.smjena)}">${esc(s.smjena)}. smjena</span></span></div>
      <div class="m"><span>${esc(s.pocetak)}–${esc(s.kraj)}</span><span><strong>${R.length}</strong> nest.</span>${vidiValidaciju() && R.length ? (valBroj(s) >= R.length ? `<span style="color:var(--ok)">✓ validirano</span>` : `<span>valid. <strong>${valBroj(s)}/${R.length}</strong></span>`) : ""}<span>rez <strong>${hm(shMin(s))}</strong></span>${z ? `<span style="color:var(--hot)">zastoj ${hm(z)}</span>` : ""}</div>
      ${s.napomena ? `<div class="n">${esc(s.napomena)}</div>` : ""}</button>`;
  }
  if (L.length > 300) html += `<p style="text-align:center;color:var(--mute)">Prikazano 300 najnovijih – koristi pretragu za starije.</p>`;
  out.innerHTML = html;
}
$("#l-q").oninput = renderList;
$("#l-nvc").onchange = renderList;
$("#l-out").onclick = e => { const b = e.target.closest("[data-id]"); if (!b) return; const s = S.smjene.find(x => x.id === b.dataset.id); if (s) openForm(s); };

/* ---------------- izvještaj ---------------- */
const MJ = ["januar", "februar", "mart", "april", "maj", "juni", "juli", "august", "septembar", "oktobar", "novembar", "decembar"];
function raspon() {            // [od, do] kao "YYYY-MM-DD"
  const d = new Date(), t = today();
  switch (S.per) {
    case "d0": return [t, t];
    case "d1": { d.setDate(d.getDate() - 1); const y = ymd(d); return [y, y]; }
    case "7": { d.setDate(d.getDate() - 6); return [ymd(d), t]; }
    case "m0": return [t.slice(0, 8) + "01", t];
    case "m1": { const p = new Date(d.getFullYear(), d.getMonth() - 1, 1), k = new Date(d.getFullYear(), d.getMonth(), 0); return [ymd(p), ymd(k)]; }
    case "od": { let a = S.od || t, b = S.do_ || t; if (a > b) [a, b] = [b, a]; return [a, b]; }
  }
  return [t, t];
}
function opisPerioda() {
  const [a, b] = raspon();
  if (S.per === "m0" || S.per === "m1") { const [y, m] = a.split("-"); return MJ[+m - 1][0].toUpperCase() + MJ[+m - 1].slice(1) + " " + y + "."; }
  return a === b ? dayName(a) + ", " + fmtDate(a) : fmtDate(a) + " – " + fmtDate(b);
}
function inPer(s) { const [a, b] = raspon(); return s.datum >= a && s.datum <= b; }
function bars(obj, cls) {
  const e = Object.entries(obj).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!e.length) return `<p style="margin:0;color:var(--mute)">Nema podataka u ovom periodu.</p>`;
  const mx = e[0][1];
  return e.map(([k, v]) => `<div class="bar ${cls || ""}"><div class="l"><span>${esc(k)}</span><b>${hm(v)}</b></div><div class="t"><i style="width:${(v / mx * 100).toFixed(1)}%"></i></div></div>`).join("");
}
/* smjene odabranog perioda; za period stariji od DANA dana povuče ih jednom iz baze */
function listaPerioda() {
  const [a, b] = raspon();
  if (a >= S.granica) return S.smjene.filter(inPer);
  const k = a + "|" + b;
  if (S.stare && S.stare.k === k) return S.stare.L;
  if (S.stareUcit !== k) {
    S.stareUcit = k;
    const F = S.F;
    F.getDocs(F.query(F.collection(S.db, "smjene"), F.where("datum", ">=", a), F.where("datum", "<=", b))).then(snap => {
      const L = snap.docs.map(d => normSmjena(Object.assign({}, d.data(), { id: d.id }))).filter(x => x.datum && x.obrisano !== true)
        .sort((x, y) => x.datum !== y.datum ? (x.datum < y.datum ? 1 : -1) : (+y.smjena || 0) - (+x.smjena || 0));
      S.stare = { k, L }; S.stareUcit = null;
      if (S.view === "rep") renderRep();
    }).catch(e => { S.stareUcit = null; toast("Ne mogu učitati starije smjene: " + e.message, 4000); });
  }
  return null;
}
function renderRep() {
  for (const b of [...$("#r-per").children, ...$("#r-per2").children]) b.setAttribute("aria-pressed", String(b.dataset.v === S.per));
  $("#r-raspon").classList.toggle("hide", S.per !== "od");
  if (S.per === "od") { const [a, b] = raspon(); $("#r-od").value = a; $("#r-do").value = b; }
  $("#r-period").textContent = opisPerioda();
  const L = listaPerioda();
  if (!L) { $("#r-period").textContent = opisPerioda() + " · učitavam starije smjene…"; ["#r-kpi", "#r-mas", "#r-zas", "#r-op"].forEach(x => $(x).innerHTML = ""); $("#r-msg").textContent = ""; return; }
  const mas = {}, zas = {}, op = {}; MAS().forEach(m => mas[m] = 0);
  let nest = 0, rad = 0; const razl = new Set();
  for (const s of L) {
    for (const r of s.redovi || []) { const m = +r.trajanje || rowMin(r); const k = r.masina || MAS()[0]; mas[k] = (mas[k] || 0) + m; if (!r.nastavakOd) nest++; razl.add(String(r.nesting).trim()); op[s.operater] = (op[s.operater] || 0) + m; }
    for (const z of s.zastoji || []) { const k = (z.razlog || "Ostalo").trim(); zas[k] = (zas[k] || 0) + num(z.min); }
    rad += diff(s.pocetak, s.kraj) || 0;
  }
  const rez = Object.values(mas).reduce((a, b) => a + b, 0), zs = Object.values(zas).reduce((a, b) => a + b, 0);
  const isk = rad ? Math.round(rez / rad * 100) : 0;
  $("#r-kpi").innerHTML = [["Ukupno sječenje", hm(rez), "hotb"], ["Iskorištenost smjena", isk + "%", ""], ["Rezanja / različitih nestinga", nest + " / " + razl.size, ""], ["Zastoji", hm(zs), ""]]
    .map(([a, b, c]) => `<div><small>${a}</small><b class="${c}">${b}</b></div>`).join("");
  $("#r-mas").innerHTML = bars(mas); $("#r-zas").innerHTML = bars(zas, "z"); $("#r-op").innerHTML = bars(op);
  $("#r-msg").textContent = L.length + " smjena";
}
function birajPer(e) {
  const b = e.target.closest("button"); if (!b) return;
  S.per = b.dataset.v; ls.set("dr-per2", S.per);
  if (S.per === "od" && !S.od) { const [x, y] = [today().slice(0, 8) + "01", today()]; S.od = x; S.do_ = y; }
  renderRep();
}
$("#r-per").onclick = birajPer; $("#r-per2").onclick = birajPer;
$("#r-od").onchange = e => { S.od = e.target.value; ls.set("dr-od", S.od); renderRep(); };
$("#r-do").onchange = e => { S.do_ = e.target.value; ls.set("dr-do", S.do_); renderRep(); };

function excel() {
  const [od, do_] = raspon();
  const L0 = listaPerioda(); if (!L0) return { n: -1 };
  const L = L0.slice().sort((a, b) => a.datum < b.datum ? -1 : a.datum > b.datum ? 1 : a.smjena - b.smjena);
  const M = [...new Set(MAS().concat(L.flatMap(s => (s.redovi || []).map(r => r.masina).filter(Boolean))))];
  const tr = r => +r.trajanje || rowMin(r);
  const zMin = s => (s.zastoji || []).reduce((a, z) => a + num(z.min), 0);
  const perM = s => { const t = {}; M.forEach(m => t[m] = 0); (s.redovi || []).forEach(r => { const k = r.masina || M[0]; t[k] = (t[k] || 0) + tr(r); }); return t; };
  const sum = (arr, i) => arr.reduce((a, r) => a + (typeof r[i] === "object" ? +r[i].v || 0 : +r[i] || 0), 0);
  const min = v => ({ v });
  const naslov = "Dnevnik rezanja · " + opisPerioda();

  // 1) Po danu
  const dani = {};
  for (const s of L) (dani[s.datum] = dani[s.datum] || []).push(s);
  const dRed = Object.keys(dani).sort().map(d => {
    const S_ = dani[d], pm = {}; M.forEach(m => pm[m] = 0);
    let nest = 0, z = 0, rad = 0; const rz = new Set();
    S_.forEach(s => { const t = perM(s); M.forEach(m => pm[m] += t[m]); nest += (s.redovi || []).filter(r => !r.nastavakOd).length; (s.redovi || []).forEach(r => rz.add(String(r.nesting).trim())); z += zMin(s); rad += diff(s.pocetak, s.kraj) || 0; });
    const uk = M.reduce((a, m) => a + pm[m], 0);
    return [fmtDate(d), dayName(d), S_.length, nest, rz.size, ...M.map(m => min(pm[m])), min(uk), min(z), rad ? Math.round(uk / rad * 100) : ""];
  });
  const radUk = L.reduce((a, s) => a + (diff(s.pocetak, s.kraj) || 0), 0);
  const ukRez = dRed.reduce((a, r) => a + r[5 + M.length].v, 0);
  const list1 = { ime: "Po danu", naslov, kolone: [{ naslov: "Datum", sirina: 12 }, { naslov: "Dan", sirina: 12 }, { naslov: "Smjena", sirina: 8 }, { naslov: "Rezanja nestinga", sirina: 10 }, { naslov: "Različitih nestinga", sirina: 11 }, ...M.map(m => ({ naslov: m + " (h:mm)", sirina: 13 })), { naslov: "Ukupno rezanje", sirina: 13 }, { naslov: "Zastoji", sirina: 10 }, { naslov: "Iskorištenost %", sirina: 13 }],
    redovi: dRed, zbir: dRed.length ? ["UKUPNO", "", sum(dRed, 2), sum(dRed, 3), new Set(L.flatMap(s => (s.redovi || []).map(r => String(r.nesting).trim()))).size, ...M.map((m, i) => min(sum(dRed, 5 + i))), min(ukRez), min(sum(dRed, 6 + M.length)), radUk ? Math.round(ukRez / radUk * 100) : ""] : null };

  // 2) Smjene
  const sRed = L.map(s => { const t = perM(s), uk = M.reduce((a, m) => a + t[m], 0);
    return [fmtDate(s.datum), s.smjena, s.operater, s.pocetak, s.kraj, (s.redovi || []).filter(r => !r.nastavakOd).length, new Set((s.redovi || []).map(r => String(r.nesting).trim())).size, ...M.map(m => min(t[m])), min(uk), min(zMin(s)), (s.zastoji || []).map(z => z.razlog + " " + num(z.min) + " min").join(", "), s.napomena || ""]; });
  const list2 = { ime: "Smjene", naslov, kolone: [{ naslov: "Datum", sirina: 12 }, { naslov: "Smjena", sirina: 8 }, { naslov: "Operater", sirina: 16 }, { naslov: "Početak rada", sirina: 10 }, { naslov: "Kraj rada", sirina: 10 }, { naslov: "Rezanja nestinga", sirina: 10 }, { naslov: "Različitih nestinga", sirina: 11 }, ...M.map(m => ({ naslov: m, sirina: 12 })), { naslov: "Ukupno rezanje", sirina: 12 }, { naslov: "Zastoji", sirina: 10 }, { naslov: "Zastoji – razlozi", sirina: 34 }, { naslov: "Napomena", sirina: 50 }],
    redovi: sRed, zbir: sRed.length ? ["UKUPNO", "", "", "", "", sum(sRed, 5), "", ...M.map((m, i) => min(sum(sRed, 7 + i))), min(sum(sRed, 7 + M.length)), min(sum(sRed, 8 + M.length)), "", ""] : null };

  // 3) Nestinzi
  const redBr = {}, brojac = {};
  [...new Map([...(S.stare ? S.stare.L : []), ...S.smjene].map(x => [x.id, x])).values()].sort((a, b) => a.datum < b.datum ? -1 : a.datum > b.datum ? 1 : (a.smjena - b.smjena) || ((a.kreirano || 0) - (b.kreirano || 0)))
    .forEach(s => (s.redovi || []).forEach(r => { if (r.nastavakOd) return; const k = String(r.nesting).trim(); brojac[k] = (brojac[k] || 0) + 1; redBr[s.id + "|" + (r.rid || r.nesting + r.poc)] = brojac[k]; }));
  // nastavak dobija isti broj kao prvi dio
  [...new Map([...(S.stare ? S.stare.L : []), ...S.smjene].map(x => [x.id, x])).values()].forEach(s => (s.redovi || []).forEach(r => { if (r.nastavakOd) redBr[s.id + "|" + r.rid] = redBr[r.nastavakOd.sid + "|" + r.nastavakOd.rid]; }));
  const dioTr = l => { const o = nadjiSmjenu(l.sid), q = o && (o.redovi || []).find(x => x.rid === l.rid); return q ? (+q.trajanje || rowMin(q)) : 0; };
  const nRed = [];
  for (const s of L) for (const r of s.redovi || []) { const t = tr(r), p = num(r.plan);
    const vv = valOd(s, r, (s.redovi || []).indexOf(r));
    nRed.push([fmtDate(s.datum), s.smjena, s.operater, num(r.nesting) && String(num(r.nesting)) === String(r.nesting).trim() ? num(r.nesting) : r.nesting, redBr[s.id + "|" + (r.rid || r.nesting + r.poc)] || "", r.debljina ? (isFinite(+String(r.debljina).replace(",", ".")) ? +String(r.debljina).replace(",", ".") : r.debljina) : "", r.masina || "", r.poc || "", r.kraj || "", min(t), p ? min(p) : min(""), p ? t - p : "", r.tabla || "", vv ? "DA" : "", vv ? vv.ko + " " + fmtDate(ymd(new Date(vv.kad))) + " " + vrijeme(vv.kad) : "",
      r.nastavakOd ? "dio 2/2 – nastavak od " + r.nastavakOd.ko : r.preuzeto ? "dio 1/2 – nastavio " + r.preuzeto.ko : r.predano ? "dio 1/2 – čeka preuzimanje" : "",
      r.nastavakOd ? min(t + dioTr(r.nastavakOd)) : r.preuzeto ? min(t + dioTr(r.preuzeto)) : min(""), pauzaMin(r, false) ? min(pauzaMin(r, false)) : min("")]); }
  const list3 = { ime: "Nestinzi", naslov, kolone: [{ naslov: "Datum", sirina: 12 }, { naslov: "Smjena", sirina: 8 }, { naslov: "Operater", sirina: 16 }, { naslov: "Nesting", sirina: 10 }, { naslov: "Rezanje br.", sirina: 9 }, { naslov: "Debljina (mm)", sirina: 10 }, { naslov: "Mašina", sirina: 15 }, { naslov: "Početak", sirina: 9 }, { naslov: "Kraj", sirina: 9 }, { naslov: "Trajanje", sirina: 10 }, { naslov: "Sa plana", sirina: 10 }, { naslov: "Razlika (min)", sirina: 11 }, { naslov: "Oznaka table", sirina: 16 }, { naslov: "Validirano", sirina: 11 }, { naslov: "Validirao", sirina: 24 }, { naslov: "Nastavak", sirina: 26 }, { naslov: "Ukupno oba dijela", sirina: 12 }, { naslov: "Pauze", sirina: 9 }],
    redovi: nRed, zbir: nRed.length ? ["UKUPNO", "", "", nRed.filter(x => !String(x[15]).startsWith("dio 2/2")).length + " nest.", "", "", "", "", "", min(sum(nRed, 9)), min(sum(nRed, 10)), "", "", nRed.filter(r => r[13] === "DA").length + "/" + nRed.length, "", "", "", min(sum(nRed, 17))] : null };

  // 4) Zastoji
  const zRed = [], zZbir = {};
  for (const s of L) for (const z of s.zastoji || []) { const k = (z.razlog || "Ostalo").trim(); zRed.push([fmtDate(s.datum), s.smjena, s.operater, k, min(num(z.min))]); zZbir[k] = (zZbir[k] || 0) + num(z.min); }
  const list4 = { ime: "Zastoji", naslov, kolone: [{ naslov: "Datum", sirina: 12 }, { naslov: "Smjena", sirina: 8 }, { naslov: "Operater", sirina: 16 }, { naslov: "Razlog", sirina: 32 }, { naslov: "Trajanje", sirina: 10 }],
    redovi: zRed.concat(zRed.length ? [["", "", "", "", ""], ["ZBIR PO RAZLOGU", "", "", "", ""]].concat(Object.entries(zZbir).sort((a, b) => b[1] - a[1]).map(([k, v]) => ["", "", "", k, min(v)])) : []),
    zbir: zRed.length ? ["UKUPNO", "", "", "", min(Object.values(zZbir).reduce((a, b) => a + b, 0))] : null };

  const ime = "Dnevnik-rezanja_" + (od === do_ ? od : od + "_do_" + do_) + ".xlsx";
  return { ime, data: XLSX.napravi([list1, list2, list3, list4]), n: L.length };
}
$("#r-xls").onclick = () => {
  const e = excel();
  if (e.n < 0) { toast("Još učitavam starije smjene – pokušaj za par sekundi"); return; }
  if (!e.n) { toast("U ovom periodu nema upisanih smjena"); return; }
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (bridge && bridge.podijeliBinarno) { bridge.podijeliBinarno(e.ime, XLSX.base64(e.data), mime); return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([e.data], { type: mime })); a.download = e.ime; a.click();
};

/* ---------------- više ---------------- */
function renderVise() {
  $("#v-ja").innerHTML = `<b style="font-size:18px">${esc(S.ja.ime)}</b><small style="display:block;color:var(--mute)">${esc(S.ja.korime)} · ${esc(ULOGE[S.ja.uloga])}</small>`;
  document.querySelectorAll(".adm").forEach(e => e.classList.toggle("hide", !jeAdmin()));
  $("#v-ver").textContent = bridge && bridge.nazivVerzije ? "Verzija " + bridge.nazivVerzije() : "Web verzija (iPhone / preglednik)";
}
$("#m-loz").onclick = () => { ["#pz-s", "#pz-n", "#pz-n2"].forEach(x => $(x).value = ""); $("#pz-err").textContent = ""; show("loz"); };
$("#m-kor").onclick = () => { noviKor(); show("kor"); };
$("#m-obr").onclick = () => show("obr");
function renderObr() {
  const L = S.obrisane.slice().sort((a, b) => (b.obrisanoKad || 0) - (a.obrisanoKad || 0));
  $("#obr-out").innerHTML = L.length ? L.map(s => `<div class="card"><div class="a" style="display:flex;justify-content:space-between;gap:8px"><b>${esc(s.operater)} · ${esc(fmtDate(s.datum))} · ${esc(s.smjena)}. smjena</b></div>
    <div style="color:var(--mute);font-size:14px;margin:4px 0 10px">${(s.redovi || []).length} nestinga · ${esc(s.masina || "")} · obrisao ${esc(s.obrisao || "?")}${s.obrisanoKad ? ", " + esc(fmtDate(ymd(new Date(s.obrisanoKad)))) + " " + vrijeme(s.obrisanoKad) : ""}</div>
    <button class="btn w" type="button" data-vrati="${esc(s.id)}">Vrati smjenu</button></div>`).join("")
    : `<div class="empty">Nema obrisanih smjena u zadnjih ${DANA} dana.</div>`;
}
$("#obr-out").onclick = async e => {
  const b = e.target.closest("[data-vrati]"); if (!b) return;
  try { await S.F.updateDoc(S.F.doc(S.db, "smjene", b.dataset.vrati), { obrisano: false, vratio: S.ja.ime }); toast("Smjena vraćena"); } catch (x) { toast("Nije uspjelo: " + x.message); }
};
$("#m-pos").onclick = () => { $("#p-mas").value = MAS().join("\n"); $("#p-raz").value = ZR().join("\n"); S.tmpGrp = Object.assign({}, S.post.grupe || {}); renderGrp(); show("pos"); };
function renderGrp() {
  const M = [...new Set($("#p-mas").value.split("\n").map(x => x.trim()).filter(Boolean))];
  $("#p-grp").innerHTML = M.map((m, i) => `<div class="row" style="align-items:center;margin-bottom:6px;flex-wrap:nowrap"><span style="flex:1 1 auto">${esc(m)}</span>
    <select data-g="${i}" style="flex:0 0 130px">${GRUPE.map(g => `<option${g === (S.tmpGrp[m] || grupaOd(m)) ? " selected" : ""}>${g}</option>`).join("")}</select></div>`).join("");
  $("#p-grp").querySelectorAll("select").forEach(sel => sel.onchange = () => { S.tmpGrp[M[+sel.dataset.g]] = sel.value; });
}
$("#p-mas").addEventListener("input", renderGrp);
$("#m-upd").onclick = () => provjeriAzuriranje(true);
$("#m-out").onclick = async () => { if (await pitaj("Odjava", "Želiš se odjaviti s ovog mobitela?", "Odjavi")) odjava(); };

$("#pz-go").onclick = async () => {
  const e = $("#pz-err"), s = $("#pz-s").value, n = $("#pz-n").value;
  e.textContent = "";
  if (S.ja.pinHash !== await hash(S.ja.korime, s)) { e.textContent = "Trenutna lozinka nije tačna."; return; }
  if (n.length < 4) { e.textContent = "Nova lozinka mora imati barem 4 znaka."; return; }
  if (n !== $("#pz-n2").value) { e.textContent = "Nove lozinke se ne podudaraju."; return; }
  const h = await hash(S.ja.korime, n), staro = ls.get("dr-ses", null);
  ls.set("dr-ses", { id: S.ja.id, h });   // prije zapisa – snapshot stiže odmah
  try {
    await S.F.updateDoc(S.F.doc(S.db, "korisnici", S.ja.id), { pinHash: h, pocetnaLozinka: S.F.deleteField() });
    toast("Lozinka promijenjena"); show("vise", false);
  } catch (x) { ls.set("dr-ses", staro); e.textContent = "Nije spremljeno: " + x.message; }
};

/* ---------------- korisnici (admin) ---------------- */
function renderKor() {
  const L = S.korisnici.slice().sort((a, b) => (a.aktivan === false) - (b.aktivan === false) || a.ime.localeCompare(b.ime));
  $("#k-list").innerHTML = L.map(k => `<div class="li"><div><b${k.aktivan === false ? ' style="opacity:.5"' : ""}>${esc(k.ime)}</b><small>${esc(k.korime)} · ${esc(ULOGE[k.uloga] || k.uloga)}${k.masina ? " · " + esc(k.masina) : ""}${k.aktivan === false ? " · neaktivan" : ""}${k.pocetnaLozinka ? " · početna lozinka: " + esc(k.pocetnaLozinka) : ""}</small></div><button class="btn" type="button" data-k="${esc(k.id)}">Uredi</button></div>`).join("");
}
function masOpcije(extra) {
  const L = MAS().concat(extra && !MAS().includes(extra) ? [extra] : []);
  return `<option value="">— operater sam bira —</option>` + L.map(m => `<option value="${esc(m)}">${esc(m)} (${esc(grupaOd(m))})</option>`).join("");
}
function noviKor() {
  S.uredi = null; $("#k-naslov").textContent = "Novi korisnik";
  $("#k-mas").innerHTML = masOpcije(); $("#k-mas").value = "";
  $("#k-ime").value = ""; $("#k-kor").value = ""; $("#k-kor").disabled = false; $("#k-ulo").value = "operater";
  $("#k-loz").value = String(1000 + Math.floor(Math.random() * 9000)); $("#k-akt").checked = true; $("#k-err").textContent = "";
}
$("#k-list").onclick = e => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  const k = S.korisnici.find(x => x.id === b.dataset.k); if (!k) return;
  S.uredi = k; $("#k-naslov").textContent = "Uredi: " + k.ime;
  $("#k-mas").innerHTML = masOpcije(k.masina); $("#k-mas").value = k.masina || "";
  $("#k-ime").value = k.ime; $("#k-kor").value = k.korime; $("#k-kor").disabled = true; $("#k-ulo").value = k.uloga;
  $("#k-loz").value = ""; $("#k-loz").placeholder = "prazno = ne mijenjaj"; $("#k-akt").checked = k.aktivan !== false; $("#k-err").textContent = "";
  $("#k-ime").scrollIntoView({ block: "center" });
};
$("#k-ime").oninput = () => {
  if (S.uredi) return;
  const d = { č: "c", ć: "c", š: "s", ž: "z", đ: "dj" };
  const p = $("#k-ime").value.trim().toLowerCase().replace(/[čćšžđ]/g, c => d[c]).split(/\s+/);
  $("#k-kor").value = p.length > 1 ? (p[0][0] + p.slice(1).join("")).replace(/[^a-z0-9]/g, "") : (p[0] || "").replace(/[^a-z0-9]/g, "");
};
$("#k-novi").onclick = noviKor;
$("#k-spremi").onclick = async () => {
  const e = $("#k-err"); e.textContent = "";
  const ime = $("#k-ime").value.trim(), kor = $("#k-kor").value.trim().toLowerCase(), ulo = $("#k-ulo").value, masina = $("#k-mas").value, loz = $("#k-loz").value.trim(), akt = $("#k-akt").checked;
  if (!ime) { e.textContent = "Upiši ime."; return; }
  if (!/^[a-z0-9._-]{3,}$/.test(kor)) { e.textContent = "Korisničko ime: barem 3 znaka, mala slova i brojevi."; return; }
  if (S.uredi && S.uredi.id === S.ja.id && (ulo !== "admin" || !akt)) { e.textContent = "Ne možeš sebi oduzeti administratora."; return; }
  const F = S.F;
  try {
    if (S.uredi) {
      const p = { ime, uloga: ulo, aktivan: akt, masina };
      if (loz) { if (loz.length < 4) { e.textContent = "Lozinka barem 4 znaka."; return; } p.pinHash = await hash(kor, loz); p.pocetnaLozinka = loz; if (S.uredi.id === S.ja.id) ls.set("dr-ses", { id: S.ja.id, h: p.pinHash }); }
      await F.updateDoc(F.doc(S.db, "korisnici", S.uredi.id), p);
    } else {
      if (S.korisnici.some(k => k.korime === kor)) { e.textContent = "To korisničko ime već postoji."; return; }
      if (loz.length < 4) { e.textContent = "Lozinka barem 4 znaka."; return; }
      await F.setDoc(F.doc(F.collection(S.db, "korisnici")), { ime, korime: kor, uloga: ulo, aktivan: akt, masina, pinHash: await hash(kor, loz), pocetnaLozinka: loz, kreirano: Date.now() });
    }
    toast("Korisnik spremljen"); noviKor();
  } catch (x) { e.textContent = "Nije spremljeno: " + x.message; }
};
$("#k-share").onclick = () => {
  const L = S.korisnici.filter(k => k.aktivan !== false);
  const t = "Dnevnik rezanja – pristupni podaci\n\n" + L.map(k => `${k.ime} (${ULOGE[k.uloga]})\n  korisničko ime: ${k.korime}\n  lozinka: ${k.pocetnaLozinka || "(već promijenjena)"}`).join("\n\n")
    + "\n\nAplikacija: https://github.com/" + window.IZDANJA_REPO;
  if (bridge && bridge.podijeliTekst) bridge.podijeliTekst("Dnevnik rezanja – pristup", t);
  else navigator.clipboard && navigator.clipboard.writeText(t).then(() => toast("Kopirano"));
};

/* ---------------- postavke (admin) ---------------- */
$("#p-go").onclick = async () => {
  const lin = s => [...new Set(s.split("\n").map(x => x.trim()).filter(Boolean))];
  const masine = lin($("#p-mas").value), razlozi = lin($("#p-raz").value);
  if (!masine.length) { toast("Upiši barem jednu mašinu"); return; }
  const grupe = {}; masine.forEach(m => grupe[m] = S.tmpGrp[m] || grupaOd(m));
  try { await S.F.setDoc(S.F.doc(S.db, "postavke", "opce"), { masine, razlozi, grupe }, { merge: true }); toast("Spremljeno"); show("vise", false); }
  catch (x) { toast("Nije spremljeno: " + x.message); }
};

/* ---------------- ažuriranje aplikacije ---------------- */
const trenutnaVerzija = () => bridge && bridge.verzijaAplikacije ? bridge.verzijaAplikacije() : 0;
let nova = null, azurira = false;
async function provjeriAzuriranje(rucno) {
  // web/iPhone verzija: uvijek je najnovija – dovoljno je ponovo učitati
  if (!trenutnaVerzija()) { if (rucno) { toast("Učitavam najnoviju verziju…"); setTimeout(() => location.reload(), 600); } return; }
  try {
    const baza = `https://raw.githubusercontent.com/${window.IZDANJA_REPO}/main/`;
    const r = await fetch(baza + "verzija.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "još nema objavljenih verzija" : "poslužitelj " + r.status);
    const v = await r.json();
    const n = parseInt(v.verzija, 10) || 0;
    if (v.apk && n > trenutnaVerzija()) {
      nova = { n, url: baza + encodeURIComponent(v.apk) };
      $("#upd").classList.remove("hide");
      if (rucno) azuriraj();
    } else { nova = null; if (rucno) toast("Imaš najnoviju verziju (" + trenutnaVerzija() + ")"); }
  } catch (e) { if (rucno) toast("Provjera nije uspjela: " + e.message); }
}
async function azuriraj() {
  if (!nova || azurira) return;
  if (bridge.mozeInstalirati && !bridge.mozeInstalirati()) {
    if (await pitaj("Dopusti instalaciju", "Android traži dopuštenje da Dnevnik rezanja instalira svoju novu verziju. Uključi „Dopusti iz ovog izvora“, vrati se i ponovo dodirni zelenu traku.", "Otvori postavke")) bridge.dozvolaInstalacije();
    return;
  }
  azurira = true; $("#upd").textContent = "Preuzimam novu verziju…";
  bridge.azuriraj(nova.url);
}
$("#upd").onclick = azuriraj;
window.onAzuriranje = (p, poruka) => {
  const u = $("#upd");
  if (p < 0) { azurira = false; u.textContent = "Nova verzija je spremna – dodirni za ažuriranje"; toast("Ažuriranje nije uspjelo: " + (poruka || "")); return; }
  if (p > 100) { azurira = false; u.textContent = "Potvrdi instalaciju u prozoru koji se otvorio"; return; }
  u.textContent = `Preuzimam novu verziju… ${p} %`;
};

/* stari zapisi s drugačijim velikim/malim slovima ("Zinser plazma") -> ime iz postavki */
function normMas(m) { if (!m) return m; const k = MAS().find(x => x.toLowerCase() === String(m).toLowerCase()); return k || m; }
function normSmjena(s) {
  s.masina = normMas(s.masina);
  if (s.redovi) s.redovi = s.redovi.map(r => Object.assign({}, r, { masina: normMas(r.masina) }));
  if (s.ukupno) { const u = {}; for (const [k, v] of Object.entries(s.ukupno)) { const n = normMas(k); u[n] = (u[n] || 0) + (+v || 0); } s.ukupno = u; }
  return s;
}

/* ---------------- Firebase ---------------- */
async function start() {
  show("login");
  try { history.pushState(null, ""); } catch (e) {}
  const cfg = window.FIREBASE_CONFIG;
  let F;
  try {
    const base = `https://www.gstatic.com/firebasejs/${FB_VER}/`;
    const [a, f, au] = await Promise.all([import(base + "firebase-app.js"), import(base + "firebase-firestore.js"), import(base + "firebase-auth.js")]);
    F = Object.assign({}, a, f, au);
  } catch (e) {
    $("#sub").textContent = "Nema interneta – uključi podatke ili Wi-Fi i ponovo otvori aplikaciju";
    $("#lg-err").textContent = "Prvo pokretanje traži internet."; return;
  }
  const app = F.initializeApp(cfg);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache() }); } catch (e) { db = F.getFirestore(app); }
  S.F = F;
  try { await F.signInAnonymously(F.getAuth(app)); }
  catch (e) { $("#sub").textContent = "Ne mogu se spojiti: " + e.message; return; }
  S.db = db; podnaslov();

  F.onSnapshot(F.collection(db, "korisnici"), { includeMetadataChanges: false }, async s => {
    S.korisnici = s.docs.map(d => Object.assign({ id: d.id }, d.data()));
    if (!S.korisnici.length && !s.metadata.fromCache) {
      // Prvo pokretanje: napravi administratora admin / admin
      await F.setDoc(F.doc(db, "korisnici", "admin"), { ime: "Administrator", korime: "admin", uloga: "admin", aktivan: true, pinHash: await hash("admin", "admin"), pocetnaLozinka: "admin", kreirano: Date.now() });
      return;
    }
    S.korUcitani = true;
    $("#ops").innerHTML = S.korisnici.filter(k => k.uloga === "operater" && k.aktivan !== false).map(k => `<option value="${esc(k.ime)}">`).join("");
    if (S.ja) {
      const k = S.korisnici.find(x => x.id === S.ja.id);
      if (!k || k.aktivan === false || k.pinHash !== ls.get("dr-ses", {}).h) { odjava(); toast("Odjavljen si – prijavi se ponovo"); return; }
      S.ja = k; podnaslov();
      if (S.view === "kor") renderKor();
      if (S.view === "uz") renderUz();
    } else {
      const ses = ls.get("dr-ses", null);
      const k = ses && S.korisnici.find(x => x.id === ses.id && x.pinHash === ses.h && x.aktivan !== false);
      if (k) uloguj(k);
    }
  }, e => { $("#sub").textContent = "Greška baze: " + e.message; $("#lg-err").textContent = e.code === "permission-denied" ? "Baza odbija pristup – provjeri pravila u Firebaseu." : e.message; });

  F.onSnapshot(F.doc(db, "postavke", "opce"), s => {
    const d = s.exists() ? s.data() : {};
    S.post = { masine: d.masine || DEF_MAS, razlozi: d.razlozi || DEF_ZR, grupe: d.grupe || {} };
    if (S.view === "uz") renderUz();
  }, () => {});

  // svakodnevno samo zadnjih DANA dana (štedi besplatna čitanja); starije se povlači na zahtjev
  F.onSnapshot(F.query(F.collection(db, "smjene"), F.where("datum", ">=", S.granica), F.orderBy("datum", "desc")), s => {
    const svi = s.docs.map(d => normSmjena(Object.assign({}, d.data(), { id: d.id }))).filter(x => x.datum);
    S.obrisane = svi.filter(x => x.obrisano === true);
    if (S.view === "obr") renderObr();
    S.smjene = svi.filter(x => x.obrisano !== true)
      .sort((a, b) => a.datum !== b.datum ? (a.datum < b.datum ? 1 : -1) : (+b.smjena || 0) - (+a.smjena || 0));
    S.smjUcitane = true; podnaslov();
    if (S.view === "list") renderList();
    if (S.view === "uz") renderUz();
    if (S.view === "mn") renderMn();
    if (S.view === "rep") renderRep();
    if (S.view === "form") renderPreuz();
    if (S.view === "form" && S.cur && S.cur.id && (!smijeUredjivati(S.cur) || (!S.dirty && S.cur.autorId !== S.ja.id))) {
      const nov = S.smjene.find(x => x.id === S.cur.id);
      if (nov && nov.izmijenjeno !== S.cur.izmijenjeno) { const y = window.scrollY; openForm(nov); window.scrollTo(0, y); }
    }
  }, e => { $("#l-out").innerHTML = `<div class="empty">Ne mogu učitati smjene: ${esc(e.message)}</div>`; });

  setTimeout(() => provjeriAzuriranje(false), 3000);
  setInterval(() => provjeriAzuriranje(false), 6 * 3600 * 1000);
}
start();
})();
