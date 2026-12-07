/**
 * Jembatan Google Drive untuk Dashboard TE (dijalankan di akun Google Anda).
 * Dibaca oleh sync_drive.py (GitHub Actions) lewat alamat web app.
 *
 * ISI DUA BARIS DI BAWAH, lalu Deploy sebagai Web app
 * (Execute as: Me, Who has access: Anyone). Lihat SETUP.md.
 */
const TOKEN = 'GANTI-DENGAN-KATA-ACAK-PANJANG';   // sama persis dengan secret GDRIVE_BRIDGE_TOKEN
const ROOT_ID = 'GANTI-DENGAN-ID-FOLDER-DASHBOARD-TE';

const TOPS = ['transaksi energi', 'pengendalian susut', 'pemeliharaan meter'];
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!p.token || p.token !== TOKEN) return out({ error: 'unauthorized' });
  try {
    if (p.action === 'list') return out({ files: listAll() });
    if (p.action === 'get') return out(getFile(p.id, p.offset, p.len));
    return out({ error: 'aksi tidak dikenal' });
  } catch (err) {
    return out({ error: String(err) });
  }
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function listAll() {
  const res = [];
  const root = DriveApp.getFolderById(ROOT_ID);
  const tops = root.getFolders();
  while (tops.hasNext()) {
    const f = tops.next();
    if (TOPS.indexOf(f.getName().trim().toLowerCase()) >= 0) walk(f, [f.getName()], res);
  }
  return res;
}

function walk(folder, path, res) {
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    const name = f.getName();
    // .csv hanya dibaca dari folder "TO INFORMAN" (ekspor aplikasi peta); selebihnya hanya .xlsx
    const csvOk = /\.csv$/i.test(name) && path.join('/').toLowerCase().indexOf('to informan') >= 0;
    if (!(/\.xlsx$/i.test(name) || csvOk) || name.indexOf('~$') === 0) continue;
    res.push({ path: path.concat(name), id: f.getId(), mark: f.getLastUpdated().getTime() + '-' + f.getSize() });
  }
  const subs = folder.getFolders();
  while (subs.hasNext()) {
    const s = subs.next();
    walk(s, path.concat(s.getName()), res);
  }
}

// Hanya file di dalam folder induk yang boleh diambil.
function isUnderRoot(file) {
  let level = [file];
  for (let depth = 0; depth < 12 && level.length; depth++) {
    const next = [];
    for (const item of level) {
      const parents = item.getParents();
      while (parents.hasNext()) {
        const par = parents.next();
        if (par.getId() === ROOT_ID) return true;
        next.push(par);
      }
    }
    level = next;
  }
  return false;
}

function getFile(id, p_offset, p_len) {
  if (!id) return { error: 'id kosong' };
  const f = DriveApp.getFileById(id);
  if (!isUnderRoot(f)) return { error: 'di luar folder induk' };
  const bytes = f.getBlob().getBytes();
  // potongan: ?offset=..&len=.. (file besar tidak muat dalam satu balasan)
  const off = Number(p_offset) || 0, len = Number(p_len) || 0;
  if (len > 0) return { name: f.getName(), total: bytes.length, b64: Utilities.base64Encode(bytes.slice(off, off + len)) };
  return { name: f.getName(), b64: Utilities.base64Encode(bytes) };
}


// =====================================================================================
// FOTO BUKTI PEMERIKSAAN (Monitoring JN720) - diunggah dari website, disimpan di Google Drive Anda.
// Website mengirim token login Supabase (JWT); skrip memastikan JWT itu sah dan, untuk unggah/hapus,
// pemiliknya terdaftar di tabel to_editors. Token jembatan di atas TIDAK dikirim ke browser.
// Foto disimpan di: <folder Dashboard TE>/Pengendalian Susut/P2TL/Foto JN720/<IDPEL>/<periode>/
// =====================================================================================
const SUPABASE_URL = 'https://frgioczyzvzdaqdkuafs.supabase.co';
const SUPABASE_KEY = 'sb_publishable_-RIoKPN80pe0kJyjXoHC0A_rWaIwuvt';   // kunci publik (sama dengan di website)
const FOTO_PATH = ['Pengendalian Susut', 'P2TL', 'Foto JN720'];
const FOTO_MAX = 4 * 1024 * 1024;   // batas per berkas (byte) setelah dikompres di browser

function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    const jwt = String(b.jwt || '');
    if (!jwt || !supaUser(jwt)) return out({ error: 'login tidak valid' });
    if (b.action === 'get') return out(fotoGet(b.id));
    if (!supaEditor(jwt)) return out({ error: 'akun bukan penginput (to_editors)' });
    if (b.action === 'upload') return out(fotoUpload(b));
    if (b.action === 'delete') return out(fotoDelete(b.ids));
    return out({ error: 'aksi tidak dikenal' });
  } catch (err) {
    return out({ error: String(err) });
  }
}

function supaUser(jwt) {
  const r = UrlFetchApp.fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + jwt }, muteHttpExceptions: true });
  return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null;
}

function supaEditor(jwt) {   // RLS to_editors: pengguna hanya melihat barisnya sendiri
  const r = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/to_editors?select=email', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + jwt }, muteHttpExceptions: true });
  return r.getResponseCode() === 200 && JSON.parse(r.getContentText()).length > 0;
}

function childFolder(parent, name) {
  const it = parent.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName().trim().toLowerCase() === name.toLowerCase()) return f;
  }
  return parent.createFolder(name);
}

function fotoRoot() {
  let f = DriveApp.getFolderById(ROOT_ID);
  FOTO_PATH.forEach(function (n) { f = childFolder(f, n); });
  return f;
}

function isUnder(file, rootId) {
  let level = [file];
  for (let depth = 0; depth < 12 && level.length; depth++) {
    const next = [];
    for (const item of level) {
      const parents = item.getParents();
      while (parents.hasNext()) {
        const par = parents.next();
        if (par.getId() === rootId) return true;
        next.push(par);
      }
    }
    level = next;
  }
  return false;
}

function fotoUpload(b) {
  const idpel = String(b.idpel || ''), ym = String(b.ym || '');
  if (!/^\d{6,20}$/.test(idpel) || !/^\d{6}$/.test(ym)) return { error: 'idpel/periode tidak valid' };
  const full = Utilities.base64Decode(String(b.full || '')), thumb = Utilities.base64Decode(String(b.thumb || ''));
  if (!full.length || full.length > FOTO_MAX || thumb.length > FOTO_MAX) return { error: 'ukuran foto tidak valid' };
  const dir = childFolder(childFolder(fotoRoot(), idpel), ym), t = Date.now();
  const f1 = dir.createFile(Utilities.newBlob(full, 'image/jpeg', t + '_foto.jpg'));
  const f2 = dir.createFile(Utilities.newBlob(thumb, 'image/jpeg', t + '_thumb.jpg'));
  return { full: f1.getId(), thumb: f2.getId() };
}

function fotoGet(id) {
  if (!id) return { error: 'id kosong' };
  const f = DriveApp.getFileById(String(id));
  if (!isUnder(f, fotoRoot().getId())) return { error: 'di luar folder foto' };
  return { b64: Utilities.base64Encode(f.getBlob().getBytes()) };
}

function fotoDelete(ids) {
  const root = fotoRoot().getId();
  let n = 0;
  (ids || []).forEach(function (id) {
    const f = DriveApp.getFileById(String(id));
    if (isUnder(f, root)) { f.setTrashed(true); n++; }
  });
  return { deleted: n };
}

// ---------------------------------------------------------------------------
// Sinkron otomatis begitu ada file baru/berubah di Drive.
// Pasang pemicu waktu (Triggers > Add trigger > cekPerubahan > Time-driven > tiap 5 menit).
// Skrip membandingkan daftar file (waktu ubah + ukuran) dengan pengecekan sebelumnya; bila berbeda ->
// menjalankan workflow "Sinkron Drive ke Supabase" di GitHub lewat API.
// Butuh Script properties: GH_TOKEN (token GitHub fine-grained, izin Actions: Read and write pada repo ini) dan GH_REPO (mis. superteam-mj/dashboard-te).
// ---------------------------------------------------------------------------
function cekPerubahan() {
  const props = PropertiesService.getScriptProperties();
  const tok = props.getProperty('GH_TOKEN'), repo = props.getProperty('GH_REPO');
  if (!tok || !repo) throw new Error('Isi Script properties GH_TOKEN dan GH_REPO dulu');
  const sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,
    listAll().map(function (f) { return f.path.join('/') + '|' + f.mark; }).sort().join(',')));
  if (props.getProperty('SIG') === sig) return;
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/actions/workflows/sync.yml/dispatches', {
    method: 'post', muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    payload: JSON.stringify({ ref: 'main' })
  });
  if (r.getResponseCode() !== 204) throw new Error('GitHub menolak (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 200));
  props.setProperty('SIG', sig);   // disimpan hanya bila berhasil, jadi gagal akan dicoba lagi 5 menit kemudian
}
