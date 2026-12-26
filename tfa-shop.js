/* tfa-shop.js v3 — Shared eYomphakathi Nutrition & Wear storefront engine.
   Preserves existing renderShopPage(brand, emoji) API so nutrition.html
   remains fully compatible and unchanged.
   Uses ONLY real backend data from Supabase (`products`, `categories`,
   optional `product_variants`, `orders`, `order_items`).
   Zero invented products, sizes, colours, prices, or fake order confirmations.
*/
var _shopBrand = null;
var _shopEmoji = '🛍️';
var _shopProducts = [];
var _shopCategories = [];
var _shopVariantsByProduct = {}; // product_id -> array of active variant rows
var _shopVariantsTableAvailable = false;
var _shopActiveCategory = ''; // '' = all, '__saved__' = local wishlist (wear)
var _shopSearchQuery = '';
var _shopCart = []; // { key, id, variantId, n, u, p, qty, size, colour, colourHex, img, maxStock }
var _shopSessionOrders = []; // confirmation history for this browser session only
var _shopWishlist = []; // product IDs saved locally on this device (wear)
var _shopSelectedSize = '';
var _shopSelectedColour = '';
var _shopSelectedVariantId = '';
var _shopDetailQty = 1;
var _shopActiveProductIdx = -1;
var _shopVisibleOrder = []; // indices in _shopProducts matching current view for Prev/Next nav

function escShop(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function safeShopUrl(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-zA-Z0-9._\-\/]+(\?[a-zA-Z0-9._\-\=&%]*)?$/.test(s)) return s;
  return '';
}

function safeHexColour(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s) ? s : '';
}

function formatRand(amount) {
  return 'R' + Number(amount || 0).toFixed(2);
}

function parseWearSizes(product) {
  if (_shopBrand !== 'wear') return [];
  var source = String(product.unit || '') + ' ' + String(product.description || '');
  var m = source.match(/\b(XS|S|M|L|XL|XXL|2XL|3XL)(?:\s*[,\/|]\s*(XS|S|M|L|XL|XXL|2XL|3XL))+/i);
  if (!m) return [];
  var seen = {};
  return m[0].split(/\s*[,\/|]\s*/).map(function (x) { return x.trim().toUpperCase(); }).filter(function (x) {
    if (!x || seen[x]) return false;
    seen[x] = true;
    return true;
  });
}

function getCategoryName(categoryId) {
  if (!categoryId) return '';
  var found = _shopCategories.find(function (c) { return c.id === categoryId; });
  return found ? String(found.name || '') : '';
}

function getProductVariants(productId) {
  return _shopVariantsByProduct[productId] || [];
}

function getVariantColours(productId) {
  var vars = getProductVariants(productId);
  var out = [];
  var seen = {};
  vars.forEach(function (v) {
    var col = String(v.colour || '').trim();
    if (!col) return;
    var key = col.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push({ name: col, hex: safeHexColour(v.colour_hex) });
  });
  return out;
}

function getVariantSizes(productId, colourFilter) {
  var vars = getProductVariants(productId);
  var out = [];
  var seen = {};
  vars.forEach(function (v) {
    if (colourFilter && String(v.colour || '').trim().toLowerCase() !== colourFilter.toLowerCase()) return;
    var sz = String(v.size_label || v.label || '').trim();
    if (!sz) return;
    var key = sz.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(sz);
  });
  return out;
}

function findMatchingVariant(productId, size, colour) {
  var vars = getProductVariants(productId);
  if (!vars.length) return null;
  var sz = String(size || '').trim().toLowerCase();
  var col = String(colour || '').trim().toLowerCase();
  var exact = vars.find(function (v) {
    var vsz = String(v.size_label || v.label || '').trim().toLowerCase();
    var vcol = String(v.colour || '').trim().toLowerCase();
    return (!sz || vsz === sz) && (!col || vcol === col);
  });
  return exact || vars[0];
}

function isProductAvailable(product) {
  var vars = getProductVariants(product.id);
  if (vars.length) {
    return vars.some(function (v) { return v.active !== false && Number(v.stock_qty || 0) > 0; });
  }
  return Boolean(product.in_stock);
}

function getProductDisplayStock(product) {
  var vars = getProductVariants(product.id);
  if (vars.length) {
    var sum = vars.reduce(function (acc, v) { return acc + (v.active !== false ? Math.max(0, Number(v.stock_qty || 0)) : 0); }, 0);
    return { known: true, qty: sum, inStock: sum > 0 };
  }
  return { known: Number(product.stock_qty || 0) > 0, qty: Math.max(0, Number(product.stock_qty || 0)), inStock: Boolean(product.in_stock) };
}

function loadWishlist() {
  try {
    var raw = localStorage.getItem('tfa_wishlist_' + _shopBrand);
    var parsed = raw ? JSON.parse(raw) : [];
    _shopWishlist = Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    _shopWishlist = [];
  }
  updateWishlistBadge();
}

function saveWishlist() {
  try {
    localStorage.setItem('tfa_wishlist_' + _shopBrand, JSON.stringify(_shopWishlist));
  } catch (e) {}
  updateWishlistBadge();
}

function isWishlisted(productId) {
  return _shopWishlist.indexOf(productId) !== -1;
}

function toggleWishlist(productId, evt) {
  if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
  var idx = _shopWishlist.indexOf(productId);
  if (idx === -1) _shopWishlist.push(productId);
  else _shopWishlist.splice(idx, 1);
  saveWishlist();
  renderCategoryChips();
  renderWearRail();
  renderFilteredProducts();
  renderWishlistDrawer();
  if (_shopActiveProductIdx >= 0 && _shopProducts[_shopActiveProductIdx] && _shopProducts[_shopActiveProductIdx].id === productId) {
    var wb = document.getElementById('detailWishBtn');
    if (wb) {
      var saved = isWishlisted(productId);
      wb.classList.toggle('saved', saved);
      wb.setAttribute('aria-pressed', saved ? 'true' : 'false');
      wb.textContent = saved ? '♥ Saved' : '♡ Save';
    }
  }
}

function clearWishlist() {
  _shopWishlist = [];
  saveWishlist();
  if (_shopActiveCategory === '__saved__') _shopActiveCategory = '';
  renderCategoryChips();
  renderFilteredProducts();
  renderWishlistDrawer();
}

function updateWishlistBadge() {
  var countEl = document.getElementById('wishCount');
  if (!countEl) return;
  var n = _shopWishlist.length;
  countEl.textContent = n;
  countEl.style.display = n > 0 ? 'inline-flex' : 'none';
}

function openWishlistDrawer() {
  var d = document.getElementById('wishlistDrawer');
  if (!d) return;
  renderWishlistDrawer();
  d.classList.add('on');
}

function closeWishlistDrawer() {
  var d = document.getElementById('wishlistDrawer');
  if (d) d.classList.remove('on');
}

function renderWishlistDrawer() {
  var body = document.getElementById('wishlistItemsBody');
  if (!body) return;
  var savedProducts = _shopWishlist.map(function (id) {
    return _shopProducts.find(function (p) { return p.id === id; });
  }).filter(Boolean);
  if (!savedProducts.length) {
    body.innerHTML = '<div class="studio-empty compact">No saved pieces yet. Tap the heart on any item to keep it here on this device.</div>';
    return;
  }
  body.innerHTML = savedProducts.map(function (p) {
    var idx = _shopProducts.indexOf(p);
    var img = safeShopUrl(p.image_url);
    var thumb = img
      ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '">'
      : '<div class="mini-placeholder">' + escShop(getMonogram(p.name)) + '</div>';
    return '<div class="wish-line">' +
      '<div class="wish-thumb" onclick="closeWishlistDrawer();openProductDetail(' + idx + ')">' + thumb + '</div>' +
      '<div class="wish-meta">' +
        '<div class="wish-title" onclick="closeWishlistDrawer();openProductDetail(' + idx + ')">' + escShop(p.name) + '</div>' +
        '<div class="meta-line">' + formatRand(p.price) + '</div>' +
        '<div class="wish-actions">' +
          '<button class="link-btn" onclick="closeWishlistDrawer();openProductDetail(' + idx + ')">View</button>' +
          '<button class="link-btn muted" onclick="toggleWishlist(\'' + escShop(p.id) + '\')">Remove</button>' +
        '</div>' +
      '</div></div>';
  }).join('');
}

function getMonogram(name) {
  var clean = String(name || 'TFA').trim().replace(/[^a-zA-Z0-9\s]/g, '');
  var parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase() || 'TF';
}

async function renderShopPage(brand, emoji) {
  _shopBrand = brand;
  _shopEmoji = emoji;
  _shopActiveCategory = '';
  _shopSearchQuery = '';
  _shopVariantsByProduct = {};
  _shopVariantsTableAvailable = false;
  loadSessionHistory();
  if (_shopBrand === 'wear') loadWishlist();

  var grid = document.getElementById('productGrid');
  if (!window.sbClient) {
    if (grid) grid.innerHTML = '<div class="empty-msg">Shop temporarily unavailable — please contact a coach via WhatsApp on the Home page.</div>';
    renderWearRail('unavailable');
    return;
  }

  try {
    // Load categories optionally (never blocks product display if table lacks anon GRANT)
    var catRes = await window.sbClient.from('categories').select('*').eq('active', true).order('sort_order');
    _shopCategories = (!catRes.error && Array.isArray(catRes.data)) ? catRes.data : [];

    var prodRes = await window.sbClient.from('products')
      .select('*').eq('brand', brand).eq('active', true).order('name');
    if (prodRes.error) throw prodRes.error;
    _shopProducts = prodRes.data || [];

    // Optional structured variants (silent fallback when product_variants table is not yet applied)
    if (_shopBrand === 'wear' && _shopProducts.length) {
      try {
        var ids = _shopProducts.map(function (p) { return p.id; });
        var varRes = await window.sbClient.from('product_variants')
          .select('*').in('product_id', ids).eq('active', true).order('sort_order');
        if (!varRes.error && Array.isArray(varRes.data)) {
          _shopVariantsTableAvailable = true;
          varRes.data.forEach(function (v) {
            if (!_shopVariantsByProduct[v.product_id]) _shopVariantsByProduct[v.product_id] = [];
            _shopVariantsByProduct[v.product_id].push(v);
          });
        }
      } catch (ve) {
        _shopVariantsTableAvailable = false;
      }
    }

    // Prune stale wishlist IDs only once live catalogue successfully loaded with rows
    if (_shopBrand === 'wear' && _shopProducts.length && _shopWishlist.length) {
      var liveIds = {};
      _shopProducts.forEach(function (p) { liveIds[p.id] = true; });
      _shopWishlist = _shopWishlist.filter(function (id) { return liveIds[id]; });
      saveWishlist();
    }

    renderCategoryChips();
    renderWearRail();
    renderFilteredProducts();
    updateHeroCount();
    bindShopKeyboard();
  } catch (e) {
    console.warn('[tfa-shop] load failed:', e.message);
    if (grid) grid.innerHTML = '<div class="empty-msg">Unable to load products right now. Please check back shortly or contact a coach via WhatsApp.</div>';
    renderWearRail('error');
  }
}

function updateHeroCount() {
  var el = document.getElementById('heroItemCount');
  if (!el) return;
  if (!_shopProducts.length) {
    el.textContent = 'Live catalogue';
    return;
  }
  el.textContent = _shopProducts.length + ' piece' + (_shopProducts.length === 1 ? '' : 's') + ' available';
}

function renderWearRail(state) {
  var track = document.getElementById('wearRailTrack');
  if (!track) return;
  if (state === 'unavailable' || state === 'error') {
    track.innerHTML = '<div class="rail-empty-card">' +
      '<div class="rail-empty-eyebrow">Studio Rail</div>' +
      '<div class="rail-empty-title">Live Catalogue Temporarily Unavailable</div>' +
      '<p>Please refresh shortly or reach out to the academy on WhatsApp for current eYomphakathi Wear availability.</p>' +
      '</div>';
    return;
  }
  if (!_shopProducts.length) {
    track.innerHTML = '<div class="rail-empty-card">' +
      '<div class="rail-empty-eyebrow">Official Sportswear Rail</div>' +
      '<div class="rail-empty-title">Awaiting Published Pieces</div>' +
      '<p>New eYomphakathi Wear garments added in the Owner Dashboard appear automatically on this rail with live stock and pricing.</p>' +
      '</div>';
    return;
  }
  track.innerHTML = _shopProducts.map(function (p, idx) {
    var img = safeShopUrl(p.image_url);
    var cat = getCategoryName(p.category_id);
    var avail = isProductAvailable(p);
    var colours = getVariantColours(p.id);
    var dotsHtml = colours.length
      ? '<span class="rail-dots">' + colours.slice(0, 4).map(function (c) {
          return '<i title="' + escShop(c.name) + '" style="background:' + (c.hex || '#cfc9be') + '"></i>';
        }).join('') + '</span>'
      : '';
    var garmentVisual = img
      ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '" loading="lazy">'
      : '<div class="garment-placeholder">' +
          '<span class="garment-monogram">' + escShop(getMonogram(p.name)) + '</span>' +
          '<span class="garment-sub">' + escShop(cat || 'TFA Wear') + '</span>' +
        '</div>';
    return '<button type="button" class="rail-item' + (!avail ? ' sold' : '') + '" onclick="openProductDetail(' + idx + ')" aria-label="View ' + escShop(p.name) + '">' +
      '<span class="rail-hook" aria-hidden="true"></span>' +
      '<span class="rail-garment">' + garmentVisual +
        (!avail ? '<span class="rail-sold-tag">Out of stock</span>' : '') +
      '</span>' +
      '<span class="rail-caption">' +
        '<span class="rail-name">' + escShop(p.name) + '</span>' +
        '<span class="rail-price">' + formatRand(p.price) + dotsHtml + '</span>' +
      '</span>' +
    '</button>';
  }).join('');
}

function scrollWearRail(dir) {
  var scroller = document.getElementById('wearRailScroll');
  if (!scroller) return;
  var step = Math.max(260, Math.round(scroller.clientWidth * 0.72));
  scroller.scrollBy({ left: dir * step, behavior: 'smooth' });
}

function renderCategoryChips() {
  var wrap = document.getElementById('categoryChips');
  if (!wrap) return;
  var usedIds = {};
  _shopProducts.forEach(function (p) { if (p.category_id) usedIds[p.category_id] = true; });
  var relevant = _shopCategories.filter(function (c) { return usedIds[c.id]; });
  var hasSavedTab = _shopBrand === 'wear' && _shopWishlist.length > 0;

  if (!relevant.length && !hasSavedTab) {
    wrap.innerHTML = '';
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = 'flex';
  var html = '<button type="button" class="chip' + (!_shopActiveCategory ? ' active' : '') + '" onclick="setShopCategory(\'\')">All' +
    (_shopBrand === 'wear' && _shopProducts.length ? ' <span class="chip-n">' + _shopProducts.length + '</span>' : '') + '</button>';
  html += relevant.map(function (c) {
    var cnt = _shopProducts.filter(function (p) { return p.category_id === c.id; }).length;
    return '<button type="button" class="chip' + (_shopActiveCategory === c.id ? ' active' : '') + '" onclick="setShopCategory(\'' + escShop(c.id) + '\')">' +
      escShop(c.name) + (_shopBrand === 'wear' ? ' <span class="chip-n">' + cnt + '</span>' : '') + '</button>';
  }).join('');
  if (hasSavedTab) {
    html += '<button type="button" class="chip' + (_shopActiveCategory === '__saved__' ? ' active' : '') + '" onclick="setShopCategory(\'__saved__\')">Saved <span class="chip-n">' + _shopWishlist.length + '</span></button>';
  }
  wrap.innerHTML = html;
}

function setShopCategory(catId) {
  _shopActiveCategory = catId;
  renderCategoryChips();
  renderFilteredProducts();
}

function onShopSearch(val) {
  _shopSearchQuery = String(val || '').trim().toLowerCase();
  renderFilteredProducts();
}

function getFilteredProducts() {
  return _shopProducts.filter(function (p) {
    if (_shopActiveCategory === '__saved__') {
      if (!isWishlisted(p.id)) return false;
    } else if (_shopActiveCategory && p.category_id !== _shopActiveCategory) {
      return false;
    }
    if (_shopSearchQuery) {
      var cat = getCategoryName(p.category_id);
      var varText = getProductVariants(p.id).map(function (v) {
        return (v.size_label || v.label || '') + ' ' + (v.colour || '');
      }).join(' ');
      var hay = ((p.name || '') + ' ' + (p.description || '') + ' ' + (p.unit || '') + ' ' + cat + ' ' + varText).toLowerCase();
      if (hay.indexOf(_shopSearchQuery) === -1) return false;
    }
    return true;
  });
}

function getCartQtyForProduct(productId) {
  return _shopCart.reduce(function (s, c) { return c.id === productId ? s + c.qty : s; }, 0);
}

function renderWearCardHtml(p, idx) {
  var img = safeShopUrl(p.image_url);
  var cat = getCategoryName(p.category_id);
  var inQty = getCartQtyForProduct(p.id);
  var stock = getProductDisplayStock(p);
  var outBadge = !stock.inStock
    ? '<span class="stock-pill out">Out of stock</span>'
    : (stock.known && stock.qty > 0 && stock.qty < 5
        ? '<span class="stock-pill low">Only ' + escShop(stock.qty) + ' left</span>'
        : (inQty > 0 ? '<span class="stock-pill inbag">In bag · ' + inQty + '</span>' : ''));
  var mediaHtml = img
    ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '" loading="lazy">'
    : '<div class="media-placeholder studio">' +
        '<span class="ph-monogram">' + escShop(getMonogram(p.name)) + '</span>' +
        '<span class="ph-caption">' + escShop(cat || 'eYomphakathi Wear') + '</span>' +
      '</div>';
  var saved = isWishlisted(p.id);
  var colours = getVariantColours(p.id);
  var varSizes = getVariantSizes(p.id, '');
  var sizes = varSizes.length ? varSizes : parseWearSizes(p);
  var dotsHtml = colours.length
    ? '<div class="swatch-row" aria-label="Available colours">' + colours.slice(0, 5).map(function (c) {
        return '<span class="swatch-dot" title="' + escShop(c.name) + '" style="background:' + (c.hex || '#cfc9be') + '"></span>';
      }).join('') + '</div>'
    : '';
  var metaLine = sizes.length ? sizes.join(' · ') : (p.unit && p.unit !== 'Each' ? p.unit : '');

  return '<article class="wear-card">' +
    '<div class="wear-media" onclick="openProductDetail(' + idx + ')">' +
      mediaHtml +
      outBadge +
      '<button type="button" class="wish-btn' + (saved ? ' saved' : '') + '" aria-label="' + (saved ? 'Remove from saved' : 'Save item') + '" aria-pressed="' + (saved ? 'true' : 'false') + '" onclick="toggleWishlist(\'' + escShop(p.id) + '\',event)">' + (saved ? '♥' : '♡') + '</button>' +
      '<div class="wear-hover-cta">' + (stock.inStock ? 'View Piece' : 'View Details') + '</div>' +
    '</div>' +
    '<div class="wear-body" onclick="openProductDetail(' + idx + ')">' +
      (cat ? '<div class="wear-cat">' + escShop(cat) + '</div>' : '') +
      '<div class="wear-name">' + escShop(p.name) + '</div>' +
      (metaLine ? '<div class="meta-line">' + escShop(metaLine) + '</div>' : '') +
      '<div class="wear-foot">' +
        '<span class="wear-price">' + formatRand(p.price) + '</span>' +
        dotsHtml +
      '</div>' +
    '</div></article>';
}

function renderFilteredProducts() {
  var grid = document.getElementById('productGrid');
  if (!grid) return;
  if (!_shopProducts.length) {
    _shopVisibleOrder = [];
    if (_shopBrand === 'wear') {
      grid.innerHTML = '<div class="studio-empty">' +
        '<div class="studio-empty-eyebrow">eYomphakathi Wear</div>' +
        '<h3>Collection Coming Soon</h3>' +
        '<p>No Wear products are currently visible from the live catalogue. As soon as the Owner publishes items in Dashboard → Nutrition &amp; Wear, they will appear automatically on the display rail and in this showroom grid.</p>' +
        '</div>';
    } else {
      grid.innerHTML = '<div class="empty-msg">No eYomphakathi Nutrition products are published yet. The Owner can add products, photos, categories, and prices in Dashboard → Nutrition &amp; Wear.</div>';
    }
    return;
  }

  var list = getFilteredProducts();
  _shopVisibleOrder = list.map(function (p) { return _shopProducts.indexOf(p); });

  if (!list.length) {
    grid.innerHTML = '<div class="empty-msg">' +
      (_shopActiveCategory === '__saved__'
        ? 'No saved pieces yet. Tap the heart on any item to save it on this device.'
        : 'No items match your current search or filter.') +
      '</div>';
    return;
  }

  if (_shopBrand === 'wear') {
    var resultNote = document.getElementById('collectionCount');
    if (resultNote) resultNote.textContent = list.length + ' piece' + (list.length === 1 ? '' : 's');

    // Group dynamically by real category_id ONLY when viewing All with >=2 real categories present
    var catGroups = {};
    var catOrder = [];
    list.forEach(function (p) {
      var cid = p.category_id && getCategoryName(p.category_id) ? p.category_id : '__none__';
      if (!catGroups[cid]) { catGroups[cid] = []; catOrder.push(cid); }
      catGroups[cid].push(p);
    });
    var showGrouped = !_shopActiveCategory && !_shopSearchQuery && catOrder.length > 1 && !(catOrder.length === 1 && catOrder[0] === '__none__');

    if (showGrouped) {
      grid.className = 'collections-stack';
      grid.innerHTML = catOrder.map(function (cid) {
        var heading = cid === '__none__' ? 'Collection' : getCategoryName(cid);
        var items = catGroups[cid];
        return '<section class="collection-group">' +
          '<div class="group-head"><h3>' + escShop(heading) + '</h3><span>' + items.length + ' item' + (items.length === 1 ? '' : 's') + '</span></div>' +
          '<div class="product-grid">' + items.map(function (p) { return renderWearCardHtml(p, _shopProducts.indexOf(p)); }).join('') + '</div>' +
        '</section>';
      }).join('');
    } else {
      grid.className = 'product-grid';
      grid.innerHTML = list.map(function (p) { return renderWearCardHtml(p, _shopProducts.indexOf(p)); }).join('');
    }
    return;
  }

  // Nutrition card layout (100% preserved)
  grid.innerHTML = list.map(function (p) {
    var idx = _shopProducts.indexOf(p);
    var img = safeShopUrl(p.image_url);
    var inQty = getCartQtyForProduct(p.id);
    var outBadge = !p.in_stock ? '<span class="stock-pill out">Out of stock</span>' : (p.stock_qty > 0 && p.stock_qty < 5 ? '<span class="stock-pill low">Only ' + escShop(p.stock_qty) + ' left</span>' : '');
    var mediaHtml = img
      ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '" loading="lazy">'
      : '<div class="media-placeholder">' + _shopEmoji + '</div>';

    return '<article class="nut-card">' +
      '<div class="nut-media" onclick="openProductDetail(' + idx + ')">' + mediaHtml + outBadge + '</div>' +
      '<div class="nut-body">' +
        '<div class="nut-name" onclick="openProductDetail(' + idx + ')">' + escShop(p.name) + '</div>' +
        '<div class="meta-line">' + escShop(p.unit || 'Each') + '</div>' +
        (p.description ? '<p class="nut-desc">' + escShop(p.description) + '</p>' : '') +
        '<div class="nut-foot">' +
          '<span class="nut-price">' + formatRand(p.price) + '</span>' +
          (inQty > 0
            ? '<div class="qty-pill"><button onclick="quickAdjustById(\'' + escShop(p.id) + '\',-1)">−</button><span>' + inQty + '</span><button onclick="quickAdjustById(\'' + escShop(p.id) + '\',1)">+</button></div>'
            : '<button class="add-btn" ' + (!p.in_stock ? 'disabled' : '') + ' onclick="addToShopCart(' + idx + ')">' + (p.in_stock ? '+ Add' : 'Unavailable') + '</button>') +
        '</div>' +
      '</div></article>';
  }).join('');
}

function getActiveDetailVariant(product) {
  if (!product) return null;
  var vars = getProductVariants(product.id);
  if (!vars.length) return null;
  return findMatchingVariant(product.id, _shopSelectedSize, _shopSelectedColour);
}

function openProductDetail(idx) {
  var p = _shopProducts[idx];
  if (!p) return;
  _shopActiveProductIdx = idx;
  _shopDetailQty = 1;

  var vars = getProductVariants(p.id);
  var colours = getVariantColours(p.id);
  var parsedSizes = parseWearSizes(p);

  if (vars.length) {
    _shopSelectedColour = colours.length ? colours[0].name : '';
    var colSizes = getVariantSizes(p.id, _shopSelectedColour);
    _shopSelectedSize = colSizes.length ? colSizes[0] : '';
    var mv = findMatchingVariant(p.id, _shopSelectedSize, _shopSelectedColour);
    _shopSelectedVariantId = mv ? mv.id : '';
  } else {
    _shopSelectedColour = '';
    _shopSelectedSize = parsedSizes.length ? parsedSizes[0] : '';
    _shopSelectedVariantId = '';
  }

  var modal = document.getElementById('detailModal');
  var body = document.getElementById('detailBody');
  if (!modal || !body) { addToShopCart(idx); return; }

  renderDetailBody();
  modal.classList.add('on');
}

function stepDetailProduct(dir) {
  var order = _shopVisibleOrder.length ? _shopVisibleOrder : _shopProducts.map(function (_, i) { return i; });
  if (order.length <= 1) return;
  var pos = order.indexOf(_shopActiveProductIdx);
  if (pos === -1) pos = 0;
  var nextPos = (pos + dir + order.length) % order.length;
  openProductDetail(order[nextPos]);
}

function adjustDetailQty(delta) {
  var p = _shopProducts[_shopActiveProductIdx];
  if (!p) return;
  var mv = getActiveDetailVariant(p);
  var maxStock = mv ? Math.max(0, Number(mv.stock_qty || 0)) : (Number(p.stock_qty || 0) > 0 ? Number(p.stock_qty) : 99);
  if (maxStock === 0) return;
  _shopDetailQty = Math.min(maxStock, Math.max(1, _shopDetailQty + delta));
  var qEl = document.getElementById('detailQtyVal');
  if (qEl) qEl.textContent = String(_shopDetailQty);
}

function renderDetailBody() {
  var p = _shopProducts[_shopActiveProductIdx];
  var body = document.getElementById('detailBody');
  if (!p || !body) return;

  var img = safeShopUrl(p.image_url);
  var cat = getCategoryName(p.category_id);
  var vars = getProductVariants(p.id);
  var colours = getVariantColours(p.id);
  var varSizes = vars.length ? getVariantSizes(p.id, _shopSelectedColour) : [];
  var sizes = vars.length ? varSizes : parseWearSizes(p);
  var mv = getActiveDetailVariant(p);

  var displayPrice = (mv && mv.price_override != null && Number(mv.price_override) >= 0) ? Number(mv.price_override) : Number(p.price || 0);
  var avail = mv ? (mv.active !== false && Number(mv.stock_qty || 0) > 0) : Boolean(p.in_stock);
  var stockQty = mv ? Math.max(0, Number(mv.stock_qty || 0)) : Math.max(0, Number(p.stock_qty || 0));
  var stockLabel = avail
    ? (mv ? ('In stock · ' + stockQty + ' available') : (stockQty > 0 ? ('In stock · ' + stockQty + ' available') : 'Available'))
    : 'Currently out of stock';

  if (_shopBrand === 'wear') {
    var orderCount = _shopVisibleOrder.length || _shopProducts.length;
    var coloursHtml = colours.length
      ? '<div class="detail-group"><div class="detail-label">Colour: <strong>' + escShop(_shopSelectedColour) + '</strong></div><div class="colour-row">' +
          colours.map(function (c) {
            var active = c.name.toLowerCase() === _shopSelectedColour.toLowerCase();
            return '<button type="button" class="colour-pill' + (active ? ' active' : '') + '" onclick="pickColour(\'' + escShop(c.name) + '\')">' +
              (c.hex ? '<span class="swatch-dot" style="background:' + c.hex + '"></span>' : '') +
              escShop(c.name) + '</button>';
          }).join('') + '</div></div>'
      : '';

    var sizesHtml = sizes.length
      ? '<div class="detail-group"><div class="detail-label">Size</div><div class="size-row">' +
          sizes.map(function (sz) {
            var active = sz === _shopSelectedSize;
            return '<button type="button" class="size-btn' + (active ? ' active' : '') + '" onclick="pickSize(\'' + escShop(sz) + '\',this)">' + escShop(sz) + '</button>';
          }).join('') + '</div></div>'
      : '<div class="detail-note">Confirm preferred size in checkout note or on WhatsApp.</div>';

    var saved = isWishlisted(p.id);
    var navHtml = orderCount > 1
      ? '<div class="detail-nav">' +
          '<button type="button" class="nav-arrow" onclick="stepDetailProduct(-1)" aria-label="Previous piece">←</button>' +
          '<button type="button" class="nav-arrow" onclick="stepDetailProduct(1)" aria-label="Next piece">→</button>' +
        '</div>'
      : '';

    body.innerHTML =
      '<div class="floating-panel-grid">' +
        '<div class="detail-media wear">' +
          (img ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '">' : '<div class="media-placeholder studio lg"><span class="ph-monogram">' + escShop(getMonogram(p.name)) + '</span><span class="ph-caption">' + escShop(cat || 'eYomphakathi Wear') + '</span></div>') +
          navHtml +
        '</div>' +
        '<div class="detail-info">' +
          '<div class="detail-top-row">' +
            '<span class="detail-eyebrow">' + escShop(cat || 'eYomphakathi Wear') + '</span>' +
            '<button type="button" class="close-x" onclick="closeDetailModal()" aria-label="Close">×</button>' +
          '</div>' +
          '<h3 class="detail-title">' + escShop(p.name) + '</h3>' +
          '<div class="detail-price">' + formatRand(displayPrice) + (p.unit && p.unit !== 'Each' ? ' <span class="meta-line">· ' + escShop(p.unit) + '</span>' : '') + '</div>' +
          '<div class="detail-stock' + (!avail ? ' out' : '') + '">' + escShop(stockLabel) + '</div>' +
          (p.description ? '<p class="detail-desc">' + escShop(p.description) + '</p>' : '') +
          coloursHtml +
          sizesHtml +
          '<div class="detail-qty-row">' +
            '<span class="detail-label" style="margin:0">Quantity</span>' +
            '<div class="qty-stepper">' +
              '<button type="button" onclick="adjustDetailQty(-1)" aria-label="Decrease quantity">−</button>' +
              '<span id="detailQtyVal">' + _shopDetailQty + '</span>' +
              '<button type="button" onclick="adjustDetailQty(1)" aria-label="Increase quantity">+</button>' +
            '</div>' +
          '</div>' +
          '<div class="detail-actions wear">' +
            '<button type="button" class="add-bag-btn" ' + (!avail ? 'disabled' : '') + ' onclick="addActiveDetailToCart()">' + (avail ? 'Add to Bag' : 'Out of Stock') + '</button>' +
            '<button type="button" id="detailWishBtn" class="save-detail-btn' + (saved ? ' saved' : '') + '" aria-pressed="' + (saved ? 'true' : 'false') + '" onclick="toggleWishlist(\'' + escShop(p.id) + '\')">' + (saved ? '♥ Saved' : '♡ Save') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    return;
  }

  // Nutrition detail sheet (preserved)
  body.innerHTML =
    '<div class="detail-media">' + (img ? '<img src="' + escShop(img) + '" alt="' + escShop(p.name) + '">' : '<div class="media-placeholder lg">' + _shopEmoji + '</div>') + '</div>' +
    '<h3>' + escShop(p.name) + '</h3>' +
    '<div class="detail-price">' + formatRand(displayPrice) + ' <span class="meta-line">· ' + escShop(p.unit || 'Each') + '</span></div>' +
    '<div class="detail-stock">' + escShop(stockLabel) + '</div>' +
    (p.description ? '<p class="detail-desc">' + escShop(p.description) + '</p>' : '') +
    '<div class="detail-actions">' +
      '<button class="checkout-btn" style="width:100%" ' + (!avail ? 'disabled' : '') + ' onclick="addActiveDetailToCart()">' +
      (avail ? '+ Add to Cart' : 'Out of Stock') + '</button>' +
    '</div>';
}

function closeDetailModal() {
  var modal = document.getElementById('detailModal');
  if (modal) modal.classList.remove('on');
}

function pickColour(col) {
  _shopSelectedColour = col;
  var p = _shopProducts[_shopActiveProductIdx];
  if (p) {
    var colSizes = getVariantSizes(p.id, col);
    if (colSizes.length && colSizes.indexOf(_shopSelectedSize) === -1) _shopSelectedSize = colSizes[0];
    var mv = findMatchingVariant(p.id, _shopSelectedSize, _shopSelectedColour);
    _shopSelectedVariantId = mv ? mv.id : '';
  }
  _shopDetailQty = 1;
  renderDetailBody();
}

function pickSize(sz, btn) {
  _shopSelectedSize = sz;
  var p = _shopProducts[_shopActiveProductIdx];
  if (p && getProductVariants(p.id).length) {
    var mv = findMatchingVariant(p.id, _shopSelectedSize, _shopSelectedColour);
    _shopSelectedVariantId = mv ? mv.id : '';
    _shopDetailQty = 1;
    renderDetailBody();
    return;
  }
  if (btn && btn.parentNode) {
    Array.prototype.forEach.call(btn.parentNode.querySelectorAll('.chip, .size-btn'), function (el) {
      el.classList.toggle('active', el === btn);
    });
  }
}

function addActiveDetailToCart() {
  if (_shopActiveProductIdx < 0) return;
  addToShopCart(_shopActiveProductIdx, _shopSelectedSize, _shopSelectedColour, _shopDetailQty);
  closeDetailModal();
  if (_shopBrand === 'wear') openCartDrawer();
}

function addToShopCart(idx, size, colour, qtyToAdd) {
  var p = _shopProducts[idx];
  if (!p) return;
  var vars = getProductVariants(p.id);
  var mv = vars.length ? findMatchingVariant(p.id, size, colour) : null;
  var avail = mv ? (mv.active !== false && Number(mv.stock_qty || 0) > 0) : Boolean(p.in_stock);
  if (!avail) return;

  var sz = size || (mv ? String(mv.size_label || mv.label || '') : '');
  var col = colour || (mv ? String(mv.colour || '') : '');
  var colHex = mv ? safeHexColour(mv.colour_hex) : '';
  var unitPrice = (mv && mv.price_override != null && Number(mv.price_override) >= 0) ? Number(mv.price_override) : Number(p.price || 0);
  var maxStock = mv ? Math.max(0, Number(mv.stock_qty || 0)) : (Number(p.stock_qty || 0) > 0 ? Number(p.stock_qty) : 0);
  var addN = Math.max(1, parseInt(qtyToAdd || 1, 10));
  var key = p.id + '::' + sz + '::' + col;

  var existing = _shopCart.find(function (c) { return c.key === key; });
  if (existing) {
    var nextQty = existing.qty + addN;
    existing.qty = maxStock > 0 ? Math.min(maxStock, nextQty) : nextQty;
  } else {
    _shopCart.push({
      key: key,
      id: p.id,
      variantId: mv ? mv.id : '',
      n: p.name,
      u: p.unit,
      p: unitPrice,
      qty: maxStock > 0 ? Math.min(maxStock, addN) : addN,
      size: sz,
      colour: col,
      colourHex: colHex,
      img: safeShopUrl(p.image_url),
      maxStock: maxStock
    });
  }
  updateCartBar();
  renderFilteredProducts();
}

function quickAdjustById(productId, delta) {
  var idx = _shopCart.findIndex(function (c) { return c.id === productId; });
  if (idx === -1) return;
  changeCartQty(idx, delta);
}

function changeCartQty(cartIdx, delta) {
  var item = _shopCart[cartIdx];
  if (!item) return;
  var next = item.qty + delta;
  if (item.maxStock > 0 && next > item.maxStock) next = item.maxStock;
  item.qty = next;
  if (item.qty <= 0) _shopCart.splice(cartIdx, 1);
  updateCartBar();
  renderCartDrawer();
  renderFilteredProducts();
}

function removeCartItem(cartIdx) {
  if (cartIdx < 0 || cartIdx >= _shopCart.length) return;
  _shopCart.splice(cartIdx, 1);
  updateCartBar();
  renderCartDrawer();
  renderFilteredProducts();
}

function updateCartBar() {
  var totalQty = _shopCart.reduce(function (s, c) { return s + c.qty; }, 0);
  var totalPrice = _shopCart.reduce(function (s, c) { return s + c.qty * c.p; }, 0);
  var bar = document.getElementById('cartBar');
  var summary = document.getElementById('cartSummary');
  if (bar && summary) {
    bar.classList.toggle('on', totalQty > 0);
    summary.textContent = totalQty + ' item' + (totalQty === 1 ? '' : 's') + ' · ' + formatRand(totalPrice);
  }
  var bagCount = document.getElementById('bagCount');
  if (bagCount) {
    bagCount.textContent = totalQty;
    bagCount.style.display = totalQty > 0 ? 'inline-flex' : 'none';
  }
}

function openCartDrawer() {
  var d = document.getElementById('cartDrawer');
  if (!d) return;
  renderCartDrawer();
  d.classList.add('on');
}

function closeCartDrawer() {
  var d = document.getElementById('cartDrawer');
  if (d) d.classList.remove('on');
}

function renderCartDrawer() {
  var body = document.getElementById('cartItemsBody');
  var totalEl = document.getElementById('cartTotalVal');
  var subEl = document.getElementById('cartSubtotalVal');
  if (!body) return;
  if (!_shopCart.length) {
    body.innerHTML = _shopBrand === 'wear'
      ? '<div class="studio-empty compact">Your bag is currently empty.</div>'
      : '<div class="empty-msg" style="padding:18px">Your cart is empty.</div>';
    if (totalEl) totalEl.textContent = 'R0.00';
    if (subEl) subEl.textContent = 'R0.00';
    return;
  }
  var total = _shopCart.reduce(function (s, c) { return s + c.qty * c.p; }, 0);
  body.innerHTML = _shopCart.map(function (c, i) {
    var variantTags = '';
    if (c.size) variantTags += ' <span class="size-tag">' + escShop(c.size) + '</span>';
    if (c.colour) variantTags += ' <span class="size-tag alt">' + (c.colourHex ? '<i style="background:' + c.colourHex + '"></i>' : '') + escShop(c.colour) + '</span>';

    if (_shopBrand === 'wear') {
      var thumb = c.img
        ? '<img src="' + escShop(c.img) + '" alt="' + escShop(c.n) + '">'
        : '<div class="mini-placeholder">' + escShop(getMonogram(c.n)) + '</div>';
      return '<div class="cart-line wear">' +
        '<div class="cart-thumb">' + thumb + '</div>' +
        '<div class="cart-meta">' +
          '<div class="cart-title-row"><strong>' + escShop(c.n) + '</strong><span class="cart-line-total">' + formatRand(c.qty * c.p) + '</span></div>' +
          '<div class="cart-tags">' + variantTags + '</div>' +
          '<div class="meta-line">' + formatRand(c.p) + ' each</div>' +
          '<div class="cart-controls">' +
            '<div class="qty-pill"><button type="button" onclick="changeCartQty(' + i + ',-1)" aria-label="Decrease">−</button><span>' + c.qty + '</span><button type="button" onclick="changeCartQty(' + i + ',1)" aria-label="Increase">+</button></div>' +
            '<button type="button" class="link-btn muted" onclick="removeCartItem(' + i + ')">Remove</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }

    return '<div class="cart-line">' +
      '<div><strong>' + escShop(c.n) + '</strong>' + variantTags +
      '<div class="meta-line">' + formatRand(c.p) + ' each</div></div>' +
      '<div class="qty-pill"><button onclick="changeCartQty(' + i + ',-1)">−</button><span>' + c.qty + '</span><button onclick="changeCartQty(' + i + ',1)">+</button></div>' +
      '</div>';
  }).join('');
  if (totalEl) totalEl.textContent = formatRand(total);
  if (subEl) subEl.textContent = formatRand(total);
}

async function submitShopCheckout() {
  if (!_shopCart.length) return;
  var nameEl = document.getElementById('chkName');
  var phoneEl = document.getElementById('chkPhone');
  var notesEl = document.getElementById('chkNotes');
  var msgEl = document.getElementById('chkMsg');
  var submitBtn = document.getElementById('chkSubmitBtn');
  var name = nameEl ? nameEl.value.trim() : '';
  var phone = phoneEl ? phoneEl.value.trim() : '';
  var notes = notesEl ? notesEl.value.trim() : '';
  if (!name || !phone) {
    if (msgEl) msgEl.textContent = 'Please enter your full name and phone / WhatsApp number.';
    return;
  }
  if (submitBtn) submitBtn.disabled = true;
  if (msgEl) msgEl.textContent = 'Processing order…';

  var total = _shopCart.reduce(function (s, c) { return s + c.qty * c.p; }, 0);
  var lines = _shopCart.map(function (c) {
    var vLabel = [c.colour, c.size].filter(Boolean).join(', ');
    return c.qty + 'x ' + c.n + (vLabel ? ' (' + vLabel + ')' : '') + ' — ' + formatRand(c.qty * c.p);
  });

  var saveResult = await saveShopOrder(name, phone, total, notes);
  var refLabel = saveResult.ok ? saveResult.receiptNo : ('WA-' + Date.now().toString().slice(-5));
  var waMsg = 'Hi Total Fitness Academy, I would like to order from eYomphakathi ' +
    (_shopBrand === 'wear' ? 'Wear' : 'Nutrition') + ':\n' + lines.join('\n') +
    '\nTotal: ' + formatRand(total) +
    (saveResult.ok ? '\nOrder Ref: ' + saveResult.receiptNo : '\nDraft Ref: ' + refLabel + ' (please confirm availability)') +
    '\nName: ' + name + '\nPhone: ' + phone +
    (notes ? '\nNotes: ' + notes : '');
  var waUrl = 'https://wa.me/27679818629?text=' + encodeURIComponent(waMsg);

  var record = {
    ref: refLabel,
    savedOnline: saveResult.ok,
    total: total,
    items: lines,
    createdAt: new Date().toLocaleString(),
    waUrl: waUrl
  };
  _shopSessionOrders.unshift(record);
  saveSessionHistory();

  var confEl = document.getElementById('orderConfirmation');
  if (confEl) {
    if (saveResult.ok) {
      confEl.innerHTML = '<div class="confirm-card saved">' +
        '<h4>Order Saved to Academy</h4>' +
        '<p>Order reference: <strong>' + escShop(saveResult.receiptNo) + '</strong><br>Total: <strong>' + formatRand(total) + '</strong></p>' +
        '<p class="confirm-sub">Complete confirmation and payment arrangement with the academy on WhatsApp.</p>' +
        '<a class="checkout-btn wa" style="display:block;text-align:center;text-decoration:none;margin-top:10px" href="' + escShop(waUrl) + '" target="_blank" rel="noopener">Confirm on WhatsApp</a></div>';
    } else {
      confEl.innerHTML = '<div class="confirm-card pending">' +
        '<h4>Online Save Not Confirmed</h4>' +
        '<p>We could not confirm this order in the database right now' +
        (saveResult.reason ? ' (' + escShop(saveResult.reason) + ')' : '') +
        '. Your bag summary is ready below — send it directly on WhatsApp to confirm your order with the academy.</p>' +
        '<p>Draft total: <strong>' + formatRand(total) + '</strong></p>' +
        '<a class="checkout-btn wa" style="display:block;text-align:center;text-decoration:none;margin-top:10px" href="' + escShop(waUrl) + '" target="_blank" rel="noopener">Send Order Summary on WhatsApp</a></div>';
    }
    confEl.style.display = 'block';
  }
  if (msgEl) msgEl.textContent = '';
  if (submitBtn) submitBtn.disabled = false;

  // Clear bag only after handing user the confirmation card
  _shopCart = [];
  updateCartBar();
  renderCartDrawer();
  renderFilteredProducts();
  renderSessionHistory();
}

async function saveShopOrder(name, phone, total, notes) {
  if (!window.sbClient) {
    return { ok: false, receiptNo: '', orderId: '', reason: 'offline' };
  }
  try {
    var { data: order, error } = await window.sbClient.from('orders').insert({
      customer_name: name,
      customer_phone: phone,
      subtotal: total,
      total: total,
      payment_method: 'whatsapp',
      brand: _shopBrand,
      order_type: 'product',
      notes: notes || null
    }).select().single();

    if (error || !order) {
      return {
        ok: false,
        receiptNo: '',
        orderId: '',
        reason: error && error.code === '42501' ? 'order confirmation requires WhatsApp' : 'server could not save'
      };
    }
    for (var i = 0; i < _shopCart.length; i++) {
      var c = _shopCart[i];
      var vLabel = [c.colour, c.size].filter(Boolean).join(', ');
      await window.sbClient.from('order_items').insert({
        order_id: order.id,
        product_id: c.id,
        product_name: c.n + (vLabel ? ' (' + vLabel + ')' : ''),
        qty: c.qty,
        unit_price: c.p,
        line_total: c.qty * c.p
      });
    }
    return {
      ok: true,
      receiptNo: order.receipt_no || String(order.id).slice(0, 8).toUpperCase(),
      orderId: order.id,
      reason: ''
    };
  } catch (e) {
    console.warn('[tfa-shop] order save failed (WhatsApp flow still available):', e.message);
    return { ok: false, receiptNo: '', orderId: '', reason: 'connection issue' };
  }
}

function loadSessionHistory() {
  try {
    var raw = sessionStorage.getItem('tfa_orders_' + _shopBrand);
    _shopSessionOrders = raw ? JSON.parse(raw) : [];
  } catch (e) { _shopSessionOrders = []; }
  renderSessionHistory();
}

function saveSessionHistory() {
  try {
    sessionStorage.setItem('tfa_orders_' + _shopBrand, JSON.stringify(_shopSessionOrders.slice(0, 10)));
  } catch (e) {}
}

function renderSessionHistory() {
  var wrap = document.getElementById('sessionHistory');
  if (!wrap) return;
  if (!_shopSessionOrders.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = '<div class="history-box"><h4>Recent Orders (This Session)</h4>' +
    _shopSessionOrders.map(function (o) {
      var statusNote = o.savedOnline === false ? ' · WhatsApp draft' : '';
      return '<div class="history-row"><span><strong>' + escShop(o.ref) + '</strong>' + escShop(statusNote) + ' · ' + formatRand(o.total) + '</span><span>' + escShop(o.createdAt) + '</span></div>';
    }).join('') + '</div>';
}

function bindShopKeyboard() {
  if (window._tfaShopKeyBound) return;
  window._tfaShopKeyBound = true;
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeDetailModal();
      closeCartDrawer();
      closeWishlistDrawer();
      if (typeof closeSearchBar === 'function') closeSearchBar();
    } else if (_shopBrand === 'wear') {
      var modal = document.getElementById('detailModal');
      if (modal && modal.classList.contains('on')) {
        if (e.key === 'ArrowRight') stepDetailProduct(1);
        else if (e.key === 'ArrowLeft') stepDetailProduct(-1);
      }
    }
  });
}

// Backwards-compatible alias
function checkoutWhatsApp() { openCartDrawer(); }
