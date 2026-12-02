// Outlook "UEE" calendar sync for the UEE workshop checklist (Microsoft Graph, delegated Calendars.ReadWrite).
// Sign-in: OAuth 2.0 authorization code + PKCE in a popup (auth.html is the redirect page). The tokens stay in this
// browser's localStorage; Microsoft's SPA refresh tokens last 24 hours, after that the Sync button asks again.
// No learner data lives in this file: the events are built from the checklist data at run time.
(function (root) {
  const CFG = {
    clientId: 'ac5dff65-bba0-436a-bf3c-5d90708574b8',
    tenant: '55e4c12e-1e2b-438f-b348-8b556c5f91b6',
    calendar: 'UEE',
    from: '2026-01-01',                               // workshops before this date are left alone
    tz: 'E. Australia Standard Time',                 // Brisbane (no daylight saving)
    scope: 'openid offline_access Calendars.ReadWrite'
  };
  const PROP = 'String {6f1c2b0e-8a3d-4c55-9b7e-2d4f1a9e7c31} Name UEEKey';   // marks events this sync owns
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  const AUTH = () => `https://login.microsoftonline.com/${CFG.tenant}/oauth2/v2.0`;
  const REDIRECT = () => new URL('auth.html', location.href.split(/[?#]/)[0]).href;
  const KEY = 'uee-ms-token';
  const SP_ITEM = 'https://eimtrainingptyltd.sharepoint.com/programs_and_courses/electrotechnology/Lists/UEE%20Student%20Booking%20Calendar/DispForm.aspx?ID=';

  // ---------- sign-in ----------
  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (_) { return null; } };
  const save = t => t ? localStorage.setItem(KEY, JSON.stringify(t)) : localStorage.removeItem(KEY);
  async function tokenRequest(params) {
    const res = await fetch(AUTH() + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CFG.clientId, scope: CFG.scope, ...params }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error_description ? j.error_description.split('\r\n')[0] : 'sign-in failed (' + res.status + ')');
    const t = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in - 120) * 1000, rtExp: (load()?.rtExp && params.grant_type === 'refresh_token') ? load().rtExp : Date.now() + 23.5 * 3600e3 };
    save(t); return t;
  }
  // Access token without any popup, or null when Microsoft needs you to sign in again.
  async function silentToken() {
    const t = load(); if (!t) return null;
    if (t.access && t.exp > Date.now()) return t.access;
    if (!t.refresh || t.rtExp < Date.now()) { save(null); return null; }
    try { return (await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh })).access; } catch (_) { save(null); return null; }
  }
  // Must be called from a click (it opens a popup).
  async function signIn() {
    const verifier = rand(48), state = rand(16);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const url = AUTH() + '/authorize?' + new URLSearchParams({ client_id: CFG.clientId, response_type: 'code', redirect_uri: REDIRECT(),
      response_mode: 'query', scope: CFG.scope, state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    const w = window.open(url, 'ueems', 'popup,width=520,height=700');
    if (!w) throw new Error('Allow pop-ups for this page, then try again.');
    const q = await new Promise((resolve, reject) => {
      const bc = 'BroadcastChannel' in root ? new BroadcastChannel('uee-auth') : null;
      const done = v => { clearInterval(iv); removeEventListener('message', onMsg); bc && bc.close(); v instanceof Error ? reject(v) : resolve(v); };
      const onMsg = e => { if (e.origin === location.origin && e.data && e.data.t === 'uee-auth') done(e.data.q); };
      addEventListener('message', onMsg);
      if (bc) bc.onmessage = e => e.data && e.data.t === 'uee-auth' && done(e.data.q);
      const iv = setInterval(() => { if (w.closed) setTimeout(() => done(new Error('The sign-in window was closed.')), 800); }, 600);
    });
    const p = new URLSearchParams(q);
    if (p.get('error')) throw new Error((p.get('error_description') || p.get('error')).split('\r\n')[0]);
    if (p.get('state') !== state || !p.get('code')) throw new Error('Sign-in did not complete. Try again.');
    return (await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: REDIRECT(), code_verifier: verifier })).access;
  }
  const signOut = () => save(null);
  const signedIn = () => { const t = load(); return !!(t && ((t.access && t.exp > Date.now()) || (t.refresh && t.rtExp > Date.now()))); };

  // ---------- Graph ----------
  async function graph(token, method, path, body) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(path.startsWith('http') ? path : GRAPH + path, { method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}), Prefer: `outlook.timezone="${CFG.tz}"` }, body: body ? JSON.stringify(body) : undefined });
      if (res.status === 429 || res.status === 503) { await new Promise(r => setTimeout(r, 1000 * (+res.headers.get('Retry-After') || 2 ** attempt))); continue; }
      if (res.status === 401) { save(null); throw Object.assign(new Error('Microsoft sign-in expired.'), { auth: true }); }
      if (!res.ok) { let m = res.status + ''; try { m = (await res.json()).error.message; } catch (_) {} throw new Error(m); }
      return res.status === 204 ? null : res.json();
    }
    throw new Error('Microsoft Graph is busy, try again later.');
  }
  async function listAll(token, path) { let out = [], url = path; while (url) { const r = await graph(token, 'GET', url); out = out.concat(r.value); url = r['@odata.nextLink'] || null; } return out; }

  // ---------- events wanted ----------
  const pad = n => String(n).padStart(2, '0');
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const days = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5) + 1;
  const fmt = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const place = l => { l = (l || '').trim(); return !l || /^online$/i.test(l) ? (l ? 'Online' : '') : l.replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()); };
  function label(t) {
    t = t.toUpperCase(); const plc = /PLC/.test(t), m = t.match(/BATCH\s*(\d)/);
    if (plc && m) return `Batch ${m[1]} / PLC Block`;
    if (plc) return /ONLINE/.test(t) ? 'PLC Online' : 'PLC Block';
    return `Batch ${m ? m[1] : '?'} ${/T\s*[+&]\s*P/.test(t) ? 'Theory & Prac' : 'Prac only'}`;
  }
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  // data = checklist data (uee/data), rosterFor(w) = the page's roster (calendar minus cancellations marked on the page),
  // intl = SharePoint "Internationals - Caesar" entries (uee/raw/intl) or null when they have not been read yet.
  function wanted(data, rosterFor, intl) {
    const out = [];
    for (const w of data.workshops || []) {
      if (w.start < CFG.from) continue;
      const R = rosterFor(w), booked = R.active.map(s => s.n), cx = R.cancelled.map(s => s.n);
      if (!booked.length) continue;
      const allDay = w.allDay || !w.t0, t0 = allDay ? '09:00' : w.t0, t1 = allDay ? '16:30' : w.t1, n = days(w.start, w.end);
      const lab = label(w.title), loc = place(w.loc);
      const body = [`UEE workshop: ${lab}${loc ? ', ' + loc : ''}`, `${fmt(w.start)} to ${fmt(w.end)}, ${t0}-${t1} each day${allDay ? ' (time assumed)' : ''}`, '',
        `Booked (${booked.length}):`, ...booked.map((x, i) => `  ${i + 1}. ${x}`), ...(cx.length ? ['', 'Cancelled: ' + cx.join(', ')] : []),
        '', 'SharePoint booking: ' + w.title, SP_ITEM + w.id, '', 'Kept in sync by the UEE workshop checklist: edit the booking or the checklist, not this event.'].join('\n');
      const ev = { subject: `${lab} – ${loc || 'TBC'} (${booked.length} booked)`, body: { contentType: 'text', content: body }, location: { displayName: loc },
        start: { dateTime: `${w.start}T${t0}:00`, timeZone: CFG.tz }, end: { dateTime: `${w.start}T${t1}:00`, timeZone: CFG.tz },
        ...(n > 1 ? { recurrence: { pattern: { type: 'daily', interval: 1 }, range: { type: 'numbered', startDate: w.start, numberOfOccurrences: n } } } : {}),
        showAs: 'busy', isReminderOn: false };
      out.push({ key: 'sp-' + w.id, kind: 'sp', ev });
    }
    for (const e of intl || []) {
      if (e.start < CFG.from) continue;
      const loc = place(e.loc) || 'Gold Coast';
      const body = ['UEE training for an international cohort', `${fmt(e.start)} to ${fmt(e.end)} (all day)`, '', 'SharePoint booking: ' + e.title, SP_ITEM + e.id, '',
        'Kept in sync by the UEE workshop checklist: edit the booking, not this event.'].join('\n');
      out.push({ key: 'intl-' + e.id, kind: 'intl', ev: { subject: `UEE Internationals – ${loc}`, body: { contentType: 'text', content: body }, location: { displayName: loc },
        isAllDay: true, start: { dateTime: `${e.start}T00:00:00`, timeZone: CFG.tz }, end: { dateTime: `${addDays(e.end, 1)}T00:00:00`, timeZone: CFG.tz }, showAs: 'busy', isReminderOn: false } });
    }
    out.forEach(x => { x.h = hash(JSON.stringify(x.ev)); });
    return out;
  }

  // ---------- sync ----------
  // Adds, replaces (when anything changed) and removes the events this sync owns in the "UEE" calendar.
  // Events you add to UEE yourself are never touched. Returns {added, changed, removed, kept}.
  // Events imported by hand on 2 Dec 2026 (ICS UID uee-sp-/uee-ax-…, or our subject format, without the marker) are adopted.
  async function sync(token, data, rosterFor, intl, progress) {
    const say = m => progress && progress(m);
    const want = wanted(data, rosterFor, intl);
    if (!want.some(x => x.kind === 'sp')) throw new Error('No booked workshops in the checklist data, so the calendar was left as it is.');
    say('finding the UEE calendar');
    const cals = await listAll(token, '/me/calendars?$select=id,name&$top=100');
    const cal = cals.find(c => c.name.trim().toLowerCase() === CFG.calendar.toLowerCase());
    if (!cal) throw new Error(`No calendar called "${CFG.calendar}" in Outlook.`);
    say('reading the UEE calendar');
    const evs = await listAll(token, `/me/calendars/${cal.id}/events?$top=200&$select=id,subject,iCalUId,type,start&$expand=singleValueExtendedProperties($filter=id eq '${PROP}')`);
    const have = new Map(), legacy = [];
    for (const e of evs) {
      const v = (e.singleValueExtendedProperties || [])[0]?.value;
      if (v) { const [k, h] = v.split('|'); if (have.has(k)) legacy.push(e); else have.set(k, { e, h }); continue; }
      const uid = /uee-(sp|ax)-(\d+)@tadosolutions/.exec(e.iCalUId || '');
      if (uid || /^(Batch \d.*|PLC (Block|Online)) – .*\(\d+ booked\)$/.test(e.subject || '') || /^UEE Internationals – /.test(e.subject || '')) legacy.push(e);
    }
    const r = { added: 0, changed: 0, removed: 0, kept: 0, adopted: 0 };
    const intlKnown = intl !== null && intl !== undefined;
    const del = async e => { await graph(token, 'DELETE', `/me/events/${e.id}`); };
    // adopt hand-imported events: remove them (they are recreated below with the marker), except internationals
    // when the SharePoint internationals have not been read yet
    for (const e of legacy) {
      if (!intlKnown && /^UEE Internationals/.test(e.subject || '')) continue;
      say('replacing ' + e.subject); await del(e); r.adopted++;
    }
    const wantKeys = new Set(want.map(x => x.key));
    for (const [k, { e }] of have) {
      if (wantKeys.has(k) || (k.startsWith('intl-') && !intlKnown)) continue;
      say('removing ' + e.subject); await del(e); r.removed++;
    }
    for (const x of want) {
      const cur = have.get(x.key);
      if (cur && cur.h === x.h) { r.kept++; continue; }
      say((cur ? 'updating ' : 'adding ') + x.ev.subject);
      if (cur) { await del(cur.e); r.changed++; } else r.added++;
      await graph(token, 'POST', `/me/calendars/${cal.id}/events`, { ...x.ev, singleValueExtendedProperties: [{ id: PROP, value: x.key + '|' + x.h }] });
    }
    return r;
  }

  root.UEEOutlook = { CFG, signIn, signOut, signedIn, silentToken, sync, wanted };
})(typeof window !== 'undefined' ? window : globalThis);
