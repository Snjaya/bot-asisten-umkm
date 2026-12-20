'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { handleUpdate, makeApi, isAdminUser, toTelegramHtml } = require('../src/telegram');
const { normalizeCommand, commandFromCallback } = require('../src/logic');

const OPTS = { storeName: 'Toko Berkah Jaya', adminChatId: '111111', botUsername: 'tokoberkahbot' };

function mockApi() {
  const calls = [];
  return {
    calls,
    async call(method, payload) {
      calls.push({ method, payload });
      return true;
    },
    sent() {
      return calls.filter((c) => c.method === 'sendMessage').map((c) => c.payload);
    },
  };
}

let nextUpdateId = 1;
function messageUpdate(text, from = { id: 222222, username: 'budi' }, chat) {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: nextUpdateId,
      date: Math.floor(Date.now() / 1000),
      chat: chat || { id: from.id, type: 'private' },
      from,
      text,
    },
  };
}

function callbackUpdate(data, from = { id: 222222, username: 'budi' }, chat) {
  return {
    update_id: nextUpdateId++,
    callback_query: {
      id: 'cb' + nextUpdateId,
      from,
      data,
      message: {
        message_id: 5,
        date: Math.floor(Date.now() / 1000),
        chat: chat || { id: from.id, type: 'private' },
      },
    },
  };
}

test('/start membalas menu dengan tombol inline', async () => {
  const store = new Store(null);
  const api = mockApi();
  await handleUpdate(store, messageUpdate('/start'), OPTS, api);
  const [sent] = api.sent();
  assert.match(sent.text, /Toko Berkah Jaya/);
  assert.equal(sent.parse_mode, 'HTML');
  const buttons = sent.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.callback_data === 'katalog'));
  assert.ok(buttons.some((b) => b.callback_data === 'keranjang'));
});

test('perintah slash dengan @namabot dinormalisasi', () => {
  assert.equal(normalizeCommand('/katalog@TokoBerkahBot'), 'katalog');
  assert.equal(normalizeCommand('/status ORD-AB12CD34'), 'status ORD-AB12CD34');
  assert.equal(normalizeCommand('halo'), 'halo');
  assert.equal(commandFromCallback('tambah:3'), 'tambah 3 1');
  assert.equal(commandFromCallback('ngawur'), '');
});

test('tombol katalog -> detail -> tambah masuk keranjang', async () => {
  const store = new Store(null);
  const api = mockApi();
  await handleUpdate(store, callbackUpdate('katalog'), OPTS, api);
  let sent = api.sent().at(-1);
  assert.match(sent.text, /Keripik Singkong/);
  assert.ok(sent.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'detail:1'));
  // Callback query harus dijawab supaya tombol tidak loading terus.
  assert.ok(api.calls.some((c) => c.method === 'answerCallbackQuery'));

  await handleUpdate(store, callbackUpdate('detail:1'), OPTS, api);
  sent = api.sent().at(-1);
  assert.ok(sent.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'tambah:1'));

  await handleUpdate(store, callbackUpdate('tambah:1'), OPTS, api);
  sent = api.sent().at(-1);
  assert.match(sent.text, /masuk keranjang/);
  assert.ok(sent.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'checkout'));
  assert.equal(store.getCart('222222')[0].qty, 1);
});

test('checkout lewat tombol lalu ketik nama dan alamat', async () => {
  const store = new Store(null);
  const api = mockApi();
  await handleUpdate(store, callbackUpdate('tambah:2'), OPTS, api);
  await handleUpdate(store, callbackUpdate('checkout'), OPTS, api);
  assert.match(api.sent().at(-1).text, /Nama penerima/);
  assert.ok(
    api.sent().at(-1).reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'batal'),
  );
  await handleUpdate(store, messageUpdate('Budi Santoso'), OPTS, api);
  assert.match(api.sent().at(-1).text, /Alamat/);
  await handleUpdate(store, messageUpdate('Jl. Merdeka No. 10, Bandung'), OPTS, api);
  const code = api.sent().at(-1).text.match(/ORD-[A-HJ-NP-Z2-9]{8}/)[0];
  await handleUpdate(store, messageUpdate(`/status ${code}`), OPTS, api);
  assert.match(api.sent().at(-1).text, /baru/);
});

test('/id menampilkan chat ID untuk ADMIN_CHAT_ID', async () => {
  const store = new Store(null);
  const api = mockApi();
  await handleUpdate(store, messageUpdate('/id'), OPTS, api);
  assert.match(api.sent()[0].text, /222222/);
  assert.match(api.sent()[0].text, /ADMIN_CHAT_ID/);
});

test('admin HANYA dikenali dari ID numerik allowlist, bukan username', async () => {
  assert.equal(isAdminUser({ id: 111111 }, OPTS), true);
  // Username yang sama persis dengan pemilik TIDAK memberi hak admin:
  // username bisa diganti lalu dipakai orang lain.
  assert.equal(isAdminUser({ id: 999, username: 'pemilik' }, { ...OPTS, adminUsername: 'pemilik' }), false);
  assert.equal(isAdminUser({ id: 111111, is_bot: true }, OPTS), false);
  assert.equal(isAdminUser({ id: 111111 }, { adminChatId: '' }), false);

  const store = new Store(null);
  const api = mockApi();
  await handleUpdate(store, messageUpdate('/admin', { id: 111111, username: 'pemilik' }), OPTS, api);
  assert.match(api.sent().at(-1).text, /Menu admin/);
  await handleUpdate(store, messageUpdate('/admin', { id: 888, username: 'pemilik' }), OPTS, api);
  assert.match(api.sent().at(-1).text, /khusus admin/);
});

test('teks diubah ke HTML Telegram dengan aman', () => {
  assert.equal(toTelegramHtml('*Katalog* <b>asli</b> & lain'), '<b>Katalog</b> &lt;b&gt;asli&lt;/b&gt; &amp; lain');
});

test('makeApi memanggil endpoint Bot API dan melempar error bila gagal', async () => {
  const seen = [];
  const okFetch = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ ok: true, result: { username: 'tokoberkahbot' } }) };
  };
  const api = makeApi('TOKEN', okFetch);
  const me = await api.call('getMe');
  assert.equal(me.username, 'tokoberkahbot');
  assert.equal(seen[0].url, 'https://api.telegram.org/botTOKEN/getMe');

  const badFetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ ok: false, description: 'Unauthorized' }),
  });
  await assert.rejects(() => makeApi('SALAH', badFetch).call('getMe'), /Unauthorized/);
});
