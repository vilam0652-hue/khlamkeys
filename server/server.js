'use strict';
// Хламкейс — игровой сервер. Без внешних пакетов: нужен Node.js 22.5+ (встроенный node:sqlite).
// Переменные окружения: PORT, HOST, PUBLIC_URL, BOT_TOKEN, CHANNEL, DATA_DIR, APK_URL, TZ.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');

const ENV = process.env;
const PORT = +ENV.PORT || 3000;
const HOST = ENV.HOST || '127.0.0.1';
const BOT_TOKEN = (ENV.BOT_TOKEN || '').trim();
const CHANNEL = (ENV.CHANNEL || '').trim().replace(/^https?:\/\/t\.me\//, '').replace(/^@/, '');
const PUBLIC_URL = (ENV.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const DATA_DIR = ENV.DATA_DIR || path.join(__dirname, 'data');
const APK_URL = ENV.APK_URL || 'https://github.com/vilam0652-hue/khlamkeys/releases/latest/download/khlamkeys.apk';
const ROOT = path.join(__dirname, '..');
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- игровые данные берём прямо из index.html, чтобы не было двух копий ---------- */
function loadData() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const a = html.indexOf('/*DATA*/'), b = html.indexOf('/*END-DATA*/');
  if (a < 0 || b < 0) throw new Error('В index.html нет меток /*DATA*/ … /*END-DATA*/');
  return vm.runInNewContext(html.slice(a, b) + ';({ITEMS,byId,CASES,byC,BOTS,QUESTS,DQ,PROMOS,SEC,EV_END,DAY})', {});
}
const D = loadData();
const { ITEMS, byId, CASES, byC, BOTS, QUESTS, DQ, PROMOS, SEC, DAY } = D;
const EV_END = D.EV_END.getTime();
const DAILY = [50, 75, 100, 150, 200, 300, 500];
const REF_WELCOME = 300, REF_ACTIVE = 200, ACTIVE_OPENS = 10, REF_PAID_MAX = 50, BOTTLES_DAY = 40;
const MINE_COUNTS = [1, 2, 3, 5, 8, 12, 18, 24];
const TASKS = [
  { id: 'sub', n: 'Подпишись на наш канал', rw: 500, tg: 1 },
  { id: 'bot', n: 'Запусти бота', rw: 150, tg: 1 },
  { id: 'share', n: 'Поделись игрой с другом', rw: 30 },
  { id: 'home', n: 'Добавь игру на главный экран', rw: 200, tg: 1 },
  { id: 'apk', n: 'Установи приложение для Android', rw: 100 },
  { id: 'ref1', n: 'Пригласи друга', g: 1, rw: 300 },
  { id: 'ref5', n: 'Пригласи 5 друзей', g: 5, rw: 2000 },
  { id: 'ref20', n: 'Пригласи 20 друзей', g: 20, rw: 10000 }];
const taskOn = t => (!t.tg || BOT_TOKEN) && (t.id !== 'sub' || CHANNEL);

/* ---------- утилиты ---------- */
const rand = () => crypto.randomInt(0, 0x100000000) / 0x100000000;
const rnd = a => a[crypto.randomInt(a.length)];
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const newId = (n = 6) => crypto.randomBytes(n).toString('base64url');
const dayStr = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const today = () => dayStr(Date.now());
const int = (v, a, b) => { v = Number(v); return Number.isInteger(v) && v >= a && v <= b ? v : null; };
const lvlOf = xp => Math.floor(Math.sqrt(xp / 150)) + 1;
const vOf = x => byId[x.id].v * (x.rad ? 2 : 1);
const visible = c => !c.ev || Date.now() < EV_END;
const canPay = (S, p) => S.inf || S.bal >= p;
const mMult = (k, n) => { let m = 1; for (let i = 0; i < k; i++) m *= (25 - i) / (25 - n - i); return k ? m * .97 : 1; };
const ipKey = ip => { ip = String(ip || '').replace(/^::ffff:/, ''); return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; };
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f<>\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 18);

/* ---------- состояние игрока (та же схема, что в браузерной версии) ---------- */
const blank = () => ({ bal: 600, inv: [], log: [], opened: 0, spent: 0, earned: 0, best: null, bestV: 0, found: [], sold: 0, ups: 0, upw: 0, bottles: 0, qd: [], codes: [], inf: false, xp: 0, lvl: 1, spins: 1, wheelAt: 0, freeAt: 0, battles: 0, bwins: 0, contracts: 0, crashes: 0, crashBest: 0, mtiles: 0, rads: 0, day: '', dq: [], ds: {}, daily: '', streak: 0, tasks: [], mn: null, bottleAt: 0 });
function fresh() { const S = blank(); for (const id of ['slipper', 'peel', 'paper', 'phone', 'tree']) gain(S, byId[id], false); return S; }
function checkDay(S) { const d = today(); if (S.day !== d) { S.day = d; S.dq = []; S.ds = { op: 0, bw: 0, cx: 0, ct: 0, mt: 0 }; } }
function addXp(S, p) { S.xp += p; const L = lvlOf(S.xp); while (S.lvl < L) { S.lvl++; S.bal += S.lvl * 100; S.spins++; } }
// опыт только за ящики и батлы: иначе награды за уровни окупали бы ставки в краше и сапёре
function pay(S, p, xp) { if (!S.inf) S.bal -= p; S.spent += p; if (xp) addXp(S, p); }
function pick(c) {
  const pool = ITEMS.filter(i => c.ev ? i.ev : !i.ev), t = c.w.reduce((a, b) => a + b, 0);
  let x = rand() * t, r = 0; for (; r < 4; r++) { if ((x -= c.w[r]) < 0) break; } while (!c.w[r]) r--;
  return rnd(pool.filter(i => i.r === r));
}
const drop = c => ({ it: pick(c), rad: rand() < .03 });
function gain(S, it, rad) {
  const x = { id: it.id, u: newId() }; if (rad) { x.rad = 1; S.rads++; }
  S.inv.push(x); S.log.unshift(it.id); S.log = S.log.slice(0, 30);
  if (!S.found.includes(it.id)) S.found.push(it.id);
  const v = vOf(x); if (v > S.bestV) { S.best = it.id; S.bestV = v; }
  return x;
}
const freeCase = S => byC[S.lvl >= 20 ? 'bin' : S.lvl >= 10 ? 'trunk' : S.lvl >= 5 ? 'box' : 'bag'];
function takeItems(S, arr, min, max) {
  if (!Array.isArray(arr)) return null;
  const us = [...new Set(arr.map(String))];
  if (us.length !== arr.length || us.length < min || us.length > max) return null;
  const xs = us.map(u => S.inv.find(x => x.u === u)); return xs.every(Boolean) ? xs : null;
}
function contractPick(T) {
  const m = Math.exp((rand() + rand() + rand() - 1.5) * 1.2 - .25), t = T * m;
  return rnd(ITEMS.slice().sort((a, b) => Math.abs(Math.log(a.v / t)) - Math.abs(Math.log(b.v / t))).slice(0, 3));
}
function pub(S) {
  const o = { ...S }; delete o.ip; delete o.refBad; o.mn = S.mn ? { bet: S.mn.bet, n: S.mn.n, open: S.mn.open } : null;
  const y = dayStr(Date.now() - DAY); o.dailyReady = S.daily !== today(); o.dailyNext = S.daily === y || S.daily === today() ? (S.daily === today() ? S.streak : S.streak + 1) : 1;
  return o;
}

/* ---------- база ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'khlam.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, tg INTEGER UNIQUE, guest TEXT UNIQUE, name TEXT, ref INTEGER, created INTEGER, state TEXT, best_v INTEGER DEFAULT 0, best TEXT, opened INTEGER DEFAULT 0, lvl INTEGER DEFAULT 1, inf INTEGER DEFAULT 0, active INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS bot_users(tg INTEGER PRIMARY KEY, ref INTEGER, started INTEGER);
CREATE INDEX IF NOT EXISTS users_ref ON users(ref);`);
const Q = {
  byId: db.prepare('SELECT * FROM users WHERE id=?'),
  byTg: db.prepare('SELECT id FROM users WHERE tg=?'),
  byGuest: db.prepare('SELECT id FROM users WHERE guest=?'),
  ins: db.prepare('INSERT INTO users(tg,guest,name,ref,created,state) VALUES(?,?,?,?,?,?)'),
  setName: db.prepare('UPDATE users SET name=? WHERE id=?'),
  save: db.prepare('UPDATE users SET name=?,state=?,best_v=?,best=?,opened=?,lvl=?,inf=? WHERE id=?'),
  setActive: db.prepare('UPDATE users SET active=1 WHERE id=?'),
  refCount: db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(active),0) AS a FROM users WHERE ref=?'),
  sesIns: db.prepare('INSERT INTO sessions(token,uid,created) VALUES(?,?,?)'),
  sesGet: db.prepare('SELECT uid FROM sessions WHERE token=?'),
  sesTrim: db.prepare('DELETE FROM sessions WHERE uid=? AND token NOT IN (SELECT token FROM sessions WHERE uid=? ORDER BY created DESC LIMIT 10)'),
  botGet: db.prepare('SELECT * FROM bot_users WHERE tg=?'),
  botIns: db.prepare('INSERT INTO bot_users(tg,ref,started) VALUES(?,?,?) ON CONFLICT(tg) DO NOTHING'),
  top: {
    best: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 ORDER BY best_v DESC, id LIMIT 30'),
    opened: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 ORDER BY opened DESC, id LIMIT 30'),
    lvl: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 ORDER BY lvl DESC, opened DESC, id LIMIT 30')
  }
};
const USERS = new Map();
function load(id) {
  if (USERS.has(id)) return USERS.get(id);
  const r = Q.byId.get(id); if (!r) return null;
  let st = {}; try { st = JSON.parse(r.state || '{}'); } catch (e) { }
  const u = { id: r.id, tg: r.tg, name: r.name || ('Игрок ' + r.id), ref: r.ref, active: r.active, S: Object.assign(blank(), st) };
  USERS.set(id, u); return u;
}
function persist(u) { const S = u.S; Q.save.run(u.name, JSON.stringify(S), Math.round(S.bestV || 0), S.best || null, S.opened, S.lvl, S.inf ? 1 : 0, u.id); }
function createUser(tg, guest, name, ref, ip) {
  const S = fresh(); S.ip = ipKey(ip); if (ref) S.bal += REF_WELCOME;
  const r = Q.ins.run(tg, guest, name, ref, Date.now(), JSON.stringify(S));
  const id = Number(r.lastInsertRowid);
  if (!name) { Q.setName.run('Игрок ' + id, id); }
  return id;
}
let BOT = '';
const refLink = id => BOT ? `https://t.me/${BOT}?start=r${id}` : PUBLIC_URL ? `${PUBLIC_URL}/?ref=${id}` : '';
function meInfo(u) { const c = Q.refCount.get(u.id); return { id: u.id, name: u.name, tg: !!u.tg, refs: Number(c.n), active: Number(c.a), link: refLink(u.id) }; }
const cfg = () => ({ bot: BOT, channel: CHANNEL, apk: '/app.apk', tasks: TASKS.filter(taskOn), daily: DAILY, welcome: REF_WELCOME, refBonus: REF_ACTIVE, refOpens: ACTIVE_OPENS });
function refCheck(u) {
  if (!u.ref || u.active || u.S.refBad || u.S.opened < ACTIVE_OPENS) return;
  const r = load(u.ref); if (!r) return;
  if (u.S.ip && r.S.ip && u.S.ip === r.S.ip) { u.S.refBad = 1; persist(u); return; } // тот же адрес — похоже на второй аккаунт
  u.active = 1; Q.setActive.run(u.id);
  if (Number(Q.refCount.get(r.id).a) > REF_PAID_MAX) return;
  r.S.bal += REF_ACTIVE; persist(r);
  sendTo(r.id, { t: 'state', state: pub(r.S), me: meInfo(r), note: `Твой друг ${u.name} начал играть: +${REF_ACTIVE} монет` });
}

/* ---------- Telegram ---------- */
function checkInit(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const p = new URLSearchParams(initData), hash = p.get('hash'); if (!hash) return null; p.delete('hash');
  const dcs = [...p.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([k, v]) => k + '=' + v).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const h = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  if (h.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(hash))) return null;
  const ad = +p.get('auth_date'); if (!ad || Date.now() / 1000 - ad > 86400) return null;
  try { return { user: JSON.parse(p.get('user')), start: p.get('start_param') || '' }; } catch (e) { return null; }
}
async function tgApi(method, params) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params || {}), signal: AbortSignal.timeout(method === 'getUpdates' ? 45000 : 10000) });
  return r.json();
}
async function isMember(tg) {
  try { const r = await tgApi('getChatMember', { chat_id: '@' + CHANNEL, user_id: tg }); const st = r.ok && r.result.status; return ['creator', 'administrator', 'member'].includes(st) || (st === 'restricted' && r.result.is_member); }
  catch (e) { return false; }
}
async function botLoop() {
  if (!BOT_TOKEN) { log('BOT_TOKEN не задан: вход через Telegram и задания с ботом выключены'); return; }
  try {
    const me = await tgApi('getMe'); if (!me.ok) { log('Telegram отклонил токен бота:', me.description); return; }
    BOT = me.result.username; log('Бот @' + BOT + ' подключён');
    await tgApi('deleteWebhook', {});
    await tgApi('setMyCommands', { commands: [{ command: 'start', description: 'Открыть Хламкейс' }] });
    if (PUBLIC_URL.startsWith('https://')) await tgApi('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Играть', web_app: { url: PUBLIC_URL } } });
  } catch (e) { log('Ошибка настройки бота:', e.message); }
  let off = 0;
  for (;;) {
    try {
      const r = await tgApi('getUpdates', { offset: off, timeout: 30, allowed_updates: ['message'] });
      for (const up of r.result || []) {
        off = up.update_id + 1; const m = up.message;
        if (!m || !m.text || !m.from || !m.text.startsWith('/start')) continue;
        const pl = m.text.split(' ')[1] || '', ref = /^r\d+$/.test(pl) ? +pl.slice(1) : null;
        Q.botIns.run(m.from.id, ref, Date.now());
        const kb = PUBLIC_URL.startsWith('https://') ? { inline_keyboard: [[{ text: 'Играть', web_app: { url: PUBLIC_URL } }]] } : undefined;
        await tgApi('sendMessage', { chat_id: m.chat.id, text: 'Хламкейс — открывай ящики со свалки: самовары, кости динозавров и детали НЛО. Батлы, краш, апгрейд и ежедневные награды.\n\nЖми «Играть».', reply_markup: kb });
      }
    } catch (e) { await new Promise(r => setTimeout(r, 5000)); }
  }
}

/* ---------- живая лента, онлайн, SSE ---------- */
const FEED = [], CLIENTS = new Set();
const write = (c, o) => { try { if (c.res.writableLength > 1e6) { c.res.destroy(); CLIENTS.delete(c); return; } c.res.write('data: ' + JSON.stringify(o) + '\n\n'); } catch (e) { } };
const broadcast = o => { o.now = Date.now(); for (const c of CLIENTS) write(c, o); };
const sendTo = (uid, o) => { o.now = Date.now(); for (const c of CLIENTS) if (c.uid === uid) write(c, o); };
const onlineCount = () => new Set([...CLIENTS].map(c => c.uid)).size;
function pushFeed(f) { FEED.unshift(f); if (FEED.length > 20) FEED.length = 20; broadcast({ t: 'feed', f }); }
const feed = (u, it, rad, delay) => setTimeout(() => pushFeed({ nm: u.name, id: it.id, rad: rad ? 1 : 0, uid: u.id }), delay);
(function botFeed() {
  const c = rnd(CASES.filter(visible).concat(byC.bag, byC.box, byC.fridge, byC.trunk)), d = drop(c);
  pushFeed({ nm: rnd(BOTS), id: d.it.id, rad: d.rad ? 1 : 0, uid: 0 });
  setTimeout(botFeed, 2500 + rand() * 4500);
})();
setInterval(() => { for (const c of CLIENTS) try { c.res.write(': ping\n\n'); } catch (e) { } }, 25000);
let lastOn = -1; setInterval(() => { const n = onlineCount(); if (n !== lastOn) { lastOn = n; broadcast({ t: 'on', n }); } }, 4000);

/* ---------- общий краш ---------- */
const CR = { id: 0, ph: 'end', until: 0, start: 0, cp: 1, bets: [], hist: [] };
const crM = () => Math.exp(.00012 * (Date.now() - CR.start));
const crPub = () => ({ id: CR.id, ph: CR.ph, until: CR.until, start: CR.start, cp: CR.ph === 'end' ? CR.cp : undefined, bets: CR.bets.map(b => ({ nm: b.nm, bet: b.bet, out: b.out || 0, uid: b.uid || 0 })), hist: CR.hist });
const crCast = () => broadcast(Object.assign({ t: 'cr' }, crPub()));
function crNew() {
  CR.id++; CR.ph = 'bet'; CR.until = Date.now() + 7000; CR.start = 0; CR.cp = 1;
  CR.bets = shuffle(BOTS).slice(0, 3 + crypto.randomInt(4)).map(nm => ({ nm, bet: (1 + crypto.randomInt(30)) * 20, auto: +(1.1 + rand() ** 2 * 5).toFixed(2), bot: 1, out: 0 }));
  crCast();
}
function crCashOut(b, at) {
  b.out = at; if (!b.uid) return;
  const u = load(b.uid); if (!u) return; const S = u.S, win = Math.floor(b.bet * at);
  S.bal += win; S.crashBest = Math.max(S.crashBest, at); checkDay(S); if (at >= 2) S.ds.cx = 1; persist(u);
  return win;
}
setInterval(() => {
  const now = Date.now();
  if (CR.ph === 'bet' && now >= CR.until) {
    CR.ph = 'fly'; CR.start = now; const u = rand(); CR.cp = Math.min(500, Math.max(1, Math.floor(96 / (1 - u)) / 100)); crCast();
  } else if (CR.ph === 'fly') {
    const m = crM(); let ch = false;
    for (const b of CR.bets) if (!b.out && b.auto && b.auto < CR.cp && b.auto <= m) {
      const win = crCashOut(b, b.auto); ch = true;
      if (b.uid) { const u = load(b.uid); sendTo(b.uid, { t: 'state', state: pub(u.S), note: `Автовывод: +${win} монет на ${b.auto.toFixed(2)}×` }); }
    }
    if (m >= CR.cp) { CR.ph = 'end'; CR.until = now + 3500; CR.hist.unshift(CR.cp); if (CR.hist.length > 14) CR.hist.length = 14; crCast(); }
    else if (ch) crCast();
  } else if (CR.ph === 'end' && now >= CR.until) crNew();
}, 100);

/* ---------- батлы с живыми игроками ---------- */
const BATTLES = new Map(); let bseq = 0;
const lobbyPub = () => [...BATTLES.values()].map(b => ({ id: b.id, cases: b.cases, n: b.n, crazy: b.crazy, cost: b.cost, owner: b.owner, players: b.players.map(p => p.nm), uids: b.players.map(p => p.uid || 0) }));
const lobbyCast = () => broadcast({ t: 'lobby', list: lobbyPub() });
function bPay(u, b) { const S = u.S; pay(S, b.cost, 1); S.battles++; S.opened += b.cases.length; S.ds.op = (S.ds.op || 0) + b.cases.length; }
function fillBots(b) {
  if (!BATTLES.has(b.id)) return;
  const used = new Set(b.players.map(p => p.nm)), free = shuffle(BOTS).filter(n => !used.has(n));
  while (b.players.length < b.n) b.players.push({ nm: free.pop(), bot: 1 });
  resolveBattle(b);
}
function resolveBattle(b) {
  clearTimeout(b.timer); BATTLES.delete(b.id);
  const drops = b.players.map(() => b.cases.map(cid => { const d = drop(byC[cid]); return { id: d.it.id, rad: d.rad ? 1 : 0 }; }));
  const sums = drops.map(ds => ds.reduce((a, d) => a + byId[d.id].v * (d.rad ? 2 : 1), 0));
  const best = b.crazy ? Math.min(...sums) : Math.max(...sums), tied = sums.map((s, i) => s === best ? i : -1).filter(i => i >= 0);
  const win = rnd(tied), pot = sums.reduce((a, s) => a + s, 0), W = b.players[win];
  if (W.uid) {
    const u = load(W.uid), S = u.S; checkDay(S);
    S.bwins++; S.ds.bw = (S.ds.bw || 0) + 1; drops.forEach(ds => ds.forEach(d => gain(S, byId[d.id], !!d.rad))); S.earned += pot; persist(u);
    const top = drops.flat().sort((a, c) => byId[c.id].v - byId[a.id].v)[0];
    feed(u, byId[top.id], top.rad, b.cases.length * 3900 + 800);
  }
  const res = { id: b.id, cases: b.cases, crazy: b.crazy, players: b.players.map(p => ({ nm: p.nm, uid: p.uid || 0 })), drops, win, pot };
  for (const p of b.players) if (p.uid) sendTo(p.uid, { t: 'battle', b: res });
  lobbyCast();
}

/* ---------- действия игрока ---------- */
const H = {
  sync() { return {}; },
  open(u, b) {
    const S = u.S, mode = ['buy', 'demo', 'free'].includes(b.mode) ? b.mode : 'buy'; let c, n;
    if (mode === 'free') {
      if (Date.now() < S.freeAt) return { err: 'Бесплатный ящик ещё не готов' };
      c = freeCase(S); n = 1; S.freeAt = Date.now() + DAY; S.opened++; S.ds.op = (S.ds.op || 0) + 1;
    } else {
      c = Object.hasOwn(byC, String(b.c)) ? byC[b.c] : null; if (!c || !visible(c)) return { err: 'Такого ящика нет' };
      n = int(b.n, 1, 5); if (!n) return { err: 'Можно открыть от 1 до 5 ящиков' };
      if (mode === 'buy') { const cost = c.p * n; if (!canPay(S, cost)) return { err: 'Не хватает монет' }; pay(S, cost, 1); S.opened += n; S.ds.op = (S.ds.op || 0) + n; }
    }
    const wins = [];
    for (let i = 0; i < n; i++) {
      const d = drop(c), w = { id: d.it.id, rad: d.rad ? 1 : 0 };
      if (mode !== 'demo') { const x = gain(S, d.it, d.rad); S.earned += vOf(x); w.u = x.u; feed(u, d.it, d.rad, 6500 + i * 250); }
      wins.push(w);
    }
    return { wins, c: c.id };
  },
  sell(u, b) {
    const S = u.S; if (!Array.isArray(b.us) || b.us.length > 5000) return { err: 'Неверный запрос' };
    const set = new Set(b.us.map(String)); let sum = 0, n = 0;
    S.inv = S.inv.filter(x => { if (set.has(x.u)) { sum += vOf(x); n++; return false; } return true; });
    S.bal += sum; S.sold += n; return { n, sum };
  },
  upgrade(u, b) {
    const S = u.S, xs = takeItems(S, b.src, 1, 5), t = Object.hasOwn(byId, String(b.dst)) ? byId[b.dst] : null;
    if (!xs || !t) return { err: 'Выбери свои предметы и цель' };
    const sv = xs.reduce((a, x) => a + vOf(x), 0); if (t.v <= sv) return { err: 'Цель должна быть дороже ставки' };
    const ch = Math.min(.95, sv / t.v * .92), win = rand() < ch, set = new Set(xs.map(x => x.u));
    S.inv = S.inv.filter(x => !set.has(x.u)); S.spent += sv; S.ups++;
    if (win) { S.upw++; gain(S, t, false); S.earned += t.v; feed(u, t, false, 4200); }
    return { win, ch };
  },
  contract(u, b) {
    const S = u.S, xs = takeItems(S, b.src, 3, 10); if (!xs) return { err: 'Нужно от 3 до 10 своих предметов' };
    const sv = xs.reduce((a, x) => a + vOf(x), 0), it = contractPick(sv), rad = rand() < .03, set = new Set(xs.map(x => x.u));
    S.inv = S.inv.filter(x => !set.has(x.u)); S.spent += sv; S.contracts++; S.ds.ct = (S.ds.ct || 0) + 1;
    const x = gain(S, it, rad); S.earned += vOf(x); feed(u, it, rad, 3000);
    return { item: { id: it.id, rad: rad ? 1 : 0, u: x.u }, sv };
  },
  bcreate(u, b) {
    const S = u.S; if (!Array.isArray(b.cases) || b.cases.length < 1 || b.cases.length > 6) return { err: 'Добавь от 1 до 6 ящиков' };
    const cases = b.cases.map(String); if (!cases.every(id => Object.hasOwn(byC, id) && visible(byC[id]))) return { err: 'Такого ящика нет' };
    const n = int(b.n, 2, 4); if (!n) return { err: 'В батле от 2 до 4 игроков' };
    if ([...BATTLES.values()].some(x => x.owner === u.id)) return { err: 'У тебя уже есть открытый батл' };
    const cost = cases.reduce((a, id) => a + byC[id].p, 0); if (!canPay(S, cost)) return { err: 'Не хватает монет' };
    const bt = { id: ++bseq, cases, n, crazy: !!b.crazy, cost, owner: u.id, players: [{ uid: u.id, nm: u.name }] };
    bPay(u, bt); BATTLES.set(bt.id, bt); bt.timer = setTimeout(() => fillBots(bt), 20000); lobbyCast();
    return { bid: bt.id };
  },
  bjoin(u, b) {
    const bt = BATTLES.get(+b.id); if (!bt) return { err: 'Батл уже начался' };
    if (bt.players.some(p => p.uid === u.id)) return { err: 'Ты уже в этом батле' };
    if (bt.players.length >= bt.n) return { err: 'Мест нет' };
    if (!canPay(u.S, bt.cost)) return { err: 'Не хватает монет' };
    bPay(u, bt); bt.players.push({ uid: u.id, nm: u.name });
    persist(u);
    if (bt.players.length >= bt.n) resolveBattle(bt); else lobbyCast();
    return { bid: bt.id };
  },
  bbots(u, b) { const bt = BATTLES.get(+b.id); if (!bt || bt.owner !== u.id) return { err: 'Батл уже начался' }; fillBots(bt); return {}; },
  cbet(u, b) {
    const S = u.S; if (CR.ph !== 'bet') return { err: 'Ставки на этот раунд закрыты' };
    if (CR.bets.some(x => x.uid === u.id)) return { err: 'Ставка уже сделана' };
    if (CR.bets.length >= 150) return { err: 'В этом раунде мест нет, ставь в следующем' };
    const bet = int(b.bet, 10, 1e9); if (!bet) return { err: 'Ставка от 10 монет' }; if (!canPay(S, bet)) return { err: 'Не хватает монет' };
    const au = Number(b.auto); pay(S, bet); S.crashes++;
    CR.bets.push({ uid: u.id, nm: u.name, bet, auto: au >= 1.01 ? Math.min(500, Math.floor(au * 100) / 100) : 0, out: 0 }); crCast();
    return {};
  },
  ccash(u) {
    if (CR.ph !== 'fly') return { err: 'Раунд не идёт' };
    const b = CR.bets.find(x => x.uid === u.id && !x.out); if (!b) return { err: 'Нет ставки в этом раунде' };
    const m = crM(); if (m >= CR.cp) return { err: 'Не успел: пакет уже упал' };
    const at = Math.floor(m * 100) / 100, win = crCashOut(b, at); crCast();
    return { at, win };
  },
  mstart(u, b) {
    const S = u.S; if (S.mn) return { err: 'Игра уже идёт' };
    const bet = int(b.bet, 10, 1e9), n = Number(b.n); if (!bet || !MINE_COUNTS.includes(n)) return { err: 'Неверная ставка' };
    if (!canPay(S, bet)) return { err: 'Не хватает монет' };
    pay(S, bet); S.mn = { bet, n, mines: shuffle([...Array(25).keys()]).slice(0, n), open: [] }; return {};
  },
  mtap(u, b) {
    const S = u.S, M = S.mn; if (!M) return { err: 'Игра не начата' };
    const i = int(b.i, 0, 24); if (i === null || M.open.includes(i)) return { err: 'Эта куча уже открыта' };
    if (M.mines.includes(i)) { S.mn = null; return { boom: true, mines: M.mines }; }
    M.open.push(i); S.mtiles++; S.ds.mt = (S.ds.mt || 0) + 1;
    if (M.open.length === 25 - M.n) { const r = H.mcash(u); return Object.assign(r, { done: true }); }
    return {};
  },
  mcash(u) {
    const S = u.S, M = S.mn; if (!M || !M.open.length) return { err: 'Открой хотя бы одну кучу' };
    const win = Math.floor(M.bet * mMult(M.open.length, M.n)); S.bal += win; S.mn = null; return { win, mines: M.mines };
  },
  wheel(u) {
    const S = u.S, now = Date.now(); if (!(now >= S.wheelAt || S.spins > 0)) return { err: 'Спин пока недоступен' };
    const tot = SEC.reduce((a, s) => a + s.w, 0); let x = rand() * tot, i = 0; for (; i < SEC.length - 1; i++) { if ((x -= SEC[i].w) < 0) break; }
    if (now >= S.wheelAt) S.wheelAt = now + DAY; else S.spins--;
    S.bal += SEC[i].v; return { i, v: SEC[i].v };
  },
  bottles(u) { const S = u.S; if (Date.now() < S.bottleAt) return { err: 'Бутылки ещё не накопились' };
    if ((S.ds.bt || 0) >= BOTTLES_DAY) return { err: `Пункт приёма на сегодня закрыт: не больше ${BOTTLES_DAY} сдач в день` }; S.ds.bt = (S.ds.bt || 0) + 1; S.bal += 25; S.bottles++; S.bottleAt = Date.now() + 30000; return {}; },
  claim(u, b) { const S = u.S, q = QUESTS.find(x => x.id === b.q); if (!q || S.qd.includes(q.id) || q.f(S) < q.g) return { err: 'Задание ещё не выполнено' }; S.qd.push(q.id); S.bal += q.rw; return { rw: q.rw }; },
  dclaim(u, b) { const S = u.S, q = DQ.find(x => x.id === b.q); if (!q || S.dq.includes(q.id) || (S.ds[q.id] || 0) < q.g) return { err: 'Задание ещё не выполнено' }; S.dq.push(q.id); S.bal += q.rw; return { rw: q.rw }; },
  promo(u, b) {
    const S = u.S, code = String(b.code || '').trim().toUpperCase().replace(/Ё/g, 'Е').replace(/\s+/g, '').slice(0, 40), p = PROMOS[code];
    if (!p) return { err: 'Такого промокода нет.' };
    if (p.add && S.codes.includes(code)) return { err: 'Этот промокод уже использован.' };
    if (p.inf) S.inf = true; if (p.add) S.bal += p.add; if (!S.codes.includes(code)) S.codes.push(code);
    return { t: p.t };
  },
  inf(u, b) { const S = u.S; if (!S.codes.includes('МУСОРКОРОЛЬ')) return { err: 'Нет такого режима' }; S.inf = !!b.on; return {}; },
  name(u, b) { const nm = cleanName(b.name); if (nm.length < 2) return { err: 'Имя от 2 до 18 символов' }; u.name = nm; return {}; },
  daily(u) {
    const S = u.S, t = today(); if (S.daily === t) return { err: 'Сегодня награда уже получена' };
    S.streak = S.daily === dayStr(Date.now() - DAY) ? S.streak + 1 : 1; S.daily = t;
    const rw = DAILY[Math.min(S.streak, 7) - 1]; S.bal += rw; return { rw, streak: S.streak };
  },
  async task(u, b) {
    const S = u.S, t = TASKS.find(x => x.id === b.id);
    if (!t || !taskOn(t)) return { err: 'Такого задания нет' };
    if (S.tasks.includes(t.id)) return { err: 'Задание уже выполнено' };
    if (t.tg && !u.tg) return { err: 'Это задание выполняется в Telegram' };
    if (t.id === 'sub' && !(await isMember(u.tg))) return { err: 'Подписка не найдена. Подпишись и нажми «Проверить» ещё раз' };
    if (t.id === 'bot' && !Q.botGet.get(u.tg)) return { err: 'Открой бота и нажми «Запустить», потом проверь' };
    if (t.id === 'apk' && !b.app) return { err: 'Открой игру в приложении для Android' };
    if (t.g) { const c = Q.refCount.get(u.id); if (Number(c.a) < t.g) return { err: `Нужно активных друзей: ${t.g}` }; }
    if (S.tasks.includes(t.id)) return { err: 'Задание уже выполнено' };
    S.tasks.push(t.id); S.bal += t.rw; return { rw: t.rw };
  },
  top(u, b) {
    const k = ['best', 'opened', 'lvl'].includes(b.s) ? b.s : 'best';
    const rows = Q.top[k].all().map(r => ({ nm: r.name || ('Игрок ' + r.id), lvl: r.lvl, opened: r.opened, b: r.best, bv: r.best_v, me: r.id === u.id ? 1 : 0 }));
    return { rows };
  }
};
async function onAct(u, b) {
  checkDay(u.S);
  const fn = Object.prototype.hasOwnProperty.call(H, b.a) && H[b.a]; if (!fn) return { err: 'Неизвестное действие' };
  let r; try { r = (await fn(u, b)) || {}; } catch (e) { log('Ошибка действия', b.a, e); r = { err: 'Ошибка сервера' }; }
  persist(u); refCheck(u);
  return Object.assign(r, { state: pub(u.S), me: meInfo(u) });
}

/* ---------- вход ---------- */
const GUEST_RATE = new Map();
function auth(b, ip) {
  let uid = null, ref = null;
  const tgd = checkInit(String(b.initData || ''));
  const refRaw = String((tgd && tgd.start) || b.ref || '').replace(/^r/, ''), refId = int(refRaw, 1, 1e12);
  if (tgd && tgd.user && tgd.user.id) {
    const ex = Q.byTg.get(tgd.user.id);
    if (ex) uid = ex.id;
    else {
      const bot = Q.botGet.get(tgd.user.id); ref = refId || (bot && bot.ref) || null;
      if (ref && !Q.byId.get(ref)) ref = null;
      uid = createUser(tgd.user.id, null, cleanName(tgd.user.first_name) || null, ref, ip);
    }
  } else {
    const g = String(b.guest || ''); const ex = g.length >= 20 && Q.byGuest.get(g);
    if (ex) uid = ex.id;
    else {
      const gk = ipKey(ip), now = Date.now(), list = (GUEST_RATE.get(gk) || []).filter(t => now - t < 3600e3);
      if (list.length >= 15) return { err: 'Слишком много новых аккаунтов с этого адреса, попробуй позже' };
      list.push(now); GUEST_RATE.set(gk, list);
      ref = refId && Q.byId.get(refId) ? refId : null;
      const secret = newId(24); uid = createUser(null, secret, null, ref, ip);
      var guest = secret;
    }
  }
  const u = load(uid), token = newId(24); Q.sesIns.run(token, uid, Date.now());
  Q.sesTrim.run(uid, uid);
  if (b.app && !u.S.app) { u.S.app = 1; persist(u); }
  checkDay(u.S);
  return { token, guest, state: pub(u.S), me: meInfo(u), cfg: cfg() };
}

/* ---------- защита: лимиты запросов ---------- */
// ведро токенов: burst запросов сразу, потом rate в секунду
const BUCKETS = new Map();
function allow(key, burst, rate) {
  const now = Date.now(); let b = BUCKETS.get(key);
  if (!b) { b = { t: burst, at: now }; BUCKETS.set(key, b); }
  b.t = Math.min(burst, b.t + (now - b.at) / 1000 * rate); b.at = now;
  if (b.t < 1) return false; b.t -= 1; return true;
}
setInterval(() => {
  const now = Date.now(), old = now - 600e3; for (const [k, b] of BUCKETS) if (b.at < old) BUCKETS.delete(k);
  for (const [k, l] of GUEST_RATE) if (!l.some(t => now - t < 3600e3)) GUEST_RATE.delete(k);
  const busyU = new Set([...CLIENTS].map(c => c.uid)); for (const b of BATTLES.values()) b.players.forEach(p => p.uid && busyU.add(p.uid)); CR.bets.forEach(b => b.uid && busyU.add(b.uid));
  for (const id of USERS.keys()) if (!busyU.has(id) && !LOCKS.has(id)) USERS.delete(id);
}, 300e3);
const SESSION_TTL = 180 * DAY;
setInterval(() => { try { db.prepare('DELETE FROM sessions WHERE created < ?').run(Date.now() - SESSION_TTL); } catch (e) { } }, 6 * 3600e3);
const LOCKS = new Set(); // одно действие игрока за раз: защита от гонок двойным кликом и скриптами
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; media-src 'self' data:; connect-src 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; base-uri 'none'; form-action 'self'";

const STATIC = new Map();
function staticFile(f) {
  const m = fs.statSync(f).mtimeMs, c = STATIC.get(f);
  if (c && c.m === m) return c.buf;
  const buf = fs.readFileSync(f); STATIC.set(f, { m, buf }); return buf;
}
let HTML = null;
function indexHtml() {
  const f = path.join(ROOT, 'index.html'), m = fs.statSync(f).mtimeMs;
  if (!HTML || HTML.m !== m) HTML = { m, buf: fs.readFileSync(f) };
  return HTML.buf;
}

/* ---------- HTTP ---------- */
const json = (res, o, code = 200) => { const s = JSON.stringify(o); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(s); };
function readBody(req) {
  return new Promise((ok, bad) => {
    let n = 0; const ch = [];
    req.on('data', d => { n += d.length; if (n > 64 * 1024) { bad(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else ch.push(d); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(ch).toString('utf8') || '{}')); } catch (e) { bad(e); } });
    req.on('error', bad);
  });
}
const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
Q.sesGet = db.prepare('SELECT uid FROM sessions WHERE token=? AND created>?');
const sesUid = t => { const r = t && Q.sesGet.get(String(t).slice(0, 64), Date.now() - SESSION_TTL); return r ? r.uid : null; };
const sessionUid = req => { const m = /^Bearer (.+)$/.exec(req.headers.authorization || ''); return m ? sesUid(m[1]) : null; };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    const ip = clientIp(req);
    if (!allow('ip:' + ipKey(ip), 120, 40)) { res.writeHead(429, { 'retry-after': '2' }); return res.end(); }
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const html = indexHtml();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP }); return res.end(html);
    }
    if (req.method === 'GET' && /^\/img\/[a-z0-9-]+\.webp$/.test(p)) {
      const f = path.join(ROOT, p);
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' }); return res.end(staticFile(f));
    }
    if (p === '/api/ping') return json(res, { ok: true });
    if (p === '/app.apk') { res.writeHead(302, { location: APK_URL }); return res.end(); }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/api/events' && req.method === 'GET') {
      const uid = sesUid(url.searchParams.get('token')); if (!uid) { res.writeHead(401); return res.end(); }
      const mine = [...CLIENTS].filter(c => c.uid === uid); if (mine.length >= 4) { try { mine[0].res.end(); } catch (e) { } CLIENTS.delete(mine[0]); }
      if (CLIENTS.size >= 5000) { res.writeHead(503); return res.end(); }
      const r = { uid };
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const c = { res, uid: r.uid }; CLIENTS.add(c);
      write(c, { t: 'hello', feed: FEED, online: onlineCount(), lobby: lobbyPub(), cr: crPub(), now: Date.now() });
      req.on('close', () => CLIENTS.delete(c)); return;
    }
    if (req.method === 'POST' && p === '/api/auth') { if (!allow('auth:' + ip, 10, 0.2)) return json(res, { err: 'Слишком много входов, подожди минуту' }); return json(res, auth(await readBody(req), ip)); }
    if (req.method === 'POST' && p === '/api/act') {
      const uid = sessionUid(req); const u = uid && load(uid); if (!u) return json(res, { relogin: true });
      if (!allow('u:' + uid, 20, 8)) return json(res, { err: 'Слишком быстро. Подожди секунду' });
      const b = await readBody(req); if (!b || typeof b !== 'object' || typeof b.a !== 'string') return json(res, { err: 'Неверный запрос' });
      if (b.a === 'top' || b.a === 'sync') return json(res, await onAct(u, b));
      if (LOCKS.has(uid)) return json(res, { err: 'Подожди, прошлое действие ещё выполняется' });
      LOCKS.add(uid); try { return json(res, await onAct(u, b)); } finally { LOCKS.delete(uid); }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Не найдено');
  } catch (e) {
    if (!res.headersSent) { res.writeHead(e.code === 413 ? 413 : 400, { 'content-type': 'text/plain; charset=utf-8' }); }
    res.end('Ошибка запроса');
  }
});
process.on('uncaughtException', e => log('Необработанная ошибка:', e && e.stack || e));
process.on('unhandledRejection', e => log('Необработанный промис:', e && e.stack || e));
let stopping = false;
function shutdown() {
  if (stopping) return; stopping = true; log('Останавливаюсь: возвращаю ставки из незавершённых игр');
  try {
    for (const b of BATTLES.values()) for (const p of b.players) if (p.uid) { const u = load(p.uid); if (u && !u.S.inf) { u.S.bal += b.cost; persist(u); } }
    if (CR.ph !== 'end') for (const x of CR.bets) if (x.uid && !x.out) { const u = load(x.uid); if (u && !u.S.inf) { u.S.bal += x.bet; persist(u); } }
  } catch (e) { log('Ошибка возврата ставок:', e.message); }
  server.close(); setTimeout(() => process.exit(0), 500);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
function backup() {
  try {
    const dir = path.join(DATA_DIR, 'backup'); fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), name = `khlam-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.db`, f = path.join(dir, name);
    if (!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
    fs.readdirSync(dir).filter(x => /^khlam-.*\.db$/.test(x)).sort().slice(0, -7).forEach(x => fs.unlinkSync(path.join(dir, x)));
  } catch (e) { log('Ошибка резервной копии:', e.message); }
}
backup(); setInterval(backup, 3600e3);
crNew();
server.listen(PORT, HOST, () => log(`Хламкейс слушает ${HOST}:${PORT}${PUBLIC_URL ? ' · ' + PUBLIC_URL : ''}`));
botLoop();
