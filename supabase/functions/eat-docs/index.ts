// Dashboard EAT — fonction « eat-docs » : pièces des équipages (licences, médicaux, assurances…) dans le Google Drive du club.
// Dépôt -> « EAT 2027 / Équipages / <équipage> / À vérifier ».
// Validée -> déplacée dans « … / Documents » et renommée. Refusée -> supprimée du Drive (l'équipage garde le motif).
// Utilise la même autorisation Google que « eat-media » (secret google_refresh, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET).
// Signatures (manex, CGV, règlement sportif) : documents dans « EAT 2027 / Documents à signer », PDF signé dans « … / <équipage> / Signatures ».
import { createClient } from "npm:@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const CSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const ROOT = ["EAT 2027", "Équipages"];
const PENDING = "À vérifier", OK = "Documents";
const MAX = 10 * 1024 * 1024;
const EXT = /\.(pdf|jpe?g|png|heic|heif|webp)$/i;
const db = createClient(URL_, SERVICE, { auth: { persistSession: false } });

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const clean = (s: string) => String(s || "").normalize("NFC").replace(/[\\/:*?"<>|#%\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Sans nom";
const STAFF_W = ["superadmin", "admin"], STAFF_R = ["superadmin", "admin", "lecteur"];

async function who(req: Request) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return null;
  const { data } = await db.auth.getUser(t);
  if (!data || !data.user) return null;
  const { data: p } = await db.from("profiles").select("id,email,name,role,crew_id,views,validator").eq("id", data.user.id).maybeSingle();
  return p;
}
async function secret(key: string) { const { data } = await db.from("eat_secrets").select("value").eq("key", key).maybeSingle(); return data ? data.value : null; }
let cache: { tok: string; exp: number } | null = null;
async function token() {
  if (cache && cache.exp > Date.now() + 60000) return cache.tok;
  const rt = await secret("google_refresh");
  if (!rt) throw new Error("Le Google Drive n'est pas encore relié");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CID, client_secret: CSECRET, refresh_token: rt, grant_type: "refresh_token" }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("Autorisation Google expirée : relie à nouveau le Drive (" + (j.error || r.status) + ")");
  cache = { tok: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 };
  return cache.tok;
}
async function gapi(path: string, init: RequestInit = {}) {
  const t = await token();
  const r = await fetch("https://www.googleapis.com/drive/v3/" + path, { ...init, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  if (r.status === 204) return {};
  if (!r.ok) throw new Error(`Google Drive ${r.status} : ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
async function folder(parts: string[]): Promise<string> {
  const path = parts.join(" / ");
  const { data: hit } = await db.from("eat_drive_folders").select("drive_id").eq("path", path).maybeSingle();
  if (hit) return hit.drive_id as string;
  const parent = parts.length > 1 ? await folder(parts.slice(0, -1)) : "root";
  const name = parts[parts.length - 1].replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = `name = '${name}' and mimeType = 'application/vnd.google-apps.folder' and '${parent}' in parents and trashed = false`;
  const found = await gapi(`files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`);
  const id = found.files && found.files[0] ? found.files[0].id : (await gapi("files?fields=id", { method: "POST", body: JSON.stringify({ name: parts[parts.length - 1], mimeType: "application/vnd.google-apps.folder", parents: [parent] }) })).id;
  await db.from("eat_drive_folders").upsert({ path, drive_id: id });
  return id;
}
async function crewName(id: string) {
  const { data: c } = await db.from("docs").select("data").eq("col", "crews").eq("id", id).maybeSingle();
  return c ? clean(c.data.name || id) : null;
}
const driveId = (path: string) => (path || "").startsWith("drive:") ? path.slice(6) : "";
async function delFile(id: string) { if (id && id !== "pending" && id !== "deleted") { try { await gapi(`files/${id}`, { method: "DELETE" }); } catch (e) { if (!/404/.test((e as Error).message)) throw e; } } }

// ---------- signatures ----------
const SIGN_KEYS = ["manex", "cgv", "reglement"];
const SIGN_DEF: Record<string, string> = { manex: "Manuel d'exploitation (manex)", cgv: "Conditions générales de vente", reglement: "Règlement sportif" };
const MERGE_MAX = 6 * 1024 * 1024;   // au-delà, la page de signature est rangée seule (preuve liée au document par son empreinte)
// liste dans docs (col « meta », id « signdocs ») : écrite seulement par cette fonction, jamais écrasée par les réglages
async function signMeta(): Promise<Record<string, Record<string, unknown>>> { const { data } = await db.from("docs").select("data").eq("col", "meta").eq("id", "signdocs").maybeSingle(); return (data && data.data) || {}; }
async function signMetaSave(sd: Record<string, unknown>, uid: string) {
  const { error } = await db.from("docs").upsert({ col: "meta", id: "signdocs", data: sd, updated_at: new Date().toISOString(), updated_by: uid }, { onConflict: "col,id" });
  if (error) throw new Error(error.message);
}
function signDocs(sd: Record<string, Record<string, unknown>>) {
  return SIGN_KEYS.map((k) => ({ key: k, label: String((sd[k] || {}).label || SIGN_DEF[k]), v: Number((sd[k] || {}).v || 0), name: String((sd[k] || {}).name || ""), at: String((sd[k] || {}).at || ""), drive: String((sd[k] || {}).drive || ""), sha: String((sd[k] || {}).sha || ""), size: Number((sd[k] || {}).size || 0) }));
}
async function sha256(buf: ArrayBuffer) { const h = await crypto.subtle.digest("SHA-256", buf); return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function driveBytes(id: string) {
  const t = await token();
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: `Bearer ${t}` } });
  if (!r.ok) throw new Error(`Google Drive ${r.status}`);
  return await r.arrayBuffer();
}
async function driveUpload(parent: string, name: string, bytes: Uint8Array, desc: string) {
  const t = await token(), bd = "eat" + crypto.randomUUID().replace(/-/g, "");
  const head = new TextEncoder().encode(`--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], description: desc })}\r\n--${bd}\r\nContent-Type: application/pdf\r\n\r\n`);
  const tail = new TextEncoder().encode(`\r\n--${bd}--`);
  const body = new Uint8Array(head.length + bytes.length + tail.length); body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
  const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers: { Authorization: `Bearer ${t}`, "Content-Type": `multipart/related; boundary=${bd}` }, body });
  if (!r.ok) throw new Error(`Google Drive ${r.status} : ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).id as string;
}
// texte compatible avec la police standard du PDF (accents français gardés)
const pdfTxt = (s: string) => String(s || "").normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/[^\x20-\x7e\u00a0-\u00ff\u0152\u0153\u20ac]/g, "?");
async function signaturePage(pdf: PDFDocument, f: Record<string, string>, png: Uint8Array) {
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.12, 0.16), soft = rgb(0.38, 0.4, 0.45);
  let y = 780;
  page.drawText("EAT 2027 - EIGS'AERO / ESEP", { x: 56, y, size: 10, font, color: soft }); y -= 34;
  page.drawText(pdfTxt("Attestation de lecture et de signature"), { x: 56, y, size: 20, font: bold, color: ink }); y -= 40;
  const rows: [string, string][] = [["Document", f.doc], ["Version", f.version], ["Fichier", f.file], ["Empreinte SHA-256 du document", f.sha], ["Signataire", f.name], ["Compte", f.email], ["Équipage", f.crew], ["Date et heure", f.date], ["Adresse IP", f.ip]];
  for (const [l, v] of rows) {
    page.drawText(pdfTxt(l), { x: 56, y, size: 9, font, color: soft }); y -= 14;
    const txt = pdfTxt(v || "-");
    for (let i = 0; i < txt.length; i += 80) { page.drawText(txt.slice(i, i + 80), { x: 56, y, size: 11, font: bold, color: ink }); y -= 15; }
    y -= 8;
  }
  y -= 6;
  page.drawText(pdfTxt(`« J'ai lu et j'accepte le document ci-dessus (${f.doc}, version ${f.version}). »`), { x: 56, y, size: 11, font, color: ink }); y -= 26;
  page.drawText("Signature :", { x: 56, y, size: 9, font, color: soft }); y -= 8;
  try {
    const img = await pdf.embedPng(png), w = Math.min(300, img.width), h = img.height * (w / img.width);
    page.drawImage(img, { x: 56, y: y - h, width: w, height: h }); y -= h + 10;
  } catch (_) { page.drawText("(signature illisible)", { x: 56, y: y - 14, size: 10, font, color: soft }); y -= 30; }
  page.drawLine({ start: { x: 56, y: 70 }, end: { x: 539, y: 70 }, thickness: 0.5, color: soft });
  page.drawText(pdfTxt("Signature électronique simple recueillie sur le Dashboard EAT (dashboard-eat.netlify.app). Preuve conservée par l'organisation."), { x: 56, y: 56, size: 8, font, color: soft });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url), route = u.pathname.split("/").pop();
  try {
    if (!CID || !CSECRET) return json({ error: "Google Drive pas encore configuré (secrets manquants)" }, 503);
    const p = await who(req);
    if (!p) return json({ error: "Connecte-toi au Dashboard" }, 401);
    const crewOk = (cid: string) => STAFF_W.includes(p.role) || (p.role === "equipage" && p.crew_id === cid);

    // 1. Ouvrir une session d'envoi (dépôt d'une pièce)
    if (route === "session" && req.method === "POST") {
      const b = await req.json();
      const name = String(b.name || ""), size = Number(b.size || 0), type = String(b.type || ""), key = String(b.docKey || "");
      const cid = p.role === "equipage" ? String(p.crew_id || "") : String(b.crewId || "");
      if (!cid || !crewOk(cid)) return json({ error: "Dépôt non autorisé pour cet équipage" }, 403);
      if (!EXT.test(name) && !/^(application\/pdf|image\/(jpeg|png|heic|heif|webp))$/.test(type)) return json({ error: "Format refusé : envoie un PDF ou une photo (JPG, PNG, HEIC)." }, 415);
      if (!size || size > MAX) return json({ error: "Fichier trop lourd : 10 Mo maximum." }, 413);
      const { data: keys } = await db.rpc("eat_doc_keys");
      if (!Array.isArray(keys) || !keys.includes(key.split("~")[0])) return json({ error: "Pièce inconnue" }, 400);   // « clé~membre » : pièce demandée à chaque participant ou pilote
      const cn = await crewName(cid); if (!cn) return json({ error: "Équipage introuvable" }, 404);
      const parent = await folder([...ROOT, cn, PENDING]);
      const { data: lab } = await db.rpc("eat_doc_label", { k: key });
      const day = new Date().toISOString().slice(0, 10), ext = (name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
      const fname = `${day}_${clean(lab || key)}_${clean(name.replace(/\.[^.]+$/, ""))}${ext}`;
      const t = await token(), origin = req.headers.get("origin") || "https://dashboard-eat.netlify.app";
      const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size", { method: "POST",
        headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type || "application/octet-stream", "X-Upload-Content-Length": String(size), Origin: origin },
        body: JSON.stringify({ name: fname, parents: [parent], description: `Déposé depuis le Dashboard EAT par ${p.name || p.email}` }) });
      const loc = r.headers.get("location");
      if (!r.ok || !loc) return json({ error: `Google Drive a refusé l'envoi (${r.status})` }, 502);
      const { data: row, error } = await db.from("uploads").insert({ crew_id: cid, doc_key: key, path: "drive:pending", name, size, status: "envoye", uploaded_by: p.id }).select("id").single();
      if (error) return json({ error: error.message }, 500);
      return json({ uploadUrl: loc, uploadId: row.id });
    }

    // 2. Fin de l'envoi
    if (route === "done" && req.method === "POST") {
      const b = await req.json();
      const { data: row } = await db.from("uploads").select("id,uploaded_by,path,crew_id").eq("id", b.uploadId).maybeSingle();
      if (!row || (row.uploaded_by !== p.id && !STAFF_W.includes(p.role))) return json({ error: "Envoi inconnu" }, 404);
      if (b.ok && b.driveId) await db.from("uploads").update({ path: "drive:" + String(b.driveId) }).eq("id", row.id);
      else { await delFile(String(b.driveId || "")); await db.from("uploads").delete().eq("id", row.id); }
      return json({ ok: true });
    }

    // 3. Lire un fichier (aperçu dans le Dashboard)
    if (route === "file") {
      const { data: row } = await db.from("uploads").select("*").eq("id", u.searchParams.get("id") || "").maybeSingle();
      if (!row) return json({ error: "Fichier introuvable" }, 404);
      const simpleOk = p.role === "lecteur_simple" && Array.isArray(p.views) && p.views.includes("equipages") && row.doc_key !== "medical";
      if (!(STAFF_R.includes(p.role) || simpleOk || (p.role === "equipage" && p.crew_id === row.crew_id))) return json({ error: "Accès refusé" }, 403);
      const id = driveId(row.path);
      if (!id || id === "pending" || id === "deleted") return json({ error: row.status === "refuse" ? "Fichier supprimé après refus" : "Fichier pas encore disponible" }, 410);
      const t = await token();
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: `Bearer ${t}` } });
      if (!r.ok) return json({ error: `Google Drive ${r.status}` }, 502);
      return new Response(r.body, { headers: { ...cors, "Content-Type": r.headers.get("content-type") || "application/octet-stream", "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.name || "document")}`, "Cache-Control": "private, no-store" } });
    }

    // 4. Valider / refuser / remettre « à vérifier » (organisation)
    if (route === "review" && req.method === "POST") {
      if (!(p.role === "superadmin" || (p.role === "admin" && p.validator))) return json({ error: "Réservé aux valideurs de documents" }, 403);
      const b = await req.json(), status = String(b.status || "");
      if (!["valide", "refuse", "envoye"].includes(status)) return json({ error: "Statut inconnu" }, 400);
      const { data: row } = await db.from("uploads").select("*").eq("id", b.id).maybeSingle();
      if (!row) return json({ error: "Fichier introuvable" }, 404);
      const id = driveId(row.path), comment = String(b.comment ?? row.comment ?? "");
      let path = row.path;
      if (status === "refuse") { await delFile(id); path = "drive:deleted"; }
      else if (id && id !== "pending" && id !== "deleted") {
        const cn = await crewName(row.crew_id) || clean(row.crew_id);
        const to = await folder([...ROOT, cn, status === "valide" ? OK : PENDING]);
        const cur = await gapi(`files/${id}?fields=parents`);
        const rm = (cur.parents || []).filter((x: string) => x !== to).join(",");
        const { data: lab } = await db.rpc("eat_doc_label", { k: row.doc_key });
        const ext = ((row.name || "").match(/\.[^.]+$/) || [""])[0].toLowerCase();
        const nm = status === "valide" ? `${clean(lab || row.doc_key)} - ${cn}${b.until ? " - valable jusqu'au " + String(b.until) : ""}${ext}` : undefined;
        await gapi(`files/${id}?addParents=${to}${rm ? "&removeParents=" + rm : ""}&fields=id`, { method: "PATCH", body: JSON.stringify(nm ? { name: nm } : {}) });
      }
      const { error } = await db.from("uploads").update({ status, comment, path }).eq("id", row.id);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    // 5. Retirer un dépôt (l'équipage tant qu'il n'est pas validé, ou l'organisation)
    if (route === "delete" && req.method === "POST") {
      const b = await req.json();
      const { data: row } = await db.from("uploads").select("*").eq("id", b.id).maybeSingle();
      if (!row) return json({ ok: true });
      if (!(STAFF_W.includes(p.role) || (p.role === "equipage" && p.crew_id === row.crew_id && row.status !== "valide"))) return json({ error: "Suppression non autorisée" }, 403);
      await delFile(driveId(row.path));
      await db.from("uploads").delete().eq("id", row.id);
      return json({ ok: true });
    }

    // 6. Après l'EAT : tout effacer (super-administrateur)
    if (route === "purge" && req.method === "POST") {
      if (p.role !== "superadmin") return json({ error: "Réservé au super-administrateur" }, 403);
      const { data: rows } = await db.from("uploads").select("id,path").like("path", "drive:%");
      let n = 0;
      for (const r of rows || []) { await delFile(driveId(r.path)); await db.from("uploads").delete().eq("id", r.id); n++; }
      return json({ ok: true, n });
    }

    // 7. Signatures : liste des documents (et, pour un équipage, ses propres signatures)
    if (route === "sign-list") {
      const docs = signDocs(await signMeta()).map(({ drive: _d, ...x }) => x);
      let mine: unknown[] = [];
      if (p.role === "equipage") { const { data } = await db.from("eat_signatures").select("doc_key,version,signed_at,signed_name").eq("user_id", p.id); mine = data || []; }
      return json({ docs, mine });
    }
    // 8. Lire un document à signer
    if (route === "sign-file") {
      const d = signDocs(await signMeta()).find((x) => x.key === u.searchParams.get("key"));
      if (!d || !d.drive) return json({ error: "Document pas encore publié" }, 404);
      if (!(STAFF_R.includes(p.role) || p.role === "equipage")) return json({ error: "Accès refusé" }, 403);
      const t = await token();
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${d.drive}?alt=media`, { headers: { Authorization: `Bearer ${t}` } });
      if (!r.ok) return json({ error: `Google Drive ${r.status}` }, 502);
      return new Response(r.body, { headers: { ...cors, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(d.name || d.key + ".pdf")}`, "Cache-Control": "private, no-store" } });
    }
    // 9. Organisation : ouvrir l'envoi d'une nouvelle version
    if (route === "sign-session" && req.method === "POST") {
      if (!STAFF_W.includes(p.role)) return json({ error: "Réservé à l'organisation" }, 403);
      const b = await req.json(), key = String(b.key || ""), name = String(b.name || ""), size = Number(b.size || 0);
      if (!SIGN_KEYS.includes(key)) return json({ error: "Document inconnu" }, 400);
      if (!/\.pdf$/i.test(name) && b.type !== "application/pdf") return json({ error: "Envoie un PDF." }, 415);
      if (!size || size > 40 * 1024 * 1024) return json({ error: "PDF trop lourd : 40 Mo maximum." }, 413);
      const parent = await folder(["EAT 2027", "Documents à signer"]);
      const d = signDocs(await signMeta()).find((x) => x.key === key)!;
      const t = await token(), origin = req.headers.get("origin") || "https://dashboard-eat.netlify.app";
      const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size", { method: "POST",
        headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/pdf", "X-Upload-Content-Length": String(size), Origin: origin },
        body: JSON.stringify({ name: `${clean(d.label)} v${d.v + 1}.pdf`, parents: [parent], description: `Publié depuis le Dashboard EAT par ${p.name || p.email}` }) });
      const loc = r.headers.get("location");
      if (!r.ok || !loc) return json({ error: `Google Drive a refusé l'envoi (${r.status})` }, 502);
      return json({ uploadUrl: loc });
    }
    // 10. Organisation : publier la version envoyée (les équipages devront signer cette version)
    if (route === "sign-publish" && req.method === "POST") {
      if (!STAFF_W.includes(p.role)) return json({ error: "Réservé à l'organisation" }, 403);
      const b = await req.json(), key = String(b.key || ""), id = String(b.driveId || "");
      if (!SIGN_KEYS.includes(key) || !id) return json({ error: "Document inconnu" }, 400);
      const bytes = await driveBytes(id);
      if (new TextDecoder().decode(new Uint8Array(bytes.slice(0, 1024))).indexOf("%PDF") < 0) { await delFile(id); return json({ error: "Ce fichier n'est pas un PDF." }, 415); }
      const sha = await sha256(bytes);
      const sd = await signMeta(), cur = sd[key] || {};
      sd[key] = { label: String(b.label || cur.label || SIGN_DEF[key]).slice(0, 80), v: Number(cur.v || 0) + 1, drive: id, sha, name: clean(String(b.name || "document")).replace(/(\.pdf)?$/i, ".pdf"), size: bytes.byteLength, at: new Date().toISOString(), by: p.name || p.email, prev: [...((cur.prev as unknown[]) || []), ...(cur.drive ? [{ v: cur.v, drive: cur.drive, sha: cur.sha, at: cur.at }] : [])] };
      await signMetaSave(sd, p.id);
      return json({ ok: true, v: sd[key].v });
    }
    // 11. Organisation : renommer un document à signer (sans changer de version)
    if (route === "sign-label" && req.method === "POST") {
      if (!STAFF_W.includes(p.role)) return json({ error: "Réservé à l'organisation" }, 403);
      const b = await req.json(), key = String(b.key || "");
      if (!SIGN_KEYS.includes(key)) return json({ error: "Document inconnu" }, 400);
      const sd = await signMeta();
      sd[key] = { ...(sd[key] || {}), label: String(b.label || SIGN_DEF[key]).trim().slice(0, 80) || SIGN_DEF[key] };
      await signMetaSave(sd, p.id);
      return json({ ok: true });
    }
    // 12. Équipage : signer
    if (route === "sign" && req.method === "POST") {
      if (p.role !== "equipage" || !p.crew_id) return json({ error: "Seuls les membres d'un équipage signent" }, 403);
      const b = await req.json(), key = String(b.key || ""), v = Number(b.v || 0), name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
      const d = signDocs(await signMeta()).find((x) => x.key === key);
      if (!d || !d.drive) return json({ error: "Document pas encore publié" }, 404);
      if (v !== d.v) return json({ error: "Une nouvelle version vient d'être publiée : relis-la avant de signer.", reload: true }, 409);
      if (!b.agree) return json({ error: "Coche « J'ai lu et j'accepte »." }, 400);
      if (name.length < 3) return json({ error: "Écris ton prénom et ton nom." }, 400);
      const m = String(b.png || "").match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
      if (!m || m[1].length < 400 || m[1].length > 600000) return json({ error: "Signature manquante : signe dans le cadre." }, 400);
      const png = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
      const { data: dup } = await db.from("eat_signatures").select("id").eq("user_id", p.id).eq("doc_key", key).eq("version", v).maybeSingle();
      if (dup) return json({ ok: true, already: true });
      const bytes = await driveBytes(d.drive), sha = await sha256(bytes);
      if (d.sha && sha !== d.sha) return json({ error: "Le document a changé dans le Drive : préviens l'organisation." }, 409);
      const { data: crow } = await db.from("docs").select("data").eq("col", "crews").eq("id", p.crew_id).maybeSingle();
      const crew = (crow && crow.data) || {}, cn = clean(crew.name || p.crew_id);
      const mem = ((crew.members || []) as Record<string, string>[]).find((x) => String(x.email || "").trim().toLowerCase() === String(p.email || "").toLowerCase());
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
      const now = new Date(), when = now.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "medium" }) + " (heure de Paris)";
      const f = { doc: d.label, version: String(v), file: d.name, sha, name, email: String(p.email || ""), crew: String(crew.name || ""), date: when, ip };
      let out: Uint8Array, merged = true;
      try {
        if (bytes.byteLength > MERGE_MAX) throw new Error("gros fichier");
        const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
        await signaturePage(pdf, f, png); out = await pdf.save();
      } catch (_) {
        merged = false; const pdf = await PDFDocument.create(); await signaturePage(pdf, f, png); out = await pdf.save();
      }
      const parent = await folder([...ROOT, cn, "Signatures"]);
      const fname = `${clean(d.label)} v${v} - ${clean(name)}${merged ? "" : " (page de signature)"}.pdf`;
      const did = await driveUpload(parent, fname, out, `Signé sur le Dashboard EAT le ${when} par ${name} (${p.email})`);
      const { error } = await db.from("eat_signatures").insert({ crew_id: p.crew_id, member_id: mem ? String(mem.id) : null, user_id: p.id, email: p.email, doc_key: key, version: v, doc_sha256: sha, signed_name: name, ip, ua: (req.headers.get("user-agent") || "").slice(0, 300), drive_id: did, merged, signed_at: now.toISOString() });
      if (error) { await delFile(did); return json({ error: error.message }, 500); }
      return json({ ok: true, merged });
    }
    // 13. Organisation : ouvrir un PDF signé
    if (route === "signed-file") {
      if (!STAFF_R.includes(p.role) && p.role !== "equipage") return json({ error: "Accès refusé" }, 403);
      const { data: row } = await db.from("eat_signatures").select("*").eq("id", u.searchParams.get("id") || "").maybeSingle();
      if (!row || (p.role === "equipage" && row.crew_id !== p.crew_id)) return json({ error: "Signature introuvable" }, 404);
      const t = await token();
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${row.drive_id}?alt=media`, { headers: { Authorization: `Bearer ${t}` } });
      if (!r.ok) return json({ error: `Google Drive ${r.status}` }, 502);
      return new Response(r.body, { headers: { ...cors, "Content-Type": "application/pdf", "Content-Disposition": "inline", "Cache-Control": "private, no-store" } });
    }
    return json({ error: "Route inconnue" }, 404);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

