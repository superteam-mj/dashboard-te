"""Uji balik (backtest) aturan Target Operasi terhadap temuan P2TL (TS) yang sebenarnya.

Untuk tiap bulan M: fitur pelanggan dihitung HANYA dari riwayat Mon Billing sampai bulan M-1 (data yang tersedia saat TO disusun),
lalu dicocokkan dengan pelanggan yang benar-benar menjadi temuan TS (TGL REGISTER) pada bulan M.
Keluaran: precision (hitrate), recall, lift tiap aturan/penanda. Dicetak ke log dan ringkasan job.
"""
from __future__ import annotations

import os
import statistics
import sys
from collections import defaultdict

from build_billing import decode_vec
from build_to import FLAG_PTS, history_flags, score
from sync_drive import Supa


def bins(v, edges):
    for i, e in enumerate(edges):
        if v < e:
            return i
    return len(edges)


def main():
    sb = Supa(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])
    bill = sb.select("tul_data", "select=data&id=eq.billing")[0]["data"]
    order = [ym for ym in bill["order"]]
    vecs = {}
    for ym in order:
        r = sb.select("tul_data", f"select=data&id=eq.bc:{ym}")
        if r:
            vecs[ym] = decode_vec(r[0]["data"])
    order = [o for o in order if o in vecs]
    print("periode billing:", order)
    ts = sb.select("tul_data", "select=data&id=eq.p2tl_ts")[0]["data"]
    ci = {c: i for i, c in enumerate(ts["cols"])}
    found = defaultdict(set)  # ym -> {idpel int}
    for r in ts["rows"]:
        t, idp = r[ci["tgl"]], r[ci["idpel"]]
        if not t or not str(idp).strip().isdigit():
            continue
        found[t[:4] + t[5:7]].add(int(idp))
    print("temuan TS per bulan:", {k: len(v) for k, v in sorted(found.items())})

    out = []
    P = out.append
    agg = defaultdict(lambda: [0, 0, 0])  # aturan -> [flagged, hits, total_findings_in_pop]
    for m in range(2, len(order)):
        ym = order[m]
        hit_set = found.get(ym, set())
        if not hit_set:
            continue
        prior = order[:m]
        cur = vecs[prior[-1]]  # pelanggan aktif pada bulan terakhir yang tersedia sebelum M
        pop = len(cur["id"])
        hits_in_pop = {i for i in cur["id"] if i in hit_set}
        base = len(hits_in_pop) / pop if pop else 0
        P(f"\n## Bulan temuan {ym} (fitur sampai {prior[-1]}; populasi {pop:,}; temuan yang ada di populasi {len(hits_in_pop)}; base rate {base * 100:.3f}%)")
        hf = history_flags(prior, vecs)
        feats = defaultdict(set)
        for idp, h in hf.items():
            for f in h["f"]:
                feats["flag:" + f].add(int(idp))
        # penanda DLPD Mon Billing bulan terakhir sebelum M
        for fk in ("nol", "jam40", "dev50", "jn400", "jn600", "pecah", "mundur", "kvarh"):
            r = sb.select("tul_data", f"select=data&id=eq.bd:{prior[-1]}:{fk}")
            if r:
                d = r[0]["data"]
                ii = d["cols"].index("idpel")
                feats["dlpd:" + fk] = {int(x[ii]) for x in d["rows"] if str(x[ii]).isdigit()}
        # fitur tambahan dari riwayat panjang
        hist = [vecs[o] for o in prior]
        for k, i in enumerate(cur["id"]):
            ser = []
            for pv in hist:
                j = pv["pos"].get(i)
                ser.append(None if j is None else (pv["kp"][j], pv["jn"][j]))
            jn = [s[1] for s in ser if s is not None]
            kp = [s[0] for s in ser if s is not None]
            if len(jn) < 3:
                continue
            last, past = jn[-1], jn[:-1]
            med = statistics.median(past)
            if med >= 100:
                r = last / med
                if r < 0.3:
                    feats["jn_vs_median<30%"].add(i)
                elif r < 0.5:
                    feats["jn_vs_median<50%"].add(i)
                elif r < 0.7:
                    feats["jn_vs_median<70%"].add(i)
                # turun bertahap 2 bulan berturut-turut
                if len(jn) >= 3 and jn[-1] < jn[-2] < jn[-3] and jn[-1] < 0.7 * jn[-3]:
                    feats["jn_turun_2x_berturut"].add(i)
                # turun mendadak lalu bertahan
                if len(jn) >= 3 and jn[-1] < 0.5 * med and jn[-2] < 0.5 * med:
                    feats["jn_rendah_2bulan"].add(i)
            if all(v == 0 for v in kp[-2:]):
                feats["kwh_nol_2bulan"].add(i)
            if kp[-1] == 0 and len(kp) >= 3 and statistics.median(kp[:-1]) >= 50:
                feats["kwh_nol_baru"].add(i)
            avg = sum(past) / len(past)
            if avg >= 100 and last < 0.5 * avg:
                feats["jn_<50%_rata2"].add(i)
        # skor TO saat ini
        sc = {}
        for idp, h in hf.items():
            k = h["k"]
            s, _ = score(h["f"], cur["d"][k], "")
            sc[int(idp)] = s
        for thr in (25, 40, 55, 70):
            feats[f"skor>={thr}"] = {i for i, s in sc.items() if s >= thr}
        P("| Aturan / penanda | Ditandai | Temuan | Hitrate | Recall | Lift |")
        P("|---|---:|---:|---:|---:|---:|")
        for name in sorted(feats, key=lambda n: -len(feats[n] & hits_in_pop) / max(1, len(feats[n]))):
            s = feats[name] & set(cur["pos"])
            n, h = len(s), len(s & hit_set)
            if n == 0:
                continue
            prec = h / n
            agg[name][0] += n
            agg[name][1] += h
            agg[name][2] += len(hits_in_pop)
            P(f"| {name} | {n:,} | {h} | {prec * 100:.2f}% | {h / max(1, len(hits_in_pop)) * 100:.1f}% | {prec / base if base else 0:.1f}x |")

    P("\n## Gabungan semua bulan")
    P("| Aturan / penanda | Ditandai | Temuan | Hitrate | Recall |")
    P("|---|---:|---:|---:|---:|")
    for name, (n, h, tot) in sorted(agg.items(), key=lambda kv: -kv[1][1] / max(1, kv[1][0])):
        P(f"| {name} | {n:,} | {h} | {h / n * 100:.2f}% | {h / max(1, tot) * 100:.1f}% |")
    text = "\n".join(out)
    print(text)
    p = os.environ.get("GITHUB_STEP_SUMMARY")
    if p:
        open(p, "a", encoding="utf8").write(text + "\n")


if __name__ == "__main__":
    sys.exit(main())
