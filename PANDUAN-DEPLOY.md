# Panduan Deploy Bot Telegram Asisten UMKM

Panduan ini membawa bot dari nol sampai online 24 jam di Altare (gratis):
buat bot di BotFather → upload kode → isi `.env` → start → jadikan diri
admin → tes. Ikuti urut, jangan lompat.

> ⚠️ Aturan keamanan selama panduan ini:
> - Token bot = kunci bot. Jangan kirim ke chat mana pun (termasuk ke
>   Gundam96), jangan screenshot, jangan commit ke GitHub.
> - Aktifkan verifikasi dua langkah Telegram: Pengaturan → Privasi dan
>   Keamanan → Verifikasi Dua Langkah.
> - Satu token hanya boleh jalan di satu tempat. Jangan jalankan bot yang
>   sama di laptop dan Altare bersamaan.

---

## Tahap 1 — Buat bot di BotFather (±2 menit)

Tujuan: dapat token bot dan username bot.

1. Buka Telegram, cari **@BotFather** (yang ada centang biru), tekan
   **Start**.
2. Kirim perintah:
   ```
   /newbot
   ```
3. BotFather tanya nama bot. Isi nama tampilan, bebas, contoh:
   ```
   Toko Berkah Jaya
   ```
4. BotFather tanya username. Harus unik dan berakhiran `bot`, contoh:
   ```
   tokoberkahjaya_bot
   ```
   Kalau dijawab "Sorry, this username is already taken", coba variasi
   lain, misalnya `tokoberkahjaya2_bot` atau `berkahjaya_store_bot`.
5. BotFather membalas dengan token berbentuk `123456789:AAE...`.
   Salin dan simpan sementara di tempat aman (mis. catatan terkunci).
   Token ini akan ditempel di Tahap 3, setelah itu hapus dari catatan
   sementara.

Hasil yang diharapkan: kamu punya **username bot** (mis.
`@tokoberkahjaya_bot`) dan **token**.

Kalau error: BotFather tidak membalas → pastikan yang kamu chat benar
@BotFather centang biru, bukan akun peniru. Akun peniru yang meminta
token/kode = penipuan, abaikan dan laporkan.

---

## Tahap 2 — Buat app Node.js di Altare dan upload kode (±10 menit)

Tujuan: kode bot ada di Altare, siap dijalankan. Jalur gratisnya adalah
tab **Apps**, bukan Instances (Instances berbayar per bulan dari Funds).

1. Buka https://altare.gg lalu masuk ke console
   (https://console.altare.gg). Daftar/login dengan Google atau email,
   pakai kata sandi unik yang tidak dipakai di tempat lain.
2. Selesaikan **verifikasi HP** yang diminta Altare untuk paket gratis
   (Always Free: 4 GiB RAM, CPU 125%, disk 15 GiB, 1 app slot) lewat
   aplikasi resmi Altare. Izin "install aplikasi lain" tidak diperlukan
   untuk verifikasi — tolak saja. Setelah terverifikasi dan ter-link,
   aplikasi/APK-nya boleh di-uninstall. Jangan klik Purchase Plans /
   Buy Bolts, itu jalur berbayar.
3. Di console buka tab **Apps** → **Create app** → software **Node.js**
   → region **Singapore Asia Pacific** (yang berlabel **Plus** itu
   berbayar) → beri nama, mis. `bot-asisten-umkm` → periksa halaman
   review tidak ada harga/Funds/Plus → **Create app**.
4. Tunggu instalasi selesai (status Stopped itu normal, kode belum
   diupload). Catatan: log instalasi bisa menampilkan peringatan
   `EBADENGINE` soal versi Node — abaikan selama berakhir
   "Installation completed successfully"; bot ini cukup Node ≥ 18.
5. Siapkan kode: ekstrak ZIP proyek di laptop. Hasilnya file
   `index.js`, `package.json`, `.env.example`, folder `src/`, `test/`,
   dll.
6. Di console Altare buka menu **Files**, lalu upload **isi** folder
   proyek (semua file dan folder di dalamnya), BUKAN folder luarnya.
   File manager Altare **tidak punya tombol extract**, jadi jangan
   upload ZIP mentah — ekstrak dulu di laptop, baru upload isinya.

Hasil yang diharapkan: di root Files terlihat langsung `index.js`,
`package.json`, `.env.example`, dan folder `src/` (tidak terbungkus
folder proyek lagi).

Kalau error:
- `index.js` ada di dalam subfolder → app tidak akan menemukan file
  utama. Pindahkan semua isi subfolder ke root.
- Upload gagal/terputus → ulangi per file; total proyek hanya ±50 KB.

---

## Tahap 3 — Buat file `.env` (±3 menit)

Tujuan: bot tahu tokennya dan nama tokonya. File ini rahasia.

1. Di menu **Files** Altare (root app), buat file baru (New file)
   bernama persis:
   ```
   .env
   ```
2. Isi dengan template lengkap ini, ganti dua baris yang ditandai:

   ```env
   STORE_NAME=Toko Berkah Jaya
   TELEGRAM_BOT_TOKEN=GANTI_DENGAN_TOKEN_DARI_BOTFATHER
   ADMIN_CHAT_ID=
   GEMINI_API_KEY=
   GEMINI_MODEL=gemini-2.0-flash
   ```

   - `STORE_NAME` — ganti dengan nama tokomu.
   - `TELEGRAM_BOT_TOKEN` — tempel token dari Tahap 1, tanpa spasi,
     tanpa tanda kutip.
   - `ADMIN_CHAT_ID` — biarkan kosong dulu, diisi di Tahap 5.
   - `GEMINI_API_KEY` — biarkan kosong dulu; AI bisa ditambah nanti
     (Tahap 7, opsional). Tanpa key bot tetap menjawab dari katalog/FAQ.
3. Simpan file.

Hasil yang diharapkan: file `.env` ada di root server sejajar
`index.js`.

Catatan: halaman **Startup → Variables** Altare hanya berisi variabel
bawaan template dan tidak bisa menambah variabel sendiri, jadi token
memang disimpan di file `.env` ini, bukan di sana. Pastikan
`MAIN_FILE=index.js` di Startup (sudah benar secara bawaan).

---

## Tahap 4 — Start server (±1 menit)

Tujuan: bot online dan membalas chat.

1. Di console Altare buka menu **Console**. Startup command bawaannya
   sudah menjalankan `node` pada `MAIN_FILE` (`index.js`), tidak perlu
   diubah.
2. Tekan **Start** (atau Restart bila sudah jalan).
3. Tunggu di log Console sampai muncul baris:
   ```
   ✅ Bot Telegram @tokoberkahjaya_bot online
   ```
4. Di Telegram, cari username botmu, tekan **Start**, kirim:
   ```
   /start
   ```

Hasil yang diharapkan: bot membalas sapaan toko + tombol
🛍️ Katalog, 🧺 Keranjang, 📦 Cek status.

Kalau error, baca log console dulu, cocokkan dengan tabel masalah di
bawah. Yang paling sering: token masih placeholder (bot sengaja menolak
jalan), atau file utama tidak ketemu karena kode masih di subfolder.

---

## Tahap 5 — Jadikan dirimu admin (±2 menit)

Tujuan: hanya kamu yang bisa mengelola produk dan pesanan.

1. Chat botmu, kirim:
   ```
   /id
   ```
   Bot membalas ID numerik Telegram kamu, contoh `123456789`.
2. Buka `.env` di menu **Files** Altare, isi baris admin dengan angka itu:
   ```env
   ADMIN_CHAT_ID=123456789
   ```
   (angka contoh — pakai angkamu sendiri; boleh beberapa ID dipisah
   koma, mis. `111111,222222`.)
3. Simpan, lalu **Restart** server di console Altare.
4. Setelah log online muncul lagi, chat bot:
   ```
   /admin
   ```

Hasil yang diharapkan: menu admin muncul (kelola produk, lihat pesanan,
ubah status). Akun Telegram lain yang mengetik `/admin` akan ditolak —
itu memang desain keamanannya (admin dikenali dari ID numerik, bukan
username, dan hanya di chat pribadi).

Kalau error: `/admin` tetap ditolak → cek `ADMIN_CHAT_ID` tidak ada
spasi/tanda kutip, angkanya sama persis dengan balasan `/id`, dan server
sudah di-restart setelah `.env` diubah.

---

## Tahap 6 — Tes alur lengkap (±5 menit)

Tujuan: pastikan bot siap didemokan untuk portofolio. Lakukan sebagai
pelanggan biasa:

1. `/start` → tekan **🛍️ Katalog** → produk contoh tampil dengan harga
   Rp dan stok.
2. Tekan satu produk → **➕ Tambah ke keranjang** → total tampil benar.
3. Tekan **✅ Checkout** → isi nama penerima → isi alamat → bot memberi
   kode pesanan acak, contoh `ORD-AB12CD34`.
4. Cek status:
   ```
   /status ORD-AB12CD34
   ```
   (pakai kode pesananmu sendiri) → status `baru` tampil.
5. Sebagai admin: `/admin` → lihat pesanan → ubah status jadi
   `diproses`. Cek lagi `/status` sebagai pelanggan → status berubah.
6. Tes tanya bebas, contoh kirim:
   ```
   ada keripik?
   ```
   Bot menjawab dari katalog/FAQ (atau AI bila key sudah diisi).
7. (Opsional tapi bagus) Minta teman/akun kedua mengetik `/admin` dan
   `/status <kode pesananmu>` — keduanya harus ditolak. Ini bukti
   anti-IDOR dan least privilege untuk bahan cerita wawancara.

Hasil yang diharapkan: semua langkah jalan tanpa error, stok produk
berkurang setelah checkout.

---

## Tahap 7 — (Opsional) Aktifkan AI Gemini gratis

Tujuan: tanya bebas dijawab AI, bukan hanya FAQ. Lewati tahap ini pun
bot tetap berfungsi penuh.

1. Buka https://aistudio.google.com/apikey, login akun Google.
2. Klik **Create API key**, salin kuncinya. Ini juga rahasia, perlakukan
   sama seperti token.
3. Isi di `.env` server:
   ```env
   GEMINI_API_KEY=tempel_key_di_sini
   ```
4. Restart server, lalu tes tanya bebas yang tidak ada di katalog,
   contoh: `toko ini buka jam berapa?`

Kalau error: jawaban tetap gaya FAQ → key salah/kosong atau kuota
habis; bot otomatis fallback ke FAQ, tidak crash. Periksa key lalu
restart lagi.

---

## Tabel masalah umum

| Gejala | Penyebab paling mungkin | Perbaikan |
|---|---|---|
| Log: token placeholder / bot langsung berhenti | `TELEGRAM_BOT_TOKEN` belum diganti | Isi token asli di `.env`, restart |
| Log error 409 Conflict | Bot yang sama jalan di dua tempat (laptop + Altare) | Matikan salah satu; satu token satu proses |
| Bot tidak membalas sama sekali | Server berhenti / belum Start | Cek console Altare, tekan Start, lihat log |
| `Cannot find module` / file utama tidak ketemu | Kode masih di dalam subfolder | Pindahkan isi folder ke root server |
| `/admin` ditolak padahal merasa admin | `ADMIN_CHAT_ID` salah/kosong/belum restart | Samakan dengan balasan `/id`, restart |
| Username bot ditolak BotFather | Sudah dipakai orang | Coba variasi nama lain berakhiran `bot` |
| Jawaban AI tidak muncul | `GEMINI_API_KEY` kosong/salah | Isi key yang benar, restart; atau biarkan FAQ |
| Data produk/pesanan hilang | Server dibuat ulang / folder `data/` terhapus | Pulihkan dari backup `data/db.json` kamu |

## Kebiasaan aman setelah online

- Backup folder `data/` (terutama `data/db.json`) berkala ke laptop —
  Altare gratis dan platformnya masih baru, jangan jadikan satu-satunya
  salinan.
- Token bocor (terkirim ke chat, ter-screenshot, ter-commit)? Segera ke
  @BotFather → `/mybots` → bot kamu → **API Token** → **Revoke current
  token**, lalu ganti token baru di `.env` dan restart.
- Jangan commit `.env` ke GitHub. File `.gitignore` proyek sudah
  mengecualikannya, tapi tetap periksa sebelum push.
- Detail keamanan lengkap ada di `SECURITY.md` dalam proyek ini.
