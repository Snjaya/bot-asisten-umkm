# Bot Telegram Asisten UMKM

Bot Telegram yang melayani pelanggan toko UMKM 24 jam: lihat katalog dengan
tombol, masukkan ke keranjang, checkout, cek status pesanan, dan tanya bebas
(dijawab AI Gemini bila API key diisi, atau FAQ otomatis bila tidak).
Pemilik toko mengelola produk dan pesanan langsung dari Telegram. Berjalan
gratis di server kecil (mis. Altare Always Free) karena databasenya file
JSON lokal dan tidak ada dependency sama sekali.

Telegram dipilih karena **tidak butuh nomor telepon khusus**: bot dibuat
lewat @BotFather dan memakai Bot API resmi, jadi tidak ada risiko nomor
diblokir seperti library WhatsApp tidak resmi.

> ▶️ **Demo live:** [@TokoSonjaya_Bot](https://t.me/TokoSonjaya_Bot) —
> kirim `/start`, coba katalog → keranjang → checkout. Bot demo ini
> berjalan 24 jam di Altare Always Free (Singapore) memakai kode yang
> sama persis dengan repo ini.

> 🔐 **Keamanan token:** token dari BotFather adalah kunci bot kamu.
> Siapa pun yang memegangnya bisa mengendalikan bot. Simpan hanya di
> `.env`, jangan commit ke GitHub, jangan bagikan di chat/screenshot.
> Kalau bocor, buat token baru di @BotFather (`/mybots` → bot kamu →
> API Token → Revoke current token).

## Keamanan (prinsip KSI)
Bot ini diperkuat sesuai prinsip Keamanan Sistem Informasi — detail
lengkap, model ancaman, checklist pemilik, dan sisa risiko ada di
**[SECURITY.md](SECURITY.md)**. Ringkasnya: admin hanya allowlist ID
numerik di chat pribadi, status pesanan hanya untuk pemiliknya
(anti IDOR) dengan kode order acak kriptografis, rate limit per
pengguna, validasi ketat semua input, anti replay/spam/prompt
injection, database atomik + backup, audit log ter-redaksi, dan
token/API key tidak pernah masuk log atau chat. Tidak ada sistem
100% anti-hack — baca checklist di SECURITY.md (2FA Telegram,
jangan kirim token ke chat, revoke token bila bocor).

## Fitur
- **Pelanggan:** `/start` `/menu` dengan tombol inline, `/katalog`
  (harga Rp + stok, tombol per produk), detail produk, keranjang
  (`/keranjang`), checkout bertahap (nama → alamat → kode order),
  `/status <kode>`, tanya bebas. Perintah teks biasa (`menu`, `1`,
  `tambah 1 2`) juga tetap bisa.
- **Admin:** tambah/ubah/hapus produk, lihat pesanan, ubah status pesanan
  (`baru → diproses → selesai/batal`). Stok berkurang otomatis saat
  checkout. Admin HANYA dikenali dari ID numerik di `ADMIN_CHAT_ID` (username
  tidak dipakai, bisa diganti/diambil alih); ketik `/id` ke bot untuk
  tahu ID kamu.
- **AI opsional:** Gemini API (gratis) untuk tanya bebas; tanpa API key
  bot tetap menjawab dari katalog/FAQ. Tidak ada biaya wajib.
- **Tanpa dependency:** koneksi Telegram memakai `fetch` bawaan Node
  (long polling), bukan library. Alasannya: nol risiko versi/native
  compile di container, dan long polling tidak butuh domain/HTTPS/port
  terbuka — cocok untuk Altare yang container tanpa systemd.

## Contoh alur chat
```
Pelanggan: /start
Bot: Halo, selamat datang di Toko Berkah Jaya 👋
     [🛍️ Katalog] [🧺 Keranjang] [📦 Cek status]

Pelanggan: (tekan 🛍️ Katalog)
Bot: Katalog produk
     1. Keripik Singkong Balado 250g — Rp18.000 · stok 40
     2. Sambal Bawang Botol 150ml — Rp25.000 · stok 25
     [1. Keripik Singkong Balado 250g] [2. Sambal Bawang ...] ...

Pelanggan: (tekan produk 1, lalu ➕ Tambah ke keranjang)
Bot: ✅ Keripik Singkong Balado 250g x1 masuk keranjang. Total Rp18.000
     [✅ Checkout] [🛍️ Tambah produk lain]

Pelanggan: (tekan ✅ Checkout)
Bot: Checkout dimulai. Nama penerima siapa?
Pelanggan: Budi Santoso
Bot: Alamat pengirimannya ke mana?
Pelanggan: Jl. Merdeka No. 10, Bandung
Bot: ✅ Pesanan diterima! Kode ORD-AB12CD34 (acak), total Rp18.000, status: baru

Pelanggan: /status ORD-AB12CD34
Bot: Pesanan ORD-AB12CD34 ... Status: baru
```

## Buat bot di BotFather (sekali saja, gratis)
1. Di Telegram, cari dan chat **@BotFather** (yang centang biru).
2. Kirim `/newbot`.
3. Isi **nama bot** (bebas, mis. `Toko Berkah Jaya`).
4. Isi **username bot**: harus unik dan berakhiran `bot`,
   mis. `tokoberkahjaya_bot`. Kalau ditolak, coba nama lain.
5. BotFather membalas dengan **token** (bentuknya seperti
   `123456789:AAE...`). Salin token itu — ini rahasia, jangan
   dibagikan ke siapa pun dan jangan di-commit.
6. (Opsional) Atur foto/deskripsi bot lewat `/mybots` di BotFather.

## Cara jalan lokal
Prasyarat: Node.js ≥ 18. Tidak perlu nomor telepon.

```bash
cp .env.example .env   # isi TELEGRAM_BOT_TOKEN dari BotFather
npm start
```
Tidak ada `npm install` yang wajib karena tidak ada dependency.
Setelah log `✅ Bot Telegram @... online` muncul:
1. Chat bot kamu di Telegram, kirim `/id`, salin chat ID-nya.
2. Isi `ADMIN_CHAT_ID` di `.env` dengan angka itu (boleh beberapa ID
   dipisah koma). Username tidak diterima sebagai bukti admin.
3. Restart bot (`Ctrl+C` lalu `npm start`), kirim `/start` —
   sekarang kamu admin, pelanggan lain tidak.

Tes logika inti + handler Telegram (tanpa token sungguhan):
```bash
npm test
```

## Cara dapat Gemini API key gratis (opsional)
1. Buka https://aistudio.google.com/apikey, login akun Google.
2. Klik **Create API key**, salin kuncinya.
3. Isi `GEMINI_API_KEY=` di `.env` dengan kunci itu.
   Tanpa key pun bot tetap jalan dengan jawaban katalog/FAQ.

## Deploy ke Altare (gratis)
Altare Always Free memberi 4 GB RAM, 125% CPU, 15 GB disk, 1 server —
lebih dari cukup untuk bot ini. Catatan: ini container, bukan VPS penuh
(tidak ada systemd), dan platformnya masih baru/kadang tidak stabil,
jadi jangan simpan satu-satunya data penting di sana; backup folder
`data/` berkala. Long polling membuat bot tetap jalan tanpa domain.

Panduan langkah demi langkah (termasuk cara revoke token dan menjadikan
diri admin) ada di **[PANDUAN-DEPLOY.md](PANDUAN-DEPLOY.md)**. Ringkasnya:

1. Daftar di https://altare.gg dan selesaikan verifikasi HP di aplikasi
   Altare (syarat paket gratis). Setelah terverifikasi, aplikasi dan
   APK-nya boleh di-uninstall.
2. Di console Altare buka tab **Apps** (bukan Instances — itu berbayar),
   **Create app** → software **Node.js** → region **Singapore Asia
   Pacific** (yang berlabel Plus itu berbayar) → beri nama → Create.
3. Upload isi folder proyek ini ke root app lewat menu **Files**.
   File manager Altare tidak punya tombol extract, jadi ekstrak ZIP di
   komputermu dulu lalu upload isinya (`index.js`, `src/`, dst. langsung
   di root). Pastikan `.env` tidak ikut ter-commit ke GitHub.
4. Di menu **Files** buat file `.env` (New file) berisi `STORE_NAME`,
   `TELEGRAM_BOT_TOKEN`, `ADMIN_CHAT_ID` (kosongkan dulu, isi setelah
   chat `/id` ke bot), dan `GEMINI_API_KEY` bila pakai AI.
   Halaman Startup → Variables hanya untuk variabel bawaan template
   (`MAIN_FILE=index.js` sudah benar), jadi token memang disimpan di
   file `.env`, bukan di sana.
5. Buka **Console**, klik **Start**.
6. Buka log server: harus muncul `✅ Bot Telegram @... online`.
   Chat bot kamu `/start` untuk memastikan. Tidak ada scan QR —
   restart server langsung online lagi selama `.env` tidak terhapus.
7. Satu token hanya boleh di-polling satu proses. Jangan jalankan
   bot yang sama di laptop dan Altare bersamaan (Telegram akan
   membalas error konflik 409).

## Struktur proyek
```
index.js            titik masuk, baca .env
src/telegram.js     Bot API resmi via fetch, long polling, tombol inline
src/logic.js        logika chat pelanggan & admin (bisa diuji tanpa Telegram)
src/store.js        database JSON lokal + data contoh
src/ai.js           tanya-jawab Gemini + fallback FAQ
src/security.js     validasi, rate limit, redaksi log, audit log
SECURITY.md         model ancaman, prinsip KSI, checklist pemilik
test/               unit test (node:test), termasuk mock update Telegram
data/db.json        database runtime (dibuat otomatis, tidak masuk git)
PRD.md              dokumen kebutuhan produk
```

## Batasan
- Belum ada pembayaran online; admin konfirmasi manual (transfer/QRIS/COD).
- Database JSON satu file: cocok skala UMKM/demo, bukan multi-server.
- Satu toko, satu admin (chat ID/username dari `.env`).
- Bot melayani chat pribadi; di grup hanya katalog/menu/detail yang
  menyebut bot (`/katalog@namabot`). Checkout, status, dan perintah
  admin wajib chat pribadi supaya data pelanggan tidak bocor ke grup.

## Deskripsi portofolio (siap pakai)
> **Bot Telegram Asisten UMKM** ([demo live](https://t.me/TokoSonjaya_Bot)) —
> Bot layanan pelanggan 24 jam untuk UMKM berbasis Node.js dan Telegram
> Bot API resmi (long polling, tanpa library pihak ketiga): katalog
> produk dengan tombol inline, keranjang, checkout bertahap dengan kode
> order acak kriptografis, pelacakan status pesanan, panel admin lewat
> chat, dan tanya-jawab AI (Gemini API) dengan fallback rule-based agar
> tetap berjalan gratis tanpa API key. Diperkuat sesuai prinsip
> keamanan sistem informasi: admin allowlist ID numerik, anti-IDOR,
> rate limit, validasi input server-side, anti prompt injection, audit
> log ter-redaksi (detail di SECURITY.md). Database JSON lokal atomik
> tanpa native compile sehingga ringan di-deploy di cloud container
> gratis (Altare, RAM ±50 MB). Logika inti terpisah dari lapisan
> Telegram dan teruji 35 unit test (node:test). Teknologi: Node.js,
> Telegram Bot API, Gemini API, JSON store.
