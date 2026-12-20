'use strict';
const fs = require('fs');
const path = require('path');

// File yang dibuat bot (database) hanya bisa dibaca pemilik proses.
process.umask(0o077);

// Baca .env sederhana tanpa dependency tambahan.
// Hanya kunci yang dikenal yang diterima (allowlist): file .env tidak
// bisa menyuntik variabel lingkungan lain seperti NODE_OPTIONS.
const ALLOWED_ENV_KEYS = new Set([
  'STORE_NAME', 'TELEGRAM_BOT_TOKEN', 'ADMIN_CHAT_ID',
  'GEMINI_API_KEY', 'GEMINI_MODEL',
]);
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!match) continue;
    const key = match[1].toUpperCase();
    if (!ALLOWED_ENV_KEYS.has(key) || key in process.env) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

const { Store } = require('./src/store');
const { startBot } = require('./src/telegram');
const {
  LIMITS, sanitizeText, parseAdminIds, isValidBotToken,
  looksLikePlaceholder, redactSecrets,
} = require('./src/security');

// Fail secure saat startup: token kosong/placeholder/format salah =
// bot menolak jalan, bukan jalan setengah-setengah.
const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
if (!isValidBotToken(token) || looksLikePlaceholder(token)) {
  console.error(
    'TELEGRAM_BOT_TOKEN belum diisi dengan token yang valid.\n' +
      'Buat bot lewat @BotFather di Telegram (chat /newbot), salin tokennya,\n' +
      'lalu isi ke file .env. Lihat README.md bagian "Buat bot di BotFather".\n' +
      'Token adalah rahasia: jangan kirim ke chat/screenshot/GitHub.',
  );
  process.exit(1);
}

const adminIds = parseAdminIds(process.env.ADMIN_CHAT_ID || '');
if (adminIds.size === 0) {
  console.warn(
    'PERINGATAN: ADMIN_CHAT_ID kosong/tidak valid — bot jalan TANPA admin ' +
      '(tidak ada yang bisa mengelola produk/pesanan). Chat bot kamu /id, ' +
      'isi angkanya ke ADMIN_CHAT_ID di .env, lalu restart.',
  );
}

let geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
if (geminiApiKey && looksLikePlaceholder(geminiApiKey)) {
  console.warn('GEMINI_API_KEY masih placeholder — AI dimatikan, bot memakai jawaban FAQ.');
  geminiApiKey = '';
}

const store = new Store(path.join(__dirname, 'data', 'db.json'));

// Error tak terduga: log ter-redaksi lalu keluar (platform me-restart).
// Lebih aman berhenti daripada jalan dalam keadaan tidak konsisten.
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', redactSecrets(err && err.message, [token, geminiApiKey]));
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', redactSecrets(err && err.message, [token, geminiApiKey]));
  process.exit(1);
});

startBot(store, {
  token,
  storeName: sanitizeText(process.env.STORE_NAME, LIMITS.storeNameChars) || 'Toko Berkah Jaya',
  adminIds,
  geminiApiKey,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
})
  .then((bot) => {
    const shutdown = () => {
      console.log('Mematikan bot...');
      bot.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return bot.done;
  })
  .catch((err) => {
    console.error('Bot gagal start:', redactSecrets(err && err.message, [token, geminiApiKey]));
    process.exit(1);
  });
