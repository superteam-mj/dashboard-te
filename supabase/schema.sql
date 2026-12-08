-- Dashboard TE — skema Supabase
-- Jalankan sekali di Supabase: SQL Editor -> New query -> tempel semua -> Run.
-- Aman dijalankan ulang (idempotent).

-- 1) Data Transaksi Energi (isi data.json, satu baris)
create table if not exists public.tul_data (
  id           text primary key,
  data         jsonb       not null,
  generated_at timestamptz not null default now()
);

-- 2) Laporan Susut: daftar laporan (satu file Excel = satu baris)
create table if not exists public.susut_reports (
  file       text primary key,
  title      text        not null,
  modified   timestamptz,
  sheets     jsonb       not null default '[]'::jsonb,   -- daftar nama sheet berurutan
  updated_at timestamptz not null default now()
);

-- 3) Laporan Susut: isi tiap sheet
create table if not exists public.susut_sheets (
  file text    not null references public.susut_reports(file) on delete cascade,
  idx  integer not null,
  name text    not null,
  data jsonb   not null,
  primary key (file, idx)
);

-- 4) Status sinkronisasi (dipakai skrip sinkron; tidak terbaca dari website)
create table if not exists public.sync_state (
  key        text primary key,
  value      jsonb       not null,
  updated_at timestamptz not null default now()
);

-- Keamanan: hanya pengguna yang LOGIN yang boleh membaca. Penulisan hanya lewat
-- service_role (skrip sinkron di GitHub Actions), yang melewati RLS.
alter table public.tul_data       enable row level security;
alter table public.susut_reports  enable row level security;
alter table public.susut_sheets   enable row level security;
alter table public.sync_state     enable row level security;

drop policy if exists "login boleh baca" on public.tul_data;
drop policy if exists "login boleh baca" on public.susut_reports;
drop policy if exists "login boleh baca" on public.susut_sheets;

create policy "login boleh baca" on public.tul_data      for select to authenticated using (true);
create policy "login boleh baca" on public.susut_reports for select to authenticated using (true);
create policy "login boleh baca" on public.susut_sheets  for select to authenticated using (true);
-- sync_state: sengaja tanpa policy -> tertutup untuk anon & authenticated.

-- Pencabutan hak eksplisit untuk pengunjung tanpa login
revoke all on public.tul_data, public.susut_reports, public.susut_sheets, public.sync_state from anon;
revoke insert, update, delete on public.tul_data, public.susut_reports, public.susut_sheets from authenticated;
revoke all on public.sync_state from authenticated;

-- ============================================================================
-- 5) Hasil pemeriksaan Target Operasi (TO) P2TL — diinput dari peta TO
--    Semua pengguna login boleh MELIHAT; hanya akun di tabel to_editors yang boleh MENGINPUT / MENGHAPUS.
--    Tambah akun penginput (setelah akunnya dibuat di Authentication -> Users, Auto Confirm):
--        insert into public.to_editors(email) values ('namaakun@dashte.invalid');
--    Cabut: delete from public.to_editors where email = 'namaakun@dashte.invalid';
-- ============================================================================
create table if not exists public.to_editors (
  email text primary key
);

create table if not exists public.to_inspections (
  id         bigint generated always as identity primary key,
  idpel      text        not null,
  jenis      text        not null check (jenis in ('pra', 'pasca')),
  hasil      text        not null check (hasil in ('normal', 'temuan', 'kosong', 'akses')),
  catatan    text        check (char_length(catatan) <= 300),
  tanggal    date        not null default current_date,
  created_by text        not null default lower(coalesce(auth.jwt() ->> 'email', '')),
  created_at timestamptz not null default now()
);
create index if not exists to_inspections_idpel_idx   on public.to_inspections (idpel);
create index if not exists to_inspections_tanggal_idx on public.to_inspections (tanggal desc);

alter table public.to_editors     enable row level security;
alter table public.to_inspections enable row level security;

drop policy if exists "baca diri sendiri" on public.to_editors;
drop policy if exists "login boleh baca"  on public.to_inspections;
drop policy if exists "editor boleh isi"  on public.to_inspections;
drop policy if exists "editor boleh hapus" on public.to_inspections;

-- to_editors: tiap pengguna hanya bisa melihat barisnya sendiri (untuk tahu apakah ia penginput); tidak bisa diubah dari website.
create policy "baca diri sendiri" on public.to_editors for select to authenticated using (lower(email) = lower(auth.jwt() ->> 'email'));
create policy "login boleh baca"  on public.to_inspections for select to authenticated using (true);
create policy "editor boleh isi"  on public.to_inspections for insert to authenticated
  with check (lower(created_by) = lower(auth.jwt() ->> 'email')
              and exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh hapus" on public.to_inspections for delete to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));

revoke all on public.to_editors, public.to_inspections from anon;
revoke all on public.to_editors from authenticated;
grant select on public.to_editors to authenticated;
revoke all on public.to_inspections from authenticated;
grant select, insert, delete on public.to_inspections to authenticated;

-- 6) Target Realisasi Tagihan Susulan (P2TL) per ULP per bulan, dalam kWh (kolom target = kWh). Dibaca semua pengguna login; diisi/diubah hanya penginput (to_editors).
create table if not exists public.ts_targets (
  ulp        text        not null,
  bln        text        not null check (bln ~ '^[0-9]{4}-[0-9]{2}$'),
  target     numeric     not null check (target >= 0),
  updated_by text        not null default lower(coalesce(auth.jwt() ->> 'email', '')),
  updated_at timestamptz not null default now(),
  primary key (ulp, bln)
);
alter table public.ts_targets enable row level security;
drop policy if exists "login boleh baca"    on public.ts_targets;
drop policy if exists "editor boleh isi"    on public.ts_targets;
drop policy if exists "editor boleh ubah"   on public.ts_targets;
drop policy if exists "editor boleh hapus"  on public.ts_targets;
create policy "login boleh baca" on public.ts_targets for select to authenticated using (true);
create policy "editor boleh isi" on public.ts_targets for insert to authenticated
  with check (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh ubah" on public.ts_targets for update to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')))
  with check (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh hapus" on public.ts_targets for delete to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
revoke all on public.ts_targets from anon;
revoke all on public.ts_targets from authenticated;
grant select, insert, update, delete on public.ts_targets to authenticated;

-- 7) Target Ganti Meter per ULP per bulan, dalam jumlah meter (kolom target = meter). Diisi otomatis dari Excel di Drive oleh sync_drive.py. Dibaca semua pengguna login; diisi/diubah hanya penginput (to_editors).
create table if not exists public.gm_targets (
  ulp        text        not null,
  bln        text        not null check (bln ~ '^[0-9]{4}-[0-9]{2}$'),
  target     numeric     not null check (target >= 0),
  updated_by text        not null default lower(coalesce(auth.jwt() ->> 'email', '')),
  updated_at timestamptz not null default now(),
  primary key (ulp, bln)
);
alter table public.gm_targets enable row level security;
drop policy if exists "login boleh baca"    on public.gm_targets;
drop policy if exists "editor boleh isi"    on public.gm_targets;
drop policy if exists "editor boleh ubah"   on public.gm_targets;
drop policy if exists "editor boleh hapus"  on public.gm_targets;
create policy "login boleh baca" on public.gm_targets for select to authenticated using (true);
create policy "editor boleh isi" on public.gm_targets for insert to authenticated
  with check (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh ubah" on public.gm_targets for update to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')))
  with check (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh hapus" on public.gm_targets for delete to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
revoke all on public.gm_targets from anon;
revoke all on public.gm_targets from authenticated;
grant select, insert, update, delete on public.gm_targets to authenticated;

-- 8) Tindak lanjut Monitoring JN720 (P2TL): hasil pemeriksaan dan tindak lanjut per pelanggan per periode rekening. Dibaca semua pengguna login; diisi/dihapus hanya penginput (to_editors).
create table if not exists public.jn720_followups (
  id         bigint generated always as identity primary key,
  idpel      text        not null,
  thblrek    text        not null check (thblrek ~ '^[0-9]{6}$'),
  hasil      text        not null check (hasil in ('beban_wajar', 'stand_salah', 'ct_faktor', 'mcb_tidak_sesuai', 'p2tl', 'tidak_bisa')),
  tindak     text        not null check (tindak in ('koreksi_rekening', 'perbaikan_ct', 'penormalan_mcb', 'naik_daya', 'tagsus', 'pantau', 'tidak_perlu')),
  catatan    text        check (char_length(catatan) <= 300),
  tanggal    date        not null default current_date,
  created_by text        not null default lower(coalesce(auth.jwt() ->> 'email', '')),
  created_at timestamptz not null default now()
);
create index if not exists jn720_followups_idpel_idx on public.jn720_followups (idpel, thblrek);
alter table public.jn720_followups enable row level security;
drop policy if exists "login boleh baca"   on public.jn720_followups;
drop policy if exists "editor boleh isi"   on public.jn720_followups;
drop policy if exists "editor boleh hapus" on public.jn720_followups;
create policy "login boleh baca" on public.jn720_followups for select to authenticated using (true);
create policy "editor boleh isi" on public.jn720_followups for insert to authenticated
  with check (lower(created_by) = lower(auth.jwt() ->> 'email')
              and exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
create policy "editor boleh hapus" on public.jn720_followups for delete to authenticated
  using (exists (select 1 from public.to_editors e where lower(e.email) = lower(auth.jwt() ->> 'email')));
revoke all on public.jn720_followups from anon;
revoke all on public.jn720_followups from authenticated;
grant select, insert, delete on public.jn720_followups to authenticated;

-- 9) Foto bukti pemeriksaan JN720: kolom foto = daftar "idBerkasPenuh|idBerkasThumbnail" di Google Drive (diunggah lewat jembatan Apps Script, bukan Supabase Storage).
alter table public.jn720_followups add column if not exists foto text[] not null default '{}';
-- (Bila sebelumnya sempat menjalankan versi lama bagian 9, bucket 'jn720-foto' di Storage tidak dipakai lagi dan boleh dihapus dari Dashboard > Storage.)

-- 10) Opsi baru: hasil 'MCB tidak sesuai' dan tindak lanjut 'Penormalan MCB' (jalankan bila bagian 8 sudah pernah dijalankan)
alter table public.jn720_followups drop constraint if exists jn720_followups_hasil_check;
alter table public.jn720_followups add constraint jn720_followups_hasil_check check (hasil in ('beban_wajar', 'stand_salah', 'ct_faktor', 'mcb_tidak_sesuai', 'p2tl', 'tidak_bisa'));
alter table public.jn720_followups drop constraint if exists jn720_followups_tindak_check;
alter table public.jn720_followups add constraint jn720_followups_tindak_check check (tindak in ('koreksi_rekening', 'perbaikan_ct', 'penormalan_mcb', 'naik_daya', 'tagsus', 'pantau', 'tidak_perlu'));

-- 11) Pemeriksaan titik TO Informan di peta TO: jenis baru 'inf' (jalankan sekali)
alter table public.to_inspections drop constraint if exists to_inspections_jenis_check;
alter table public.to_inspections add constraint to_inspections_jenis_check check (jenis in ('pra', 'pasca', 'inf'));

-- 12) Cek info pelanggan dari website lewat bot Telegram: web menulis permintaan ke cek_requests, bot (komputer lain, kunci service_role) mengisi hasilnya.
--     Semua pengguna login boleh meminta, tetapi hanya melihat/menghapus permintaannya sendiri. Bot menghapus baris yang lebih tua dari 30 menit.
create table if not exists public.cek_requests (
  id         bigint generated always as identity primary key,
  user_id    uuid        not null default auth.uid(),
  email      text        not null default lower(coalesce(auth.jwt() ->> 'email', '')),
  jenis      text        not null check (jenis in ('info', 'rek', 'lpb', 'agd')),
  idpel      text        not null check (idpel ~ '^[0-9]{10,15}$'),
  opsi       text        check (char_length(opsi) <= 20),
  status     text        not null default 'baru' check (status in ('baru', 'proses', 'selesai', 'gagal')),
  hasil      jsonb,
  created_at timestamptz not null default now(),
  selesai_at timestamptz
);
create index if not exists cek_requests_status_idx on public.cek_requests (status, id);
alter table public.cek_requests enable row level security;
drop policy if exists "baca milik sendiri"  on public.cek_requests;
drop policy if exists "minta milik sendiri" on public.cek_requests;
drop policy if exists "hapus milik sendiri" on public.cek_requests;
create policy "baca milik sendiri"  on public.cek_requests for select to authenticated using (user_id = auth.uid());
create policy "minta milik sendiri" on public.cek_requests for insert to authenticated
  with check (user_id = auth.uid() and status = 'baru' and hasil is null);
create policy "hapus milik sendiri" on public.cek_requests for delete to authenticated using (user_id = auth.uid());
revoke all on public.cek_requests from anon;
revoke all on public.cek_requests from authenticated;
grant select, insert, delete on public.cek_requests to authenticated;
-- batas 20 permintaan per menit per pengguna
create or replace function public.cek_requests_batas() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.cek_requests where user_id = new.user_id and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'terlalu banyak permintaan, tunggu sebentar';
  end if;
  return new;
end $$;
drop trigger if exists cek_requests_batas on public.cek_requests;
create trigger cek_requests_batas before insert on public.cek_requests for each row execute function public.cek_requests_batas();
