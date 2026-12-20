# PRD — Bot Telegram Asisten UMKM

## Tujuan
Membantu UMKM melayani pelanggan lewat Telegram 24 jam tanpa admin
standby: pelanggan bisa lihat katalog, pesan, dan cek status sendiri;
pemilik toko mengelola produk dan pesanan dari Telegram juga. Proyek
portofolio yang bisa didemokan langsung dan di-deploy gratis (Altare
Always Free). Telegram dipilih karena bot dibuat lewat @BotFather tanpa
nomor telepon khusus dan memakai Bot API resmi.

## Pengguna
1. **Pelanggan** — chat bot Telegram, bahasa Indonesia santai, perintah
   sederhana dan tombol inline.
2. **Admin/pemilik toko** — satu/beberapa admin (allowlist ID numerik dari `.env`),
   mengelola katalog dan pesanan lewat perintah chat.

## Fitur
### Pelanggan
- Sapaan + menu (`/start`, `/menu`, `menu`, `1`, `2`, `3`) dengan
  tombol inline Katalog/Keranjang/Cek status
- Katalog produk: nama, harga Rp, stok; tombol per produk (`/katalog`)
- Detail produk (`detail <id>` atau tombol) + tombol tambah
- Keranjang: tambah (`tambah <id> <jumlah>` atau tombol), lihat
  (`/keranjang`), hapus (`hapus <id>`)
- Checkout bertahap (`/checkout` atau tombol): nama → alamat →
  ringkasan + kode order; stok berkurang saat checkout berhasil;
  bisa dibatalkan (`batal`/tombol)
- Cek status pesanan (`/status <kode>`)
- `/id` — menampilkan chat ID pengguna (untuk konfigurasi admin)
- Tanya bebas: dijawab AI (Gemini) bila `GEMINI_API_KEY` diisi;
  tanpa key, jawaban rule-based dari katalog/FAQ — bot tetap jalan gratis

### Admin
- `/admin` — menu admin
- `tambahproduk Nama|Harga|Stok|Deskripsi`
- `ubahproduk <id>|<harga>|<stok>`
- `hapusproduk <id>`
- `pesanan` — daftar pesanan terbaru
- `statusorder <kode> <baru|diproses|selesai|batal>`

## Batasan (yang TIDAK dilakukan)
- Token bot rahasia: hanya di `.env`, tidak di-commit/dibagikan.
  Token bocor = revoke di @BotFather dan ganti.
- Tidak ada pembayaran online; pembayaran di luar bot (transfer/COD).
- Tidak ada dashboard web; admin full lewat chat.
- Satu toko, admin allowlist ID numerik, satu mata uang (Rupiah).
- Keamanan sesuai prinsip KSI: lihat SECURITY.md (anti IDOR, rate limit,
  validasi input, audit log, fail secure).
- Database file JSON lokal — cukup untuk skala UMKM/demo, bukan
  multi-server. Satu token hanya satu proses polling.
- Fokus chat pribadi; grup bukan target utama.

## Alur chat pelanggan
```
Pelanggan: /start        → menu + tombol inline
Pelanggan: tekan Katalog → katalog + tombol per produk
Pelanggan: tekan produk  → detail + tombol tambah
Pelanggan: tekan tambah  → masuk keranjang, tombol Checkout
Pelanggan: checkout      → bot tanya nama, lalu alamat
Bot: pesanan ORD-AB12CD34 (kode acak) dibuat, total Rp..., status: baru
Pelanggan: /status ORD-AB12CD34 → status terkini
```

## Arsitektur
```
Telegram ⇄ Bot API resmi, long polling via fetch (src/telegram.js)
             ⇄ logika chat (src/logic.js)
                  ├─ store JSON (src/store.js)
                  └─ AI/FAQ (src/ai.js)
index.js = titik masuk, baca .env, jalankan bot
```
- Node.js ≥ 18, nol dependency, tanpa database eksternal, tanpa
  native compile — aman di container Altare (tanpa systemd).
  Long polling tidak butuh domain/HTTPS/port terbuka.
- Logika inti terpisah dari lapisan Telegram supaya bisa di-unit-test
  tanpa token sungguhan (`npm test`, mock update/callback).

## Kriteria selesai
- [x] Semua perintah pelanggan & admin berjalan (unit test lolos)
- [x] Tombol inline katalog/detail/keranjang/checkout berjalan
- [x] Bot jalan tanpa API key AI (fallback rule-based)
- [x] `/id` untuk konfigurasi admin tanpa alat eksternal
- [ ] Bot sungguhan dibuat pemilik di @BotFather dan token diisi `.env`
- [ ] Deploy Altare diuji pemilik (butuh akun Altare)
