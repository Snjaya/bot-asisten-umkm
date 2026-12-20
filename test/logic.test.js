'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { handleMessage } = require('../src/logic');
const { fallbackAnswer, askAI } = require('../src/ai');

const OPTS = { storeName: 'Toko Berkah Jaya', adminChatId: '111111' };
const CODE_RE = /ORD-[A-HJ-NP-Z2-9]{8}/;
const CUSTOMER = '222222'; // chat ID Telegram pelanggan
const ADMIN = '111111'; // chat ID Telegram admin

test('menu dan katalog tampil dengan harga Rp', async () => {
  const store = new Store(null);
  const menu = await handleMessage(store, CUSTOMER, 'menu', OPTS);
  assert.match(menu, /Toko Berkah Jaya/);
  const katalog = await handleMessage(store, CUSTOMER, '1', OPTS);
  assert.match(katalog, /Keripik Singkong/);
  assert.match(katalog, /Rp18\.000/);
});

test('detail produk dan id tidak ditemukan', async () => {
  const store = new Store(null);
  assert.match(await handleMessage(store, CUSTOMER, 'detail 2', OPTS), /Sambal Bawang/);
  assert.match(await handleMessage(store, CUSTOMER, 'detail 99', OPTS), /tidak ditemukan/);
});

test('keranjang: tambah, lihat, hapus, stok tidak cukup', async () => {
  const store = new Store(null);
  await handleMessage(store, CUSTOMER, 'tambah 1 2', OPTS);
  const cart = await handleMessage(store, CUSTOMER, 'keranjang', OPTS);
  assert.match(cart, /x2/);
  assert.match(cart, /Rp36\.000/);
  assert.match(await handleMessage(store, CUSTOMER, 'tambah 4 99', OPTS), /Stok .* hanya 8/);
  const afterDelete = await handleMessage(store, CUSTOMER, 'hapus 1', OPTS);
  assert.match(afterDelete, /Keranjang kosong/);
});

test('checkout bertahap membuat order dan mengurangi stok', async () => {
  const store = new Store(null);
  const stockBefore = store.getProduct(1).stock;
  await handleMessage(store, CUSTOMER, 'tambah 1 3', OPTS);
  assert.match(await handleMessage(store, CUSTOMER, 'checkout', OPTS), /Nama penerima/);
  assert.match(await handleMessage(store, CUSTOMER, 'Budi Santoso', OPTS), /Alamat/);
  const done = await handleMessage(store, CUSTOMER, 'Jl. Merdeka No. 10, Bandung', OPTS);
  assert.match(done, CODE_RE);
  assert.match(done, /Rp54\.000/);
  assert.equal(store.getProduct(1).stock, stockBefore - 3);
  assert.equal(store.getCart(CUSTOMER).length, 0);
});

test('checkout bisa dibatalkan dan keranjang tetap', async () => {
  const store = new Store(null);
  await handleMessage(store, CUSTOMER, 'tambah 2 1', OPTS);
  await handleMessage(store, CUSTOMER, 'checkout', OPTS);
  assert.match(await handleMessage(store, CUSTOMER, 'batal', OPTS), /dibatalkan/);
  assert.equal(store.getCart(CUSTOMER).length, 1);
});

test('cek status pesanan', async () => {
  const store = new Store(null);
  await handleMessage(store, CUSTOMER, 'tambah 3 1', OPTS);
  await handleMessage(store, CUSTOMER, 'checkout', OPTS);
  await handleMessage(store, CUSTOMER, 'Ani', OPTS);
  const done = await handleMessage(store, CUSTOMER, 'Jl. Asia Afrika', OPTS);
  const code = done.match(CODE_RE)[0];
  assert.match(await handleMessage(store, CUSTOMER, `status ${code}`, OPTS), /Status: \*baru\*/);
  assert.match(await handleMessage(store, CUSTOMER, 'status ORD-ABCD2345', OPTS), /tidak ditemukan/);
});

test('admin: tambah/ubah/hapus produk dan ubah status order', async () => {
  const store = new Store(null);
  assert.match(
    await handleMessage(store, ADMIN, 'tambahproduk Keripik Pisang|15000|30|Renyah manis', OPTS),
    /Produk ditambah: \[7\]/,
  );
  assert.match(await handleMessage(store, ADMIN, 'ubahproduk 7|16000|25', OPTS), /Rp16\.000, stok 25/);
  assert.match(await handleMessage(store, ADMIN, 'hapusproduk 7', OPTS), /dihapus/);

  await handleMessage(store, CUSTOMER, 'tambah 1 1', OPTS);
  await handleMessage(store, CUSTOMER, 'checkout', OPTS);
  await handleMessage(store, CUSTOMER, 'Budi', OPTS);
  const done = await handleMessage(store, CUSTOMER, 'Jl. Merdeka Bandung', OPTS);
  const code = done.match(CODE_RE)[0];
  assert.match(await handleMessage(store, ADMIN, 'pesanan', OPTS), CODE_RE);
  assert.match(await handleMessage(store, ADMIN, `statusorder ${code} diproses`, OPTS), /diproses/);
  assert.match(await handleMessage(store, CUSTOMER, `status ${code}`, OPTS), /diproses/);
  assert.match(await handleMessage(store, ADMIN, `statusorder ${code} ngawur`, OPTS), /Status harus/);
});

test('bukan admin tidak bisa perintah admin', async () => {
  const store = new Store(null);
  assert.match(await handleMessage(store, CUSTOMER, 'pesanan', OPTS), /khusus admin/);
  assert.match(await handleMessage(store, CUSTOMER, 'hapusproduk 1', OPTS), /khusus admin/);
  assert.ok(store.getProduct(1));
});

test('fallback AI: FAQ dan produk tanpa API key', async () => {
  const store = new Store(null);
  const products = store.listProducts();
  assert.match(fallbackAnswer('jam buka jam berapa?', products, 'Toko'), /08\.00/);
  assert.match(fallbackAnswer('ongkirnya berapa?', products, 'Toko'), /ongkir/i);
  assert.match(fallbackAnswer('keripik singkong berapa?', products, 'Toko'), /Rp18\.000/);
  // Tanpa key, askAI memakai fallback yang sama.
  assert.match(await askAI('bisa COD?', products, { storeName: 'Toko' }), /COD/);
});

test('AI Gemini dipakai bila ada key, fallback bila API gagal', async () => {
  const store = new Store(null);
  const products = store.listProducts();
  const okFetch = async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'Jawaban dari AI.' }] } }] }),
  });
  assert.equal(
    await askAI('halo', products, { apiKey: 'x', storeName: 'Toko', fetchFn: okFetch }),
    'Jawaban dari AI.',
  );
  const failFetch = async () => { throw new Error('network'); };
  assert.match(
    await askAI('jam buka?', products, { apiKey: 'x', storeName: 'Toko', fetchFn: failFetch }),
    /08\.00/,
  );
});
