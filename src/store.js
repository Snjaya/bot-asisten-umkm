'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LIMITS, sanitizeText, isValidTelegramId } = require('./security');

const SEED_PRODUCTS = [
  { id: 1, name: 'Keripik Singkong Balado 250g', price: 18000, stock: 40, desc: 'Keripik singkong renyah bumbu balado, pedas manis.' },
  { id: 2, name: 'Sambal Bawang Botol 150ml', price: 25000, stock: 25, desc: 'Sambal bawang homemade, tanpa pengawet.' },
  { id: 3, name: 'Kopi Robusta Lampung 200g', price: 45000, stock: 15, desc: 'Biji kopi robusta sangrai medium, bisa digilingkan.' },
  { id: 4, name: 'Madu Hutan Sumbawa 500ml', price: 95000, stock: 8, desc: 'Madu hutan murni, sudah uji lab.' },
  { id: 5, name: 'Abon Sapi Premium 100g', price: 38000, stock: 20, desc: 'Abon sapi asli, manis gurih, cocok untuk bekal.' },
  { id: 6, name: 'Beras Pandan Wangi 5kg', price: 78000, stock: 12, desc: 'Beras pandan wangi pulen, kemasan vakum.' },
];

const ORDER_STATUSES = ['baru', 'diproses', 'selesai', 'batal'];
// Kode order acak kriptografis (bukan berurutan): 8 karakter dari alfabet
// 32 simbol tanpa karakter membingungkan = 32^8 ≈ 1 triliun kombinasi,
// tidak bisa ditebak/dienumerasi seperti ORD-0001, ORD-0002, ...
const ORDER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ORDER_CODE_RE = /^ORD-[A-HJ-NP-Z2-9]{8}$/;

function generateOrderCode(existingCodes) {
  for (let attempt = 0; attempt < 20; attempt++) {
    let suffix = '';
    for (let i = 0; i < 8; i++) {
      suffix += ORDER_ALPHABET[crypto.randomInt(ORDER_ALPHABET.length)];
    }
    const code = 'ORD-' + suffix;
    if (!existingCodes.has(code)) return code;
  }
  throw new Error('Gagal membuat kode order unik.');
}

function seedData() {
  return {
    products: SEED_PRODUCTS.map((p) => ({ ...p })),
    orders: [],
    // Object tanpa prototipe: kunci seperti "__proto__" tidak bisa
    // mempolusi Object.prototype (prototype pollution).
    carts: Object.create(null),
    sessions: Object.create(null),
    nextProductId: SEED_PRODUCTS.length + 1,
  };
}

function isIntIn(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isIntIn(raw.id, 1, 1000000)) return null;
  if (!isIntIn(raw.price, 1, LIMITS.priceMax)) return null;
  if (!isIntIn(raw.stock, 0, LIMITS.stockMax)) return null;
  const name = sanitizeText(raw.name, LIMITS.productNameChars);
  if (!name) return null;
  return {
    id: raw.id,
    name,
    price: raw.price,
    stock: raw.stock,
    desc: sanitizeText(raw.desc, LIMITS.productDescChars),
  };
}

function validOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.code !== 'string' || !ORDER_CODE_RE.test(raw.code)) return null;
  if (!isValidTelegramId(String(raw.user ?? ''))) return null;
  if (!ORDER_STATUSES.includes(raw.status)) return null;
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > LIMITS.cartItems) return null;
  const items = [];
  let total = 0;
  for (const item of raw.items) {
    if (!item || typeof item !== 'object') return null;
    if (!isIntIn(item.productId, 1, 1000000)) return null;
    if (!isIntIn(item.price, 1, LIMITS.priceMax)) return null;
    if (!isIntIn(item.qty, 1, LIMITS.qtyPerItem)) return null;
    total += item.price * item.qty;
    if (!Number.isSafeInteger(total)) return null;
    items.push({
      productId: item.productId,
      name: sanitizeText(item.name, LIMITS.productNameChars),
      price: item.price,
      qty: item.qty,
    });
  }
  const customerName = sanitizeText(raw.customerName, LIMITS.nameChars);
  const address = sanitizeText(raw.address, LIMITS.addressChars);
  if (!customerName || !address) return null;
  return {
    code: raw.code,
    user: String(raw.user),
    customerName,
    address,
    items,
    total, // total dihitung ulang dari item, tidak percaya angka di file
    status: raw.status,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
  };
}

function validCartItems(raw) {
  if (!Array.isArray(raw)) return null;
  const byProduct = new Map();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    if (!isIntIn(item.productId, 1, 1000000)) continue;
    if (!Number.isSafeInteger(item.qty) || item.qty < 1) continue;
    const qty = Math.min(item.qty, LIMITS.qtyPerItem);
    byProduct.set(item.productId, Math.min(LIMITS.qtyPerItem, (byProduct.get(item.productId) || 0) + qty));
  }
  const items = [...byProduct.entries()]
    .slice(0, LIMITS.cartItems)
    .map(([productId, qty]) => ({ productId, qty }));
  return items.length ? items : null;
}

function validSession(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  if (!['checkout_name', 'checkout_address'].includes(raw.step)) return null;
  if (!Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= now) return null;
  if (raw.chatId !== undefined && !isValidTelegramId(String(Math.abs(raw.chatId)))) return null;
  const name = raw.data && typeof raw.data === 'object'
    ? sanitizeText(raw.data.name, LIMITS.nameChars)
    : '';
  if (raw.step === 'checkout_address' && !name) return null;
  return { step: raw.step, data: { name }, chatId: raw.chatId, expiresAt: raw.expiresAt };
}

// Validasi skema penuh saat load: data yang tidak sesuai bentuk dibuang,
// bukan dipercaya. File hasil edit manual/korup tidak bisa menyuntik
// harga negatif, qty pecahan, kunci __proto__, dsb.
function sanitizeData(raw) {
  const data = seedData();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return data;

  if (Array.isArray(raw.products)) {
    const seen = new Set();
    data.products = [];
    for (const entry of raw.products.slice(0, LIMITS.productsMax)) {
      const product = validProduct(entry);
      if (product && !seen.has(product.id)) {
        seen.add(product.id);
        data.products.push(product);
      }
    }
  }
  if (Array.isArray(raw.orders)) {
    const seen = new Set();
    data.orders = [];
    for (const entry of raw.orders) {
      const order = validOrder(entry);
      if (order && !seen.has(order.code)) {
        seen.add(order.code);
        data.orders.push(order);
      }
    }
  }
  if (raw.carts && typeof raw.carts === 'object' && !Array.isArray(raw.carts)) {
    for (const [user, items] of Object.entries(raw.carts)) {
      if (!isValidTelegramId(user)) continue;
      const cart = validCartItems(items);
      if (cart) data.carts[user] = cart;
    }
  }
  if (raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)) {
    for (const [user, session] of Object.entries(raw.sessions)) {
      if (!isValidTelegramId(user)) continue;
      const valid = validSession(session);
      if (valid) data.sessions[user] = valid;
    }
  }
  const maxId = data.products.reduce((m, p) => Math.max(m, p.id), 0);
  data.nextProductId = isIntIn(raw.nextProductId, maxId + 1, 1000001)
    ? raw.nextProductId
    : maxId + 1;
  return data;
}

// Database file JSON sederhana. file=null berarti in-memory (untuk tes).
class Store {
  constructor(file) {
    this.file = file || null;
    this.data = seedData();
    if (this.file) this.load();
  }

  load() {
    const backup = this.file + '.bak';
    for (const candidate of [this.file, backup]) {
      if (!fs.existsSync(candidate)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        this.data = sanitizeData(raw);
        if (candidate === backup) {
          console.error('Database utama rusak; dipulihkan dari backup .bak.');
        }
        return;
      } catch {
        // Lanjut coba backup; file korup TIDAK ditimpa diam-diam.
      }
    }
    if (fs.existsSync(this.file)) {
      // Kedua file rusak: simpan file korup untuk diperiksa pemilik,
      // baru mulai dari data contoh (fail secure, bukan data loss senyap).
      const quarantine = `${this.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.file, quarantine);
        console.error(`Database rusak dan backup tidak bisa dipakai. File lama disimpan sebagai ${path.basename(quarantine)}; bot mulai dari data contoh.`);
      } catch {
        console.error('Database rusak dan tidak bisa dipindahkan; bot mulai dari data contoh di memori.');
      }
    }
    this.data = seedData();
  }

  // Tulis atomik: tulis ke file sementara (mode 0600 = hanya pemilik),
  // fsync, lalu rename. Crash di tengah tidak merusak database lama.
  // Setelah berhasil, salin ke .bak sebagai cadangan pemulihan.
  save() {
    if (!this.file) return;
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(this.data, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
      fs.copyFileSync(this.file, this.file + '.bak');
      fs.chmodSync(this.file + '.bak', 0o600);
    } catch {
      // Backup gagal tidak boleh menggagalkan operasi utama.
    }
  }

  listProducts() {
    return [...this.data.products].sort((a, b) => a.id - b.id);
  }

  getProduct(id) {
    if (!isIntIn(Number(id), 1, 1000000) || String(id).trim() !== String(Number(id))) return null;
    return this.data.products.find((p) => p.id === Number(id)) || null;
  }

  addProduct({ name, price, stock, desc }) {
    const product = validProduct({
      id: this.data.nextProductId, name, price, stock, desc,
    });
    if (!product || this.data.products.length >= LIMITS.productsMax) return null;
    this.data.nextProductId += 1;
    this.data.products.push(product);
    this.save();
    return product;
  }

  // Hanya harga & stok yang boleh diubah, keduanya integer dalam batas.
  // Patch berisi kunci lain (mis. id) diabaikan — anti mass-assignment.
  updateProduct(id, patch) {
    const product = this.getProduct(id);
    if (!product || !patch || typeof patch !== 'object') return null;
    if (patch.price !== undefined) {
      if (!isIntIn(patch.price, 1, LIMITS.priceMax)) return null;
      product.price = patch.price;
    }
    if (patch.stock !== undefined) {
      if (!isIntIn(patch.stock, 0, LIMITS.stockMax)) return null;
      product.stock = patch.stock;
    }
    this.save();
    return product;
  }

  deleteProduct(id) {
    const product = this.getProduct(id);
    if (!product) return false;
    this.data.products = this.data.products.filter((p) => p.id !== product.id);
    this.save();
    return true;
  }

  getCart(user) {
    if (!isValidTelegramId(String(user))) return [];
    return (this.data.carts[user] || []).map((i) => ({ ...i }));
  }

  setCart(user, items) {
    if (!isValidTelegramId(String(user))) return false;
    const cart = validCartItems(items);
    if (!cart) delete this.data.carts[user];
    else this.data.carts[user] = cart;
    this.save();
    return true;
  }

  getSession(user, now = Date.now()) {
    if (!isValidTelegramId(String(user))) return null;
    const session = this.data.sessions[user];
    if (!session) return null;
    if (!validSession(session, now)) {
      delete this.data.sessions[user];
      this.save();
      return null;
    }
    return session;
  }

  setSession(user, session) {
    if (!isValidTelegramId(String(user))) return false;
    if (!session) {
      delete this.data.sessions[user];
    } else {
      const valid = validSession(session);
      if (!valid) return false;
      this.data.sessions[user] = valid;
    }
    this.save();
    return true;
  }

  // Buat pesanan dari keranjang; stok berkurang di sini.
  // Seluruh fungsi sinkron tanpa await: di Node satu proses, cek stok +
  // kurangi stok tidak bisa disela request lain (anti race/oversell).
  // Harga & nama selalu diambil dari katalog server, bukan dari klien.
  createOrder(user, customerName, address) {
    if (!isValidTelegramId(String(user))) return { error: 'Pengguna tidak valid.' };
    const name = sanitizeText(customerName, LIMITS.nameChars);
    const addr = sanitizeText(address, LIMITS.addressChars);
    if (name.length < 2) return { error: 'Nama penerima tidak valid.' };
    if (addr.length < 5) return { error: 'Alamat terlalu singkat.' };
    const cart = this.getCart(user);
    if (cart.length === 0) return { error: 'Keranjang kosong.' };
    const items = [];
    let total = 0;
    for (const item of cart) {
      const product = this.getProduct(item.productId);
      if (!product) return { error: `Produk id ${item.productId} sudah tidak ada.` };
      if (product.stock < item.qty) {
        return { error: `Stok ${product.name} tinggal ${product.stock}, tidak cukup untuk ${item.qty}.` };
      }
      total += product.price * item.qty;
      if (!Number.isSafeInteger(total)) return { error: 'Total pesanan terlalu besar.' };
      items.push({ productId: product.id, name: product.name, price: product.price, qty: item.qty });
    }
    for (const item of items) this.getProduct(item.productId).stock -= item.qty;
    const code = generateOrderCode(new Set(this.data.orders.map((o) => o.code)));
    const order = {
      code, user: String(user), customerName: name, address: addr, items, total,
      status: 'baru', createdAt: new Date().toISOString(),
    };
    this.data.orders.push(order);
    delete this.data.carts[user];
    this.save();
    return { order };
  }

  getOrder(code) {
    const wanted = String(code || '').trim().toUpperCase();
    if (!ORDER_CODE_RE.test(wanted)) return null;
    return this.data.orders.find((o) => o.code === wanted) || null;
  }

  listOrders(limit = 10) {
    const n = isIntIn(limit, 1, 50) ? limit : 10;
    return [...this.data.orders].slice(-n).reverse();
  }

  setOrderStatus(code, status) {
    if (!ORDER_STATUSES.includes(status)) return null;
    const order = this.getOrder(code);
    if (!order) return null;
    order.status = status;
    this.save();
    return order;
  }
}

module.exports = { Store, seedData, SEED_PRODUCTS, ORDER_STATUSES, ORDER_CODE_RE, sanitizeData };
