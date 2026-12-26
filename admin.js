/* admin.js v4.0 — Total Fitness Academy V2 Owner/Manager Dashboard.
   SECURITY MODEL (matches TFA-corrected-migrations-004-to-011.sql):
   - Owner (role === 'owner'): global access across all branches & settings.
   - Manager (role === 'manager'): strictly scoped to admin_users.branch_id.
     A Manager with NULL branch_id has NO branch-wide access.
   - Coach / Staff (role === 'coach' | 'staff'): branch-scoped operations only.
   RLS on Supabase remains the real security boundary. Client-side checks
   prevent unauthorized UI actions and align strictly with backend policies.
*/

let currentTab = 'overview';
let _allOrders = [], _allBookings = [], _allProducts = [], _allMembers = [], _allClasses = [], _allEvents = [], _allNews = [];
let _allCategories = [], _allPricing = [], _allAthletes = [], _allCampaigns = [], _allMedia = [];
let _productBrandFilter = '';
let CURRENT_ADMIN = null;   // { id, full_name, role, branch_id }
let BRANCH_CACHE = [];      // [{ id, slug, coach_name, area, whatsapp, branch_name, active }]

// ── Escaping & Safe URL helpers ──────────────────────────────────────────────
function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function safeUrl(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-zA-Z0-9._\-\/]+(\?[a-zA-Z0-9._\-\=&%]*)?$/.test(s)) return s;
  return '';
}

function explainSchemaError(error, tableName) {
  if (!error) return '';
  var code = error.code || '';
  var msg = error.message || String(error);
  if (code === 'PGRST205' || /Could not find the table/i.test(msg)) {
    return '<div class="notice"><strong>Schema cache notice:</strong> Table <code>' + esc(tableName) + '</code> was not found in the Supabase API schema cache (<code>PGRST205</code>). See <code>docs/DATABASE_INVESTIGATION_REPORT.md</code> before running any SQL.</div>';
  }
  if (code === '42501' || /permission denied/i.test(msg)) {
    return '<div class="notice"><strong>Permission denied:</strong> Current role does not have access to <code>' + esc(tableName) + '</code> (<code>42501</code>). Check database GRANTs and RLS policies.</div>';
  }
  return '<div class="err">Error loading ' + esc(tableName) + ': ' + esc(msg) + '</div>';
}

function admToast(msg, ms) {
  var el = document.getElementById('admToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(function(){ el.classList.remove('on'); }, ms || 3400);
}

// ── Strict Role Helpers ──────────────────────────────────────────────────────
function isOwner()   { return !!(CURRENT_ADMIN && CURRENT_ADMIN.role === 'owner'); }
function isManager() { return !!(CURRENT_ADMIN && CURRENT_ADMIN.role === 'manager'); }
function isOwnerOrManager() { return isOwner() || isManager(); }

// Returns effective branch UUID for queries:
// - Owner: selected dropdown value ('' = all branches)
// - Manager / Coach / Staff: ALWAYS their assigned branch_id (never unscoped!)
function activeBranchId() {
  if (!CURRENT_ADMIN) return null;
  if (isOwner()) {
    var sel = document.getElementById('branchSelect');
    var slug = sel ? sel.value : '';
    return slug ? branchIdForSlug(slug) : null;
  }
  return CURRENT_ADMIN.branch_id || null;
}

// Non-owners with NULL branch_id are strictly denied branch operations.
function hasValidScope() {
  if (!CURRENT_ADMIN) return false;
  if (isOwner()) return true;
  return !!CURRENT_ADMIN.branch_id;
}

function scopeBlockedHtml() {
  return '<div class="notice"><strong>Access blocked:</strong> Your account does not have an assigned branch. Ask the Owner to assign a branch in Staff &amp; Roles.</div>';
}

// ── Branch helpers ───────────────────────────────────────────────────────────
async function loadBranchCache() {
  if (!window.sbClient) return;
  var { data, error } = await window.sbClient.from('branches').select('*').order('slug');
  if (!error && Array.isArray(data)) BRANCH_CACHE = data;
  var sel = document.getElementById('branchSelect');
  if (sel && isOwner()) {
    var prev = sel.value;
    sel.innerHTML = '<option value="">All Branches</option>' + BRANCH_CACHE.map(function(b) {
      return '<option value="'+esc(b.slug)+'">'+esc(b.coach_name)+' — '+esc(b.area)+'</option>';
    }).join('');
    sel.value = prev;
  }
}
function branchIdForSlug(slug) {
  var b = BRANCH_CACHE.find(function(x){ return x.slug === slug; });
  return b ? b.id : null;
}
function slugForBranchId(id) {
  var b = BRANCH_CACHE.find(function(x){ return x.id === id; });
  return b ? b.slug : null;
}
function branchLabel(id) {
  var b = BRANCH_CACHE.find(function(x){ return x.id === id; });
  return b ? (b.coach_name + ' — ' + b.area) : 'Academy-wide';
}

function onBranchChange() {
  if (!isOwner()) return;
  loadStats();
  switchTab(currentTab);
}

// ── Access Matrix ────────────────────────────────────────────────────────────
var ALL_TABS = [
  'overview','orders','payments','bookings','members','pricing','classes','products',
  'music','loyalty','challenges','rewards','events','athletes','campaigns','results',
  'rankings','enquiries','media','availability','news','branches','reports','analytics',
  'coaches','settings','audit','notifications','account'
];
var OWNER_ONLY_TABS = ['events','branches','results','rankings','analytics','coaches','settings','audit'];
var MANAGER_TABS = ['orders','payments','products','pricing','loyalty','challenges','rewards','music','campaigns','reports'];

function canAccessTab(tab) {
  if (!CURRENT_ADMIN) return false;
  if (isOwner()) return true;
  if (OWNER_ONLY_TABS.indexOf(tab) !== -1) return false;
  if (MANAGER_TABS.indexOf(tab) !== -1) return isManager();
  return true; // overview, members, classes, bookings, availability, athletes, enquiries, media, news, notifications, account
}

function applyRoleUI() {
  var nameLbl = document.getElementById('adminNameLbl');
  var roleBadge = document.getElementById('roleBadge');
  var scopeLbl = document.getElementById('branchScopeLbl');
  var branchWrap = document.getElementById('branchSelectWrap');
  if (!CURRENT_ADMIN) return;

  if (nameLbl) nameLbl.textContent = CURRENT_ADMIN.full_name || '';
  if (roleBadge) {
    roleBadge.classList.toggle('mgr', isManager());
    if (isOwner()) roleBadge.textContent = 'Owner (Global)';
    else if (isManager()) roleBadge.textContent = 'Manager';
    else if (CURRENT_ADMIN.role === 'staff') roleBadge.textContent = 'Staff';
    else roleBadge.textContent = 'Coach';
  }
  if (scopeLbl) {
    if (isOwner()) scopeLbl.textContent = 'All branches & global administration';
    else if (CURRENT_ADMIN.branch_id) scopeLbl.textContent = 'Scoped to: ' + branchLabel(CURRENT_ADMIN.branch_id);
    else scopeLbl.textContent = 'No branch assigned — read/write blocked';
  }
  if (branchWrap) branchWrap.classList.toggle('hidden', !isOwner());

  // Apply visibility strictly from access matrix
  var tabMap = {
    tabBtnEvents: 'events', tabBtnBranches: 'branches', tabBtnResults: 'results',
    tabBtnRankings: 'rankings', tabBtnAnalytics: 'analytics', tabBtnCoaches: 'coaches',
    tabBtnSettings: 'settings', tabBtnAudit: 'audit', tabBtnOrders: 'orders',
    tabBtnPayments: 'payments', tabBtnProducts: 'products', tabBtnPricing: 'pricing',
    tabBtnLoyalty: 'loyalty', tabBtnChallenges: 'challenges', tabBtnRewards: 'rewards',
    tabBtnMusic: 'music', tabBtnCampaigns: 'campaigns', tabBtnReports: 'reports'
  };
  Object.keys(tabMap).forEach(function(id) {
    var btn = document.getElementById(id);
    if (btn) btn.classList.toggle('hidden', !canAccessTab(tabMap[id]));
  });

  var catCard = document.getElementById('categoriesManagerCard');
  if (catCard) catCard.classList.toggle('hidden', !isOwner());
  var ltCard = document.getElementById('loyaltyTaskFormCard');
  if (ltCard) ltCard.classList.toggle('hidden', !isOwner());
}

// ── Screen routing ───────────────────────────────────────────────────────────
async function render() {
  if (window.sbClient === undefined) {
    await new Promise(function(resolve) { setTimeout(resolve, 100); });
  }
  var session = await AUTH.guard();
  ['loginScreen','createAdminScreen','pinSetupScreen','lockScreen','dashboard'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });

  if (!session) {
    var hasAdmin = await AUTH.checkHasAdmin();
    document.getElementById(hasAdmin ? 'loginScreen' : 'createAdminScreen').classList.remove('hidden');
    return;
  }
  if (AUTH.isLocked()) {
    var has = await AUTH.hasProfile();
    document.getElementById(has ? 'lockScreen' : 'pinSetupScreen').classList.remove('hidden');
    return;
  }
  var profileExists = await AUTH.hasProfile();
  if (!profileExists) {
    document.getElementById('pinSetupScreen').classList.remove('hidden');
    return;
  }

  CURRENT_ADMIN = await AUTH.getProfile();
  if (!CURRENT_ADMIN) {
    admToast('No active admin profile found for this login.');
    await AUTH.logout();
    document.getElementById('loginScreen').classList.remove('hidden');
    return;
  }
  await loadBranchCache();
  applyRoleUI();

  document.getElementById('dashboard').classList.remove('hidden');
  loadStats();
  switchTab(canAccessTab(currentTab) ? currentTab : 'overview');
}

// ── Auth actions ─────────────────────────────────────────────────────────────
async function doLogin() {
  var email = document.getElementById('loginEmail').value.trim();
  var pass  = document.getElementById('loginPass').value;
  var errEl = document.getElementById('loginErr');
  errEl.textContent = '';
  if (!email || !pass) { errEl.textContent = 'Enter email and password.'; return; }
  var res = await AUTH.login(email, pass);
  if (!res.ok) { errEl.textContent = res.error; return; }
  AUTH.lock();
  render();
}

async function doCreateFirstAdmin() {
  var email  = document.getElementById('createAdminEmail').value.trim();
  var pass   = document.getElementById('createAdminPass').value;
  var pass2  = document.getElementById('createAdminPass2').value;
  var errEl  = document.getElementById('createAdminErr');
  errEl.textContent = '';
  errEl.style.color = '#ff8a65';
  if (!email || !pass) { errEl.textContent = 'Enter an email and password.'; return; }
  if (pass.length < 8) { errEl.textContent = 'Password must be at least 8 characters.'; return; }
  if (pass !== pass2)  { errEl.textContent = 'Passwords do not match.'; return; }
  var btn = document.querySelector('#createAdminScreen .btn');
  if (btn) btn.textContent = 'Creating…';
  var res = await AUTH.signUpFirstAdmin(email, pass);
  if (btn) btn.textContent = 'Create Account';
  if (!res.ok) { errEl.textContent = res.error; return; }
  if (res.needsEmailConfirm) {
    errEl.style.color = '#81c784';
    errEl.textContent = 'Account created! Check your email to confirm, then log in.';
    return;
  }
  render();
}

async function doPinSetup() {
  var name  = document.getElementById('pinSetupName').value.trim();
  var pin   = document.getElementById('pinSetupPin').value.trim();
  var pin2  = document.getElementById('pinSetupPin2').value.trim();
  var errEl = document.getElementById('pinSetupErr');
  errEl.textContent = '';
  if (!name) { errEl.textContent = 'Enter your name.'; return; }
  if (!/^\d{4,6}$/.test(pin)) { errEl.textContent = 'PIN must be 4 to 6 digits.'; return; }
  if (pin !== pin2) { errEl.textContent = 'PINs do not match.'; return; }
  var res = await AUTH.setupPin(name, pin);
  if (!res.ok) { errEl.textContent = res.error; return; }
  render();
}

async function doPinUnlock() {
  var pin = document.getElementById('pinInput').value.trim();
  var errEl = document.getElementById('pinErr');
  errEl.textContent = '';
  if (!pin) { errEl.textContent = 'Enter your PIN.'; return; }
  var res = await AUTH.verifyPin(pin);
  if (!res.ok) {
    if (res.needsSetup) { render(); return; }
    errEl.textContent = res.error;
    return;
  }
  document.getElementById('pinInput').value = '';
  render();
}

async function doLogout() { CURRENT_ADMIN = null; await AUTH.logout(); render(); }

// ── Stats row ────────────────────────────────────────────────────────────────
async function loadStats() {
  if (!window.sbClient || !hasValidScope()) return;
  try {
    var today = new Date().toISOString().slice(0, 10);
    var bId = activeBranchId();
    var ordQ = window.sbClient.from('orders').select('id', { count: 'exact' })
      .gte('created_at', today + 'T00:00:00').lt('created_at', today + 'T23:59:59');
    var bkQ = window.sbClient.from('class_bookings').select('id', { count: 'exact' }).eq('status','pending');
    var memQ = window.sbClient.from('members').select('id', { count: 'exact' }).eq('active', true);
    var stockQ = window.sbClient.from('products').select('id', { count: 'exact' }).lt('stock_qty', 5).eq('in_stock', true);
    if (bId) {
      ordQ = ordQ.eq('branch_id', bId);
      bkQ = bkQ.eq('branch_id', bId);
      memQ = memQ.eq('branch_id', bId);
      stockQ = stockQ.eq('branch_id', bId);
    }
    var [ordRes, bkRes, memRes, stockRes] = await Promise.all([ordQ, bkQ, memQ, stockQ]);
    var s = document.getElementById('statOrders');   if (s) s.textContent = ordRes.error ? '—' : (ordRes.count ?? 0);
    var b = document.getElementById('statBookings'); if (b) b.textContent = bkRes.error ? '—' : (bkRes.count ?? 0);
    var m = document.getElementById('statMembers');  if (m) m.textContent = memRes.error ? '—' : (memRes.count ?? 0);
    var l = document.getElementById('statLowStock'); if (l) l.textContent = stockRes.error ? '—' : (stockRes.count ?? 0);
  } catch (e) {}
}

// ── Tab switching ────────────────────────────────────────────────────────────
function switchTab(tab) {
  if (!canAccessTab(tab)) {
    admToast('You do not have permission to open this section.');
    tab = 'overview';
  }
  currentTab = tab;
  document.querySelectorAll('.tabs button').forEach(function(b) {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  ALL_TABS.forEach(function(t) {
    var el = document.getElementById('tab' + t[0].toUpperCase() + t.slice(1));
    if (el) el.classList.toggle('hidden', t !== tab);
  });
  var loaders = {
    overview: loadOverview, orders: loadOrders, payments: loadPayments,
    bookings: loadBookings, members: loadMembers, pricing: loadPricingPlans,
    classes: loadClasses, products: loadProducts, music: loadMusicAdmin,
    loyalty: loadLoyaltyAdmin, challenges: loadChallengesAdmin, rewards: loadRewardsAdmin,
    events: loadEvents, athletes: loadAthletes, campaigns: loadCampaigns,
    results: loadResults, rankings: loadRankings, enquiries: loadEnquiries,
    media: loadMediaLibrary, availability: loadAvailability, news: loadNewsAdmin,
    branches: loadBranchesAdmin, reports: loadReports, analytics: loadAnalytics,
    coaches: loadCoaches, settings: loadSettings, notifications: loadNotifications,
    account: loadAccount
  };
  if (loaders[tab]) loaders[tab]();
}

// ── OVERVIEW ─────────────────────────────────────────────────────────────────
async function loadOverview() {
  var body = document.getElementById('overviewBody');
  var diag = document.getElementById('overviewDiagnostics');
  var qg = document.getElementById('overviewQuickGrid');
  if (!window.sbClient) { body.textContent = 'Backend not configured.'; return; }
  if (!hasValidScope()) { body.innerHTML = scopeBlockedHtml(); return; }
  diag.innerHTML = '';
  body.innerHTML = '<div style="font-size:13px;color:var(--t2)">Active scope: <strong>' +
    esc(isOwner() ? (activeBranchId() ? branchLabel(activeBranchId()) : 'All Branches (Global)') : branchLabel(CURRENT_ADMIN.branch_id)) +
    '</strong> · Role: <strong>' + esc(CURRENT_ADMIN.role) + '</strong></div>';

  var tiles = [
    ['members', 'Members', 'Manage profiles, status & weight'],
    ['classes', 'Classes', 'Timetable & branch schedules'],
    ['bookings', 'Bookings', 'Approve or cancel class requests'],
    ['products', 'Nutrition & Wear', 'Catalogue, photos, prices & stock'],
    ['orders', 'Orders', 'Review orders & receipts'],
    ['pricing', 'Membership Plans', 'Registration & monthly fees'],
    ['loyalty', 'Loyalty Programme', 'Points ledger & tasks'],
    ['challenges', 'Fitness Challenges', 'Targets & submission review'],
    ['rewards', 'Rewards & Discounts', 'Coupon codes & rules'],
    ['music', 'Music', 'Direct audio library'],
    ['branches', 'Branches', 'Branch coaches & WhatsApp'],
    ['coaches', 'Staff & Roles', 'Owner, Manager & Coach access'],
    ['settings', 'Settings', 'Business details & receipts'],
    ['reports', 'Reports', 'Branch revenue & activity CSV']
  ].filter(function(t) { return canAccessTab(t[0]); });

  qg.innerHTML = tiles.map(function(t) {
    return '<button class="quick-tile" onclick="switchTab(\'' + t[0] + '\')"><strong>' + esc(t[1]) + '</strong><span>' + esc(t[2]) + '</span></button>';
  }).join('');
}

// ── ORDERS ───────────────────────────────────────────────────────────────────
var ORDER_STATUSES = ['pending','confirmed','preparing','ready','completed','cancelled'];
var PAYMENT_STATUSES = ['unpaid','paid','failed','refunded'];

async function loadOrders() {
  var el = document.getElementById('ordersList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or branch Manager access required.'; return; }
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('orders').select('*, order_items(*)').order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'orders'); return; }
  _allOrders = data || [];
  filterOrders();
}

function filterOrders() {
  var q = (document.getElementById('orderSearch').value || '').toLowerCase();
  var brand = (document.getElementById('orderBrandFilter').value || '');
  var list = _allOrders.filter(function(o) {
    var okBrand = !brand || o.brand === brand;
    var okText = !q || (o.customer_name || '').toLowerCase().includes(q) || (o.customer_phone || '').includes(q) || (o.receipt_no || '').toLowerCase().includes(q);
    return okBrand && okText;
  });
  renderOrders(list);
}

function statusBadgeClass(s) {
  if (['completed','confirmed','paid','success','verified','approved','fulfilled'].includes(s)) return 'badge grn';
  if (['cancelled','failed','rejected','expired'].includes(s)) return 'badge red';
  if (['pending','paused','unpaid'].includes(s)) return 'badge amber';
  return 'badge';
}

function renderOrders(list) {
  var el = document.getElementById('ordersList');
  if (!list.length) { el.textContent = 'No orders found.'; return; }
  el.innerHTML = list.map(function(o) {
    var statusOpts = ORDER_STATUSES.map(function(s){ return '<option value="'+s+'"'+(s===o.status?' selected':'')+'>'+s+'</option>'; }).join('');
    var payOpts = PAYMENT_STATUSES.map(function(s){ return '<option value="'+s+'"'+(s===o.payment_status?' selected':'')+'>'+s+'</option>'; }).join('');
    var items = (o.order_items || []).map(function(i){
      return '<div style="font-size:11px;color:var(--t2)">• '+esc(i.qty)+'× '+esc(i.product_name)+' (R'+Number(i.line_total||0).toFixed(2)+')</div>';
    }).join('');
    return '<div class="row"><div style="flex:1;min-width:0">'+
      '<strong>'+esc(o.customer_name)+'</strong> <span style="color:var(--t3);font-size:12px">'+esc(o.customer_phone)+'</span> '+
      '<span class="badge">'+esc(o.brand||'fitness')+'</span> '+
      (o.receipt_no ? '<span class="badge">'+esc(o.receipt_no)+'</span>' : '') + '<br>'+
      '<span style="font-size:11px;color:var(--t2)">'+new Date(o.created_at).toLocaleString()+' · R'+Number(o.total||0).toFixed(2)+' · '+esc(o.payment_method||'whatsapp')+'</span>'+
      (items ? '<div style="margin-top:4px">'+items+'</div>' : '')+
      '</div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">'+
      '<div><span class="'+statusBadgeClass(o.status)+'">'+esc(o.status)+'</span> <span class="'+statusBadgeClass(o.payment_status||'unpaid')+'">'+esc(o.payment_status||'unpaid')+'</span></div>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:4px 6px;font-size:11px" onchange="updateOrderStatus(\''+o.id+'\',this.value)">'+statusOpts+'</select>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:4px 6px;font-size:11px" onchange="updateOrderPaymentStatus(\''+o.id+'\',this.value)">'+payOpts+'</select>'+
      '</div></div>';
  }).join('');
}

async function sendPushBroadcast(title, body, type) {
  if (!window.sbClient || !isOwner()) return;
  try {
    var session = await AUTH.getSession();
    if (!session) return;
    await fetch('/.netlify/functions/send-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ title: title, body: body, type: type })
    });
  } catch (e) { console.warn('[push] broadcast failed (non-fatal)', e); }
}

async function updateOrderStatus(id, status) {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var { error } = await window.sbClient.from('orders').update({ status: status }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Order status updated ✓');
  if (status === 'ready') sendPushBroadcast('Order Ready', 'Your Total Fitness Academy order is ready.', 'order_ready');
}

async function updateOrderPaymentStatus(id, paymentStatus) {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var updates = { payment_status: paymentStatus };
  if (paymentStatus === 'paid') updates.paid_at = new Date().toISOString();
  var { error } = await window.sbClient.from('orders').update(updates).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Payment status updated ✓');
  loadOrders();
}

// ── PAYMENTS ─────────────────────────────────────────────────────────────────
async function loadPayments() {
  var el = document.getElementById('paymentsList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or branch Manager access required.'; return; }
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';

  var ordSel = document.getElementById('payOrderId');
  if (ordSel) {
    var oq = window.sbClient.from('orders').select('id,customer_name,total,receipt_no').order('created_at', { ascending: false }).limit(50);
    var bId = activeBranchId();
    if (bId) oq = oq.eq('branch_id', bId);
    var { data: oData } = await oq;
    ordSel.innerHTML = '<option value="">Link to order (optional)…</option>' + (oData || []).map(function(o) {
      return '<option value="'+o.id+'">'+esc(o.customer_name)+' — R'+Number(o.total||0).toFixed(2)+(o.receipt_no?' ('+esc(o.receipt_no)+')':'')+'</option>';
    }).join('');
  }

  var { data, error } = await window.sbClient.from('payments').select('*').order('created_at', { ascending: false }).limit(100);
  if (error) { el.innerHTML = explainSchemaError(error, 'payments'); return; }
  if (!data || !data.length) { el.textContent = 'No payment records yet.'; return; }
  el.innerHTML = data.map(function(p) {
    return '<div class="row"><div style="flex:1"><strong>R'+Number(p.amount||0).toFixed(2)+'</strong> <span class="badge">'+esc(p.provider)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+new Date(p.created_at).toLocaleString()+(p.reference?' · Ref: '+esc(p.reference):'')+'</span></div>'+
      '<span class="'+statusBadgeClass(p.status)+'">'+esc(p.status)+'</span></div>';
  }).join('');
}

async function addPayment() {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var amount = parseFloat(document.getElementById('payAmount').value || '0');
  if (isNaN(amount) || amount <= 0) { admToast('Enter a valid amount'); return; }
  var payload = {
    order_id: document.getElementById('payOrderId').value || null,
    provider: document.getElementById('payProvider').value,
    amount: amount,
    status: document.getElementById('payStatus').value,
    reference: document.getElementById('payReference').value.trim() || null
  };
  var { error } = await window.sbClient.from('payments').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('payAmount').value = '';
  document.getElementById('payReference').value = '';
  admToast('Payment recorded ✓');
  loadPayments();
}

// ── CLASS BOOKINGS ───────────────────────────────────────────────────────────
var CLASS_BOOKING_STATUSES = ['pending','confirmed','cancelled'];
async function loadBookings() {
  var el = document.getElementById('bookingsList');
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('class_bookings').select('*').order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'class_bookings'); return; }
  _allBookings = data || [];
  if (!_allBookings.length) { el.textContent = 'No class bookings found.'; return; }
  el.innerHTML = _allBookings.map(function(b) {
    var statusOpts = CLASS_BOOKING_STATUSES.map(function(s){ return '<option value="'+s+'"'+(s===b.status?' selected':'')+'>'+s+'</option>'; }).join('');
    return '<div class="row"><div style="flex:1"><strong>'+esc(b.member_name)+'</strong> <span style="color:var(--t3);font-size:12px">'+esc(b.member_phone)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+new Date(b.created_at).toLocaleString()+'</span></div>'+
      '<div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">'+
      '<span class="'+statusBadgeClass(b.status)+'">'+esc(b.status)+'</span>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:4px 6px;font-size:11px" onchange="updateBookingStatus(\''+b.id+'\',this.value)">'+statusOpts+'</select></div></div>';
  }).join('');
}

async function updateBookingStatus(id, status) {
  var { error } = await window.sbClient.from('class_bookings').update({ status: status }).eq('id', id);
  if (error) admToast('Error: ' + error.message);
  else admToast('Status updated ✓');
}

// ── MEMBERS ──────────────────────────────────────────────────────────────────
async function loadMembers() {
  var el = document.getElementById('membersList');
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('members').select('*').order('created_at', { ascending: false }).limit(200);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'members'); return; }
  _allMembers = data || [];
  filterMembers();
}

function filterMembers() {
  var q = (document.getElementById('memberSearch').value || '').toLowerCase();
  renderMembers(q ? _allMembers.filter(function(m){
    return (m.full_name || '').toLowerCase().includes(q) || (m.phone || '').includes(q);
  }) : _allMembers);
}

function renderMembers(list) {
  var el = document.getElementById('membersList');
  if (!list.length) { el.textContent = 'No members found.'; return; }
  el.innerHTML = list.map(function(m) {
    var slug = slugForBranchId(m.branch_id);
    var lossKg = (m.weight_start != null && m.weight_current != null) ? (m.weight_start - m.weight_current) : null;
    var loyaltyEligible = slug === 'cbonza' && lossKg != null && lossKg > 5;
    var progressPct = lossKg != null ? Math.max(0, Math.min(100, (lossKg / 5) * 100)) : 0;
    var goalLine = (m.goal_weight != null && m.weight_current != null)
      ? ' · Goal: ' + m.goal_weight + 'kg (now ' + m.weight_current + 'kg)' : '';
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><strong>'+esc(m.full_name)+'</strong>'+
      '<div><span class="'+statusBadgeClass(m.membership_status || (m.active?'active':'expired'))+'">'+esc(m.membership_status || (m.active?'active':'inactive'))+'</span> <span class="badge">'+esc(m.membership_type)+'</span></div></div>'+
      '<div style="font-size:11px;color:var(--t2)">'+esc(m.phone)+(m.email?' · '+esc(m.email):'')+' · Joined '+esc(m.joined_at)+
      (m.bmi ? ' · BMI: '+esc(m.bmi) : '')+goalLine+(m.loyalty_points ? ' · 🏆 '+esc(m.loyalty_points)+' pt(s)' : '')+'</div>'+
      (slug === 'cbonza' && lossKg != null ?
        '<div style="background:var(--bd);border-radius:6px;height:8px;overflow:hidden"><div style="background:var(--go);height:100%;width:'+progressPct.toFixed(0)+'%"></div></div>'+
        '<div style="font-size:10px;color:var(--t3)">'+lossKg.toFixed(1)+'kg / 5kg toward weight-loss loyalty point</div>' : '')+
      '<div style="display:flex;gap:6px;flex-wrap:wrap">'+
      '<button class="btn xs sec" onclick="editMember(\''+m.id+'\')">✏️ Edit</button>'+
      '<button class="btn xs sec" onclick="markAttendance(\''+m.id+'\',\''+m.branch_id+'\')">✅ Present</button>'+
      '<button class="btn xs sec" onclick="setWeight(\''+m.id+'\')">⚖️ Weight</button>'+
      (loyaltyEligible ? '<button class="btn xs go" onclick="awardLoyalty(\''+m.id+'\')">🏆 Award Point</button>' : '')+
      (isOwner() && m.loyalty_points > 0 ? '<button class="btn xs sec" onclick="redeemLoyalty(\''+m.id+'\')">🎁 Redeem</button>' : '')+
      '</div></div>';
  }).join('');
}

function editMember(id) {
  var m = _allMembers.find(function(x){ return x.id === id; });
  if (!m) return;
  document.getElementById('memEditId').value = m.id;
  document.getElementById('memName').value = m.full_name || '';
  document.getElementById('memPhone').value = m.phone || '';
  document.getElementById('memWhatsapp').value = m.whatsapp_number || '';
  document.getElementById('memEmail').value = m.email || '';
  document.getElementById('memHeight').value = m.height_cm || '';
  document.getElementById('memWeightStart').value = m.weight_start || '';
  document.getElementById('memGoalWeight').value = m.goal_weight || '';
  document.getElementById('memEmergencyContact').value = m.emergency_contact || '';
  document.getElementById('memType').value = m.membership_type || 'classes';
  document.getElementById('memStatus').value = m.membership_status || 'active';
  document.getElementById('memNotes').value = m.notes || '';
  document.getElementById('memberFormTitle').textContent = 'Edit Member — ' + m.full_name;
  document.getElementById('memberSaveBtn').textContent = 'Save Member Changes';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetMemberForm() {
  ['memEditId','memName','memPhone','memWhatsapp','memEmail','memHeight','memWeightStart','memGoalWeight','memEmergencyContact','memNotes'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  document.getElementById('memType').value = 'classes';
  document.getElementById('memStatus').value = 'active';
  document.getElementById('memberFormTitle').textContent = 'Add Member';
  document.getElementById('memberSaveBtn').textContent = '+ Add Member';
}

async function saveMember() {
  if (!window.sbClient || !hasValidScope()) { admToast('Select or verify branch scope first.'); return; }
  var editId = document.getElementById('memEditId').value;
  var name = document.getElementById('memName').value.trim();
  var phone = document.getElementById('memPhone').value.trim();
  if (!name || !phone) { admToast('Enter a name and phone number'); return; }
  var payload = {
    full_name: name,
    phone: phone,
    whatsapp_number: document.getElementById('memWhatsapp').value.trim() || null,
    email: document.getElementById('memEmail').value.trim() || null,
    height_cm: document.getElementById('memHeight').value ? parseFloat(document.getElementById('memHeight').value) : null,
    goal_weight: document.getElementById('memGoalWeight').value ? parseFloat(document.getElementById('memGoalWeight').value) : null,
    emergency_contact: document.getElementById('memEmergencyContact').value.trim() || null,
    notes: document.getElementById('memNotes').value.trim() || null,
    membership_type: document.getElementById('memType').value,
    membership_status: document.getElementById('memStatus').value,
    active: document.getElementById('memStatus').value === 'active'
  };
  var ws = document.getElementById('memWeightStart').value;
  if (ws) {
    payload.weight_start = parseFloat(ws);
    if (!editId) { payload.weight_current = parseFloat(ws); payload.weight_updated_at = new Date().toISOString(); }
  }
  if (editId) {
    var { error } = await window.sbClient.from('members').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
    admToast('Member updated ✓');
  } else {
    var bId = activeBranchId();
    if (!bId) { admToast('Select a specific branch before adding a member'); return; }
    payload.branch_id = bId;
    var { error: iErr } = await window.sbClient.from('members').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
    admToast('Member added ✓');
  }
  resetMemberForm();
  loadMembers();
}

async function markAttendance(memberId, branchId) {
  var { error } = await window.sbClient.from('attendance').upsert({
    branch_id: branchId, member_id: memberId, attend_date: new Date().toISOString().slice(0,10), present: true
  }, { onConflict: 'member_id,attend_date,class_id' });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Attendance marked ✓');
}

async function redeemLoyalty(memberId) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  if (!confirm('Redeem 1 loyalty point for this member?')) return;
  var { data, error } = await window.sbClient.rpc('redeem_loyalty', { p_member_id: memberId });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(data ? 'Reward redeemed ✓' : 'No points available to redeem');
  loadMembers();
}

async function setWeight(memberId) {
  var input = prompt('Enter current weight (kg):');
  if (input === null) return;
  var w = parseFloat(input);
  if (isNaN(w) || w <= 0) { admToast('Enter a valid weight'); return; }
  var { error } = await window.sbClient.from('members').update({ weight_current: w, weight_updated_at: new Date().toISOString() }).eq('id', memberId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Weight updated ✓');
  loadMembers();
}

async function awardLoyalty(memberId) {
  var { data, error } = await window.sbClient.rpc('award_loyalty_if_eligible', { p_member_id: memberId });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(data ? 'Loyalty point awarded ✓' : 'Not eligible yet (>5kg loss within 31 days required)');
  loadMembers();
}

// ── MEMBERSHIP PLANS / PRICING ───────────────────────────────────────────────
async function loadPricingPlans() {
  var el = document.getElementById('pricingList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or branch Manager access required.'; return; }
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('pricing_plans').select('*').order('sort_order');
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'pricing_plans'); return; }
  _allPricing = data || [];
  if (!_allPricing.length) { el.textContent = 'No pricing plans configured for this branch yet.'; return; }
  el.innerHTML = _allPricing.map(function(p) {
    return '<div class="row"><div style="flex:1"><strong>'+esc(p.label)+'</strong> <span class="badge">'+esc(p.plan_key)+'</span> '+
      '<span class="badge'+(p.active?' grn':' red')+'">'+(p.active?'active':'hidden')+'</span><br>'+
      '<span style="font-size:12px;color:var(--go);font-weight:700">R'+Number(p.price).toFixed(2)+'</span> '+
      '<span style="font-size:11px;color:var(--t2)">'+esc(p.period_note||'')+' · '+esc(branchLabel(p.branch_id))+'</span>'+
      (p.description ? '<div style="font-size:11px;color:var(--t3);margin-top:2px">'+esc(p.description)+'</div>' : '')+
      '</div><div style="display:flex;gap:5px">'+
      '<button class="btn xs sec" onclick="editPricingPlan(\''+p.id+'\')">Edit</button>'+
      '<button class="btn xs '+(p.active?'danger':'go')+'" onclick="togglePricingActive(\''+p.id+'\','+p.active+')">'+(p.active?'Hide':'Show')+'</button>'+
      '</div></div>';
  }).join('');
}

function editPricingPlan(id) {
  var p = _allPricing.find(function(x){ return x.id === id; });
  if (!p) return;
  document.getElementById('planEditId').value = p.id;
  document.getElementById('planKey').value = p.plan_key || '';
  document.getElementById('planLabel').value = p.label || '';
  document.getElementById('planPrice').value = p.price || 0;
  document.getElementById('planPeriod').value = p.period_note || '';
  document.getElementById('planSort').value = p.sort_order || 0;
  document.getElementById('planDesc').value = p.description || '';
  document.getElementById('planFormTitle').textContent = 'Edit Plan — ' + p.label;
  document.getElementById('planSaveBtn').textContent = 'Save Plan';
}

function resetPlanForm() {
  ['planEditId','planKey','planLabel','planPrice','planPeriod','planDesc'].forEach(function(id){ document.getElementById(id).value = ''; });
  document.getElementById('planSort').value = '0';
  document.getElementById('planFormTitle').textContent = 'Add / Update Plan';
  document.getElementById('planSaveBtn').textContent = '+ Save Plan';
}

async function savePricingPlan() {
  if (!isOwnerOrManager() || !hasValidScope()) { admToast('Permission denied'); return; }
  var editId = document.getElementById('planEditId').value;
  var key = document.getElementById('planKey').value.trim().toLowerCase().replace(/[^a-z0-9_\-]/g,'_');
  var label = document.getElementById('planLabel').value.trim();
  var price = parseFloat(document.getElementById('planPrice').value);
  if (!key || !label || isNaN(price) || price < 0) { admToast('Enter valid key, label, and price'); return; }
  var payload = {
    plan_key: key, label: label, price: price,
    period_note: document.getElementById('planPeriod').value.trim() || null,
    sort_order: parseInt(document.getElementById('planSort').value || '0', 10),
    description: document.getElementById('planDesc').value.trim() || null
  };
  if (editId) {
    var { error } = await window.sbClient.from('pricing_plans').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
  } else {
    var bId = activeBranchId();
    if (!bId) { admToast('Select a specific branch first'); return; }
    payload.branch_id = bId;
    var { error: iErr } = await window.sbClient.from('pricing_plans').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
  }
  admToast('Pricing plan saved ✓');
  resetPlanForm();
  loadPricingPlans();
}

async function togglePricingActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('pricing_plans').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadPricingPlans();
}

// ── CLASSES ──────────────────────────────────────────────────────────────────
async function loadClasses() {
  var el = document.getElementById('classesList');
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('classes').select('*').order('days');
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'classes'); return; }
  _allClasses = data || [];
  if (!_allClasses.length) { el.textContent = 'No classes on the timetable yet.'; return; }
  el.innerHTML = _allClasses.map(function(c) {
    return '<div class="row"><div style="flex:1"><strong>'+esc(c.class_type)+'</strong>'+(c.week_label ? ' · '+esc(c.week_label) : '')+
      ' <span class="badge'+(c.active?' grn':' red')+'">'+(c.active?'active':'inactive')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(c.days)+' '+esc(c.time_start||'')+'–'+esc(c.time_end||'')+' · R'+Number(c.price||0).toFixed(2)+'/mo</span></div>'+
      '<div style="display:flex;gap:5px"><button class="btn xs sec" onclick="editClass(\''+c.id+'\')">Edit</button>'+
      '<button class="btn xs '+(c.active?'danger':'go')+'" onclick="toggleClassActive(\''+c.id+'\','+c.active+')">'+(c.active?'Deactivate':'Activate')+'</button></div></div>';
  }).join('');
}

function editClass(id) {
  var c = _allClasses.find(function(x){ return x.id === id; });
  if (!c) return;
  document.getElementById('clsEditId').value = c.id;
  document.getElementById('clsType').value = c.class_type || 'in_person';
  document.getElementById('clsWeek').value = c.week_label || '';
  document.getElementById('clsDays').value = c.days || '';
  document.getElementById('clsTimeStart').value = (c.time_start || '').slice(0,5);
  document.getElementById('clsTimeEnd').value = (c.time_end || '').slice(0,5);
  document.getElementById('clsPrice').value = c.price || 0;
  document.getElementById('classFormTitle').textContent = 'Edit Class';
  document.getElementById('clsSaveBtn').textContent = 'Save Class';
}

function resetClassForm() {
  ['clsEditId','clsWeek','clsDays','clsTimeStart','clsTimeEnd','clsPrice'].forEach(function(id){ document.getElementById(id).value = ''; });
  document.getElementById('classFormTitle').textContent = 'Add Class';
  document.getElementById('clsSaveBtn').textContent = '+ Add Class';
}

async function saveClass() {
  if (!hasValidScope()) { admToast('Select a branch first'); return; }
  var editId = document.getElementById('clsEditId').value;
  var days = document.getElementById('clsDays').value.trim();
  if (!days) { admToast('Enter the days for this class'); return; }
  var payload = {
    class_type: document.getElementById('clsType').value,
    week_label: document.getElementById('clsWeek').value.trim() || null,
    days: days,
    time_start: document.getElementById('clsTimeStart').value || '00:00',
    time_end: document.getElementById('clsTimeEnd').value || '00:00',
    price: parseFloat(document.getElementById('clsPrice').value || '0')
  };
  if (editId) {
    var { error } = await window.sbClient.from('classes').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
    admToast('Class updated ✓');
  } else {
    var bId = activeBranchId();
    if (!bId) { admToast('Select a specific branch before adding a class'); return; }
    payload.branch_id = bId;
    var { error: iErr } = await window.sbClient.from('classes').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
    admToast('Class added ✓');
  }
  resetClassForm();
  loadClasses();
}

async function toggleClassActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('classes').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadClasses();
}

// ── PRODUCTS (NUTRITION & WEAR) + CATEGORIES ─────────────────────────────────
function setProductBrandFilter(brand) {
  _productBrandFilter = brand;
  document.querySelectorAll('#tabProducts .pill-btn').forEach(function(b){
    b.classList.toggle('active', b.dataset.pbrand === brand);
  });
  filterProducts();
}

async function loadCategoriesAdmin() {
  var { data, error } = await window.sbClient.from('categories').select('*').order('sort_order');
  if (error) {
    var listEl = document.getElementById('categoriesList');
    if (listEl) listEl.innerHTML = explainSchemaError(error, 'categories');
    return;
  }
  _allCategories = data || [];
  var sel = document.getElementById('prodCategory');
  if (sel) {
    var prev = sel.value;
    sel.innerHTML = '<option value="">No category</option>' + _allCategories.map(function(c){
      return '<option value="'+c.id+'">'+esc(c.name)+'</option>';
    }).join('');
    sel.value = prev;
  }
  var listEl2 = document.getElementById('categoriesList');
  if (listEl2 && isOwner()) {
    listEl2.innerHTML = _allCategories.length ? _allCategories.map(function(c){
      return '<div class="row" style="padding:6px 0"><span><strong>'+esc(c.name)+'</strong> <span class="badge">'+esc(c.slug)+'</span></span>'+
        '<button class="btn xs '+(c.active?'danger':'go')+'" onclick="toggleCategoryActive(\''+c.id+'\','+c.active+')">'+(c.active?'Hide':'Show')+'</button></div>';
    }).join('') : '<div style="font-size:12px;color:var(--t3)">No categories yet.</div>';
  }
}

async function addCategory() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var name = document.getElementById('catName').value.trim();
  var slug = (document.getElementById('catSlug').value.trim() || name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if (!name || !slug) { admToast('Enter category name'); return; }
  var { error } = await window.sbClient.from('categories').insert({
    name: name, slug: slug, sort_order: parseInt(document.getElementById('catSort').value || '0', 10), active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('catName').value = '';
  document.getElementById('catSlug').value = '';
  admToast('Category added ✓');
  loadCategoriesAdmin();
}

async function toggleCategoryActive(id, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('categories').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadCategoriesAdmin();
}

async function loadProducts() {
  var el = document.getElementById('productsList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or branch Manager access required.'; return; }
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  el.textContent = 'Loading…';
  await loadCategoriesAdmin();
  var q = window.sbClient.from('products').select('*').order('name', { ascending: true }).limit(300);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'products'); return; }
  _allProducts = data || [];
  filterProducts();
}

function filterProducts() {
  var q = (document.getElementById('productSearch').value || '').toLowerCase();
  var list = _allProducts.filter(function(p) {
    var okB = !_productBrandFilter || p.brand === _productBrandFilter;
    var okQ = !q || (p.name || '').toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q);
    return okB && okQ;
  });
  renderProducts(list);
}

function renderProducts(list) {
  var el = document.getElementById('productsList');
  if (!list.length) { el.textContent = 'No products found for this filter/scope.'; return; }
  el.innerHTML = list.map(function(p) {
    var img = safeUrl(p.image_url);
    var cat = _allCategories.find(function(c){ return c.id === p.category_id; });
    var stockBadge = p.in_stock
      ? (p.stock_qty < 5 ? '<span class="badge amber">Low: '+esc(p.stock_qty)+'</span>' : '<span class="badge grn">Stock: '+esc(p.stock_qty)+'</span>')
      : '<span class="badge red">Out of stock</span>';
    return '<div class="row"><div style="display:flex;gap:12px;flex:1;min-width:0">'+
      (img ? '<img src="'+esc(img)+'" class="thumb" loading="lazy" alt="">' : '<div class="thumb" style="display:flex;align-items:center;justify-content:center;font-size:20px">'+(p.brand==='wear'?'👕':(p.brand==='nutrition'?'🥗':'🏋️'))+'</div>')+
      '<div style="flex:1;min-width:0"><strong>'+esc(p.name)+'</strong> <span class="badge">'+esc(p.brand||'fitness')+'</span> '+
      (cat ? '<span class="badge">'+esc(cat.name)+'</span> ' : '')+
      (p.active ? '' : '<span class="badge red">hidden</span>')+'<br>'+
      '<span style="font-size:13px;font-weight:700;color:var(--go)">R'+Number(p.price||0).toFixed(2)+'</span> '+
      '<span style="font-size:11px;color:var(--t3)">· '+esc(p.unit||'Each')+'</span>'+
      (p.description ? '<div style="font-size:11px;color:var(--t2);margin-top:2px">'+esc(p.description)+'</div>' : '')+
      '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">'+
      '<button class="btn xs sec" onclick="editProduct(\''+p.id+'\')">✏️ Edit</button>'+
      '<button class="btn xs sec" onclick="adjustStock(\''+p.id+'\',-1)">−</button>'+
      '<button class="btn xs sec" onclick="adjustStock(\''+p.id+'\',1)">+</button>'+
      '<button class="btn xs '+(p.in_stock?'danger':'go')+'" onclick="toggleInStock(\''+p.id+'\','+p.in_stock+')">'+(p.in_stock?'Out of Stock':'In Stock')+'</button>'+
      '<button class="btn xs sec" onclick="toggleProductVisible(\''+p.id+'\','+p.active+')">'+(p.active?'Hide':'Show')+'</button>'+
      '</div></div></div><div>'+stockBadge+'</div></div>';
  }).join('');
}

function editProduct(id) {
  var p = _allProducts.find(function(x){ return x.id === id; });
  if (!p) return;
  document.getElementById('prodEditId').value = p.id;
  document.getElementById('prodName').value = p.name || '';
  document.getElementById('prodBrand').value = p.brand || 'nutrition';
  document.getElementById('prodCategory').value = p.category_id || '';
  document.getElementById('prodUnit').value = p.unit || '';
  document.getElementById('prodPrice').value = p.price || 0;
  document.getElementById('prodStock').value = p.stock_qty || 0;
  document.getElementById('prodImageUrl').value = p.image_url || '';
  document.getElementById('prodDescription').value = p.description || '';
  document.getElementById('prodFormTitle').textContent = 'Edit Product — ' + p.name;
  document.getElementById('prodSaveBtn').textContent = 'Save Product';
  var vCard = document.getElementById('prodVariantsCard');
  if (vCard) {
    vCard.classList.remove('hidden');
    loadProductVariants(p.id);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetProductForm() {
  ['prodEditId','prodName','prodUnit','prodPrice','prodImageUrl','prodDescription','prodImageFile','varSize','varColour','varColourHex','varSku','varPrice'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  document.getElementById('prodStock').value = '0';
  var vs = document.getElementById('varStock'); if (vs) vs.value = '0';
  document.getElementById('prodCategory').value = '';
  document.getElementById('prodFormTitle').textContent = 'Add Product';
  document.getElementById('prodSaveBtn').textContent = '+ Add Product';
  var vCard = document.getElementById('prodVariantsCard');
  if (vCard) vCard.classList.add('hidden');
}

async function loadProductVariants(productId) {
  var listEl = document.getElementById('prodVariantsList');
  if (!listEl || !productId) return;
  listEl.textContent = 'Loading variants…';
  var { data, error } = await window.sbClient.from('product_variants').select('*').eq('product_id', productId).order('sort_order').order('created_at');
  if (error) {
    listEl.innerHTML = explainSchemaError(error, 'product_variants');
    return;
  }
  if (!data || !data.length) {
    listEl.innerHTML = '<div style="font-size:12px;color:var(--t3)">No structured variants recorded yet. Add sizes or colours above as needed.</div>';
    return;
  }
  listEl.innerHTML = data.map(function(v) {
    var parts = [];
    if (v.size_label) parts.push('Size: ' + esc(v.size_label));
    if (v.colour) parts.push('Colour: ' + esc(v.colour));
    if (v.sku) parts.push('SKU: ' + esc(v.sku));
    var hexSwatch = (v.colour_hex && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(v.colour_hex).trim()))
      ? '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;border:1px solid #999;margin-right:4px;vertical-align:middle;background:'+esc(String(v.colour_hex).trim())+'"></span>'
      : '';
    var priceTxt = v.price_override != null ? ' · R' + Number(v.price_override).toFixed(2) : '';
    return '<div class="row" style="padding:6px 0">' +
      '<span>' + hexSwatch + '<strong>' + (parts.length ? parts.join(' · ') : 'Variant') + '</strong>' + priceTxt +
      ' <span class="badge '+(v.stock_qty>0?'grn':'red')+'">Stock: '+esc(v.stock_qty)+'</span>' +
      (v.active ? '' : ' <span class="badge red">hidden</span>') + '</span>' +
      '<span style="display:flex;gap:4px">' +
        '<button class="btn xs sec" onclick="adjustVariantStock(\''+v.id+'\',\''+productId+'\','+Math.max(0,Number(v.stock_qty||0)-1)+')">−</button>' +
        '<button class="btn xs sec" onclick="adjustVariantStock(\''+v.id+'\',\''+productId+'\','+(Number(v.stock_qty||0)+1)+')">+</button>' +
        '<button class="btn xs '+(v.active?'danger':'go')+'" onclick="toggleVariantActive(\''+v.id+'\',\''+productId+'\','+v.active+')">'+(v.active?'Hide':'Show')+'</button>' +
      '</span></div>';
  }).join('');
}

async function addProductVariant() {
  if (!isOwnerOrManager() || !hasValidScope()) { admToast('Permission denied'); return; }
  var productId = document.getElementById('prodEditId').value;
  if (!productId) { admToast('Save the product first, then edit it to add variants.'); return; }
  var sizeLabel = document.getElementById('varSize').value.trim() || null;
  var colour = document.getElementById('varColour').value.trim() || null;
  if (!sizeLabel && !colour) { admToast('Enter at least a size or colour'); return; }
  var hexRaw = document.getElementById('varColourHex').value.trim();
  var colourHex = (hexRaw && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hexRaw)) ? hexRaw : null;
  var sku = document.getElementById('varSku').value.trim() || null;
  var priceRaw = document.getElementById('varPrice').value.trim();
  var priceOverride = priceRaw ? Math.round(parseFloat(priceRaw) * 100) / 100 : null;
  if (priceOverride !== null && (isNaN(priceOverride) || priceOverride < 0)) { admToast('Enter a valid price override'); return; }
  var stockQty = Math.max(0, parseInt(document.getElementById('varStock').value || '0', 10));

  var { error } = await window.sbClient.from('product_variants').insert({
    product_id: productId,
    size_label: sizeLabel,
    colour: colour,
    colour_hex: colourHex,
    sku: sku,
    price_override: priceOverride,
    stock_qty: stockQty,
    active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  ['varSize','varColour','varColourHex','varSku','varPrice'].forEach(function(id){ var el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('varStock').value = '0';
  admToast('Variant added ✓');
  loadProductVariants(productId);
}

async function adjustVariantStock(variantId, productId, nextQty) {
  if (!isOwnerOrManager() || !hasValidScope()) { admToast('Permission denied'); return; }
  var { error } = await window.sbClient.from('product_variants').update({ stock_qty: Math.max(0, nextQty) }).eq('id', variantId);
  if (error) { admToast('Error: ' + error.message); return; }
  loadProductVariants(productId);
}

async function toggleVariantActive(variantId, productId, currentlyActive) {
  if (!isOwnerOrManager() || !hasValidScope()) { admToast('Permission denied'); return; }
  var { error } = await window.sbClient.from('product_variants').update({ active: !currentlyActive }).eq('id', variantId);
  if (error) { admToast('Error: ' + error.message); return; }
  loadProductVariants(productId);
}

async function saveProduct() {
  if (!isOwnerOrManager() || !hasValidScope()) { admToast('Permission denied'); return; }
  var editId = document.getElementById('prodEditId').value;
  var name = document.getElementById('prodName').value.trim();
  var price = parseFloat(document.getElementById('prodPrice').value || '0');
  var brand = document.getElementById('prodBrand').value;
  if (!name || isNaN(price) || price < 0) { admToast('Enter a product name and valid price'); return; }
  var imageUrl = document.getElementById('prodImageUrl').value.trim() || null;
  var fileInput = document.getElementById('prodImageFile');
  if (fileInput && fileInput.files && fileInput.files[0]) {
    var uploaded = await uploadFileToBucket(fileInput.files[0], brand === 'wear' ? 'boutique' : 'nutrition');
    if (!uploaded) return;
    imageUrl = uploaded.url;
  }
  var stockQty = Math.max(0, parseInt(document.getElementById('prodStock').value || '0', 10));
  var payload = {
    name: name,
    brand: brand,
    category_id: document.getElementById('prodCategory').value || null,
    unit: document.getElementById('prodUnit').value.trim() || 'Each',
    price: Math.round(price * 100) / 100,
    stock_qty: stockQty,
    image_url: imageUrl,
    description: document.getElementById('prodDescription').value.trim() || null
  };
  if (editId) {
    var { error } = await window.sbClient.from('products').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
    admToast('Product updated ✓');
  } else {
    payload.in_stock = stockQty > 0;
    payload.active = true;
    var bId = activeBranchId();
    if (bId) payload.branch_id = bId;
    var { error: iErr } = await window.sbClient.from('products').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
    admToast('Product added ✓');
  }
  resetProductForm();
  loadProducts();
}

async function adjustStock(productId, delta) {
  var rec = _allProducts.find(function(p){ return p.id === productId; });
  if (!rec) return;
  var newQty = Math.max(0, (rec.stock_qty || 0) + delta);
  var updates = { stock_qty: newQty };
  if (newQty === 0) updates.in_stock = false;
  var { error } = await window.sbClient.from('products').update(updates).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  rec.stock_qty = newQty;
  if (newQty === 0) rec.in_stock = false;
  admToast('Stock updated ✓');
  filterProducts();
}

async function toggleInStock(productId, currentlyInStock) {
  var { error } = await window.sbClient.from('products').update({ in_stock: !currentlyInStock }).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  var rec = _allProducts.find(function(p){ return p.id === productId; });
  if (rec) rec.in_stock = !currentlyInStock;
  filterProducts();
}

async function toggleProductVisible(productId, currentlyActive) {
  var { error } = await window.sbClient.from('products').update({ active: !currentlyActive }).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  var rec = _allProducts.find(function(p){ return p.id === productId; });
  if (rec) rec.active = !currentlyActive;
  admToast(!currentlyActive ? 'Product visible ✓' : 'Product hidden ✓');
  filterProducts();
}

// ── MUSIC ────────────────────────────────────────────────────────────────────
async function loadMusicAdmin() {
  var el = document.getElementById('musicAdminList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or branch Manager access required.'; return; }
  el.textContent = 'Loading…';
  var { data, error } = await window.sbClient.from('media_library').select('*').eq('media_type', 'audio').order('created_at', { ascending: false });
  if (error) { el.innerHTML = explainSchemaError(error, 'media_library'); return; }
  if (!data || !data.length) { el.textContent = 'No direct audio tracks uploaded yet.'; return; }
  el.innerHTML = data.map(function(t) {
    var u = safeUrl(t.url);
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between"><strong>'+esc(t.title)+'</strong><span class="badge">'+esc(t.category)+'</span></div>'+
      (u ? '<audio controls src="'+esc(u)+'" style="width:100%"></audio>' : '')+
      '<button class="btn xs sec" onclick="copyMediaUrl(\''+esc(u)+'\')">Copy Audio URL</button></div>';
  }).join('');
}

async function uploadAudioTrack() {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var fileInput = document.getElementById('audioFile');
  if (!fileInput || !fileInput.files || !fileInput.files[0]) { admToast('Choose an audio file first'); return; }
  var title = document.getElementById('audioTitle').value.trim() || fileInput.files[0].name;
  var uploaded = await uploadFileToBucket(fileInput.files[0], 'audio');
  if (!uploaded) return;
  var { error } = await window.sbClient.from('media_library').insert({
    category: 'audio', title: title, url: uploaded.url, media_type: 'audio',
    branch_id: activeBranchId() || null, uploaded_by: CURRENT_ADMIN ? CURRENT_ADMIN.id : null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('audioTitle').value = '';
  fileInput.value = '';
  admToast('Audio track uploaded ✓');
  loadMusicAdmin();
}

// ── LOYALTY PROGRAMME ────────────────────────────────────────────────────────
async function loadLoyaltyAdmin() {
  if (!isOwnerOrManager()) return;
  var tasksEl = document.getElementById('loyaltyTasksList');
  var ledgerEl = document.getElementById('loyaltyLedgerList');
  var memSel = document.getElementById('lpMember');
  if (memSel) {
    var mq = window.sbClient.from('members').select('id,full_name').order('full_name');
    var bId = activeBranchId();
    if (bId) mq = mq.eq('branch_id', bId);
    var { data: mData } = await mq;
    memSel.innerHTML = '<option value="">Select member…</option>' + (mData || []).map(function(m){
      return '<option value="'+m.id+'">'+esc(m.full_name)+'</option>';
    }).join('');
  }
  var tRes = await window.sbClient.from('reward_tasks').select('*').order('created_at', { ascending: false });
  if (tRes.error) tasksEl.innerHTML = explainSchemaError(tRes.error, 'reward_tasks');
  else if (!tRes.data || !tRes.data.length) tasksEl.textContent = 'No loyalty tasks configured yet.';
  else tasksEl.innerHTML = tRes.data.map(function(t){
    return '<div class="row"><div style="flex:1"><strong>'+esc(t.title)+'</strong> <span class="badge grn">+'+esc(t.points_value)+' pts</span><br><span style="font-size:11px;color:var(--t2)">'+esc(t.description||'')+'</span></div><span class="badge">'+(t.active?'active':'inactive')+'</span></div>';
  }).join('');

  var lRes = await window.sbClient.from('member_points_ledger').select('*, members(full_name)').order('created_at', { ascending: false }).limit(50);
  if (lRes.error) ledgerEl.innerHTML = explainSchemaError(lRes.error, 'member_points_ledger');
  else if (!lRes.data || !lRes.data.length) ledgerEl.textContent = 'No ledger entries yet.';
  else ledgerEl.innerHTML = lRes.data.map(function(l){
    var cls = l.points_delta >= 0 ? 'badge grn' : 'badge red';
    return '<div class="row"><div style="flex:1"><strong>'+esc(l.members?l.members.full_name:'Member')+'</strong><br><span style="font-size:11px;color:var(--t2)">'+esc(l.reason||'')+' · '+new Date(l.created_at).toLocaleString()+'</span></div><span class="'+cls+'">'+(l.points_delta>=0?'+':'')+esc(l.points_delta)+'</span></div>';
  }).join('');
}

async function addRewardTask() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var title = document.getElementById('ltTitle').value.trim();
  var pts = parseInt(document.getElementById('ltPoints').value || '0', 10);
  if (!title || pts <= 0) { admToast('Enter title and positive points value'); return; }
  var { error } = await window.sbClient.from('reward_tasks').insert({
    branch_id: activeBranchId() || null, title: title, points_value: pts,
    description: document.getElementById('ltDesc').value.trim() || null, active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('ltTitle').value = '';
  document.getElementById('ltDesc').value = '';
  admToast('Loyalty task added ✓');
  loadLoyaltyAdmin();
}

async function adjustMemberPoints() {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var memberId = document.getElementById('lpMember').value;
  var delta = parseInt(document.getElementById('lpDelta').value || '0', 10);
  var reason = document.getElementById('lpReason').value.trim();
  if (!memberId || !delta || !reason) { admToast('Select member, non-zero points, and reason'); return; }
  var { error } = await window.sbClient.from('member_points_ledger').insert({
    member_id: memberId, points_delta: delta, reason: reason, awarded_by: CURRENT_ADMIN.id
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('lpDelta').value = '';
  document.getElementById('lpReason').value = '';
  admToast('Points ledger entry recorded ✓');
  loadLoyaltyAdmin();
}

// ── FITNESS CHALLENGES ───────────────────────────────────────────────────────
async function loadChallengesAdmin() {
  if (!isOwnerOrManager()) return;
  var listEl = document.getElementById('challengesList');
  var subsEl = document.getElementById('challengeSubsList');
  var bId = activeBranchId();
  var cQ = window.sbClient.from('challenges').select('*').order('sort_order');
  if (bId) cQ = cQ.eq('branch_id', bId);
  var cRes = await cQ;
  if (cRes.error) listEl.innerHTML = explainSchemaError(cRes.error, 'challenges');
  else if (!cRes.data || !cRes.data.length) listEl.textContent = 'No challenges configured yet.';
  else listEl.innerHTML = cRes.data.map(function(c){
    return '<div class="row"><div style="flex:1"><strong>'+esc(c.title)+'</strong> <span class="badge">'+esc(c.challenge_type)+'</span> '+
      (c.required_for_discount ? '<span class="badge amber">Required</span>' : '')+'<br>'+
      '<span style="font-size:11px;color:var(--t2)">Target: '+esc(c.target_value ?? '—')+' '+esc(c.target_unit||'')+' · '+esc(c.period)+' · '+esc(c.reward_text||'')+'</span></div>'+
      '<button class="btn xs '+(c.active?'danger':'go')+'" onclick="toggleChallengeActive(\''+c.id+'\','+c.active+')">'+(c.active?'Pause':'Activate')+'</button></div>';
  }).join('');

  var sQ = window.sbClient.from('challenge_submissions').select('*').order('created_at', { ascending: false }).limit(50);
  if (bId) sQ = sQ.eq('branch_id', bId);
  var sRes = await sQ;
  if (sRes.error) subsEl.innerHTML = explainSchemaError(sRes.error, 'challenge_submissions');
  else if (!sRes.data || !sRes.data.length) subsEl.textContent = 'No challenge submissions yet.';
  else subsEl.innerHTML = sRes.data.map(function(s){
    return '<div class="row"><div style="flex:1"><strong>'+esc(s.member_name)+'</strong> <span class="'+statusBadgeClass(s.status)+'">'+esc(s.status)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">Value: '+esc(s.value_achieved ?? '—')+' · '+esc(s.note||'')+'</span></div>'+
      (s.status === 'pending' ? '<div style="display:flex;gap:5px"><button class="btn xs go" onclick="reviewSubmission(\''+s.id+'\',\'verified\')">Verify</button><button class="btn xs danger" onclick="reviewSubmission(\''+s.id+'\',\'rejected\')">Reject</button></div>' : '')+'</div>';
  }).join('');
}

async function addChallenge() {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var title = document.getElementById('chTitle').value.trim();
  if (!title) { admToast('Enter a challenge title'); return; }
  var bId = activeBranchId();
  if (!isOwner() && !bId) { admToast('No branch assigned'); return; }
  var { error } = await window.sbClient.from('challenges').insert({
    branch_id: bId || null,
    title: title,
    challenge_type: document.getElementById('chType').value,
    target_value: document.getElementById('chTargetVal').value ? parseFloat(document.getElementById('chTargetVal').value) : null,
    target_unit: document.getElementById('chTargetUnit').value.trim() || null,
    period: document.getElementById('chPeriod').value,
    required_for_discount: document.getElementById('chRequired').value === 'true',
    start_date: document.getElementById('chStart').value || null,
    end_date: document.getElementById('chEnd').value || null,
    reward_text: document.getElementById('chRewardText').value.trim() || null,
    description: document.getElementById('chDesc').value.trim() || null,
    active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('chTitle').value = '';
  document.getElementById('chDesc').value = '';
  admToast('Challenge created ✓');
  loadChallengesAdmin();
}

async function toggleChallengeActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('challenges').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadChallengesAdmin();
}

async function reviewSubmission(id, status) {
  var { error } = await window.sbClient.from('challenge_submissions').update({
    status: status, verified_by: CURRENT_ADMIN.id, verified_at: new Date().toISOString()
  }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Submission marked ' + status + ' ✓');
  loadChallengesAdmin();
}

// ── REWARDS & DISCOUNTS ──────────────────────────────────────────────────────
async function loadRewardsAdmin() {
  if (!isOwnerOrManager()) return;
  var cpEl = document.getElementById('couponsList');
  var rrEl = document.getElementById('rewardRulesList');
  var rdEl = document.getElementById('redemptionsList');

  var cpRes = await window.sbClient.from('coupons').select('*').order('created_at', { ascending: false });
  if (cpRes.error) cpEl.innerHTML = explainSchemaError(cpRes.error, 'coupons');
  else if (!cpRes.data || !cpRes.data.length) cpEl.textContent = 'No discount codes yet.';
  else cpEl.innerHTML = cpRes.data.map(function(c){
    return '<div class="row"><div style="flex:1"><strong>'+esc(c.code)+'</strong> <span class="badge grn">'+esc(c.discount_type==='percent'?c.discount_value+'%':'R'+c.discount_value)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">Used '+esc(c.times_used||0)+(c.usage_limit?' / '+esc(c.usage_limit):'')+' · Min R'+esc(c.min_order||0)+(c.expires_at?' · Exp '+String(c.expires_at).slice(0,10):'')+'</span></div>'+
      '<button class="btn xs '+(c.active?'danger':'go')+'" onclick="toggleCouponActive(\''+c.id+'\','+c.active+')">'+(c.active?'Disable':'Enable')+'</button></div>';
  }).join('');

  var rrRes = await window.sbClient.from('reward_rules').select('*');
  if (rrRes.error) rrEl.innerHTML = explainSchemaError(rrRes.error, 'reward_rules');
  else if (!rrRes.data || !rrRes.data.length) rrEl.textContent = 'No reward rules yet.';
  else rrEl.innerHTML = rrRes.data.map(function(r){
    return '<div class="row"><div style="flex:1"><strong>'+esc(r.title)+'</strong><br><span style="font-size:11px;color:var(--t2)">'+esc(r.description||r.reward_text||'')+'</span></div><span class="badge">'+(r.active?'active':'inactive')+'</span></div>';
  }).join('');

  var rdRes = await window.sbClient.from('reward_redemptions').select('*, members(full_name), reward_items(title)').order('requested_at', { ascending: false }).limit(50);
  if (rdRes.error) rdEl.innerHTML = explainSchemaError(rdRes.error, 'reward_redemptions');
  else if (!rdRes.data || !rdRes.data.length) rdEl.textContent = 'No redemption requests yet.';
  else rdEl.innerHTML = rdRes.data.map(function(r){
    return '<div class="row"><div style="flex:1"><strong>'+esc(r.members?r.members.full_name:'Member')+'</strong> — '+esc(r.reward_items?r.reward_items.title:'Reward')+' ('+esc(r.points_spent)+' pts)</div><span class="'+statusBadgeClass(r.status)+'">'+esc(r.status)+'</span></div>';
  }).join('');
}

async function addCoupon() {
  if (!isOwner()) { admToast('Owner access only for academy-wide discount codes'); return; }
  var code = document.getElementById('cpCode').value.trim().toUpperCase();
  var val = parseFloat(document.getElementById('cpValue').value || '0');
  if (!code || val <= 0) { admToast('Enter code and valid discount value'); return; }
  var exp = document.getElementById('cpExpires').value;
  var { error } = await window.sbClient.from('coupons').insert({
    code: code,
    discount_type: document.getElementById('cpType').value,
    discount_value: val,
    min_order: parseFloat(document.getElementById('cpMinOrder').value || '0'),
    usage_limit: document.getElementById('cpLimit').value ? parseInt(document.getElementById('cpLimit').value, 10) : null,
    expires_at: exp ? exp + 'T23:59:59Z' : null,
    active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('cpCode').value = '';
  document.getElementById('cpValue').value = '';
  admToast('Discount code created ✓');
  loadRewardsAdmin();
}

async function toggleCouponActive(id, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('coupons').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadRewardsAdmin();
}

// ── EVENTS (Owner only) ──────────────────────────────────────────────────────
async function loadEvents() {
  var el = document.getElementById('eventsList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  var { data, error } = await window.sbClient.from('events').select('*').order('event_date');
  if (error) { el.innerHTML = explainSchemaError(error, 'events'); return; }
  _allEvents = data || [];
  if (!_allEvents.length) { el.textContent = 'No events yet.'; return; }
  el.innerHTML = _allEvents.map(function(ev) {
    var status = ev.status || (ev.event_date ? (ev.event_date < new Date().toISOString().slice(0,10) ? 'past' : 'upcoming') : 'upcoming');
    var cls = status === 'past' ? 'badge red' : (status === 'current' ? 'badge amber' : 'badge grn');
    return '<div class="row"><div style="flex:1"><strong>'+esc(ev.title)+'</strong> <span class="'+cls+'">'+esc(status)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(ev.event_date)+' · '+esc(ev.venue||'')+' · R'+Number(ev.ticket_price||0).toFixed(2)+'</span></div>'+
      '<div style="display:flex;gap:5px;flex-wrap:wrap">'+
      '<button class="btn xs sec" onclick="editEvent(\''+ev.id+'\')">Edit</button>'+
      '<button class="btn xs '+(ev.active?'danger':'go')+'" onclick="toggleEventActive(\''+ev.id+'\','+ev.active+')">'+(ev.active?'Deactivate':'Activate')+'</button>'+
      (ev.competition_slug ? '<button class="btn xs sec" onclick="cloneNextEdition(\''+ev.id+'\')">Next Edition</button>' : '')+
      '</div></div>';
  }).join('');
}

function editEvent(id) {
  var ev = _allEvents.find(function(x){ return x.id === id; });
  if (!ev) return;
  document.getElementById('evEditId').value = ev.id;
  document.getElementById('evTitle').value = ev.title || '';
  document.getElementById('evDescription').value = ev.description || '';
  document.getElementById('evDate').value = ev.event_date || '';
  document.getElementById('evVenue').value = ev.venue || '';
  document.getElementById('evPrice').value = ev.ticket_price || 0;
  document.getElementById('evWaOverride').value = ev.ticket_whatsapp_override || '';
  document.getElementById('evStatus').value = ev.status || '';
  document.getElementById('evCompetitionSlug').value = ev.competition_slug || '';
  document.getElementById('evFormTitle').textContent = 'Edit Event';
  document.getElementById('evSaveBtn').textContent = 'Save Event';
}

function resetEventForm() {
  ['evEditId','evTitle','evDescription','evDate','evVenue','evPrice','evWaOverride','evStatus','evCompetitionSlug'].forEach(function(id){ document.getElementById(id).value = ''; });
  document.getElementById('evFormTitle').textContent = 'Add Event';
  document.getElementById('evSaveBtn').textContent = '+ Add Event';
}

async function saveEvent() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var editId = document.getElementById('evEditId').value;
  var date = document.getElementById('evDate').value;
  var payload = {
    title: document.getElementById('evTitle').value.trim(),
    description: document.getElementById('evDescription').value.trim() || null,
    event_date: date,
    venue: document.getElementById('evVenue').value.trim(),
    ticket_price: parseFloat(document.getElementById('evPrice').value || '0'),
    ticket_whatsapp_override: document.getElementById('evWaOverride').value.trim() || null,
    status: document.getElementById('evStatus').value || null,
    competition_slug: document.getElementById('evCompetitionSlug').value.trim() || null,
    edition_year: date ? new Date(date).getFullYear() : null
  };
  if (!payload.title || !payload.event_date) { admToast('Enter a title and date'); return; }
  if (editId) {
    var { error } = await window.sbClient.from('events').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
    admToast('Event updated ✓');
  } else {
    var { error: iErr } = await window.sbClient.from('events').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
    admToast('Event added ✓');
  }
  resetEventForm();
  loadEvents();
}

function lastSaturdayOfJuly(year) {
  var d = new Date(year, 7, 0);
  d.setDate(d.getDate() - ((d.getDay() - 6 + 7) % 7));
  return d.toISOString().slice(0, 10);
}

async function cloneNextEdition(id) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var source = _allEvents.find(function(e){ return e.id === id; });
  if (!source) return;
  var nextYear = (source.edition_year || new Date(source.event_date).getFullYear()) + 1;
  var suggestedDate = lastSaturdayOfJuly(nextYear);
  if (!confirm('Create ' + nextYear + ' edition for ' + suggestedDate + '?')) return;
  var { error } = await window.sbClient.from('events').insert({
    title: source.title, description: source.description, event_date: suggestedDate,
    venue: source.venue, ticket_price: source.ticket_price,
    ticket_whatsapp_override: source.ticket_whatsapp_override,
    competition_slug: source.competition_slug, edition_year: nextYear, status: 'upcoming', active: true
  });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(nextYear + ' edition created ✓');
  loadEvents();
}

async function toggleEventActive(id, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('events').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadEvents();
}

// ── BRANCHES (Owner only) ────────────────────────────────────────────────────
async function loadBranchesAdmin() {
  var el = document.getElementById('branchesAdminList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  var { data, error } = await window.sbClient.from('branches').select('*').order('slug');
  if (error) { el.innerHTML = explainSchemaError(error, 'branches'); return; }
  BRANCH_CACHE = data || [];
  if (!BRANCH_CACHE.length) { el.textContent = 'No branches found.'; return; }
  el.innerHTML = BRANCH_CACHE.map(function(b) {
    return '<div class="row"><div style="flex:1"><strong>'+esc(b.branch_name || b.coach_name)+'</strong> <span class="badge">'+esc(b.slug)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(b.coach_name)+' · '+esc(b.area)+' · WhatsApp: '+esc(b.whatsapp)+'</span></div>'+
      '<div style="display:flex;gap:5px"><button class="btn xs sec" onclick="editBranch(\''+b.id+'\')">Edit</button>'+
      '<button class="btn xs '+(b.active?'danger':'go')+'" onclick="toggleBranchActive(\''+b.id+'\','+b.active+')">'+(b.active?'Deactivate':'Activate')+'</button></div></div>';
  }).join('');
}

function editBranch(id) {
  var b = BRANCH_CACHE.find(function(x){ return x.id === id; });
  if (!b) return;
  document.getElementById('brEditId').value = b.id;
  document.getElementById('brSlug').value = b.slug || '';
  document.getElementById('brCoachName').value = b.coach_name || '';
  document.getElementById('brArea').value = b.area || '';
  document.getElementById('brName').value = b.branch_name || '';
  document.getElementById('brWhatsapp').value = b.whatsapp || '';
  document.getElementById('brSort').value = b.sort_order || 0;
  document.getElementById('brFormTitle').textContent = 'Edit Branch — ' + b.coach_name;
  document.getElementById('brSaveBtn').textContent = 'Save Branch';
}

function resetBranchForm() {
  ['brEditId','brSlug','brCoachName','brArea','brName','brWhatsapp'].forEach(function(id){ document.getElementById(id).value = ''; });
  document.getElementById('brSort').value = '0';
  document.getElementById('brFormTitle').textContent = 'Add / Edit Branch';
  document.getElementById('brSaveBtn').textContent = '+ Save Branch';
}

async function saveBranch() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var editId = document.getElementById('brEditId').value;
  var payload = {
    slug: document.getElementById('brSlug').value.trim().toLowerCase(),
    coach_name: document.getElementById('brCoachName').value.trim(),
    area: document.getElementById('brArea').value.trim(),
    branch_name: document.getElementById('brName').value.trim(),
    whatsapp: document.getElementById('brWhatsapp').value.replace(/\D/g,''),
    sort_order: parseInt(document.getElementById('brSort').value || '0', 10)
  };
  if (!payload.slug || !payload.coach_name || !payload.area || !payload.whatsapp) { admToast('Fill slug, coach name, area, and WhatsApp'); return; }
  if (editId) {
    var { error } = await window.sbClient.from('branches').update(payload).eq('id', editId);
    if (error) { admToast('Error: ' + error.message); return; }
    admToast('Branch updated ✓');
  } else {
    var { error: iErr } = await window.sbClient.from('branches').insert(payload);
    if (iErr) { admToast('Error: ' + iErr.message); return; }
    admToast('Branch added ✓');
  }
  resetBranchForm();
  await loadBranchCache();
  loadBranchesAdmin();
}

async function toggleBranchActive(id, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('branches').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadBranchesAdmin();
}

// ── ATHLETES / INSTRUCTORS ───────────────────────────────────────────────────
async function populateAthleteFormSelects() {
  var branchSel = document.getElementById('athBranch');
  if (branchSel) {
    branchSel.innerHTML = '<option value="">— unaffiliated / guest —</option>' +
      BRANCH_CACHE.map(function(b){ return '<option value="'+b.id+'">'+esc(b.coach_name)+'</option>'; }).join('');
  }
  var eventSel = document.getElementById('athEvent');
  if (eventSel && window.sbClient) {
    var { data } = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
    eventSel.innerHTML = '<option value="">— no specific edition —</option>' +
      (data || []).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  }
}

async function loadAthletes() {
  var el = document.getElementById('athletesList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  await populateAthleteFormSelects();
  var q = window.sbClient.from('athletes').select('*, events(title,edition_year)').order('created_at', { ascending: false });
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'athletes'); return; }
  _allAthletes = data || [];
  el.innerHTML = _allAthletes.length ? _allAthletes.map(function(a) {
    var branch = BRANCH_CACHE.find(function(b){ return b.id === a.branch_id; });
    return '<div class="row"><div style="flex:1"><strong>'+esc(a.full_name)+'</strong> <span class="badge">'+esc(a.category||'')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+(branch?esc(branch.coach_name):'Unaffiliated')+'</span></div>'+
      '<button class="btn xs '+(a.active?'danger':'go')+'" onclick="toggleAthleteActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button></div>';
  }).join('') : 'No athletes or instructors recorded yet.';
}

async function addAthlete() {
  var name = document.getElementById('athName').value.trim();
  if (!name) { admToast('Enter a name'); return; }
  var bVal = document.getElementById('athBranch').value || (isOwner() ? null : CURRENT_ADMIN.branch_id);
  var { error } = await window.sbClient.from('athletes').insert({
    full_name: name, category: document.getElementById('athCategory').value,
    branch_id: bVal, event_id: document.getElementById('athEvent').value || null,
    bio: document.getElementById('athBio').value.trim() || null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('athName').value = '';
  document.getElementById('athBio').value = '';
  admToast('Saved ✓');
  loadAthletes();
}

async function toggleAthleteActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('athletes').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  loadAthletes();
}

// ── RESULTS & RANKINGS (Owner only) ──────────────────────────────────────────
async function loadResults() {
  var el = document.getElementById('resultsList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  if (!_allAthletes.length) { var { data: ath } = await window.sbClient.from('athletes').select('*'); _allAthletes = ath || []; }
  document.getElementById('resAthlete').innerHTML = '<option value="">Select athlete…</option>' + _allAthletes.map(function(a){ return '<option value="'+a.id+'">'+esc(a.full_name)+'</option>'; }).join('');
  var { data: evs } = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
  document.getElementById('resEvent').innerHTML = '<option value="">Select edition…</option>' + (evs||[]).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  var { data, error } = await window.sbClient.from('results').select('*, athletes(full_name), events(title,edition_year)').order('created_at', { ascending: false });
  if (error) { el.innerHTML = explainSchemaError(error, 'results'); return; }
  el.innerHTML = (data && data.length) ? data.map(function(r){
    return '<div class="row"><div><strong>'+(r.athletes?esc(r.athletes.full_name):'Unknown')+'</strong>'+(r.placement?' — #'+r.placement:'')+'<br><span style="font-size:11px;color:var(--t2)">'+esc(r.notes||'')+'</span></div></div>';
  }).join('') : 'No results recorded yet.';
}

async function addResult() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var a = document.getElementById('resAthlete').value, e = document.getElementById('resEvent').value;
  if (!a || !e) { admToast('Select athlete and edition'); return; }
  var { error } = await window.sbClient.from('results').insert({
    athlete_id: a, event_id: e,
    placement: document.getElementById('resPlacement').value ? parseInt(document.getElementById('resPlacement').value, 10) : null,
    score: document.getElementById('resScore').value ? parseFloat(document.getElementById('resScore').value) : null,
    notes: document.getElementById('resNotes').value.trim() || null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  loadResults();
}

async function loadRankings() {
  var el = document.getElementById('rankingsList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  if (!_allAthletes.length) { var { data: ath } = await window.sbClient.from('athletes').select('*'); _allAthletes = ath || []; }
  document.getElementById('rnkAthlete').innerHTML = '<option value="">Select athlete…</option>' + _allAthletes.map(function(a){ return '<option value="'+a.id+'">'+esc(a.full_name)+'</option>'; }).join('');
  var { data: evs } = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
  document.getElementById('rnkEvent').innerHTML = '<option value="">— general / all-time —</option>' + (evs||[]).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  var { data, error } = await window.sbClient.from('rankings').select('*, athletes(full_name), events(title,edition_year)').order('rank_position');
  if (error) { el.innerHTML = explainSchemaError(error, 'rankings'); return; }
  el.innerHTML = (data && data.length) ? data.map(function(r){
    return '<div class="row"><div><strong>#'+esc(r.rank_position)+' — '+(r.athletes?esc(r.athletes.full_name):'Unknown')+'</strong><br><span style="font-size:11px;color:var(--t2)">'+esc(r.notes||'')+'</span></div></div>';
  }).join('') : 'No rankings set yet.';
}

async function addRanking() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var a = document.getElementById('rnkAthlete').value, pos = document.getElementById('rnkPosition').value;
  if (!a || !pos) { admToast('Select athlete and rank position'); return; }
  var { error } = await window.sbClient.from('rankings').insert({
    athlete_id: a, event_id: document.getElementById('rnkEvent').value || null,
    rank_position: parseInt(pos, 10), notes: document.getElementById('rnkNotes').value.trim() || null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  loadRankings();
}

// ── ENQUIRIES, AVAILABILITY, CAMPAIGNS, MEDIA, NEWS ──────────────────────────
var ENQUIRY_STATUSES = ['new','contacted','closed'];
async function loadEnquiries() {
  var el = document.getElementById('enquiriesList');
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  var q = window.sbClient.from('enquiries').select('*').order('created_at', { ascending: false });
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'enquiries'); return; }
  el.innerHTML = (data && data.length) ? data.map(function(e){
    var opts = ENQUIRY_STATUSES.map(function(s){ return '<option value="'+s+'"'+(s===e.status?' selected':'')+'>'+s+'</option>'; }).join('');
    return '<div class="row"><div style="flex:1"><strong>'+esc(e.name)+'</strong> <span style="font-size:11px;color:var(--t3)">'+esc(e.phone||e.email||'')+'</span><br><span style="font-size:11px;color:var(--t2)">'+esc(e.message||'')+'</span></div>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:4px 6px;font-size:11px" onchange="updateEnquiryStatus(\''+e.id+'\',this.value)">'+opts+'</select></div>';
  }).join('') : 'No enquiries yet.';
}
async function updateEnquiryStatus(id, status) {
  var { error } = await window.sbClient.from('enquiries').update({ status: status }).eq('id', id);
  if (error) admToast('Error: ' + error.message); else admToast('Updated ✓');
}

var DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
async function loadAvailability() {
  var el = document.getElementById('availabilityList');
  var bId = activeBranchId();
  if (!bId) { el.textContent = 'Select a specific branch to view/manage availability.'; return; }
  var { data, error } = await window.sbClient.from('availability').select('*').eq('branch_id', bId).order('day_of_week');
  if (error) { el.innerHTML = explainSchemaError(error, 'availability'); return; }
  el.innerHTML = (data && data.length) ? data.map(function(a){
    return '<div class="row"><div style="flex:1"><strong>'+DAY_NAMES[a.day_of_week]+'</strong> <span class="badge">'+esc(a.slot_type)+'</span><br><span style="font-size:11px;color:var(--t2)">'+esc(a.time_start)+' – '+esc(a.time_end)+'</span></div>'+
      '<button class="btn xs '+(a.active?'danger':'go')+'" onclick="toggleAvailabilityActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button></div>';
  }).join('') : 'No availability set yet.';
}
async function addAvailability() {
  var bId = activeBranchId();
  if (!bId) { admToast('Select a branch first'); return; }
  var s = document.getElementById('availStart').value, e = document.getElementById('availEnd').value;
  if (!s || !e) { admToast('Set start and end time'); return; }
  var { error } = await window.sbClient.from('availability').insert({
    branch_id: bId, day_of_week: parseInt(document.getElementById('availDay').value, 10),
    slot_type: document.getElementById('availType').value, time_start: s, time_end: e
  });
  if (error) { admToast('Error: ' + error.message); return; }
  loadAvailability();
}
async function toggleAvailabilityActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('availability').update({ active: !currentlyActive }).eq('id', id);
  if (!error) loadAvailability();
}

async function loadCampaigns() {
  var el = document.getElementById('campaignsList');
  if (!isOwnerOrManager()) { el.textContent = 'Owner or Manager access required.'; return; }
  var q = window.sbClient.from('campaigns').select('*').order('priority', { ascending: false });
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'campaigns'); return; }
  _allCampaigns = data || [];
  el.innerHTML = _allCampaigns.length ? _allCampaigns.map(function(c){
    return '<div class="row"><div style="flex:1"><strong>'+esc(c.title)+'</strong> <span class="badge'+(c.active?' grn':'')+'">'+(c.active?'active':'inactive')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(c.campaign_type)+' · priority '+esc(c.priority)+'</span></div>'+
      '<button class="btn xs '+(c.active?'danger':'go')+'" onclick="toggleCampaignActive(\''+c.id+'\','+c.active+')">'+(c.active?'Deactivate':'Activate')+'</button></div>';
  }).join('') : 'No campaigns yet.';
}
async function addCampaign() {
  if (!isOwnerOrManager()) { admToast('Permission denied'); return; }
  var title = document.getElementById('campTitle').value.trim();
  if (!title) { admToast('Enter a title'); return; }
  var bId = activeBranchId();
  if (!isOwner() && !bId) { admToast('No branch assigned'); return; }
  var { error } = await window.sbClient.from('campaigns').insert({
    title: title, subtitle: document.getElementById('campSubtitle').value.trim() || null,
    description: document.getElementById('campDescription').value.trim() || null,
    button_text: document.getElementById('campButtonText').value.trim() || null,
    button_url: safeUrl(document.getElementById('campButtonUrl').value) || null,
    campaign_type: document.getElementById('campType').value,
    priority: parseInt(document.getElementById('campPriority').value || '0', 10),
    start_date: document.getElementById('campStart').value || null,
    end_date: document.getElementById('campEnd').value || null,
    branch_id: bId || null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Campaign created ✓');
  loadCampaigns();
}
async function toggleCampaignActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('campaigns').update({ active: !currentlyActive }).eq('id', id);
  if (!error) loadCampaigns();
}

async function uploadFileToBucket(file, folder) {
  var path = folder + '/' + Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.\-_]/g,'_');
  var { error } = await window.sbClient.storage.from('media').upload(path, file);
  if (error) { admToast('Upload failed: ' + error.message); return null; }
  var { data: pub } = window.sbClient.storage.from('media').getPublicUrl(path);
  var mt = file.type.startsWith('video') ? 'video' : (file.type.startsWith('audio') ? 'audio' : 'image');
  return { url: pub.publicUrl, mediaType: mt };
}

async function loadMediaLibrary() {
  var el = document.getElementById('mediaLibraryList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var evRes = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
  var sel = document.getElementById('mlEvent');
  if (sel) sel.innerHTML = '<option value="">— not attached to an event —</option>' + (evRes.data||[]).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  var { data, error } = await window.sbClient.from('media_library').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) { el.style.display = 'block'; el.innerHTML = explainSchemaError(error, 'media_library'); return; }
  _allMedia = data || [];
  filterMediaLibrary();
}
function filterMediaLibrary() {
  var el = document.getElementById('mediaLibraryList');
  var q = (document.getElementById('mlSearch').value || '').toLowerCase();
  var list = q ? _allMedia.filter(function(m){ return (m.title||'').toLowerCase().includes(q) || (m.category||'').includes(q); }) : _allMedia;
  if (!list.length) { el.style.display = 'block'; el.textContent = 'No media uploaded yet.'; return; }
  el.style.display = 'grid';
  el.innerHTML = list.map(function(m){
    var u = safeUrl(m.url);
    var preview = m.media_type === 'video' ? '<video src="'+esc(u)+'" style="width:100%;height:84px;object-fit:cover;border-radius:8px" muted></video>'
      : (m.media_type === 'audio' ? '<div style="height:84px;display:flex;align-items:center;justify-content:center;background:#111;border-radius:8px;font-size:28px">🎵</div>'
      : '<img src="'+esc(u)+'" loading="lazy" style="width:100%;height:84px;object-fit:cover;border-radius:8px">');
    return '<div style="background:var(--s2);border:1px solid var(--bd);border-radius:9px;padding:6px">'+preview+
      '<div style="font-size:10px;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(m.title)+'</div>'+
      '<button class="btn xs sec" style="width:100%;margin-top:4px" onclick="copyMediaUrl(\''+esc(u)+'\')">Copy URL</button></div>';
  }).join('');
}
async function uploadToLibrary() {
  var fileInput = document.getElementById('mlFile');
  if (!fileInput || !fileInput.files || !fileInput.files[0]) { admToast('Choose a file first'); return; }
  var title = document.getElementById('mlTitle').value.trim() || fileInput.files[0].name;
  var category = document.getElementById('mlCategory').value;
  var uploaded = await uploadFileToBucket(fileInput.files[0], category);
  if (!uploaded) return;
  var { error } = await window.sbClient.from('media_library').insert({
    category: category, title: title, url: uploaded.url, media_type: uploaded.mediaType,
    branch_id: activeBranchId() || null, event_id: document.getElementById('mlEvent').value || null,
    uploaded_by: CURRENT_ADMIN ? CURRENT_ADMIN.id : null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('mlTitle').value = '';
  fileInput.value = '';
  admToast('Uploaded ✓');
  loadMediaLibrary();
}
function copyMediaUrl(url) {
  if (!url) return;
  navigator.clipboard.writeText(url).then(function(){ admToast('URL copied ✓'); }).catch(function(){ prompt('Copy URL:', url); });
}

async function loadNewsAdmin() {
  var el = document.getElementById('newsList');
  if (!hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  var q = window.sbClient.from('news_posts').select('*').order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.innerHTML = explainSchemaError(error, 'news_posts'); return; }
  _allNews = data || [];
  el.innerHTML = _allNews.length ? _allNews.map(function(n){
    return '<div class="row"><div style="flex:1"><strong>'+esc(n.title)+'</strong> <span class="badge">'+esc(n.category)+'</span><br><span style="font-size:11px;color:var(--t2)">'+esc(n.body||'')+'</span></div>'+
      '<button class="btn xs '+(n.published?'danger':'go')+'" onclick="toggleNewsPublished(\''+n.id+'\','+n.published+')">'+(n.published?'Unpublish':'Publish')+'</button></div>';
  }).join('') : 'No posts yet.';
}
async function addNews() {
  if (!hasValidScope()) { admToast('No branch assigned'); return; }
  var title = document.getElementById('newsTitle').value.trim();
  if (!title) { admToast('Enter a title'); return; }
  var payload = {
    category: document.getElementById('newsCategory').value,
    title: title, body: document.getElementById('newsBody').value.trim(),
    branch_id: isOwner() ? (activeBranchId() || null) : CURRENT_ADMIN.branch_id
  };
  var fi = document.getElementById('newsMediaFile');
  if (fi && fi.files && fi.files[0]) {
    var uploaded = await uploadFileToBucket(fi.files[0], 'news');
    if (!uploaded) return;
    payload.media_url = uploaded.url; payload.media_type = uploaded.mediaType;
  }
  var { error } = await window.sbClient.from('news_posts').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('newsTitle').value = '';
  document.getElementById('newsBody').value = '';
  if (fi) fi.value = '';
  admToast('Posted ✓');
  loadNewsAdmin();
}
async function toggleNewsPublished(id, currentlyPublished) {
  var { error } = await window.sbClient.from('news_posts').update({ published: !currentlyPublished }).eq('id', id);
  if (!error) loadNewsAdmin();
}

// ── REPORTS, ANALYTICS & SETTINGS ────────────────────────────────────────────
async function loadReports() {
  var el = document.getElementById('reportsBody');
  if (!isOwnerOrManager() || !hasValidScope()) { el.innerHTML = scopeBlockedHtml(); return; }
  el.textContent = 'Loading…';
  var bId = activeBranchId();
  var memQ = window.sbClient.from('members').select('id',{count:'exact'});
  var ordQ = window.sbClient.from('orders').select('total,order_type,brand');
  var bkQ = window.sbClient.from('class_bookings').select('id',{count:'exact'});
  if (bId) { memQ = memQ.eq('branch_id', bId); ordQ = ordQ.eq('branch_id', bId); bkQ = bkQ.eq('branch_id', bId); }
  var [memRes, ordRes, bkRes] = await Promise.all([memQ, ordQ, bkQ]);
  if (ordRes.error) { el.innerHTML = explainSchemaError(ordRes.error, 'orders'); return; }
  var orders = ordRes.data || [];
  var sum = function(arr){ return arr.reduce(function(s,o){ return s + (parseFloat(o.total)||0); }, 0); };
  el.innerHTML =
    '<div class="row"><div>Scope</div><strong>'+esc(bId ? branchLabel(bId) : 'All Branches')+'</strong></div>'+
    '<div class="row"><div>Total members</div><strong>'+(memRes.count ?? '—')+'</strong></div>'+
    '<div class="row"><div>Total class bookings</div><strong>'+(bkRes.count ?? '—')+'</strong></div>'+
    '<div class="row"><div>Total orders revenue</div><strong>R'+sum(orders).toFixed(2)+'</strong></div>'+
    '<div class="row"><div>Nutrition sales</div><strong>R'+sum(orders.filter(function(o){return o.brand==='nutrition';})).toFixed(2)+'</strong></div>'+
    '<div class="row"><div>Wear sales</div><strong>R'+sum(orders.filter(function(o){return o.brand==='wear';})).toFixed(2)+'</strong></div>'+
    '<div class="row"><div>Event ticket sales</div><strong>R'+sum(orders.filter(function(o){return o.order_type==='event_ticket';})).toFixed(2)+'</strong></div>';
}

function exportReportsCSV() {
  var rows = [['Metric','Value']];
  var el = document.getElementById('reportsBody');
  if (el) Array.prototype.forEach.call(el.querySelectorAll('.row'), function(r){
    var d = r.querySelector('div'), s = r.querySelector('strong');
    if (d && s) rows.push([d.textContent.trim(), s.textContent.trim()]);
  });
  var csv = rows.map(function(r){ return r.map(function(c){ return '"'+String(c).replace(/"/g,'""')+'"'; }).join(','); }).join('\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'tfa-report-' + new Date().toISOString().slice(0,10) + '.csv';
  a.click();
  admToast('Report exported ✓');
}

var _chartIncome = null, _chartBranches = null;
async function loadAnalytics() {
  if (!isOwner() || typeof Chart === 'undefined' || !window.sbClient) return;
  var { data: orders } = await window.sbClient.from('orders').select('total,created_at');
  var byMonth = {};
  (orders || []).forEach(function(o){ var m = (o.created_at||'').slice(0,7); byMonth[m] = (byMonth[m]||0) + (parseFloat(o.total)||0); });
  var months = Object.keys(byMonth).sort();
  var incomeCtx = document.getElementById('chartIncome');
  if (incomeCtx) {
    if (_chartIncome) _chartIncome.destroy();
    _chartIncome = new Chart(incomeCtx, {
      type: 'line',
      data: { labels: months, datasets: [{ label: 'Monthly Revenue (R)', data: months.map(function(m){return byMonth[m];}), borderColor: '#25D366', backgroundColor: 'rgba(37,211,102,.15)', fill: true }] },
      options: { responsive: true, plugins: { legend: { labels: { color: '#f2f0f5' } } }, scales: { x: { ticks: { color: '#c0bcd0' } }, y: { ticks: { color: '#c0bcd0' } } } }
    });
  }
  var { data: members } = await window.sbClient.from('members').select('branch_id').eq('active', true);
  var byBranch = {};
  BRANCH_CACHE.forEach(function(b){ byBranch[b.slug] = 0; });
  (members || []).forEach(function(m){ var s = slugForBranchId(m.branch_id); if (s) byBranch[s] = (byBranch[s]||0) + 1; });
  var branchCtx = document.getElementById('chartBranches');
  if (branchCtx) {
    if (_chartBranches) _chartBranches.destroy();
    _chartBranches = new Chart(branchCtx, {
      type: 'bar',
      data: { labels: Object.keys(byBranch), datasets: [{ label: 'Active Members', data: Object.values(byBranch), backgroundColor: '#6a1cb8' }] },
      options: { responsive: true, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: '#c0bcd0' } }, y: { ticks: { color: '#c0bcd0' } } } }
    });
  }
}

// ── STAFF & ROLES (Owner only) ───────────────────────────────────────────────
async function loadCoaches() {
  var el = document.getElementById('coachesList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  var branchSel = document.getElementById('newCoachBranch');
  if (branchSel) {
    branchSel.innerHTML = '<option value="">Select assigned branch…</option>' + BRANCH_CACHE.map(function(b){
      return '<option value="'+b.id+'">'+esc(b.coach_name)+' — '+esc(b.area)+'</option>';
    }).join('');
  }
  var { data, error } = await window.sbClient.from('admin_users').select('*').order('role');
  if (error) { el.innerHTML = explainSchemaError(error, 'admin_users'); return; }
  el.innerHTML = (data || []).map(function(a) {
    var isSelf = CURRENT_ADMIN && a.id === CURRENT_ADMIN.id;
    var branchOpts = ['<option value="">— none —</option>'].concat(BRANCH_CACHE.map(function(b){
      return '<option value="'+b.id+'"'+(a.branch_id===b.id?' selected':'')+'>'+esc(b.coach_name)+' — '+esc(b.area)+'</option>';
    })).join('');
    var roleOpts = ['owner','manager','coach','staff'].map(function(r){
      return '<option value="'+r+'"'+(a.role===r?' selected':'')+'>'+r+'</option>';
    }).join('');
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between"><strong>'+esc(a.full_name)+(isSelf?' (you)':'')+'</strong><span class="badge'+(a.active?' grn':' red')+'">'+(a.active?'active':'inactive')+'</span></div>'+
      '<div class="inline-form" style="margin-bottom:0">'+
      '<select class="inp" style="margin-bottom:0" '+(isSelf?'disabled':'')+' onchange="updateStaffRole(\''+a.id+'\',this.value)">'+roleOpts+'</select>'+
      '<select class="inp" style="margin-bottom:0" onchange="assignCoachBranch(\''+a.id+'\',this.value)">'+branchOpts+'</select></div>'+
      (isSelf ? '' : '<button class="btn xs '+(a.active?'danger':'go')+'" onclick="toggleCoachActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button>')+'</div>';
  }).join('');
}

async function createCoach() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var fullName = document.getElementById('newCoachName').value.trim();
  var email = document.getElementById('newCoachEmail').value.trim();
  var password = document.getElementById('newCoachPassword').value;
  var role = document.getElementById('newCoachRole').value;
  var branchId = document.getElementById('newCoachBranch').value;
  if (!fullName || !email || !password || !branchId) { admToast('Fill all fields including assigned branch'); return; }
  if (password.length < 8) { admToast('Password must be at least 8 characters'); return; }
  var session = await AUTH.getSession();
  if (!session) { admToast('Session expired — please log in again'); return; }
  try {
    var res = await fetch('/.netlify/functions/create-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ email: email, password: password, fullName: fullName, branchId: branchId, role: role })
    });
    var bodyText = await res.text();
    if (!res.ok) { admToast('Error: ' + bodyText, 5000); return; }
    document.getElementById('newCoachName').value = '';
    document.getElementById('newCoachEmail').value = '';
    document.getElementById('newCoachPassword').value = '';
    admToast('Staff account created ✓');
    loadCoaches();
  } catch (e) { admToast('Could not reach create-coach endpoint: ' + e.message, 5000); }
}

async function updateStaffRole(adminId, role) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  if (CURRENT_ADMIN && adminId === CURRENT_ADMIN.id) { admToast('Cannot change your own Owner role'); return; }
  var { error } = await window.sbClient.from('admin_users').update({ role: role }).eq('id', adminId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Role updated ✓');
  loadCoaches();
}

async function assignCoachBranch(adminId, branchId) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('admin_users').update({ branch_id: branchId || null }).eq('id', adminId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Branch assigned ✓');
  loadCoaches();
}

async function toggleCoachActive(adminId, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  if (CURRENT_ADMIN && adminId === CURRENT_ADMIN.id) { admToast('Cannot deactivate yourself'); return; }
  var { error } = await window.sbClient.from('admin_users').update({ active: !currentlyActive }).eq('id', adminId);
  if (error) { admToast('Error: ' + error.message); return; }
  loadCoaches();
}

// ── SETTINGS (Owner only) ────────────────────────────────────────────────────
async function loadSettings() {
  var el = document.getElementById('settingsList');
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  var { data, error } = await window.sbClient.from('app_settings').select('*').order('setting_key');
  if (error) { el.innerHTML = explainSchemaError(error, 'app_settings'); return; }
  if (!data || !data.length) { el.textContent = 'No settings stored yet.'; return; }
  el.innerHTML = data.map(function(s){
    return '<div class="row"><div style="flex:1"><strong>'+esc(s.label || s.setting_key)+'</strong> <span class="badge">'+esc(s.setting_key)+'</span><br>'+
      '<span style="font-size:12px;color:var(--t2)">'+esc(s.setting_value||'')+'</span></div>'+
      '<span class="badge">'+(s.is_public?'public':'internal')+'</span></div>';
  }).join('');
}

async function saveSetting() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var key = document.getElementById('setKey').value.trim().toLowerCase().replace(/[^a-z0-9_\-]/g,'_');
  if (!key) { admToast('Enter setting key'); return; }
  var { error } = await window.sbClient.from('app_settings').upsert({
    branch_id: null,
    setting_key: key,
    setting_value: document.getElementById('setValue').value.trim(),
    label: document.getElementById('setLabel').value.trim() || key,
    is_public: document.getElementById('setPublic').value === 'true',
    updated_at: new Date().toISOString()
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('setKey').value = '';
  document.getElementById('setValue').value = '';
  document.getElementById('setLabel').value = '';
  admToast('Setting saved ✓');
  loadSettings();
}

// ── NOTIFICATIONS ────────────────────────────────────────────────────────────
async function loadNotifications() {
  var el = document.getElementById('notifList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  var { data, error } = await window.sbClient.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
  if (error) { el.innerHTML = explainSchemaError(error, 'notifications'); return; }
  if (!data || !data.length) { el.textContent = 'No notifications yet.'; return; }
  el.innerHTML = data.map(function(n){
    return '<div class="row"><div style="flex:1"><strong>'+esc(n.title)+'</strong><br><span style="font-size:11px;color:var(--t2)">'+esc(n.message||'')+'</span></div>'+
      (n.read ? '<span class="badge">read</span>' : '<button class="btn xs sec" onclick="markNotifRead(\''+n.id+'\')">Mark read</button>')+'</div>';
  }).join('');
}

async function markNotifRead(id) {
  var { error } = await window.sbClient.from('notifications').update({ read: true }).eq('id', id);
  if (!error) loadNotifications();
}

// ── MY ACCOUNT ───────────────────────────────────────────────────────────────
async function loadAccount() {
  var el = document.getElementById('accountSummary');
  var session = await AUTH.getSession();
  document.getElementById('acctName').value = (CURRENT_ADMIN && CURRENT_ADMIN.full_name) || '';
  el.innerHTML = '<h4>Profile</h4><div style="font-size:13px;line-height:1.7">'+
    '<strong>Name:</strong> ' + esc(CURRENT_ADMIN && CURRENT_ADMIN.full_name) + '<br>'+
    '<strong>Email:</strong> ' + esc(session && session.user ? session.user.email : '') + '<br>'+
    '<strong>Role:</strong> ' + esc(CURRENT_ADMIN && CURRENT_ADMIN.role) + '<br>'+
    '<strong>Branch Scope:</strong> ' + esc(isOwner() ? 'All Branches (Global Owner)' : (CURRENT_ADMIN && CURRENT_ADMIN.branch_id ? branchLabel(CURRENT_ADMIN.branch_id) : 'Unassigned')) + '</div>';
}

async function updateAccountPin() {
  var name = document.getElementById('acctName').value.trim();
  var pin = document.getElementById('acctPin').value.trim();
  var res = await AUTH.updateOwnPin(name, pin);
  if (!res.ok) { admToast('Error: ' + res.error); return; }
  document.getElementById('acctPin').value = '';
  CURRENT_ADMIN.full_name = name;
  applyRoleUI();
  admToast('Name & PIN updated ✓');
}

async function updateAccountPassword() {
  var p1 = document.getElementById('acctPass').value;
  var p2 = document.getElementById('acctPass2').value;
  if (p1 !== p2) { admToast('Passwords do not match'); return; }
  var res = await AUTH.updatePassword(p1);
  if (!res.ok) { admToast('Error: ' + res.error); return; }
  document.getElementById('acctPass').value = '';
  document.getElementById('acctPass2').value = '';
  admToast('Password updated ✓');
}

document.addEventListener('DOMContentLoaded', render);
