/* =====================================================================
   Vantage · Fluid Insights module
   Shows approved, still-valid market context extracted from organisation
   calls recorded in Capture (house view, events, data points, talking points).
   Source: GET /capture/insights?status=approved&active=true
   ===================================================================== */
(function () {
  'use strict';
  const API = () => (localStorage.getItem('mf_analyser_api_url') || 'https://mf-holdings-api.onrender.com').replace(/\/+$/, '');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let INS = [];          // newest first
  let loadedAt = 0;

  async function load(force) {
    if (!force && Date.now() - loadedAt < 10 * 60 * 1000) return INS;
    const u = window._fb && window._fb.currentUser;
    if (!u) return INS;
    try {
      const token = await u.getIdToken();
      const r = await fetch(API() + '/capture/insights?status=approved&active=true', { headers: { Authorization: 'Bearer ' + token } });
      if (r.ok) { INS = await r.json(); loadedAt = Date.now(); hydrate(); }
    } catch (e) { console.warn('[fluid-insights]', e); }
    return INS;
  }

  function hydrate() {
    if (typeof FLUID_STASH === 'undefined' || !INS.length) return;
    const tp = [];
    INS.forEach(x => (x.talking_points || []).forEach(t => tp.push(t)));
    FLUID_STASH.house_view = { talking_points: tp.slice(0, 6) };
  }

  function card(id) {
    const today = new Date().toISOString().slice(0, 10);
    if (!INS.length) {
      load(true).then(() => { const el = document.getElementById('fc-' + id); if (el && INS.length) { const t = document.createElement('div'); t.innerHTML = card(id); el.replaceWith(t.firstElementChild); } });
      return fCard(id, 'House view', 'Latest house view', '<div class="txmuted">No approved house view yet. Record an organisation call in Capture and approve its market context.</div>');
    }
    const x = INS[0];
    const hv = (x.house_views || []).map(h => `<div class="txr"><span>${esc(h.asset)}</span><b>${esc(h.stance)}</b></div><div class="txnote">${esc(h.rationale || '')}</div>`).join('');
    const ev = (x.events || []).filter(e => !e.date || e.date >= today).slice(0, 4)
      .map(e => `<div class="txr"><span>${esc(e.date || 'Upcoming')}</span><b>${esc(e.event)}</b></div>`).join('');
    const tp = (x.talking_points || []).slice(0, 2).map(t => `<div class="ftp"><strong>Say:</strong> ${esc(t)}</div>`).join('');
    return fCard(id, 'House view · ' + esc(x.call_date || ''), 'What we are telling clients',
      `<div class="txnote">${esc(x.summary || '')}</div>${hv}${ev ? '<div class="txmuted" style="margin-top:.4rem">Events to watch</div>' + ev : ''}${tp}
       <div class="txfoot">From an internal call on ${esc(x.call_date || '')} · valid until ${esc(x.valid_until || '—')}${INS.length > 1 ? ` · ${INS.length - 1} older view(s) still active` : ''}</div>`);
  }

  const TRIGGERS = [
    { patterns: ['market', 'outlook', 'house view', 'our view', 'your view', 'fed', 'rate cut', 'allocation', 'overweight', 'underweight',
                 'mid cap', 'small cap', 'midcap', 'smallcap', 'nifty', 'sensex', 'rally', 'correction', 'stay invested', 'what next',
                 'market evlo', 'market eppadi', 'market engane', 'market kaisa'],
      cards: ['f_house_view'], key: 'house_view' },
  ];

  function install() {
    if (typeof FLUID_TRIGGERS === 'undefined' || typeof fRender !== 'function') return false;
    if (window.__fluidInsightsInstalled) return true;
    window.__fluidInsightsInstalled = true;
    TRIGGERS.forEach(t => FLUID_TRIGGERS.push(t));
    const base = window.fRender || fRender;
    window.fRender = function (type) { return type === 'f_house_view' ? card(type) : base(type); };
    try { fRender = window.fRender; } catch (_) {}
    // load once signed in
    const tryLoad = () => { if (window._fb && window._fb.currentUser) load(true); else setTimeout(tryLoad, 3000); };
    tryLoad();
    return true;
  }
  window.FluidInsights = { load, list: () => INS };
  if (!install()) document.addEventListener('DOMContentLoaded', install);
})();
