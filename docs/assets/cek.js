/* Pengendalian Susut > P2TL > Cek info pelanggan.
   Web tidak memegang kredensial AP2T. Permintaan ditulis ke tabel Supabase cek_requests (RLS: hanya milik sendiri),
   bot Telegram di komputer kantor mengambilnya, menjalankan pencarian yang sama seperti perintah Telegram, lalu menulis hasilnya kembali.
   Hasil dibaca sekali lalu barisnya dihapus (bot juga menghapus baris > 30 menit). Hash: #cekpel */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NAMA = { info: 'Info pelanggan', rek: 'Info rekening', lpb: 'Info transaksi LPB', agd: 'Info agenda' };
  const TUNGGU = { info: 90, rek: 90, lpb: 90, agd: 150 }; // detik
  let beat = 0;

  function linkify(t) { return esc(t).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">buka peta</a>`); }

  async function botStatus() {
    const el = $('cekBot');
    try {
      const { data } = await DashAuth.sb.from('tul_data').select('generated_at').eq('id', 'bot_status').maybeSingle();
      const age = data && data.generated_at ? (Date.now() - new Date(data.generated_at).getTime()) / 1000 : Infinity;
      el.textContent = age < 90 ? '● Bot aktif' : '○ Bot tidak terdeteksi aktif (pastikan bot di komputer kantor menyala)';
      el.style.color = age < 90 ? '#16a34a' : '#d6232a';
    } catch (e) { el.textContent = ''; }
  }

  function card(jenis, idpel) {
    const d = document.createElement('article');
    d.className = 'card cek-card';
    d.innerHTML = `<div class="card-head"><div><h2>${NAMA[jenis]}</h2><p class="hint">IDPEL ${esc(idpel)}</p></div></div><div class="cek-body"><p class="hint cek-st">Mengirim permintaan…</p></div>`;
    $('cekOut').prepend(d);
    return d;
  }

  function buttons(jenis, idpel, res) {
    const bln = new Date(); const ym = bln.getFullYear() + '-' + String(bln.getMonth() + 1).padStart(2, '0');
    const b = (k, t, ghost, o = '') => `<button type="button" class="btn${ghost ? ' ghost' : ''}" data-k="${k}" data-o="${o}">${t}</button>`;
    let h = '<button type="button" class="btn ghost" data-copy="1">Salin teks</button>';
    if (jenis === 'info') {
      const pra = res && res.prabayar;
      h = b('lpb', 'Info LPB' + (pra ? ' (prabayar)' : ''), !pra) + (pra ? b('lpb', 'LPB + token', true, 'token') : '') +
        b('rek', 'Info Rek' + (!pra ? ' (pascabayar)' : ''), pra) + `<input type="month" class="cek-ym" value="${ym}" aria-label="Periode rekening">` + b('agd', 'Agenda', false) + h;
    } else if (jenis === 'rek') h = `<input type="month" class="cek-ym" value="${res && res.opsi ? res.opsi.slice(3) + '-' + res.opsi.slice(0, 2) : ym}" aria-label="Periode rekening">` + b('rek', 'Tampilkan periode ini', false) + h;
    else if (jenis === 'lpb') h = b('lpb', 'Dengan nomor token', true, 'token') + h;
    return `<div class="cek-btns" data-id="${esc(idpel)}">${h}</div>`;
  }

  async function ask(jenis, idpel, opsi) {
    const c = card(jenis, idpel), body = c.querySelector('.cek-body'), st = () => body.querySelector('.cek-st');
    const sb = DashAuth.sb;
    const { data: ins, error } = await sb.from('cek_requests').insert({ jenis, idpel, opsi: opsi || null }).select('id').single();
    if (error) {
      body.innerHTML = `<p class="cek-err">${/cek_requests/.test(error.message) && /exist|find|relation/i.test(error.message) ? 'Tabel cek_requests belum dibuat (jalankan bagian 12 supabase/schema.sql).' : esc(error.message)}</p>`;
      return;
    }
    const t0 = Date.now(), maks = TUNGGU[jenis] * 1000;
    let row = null;
    while (Date.now() - t0 < maks) {
      await new Promise((r) => setTimeout(r, 1500));
      const { data } = await sb.from('cek_requests').select('status,hasil').eq('id', ins.id).maybeSingle();
      if (!data) break;
      if (data.status === 'selesai' || data.status === 'gagal') { row = data; break; }
      const s = st(); if (!s) return;
      s.textContent = data.status === 'baru'
        ? (Date.now() - t0 > 15000 ? 'Menunggu bot… (bot belum menjawab, mungkin komputer bot mati)' : 'Menunggu bot…')
        : 'Bot sedang mengambil data dari AP2T…' + (jenis === 'agd' ? ' (agenda ±30 detik)' : '');
    }
    sb.from('cek_requests').delete().eq('id', ins.id).then(() => {}, () => {});
    if (!row) { body.innerHTML = '<p class="cek-err">Tidak ada jawaban dari bot (waktu habis). Pastikan bot menyala, lalu coba lagi.</p>'; return; }
    const h = row.hasil || {};
    if (row.status === 'gagal') { body.innerHTML = `<p class="cek-err">${esc(h.pesan || 'Gagal mengambil data.')}</p>`; return; }
    c.dataset.teks = h.teks || '';
    body.innerHTML = `<pre>${linkify(h.teks || '')}</pre>${buttons(jenis, idpel, h)}`;
    $('cekFoot').textContent = 'Diambil ' + new Date().toLocaleString('id-ID') + ' lewat bot Telegram · data pelanggan bersifat rahasia';
  }

  function submit(e) {
    e.preventDefault();
    const v = $('cekQ').value.replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(v)) { $('cekQ').setCustomValidity('IDPEL harus 10–15 digit angka'); $('cekQ').reportValidity(); $('cekQ').setCustomValidity(''); return; }
    ask('info', v);
  }

  function clickOut(e) {
    const c = e.target.closest('.cek-card');
    const btn = e.target.closest('button'); if (!btn || !c) return;
    if (btn.dataset.copy) { navigator.clipboard.writeText(c.dataset.teks || '').then(() => { btn.textContent = 'Tersalin ✓'; setTimeout(() => { btn.textContent = 'Salin teks'; }, 1500); }); return; }
    const wrap = btn.closest('.cek-btns'), idpel = wrap.dataset.id, k = btn.dataset.k; if (!k) return;
    let opsi = btn.dataset.o || '';
    if (k === 'rek') { const ym = (wrap.querySelector('.cek-ym') || {}).value; if (ym) opsi = ym.slice(5) + '-' + ym.slice(0, 4); }
    ask(k, idpel, opsi);
  }

  async function show() {
    window.DashSetView('cek');
    document.querySelectorAll('#subP2tl button[data-p]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.p === 'cek')));
    if (location.hash !== '#cekpel') history.replaceState(null, '', location.pathname + location.search + '#cekpel');
    await DashAuth.ready;
    botStatus(); clearInterval(beat); beat = setInterval(() => { if (document.body.dataset.view === 'cek') botStatus(); }, 30000);
    window.scrollTo({ top: 0 });
    $('cekQ').focus();
  }

  function init() {
    $('cekForm').addEventListener('submit', submit);
    $('cekOut').addEventListener('click', clickOut);
    window.addEventListener('hashchange', () => { if (location.hash === '#cekpel' && document.body.dataset.view !== 'cek') show(); });
  }

  window.DashCek = { show };
  init();
})();
