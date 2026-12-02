// Abren Tracker v2: Telegram Mini App server
// One process: web app + API + SQLite database + receipt storage + Telegram bot + scheduler.
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { DatabaseSync } = require('node:sqlite');

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean).map(Number);
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || '';
const APP_URL = process.env.APP_URL || '';
const MINI_APP_LINK = process.env.MINI_APP_LINK || '';
const DEV_USER_ID = process.env.DEV_USER_ID ? Number(process.env.DEV_USER_ID) : null; // local testing only
const AI_KEY = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
const TZ_OFFSET_H = 3; // Addis Ababa

const RECEIPT_DIR = path.join(DATA_DIR, 'receipts');
fs.mkdirSync(RECEIPT_DIR, { recursive: true });

// ---------- time helpers (Addis time) ----------
const local = (d = new Date()) => new Date(d.getTime() + TZ_OFFSET_H * 3600e3);
const today = () => local().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const nowIso = () => new Date().toISOString();
const br = n => 'Br ' + Math.round(n || 0).toLocaleString('en-US');

// ---------- database ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'abren.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT,
  role TEXT NOT NULL DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, client TEXT,
  contract_value REAL NOT NULL DEFAULT 0, budget REAL NOT NULL DEFAULT 0, start_date TEXT, end_date TEXT,
  progress INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', last_rag TEXT,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL,
  start_date TEXT, end_date TEXT, progress INTEGER NOT NULL DEFAULT 0, assignee TEXT,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE, category TEXT NOT NULL, amount REAL NOT NULL,
  date TEXT NOT NULL, vendor TEXT, note TEXT, receipt TEXT, created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS banks (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, account TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS bank_txns (id INTEGER PRIMARY KEY AUTOINCREMENT, bank_id INTEGER NOT NULL REFERENCES banks(id),
  amount REAL NOT NULL, kind TEXT NOT NULL, ref_id INTEGER, note TEXT, date TEXT NOT NULL, created_by INTEGER,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS cash_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
  amount REAL NOT NULL, bank_id INTEGER REFERENCES banks(id), request_id INTEGER, note TEXT, date TEXT NOT NULL,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, payee TEXT NOT NULL, amount REAL NOT NULL,
  category TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'pending', source TEXT, bank_id INTEGER,
  approved_by INTEGER, approved_at TEXT, due_at TEXT, r24 INTEGER DEFAULT 0, r36 INTEGER DEFAULT 0, r48 INTEGER DEFAULT 0,
  receipt_at TEXT, expense_id INTEGER, ai_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS payees (name TEXT PRIMARY KEY COLLATE NOCASE, uses INTEGER DEFAULT 1, last_used TEXT);
CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  client TEXT, title TEXT NOT NULL, amount REAL NOT NULL, due_date TEXT, created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount REAL NOT NULL, bank_id INTEGER REFERENCES banks(id), date TEXT NOT NULL, created_by INTEGER);
CREATE TABLE IF NOT EXISTS employees (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT, gross REAL NOT NULL,
  user_id INTEGER, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS payroll_runs (month TEXT PRIMARY KEY, gross REAL, tax REAL, pension_emp REAL, pension_er REAL,
  net REAL, total REAL, bank_id INTEGER, paid_at TEXT, paid_by INTEGER, on_time INTEGER);
CREATE TABLE IF NOT EXISTS debts (id INTEGER PRIMARY KEY AUTOINCREMENT, direction TEXT NOT NULL, party TEXT NOT NULL, what TEXT,
  amount REAL NOT NULL, paid REAL NOT NULL DEFAULT 0, due_date TEXT, settled_at TEXT, on_time INTEGER,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS commissions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  person TEXT NOT NULL, basis TEXT, amount REAL NOT NULL, paid REAL NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS followups (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, note TEXT,
  phone TEXT, owner_id INTEGER, due_date TEXT NOT NULL, due_time TEXT, done_at TEXT, created_by INTEGER,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS promise_log (day TEXT PRIMARY KEY, score INTEGER);
`);
function addCol(table, col, def) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); return true;
}
addCol('users', 'photo_url', 'TEXT'); addCol('users', 'hold', 'INTEGER DEFAULT 0'); addCol('users', 'hold_reason', 'TEXT');
addCol('users', 'title', 'TEXT'); addCol('users', 'default_project', 'INTEGER');
addCol('projects', 'type', "TEXT DEFAULT 'build'"); addCol('projects', 'stage', 'TEXT'); addCol('projects', 'area', 'REAL');
addCol('projects', 'fee_rate', 'REAL'); addCol('projects', 'flag_sent', 'TEXT');
addCol('tasks', 'day', 'TEXT'); addCol('tasks', 'status', "TEXT DEFAULT 'todo'"); addCol('tasks', 'assignee_id', 'INTEGER'); addCol('tasks', 'done_at', 'TEXT');
if (addCol('expenses', 'paid_from', "TEXT DEFAULT 'cash'")) db.exec("UPDATE expenses SET paid_from='legacy'"); addCol('expenses', 'holder_id', 'INTEGER'); addCol('expenses', 'bank_id', 'INTEGER');
addCol('expenses', 'request_id', 'INTEGER'); addCol('expenses', 'cost_type', 'TEXT');
db.exec("UPDATE expenses SET holder_id=created_by WHERE holder_id IS NULL AND paid_from='cash'");

const DEFAULTS = { payday: '5', flag_days: '5', request_limit: '5000', receipt_hours: '48', summary_hour: '19', last_summary: '', last_payroll_rem: '' };
const setting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? DEFAULTS[k];
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const N = k => Number(setting(k));

// ---------- categories ----------
const DIRECT = ['Materials', 'Labour', 'Subcontractors', 'Transport', 'Equipment rental', 'Commissions', 'Other direct'];
const INDIRECT = ['Office staff salaries', 'Office rent', 'Marketing', 'Fuel and vehicle', 'Utilities and internet', 'Bank charges', 'Taxes and fees', 'Other overhead'];
const costType = (cat, projectId) => DIRECT.includes(cat) ? 'direct' : INDIRECT.includes(cat) ? 'indirect' : (projectId ? 'direct' : 'indirect');
db.exec("UPDATE expenses SET cost_type = CASE WHEN project_id IS NULL THEN 'indirect' ELSE 'direct' END WHERE cost_type IS NULL");

// ---------- money ----------
const bankBalance = id => db.prepare('SELECT COALESCE(SUM(amount),0) s FROM bank_txns WHERE bank_id=?').get(id).s;
function banks() { return db.prepare('SELECT * FROM banks WHERE active=1 ORDER BY id').all().map(b => ({ ...b, balance: bankBalance(b.id) })); }
const banksTotal = () => banks().reduce((a, b) => a + b.balance, 0);
const defaultBank = () => db.prepare('SELECT id FROM banks WHERE active=1 ORDER BY id LIMIT 1').get()?.id || null;
function holder(uid) {
  const given = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM cash_moves WHERE user_id=? AND amount>0').get(uid).s;
  const returned = -db.prepare('SELECT COALESCE(SUM(amount),0) s FROM cash_moves WHERE user_id=? AND amount<0').get(uid).s;
  const reported = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE paid_from='cash' AND holder_id=?").get(uid).s;
  return { given, returned, reported, holds: given - returned - reported };
}
function cashHolders() {
  const ids = db.prepare("SELECT DISTINCT user_id id FROM cash_moves UNION SELECT DISTINCT holder_id FROM expenses WHERE paid_from='cash' AND holder_id IS NOT NULL").all().map(r => r.id);
  return ids.map(id => { const u = db.prepare('SELECT id,name,role,photo_url,hold,title FROM users WHERE id=?').get(id); return u ? { ...u, ...holder(id), receiptsDue: openReceipts(id).length } : null; })
    .filter(Boolean).sort((a, b) => b.holds - a.holds);
}
const cashOnHand = () => cashHolders().reduce((a, h) => a + Math.max(0, h.holds), 0);
function bankTxn(bank_id, amount, kind, ref_id, note, by, date) {
  if (!bank_id) throw httpErr(400, 'Add a bank account first (Money > Banks).');
  db.prepare('INSERT INTO bank_txns (bank_id,amount,kind,ref_id,note,date,created_by) VALUES (?,?,?,?,?,?,?)').run(bank_id, amount, kind, ref_id ?? null, note || null, date || today(), by || null);
}
let TX = 0;
function tx(fn) { if (TX) return fn(); TX++; db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { TX--; } }
function httpErr(status, msg) { const e = new Error(msg); e.status = status; return e; }

// invoices / receivables
function invoiceOut(i) {
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE invoice_id=?').get(i.id).s;
  const lastPay = db.prepare('SELECT MAX(date) d FROM payments WHERE invoice_id=?').get(i.id).d;
  const bal = i.amount - paid; const t = today();
  let status = 'Not due';
  if (bal <= 0.5) status = 'Paid';
  else if (i.due_date && i.due_date < t) status = 'Overdue';
  else if (paid > 0) status = 'Partly paid';
  else if (!i.due_date || daysBetween(t, i.due_date) <= 7) status = 'Unpaid';
  const pname = i.project_id ? db.prepare('SELECT name FROM projects WHERE id=?').get(i.project_id)?.name : null;
  return { ...i, paid, balance: Math.max(0, bal), status, last_paid: lastPay, project_name: pname || i.client || 'Client',
    days_late: status === 'Overdue' ? daysBetween(i.due_date, t) : 0 };
}
const allInvoices = () => db.prepare('SELECT * FROM invoices ORDER BY due_date IS NULL, due_date').all().map(invoiceOut);
function receivables() {
  const inv = allInvoices(); const month = today().slice(0, 7);
  return {
    invoiced: inv.reduce((a, i) => a + i.amount, 0), collected: inv.reduce((a, i) => a + i.paid, 0),
    outstanding: inv.reduce((a, i) => a + i.balance, 0), overdue: inv.filter(i => i.status === 'Overdue').reduce((a, i) => a + i.balance, 0),
    collectedMonth: db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE substr(date,1,7)=?').get(month).s,
  };
}

// projects
function projectOut(p, full) {
  const spent = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE project_id=?').get(p.id).s;
  const expectedProfit = p.contract_value - p.budget;
  const forecastCost = spent + p.budget * (1 - Math.min(100, Math.max(0, p.progress)) / 100);
  const forecastProfit = p.contract_value - forecastCost;
  let rag = 'green';
  if (forecastProfit < 0) rag = 'red';
  else if (expectedProfit > 0) { const gap = (expectedProfit - forecastProfit) / expectedProfit; rag = gap <= 0 ? 'green' : gap <= 0.25 ? 'yellow' : 'red'; }
  else if (forecastProfit < expectedProfit) rag = 'red';
  const daysLeft = p.end_date ? daysBetween(today(), p.end_date) : null;
  const deadlineFlag = p.status === 'active' && p.progress < 100 && daysLeft !== null && daysLeft <= N('flag_days');
  const overall = deadlineFlag ? 'red' : rag;
  const collected = db.prepare('SELECT COALESCE(SUM(pm.amount),0) s FROM payments pm JOIN invoices i ON i.id=pm.invoice_id WHERE i.project_id=?').get(p.id).s;
  const tasksToday = db.prepare('SELECT COUNT(*) n, SUM(status=\'done\') d FROM tasks WHERE project_id=? AND day=?').get(p.id, today());
  const base = { id: p.id, name: p.name, client: p.client, type: p.type || 'build', stage: p.stage, start_date: p.start_date, end_date: p.end_date,
    progress: p.progress, status: p.status, daysLeft, deadlineFlag, overall, tasksToday: { total: tasksToday.n || 0, done: tasksToday.d || 0 } };
  if (!full) return base;
  return { ...base, contract_value: p.contract_value, budget: p.budget, area: p.area, fee_rate: p.fee_rate, spent, expectedProfit,
    forecastProfit, rag, collected, margin: p.contract_value > 0 ? forecastProfit / p.contract_value : 0 };
}

// payroll (Ethiopian PAYE, monthly brackets; check with your accountant)
const TAX_BRACKETS = [[2000, 0], [4000, 0.15], [7000, 0.20], [10000, 0.25], [14000, 0.30], [Infinity, 0.35]];
function payeTax(gross) {
  let tax = 0, lower = 0;
  for (const [upper, rate] of TAX_BRACKETS) { if (gross > lower) tax += (Math.min(gross, upper) - lower) * rate; lower = upper; }
  return Math.round(tax);
}
function payCalc(gross) {
  const tax = payeTax(gross), pe = Math.round(gross * 0.07), per = Math.round(gross * 0.11);
  return { gross, tax, pension_emp: pe, pension_er: per, net: gross - tax - pe, cost: gross + per };
}
function payrollInfo() {
  const emps = db.prepare('SELECT * FROM employees WHERE active=1 ORDER BY gross DESC').all().map(e => ({ ...e, ...payCalc(e.gross) }));
  const sum = k => emps.reduce((a, e) => a + e[k], 0);
  const t = today(), payday = Math.min(28, Math.max(1, N('payday')));
  let month = t.slice(0, 7);
  let paydayDate = `${month}-${String(payday).padStart(2, '0')}`;
  if (db.prepare('SELECT 1 FROM payroll_runs WHERE month=?').get(month)) {
    const d = new Date(paydayDate + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1);
    paydayDate = d.toISOString().slice(0, 10); month = paydayDate.slice(0, 7);
  }
  const totals = { gross: sum('gross'), tax: sum('tax'), pension_emp: sum('pension_emp'), pension_er: sum('pension_er'), net: sum('net'), cost: sum('cost') };
  const bankT = banksTotal();
  const lastRun = db.prepare('SELECT * FROM payroll_runs ORDER BY month DESC LIMIT 1').get() || null;
  return { employees: emps, totals, payday: paydayDate, month, daysLeft: daysBetween(t, paydayDate), banksTotal: bankT, ready: bankT >= totals.cost, lastRun };
}

// requests / receipts
function openReceipts(uid) {
  return db.prepare("SELECT * FROM requests WHERE status='approved' AND receipt_at IS NULL" + (uid ? ' AND user_id=?' : '')).all(...(uid ? [uid] : []));
}
const normPayee = s => String(s || '').toLowerCase().replace(/\b(plc|sc|trading|share company|enterprise)\b/g, '').replace(/[^a-z0-9ሀ-፿]+/g, ' ').trim();
function openRequestForPayee(payee, exceptId) {
  const n = normPayee(payee); if (!n) return null;
  return db.prepare("SELECT * FROM requests WHERE status IN ('pending','approved') AND receipt_at IS NULL").all()
    .find(r => r.id !== exceptId && normPayee(r.payee) === n) || null;
}
function rememberPayee(name) {
  if (!name) return;
  db.prepare('INSERT INTO payees (name,uses,last_used) VALUES (?,1,?) ON CONFLICT(name) DO UPDATE SET uses=uses+1,last_used=excluded.last_used').run(name.trim(), nowIso());
}
function requestOut(r) {
  const u = db.prepare('SELECT name,photo_url FROM users WHERE id=?').get(r.user_id) || {};
  const p = r.project_id ? db.prepare('SELECT name FROM projects WHERE id=?').get(r.project_id) : null;
  const hoursLeft = r.due_at && !r.receipt_at ? (Date.parse(r.due_at) - Date.now()) / 3600e3 : null;
  return { ...r, user_name: u.name, user_photo: u.photo_url, project_name: p?.name || 'Abren office', hoursLeft, ai: r.ai_json ? JSON.parse(r.ai_json) : null,
    checks: r.status === 'pending' ? requestChecks(r) : null };
}
function requestChecks(r) {
  const out = [];
  const other = openRequestForPayee(r.payee, r.id);
  out.push(other ? { ok: false, t: `Open request #${other.id} to the same payee` } : { ok: true, t: 'No other open request to this payee' });
  const overdue = openReceipts(r.user_id).filter(x => Date.parse(x.due_at) < Date.now()).length;
  const u = db.prepare('SELECT hold FROM users WHERE id=?').get(r.user_id);
  out.push(overdue || u?.hold ? { ok: false, t: 'Has overdue receipts' } : { ok: true, t: 'No overdue receipts' });
  if (r.project_id) {
    const p = db.prepare('SELECT * FROM projects WHERE id=?').get(r.project_id);
    const spent = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE project_id=?').get(r.project_id).s;
    const left = p.budget - spent;
    out.push(p.budget > 0 ? (left >= r.amount ? { ok: true, t: `Within project budget (${br(left)} left)` } : { ok: false, t: `Over project budget (${br(left)} left)` }) : { ok: true, t: 'No budget set for project' });
  }
  return out;
}
function releaseHoldIfClear(uid) {
  const overdue = openReceipts(uid).filter(x => Date.parse(x.due_at) < Date.now());
  if (!overdue.length) db.prepare('UPDATE users SET hold=0, hold_reason=NULL WHERE id=?').run(uid);
}

// AI receipt reader
async function readReceipt(file, mime) {
  if (!AI_KEY) return { status: 'manual', note: 'AI reader not set up. A partner will check it.' };
  try {
    const data = fs.readFileSync(path.join(RECEIPT_DIR, file)).toString('base64');
    const isPdf = mime === 'application/pdf';
    const media = isPdf ? 'application/pdf' : (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime) ? mime : 'image/jpeg');
    const body = {
      model: AI_MODEL, max_tokens: 300,
      messages: [{ role: 'user', content: [
        { type: isPdf ? 'document' : 'image', source: { type: 'base64', media_type: media, data } },
        { type: 'text', text: 'This is a payment receipt or bank transfer screenshot from Ethiopia (may be in Amharic or English, may use the Ethiopian calendar). Reply with JSON only: {"amount": number or null (total paid in Birr), "payee": string or null (who was paid), "date": "YYYY-MM-DD" in Gregorian calendar or null}.' },
      ] }],
    };
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
      headers: { 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || r.status);
    const text = (j.content || []).map(c => c.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    return { status: 'read', ...(m ? JSON.parse(m[0]) : {}) };
  } catch (e) { console.error('AI read failed', e.message); return { status: 'manual', note: 'AI could not read it. A partner will check it.' }; }
}
function compareReceipt(ai, req, amount) {
  if (!ai || ai.status !== 'read') return { match: false, rows: [] };
  const rows = [];
  const amtOk = ai.amount != null && Math.abs(ai.amount - amount) <= Math.max(1, amount * 0.02);
  rows.push({ k: 'Amount', v: ai.amount != null ? br(ai.amount) : 'Not found', ok: amtOk });
  const a = normPayee(ai.payee), b = normPayee(req.payee);
  const payOk = !!a && !!b && (a.includes(b) || b.includes(a) || b.split(' ').some(w => w.length > 2 && a.includes(w)));
  rows.push({ k: 'Payee', v: ai.payee || 'Not found', ok: payOk });
  const dateOk = !!ai.date && Math.abs(daysBetween(ai.date, today())) <= 5;
  rows.push({ k: 'Date', v: ai.date || 'Not found', ok: dateOk });
  return { match: amtOk && payOk && dateOk, rows };
}

// promises score
function promises() {
  const t = today(), wk = addDays(t, -6), items = [];
  const act = db.prepare("SELECT * FROM projects WHERE status='active' AND end_date IS NOT NULL").all().map(p => projectOut(p));
  if (act.length) { const bad = act.filter(p => p.deadlineFlag || p.daysLeft < 0);
    items.push({ key: 'deadlines', name: 'Project deadlines', a: act.length - bad.length, b: act.length, detail: bad.length ? bad.map(p => p.name).slice(0, 2).join(' and ') + ' at risk' : 'All on track' }); }
  const fu = db.prepare('SELECT * FROM followups WHERE due_date BETWEEN ? AND ?').all(wk, t);
  if (fu.length) {
    const doneDay = f => f.done_at ? local(new Date(f.done_at)).toISOString().slice(0, 10) : null;
    const due = fu.filter(f => f.done_at || f.due_date < t);
    const ok = due.filter(f => f.done_at && doneDay(f) <= f.due_date).length;
    const missed = fu.filter(f => !f.done_at && f.due_date < t).length;
    if (due.length) items.push({ key: 'followups', name: 'Follow-ups done', a: ok, b: due.length, detail: missed ? `${missed} missed this week` : 'None missed' }); }
  const debts = db.prepare("SELECT * FROM debts WHERE direction='we_owe' AND due_date IS NOT NULL AND due_date BETWEEN ? AND ?").all(addDays(t, -30), t);
  if (debts.length) { const ok = debts.filter(d => d.settled_at && d.on_time).length; const late = debts.filter(d => !d.settled_at);
    items.push({ key: 'suppliers', name: 'Suppliers paid on time', a: ok, b: debts.length, detail: late.length ? late.map(d => d.party).slice(0, 2).join(', ') + ' overdue' : 'All paid' }); }
  const tk = db.prepare('SELECT * FROM tasks WHERE day BETWEEN ? AND ?').all(wk, addDays(t, -1)).concat(db.prepare("SELECT * FROM tasks WHERE day=? AND status='done'").all(t));
  if (tk.length) { const d = tk.filter(x => x.status === 'done').length; items.push({ key: 'tasks', name: 'Daily tasks done', a: d, b: tk.length, pct: true, detail: `${d} of ${tk.length} tasks` }); }
  const rq = db.prepare("SELECT * FROM requests WHERE approved_at >= ? AND (receipt_at IS NOT NULL OR due_at < ?)").all(new Date(Date.now() - 30 * 864e5).toISOString(), nowIso());
  if (rq.length) { const ok = rq.filter(r => r.receipt_at && r.receipt_at <= r.due_at).length; const late = rq.filter(r => !(r.receipt_at && r.receipt_at <= r.due_at));
    const names = [...new Set(late.map(r => db.prepare('SELECT name FROM users WHERE id=?').get(r.user_id)?.name))].filter(Boolean);
    items.push({ key: 'receipts', name: `Receipts within ${N('receipt_hours')}h`, a: ok, b: rq.length, detail: names.length ? names.slice(0, 2).join(', ') + ' late' : 'All on time' }); }
  const pi = payrollInfo();
  if (pi.employees.length) {
    const last = pi.lastRun; let a = 1, detail = `${fmtDay(pi.payday)}, funds in bank`;
    if (pi.daysLeft <= 7 && !pi.ready) { a = 0; detail = `${fmtDay(pi.payday)}, banks short by ${br(pi.totals.cost - pi.banksTotal)}`; }
    else if (last && !last.on_time && last.month >= addDays(t, -40).slice(0, 7)) { a = 0; detail = 'Last payroll was late'; }
    items.push({ key: 'payroll', name: 'Payroll on time', a, b: 1, label: a ? 'Ready' : 'At risk', detail });
  }
  items.forEach(i => { i.score = i.b ? Math.round(i.a / i.b * 100) : 100; i.color = i.score >= 85 ? 'g' : i.score >= 65 ? 'y' : 'r'; });
  const score = items.length ? Math.round(items.reduce((s, i) => s + i.score, 0) / items.length) : 100;
  db.prepare('INSERT INTO promise_log (day,score) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET score=excluded.score').run(t, score);
  const week = db.prepare('SELECT * FROM promise_log WHERE day >= ? ORDER BY day').all(wk);
  const red = items.filter(i => i.color !== 'g').map(i => i.detail);
  return { score, color: score >= 85 ? 'g' : score >= 65 ? 'y' : 'r', label: score >= 85 ? 'On track' : score >= 65 ? 'On track, but slipping' : 'Promises are being broken', items, week, summary: red.slice(0, 2).join(' · ') };
}
const fmtDay = iso => { const d = new Date(iso + 'T00:00:00Z'); return d.getUTCDate() + ' ' + d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }); };

// alerts for home
function alerts(user) {
  const out = []; const partnerView = user.role === 'partner'; const t = today();
  db.prepare("SELECT * FROM projects WHERE status='active'").all().map(p => projectOut(p)).filter(p => p.deadlineFlag)
    .sort((a, b) => a.daysLeft - b.daysLeft).forEach(p => out.push({ c: 'red', icon: 'flag', go: `project/${p.id}`,
      t: p.daysLeft < 0 ? `${p.name} is ${-p.daysLeft} days late` : p.daysLeft === 0 ? `${p.name} is due today` : `${p.name} due in ${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'}`,
      s: `Only ${p.progress}% done. Red flag.` }));
  if (user.hold) out.push({ c: 'red', icon: 'lock', go: 'blocked', t: 'You are blocked', s: 'Upload your overdue receipt' });
  openReceipts(partnerView ? null : user.id).forEach(r => { const h = (Date.parse(r.due_at) - Date.now()) / 3600e3; if (h < 24) {
    const nm = db.prepare('SELECT name FROM users WHERE id=?').get(r.user_id)?.name;
    out.push({ c: h < 0 ? 'red' : 'amb', icon: 'clock', go: `receipt/${r.id}`, t: (r.user_id === user.id ? 'Your receipt ' : nm + ': receipt ') + (h < 0 ? `${Math.ceil(-h)}h overdue` : `due in ${Math.max(1, Math.floor(h))}h`), s: `${br(r.amount)} to ${r.payee}` }); } });
  if (partnerView) {
    const pi = payrollInfo();
    if (pi.employees.length && pi.daysLeft <= 7) out.push({ c: pi.ready ? 'amb' : 'red', icon: 'cal', go: 'payroll',
      t: pi.daysLeft <= 0 ? 'Payday is today' : `Payday in ${pi.daysLeft} day${pi.daysLeft === 1 ? '' : 's'} (${fmtDay(pi.payday)})`,
      s: `${br(pi.totals.cost)} needed. ${pi.ready ? 'Funds ready.' : 'Banks are short!'}` });
    allInvoices().filter(i => i.status === 'Overdue').slice(0, 3).forEach(i => out.push({ c: 'red', icon: 'br', go: 'collect',
      t: `${i.project_name} payment overdue`, s: `${br(i.balance)}, ${i.days_late} days late` }));
    const pend = db.prepare("SELECT COUNT(*) n FROM requests WHERE status='pending'").get().n;
    if (pend) out.push({ c: 'org', icon: 'check', go: 'approve', t: `${pend} payment request${pend > 1 ? 's' : ''} waiting`, s: 'Tap to approve or reject' });
    const rev = db.prepare("SELECT COUNT(*) n FROM requests WHERE status='review'").get().n;
    if (rev) out.push({ c: 'amb', icon: 'eye', go: 'approve', t: `${rev} receipt${rev > 1 ? 's' : ''} to check`, s: 'AI could not confirm a match' });
    const held = db.prepare('SELECT name FROM users WHERE hold=1').all();
    if (held.length) out.push({ c: 'red', icon: 'lock', go: 'cash', t: `${held.length} blocked: ${held.map(h => h.name).join(', ')}`, s: 'Receipt not uploaded in time' });
    const pendingUsers = db.prepare("SELECT COUNT(*) n FROM users WHERE role='pending'").get().n;
    if (pendingUsers) out.push({ c: 'org', icon: 'user', go: 'team', t: `${pendingUsers} new user${pendingUsers > 1 ? 's' : ''} waiting`, s: 'Give access in Team' });
  }
  const fu = db.prepare('SELECT kind FROM followups WHERE done_at IS NULL AND due_date<=?' + (partnerView ? '' : ' AND owner_id=?')).all(...(partnerView ? [t] : [t, user.id]));
  if (fu.length) { const by = {}; fu.forEach(f => by[f.kind] = (by[f.kind] || 0) + 1);
    out.push({ c: 'org', icon: 'phone', go: 'follow', t: `${fu.length} follow-up${fu.length > 1 ? 's' : ''} due`, s: Object.entries(by).map(([k, n]) => `${n} ${k}${n > 1 && k !== 'supplier' ? 's' : n > 1 ? 's' : ''}`).join(', ') }); }
  return out;
}

// ---------- Telegram auth ----------
function verifyInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash'); if (!hash) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  if (Date.now() / 1000 - Number(params.get('auth_date') || 0) > 7 * 24 * 3600) return null;
  try { return JSON.parse(params.get('user')); } catch { return null; }
}
function upsertUser(tg) {
  const name = [tg.first_name, tg.last_name].filter(Boolean).join(' ') || tg.username || String(tg.id);
  const existing = db.prepare('SELECT * FROM users WHERE id=?').get(tg.id);
  if (!existing) {
    const role = ADMIN_IDS.includes(tg.id) ? 'partner' : 'pending';
    db.prepare('INSERT INTO users (id,name,username,role,photo_url) VALUES (?,?,?,?,?)').run(tg.id, name, tg.username || null, role, tg.photo_url || null);
    if (role === 'pending') notify(`New user waiting for access: ${name}${tg.username ? ' (@' + tg.username + ')' : ''}. Give access in Me > Team.`);
  } else {
    db.prepare('UPDATE users SET name=?, username=?, photo_url=COALESCE(?,photo_url) WHERE id=?').run(name, tg.username || null, tg.photo_url || null, tg.id);
    if (ADMIN_IDS.includes(tg.id) && existing.role !== 'partner') db.prepare("UPDATE users SET role='partner' WHERE id=?").run(tg.id);
  }
  return db.prepare('SELECT * FROM users WHERE id=?').get(tg.id);
}
function auth(req, res, next) {
  let tg = verifyInitData(req.get('X-Telegram-Init-Data'));
  if (!tg && DEV_USER_ID) { const id = Number(req.get('X-Dev-User') || DEV_USER_ID); const u = db.prepare('SELECT * FROM users WHERE id=?').get(id); tg = { id, first_name: u ? u.name : 'Dev User' }; }
  if (!tg) return res.status(401).json({ error: 'Open this app from Telegram.' });
  req.user = upsertUser(tg);
  if (req.user.role === 'blocked') return res.status(403).json({ error: 'Access removed.' });
  next();
}
const active = (req, res, next) => ['partner', 'staff'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Waiting for a partner to give you access.' });
const partner = (req, res, next) => req.user.role === 'partner' ? next() : res.status(403).json({ error: 'Partners only.' });
const isPartner = req => req.user.role === 'partner';
const notHeld = (req, res, next) => req.user.hold ? res.status(403).json({ error: 'You are blocked until you upload your overdue receipt.', blocked: true }) : next();

// ---------- bot ----------
let bot = null;
if (BOT_TOKEN && !DEV_USER_ID && !process.env.DISABLE_BOT) {
  const { Bot, InputFile } = require('grammy');
  bot = new Bot(BOT_TOKEN);
  bot.InputFile = InputFile;
  bot.command('start', ctx => {
    if (ctx.chat.type === 'private' && APP_URL) return ctx.reply('Abren Tracker', { reply_markup: { inline_keyboard: [[{ text: 'Open tracker', web_app: { url: APP_URL } }]] } });
    return ctx.reply(MINI_APP_LINK || APP_URL ? `Open the Abren Tracker: ${MINI_APP_LINK || APP_URL}` : 'Tracker link not set.');
  });
  bot.command('chatid', ctx => ctx.reply(`Chat id: ${ctx.chat.id}`));
  bot.on('callback_query:data', async ctx => {
    const [kind, action, id] = ctx.callbackQuery.data.split(':');
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(ctx.from.id);
    if (kind !== 'rq') return ctx.answerCallbackQuery();
    if (!u || u.role !== 'partner') return ctx.answerCallbackQuery({ text: 'Only partners can approve.', show_alert: true });
    try {
      const r = action === 'ok' ? approveRequest(Number(id), u, {}) : rejectRequest(Number(id), u, '');
      await ctx.answerCallbackQuery({ text: action === 'ok' ? 'Approved' : 'Rejected' });
      await ctx.editMessageText(`${ctx.callbackQuery.message.text}\n\n${action === 'ok' ? '✅ Approved' : '❌ Rejected'} by ${u.name}${action === 'ok' && r.source === 'cash' ? ' · cash given' : ''}`).catch(() => {});
    } catch (e) { ctx.answerCallbackQuery({ text: e.message, show_alert: true }); }
  });
  bot.catch(err => console.error('bot error', err.message));
  bot.start({ drop_pending_updates: true });
  if (APP_URL) bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Tracker', web_app: { url: APP_URL } } }).catch(() => {});
}
function notify(text, opts = {}) {
  if (!bot || !GROUP_CHAT_ID) return;
  const extra = opts.buttons ? { reply_markup: { inline_keyboard: [opts.buttons] } } : {};
  const p = opts.photo ? bot.api.sendPhoto(GROUP_CHAT_ID, new bot.InputFile(path.join(RECEIPT_DIR, opts.photo)), { caption: text, ...extra })
    : bot.api.sendMessage(GROUP_CHAT_ID, text, extra);
  p.catch(e => console.error('notify failed', e.message));
}
function dm(userId, text) {
  if (!bot) return;
  const extra = APP_URL ? { reply_markup: { inline_keyboard: [[{ text: 'Open tracker', web_app: { url: APP_URL } }]] } } : {};
  bot.api.sendMessage(userId, text, extra).catch(e => console.error('dm failed', e.message));
}

// ---------- request actions ----------
function approveRequest(id, by, { source, bank_id }) {
  const r = db.prepare('SELECT * FROM requests WHERE id=?').get(id);
  if (!r) throw httpErr(404, 'Request not found');
  if (r.status !== 'pending') throw httpErr(400, 'Already ' + r.status);
  const requester = db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id);
  if (requester.hold) throw httpErr(400, `${requester.name} is blocked and cannot receive money.`);
  source = source || 'cash'; bank_id = Number(bank_id) || defaultBank();
  const at = nowIso(), due = new Date(Date.now() + N('receipt_hours') * 3600e3).toISOString();
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE requests SET status='approved', source=?, bank_id=?, approved_by=?, approved_at=?, due_at=? WHERE id=?").run(source, bank_id, by.id, at, due, id);
    if (source === 'cash') {
      bankTxn(bank_id, -r.amount, 'cash_out', id, `Cash to ${requester.name} for ${r.payee}`, by.id);
      db.prepare('INSERT INTO cash_moves (user_id,amount,bank_id,request_id,note,date,created_by) VALUES (?,?,?,?,?,?,?)').run(r.user_id, r.amount, bank_id, id, `Request #${id}: ${r.payee}`, today(), by.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  dm(r.user_id, `✅ Your request of ${br(r.amount)} to ${r.payee} was approved by ${by.name}. Upload the receipt within ${N('receipt_hours')} hours.`);
  return { ...r, source };
}
function rejectRequest(id, by, reason) {
  const r = db.prepare('SELECT * FROM requests WHERE id=?').get(id);
  if (!r) throw httpErr(404, 'Request not found');
  if (r.status !== 'pending') throw httpErr(400, 'Already ' + r.status);
  db.prepare("UPDATE requests SET status='rejected', approved_by=?, approved_at=?, note=COALESCE(note,'')||? WHERE id=?").run(by.id, nowIso(), reason ? ` [Rejected: ${reason}]` : '', id);
  dm(r.user_id, `❌ Your request of ${br(r.amount)} to ${r.payee} was rejected by ${by.name}.${reason ? ' Reason: ' + reason : ''}`);
  return r;
}

// ---------- scheduler (every 5 minutes) ----------
function tick() {
  try {
    const hrs = N('receipt_hours');
    for (const r of openReceipts()) {
      const h = (Date.now() - Date.parse(r.approved_at)) / 3600e3;
      if (h >= hrs && !r.r48) {
        db.prepare('UPDATE requests SET r48=1 WHERE id=?').run(r.id);
        const u = db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id);
        if (u.role !== 'partner') {
          db.prepare('UPDATE users SET hold=1, hold_reason=? WHERE id=?').run(`No receipt for ${br(r.amount)} to ${r.payee}`, u.id);
          dm(u.id, `🔒 You are blocked. The receipt for ${br(r.amount)} to ${r.payee} was not uploaded within ${hrs} hours. Upload it now to unblock.`);
          notify(`🔒 ${u.name} is blocked: no receipt for ${br(r.amount)} to ${r.payee} after ${hrs}h.`);
        } else notify(`⏰ ${u.name}: receipt for ${br(r.amount)} to ${r.payee} is overdue.`);
      } else if (h >= hrs * 0.75 && !r.r36) {
        db.prepare('UPDATE requests SET r36=1, r24=1 WHERE id=?').run(r.id);
        dm(r.user_id, `⏰ ${Math.round(hrs - h)} hours left to upload the receipt for ${br(r.amount)} to ${r.payee}, or you will be blocked.`);
      } else if (h >= hrs * 0.5 && !r.r24) {
        db.prepare('UPDATE requests SET r24=1 WHERE id=?').run(r.id);
        dm(r.user_id, `🧾 Reminder: upload the receipt for ${br(r.amount)} to ${r.payee}. ${Math.round(hrs - h)} hours left.`);
      }
    }
    // deadline red flags (once per project per day)
    for (const p of db.prepare("SELECT * FROM projects WHERE status='active'").all()) {
      const o = projectOut(p);
      if (o.deadlineFlag && p.flag_sent !== today()) {
        db.prepare('UPDATE projects SET flag_sent=? WHERE id=?').run(today(), p.id);
        notify(`🚩 ${p.name}: ${o.daysLeft < 0 ? -o.daysLeft + ' days LATE' : o.daysLeft + ' days to deadline'}, only ${p.progress}% done.`);
      }
    }
    const hour = local().getUTCHours();
    // payroll reminders at 9:00, 7/3/1/0 days before payday
    const pi = payrollInfo();
    const key = `${pi.payday}:${pi.daysLeft}`;
    if (hour >= 9 && pi.employees.length && [7, 3, 1, 0].includes(pi.daysLeft) && setting('last_payroll_rem') !== key) {
      setSetting('last_payroll_rem', key);
      notify(`${pi.ready ? '📅' : '🔴'} Payday ${pi.daysLeft === 0 ? 'is TODAY' : 'in ' + pi.daysLeft + ' days'} (${fmtDay(pi.payday)}). Payroll ${br(pi.totals.cost)}. ${pi.ready ? 'Banks can cover it.' : 'Banks are short by ' + br(pi.totals.cost - pi.banksTotal) + '!'}`);
    }
    // daily summary
    if (hour >= N('summary_hour') && setting('last_summary') !== today()) { setSetting('last_summary', today()); notify(dailySummary()); }
    promises();
  } catch (e) { console.error('tick failed', e); }
}
function dailySummary() {
  const pr = promises(), rv = receivables();
  const lines = [`📊 Abren daily summary, ${fmtDay(today())}`,
    `Promises kept: ${pr.score}% ${pr.color === 'g' ? '🟢' : pr.color === 'y' ? '🟡' : '🔴'}`,
    `Cash position: ${br(banksTotal() + cashOnHand())} (banks ${br(banksTotal())}, cash on hand ${br(cashOnHand())})`,
    `To collect: ${br(rv.outstanding)} · overdue ${br(rv.overdue)}`];
  const spentToday = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE date=?').get(today()).s;
  lines.push(`Spent today: ${br(spentToday)}`);
  const pend = db.prepare("SELECT COUNT(*) n FROM requests WHERE status='pending'").get().n;
  if (pend) lines.push(`Waiting approval: ${pend}`);
  const soon = openReceipts().filter(r => (Date.parse(r.due_at) - Date.now()) / 3600e3 < 12);
  soon.forEach(r => lines.push(`⏰ ${db.prepare('SELECT name FROM users WHERE id=?').get(r.user_id)?.name}: receipt ${br(r.amount)} to ${r.payee}`));
  db.prepare("SELECT * FROM projects WHERE status='active'").all().map(p => projectOut(p)).filter(p => p.deadlineFlag).forEach(p => lines.push(`🚩 ${p.name}: ${p.daysLeft} days left, ${p.progress}% done`));
  return lines.join('\n');
}
setInterval(tick, 5 * 60e3); setTimeout(tick, 5000);

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
const upload = multer({
  storage: multer.diskStorage({ destination: RECEIPT_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + (path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg')) }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/|^application\/pdf$/.test(file.mimetype)),
});
const api = express.Router();
api.use(auth);
const num = v => (v === '' || v == null ? 0 : Number(v));
const W = fn => (req, res, next) => { try { const out = fn(req, res); if (out instanceof Promise) out.catch(next); } catch (e) { next(e); } };

api.get('/me', (req, res) => res.json({ ...req.user, ...holder(req.user.id), settings: { payday: N('payday'), flag_days: N('flag_days'), request_limit: N('request_limit'), receipt_hours: N('receipt_hours'), summary_hour: N('summary_hour') },
  categories: { direct: DIRECT, indirect: INDIRECT }, aiReady: !!AI_KEY, sampleLoaded: !!setting('sample') }));
api.put('/me', active, W((req, res) => {
  if (req.body.default_project !== undefined) db.prepare('UPDATE users SET default_project=? WHERE id=?').run(req.body.default_project || null, req.user.id);
  res.json({ ok: true });
}));
api.put('/settings', partner, W((req, res) => {
  for (const k of ['payday', 'flag_days', 'request_limit', 'receipt_hours', 'summary_hour']) if (req.body[k] !== undefined && req.body[k] !== '') setSetting(k, Number(req.body[k]));
  res.json({ ok: true });
}));

api.get('/home', active, W((req, res) => {
  const out = { alerts: alerts(req.user), promise: promises(), me: holder(req.user.id), myReceipts: openReceipts(req.user.id).map(requestOut) };
  out.pending = isPartner(req) ? db.prepare("SELECT COUNT(*) n FROM requests WHERE status='pending'").get().n : 0;
  if (isPartner(req)) { const bt = banksTotal(), coh = cashOnHand(); out.money = { banks: bt, cashOnHand: coh, position: bt + coh, ...receivables() }; }
  out.tasksToday = db.prepare("SELECT t.*, p.name project_name FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.day=? AND t.assignee_id=? ORDER BY t.status='done', t.id").all(today(), req.user.id);
  res.json(out);
}));
api.get('/promises', active, W((req, res) => res.json(promises())));

// projects
api.get('/projects', active, W((req, res) => {
  res.json(db.prepare("SELECT * FROM projects ORDER BY status='done', end_date IS NULL, end_date").all().map(p => projectOut(p, isPartner(req))));
}));
api.get('/projects/:id', active, W((req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const day = req.query.day || today();
  const tasks = db.prepare('SELECT t.*, u.name assignee_name, u.photo_url assignee_photo FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.project_id=? AND t.day IN (?,?) ORDER BY t.day, t.status=\'done\', t.id').all(p.id, day, addDays(day, 1));
  const out = { project: projectOut(p, isPartner(req)), tasks, day, tomorrow: addDays(day, 1) };
  if (isPartner(req)) {
    out.byCategory = db.prepare('SELECT category, SUM(amount) total FROM expenses WHERE project_id=? GROUP BY category ORDER BY total DESC').all(p.id);
    out.invoices = db.prepare('SELECT * FROM invoices WHERE project_id=? ORDER BY due_date').all(p.id).map(invoiceOut);
    out.commissions = db.prepare('SELECT * FROM commissions WHERE project_id=?').all(p.id);
  }
  out.expenses = expenseQuery(req, { project: p.id, limit: 50 });
  res.json(out);
}));
function saveProject(b, p) {
  const v = { ...(p || {}), ...b };
  if (!v.name) throw httpErr(400, 'Name is required');
  const type = v.type === 'design' ? 'design' : 'build';
  let cv = num(v.contract_value);
  if (type === 'design' && num(v.area) > 0 && num(v.fee_rate) > 0 && !num(b.contract_value)) cv = num(v.area) * num(v.fee_rate);
  const args = [v.name, v.client || null, cv, num(v.budget), v.start_date || null, v.end_date || null, Math.min(100, Math.max(0, num(v.progress))), v.status || 'active', type, v.stage || null, num(v.area) || null, num(v.fee_rate) || null];
  if (p) { db.prepare('UPDATE projects SET name=?,client=?,contract_value=?,budget=?,start_date=?,end_date=?,progress=?,status=?,type=?,stage=?,area=?,fee_rate=? WHERE id=?').run(...args, p.id); return p.id; }
  return db.prepare('INSERT INTO projects (name,client,contract_value,budget,start_date,end_date,progress,status,type,stage,area,fee_rate) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(...args).lastInsertRowid;
}
api.post('/projects', partner, W((req, res) => {
  const id = saveProject(req.body);
  if (req.body.type === 'design' && req.body.stage_invoices) {
    const p = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    [['Concept stage 40%', 0.4], ['3D stage 40%', 0.4], ['Working drawings 20%', 0.2]].forEach(([t, f]) =>
      db.prepare('INSERT INTO invoices (project_id,client,title,amount,due_date,created_by) VALUES (?,?,?,?,?,?)').run(id, p.client, t, Math.round(p.contract_value * f), null, req.user.id));
  }
  res.json({ id });
}));
api.put('/projects/:id', partner, W((req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  saveProject(req.body, p); res.json({ ok: true });
}));
api.put('/projects/:id/progress', active, W((req, res) => {
  db.prepare('UPDATE projects SET progress=? WHERE id=?').run(Math.min(100, Math.max(0, num(req.body.progress))), req.params.id); res.json({ ok: true });
}));
api.delete('/projects/:id', partner, W((req, res) => { db.prepare('DELETE FROM projects WHERE id=?').run(req.params.id); res.json({ ok: true }); }));

// daily tasks
api.post('/tasks', active, W((req, res) => {
  const b = req.body;
  if (!b.title || !b.project_id) throw httpErr(400, 'Task and project are required');
  const r = db.prepare("INSERT INTO tasks (project_id,title,day,status,assignee_id,created_by) VALUES (?,?,?,'todo',?,?)").run(b.project_id, b.title, b.day || today(), b.assignee_id || req.user.id, req.user.id);
  res.json({ id: r.lastInsertRowid });
}));
api.put('/tasks/:id', active, W((req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (!isPartner(req) && t.assignee_id !== req.user.id && t.created_by !== req.user.id) throw httpErr(403, 'Only the person on this task or a partner can change it.');
  const status = ['todo', 'doing', 'done'].includes(req.body.status) ? req.body.status : t.status;
  db.prepare('UPDATE tasks SET status=?, done_at=?, title=COALESCE(?,title), day=COALESCE(?,day), assignee_id=COALESCE(?,assignee_id) WHERE id=?')
    .run(status, status === 'done' ? (t.done_at || nowIso()) : null, req.body.title || null, req.body.day || null, req.body.assignee_id || null, t.id);
  res.json({ ok: true });
}));
api.delete('/tasks/:id', active, W((req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (t && (isPartner(req) || t.created_by === req.user.id)) db.prepare('DELETE FROM tasks WHERE id=?').run(t.id);
  res.json({ ok: true });
}));

// expenses
function expenseQuery(req, { project, month, cost_type, limit } = {}) {
  const where = [], args = [];
  if (project) { where.push('e.project_id=?'); args.push(project); }
  if (month) { where.push('substr(e.date,1,7)=?'); args.push(month); }
  if (cost_type) { where.push('e.cost_type=?'); args.push(cost_type); }
  if (!isPartner(req)) { where.push('(e.created_by=? OR e.holder_id=?)'); args.push(req.user.id, req.user.id); }
  return db.prepare(`SELECT e.*, u.name by_name, p.name project_name FROM expenses e JOIN users u ON u.id=e.created_by LEFT JOIN projects p ON p.id=e.project_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.date DESC, e.id DESC LIMIT ${Number(limit) || 300}`).all(...args);
}
function insertExpense(b, user, file) {
  const amount = Number(b.amount);
  if (!(amount > 0) || !b.category) throw httpErr(400, 'Amount and category are required');
  const projectId = b.project_id && b.project_id !== 'abren' ? Number(b.project_id) : null;
  const paid_from = b.paid_from === 'bank' ? 'bank' : 'cash';
  if (paid_from === 'bank' && user.role !== 'partner' && !b.request_id) throw httpErr(403, 'Only partners can record bank payments.');
  const bank_id = paid_from === 'bank' ? (Number(b.bank_id) || defaultBank()) : null;
  const holder_id = paid_from === 'cash' ? (Number(b.holder_id) || user.id) : null;
  return tx(() => {
    const r = db.prepare('INSERT INTO expenses (project_id,category,amount,date,vendor,note,receipt,created_by,paid_from,holder_id,bank_id,request_id,cost_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(projectId, b.category, amount, b.date || today(), b.payee || b.vendor || null, b.note || null, file || null, user.id, paid_from, holder_id, bank_id, b.request_id || null, costType(b.category, projectId));
    if (paid_from === 'bank') bankTxn(bank_id, -amount, 'expense', r.lastInsertRowid, `${b.category}: ${b.payee || ''}`, user.id, b.date);
    rememberPayee(b.payee || b.vendor);
    return r.lastInsertRowid;
  });
}
api.get('/expenses', active, W((req, res) => {
  const month = req.query.month || today().slice(0, 7);
  const rows = expenseQuery(req, { month, project: req.query.project ? Number(req.query.project) : null });
  const totals = {}; rows.forEach(e => totals[e.category] = (totals[e.category] || 0) + e.amount);
  const cat = list => list.map(c => ({ name: c, total: totals[c] || 0 })).concat(Object.keys(totals).filter(c => !DIRECT.includes(c) && !INDIRECT.includes(c) && rows.find(e => e.category === c && e.cost_type === (list === DIRECT ? 'direct' : 'indirect'))).map(c => ({ name: c, total: totals[c] })));
  const direct = rows.filter(e => e.cost_type === 'direct').reduce((a, e) => a + e.amount, 0), indirect = rows.filter(e => e.cost_type === 'indirect').reduce((a, e) => a + e.amount, 0);
  res.json({ month, rows, direct, indirect, total: direct + indirect, directCats: cat(DIRECT), indirectCats: cat(INDIRECT) });
}));
api.post('/expenses', active, notHeld, upload.single('receipt'), W((req, res) => {
  const b = req.body, amount = Number(b.amount);
  const limit = N('request_limit');
  if (amount > limit && !isPartner(req)) throw httpErr(400, `Above ${br(limit)} needs a payment request first.`);
  const open = openRequestForPayee(b.payee);
  if (open) throw httpErr(400, `There is an open payment request #${open.id} to ${open.payee}. Upload the receipt on that request instead.`);
  if ((b.project_id === 'abren' || !b.project_id) && !isPartner(req)) throw httpErr(403, 'Only partners can add Abren office expenses.');
  const id = insertExpense(b, req.user, req.file?.filename);
  const pname = b.project_id && b.project_id !== 'abren' ? db.prepare('SELECT name FROM projects WHERE id=?').get(b.project_id)?.name : 'Abren office';
  notify(`🧾 ${req.user.name} spent ${br(amount)} · ${b.category} · ${pname}${b.payee ? ' · ' + b.payee : ''}`, { photo: req.file && /^image\//.test(req.file.mimetype) ? req.file.filename : null });
  res.json({ id });
}));
api.delete('/expenses/:id', partner, W((req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
  if (!e) return res.status(404).json({ error: 'Not found' });
  if (e.request_id) throw httpErr(400, 'This expense closes a payment request and cannot be deleted.');
  db.prepare("DELETE FROM bank_txns WHERE kind='expense' AND ref_id=?").run(e.id);
  db.prepare('DELETE FROM expenses WHERE id=?').run(e.id);
  if (e.receipt) fs.rm(path.join(RECEIPT_DIR, e.receipt), () => {});
  res.json({ ok: true });
}));
api.get('/files/:name', active, W((req, res) => {
  const name = path.basename(req.params.name);
  const e = db.prepare('SELECT * FROM expenses WHERE receipt=?').get(name);
  if (!e) return res.status(404).end();
  if (!isPartner(req) && e.created_by !== req.user.id) return res.status(403).end();
  res.sendFile(path.join(RECEIPT_DIR, name));
}));
api.get('/payees', active, W((req, res) => res.json(db.prepare('SELECT name FROM payees ORDER BY uses DESC, last_used DESC LIMIT 30').all().map(r => r.name))));

// payment requests
api.get('/requests', active, W((req, res) => {
  const mine = req.query.mine || !isPartner(req);
  const rows = db.prepare(`SELECT * FROM requests ${mine ? 'WHERE user_id=?' : ''} ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'review' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, id DESC LIMIT 100`).all(...(mine ? [req.user.id] : []));
  res.json(rows.map(requestOut));
}));
api.get('/requests/:id', active, W((req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id=?').get(req.params.id);
  if (!r || (!isPartner(req) && r.user_id !== req.user.id)) return res.status(404).json({ error: 'Not found' });
  const out = requestOut(r);
  if (r.expense_id) out.expense = db.prepare('SELECT * FROM expenses WHERE id=?').get(r.expense_id);
  res.json(out);
}));
api.post('/requests', active, notHeld, W((req, res) => {
  const b = req.body, amount = Number(b.amount);
  if (!(amount > 0) || !b.payee || !b.category) throw httpErr(400, 'Amount, payee and category are required');
  const open = openRequestForPayee(b.payee);
  if (open) throw httpErr(400, `There is already an open request #${open.id} to ${open.payee}. Close it with a receipt first.`);
  const projectId = b.project_id && b.project_id !== 'abren' ? Number(b.project_id) : null;
  const r = db.prepare('INSERT INTO requests (user_id,project_id,payee,amount,category,note) VALUES (?,?,?,?,?,?)').run(req.user.id, projectId, b.payee.trim(), amount, b.category, b.note || null);
  rememberPayee(b.payee); if (projectId) db.prepare('UPDATE users SET default_project=? WHERE id=?').run(projectId, req.user.id);
  const id = r.lastInsertRowid;
  const pname = projectId ? db.prepare('SELECT name FROM projects WHERE id=?').get(projectId)?.name : 'Abren office';
  notify(`💳 Payment request #${id}\n${req.user.name} asks ${br(amount)}\nPay to: ${b.payee}\nProject: ${pname} · ${b.category}${b.note ? '\n' + b.note : ''}`,
    { buttons: [{ text: '✅ Approve', callback_data: `rq:ok:${id}` }, { text: '❌ Reject', callback_data: `rq:no:${id}` }] });
  if (isPartner(req) && b.self_approve) approveRequest(id, req.user, { source: b.source, bank_id: b.bank_id });
  res.json({ id });
}));
api.post('/requests/:id/approve', partner, W((req, res) => { approveRequest(Number(req.params.id), req.user, req.body || {}); res.json({ ok: true }); }));
api.post('/requests/:id/reject', partner, W((req, res) => { rejectRequest(Number(req.params.id), req.user, req.body?.reason); res.json({ ok: true }); }));
api.post('/requests/:id/receipt', active, upload.single('receipt'), W(async (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id=?').get(req.params.id);
  if (!r || (!isPartner(req) && r.user_id !== req.user.id)) throw httpErr(404, 'Not found');
  if (r.status !== 'approved' || r.receipt_at) throw httpErr(400, 'This request does not need a receipt now.');
  if (!req.file) throw httpErr(400, 'Add the receipt photo or screenshot.');
  const amount = Number(req.body.amount) || r.amount;
  const ai = await readReceipt(req.file.filename, req.file.mimetype);
  const cmp = compareReceipt(ai, r, amount);
  const expenseId = insertExpense({ project_id: r.project_id, category: r.category, amount, payee: r.payee, note: r.note, paid_from: r.source === 'bank' ? 'bank' : 'cash',
    bank_id: r.bank_id, holder_id: r.user_id, request_id: r.id, date: today() }, req.user, req.file.filename);
  const status = cmp.match ? 'closed' : 'review';
  db.prepare('UPDATE requests SET status=?, receipt_at=?, expense_id=?, ai_json=? WHERE id=?').run(status, nowIso(), expenseId, JSON.stringify({ ...ai, ...cmp, amount_entered: amount }), r.id);
  releaseHoldIfClear(r.user_id);
  const u = db.prepare('SELECT name FROM users WHERE id=?').get(r.user_id);
  notify(`🧾 Receipt for request #${r.id}: ${u.name} paid ${br(amount)} to ${r.payee}. ${cmp.match ? '✅ AI matched it, closed.' : '👀 Needs a partner to check.'}`, { photo: /^image\//.test(req.file.mimetype) ? req.file.filename : null });
  res.json({ ok: true, status, ai: { ...ai, ...cmp } });
}));
api.post('/unblock-ask', active, W((req, res) => { notify(`🙏 ${req.user.name} asks a partner to unblock them. ${req.user.hold_reason || ''}`); res.json({ ok: true }); }));
api.post('/requests/:id/accept', partner, W((req, res) => {
  db.prepare("UPDATE requests SET status='closed' WHERE id=? AND status='review'").run(req.params.id); res.json({ ok: true });
}));

// banks and cash
api.get('/money', partner, W((req, res) => {
  const b = banks(), bt = b.reduce((a, x) => a + x.balance, 0), coh = cashOnHand();
  res.json({ banks: b, banksTotal: bt, cashOnHand: coh, position: bt + coh, holders: cashHolders().length, receivables: receivables() });
}));
api.post('/banks', partner, W((req, res) => {
  const b = req.body; if (!b.name) throw httpErr(400, 'Bank name is required');
  const id = db.prepare('INSERT INTO banks (name,account) VALUES (?,?)').run(b.name, b.account || null).lastInsertRowid;
  if (num(b.balance)) bankTxn(id, num(b.balance), 'opening', null, 'Opening balance', req.user.id);
  res.json({ id });
}));
api.post('/banks/:id/adjust', partner, W((req, res) => {
  const target = num(req.body.balance), cur = bankBalance(req.params.id);
  if (target !== cur) bankTxn(Number(req.params.id), target - cur, 'adjust', null, req.body.note || 'Balance corrected', req.user.id);
  res.json({ ok: true });
}));
api.post('/banks/transfer', partner, W((req, res) => {
  const { from, to, amount } = req.body; const a = num(amount);
  if (!(a > 0) || !from || !to || from == to) throw httpErr(400, 'Choose two banks and an amount');
  bankTxn(Number(from), -a, 'transfer', Number(to), 'Transfer out', req.user.id); bankTxn(Number(to), a, 'transfer', Number(from), 'Transfer in', req.user.id);
  res.json({ ok: true });
}));
api.get('/banks/:id/txns', partner, W((req, res) => res.json(db.prepare('SELECT * FROM bank_txns WHERE bank_id=? ORDER BY date DESC, id DESC LIMIT 100').all(req.params.id))));
api.get('/cash', active, W((req, res) => {
  if (!isPartner(req)) return res.json({ holders: [{ ...req.user, ...holder(req.user.id) }] });
  const h = cashHolders();
  res.json({ holders: h, given: h.reduce((a, x) => a + x.given, 0), reported: h.reduce((a, x) => a + x.reported, 0), returned: h.reduce((a, x) => a + x.returned, 0), notReported: h.reduce((a, x) => a + Math.max(0, x.holds), 0) });
}));
api.post('/cash/give', partner, W((req, res) => {
  const { user_id, amount, bank_id, note } = req.body; const a = num(amount);
  if (!(a > 0) || !user_id) throw httpErr(400, 'Choose a person and an amount');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(user_id);
  if (u.hold) throw httpErr(400, `${u.name} is blocked and cannot receive cash.`);
  const bid = Number(bank_id) || defaultBank();
  bankTxn(bid, -a, 'cash_out', null, `Cash to ${u.name}`, req.user.id);
  db.prepare('INSERT INTO cash_moves (user_id,amount,bank_id,note,date,created_by) VALUES (?,?,?,?,?,?)').run(user_id, a, bid, note || null, today(), req.user.id);
  dm(user_id, `💵 You received ${br(a)} company cash from ${req.user.name}. Report every expense with a receipt.`);
  res.json({ ok: true });
}));
api.post('/cash/return', partner, W((req, res) => {
  const { user_id, amount, bank_id } = req.body; const a = num(amount);
  if (!(a > 0) || !user_id) throw httpErr(400, 'Choose a person and an amount');
  const bid = Number(bank_id) || defaultBank();
  bankTxn(bid, a, 'cash_in', null, 'Cash returned', req.user.id);
  db.prepare('INSERT INTO cash_moves (user_id,amount,bank_id,note,date,created_by) VALUES (?,?,?,?,?,?)').run(user_id, -a, bid, 'Returned', today(), req.user.id);
  res.json({ ok: true });
}));

// receivables
api.get('/invoices', partner, W((req, res) => res.json({ list: allInvoices(), ...receivables() })));
api.post('/invoices', partner, W((req, res) => {
  const b = req.body; if (!b.title || !(num(b.amount) > 0)) throw httpErr(400, 'What it is for and amount are required');
  const pid = b.project_id ? Number(b.project_id) : null;
  const client = b.client || (pid ? db.prepare('SELECT client FROM projects WHERE id=?').get(pid)?.client : null);
  res.json({ id: db.prepare('INSERT INTO invoices (project_id,client,title,amount,due_date,created_by) VALUES (?,?,?,?,?,?)').run(pid, client, b.title, num(b.amount), b.due_date || null, req.user.id).lastInsertRowid });
}));
api.put('/invoices/:id', partner, W((req, res) => {
  const b = req.body; db.prepare('UPDATE invoices SET title=COALESCE(?,title), amount=COALESCE(?,amount), due_date=? WHERE id=?').run(b.title || null, b.amount ? num(b.amount) : null, b.due_date || null, req.params.id); res.json({ ok: true });
}));
api.delete('/invoices/:id', partner, W((req, res) => {
  if (db.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id=?').get(req.params.id).n) throw httpErr(400, 'It has payments recorded.');
  db.prepare('DELETE FROM invoices WHERE id=?').run(req.params.id); res.json({ ok: true });
}));
api.post('/invoices/:id/pay', partner, W((req, res) => {
  const i = invoiceOut(db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id));
  const a = num(req.body.amount) || i.balance; if (!(a > 0)) throw httpErr(400, 'Amount needed');
  const bid = Number(req.body.bank_id) || defaultBank();
  db.exec('BEGIN');
  try {
    const pid = db.prepare('INSERT INTO payments (invoice_id,amount,bank_id,date,created_by) VALUES (?,?,?,?,?)').run(i.id, a, bid, req.body.date || today(), req.user.id).lastInsertRowid;
    bankTxn(bid, a, 'client_payment', pid, `${i.project_name}: ${i.title}`, req.user.id, req.body.date);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  notify(`💰 Collected ${br(a)} from ${i.project_name} (${i.title}).`);
  res.json({ ok: true });
}));

// payroll
api.get('/payroll', partner, W((req, res) => res.json(payrollInfo())));
api.post('/employees', partner, W((req, res) => {
  const b = req.body; if (!b.name || !(num(b.gross) > 0)) throw httpErr(400, 'Name and gross salary are required');
  res.json({ id: db.prepare('INSERT INTO employees (name,role,gross,user_id) VALUES (?,?,?,?)').run(b.name, b.role || null, num(b.gross), b.user_id || null).lastInsertRowid });
}));
api.put('/employees/:id', partner, W((req, res) => {
  const b = req.body; db.prepare('UPDATE employees SET name=COALESCE(?,name), role=COALESCE(?,role), gross=COALESCE(?,gross), active=COALESCE(?,active) WHERE id=?')
    .run(b.name || null, b.role || null, b.gross ? num(b.gross) : null, b.active ?? null, req.params.id); res.json({ ok: true });
}));
api.post('/payroll/pay', partner, W((req, res) => {
  const pi = payrollInfo(); if (!pi.employees.length) throw httpErr(400, 'Add staff first');
  const bid = Number(req.body.bank_id) || defaultBank();
  const t = pi.totals, onTime = today() <= pi.payday ? 1 : 0;
  db.prepare('INSERT INTO payroll_runs (month,gross,tax,pension_emp,pension_er,net,total,bank_id,paid_at,paid_by,on_time) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(pi.month, t.gross, t.tax, t.pension_emp, t.pension_er, t.net, t.cost, bid, nowIso(), req.user.id, onTime);
  insertExpense({ project_id: null, category: 'Office staff salaries', amount: t.cost, payee: `Payroll ${pi.month}`, note: `Net ${br(t.net)}, tax ${br(t.tax)}, pension ${br(t.pension_emp + t.pension_er)}`, paid_from: 'bank', bank_id: bid }, req.user, null);
  notify(`💼 Payroll for ${pi.month} paid: ${br(t.cost)} (${pi.employees.length} staff).`);
  res.json({ ok: true });
}));

// debt book
api.get('/debts', partner, W((req, res) => {
  const list = db.prepare('SELECT * FROM debts WHERE settled_at IS NULL ORDER BY due_date IS NULL, due_date').all().map(d => {
    const bal = d.amount - d.paid;
    const status = d.due_date && d.due_date < today() ? 'Overdue' : d.paid > 0 ? 'Partly paid' : d.direction === 'we_owe' ? 'Unpaid' : 'Pending';
    return { ...d, balance: bal, status };
  });
  const rv = receivables();
  const weOwe = list.filter(d => d.direction === 'we_owe'), owed = list.filter(d => d.direction === 'owed_to_us');
  const owedTotal = owed.reduce((a, d) => a + d.balance, 0) + rv.outstanding, weOweTotal = weOwe.reduce((a, d) => a + d.balance, 0);
  res.json({ weOwe, owed, clients: { outstanding: rv.outstanding, count: allInvoices().filter(i => i.balance > 0).length }, owedTotal, weOweTotal, net: owedTotal - weOweTotal });
}));
api.post('/debts', partner, W((req, res) => {
  const b = req.body; if (!b.party || !(num(b.amount) > 0)) throw httpErr(400, 'Name and amount are required');
  const dir = b.direction === 'owed_to_us' ? 'owed_to_us' : 'we_owe';
  res.json({ id: db.prepare('INSERT INTO debts (direction,party,what,amount,due_date,created_by) VALUES (?,?,?,?,?,?)').run(dir, b.party, b.what || null, num(b.amount), b.due_date || null, req.user.id).lastInsertRowid });
}));
api.post('/debts/:id/pay', partner, W((req, res) => {
  const d = db.prepare('SELECT * FROM debts WHERE id=?').get(req.params.id); if (!d) throw httpErr(404, 'Not found');
  const a = num(req.body.amount) || (d.amount - d.paid); const bid = Number(req.body.bank_id) || defaultBank();
  bankTxn(bid, d.direction === 'we_owe' ? -a : a, 'debt', d.id, `${d.direction === 'we_owe' ? 'Paid' : 'Received from'} ${d.party}`, req.user.id);
  const paid = d.paid + a, done = paid >= d.amount - 0.5;
  db.prepare('UPDATE debts SET paid=?, settled_at=?, on_time=? WHERE id=?').run(paid, done ? nowIso() : null, done ? (!d.due_date || today() <= d.due_date ? 1 : 0) : null, d.id);
  res.json({ ok: true });
}));

// commissions
api.get('/commissions', partner, W((req, res) => {
  const list = db.prepare('SELECT c.*, p.name project_name FROM commissions c LEFT JOIN projects p ON p.id=c.project_id ORDER BY c.id DESC').all().map(c => {
    const collected = c.project_id ? db.prepare('SELECT COALESCE(SUM(pm.amount),0) s FROM payments pm JOIN invoices i ON i.id=pm.invoice_id WHERE i.project_id=?').get(c.project_id).s : 0;
    const status = c.paid >= c.amount - 0.5 ? 'Paid' : c.paid > 0 ? 'Partly paid' : collected > 0 ? 'Pending' : 'Due on collection';
    return { ...c, balance: c.amount - c.paid, status, collected };
  });
  const total = list.reduce((a, c) => a + c.amount, 0), paid = list.reduce((a, c) => a + c.paid, 0);
  res.json({ list, total, paid, payable: total - paid });
}));
api.post('/commissions', partner, W((req, res) => {
  const b = req.body; if (!b.person || !(num(b.amount) > 0)) throw httpErr(400, 'Person and amount are required');
  res.json({ id: db.prepare('INSERT INTO commissions (project_id,person,basis,amount) VALUES (?,?,?,?)').run(b.project_id || null, b.person, b.basis || null, num(b.amount)).lastInsertRowid });
}));
api.post('/commissions/:id/pay', partner, W((req, res) => {
  const c = db.prepare('SELECT * FROM commissions WHERE id=?').get(req.params.id); if (!c) throw httpErr(404, 'Not found');
  const a = num(req.body.amount) || (c.amount - c.paid);
  insertExpense({ project_id: c.project_id, category: 'Commissions', amount: a, payee: c.person, note: c.basis, paid_from: 'bank', bank_id: req.body.bank_id }, req.user, null);
  db.prepare('UPDATE commissions SET paid=paid+? WHERE id=?').run(a, c.id);
  res.json({ ok: true });
}));

// follow-ups
api.get('/followups', active, W((req, res) => {
  const mine = !isPartner(req);
  const rows = db.prepare(`SELECT f.*, u.name owner_name, u.photo_url owner_photo FROM followups f LEFT JOIN users u ON u.id=f.owner_id ${mine ? 'WHERE f.owner_id=?' : ''} ORDER BY f.due_date, f.due_time`).all(...(mine ? [req.user.id] : []));
  const t = today();
  res.json({ today: rows.filter(f => !f.done_at && f.due_date === t), overdue: rows.filter(f => !f.done_at && f.due_date < t),
    upcoming: rows.filter(f => !f.done_at && f.due_date > t), done: rows.filter(f => f.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at)).slice(0, 30) });
}));
api.post('/followups', active, W((req, res) => {
  const b = req.body; if (!b.title) throw httpErr(400, 'What to follow up is required');
  res.json({ id: db.prepare('INSERT INTO followups (kind,title,note,phone,owner_id,due_date,due_time,created_by) VALUES (?,?,?,?,?,?,?,?)')
    .run(['payment', 'client', 'supplier', 'lead'].includes(b.kind) ? b.kind : 'client', b.title, b.note || null, b.phone || null, b.owner_id || req.user.id, b.due_date || today(), b.due_time || null, req.user.id).lastInsertRowid });
}));
api.post('/followups/:id/done', active, W((req, res) => { db.prepare('UPDATE followups SET done_at=? WHERE id=?').run(req.body.undo ? null : nowIso(), req.params.id); res.json({ ok: true }); }));
api.post('/followups/:id/later', active, W((req, res) => { db.prepare('UPDATE followups SET due_date=? WHERE id=?').run(addDays(today(), Number(req.body.days) || 1), req.params.id); res.json({ ok: true }); }));

// team
api.get('/users', active, W((req, res) => {
  const cols = isPartner(req) ? '*' : 'id,name,photo_url,role,title';
  res.json(db.prepare(`SELECT ${cols} FROM users WHERE role != 'blocked' OR ? ORDER BY role='pending' DESC, role, name`).all(isPartner(req) ? 1 : 0));
}));
api.put('/users/:id', partner, W((req, res) => {
  const { role, title } = req.body;
  if (role) {
    if (!['partner', 'staff', 'pending', 'blocked'].includes(role)) throw httpErr(400, 'Bad role');
    if (Number(req.params.id) === req.user.id) throw httpErr(400, 'You cannot change your own role.');
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role, req.params.id);
  }
  if (title !== undefined) db.prepare('UPDATE users SET title=? WHERE id=?').run(title || null, req.params.id);
  res.json({ ok: true });
}));
api.post('/users/:id/unblock', partner, W((req, res) => {
  const ext = new Date(Date.now() + 24 * 3600e3).toISOString();
  db.prepare("UPDATE requests SET due_at=?, r48=0, r36=1, r24=1 WHERE user_id=? AND status='approved' AND receipt_at IS NULL AND due_at < ?").run(ext, req.params.id, nowIso());
  db.prepare('UPDATE users SET hold=0, hold_reason=NULL WHERE id=?').run(req.params.id);
  const u = db.prepare('SELECT name FROM users WHERE id=?').get(req.params.id);
  dm(Number(req.params.id), `🔓 ${req.user.name} unblocked you. You have 24 more hours for the receipt.`);
  notify(`🔓 ${req.user.name} unblocked ${u?.name}. 24 more hours for the receipt.`);
  res.json({ ok: true });
}));


// ---------- sample data (one project that touches every screen; removable) ----------
api.post('/sample', partner, W((req, res) => {
  if (setting('sample')) throw httpErr(400, 'Sample data is already loaded.');
  const ids = { banks: [], projects: [], requests: [], cash: [], followups: [], debts: [], employees: [], commissions: [] };
  const uid = req.user.id, t = today(), D = n => addDays(t, n);
  const staff = db.prepare("SELECT id FROM users WHERE role='staff' AND hold=0 LIMIT 1").get()?.id || uid;
  tx(() => {
    const bank = db.prepare("INSERT INTO banks (name,account) VALUES ('Sample Bank','Demo ···0000')").run().lastInsertRowid; ids.banks.push(bank);
    bankTxn(bank, 500000, 'opening', null, 'Sample opening balance', uid);
    const pid = db.prepare(`INSERT INTO projects (name,client,contract_value,budget,start_date,end_date,progress,status,type)
      VALUES ('Sample: Bole Office Fit-out','Sample Client PLC',900000,700000,?,?,62,'active','build')`).run(D(-30), D(4)).lastInsertRowid; ids.projects.push(pid);
    const inv = (title, amt, due) => db.prepare('INSERT INTO invoices (project_id,client,title,amount,due_date,created_by) VALUES (?,?,?,?,?,?)').run(pid, 'Sample Client PLC', title, amt, due, uid).lastInsertRowid;
    const adv = inv('Advance 40%', 360000, D(-30)); inv('2nd payment 40%', 360000, D(2)); inv('Final 20%', 180000, D(-6));
    const pay = db.prepare('INSERT INTO payments (invoice_id,amount,bank_id,date,created_by) VALUES (?,?,?,?,?)').run(adv, 360000, bank, D(-29), uid).lastInsertRowid;
    bankTxn(bank, 360000, 'client_payment', pay, 'Sample Client PLC: Advance 40%', uid, D(-29));
    const exp = (cat, amt, payee, from, holder, day) => insertExpense({ project_id: pid, category: cat, amount: amt, payee, paid_from: from, bank_id: bank, holder_id: holder, date: D(day), note: 'Sample' }, req.user, null);
    exp('Materials', 185000, 'Sample Gypsum Supplier', 'bank', null, -20); exp('Labour', 96000, 'Sample daily labour', 'bank', null, -10); exp('Subcontractors', 60000, 'Sample Electric', 'bank', null, -5);
    ids.cash.push(db.prepare('INSERT INTO cash_moves (user_id,amount,bank_id,note,date,created_by) VALUES (?,?,?,?,?,?)').run(staff, 25000, bank, 'Sample cash', D(-3), uid).lastInsertRowid);
    bankTxn(bank, -25000, 'cash_out', null, 'Sample cash given', uid, D(-3));
    exp('Transport', 3500, 'Sample transport', 'cash', staff, -2);
    const rq = (payee, amt, cat, note, by) => db.prepare('INSERT INTO requests (user_id,project_id,payee,amount,category,note) VALUES (?,?,?,?,?,?)').run(by, pid, payee, amt, cat, note).lastInsertRowid;
    ids.requests.push(rq('Sample Paint House', 14000, 'Materials', 'Sample: paint for reception (waiting for approval)', staff));
    const r2 = rq('Sample Tiles Shop', 22000, 'Materials', 'Sample: floor tiles (receipt due)', staff); ids.requests.push(r2);
    db.prepare("UPDATE requests SET status='approved', source='bank', bank_id=?, approved_by=?, approved_at=?, due_at=? WHERE id=?")
      .run(bank, uid, new Date(Date.now() - 30 * 3600e3).toISOString(), new Date(Date.now() + 18 * 3600e3).toISOString(), r2);
    const task = (title, day, status, who) => db.prepare('INSERT INTO tasks (project_id,title,day,status,assignee_id,created_by,done_at) VALUES (?,?,?,?,?,?,?)').run(pid, title, D(day), status, who, uid, status === 'done' ? nowIso() : null);
    task('Sample: gypsum ceiling, meeting room', 0, 'done', staff); task('Sample: electrical first fix', 0, 'doing', staff);
    task('Sample: primer coat, reception', 0, 'todo', uid); task('Sample: install doors', 1, 'todo', staff); task('Sample: site cleaning', -1, 'done', staff);
    const fu = (kind, title, note, day, time) => ids.followups.push(db.prepare('INSERT INTO followups (kind,title,note,phone,owner_id,due_date,due_time,created_by) VALUES (?,?,?,?,?,?,?,?)').run(kind, title, note, '+251900000000', uid, D(day), time, uid).lastInsertRowid);
    fu('payment', 'Sample: collect Br 180,000 final payment', 'Sample Client PLC, 6 days late', 0, '10:00'); fu('client', 'Sample: site walk with client', 'Show progress photos', 0, '15:00'); fu('supplier', 'Sample: confirm door delivery', 'Sample door supplier', 1, '09:00');
    const debt = (dir, party, what, amt, due) => ids.debts.push(db.prepare('INSERT INTO debts (direction,party,what,amount,due_date,created_by) VALUES (?,?,?,?,?,?)').run(dir, party, what, amt, due, uid).lastInsertRowid);
    debt('we_owe', 'Sample Gypsum Supplier', 'Sample supplier credit', 35000, D(5)); debt('owed_to_us', 'Sample staff advance', 'Sample salary advance', 5000, null);
    ids.commissions.push(db.prepare("INSERT INTO commissions (project_id,person,basis,amount) VALUES (?,'Sample: referral agent','5% of Br 900,000',45000)").run(pid).lastInsertRowid);
    ids.employees.push(db.prepare("INSERT INTO employees (name,role,gross) VALUES ('Sample Employee','Site supervisor',25000)").run().lastInsertRowid);
    setSetting('sample', JSON.stringify(ids));
  });
  res.json({ ok: true });
}));
api.delete('/sample', partner, W((req, res) => {
  const ids = JSON.parse(setting('sample') || 'null'); if (!ids) throw httpErr(400, 'No sample data to remove.');
  const del = (table, list) => list.forEach(id => db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id));
  tx(() => {
    for (const pid of ids.projects) {
      db.prepare('DELETE FROM expenses WHERE project_id=?').run(pid);
      db.prepare('DELETE FROM requests WHERE project_id=?').run(pid);
    }
    del('requests', ids.requests); del('cash_moves', ids.cash); del('followups', ids.followups); del('debts', ids.debts);
    del('commissions', ids.commissions); del('employees', ids.employees); del('projects', ids.projects);
    for (const b of ids.banks) {
      db.prepare('DELETE FROM cash_moves WHERE bank_id=?').run(b);
      db.prepare('DELETE FROM expenses WHERE bank_id=?').run(b);
      db.prepare('DELETE FROM payments WHERE bank_id=?').run(b);
      db.prepare('DELETE FROM bank_txns WHERE bank_id=?').run(b);
      db.prepare('DELETE FROM banks WHERE id=?').run(b);
    }
    db.prepare("DELETE FROM settings WHERE key='sample'").run();
  });
  db.prepare("UPDATE users SET hold=0, hold_reason=NULL WHERE hold=1").run();
  db.prepare('SELECT id FROM users').all().forEach(u => { const o = openReceipts(u.id).filter(x => Date.parse(x.due_at) < Date.now()); if (o.length) db.prepare('UPDATE users SET hold=1 WHERE id=?').run(u.id); });
  res.json({ ok: true });
}));

// CSV export
api.get('/export.csv', partner, W((req, res) => {
  const rows = expenseQuery(req, { limit: 100000 });
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Date,Project,Cost type,Category,Amount (Br),Payee,Paid from,Note,Added by'].concat(rows.map(r =>
    [r.date, r.project_name || 'Abren office', r.cost_type, r.category, r.amount, r.vendor, r.paid_from, r.note, r.by_name].map(esc).join(','))).join('\n');
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="abren-expenses.csv"').send('﻿' + csv);
}));

app.use('/api', api);
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Receipt file is too big. Max 20 MB.' });
  if (!err.status) console.error(err); res.status(err.status || 500).json({ error: err.message || 'Server error' }); });
if (require.main === module) app.listen(PORT, () => console.log(`Abren tracker v2 on :${PORT}`));
module.exports = { app, db, tick, promises };
