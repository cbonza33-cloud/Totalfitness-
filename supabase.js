
/* ============================================================
   Total Fitness Academy — Supabase client.
   Same TFA Supabase project as the rest of this project's backend
   (branches, coaches, classes, events, news, media_library already
   modeled there from earlier phases) — NOT a new project, and NOT
   the Hair-Herb Saloon production project.
   Fill in the two placeholders below once you have the project details.
   ============================================================ */

const SUPABASE_URL = 'https://tfdnhmlurpmnywegowtu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_DFjwmF1qCmu6b1-ILUcM4Q_2wY104Tb';

window.sbClient = null;

if (typeof window.supabase === 'undefined') {
  console.warn('[supabase.js] Supabase library not loaded — site still works from hardcoded content.');
} else if (SUPABASE_URL.indexOf('YOUR-TFA-PROJECT') !== -1) {
  console.warn('[supabase.js] Supabase not configured yet — site runs entirely on its existing hardcoded content until this is filled in.');
} else {
  try {
    window.sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'tfa-v2-auth' }
    });
  } catch (e) {
    console.error('[supabase.js] Failed to create Supabase client:', e);
    window.sbClient = null;
  }
}
