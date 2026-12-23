/* tfa-live.js — Stage 2: progressive enhancement only.
   Every page's hardcoded HTML is the source of truth and the guaranteed
   fallback. This script ONLY overwrites a coach card's text/link if
   Supabase returns real data for that branch — if Supabase is
   unreachable, not configured, or returns nothing, this script does
   nothing and the page behaves exactly as it did before Stage 2.
*/
(function () {
  window.addEventListener('error', function (e) {
    console.error('[tfa-live] uncaught error (page still works from hardcoded content):', e.message);
  });

  async function enhanceCoachCards() {
    if (!window.sbClient) return; // not configured yet — fine, fallback stands
    var cards = document.querySelectorAll('.coach-card[data-branch-slug]');
    if (!cards.length) return;

    var { data, error } = await window.sbClient.from('branches').select('*');
    if (error || !data || !data.length) {
      console.warn('[tfa-live] branches fetch failed or empty — keeping existing hardcoded coach cards.', error && error.message);
      return;
    }

    cards.forEach(function (card) {
      var slug = card.getAttribute('data-branch-slug');
      var branch = data.find(function (b) { return b.slug === slug; });
      if (!branch) return; // no live data for this branch — leave the card untouched

      var areaEl = card.querySelector('.coach-info p');
      var waEl = card.querySelector('.coach-info a.btn-wa');
      if (areaEl && branch.area) areaEl.textContent = '📍 ' + branch.area;
      if (waEl && branch.whatsapp) waEl.href = 'https://wa.me/' + branch.whatsapp;
    });
  }

  async function showArchiveBadgeIfPast() {
    var el = document.getElementById('archiveBadge');
    if (!el || !window.sbClient) return; // no badge element on this page, or not configured — fine
    var { data, error } = await window.sbClient.from('events')
      .select('status,edition_year').eq('competition_slug', 'world-cup-of-aerobics').order('edition_year', { ascending: false }).limit(1).maybeSingle();
    if (error || !data) return; // keep page exactly as-is
    if (data.status === 'past') {
      el.innerHTML = '<div style="background:#4b0082;color:#fff;display:inline-block;padding:6px 14px;border-radius:20px;font-size:11px;font-weight:900;margin-bottom:10px;font-family:\'Arial Narrow\',sans-serif;text-transform:uppercase">🏆 '+(data.edition_year||'')+' EVENT — ARCHIVED</div>';
    }
  }

  // Saves a Supabase `enquiries` row alongside the existing WhatsApp flow —
  // never blocks or changes the WhatsApp behavior if this fails.
  window.tfaSaveEnquiry = async function (name, phone, message) {
    if (!window.sbClient) return;
    try {
      await window.sbClient.from('enquiries').insert({ name: name, phone: phone, message: message, source: 'upcoming_page' });
    } catch (e) {
      console.warn('[tfa-live] enquiry save failed (WhatsApp flow still works):', e.message);
    }
  };

  // Only replaces the FIRST slide's text — same element, same classes, same
  // rotation script untouched. If no live campaign or Supabase unreachable,
  // this does nothing and the original hardcoded World Cup text stands.
  async function wireHeroCampaign() {
    var slider = document.getElementById('heroSlider');
    if (!slider || !window.sbClient) return;
    var today = new Date().toISOString().slice(0, 10);
    var { data, error } = await window.sbClient.from('campaigns')
      .select('*').eq('active', true).order('priority', { ascending: false }).limit(10);
    if (error || !data || !data.length) return;
    var live = data.filter(function (c) {
      return (!c.start_date || c.start_date <= today) && (!c.end_date || c.end_date >= today);
    });
    if (!live.length) return;
    var campaign = live[0];
    var firstSlide = slider.querySelector('.slide');
    if (!firstSlide) return;
    var h2 = firstSlide.querySelector('h2');
    var p = firstSlide.querySelector('p');
    if (h2) h2.textContent = campaign.title;
    if (p) p.textContent = campaign.subtitle || '';
  }

  function enhanceAll() {
    enhanceCoachCards();
    showArchiveBadgeIfPast();
    wireHeroCampaign();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceAll);
  } else {
    enhanceAll();
  }
})();
