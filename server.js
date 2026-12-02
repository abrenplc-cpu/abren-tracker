// Abren Project Tracker: Telegram Mini App server
// One process: web app + API + SQLite database + receipt storage + Telegram bot.
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { DatabaseSync } = require('node:sqlite'); // built into Node 22, nothing to compile

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean).map(Number);
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || '';
const APP_URL = process.env.APP_URL || '';            // public https URL of this server
const MINI_APP_LINK = process.env.MINI_APP_LINK || ''; // e.g. https://t.me/AbrenTrackerBot/tracker
const DEV_USER_ID = process.env.DEV_USER_ID ? Number(process.env.DEV_USER_ID) : null; // local testing only

const RECEIPT_DIR = path.join(DATA_DIR, 'receipts');
fs.mkdirSync(RECEIPT_DIR, { recursive: true });

// ---------- database ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'abren.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,              -- Telegram user id
  name TEXT NOT NULL,
  username TEXT,
  role TEXT NOT NULL DEFAULT 'pending', -- partner | staff | pending | blocked
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  client TEXT,
  contract_value REAL NOT NULL DEFAULT 0,  -- what the client pays (Br)
  budget REAL NOT NULL DEFAULT 0,          -- expected cost (Br)
  start_date TEXT, end_date TEXT,
  progress INTEGER NOT NULL DEFAULT 0,     -- % work done
  status TEXT NOT NULL DEFAULT 'active',   -- active | on_hold | done
  last_rag TEXT,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  start_date TEXT, end_date TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  assignee TEXT,
  created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE, -- NULL = Abren company expense
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  date TEXT NOT NULL,
  vendor TEXT, note TEXT,
  receipt TEXT,                       -- file name in receipts dir
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// ---------- money / risk logic ----------
// Expected profit  = contract value - budget
// Forecast cost    = spent so far + budget still needed for the work not yet done
// Forecast profit  = contract value - forecast cost
// Green  : forecast profit at or above expected
// Yellow : up to 25% below expected
// Red    : more than 25% below expected, or a loss
function metrics(p) {
  const spent = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE project_id=?').get(p.id).s;
  const expectedProfit = p.contract_value - p.budget;
  const remaining = p.budget * (1 - Math.min(100, Math.max(0, p.progress)) / 100);
  const forecastCost = spent + remaining;
  const forecastProfit = p.contract_value - forecastCost;
  let rag = 'green';
  if (forecastProfit < 0) rag = 'red';
  else if (expectedProfit > 0) {
    const gap = (expectedProfit - forecastProfit) / expectedProfit;
    rag = gap <= 0 ? 'green' : gap <= 0.25 ? 'yellow' : 'red';
  } else if (forecastProfit < expectedProfit) rag = 'red';
  const budgetUsed = p.budget > 0 ? spent / p.budget : 0;
  // schedule: % of time passed vs % work done
  let timeUsed = null, late = false;
  if (p.start_date && p.end_date) {
    const s = Date.parse(p.start_date), e = Date.parse(p.end_date), n = Date.now();
    if (e > s) timeUsed = Math.min(1, Math.max(0, (n - s) / (e - s)));
    late = p.status !== 'done' && n > e;
  }
  return { spent, expectedProfit, forecastCost, forecastProfit, rag, budgetUsed, timeUsed, late,
           margin: p.contract_value > 0 ? forecastProfit / p.contract_value : 0 };
}

// ---------- Telegram auth ----------
function verifyInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (Date.now() / 1000 - authDate > 7 * 24 * 3600) return null; // session older than 7 days
  try { return JSON.parse(params.get('user')); } catch { return null; }
}

function upsertUser(tg) {
  const name = [tg.first_name, tg.last_name].filter(Boolean).join(' ') || tg.username || String(tg.id);
  const existing = db.prepare('SELECT * FROM users WHERE id=?').get(tg.id);
  if (!existing) {
    const role = ADMIN_IDS.includes(tg.id) ? 'partner' : 'pending';
    db.prepare('INSERT INTO users (id,name,username,role) VALUES (?,?,?,?)').run(tg.id, name, tg.username || null, role);
    if (role === 'pending') notify(`New user waiting for approval: ${name}${tg.username ? ' (@' + tg.username + ')' : ''}. Approve in Team.`);
  } else {
    db.prepare('UPDATE users SET name=?, username=? WHERE id=?').run(name, tg.username || null, tg.id);
    if (ADMIN_IDS.includes(tg.id) && existing.role !== 'partner') db.prepare("UPDATE users SET role='partner' WHERE id=?").run(tg.id);
  }
  return db.prepare('SELECT * FROM users WHERE id=?').get(tg.id);
}

function auth(req, res, next) {
  let tg = verifyInitData(req.get('X-Telegram-Init-Data'));
  if (!tg && DEV_USER_ID) tg = { id: DEV_USER_ID, first_name: 'Dev', last_name: 'User' };
  if (!tg) return res.status(401).json({ error: 'Open this app from Telegram.' });
  req.user = upsertUser(tg);
  if (req.user.role === 'blocked') return res.status(403).json({ error: 'Access removed.' });
  next();
}
const active = (req, res, next) => ['partner', 'staff'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Waiting for a partner to approve your access.' });
const partner = (req, res, next) => req.user.role === 'partner' ? next() : res.status(403).json({ error: 'Partners only.' });

// ---------- bot (optional, needs BOT_TOKEN) ----------
let bot = null;
if (BOT_TOKEN && !DEV_USER_ID && !process.env.DISABLE_BOT) {
  const { Bot, InputFile } = require('grammy');
  bot = new Bot(BOT_TOKEN);
  bot.command('start', ctx => {
    const url = MINI_APP_LINK || APP_URL;
    if (ctx.chat.type === 'private' && APP_URL) {
      return ctx.reply('Abren Project Tracker', { reply_markup: { inline_keyboard: [[{ text: 'Open tracker', web_app: { url: APP_URL } }]] } });
    }
    return ctx.reply(url ? `Open the Abren Project Tracker: ${url}` : 'Tracker link not set.');
  });
  bot.command('chatid', ctx => ctx.reply(`Chat id: ${ctx.chat.id}`));
  bot.catch(err => console.error('bot error', err.message));
  bot.start({ drop_pending_updates: true });
  if (APP_URL) bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Tracker', web_app: { url: APP_URL } } }).catch(() => {});
  bot.InputFile = InputFile;
}
function notify(text, receiptFile) {
  if (!bot || !GROUP_CHAT_ID) return;
  const p = receiptFile
    ? bot.api.sendPhoto(GROUP_CHAT_ID, new bot.InputFile(path.join(RECEIPT_DIR, receiptFile)), { caption: text })
    : bot.api.sendMessage(GROUP_CHAT_ID, text);
  p.catch(e => console.error('notify failed', e.message));
}
const br = n => 'Br ' + Math.round(n).toLocaleString('en-US');
function checkRag(projectId) {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
  if (!p) return;
  const m = metrics(p);
  if (p.last_rag && p.last_rag !== m.rag) {
    const icon = { green: '🟢', yellow: '🟡', red: '🔴' }[m.rag];
    notify(`${icon} ${p.name} is now ${m.rag.toUpperCase()}. Forecast profit ${br(m.forecastProfit)} vs expected ${br(m.expectedProfit)}.`);
  }
  db.prepare('UPDATE projects SET last_rag=? WHERE id=?').run(m.rag, p.id);
}

// ---------- app ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const upload = multer({
  storage: multer.diskStorage({
    destination: RECEIPT_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + (path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg')),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/|^application\/pdf$/.test(file.mimetype)),
});

const api = express.Router();
api.use(auth);

api.get('/me', (req, res) => res.json(req.user));

const isPartner = req => req.user.role === 'partner';
function projectOut(p, req) {
  const m = metrics(p);
  if (isPartner(req)) return { ...p, ...m };
  // staff: schedule and progress only, no money
  return { id: p.id, name: p.name, client: p.client, start_date: p.start_date, end_date: p.end_date, progress: p.progress, status: p.status, timeUsed: m.timeUsed, late: m.late };
}

api.get('/dashboard', active, (req, res) => {
  const projects = db.prepare("SELECT * FROM projects ORDER BY status='done', end_date").all().map(p => projectOut(p, req));
  const out = { projects };
  if (isPartner(req)) {
    const month = new Date().toISOString().slice(0, 7);
    out.overheadMonth = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE project_id IS NULL AND substr(date,1,7)=?").get(month).s;
    out.overheadTotal = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE project_id IS NULL').get().s;
    const act = projects;
    out.totals = {
      contract: act.reduce((a, p) => a + p.contract_value, 0),
      spent: act.reduce((a, p) => a + p.spent, 0),
      expectedProfit: act.reduce((a, p) => a + p.expectedProfit, 0),
      forecastProfit: act.reduce((a, p) => a + p.forecastProfit, 0),
    };
  }
  out.recent = expenseQuery(req, { limit: 8 });
  res.json(out);
});

api.get('/projects/:id', active, (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id=? ORDER BY start_date, id').all(p.id);
  const byCat = isPartner(req) ? db.prepare('SELECT category, SUM(amount) total FROM expenses WHERE project_id=? GROUP BY category ORDER BY total DESC').all(p.id) : [];
  res.json({ project: projectOut(p, req), tasks, byCategory: byCat, expenses: expenseQuery(req, { project: p.id }) });
});

const num = v => (v === '' || v == null ? 0 : Number(v));
api.post('/projects', partner, (req, res) => {
  const b = req.body;
  if (!b.name) return res.status(400).json({ error: 'Name is required' });
  const r = db.prepare('INSERT INTO projects (name,client,contract_value,budget,start_date,end_date,progress,status,created_by) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(b.name, b.client || null, num(b.contract_value), num(b.budget), b.start_date || null, b.end_date || null, num(b.progress), b.status || 'active', req.user.id);
  checkRag(r.lastInsertRowid);
  res.json({ id: r.lastInsertRowid });
});
api.put('/projects/:id', partner, (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const b = { ...p, ...req.body };
  db.prepare('UPDATE projects SET name=?,client=?,contract_value=?,budget=?,start_date=?,end_date=?,progress=?,status=? WHERE id=?')
    .run(b.name, b.client, num(b.contract_value), num(b.budget), b.start_date || null, b.end_date || null, Math.min(100, Math.max(0, num(b.progress))), b.status, p.id);
  checkRag(p.id);
  res.json({ ok: true });
});
api.delete('/projects/:id', partner, (req, res) => {
  const files = db.prepare('SELECT receipt FROM expenses WHERE project_id=? AND receipt IS NOT NULL').all(req.params.id);
  db.prepare('DELETE FROM projects WHERE id=?').run(req.params.id);
  files.forEach(f => fs.rm(path.join(RECEIPT_DIR, f.receipt), () => {}));
  res.json({ ok: true });
});

// schedule tasks: partners manage; staff may update progress
api.post('/tasks', partner, (req, res) => {
  const b = req.body;
  if (!b.title || !b.project_id) return res.status(400).json({ error: 'Title and project are required' });
  const r = db.prepare('INSERT INTO tasks (project_id,title,start_date,end_date,progress,assignee,created_by) VALUES (?,?,?,?,?,?,?)')
    .run(b.project_id, b.title, b.start_date || null, b.end_date || null, num(b.progress), b.assignee || null, req.user.id);
  res.json({ id: r.lastInsertRowid });
});
api.put('/tasks/:id', active, (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  const b = isPartner(req) ? { ...t, ...req.body } : { ...t, progress: req.body.progress ?? t.progress };
  db.prepare('UPDATE tasks SET title=?,start_date=?,end_date=?,progress=?,assignee=? WHERE id=?')
    .run(b.title, b.start_date || null, b.end_date || null, Math.min(100, Math.max(0, num(b.progress))), b.assignee || null, t.id);
  // project progress follows its tasks (average)
  const avg = db.prepare('SELECT AVG(progress) a FROM tasks WHERE project_id=?').get(t.project_id).a;
  if (avg != null) { db.prepare('UPDATE projects SET progress=? WHERE id=?').run(Math.round(avg), t.project_id); checkRag(t.project_id); }
  res.json({ ok: true });
});
api.delete('/tasks/:id', partner, (req, res) => { db.prepare('DELETE FROM tasks WHERE id=?').run(req.params.id); res.json({ ok: true }); });

// expenses: anyone active may add; staff see their own; partners see all
function expenseQuery(req, { project, abren, limit } = {}) {
  const where = [], args = [];
  if (project) { where.push('e.project_id=?'); args.push(project); }
  if (abren) where.push('e.project_id IS NULL');
  if (!isPartner(req)) { where.push('e.created_by=?'); args.push(req.user.id); }
  const sql = `SELECT e.*, u.name AS by_name, p.name AS project_name FROM expenses e
    JOIN users u ON u.id=e.created_by LEFT JOIN projects p ON p.id=e.project_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.date DESC, e.id DESC ${limit ? 'LIMIT ' + Number(limit) : 'LIMIT 500'}`;
  return db.prepare(sql).all(...args);
}
api.get('/expenses', active, (req, res) => {
  res.json(expenseQuery(req, { project: req.query.project && req.query.project !== 'abren' ? Number(req.query.project) : null, abren: req.query.project === 'abren' }));
});
api.post('/expenses', active, upload.single('receipt'), (req, res) => {
  const b = req.body;
  const amount = Number(b.amount);
  if (!(amount > 0) || !b.category || !b.date) return res.status(400).json({ error: 'Amount, category and date are required' });
  const projectId = b.project_id && b.project_id !== 'abren' ? Number(b.project_id) : null;
  if (projectId === null && !isPartner(req)) return res.status(403).json({ error: 'Only partners can add Abren office expenses.' });
  const r = db.prepare('INSERT INTO expenses (project_id,category,amount,date,vendor,note,receipt,created_by) VALUES (?,?,?,?,?,?,?,?)')
    .run(projectId, b.category, amount, b.date, b.vendor || null, b.note || null, req.file ? req.file.filename : null, req.user.id);
  const pname = projectId ? db.prepare('SELECT name FROM projects WHERE id=?').get(projectId)?.name : 'Abren office';
  notify(`🧾 ${req.user.name} added ${br(amount)} · ${b.category} · ${pname}${b.vendor ? ' · ' + b.vendor : ''}`, req.file && /^image\//.test(req.file.mimetype) ? req.file.filename : null);
  if (projectId) checkRag(projectId);
  res.json({ id: r.lastInsertRowid });
});
api.delete('/expenses/:id', active, (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
  if (!e) return res.status(404).json({ error: 'Not found' });
  if (!isPartner(req) && e.created_by !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  db.prepare('DELETE FROM expenses WHERE id=?').run(e.id);
  if (e.receipt) fs.rm(path.join(RECEIPT_DIR, e.receipt), () => {});
  if (e.project_id) checkRag(e.project_id);
  res.json({ ok: true });
});
api.get('/receipts/:id', active, (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
  if (!e || !e.receipt) return res.status(404).end();
  if (!isPartner(req) && e.created_by !== req.user.id) return res.status(403).end();
  res.sendFile(path.join(RECEIPT_DIR, path.basename(e.receipt)));
});

// team
api.get('/users', partner, (req, res) => res.json(db.prepare("SELECT * FROM users ORDER BY role='pending' DESC, name").all()));
api.put('/users/:id', partner, (req, res) => {
  const role = req.body.role;
  if (!['partner', 'staff', 'pending', 'blocked'].includes(role)) return res.status(400).json({ error: 'Bad role' });
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'You cannot change your own role.' });
  db.prepare('UPDATE users SET role=? WHERE id=?').run(role, req.params.id);
  res.json({ ok: true });
});

// CSV export for accounting
api.get('/export.csv', partner, (req, res) => {
  const rows = expenseQuery(req, {});
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Date,Project,Category,Amount (Br),Vendor,Note,Added by'].concat(rows.map(r =>
    [r.date, r.project_name || 'Abren office', r.category, r.amount, r.vendor, r.note, r.by_name].map(esc).join(','))).join('\n');
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="abren-expenses.csv"').send(csv);
});

app.use('/api', api);
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message || 'Server error' }); });
app.listen(PORT, () => console.log(`Abren tracker on :${PORT}`));
