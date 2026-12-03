/* Pengendalian Susut > P2TL > Monitoring JN720: pelanggan yang jam nyalanya > 720 sehingga kWh rekening dikoreksi/dibatasi ke 720 jam nyala.
   Data: tul_data id='jn720' (build_jn720.py, folder Drive Pengendalian Susut/P2TL/Selisih kwh Billing) dan tabel jn720_followups (hasil & tindak lanjut). Hash: #jn720
   Aturan (disusun di sini agar mudah disetel):
   - Selisih kWh = kWh sebelum koreksi - kWh terbiling = kWh yang tidak tertagih karena dibatasi 720 jam nyala.
   - Dugaan penyebab: jam nyala >= 3x batas (2.160) = stand/data janggal (salah baca, ganti meter, stand lompat); pengukuran tidak langsung (kogol 1) = faktor kali/CT;
     selain itu = beban nyata melebihi daya terpasang (daya tidak sesuai, beban/sambungan tak terdaftar, kemungkinan P2TL).
   - Prioritas: Kritis bila jam nyala >= 2.160, atau selisih >= 5.000 kWh, atau muncul >= 3 periode; Tinggi bila jam nyala >= 1.080, selisih >= 1.000 kWh, atau muncul >= 2 periode; selain itu Sedang. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d = 0) => new Intl.NumberFormat('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v || 0);
  const BLN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const PER = (p) => BLN[+p.slice(4) - 1] + ' ' + p.slice(0, 4);
  const BATAS = 720;
  const HASIL = { beban_wajar: 'Beban memang tinggi (wajar)', stand_salah: 'Stand/pembacaan salah', ct_faktor: 'CT / faktor kali bermasalah', mcb_tidak_sesuai: 'MCB tidak sesuai', p2tl: 'Temuan P2TL', tidak_bisa: 'Tidak bisa diperiksa' };
  const TINDAK = { koreksi_rekening: 'Koreksi rekening', perbaikan_ct: 'Perbaikan / ganti CT atau meter', penormalan_mcb: 'Penormalan MCB', naik_daya: 'Naikkan daya / ubah tarif', tagsus: 'Tagihan susulan P2TL', pantau: 'Pantau bulan depan', tidak_perlu: 'Tidak perlu tindakan' };
  const PRIO = ['Kritis', 'Tinggi', 'Sedang'], PRIOC = ['#d6232a', '#eb6834', '#6a7380'];
  let D = null, loading = null, ROWS = [], FU = new Map(), fuErr = '', isEditor = false, userMail = '', cur = '', F = { u: '', s: '', q: '', p: '' }, sel = null, gauge = null, BR = '';

  function prio(x) { return x.jn >= 3 * BATAS || x.sel >= 5000 || x.n >= 3 ? 0 : x.jn >= 1.5 * BATAS || x.sel >= 1000 || x.n >= 2 ? 1 : 2; }
  function dugaan(x) {
    if (x.jn >= 3 * BATAS) return ['Stand / data janggal', 'Cek stand meter, riwayat ganti meter dan pembacaan; koreksi rekening bila terbukti salah baca.'];
    if (String(x.kogol) === '1') return ['Faktor kali / CT', 'Cek rasio CT, faktor kali di master dan kondisi CT; lakukan pengukuran beban.'];
    return ['Beban melebihi daya', 'Ukur beban nyata, cocokkan dengan daya terpasang, cari beban/sambungan tak terdaftar (indikasi P2TL) atau usulkan kenaikan daya.'];
  }

  async function load() {
    await DashAuth.ready;
    const sb = DashAuth.sb;
    const { data, error } = await sb.from('tul_data').select('data').eq('id', 'jn720').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data || !data.data || !(data.data.rows || []).length) throw new Error('belum ada data selisih kWh billing');
    D = data.data;
    ROWS = D.rows.map((r) => ({ ym: r[0], unit: r[1], ulp: r[2], idpel: r[3], nama: r[4], tarif: r[5], daya: r[6], kogol: r[7], kwh0: r[8], jn: r[9], kwh1: r[10], jn1: r[11], sel: r[12], kat: r[13] }));
    const cnt = new Map();
    ROWS.slice().sort((a, b) => a.ym.localeCompare(b.ym)).forEach((x) => { const c = (cnt.get(x.idpel) || 0) + 1; cnt.set(x.idpel, c); x.n = c; });
    ROWS.forEach((x) => { x.p = prio(x); [x.dg, x.saran] = dugaan(x); });
    await loadFu();
  }
  async function loadFu() {
    fuErr = ''; FU = new Map(); isEditor = false;
    try {
      const sb = DashAuth.sb;
      const { data: ses } = await sb.auth.getSession();
      userMail = ((ses.session && ses.session.user.email) || '').toLowerCase();
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from('jn720_followups').select('id,idpel,thblrek,hasil,tindak,catatan,tanggal,foto').order('id', { ascending: true }).range(from, from + 999);
        if (error) throw new Error(error.message);
        data.forEach((r) => FU.set(r.idpel + '|' + r.thblrek, r));
        if (data.length < 1000) break;
      }
      const { data: ed } = await sb.from('to_editors').select('email').maybeSingle();
      isEditor = !!ed;
      const { data: cf } = await sb.from('tul_data').select('data').eq('id', 'config:foto').maybeSingle();
      BR = cf && cf.data && cf.data.url ? cf.data.url : '';
    } catch (e) { fuErr = /foto/.test(e.message) ? 'kolom foto belum ada (jalankan bagian 9 supabase/schema.sql)' : /jn720_followups/.test(e.message) ? 'tabel jn720_followups belum dibuat (jalankan bagian 8 supabase/schema.sql)' : e.message; }
  }
  function lazy() { if (!loading) { loading = load(); loading.catch(() => { loading = null; }); } return loading; }

  const inPer = () => ROWS.filter((x) => x.ym === cur);
  const fu = (x) => FU.get(x.idpel + '|' + x.ym);
  const th = (a) => '<thead><tr>' + a.map((h, i) => `<th${i < 4 ? ' class="l"' : ''}>${h}</th>`).join('') + '</tr></thead>';
  const kpi = (l, v, s) => `<div class="kpi"><div class="kpi-top"><div class="lbl">${l}</div></div><div class="val">${v}</div><div class="ytd">${s}</div></div>`;

  function filtered() {
    const q = F.q.trim().toLowerCase();
    return inPer().filter((x) => (!F.u || x.ulp === F.u) && (!F.p || String(x.p) === F.p) && (!F.s || (F.s === 'sudah') === !!fu(x)) && (!q || x.idpel.includes(q) || x.nama.toLowerCase().includes(q)))
      .sort((a, b) => a.p - b.p || b.sel - a.sel);
  }

  function render() {
    const rows = inPer(), done = rows.filter(fu), pct = rows.length ? Math.round(done.length / rows.length * 100) : 0;
    const ulps = [...new Set(rows.map((x) => x.ulp))].sort();
    $('jnKpis').innerHTML = kpi('Pelanggan jam nyala > 720', fmt(rows.length), PER(cur)) + kpi('kWh terpotong', fmt(rows.reduce((s, x) => s + x.sel, 0)), 'selisih kWh billing periode ini') +
      kpi('Prioritas Kritis', fmt(rows.filter((x) => x.p === 0).length), 'jam nyala ≥ 2.160, selisih ≥ 5.000 kWh atau berulang ≥ 3×') + kpi('Sudah diperiksa', pct + '%', `${fmt(done.length)} dari ${fmt(rows.length)} pelanggan`);
    $('jnTot').innerHTML = `<div><span class="jn-dot" style="background:#fff"></span>Total pelanggan<b>${fmt(rows.length)}</b></div><div><span class="jn-dot" style="background:#1baf7a"></span>Sudah diperiksa<b>${fmt(done.length)}</b></div><div><span class="jn-dot" style="background:#e34948"></span>Belum diperiksa<b>${fmt(rows.length - done.length)}</b></div>`;
    $('jnGaugePct').textContent = pct + '%';
    drawGauge(pct);
    $('jnUnit').innerHTML = ulps.map((u) => { const a = rows.filter((x) => x.ulp === u), d = a.filter(fu).length, p = a.length ? d / a.length * 100 : 0;
      return `<div class="jn-ur"><span class="jn-un">${esc(u.replace('ULP ', 'ULP '))}</span><span class="jn-bar"><i style="width:${p}%"></i></span><span class="jn-uv">${d} / ${a.length}</span><b style="color:${p >= 100 ? '#1baf7a' : '#e34948'}">${Math.round(p)}%</b></div>`; }).join('') || '<p class="hint">Tidak ada data.</p>';
    const cnt = (key, map) => { const m = {}; done.forEach((x) => { const k = fu(x)[key]; m[k] = (m[k] || 0) + 1; }); return Object.keys(m).length ? Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="jn-sr"><span>${esc(map[k] || k)}</span><b>${v}</b></div>`).join('') : '<p class="hint">Kolom belum terisi.</p>'; };
    $('jnHasil').innerHTML = cnt('hasil', HASIL); $('jnTind').innerHTML = cnt('tindak', TINDAK);
    // pelanggan berulang: muncul >= 2 periode sampai periode terpilih
    const rep = rows.filter((x) => x.n >= 2).sort((a, b) => b.n - a.n || b.sel - a.sel).slice(0, 12);
    $('jnRep').innerHTML = rep.length ? '<table class="b-tbl b-det"><thead><tr><th class="l">Muncul</th><th class="l">Pelanggan</th><th>Selisih kWh</th><th class="l">Hasil pemeriksaan</th><th class="l">Tindak lanjut</th></tr></thead><tbody>' +
      rep.map((x) => { const f = fu(x); return `<tr><td class="l"><span class="jn-badge">${x.n}×</span></td><td class="l"><b>${esc(x.nama)}</b> <small>${esc(x.idpel)}</small></td><td>${fmt(x.sel)}</td><td class="l">${f ? esc(HASIL[f.hasil] || f.hasil) : '<span class="hint">belum ada hasil</span>'}</td><td class="l">${f ? esc(TINDAK[f.tindak] || f.tindak) : '<span class="hint">belum ada tindak lanjut</span>'}</td></tr>`; }).join('') + '</tbody></table>'
      : '<p class="hint">Belum ada pelanggan yang muncul lebih dari satu periode.</p>';
    $('jnU').innerHTML = '<option value="">Semua unit</option>' + ulps.map((u) => `<option>${esc(u)}</option>`).join(''); $('jnU').value = F.u;
    $('jnFuMsg').textContent = fuErr ? `Hasil & tindak lanjut belum bisa dimuat: ${fuErr}.` : isEditor ? 'Anda penginput: klik "Isi" pada baris untuk mencatat hasil pemeriksaan dan tindak lanjut.' : 'Hasil dan tindak lanjut diinput oleh penginput (akun terdaftar di to_editors).';
    table();
  }

  function table() {
    const rows = filtered(), shown = rows.slice(0, 400);
    $('jnHint').textContent = `${fmt(rows.length)} pelanggan${rows.length > shown.length ? `, ditampilkan ${fmt(shown.length)} pertama (Excel berisi semua)` : ''} · urut prioritas lalu selisih kWh terbesar`;
    $('jnTbl').innerHTML = th(['THBLREK', 'Unit', 'IDPEL', 'Nama', 'Tarif', 'Daya', 'Jam nyala', 'Selisih kWh', 'Muncul', 'Prioritas', 'Dugaan penyebab', 'Status', 'Hasil', 'Tindak lanjut', 'Foto', '']) + '<tbody>' +
      (shown.map((x) => { const f = fu(x);
        return `<tr><td class="l">${esc(x.ym)}</td><td class="l">${esc(x.ulp)}</td><td class="l">${esc(x.idpel)}</td><td class="l">${esc(x.nama)}</td><td>${esc(x.tarif)}</td><td>${fmt(x.daya)}</td><td>${fmt(x.jn)}</td><td><b>${fmt(x.sel)}</b></td><td>${x.n}×</td>` +
          `<td><b style="color:${PRIOC[x.p]}">${PRIO[x.p]}</b></td><td class="l">${esc(x.dg)}</td><td><span class="jn-st ${f ? 'ok' : 'no'}">${f ? 'SUDAH' : 'BELUM'}</span></td><td class="l">${f ? esc(HASIL[f.hasil] || f.hasil) : '–'}</td><td class="l">${f ? esc(TINDAK[f.tindak] || f.tindak) : '–'}</td>` +
          `<td>${f && f.foto && f.foto.length ? '📷 ' + f.foto.length : '–'}</td><td><button type="button" class="b-link" data-k="${esc(x.idpel + '|' + x.ym)}">${isEditor ? 'Isi' : 'Detail'} ›</button></td></tr>`; }).join('') || '<tr><td colspan="16">Tidak ada pelanggan pada filter ini.</td></tr>') + '</tbody>';
  }

  function panel() {
    const box = $('jnPanel');
    if (!sel) { box.hidden = true; return; }
    const x = ROWS.find((r) => r.idpel + '|' + r.ym === sel); if (!x) { box.hidden = true; return; }
    const f = fu(x), hist = ROWS.filter((r) => r.idpel === x.idpel).sort((a, b) => a.ym.localeCompare(b.ym));
    box.hidden = false;
    $('jnPTitle').textContent = `${x.nama} · ${x.idpel} · ${PER(x.ym)}`;
    $('jnPBody').innerHTML = `<div class="jn-grid"><div><b>Data rekening</b><br>${esc(x.ulp)} · tarif ${esc(x.tarif)} · daya ${fmt(x.daya)} VA${String(x.kogol) === '1' ? ' · pengukuran tidak langsung (CT)' : ''}<br>` +
      `kWh sebelum koreksi <b>${fmt(x.kwh0)}</b> (jam nyala ${fmt(x.jn)}) → terbiling <b>${fmt(x.kwh1)}</b> (jam nyala ${fmt(x.jn1)})<br>Selisih kWh billing <b>${fmt(x.sel)}</b> · batas ${BATAS} jam nyala = ${fmt(x.daya * BATAS / 1000)} kWh pada daya ini` +
      `</div><div><b>Dugaan penyebab: ${esc(x.dg)}</b><br>${esc(x.saran)}<br>Prioritas <b style="color:${PRIOC[x.p]}">${PRIO[x.p]}</b> · muncul ${x.n}× · riwayat: ${hist.map((h) => `${h.ym.slice(2)} (${fmt(h.sel)} kWh)`).join(', ')}</div></div>` +
      (f ? `<div class="to-insp-last"><b>Pemeriksaan:</b> ${esc(HASIL[f.hasil] || f.hasil)} · tindak lanjut: ${esc(TINDAK[f.tindak] || f.tindak)} · ${esc(f.tanggal)}${f.catatan ? '<br>' + esc(f.catatan) : ''}${f.foto && f.foto.length ? '<div class="jn-ph" id="jnPh">Memuat foto…</div>' : ''}${isEditor ? ` <button type="button" class="b-link" id="jnDel" data-id="${f.id}">Hapus catatan</button>` : ''}</div>` : '') +
      (isEditor && !f ? '<div class="jn-form"><label>Hasil pemeriksaan<select id="jnFH">' + Object.entries(HASIL).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('') + '</select></label>' +
        '<label>Tindak lanjut<select id="jnFT">' + Object.entries(TINDAK).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('') + '</select></label>' +
        `<label>Tanggal<input type="date" id="jnFD" value="${new Date().toISOString().slice(0, 10)}"></label><label class="jn-wide">Catatan<input type="text" id="jnFN" maxlength="300" placeholder="Opsional"></label><label class="jn-wide">Foto bukti (maks. 4)<input type="file" id="jnFF" accept="image/*" multiple></label><button type="button" class="btn" id="jnFS">Simpan</button><span id="jnFM" class="hint"></span></div>` : '');
    if (f && f.foto && f.foto.length) photos(f.foto);
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // Foto disimpan di Google Drive lewat jembatan Apps Script (apps_script/Code.gs); di Supabase hanya tercatat id berkas "penuh|thumbnail".
  async function bridge(body) {
    if (!BR) throw new Error('alamat jembatan foto belum diatur (jalankan sinkron jn720 sekali)');
    const { data: ses } = await DashAuth.sb.auth.getSession();
    const r = await fetch(BR, { method: 'POST', body: JSON.stringify({ ...body, jwt: ses.session ? ses.session.access_token : '' }) });  // tanpa header khusus = tidak ada preflight CORS
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  }
  const IMG = new Map();
  async function imgUrl(id) {
    if (!IMG.has(id)) IMG.set(id, bridge({ action: 'get', id }).then((j) => { const bin = atob(j.b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return URL.createObjectURL(new Blob([a], { type: 'image/jpeg' })); }));
    return IMG.get(id);
  }
  async function photos(list) {
    const host = $('jnPh'); if (!host) return;
    host.innerHTML = list.map((e, i) => `<a href="#" class="jn-pa" data-i="${i}"><img alt="Foto bukti pemeriksaan" style="visibility:hidden"></a>`).join('');
    host.onclick = async (ev) => {
      const a = ev.target.closest('a[data-i]'); if (!a) return;
      ev.preventDefault();
      const w = window.open('', '_blank');   // dibuka sebelum menunggu agar tidak diblokir popup
      try { const u = await imgUrl(list[+a.dataset.i].split('|')[0]); if (w) w.location = u; } catch (err) { if (w) w.close(); alert('Foto tidak dapat dibuka: ' + err.message); }
    };
    list.forEach(async (e, i) => {
      const img = host.querySelector(`a[data-i="${i}"] img`);
      try { img.src = await imgUrl(e.split('|')[1] || e.split('|')[0]); img.style.visibility = ''; } catch (err) { if (i === 0) host.insertAdjacentHTML('afterbegin', `<span class="hint">Foto tidak dapat dimuat (${esc(err.message)})</span>`); }
    });
  }

  // perkecil foto di browser: foto bukti maks. 1280 px (JPEG 80%), thumbnail maks. 360 px agar tampilan web ringan
  function shrink(file, max, q) {
    return new Promise((ok, no) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => {
        const k = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas');
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? ok(b) : no(new Error('foto tidak bisa diproses'))), 'image/jpeg', q);
      };
      im.onerror = () => { URL.revokeObjectURL(url); no(new Error('berkas bukan gambar yang valid')); };
      im.src = url;
    });
  }
  const b64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => no(new Error('gagal membaca foto')); r.readAsDataURL(blob); });

  // gambar ringkasan (KPI, progres per unit, hasil & tindak lanjut) untuk ditempel ke WhatsApp / PowerPoint
  function summaryPng() {
    const rows = inPer(), done = rows.filter(fu), pct = rows.length ? Math.round(done.length / rows.length * 100) : 0;
    const ulps = [...new Set(rows.map((x) => x.ulp))].sort();
    const cn = (key, map) => { const m = {}; done.forEach((x) => { const k = fu(x)[key]; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => [map[k] || k, v]); };
    const hs = cn('hasil', HASIL), ts = cn('tindak', TINDAK);
    const F = 'Segoe UI, Arial, sans-serif', sc = 2, W = 1000, pad = 32;
    const H = 150 + 100 + 50 + ulps.length * 34 + 30 + 50 + Math.max(hs.length, ts.length, 1) * 30 + pad;
    const cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = W * sc; cv.height = H * sc; g.scale(sc, sc);
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.textBaseline = 'middle';
    const T = (t, x, y, font, col, al) => { g.font = font; g.fillStyle = col; g.textAlign = al || 'left'; g.fillText(t, x, y); };
    g.fillStyle = '#0f2744'; g.fillRect(0, 0, W, 84);
    T('Monitoring JN720 — ' + PER(cur), pad, 34, `700 24px ${F}`, '#fff');
    T('PLN UP3 Mamuju · jam nyala melewati 720 jam (selisih kWh billing)', pad, 62, `400 14px ${F}`, '#b9c7e4');
    const ks = [['Pelanggan JN > 720', fmt(rows.length)], ['kWh terpotong', fmt(rows.reduce((s, x) => s + x.sel, 0))], ['Prioritas Kritis', fmt(rows.filter((x) => x.p === 0).length)], ['Sudah diperiksa', pct + '%  (' + fmt(done.length) + '/' + fmt(rows.length) + ')']];
    const kw = (W - pad * 2 - 3 * 14) / 4;
    ks.forEach((k, i) => { const x = pad + i * (kw + 14), y = 106; g.fillStyle = '#eef2f9'; g.fillRect(x, y, kw, 84);
      T(k[0], x + 14, y + 24, `600 13px ${F}`, '#5b6778'); T(k[1], x + 14, y + 56, `800 ${i === 3 ? 20 : 28}px ${F}`, i === 2 ? '#c0192e' : '#1a2433'); });
    let y = 226;
    T('Progres pemeriksaan per unit', pad, y, `700 17px ${F}`, '#1a2433'); y += 30;
    ulps.forEach((u) => { const a = rows.filter((x) => x.ulp === u), d = a.filter(fu).length, p = a.length ? d / a.length : 0, bx = pad + 130, bw = 560;
      T(u, pad, y + 10, `600 14px ${F}`, '#1a2433'); g.fillStyle = '#f3b4bd'; g.fillRect(bx, y, bw, 20); g.fillStyle = '#1baf7a'; g.fillRect(bx, y, bw * p, 20);
      T(d + ' / ' + a.length, bx + bw + 14, y + 10, `400 14px ${F}`, '#5b6778'); T(Math.round(p * 100) + '%', W - pad, y + 10, `800 15px ${F}`, p >= 1 ? '#1baf7a' : '#e34948', 'right'); y += 34; });
    y += 22;
    [['Hasil pemeriksaan', hs, pad], ['Tindak lanjut', ts, W / 2 + 10]].forEach(([ttl, list, x0]) => {
      T(ttl, x0, y, `700 17px ${F}`, '#1a2433');
      if (!list.length) T('Belum terisi', x0, y + 30, `400 14px ${F}`, '#5b6778');
      list.forEach(([l, v], i) => { const yy = y + 30 + i * 30; T(l, x0, yy, `400 14px ${F}`, '#1a2433'); T(String(v), x0 + W / 2 - pad - 20, yy, `800 14px ${F}`, '#1a2433', 'right'); g.fillStyle = '#dde3ec'; g.fillRect(x0, yy + 14, W / 2 - pad - 20, 1); });
    });
    return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('png'))), 'image/png'));
  }
  function flash(b, msg) { const o = b.dataset.l || b.textContent; b.dataset.l = o; b.textContent = msg; clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = o; }, 2400); }
  async function dlPng(b) { const a = document.createElement('a'); a.href = URL.createObjectURL(await summaryPng()); a.download = 'Monitoring_JN720_' + cur + '.png'; document.body.appendChild(a); a.click(); a.remove(); if (b) flash(b, 'Terunduh ✓'); }
  async function copyImg(b) {
    try {
      if (!(navigator.clipboard && window.ClipboardItem)) throw new Error('clipboard');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': summaryPng() })]);
      flash(b, 'Tersalin ✓ — tempel dengan Ctrl+V');
    } catch (e) { try { await dlPng(); flash(b, 'Salin tidak didukung — gambar diunduh'); } catch (e2) { flash(b, 'Gagal membuat gambar'); } }
  }

  function drawGauge(p) {
    if (document.body.dataset.view !== 'jn' || typeof echarts === 'undefined') return;
    if (!gauge) gauge = echarts.init($('jnGauge'), null, { renderer: 'svg' });
    gauge.setOption({ series: [{ type: 'gauge', startAngle: 200, endAngle: -20, min: 0, max: 100, radius: '95%', pointer: { length: '62%', width: 5, itemStyle: { color: '#f5b400' } }, progress: { show: true, width: 14, itemStyle: { color: '#1baf7a' } },
      axisLine: { lineStyle: { width: 14, color: [[1, '#34476a']] } }, axisTick: { show: false }, splitLine: { length: 6, lineStyle: { color: '#9fb0cf', width: 1 } }, axisLabel: { color: '#9fb0cf', fontSize: 10, distance: 14, formatter: (v) => (v % 50 === 0 ? v + '%' : '') },
      detail: { show: false }, data: [{ value: p }] }] }, true);
  }

  function xls() {
    const rows = filtered();
    XlsxMini.download(`monitoring-jn720-${cur}.xlsx`, 'JN720', ['THBLREK', 'Unit', 'IDPEL', 'Nama', 'Tarif', 'Daya', 'kWh sebelum koreksi', 'Jam nyala sebelum koreksi', 'kWh terbiling', 'Selisih kWh', 'Muncul (periode)', 'Prioritas', 'Dugaan penyebab', 'Saran pemeriksaan', 'Status', 'Hasil pemeriksaan', 'Tindak lanjut', 'Catatan', 'Jumlah foto'],
      rows.map((x) => { const f = fu(x); return [x.ym, x.ulp, x.idpel, x.nama, x.tarif, x.daya, x.kwh0, x.jn, x.kwh1, x.sel, x.n, PRIO[x.p], x.dg, x.saran, f ? 'Sudah' : 'Belum', f ? (HASIL[f.hasil] || f.hasil) : '', f ? (TINDAK[f.tindak] || f.tindak) : '', f ? f.catatan || '' : '', f && f.foto ? f.foto.length : 0]; }));
  }

  async function show() {
    window.DashSetView('jn');
    document.querySelectorAll('#subP2tl button[data-p]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.p === 'jn')));
    if (location.hash !== '#jn720') history.replaceState(null, '', location.pathname + location.search + '#jn720');
    $('jnMsg').hidden = false; $('jnMsg').textContent = 'Memuat Monitoring JN720…'; $('jnBody').hidden = true;
    try { await lazy(); } catch (e) { $('jnMsg').textContent = 'Data Monitoring JN720 belum tersedia (' + e.message + '). Pastikan file Excel selisih kWh billing ada di folder Drive Pengendalian Susut › P2TL › Selisih kwh Billing, lalu tunggu sinkron.'; return; }
    $('jnMsg').hidden = true; $('jnBody').hidden = false;
    const per = [...new Set(ROWS.map((x) => x.ym))].sort().reverse();
    if (!cur || !per.includes(cur)) cur = per[0];
    $('jnP').innerHTML = per.map((p) => `<option value="${p}">${PER(p)}</option>`).join(''); $('jnP').value = cur;
    $('jnFoot').textContent = 'Sumber: ' + D.files.map((f) => f.file).join(', ') + ' · diperbarui ' + new Date(D.generated_at).toLocaleString('id-ID');
    render();
    window.scrollTo({ top: 0 });
  }

  function init() {
    $('jnP').onchange = (e) => { cur = e.target.value; sel = null; panel(); render(); };
    $('jnU').onchange = (e) => { F.u = e.target.value; table(); };
    $('jnS').onchange = (e) => { F.s = e.target.value; table(); };
    $('jnPr').onchange = (e) => { F.p = e.target.value; table(); };
    let t = 0; $('jnQ').oninput = (e) => { F.q = e.target.value; clearTimeout(t); t = setTimeout(table, 150); };
    $('jnXls').onclick = xls;
    $('jnImg').onclick = (e) => copyImg(e.currentTarget); $('jnPng').onclick = (e) => dlPng(e.currentTarget);
    $('jnPClose').onclick = () => { sel = null; panel(); };
    $('jnTbl').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) { sel = b.dataset.k; panel(); } });
    $('jnPanel').addEventListener('click', async (e) => {
      const x = ROWS.find((r) => r.idpel + '|' + r.ym === sel); if (!x) return;
      if (e.target.id === 'jnFS') {
        const m = $('jnFM'); e.target.disabled = true; m.textContent = 'Menyimpan…';
        const files = [...($('jnFF').files || [])].slice(0, 4), paths = [], ids = [];
        try {
          for (let i = 0; i < files.length; i++) {
            m.textContent = `Mengompres & mengunggah foto ${i + 1}/${files.length} ke Google Drive…`;
            const [full, thumb] = await Promise.all([shrink(files[i], 1280, 0.8), shrink(files[i], 360, 0.7)]);
            const up = await bridge({ action: 'upload', idpel: x.idpel, ym: x.ym, full: await b64(full), thumb: await b64(thumb) });
            ids.push(up.full, up.thumb); paths.push(up.full + '|' + up.thumb);
          }
        } catch (err) { if (ids.length) bridge({ action: 'delete', ids }).catch(() => {}); e.target.disabled = false; m.textContent = 'Gagal unggah foto: ' + err.message; return; }
        m.textContent = 'Menyimpan…';
        const { error } = await DashAuth.sb.from('jn720_followups').insert({ idpel: x.idpel, thblrek: x.ym, hasil: $('jnFH').value, tindak: $('jnFT').value, tanggal: $('jnFD').value, catatan: $('jnFN').value.trim() || null, foto: paths });
        if (error) { if (ids.length) bridge({ action: 'delete', ids }).catch(() => {}); e.target.disabled = false; m.textContent = 'Gagal: ' + error.message; return; }
        await loadFu(); render(); panel();
      } else if (e.target.id === 'jnDel') {
        if (!confirm('Hapus catatan pemeriksaan ini?')) return;
        const cur1 = fu(x), { error } = await DashAuth.sb.from('jn720_followups').delete().eq('id', +e.target.dataset.id);
        if (error) { alert('Gagal: ' + error.message); return; }
        if (cur1 && cur1.foto && cur1.foto.length) bridge({ action: 'delete', ids: cur1.foto.flatMap((p) => p.split('|')) }).catch(() => {});
        await loadFu(); render(); panel();
      }
    });
    window.addEventListener('resize', () => { if (gauge && gauge.getDom() && gauge.getDom().isConnected) gauge.resize(); });
    window.addEventListener('hashchange', () => { if (location.hash === '#jn720' && document.body.dataset.view !== 'jn') show(); });
  }

  window.DashJn = { show };
  init();
})();
