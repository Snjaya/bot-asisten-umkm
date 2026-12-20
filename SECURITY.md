# Keamanan Bot Telegram Asisten UMKM

Dokumen ini menjelaskan model ancaman, pemetaan prinsip Keamanan Sistem
Informasi (KSI) ke implementasi nyata di kode, checklist operasional
pemilik, dan sisa risiko yang jujur. **Tidak ada sistem yang 100%
anti-hack** — tujuan dokumen + kode ini adalah membuat serangan yang
umum gagal, serangan yang berhasil dampaknya kecil, dan kebocoran
cepat ketahuan serta bisa dipulihkan.

## Model ancaman singkat

Aset yang dilindungi: token bot, API key Gemini, data pesanan
(nama/alamat pelanggan), katalog & stok, ketersediaan bot, kuota AI.

Penyerang yang diasumsikan:

1. **Pelanggan jahil / orang asing di Telegram** — menebak kode order,
   membaca pesanan orang lain (IDOR), spam, menyuntik format/link,
   memanipulasi qty/harga, prompt injection ke AI, callback rekayasa.
2. **Penyamar admin** — memakai username mirip/sama dengan pemilik,
   perintah admin dari grup, menebak ID admin.
3. **Pencuri token/key** — token bocor dari screenshot, chat, GitHub,
   log, atau akun Altare/Telegram yang diambil alih.
4. **Kegagalan sistem** — file database korup, crash saat menulis,
   update Telegram terkirim ulang (replay), dua checkout bersamaan.

Di luar cakupan: keamanan server Telegram/Google/Altare itu sendiri,
keamanan HP/akun pemilik (mitigasinya ada di checklist), dan serangan
skala besar (DDoS ke platform, bukan ke bot ini — bot tidak membuka
port apa pun karena long polling).

## Pemetaan prinsip KSI → implementasi

### CIA Triad
- **Confidentiality (kerahasiaan):** status pesanan hanya untuk pemilik
  pesanan/admin; pesanan orang lain dijawab sama seperti kode tidak ada
  (anti IDOR + anti enumerasi). Perintah admin & checkout hanya di chat
  pribadi. Token/API key hanya dari `.env`, tidak pernah di-log,
  dikirim ke pengguna, atau masuk prompt AI; log ter-redaksi otomatis.
  File database mode `0600`, folder `0700`. Log audit tidak mencatat
  isi pesan/nama/alamat; ID pengguna di-hash.
- **Integrity (integritas):** harga/nama/total selalu dihitung server
  dari katalog, bukan dari klien. Validasi integer ketat untuk ID,
  qty, harga, stok (anti negatif/pecahan/overflow). Validasi skema
  penuh saat database dimuat; total pesanan dihitung ulang. Tulis
  database atomik (tmp + fsync + rename) + backup `.bak`; file korup
  dikarantina, bukan ditimpa diam-diam. Kode order acak kriptografis
  (`crypto.randomInt`, 32⁸ kombinasi), bukan berurutan.
- **Availability (ketersediaan):** rate limit per pengguna per kategori
  (umum 30/menit, AI 5/menit, cek status 10/menit, checkout 3 pesanan/
  10 menit, admin 30/menit); pelanggar yang sudah diperingatkan tidak
  dibalas lagi (anti amplifikasi spam). Batas panjang pesan, keranjang,
  katalog, dan jawaban AI. Timeout semua panggilan jaringan. Backoff
  polling. Nol dependency = permukaan serangan supply-chain minimal.

### Least Privilege (hak akses minimum)
- Admin hanya ID numerik di allowlist `ADMIN_CHAT_ID` (boleh beberapa,
  dipisah koma). Username **tidak** diterima sebagai identitas karena
  bisa diganti lalu dipakai orang lain. Allowlist kosong = tidak ada
  admin sama sekali.
- Pelanggan hanya bisa mengakses keranjang/pesanannya sendiri.
- Klien Bot API hanya mengizinkan 5 metode yang dipakai bot
  (allowlist), bukan metode apa pun.
- Parser `.env` hanya menerima kunci yang dikenal; tidak bisa
  menyuntik variabel lingkungan lain.
- AI tidak diberi akses apa pun: hanya teks katalog + pertanyaan,
  tanpa token, key, atau data pesanan.

### Defense in Depth (pertahanan berlapis)
Lapisan Telegram (saring bot/editan/pesan lama/grup, dedupe update,
serialisasi per pengguna) → lapisan logika (otorisasi, validasi,
rate limit, sesi terikat + kedaluwarsa) → lapisan store (validasi
skema, object tanpa prototipe anti prototype-pollution, harga dari
server, tulis atomik) → lapisan AI (instruksi sistem terpisah, data
berpenanda, key via header, jawaban dibersihkan dari URL/markup).
Satu lapisan jebol tidak langsung membuka semuanya. Contoh: walau
kode order bocor, status tetap hanya untuk pemiliknya; walau AI
terbujuk prompt injection, jawabannya tidak bisa memuat link dan
harga tetap dari katalog server.

### Fail Secure / Deny by Default
- Token kosong/placeholder/format salah → bot menolak jalan.
- `ADMIN_CHAT_ID` kosong → jalan tanpa admin + peringatan, bukan
  "semua orang jadi admin".
- Update selain `message`/`callback_query`, pengirim bot, callback
  tidak dikenal, identitas bukan ID numerik → diabaikan.
- Input tidak valid → ditolak dengan pesan format, bukan ditebak/
  dibulatkan diam-diam.
- AI gagal/timeout → jawaban FAQ, bukan error bocor ke pengguna.
- Error tak terduga → pesan generik ke pengguna, detail ter-redaksi
  hanya di log.

### Autentikasi & Otorisasi
Autentikasi pengguna diserahkan ke Telegram (ID pengguna tidak bisa
dipalsukan lewat Bot API). Otorisasi di bot: peran pelanggan vs admin
(allowlist ID), kepemilikan pesanan, chat pribadi untuk data sensitif,
sesi checkout terikat pengguna+chat dan kedaluwarsa 10 menit.

### Validasi Input & Output
Semua input diperlakukan tidak tepercaya: panjang dibatasi, karakter
kontrol dibuang, markup (`* _ \``) dibersihkan dari nama/alamat/
produk supaya tidak bisa menyuntik format; output ke Telegram
di-escape HTML dan pratinjau tautan dimatikan. Tidak ada `eval`,
`exec`, shell, atau URL dari input pengguna (anti SSRF): jaringan
hanya HTTPS ke `api.telegram.org` dan `generativelanguage.googleapis.com`
dengan endpoint tetap, nama model Gemini divalidasi regex.

### Audit Logging
Peristiwa penting dicatat satu baris JSON berawalan `[audit]`:
`bot_started`, `admin_action`, `admin_denied`, `order_created`,
`rate_limited`, `update_error`. Isinya waktu, jenis peristiwa, dan
hash ID pelaku — tanpa isi pesan/data pribadi/rahasia. Di Altare,
log ini terlihat di console server; periksa bila ada aktivitas aneh
(mis. banyak `admin_denied`).

### Secure Defaults
Tanpa konfigurasi pun bot aman: tanpa admin, tanpa AI, tanpa port
terbuka, pending update lama dibuang saat restart (anti replay),
pesan lebih dari 10 menit diabaikan, `.env` dan `data/` masuk
`.gitignore`.

## Checklist operasional pemilik (Son)

1. **Aktifkan 2FA Telegram** (Settings → Privacy and Security →
   Two-Step Verification) dan kunci layar HP. Akun Telegram pemilik
   = kunci ke BotFather = kunci ke token.
2. **Jangan pernah kirim token/API key ke chat** (termasuk ke AI),
   screenshot, atau commit ke GitHub. Token hanya hidup di `.env`
   di server. ZIP proyek ini tidak berisi `.env`.
3. **Kalau token diduga bocor:** @BotFather → `/mybots` → bot kamu →
   API Token → **Revoke current token**, lalu ganti `TELEGRAM_BOT_TOKEN`
   di `.env` server dan restart. Token lama langsung mati. Hal yang
   sama untuk Gemini key: hapus/buat baru di AI Studio.
4. **Amankan akun Altare:** password kuat unik + 2FA bila tersedia,
   karena siapa pun yang masuk console bisa membaca `.env`.
5. **Isi `ADMIN_CHAT_ID`** dengan ID numerikmu (ketik `/id` ke bot).
   Jangan beri ID orang lain kecuali memang admin toko.
6. **Backup `data/db.json`** berkala ke tempat lain (Altare gratis
   bisa tidak stabil). File ini berisi nama/alamat pelanggan —
   simpan di tempat pribadi, jangan dibagikan.
7. **Update Node.js** di server secara berkala; jalankan `npm test`
   setelah mengubah kode.
8. **Pantau log** sesekali: banyak `[audit] admin_denied` atau
   `rate_limited` = ada yang mencoba-coba.
9. Satu token hanya untuk satu proses bot. Jangan jalankan bot yang
   sama di laptop dan Altare bersamaan (error 409, dan memperbesar
   permukaan bocornya token).
10. Data pelanggan seperlunya saja: hapus pesanan lama dari
    `data/db.json` bila sudah tidak dibutuhkan (minimisasi data).

## Sisa risiko (jujur)

- **Token bocor = bot diambil alih** sampai di-revoke. Kode tidak bisa
  mencegah ini; checklist di atas yang mencegah.
- **Database JSON tidak terenkripsi** di disk server. Siapa pun yang
  menguasai server/akun Altare bisa membacanya. Untuk skala UMKM/demo
  ini diterima; naik kelas = database terenkripsi + akses terbatas.
- **Spam dari banyak akun** (Sybil) hanya diredam rate limit per akun,
  tidak hilang total. Stok bisa habis oleh pesanan palsu yang sah
  bentuknya — admin tetap perlu konfirmasi pembayaran manual sebelum
  kirim barang (memang alurnya begitu).
- **AI bisa tetap menjawab keliru** meski prompt injection diredam;
  harga resmi selalu yang di katalog/checkout, bukan kata AI.
- **Telegram & Altare adalah pihak ketiga**: ketersediaan dan
  keamanan platform mereka di luar kendali bot ini.
- Belum ada pembayaran online, enkripsi ujung-ke-ujung di luar
  Telegram, atau deteksi anomali otomatis.

## Menguji keamanan

```bash
npm test   # termasuk test/security.test.js
```

Tes keamanan mencakup: penolakan admin tanpa izin/allowlist kosong/
di grup, IDOR status pesanan, rate limit, qty/ID/harga/stok tidak
valid, injeksi markup, prototype pollution, duplikat/replay update,
callback rekayasa, pesan bot/editan/lama/grup, sesi kedaluwarsa &
berpindah chat, race stok, harga dari server, pemulihan database
korup, prompt injection AI, dan redaksi token di log.
