/* auth.js — Admin authentication for /admin
   Two-factor by design:
   1. Real Supabase Auth login (email + password) — this is the security boundary,
      enforced server-side by RLS (is_admin() checks auth.uid()).
   2. A 4-6 digit PIN as a fast-unlock convenience layer ON TOP of an existing
      session (e.g. re-locking the dashboard on a shared shop tablet).
   The PIN alone NEVER grants data access — only a valid Supabase session does.
*/

const AUTH = (() => {
  const SESSION_LOCK_KEY = 'tfa-admin-locked';
  const NOT_CONFIGURED = { ok: false, error: 'Backend not configured yet. Fill in supabase.js with your project URL + anon key (see database.sql setup steps).' };

  async function login(email, password) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const { data, error } = await window.sbClient.auth.signInWithPassword({ email, password });
    if (error) return { ok: false, error: error.message };
    sessionStorage.removeItem(SESSION_LOCK_KEY);
    return { ok: true, user: data.user };
  }

  async function logout() {
    if (!window.sbClient) return;
    await window.sbClient.auth.signOut();
    sessionStorage.removeItem(SESSION_LOCK_KEY);
  }

  async function getSession() {
    if (!window.sbClient) return null;
    const { data } = await window.sbClient.auth.getSession();
    return data.session;
  }

  // Public-safe existence check via a SECURITY DEFINER RPC — never exposes
  // admin data, just a boolean. Fails "safe": if we can't reach Supabase or
  // the RPC doesn't exist yet (migration not run), assume an admin MIGHT
  // exist so we never accidentally show a public registration screen.
  async function checkHasAdmin() {
    if (!window.sbClient) return true; // no client = fail safe, show login
    try {
      const { data, error } = await window.sbClient.rpc('has_admin');
      // Only trust an explicit false — any error still defaults to showing login
      if (error) {
        console.warn('[auth] has_admin RPC error:', error.message);
        return true;
      }
      return !!data;
    } catch (e) {
      console.warn('[auth] has_admin exception:', e.message);
      return true;
    }
  }

  // Does the CURRENTLY signed-in user have an admin_users row yet? Used to
  // route a freshly-confirmed first admin straight to PIN setup instead of
  // a confusing "enter your PIN" screen for a PIN that doesn't exist yet.
  async function hasProfile() {
    if (!window.sbClient) return false;
    const session = await getSession();
    if (!session) return false;
    const { data, error } = await window.sbClient
      .from('admin_users').select('id,pin_hash').eq('id', session.user.id).maybeSingle();
    if (error) return false;
    // A coach created via create-coach.js gets an empty pin_hash placeholder
    // (real PIN hashes are always a 64-char sha256 hex string) — treat that
    // the same as "no profile yet" so they're routed to PIN setup on first
    // login instead of a lock screen for a PIN that was never actually set.
    return !!data && !!data.pin_hash;
  }

  // Full profile (role + branch_id) for the signed-in admin — this is what
  // the dashboard uses to decide: Super Admin (role owner/manager,
  // branch_id null = sees everything) vs. Coach (role coach, branch_id set
  // = scoped to one branch). RLS enforces this server-side regardless of
  // what the client renders — this is for UI convenience only.
  async function getProfile() {
    if (!window.sbClient) return null;
    const session = await getSession();
    if (!session) return null;
    const { data, error } = await window.sbClient
      .from('admin_users').select('id,full_name,role,branch_id').eq('id', session.user.id).maybeSingle();
    if (error || !data) return null;
    return data;
  }

  // Creates the Supabase Auth account for the very first administrator.
  // The real security boundary is server-side (see migration-001): the
  // database itself refuses this insert path once an admin_users row
  // exists, regardless of what this client-side check says. This check is
  // just so the UI doesn't invite registration once it's no longer possible.
  async function signUpFirstAdmin(email, password) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const already = await checkHasAdmin();
    if (already) return { ok: false, error: 'An administrator already exists. Please log in instead.' };
    const { data, error } = await window.sbClient.auth.signUp({ email, password });
    if (error) return { ok: false, error: error.message };
    if (!data.session) {
      return { ok: true, needsEmailConfirm: true };
    }
    return { ok: true, needsEmailConfirm: false };
  }

  // sha256 hash for PIN comparison — never store/compare plain PIN
  async function hashPin(pin) {
    const enc = new TextEncoder().encode(pin);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function verifyPin(pin) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const session = await getSession();
    if (!session) return { ok: false, error: 'No active session' };
    const { data, error } = await window.sbClient
      .from('admin_users')
      .select('pin_hash')
      .eq('id', session.user.id)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, needsSetup: true, error: 'No PIN set up yet' };
    const hashed = await hashPin(pin);
    if (hashed !== data.pin_hash) return { ok: false, error: 'Incorrect PIN' };
    sessionStorage.removeItem(SESSION_LOCK_KEY);
    return { ok: true };
  }

  // First-run only: creates the admin_users row for the currently signed-in
  // user with their chosen PIN. RLS (see migration-001-admin-bootstrap.sql)
  // only allows this insert when admin_users is empty or the caller is
  // already an admin — an existing admin's PIN must be changed via the
  // database, not by re-running setup.
  async function setupPin(fullName, pin) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const session = await getSession();
    if (!session) return { ok: false, error: 'No active session' };
    const hashed = await hashPin(pin);

    // A coach account pre-created by create-coach.js already has an
    // admin_users row (role + branch_id set by the Owner) — this just
    // fills in their PIN, it must never overwrite role/branch_id back to
    // the 'owner' bootstrap defaults.
    const { data: existing } = await window.sbClient
      .from('admin_users').select('id').eq('id', session.user.id).maybeSingle();

    if (existing) {
      const { error } = await window.sbClient.rpc('set_own_pin', {
        p_full_name: fullName, p_pin_hash: hashed
      });
      if (error) return { ok: false, error: error.message };
    } else {
      const { error } = await window.sbClient.from('admin_users').insert({
        id: session.user.id,
        full_name: fullName,
        role: 'owner',
        pin_hash: hashed,
        active: true
      });
      if (error) return { ok: false, error: error.message };
    }
    sessionStorage.removeItem(SESSION_LOCK_KEY);
    return { ok: true };
  }

  function lock() {
    sessionStorage.setItem(SESSION_LOCK_KEY, '1');
  }

  function isLocked() {
    return sessionStorage.getItem(SESSION_LOCK_KEY) === '1';
  }

  // Updates the signed-in admin's own display name and PIN using the existing
  // narrow set_own_pin RPC — never touches role, branch_id, or active.
  async function updateOwnPin(fullName, newPin) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const session = await getSession();
    if (!session) return { ok: false, error: 'No active session' };
    if (!fullName || !fullName.trim()) return { ok: false, error: 'Name is required' };
    if (!/^\d{4,6}$/.test(String(newPin || ''))) return { ok: false, error: 'PIN must be 4 to 6 digits' };
    const hashed = await hashPin(String(newPin));
    const { data, error } = await window.sbClient.rpc('set_own_pin', {
      p_full_name: fullName.trim(),
      p_pin_hash: hashed
    });
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: 'Could not update profile (check set_own_pin RPC).' };
    return { ok: true };
  }

  async function updatePassword(newPassword) {
    if (!window.sbClient) return NOT_CONFIGURED;
    const session = await getSession();
    if (!session) return { ok: false, error: 'No active session' };
    if (!newPassword || newPassword.length < 8) return { ok: false, error: 'Password must be at least 8 characters' };
    const { error } = await window.sbClient.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  // Call at the top of admin.html on load. Redirects/shows login if no
  // valid session exists. Returns the session if valid, else null.
  async function guard() {
    const session = await getSession();
    if (!session) return null;
    return session;
  }

  return { login, logout, getSession, hashPin, verifyPin, setupPin, updateOwnPin, updatePassword, checkHasAdmin, hasProfile, getProfile, signUpFirstAdmin, lock, isLocked, guard };
})();

window.AUTH = AUTH;
