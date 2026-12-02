// Abren Tracker v2 mini app
const tg = window.Telegram && window.Telegram.WebApp;
if (tg) { try { tg.ready(); tg.expand(); tg.setHeaderColor && tg.setHeaderColor('#FAF8F6'); tg.setBackgroundColor && tg.setBackgroundColor('#FAF8F6'); } catch (e) {} }
const qs = new URLSearchParams(location.search);
const DEV = qs.get('dev');
const $app = document.getElementById('app'), $nav = document.getElementById('nav');
let ME = null, PAYEES = [], PROJECTS = [], USERS = [], BANKS = [];

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const br = n => 'Br ' + Math.round(n || 0).toLocaleString('en-US');
const brk = n => Math.abs(n) >= 1e6 ? 'Br ' + (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M' : br(n);
const todayIso = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDay = iso => { if (!iso) return ''; const d = new Date(iso.slice(0, 10) + 'T00:00:00Z'); return d.getUTCDate() + ' ' + d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }); };
const dayLabel = iso => iso === todayIso() ? 'Today, ' + fmtDay(iso) : iso === addDays(todayIso(), 1) ? 'Tomorrow, ' + fmtDay(iso) : iso === addDays(todayIso(), -1) ? 'Yesterday, ' + fmtDay(iso) : fmtDay(iso);
const isP = () => ME && ME.role === 'partner';
const COLORS = ['#3B6FD8', '#8A4FD1', '#1E9E5A', '#C0392B', '#B5651D', '#0E8C9A', '#D4537E', '#5F5E5A'];
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const colorOf = n => COLORS[[...String(n || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const av = (name, photo, size = 36) => `<span class="av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * .38)}px;background:${photo ? '#ddd' : colorOf(name)}">${photo ? `<img src="${esc(photo)}" alt="" onerror="this.remove()">` : esc(initials(name))}</span>`;
const PILL = { Paid: 'g', Collected: 'g', Closed: 'g', closed: 'g', Done: 'g', done: 'g', 'Partly paid': 'a', 'In progress': 'a', doing: 'a', Pending: 'a', pending: 'a', review: 'a', Unpaid: 'n', 'Not due': 'n', 'Not started': 'n', todo: 'n', 'Due on collection': 'n', Overdue: 'r', rejected: 'r', approved: 'o' };
const LABEL = { closed: 'Closed', pending: 'Waiting', review: 'Check receipt', approved: 'Receipt due', rejected: 'Rejected', todo: 'Not started', doing: 'In progress', done: 'Done' };
const pill = s => `<span class="pl ${PILL[s] || 'n'}">${esc(LABEL[s] || s)}</span>`;
const head = (title, sub, back = true) => `<div class="top">${back ? '<button class="back" data-back>&#8249;</button>' : ''}<div class="tt"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><span data-go="me">${av(ME.name, ME.photo_url, 34)}</span></div>`;
const haptic = t => { try { tg && tg.HapticFeedback && (t === 'ok' ? tg.HapticFeedback.notificationOccurred('success') : tg.HapticFeedback.impactOccurred('light')); } catch (e) {} };

function toast(msg, err) {
  const d = document.createElement('div'); d.className = 'toast' + (err ? ' err' : ''); d.textContent = msg; document.body.appendChild(d);
  setTimeout(() => d.remove(), err ? 4200 : 2200);
}
async function api(path, opt = {}) {
  const headers = {};
  if (tg && tg.initData) headers['X-Telegram-Init-Data'] = tg.initData;
  if (DEV) headers['X-Dev-User'] = DEV;
  let body = opt.body;
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch('/api' + path, { method: opt.method || (body ? 'POST' : 'GET'), headers, body });
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) { const e = new Error(j?.error || 'Something went wrong'); e.blocked = j?.blocked; e.status = r.status; throw e; }
  return j;
}

// ---------- sheets (forms) ----------
function sheet(html, onMount) {
  const bg = document.createElement('div'); bg.className = 'sheetbg';
  bg.innerHTML = `<div class="sheet"><div class="grab"></div>${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('click', e => { if (e.target === bg) close(); });
  document.body.appendChild(bg);
  onMount && onMount(bg.querySelector('.sheet'), close);
  return close;
}
function formData(root) { const o = {}; root.querySelectorAll('[name]').forEach(el => { if (el.type === 'file') return; if (el.type === 'checkbox') o[el.name] = el.checked; else o[el.name] = el.value; }); return o; }
function chipPick(root) {
  root.querySelectorAll('.chips[data-for]').forEach(ch => ch.addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    const input = root.querySelector(`[name="${ch.dataset.for}"]`);
    ch.querySelectorAll('.chip').forEach(x => x.classList.remove('on')); c.classList.add('on');
    input.value = c.dataset.v; input.dispatchEvent(new Event('change'));
  }));
}
async function submit(btn, fn) {
  btn.disabled = true;
  try { await fn(); haptic('ok'); } catch (e) { toast(e.message, true); if (e.blocked) go('blocked'); } finally { btn.disabled = false; }
}
const bankSelect = (name = 'bank_id', label = 'Bank') => BANKS.length ? `<label>${label}</label><select name="${name}">${BANKS.map(b => `<option value="${b.id}">${esc(b.name)} · ${br(b.balance)}</option>`).join('')}</select>` : `<div class="bad">Add a bank account first in Money.</div>`;
const projectSelect = (sel, withOffice = true, name = 'project_id') => `<select name="${name}">${PROJECTS.filter(p => p.status !== 'done').map(p => `<option value="${p.id}" ${p.id == sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}${withOffice && isP() ? `<option value="abren" ${sel === 'abren' ? 'selected' : ''}>Abren office (overhead)</option>` : ''}</select>`;
const userSelect = (sel, name = 'user_id', filter = u => ['partner', 'staff'].includes(u.role)) => `<select name="${name}">${USERS.filter(filter).map(u => `<option value="${u.id}" ${u.id == sel ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`;
async function loadLists() {
  const tasks = [api('/projects').then(p => PROJECTS = p), api('/payees').then(p => PAYEES = p), api('/users').then(u => USERS = u)];
  if (isP()) tasks.push(api('/money').then(m => BANKS = m.banks));
  await Promise.all(tasks.map(t => t.catch(() => {})));
}

// ---------- router ----------
const ROOT = ['home', 'projects', 'money', 'approve', 'me', 'requests'];
let current = '';
function go(r) { if (location.hash.slice(1) === r) render(); else location.hash = r; }
window.addEventListener('hashchange', render);
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) { haptic(); go(g.dataset.go); return; }
  if (e.target.closest('[data-back]')) { history.length > 1 ? history.back() : go('home'); return; }
  const a = e.target.closest('[data-act]'); if (a && ACT[a.dataset.act]) { haptic(); ACT[a.dataset.act](a.dataset, a); }
});
if (tg && tg.BackButton) tg.BackButton.onClick(() => history.length > 1 ? history.back() : go('home'));

function navBar(active) {
  const I = { home: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z', projects: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', money: 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5z', approve: 'M5 12l4 4 10-10', requests: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7', me: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6' };
  const items = isP() ? [['home', 'Home'], ['projects', 'Projects'], ['money', 'Money'], ['approve', 'Approve'], ['me', 'Me']] : [['home', 'Home'], ['projects', 'Projects'], ['requests', 'Requests'], ['me', 'Me']];
  $nav.innerHTML = items.map(([k, l]) => `<button class="${k === active ? 'on' : ''}" data-go="${k}"><svg viewBox="0 0 24 24"><path d="${I[k]}"/></svg>${k === 'approve' && ME.pending ? `<i class="nb">${ME.pending}</i>` : ''}${l}</button>`).join('');
}
const SECTION = { home: 'home', promise: 'home', follow: 'home', blocked: 'home', projects: 'projects', project: 'projects', money: 'money', cash: 'money', collect: 'money', payroll: 'money', debt: 'money', expenses: 'money', comm: 'money', banks: 'money', approve: 'approve', request: 'requests', requests: 'requests', receipt: 'requests', expense: 'home', me: 'me', team: 'me', settings: 'me' };

async function render() {
  const [r, id] = (location.hash.slice(1) || 'home').split('/');
  current = r;
  if (!SCREENS[r]) return go('home');
  if (tg && tg.BackButton) { ROOT.includes(r) ? tg.BackButton.hide() : tg.BackButton.show(); }
  let sec = SECTION[r] || 'home'; if (!isP() && sec === 'money') sec = 'home'; if (isP() && sec === 'requests') sec = 'approve';
  navBar(sec);
  try {
    const html = await SCREENS[r](id);
    if (current !== r) return;
    $app.innerHTML = html; window.scrollTo(0, 0);
    AFTER[r] && AFTER[r](id);
  } catch (e) {
    if (e.blocked) return go('blocked');
    $app.innerHTML = `<div class="pad"><div class="empty">${esc(e.message)}</div><button class="btn ghost" data-go="home">Back home</button></div>`;
  }
}
const AFTER = {};

// ---------- screens ----------
const ALERT_ICON = { flag: '&#9873;', lock: '&#128274;', clock: '&#9719;', cal: '&#128197;', br: 'Br', check: '&#10003;', eye: '&#128065;', user: '&#9786;', phone: '&#9742;' };
const promiseCard = p => `<div class="pm0" data-go="promise"><div class="pmh"><span>Keeping our promises</span><b class="c-${p.color}">${p.score}%</b></div>
  <div class="gbar"><i style="left:${p.score}%"></i></div><div class="gl"><span>Red</span><span>Yellow</span><span>Green</span></div>
  ${p.summary ? `<div class="pms">&#9888; ${esc(p.summary)}</div>` : `<div class="pms" style="color:#7DEBA8">All promises on track</div>`}</div>`;

const SCREENS = {
  async home() {
    const h = await api('/home');
    ME.pending = h.pending; navBar('home');
    if (ME.hold) return SCREENS.blocked();
    const hr = new Date(Date.now() + 3 * 3600e3).getUTCHours();
    const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    let money = '';
    if (h.money) money = `<div class="m" style="font-size:13px">Cash position</div><div class="big">${br(h.money.position)}</div>
      <div class="split" data-go="money"><div><span>Bank balances</span><b>${br(h.money.banks)}</b></div><div><span>Cash on hand</span><b>${br(h.money.cashOnHand)}</b></div></div>
      <div class="split" data-go="collect"><div><span>To collect</span><b class="t-o">${br(h.money.outstanding)}</b></div><div><span>Overdue</span><b class="c-r">${br(h.money.overdue)}</b></div></div>`;
    else money = `<div class="m" style="font-size:13px">Company cash you hold</div><div class="big">${br(h.me.holds)}</div>
      <div class="split"><div><span>Received</span><b>${br(h.me.given)}</b></div><div><span>Reported</span><b>${br(h.me.reported)}</b></div></div>`;
    const tasks = h.tasksToday.length ? `<div class="sec">My tasks today</div><div class="g list">${h.tasksToday.map(t => taskRow(t, true)).join('')}</div>` : '';
    const qa = isP() ? [['request', '+', 'Request'], ['expense', 'Br', 'Expense'], ['follow', '&#9742;', 'Follow-up'], ['money', '&#9638;', 'Money']]
      : [['request', '+', 'Request'], ['expense', 'Br', 'Expense'], ['requests', '&#9113;', 'Receipts'], ['follow', '&#9742;', 'Follow-ups']];
    return `<div class="dark hero"><img src="logo-white.png" class="lg" alt="abren"><div class="hi">${greet}, ${esc(ME.name.split(' ')[0])}</div>${promiseCard(h.promise)}${money}</div>
      <div class="pad">${h.alerts.length ? `<div class="sec" style="margin-top:4px">Needs attention</div>` + h.alerts.map(a => `<div class="g alert ${a.c}" data-go="${a.go}"><div class="flag">${ALERT_ICON[a.icon] || '!'}</div><div><b>${esc(a.t)}</b><span>${esc(a.s)}</span></div></div>`).join('') : `<div class="g card" style="margin-top:4px;text-align:center;color:#17653D">&#10003; Nothing needs attention right now</div>`}
      ${tasks}<div class="sec">Quick actions</div><div class="qa">${qa.map(([g, i, l]) => `<div class="g" data-go="${g}"><i>${i}</i>${l}</div>`).join('')}</div></div>`;
  },

  async promise() {
    const p = await api('/promises');
    const days = p.week.map(w => `<div><i style="height:${Math.max(4, w.score)}%;background:${w.score >= 85 ? 'var(--green)' : w.score >= 65 ? 'var(--yel)' : 'var(--red)'}"></i><span>${w.day === todayIso() ? 'Today' : new Date(w.day + 'T00:00:00Z').toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' })}</span></div>`).join('');
    return head('Keeping our promises', 'Last 7 days, whole company') + `<div class="pad">
      <div class="dark dcard"><b class="c-${p.color}" style="font-size:40px;display:block;line-height:1.1">${p.score}%</b><span class="m">${esc(p.label)}</span>
      <div class="gbar"><i style="left:${p.score}%"></i></div><div class="gl"><span>Below 65% red</span><span>65 to 84% yellow</span><span>85%+ green</span></div></div>
      <div class="sec">Last 7 days</div><div class="g wk">${days || '<div class="empty">Starts filling from today</div>'}</div>
      <div class="sec">Our promises</div><div class="g list">${p.items.length ? p.items.map(i => `<div class="li"><span class="dot ${i.color}"></span><div class="lim"><b>${esc(i.name)}</b><span>${esc(i.detail)}</span></div><b class="t-${i.color}">${i.label || (i.pct ? i.score + '%' : i.a + ' of ' + i.b)}</b></div>`).join('') : '<div class="empty">No promises to measure yet. Add projects, tasks and follow-ups.</div>'}</div>
      <div class="info">Score is the average of all promises. Each one turns red below 65%.</div></div>`;
  },

  async money() {
    if (!isP()) return go('home');
    const m = await api('/money'); BANKS = m.banks;
    return head('Money', 'Cash, banks and receivables', false) + `<div class="pad">
      <div class="dark dcard"><span class="m">Cash position</span><div class="big">${br(m.position)}</div><small class="m">Bank balances + cash on hand</small></div>
      <div class="sec">Bank balances <a data-act="addBank">+ Add bank</a></div>
      <div class="g list">${m.banks.map(b => `<div class="li" data-act="bank" data-id="${b.id}"><div class="bk">${esc(b.name[0])}</div><div class="lim"><b>${esc(b.name)}</b><span>${esc(b.account || '')}</span></div><b>${br(b.balance)}</b></div>`).join('') || '<div class="empty">Add your bank accounts and their balances</div>'}
      ${m.banks.length ? `<div class="li" style="cursor:default"><b style="flex:1">Total in banks</b><b class="t-o" style="font-size:17px">${br(m.banksTotal)}</b></div>` : ''}</div>
      ${m.banks.length > 1 ? '<button class="btn ghost" style="margin:0 0 8px" data-act="transfer">Move money between banks</button>' : ''}
      <div class="g list" data-go="cash"><div class="li"><div class="bk o">Br</div><div class="lim"><b>Cash on hand</b><span>Held by ${m.holders} ${m.holders === 1 ? 'person' : 'people'}</span></div><b>${br(m.cashOnHand)}</b></div></div>
      <div class="sec">Receivables</div>
      <div class="g sum" data-go="collect"><div><span>Collected (this month)</span><b class="t-g">${br(m.receivables.collectedMonth)}</b></div><div><span>Outstanding</span><b class="t-o">${br(m.receivables.outstanding)}</b></div><div><span>Overdue</span><b class="t-r">${br(m.receivables.overdue)}</b></div></div>
      <div class="grid">${[['collect', '&#8681;', 'To collect'], ['debt', '&#9776;', 'Debt book'], ['payroll', '&#128197;', 'Payroll'], ['expenses', '&#9638;', 'Expenses'], ['comm', '%', 'Commissions'], ['follow', '&#9742;', 'Follow-ups']].map(([g, i, l]) => `<div class="g" data-go="${g}"><i>${i}</i>${l}</div>`).join('')}</div></div>`;
  },

  async cash() {
    const c = await api('/cash');
    if (!isP()) { const h = c.holders[0]; return head('My cash') + `<div class="pad"><div class="g sum"><div><span>Received</span><b>${br(h.given)}</b></div><div><span>Reported</span><b>${br(h.reported)}</b></div><div><span>Not reported</span><b class="t-o">${br(h.holds)}</b></div></div><button class="btn" data-go="expense">Report an expense</button></div>`; }
    return head('Cash on hand', 'Who holds company cash') + `<div class="pad">
      <div class="g sum"><div><span>Given</span><b>${br(c.given)}</b></div><div><span>Reported</span><b>${br(c.reported)}</b></div><div><span>Not reported</span><b class="t-o">${br(c.notReported)}</b></div></div>
      ${c.holders.map(h => `<div class="g card" style="display:flex;gap:12px"><div>${av(h.name, h.photo_url, 40)}</div><div style="flex:1;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(h.name)}</b>${h.hold ? '<span class="pl r">Blocked</span>' : h.receiptsDue ? `<span class="pl a">${h.receiptsDue} receipt due</span>` : ''}</div>
        <div class="mini">${esc(h.title || h.role)}</div>
        <div class="sum" style="padding:8px 0 0;margin:0"><div><span>Holds</span><b>${br(h.given - h.returned)}</b></div><div><span>Reported</span><b>${br(h.reported)}</b></div><div><span>Not reported</span><b class="${h.holds > 0 ? 't-o' : ''}">${br(h.holds)}</b></div></div>
        <div style="display:flex;gap:6px;margin-top:8px">${h.hold ? `<button class="fbt o" data-act="unblock" data-id="${h.id}">Unblock</button>` : ''}<button class="fbt" data-act="giveCash" data-id="${h.id}">Give cash</button>${h.holds > 0 ? `<button class="fbt" data-act="returnCash" data-id="${h.id}" data-max="${h.holds}">Returned</button>` : ''}</div></div></div>`).join('') || '<div class="empty">Nobody holds company cash yet</div>'}
      <button class="btn" data-act="giveCash">Give cash to someone</button></div>`;
  },

  async collect() {
    const d = await api('/invoices');
    const f = qs.get('f') || window._cf || 'All';
    const filt = { All: () => true, Unpaid: i => ['Unpaid', 'Not due', 'Partly paid'].includes(i.status), Overdue: i => i.status === 'Overdue', Paid: i => i.status === 'Paid' }[f];
    return head('Payments to collect', 'Client receivables') + `<div class="pad">
      <div class="g sum"><div><span>Invoiced</span><b>${br(d.invoiced)}</b></div><div><span>Collected</span><b class="t-g">${br(d.collected)}</b></div><div><span>Outstanding</span><b class="t-o">${br(d.outstanding)}</b></div></div>
      <div class="g tabs">${['All', 'Unpaid', 'Overdue', 'Paid'].map(t => `<span class="${t === f ? 'on' : ''}" data-act="cfilter" data-v="${t}">${t}</span>`).join('')}</div>
      <div class="g list">${d.list.filter(filt).map(i => `<div class="li" data-act="invoice" data-id="${i.id}"><div class="lim"><b>${esc(i.project_name)}</b><span>${esc(i.title)} · ${i.status === 'Paid' ? 'Paid ' + fmtDay(i.last_paid) : i.due_date ? 'Due ' + fmtDay(i.due_date) : 'No due date'}</span></div><div class="lir"><b>${i.status === 'Partly paid' ? br(i.paid) + ' of ' + br(i.amount) : br(i.amount)}</b>${pill(i.status)}</div></div>`).join('') || '<div class="empty">Nothing here</div>'}</div>
      <button class="btn" data-act="addInvoice">+ Add payment to collect</button></div>`;
  },

  async payroll() {
    const p = await api('/payroll'); BANKS = (await api('/money')).banks;
    const t = p.totals;
    return head('Payroll', fmtDay(p.payday).split(' ')[1] + ' ' + p.payday.slice(0, 4)) + `<div class="pad">
      <div class="dark dcard" style="display:flex;align-items:center"><div style="flex:1"><span class="m">Next payday</span><b class="big" style="font-size:30px">${fmtDay(p.payday)}</b><small class="m" style="display:block">${p.daysLeft > 0 ? 'in ' + p.daysLeft + ' days' : p.daysLeft === 0 ? 'today' : -p.daysLeft + ' days late'}</small></div>
      <div style="text-align:right;font-weight:700" class="${p.ready ? 'c-g' : 'c-r'}">${p.ready ? '&#10003; Funds ready' : '&#9888; Banks short'}<small class="m" style="display:block;font-weight:400">Banks have ${br(p.banksTotal)}</small></div></div>
      ${p.employees.length ? `<div class="g card kv"><div><span>Gross salaries (${p.employees.length} staff)</span><b>${br(t.gross)}</b></div><div><span>Income tax (PAYE)</span><b>${br(t.tax)}</b></div><div><span>Pension, employee 7%</span><b>${br(t.pension_emp)}</b></div><div><span>Net pay to staff</span><b>${br(t.net)}</b></div><div><span>Pension, employer 11%</span><b>${br(t.pension_er)}</b></div><div><span><b style="color:#111">Total payroll cost</b></span><b class="t-o" style="font-size:16px">${br(t.cost)}</b></div></div>` : ''}
      <div class="info" style="background:#FDF2DC;color:#7A5200;border-color:#F5D9A0">&#128276; Reminders to the group 7, 3 and 1 day before payday. Red alert if banks can't cover it.</div>
      <div class="sec">Staff <a data-act="addEmp">+ Add</a></div>
      <div class="g list">${p.employees.map(e => `<div class="li" data-act="editEmp" data-id="${e.id}" data-name="${esc(e.name)}" data-role="${esc(e.role || '')}" data-gross="${e.gross}">${av(e.name, null, 34)}<div class="lim"><b>${esc(e.name)}</b><span>${esc(e.role || '')} · gross ${br(e.gross)}</span></div><div class="lir"><b>${br(e.net)}</b><span class="mini">net</span></div></div>`).join('') || '<div class="empty">Add staff and their gross salary</div>'}</div>
      ${p.employees.length ? `<button class="btn" data-act="payPayroll">Approve and pay payroll</button>` : ''}
      ${p.lastRun ? `<div class="mini" style="text-align:center;margin-top:10px">Last paid: ${p.lastRun.month}, ${br(p.lastRun.total)}${p.lastRun.on_time ? '' : ' (late)'}</div>` : ''}
      <div class="mini" style="text-align:center;margin-top:6px">Tax uses the PAYE brackets in the app. Check them with your accountant.</div></div>`;
  },

  async debt() {
    const d = await api('/debts'); BANKS = (await api('/money')).banks;
    const row = x => `<div class="li" data-act="payDebt" data-id="${x.id}" data-bal="${x.balance}" data-dir="${x.direction}" data-party="${esc(x.party)}"><div class="lim"><b>${esc(x.party)}</b><span>${esc(x.what || '')}${x.due_date ? ' · Due ' + fmtDay(x.due_date) : ''}</span></div><div class="lir"><b>${br(x.balance)}</b>${pill(x.status)}</div></div>`;
    return head('Debt book', 'Who owes whom') + `<div class="pad">
      <div class="g sum"><div><span>Owed to us</span><b class="t-g">${br(d.owedTotal)}</b></div><div><span>We owe</span><b class="t-r">${br(d.weOweTotal)}</b></div><div><span>Net</span><b>${br(d.net)}</b></div></div>
      <div class="sec">We owe (payables)</div><div class="g list">${d.weOwe.map(row).join('') || '<div class="empty">We owe nobody</div>'}</div>
      <div class="sec">Owed to us (receivables)</div><div class="g list">
      <div class="li" data-go="collect"><div class="lim"><b>Clients</b><span>${d.clients.count} open payments · See To collect</span></div><div class="lir"><b>${br(d.clients.outstanding)}</b>${pill('Pending')}</div></div>${d.owed.map(row).join('')}</div>
      <button class="btn" data-act="addDebt">+ Add debt</button></div>`;
  },

  async expenses() {
    const month = window._em || todayIso().slice(0, 7);
    const d = await api('/expenses?month=' + month);
    const mx = l => Math.max(1, ...l.map(c => c.total));
    const cats = (l, col) => { const m = mx(l); return l.filter(c => c.total > 0).map(c => `<div class="ct"><div class="ctl"><span>${esc(c.name)}</span><b>${br(c.total)}</b></div><div class="bar"><i style="width:${c.total / m * 100}%;background:${col}"></i></div></div>`).join('') || '<div class="empty" style="padding:12px">None this month</div>'; };
    const mName = new Date(month + '-01T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return head('Expenses', isP() ? 'Direct and indirect costs' : 'My expenses') + `<div class="pad">
      <div class="daynav"><button data-act="emonth" data-d="-1">&#8249;</button><b>${mName}</b><button data-act="emonth" data-d="1">&#8250;</button></div>
      <div class="g sum"><div><span>Direct costs</span><b>${br(d.direct)}</b></div><div><span>Indirect costs</span><b>${br(d.indirect)}</b></div><div><span>Total</span><b>${br(d.total)}</b></div></div>
      <div class="sec">Direct costs (charged to projects)</div><div class="g card">${cats(d.directCats, 'var(--o)')}</div>
      <div class="sec">Indirect costs (overheads)</div><div class="g card">${cats(d.indirectCats, '#111')}</div>
      <div class="sec">All expenses</div><div class="g list">${d.rows.map(expRow).join('') || '<div class="empty">No expenses this month</div>'}</div>
      <button class="btn" data-go="expense">+ Add expense</button></div>`;
  },

  async comm() {
    const d = await api('/commissions'); BANKS = (await api('/money')).banks;
    return head('Commissions', 'Per project') + `<div class="pad">
      <div class="g sum"><div><span>Total</span><b>${br(d.total)}</b></div><div><span>Paid</span><b class="t-g">${br(d.paid)}</b></div><div><span>Payable</span><b class="t-o">${br(d.payable)}</b></div></div>
      <div class="info">Pay commission only after the client payment is collected.</div>
      <div class="g list">${d.list.map(c => `<div class="li" data-act="payComm" data-id="${c.id}" data-bal="${c.balance}" data-person="${esc(c.person)}" data-collected="${c.collected}"><div class="lim"><b>${esc(c.project_name || 'No project')}</b><span>${esc(c.person)}${c.basis ? ' · ' + esc(c.basis) : ''}</span></div><div class="lir"><b>${br(c.amount)}</b>${pill(c.status)}</div></div>`).join('') || '<div class="empty">No commissions yet</div>'}</div>
      <button class="btn" data-act="addComm">+ Add commission</button></div>`;
  },

  async follow() {
    const d = await api('/followups'); const tab = window._ft || 'today';
    const KC = { payment: 'r', client: 'n', supplier: 'g', lead: 'o' };
    const card = f => `<div class="g fu"><div class="fut"><span class="pl ${KC[f.kind]}" style="margin:0">${f.kind[0].toUpperCase() + f.kind.slice(1)}</span><span class="mini">${f.done_at ? 'Done ' + fmtDay(f.done_at) : f.due_date < todayIso() ? 'Overdue ' + fmtDay(f.due_date) : f.due_date > todayIso() ? fmtDay(f.due_date) + (f.due_time ? ' ' + f.due_time : '') : (f.due_time || 'Today')}</span></div>
      <b style="display:block;font-size:15px">${esc(f.title)}</b>${f.note ? `<span class="mini">${esc(f.note)}</span>` : ''}
      <div class="fub">${av(f.owner_name, f.owner_photo, 24)}${f.done_at ? `<button class="fbt" data-act="fuUndo" data-id="${f.id}">Undo</button>` : `${f.phone ? `<a class="fbt" href="tel:${esc(f.phone)}">Call</a>` : ''}<button class="fbt" data-act="fuLater" data-id="${f.id}">Tomorrow</button><button class="fbt o" data-act="fuDone" data-id="${f.id}">Done</button>`}</div></div>`;
    const tabs = [['today', 'Today'], ['overdue', 'Overdue'], ['upcoming', 'Upcoming'], ['done', 'Done']];
    return head('Follow-ups', `${d.today.length} today · ${d.overdue.length} overdue`) + `<div class="pad">
      <div class="g tabs">${tabs.map(([k, l]) => `<span class="${k === tab ? 'on' : ''}" data-act="ftab" data-v="${k}">${l}${d[k].length && k !== 'done' ? ' ' + d[k].length : ''}</span>`).join('')}</div>
      ${d[tab].map(card).join('') || '<div class="empty">Nothing here</div>'}
      <button class="btn" data-act="addFu">+ Add follow-up</button></div>`;
  },

  async projects() {
    PROJECTS = await api('/projects'); const t = window._pt || 'All';
    const list = PROJECTS.filter(p => t === 'All' || (t === 'Build' ? p.type === 'build' : t === 'Design' ? p.type === 'design' : p.status === 'done'));
    const active = PROJECTS.filter(p => p.status === 'active').length;
    return head('Projects', active + ' active', false) + `<div class="pad">
      <div class="g tabs">${['All', 'Build', 'Design', 'Done'].map(x => `<span class="${x === t ? 'on' : ''}" data-act="ptab" data-v="${x}">${x}</span>`).join('')}</div>
      <div class="rule">&#9873; Deadline in ${ME.settings.flag_days} days or less and not finished = red flag</div>
      ${list.map(projCard).join('') || '<div class="empty">No projects</div>'}
      ${isP() ? '<button class="btn" data-act="editProject">+ New project</button>' : ''}</div>`;
  },

  async project(id) {
    const day = window._pday || todayIso(); const tab = window._ptab || 'tasks';
    const d = await api(`/projects/${id}?day=${day}`); const p = d.project;
    const tabs = [['tasks', 'Tasks'], ['overview', 'Overview']].concat(isP() ? [['money', 'Money']] : []);
    let body = '';
    if (tab === 'tasks') {
      const td = d.tasks.filter(t => t.day === day), tm = d.tasks.filter(t => t.day === d.tomorrow);
      const done = td.filter(t => t.status === 'done').length;
      body = `<div class="daynav"><button data-act="pday" data-d="-1">&#8249;</button><b>${dayLabel(day)}</b><button data-act="pday" data-d="1">&#8250;</button></div>
        <div class="pm" style="margin:0 0 6px"><span>${done} of ${td.length} done</span></div><div class="bar" style="margin-bottom:12px"><i style="width:${td.length ? done / td.length * 100 : 0}%"></i></div>
        <div class="g list">${td.map(t => taskRow(t)).join('') || '<div class="empty">No tasks for this day</div>'}</div>
        <div class="sec">${dayLabel(d.tomorrow)}</div><div class="g list">${tm.map(t => taskRow(t)).join('') || '<div class="empty">No tasks yet</div>'}</div>
        <button class="btn" data-act="addTask" data-id="${p.id}" data-day="${day}">+ Add task</button>`;
    } else if (tab === 'overview') {
      body = `<div class="g card kv"><div><span>Type</span><b>${p.type === 'design' ? 'Design' : 'Build'}${p.stage ? ' · ' + esc(p.stage) : ''}</b></div><div><span>Client</span><b>${esc(p.client || '-')}</b></div>
        <div><span>Start</span><b>${p.start_date ? fmtDay(p.start_date) : '-'}</b></div><div><span>Deadline</span><b class="${p.deadlineFlag ? 't-r' : ''}">${p.end_date ? fmtDay(p.end_date) + ' (' + (p.daysLeft < 0 ? -p.daysLeft + ' days late' : p.daysLeft + ' days left') + ')' : '-'}</b></div>
        ${p.type === 'design' && p.area ? `<div><span>Area</span><b>${p.area} m² × ${br(p.fee_rate)}</b></div>` : ''}
        ${isP() ? `<div><span>Contract value</span><b>${br(p.contract_value)}</b></div><div><span>Budget (expected cost)</span><b>${br(p.budget)}</b></div><div><span>Spent so far</span><b>${br(p.spent)}</b></div><div><span>Collected from client</span><b>${br(p.collected)}</b></div><div><span>Expected profit</span><b>${br(p.expectedProfit)}</b></div><div><span>Forecast profit</span><b class="t-${p.rag[0]}">${br(p.forecastProfit)}</b></div>` : ''}</div>
        <label>Work done: <b id="pv">${p.progress}%</b></label><input type="range" min="0" max="100" step="5" value="${p.progress}" id="prog" style="padding:0;border:0;background:none;accent-color:var(--o)">
        ${isP() ? `<button class="btn ghost" data-act="editProject" data-id="${p.id}">Edit project</button>` : ''}`;
    } else {
      const m = Math.max(1, ...d.byCategory.map(c => c.total));
      body = `<div class="g sum"><div><span>Spent</span><b>${br(p.spent)}</b></div><div><span>Budget left</span><b>${br(p.budget - p.spent)}</b></div><div><span>Margin</span><b class="t-${p.rag[0]}">${Math.round(p.margin * 100)}%</b></div></div>
        <div class="sec">Payments from client <a data-act="addInvoice" data-pid="${p.id}">+ Add</a></div><div class="g list">${d.invoices.map(i => `<div class="li" data-act="invoice" data-id="${i.id}"><div class="lim"><b>${esc(i.title)}</b><span>${i.due_date ? 'Due ' + fmtDay(i.due_date) : 'No due date'}</span></div><div class="lir"><b>${br(i.amount)}</b>${pill(i.status)}</div></div>`).join('') || '<div class="empty">No payments set up</div>'}</div>
        <div class="sec">Spent by category</div><div class="g card">${d.byCategory.map(c => `<div class="ct"><div class="ctl"><span>${esc(c.category)}</span><b>${br(c.total)}</b></div><div class="bar"><i style="width:${c.total / m * 100}%"></i></div></div>`).join('') || '<div class="empty" style="padding:10px">Nothing spent yet</div>'}</div>
        <div class="sec">Commissions <a data-act="addComm" data-pid="${p.id}">+ Add</a></div><div class="g list">${d.commissions.map(c => `<div class="li" data-go="comm"><div class="lim"><b>${esc(c.person)}</b><span>${esc(c.basis || '')}</span></div><div class="lir"><b>${br(c.amount)}</b>${pill(c.paid >= c.amount ? 'Paid' : 'Pending')}</div></div>`).join('') || '<div class="empty">None</div>'}</div>
        <div class="sec">Expenses</div><div class="g list">${d.expenses.map(expRow).join('') || '<div class="empty">None</div>'}</div>`;
    }
    window._curProject = p;
    return head(p.name, `${p.type === 'design' ? 'Design' : 'Build'}${p.daysLeft != null ? ' · ' + (p.daysLeft < 0 ? -p.daysLeft + ' days late' : p.daysLeft + ' days left') : ''}`) + `<div class="pad">
      ${p.deadlineFlag ? `<div class="rule">&#9873; Red flag: ${p.daysLeft < 0 ? 'past the deadline' : p.daysLeft + ' days to deadline'} and only ${p.progress}% done</div>` : ''}
      <div class="g tabs">${tabs.map(([k, l]) => `<span class="${k === tab ? 'on' : ''}" data-act="pttab" data-v="${k}">${l}</span>`).join('')}</div>${body}</div>`;
  },

  async request() {
    await loadLists();
    const lim = ME.settings.request_limit;
    return head('Payment request', `Above ${br(lim)}`) + `<div class="pad" id="rf">
      <div class="info">&#9432; Above ${br(lim)} needs a partner to approve before paying. After you get the money, upload the receipt within ${ME.settings.receipt_hours} hours.</div>
      <label>Amount</label><input class="big2" name="amount" type="number" inputmode="decimal" placeholder="Br 0">
      <label>Pay to <small>(saved payees)</small></label><input name="payee" placeholder="Supplier or person" autocomplete="off">
      <div class="chips" style="margin-top:8px" id="pchips">${PAYEES.slice(0, 8).map(p => `<span class="chip" data-v="${esc(p)}">${esc(p)}</span>`).join('')}</div>
      <label>Project <small>(last used)</small></label>${projectSelect(ME.default_project)}
      <label>For</label><input type="hidden" name="category" value="Materials"><div class="chips" data-for="category">${ME.categories.direct.concat(isP() ? ME.categories.indirect : []).map((c, i) => `<span class="chip ${i === 0 ? 'on' : ''}" data-v="${esc(c)}">${esc(c)}</span>`).join('')}</div>
      <label>Note</label><input name="note" placeholder="What is it for?">
      <div id="hint"></div>
      <button class="btn" data-act="sendRequest">Send to partners</button></div>`;
  },

  async expense() {
    await loadLists();
    return head('Add expense', `Up to ${br(ME.settings.request_limit)} without a request`) + `<div class="pad" id="ef">
      <label>Amount</label><input class="big2" name="amount" type="number" inputmode="decimal" placeholder="Br 0">
      <label>Paid to</label><input name="payee" placeholder="Supplier or person" autocomplete="off">
      <div class="chips" style="margin-top:8px" id="pchips">${PAYEES.slice(0, 8).map(p => `<span class="chip" data-v="${esc(p)}">${esc(p)}</span>`).join('')}</div>
      <label>Project</label>${projectSelect(ME.default_project)}
      <label>Category</label><input type="hidden" name="category" value="Materials"><div class="chips" data-for="category" id="catchips"></div>
      ${isP() ? `<label>Paid from</label><input type="hidden" name="paid_from" value="cash"><div class="chips" data-for="paid_from"><span class="chip on" data-v="cash">Cash I hold</span><span class="chip" data-v="bank">Bank</span></div><div id="bankrow" style="display:none">${bankSelect()}</div>` : '<input type="hidden" name="paid_from" value="cash">'}
      <label>Date</label><input type="date" name="date" value="${todayIso()}">
      <label>Receipt photo</label><input type="file" name="receipt" accept="image/*,application/pdf">
      <label>Note</label><input name="note" placeholder="Optional">
      <div id="hint"></div>
      <button class="btn" data-act="saveExpense">Save expense</button></div>`;
  },

  async approve() {
    if (!isP()) return go('requests');
    const all = await api('/requests'); await loadLists();
    const pend = all.filter(r => r.status === 'pending'), rev = all.filter(r => r.status === 'review'), wait = all.filter(r => r.status === 'approved');
    ME.pending = pend.length; navBar('approve');
    const card = r => `<div class="g card" style="padding:14px"><div style="display:flex;gap:10px;align-items:center">${av(r.user_name, r.user_photo, 40)}<div><b>${esc(r.user_name)}</b><div class="mini">${esc(r.project_name)} · #${r.id}</div></div></div>
      <div class="big" style="font-size:30px;margin:10px 0 6px">${br(r.amount)}</div>
      <div class="sum" style="padding:0;margin:0"><div><span>Pay to</span><b>${esc(r.payee)}</b></div><div><span>For</span><b>${esc(r.category)}</b></div></div>
      ${r.note ? `<div class="mini" style="margin-top:8px">${esc(r.note)}</div>` : ''}
      <div class="${r.checks.every(c => c.ok) ? 'ok' : 'bad'}">${r.checks.map(c => (c.ok ? '&#10003; ' : '&#10007; ') + esc(c.t)).join('<br>')}</div>
      <div class="two" style="margin-top:12px"><button class="btn ghost" style="margin:0" data-act="reject" data-id="${r.id}">Reject</button><button class="btn" style="margin:0" data-act="approveReq" data-id="${r.id}" data-amt="${r.amount}" data-name="${esc(r.user_name)}">Approve</button></div></div>`;
    const revCard = r => `<div class="g card"><div class="pr"><b>${esc(r.user_name)} · ${br(r.amount)}</b>${pill('review')}</div><div class="mini">To ${esc(r.payee)} · ${esc(r.project_name)}</div>
      ${r.ai && r.ai.rows && r.ai.rows.length ? `<div class="kv" style="margin-top:6px">${r.ai.rows.map(x => `<div><span>${x.k}</span><b class="${x.ok ? 't-g' : 't-r'}">${esc(x.v)} ${x.ok ? '&#10003;' : '&#10007;'}</b></div>`).join('')}</div>` : `<div class="mini" style="margin-top:6px">${esc(r.ai?.note || 'AI did not read it')}</div>`}
      <div class="two" style="margin-top:10px"><button class="btn ghost sm" style="flex:1" data-go="receipt/${r.id}">See receipt</button><button class="btn sm" style="flex:1" data-act="acceptRc" data-id="${r.id}">Receipt is fine</button></div></div>`;
    return head('Approve', `${pend.length} waiting`, false) + `<div class="pad">
      ${pend.map(card).join('') || '<div class="g card empty">No requests waiting</div>'}
      ${rev.length ? '<div class="sec">Receipts to check</div>' + rev.map(revCard).join('') : ''}
      ${wait.length ? '<div class="sec">Waiting for receipts</div><div class="g list">' + wait.map(r => `<div class="li" data-go="receipt/${r.id}">${av(r.user_name, r.user_photo, 32)}<div class="lim"><b>${esc(r.user_name)} · ${br(r.amount)}</b><span>To ${esc(r.payee)}</span></div><span class="pl ${r.hoursLeft < 0 ? 'r' : r.hoursLeft < 12 ? 'a' : 'n'}">${r.hoursLeft < 0 ? Math.ceil(-r.hoursLeft) + 'h late' : Math.floor(r.hoursLeft) + 'h left'}</span></div>`).join('') + '</div>' : ''}
      <button class="btn ghost" data-go="requests">All requests</button></div>`;
  },

  async requests() {
    const all = await api('/requests' + (isP() ? '' : '?mine=1'));
    return head(isP() ? 'All requests' : 'My requests', 'Payment requests and receipts', !ROOT.includes(current) || isP()) + `<div class="pad">
      <div class="g list">${all.map(r => `<div class="li" data-go="receipt/${r.id}"><div class="lim"><b>${br(r.amount)} · ${esc(r.payee)}</b><span>${isP() ? esc(r.user_name) + ' · ' : ''}${esc(r.project_name)} · ${fmtDay(r.created_at)}</span></div><div class="lir">${pill(r.status)}${r.status === 'approved' ? `<div class="mini">${r.hoursLeft < 0 ? 'Late' : Math.floor(r.hoursLeft) + 'h left'}</div>` : ''}</div></div>`).join('') || '<div class="empty">No requests yet</div>'}</div>
      <div class="two"><button class="btn" data-go="request">+ New request</button><button class="btn ghost" data-go="expense">+ Expense</button></div></div>`;
  },

  async receipt(id) {
    const r = await api('/requests/' + id);
    const hrs = ME.settings.receipt_hours;
    let body = '';
    if (r.status === 'approved') {
      const left = Math.max(0, r.hoursLeft), frac = Math.min(1, left / hrs);
      body = `<div class="timer"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="42" fill="none" stroke="rgba(0,0,0,.08)" stroke-width="9"/><circle cx="50" cy="50" r="42" fill="none" stroke="${r.hoursLeft < 0 ? 'var(--red)' : r.hoursLeft < 12 ? 'var(--yel)' : 'var(--o)'}" stroke-width="9" stroke-linecap="round" stroke-dasharray="264" stroke-dashoffset="${264 * (1 - frac)}"/></svg>
        <div class="tx"><b>${r.hoursLeft < 0 ? 'Late' : Math.floor(left) + 'h'}</b><span>${r.hoursLeft < 0 ? Math.ceil(-r.hoursLeft) + 'h overdue' : 'left of ' + hrs + 'h'}</span></div></div>
        ${r.user_id === ME.id || isP() ? `<div id="rcf"><label>Amount actually paid</label><input class="big2" name="amount" type="number" inputmode="decimal" value="${r.amount}">
        <label>Receipt photo or screenshot</label><input type="file" name="receipt" accept="image/*,application/pdf">
        <div class="mini" style="margin-top:8px">${ME.aiReady ? 'AI will read the amount, payee and date and check them against the request.' : 'A partner will check the receipt.'}</div>
        <button class="btn" data-act="sendReceipt" data-id="${r.id}">Submit receipt</button></div>` : ''}`;
    } else if (r.status === 'pending') body = `<div class="g card empty">Waiting for a partner to approve</div>`;
    else if (r.status === 'rejected') body = `<div class="bad">This request was rejected.</div>`;
    else body = `${r.ai && r.ai.rows && r.ai.rows.length ? `<div class="g card"><b>AI read the receipt</b><div class="kv">${r.ai.rows.map(x => `<div><span>${x.k}</span><b>${esc(x.v)} <span class="${x.ok ? 't-g' : 't-r'}">${x.ok ? '&#10003;' : '&#10007;'}</span></b></div>`).join('')}</div>
      <div class="${r.ai.match ? 'ok' : 'bad'}">${r.ai.match ? 'Matches the request. Closed automatically.' : 'Does not fully match. A partner will check it.'}</div></div>` : `<div class="g card mini">${esc(r.ai?.note || '')}</div>`}
      ${r.expense && r.expense.receipt ? `<img class="rc" id="rcimg" alt="receipt">` : ''}
      ${r.status === 'review' && isP() ? `<button class="btn" data-act="acceptRc" data-id="${r.id}">Receipt is fine, close it</button>` : ''}`;
    window._rcfile = r.expense && r.expense.receipt;
    return head(r.status === 'approved' ? 'Upload receipt' : 'Request #' + r.id, `${br(r.amount)} · ${r.payee}`) + `<div class="pad">
      <div class="g card kv"><div><span>Requested by</span><b>${esc(r.user_name)}</b></div><div><span>Project</span><b>${esc(r.project_name)}</b></div><div><span>For</span><b>${esc(r.category)}</b></div><div><span>Status</span>${pill(r.status)}</div></div>${body}</div>`;
  },

  async blocked() {
    const mine = (await api('/requests?mine=1')).filter(r => r.status === 'approved' && r.hoursLeft < 0);
    return head('Abren tracker', ME.name, false) + `<div class="pad">
      <div class="blk"><div style="font-size:34px">&#128274;</div><b>You are blocked</b><span>A receipt was not uploaded within ${ME.settings.receipt_hours} hours.</span></div>
      ${mine.map(r => `<div class="g card"><div class="sum" style="padding:0;margin:0"><div><span>Request</span><b>${br(r.amount)}</b></div><div><span>Paid to</span><b>${esc(r.payee)}</b></div></div><div class="mini" style="margin-top:6px">Overdue by ${Math.ceil(-r.hoursLeft)} hours</div><button class="btn" data-go="receipt/${r.id}">Upload the receipt now</button></div>`).join('')}
      <label>Until unblocked you cannot</label><div class="g card" style="color:#A3241A;line-height:1.9">&#10005; Request new payments<br>&#10005; Receive cash<br>&#10005; Add expenses</div>
      <button class="btn ghost" data-act="askUnblock">Ask a partner to unblock</button></div>`;
  },

  async me() {
    const m = await api('/me'); Object.assign(ME, m);
    return head('Me', '', false) + `<div class="pad"><div class="prof">${av(ME.name, ME.photo_url, 76)}<b>${esc(ME.name)}</b><span>${ME.role === 'partner' ? 'Partner' : 'Staff'}${ME.title ? ' · ' + esc(ME.title) : ''}</span><div class="mini">Photo from Telegram</div></div>
      <div class="g sum"><div><span>Holds</span><b>${br(m.given - m.returned)}</b></div><div><span>Reported</span><b>${br(m.reported)}</b></div><div><span>Not reported</span><b class="${m.holds > 0 ? 't-o' : ''}">${br(m.holds)}</b></div></div>
      <div class="g row" data-go="requests"><span>My requests and receipts</span><b>&#8250;</b></div>
      <div class="g row" data-go="expenses"><span>My expenses</span><b>&#8250;</b></div>
      <div class="g row" data-go="follow"><span>Follow-ups</span><b>&#8250;</b></div>
      ${isP() ? `<div class="sec">Partner settings</div><div class="g row" data-go="team"><span>Team and access</span><b>&#8250;</b></div>
      <div class="g row" data-act="${m.sampleLoaded ? 'removeSample' : 'loadSample'}"><span>${m.sampleLoaded ? 'Remove sample data' : 'Load sample project'}</span><b class="${m.sampleLoaded ? 't-r' : 't-o'}">${m.sampleLoaded ? 'Remove' : 'Load'}</b></div>` : ''}
      <div class="sec">Rules</div>
      <div class="g row" ${isP() ? 'data-act="settings"' : ''}><span>Red flag before deadline</span><b>${m.settings.flag_days} days</b></div>
      <div class="g row" ${isP() ? 'data-act="settings"' : ''}><span>Request needed above</span><b>${br(m.settings.request_limit)}</b></div>
      <div class="g row" ${isP() ? 'data-act="settings"' : ''}><span>Receipt deadline</span><b>${m.settings.receipt_hours} hours</b></div>
      <div class="g row" ${isP() ? 'data-act="settings"' : ''}><span>Payday</span><b>Day ${m.settings.payday} of the month</b></div>
      <div class="g row" ${isP() ? 'data-act="settings"' : ''}><span>Daily summary to group</span><b>${m.settings.summary_hour}:00</b></div>
      ${isP() ? `<div class="mini" style="text-align:center;margin-top:8px">AI receipt reader: ${m.aiReady ? 'on' : 'off (add ANTHROPIC_API_KEY on Railway)'}</div>` : ''}</div>`;
  },

  async team() {
    USERS = await api('/users');
    const R = { partner: 'Partner', staff: 'Staff', pending: 'Waiting', blocked: 'No access' };
    return head('Team and access', USERS.length + ' people') + `<div class="pad"><div class="g list">${USERS.map(u => `<div class="li" data-act="userEdit" data-id="${u.id}">${av(u.name, u.photo_url, 38)}<div class="lim"><b>${esc(u.name)}</b><span>${u.username ? '@' + esc(u.username) + ' · ' : ''}${esc(u.title || '')}</span></div><div class="lir">${u.hold ? '<span class="pl r">Blocked</span>' : `<span class="pl ${u.role === 'pending' ? 'a' : u.role === 'blocked' ? 'r' : u.role === 'partner' ? 'o' : 'n'}">${R[u.role]}</span>`}</div></div>`).join('')}</div>
      <div class="info">New people appear here after they open the tracker once. Tap a person to give access.</div></div>`;
  },
};

// ---------- row builders ----------
function projCard(p) {
  const col = p.overall === 'red' ? 'var(--red)' : p.overall === 'yellow' ? 'var(--yel)' : 'var(--green)';
  const dl = p.daysLeft == null ? '' : `<span class="dl ${p.deadlineFlag ? 'r' : ''}">${p.deadlineFlag ? '&#9873; ' : ''}${p.daysLeft < 0 ? -p.daysLeft + ' days late' : p.daysLeft + ' days left'}</span>`;
  const right = isP() && p.contract_value != null ? (p.type === 'design' ? `Collected ${br(p.collected)} of ${br(p.contract_value)}` : p.rag === 'green' ? 'Profit on track' : `Profit ${br(p.forecastProfit)} of ${br(p.expectedProfit)}`) : `Tasks today ${p.tasksToday.done}/${p.tasksToday.total}`;
  return `<div class="g pc" data-go="project/${p.id}" onclick="window._ptab='tasks';window._pday=null"><div class="pr"><span class="dot ${p.overall}"></span><b>${esc(p.name)}</b>${p.status === 'done' ? pill('Done') : dl}</div>
    <div class="pk">${p.type === 'design' ? 'Design' : 'Build'}${p.stage ? ' · ' + esc(p.stage) : p.client ? ' · ' + esc(p.client) : ''}</div>
    <div class="bar"><i style="width:${p.progress}%;background:${col}"></i></div><div class="pm"><span>${p.progress}% done</span><span>${right}</span></div></div>`;
}
function taskRow(t, showProject) {
  const mark = t.status === 'done' ? '&#10003;' : t.status === 'doing' ? '&#8226;' : '';
  return `<div class="tk"><div class="cb ${t.status}" data-act="taskCycle" data-id="${t.id}" data-s="${t.status}">${mark}</div><div class="lim"><b class="${t.status === 'done' ? 'strk' : ''}">${esc(t.title)}</b><span>${showProject ? esc(t.project_name) : av(t.assignee_name, t.assignee_photo, 18) + ' ' + esc(t.assignee_name || '')}</span></div>${pill(t.status)}</div>`;
}
const expRow = e => `<div class="li" ${e.receipt ? `data-act="viewFile" data-f="${esc(e.receipt)}"` : ''}><div class="lim"><b>${esc(e.vendor || e.category)}</b><span>${esc(e.category)} · ${esc(e.project_name || 'Abren office')} · ${fmtDay(e.date)} · ${esc(e.by_name)}${e.receipt ? ' · &#128206;' : ''}</span></div><div class="lir"><b>${br(e.amount)}</b><span class="mini">${e.paid_from === 'bank' ? 'Bank' : e.paid_from === 'cash' ? 'Cash' : ''}</span></div></div>`;

// ---------- after-render wiring ----------
function payeeWire(root) {
  const inp = root.querySelector('[name=payee]'), chips = root.querySelector('#pchips');
  chips && chips.addEventListener('click', e => { const c = e.target.closest('.chip'); if (!c) return; inp.value = c.dataset.v; chips.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === c)); });
  inp && inp.addEventListener('input', () => { const v = inp.value.toLowerCase(); chips.innerHTML = PAYEES.filter(p => !v || p.toLowerCase().includes(v)).slice(0, 8).map(p => `<span class="chip" data-v="${esc(p)}">${esc(p)}</span>`).join(''); });
}
AFTER.request = () => {
  const root = document.getElementById('rf'); chipPick(root); payeeWire(root);
  const amt = root.querySelector('[name=amount]'), hint = root.querySelector('#hint');
  amt.addEventListener('input', () => { const a = Number(amt.value); hint.innerHTML = a > 0 && a <= ME.settings.request_limit ? `<div class="info" style="margin-top:12px">Under ${br(ME.settings.request_limit)} you can pay and <a data-go="expense" style="color:var(--o);font-weight:700">log it as an expense</a> directly.</div>` : ''; });
};
AFTER.expense = () => {
  const root = document.getElementById('ef'); payeeWire(root);
  const proj = root.querySelector('[name=project_id]'), catIn = root.querySelector('[name=category]'), cc = root.querySelector('#catchips');
  const setCats = () => { const list = proj.value === 'abren' ? ME.categories.indirect : ME.categories.direct; catIn.value = list[0]; cc.innerHTML = list.map((c, i) => `<span class="chip ${i ? '' : 'on'}" data-v="${esc(c)}">${esc(c)}</span>`).join(''); };
  setCats(); proj.addEventListener('change', setCats); chipPick(root);
  const pf = root.querySelector('[name=paid_from]'); pf && pf.addEventListener('change', () => { const b = root.querySelector('#bankrow'); if (b) b.style.display = pf.value === 'bank' ? '' : 'none'; });
  const amt = root.querySelector('[name=amount]'), hint = root.querySelector('#hint');
  amt.addEventListener('input', () => { hint.innerHTML = Number(amt.value) > ME.settings.request_limit && !isP() ? `<div class="bad">Above ${br(ME.settings.request_limit)} needs a <a data-go="request" style="color:inherit;font-weight:700">payment request</a> first.</div>` : ''; });
};
AFTER.project = id => {
  const r = document.getElementById('prog'); if (!r) return;
  r.addEventListener('input', () => document.getElementById('pv').textContent = r.value + '%');
  r.addEventListener('change', async () => { try { await api(`/projects/${id}/progress`, { method: 'PUT', body: { progress: Number(r.value) } }); toast('Progress saved'); } catch (e) { toast(e.message, true); } });
};
AFTER.receipt = async () => {
  const img = document.getElementById('rcimg'); if (!img || !window._rcfile) return;
  try {
    const headers = {}; if (tg && tg.initData) headers['X-Telegram-Init-Data'] = tg.initData; if (DEV) headers['X-Dev-User'] = DEV;
    const b = await (await fetch('/api/files/' + window._rcfile, { headers })).blob(); img.src = URL.createObjectURL(b);
  } catch (e) {}
};

// ---------- actions ----------
const reload = () => render();
const ACT = {
  cfilter: d => { window._cf = d.v; reload(); },
  ftab: d => { window._ft = d.v; reload(); },
  ptab: d => { window._pt = d.v; reload(); },
  pttab: d => { window._ptab = d.v; reload(); },
  pday: d => { window._pday = addDays(window._pday || todayIso(), Number(d.d)); reload(); },
  emonth: d => { const m = window._em || todayIso().slice(0, 7); const x = new Date(m + '-15T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + Number(d.d)); window._em = x.toISOString().slice(0, 7); reload(); },
  async viewFile(d) {
    const headers = {}; if (tg && tg.initData) headers['X-Telegram-Init-Data'] = tg.initData; if (DEV) headers['X-Dev-User'] = DEV;
    try { const b = await (await fetch('/api/files/' + d.f, { headers })).blob(); const u = URL.createObjectURL(b);
      sheet(b.type === 'application/pdf' ? `<h2>Receipt</h2><a class="btn" href="${u}" target="_blank">Open PDF</a>` : `<h2>Receipt</h2><img class="rc" src="${u}">`); } catch (e) { toast('Could not open receipt', true); }
  },

  async taskCycle(d) {
    const next = { todo: 'doing', doing: 'done', done: 'todo' }[d.s];
    try { await api('/tasks/' + d.id, { method: 'PUT', body: { status: next } }); reload(); } catch (e) { toast(e.message, true); }
  },
  async addTask(d) {
    await loadLists();
    sheet(`<h2>New task</h2><label>Task</label><input name="title" placeholder="What needs to be done?"><label>Who</label>${userSelect(ME.id, 'assignee_id')}
      <label>Day</label><input type="date" name="day" value="${d.day || todayIso()}"><button class="btn" id="go">Add task</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/tasks', { body: { ...formData(s), project_id: d.id } }); close(); reload(); });
      setTimeout(() => s.querySelector('[name=title]').focus(), 100);
    });
  },

  async sendRequest(d, btn) {
    const root = document.getElementById('rf'); const b = formData(root);
    submit(btn, async () => { const r = await api('/requests', { body: b }); toast('Sent to partners'); go(isP() ? 'approve' : 'requests'); });
  },
  async saveExpense(d, btn) {
    const root = document.getElementById('ef'); const b = formData(root); const fd = new FormData();
    Object.entries(b).forEach(([k, v]) => fd.append(k, v)); const f = root.querySelector('[name=receipt]').files[0]; if (f) fd.append('receipt', f);
    submit(btn, async () => { await api('/expenses', { body: fd }); toast('Expense saved'); history.back(); });
  },
  async sendReceipt(d, btn) {
    const root = document.getElementById('rcf'); const f = root.querySelector('[name=receipt]').files[0];
    if (!f) return toast('Add the receipt photo first', true);
    const fd = new FormData(); fd.append('amount', root.querySelector('[name=amount]').value); fd.append('receipt', f);
    btn.textContent = 'Reading receipt…';
    submit(btn, async () => { const r = await api(`/requests/${d.id}/receipt`, { body: fd }); toast(r.status === 'closed' ? 'Matched and closed' : 'Sent. A partner will check it.'); ME.hold = 0; reload(); }).finally(() => btn.textContent = 'Submit receipt');
  },
  approveReq(d) {
    sheet(`<h2>Approve ${br(d.amt)}</h2><div class="mini">For ${esc(d.name)}</div><label>How is it paid?</label><input type="hidden" name="source" value="cash">
      <div class="chips" data-for="source"><span class="chip on" data-v="cash">Give cash to ${esc(d.name.split(' ')[0])}</span><span class="chip" data-v="bank">Paid from bank to supplier</span></div>
      ${bankSelect('bank_id', 'From bank')}<div class="mini" style="margin-top:8px">The ${ME.settings.receipt_hours}h receipt clock starts now.</div><button class="btn" id="go">Approve</button>`, (s, close) => {
      chipPick(s); s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/requests/${d.id}/approve`, { body: formData(s) }); close(); toast('Approved'); reload(); });
    });
  },
  reject(d) {
    sheet(`<h2>Reject request</h2><label>Reason <small>(optional)</small></label><input name="reason"><button class="btn" id="go" style="background:var(--red)">Reject</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/requests/${d.id}/reject`, { body: formData(s) }); close(); reload(); });
    });
  },
  async acceptRc(d, btn) { submit(btn, async () => { await api(`/requests/${d.id}/accept`, { body: {} }); toast('Closed'); reload(); }); },
  async askUnblock(d, btn) { submit(btn, async () => { await api('/unblock-ask', { body: {} }); toast('Partners were notified'); }); },
  async unblock(d, btn) { submit(btn, async () => { await api(`/users/${d.id}/unblock`, { body: {} }); toast('Unblocked, 24h more for the receipt'); reload(); }); },

  addBank() {
    sheet(`<h2>Add bank account</h2><label>Bank</label><input name="name" placeholder="e.g. CBE"><label>Account <small>(last digits)</small></label><input name="account" placeholder="Current ···4521">
      <label>Current balance</label><input name="balance" type="number" inputmode="decimal"><button class="btn" id="go">Add bank</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/banks', { body: formData(s) }); close(); reload(); });
    });
  },
  async bank(d) {
    const b = BANKS.find(x => x.id == d.id); const tx = await api(`/banks/${d.id}/txns`);
    sheet(`<h2>${esc(b.name)}</h2><div class="big">${br(b.balance)}</div><label>Correct the balance <small>(from your bank app)</small></label><input name="balance" type="number" inputmode="decimal" value="${b.balance}">
      <button class="btn" id="go">Save balance</button><div class="sec">Recent</div><div class="g list">${tx.map(t => `<div class="li"><div class="lim"><b>${esc(t.note || t.kind)}</b><span>${fmtDay(t.date)}</span></div><b class="${t.amount < 0 ? 't-r' : 't-g'}">${t.amount < 0 ? '-' : '+'}${br(Math.abs(t.amount))}</b></div>`).join('') || '<div class="empty">No movements</div>'}</div>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/banks/${d.id}/adjust`, { body: formData(s) }); close(); reload(); });
    });
  },
  transfer() {
    const opts = BANKS.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
    sheet(`<h2>Move money</h2><label>From</label><select name="from">${opts}</select><label>To</label><select name="to">${opts}</select><label>Amount</label><input name="amount" type="number" inputmode="decimal"><button class="btn" id="go">Move</button>`, (s, close) => {
      s.querySelector('[name=to]').selectedIndex = 1;
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/banks/transfer', { body: formData(s) }); close(); reload(); });
    });
  },
  async giveCash(d) {
    await loadLists();
    sheet(`<h2>Give cash</h2><label>To</label>${userSelect(d.id, 'user_id', u => ['partner', 'staff'].includes(u.role) && !u.hold)}<label>Amount</label><input name="amount" type="number" inputmode="decimal">
      ${bankSelect('bank_id', 'Taken from')}<label>Note</label><input name="note" placeholder="Optional"><button class="btn" id="go">Give cash</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/cash/give', { body: formData(s) }); close(); toast('Cash given'); reload(); });
    });
  },
  async returnCash(d) {
    await loadLists();
    sheet(`<h2>Cash returned</h2><input type="hidden" name="user_id" value="${d.id}"><label>Amount returned</label><input name="amount" type="number" inputmode="decimal" value="${Math.round(d.max)}">
      ${bankSelect('bank_id', 'Put back into')}<button class="btn" id="go">Save</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/cash/return', { body: formData(s) }); close(); reload(); });
    });
  },

  async addInvoice(d) {
    await loadLists();
    sheet(`<h2>Payment to collect</h2><label>Project</label>${projectSelect(d.pid, false)}<label>What for</label><input name="title" placeholder="e.g. 2nd payment 30%">
      <label>Amount</label><input name="amount" type="number" inputmode="decimal"><label>Due date</label><input name="due_date" type="date"><button class="btn" id="go">Add</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/invoices', { body: formData(s) }); close(); reload(); });
    });
  },
  async invoice(d) {
    const list = (await api('/invoices')).list; const i = list.find(x => x.id == d.id); BANKS = (await api('/money')).banks;
    sheet(`<h2>${esc(i.project_name)}</h2><div class="mini">${esc(i.title)} · ${pill(i.status)}</div>
      <div class="g sum" style="margin-top:10px"><div><span>Amount</span><b>${br(i.amount)}</b></div><div><span>Paid</span><b class="t-g">${br(i.paid)}</b></div><div><span>Balance</span><b class="t-o">${br(i.balance)}</b></div></div>
      ${i.balance > 0 ? `<label>Amount received</label><input name="amount" type="number" inputmode="decimal" value="${Math.round(i.balance)}">${bankSelect('bank_id', 'Into bank')}<label>Date</label><input name="date" type="date" value="${todayIso()}">
      <button class="btn" id="go">Record payment</button><button class="btn ghost" id="rem">Add follow-up to collect</button>` : ''}
      <label>Due date</label><input name="due_date" type="date" value="${i.due_date || ''}" id="due"><button class="btn ghost" id="sd">Save due date</button>`, (s, close) => {
      const g = s.querySelector('#go'); g && (g.onclick = e => submit(e.target, async () => { await api(`/invoices/${i.id}/pay`, { body: formData(s) }); close(); toast('Payment recorded'); reload(); }));
      const r = s.querySelector('#rem'); r && (r.onclick = e => submit(e.target, async () => { await api('/followups', { body: { kind: 'payment', title: `Collect ${br(i.balance)} from ${i.project_name}`, note: i.title, due_date: todayIso() } }); close(); toast('Follow-up added for today'); }));
      s.querySelector('#sd').onclick = e => submit(e.target, async () => { await api(`/invoices/${i.id}`, { method: 'PUT', body: { due_date: s.querySelector('#due').value } }); close(); reload(); });
    });
  },

  addEmp() {
    sheet(`<h2>Add staff</h2><label>Name</label><input name="name"><label>Role</label><input name="role" placeholder="e.g. Site lead"><label>Gross monthly salary</label><input name="gross" type="number" inputmode="decimal"><button class="btn" id="go">Add</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/employees', { body: formData(s) }); close(); reload(); });
    });
  },
  editEmp(d) {
    sheet(`<h2>${esc(d.name)}</h2><label>Role</label><input name="role" value="${esc(d.role)}"><label>Gross monthly salary</label><input name="gross" type="number" value="${d.gross}">
      <button class="btn" id="go">Save</button><button class="btn ghost" id="rm" style="color:var(--red)">Remove from payroll</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/employees/${d.id}`, { method: 'PUT', body: formData(s) }); close(); reload(); });
      s.querySelector('#rm').onclick = e => submit(e.target, async () => { await api(`/employees/${d.id}`, { method: 'PUT', body: { active: 0 } }); close(); reload(); });
    });
  },
  payPayroll() {
    sheet(`<h2>Pay payroll</h2><div class="mini">Records the full payroll cost as one bank payment.</div>${bankSelect('bank_id', 'Pay from')}<button class="btn" id="go">Confirm payroll paid</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/payroll/pay', { body: formData(s) }); close(); toast('Payroll recorded'); reload(); });
    });
  },

  addDebt() {
    sheet(`<h2>Add debt</h2><input type="hidden" name="direction" value="we_owe"><div class="chips" data-for="direction"><span class="chip on" data-v="we_owe">We owe</span><span class="chip" data-v="owed_to_us">Owed to us</span></div>
      <label>Who</label><input name="party" placeholder="Supplier, person or staff"><label>What for</label><input name="what" placeholder="e.g. Supplier credit, staff advance"><label>Amount</label><input name="amount" type="number" inputmode="decimal">
      <label>Due date</label><input name="due_date" type="date"><button class="btn" id="go">Add</button>`, (s, close) => {
      chipPick(s); s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/debts', { body: formData(s) }); close(); reload(); });
    });
  },
  payDebt(d) {
    const we = d.dir === 'we_owe';
    sheet(`<h2>${we ? 'Pay' : 'Received from'} ${esc(d.party)}</h2><label>Amount</label><input name="amount" type="number" inputmode="decimal" value="${Math.round(d.bal)}">${bankSelect('bank_id', we ? 'From bank' : 'Into bank')}<button class="btn" id="go">${we ? 'Record payment' : 'Record received'}</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/debts/${d.id}/pay`, { body: formData(s) }); close(); reload(); });
    });
  },

  async addComm(d) {
    await loadLists();
    sheet(`<h2>Add commission</h2><label>Project</label>${projectSelect(d.pid, false)}<label>Who gets it</label><input name="person" placeholder="e.g. Referral: Henok G.">
      <label>How it is worked out</label><input name="basis" placeholder="e.g. 5% of contract"><label>Amount</label><input name="amount" type="number" inputmode="decimal"><button class="btn" id="go">Add</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/commissions', { body: formData(s) }); close(); reload(); });
    });
  },
  payComm(d) {
    if (!(d.bal > 0)) return;
    sheet(`<h2>Pay ${esc(d.person)}</h2>${Number(d.collected) > 0 ? '' : '<div class="bad">No client payment collected on this project yet.</div>'}<label>Amount</label><input name="amount" type="number" inputmode="decimal" value="${Math.round(d.bal)}">${bankSelect('bank_id', 'From bank')}<button class="btn" id="go">Record payment</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api(`/commissions/${d.id}/pay`, { body: formData(s) }); close(); reload(); });
    });
  },

  async addFu() {
    await loadLists();
    sheet(`<h2>New follow-up</h2><input type="hidden" name="kind" value="payment"><div class="chips" data-for="kind">${['payment', 'client', 'supplier', 'lead'].map((k, i) => `<span class="chip ${i ? '' : 'on'}" data-v="${k}">${k[0].toUpperCase() + k.slice(1)}</span>`).join('')}</div>
      <label>What</label><input name="title" placeholder="e.g. Collect 2nd payment from Yon"><label>Note</label><input name="note" placeholder="Optional"><label>Phone</label><input name="phone" type="tel" placeholder="Optional">
      <label>Who</label>${userSelect(ME.id, 'owner_id')}<div class="two"><div style="flex:1"><label>Day</label><input name="due_date" type="date" value="${todayIso()}"></div><div style="flex:1"><label>Time</label><input name="due_time" type="time"></div></div>
      <button class="btn" id="go">Add follow-up</button>`, (s, close) => {
      chipPick(s); s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/followups', { body: formData(s) }); close(); reload(); });
    });
  },
  async fuDone(d) { await api(`/followups/${d.id}/done`, { body: {} }).catch(e => toast(e.message, true)); haptic('ok'); reload(); },
  async fuUndo(d) { await api(`/followups/${d.id}/done`, { body: { undo: 1 } }).catch(e => toast(e.message, true)); reload(); },
  async fuLater(d) { await api(`/followups/${d.id}/later`, { body: { days: 1 } }).catch(e => toast(e.message, true)); toast('Moved to tomorrow'); reload(); },

  async editProject(d) {
    const p = d.id ? (await api('/projects/' + d.id)).project : { type: 'build', progress: 0, status: 'active' };
    sheet(`<h2>${d.id ? 'Edit project' : 'New project'}</h2><input type="hidden" name="type" value="${p.type}"><div class="chips" data-for="type"><span class="chip ${p.type === 'build' ? 'on' : ''}" data-v="build">Build</span><span class="chip ${p.type === 'design' ? 'on' : ''}" data-v="design">Design</span></div>
      <label>Name</label><input name="name" value="${esc(p.name || '')}"><label>Client</label><input name="client" value="${esc(p.client || '')}">
      <div id="dz" style="display:${p.type === 'design' ? '' : 'none'}"><label>Stage</label><select name="stage">${['Concept', '3D', 'Working drawings', 'Handover'].map(x => `<option ${p.stage === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
      <div class="two"><div style="flex:1"><label>Area m²</label><input name="area" type="number" value="${p.area || ''}"></div><div style="flex:1"><label>Fee per m²</label><input name="fee_rate" type="number" value="${p.fee_rate || ''}"></div></div>
      ${d.id ? '' : '<label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" name="stage_invoices" checked style="width:auto"> Create stage payments 40 / 40 / 20</label>'}</div>
      <label>Contract value <small>(design: leave empty to use area × fee)</small></label><input name="contract_value" type="number" value="${p.contract_value || ''}">
      <label>Budget <small>(expected cost)</small></label><input name="budget" type="number" value="${p.budget || ''}">
      <div class="two"><div style="flex:1"><label>Start</label><input name="start_date" type="date" value="${p.start_date || ''}"></div><div style="flex:1"><label>Deadline</label><input name="end_date" type="date" value="${p.end_date || ''}"></div></div>
      <label>Status</label><select name="status">${[['active', 'Active'], ['on_hold', 'On hold'], ['done', 'Done']].map(([v, l]) => `<option value="${v}" ${p.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn" id="go">${d.id ? 'Save' : 'Create project'}</button>`, (s, close) => {
      chipPick(s); s.querySelector('[name=type]').addEventListener('change', e => s.querySelector('#dz').style.display = e.target.value === 'design' ? '' : 'none');
      s.querySelector('#go').onclick = e => submit(e.target, async () => {
        const b = formData(s); b.progress = p.progress;
        if (d.id) await api('/projects/' + d.id, { method: 'PUT', body: b }); else { const r = await api('/projects', { body: b }); close(); return go('project/' + r.id); }
        close(); reload();
      });
    });
  },

  loadSample(d, el) {
    sheet(`<h2>Load sample project</h2><div class="mini" style="margin:6px 0 4px">Adds one sample project with a Sample Bank, payments to collect, expenses, cash, requests, tasks, follow-ups, a debt, a commission and a sample employee, so you can see every screen working.</div>
      <div class="info" style="margin-top:10px">Everything is marked Sample. Remove it all with one tap from Me when you are done.</div><button class="btn" id="go">Load sample</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/sample', { body: {} }); ME.sampleLoaded = true; close(); toast('Sample project loaded'); go('home'); });
    });
  },
  removeSample() {
    sheet(`<h2>Remove sample data?</h2><div class="mini" style="margin:6px 0">Deletes the sample project, Sample Bank and everything marked Sample. Your real data stays.</div><button class="btn" id="go" style="background:var(--red)">Remove sample data</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/sample', { method: 'DELETE' }); close(); toast('Sample data removed'); reload(); });
    });
  },
  settings() {
    const st = ME.settings;
    sheet(`<h2>Rules</h2><label>Red flag days before deadline</label><input name="flag_days" type="number" value="${st.flag_days}"><label>Payment request needed above (Br)</label><input name="request_limit" type="number" value="${st.request_limit}">
      <label>Hours to upload a receipt</label><input name="receipt_hours" type="number" value="${st.receipt_hours}"><label>Payday (day of month)</label><input name="payday" type="number" min="1" max="28" value="${st.payday}">
      <label>Daily summary hour (0 to 23)</label><input name="summary_hour" type="number" min="0" max="23" value="${st.summary_hour}"><button class="btn" id="go">Save rules</button>`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { await api('/settings', { method: 'PUT', body: formData(s) }); ME = { ...ME, ...(await api('/me')) }; close(); reload(); });
    });
  },
  userEdit(d) {
    const u = USERS.find(x => x.id == d.id);
    sheet(`<h2>${esc(u.name)}</h2><label>Access</label><select name="role">${[['staff', 'Staff'], ['partner', 'Partner'], ['pending', 'Waiting'], ['blocked', 'No access']].map(([v, l]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label>Job title</label><input name="title" value="${esc(u.title || '')}" placeholder="e.g. Site lead"><button class="btn" id="go">Save</button>
      ${u.hold ? `<button class="btn ghost" id="ub">Unblock (24h more for receipt)</button>` : ''}`, (s, close) => {
      s.querySelector('#go').onclick = e => submit(e.target, async () => { const b = formData(s); if (u.id === ME.id) delete b.role; await api('/users/' + u.id, { method: 'PUT', body: b }); close(); reload(); });
      const ub = s.querySelector('#ub'); ub && (ub.onclick = e => submit(e.target, async () => { await api(`/users/${u.id}/unblock`, { body: {} }); close(); reload(); }));
    });
  },
};

// ---------- start ----------
(async function start() {
  if (!(tg && tg.initData) && !DEV) {
    $app.innerHTML = `<div class="pad" style="text-align:center;padding-top:80px"><img src="logo.png" style="height:34px"><p style="margin-top:20px;color:var(--mut)">Open this app from the Abren bot in Telegram.</p></div>`; $nav.innerHTML = ''; return;
  }
  try { ME = await api('/me'); } catch (e) { $app.innerHTML = `<div class="pad empty">${esc(e.message)}</div>`; return; }
  if (!['partner', 'staff'].includes(ME.role)) {
    $app.innerHTML = `<div class="pad" style="text-align:center;padding-top:80px"><img src="logo.png" style="height:34px"><p style="margin-top:20px">Hi ${esc(ME.name)}. A partner needs to give you access.</p><p class="mini" style="margin-top:8px">They were told in the Abren group. Open the app again after.</p></div>`; $nav.innerHTML = ''; return;
  }
  render();
})();
