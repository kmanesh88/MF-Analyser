/* =====================================================================
   Vantage · Fluid Live — real-time co-pilot on the laptop mic
   - Streams 16 kHz audio to the backend (/live/ws)
   - Backend recognises YOUR voice (voiceprint from Capture → My voice),
     transcribes any Indian language, and returns:
       prep  → "Before you answer" when someone else asks / raises something
       next  → "After you answer" follow-ups to steer the conversation
   - Every session is saved to Capture for review and training
   Replaces the old browser speech recognition (kept as fallback).
   ===================================================================== */
(function () {
  'use strict';
  const API = () => (localStorage.getItem('mf_analyser_api_url') || 'https://mf-holdings-api.onrender.com').replace(/\/+$/, '');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const L = { ws: null, ctx: null, stream: null, node: null, src: null, on: false, pending: [], lines: new Map() };

  const WORKLET = `class P extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('fluid-pcm',P);`;

  // ---------------------------------------------------------------- UI bits
  function injectControls() {
    const btn = document.getElementById('fluid-listen-btn');
    if (!btn || document.getElementById('fluid-live-type')) return;
    const sel = document.createElement('select');
    sel.id = 'fluid-live-type';
    sel.title = 'Conversation type';
    sel.innerHTML = '<option value="client">Client meeting</option><option value="rm">With RMs</option><option value="org_call">Team call</option>';
    sel.setAttribute('style', 'font-size:.66rem;border:1px solid var(--f-rule);border-radius:20px;padding:.3rem .5rem;background:var(--f-surface);color:var(--f-paper-dim);margin-right:.35rem');
    btn.parentNode.insertBefore(sel, btn);
    const lbl = document.getElementById('fluid-listen-label');
    if (lbl) lbl.textContent = 'Start live co-pilot';
  }

  function setUI(active, text) {
    if (typeof fluidSetListeningUI === 'function') fluidSetListeningUI(active);
    const lbl = document.getElementById('fluid-listen-label');
    if (lbl) lbl.textContent = text || (active ? 'Live — listening…' : 'Start live co-pilot');
  }

  function addLine(m) {
    const el = document.getElementById('fluid-transcript');
    if (!el) return;
    const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const you = m.who === 'you';
    const d = document.createElement('div');
    d.className = 'fchunk fresh';
    d.id = 'fl-line-' + m.i;
    d.style.borderLeftColor = you ? 'var(--f-gain, #2e7d5b)' : 'var(--f-gold, #b8860b)';
    d.innerHTML = `<div class="fts">${now} · <b>${you ? 'YOU' : 'OTHER'}</b>${m.me_score != null ? ` <span style="opacity:.55">(${m.me_score})</span>` : ''}</div>${esc(m.text)}<div class="fl-en" style="opacity:.6;font-size:.9em"></div>`;
    el.appendChild(d);
    el.scrollTop = el.scrollHeight;
    setTimeout(() => d.classList.remove('fresh'), 2000);
    if (typeof fluidTranscript !== 'undefined') fluidTranscript.push(m.text);
  }

  function setEnglish(i, en) {
    const d = document.querySelector(`#fl-line-${i} .fl-en`);
    if (d && en) d.textContent = '→ ' + en;
  }

  function liveCard(id, label, title, body) {
    const canvas = document.getElementById('fluid-canvas');
    if (!canvas) return;
    const empty = document.getElementById('fluid-empty');
    if (empty) empty.style.display = 'none';
    document.getElementById('fc-' + id)?.remove();
    const t = document.createElement('div');
    t.innerHTML = fCard(id, label, title, body);
    const el = t.firstElementChild;
    el.style.borderColor = id === 'live_prep' ? 'var(--f-gold, #b8860b)' : 'var(--f-gain, #2e7d5b)';
    el.style.boxShadow = '0 0 0 2px ' + (id === 'live_prep' ? 'rgba(184,134,11,.18)' : 'rgba(46,125,91,.18)');
    canvas.insertBefore(el, canvas.firstChild);
  }

  function onPrep(m) {
    setEnglish(m.i, m.heard_en);
    const pts = (m.points || []).map(p => `<li>${esc(p)}</li>`).join('');
    liveCard('live_prep', 'Before you answer · ' + esc(m.topic || ''), esc(m.headline || 'Question coming your way'),
      `${m.say ? `<div class="ftp"><strong>Open with:</strong> ${esc(m.say)}</div>` : ''}
       ${pts ? `<ul style="margin:.4rem 0 0 1rem;padding:0;font-size:.72rem;line-height:1.5">${pts}</ul>` : ''}
       ${m.ask_back ? `<div class="txnote" style="margin-top:.4rem">Ask back: ${esc(m.ask_back)}</div>` : ''}
       <div style="font-size:.58rem;opacity:.5;margin-top:.5rem">Heard: “${esc(m.heard_en || '')}” · ${m.ms || ''} ms</div>`);
    if (m.cards && m.cards.length && typeof fluidShowCards === 'function') fluidShowCards(m.cards);
    talking([m.say, ...(m.points || [])].filter(Boolean), 'Before you answer');
  }

  function onNext(m) {
    setEnglish(m.i, m.heard_en);
    liveCard('live_next', 'After you answer', 'Keep it moving',
      `<ul style="margin:0 0 0 1rem;padding:0;font-size:.72rem;line-height:1.55">${(m.next || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
       ${m.missed ? `<div class="ftp" style="margin-top:.45rem"><strong>Worth adding:</strong> ${esc(m.missed)}</div>` : ''}
       ${(m.covered || []).length ? `<div style="font-size:.58rem;opacity:.5;margin-top:.5rem">You covered: ${(m.covered || []).map(esc).join(' · ')}</div>` : ''}`);
    if (m.cards && m.cards.length && typeof fluidShowCards === 'function') fluidShowCards(m.cards);
    talking([...(m.next || []), m.missed].filter(Boolean), 'Next');
  }

  function talking(items, tag) {
    const panel = document.getElementById('fluid-talking');
    if (!panel || !items.length) return;
    panel.innerHTML = items.map((p, i) => `<div class="ftpt" onclick="fluidCopyTp(this)"><div class="tptag">${esc(tag)} ${i + 1}</div>${esc(p)}</div>`).join('');
  }

  // ---------------------------------------------------------------- client context
  function clientContext() {
    const name = (document.getElementById('fluid-client-name')?.textContent || '').trim();
    if (!name || name === 'Select client' || typeof portfolios === 'undefined') return { name: '', ctx: '' };
    const p = portfolios.find(x => (x.name || '').trim() === name);
    if (!p) return { name, ctx: '' };
    try {
      const items = (p.items || p.holdings || p.funds || []).slice(0, 40).map(h =>
        [h.fund || h.name || h.scheme, h.value || h.amount || h.current_value, h.category || h.cat].filter(Boolean).join(' | '));
      return { name, ctx: `Portfolio "${name}": ${items.length} holdings\n` + items.join('\n') };
    } catch (_) { return { name, ctx: '' }; }
  }

  // ---------------------------------------------------------------- start / stop
  async function start() {
    const user = window._fb && window._fb.currentUser;
    if (!user) { showToast?.('Sign in first (top right) to use the live co-pilot'); return; }
    setUI(true, 'Connecting…');
    try {
      L.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) { setUI(false); showToast?.('Microphone blocked: ' + e.message); return; }
    const token = await user.getIdToken();
    const url = API().replace(/^http/, 'ws') + '/live/ws';
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    L.ws = ws;
    const cc = clientContext();
    ws.onopen = () => ws.send(JSON.stringify({ type: 'start', token, conversation_type: document.getElementById('fluid-live-type')?.value || 'client',
                                                client_name: cc.name, client_context: cc.ctx }));
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.type === 'ready') {
        startAudio();
        setUI(true, m.voiceprint ? 'Live — listening' : 'Live (no voiceprint)');
        if (!m.voiceprint) showToast?.('No voiceprint yet — everyone is treated as "other". Enrol in Capture → My voice.');
      } else if (m.type === 'line') addLine(m);
      else if (m.type === 'prep') onPrep(m);
      else if (m.type === 'next') onNext(m);
      else if (m.type === 'heard') setEnglish(m.i, m.heard_en);
      else if (m.type === 'saved') showToast?.('Live session saved to Capture for review');
      else if (m.type === 'error') { console.warn('[fluid-live]', m.message); showToast?.('Co-pilot: ' + m.message); }
    };
    ws.onerror = () => showToast?.('Live co-pilot could not connect — the server may be waking up; try again in 30 s.');
    ws.onclose = () => { stopAudio(); L.on = false; setUI(false); };
    L.on = true;
  }

  async function startAudio() {
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    L.ctx = ctx;
    const blobUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(blobUrl);
    L.src = ctx.createMediaStreamSource(L.stream);
    L.node = new AudioWorkletNode(ctx, 'fluid-pcm');
    let acc = [], n = 0;
    L.node.port.onmessage = e => {
      acc.push(e.data); n += e.data.length;
      if (n >= 1600) {                                // ~100 ms
        const pcm = new Int16Array(n); let o = 0;
        acc.forEach(a => { for (let i = 0; i < a.length; i++) pcm[o++] = Math.max(-1, Math.min(1, a[i])) * 32767; });
        acc = []; n = 0;
        if (L.ws && L.ws.readyState === 1) L.ws.send(pcm.buffer);
      }
    };
    L.src.connect(L.node);
  }

  function stopAudio() {
    try { L.src && L.src.disconnect(); } catch (_) {}
    try { L.node && L.node.disconnect(); } catch (_) {}
    try { L.ctx && L.ctx.close(); } catch (_) {}
    try { L.stream && L.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
    L.src = L.node = L.ctx = L.stream = null;
  }

  function stop() {
    if (L.ws && L.ws.readyState === 1) { L.ws.send(JSON.stringify({ type: 'stop' })); setUI(true, 'Saving…'); }
    stopAudio();
    setTimeout(() => { try { L.ws && L.ws.close(); } catch (_) {} }, 8000);
  }

  // ---------------------------------------------------------------- install
  function install() {
    if (typeof fluidToggleListening !== 'function' || !document.getElementById('fluid-listen-btn')) return false;
    if (window.__fluidLiveInstalled) return true;
    window.__fluidLiveInstalled = true;
    const basic = fluidToggleListening;
    window.fluidBasicListening = basic;               // old browser speech recognition, kept as fallback
    window.fluidToggleListening = function () { L.on ? stop() : start(); };
    try { fluidToggleListening = window.fluidToggleListening; } catch (_) {}
    injectControls();
    return true;
  }
  window.FluidLive = { start, stop, state: () => ({ on: L.on }) };
  if (!install()) document.addEventListener('DOMContentLoaded', install);
})();
