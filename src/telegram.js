'use strict';
// Koneksi Telegram Bot API resmi via fetch bawaan Node (tanpa library).
// Alasan tanpa library: nol dependency = tidak ada risiko versi/native
// compile di container Altare, dan API Telegram cukup sederhana.
// Mode long polling: bot yang menarik update, jadi tidak butuh domain,
// HTTPS, atau port terbuka — cocok untuk container tanpa systemd.
//
// Keamanan lapisan ini:
// - hanya update message/callback_query dari manusia (bukan bot, bukan
//   editan/channel), update duplikat & pesan lama ditolak (anti replay),
// - identitas = ID pengguna, admin hanya allowlist ID numerik di chat
//   pribadi (username TIDAK dipakai: bisa diganti/diambil alih),
// - di grup hanya katalog/menu/detail; checkout/status/admin diarahkan
//   ke chat pribadi supaya data pribadi tidak terlihat anggota grup,
// - pemrosesan per pengguna diserialisasi (anti race),
// - error ke pengguna generik, log ter-redaksi (token tidak pernah ter-log),
// - semua panggilan jaringan HTTPS ke endpoint tetap + timeout.
const { handleMessage, buttonsFor, commandFromCallback, normalizeCommand } = require('./logic');
const {
  LIMITS, isValidTelegramId, parseAdminIds, isDuplicateUpdate,
  enqueueForUser, redactSecrets, audit,
} = require('./security');

// Logika inti menulis *tebal*. Telegram memakai parse_mode HTML, jadi
// escape dulu (<, >, &) lalu ubah *...* menjadi <b>...</b>. Teks dari
// pengguna sudah dibersihkan dari * di lapisan logika/store, jadi tidak
// bisa menyuntik format/link HTML.
function toTelegramHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
}

function toInlineKeyboard(rows) {
  if (!rows || rows.length === 0) return undefined;
  return {
    inline_keyboard: rows.slice(0, 50).map((row) =>
      row.map((b) => ({ text: String(b.text).slice(0, 60), callback_data: b.data })),
    ),
  };
}

const ALLOWED_METHODS = new Set([
  'getMe', 'deleteWebhook', 'getUpdates', 'sendMessage', 'answerCallbackQuery',
]);

// Klien Bot API minimal. fetchFn bisa diganti saat tes.
function makeApi(token, fetchFn = globalThis.fetch) {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi.');
  if (typeof fetchFn !== 'function') throw new Error('Node.js >= 18 dibutuhkan (fetch bawaan).');
  async function call(method, payload = {}) {
    if (!ALLOWED_METHODS.has(method)) throw new Error(`Metode Bot API tidak diizinkan: ${method}`);
    const controller = new AbortController();
    const timeoutMs = method === 'getUpdates' ? 40000 : 15000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.ok !== true) {
      const desc = redactSecrets(String((json && json.description) || `HTTP ${res.status}`), [token])
        .slice(0, 200);
      const err = new Error(`Telegram API ${method} gagal: ${desc}`);
      err.status = res.status;
      err.description = desc;
      throw err;
    }
    return json.result;
  }
  return { call };
}

// Admin HANYA dari allowlist ID numerik (ADMIN_CHAT_ID). Username sengaja
// tidak diterima sebagai bukti identitas: username bisa diganti pemiliknya
// lalu dipakai orang lain.
function adminIdsFrom(opts = {}) {
  if (opts.adminIds instanceof Set) return opts.adminIds;
  return parseAdminIds(opts.adminChatId || '');
}

function isAdminUser(from, opts = {}) {
  if (!from || from.is_bot) return false;
  if (!isValidTelegramId(from.id)) return false;
  return adminIdsFrom(opts).has(String(from.id));
}

async function sendText(api, chatId, text, replyMarkup) {
  await api.call('sendMessage', {
    chat_id: chatId,
    text: toTelegramHtml(String(text).slice(0, LIMITS.telegramMessageChars)),
    parse_mode: 'HTML',
    // Matikan pratinjau tautan: teks apa pun tidak memicu fetch URL.
    link_preview_options: { is_disabled: true },
    reply_markup: replyMarkup,
  });
}

async function replyWithButtons(store, chatId, from, commandText, opts, api, isPrivateChat) {
  const isAdmin = isPrivateChat && isAdminUser(from, opts);
  const reply = await handleMessage(store, String(from.id), commandText, {
    ...opts,
    isAdmin,
    isPrivateChat,
    chatId,
  });
  if (!reply) return;
  await sendText(
    api,
    chatId,
    reply,
    toInlineKeyboard(buttonsFor(store, String(from.id), commandText)),
  );
}

function isStale(dateSec, nowMs = Date.now()) {
  if (typeof dateSec !== 'number' || !Number.isFinite(dateSec)) return false;
  return nowMs / 1000 - dateSec > LIMITS.staleMessageSec;
}

function validChat(chat) {
  return chat && Number.isSafeInteger(chat.id) && chat.id !== 0 &&
    ['private', 'group', 'supergroup', 'channel'].includes(chat.type);
}

function validSender(from) {
  return from && !from.is_bot && isValidTelegramId(from.id);
}

const GROUP_ALLOWED = /^(menu|start|katalog|produk|detail(?:\s|$)|1$)/;

// Proses satu update Telegram. api = {call} dari makeApi (atau mock saat tes).
async function handleUpdate(store, update, opts = {}, api) {
  if (!update || typeof update !== 'object') return;
  // Anti replay/duplikat: update_id yang sama tidak diproses dua kali
  // (mis. Telegram mengirim ulang setelah koneksi putus).
  if (isDuplicateUpdate(store, update.update_id)) return;

  try {
    if (update.callback_query) {
      const cq = update.callback_query;
      const msg = cq.message;
      if (!validSender(cq.from) || !msg || !validChat(msg.chat)) return;
      if (isStale(msg.date)) return;
      await api.call('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
      const command = commandFromCallback(cq.data);
      if (!command) return; // callback tidak dikenal/rekayasa: abaikan
      const isPrivateChat = msg.chat.type === 'private';
      await enqueueForUser(store, String(cq.from.id), async () => {
        if (!isPrivateChat && !GROUP_ALLOWED.test(command)) {
          await sendText(api, msg.chat.id, 'Untuk keranjang/checkout/status, chat bot ini secara pribadi ya.');
          return;
        }
        await replyWithButtons(store, msg.chat.id, cq.from, command, opts, api, isPrivateChat);
      });
      return;
    }

    // Hanya pesan baru. edited_message/channel_post/dll diabaikan
    // (deny by default) supaya editan lama tidak memicu perintah.
    const msg = update.message;
    if (!msg || !validChat(msg.chat) || !validSender(msg.from)) return;
    if (typeof msg.text !== 'string') return;
    if (isStale(msg.date)) return;
    const chatId = msg.chat.id;
    const isPrivateChat = msg.chat.type === 'private';
    const text = msg.text.trim();
    if (!text) return;

    if (!isPrivateChat) {
      // Di grup: hanya perintah slash yang menyebut bot ini, dan hanya
      // perintah publik. Teks bebas & data pribadi tidak dilayani di grup.
      const mention = text.match(/^\/[a-zA-Z0-9_]+@(\S+)/);
      if (!mention) return;
      if (opts.botUsername && mention[1].toLowerCase() !== String(opts.botUsername).toLowerCase()) return;
      const command = normalizeCommand(text).toLowerCase();
      await enqueueForUser(store, String(msg.from.id), async () => {
        if (!GROUP_ALLOWED.test(command)) {
          await sendText(api, chatId, 'Perintah itu hanya bisa di chat pribadi dengan bot.');
          return;
        }
        await replyWithButtons(store, chatId, msg.from, text, opts, api, false);
      });
      return;
    }

    await enqueueForUser(store, String(msg.from.id), async () => {
      // /id: cara mudah pemilik tahu ID untuk diisi ke ADMIN_CHAT_ID.
      // Hanya chat pribadi supaya ID tidak tersebar di grup.
      if (normalizeCommand(text).toLowerCase() === 'id') {
        await sendText(
          api,
          chatId,
          `ID Telegram kamu: *${msg.from.id}*\n\n` +
            'Isi angka ini ke *ADMIN_CHAT_ID* di file .env (boleh beberapa ID dipisah koma), ' +
            'lalu restart bot untuk jadi admin. Jangan bagikan token bot ke siapa pun.',
        );
        return;
      }
      await replyWithButtons(store, chatId, msg.from, text, opts, api, true);
    });
  } catch (err) {
    // Error ke pengguna generik (tanpa stack trace/detail internal),
    // detail hanya ke log dan sudah ter-redaksi.
    console.error('Gagal memproses update:', redactSecrets(err && err.message, [opts.token]));
    audit('update_error', {});
    const chatId = (update.message && update.message.chat && update.message.chat.id) ||
      (update.callback_query && update.callback_query.message &&
        update.callback_query.message.chat && update.callback_query.message.chat.id);
    if (chatId) {
      await sendText(api, chatId, 'Maaf, terjadi kesalahan. Coba lagi sebentar lagi ya.')
        .catch(() => {});
    }
  }
}

// Long polling. Mengembalikan {stop, me, done}. Berhenti dengan error jelas
// bila token salah (401) supaya tidak retry tanpa akhir.
async function startBot(store, opts = {}) {
  const api = opts.api || makeApi(opts.token, opts.fetchFn);
  const me = await api.call('getMe');
  const runtimeOpts = { ...opts, botUsername: me.username };
  // Long polling bentrok dengan webhook; pastikan webhook mati.
  // drop_pending_updates: perintah lama yang menumpuk saat bot mati
  // dibuang, bukan dieksekusi saat bot hidup lagi (anti replay).
  await api.call('deleteWebhook', { drop_pending_updates: true }).catch(() => {});
  console.log(`✅ Bot Telegram @${me.username} online (long polling).`);
  audit('bot_started', { admins: adminIdsFrom(opts).size, ai: Boolean(opts.geminiApiKey) });

  let offset = 0;
  let stopped = false;
  let failures = 0;

  const loop = (async () => {
    while (!stopped) {
      try {
        const updates = await api.call('getUpdates', {
          offset,
          timeout: 30,
          allowed_updates: ['message', 'callback_query'],
        });
        failures = 0;
        if (!Array.isArray(updates)) continue;
        for (const update of updates) {
          if (update && Number.isSafeInteger(update.update_id)) {
            offset = Math.max(offset, update.update_id + 1);
          }
          await handleUpdate(store, update, runtimeOpts, api);
        }
      } catch (err) {
        if (stopped) break;
        if (err.status === 401) {
          console.error('Token Telegram ditolak (401). Periksa TELEGRAM_BOT_TOKEN dari @BotFather.');
          throw err;
        }
        failures += 1;
        const waitMs = Math.min(30000, 1000 * 2 ** Math.min(failures, 5));
        const hint = err.status === 409
          ? ' (409: token yang sama sedang di-polling proses lain — matikan salah satu)'
          : '';
        console.error(`Polling gagal (${redactSecrets(err.message, [opts.token])})${hint}, coba lagi dalam ${waitMs / 1000} detik.`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  })();
  // Cegah unhandled rejection bila pemanggil hanya memakai stop().
  loop.catch(() => {});

  return {
    me,
    done: loop,
    stop() {
      stopped = true;
    },
  };
}

module.exports = { startBot, handleUpdate, makeApi, isAdminUser, toTelegramHtml, toInlineKeyboard };
