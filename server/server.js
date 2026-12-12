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
  { id: 'apk', n: 'Установи приложение для Android', rw: 300 },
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
  const o = { ...S }; delete o.ip; delete o.lip; delete o.refBad; o.mn = S.mn ? { bet: S.mn.bet, n: S.mn.n, open: S.mn.open } : null;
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
for (const sql of ['ALTER TABLE users ADD COLUMN name_key TEXT', 'ALTER TABLE users ADD COLUMN banned INTEGER DEFAULT 0', 'ALTER TABLE users ADD COLUMN ban_reason TEXT', 'ALTER TABLE users ADD COLUMN role TEXT', 'ALTER TABLE users ADD COLUMN seen INTEGER DEFAULT 0']) { try { db.exec(sql); } catch (e) { } }
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_namekey ON users(name_key);
CREATE INDEX IF NOT EXISTS users_seen ON users(seen);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS promos(code TEXT PRIMARY KEY, coins INTEGER, uses INTEGER, used INTEGER DEFAULT 0, until INTEGER, created INTEGER, by_uid INTEGER);
CREATE TABLE IF NOT EXISTS ip_bans(ip TEXT PRIMARY KEY, until INTEGER, reason TEXT, uid INTEGER);
CREATE TABLE IF NOT EXISTS transfer(hash TEXT PRIMARY KEY, uid INTEGER UNIQUE, created INTEGER);
CREATE TABLE IF NOT EXISTS admin_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, uid INTEGER, act TEXT, target INTEGER, info TEXT);`);
const Q = {
  byId: db.prepare('SELECT * FROM users WHERE id=?'),
  byTg: db.prepare('SELECT id FROM users WHERE tg=?'),
  byGuest: db.prepare('SELECT id FROM users WHERE guest=?'),
  guestOf: db.prepare('SELECT guest FROM users WHERE id=?'),
  setGuest: db.prepare('UPDATE users SET guest=? WHERE id=?'),
  ins: db.prepare('INSERT INTO users(tg,guest,name,ref,created,state) VALUES(?,?,?,?,?,?)'),
  setName: db.prepare('UPDATE users SET name=? WHERE id=?'),
  save: db.prepare('UPDATE users SET name=?,state=?,best_v=?,best=?,opened=?,lvl=?,inf=?,seen=? WHERE id=?'),
  byKey: db.prepare('SELECT id FROM users WHERE name_key=?'),
  setNameKey: db.prepare('UPDATE users SET name=?,name_key=? WHERE id=?'),
  setActive: db.prepare('UPDATE users SET active=1 WHERE id=?'),
  refCount: db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(active),0) AS a FROM users WHERE ref=?'),
  sesIns: db.prepare('INSERT INTO sessions(token,uid,created) VALUES(?,?,?)'),
  sesGet: db.prepare('SELECT uid FROM sessions WHERE token=?'),
  sesTrim: db.prepare('DELETE FROM sessions WHERE uid=? AND token NOT IN (SELECT token FROM sessions WHERE uid=? ORDER BY created DESC LIMIT 10)'),
  botGet: db.prepare('SELECT * FROM bot_users WHERE tg=?'),
  botIns: db.prepare('INSERT INTO bot_users(tg,ref,started) VALUES(?,?,?) ON CONFLICT(tg) DO NOTHING'),
  top: {
    best: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 AND banned<? ORDER BY best_v DESC, id LIMIT 30'),
    opened: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 AND banned<? ORDER BY opened DESC, id LIMIT 30'),
    lvl: db.prepare('SELECT id,name,lvl,opened,best,best_v FROM users WHERE inf=0 AND banned<? ORDER BY lvl DESC, opened DESC, id LIMIT 30')
  }
};
const USERS = new Map();
function load(id) {
  if (USERS.has(id)) return USERS.get(id);
  const r = Q.byId.get(id); if (!r) return null;
  let st = {}; try { st = JSON.parse(r.state || '{}'); } catch (e) { }
  const u = { id: r.id, tg: r.tg, name: r.name || ('Игрок ' + r.id), ref: r.ref, active: r.active, named: r.name_key != null, role: r.role || '', banned: r.banned || 0, banReason: r.ban_reason || '', S: Object.assign(blank(), st) };
  USERS.set(id, u); return u;
}
function persist(u) { const S = u.S; Q.save.run(u.name, JSON.stringify(S), Math.round(S.bestV || 0), S.best || null, S.opened, S.lvl, S.inf ? 1 : 0, Date.now(), u.id); }
function createUser(tg, guest, name, ref, ip) {
  const S = fresh(); S.ip = ipKey(ip); if (ref) S.bal += REF_WELCOME;
  const r = Q.ins.run(tg, guest, name, ref, Date.now(), JSON.stringify(S));
  const id = Number(r.lastInsertRowid);
  if (!name || !trySetName(id, name)) Q.setName.run('Игрок ' + id, id);
  return id;
}
/* ---------- имена, роли, баны ---------- */
// ключ имени: регистр, похожие русские/латинские буквы, 0/O, 1/l/I и разделители считаются одинаковыми
const LOOK = { 'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'l', 'ї': 'l', 'i': 'l', '1': 'l', '|': 'l', '0': 'o', 'з': '3', 'ч': '4', 'б': '6' };
const nameKey = n => [...String(n || '').normalize('NFKC').toLowerCase()].map(ch => LOOK[ch] || ch).join('').replace(/[^\p{L}\p{N}]/gu, '');
const RESERVED = ['admin', 'админ', 'администратор', 'модер', 'moder', 'support', 'поддержка', 'хламкейс', 'khlamkeys', 'система', 'system'].map(nameKey);
const DEF_KEY = nameKey('Игрок');
const reservedName = k => RESERVED.some(r => k.includes(r)) || (k.startsWith(DEF_KEY) && /^\d*$/.test(k.slice(DEF_KEY.length)));
function trySetName(id, nm) { const k = nameKey(nm); if (k.length < 2 || reservedName(k)) return false; const ex = Q.byKey.get(k); if (ex && ex.id !== id) return false; try { Q.setNameKey.run(nm, k, id); return true; } catch (e) { return false; } }
function claimName(u, nm, force) {
  nm = cleanName(nm); const k = nameKey(nm);
  if (nm.length < 2 || k.length < 2) return 'Имя от 2 до 18 символов, нужны буквы или цифры';
  if (!force && reservedName(k)) return 'Такое имя брать нельзя';
  const ex = Q.byKey.get(k); if (ex && ex.id !== u.id) return 'Это имя уже занято другим игроком';
  try { Q.setNameKey.run(nm, k, u.id); } catch (e) { return 'Это имя уже занято другим игроком'; }
  u.name = nm; u.named = true; return null;
}
// один раз: закрепить уже существующие имена за теми, кто взял их первым
if (!db.prepare("SELECT 1 FROM meta WHERE k='names1'").get()) {
  for (const r of db.prepare('SELECT id,name FROM users WHERE name_key IS NULL ORDER BY id').all()) if (r.name) trySetName(r.id, r.name);
  db.prepare("INSERT INTO meta(k,v) VALUES('names1','1')").run();
}
const ADMIN_NAME = (ENV.ADMIN_NAME || 'Cuci45609').trim();
if (ADMIN_NAME && !db.prepare("SELECT 1 FROM users WHERE role='admin' LIMIT 1").get()) {
  const r = Q.byKey.get(nameKey(ADMIN_NAME));
  if (r) { db.prepare("UPDATE users SET role='admin' WHERE id=?").run(r.id); log('Администратор назначен: игрок ' + r.id); }
}
const FOREVER = 9e15;
const isBanned = u => u.banned > Date.now();
const banMsg = u => 'Аккаунт заблокирован' + (u.banned < FOREVER ? ' до ' + new Date(u.banned).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' (МСК)' : ' навсегда') + (u.banReason ? '. Причина: ' + u.banReason : '');
Q.ipBan = db.prepare('SELECT * FROM ip_bans WHERE ip=? AND until>?');
const metaGet = k => { const r = db.prepare('SELECT v FROM meta WHERE k=?').get(k); try { return r ? JSON.parse(r.v) : null; } catch (e) { return null; } };
const metaSet = (k, v) => db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
const annNow = () => { const a = metaGet('ann'); return a && a.text && (!a.until || a.until > Date.now()) ? a : null; };

let BOT = '';
const refLink = id => BOT ? `https://t.me/${BOT}?start=r${id}` : PUBLIC_URL ? `${PUBLIC_URL}/play?ref=${id}` : '';
function meInfo(u) { const c = Q.refCount.get(u.id); return { id: u.id, name: u.name, role: u.role || '', named: !!u.named, tg: !!u.tg, refs: Number(c.n), active: Number(c.a), link: refLink(u.id) }; }
const cfg = () => ({ webOpens: 30, bot: BOT, channel: CHANNEL, apk: '/app.apk', tasks: TASKS.filter(taskOn), daily: DAILY, welcome: REF_WELCOME, refBonus: REF_ACTIVE, refOpens: ACTIVE_OPENS });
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
  bottles(u, b) { const S = u.S; if (Date.now() < S.bottleAt) return { err: 'Бутылки ещё не накопились' };
    if ((S.ds.bt || 0) >= BOTTLES_DAY) return { err: `Пункт приёма на сегодня закрыт: не больше ${BOTTLES_DAY} сдач в день` }; S.ds.bt = (S.ds.bt || 0) + 1; S.bal += b && b.app ? 50 : 25; S.bottles++; S.bottleAt = Date.now() + 30000; return {}; },
  claim(u, b) { const S = u.S, q = QUESTS.find(x => x.id === b.q); if (!q || S.qd.includes(q.id) || q.f(S) < q.g) return { err: 'Задание ещё не выполнено' }; S.qd.push(q.id); S.bal += q.rw; return { rw: q.rw }; },
  dclaim(u, b) { const S = u.S, q = DQ.find(x => x.id === b.q); if (!q || S.dq.includes(q.id) || (S.ds[q.id] || 0) < q.g) return { err: 'Задание ещё не выполнено' }; S.dq.push(q.id); S.bal += q.rw; return { rw: q.rw }; },
  promo(u, b) {
    const S = u.S, code = String(b.code || '').trim().toUpperCase().replace(/Ё/g, 'Е').replace(/\s+/g, '').slice(0, 40), p = PROMOS[code];
    if (!p) {
      const dp = Q.promoGet.get(code);
      if (!dp || (dp.until && dp.until < Date.now())) return { err: 'Такого промокода нет.' };
      if (S.codes.includes(code)) return { err: 'Этот промокод уже использован.' };
      if (dp.uses && dp.used >= dp.uses) return { err: 'Промокод закончился: его уже активировали все, кто успел.' };
      Q.promoUse.run(code); S.bal += dp.coins; S.codes.push(code);
      return { t: '+' + dp.coins.toLocaleString('ru-RU') + ' монет' };
    }
    if (p.add && S.codes.includes(code)) return { err: 'Этот промокод уже использован.' };
    if (p.inf) S.inf = true; if (p.add) S.bal += p.add; if (!S.codes.includes(code)) S.codes.push(code);
    return { t: p.t };
  },
  inf(u, b) { const S = u.S; if (!S.codes.includes('МУСОРКОРОЛЬ')) return { err: 'Нет такого режима' }; S.inf = !!b.on; return {}; },
  name(u, b) { const e = claimName(u, b.name, u.role === 'admin'); return e ? { err: e } : {}; },
  adm(u, b) { return admin(u, b); },
  daily(u, b) {
    const S = u.S, t = today(); if (S.daily === t) return { err: 'Сегодня награда уже получена' };
    S.streak = S.daily === dayStr(Date.now() - DAY) ? S.streak + 1 : 1; S.daily = t;
    const rw = DAILY[Math.min(S.streak, 7) - 1] * (b && b.app ? 2 : 1); S.bal += rw; return { rw, streak: S.streak, app: !!(b && b.app) };
  },
  tcode(u) {
    // код переноса аккаунта: 12 символов без похожих букв, действует 7 дней, один раз
    const AB = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = '';
    for (let i = 0; i < 12; i++) c += AB[crypto.randomInt(0, AB.length)];
    Q.tDelUid.run(u.id); Q.tIns.run(tHash(c), u.id, Date.now());
    return { code: c.match(/.{4}/g).join('-'), days: 7 };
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
    const rows = Q.top[k].all(Date.now()).map(r => ({ nm: r.name || ('Игрок ' + r.id), lvl: r.lvl, opened: r.opened, b: r.best, bv: r.best_v, me: r.id === u.id ? 1 : 0 }));
    return { rows };
  }
};
/* ---------- админка ---------- */
Object.assign(Q, {
  promoGet: db.prepare('SELECT * FROM promos WHERE code=?'),
  promoUse: db.prepare('UPDATE promos SET used=used+1 WHERE code=?'),
  promoIns: db.prepare('INSERT INTO promos(code,coins,uses,used,until,created,by_uid) VALUES(?,?,?,0,?,?,?) ON CONFLICT(code) DO UPDATE SET coins=excluded.coins,uses=excluded.uses,until=excluded.until'),
  promoList: db.prepare('SELECT * FROM promos ORDER BY created DESC LIMIT 100'),
  promoDel: db.prepare('DELETE FROM promos WHERE code=?'),
  logIns: db.prepare('INSERT INTO admin_log(at,uid,act,target,info) VALUES(?,?,?,?,?)'),
  logList: db.prepare('SELECT l.*, u.name AS who, t.name AS tname FROM admin_log l LEFT JOIN users u ON u.id=l.uid LEFT JOIN users t ON t.id=l.target ORDER BY l.id DESC LIMIT 100'),
  setBan: db.prepare('UPDATE users SET banned=?, ban_reason=? WHERE id=?'),
  setRole: db.prepare('UPDATE users SET role=? WHERE id=?'),
  ipBanIns: db.prepare('INSERT INTO ip_bans(ip,until,reason,uid) VALUES(?,?,?,?) ON CONFLICT(ip) DO UPDATE SET until=excluded.until,reason=excluded.reason,uid=excluded.uid'),
  ipBanDelUid: db.prepare('DELETE FROM ip_bans WHERE uid=?')
});
const ROW = 'id,name,lvl,opened,best_v,banned,role,created,seen,inf,tg';
const LIST = {
  recent: db.prepare(`SELECT ${ROW} FROM users ORDER BY seen DESC, id DESC LIMIT 40`),
  fresh: db.prepare(`SELECT ${ROW} FROM users ORDER BY id DESC LIMIT 40`),
  banned: db.prepare(`SELECT ${ROW} FROM users WHERE banned>? ORDER BY banned DESC LIMIT 100`),
  staff: db.prepare(`SELECT ${ROW} FROM users WHERE role IN ('admin','mod') ORDER BY id`),
  rich: db.prepare(`SELECT ${ROW} FROM users WHERE banned<? ORDER BY best_v DESC LIMIT 40`),
  find: db.prepare(`SELECT ${ROW} FROM users WHERE name LIKE ? ESCAPE '\\' OR name_key LIKE ? ESCAPE '\\' ORDER BY seen DESC LIMIT 40`)
};
const STARTED = Date.now();
const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const rowPub = r => ({ id: r.id, name: r.name, lvl: r.lvl, opened: r.opened, bv: r.best_v, banned: r.banned > Date.now() ? r.banned : 0, role: r.role || '', created: r.created, seen: r.seen, inf: !!r.inf, tg: !!r.tg, on: [...CLIENTS].some(c => c.uid === r.id) });
const RANK = { '': 0, mod: 1, admin: 2 };
const kick = uid => { for (const c of [...CLIENTS]) if (c.uid === uid) { try { c.res.end(); } catch (e) { } CLIENTS.delete(c); } };
function admin(u, b) {
  if (!RANK[u.role]) return { err: 'Нет доступа' };
  const op = String(b.op || ''), isAdm = u.role === 'admin', now = Date.now();
  const ADMIN_ONLY = ['coins', 'item', 'role', 'ann', 'promoNew', 'promoDel', 'promoList', 'log', 'inf'];
  if (ADMIN_ONLY.includes(op) && !isAdm) return { err: 'Это может только администратор' };
  const audit = (act, target, info) => Q.logIns.run(now, u.id, act, target || null, info ? String(info).slice(0, 300) : null);
  let t = null;
  if (b.id != null) {
    const id = int(b.id, 1, 1e12); t = id && load(id); if (!t) return { err: 'Игрок не найден' };
    if (['ban', 'rename', 'kick', 'role', 'coins', 'item', 'inf'].includes(op) && t.id !== u.id && RANK[t.role] >= RANK[u.role] && !isAdm) return { err: 'Нельзя трогать равного или старшего по роли' };
  }
  const tell = (note) => { persist(t); sendTo(t.id, { t: 'state', state: pub(t.S), me: meInfo(t), note }); };
  switch (op) {
    case 'stats': {
      const cnt = (sql, ...a) => Number(Object.values(db.prepare(sql).get(...a))[0] || 0);
      let dbSize = 0; try { dbSize = fs.statSync(path.join(DATA_DIR, 'khlam.db')).size; } catch (e) { }
      return { stats: {
        users: cnt('SELECT COUNT(*) FROM users'), today: cnt('SELECT COUNT(*) FROM users WHERE created>=?', startOfDay()),
        week: cnt('SELECT COUNT(*) FROM users WHERE created>=?', now - 7 * DAY), dau: cnt('SELECT COUNT(*) FROM users WHERE seen>=?', startOfDay()),
        wau: cnt('SELECT COUNT(*) FROM users WHERE seen>=?', now - 7 * DAY), online: onlineCount(), conns: CLIENTS.size,
        opened: cnt('SELECT COALESCE(SUM(opened),0) FROM users'), banned: cnt('SELECT COUNT(*) FROM users WHERE banned>?', now),
        app: cnt("SELECT COUNT(*) FROM users WHERE state LIKE '%\"app\":1%'"), refs: cnt('SELECT COUNT(*) FROM users WHERE ref IS NOT NULL'),
        battles: BATTLES.size, crash: CR.bets.length, uptime: now - STARTED, mem: Math.round(process.memoryUsage().rss / 1048576), db: dbSize
      }, ann: annNow() };
    }
    case 'list': {
      const q = String(b.q || '').trim().slice(0, 40);
      let rows;
      if (q) { const id = int(q.replace(/^#/, ''), 1, 1e12); const esc = x => x.replace(/[\\%_]/g, m => '\\' + m);
        rows = LIST.find.all('%' + esc(q) + '%', '%' + esc(nameKey(q)) + '%'); if (id && !rows.some(r => r.id === id)) { const r = db.prepare(`SELECT ${ROW} FROM users WHERE id=?`).get(id); if (r) rows.unshift(r); } }
      else { const f = LIST[b.f] ? b.f : 'recent'; rows = f === 'banned' || f === 'rich' ? LIST[f].all(now) : LIST[f].all(); }
      return { rows: rows.map(rowPub) };
    }
    case 'user': {
      if (!t) return { err: 'Игрок не найден' };
      const S = t.S, r = Q.byId.get(t.id), c = Q.refCount.get(t.id);
      return { user: { id: t.id, name: t.name, role: t.role, banned: isBanned(t) ? t.banned : 0, reason: t.banReason, created: r.created, seen: r.seen, tg: !!t.tg,
        lvl: S.lvl, xp: S.xp, bal: Math.floor(S.bal), inf: !!S.inf, opened: S.opened, spent: Math.round(S.spent), earned: Math.round(S.earned), sold: S.sold,
        inv: S.inv.length, invV: S.inv.reduce((a, x) => a + (byId[x.id] ? byId[x.id].v * (x.rad ? 2 : 1) : 0), 0), best: S.best, bestV: S.bestV,
        battles: S.battles, bwins: S.bwins, crashes: S.crashes, streak: S.streak, refs: Number(c.n), active: Number(c.a), ref: t.ref, app: !!S.app,
        codes: S.codes.slice(-20), log: S.log.slice(0, 12), on: [...CLIENTS].some(x => x.uid === t.id) } };
    }
    case 'ban': {
      if (t.id === u.id) return { err: 'Себя забанить нельзя' };
      const hours = int(b.hours, 0, 24 * 3650), reason = String(b.reason || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 120);
      if (hours == null) return { err: 'Неверный срок' };
      const until = hours ? now + hours * 3600e3 : FOREVER;
      t.banned = until; t.banReason = reason; Q.setBan.run(until, reason, t.id);
      if (b.ip && t.S.lip) Q.ipBanIns.run(t.S.lip, until, reason, t.id);
      sendTo(t.id, { t: 'ban', msg: banMsg(t) }); setTimeout(() => kick(t.id), 300);
      audit('ban', t.id, (hours ? hours + ' ч' : 'навсегда') + (b.ip ? ' + IP' : '') + (reason ? ': ' + reason : ''));
      return { ok: 'Игрок ' + t.name + ' заблокирован' };
    }
    case 'unban': {
      t.banned = 0; t.banReason = ''; Q.setBan.run(0, null, t.id); Q.ipBanDelUid.run(t.id);
      audit('unban', t.id); return { ok: 'Игрок ' + t.name + ' разблокирован' };
    }
    case 'kick': { kick(t.id); audit('kick', t.id); return { ok: 'Соединение игрока закрыто' }; }
    case 'rename': {
      const nm = String(b.name || '').trim();
      if (!nm) { Q.setNameKey.run('Игрок ' + t.id, null, t.id); t.name = 'Игрок ' + t.id; t.named = false; }
      else { const e = claimName(t, nm, true); if (e) return { err: e }; }
      tell('Администратор изменил твоё имя на «' + t.name + '»'); audit('rename', t.id, t.name); return { ok: 'Имя изменено: ' + t.name };
    }
    case 'coins': {
      const d = int(b.delta, -1e8, 1e8); if (!d) return { err: 'Укажи число монет, например 500 или -500' };
      t.S.bal = Math.max(0, t.S.bal + d); tell(d > 0 ? 'Администратор начислил тебе ' + d.toLocaleString('ru-RU') + ' монет' : 'Администратор списал ' + (-d).toLocaleString('ru-RU') + ' монет');
      audit('coins', t.id, (d > 0 ? '+' : '') + d); return { ok: 'Баланс: ' + Math.floor(t.S.bal).toLocaleString('ru-RU') };
    }
    case 'item': {
      const it = byId[b.item]; if (!it || !Object.hasOwn(byId, b.item)) return { err: 'Нет такого предмета' };
      gain(t.S, it, !!b.rad); tell('Администратор подарил тебе: ' + it.n + (b.rad ? ' (радиоактивный)' : ''));
      audit('item', t.id, it.n + (b.rad ? ' ×2' : '')); return { ok: 'Выдано: ' + it.n };
    }
    case 'inf': { t.S.inf = !!b.on; tell(b.on ? 'Включены бесконечные монеты' : 'Бесконечные монеты выключены'); audit('inf', t.id, b.on ? 'вкл' : 'выкл'); return { ok: 'Готово' }; }
    case 'role': {
      const role = ['admin', 'mod', ''].includes(b.role) ? b.role : null; if (role == null) return { err: 'Неверная роль' };
      if (t.id === u.id) return { err: 'Свою роль менять нельзя' };
      t.role = role; Q.setRole.run(role || null, t.id); tell(role ? 'Тебе выдана роль: ' + (role === 'admin' ? 'администратор' : 'модератор') : 'Роль снята');
      audit('role', t.id, role || 'игрок'); return { ok: 'Роль изменена' };
    }
    case 'ann': {
      const text = String(b.text || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200), hours = int(b.hours, 0, 24 * 30) || 0;
      const a = text ? { text, at: now, until: hours ? now + hours * 3600e3 : 0 } : null;
      metaSet('ann', a); broadcast({ t: 'ann', ann: a }); audit('ann', null, text || 'снято'); return { ok: text ? 'Объявление показано всем' : 'Объявление снято', ann: a };
    }
    case 'promoList': return { promos: Q.promoList.all() };
    case 'promoNew': {
      const code = String(b.code || '').trim().toUpperCase().replace(/Ё/g, 'Е').replace(/\s+/g, '');
      if (!/^[A-ZА-Я0-9]{3,24}$/.test(code)) return { err: 'Код: 3–24 буквы или цифры, без пробелов' };
      if (PROMOS[code]) return { err: 'Такой код уже есть в игре' };
      const coins = int(b.coins, 1, 1e7), uses = int(b.uses, 0, 1e6) || 0, hours = int(b.hours, 0, 24 * 365) || 0;
      if (!coins) return { err: 'Награда: от 1 до 10 000 000 монет' };
      Q.promoIns.run(code, coins, uses, hours ? now + hours * 3600e3 : 0, now, u.id);
      audit('promo', null, code + ' +' + coins + (uses ? ' ×' + uses : '')); return { ok: 'Промокод ' + code + ' создан', promos: Q.promoList.all() };
    }
    case 'promoDel': { Q.promoDel.run(String(b.code || '')); audit('promoDel', null, b.code); return { ok: 'Промокод удалён', promos: Q.promoList.all() }; }
    case 'log': return { log: Q.logList.all().map(l => ({ at: l.at, who: l.who, act: l.act, target: l.target, tname: l.tname, info: l.info })) };
  }
  return { err: 'Неизвестная команда' };
}
/* ---------- браузер на Android: ограничения, которые снимает приложение ---------- */
const WEB_OPENS = 30;
const webLock = b => !b.app && !!b.and;
{
  const open0 = H.open;
  H.open = async (u, b) => {
    const buy = !['demo', 'free'].includes(b.mode);
    if (buy && webLock(b)) {
      if (int(b.n, 1, 5) > 1) return { err: 'Открывать по несколько ящиков сразу можно в приложении', lock: 'multi' };
      if ((u.S.ds.wo || 0) >= WEB_OPENS) return { err: `В браузере сегодня можно открыть ${WEB_OPENS} ящиков. В приложении лимита нет`, lock: 'limit' };
    }
    const r = await open0(u, b);
    if (buy && webLock(b) && r && !r.err) u.S.ds.wo = (u.S.ds.wo || 0) + 1;
    return r;
  };
}
async function onAct(u, b) {
  checkDay(u.S);
  const fn = Object.prototype.hasOwnProperty.call(H, b.a) && H[b.a]; if (!fn) return { err: 'Неизвестное действие' };
  let r; try { r = (await fn(u, b)) || {}; } catch (e) { log('Ошибка действия', b.a, e); r = { err: 'Ошибка сервера' }; }
  persist(u); refCheck(u);
  return Object.assign(r, { state: pub(u.S), me: meInfo(u) });
}

/* ---------- вход ---------- */
const tHash = c => crypto.createHash('sha256').update('khlam-transfer:' + String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
Object.assign(Q, {
  tIns: db.prepare('INSERT INTO transfer(hash,uid,created) VALUES(?,?,?)'),
  tDelUid: db.prepare('DELETE FROM transfer WHERE uid=?'),
  tGet: db.prepare('SELECT uid FROM transfer WHERE hash=? AND created>?'),
  tDel: db.prepare('DELETE FROM transfer WHERE hash=?')
});
const GUEST_RATE = new Map();
function auth(b, ip) {
  let uid = null, ref = null;
  const ib = Q.ipBan.get(ipKey(ip), Date.now()); if (ib) { const m = 'Вход с этого адреса заблокирован' + (ib.reason ? '. Причина: ' + ib.reason : ''); return { err: m, banned: m }; }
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
    if (b.tcode) {
      const h = tHash(String(b.tcode).slice(0, 40)), t = Q.tGet.get(h, Date.now() - 7 * DAY);
      if (!t || !Q.byId.get(t.uid)) return { err: 'Код не подошёл. Проверь буквы или получи новый код в старом приложении' };
      Q.tDel.run(h); uid = t.uid;
      let gs = Q.guestOf.get(uid).guest; if (!gs) { gs = newId(24); Q.setGuest.run(gs, uid); }
      var guest = gs;
    }
    else if (ex) uid = ex.id;
    else {
      const gk = ipKey(ip), now = Date.now(), list = (GUEST_RATE.get(gk) || []).filter(t => now - t < 3600e3);
      if (list.length >= 15) return { err: 'Слишком много новых аккаунтов с этого адреса, попробуй позже' };
      list.push(now); GUEST_RATE.set(gk, list);
      ref = refId && Q.byId.get(refId) ? refId : null;
      const secret = newId(24); uid = createUser(null, secret, null, ref, ip);
      var guest = secret;
    }
  }
  const u = load(uid);
  if (isBanned(u)) return { err: banMsg(u), banned: banMsg(u) };
  const token = newId(24); Q.sesIns.run(token, uid, Date.now());
  u.S.lip = ipKey(ip);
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
let STATS = null;
function pubStats() {
  if (!STATS || Date.now() - STATS.at > 30e3) { const r = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(opened),0) AS o FROM users').get(); STATS = { at: Date.now(), players: Number(r.n), opened: Number(r.o) }; }
  return { players: STATS.players, opened: STATS.opened, online: onlineCount() };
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
    if (req.method === 'GET' && p === '/' && !/KhlamkeysApp/.test(req.headers['user-agent'] || '') && fs.existsSync(path.join(ROOT, 'site.html'))) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP }); return res.end(staticFile(path.join(ROOT, 'site.html')));
    }
    if (p === '/api/stats' && req.method === 'GET') return json(res, pubStats());
    if (req.method === 'GET' && (p === '/' || p === '/play' || p === '/index.html')) {
      const html = indexHtml();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP }); return res.end(html);
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/img\/[a-z0-9-]+\.(webp|png)$/.test(p)) {
      const f = path.join(ROOT, p);
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': p.endsWith('.png') ? 'image/png' : 'image/webp', 'cache-control': 'public, max-age=86400' }); return res.end(req.method === 'HEAD' ? undefined : staticFile(f));
    }
    if (p === '/api/ping') return json(res, { ok: true });
    if (p === '/app.apk') { res.writeHead(302, { location: APK_URL }); return res.end(); }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/api/events' && req.method === 'GET') {
      const uid = sesUid(url.searchParams.get('token')); if (!uid) { res.writeHead(401); return res.end(); }
      { const bu = load(uid); if (bu && isBanned(bu)) { res.writeHead(403); return res.end(); } }
      const mine = [...CLIENTS].filter(c => c.uid === uid); if (mine.length >= 4) { try { mine[0].res.end(); } catch (e) { } CLIENTS.delete(mine[0]); }
      if (CLIENTS.size >= 5000) { res.writeHead(503); return res.end(); }
      const r = { uid };
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const c = { res, uid: r.uid }; CLIENTS.add(c);
      write(c, { t: 'hello', ann: annNow(), feed: FEED, online: onlineCount(), lobby: lobbyPub(), cr: crPub(), now: Date.now() });
      req.on('close', () => CLIENTS.delete(c)); return;
    }
    if (req.method === 'POST' && p === '/api/auth') { if (!allow('auth:' + ip, 10, 0.2)) return json(res, { err: 'Слишком много входов, подожди минуту' }); return json(res, auth(await readBody(req), ip)); }
    if (req.method === 'POST' && p === '/api/act') {
      const uid = sessionUid(req); const u = uid && load(uid); if (!u) return json(res, { relogin: true });
      if (isBanned(u)) return json(res, { err: banMsg(u), banned: banMsg(u) });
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
