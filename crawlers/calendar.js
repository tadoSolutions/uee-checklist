// Runs inside a signed-in SharePoint tab (eimtrainingptyltd.sharepoint.com), started by the "Update checklist" bookmarklet.
// Body of a function(job, P) that returns a promise. Reads the whole UEE Student Booking Calendar list via SharePoint REST,
// keeps Caesar's BATCH/PLC events and parses rosters + cancellations. Returns the workshop list (+ times) and
// Caesar's Internationals days.
return (async () => {
  const TRAINER = /caesar|tado/i;
  const base = "/programs_and_courses/electrotechnology/_api/web/lists/getbytitle('UEE Student Booking Calendar')";
  const H = { headers: { Accept: 'application/json;odata=nometadata' }, credentials: 'include' };
  P.phase = 'reading the calendar';
  let url = base + "/items?$top=500&$orderby=EventDate asc&$select=Id,Title,EventDate,EndDate,Location,Description,fAllDayEvent";
  let all = [];
  while (url) {
    const res = await fetch(url, H);
    if (!res.ok) throw new Error('SharePoint answered ' + res.status + (res.status === 401 || res.status === 403 ? ' (sign in to SharePoint in this tab)' : ''));
    const r = await res.json();
    all = all.concat(r.value); P.done = all.length;
    url = r['odata.nextLink'] || null;
  }
  const txt = html => { const d = new DOMParser().parseFromString(html || '', 'text/html'); d.querySelectorAll('style,script').forEach(e => e.remove()); d.querySelectorAll('br,p,div,li').forEach(e => e.append('\n')); return d.body.textContent.replace(/​/g, '').replace(/[ \t ]+/g, ' '); };
  const local = iso => new Date(new Date(iso).getTime() + 10 * 3600e3).toISOString().slice(0, 10);   // Brisbane, UTC+10
  const hm = iso => new Date(new Date(iso).getTime() + 10 * 3600e3).toISOString().slice(11, 16);
  // all-day items are stored as UTC midnight..23:59, i.e. they have no Brisbane date shift
  const day = (i, iso) => i.fAllDayEvent ? iso.slice(0, 10) : local(iso);
  const parseLine = l => {
    l = l.replace(/^\s*\d+\s*[.)]\s*/, '').trim();
    if (/^[A-Z\s\-]+$/.test(l) && l.length > 3) return null;   // ALL-CAPS notes, not names
    const m = l.match(/^([A-Z][A-Za-z'’\-]+(?:\s+(?:[A-Z][A-Za-z'’\-]+|de|van|von|du|dos)){1,3})/);
    if (!m) return null;
    const n = m[1].replace(/\s+(FFS|CB|HLSP|TCM|UC|DIP|ED|SB|EP)$/, '').trim();
    const q = [...new Set((l.match(/\b(FFS|CB|HLSP|TCM|UC|DIP)\b/g) || []))].join(' ');
    return { n, q };
  };
  P.phase = 'parsing rosters';
  const WS = all.filter(i => TRAINER.test(i.Title) && /batch|plc/i.test(i.Title)).map(i => {
    const t = i.Title.toUpperCase();
    const batch = /PLC/.test(t) && !/BATCH/.test(t) ? 'PLC' : (t.match(/BATCH\s*(\d)/) || [, 'PLC'])[1];
    const kind = /PRAC/.test(t) ? 'Prac' : /T\s*[+&]\s*P/.test(t) ? 'T+P' : /ONLINE/.test(t) ? 'Online' : /BLOCK/.test(t) ? 'Block' : '';
    const lines = txt(i.Description).split('\n').map(s => s.trim()).filter(Boolean);
    const students = [], cancelled = []; let mode = 'in';
    for (const l of lines) {
      if (/^waitlist/i.test(l)) { mode = 'wait'; continue; }
      if (/^cancel/i.test(l)) { mode = 'cancel'; continue; }
      if (/^(in-class|·|important|please|should|propos|dates?:|time:|location:|online plc)/i.test(l) || l.length > 70) { if (mode !== 'in' || students.length) mode = 'done'; continue; }
      if (mode === 'done' || mode === 'wait') continue;
      const p = parseLine(l); if (!p) continue;
      (mode === 'cancel' ? cancelled : students).push(p);
    }
    return { id: i.Id, title: i.Title.trim(), batch, kind, start: day(i, i.EventDate), end: day(i, i.EndDate), ...(i.fAllDayEvent ? { allDay: true } : { t0: hm(i.EventDate), t1: hm(i.EndDate) }), loc: (i.Location || '').trim().replace(/^ONLINE$/, 'Online'), students, cancelled };
  });
  // Caesar's "Internationals - Caesar" days (UEE training for international cohorts), for the Outlook calendar
  const INTL = all.filter(i => TRAINER.test(i.Title) && /international/i.test(i.Title) && !/study break|holiday/i.test(i.Title))
    .map(i => ({ id: i.Id, title: i.Title.trim(), start: day(i, i.EventDate), end: day(i, i.EndDate), loc: (i.Location || '').trim() }));
  P.phase = 'done'; P.total = WS.length; P.done = WS.length;
  return { crawledAt: new Date().toISOString(), workshops: WS, intl: INTL };
})();
