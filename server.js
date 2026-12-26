import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://tfdnhmlurpmnywegowtu.supabase.co').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

app.use(express.json({ limit: '1mb' }));

// Verify caller's Supabase access token and require active role === 'owner'.
// Uses server-side SUPABASE_SERVICE_ROLE_KEY when configured so role checks
// cannot be spoofed by client code.
async function requireOwner(req, res) {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    res.status(503).json({
      error: 'Server-side SUPABASE_SERVICE_ROLE_KEY is not configured in this environment.',
      missingEnv: ['SUPABASE_SERVICE_ROLE_KEY'],
    });
    return null;
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Empty Bearer token.' });
    return null;
  }

  try {
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userRes.ok) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return null;
    }
    const user = await userRes.json();
    if (!user || !user.id) {
      res.status(401).json({ error: 'Unable to resolve authenticated user.' });
      return null;
    }

    const adminRes = await fetch(
      `${SUPABASE_URL}/rest/v1/admin_users?select=id,role,active,branch_id&id=eq.${encodeURIComponent(user.id)}&limit=1`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
      }
    );
    if (!adminRes.ok) {
      res.status(502).json({ error: 'Unable to verify admin privileges against database.' });
      return null;
    }
    const rows = await adminRes.json();
    const profile = Array.isArray(rows) ? rows[0] : null;
    if (!profile || !profile.active || profile.role !== 'owner') {
      res.status(403).json({ error: 'Forbidden: active Owner role required.' });
      return null;
    }
    return { user, profile };
  } catch (err) {
    console.error('[auth-guard] verification error:', err.message);
    res.status(502).json({ error: 'Authentication verification service unavailable.' });
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_STAFF_ROLES = new Set(['coach', 'staff', 'manager']);

// Secure server-side replacement for Netlify function /.netlify/functions/create-coach
// Caller contract (admin.js):
//   POST /.netlify/functions/create-coach
//   Headers: Authorization: Bearer <access_token>, Content-Type: application/json
//   Body: { email, password, fullName, branchId, role? }
//   Returns: 201 { ok: true, userId, email, fullName, role, branchId }
app.post('/.netlify/functions/create-coach', async (req, res) => {
  const caller = await requireOwner(req, res);
  if (!caller) return;

  const { email, password, fullName, branchId, role } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(fullName || '').trim();
  const cleanPassword = String(password || '');
  const cleanBranchId = String(branchId || '').trim();
  const cleanRole = ALLOWED_STAFF_ROLES.has(role) ? role : 'coach';

  if (!cleanName || cleanName.length < 2 || cleanName.length > 120) {
    return res.status(400).json({ error: 'Full name must be between 2 and 120 characters.' });
  }
  if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
    return res.status(400).json({ error: 'Provide a valid email address.' });
  }
  if (cleanPassword.length < 8) {
    return res.status(400).json({ error: 'Temporary password must be at least 8 characters.' });
  }
  if (!UUID_RE.test(cleanBranchId)) {
    return res.status(400).json({ error: 'A valid branch must be assigned for non-Owner staff.' });
  }

  try {
    // 1. Verify branch exists
    const branchRes = await fetch(
      `${SUPABASE_URL}/rest/v1/branches?select=id&id=eq.${encodeURIComponent(cleanBranchId)}&limit=1`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
      }
    );
    const branchRows = branchRes.ok ? await branchRes.json() : [];
    if (!Array.isArray(branchRows) || !branchRows.length) {
      return res.status(400).json({ error: 'Selected branch was not found.' });
    }

    // 2. Create Supabase Auth user (server-side only via service role)
    const createRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        password: cleanPassword,
        email_confirm: true,
        user_metadata: { full_name: cleanName },
      }),
    });

    const createdUser = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !createdUser.id) {
      return res.status(createRes.status >= 400 ? createRes.status : 500).json({
        error: createdUser.msg || createdUser.error_description || createdUser.message || 'Failed to create auth user.',
      });
    }

    // 3. Insert admin_users row with empty pin_hash (prompts PIN setup on first login)
    const profileRes = await fetch(`${SUPABASE_URL}/rest/v1/admin_users`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        id: createdUser.id,
        full_name: cleanName,
        role: cleanRole,
        branch_id: cleanBranchId,
        pin_hash: '',
        active: true,
      }),
    });

    if (!profileRes.ok) {
      const errBody = await profileRes.text().catch(() => '');
      // Roll back Auth user so we do not leave an orphaned login
      await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(createdUser.id)}`, {
        method: 'DELETE',
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
      }).catch(() => {});
      return res.status(500).json({ error: `Failed to assign staff profile: ${errBody || profileRes.statusText}` });
    }

    return res.status(201).json({
      ok: true,
      userId: createdUser.id,
      email: cleanEmail,
      fullName: cleanName,
      role: cleanRole,
      branchId: cleanBranchId,
    });
  } catch (err) {
    console.error('[create-coach] error:', err.message);
    return res.status(500).json({ error: 'Internal error while creating staff account.' });
  }
});

// Secure server-side replacement for Netlify function /.netlify/functions/send-push
// Caller contract (admin.js):
//   POST /.netlify/functions/send-push
//   Headers: Authorization: Bearer <access_token>, Content-Type: application/json
//   Body: { title, body, type }
// Requires VAPID keys + a push_subscriptions table (not present in current repo migrations).
app.post('/.netlify/functions/send-push', async (req, res) => {
  const caller = await requireOwner(req, res);
  if (!caller) return;

  const { title, body, type } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanBody = String(body || '').trim();
  const cleanType = String(type || 'system').trim();

  if (!cleanTitle || cleanTitle.length > 160) {
    return res.status(400).json({ error: 'Notification title is required (max 160 characters).' });
  }
  if (cleanBody.length > 1000) {
    return res.status(400).json({ error: 'Notification body exceeds 1000 characters.' });
  }

  const missingEnv = [];
  if (!process.env.VAPID_PUBLIC_KEY) missingEnv.push('VAPID_PUBLIC_KEY');
  if (!process.env.VAPID_PRIVATE_KEY) missingEnv.push('VAPID_PRIVATE_KEY');
  if (!process.env.VAPID_SUBJECT) missingEnv.push('VAPID_SUBJECT');

  if (missingEnv.length) {
    return res.status(501).json({
      error: 'Web Push delivery is not configured yet (missing VAPID keys and push_subscriptions table).',
      missingEnv,
      queuedPayload: { title: cleanTitle, body: cleanBody, type: cleanType },
    });
  }

  // Record in notifications table as an in-app alert if available; real browser
  // push delivery requires the web-push package + push_subscriptions table.
  return res.status(501).json({
    error: 'Push delivery requires the push_subscriptions table (proposed migration 012) and the web-push package.',
  });
});

// Prevent exposing server, config, docs, or SQL migration files via static serving.
const BLOCKED_FILES = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
]);

app.use((req, res, next) => {
  const lowerPath = req.path.toLowerCase();
  if (
    lowerPath.endsWith('.sql') ||
    lowerPath.endsWith('.md') ||
    lowerPath.startsWith('/docs/') ||
    BLOCKED_FILES.has(lowerPath)
  ) {
    return res.status(404).send('Not found');
  }
  next();
});

app.use(
  express.static(__dirname, {
    extensions: ['html'],
    dotfiles: 'deny',
  })
);

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`TFA Yomphakathi server running at http://${HOST}:${PORT}`);
});
