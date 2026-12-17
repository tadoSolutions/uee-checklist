// Runs inside a signed-in aXcelerate tab (eim.app.axcelerate.com), started by the "Update checklist" bookmarklet.
// Body of a function(job, P) that returns a promise.
//   job = { learners: { "Correct Name": contactID | null },    Follow-up learners: units + contact details
//           contacts: { "Correct Name": contactID | null } }   everyone else on the checklist: contact details only
//   (null = search by name)
// For each Follow-up learner it reads every In Progress / Completed qualification's unit status page (rtoEnrolStatus.cfm)
// and keeps each unit's status and "Workshop Bookings" text (dates + trainer).
// For everyone it reads the mobile phone and primary email from the contact page.
// Returns { crawledAt, learners: { name: { cid, mob?, em?, ax? } } }   (ax only for Follow-up learners)
return (async () => {
  if (!/axcelerate\.com$/.test(location.hostname) || /^app\./.test(location.hostname)) throw new Error('Open aXcelerate (eim.app.axcelerate.com) signed in, and click the bookmark there.');
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').trim();
  const frame = async src => { const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;left:-9999px;width:1300px;height:900px'; f.src = src; document.body.appendChild(f); await new Promise(r => { f.onload = r; setTimeout(r, 25000); }); return f; };
  const doc = f => { try { return f.contentDocument; } catch (e) { return null; } };
  const CONTACT = cid => '/management/management2/contact_view.cfm?contactID=' + cid;
  // aXcelerate's contact search matches the START of the given or family name (email and organisation anywhere),
  // so the last word of a multi-part surname ("Di Bella", "Meldrum Harmon", "Dos Santos da Rosa") finds nothing.
  const results = async q => {
    const f = await frame('/management/management2/ContactsResults.cfm?search=' + encodeURIComponent(q));
    let links = [];
    for (let i = 0; i < 30; i++) { await wait(400); const d = doc(f); if (!d || !d.body) continue; links = [...d.querySelectorAll('a[href*="contactID="]')].filter(a => /contact_view/i.test(a.getAttribute('href'))); if (links.length || /No matching|No data/i.test(d.body.innerText)) break; }
    const r = links.map(a => ({ n: clean(a.textContent), id: +(a.getAttribute('href').match(/contactID=(\d+)/i) || [])[1] }));
    f.remove(); return r;
  };
  // full name as the contact page heads it (includes middle names, which the results list leaves out)
  const fullName = async cid => {
    const d = new DOMParser().parseFromString(await fetch(CONTACT(cid), { credentials: 'include' }).then(r => r.text()), 'text/html');
    return clean((d.querySelector('h1, h2') || {}).textContent);
  };
  const search = async (name) => {
    const words = norm(name).split(' '), first = words[0], last = words.at(-1);
    const sameFirst = h => norm(h.n).split(' ')[0].slice(0, 3) === first.slice(0, 3);
    // 1. by surname (most learners)
    let hit = (await results(name.split(' ').at(-1))).find(h => sameFirst(h) && norm(h.n).includes(last));
    if (hit) return hit.id;
    // 2. by first name: multi-part surnames, or a calendar/AssessApp name that is given + middle name
    const cands = (await results(name.split(' ')[0])).filter(sameFirst);
    hit = cands.find(h => norm(h.n).split(' ').includes(last));
    if (hit) return hit.id;
    for (const h of cands.slice(0, 6)) {
      const full = norm(await fullName(h.id)).split(' ');
      if (words.every(w => full.includes(w))) return h.id;
    }
    return null;
  };
  // contact page details table: "Mobile Phone:" and "Email:" (the primary email) rows.
  // Some contacts also carry a hidden "Locate USI" modal (#locateUSIModal) with its own "Email:" row holding only a
  // checkbox, and in the raw HTML it comes first, so skip it and take the first row that actually holds the value.
  const details = d => {
    const value = (label, re) => {
      for (const td of d ? [...d.querySelectorAll('td')] : []) {
        if (clean(td.textContent) !== label || td.closest('#locateUSIModal')) continue;
        const m = clean(td.nextElementSibling?.textContent).match(re);
        if (m) return m[0];
      }
      return '';
    };
    const mob = value('Mobile Phone:', /\S(.*\S)?/);
    const em = value('Email:', /[^\s@]+@[^\s@]+\.[^\s@]+/);
    return { ...(mob ? { mob } : {}), ...(em ? { em } : {}) };
  };
  // signed in? the contact search page redirects to the login page otherwise
  // (a redirect to the login site on app.axcelerate.com is cross-origin, so fetch either throws or ends elsewhere)
  let signedIn = false;
  try { const probe = await fetch('/management/management2/ContactsResults.cfm?search=zzzz', { credentials: 'include' }); signedIn = probe.ok && new URL(probe.url).hostname === location.hostname && !/\/auth\//.test(probe.url); } catch (e) {}
  if (!signedIn) throw new Error('Sign in to aXcelerate in this tab first.');

  const FULL = job.learners || {}, CONTACTS = job.contacts || {};
  const all = { ...CONTACTS, ...FULL };
  P.phase = 'learners'; P.total = Object.keys(all).length; P.done = 0;
  const out = { crawledAt: new Date().toISOString(), learners: {} };
  for (let [name, cid] of Object.entries(all)) {
    const full = Object.prototype.hasOwnProperty.call(FULL, name);
    const R = { cid };
    try {
      if (!cid) R.cid = cid = await search(name);
      if (cid && !full) {
        // contact details only: the contact page is server-rendered, so a plain fetch is enough
        const html = await fetch(CONTACT(cid), { credentials: 'include' }).then(r => r.text());
        Object.assign(R, details(new DOMParser().parseFromString(html, 'text/html')));
      }
      if (cid && full) {
        R.ax = {};
        const f = await frame(CONTACT(cid));
        const d = doc(f);
        Object.assign(R, details(d));
        const enrols = (d ? [...d.querySelectorAll('a[href*="rtoEnrolStatus.cfm"]')] : []).map(a => ({ u: a.getAttribute('href'), st: clean(a.closest('tr')?.innerText), q: (clean(a.textContent).match(/UEE\d{5}/) || [''])[0] })).filter(e => /In Progress|Completed/.test(e.st) && !/Cancelled/.test(e.st));
        f.remove();
        for (const e of enrols) {
          const g = await frame(e.u); await wait(700);
          const gd = doc(g);
          (gd ? [...gd.querySelectorAll('tr')] : []).filter(r => r.cells.length > 5).forEach(r => {
            const c = [...r.cells].map(x => clean(x.innerText)); const code = (c[0].match(/^(UEE\w{2}\d{4}|HLTAID\d+)/) || [])[1]; if (!code) return;
            const wb = c[1].replace(/Book Workshop\/Cancel Enrolment/g, '').replace(/Book \/ Cancel/g, '').trim();
            // keep every unit's status (a later/current qualification overrides a completed old one only if it is also final)
            const prev = R.ax[code], fin = s => /^(C|CT|RPL|RCC)$/.test(s);
            if (!prev || fin(c[5]) || !fin(prev.s)) R.ax[code] = { s: c[5], ...(wb ? { wb } : prev && prev.wb ? { wb: prev.wb } : {}), q: e.q };
          });
          g.remove();
        }
      }
      if (!cid) P.err.push(name + ': not found in aXcelerate');
    } catch (err) { P.err.push(name + ': ' + err); }
    out.learners[name] = R; P.done++;
  }
  P.phase = 'done';
  return out;
})();
