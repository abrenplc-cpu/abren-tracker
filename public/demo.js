// Demo mode: in-browser sample data so the app can be previewed outside Telegram.
// Not used when the app is opened from Telegram.
(function () {
  let asStaff = /[?&]as=staff/.test(location.search);
  const users = [
    { id: 1, name: 'Bereketeab Fentaw', username: 'bereketeab', role: 'partner' },
    { id: 2, name: 'Matyos Tamire', username: 'matyos', role: 'partner' },
    { id: 3, name: 'Amenti Gelana', username: 'amenti', role: 'partner' },
    { id: 4, name: 'Dawit (site supervisor)', username: 'dawit_site', role: 'staff' },
    { id: 5, name: 'Samuel', username: 'sami_e', role: 'pending' },
  ];
  let meId = asStaff ? 4 : 1;
  const projects = [
    { id: 1, name: 'Yon Pictures studio fit-out', client: 'Yon Pictures', contract_value: 1250000, budget: 1000000, start_date: '2026-12-01', end_date: '2026-12-22', progress: 0, status: 'active' },
    { id: 2, name: 'Macro PLC interior design', client: 'Macro PLC', contract_value: 194000, budget: 110000, start_date: '2026-12-03', end_date: '2027-01-28', progress: 0, status: 'active' },
    { id: 3, name: 'Office feature cabinet', client: 'Eng. Abinet', contract_value: 98900, budget: 70000, start_date: '2026-11-10', end_date: '2026-11-30', progress: 0, status: 'active' },
  ];
  let tid = 1;
  const T = (project_id, title, start_date, end_date, progress, assignee) => ({ id: tid++, project_id, title, start_date, end_date, progress, assignee });
  const tasks = [
    T(1, 'Strip-out and demolition', '2026-12-01', '2026-12-03', 100, 'Dawit'),
    T(1, 'Gypsum ceiling', '2026-12-02', '2026-12-09', 60, 'Dawit'),
    T(1, 'Electrical and lighting', '2026-12-05', '2026-12-16', 25, 'Electrician'),
    T(1, 'Wall board and painting', '2026-12-07', '2026-12-14', 20, 'Dawit'),
    T(1, 'Joinery installation', '2026-12-12', '2026-12-19', 0, 'Workshop'),
    T(1, 'Cleaning and handover', '2026-12-20', '2026-12-22', 0, 'Dawit'),
    T(2, 'Concept design', '2026-12-03', '2026-12-17', 20, 'Bereketeab'),
    T(2, '3D visualisation', '2026-12-18', '2027-01-07', 0, 'Amenti'),
    T(2, 'Working drawings', '2027-01-08', '2027-01-28', 0, 'Bereketeab'),
    T(3, 'Fabrication', '2026-11-10', '2026-11-24', 100, 'Workshop'),
    T(3, 'Installation', '2026-11-25', '2026-11-30', 60, 'Dawit'),
  ];
  let eid = 1;
  const E = (project_id, category, amount, date, vendor, note, created_by, receipt) => ({ id: eid++, project_id, category, amount, date, vendor, note, created_by, receipt: receipt ? 'r' : null });
  const expenses = [
    E(1, 'Materials', 148000, '2026-12-02', 'Merkato gypsum supplier', '120 gypsum boards, studs, tracks', 4, 1),
    E(1, 'Labour', 42000, '2026-12-03', 'Demolition crew', '3 days, 6 workers', 4, 1),
    E(1, 'Transport', 6500, '2026-12-02', 'Isuzu truck', 'Gypsum delivery', 4, 1),
    E(1, 'Lighting & electrical', 96000, '2026-12-02', 'Light House PLC', 'Twin downlights, LED strip, drivers', 2, 1),
    E(1, 'Materials', 58000, '2026-12-01', 'Paint shop Kazanchis', 'Primer and emulsion', 2, 1),
    E(1, 'Subcontractor', 29500, '2026-12-02', 'Electrician', 'First fix advance', 1, 0),
    E(2, 'Other', 9000, '2026-12-02', 'Site survey', 'Measurement and photos', 1, 0),
    E(3, 'Materials', 51000, '2026-11-12', 'MDF and veneer', 'Cabinet boards', 2, 1),
    E(3, 'Labour', 24000, '2026-11-24', 'Workshop', 'Fabrication', 2, 1),
    E(3, 'Transport', 7000, '2026-11-26', 'Pickup', 'Delivery to site', 4, 1),
    E(null, 'Rent', 45000, '2026-12-01', 'Jhon Building', 'December office rent', 2, 1),
    E(null, 'Salary', 120000, '2026-11-30', 'Staff payroll', 'November', 2, 0),
    E(null, 'Utilities', 3200, '2026-12-01', 'EEU', 'Electricity', 2, 1),
  ];
  const isP = () => users.find(u => u.id === meId).role === 'partner';
  function syncProgress(pid) { const t = tasks.filter(x => x.project_id === pid); if (t.length) projects.find(p => p.id === pid).progress = Math.round(t.reduce((a, x) => a + x.progress, 0) / t.length); }
  projects.forEach(p => syncProgress(p.id));
  function metrics(p) {
    const spent = expenses.filter(e => e.project_id === p.id).reduce((a, e) => a + e.amount, 0);
    const expectedProfit = p.contract_value - p.budget;
    const forecastCost = spent + p.budget * (1 - Math.min(100, Math.max(0, p.progress)) / 100);
    const forecastProfit = p.contract_value - forecastCost;
    let rag = 'green';
    if (forecastProfit < 0) rag = 'red';
    else if (expectedProfit > 0) { const g = (expectedProfit - forecastProfit) / expectedProfit; rag = g <= 0 ? 'green' : g <= 0.25 ? 'yellow' : 'red'; }
    else if (forecastProfit < expectedProfit) rag = 'red';
    let timeUsed = null, late = false;
    if (p.start_date && p.end_date) { const s = Date.parse(p.start_date), e = Date.parse(p.end_date), n = Date.now(); if (e > s) timeUsed = Math.min(1, Math.max(0, (n - s) / (e - s))); late = p.status !== 'done' && n > e; }
    return { spent, expectedProfit, forecastCost, forecastProfit, rag, budgetUsed: p.budget ? spent / p.budget : 0, timeUsed, late, margin: p.contract_value ? forecastProfit / p.contract_value : 0 };
  }
  const out = p => isP() ? { ...p, ...metrics(p) } : (({ id, name, client, start_date, end_date, progress, status }) => ({ id, name, client, start_date, end_date, progress, status, ...(m => ({ timeUsed: m.timeUsed, late: m.late }))(metrics(p)) }))(p);
  function exq({ project, abren, limit } = {}) {
    let l = expenses.slice();
    if (project) l = l.filter(e => e.project_id === project);
    if (abren) l = l.filter(e => e.project_id === null);
    if (!isP()) l = l.filter(e => e.created_by === meId);
    l.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    return l.slice(0, limit || 500).map(e => ({ ...e, by_name: users.find(u => u.id === e.created_by).name, project_name: (projects.find(p => p.id === e.project_id) || {}).name || null }));
  }
  const receipts = {};
  function fakeReceipt(e) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420"><rect width="300" height="420" fill="#fbfaf6"/><text x="150" y="44" font-family="monospace" font-size="17" text-anchor="middle" font-weight="bold">${(e.vendor || 'RECEIPT').replace(/[<&]/g, '')}</text><text x="150" y="68" font-family="monospace" font-size="12" text-anchor="middle">Addis Ababa · TIN 0012345678</text><line x1="20" y1="90" x2="280" y2="90" stroke="#999" stroke-dasharray="4"/><text x="20" y="120" font-family="monospace" font-size="13">${e.date}</text><text x="20" y="150" font-family="monospace" font-size="13">${(e.note || e.category).slice(0, 30).replace(/[<&]/g, '')}</text><line x1="20" y1="300" x2="280" y2="300" stroke="#999" stroke-dasharray="4"/><text x="20" y="335" font-family="monospace" font-size="16" font-weight="bold">TOTAL</text><text x="280" y="335" font-family="monospace" font-size="16" font-weight="bold" text-anchor="end">Br ${e.amount.toLocaleString('en-US')}</text><text x="150" y="390" font-family="monospace" font-size="11" text-anchor="middle">Thank you</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  const wait = v => new Promise(r => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 80));
  window.Mock = {
    as: r => { meId = r === 'staff' ? 4 : 1; },
    receipt: async id => { const e = expenses.find(x => x.id == id); return receipts[id] || fakeReceipt(e); },
    async handle(path, opt = {}) {
      const m = (opt.method || 'GET').toUpperCase(), body = opt.json || {};
      const [p, q] = path.split('?'); const parts = p.split('/').filter(Boolean); const id = Number(parts[1]);
      if (p === '/me') return wait(users.find(u => u.id === meId));
      if (p === '/dashboard') {
        const ps = projects.map(out), r = { projects: ps, recent: exq({ limit: 8 }) };
        if (isP()) {
          const month = new Date().toISOString().slice(0, 7);
          r.overheadMonth = expenses.filter(e => e.project_id === null && e.date.slice(0, 7) === month).reduce((a, e) => a + e.amount, 0);
          r.overheadTotal = expenses.filter(e => e.project_id === null).reduce((a, e) => a + e.amount, 0);
          r.totals = { contract: ps.reduce((a, x) => a + x.contract_value, 0), spent: ps.reduce((a, x) => a + x.spent, 0), expectedProfit: ps.reduce((a, x) => a + x.expectedProfit, 0), forecastProfit: ps.reduce((a, x) => a + x.forecastProfit, 0) };
        }
        return wait(r);
      }
      if (parts[0] === 'projects') {
        if (m === 'GET') {
          const pr = projects.find(x => x.id === id); if (!pr) throw new Error('Not found');
          const cats = {}; expenses.filter(e => e.project_id === id).forEach(e => cats[e.category] = (cats[e.category] || 0) + e.amount);
          return wait({ project: out(pr), tasks: tasks.filter(t => t.project_id === id).sort((a, b) => (a.start_date || '').localeCompare(b.start_date || '')), byCategory: isP() ? Object.entries(cats).map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total) : [], expenses: exq({ project: id }) });
        }
        const n = v => Number(v) || 0;
        if (m === 'POST') { const np = { id: Math.max(0, ...projects.map(x => x.id)) + 1, ...body, contract_value: n(body.contract_value), budget: n(body.budget), progress: n(body.progress) }; projects.push(np); return wait({ id: np.id }); }
        if (m === 'PUT') { const pr = projects.find(x => x.id === id); Object.assign(pr, body, { contract_value: n(body.contract_value), budget: n(body.budget), progress: n(body.progress) }); return wait({ ok: true }); }
        if (m === 'DELETE') { projects.splice(projects.findIndex(x => x.id === id), 1); return wait({ ok: true }); }
      }
      if (parts[0] === 'tasks') {
        if (m === 'POST') { const t = T(Number(body.project_id), body.title, body.start_date, body.end_date, Number(body.progress) || 0, body.assignee); tasks.push(t); syncProgress(t.project_id); return wait({ id: t.id }); }
        const t = tasks.find(x => x.id === id);
        if (m === 'PUT') { Object.assign(t, isP() ? body : { progress: body.progress }); syncProgress(t.project_id); return wait({ ok: true }); }
        if (m === 'DELETE') { tasks.splice(tasks.indexOf(t), 1); syncProgress(t.project_id); return wait({ ok: true }); }
      }
      if (parts[0] === 'expenses') {
        if (m === 'GET') { const pr = new URLSearchParams(q || '').get('project'); return wait(exq({ project: pr && pr !== 'abren' ? Number(pr) : null, abren: pr === 'abren' })); }
        if (m === 'POST') {
          const f = opt.body, pid = f.get('project_id');
          const e = E(pid === 'abren' ? null : Number(pid), f.get('category'), Number(f.get('amount')), f.get('date'), f.get('vendor'), f.get('note'), meId, !!f.get('receipt'));
          expenses.push(e); if (f.get('receipt')) receipts[e.id] = URL.createObjectURL(f.get('receipt'));
          return wait({ id: e.id });
        }
        if (m === 'DELETE') { expenses.splice(expenses.findIndex(x => x.id === id), 1); return wait({ ok: true }); }
      }
      if (parts[0] === 'users') {
        if (m === 'GET') return wait(users);
        if (m === 'PUT') { users.find(u => u.id === id).role = body.role; return wait({ ok: true }); }
      }
      throw new Error('Not available in demo');
    },
  };
})();
