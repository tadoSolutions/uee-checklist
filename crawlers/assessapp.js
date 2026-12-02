// Runs inside a signed-in AssessApp tab (eim.assessapp.com), started by the "Update checklist" bookmarklet.
// Body of a function(job, P) that returns a promise.
//   job = { unitsFor: { "Correct Name": ["UEEIC0038", ...] }, noew: ["Name", ...] }
//   noew = learners transferred in aXcelerate who have no UEE31225 enrolment in AssessApp yet.
// Returns { crawledAt, learners, templates, porting: { learners } }:
//   learners[name] = {n, aa:[memberIds], label, match, o:{UNIT:outcome}, u:{UNIT:[{c,t,s,n,act,p}]}}
//   porting.learners[name] = {hasNew, nOld, nNew, port:[...]} (UEE31220 -> UEE31225 transition)
const __crawl = async (JOB, P) => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const getDoc = async (u, stream = true) => {
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch(u, { headers: { Accept: stream ? 'text/vnd.turbo-stream.html' : 'text/html' } });
        if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 2000 * (i + 1))); continue; }
        if (!r.ok) return null;
        const t = await r.text();
        return new DOMParser().parseFromString(stream ? t.replace(/<\/?template>/g, '') : t, 'text/html');
      } catch (e) { await new Promise(s => setTimeout(s, 1500)); }
    }
    P.err.push('fetch failed ' + u.split('?')[0]); return null;
  };
  const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); P.done++; } })); };
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  const lev = (a, b) => { const m = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { let p = m[0]; m[0] = i; for (let j = 1; j <= b.length; j++) { const t = m[j]; m[j] = Math.min(m[j] + 1, m[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } } return m[b.length]; };
  const firstOk = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b.slice(0, 3)) && b.startsWith(a.slice(0, 3))));
  const RANK = { 'Satisfactory Approved': 7, 'Satisfactory Review': 6, 'Satisfactory': 6, 'Submitted': 5, 'Not Satisfactory Review': 4, 'Not Satisfactory Approved': 3, 'Not Satisfactory': 3, 'In Progress': 2, 'Not Started': 1 };
  const rank = s => RANK[s] || (/^Satisf/.test(s) ? 6 : /Submit|Await|Pending/i.test(s) ? 5 : /Not Satisf/.test(s) ? 3 : /Progress/.test(s) ? 2 : 1);
  const names = Object.keys(JOB.unitsFor);
  const ALL_UNITS = [...new Set(Object.values(JOB.unitsFor).flat())];
  const UNIT_RE = new RegExp('^(' + ALL_UNITS.join('|') + ')_(\\w+)\\s*-\\s*(.*)$');
  const isTaskAssessment = t => !/question|q\s*&?\s*a\b|third party/i.test(t);
  const unitDone = o => /^(Competent|Credit Transfer|Recognition|RPL)/i.test(o || '');

  const parseSection = d => {
    const fields = [...d.querySelectorAll('[id^=activity-field-id-]')];
    let mark = '', resp = 0, tot = 0, hasMark = false;
    fields.forEach(f => {
      const label = clean(f.textContent).slice(0, 60);
      if (/^assessor mark/i.test(label)) { hasMark = true; const c = f.querySelector('input[type=radio][checked]'); mark = c ? (c.value === '2' ? 'S' : c.value === '3' ? 'NS' : '') : ''; return; }
      if (/^(assessor|benchmark)/i.test(label)) return;
      const hasInput = f.querySelector('input:not([type=hidden]), textarea, [id^=field--], [class*=designer__field__table]');
      if (!hasInput && !/Required field|Submitted Response/.test(f.textContent)) return;
      tot++;
      const answered = /Submitted Response/.test(f.textContent) || f.querySelector('[id^=field__attachment]') ||
        [...f.querySelectorAll('input[type=text], input[type=number], textarea')].some(i => (i.getAttribute('value') || i.textContent || '').trim());
      if (answered) resp++;
    });
    return { m: mark, r: [resp, tot], task: hasMark || tot > 0 };
  };
  const parseObs = d => (d ? [...d.querySelectorAll('table')] : []).map(tb => { const cb = [...tb.querySelectorAll('input[type=checkbox]')]; return [cb.filter(x => x.hasAttribute('checked')).length, cb.length]; });
  const discover = async act => {
    const parts = []; let obs = null; let sec = 'information';
    for (let i = 0; i < 40; i++) {
      const d = await getDoc(`/activities/${act}/sections/${sec}.turbo_stream`);
      if (!d) break;
      if (!/^(information|outcome_fields)$/.test(sec)) {
        const prog = [...d.querySelectorAll('*')].find(e => e.children.length === 0 && /^\d+\/\d+$/.test(e.textContent.trim()));
        const nm = prog ? clean(prog.nextElementSibling?.textContent || prog.parentElement?.nextElementSibling?.textContent || '') : '';
        if (/observation|checklist/i.test(nm)) obs = sec;
        else if (!/^resources$/i.test(nm) && parseSection(d).task) parts.push({ id: sec, nm: nm.replace(/\s*\d+\s*of\s*\d+\s*$/, '') });
      }
      const nb = d.getElementById('section-navigator__next-btn');
      const u = nb ? decodeURIComponent(nb.getAttribute('data-url') || nb.getAttribute('href') || '') : '';
      const m = [...u.matchAll(/sections\/(\w+)/g)].pop();
      if (!m || m[1] === sec) break;
      sec = m[1];
    }
    return { parts, obs };
  };
  const searchMembers = async term => {
    const d = await getDoc('/members.turbo_stream?search=' + encodeURIComponent(term));
    const out = {};
    (d ? [...d.querySelectorAll('tbody tr')] : []).forEach(tr => {
      const a = tr.querySelector('a[href^="/members/"]'); if (!a) return;
      const id = a.getAttribute('href').split('?')[0].split('/')[2];
      if (!/^\d+$/.test(id) || !/Learner/.test(tr.textContent)) return;
      out[id] = clean([...tr.querySelectorAll('a[href^="/members/' + id + '"]')].map(x => x.textContent).join(' '));
    });
    return out;
  };

  const out = { crawledAt: new Date().toISOString(), learners: {}, templates: {} };

  // 1. learners: surname search (includes inactive accounts); first name may be a short form;
  //    if nothing matches, search the first name and accept a surname within 2 letters (calendar typos)
  P.phase = 'learners'; P.total = names.length; P.done = 0;
  const learners = [];
  await pool(names, 3, async name => {
    const w = norm(name).split(' '), first = w[0], last = w[w.length - 1];
    let hits = {}, match = 'exact';
    const res = await searchMembers(last);
    for (const [id, full] of Object.entries(res)) { const n = norm(full.replace(/\(.*?\)/g, '')).split(' '); if (n.includes(last) && firstOk(n[0], first)) hits[id] = full; }
    if (!Object.keys(hits).length) {
      const res2 = await searchMembers(first);
      for (const [id, full] of Object.entries(res2)) { const n = norm(full.replace(/\(.*?\)/g, '')).split(' '); if (firstOk(n[0], first) && lev(n[n.length - 1], last) <= 2) { hits[id] = full; match = 'fuzzy'; } }
    }
    learners.push({ name, ids: Object.keys(hits), labels: Object.values(hits), match: Object.keys(hits).length ? match : 'none' });
  });

  // 2. activity records (100 per page; RPL pathways skipped) + unit outcomes
  P.phase = 'records'; P.total = learners.length; P.done = 0;
  await pool(learners, 4, async L => {
    L.rows = []; L.o = {};
    const want = JOB.unitsFor[L.name];
    for (const id of L.ids) {
      for (let page = 1; page < 10; page++) {
        const d = await getDoc(`/members/${id}/records.turbo_stream` + (page > 1 ? '?page=' + page : ''));
        const rows = d ? [...d.querySelectorAll('tbody tr')] : [];
        rows.forEach(tr => {
          const c = [...tr.cells];
          const a = c[0] && c[0].querySelector('a[href*="/activities/"]');
          const title = clean(a ? a.textContent : c[0] && c[0].textContent);
          const m = title.match(UNIT_RE); if (!m || /^RPL/i.test(m[2]) || !want.includes(m[1])) return;
          L.rows.push({ unit: m[1], code: m[2], title: m[3].replace(/\s*(\[|UEE\w{2}\d{4}).*$/, '').replace(/^Assessment\s*/, 'A'),
                        status: clean(c[1].textContent), qc: clean(c[2].textContent), act: a ? a.getAttribute('href').split('/')[2] : null });
        });
        if (rows.length < 100) break;
      }
      const od = await getDoc(`/members/${id}/outcome_summary`, false);
      const tb = od && od.querySelector('main table');
      (tb ? [...tb.querySelectorAll('tbody tr')] : []).forEach(tr => {
        const c = [...tr.cells].map(x => clean(x.textContent));
        const unit = (c[0] || '').split(' ')[0];
        if (!want.includes(unit) || !c[1]) return;
        const check = c[c.length - 1] || '';
        if (!L.o[unit] || unitDone(c[1])) L.o[unit] = c[1] + (/^(Approved|Review|Rejected)$/i.test(check) ? ' ' + check : '');
      });
    }
  });

  // 3. best attempt per assessment
  const tasks = [];
  for (const L of learners) {
    const by = {};
    L.rows.forEach(r => { (by[r.unit + '_' + r.code] = by[r.unit + '_' + r.code] || []).push(r); });
    const S = { n: L.name, aa: L.ids, label: ((L.labels[0] || '').match(/\((.*?)\)/) || ['', ''])[1], match: L.match, o: L.o, u: {} };
    for (const [key, list] of Object.entries(by)) {
      list.sort((a, b) => rank(b.status + (b.qc ? ' ' + b.qc : '')) - rank(a.status + (a.qc ? ' ' + a.qc : '')));
      const best = list[0];
      const A = { c: best.code, t: best.title, s: best.status + (best.qc ? ' ' + best.qc : ''), n: list.length, act: best.act };
      (S.u[best.unit] = S.u[best.unit] || []).push(A);
      if (isTaskAssessment(best.title) && best.act) tasks.push({ key, unit: best.unit, A, L });
    }
    for (const u in S.u) S.u[u].sort((a, b) => a.c.localeCompare(b.c, undefined, { numeric: true }));
    out.learners[L.name] = S;
  }

  // 4. structure of each practical/project (once per assessment)
  P.phase = 'structure';
  const keys = [...new Set(tasks.map(t => t.key))];
  P.total = keys.length; P.done = 0;
  await pool(keys, 3, async key => { out.templates[key] = await discover(tasks.find(t => t.key === key).A.act); });

  // 5. per-part results, only where they still matter
  P.phase = 'parts';
  const live = tasks.filter(t => /^(In Progress|Submitted|Not Satisf)/i.test(t.A.s) && !unitDone(t.L.o[t.unit]));
  P.total = live.length; P.done = 0;
  await pool(live, 4, async ({ key, A }) => {
    const T = out.templates[key];
    if (!T) return;
    A.p = [];
    for (const part of T.parts) { const d = await getDoc(`/activities/${A.act}/sections/${part.id}.turbo_stream`); const r = d ? parseSection(d) : { m: '', r: [0, 0] }; A.p.push({ m: r.m, r: r.r }); }
    if (T.obs) parseObs(await getDoc(`/activities/${A.act}/sections/${T.obs}.turbo_stream`)).forEach((k, i) => { if (A.p[i]) A.p[i].k = k; });
  });
  return out;
};

// UEE31220 -> UEE31225 transition (was 4-porting.js). For each learner with both enrolments (any of their accounts),
// reads each enrolment's records separately and lists old-code assessments with unfinished answers (In Progress /
// Submitted / Not Satisfactory) whose new-code copy is Not Started or missing. Old-code Satisfactory results stand.
const __porting = async (M, NOEW, P) => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const get = async u => { for (let i = 0; i < 3; i++) { try { const r = await fetch(u, { headers: { Accept: 'text/vnd.turbo-stream.html' } }); if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 2000)); continue; } const t = await r.text(); return new DOMParser().parseFromString(t.replace(/<\/?template>/g, ''), 'text/html'); } catch (e) { await new Promise(s => setTimeout(s, 1500)); } } return null; };
  const ANS = s => /^(In Progress|Submitted|Satisf|Not Satisf|Awaiting)/i.test(s);
  const RANK = s => /^Satisfactory Approved/.test(s) ? 7 : /^Satisf/.test(s) ? 6 : /Submit/.test(s) ? 5 : /^Not Satisf/.test(s) ? 3 : /Progress/.test(s) ? 2 : 1;
  const OUT = {};
  P.phase = 'porting: enrolments'; const ids = Object.keys(M); P.total = ids.length; P.done = 0;
  const intakes = {}; let i = 0;
  await Promise.all(Array.from({ length: 5 }, async () => { while (i < ids.length) { const id = ids[i++]; const d = await get('/members/' + id + '/intakes.turbo_stream');
    intakes[id] = d ? [...d.querySelectorAll('tbody tr')].map(tr => { const x = clean(tr.textContent); const h = [...tr.querySelectorAll('a')].map(a => a.getAttribute('href') || '').find(h => /\/intakes\/\d+/.test(h)) || ''; return { code: (x.match(/UEE\d{5}/) || [''])[0], intake: (h.match(/intakes\/(\d+)/) || [])[1] }; }) : []; P.done++; } }));
  const people = {}; for (const [id, list] of Object.entries(intakes)) { const n = M[id]; (people[n] = people[n] || []).push(...list.map(x => ({ ...x, aid: id }))); }
  const targets = Object.entries(people).filter(([n, l]) => (l.some(x => x.code === 'UEE31220') && l.some(x => x.code === 'UEE31225')) || NOEW.has(n));
  P.phase = 'porting: records'; P.total = targets.length; P.done = 0;
  const recs = async (aid, intake) => { const out = {}; for (let p = 1; p < 6; p++) { const d = await get(`/members/${aid}/records.turbo_stream?filters%5Bintake_id%5D=${intake}` + (p > 1 ? '&page=' + p : '')); const rows = d ? [...d.querySelectorAll('tbody tr')] : [];
    rows.forEach(tr => { const c = [...tr.cells].map(x => clean(x.textContent)); const a = tr.querySelector('a[href*="/activities/"]'); const title = clean(a ? a.textContent : c[0]); const m = title.match(/^(UEE\w{2}\d{4})_(\w+)\s*-\s*(.*?)(\s*\[|$)/); if (!m || /^RPL/i.test(m[2]) || /third party/i.test(m[3])) return;
      const k = m[1] + '_' + m[2]; const s = c[1] + (c[2] ? ' ' + c[2] : ''); const act = a ? a.getAttribute('href').split('/')[2] : null; if (!out[k] || RANK(s) > RANK(out[k].s)) out[k] = { u: m[1], c: m[2], t: m[3].replace(/^Assessment\s*/, 'A'), s, act }; }); if (rows.length < 100) break; } return out; };
  for (const [n, l] of targets) { try {
    const olds = l.filter(x => x.code === 'UEE31220'), news = l.filter(x => x.code === 'UEE31225');
    const O = {}, N = {}; for (const x of olds) Object.assign(O, await recs(x.aid, x.intake)); for (const x of news) Object.assign(N, await recs(x.aid, x.intake));
    const port = []; for (const [k, o] of Object.entries(O)) { if (!ANS(o.s) || /^Satisf/i.test(o.s)) continue; const nw = N[k]; if (nw && ANS(nw.s)) continue;
      port.push({ u: o.u, c: o.c, t: o.t, old: o.s, oldAct: o.act, newAct: nw ? nw.act : null, newS: nw ? nw.s : (news.length ? 'not in new code' : 'no new-code enrolment') }); }
    OUT[n] = { hasNew: news.length > 0, nOld: Object.keys(O).length, nNew: Object.keys(N).length, port };
  } catch (e) { P.err.push(n + ': ' + e); } P.done++; }
  // learners with only one code are not ported: record that so old entries are cleared
  for (const n of Object.keys(people)) if (!OUT[n]) OUT[n] = { hasNew: people[n].some(x => x.code === 'UEE31225'), nOld: 0, nNew: 0, port: [] };
  return OUT;
};

return (async () => {
  if (!/assessapp\.com$/.test(location.hostname)) throw new Error('Open AssessApp (eim.assessapp.com) and click the bookmark there.');
  const probe = await fetch('/members.turbo_stream?search=zzzz', { headers: { Accept: 'text/vnd.turbo-stream.html' } });
  if (!probe.ok || /sign_in|login/i.test(probe.url)) throw new Error('Sign in to AssessApp in this tab first.');
  const res = await __crawl(job, P);
  const M = {};
  for (const [n, L] of Object.entries(res.learners)) for (const id of (L.aa || [])) M[id] = n;
  res.porting = { crawledAt: new Date().toISOString(), learners: await __porting(M, new Set(job.noew || []), P) };
  P.phase = 'done';
  return res;
})();
