// Shared build logic for the UEE workshop checklist (browser + Node).
// Port of crawler/build-data.py and crawler/make-job.py. No learner data lives in this file:
// everything comes from the Firebase database at run time.
(function (root) {
  const BATCH_UNITS = {
    '1': ['UEEIC0047', 'UEEIC0041', 'UEEIC0038', 'UEEIC0039', 'UEEIC0043'],
    '2': ['UEERL0004', 'UEEIC0023', 'UEEIC0022', 'UEEIC0021', 'UEECD0045', 'UEEEC0060', 'UEEIC0037', 'UEEIC0004', 'UEECO0002', 'UEECD0035', 'UEEIC0048'],
    '3': ['UEEIC0029', 'UEEIC0030', 'UEEIC0031', 'UEEIC0037', 'UEERE0001', 'UEEIC0048', 'UEECD0043'],
    'PLC': ['UEEIC0013', 'UEEIC0015']
  };

  // all-caps lines in the calendar are notes ("REMINDERS EMAILED"), not learners (Python str.isupper())
  const isNote = n => { const s = n.replace(/ /g, ''); return /[A-Za-z]/.test(s) && s === s.toUpperCase(); };
  const fixer = aliases => n => (aliases && Object.prototype.hasOwnProperty.call(aliases, n) && !n.startsWith('_')) ? aliases[n] : n;

  // AssessApp job: {unitsFor: {"Correct Name": [units of every batch they booked]}}; `only` limits it to some names
  function makeAssessJob(cal, aliases, only) {
    const fix = fixer(aliases), units = {};
    for (const w of cal) {
      const batches = new Set([w.batch]); if (/PLC/i.test(w.title)) batches.add('PLC');
      for (const s of w.students) {
        if (isNote(s.n)) continue;
        const n = fix(s.n);
        if (only && !only.has(n)) continue;
        const set = units[n] || (units[n] = new Set());
        batches.forEach(b => (BATCH_UNITS[b] || []).forEach(u => set.add(u)));
      }
    }
    const unitsFor = {};
    Object.keys(units).forEach(n => { unitsFor[n] = [...units[n]].sort(); });
    return { unitsFor };
  }

  // raw = {cal, aa, ax, port, aliases}; aa = {crawledAt, learners:{name:{..., at}}, templates}
  function buildData(raw) {
    const fix = fixer(raw.aliases || {});
    const cal = JSON.parse(JSON.stringify(raw.cal || []));
    const aa = raw.aa || { learners: {}, templates: {} };
    const learners = {};
    for (const [name, L] of Object.entries(aa.learners || {})) {
      const key = fix(name), prev = learners[key];
      if (prev && prev.aa && prev.aa.length && !(L.aa && L.aa.length)) continue;   // keep the record that was actually found
      learners[key] = { ...L, n: key };
    }
    const templates = { ...(aa.templates || {}) };
    for (const [name, P] of Object.entries((raw.port && raw.port.learners) || {})) {
      const key = fix(name);
      if (learners[key]) { learners[key].port = P.port || []; learners[key].newCode = !!P.hasNew; }
    }
    for (const [name, A] of Object.entries((raw.ax && raw.ax.learners) || {})) {
      const key = fix(name);
      if (learners[key]) {
        learners[key].ax = A.ax || {}; learners[key].axid = A.cid;
        if (A.mob) learners[key].mob = A.mob;      // aXcelerate mobile phone
        if (A.em) learners[key].em = A.em;         // aXcelerate primary email
      }
    }
    const workshops = [], records = {};
    const clean = lst => {
      const out = [], seen = new Set();
      for (const s of lst) {
        if (isNote(s.n)) continue;
        const n = fix(s.n);
        if (seen.has(n)) continue;
        seen.add(n);
        out.push({ ...s, n, ...(n !== s.n ? { orig: s.n } : {}) });
      }
      return out;
    };
    for (const w of cal) {
      w.students = clean(w.students);
      w.cancelled = clean(w.cancelled);
      workshops.push(w);
      if (w.students.length) {
        const names = w.students.map(s => s.n);
        // oldest AssessApp read among this workshop's learners (partial updates refresh only some learners)
        const ats = names.map(n => learners[n] && learners[n].at).filter(Boolean).sort();
        records[String(w.id)] = { students: names, ...(ats.length ? { crawledAt: ats[0] } : {}) };
      }
    }
    const crawled = aa.crawledAt || '';
    const data = { generated: new Date().toISOString(), crawledAt: crawled, workshops, records, learners, templates };
    const missing = [...new Set(Object.values(records).flatMap(r => r.students).filter(n => !(learners[n] && learners[n].aa && learners[n].aa.length)))].sort();
    const renamed = [...new Set(workshops.flatMap(w => w.students.concat(w.cancelled)).filter(s => s.orig).map(s => s.orig + ' → ' + s.n))].sort();
    return { data, report: { workshops: workshops.length, rosters: Object.keys(records).length, learners: Object.keys(learners).length, missing, renamed } };
  }

  // fold a crawl into the stored raw: `partial` keeps learners that were not crawled this time
  function mergeLearners(prev, next, partial) {
    const at = next.crawledAt || new Date().toISOString();
    const learners = partial ? { ...((prev && prev.learners) || {}) } : {};
    for (const [n, L] of Object.entries(next.learners || {})) learners[n] = { ...L, at };
    const out = { crawledAt: at, learners };
    if (next.templates || (prev && prev.templates)) out.templates = { ...((prev && prev.templates) || {}), ...(next.templates || {}) };
    return out;
  }

  // aXcelerate: learners read for contact details only keep the unit results of an earlier Follow-up read
  function mergeAx(prev, next) {
    const at = next.crawledAt || new Date().toISOString();
    const learners = { ...((prev && prev.learners) || {}) };
    for (const [n, L] of Object.entries(next.learners || {})) {
      const old = learners[n] || {}, keep = {};
      if (!L.ax && old.ax) keep.ax = old.ax;
      if (!L.cid) ['cid', 'mob', 'em'].forEach(k => { if (old[k] != null) keep[k] = old[k]; });   // a failed lookup keeps what was known
      learners[n] = { ...L, ...keep, at };
    }
    return { crawledAt: at, learners };
  }

  const api = { BATCH_UNITS, isNote, makeAssessJob, buildData, mergeLearners, mergeAx };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.UEEBuild = api;
})(typeof self !== 'undefined' ? self : this);
