'use strict';
// Modul keamanan bersama: validasi, sanitasi, rate limit, redaksi log,
// audit log. Prinsip: deny by default, least privilege, defense in depth,
// fail secure. Lihat SECURITY.md untuk pemetaan prinsip KSI -> kode.
const crypto = require('crypto');

const LIMITS = {
  messageChars: 1000, // pesan masuk lebih panjang dari ini ditolak
  nameChars: 60,
  addressChars: 300,
  productNameChars: 80,
  productDescChars: 300,
  storeNameChars: 60,
  aiQuestionChars: 500,
  aiAnswerChars: 1200,
  telegramMessageChars: 4000, // batas Bot API 4096, sisakan margin
  qtyPerItem: 100,
  cartItems: 20,
  priceMax: 1000000000, // Rp1 miliar per produk, jauh di atas kebutuhan UMKM
  stockMax: 100000,
  productsMax: 200,
  sessionTtlMs: 10 * 60 * 1000, // sesi checkout kedaluwarsa 10 menit
  staleMessageSec: 10 * 60, // update lebih lama dari ini diabaikan (anti replay)
};

// ID Telegram: bilangan bulat positif. String digit saja, tanpa tanda,
// tanpa spasi, dalam rentang aman JS.
function isValidTelegramId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  if (typeof value !== 'string') return false;
  if (!/^[1-9]\d{0,15}$/.test(value)) return false;
  return Number.isSafeInteger(Number(value));
}

// ADMIN_CHAT_ID boleh berisi beberapa ID dipisah koma. Entri tidak valid
// dibuang (deny by default); kosong = tidak ada admin sama sekali.
function parseAdminIds(raw) {
  const ids = new Set();
  for (const part of String(raw || '').split(',')) {
    const id = part.trim();
    if (isValidTelegramId(id)) ids.add(id);
  }
  return ids;
}

// Token BotFather: "<angka>:<35 karakter base64url-ish>". Placeholder dari
// .env.example dan token asal-asalan ditolak saat startup (fail secure).
function isValidBotToken(token) {
  return typeof token === 'string' && /^\d{5,16}:[A-Za-z0-9_-]{30,}$/.test(token.trim());
}

function looksLikePlaceholder(value) {
  const v = String(value || '').trim().toLowerCase();
  return !v || v.includes('ganti') || v.includes('isi_') || v.includes('contoh') ||
    v.includes('placeholder') || v.includes('xxx') || v === 'token';
}

// Bersihkan teks dari pengguna/admin sebelum disimpan/ditampilkan:
// buang karakter kontrol, ratakan whitespace, dan buang karakter markup
// (* _ ` ~) supaya tidak bisa menyuntik format tebal/link ke balasan bot.
function sanitizeText(value, maxChars) {
  const cleaned = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxChars);
}

// Integer ketat: hanya digit (boleh pemisah ribuan . atau , untuk harga),
// tanpa tanda minus, tanpa desimal, dalam rentang [min, max].
// Mengembalikan null bila tidak valid — pemanggil menolak, bukan menebak.
function parseBoundedInt(raw, { min = 0, max = Number.MAX_SAFE_INTEGER, thousandSep = false } = {}) {
  let s = String(raw ?? '').trim();
  if (thousandSep) {
    if (!/^\d+$/.test(s) && !/^\d{1,3}([.,]\d{3})+$/.test(s)) return null;
    s = s.replace(/[.,]/g, '');
  } else if (!/^\d+$/.test(s)) {
    return null;
  }
  if (s.length > 15) return null; // anti overflow sebelum Number()
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

// Rate limiter sliding-window per kunci (biasanya "<kategori>:<userId>").
// Peta dibatasi ukurannya supaya penyerang dengan banyak akun tidak bisa
// membuat memori bengkak (evict entri tertua).
class RateLimiter {
  constructor(maxKeys = 5000) {
    this.hits = new Map();
    this.maxKeys = maxKeys;
  }

  // Catat satu percobaan. Mengembalikan {allowed, firstViolation}.
  check(key, limit, windowMs, now = Date.now()) {
    let arr = this.hits.get(key);
    if (!arr) {
      if (this.hits.size >= this.maxKeys) {
        const oldest = this.hits.keys().next().value;
        this.hits.delete(oldest);
      }
      arr = [];
      this.hits.set(key, arr);
    }
    while (arr.length && now - arr[0] >= windowMs) arr.shift();
    arr.push(now);
    const allowed = arr.length <= limit;
    return { allowed, firstViolation: arr.length === limit + 1 };
  }
}

// State keamanan per instance store (rate limit, dedupe update, antrean
// per pengguna). WeakMap: store baru (mis. di tes) = state bersih.
const states = new WeakMap();
function securityState(store) {
  let state = states.get(store);
  if (!state) {
    state = {
      limiter: new RateLimiter(),
      seenUpdates: new Set(),
      queues: new Map(),
    };
    states.set(store, state);
  }
  return state;
}

// Anti replay/duplikat: update_id yang sudah diproses ditolak.
// Set dibatasi 2000 entri terakhir.
function isDuplicateUpdate(store, updateId) {
  if (!Number.isSafeInteger(updateId)) return true; // bentuk tidak valid = tolak
  const { seenUpdates } = securityState(store);
  if (seenUpdates.has(updateId)) return true;
  seenUpdates.add(updateId);
  if (seenUpdates.size > 2000) {
    seenUpdates.delete(seenUpdates.values().next().value);
  }
  return false;
}

// Serialisasi pemrosesan per pengguna: dua pesan dari orang yang sama
// tidak pernah jalan bersamaan (anti race sesi checkout/keranjang).
function enqueueForUser(store, userKey, fn) {
  const { queues } = securityState(store);
  const prev = queues.get(userKey) || Promise.resolve();
  const run = prev.then(fn, fn);
  // Simpan versi yang tidak pernah reject supaya antrean tidak macet.
  const tail = run.catch(() => {});
  queues.set(userKey, tail);
  tail.then(() => {
    if (queues.get(userKey) === tail) queues.delete(userKey);
  });
  return run;
}

// Redaksi rahasia dari teks log/error: token bot, API key Gemini,
// dan parameter key=... tidak boleh pernah masuk log.
function redactSecrets(text, extraSecrets = []) {
  let out = String(text ?? '');
  for (const secret of extraSecrets) {
    if (secret && String(secret).length >= 8) out = out.split(String(secret)).join('[REDACTED]');
  }
  return out
    .replace(/\d{5,16}:[A-Za-z0-9_-]{20,}/g, '[REDACTED-TOKEN]')
    .replace(/\bAIza[A-Za-z0-9_-]{10,}\b/g, '[REDACTED-KEY]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
}

// Hash pendek ID pengguna untuk log: cukup untuk menelusuri pola serangan
// tanpa menyimpan identitas asli di log (minimisasi data pribadi).
function hashActor(userId) {
  return crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 12);
}

// Audit log terstruktur (satu baris JSON) ke stdout/console Altare.
// TIDAK pernah mencatat isi pesan, nama, alamat, token, atau API key.
function audit(event, fields = {}) {
  const { actor, ...rest } = fields;
  const entry = { ts: new Date().toISOString(), event, ...rest };
  if (actor !== undefined) entry.actor = hashActor(actor);
  try {
    console.log('[audit] ' + redactSecrets(JSON.stringify(entry)));
  } catch {
    // Audit tidak boleh menjatuhkan bot.
  }
}

module.exports = {
  LIMITS,
  isValidTelegramId,
  parseAdminIds,
  isValidBotToken,
  looksLikePlaceholder,
  sanitizeText,
  parseBoundedInt,
  RateLimiter,
  securityState,
  isDuplicateUpdate,
  enqueueForUser,
  redactSecrets,
  hashActor,
  audit,
};
