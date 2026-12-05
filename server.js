// Abren Tracker v3: Telegram Mini App server
// Web app + shared data for the 3 partners + sealed activity log + file storage + Mimi AI + Telegram bot.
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
const AI_KEY = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';       // receipts
const MIMI_MODEL = process.env.MIMI_MODEL || 'claude-sonnet-5-5';  // answers and reports
const DEV = process.env.DEV === '1';                               // local testing only, never on Railway
const VERSION = '5.3';
const PARTNER_IDS = ['BF', 'MT', 'AG'];
const NAMES = { BF: 'Bereketeab F.', MT: 'Matyos T.', AG: 'Amenti G.' };
const TZ_H = 3;

const FILE_DIR = path.join(DATA_DIR, 'files3');
fs.mkdirSync(FILE_DIR, { recursive: true });
const FILE_KEY = crypto.createHash('sha256').update('files:' + (BOT_TOKEN || 'dev')).digest();

// ---------- time and Ethiopian calendar ----------
const local = (d = new Date()) => new Date(d.getTime() + TZ_H * 3600e3);
const today = () => local().toISOString().slice(0, 10);
const MONTHS = ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miyazya', 'Ginbot', 'Sene', 'Hamle', 'Nehase', 'Pagume'];
function eth(d = local()) {
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const a = Math.floor((14 - m) / 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
  const j = day + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  const r = (j - 1723856) % 1461, n = r % 365 + 365 * Math.floor(r / 1460);
  return { y: 4 * Math.floor((j - 1723856) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460), m: Math.floor(n / 30) + 1, d: n % 30 + 1 };
}
const br = n => 'Br ' + Math.round(n || 0).toLocaleString('en-US');

// ---------- database ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'abren3.db'));
db.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS doc (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, data TEXT NOT NULL, ctx TEXT, updated_by TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS members (tg_id INTEGER PRIMARY KEY, pid TEXT UNIQUE NOT NULL, tg_name TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS ledger (n INTEGER PRIMARY KEY, who TEXT NOT NULL, what TEXT NOT NULL, amt REAL, kind TEXT, h TEXT NOT NULL, by_tg INTEGER, at TEXT DEFAULT (datetime('now')));
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'The activity log is sealed'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'The activity log is sealed'); END;
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, by_pid TEXT, ai TEXT, at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);`);
// v3.1: the first version started with sample data. Remove it once so the 3 partners start from zero.
{ const d = db.prepare('SELECT data FROM doc WHERE id=1').get();
  if (d && !JSON.parse(d.data).real) {
    db.exec(`DROP TRIGGER IF EXISTS ledger_no_delete; DELETE FROM ledger; DELETE FROM doc;
      CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'The activity log is sealed'); END;`);
    console.log('Sample data removed. Starting real records.');
  } }
// Free a partner name if that Telegram ID was removed from ADMIN_IDS (e.g. a test account).
if (ADMIN_IDS.length) for (const m of db.prepare('SELECT tg_id,pid FROM members').all())
  if (!ADMIN_IDS.includes(m.tg_id) && !(m.tg_id in FIXED_IDS())) { db.prepare('DELETE FROM members WHERE tg_id=?').run(m.tg_id); console.log('Released ' + m.pid + ' from removed ID ' + m.tg_id); }
function FIXED_IDS() { return Object.fromEntries((process.env.PARTNERS || '').split(',').map(x => x.split(':').map(y => y.trim())).filter(x => x.length === 2).map(([p, id]) => [Number(id), p])); }
const kv = k => db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v || null;
const setKv = (k, v) => db.prepare('INSERT INTO kv (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v);
const getDoc = () => db.prepare('SELECT * FROM doc WHERE id=1').get() || null;

// same hash as the app: FNV-1a over previous hash + entry
function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, '0'); }
function chainOk(list) { let prev = '00000000'; for (const e of list) { if (e.h !== fnv(prev + JSON.stringify([e.n, e.who, e.what, e.amt]))) return false; prev = e.h; } return true; }

// ---------- Telegram login ----------
function verifyInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash'); if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  if (Date.now() / 1000 - Number(params.get('auth_date') || 0) > 7 * 24 * 3600) return null;
  try { return JSON.parse(params.get('user')); } catch { return null; }
}
// Optional PARTNERS variable "BF:123,MT:456,AG:789" fixes who is who. Otherwise each person in ADMIN_IDS picks their name once.
const FIXED = Object.fromEntries((process.env.PARTNERS || '').split(',').map(s => s.split(':').map(x => x.trim())).filter(x => x.length === 2 && PARTNER_IDS.includes(x[0])).map(([p, id]) => [Number(id), p]));
const allowed = id => ADMIN_IDS.includes(id) || id in FIXED;
function auth(req, res, next) {
  let tg = verifyInitData(req.get('X-Telegram-Init-Data'));
  if (!tg && DEV) { const p = req.get('X-Dev-As') || 'BF'; tg = { id: 1000 + PARTNER_IDS.indexOf(p), first_name: NAMES[p] }; if (!db.prepare('SELECT 1 FROM members WHERE pid=?').get(p)) db.prepare('INSERT OR IGNORE INTO members (tg_id,pid,tg_name) VALUES (?,?,?)').run(tg.id, p, tg.first_name); }
  if (!tg) return res.status(401).json({ error: 'Open this app from Telegram.' });
  if (!DEV && !allowed(tg.id)) return res.status(403).json({ error: 'This tracker is for the Abren team only.', tgId: tg.id });
  if (FIXED[tg.id]) db.prepare('INSERT INTO members (tg_id,pid,tg_name) VALUES (?,?,?) ON CONFLICT(tg_id) DO UPDATE SET pid=excluded.pid').run(tg.id, FIXED[tg.id], tg.first_name || '');
  const m = db.prepare('SELECT * FROM members WHERE tg_id=?').get(tg.id);
  if (m) db.prepare('UPDATE members SET last_seen=? WHERE tg_id=?').run(new Date().toISOString(), tg.id);
  req.tg = tg; req.pid = m ? m.pid : null; next();
}
const member = (req, res, next) => req.pid ? next() : res.status(409).json({ error: 'pick', taken: db.prepare('SELECT pid FROM members').all().map(r => r.pid), names: NAMES });

// ---------- bot ----------
let bot = null;
if (BOT_TOKEN && !DEV && !process.env.DISABLE_BOT) {
  const { Bot, InputFile } = require('grammy');
  bot = new Bot(BOT_TOKEN); bot.InputFile = InputFile;
  const open = APP_URL ? { reply_markup: { inline_keyboard: [[{ text: 'Open Abren Tracker', web_app: { url: APP_URL } }]] } } : {};
  bot.command('start', ctx => ctx.chat.type === 'private' ? ctx.reply(`Abren Tracker\nYour Telegram ID: ${ctx.from.id}`, open) : ctx.reply(APP_URL ? `Open the tracker: ${APP_URL}` : 'Tracker link not set.'));
  bot.command('chatid', ctx => ctx.reply(`Chat id: ${ctx.chat.id}`));
  bot.command('myid', ctx => ctx.reply(`Your Telegram ID: ${ctx.from.id}`));
  // Telegram topics: type "/here requests" inside a topic and that kind of update goes there.
  bot.command('here', ctx => {
    if (ctx.chat.type === 'private') return ctx.reply('Use this inside your group, in the topic you want.');
    if (!allowed(ctx.from.id)) return ctx.reply('Only the team can set topics.');
    const kind = (ctx.match || '').trim().toLowerCase();
    if (!TOPIC_KINDS[kind]) return ctx.reply('Type one of:\n/here requests\n/here expenses\n/here site\n/here money\n/here mimi\n/here all\n\nPerson topics:\n/here bereketeab\n/here matyos\n/here amenti');
    setKv('group', String(ctx.chat.id));
    setKv('topic_' + kind, String(ctx.message.message_thread_id || ''));
    ctx.reply(`✅ ${TOPIC_KINDS[kind]} will be posted in this ${ctx.message.message_thread_id ? 'topic' : 'chat'}.`);
  });
  bot.command('topics', ctx => ctx.reply(Object.entries(TOPIC_KINDS).map(([k, v]) => `${v}: ${kv('topic_' + k) ? 'set' : k === 'all' ? 'not set' : 'uses "all"'}`).join('\n')));
  bot.catch(e => console.error('bot error', e.message));
  bot.start({ drop_pending_updates: true });
  if (APP_URL) bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Tracker', web_app: { url: APP_URL } } }).catch(() => {});
}
const PERSON_TOPIC = { BF: 'bereketeab', MT: 'matyos', AG: 'amenti' };
// Sends to the topic for this kind of update, and also to the topic of the partner who did it.
function toGroup(text, photoId, kind = 'all', who = null) {
  const chat = kv('group') || GROUP_CHAT_ID;
  if (!bot || !chat) return;
  const threads = new Set([Number(kv('topic_' + kind) || kv('topic_all') || 0), Number(kv('topic_all') || 0)]);
  if (who && PERSON_TOPIC[who] && kv('topic_' + PERSON_TOPIC[who])) threads.add(Number(kv('topic_' + PERSON_TOPIC[who])));
  const f = photoId && db.prepare('SELECT * FROM files WHERE id=?').get(photoId);
  for (const th of threads) {
    const extra = th ? { message_thread_id: th } : {};
    const p = f && f.mime.startsWith('image/') ? bot.api.sendPhoto(chat, new bot.InputFile(path.join(FILE_DIR, f.id)), { caption: text, ...extra }) : bot.api.sendMessage(chat, text, extra);
    p.catch(e => console.error('group message failed', e.message));
  }
}

// Personal Telegram notifications to partners (not to the person who did it), following each partner's settings in the app.
function dmPartners(text, actor, pref, data) {
  if (!bot) return;
  for (const m of db.prepare('SELECT tg_id,pid FROM members').all()) {
    if (m.pid === actor) continue;
    const n = ((data && data.notif) || {})[m.pid] || {};
    if (n[pref] === false) continue;
    bot.api.sendMessage(m.tg_id, text).catch(() => {});
  }
}
// ---------- AI ----------
async function claude(model, content, max = 600, system) {
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
    headers: { 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: max, ...(system ? { system } : {}), messages: [{ role: 'user', content }] }), signal: AbortSignal.timeout(30000) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || String(r.status));
  return (j.content || []).map(c => c.text || '').join('').trim();
}
const MIMI_RULES = `You are Mimi, the AI accountant inside the Abren Design and Construction PLC tracker (Addis Ababa, Ethiopia).
You help the 3 partners with anything they ask: tax, VAT, accounting, money, projects, construction business questions, or a quick general question.
You never see the team chat, only the finance snapshot below.
Rules:
- For Abren's own numbers, use only FACTS and the FINANCE SNAPSHOT. Never invent a company figure; if it is not there, say you do not have it yet and where to add it in the app.
- General knowledge questions you answer from what you know, briefly.
- Money is in Birr, written like "Br 12,500". Dates use the Ethiopian calendar first.
- Ethiopian rules the app already applies: VAT 15%, monthly returns due day 30 of the next Ethiopian month, pension 7% employee and 11% employer, 2025 income tax brackets. TOT no longer exists.
- Be short and plain: at most 6 lines, no long dashes, no markdown headings. Give the action to take.
- You are not a licensed accountant. For a legal or penalty question, say to confirm with the company accountant.`;

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '6mb' }));
const api = express.Router();
const W = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

api.get('/me', auth, (req, res) => {
  const members = db.prepare('SELECT pid,last_seen FROM members').all();
  res.json({ pid: req.pid, tgId: req.tg.id, taken: members.map(m => m.pid), names: NAMES, ai: !!AI_KEY, version: VERSION });
});
api.post('/claim', auth, (req, res) => {
  const p = req.body.pid;
  if (req.pid) return res.json({ pid: req.pid });
  if (!PARTNER_IDS.includes(p)) return res.status(400).json({ error: 'Pick a partner.' });
  if (db.prepare('SELECT 1 FROM members WHERE pid=?').get(p)) return res.status(409).json({ error: 'That name is already taken. Ask the others.' });
  db.prepare('INSERT INTO members (tg_id,pid,tg_name,last_seen) VALUES (?,?,?,?)').run(req.tg.id, p, req.tg.first_name || '', new Date().toISOString());
  toGroup(`🔑 ${NAMES[p]} joined the Abren Tracker.`, null, 'all', p);
  res.json({ pid: p });
});

function presence() {
  const out = {};
  for (const m of db.prepare('SELECT pid,last_seen FROM members').all()) {
    const mins = m.last_seen ? (Date.now() - Date.parse(m.last_seen)) / 60000 : Infinity;
    out[m.pid] = { online: mins < 3, seen: mins < 3 ? 'Online' : mins < 60 ? `Last seen ${Math.round(mins)}m ago` : mins < 1440 ? `Last seen ${Math.round(mins / 60)}h ago` : m.last_seen ? `Last seen ${Math.round(mins / 1440)}d ago` : 'Not joined yet' };
  }
  for (const p of PARTNER_IDS) out[p] ||= { online: false, seen: 'Not joined yet' };
  return out;
}
api.get('/state', auth, member, (req, res) => {
  const d = getDoc(); const since = Number(req.query.since || -1);
  if (d && since === d.version) return res.json({ version: d.version, same: true, presence: presence() });
  res.json({ version: d ? d.version : 0, data: d ? JSON.parse(d.data) : null, presence: presence() });
});

// Save the shared data. Checks: no lost updates, the activity log only grows, new log lines are signed by the person saving.
const TOPIC_KINDS = { requests: 'Money requests', expenses: 'Expenses and receipts', site: 'Site reports, materials, deliveries, problems, tasks', mimi: 'Mimi: tax alerts, payday, monthly report', money: 'Money in and out, approvals, payroll, taxes paid', bereketeab: 'Everything Bereketeab does', matyos: 'Everything Matyos does', amenti: 'Everything Amenti does', all: 'Everything else' };
const TOPIC_OF = { req: 'requests', exp: 'expenses', site: 'site', material: 'site', delivery: 'site', problem: 'site', task: 'site', note: 'site', mimi: 'mimi' };
const CHAT_LABEL = { req: 'Money request', exp: 'Expense', site: 'Site report', material: 'Materials needed', delivery: 'Delivery', problem: '⚠️ Problem', task: 'Task', note: 'Note', mimi: 'Mimi' };
api.post('/state', auth, member, (req, res) => {
  const { version, data, ctx } = req.body || {};
  if (!data || !Array.isArray(data.ledger)) return res.status(400).json({ error: 'Bad data' });
  const cur = getDoc();
  const curVer = cur ? cur.version : 0;
  if (version !== curVer) return res.status(409).json({ error: 'conflict', version: curVer, data: cur ? JSON.parse(cur.data) : null });
  const old = cur ? JSON.parse(cur.data) : { ledger: [], chat: [], reports: [], reqs: [] };
  // activity log is append-only
  for (let i = 0; i < old.ledger.length; i++) if (!data.ledger[i] || data.ledger[i].h !== old.ledger[i].h) return res.status(400).json({ error: 'The activity log cannot be changed or deleted.' });
  if (!chainOk(data.ledger)) return res.status(400).json({ error: 'The activity log seal does not match.' });
  const added = data.ledger.slice(old.ledger.length);
  for (const e of added) if (cur && e.who !== req.pid && e.who !== 'MIMI') return res.status(400).json({ error: 'You can only add log lines in your own name.' });
  const ver = curVer + 1;
  try {
    db.exec('BEGIN');
    if (cur) db.prepare('UPDATE doc SET version=?, data=?, ctx=COALESCE(?,ctx), updated_by=?, updated_at=? WHERE id=1').run(ver, JSON.stringify(data), ctx ? JSON.stringify(ctx) : null, req.pid, new Date().toISOString());
    else db.prepare('INSERT INTO doc (id,version,data,ctx,updated_by,updated_at) VALUES (1,?,?,?,?,?)').run(ver, JSON.stringify(data), ctx ? JSON.stringify(ctx) : null, req.pid, new Date().toISOString());
    const ins = db.prepare('INSERT OR IGNORE INTO ledger (n,who,what,amt,kind,h,by_tg) VALUES (?,?,?,?,?,?,?)');
    for (const e of (cur ? added : data.ledger)) ins.run(e.n, e.who, e.what, e.amt || 0, e.kind || 'info', e.h, req.tg.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  // every new activity-log line that matters goes to Telegram too: approvals, money in and out, changes
  if (cur) for (const e of added) {
    if (e.kind === 'req' || e.kind === 'info' && !e.amt) continue; // requests already go out from the chat card
    const icon = { in: '🟢', out: '🔴', ok: '✅', no: '❌', edit: '✏️', info: 'ℹ️' }[e.kind] || '•';
    const kind = e.kind === 'ok' || e.kind === 'no' ? 'requests' : 'money';
    dmPartners(`${icon} ${e.what}${e.amt ? ' · ' + br(e.amt) : ''}\n${NAMES[e.who] || 'Mimi'}`, e.who, 'dm', data);
    toGroup(`${icon} ${e.what}${e.amt ? '\n' + (e.kind === 'in' ? '+' : e.kind === 'out' ? '−' : '') + br(e.amt) : ''}\n${NAMES[e.who] || 'Mimi'} · log #${e.n}`, null, kind, e.who);
  }
  // tell the Telegram group about new reports and requests (not plain chat)
  if (cur) for (const c of (data.chat || []).slice((old.chat || []).length)) {
    if (c.k === 'text') {
      const nm = NAMES[c.by] || 'Mimi', body = String(c.text || '').slice(0, 300), rq = c.rq || null;
      if (c.ask && rq) { const t = `❓ ${nm} asks ${NAMES[rq.by] || ''} about: ${String(rq.text || '').slice(0, 80)}\n\n${body}\n\nReply in the app chat.`; toGroup(t, null, 'requests', rq.by); dmPartners(t, c.by, 'dm', data); continue; }
      if (rq) { dmPartners(`↩ ${nm} replied to ${NAMES[rq.by] || 'Mimi'} ("${String(rq.text || '').slice(0, 60)}"):\n${body}`, c.by, 'chat', data); continue; }
      dmPartners(`💬 ${nm}: ${body}`, c.by, 'chat', data); continue;
    }
    const who = NAMES[c.by] || 'Mimi';
    let text = `${CHAT_LABEL[c.k] || 'Update'} from ${who}`, photo = null;
    if (c.k === 'req') { const r = (data.reqs || []).find(x => x.id === c.ref); if (r) text += `\n${br(r.amt)} to ${r.payee}\n${r.why || ''}\n${r.amt > 100000 ? 'Needs both other partners' : 'Needs one other partner'}. Approve in the app.`; }
    else if (c.k === 'exp') { const r = (data.reports || []).find(x => x.id === c.ref); if (r) { text += `\n${r.cat} · ${br(r.amt)}${r.payee ? ' · ' + r.payee : ''}`; photo = (r.fids || [])[0]; } }
    else text += `\n${c.title || ''}${c.text ? '\n' + c.text : ''}`;
    toGroup(text, photo, TOPIC_OF[c.k] || 'all', c.by);
    dmPartners(text, c.by, 'dm', data);
  }
  res.json({ version: ver });
});

// files: receipts, transfer screenshots, site photos
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
const sign = id => crypto.createHmac('sha256', FILE_KEY).update(id).digest('hex').slice(0, 24);
api.post('/upload', auth, member, upload.single('file'), W(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  const mime = req.file.mimetype || 'application/octet-stream';
  if (!/^image\/|application\/pdf/.test(mime)) return res.status(400).json({ error: 'Photos or PDF only' });
  const id = crypto.randomUUID();
  fs.writeFileSync(path.join(FILE_DIR, id), req.file.buffer);
  db.prepare('INSERT INTO files (id,name,mime,size,by_pid) VALUES (?,?,?,?,?)').run(id, req.file.originalname || '', mime, req.file.size, req.pid);
  let ai = null;
  if (AI_KEY && req.query.read === '1') {
    try {
      const isPdf = mime === 'application/pdf';
      const media = isPdf ? 'application/pdf' : (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime) ? mime : 'image/jpeg');
      const text = await claude(AI_MODEL, [
        { type: isPdf ? 'document' : 'image', source: { type: 'base64', media_type: media, data: req.file.buffer.toString('base64') } },
        { type: 'text', text: 'This is a receipt, invoice or bank transfer screenshot from Ethiopia (Amharic or English, may use the Ethiopian calendar). Reply with JSON only: {"kind":"vat_receipt"|"receipt"|"transfer"|"other","supplier":string|null,"tin":string|null,"total":number|null,"vat":number|null,"date":"YYYY-MM-DD" Gregorian|null,"from":string|null,"to":string|null}. total is the full amount paid or transferred in Birr. For a transfer, from is the sender name and bank, to is the receiver name and bank or account. vat is the VAT amount printed on it, or null if none is printed.' }], 300);
      const m = text.match(/\{[\s\S]*\}/); ai = m ? JSON.parse(m[0]) : null;
      db.prepare('UPDATE files SET ai=? WHERE id=?').run(JSON.stringify(ai), id);
    } catch (e) { console.error('receipt read failed', e.message); }
  }
  res.json({ id, url: `/f/${id}?k=${sign(id)}`, ai });
}));
app.get('/f/:id', (req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id);
  if (!f || req.query.k !== sign(f.id)) return res.status(404).end();
  res.type(f.mime).set('Cache-Control', 'private, max-age=86400').sendFile(path.join(FILE_DIR, f.id));
});

// Mimi: the app sends the question and the numbers it computed; Mimi only explains them.
api.post('/mimi', auth, member, W(async (req, res) => {
  const q = String(req.body.q || '').slice(0, 500), facts = String(req.body.facts || '').slice(0, 2000);
  const d = getDoc(); const ctx = d && d.ctx ? d.ctx.slice(0, 6000) : '{}';
  if (!AI_KEY) return res.json({ text: facts, ai: false });
  try {
    const e = eth();
    const text = await claude(MIMI_MODEL, `TODAY: ${MONTHS[e.m - 1]} ${e.d}, ${e.y} (Ethiopian), ${today()} (Gregorian)\nASKED BY: ${NAMES[req.pid]}\nFACTS (from the app, exact):\n${facts}\nFINANCE SNAPSHOT (JSON):\n${ctx}\n\nQUESTION: ${q}`, 500, MIMI_RULES);
    res.json({ text, ai: true });
  } catch (err) { console.error('mimi failed', err.message); res.json({ text: facts, ai: false, err: err.message.slice(0, 160) }); }
}));

// bank statement reader: returns lines for reconciliation
api.post('/statement', auth, member, upload.single('file'), W(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  if (!AI_KEY) return res.status(400).json({ error: 'Mimi AI is not connected, so type the closing balance.' });
  const mime = req.file.mimetype || ''; const isPdf = mime === 'application/pdf';
  const media = isPdf ? 'application/pdf' : (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime) ? mime : 'image/jpeg');
  try {
    const text = await claude(AI_MODEL, [
      { type: isPdf ? 'document' : 'image', source: { type: 'base64', media_type: media, data: req.file.buffer.toString('base64') } },
      { type: 'text', text: 'This is an Ethiopian bank statement (CBE, Awash or another bank). Reply with JSON only: {"closing":number|null,"lines":[{"date":"YYYY-MM-DD","desc":string,"amt":number}]}. amt is positive for money in (credit) and negative for money out (debit), in Birr. closing is the last balance shown. At most 60 lines.' }], 2500);
    const m = text.match(/\{[\s\S]*\}/); const j = m ? JSON.parse(m[0]) : null;
    if (!j || !Array.isArray(j.lines)) return res.status(422).json({ error: 'Could not read the statement. Type the balance.' });
    res.json(j);
  } catch (e) { console.error('statement failed', e.message); res.status(500).json({ error: 'Could not read the statement. Type the balance.' }); }
}));
// send a generated document to the person's Telegram as an HTML file (open it, then print to PDF)
api.post('/senddoc', auth, member, W(async (req, res) => {
  if (!bot) return res.status(400).json({ error: 'The bot is not running.' });
  const html = String(req.body.html || '').slice(0, 2e6), title = String(req.body.title || 'Abren document').replace(/[^\w .·-]+/g, '').slice(0, 80) || 'Abren document';
  await bot.api.sendDocument(req.tg.id, new bot.InputFile(Buffer.from(html, 'utf8'), title + '.html'), { caption: '📄 ' + title + '\nOpen it and use Print or Share to save as PDF.' });
  res.json({ ok: true });
}));
// manual backup to the person who asks
api.post('/backup', auth, member, W(async (req, res) => { await backupNow(req.tg.id, 'Backup you asked for'); res.json({ ok: true }); }));

api.get('/health', (req, res) => res.json({ ok: true, version: VERSION, ai: !!AI_KEY, bot: !!bot }));
app.use('/api', api);
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: false, lastModified: false, setHeaders: (res, p) => { if (p.endsWith('.html')) res.set('Cache-Control', 'no-store, no-cache, must-revalidate'); } }));
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: err.message || 'Server error' }); });

// ---------- backups and reminders ----------
async function backupNow(chatId, label) {
  if (!bot || !chatId) throw Object.assign(new Error('Backups need the bot and a chat.'), { status: 400 });
  const file = path.join(DATA_DIR, `abren3-backup-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  try { await bot.api.sendDocument(chatId, new bot.InputFile(file, `abren-tracker-v3-${today()}.db`), { caption: `🗄 ${label} ${today()}\nKeep this file. It restores everything.` }); }
  finally { fs.rm(file, { force: true }, () => {}); }
}
const ekey = e => e.y + '-' + e.m;
function docData() { const d = getDoc(); return d ? JSON.parse(d.data) : null; }
function moneySums(data, since) {
  const ms = (data.moves || []).filter(m => Date.parse(m.d) >= since);
  const isIn = m => m.kind === 'in' || m.kind === 'collect' || (m.kind === 'capital' && m.dir === 'in');
  const isOut = m => ['out', 'report', 'payroll', 'tax', 'creditpay'].includes(m.kind) || (m.kind === 'capital' && m.dir === 'out');
  return { ms, tin: ms.filter(isIn).reduce((a, m) => a + m.amt, 0), tout: ms.filter(isOut).reduce((a, m) => a + m.amt, 0), isOut };
}
function weeklyText() {
  const data = docData(); if (!data) return null;
  const { ms, tin, tout, isOut } = moneySums(data, Date.now() - 7 * 864e5);
  const banks = (data.banks || []).reduce((a, b) => a + b.bal, 0), onHand = (data.users || []).reduce((a, u) => a + Math.max(0, u.cash), 0);
  const e = eth(); const left = e.m === 13 ? 0 : 30 - e.d;
  const proj = (data.projects || []).filter(p => p.type !== 'Pending').map(p => {
    const sp = (p.spentR || 0) + (p.spentN || 0), wk = ms.filter(m => m.pid == p.id && isOut(m)).reduce((a, m) => a + m.amt, 0);
    return `• ${p.name}: ${p.progress || 0}% done, spent ${br(wk)} this week, ${br(sp)} of ${br(p.budget)}${sp > p.budget ? ' ⚠️ over budget' : ''}`; });
  const od = (data.inv || []).filter(i => !i.paid && i.due < 0);
  const held = (data.users || []).filter(u => u.cash > 0).map(u => `• ${NAMES[u.id] || u.name}: ${br(u.cash)} to report`);
  return `📊 Weekly report\nMoney in ${br(tin)} · out ${br(tout)}\nBanks ${br(banks)} · on hand ${br(onHand)}\n${od.length ? 'Overdue from clients ' + br(od.reduce((a, i) => a + i.amt, 0)) + '\n' : ''}\nProjects\n${proj.join('\n') || 'No active projects'}\n\n${held.length ? 'To report before ' + MONTHS[e.m - 1] + ' 30\n' + held.join('\n') + '\n\n' : ''}Month closes in ${left} day${left === 1 ? '' : 's'}.`;
}
function closeText(e) {
  const data = docData(); if (!data) return null;
  const start = Date.now() - 30 * 864e5; const { tin, tout } = moneySums(data, start);
  const held = (data.users || []).filter(u => u.cash > 0).map(u => `• ${NAMES[u.id] || u.name}: ${br(u.cash)} comes off salary`);
  return `🔒 ${MONTHS[e.m - 1]} ${e.y} is closed\nMoney in ${br(tin)} · out ${br(tout)}\nBanks ${br((data.banks || []).reduce((a, b) => a + b.bal, 0))}\n\n${held.length ? 'Not reported at close\n' + held.join('\n') : '✅ Everyone reported everything.'}\n\nPay salaries from Finance > Payroll. Taxes for ${MONTHS[e.m - 1]} are due ${MONTHS[e.m % 12]} 30.`;
}
async function monthlyReport() {
  const d = getDoc(); if (!d || !d.ctx) return;
  const e = eth(); const prev = MONTHS[e.m - 1];
  let text = `📊 Mimi monthly report: ${prev}\nOpen the tracker for the full numbers.`;
  if (AI_KEY) { try { text = '📊 ' + await claude(MIMI_MODEL, `Write the short monthly finance report for ${prev} for the 3 partners, for a Telegram message. Cover money in and out, VAT receipts goal, taxes due on ${MONTHS[e.m % 12]} 30, payroll, cash not reported by the team, and the top 3 actions.\nFINANCE SNAPSHOT (JSON):\n${d.ctx.slice(0, 6000)}`, 700, MIMI_RULES); } catch (err) { console.error('report failed', err.message); } }
  toGroup(text, null, 'mimi');
}
function tick() {
  const t = local(), h = t.getUTCHours(), e = eth(t), key = today();
  if (h >= 9 && kv('last_daily') !== key) {
    setKv('last_daily', key);
    const m = MONTHS[e.m - 1];
    if (e.m <= 12 && e.d >= 25 && e.d < 30) toGroup(`⏰ Mimi: VAT, payroll tax, pension and withholding for ${MONTHS[(e.m + 10) % 12]} are due ${m} 30. ${30 - e.d} day${30 - e.d === 1 ? '' : 's'} left. Upload any missing receipts today.`, null, 'mimi');
    if (e.m <= 12 && e.d === 30) toGroup(`🚨 Mimi: today is ${m} 30, the last day to file and pay last month's taxes.`, null, 'mimi');
    if (e.m <= 12 && e.d === 28) toGroup(`💰 Mimi: the month closes ${m} 30. Salaries are counted from the reports. Check overtime hours and advances in Finance > Payroll.`, null, 'mimi');
    try {
      const d = getDoc(); const data = d ? JSON.parse(d.data) : null;
      if (data) {
        const day = new Date(new Date().toDateString()).getTime();
        const pidTg = Object.fromEntries(db.prepare('SELECT tg_id,pid FROM members').all().map(r => [r.pid, r.tg_id]));
        for (const i of (data.inv || []).filter(i => !i.paid)) {
          const p = (data.projects || []).find(x => x.id === i.pid) || {};
          const due = i.dueD ? Math.round((Date.parse(i.dueD) - day) / 864e5) : i.due;
          if (due === 5 || due === 0 || (due < 0 && due % 3 === 0)) {
            const who = p.via && p.via !== 'abren' ? p.via : null;
            const msg = `💰 Collect: ${p.name || 'Project'} · ${i.t} · ${br(i.amt)}\n${due > 0 ? 'Due in ' + due + ' days' : due === 0 ? 'Due today' : 'Overdue ' + (-due) + ' days'}${who ? '\n' + NAMES[who] + ' collects this payment.' : '\nAbren collects this payment.'}`;
            toGroup(msg, null, 'money', who);
            if (who && pidTg[who] && bot) bot.api.sendMessage(pidTg[who], msg).catch(() => {});
          }
        }
        if (e.m <= 12 && [23, 27, 29, 30].includes(e.d)) for (const u of (data.users || []).filter(u => u.cash > 0)) {
          const left = 30 - e.d;
          const msg = left === 0 ? `⚠️ Mimi: the month closes today. ${NAMES[u.id]} still holds ${br(u.cash)} unreported. It comes off this month's salary.` : `⏰ Mimi: ${left} day${left > 1 ? 's' : ''} to month close (${m} 30). ${NAMES[u.id]} holds ${br(u.cash)}. Report it with receipts or return it, or it comes off salary.`;
          toGroup(msg, null, 'mimi', u.id);
          if (pidTg[u.id] && bot) bot.api.sendMessage(pidTg[u.id], msg).catch(() => {});
        }
      }
    } catch (err) { console.error('reminders failed', err.message); }
  }
  if (h >= 18 && t.getUTCDay() === 6 && kv('last_weekly') !== key) { setKv('last_weekly', key); try { const r = weeklyText(); if (r) toGroup(r, null, 'mimi'); } catch (err) { console.error('weekly failed', err.message); } }
  if (h >= 18 && (e.d === 30 || (e.m === 13 && e.d >= 5)) && kv('last_close') !== ekey(e)) { setKv('last_close', ekey(e)); try { const r = closeText(e); if (r) toGroup(r, null, 'mimi'); } catch (err) { console.error('close failed', err.message); } monthlyReport().catch(() => {}); }
  const bc = process.env.BACKUP_CHAT_ID || ADMIN_IDS[0];
  if (h >= 23 && kv('last_backup') !== key && bot && bc) { setKv('last_backup', key); backupNow(bc, 'Nightly backup').catch(err => console.error('backup failed', err.message)); }
}
setInterval(tick, 10 * 60 * 1000); setTimeout(tick, 15000);

if (require.main === module) app.listen(PORT, () => console.log(`Abren tracker v${VERSION} on :${PORT}${DEV ? ' (DEV mode)' : ''}`));
module.exports = { app, eth, chainOk, weeklyText, closeText };
