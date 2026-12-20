'use strict';
// Logika chat pelanggan & admin. Keamanan di lapisan ini:
// - otorisasi admin (allowlist ID numerik, hanya chat pribadi),
// - kepemilikan pesanan (anti IDOR: status hanya pemilik/admin),
// - validasi & sanitasi semua input (ID, qty, harga, stok, nama, alamat),
// - rate limit per pengguna per kategori (umum/AI/checkout/status/admin),
// - sesi checkout terikat pengguna+chat dan kedaluwarsa,
// - audit log untuk aksi admin, penolakan, dan pembuatan pesanan.
const { askAI, rupiah } = require('./ai');
const { ORDER_STATUSES } = require('./store');
const {
  LIMITS, sanitizeText, parseBoundedInt, isValidTelegramId,
  parseAdminIds, securityState, audit,
} = require('./security');

// Batas laju per pengguna: [jumlah maks, jendela ms].
const RATE_LIMITS = {
  general: [30, 60 * 1000],
  adminGeneral: [60, 60 * 1000],
  ai: [5, 60 * 1000],
  status: [10, 60 * 1000],
  checkoutStart: [5, 10 * 60 * 1000],
  orderCreate: [3, 10 * 60 * 1000],
  adminCommand: [30, 60 * 1000],
};
const RATE_LIMIT_MSG = 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi ya.';

// Identitas pengguna = ID pengguna Telegram (bukan chat ID: di grup,
// chat ID dipakai bersama semua anggota, ID pengguna tidak).
function normalizeUser(raw) {
  return String(raw ?? '').trim();
}

// Perintah Telegram bisa berbentuk /katalog atau /katalog@NamaBot.
// Kembalikan teks perintah tanpa garis miring supaya logika lama tetap jalan.
function normalizeCommand(rawText) {
  const text = String(rawText || '').trim();
  const m = text.match(/^\/([a-zA-Z0-9_]+)(?:@\S+)?(?:\s+([\s\S]*))?$/);
  if (!m) return text;
  return m[2] ? `${m[1]} ${m[2].trim()}` : m[1];
}

function menuText(storeName, isAdmin) {
  let text =
    `Halo, selamat datang di *${storeName}* 👋\n\n` +
    'Ketik angka, perintah, atau tekan tombol di bawah:\n' +
    '1. Katalog produk (/katalog)\n' +
    '2. Keranjang saya (/keranjang)\n' +
    '3. Cek status pesanan (/status <kode>)\n\n' +
    'Perintah lain: *tambah <id> <jumlah>*, */checkout*.\n' +
    'Bisa juga tanya bebas, mis. "keripiknya berapa?"';
  if (isAdmin) text += '\n\nKamu admin. Ketik */admin* untuk menu pengelolaan.';
  return text;
}

function catalogText(store) {
  const products = store.listProducts();
  if (products.length === 0) return 'Katalog masih kosong. Admin belum menambah produk.';
  const shown = products.slice(0, 50);
  const lines = shown.map(
    (p) => `${p.id}. ${p.name}\n    ${rupiah(p.price)} · stok ${p.stock}`,
  );
  let text = '*Katalog produk*\n' + lines.join('\n');
  if (products.length > shown.length) {
    text += `\n…dan ${products.length - shown.length} produk lain. Tanya admin untuk daftar lengkap.`;
  }
  return text + '\n\nDetail: *detail <id>* · Pesan: *tambah <id> <jumlah>*';
}

function cartText(store, user) {
  const cart = store.getCart(user);
  if (cart.length === 0) {
    return 'Keranjang kosong. Ketik *katalog* untuk lihat produk, lalu *tambah <id> <jumlah>*.';
  }
  let total = 0;
  const lines = cart.map((item) => {
    const p = store.getProduct(item.productId);
    const name = p ? p.name : `Produk ${item.productId}`;
    const price = p ? p.price : 0;
    total += price * item.qty;
    return `- ${name} x${item.qty} = ${rupiah(price * item.qty)}`;
  });
  return '*Keranjang kamu*\n' + lines.join('\n') +
    `\nTotal: *${rupiah(total)}*\n\nKetik *checkout* untuk pesan, atau *hapus <id>* untuk mengeluarkan produk.`;
}

function orderText(order) {
  const lines = order.items.map(
    (i) => `- ${i.name} x${i.qty} = ${rupiah(i.price * i.qty)}`,
  );
  return `Pesanan *${order.code}*\n` + lines.join('\n') +
    `\nTotal: *${rupiah(order.total)}*\nNama: ${order.customerName}\nAlamat: ${order.address}\nStatus: *${order.status}*`;
}

function adminMenuText() {
  return '*Menu admin*\n' +
    'tambahproduk Nama|Harga|Stok|Deskripsi\n' +
    'ubahproduk <id>|<harga>|<stok>\n' +
    'hapusproduk <id>\n' +
    'pesanan — 10 pesanan terbaru\n' +
    'statusorder <kode> <baru|diproses|selesai|batal>\n' +
    'katalog — lihat katalog';
}

function resolveIsAdmin(user, opts) {
  if (typeof opts.isAdmin === 'boolean') return opts.isAdmin;
  const ids = opts.adminIds instanceof Set
    ? opts.adminIds
    : parseAdminIds([opts.adminChatId, opts.adminId].filter(Boolean).join(','));
  return ids.has(user);
}

// Inti logika chat. Mengembalikan teks balasan, atau null = jangan balas
// (mis. spam yang sudah diperingatkan sekali).
// opts: {storeName, adminIds/adminChatId, isAdmin, isPrivateChat, chatId,
//        geminiApiKey, geminiModel, fetchFn, now, rateLimiter}
async function handleMessage(store, from, rawText, opts = {}) {
  const storeName = sanitizeText(opts.storeName, LIMITS.storeNameChars) || 'Toko Berkah Jaya';
  const user = normalizeUser(from);
  // Deny by default: identitas tidak berbentuk ID Telegram = abaikan.
  if (!isValidTelegramId(user)) return null;
  if (typeof rawText !== 'string') return null;
  if (rawText.length > LIMITS.messageChars) {
    return 'Pesan terlalu panjang. Kirim yang lebih singkat ya.';
  }
  const isAdmin = resolveIsAdmin(user, opts);
  const isPrivateChat = opts.isPrivateChat !== false;
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const limiter = opts.rateLimiter || securityState(store).limiter;

  // Kembalikan 'ok' | 'first' (baru melanggar, balas peringatan) |
  // 'silent' (sudah diperingatkan, jangan balas lagi supaya tidak
  // memperkuat spam).
  function checkLimit(category) {
    const [limit, windowMs] = RATE_LIMITS[category];
    const result = limiter.check(`${category}:${user}`, limit, windowMs, now);
    if (result.allowed) return 'ok';
    if (result.firstViolation) audit('rate_limited', { actor: user, category });
    return result.firstViolation ? 'first' : 'silent';
  }
  const general = checkLimit(isAdmin ? 'adminGeneral' : 'general');
  if (general === 'first') return RATE_LIMIT_MSG;
  if (general === 'silent') return null;

  const text = normalizeCommand(rawText);
  const lower = text.toLowerCase();
  if (!text) return null;

  // Sesi checkout bertahap didahulukan, terikat pengguna + chat.
  const hadSession = Boolean(store.data.sessions[user]);
  const session = store.getSession(user, now);
  if (hadSession && !session && !['menu', 'start', 'checkout', 'batal', 'katalog'].includes(lower)) {
    return 'Sesi checkout sudah kedaluwarsa. Ketik *checkout* untuk mulai lagi.';
  }
  if (session) {
    if (session.chatId !== undefined && opts.chatId !== undefined &&
        String(session.chatId) !== String(opts.chatId)) {
      // Sesi dimulai di chat lain: jangan lanjutkan di sini.
      store.setSession(user, null);
      return 'Sesi checkout dibatalkan karena berpindah chat. Ketik *checkout* untuk mulai lagi.';
    }
    if (lower === 'batal') {
      store.setSession(user, null);
      return 'Checkout dibatalkan. Keranjangmu tetap tersimpan.';
    }
    if (session.step === 'checkout_name') {
      const name = sanitizeText(text, LIMITS.nameChars);
      if (name.length < 2 || !/[A-Za-zÀ-ÿ]/.test(name)) {
        return 'Nama penerima tidak valid. Ketik nama penerima (huruf, maks 60 karakter), atau *batal*.';
      }
      store.setSession(user, {
        step: 'checkout_address',
        data: { name },
        chatId: opts.chatId,
        expiresAt: now + LIMITS.sessionTtlMs,
      });
      return `Terima kasih, ${name}. Alamat pengirimannya ke mana? (ketik *batal* untuk membatalkan)`;
    }
    if (session.step === 'checkout_address') {
      const address = sanitizeText(text, LIMITS.addressChars);
      if (address.length < 5) {
        return 'Alamat terlalu singkat. Ketik alamat lengkap (maks 300 karakter), atau *batal*.';
      }
      const limit = checkLimit('orderCreate');
      if (limit === 'first') return RATE_LIMIT_MSG + ' Pesananmu belum dibuat.';
      if (limit === 'silent') return null;
      const name = session.data.name;
      store.setSession(user, null);
      const { order, error } = store.createOrder(user, name, address);
      if (error) return `Maaf, pesanan gagal dibuat: ${error}\nKetik *keranjang* untuk memeriksa.`;
      audit('order_created', { actor: user, items: order.items.length });
      return '✅ Pesanan diterima!\n\n' + orderText(order) +
        '\n\nAdmin akan menghubungimu untuk konfirmasi pembayaran dan ongkir. ' +
        `Simpan kode *${order.code}* untuk cek status: ketik */status ${order.code}*`;
    }
  }

  // Perintah admin: hanya ID allowlist DAN hanya di chat pribadi
  // (di grup, daftar pesanan/alamat pelanggan akan terlihat semua orang).
  const adminCommand = lower.match(/^(admin|tambahproduk|ubahproduk|hapusproduk|pesanan|statusorder)(?:\s|$)/);
  if (adminCommand) {
    if (!isAdmin) {
      audit('admin_denied', { actor: user, command: adminCommand[1] });
      return 'Perintah itu khusus admin toko.';
    }
    if (!isPrivateChat) return 'Perintah admin hanya bisa di chat pribadi dengan bot.';
    const limit = checkLimit('adminCommand');
    if (limit === 'first') return RATE_LIMIT_MSG;
    if (limit === 'silent') return null;
    audit('admin_action', { actor: user, command: adminCommand[1] });

    if (lower === 'admin') return adminMenuText();
    if (lower.startsWith('tambahproduk')) {
      const parts = text.slice('tambahproduk'.length).trim().split('|').map((s) => s.trim());
      const [nameRaw, priceRaw, stockRaw, ...descParts] = parts;
      const name = sanitizeText(nameRaw, LIMITS.productNameChars);
      const price = parseBoundedInt(priceRaw, { min: 1, max: LIMITS.priceMax, thousandSep: true });
      const stock = parseBoundedInt(stockRaw, { min: 0, max: LIMITS.stockMax });
      const desc = sanitizeText(descParts.join('|'), LIMITS.productDescChars);
      if (name.length < 2 || price === null || stock === null) {
        return 'Format: tambahproduk Nama|Harga|Stok|Deskripsi\n' +
          'Harga & stok harus bilangan bulat (harga 1–1.000.000.000, stok 0–100.000).\n' +
          'Contoh: tambahproduk Keripik Pisang|15000|30|Renyah manis';
      }
      const p = store.addProduct({ name, price, stock, desc });
      if (!p) return 'Produk gagal ditambah (katalog sudah penuh?).';
      return `Produk ditambah: [${p.id}] ${p.name}, ${rupiah(p.price)}, stok ${p.stock}.`;
    }
    if (lower.startsWith('ubahproduk')) {
      const parts = text.slice('ubahproduk'.length).trim().split('|').map((s) => s.trim());
      const [idRaw, priceRaw, stockRaw] = parts;
      const id = parseBoundedInt(idRaw, { min: 1, max: 1000000 });
      const patch = {};
      if (priceRaw) {
        patch.price = parseBoundedInt(priceRaw, { min: 1, max: LIMITS.priceMax, thousandSep: true });
        if (patch.price === null) return 'Harga harus bilangan bulat 1–1.000.000.000.';
      }
      if (stockRaw) {
        patch.stock = parseBoundedInt(stockRaw, { min: 0, max: LIMITS.stockMax });
        if (patch.stock === null) return 'Stok harus bilangan bulat 0–100.000.';
      }
      if (id === null || (patch.price === undefined && patch.stock === undefined)) {
        return 'Format: ubahproduk <id>|<harga>|<stok>\nContoh: ubahproduk 7|16000|25';
      }
      const p = store.updateProduct(id, patch);
      if (!p) return `Produk id ${id} tidak ditemukan.`;
      return `Produk diubah: [${p.id}] ${p.name}, ${rupiah(p.price)}, stok ${p.stock}.`;
    }
    if (lower.startsWith('hapusproduk')) {
      const id = parseBoundedInt(lower.slice('hapusproduk'.length).trim(), { min: 1, max: 1000000 });
      if (id === null) return 'Format: hapusproduk <id>';
      return store.deleteProduct(id)
        ? `Produk id ${id} dihapus dari katalog.`
        : `Produk id ${id} tidak ditemukan.`;
    }
    if (lower === 'pesanan') {
      const orders = store.listOrders(10);
      if (orders.length === 0) return 'Belum ada pesanan.';
      return '*Pesanan terbaru*\n' + orders.map(
        (o) => `${o.code} · ${o.customerName} · ${rupiah(o.total)} · ${o.status}`,
      ).join('\n');
    }
    if (lower.startsWith('statusorder')) {
      const [, code, status] = lower.split(/\s+/);
      if (!ORDER_STATUSES.includes(status)) {
        return `Status harus salah satu: ${ORDER_STATUSES.join(', ')}.`;
      }
      const order = store.setOrderStatus(code, status);
      if (!order) return 'Pesanan tidak ditemukan. Periksa lagi kodenya.';
      return `Status ${order.code} diubah menjadi *${order.status}*.`;
    }
  }

  // Perintah pelanggan (parsing ketat: kata perintah harus utuh,
  // argumen divalidasi sebagai integer dalam batas).
  if (['menu', 'halo', 'hai', 'hello', 'start', 'mulai'].includes(lower)) {
    return menuText(storeName, isAdmin);
  }
  if (lower === '1' || lower === 'katalog' || lower === 'produk') return catalogText(store);
  if (lower === '2' || lower === 'keranjang') return cartText(store, user);
  if (lower === '3' || lower === 'cek status') {
    return 'Ketik */status <kode pesanan>*, contoh: /status ORD-AB12CD34';
  }
  if (/^detail(?:\s|$)/.test(lower)) {
    const id = parseBoundedInt(lower.slice('detail'.length).trim(), { min: 1, max: 1000000 });
    const p = id === null ? null : store.getProduct(id);
    if (!p) return 'Produk tidak ditemukan. Ketik *katalog* untuk lihat daftar produk.';
    return `*${p.name}*\nHarga: ${rupiah(p.price)}\nStok: ${p.stock}\n${p.desc}\n\nPesan: *tambah ${p.id} 1*`;
  }
  if (/^tambah(?:\s|$)/.test(lower)) {
    const m = lower.match(/^tambah\s+(\S+)(?:\s+(\S+))?$/);
    const id = m ? parseBoundedInt(m[1], { min: 1, max: 1000000 }) : null;
    const qty = m && m[2] !== undefined
      ? parseBoundedInt(m[2], { min: 1, max: LIMITS.qtyPerItem })
      : 1;
    if (id === null || qty === null) {
      return `Format: *tambah <id> <jumlah>* — id dan jumlah bilangan bulat, jumlah 1–${LIMITS.qtyPerItem}. Contoh: tambah 1 2`;
    }
    const p = store.getProduct(id);
    if (!p) return 'Produk tidak ditemukan. Ketik *katalog* untuk lihat daftar produk.';
    if (p.stock <= 0) return `Maaf, ${p.name} sedang habis.`;
    const cart = store.getCart(user);
    const existing = cart.find((i) => i.productId === p.id);
    const newQty = (existing ? existing.qty : 0) + qty;
    if (newQty > LIMITS.qtyPerItem) {
      return `Maksimal ${LIMITS.qtyPerItem} per produk dalam satu pesanan.`;
    }
    if (newQty > p.stock) {
      return `Stok ${p.name} hanya ${p.stock}. Di keranjangmu sudah ${existing ? existing.qty : 0}.`;
    }
    if (!existing && cart.length >= LIMITS.cartItems) {
      return `Keranjang penuh (maks ${LIMITS.cartItems} macam produk). Checkout dulu ya.`;
    }
    if (existing) existing.qty = newQty;
    else cart.push({ productId: p.id, qty });
    store.setCart(user, cart);
    return `✅ ${p.name} x${qty} masuk keranjang.\n\n` + cartText(store, user);
  }
  if (/^hapus(?:\s|$)/.test(lower)) {
    const id = parseBoundedInt(lower.slice('hapus'.length).trim(), { min: 1, max: 1000000 });
    if (id === null) return 'Format: *hapus <id>*';
    const cart = store.getCart(user).filter((i) => i.productId !== id);
    store.setCart(user, cart);
    return cartText(store, user);
  }
  if (lower === 'checkout' || lower === 'pesan') {
    if (!isPrivateChat) return 'Checkout hanya bisa di chat pribadi dengan bot, supaya nama & alamatmu tidak terlihat orang lain.';
    if (store.getCart(user).length === 0) {
      return 'Keranjangmu kosong. Ketik *katalog* dulu untuk memilih produk.';
    }
    const limit = checkLimit('checkoutStart');
    if (limit === 'first') return RATE_LIMIT_MSG;
    if (limit === 'silent') return null;
    store.setSession(user, {
      step: 'checkout_name',
      data: {},
      chatId: opts.chatId,
      expiresAt: now + LIMITS.sessionTtlMs,
    });
    return cartText(store, user) + '\n\nCheckout dimulai. Nama penerima siapa? (ketik *batal* untuk membatalkan)';
  }
  if (/^status(?:\s|$)/.test(lower)) {
    const code = lower.slice('status'.length).trim();
    if (!code) return 'Ketik */status <kode pesanan>*, contoh: /status ORD-AB12CD34';
    const limit = checkLimit('status');
    if (limit === 'first') return RATE_LIMIT_MSG;
    if (limit === 'silent') return null;
    const order = store.getOrder(code);
    // Anti IDOR + anti enumerasi: pesanan orang lain dijawab sama persis
    // seperti kode yang tidak ada, tanpa membocorkan nama/alamat/total.
    if (!order || (order.user !== user && !isAdmin)) {
      return 'Pesanan tidak ditemukan. Periksa lagi kodenya.';
    }
    return orderText(order);
  }

  // Tanya bebas: AI bila ada key, selain itu FAQ rule-based.
  // Dibatasi lebih ketat karena memakai kuota AI.
  const aiLimit = checkLimit('ai');
  if (aiLimit === 'first') return RATE_LIMIT_MSG;
  if (aiLimit === 'silent') return null;
  return askAI(text, store.listProducts(), {
    apiKey: opts.geminiApiKey,
    model: opts.geminiModel,
    storeName,
    fetchFn: opts.fetchFn,
  });
}

// Tombol inline (abstrak, diterjemahkan lapisan Telegram).
// Dipilih dari perintah yang baru dijalankan + keadaan sesi/keranjang.
function buttonsFor(store, from, rawText) {
  const user = normalizeUser(from);
  const cmd = normalizeCommand(rawText).toLowerCase();
  const session = isValidTelegramId(user) ? store.getSession(user) : null;
  if (session) return [[{ text: '❌ Batalkan checkout', data: 'batal' }]];
  if (['menu', 'start', 'halo', 'hai', 'hello', 'mulai'].includes(cmd)) {
    return [
      [{ text: '🛍️ Katalog', data: 'katalog' }, { text: '🧺 Keranjang', data: 'keranjang' }],
      [{ text: '📦 Cek status', data: 'status' }],
    ];
  }
  if (cmd === '1' || cmd === 'katalog' || cmd === 'produk') {
    const rows = store.listProducts().slice(0, 50).map((p) => [
      { text: `${p.id}. ${p.name}`.slice(0, 60), data: `detail:${p.id}` },
    ]);
    rows.push([{ text: '🧺 Lihat keranjang', data: 'keranjang' }]);
    return rows;
  }
  if (/^detail(?:\s|$)/.test(cmd)) {
    const id = parseBoundedInt(cmd.slice('detail'.length).trim(), { min: 1, max: 1000000 });
    const p = id === null ? null : store.getProduct(id);
    if (!p) return [[{ text: '🛍️ Katalog', data: 'katalog' }]];
    return [
      [{ text: '➕ Tambah ke keranjang', data: `tambah:${p.id}` }],
      [{ text: '🛍️ Kembali ke katalog', data: 'katalog' }, { text: '🧺 Keranjang', data: 'keranjang' }],
    ];
  }
  if (cmd === '2' || cmd === 'keranjang' || /^tambah(?:\s|$)/.test(cmd) || /^hapus(?:\s|$)/.test(cmd)) {
    if (!isValidTelegramId(user) || store.getCart(user).length === 0) {
      return [[{ text: '🛍️ Lihat katalog', data: 'katalog' }]];
    }
    return [
      [{ text: '✅ Checkout', data: 'checkout' }],
      [{ text: '🛍️ Tambah produk lain', data: 'katalog' }],
    ];
  }
  return [[{ text: '🏠 Menu utama', data: 'menu' }]];
}

// Data tombol -> teks perintah. Allowlist ketat: callback hasil rekayasa
// (data diubah klien) yang tidak persis cocok pola dibuang.
function commandFromCallback(data) {
  const value = String(data || '');
  if (value.length > 64) return '';
  const withArg = value.match(/^(detail|tambah|hapus):([1-9]\d{0,6})$/);
  if (withArg) {
    return withArg[1] === 'tambah' ? `tambah ${withArg[2]} 1` : `${withArg[1]} ${withArg[2]}`;
  }
  if (['menu', 'katalog', 'keranjang', 'checkout', 'status', 'batal'].includes(value)) return value;
  return '';
}

module.exports = {
  handleMessage, normalizeUser, normalizeCommand, buttonsFor,
  commandFromCallback, ORDER_STATUSES, RATE_LIMITS,
};
