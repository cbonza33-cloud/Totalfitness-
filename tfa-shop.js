/* tfa-shop.js — eYomphakathi Nutrition/Wear storefront logic.
   Reuses the existing `products` table (brand-tagged) and the same
   WhatsApp-checkout + order-saving pattern already proven elsewhere in
   this project. No new database table. If Supabase is unreachable, the
   page shows a clear "temporarily unavailable" message rather than a
   silent blank grid — there's no hardcoded fallback catalogue here since
   the whole point is real, owner-managed stock and pricing.
*/
var _shopBrand = null;
var _shopEmoji = '🛍️';
var _shopProducts = [];
var _shopCart = []; // { idx, n, u, p, qty }

function escShop(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

async function renderShopPage(brand, emoji) {
  _shopBrand = brand;
  _shopEmoji = emoji;
  var grid = document.getElementById('productGrid');
  if (!window.sbClient) {
    grid.innerHTML = '<div class="empty-msg">Shop temporarily unavailable — please check back shortly, or contact a coach via WhatsApp on the Home page.</div>';
    return;
  }
  try {
    var { data, error } = await window.sbClient.from('products')
      .select('*').eq('brand', brand).eq('active', true).order('name');
    if (error) throw error;
    _shopProducts = data || [];
    if (!_shopProducts.length) {
      grid.innerHTML = '<div class="empty-msg">No products listed yet — check back soon.</div>';
      return;
    }
    grid.innerHTML = _shopProducts.map(function (p, i) {
      var stockNote = p.in_stock ? '' : ' <span style="color:#c62828;font-size:11px">(out of stock)</span>';
      return '<div class="product-card">'+
        '<div class="product-emoji">'+emoji+'</div>'+
        '<div class="product-name">'+escShop(p.name)+stockNote+'</div>'+
        '<div style="font-size:11px;color:#888">'+escShop(p.unit||'Each')+'</div>'+
        '<div class="product-price">R'+Number(p.price).toFixed(2)+'</div>'+
        '<button class="add-btn" '+(p.in_stock?'':'disabled style="opacity:.5;cursor:not-allowed"')+' onclick="addToShopCart('+i+')">+ Add</button>'+
        '</div>';
    }).join('');
  } catch (e) {
    console.warn('[tfa-shop] product load failed:', e.message);
    grid.innerHTML = '<div class="empty-msg">Shop temporarily unavailable — please check back shortly.</div>';
  }
}

function addToShopCart(idx) {
  var p = _shopProducts[idx];
  if (!p) return;
  var existing = _shopCart.find(function (c) { return c.idx === idx; });
  if (existing) existing.qty++;
  else _shopCart.push({ idx: idx, n: p.name, u: p.unit, p: Number(p.price), qty: 1 });
  updateCartBar();
}

function updateCartBar() {
  var bar = document.getElementById('cartBar');
  var summary = document.getElementById('cartSummary');
  var totalQty = _shopCart.reduce(function (s, c) { return s + c.qty; }, 0);
  var totalPrice = _shopCart.reduce(function (s, c) { return s + c.qty * c.p; }, 0);
  if (!totalQty) { bar.classList.remove('on'); return; }
  bar.classList.add('on');
  summary.textContent = totalQty + ' item' + (totalQty > 1 ? 's' : '') + ' — R' + totalPrice.toFixed(2);
}

async function checkoutWhatsApp() {
  if (!_shopCart.length) return;
  var name = prompt('Your name:');
  if (!name) return;
  var phone = prompt('Your phone number:');
  if (!phone) return;
  var lines = _shopCart.map(function (c) { return c.qty + 'x ' + c.n + ' — R' + (c.qty * c.p).toFixed(2); });
  var total = _shopCart.reduce(function (s, c) { return s + c.qty * c.p; }, 0);
  var msg = 'Hi Total Fitness Academy, I would like to order from eYomphakathi ' +
    (_shopBrand === 'wear' ? 'Wear' : 'Nutrition') + ':\n' + lines.join('\n') +
    '\nTotal: R' + total.toFixed(2) + '\nName: ' + name + '\nPhone: ' + phone;

  await saveShopOrder(name, phone, total);
  window.open('https://wa.me/27679818629?text=' + encodeURIComponent(msg), '_blank');
  _shopCart = [];
  updateCartBar();
}

async function saveShopOrder(name, phone, total) {
  if (!window.sbClient) return;
  try {
    var order = (await window.sbClient.from('orders').insert({
      customer_name: name, customer_phone: phone,
      subtotal: total, total: total, payment_method: 'whatsapp',
      brand: _shopBrand, order_type: 'product'
    }).select().single()).data;
    if (!order) return;
    for (var i = 0; i < _shopCart.length; i++) {
      var c = _shopCart[i];
      await window.sbClient.from('order_items').insert({
        order_id: order.id, product_name: c.n, qty: c.qty, unit_price: c.p, line_total: c.qty * c.p
      });
    }
  } catch (e) {
    console.warn('[tfa-shop] order save failed (WhatsApp still works):', e.message);
  }
}
