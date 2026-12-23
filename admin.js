/* admin.js v3.0 — Total Fitness Academy admin dashboard.
   Built on the exact Hair-Herb Saloon auth/tab/toast architecture, extended
   with role-based branch scoping: Super Admin (owner/manager) sees every
   branch (or one at a time via the branch selector); Coach accounts are
   always locked to their own branch. RLS on the database is the real
   security boundary — this client-side filtering is for a clean UI only.
*/

let currentTab = 'orders';
let _allOrders = [], _allBookings = [], _allProducts = [], _allMembers = [], _allClasses = [], _allEvents = [], _allNews = [];
let CURRENT_ADMIN = null;   // { id, full_name, role, branch_id }
let BRANCH_CACHE = [];      // [{ id, slug, coach_name, area, whatsapp }]

// ── XSS-safe escape ──────────────────────────────────────────────────────────
function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ── Admin toast ───────────────────────────────────────────────────────────────
function admToast(msg, ms) {
  var el = document.getElementById('admToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(function(){ el.classList.remove('on'); }, ms || 3000);
}

// ── Branch helpers ───────────────────────────────────────────────────────────
async function loadBranchCache() {
  if (!window.sbClient) return;
  var { data, error } = await window.sbClient.from('branches').select('*').order('slug');
  if (!error) BRANCH_CACHE = data || [];
}
function branchIdForSlug(slug) {
  var b = BRANCH_CACHE.find(function(x){ return x.slug === slug; });
  return b ? b.id : null;
}
function slugForBranchId(id) {
  var b = BRANCH_CACHE.find(function(x){ return x.id === id; });
  return b ? b.slug : null;
}
// The branch currently in effect for every query on this page:
// - Coach: always their own branch (server-enforced by RLS regardless)
// - Owner/manager: whatever is selected in the branch dropdown ('' = all)
function activeBranchId() {
  if (!CURRENT_ADMIN) return null;
  if (CURRENT_ADMIN.role === 'coach') return CURRENT_ADMIN.branch_id;
  var sel = document.getElementById('branchSelect');
  var slug = sel ? sel.value : '';
  return slug ? branchIdForSlug(slug) : null; // null = no filter = all branches
}
function isOwner() { return CURRENT_ADMIN && (CURRENT_ADMIN.role === 'owner' || CURRENT_ADMIN.role === 'manager'); }

function onBranchChange() { loadStats(); switchTab(currentTab); }

// ── Screen routing ───────────────────────────────────────────────────────────
async function render() {
  if (window.sbClient === undefined) {
    await new Promise(function(resolve) { setTimeout(resolve, 100); });
  }

  var session = await AUTH.guard();
  var ids = ['loginScreen','createAdminScreen','pinSetupScreen','lockScreen','dashboard'];
  ids.forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });

  if (!session) {
    var hasAdmin = await AUTH.checkHasAdmin();
    var show = hasAdmin ? 'loginScreen' : 'createAdminScreen';
    document.getElementById(show).classList.remove('hidden');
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
  await loadBranchCache();
  applyRoleUI();

  document.getElementById('dashboard').classList.remove('hidden');
  loadStats();
  switchTab(currentTab);
}

function applyRoleUI() {
  var nameLbl = document.getElementById('adminNameLbl');
  var roleBadge = document.getElementById('roleBadge');
  var branchWrap = document.getElementById('branchSelectWrap');
  var eventsBtn = document.getElementById('tabBtnEvents');
  var analyticsBtn = document.getElementById('tabBtnAnalytics');
  var coachesBtn = document.getElementById('tabBtnCoaches');
  var resultsBtn = document.getElementById('tabBtnResults');
  var rankingsBtn = document.getElementById('tabBtnRankings');
  if (!CURRENT_ADMIN) return;
  if (nameLbl) nameLbl.textContent = CURRENT_ADMIN.full_name || '';
  if (isOwner()) {
    if (roleBadge) roleBadge.textContent = 'Super Admin (Owner)';
    if (branchWrap) branchWrap.classList.remove('hidden');
    if (eventsBtn) eventsBtn.classList.remove('hidden');
    if (analyticsBtn) analyticsBtn.classList.remove('hidden');
    if (coachesBtn) coachesBtn.classList.remove('hidden');
    if (resultsBtn) resultsBtn.classList.remove('hidden');
    if (rankingsBtn) rankingsBtn.classList.remove('hidden');
  } else {
    var slug = slugForBranchId(CURRENT_ADMIN.branch_id);
    var b = BRANCH_CACHE.find(function(x){ return x.id === CURRENT_ADMIN.branch_id; });
    if (roleBadge) roleBadge.textContent = 'Coach — ' + (b ? b.coach_name : slug || '');
    if (branchWrap) branchWrap.classList.add('hidden'); // coaches never choose — always their own branch
    if (eventsBtn) eventsBtn.classList.add('hidden');       // owner-only per spec
    if (analyticsBtn) analyticsBtn.classList.add('hidden'); // owner-only per spec
    if (coachesBtn) coachesBtn.classList.add('hidden');     // owner-only per spec
    if (resultsBtn) resultsBtn.classList.add('hidden');     // results are centrally judged, owner-only for now
    if (rankingsBtn) rankingsBtn.classList.add('hidden');   // curated by owner, same reasoning
  }
}

// ── Auth actions (unchanged from Hair-Herb Saloon) ───────────────────────────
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
    errEl.textContent = 'Account created! Check your email to confirm, then come back and log in.';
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
  if (!name)          { errEl.textContent = 'Enter your name.'; return; }
  if (pin.length < 4) { errEl.textContent = 'PIN must be at least 4 digits.'; return; }
  if (pin !== pin2)   { errEl.textContent = 'PINs do not match.'; return; }
  var res = await AUTH.setupPin(name, pin);
  if (!res.ok) { errEl.textContent = res.error; return; }
  render();
}

async function doPinUnlock() {
  var pin   = document.getElementById('pinInput').value.trim();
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
  if (!window.sbClient) return;
  try {
    var today = new Date().toISOString().slice(0, 10);
    var bId = activeBranchId();

    var ordQ = window.sbClient.from('orders').select('id', { count: 'exact' })
      .gte('created_at', today + 'T00:00:00').lt('created_at', today + 'T23:59:59');
    var bkQ = window.sbClient.from('class_bookings').select('id', { count: 'exact' }).eq('status','pending');
    var memQ = window.sbClient.from('members').select('id', { count: 'exact' }).eq('active', true);
    var stockQ = window.sbClient.from('products').select('id', { count: 'exact' })
      .lt('stock_qty', 5).eq('in_stock', true);
    if (bId) { ordQ = ordQ.eq('branch_id', bId); bkQ = bkQ.eq('branch_id', bId); memQ = memQ.eq('branch_id', bId); stockQ = stockQ.eq('branch_id', bId); }

    var [ordRes, bkRes, memRes, stockRes] = await Promise.all([ordQ, bkQ, memQ, stockQ]);
    var s = document.getElementById('statOrders');   if (s) s.textContent = ordRes.count   ?? 0;
    var b = document.getElementById('statBookings'); if (b) b.textContent = bkRes.count    ?? 0;
    var m = document.getElementById('statMembers');  if (m) m.textContent = memRes.count   ?? 0;
    var l = document.getElementById('statLowStock'); if (l) l.textContent = stockRes.count ?? 0;
  } catch (e) {}
}

// ── Tab switching ─────────────────────────────────────────────────────────────
var ALL_TABS = ['orders','bookings','members','classes','products','events','athletes','campaigns','results','rankings','enquiries','media','availability','news','reports','analytics','coaches','notifications'];
function switchTab(tab) {
  if ((tab === 'events' || tab === 'analytics' || tab === 'coaches' || tab === 'results' || tab === 'rankings') && !isOwner()) tab = 'orders'; // guard against stale state
  currentTab = tab;
  document.querySelectorAll('.tabs button').forEach(function(b) {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  ALL_TABS.forEach(function(t) {
    var el = document.getElementById('tab' + t[0].toUpperCase() + t.slice(1));
    if (el) el.classList.toggle('hidden', t !== tab);
  });
  if (tab === 'orders')        loadOrders();
  if (tab === 'bookings')      loadBookings();
  if (tab === 'members')       loadMembers();
  if (tab === 'classes')       loadClasses();
  if (tab === 'products')      loadProducts();
  if (tab === 'events')        loadEvents();
  if (tab === 'athletes')      loadAthletes();
  if (tab === 'campaigns')     loadCampaigns();
  if (tab === 'results')       loadResults();
  if (tab === 'rankings')      loadRankings();
  if (tab === 'enquiries')     loadEnquiries();
  if (tab === 'media')         loadMediaLibrary();
  if (tab === 'availability')  loadAvailability();
  if (tab === 'news')          loadNewsAdmin();
  if (tab === 'reports')       loadReports();
  if (tab === 'analytics')     loadAnalytics();
  if (tab === 'coaches')       loadCoaches();
  if (tab === 'notifications') loadNotifications();
}

// ── ORDERS (brand-tagged: fitness / nutrition / wear) ────────────────────────
var ORDER_STATUSES = ['pending','confirmed','preparing','ready','completed','cancelled'];

async function loadOrders() {
  var el = document.getElementById('ordersList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('orders').select('*, order_items(*)')
    .order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allOrders = data || [];
  renderOrders(_allOrders);
}

function filterOrders() {
  var q = (document.getElementById('orderSearch').value || '').toLowerCase();
  renderOrders(q ? _allOrders.filter(function(o) {
    return o.customer_name.toLowerCase().includes(q) || (o.customer_phone || '').includes(q);
  }) : _allOrders);
}

function statusBadgeClass(s) {
  if (['completed','confirmed'].includes(s)) return 'badge grn';
  if (['cancelled'].includes(s)) return 'badge red';
  if (['pending'].includes(s)) return 'badge amber';
  return 'badge';
}

function renderOrders(list) {
  var el = document.getElementById('ordersList');
  if (!list.length) { el.textContent = 'No orders found.'; return; }
  el.innerHTML = list.map(function(o) {
    var statusOpts = ORDER_STATUSES.map(function(s) {
      return '<option value="'+s+'"'+(s===o.status?' selected':'')+'>'+s+'</option>';
    }).join('');
    return '<div class="row"><div style="flex:1;min-width:0">'+
      '<strong>'+esc(o.customer_name)+'</strong> <span style="color:var(--t3);font-size:12px">'+esc(o.customer_phone)+'</span> '+
      '<span class="badge">'+esc(o.brand||'fitness')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+new Date(o.created_at).toLocaleString()+' · R'+esc(o.total)+' · '+(o.order_items||[]).length+' item(s)</span>'+
      '</div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">'+
      '<span class="'+statusBadgeClass(o.status)+'">'+esc(o.status)+'</span>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:3px 6px;font-size:11px" onchange="updateOrderStatus(\''+o.id+'\',this.value)">'+statusOpts+'</select>'+
      '</div></div>';
  }).join('');
}

// ── PUSH BROADCAST (server-side send via Netlify function) ──────────────────
// Requires VAPID + service-role env vars on Netlify (see migration-004).
// Fails silently (toast only) if not configured yet — never blocks the
// admin action itself (marking an order ready must always succeed).
async function sendPushBroadcast(title, body, type) {
  if (!window.sbClient) return;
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
  if (!window.sbClient) return;
  var { error } = await window.sbClient.from('orders').update({ status }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Status updated ✓');
  if (status === 'ready') sendPushBroadcast('Order Ready', 'Your Total Fitness Academy order is ready.', 'order_ready');
}

// ── CLASS BOOKINGS (replaces Hair-Herb's hair-appointment `bookings` tab) ────
var CLASS_BOOKING_STATUSES = ['pending','confirmed','cancelled'];

async function loadBookings() {
  var el = document.getElementById('bookingsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('class_bookings').select('*').order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allBookings = data || [];
  renderBookings(_allBookings);
}

function renderBookings(list) {
  var el = document.getElementById('bookingsList');
  if (!list.length) { el.textContent = 'No class bookings found.'; return; }
  el.innerHTML = list.map(function(b) {
    var statusOpts = CLASS_BOOKING_STATUSES.map(function(s) {
      return '<option value="'+s+'"'+(s===b.status?' selected':'')+'>'+s+'</option>';
    }).join('');
    return '<div class="row"><div style="flex:1;min-width:0">'+
      '<strong>'+esc(b.member_name)+'</strong> <span style="color:var(--t3);font-size:12px">'+esc(b.member_phone)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+new Date(b.created_at).toLocaleString()+'</span>'+
      '</div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">'+
      '<span class="'+statusBadgeClass(b.status)+'">'+esc(b.status)+'</span>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:3px 6px;font-size:11px" onchange="updateBookingStatus(\''+b.id+'\',this.value)">'+statusOpts+'</select>'+
      '</div></div>';
  }).join('');
}

async function updateBookingStatus(id, status) {
  if (!window.sbClient) return;
  var { error } = await window.sbClient.from('class_bookings').update({ status }).eq('id', id);
  if (error) admToast('Error: ' + error.message);
  else admToast('Status updated ✓');
}

// ── MEMBERS (with weight tracking for the Coach Cbonza loyalty rule) ─────────
async function loadMembers() {
  var el = document.getElementById('membersList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('members').select('*').order('created_at', { ascending: false }).limit(200);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allMembers = data || [];
  renderMembers(_allMembers);
}

function renderMembers(list) {
  var el = document.getElementById('membersList');
  if (!list.length) { el.textContent = 'No members yet.'; return; }
  el.innerHTML = list.map(function(m) {
    var slug = slugForBranchId(m.branch_id);
    var lossKg = (m.weight_start != null && m.weight_current != null) ? (m.weight_start - m.weight_current) : null;
    var loyaltyEligible = slug === 'cbonza' && lossKg != null && lossKg > 5;
    var progressPct = lossKg != null ? Math.max(0, Math.min(100, (lossKg / 5) * 100)) : 0;
    var goalLine = (m.goal_weight != null && m.weight_current != null)
      ? ' · Goal: ' + m.goal_weight + 'kg (currently ' + m.weight_current + 'kg)' : '';
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between"><strong>'+esc(m.full_name)+'</strong>'+
      '<span class="badge">'+esc(m.membership_type)+'</span></div>'+
      '<div style="font-size:11px;color:var(--t2)">'+esc(m.phone)+(m.email?' · '+esc(m.email):'')+' · Joined '+esc(m.joined_at)+
      (m.bmi ? ' · BMI: '+m.bmi : '')+goalLine+
      (m.loyalty_points ? ' · 🏆 '+m.loyalty_points+' pt(s)' : '')+'</div>'+
      (slug === 'cbonza' && lossKg != null ?
        '<div style="background:var(--bd);border-radius:6px;height:8px;overflow:hidden">'+
        '<div style="background:var(--grn);height:100%;width:'+progressPct.toFixed(0)+'%"></div></div>'+
        '<div style="font-size:10px;color:var(--t3)">'+lossKg.toFixed(1)+'kg / 5kg toward loyalty point</div>' : '')+
      '<div style="display:flex;gap:6px;flex-wrap:wrap">'+
      '<button class="btn xs sec" onclick="markAttendance(\''+m.id+'\',\''+m.branch_id+'\')">✅ Mark Present Today</button>'+
      (slug === 'cbonza' ? '<button class="btn xs sec" onclick="setWeight(\''+m.id+'\')">⚖️ Update Weight</button>' : '')+
      (loyaltyEligible ? '<button class="btn xs" onclick="awardLoyalty(\''+m.id+'\')">🏆 Award Loyalty</button>' : '')+
      (isOwner() && m.loyalty_points > 0 ? '<button class="btn xs sec" onclick="redeemLoyalty(\''+m.id+'\')">🎁 Redeem Reward</button>' : '')+
      '</div>'+
      '</div>';
  }).join('');
}

async function addMember() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var name = document.getElementById('memName').value.trim();
  var phone = document.getElementById('memPhone').value.trim();
  var whatsapp = document.getElementById('memWhatsapp').value.trim();
  var email = document.getElementById('memEmail').value.trim();
  var height = document.getElementById('memHeight').value;
  var weightStart = document.getElementById('memWeightStart').value;
  var goalWeight = document.getElementById('memGoalWeight').value;
  var emergencyContact = document.getElementById('memEmergencyContact').value.trim();
  var notes = document.getElementById('memNotes').value.trim();
  var type = document.getElementById('memType').value;
  if (!name || !phone) { admToast('Enter a name and phone number'); return; }
  var bId = activeBranchId();
  if (!bId) { admToast('Select a specific branch before adding a member'); return; }
  var payload = { branch_id: bId, full_name: name, phone: phone, membership_type: type };
  if (whatsapp) payload.whatsapp_number = whatsapp;
  if (email) payload.email = email;
  if (height) payload.height_cm = parseFloat(height);
  if (goalWeight) payload.goal_weight = parseFloat(goalWeight);
  if (emergencyContact) payload.emergency_contact = emergencyContact;
  if (notes) payload.notes = notes;
  if (weightStart) { payload.weight_start = parseFloat(weightStart); payload.weight_current = parseFloat(weightStart); payload.weight_updated_at = new Date().toISOString(); }
  var { error } = await window.sbClient.from('members').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  ['memName','memPhone','memWhatsapp','memEmail','memHeight','memWeightStart','memGoalWeight','memEmergencyContact','memNotes'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  admToast('Member added ✓');
  loadMembers();
}

async function markAttendance(memberId, branchId) {
  if (!window.sbClient) return;
  var { error } = await window.sbClient.from('attendance').upsert({
    branch_id: branchId, member_id: memberId, attend_date: new Date().toISOString().slice(0,10), present: true
  }, { onConflict: 'member_id,attend_date,class_id' });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Attendance marked ✓');
}

async function redeemLoyalty(memberId) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  if (!confirm('Redeem 1 loyalty point for a free monthly membership (R149.99 value)?')) return;
  var { data, error } = await window.sbClient.rpc('redeem_loyalty', { p_member_id: memberId });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(data ? 'Reward redeemed 🎁' : 'No points available to redeem');
  loadMembers();
}

async function setWeight(memberId) {
  var input = prompt('Enter current weight (kg):');
  if (input === null) return;
  var w = parseFloat(input);
  if (isNaN(w) || w <= 0) { admToast('Enter a valid weight'); return; }
  var { error } = await window.sbClient.from('members')
    .update({ weight_current: w, weight_updated_at: new Date().toISOString() }).eq('id', memberId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Weight updated ✓');
  loadMembers();
}

async function awardLoyalty(memberId) {
  if (!window.sbClient) return;
  var { data, error } = await window.sbClient.rpc('award_loyalty_if_eligible', { p_member_id: memberId });
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(data ? 'Loyalty point awarded 🏆' : 'Not eligible yet (needs >5kg loss within 31 days)');
  loadMembers();
}

// ── CLASS TIMETABLE ───────────────────────────────────────────────────────────
async function loadClasses() {
  var el = document.getElementById('classesList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('classes').select('*').order('days');
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allClasses = data || [];
  renderClassesAdmin(_allClasses);
}

function renderClassesAdmin(list) {
  var el = document.getElementById('classesList');
  if (!list.length) { el.textContent = 'No classes on the timetable yet.'; return; }
  el.innerHTML = list.map(function(c) {
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+esc(c.class_type)+'</strong>'+(c.week_label ? ' · '+esc(c.week_label) : '')+'<br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(c.days)+' '+esc(c.time_start||'')+'–'+esc(c.time_end||'')+' · R'+esc(c.price)+'/mo</span>'+
      '</div>'+
      '<button class="btn xs '+(c.active?'danger':'')+'" onclick="toggleClassActive(\''+c.id+'\','+c.active+')">'+(c.active?'Deactivate':'Activate')+'</button>'+
      '</div>';
  }).join('');
}

async function addClass() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var bId = activeBranchId();
  if (!bId) { admToast('Select a specific branch before adding a class'); return; }
  var payload = {
    branch_id: bId,
    class_type: document.getElementById('clsType').value,
    week_label: document.getElementById('clsWeek').value.trim() || null,
    days: document.getElementById('clsDays').value.trim(),
    time_start: document.getElementById('clsTimeStart').value || '00:00',
    time_end: document.getElementById('clsTimeEnd').value || '00:00',
    price: parseFloat(document.getElementById('clsPrice').value || '0')
  };
  if (!payload.days) { admToast('Enter the days for this class'); return; }
  var { error } = await window.sbClient.from('classes').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('clsDays').value = '';
  document.getElementById('clsPrice').value = '';
  admToast('Class added ✓');
  loadClasses();
}

async function toggleClassActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('classes').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadClasses();
}

// ── PRODUCTS + STOCK (brand-aware, branch-scoped) ────────────────────────────
async function addProduct() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var name = document.getElementById('prodName').value.trim();
  var unit = document.getElementById('prodUnit').value.trim();
  var price = parseFloat(document.getElementById('prodPrice').value || '0');
  var brand = document.getElementById('prodBrand').value;
  if (!name || !price) { admToast('Enter a product name and price'); return; }
  var payload = { name: name, unit: unit || 'Each', price: price, brand: brand, in_stock: true, active: true };
  var bId = activeBranchId();
  if (bId) payload.branch_id = bId;
  var { error } = await window.sbClient.from('products').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('prodName').value = '';
  document.getElementById('prodUnit').value = '';
  document.getElementById('prodPrice').value = '';
  admToast('Product added ✓');
  loadProducts();
}

async function loadProducts() {
  var el = document.getElementById('productsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('products').select('*').order('name', { ascending: true }).limit(300);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allProducts = data || [];
  if (!_allProducts.length) { el.textContent = 'No products in database yet for this scope.'; return; }
  renderProducts(_allProducts);
}

function filterProducts() {
  var q = (document.getElementById('productSearch').value || '').toLowerCase();
  renderProducts(q ? _allProducts.filter(function(p) {
    return p.name.toLowerCase().includes(q);
  }) : _allProducts);
}

function renderProducts(list) {
  var el = document.getElementById('productsList');
  el.innerHTML = list.map(function(p) {
    var lowStock = p.stock_qty < 5 && p.in_stock;
    var badge = p.in_stock
      ? (lowStock ? '<span class="badge amber">Low: '+p.stock_qty+'</span>' : '<span class="badge grn">In stock: <span id="qty-'+p.id+'">'+esc(p.stock_qty)+'</span></span>')
      : '<span class="badge red">Out of stock</span>';
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:8px">'+
      '<div style="display:flex;justify-content:space-between;align-items:center">'+
        '<div><strong style="font-size:13px">'+esc(p.name)+'</strong> <span class="badge">'+esc(p.brand||'fitness')+'</span></div>'+
        badge+
      '</div>'+
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">'+
        '<span style="font-size:11px;color:var(--t3)">Price:</span>'+
        '<span style="font-size:14px;font-weight:700;color:var(--t1)" id="price-'+p.id+'">R'+esc(p.price)+'</span>'+
        '<button class="btn xs sec" onclick="editPrice(\''+p.id+'\','+p.price+')">✏️ Edit Price</button>'+
      '</div>'+
      '<div style="display:flex;gap:5px;flex-wrap:wrap">'+
        '<button class="btn xs sec" onclick="adjustStock(\''+p.id+'\',-1)">➖</button>'+
        '<button class="btn xs sec" onclick="adjustStock(\''+p.id+'\',1)">➕</button>'+
        '<button class="btn xs sec" onclick="editStockQty(\''+p.id+'\')">✏️ Set Qty</button>'+
        (p.in_stock
          ? '<button class="btn xs danger" onclick="toggleInStock(\''+p.id+'\',true)">🔴 Mark Out</button>'
          : '<button class="btn xs" onclick="toggleInStock(\''+p.id+'\',false)">🟢 Mark In</button>')+
      '</div>'+
    '</div>';
  }).join('');
}

async function editPrice(productId, currentPrice) {
  var input = prompt('Enter new price (e.g. 149.99):', currentPrice);
  if (input === null) return;
  var price = parseFloat(input);
  if (isNaN(price) || price < 0) { admToast('Enter a valid price'); return; }
  price = Math.round(price * 100) / 100;
  var { error } = await window.sbClient.from('products').update({ price: price }).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  var rec = _allProducts.find(function(p){ return p.id===productId; });
  if (rec) rec.price = price;
  admToast('Price updated to R' + price + ' ✓');
  var priceEl = document.getElementById('price-' + productId);
  if (priceEl) priceEl.textContent = 'R' + price;
}

async function adjustStock(productId, delta) {
  var rec = _allProducts.find(function(p){ return p.id===productId; });
  if (!rec) return;
  var newQty = Math.max(0, (rec.stock_qty || 0) + delta);
  await applyStockUpdate(productId, newQty);
}

async function editStockQty(productId) {
  var input = prompt('Set exact quantity:');
  if (input === null) return;
  var qty = parseInt(input, 10);
  if (isNaN(qty) || qty < 0) { admToast('Enter a valid number (0 or more)'); return; }
  await applyStockUpdate(productId, qty);
}

async function applyStockUpdate(productId, newQty) {
  var updates = { stock_qty: newQty };
  if (newQty === 0) updates.in_stock = false;
  var { error } = await window.sbClient.from('products').update(updates).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  var rec = _allProducts.find(function(p){ return p.id===productId; });
  if (rec) { rec.stock_qty = newQty; if (newQty === 0) rec.in_stock = false; }
  admToast('Stock updated ✓');
  filterProducts();
}

async function toggleInStock(productId, currentlyInStock) {
  var newState = !currentlyInStock;
  var { error } = await window.sbClient.from('products').update({ in_stock: newState }).eq('id', productId);
  if (error) { admToast('Error: ' + error.message); return; }
  var rec = _allProducts.find(function(p){ return p.id===productId; });
  if (rec) rec.in_stock = newState;
  admToast(newState ? 'Marked In Stock ✓' : 'Marked Out of Stock ✓');
  renderProducts(_allProducts);
}

// ── EVENTS (Owner/Super Admin only — academy-wide) ───────────────────────────
async function loadEvents() {
  var el = document.getElementById('eventsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  var { data, error } = await window.sbClient.from('events').select('*').order('event_date');
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allEvents = data || [];
  renderEventsAdmin(_allEvents);
}

// Status shown to the Owner: explicit ev.status if set, else computed from
// event_date. Same logic the customer-facing pages will use once they're
// wired to this data in a later stage — kept in one place so both agree.
function effectiveEventStatus(ev) {
  if (ev.status) return ev.status;
  if (!ev.event_date) return 'upcoming';
  var today = new Date().toISOString().slice(0, 10);
  if (ev.event_date === today) return 'current';
  return ev.event_date < today ? 'past' : 'upcoming';
}

function renderEventsAdmin(list) {
  var el = document.getElementById('eventsList');
  if (!list.length) { el.textContent = 'No events yet.'; return; }
  el.innerHTML = list.map(function(ev) {
    var status = effectiveEventStatus(ev);
    var statusBadgeCls = status === 'past' ? 'badge red' : (status === 'current' ? 'badge amber' : 'badge grn');
    var editionLine = ev.competition_slug
      ? '<span style="font-size:11px;color:var(--t3)"> · '+esc(ev.competition_slug)+(ev.edition_year ? ' · '+ev.edition_year : '')+'</span>'
      : '';
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+esc(ev.title)+'</strong> <span class="'+statusBadgeCls+'">'+status+'</span>'+editionLine+'<br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(ev.event_date)+' · '+esc(ev.venue||'')+' · R'+esc(ev.ticket_price||0)+'</span>'+
      '</div>'+
      '<div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end">'+
      '<button class="btn xs '+(ev.active?'danger':'')+'" onclick="toggleEventActive(\''+ev.id+'\','+ev.active+')">'+(ev.active?'Deactivate':'Activate')+'</button>'+
      (ev.competition_slug ? '<button class="btn xs sec" onclick="cloneNextEdition(\''+ev.id+'\')">📅 Create Next Edition</button>' : '')+
      '</div></div>';
  }).join('');
}

async function addEvent() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var payload = {
    title: document.getElementById('evTitle').value.trim(),
    description: document.getElementById('evDescription').value.trim() || null,
    event_date: document.getElementById('evDate').value,
    venue: document.getElementById('evVenue').value.trim(),
    ticket_price: parseFloat(document.getElementById('evPrice').value || '0'),
    ticket_whatsapp_override: document.getElementById('evWaOverride').value.trim() || null,
    status: document.getElementById('evStatus').value || null,
    competition_slug: document.getElementById('evCompetitionSlug').value.trim() || null,
    edition_year: document.getElementById('evDate').value ? new Date(document.getElementById('evDate').value).getFullYear() : null
  };
  if (!payload.title || !payload.event_date) { admToast('Enter a title and date'); return; }
  var { error } = await window.sbClient.from('events').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('evTitle').value = '';
  document.getElementById('evDescription').value = '';
  document.getElementById('evCompetitionSlug').value = '';
  admToast('Event added ✓');
  loadEvents();
  sendPushBroadcast('New Event', payload.title, 'event');
}

// World Cup of Aerobics has run on the last Saturday of July both times
// referenced so far (July 25, 2026 was a Saturday; the specified 2027
// target of "last Saturday of July 2027" is July 31, 2027) — so that's
// used as the smart default for a new edition's date. The Owner can still
// change it; this just saves re-typing the obvious answer every year.
function lastSaturdayOfJuly(year) {
  var d = new Date(year, 7, 0); // July 31 (month index 7 = August, day 0 = last day of July)
  var day = d.getDay(); // 0=Sun...6=Sat
  var offset = (day - 6 + 7) % 7; // days to step back to reach Saturday
  d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
}

// Creates next year's edition from an existing one — venue, description,
// ticket WhatsApp override, and competition_slug carry forward; the date
// defaults to the last Saturday of July (this competition's established
// pattern) and the Owner can adjust it, ticket price is left for the
// Owner to confirm. Never modifies the source row (this year's/past
// edition stays archived exactly as it is).
async function cloneNextEdition(id) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var source = _allEvents.find(function(e){ return e.id === id; });
  if (!source) { admToast('Event not found'); return; }
  var nextYear = (source.edition_year || new Date(source.event_date).getFullYear()) + 1;
  var suggestedDate = lastSaturdayOfJuly(nextYear);
  if (!confirm('Create the ' + nextYear + ' edition of "' + source.title + '"?\nDefault date: ' + suggestedDate + ' (last Saturday of July — adjust in the form after creating if needed).')) return;
  var payload = {
    title: source.title,
    description: source.description,
    event_date: suggestedDate,
    venue: source.venue,
    ticket_price: source.ticket_price,
    ticket_whatsapp_override: source.ticket_whatsapp_override,
    competition_slug: source.competition_slug,
    edition_year: nextYear,
    status: 'upcoming',
    active: true
  };
  var { error } = await window.sbClient.from('events').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast(nextYear + ' edition created for ' + suggestedDate + ' ✓');
  loadEvents();
}

async function toggleEventActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('events').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadEvents();
}

// ── ATHLETES ───────────────────────────────────────────────────────────────
var _allAthletes = [];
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
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allAthletes = data || [];
  el.innerHTML = _allAthletes.length ? _allAthletes.map(function(a) {
    var branch = BRANCH_CACHE.find(function(b){ return b.id === a.branch_id; });
    var editionLabel = a.events ? (a.events.title + (a.events.edition_year ? ' ' + a.events.edition_year : '')) : '';
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+esc(a.full_name)+'</strong> <span class="badge">'+esc(a.category||'')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+(branch?esc(branch.coach_name):'Unaffiliated')+(editionLabel?' · '+esc(editionLabel):'')+'</span>'+
      '</div>'+
      '<button class="btn xs '+(a.active?'danger':'')+'" onclick="toggleAthleteActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button>'+
      '</div>';
  }).join('') : 'No athletes yet.';
}

async function addAthlete() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var name = document.getElementById('athName').value.trim();
  if (!name) { admToast('Enter a name'); return; }
  var payload = {
    full_name: name,
    category: document.getElementById('athCategory').value,
    branch_id: document.getElementById('athBranch').value || null,
    event_id: document.getElementById('athEvent').value || null,
    bio: document.getElementById('athBio').value.trim() || null
  };
  var { error } = await window.sbClient.from('athletes').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('athName').value = '';
  document.getElementById('athBio').value = '';
  admToast('Athlete added ✓');
  loadAthletes();
}

async function toggleAthleteActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('athletes').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadAthletes();
}

// ── RESULTS (Owner only) ──────────────────────────────────────────────────
async function populateResultFormSelects() {
  var athSel = document.getElementById('resAthlete');
  if (athSel) {
    athSel.innerHTML = '<option value="">Select athlete…</option>' +
      _allAthletes.map(function(a){ return '<option value="'+a.id+'">'+esc(a.full_name)+'</option>'; }).join('');
  }
  var evSel = document.getElementById('resEvent');
  if (evSel && window.sbClient) {
    var { data } = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
    evSel.innerHTML = '<option value="">Select edition…</option>' +
      (data || []).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  }
}

async function loadResults() {
  var el = document.getElementById('resultsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  if (!_allAthletes.length) { var { data: ath } = await window.sbClient.from('athletes').select('*'); _allAthletes = ath || []; }
  await populateResultFormSelects();
  var { data, error } = await window.sbClient.from('results').select('*, athletes(full_name), events(title,edition_year)').order('created_at', { ascending: false });
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  el.innerHTML = (data && data.length) ? data.map(function(r) {
    var editionLabel = r.events ? (r.events.title + (r.events.edition_year ? ' ' + r.events.edition_year : '')) : '';
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+(r.athletes ? esc(r.athletes.full_name) : 'Unknown')+'</strong>'+
      (r.placement ? ' — #' + r.placement : '') + (r.score != null ? ' (' + r.score + ' pts)' : '') + '<br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(editionLabel)+(r.notes ? ' · '+esc(r.notes) : '')+'</span>'+
      '</div></div>';
  }).join('') : 'No results recorded yet.';
}

async function addResult() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var athleteId = document.getElementById('resAthlete').value;
  var eventId = document.getElementById('resEvent').value;
  if (!athleteId || !eventId) { admToast('Select an athlete and an edition'); return; }
  var payload = {
    athlete_id: athleteId,
    event_id: eventId,
    placement: document.getElementById('resPlacement').value ? parseInt(document.getElementById('resPlacement').value, 10) : null,
    score: document.getElementById('resScore').value ? parseFloat(document.getElementById('resScore').value) : null,
    notes: document.getElementById('resNotes').value.trim() || null
  };
  var { error } = await window.sbClient.from('results').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('resPlacement').value = '';
  document.getElementById('resScore').value = '';
  document.getElementById('resNotes').value = '';
  admToast('Result added ✓');
  loadResults();
}

// ── RANKINGS (Owner only) ─────────────────────────────────────────────────
async function populateRankingFormSelects() {
  var athSel = document.getElementById('rnkAthlete');
  if (athSel) {
    athSel.innerHTML = '<option value="">Select athlete…</option>' +
      _allAthletes.map(function(a){ return '<option value="'+a.id+'">'+esc(a.full_name)+'</option>'; }).join('');
  }
  var evSel = document.getElementById('rnkEvent');
  if (evSel && window.sbClient) {
    var { data } = await window.sbClient.from('events').select('id,title,edition_year').order('event_date', { ascending: false });
    evSel.innerHTML = '<option value="">— general / all-time —</option>' +
      (data || []).map(function(e){ return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+'</option>'; }).join('');
  }
}

async function loadRankings() {
  var el = document.getElementById('rankingsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  if (!_allAthletes.length) { var { data: ath } = await window.sbClient.from('athletes').select('*'); _allAthletes = ath || []; }
  await populateRankingFormSelects();
  var { data, error } = await window.sbClient.from('rankings').select('*, athletes(full_name), events(title,edition_year)').order('rank_position');
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  el.innerHTML = (data && data.length) ? data.map(function(r) {
    var editionLabel = r.events ? (r.events.title + (r.events.edition_year ? ' ' + r.events.edition_year : '')) : 'All-time';
    return '<div class="row"><div style="flex:1">'+
      '<strong>#'+r.rank_position+' — '+(r.athletes ? esc(r.athletes.full_name) : 'Unknown')+'</strong><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(editionLabel)+(r.notes ? ' · '+esc(r.notes) : '')+'</span>'+
      '</div></div>';
  }).join('') : 'No rankings set yet.';
}

async function addRanking() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var athleteId = document.getElementById('rnkAthlete').value;
  if (!athleteId || !document.getElementById('rnkPosition').value) { admToast('Select an athlete and a rank position'); return; }
  var payload = {
    athlete_id: athleteId,
    event_id: document.getElementById('rnkEvent').value || null,
    rank_position: parseInt(document.getElementById('rnkPosition').value, 10),
    notes: document.getElementById('rnkNotes').value.trim() || null
  };
  var { error } = await window.sbClient.from('rankings').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('rnkPosition').value = '';
  document.getElementById('rnkNotes').value = '';
  admToast('Ranking added ✓');
  loadRankings();
}

// ── ENQUIRIES ──────────────────────────────────────────────────────────────
var ENQUIRY_STATUSES = ['new','contacted','closed'];
async function loadEnquiries() {
  var el = document.getElementById('enquiriesList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('enquiries').select('*').order('created_at', { ascending: false });
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  el.innerHTML = (data && data.length) ? data.map(function(e) {
    var statusOpts = ENQUIRY_STATUSES.map(function(s){ return '<option value="'+s+'"'+(s===e.status?' selected':'')+'>'+s+'</option>'; }).join('');
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+esc(e.name)+'</strong> <span style="font-size:11px;color:var(--t3)">'+esc(e.phone||e.email||'')+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(e.message||'')+'</span>'+
      '</div>'+
      '<select style="background:var(--s2);border:1px solid var(--bd);color:var(--t1);border-radius:6px;padding:3px 6px;font-size:11px" onchange="updateEnquiryStatus(\''+e.id+'\',this.value)">'+statusOpts+'</select>'+
      '</div>';
  }).join('') : 'No enquiries yet.';
}

async function updateEnquiryStatus(id, status) {
  var { error } = await window.sbClient.from('enquiries').update({ status: status }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
}

// ── AVAILABILITY ───────────────────────────────────────────────────────────
var DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
async function loadAvailability() {
  var el = document.getElementById('availabilityList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var bId = activeBranchId();
  if (!bId) { el.textContent = 'Select a specific branch to view/manage availability.'; return; }
  var { data, error } = await window.sbClient.from('availability').select('*').eq('branch_id', bId).order('day_of_week');
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  el.innerHTML = (data && data.length) ? data.map(function(a) {
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+DAY_NAMES[a.day_of_week]+'</strong> <span class="badge">'+esc(a.slot_type)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(a.time_start)+' – '+esc(a.time_end)+'</span>'+
      '</div>'+
      '<button class="btn xs '+(a.active?'danger':'')+'" onclick="toggleAvailabilityActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button>'+
      '</div>';
  }).join('') : 'No availability set for this branch yet.';
}

async function addAvailability() {
  var bId = activeBranchId();
  if (!bId) { admToast('Select a specific branch first'); return; }
  var payload = {
    branch_id: bId,
    day_of_week: parseInt(document.getElementById('availDay').value, 10),
    slot_type: document.getElementById('availType').value,
    time_start: document.getElementById('availStart').value,
    time_end: document.getElementById('availEnd').value
  };
  if (!payload.time_start || !payload.time_end) { admToast('Set a start and end time'); return; }
  var { error } = await window.sbClient.from('availability').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Availability added ✓');
  loadAvailability();
}

async function toggleAvailabilityActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('availability').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadAvailability();
}

// ── WHATSAPP SHARE HELPERS ────────────────────────────────────────────────
// Client-side only — generates text/links for the Owner to send manually.
// No automated sending, no unofficial API, exactly as specified.
function waShareLink(text) {
  return 'https://wa.me/?text=' + encodeURIComponent(text);
}
function copyForWhatsAppStatus(text) {
  navigator.clipboard.writeText(text).then(function () {
    admToast('Copied — paste into WhatsApp Status ✓');
  }).catch(function () {
    prompt('Copy this text for WhatsApp Status:', text);
  });
}
function shareCampaignToWhatsApp(id) {
  var c = _allCampaigns.find(function (x) { return x.id === id; });
  if (!c) return;
  var text = '📢 ' + c.title + (c.subtitle ? '\n' + c.subtitle : '') + (c.description ? '\n\n' + c.description : '') + (c.button_url ? '\n\n' + c.button_url : '');
  window.open(waShareLink(text), '_blank');
}
function copyCampaignForStatus(id) {
  var c = _allCampaigns.find(function (x) { return x.id === id; });
  if (!c) return;
  var text = '📢 ' + c.title + (c.subtitle ? '\n' + c.subtitle : '') + (c.description ? '\n\n' + c.description : '');
  copyForWhatsAppStatus(text);
}

// ── CAMPAIGNS (Hero system) ───────────────────────────────────────────────
var _allCampaigns = [];
async function loadCampaigns() {
  var el = document.getElementById('campaignsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('campaigns').select('*').order('priority', { ascending: false });
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allCampaigns = data || [];
  renderCampaignsAdmin(_allCampaigns);
}

function campaignIsCurrentlyLive(c) {
  if (!c.active) return false;
  var today = new Date().toISOString().slice(0, 10);
  if (c.start_date && today < c.start_date) return false;
  if (c.end_date && today > c.end_date) return false;
  return true;
}

function renderCampaignsAdmin(list) {
  var el = document.getElementById('campaignsList');
  if (!list.length) { el.textContent = 'No campaigns yet.'; return; }
  el.innerHTML = list.map(function (c) {
    var live = campaignIsCurrentlyLive(c);
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between"><strong>'+esc(c.title)+'</strong>'+
      '<span class="badge'+(live?' grn':'')+'">'+(live?'LIVE':(c.active?'scheduled':'inactive'))+'</span></div>'+
      '<div style="font-size:11px;color:var(--t2)">'+esc(c.campaign_type)+' · priority '+c.priority+
      (c.start_date||c.end_date ? ' · '+esc(c.start_date||'…')+' → '+esc(c.end_date||'…') : ' · always-on')+'</div>'+
      '<div style="display:flex;gap:6px;flex-wrap:wrap">'+
      '<button class="btn xs '+(c.active?'danger':'')+'" onclick="toggleCampaignActive(\''+c.id+'\','+c.active+')">'+(c.active?'Deactivate':'Activate')+'</button>'+
      '<button class="btn xs sec" onclick="shareCampaignToWhatsApp(\''+c.id+'\')">💬 Share to WhatsApp</button>'+
      '<button class="btn xs sec" onclick="copyCampaignForStatus(\''+c.id+'\')">📋 Copy for WhatsApp Status</button>'+
      '</div></div>';
  }).join('');
}

async function addCampaign() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var title = document.getElementById('campTitle').value.trim();
  if (!title) { admToast('Enter a title'); return; }
  var payload = {
    title: title,
    subtitle: document.getElementById('campSubtitle').value.trim() || null,
    description: document.getElementById('campDescription').value.trim() || null,
    button_text: document.getElementById('campButtonText').value.trim() || null,
    button_url: document.getElementById('campButtonUrl').value.trim() || null,
    campaign_type: document.getElementById('campType').value,
    priority: parseInt(document.getElementById('campPriority').value || '0', 10),
    start_date: document.getElementById('campStart').value || null,
    end_date: document.getElementById('campEnd').value || null,
    branch_id: activeBranchId() || null
  };
  var { error } = await window.sbClient.from('campaigns').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  ['campTitle','campSubtitle','campDescription','campButtonText','campButtonUrl','campStart','campEnd'].forEach(function(id){
    var el = document.getElementById(id); if (el) el.value = '';
  });
  admToast('Campaign created ✓');
  loadCampaigns();
}

async function toggleCampaignActive(id, currentlyActive) {
  var { error } = await window.sbClient.from('campaigns').update({ active: !currentlyActive }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadCampaigns();
}

// ── MEDIA LIBRARY (post-event highlights/memories attach here) ──────────────
var _allMedia = [];
async function uploadFileToBucket(file, folder) {
  var path = folder + '/' + Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.\-_]/g,'_');
  var { error } = await window.sbClient.storage.from('media').upload(path, file);
  if (error) { admToast('Upload failed: ' + error.message); return null; }
  var { data: pub } = window.sbClient.storage.from('media').getPublicUrl(path);
  return { url: pub.publicUrl, mediaType: file.type.startsWith('video') ? 'video' : 'image' };
}

async function populateMediaEventPicker() {
  var sel = document.getElementById('mlEvent');
  if (!sel || !window.sbClient) return;
  var { data } = await window.sbClient.from('events').select('id,title,edition_year,status').order('event_date', { ascending: false });
  sel.innerHTML = '<option value="">— not attached to an event —</option>' + (data || []).map(function(e){
    return '<option value="'+e.id+'">'+esc(e.title)+(e.edition_year?' '+e.edition_year:'')+(e.status==='past'?' (archive)':'')+'</option>';
  }).join('');
}

async function loadMediaLibrary() {
  var el = document.getElementById('mediaLibraryList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  await populateMediaEventPicker();
  var { data, error } = await window.sbClient.from('media_library').select('*, events(title,edition_year)').order('created_at', { ascending: false }).limit(200);
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allMedia = data || [];
  renderMediaLibrary(_allMedia);
}

function filterMediaLibrary() {
  var q = (document.getElementById('mlSearch').value || '').toLowerCase();
  renderMediaLibrary(q ? _allMedia.filter(function(m){ return m.title.toLowerCase().includes(q) || m.category.includes(q); }) : _allMedia);
}

function renderMediaLibrary(list) {
  var el = document.getElementById('mediaLibraryList');
  if (!list.length) { el.textContent = 'No media uploaded yet.'; el.style.display='block'; return; }
  el.style.display = 'grid';
  el.innerHTML = list.map(function(m) {
    var thumb = m.media_type === 'video'
      ? '<video src="'+esc(m.url)+'" style="width:100%;height:80px;object-fit:cover;border-radius:8px" muted></video>'
      : '<img src="'+esc(m.url)+'" loading="lazy" style="width:100%;height:80px;object-fit:cover;border-radius:8px">';
    var eventLabel = m.events ? (m.events.title + (m.events.edition_year ? ' ' + m.events.edition_year : '')) : '';
    return '<div style="background:var(--s2);border:1px solid var(--bd);border-radius:9px;padding:6px">'+
      thumb+
      '<div style="font-size:10px;margin-top:4px;color:var(--t1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(m.title)+'</div>'+
      '<div style="font-size:9px;color:var(--t3)">'+esc(m.category)+(eventLabel?' · '+esc(eventLabel):'')+'</div>'+
      '<button class="btn xs sec" style="width:100%;margin-top:4px" onclick="copyMediaUrl(\''+esc(m.url)+'\')">Copy URL</button>'+
      '</div>';
  }).join('');
}

async function uploadToLibrary() {
  var fileInput = document.getElementById('mlFile');
  if (!fileInput || !fileInput.files || !fileInput.files[0]) { admToast('Choose a file first'); return; }
  var title = document.getElementById('mlTitle').value.trim() || fileInput.files[0].name;
  var category = document.getElementById('mlCategory').value;
  var eventId = document.getElementById('mlEvent').value || null;
  var uploaded = await uploadFileToBucket(fileInput.files[0], category);
  if (!uploaded) return;
  var { error } = await window.sbClient.from('media_library').insert({
    category: category, title: title, url: uploaded.url, media_type: uploaded.mediaType,
    branch_id: activeBranchId() || null, event_id: eventId,
    uploaded_by: CURRENT_ADMIN ? CURRENT_ADMIN.id : null
  });
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('mlTitle').value = '';
  fileInput.value = '';
  admToast('Uploaded ✓ — existing media is untouched, this only adds to the library');
  loadMediaLibrary();
}

function copyMediaUrl(url) {
  navigator.clipboard.writeText(url).then(function(){ admToast('URL copied ✓'); })
    .catch(function(){ prompt('Copy this URL:', url); });
}

// ── NEWS & ANNOUNCEMENTS ──────────────────────────────────────────────────────
async function loadNewsAdmin() {
  var el = document.getElementById('newsList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var q = window.sbClient.from('news_posts').select('*').order('created_at', { ascending: false }).limit(100);
  var bId = activeBranchId();
  if (bId) q = q.eq('branch_id', bId);
  var { data, error } = await q;
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  _allNews = data || [];
  renderNewsAdmin(_allNews);
}

function renderNewsAdmin(list) {
  var el = document.getElementById('newsList');
  if (!list.length) { el.textContent = 'No posts yet.'; return; }
  el.innerHTML = list.map(function(n) {
    return '<div class="row"><div style="flex:1">'+
      '<strong>'+esc(n.title)+'</strong> <span class="badge">'+esc(n.category)+'</span><br>'+
      '<span style="font-size:11px;color:var(--t2)">'+esc(n.body||'')+'</span>'+
      '</div>'+
      '<button class="btn xs '+(n.published?'danger':'')+'" onclick="toggleNewsPublished(\''+n.id+'\','+n.published+')">'+(n.published?'Unpublish':'Publish')+'</button>'+
      '</div>';
  }).join('');
}

async function addNews() {
  if (!window.sbClient) { admToast('Backend not configured.'); return; }
  var payload = {
    category: document.getElementById('newsCategory').value,
    title: document.getElementById('newsTitle').value.trim(),
    body: document.getElementById('newsBody').value.trim(),
    branch_id: isOwner() ? null : CURRENT_ADMIN.branch_id // owner posts academy-wide by default
  };
  if (!payload.title) { admToast('Enter a title'); return; }
  var fileInput = document.getElementById('newsMediaFile');
  if (fileInput && fileInput.files && fileInput.files[0]) {
    var file = fileInput.files[0];
    var path = 'news/' + Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.\-_]/g,'_');
    var { error: upErr } = await window.sbClient.storage.from('media').upload(path, file);
    if (upErr) { admToast('Media upload failed: ' + upErr.message); return; }
    var { data: pub } = window.sbClient.storage.from('media').getPublicUrl(path);
    payload.media_url = pub.publicUrl;
    payload.media_type = file.type.startsWith('video') ? 'video' : 'image';
  }
  var { error } = await window.sbClient.from('news_posts').insert(payload);
  if (error) { admToast('Error: ' + error.message); return; }
  document.getElementById('newsTitle').value = '';
  document.getElementById('newsBody').value = '';
  if (fileInput) fileInput.value = '';
  admToast('Posted ✓');
  loadNewsAdmin();
  sendPushBroadcast('New from Total Fitness Academy', payload.title, 'news');
}

async function toggleNewsPublished(id, currentlyPublished) {
  var { error } = await window.sbClient.from('news_posts').update({ published: !currentlyPublished }).eq('id', id);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadNewsAdmin();
}

// ── REPORTS (simple branch-scoped counts — Phase 4 can add revenue charts) ───
async function loadReports() {
  var el = document.getElementById('reportsBody');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var bId = activeBranchId();
  try {
    var memQ = window.sbClient.from('members').select('id',{count:'exact'});
    var ordQ = window.sbClient.from('orders').select('total,order_type,brand');
    var bkQ = window.sbClient.from('class_bookings').select('id',{count:'exact'});
    var attQ = window.sbClient.from('attendance').select('id',{count:'exact'}).eq('present', true);
    if (bId) { memQ = memQ.eq('branch_id', bId); ordQ = ordQ.eq('branch_id', bId); bkQ = bkQ.eq('branch_id', bId); attQ = attQ.eq('branch_id', bId); }
    var [memRes, ordRes, bkRes, attRes] = await Promise.all([memQ, ordQ, bkQ, attQ]);
    var orders = ordRes.data || [];
    var revenue = orders.reduce(function(s,o){ return s + (parseFloat(o.total)||0); }, 0);
    var ticketRevenue = orders.filter(function(o){return o.order_type==='event_ticket';}).reduce(function(s,o){return s+(parseFloat(o.total)||0);},0);
    var nutritionRevenue = orders.filter(function(o){return o.brand==='nutrition';}).reduce(function(s,o){return s+(parseFloat(o.total)||0);},0);
    var wearRevenue = orders.filter(function(o){return o.brand==='wear';}).reduce(function(s,o){return s+(parseFloat(o.total)||0);},0);
    var thisMonth = new Date().toISOString().slice(0,7);
    // Monthly income needs created_at, which we didn't select above — refetch narrow for accuracy
    var monthQ = window.sbClient.from('orders').select('total,created_at').gte('created_at', thisMonth+'-01');
    if (bId) monthQ = monthQ.eq('branch_id', bId);
    var monthRes = await monthQ;
    var monthlyIncome = (monthRes.data||[]).reduce(function(s,o){return s+(parseFloat(o.total)||0);},0);

    el.innerHTML =
      '<div class="row"><div>Total members</div><strong>'+ (memRes.count||0) +'</strong></div>'+
      '<div class="row"><div>Total class bookings</div><strong>'+ (bkRes.count||0) +'</strong></div>'+
      '<div class="row"><div>Attendance records (present)</div><strong>'+ (attRes.count||0) +'</strong></div>'+
      '<div class="row"><div>Total income (all-time)</div><strong>R'+ revenue.toFixed(2) +'</strong></div>'+
      '<div class="row"><div>Monthly income (this month)</div><strong>R'+ monthlyIncome.toFixed(2) +'</strong></div>'+
      '<div class="row"><div>Ticket sales</div><strong>R'+ ticketRevenue.toFixed(2) +'</strong></div>'+
      '<div class="row"><div>Nutrition sales</div><strong>R'+ nutritionRevenue.toFixed(2) +'</strong></div>'+
      '<div class="row"><div>Boutique (Wear) sales</div><strong>R'+ wearRevenue.toFixed(2) +'</strong></div>';
  } catch (e) { el.textContent = 'Error loading reports.'; }
}

// ── COACHES (Owner only) — assign branch / activate-deactivate. Creating
// the underlying Supabase Auth login itself must be done in the Supabase
// dashboard (a real security boundary); this only manages the admin_users
// profile row that links that login to a branch. ──────────────────────────
async function loadCoaches() {
  var el = document.getElementById('coachesList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  if (!isOwner()) { el.textContent = 'Owner access only.'; return; }
  el.textContent = 'Loading…';
  var branchSel = document.getElementById('newCoachBranch');
  if (branchSel) {
    branchSel.innerHTML = '<option value="">Select branch…</option>' + BRANCH_CACHE.map(function(b){
      return '<option value="'+b.id+'">'+esc(b.coach_name)+' — '+esc(b.area)+'</option>';
    }).join('');
  }
  var { data, error } = await window.sbClient.from('admin_users').select('*').order('role');
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  el.innerHTML = (data || []).map(function(a) {
    var branchOpts = ['<option value="">— none —</option>'].concat(BRANCH_CACHE.map(function(b){
      return '<option value="'+b.id+'"'+(a.branch_id===b.id?' selected':'')+'>'+esc(b.coach_name)+' — '+esc(b.area)+'</option>';
    })).join('');
    return '<div class="row" style="flex-direction:column;align-items:stretch;gap:6px">'+
      '<div style="display:flex;justify-content:space-between"><strong>'+esc(a.full_name)+'</strong>'+
      '<span class="badge'+(a.active?' grn':' red')+'">'+(a.active?'active':'inactive')+'</span></div>'+
      '<div style="font-size:11px;color:var(--t2)">Role: '+esc(a.role)+'</div>'+
      '<select class="inp" style="margin-bottom:0" onchange="assignCoachBranch(\''+a.id+'\',this.value)">'+branchOpts+'</select>'+
      '<button class="btn xs '+(a.active?'danger':'')+'" onclick="toggleCoachActive(\''+a.id+'\','+a.active+')">'+(a.active?'Deactivate':'Activate')+'</button>'+
      '</div>';
  }).join('');
}

async function createCoach() {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var fullName = document.getElementById('newCoachName').value.trim();
  var email = document.getElementById('newCoachEmail').value.trim();
  var password = document.getElementById('newCoachPassword').value;
  var branchId = document.getElementById('newCoachBranch').value;
  if (!fullName || !email || !password || !branchId) { admToast('Fill in all fields, including branch'); return; }
  if (password.length < 8) { admToast('Password must be at least 8 characters'); return; }
  var session = await AUTH.getSession();
  if (!session) { admToast('Session expired — please log in again'); return; }
  try {
    var res = await fetch('/.netlify/functions/create-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ email: email, password: password, fullName: fullName, branchId: branchId })
    });
    if (!res.ok) { admToast('Error: ' + (await res.text())); return; }
    document.getElementById('newCoachName').value = '';
    document.getElementById('newCoachEmail').value = '';
    document.getElementById('newCoachPassword').value = '';
    admToast('Coach account created ✓ — share their login + this app\'s /admin URL with them');
    loadCoaches();
  } catch (e) { admToast('Could not reach create-coach function: ' + e.message); }
}

async function assignCoachBranch(adminId, branchId) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var updates = branchId ? { branch_id: branchId, role: 'coach' } : { branch_id: null };
  var { error } = await window.sbClient.from('admin_users').update(updates).eq('id', adminId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Branch assigned ✓');
  loadCoaches();
}

async function toggleCoachActive(adminId, currentlyActive) {
  if (!isOwner()) { admToast('Owner access only'); return; }
  var { error } = await window.sbClient.from('admin_users').update({ active: !currentlyActive }).eq('id', adminId);
  if (error) { admToast('Error: ' + error.message); return; }
  admToast('Updated ✓');
  loadCoaches();
}

// ── ANALYTICS (Owner only) — real data from Supabase via Chart.js ───────────
var _chartIncome = null, _chartBranches = null;
async function loadAnalytics() {
  if (!window.sbClient || !isOwner() || typeof Chart === 'undefined') return;
  try {
    var { data: orders } = await window.sbClient.from('orders').select('total,created_at,order_type');
    var byMonth = {};
    (orders || []).forEach(function(o) {
      var m = (o.created_at || '').slice(0,7); // YYYY-MM
      byMonth[m] = (byMonth[m] || 0) + (parseFloat(o.total) || 0);
    });
    var months = Object.keys(byMonth).sort();
    var incomeCtx = document.getElementById('chartIncome');
    if (incomeCtx) {
      if (_chartIncome) _chartIncome.destroy();
      _chartIncome = new Chart(incomeCtx, {
        type: 'line',
        data: { labels: months, datasets: [{ label: 'Monthly Income (R)', data: months.map(function(m){return byMonth[m];}), borderColor: '#7b2ff7', backgroundColor: 'rgba(123,47,247,.15)', fill: true }] },
        options: { responsive: true, plugins: { legend: { labels: { color: '#f2f0f5' } } }, scales: { x: { ticks: { color: '#c0bcd0' } }, y: { ticks: { color: '#c0bcd0' } } } }
      });
    }

    var { data: members } = await window.sbClient.from('members').select('branch_id').eq('active', true);
    var byBranch = {};
    BRANCH_CACHE.forEach(function(b){ byBranch[b.slug] = 0; });
    (members || []).forEach(function(m) {
      var slug = slugForBranchId(m.branch_id);
      if (slug) byBranch[slug] = (byBranch[slug] || 0) + 1;
    });
    var branchCtx = document.getElementById('chartBranches');
    if (branchCtx) {
      if (_chartBranches) _chartBranches.destroy();
      _chartBranches = new Chart(branchCtx, {
        type: 'bar',
        data: { labels: Object.keys(byBranch), datasets: [{ label: 'Active Members', data: Object.values(byBranch), backgroundColor: '#a855f7' }] },
        options: { responsive: true, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: '#c0bcd0' } }, y: { ticks: { color: '#c0bcd0' } } } }
      });
    }
  } catch (e) { console.warn('[analytics] load failed', e); }
}

// ── CSV EXPORT ─────────────────────────────────────────────────────────────
function exportReportsCSV() {
  var bId = activeBranchId();
  var scopeLabel = bId ? (slugForBranchId(bId) || 'branch') : 'all-branches';
  var rows = [['Metric','Value']];
  var memEl = document.getElementById('reportsBody');
  if (memEl) {
    Array.prototype.forEach.call(memEl.querySelectorAll('.row'), function(r) {
      var cells = r.querySelectorAll('div, strong');
      if (cells.length >= 2) rows.push([cells[0].textContent.trim(), cells[1].textContent.trim()]);
    });
  }
  var csv = rows.map(function(r){ return r.map(function(c){ return '"'+String(c).replace(/"/g,'""')+'"'; }).join(','); }).join('\n');
  var blob = new Blob([csv], { type: 'text/csv' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'tfa-report-' + scopeLabel + '-' + new Date().toISOString().slice(0,10) + '.csv';
  a.click();
  admToast('Report exported ✓');
}

// ── NOTIFICATIONS ─────────────────────────────────────────────────────────────
async function loadNotifications() {
  var el = document.getElementById('notifList');
  if (!window.sbClient) { el.textContent = 'Backend not configured.'; return; }
  el.textContent = 'Loading…';
  var { data, error } = await window.sbClient
    .from('notifications').select('*')
    .order('created_at', { ascending: false }).limit(50);
  if (error) { el.textContent = 'Error: ' + error.message; return; }
  if (!data || !data.length) { el.textContent = 'No notifications yet.'; return; }
  el.innerHTML = data.map(function(n) {
    return '<div class="row"><div style="flex:1">'+
      '<strong style="font-size:13px">'+esc(n.title)+'</strong>'+
      (n.message ? '<br><span style="font-size:11px;color:var(--t2)">'+esc(n.message)+'</span>' : '')+
      '</div>'+
      '<span class="badge'+(n.read ? '' : ' amber')+'">'+esc(n.read ? 'read' : 'new')+'</span>'+
    '</div>';
  }).join('');
}

document.addEventListener('DOMContentLoaded', render);
