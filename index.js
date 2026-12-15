'use strict';
/* =============================================================================
   Fatbot3000 — บอท D&D ปรับแต่งได้ (ไฟล์เดียวจบ)
   ต้องมีตัวแปร TOKEN (ใส่ในไฟล์ .env หรือช่อง Environment ของโฮสต์)
   เพิ่มบอทเข้าเซิร์ฟเวอร์แล้วคำสั่งจะลงทะเบียนเองอัตโนมัติ
============================================================================= */
const fs = require('fs');
const path = require('path');

// ---------- โหลด .env (ไม่ต้องพึ่งแพ็กเกจเพิ่ม) ----------
(function loadEnv() {
  try {
    const p = path.join(__dirname, '.env');
    if (!fs.existsSync(p)) return;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* ignore */ }
})();

const {
  Client, GatewayIntentBits, SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits,
  ChannelType, MessageFlags, OAuth2Scopes,
} = require('discord.js');

const TOKEN = process.env.TOKEN || process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('❌ ไม่พบ TOKEN — ใส่ TOKEN=โทเคนบอท ในไฟล์ .env หรือช่อง Environment Variables ของโฮสต์');
  process.exit(1);
}
const EPH = MessageFlags.Ephemeral;
const COLOR = 0x8b5cf6;
let lastError = null;

// =============================================================================
// ข้อมูล (เก็บเป็นไฟล์ data.json)
// =============================================================================
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
let db = { guilds: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); db.guilds ||= {}; } catch { /* เริ่มใหม่ */ }
let saveTimer = null;
function flush() {
  try { fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DATA_FILE + '.tmp', DATA_FILE); }
  catch (e) { console.error('บันทึกข้อมูลไม่สำเร็จ:', e.message); }
}
function save() { if (saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 1500); }
process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
process.on('unhandledRejection', (e) => { lastError = { t: Date.now(), where: 'unhandled', msg: String(e?.message || e) }; console.error(e); });

const MODULES = {
  roll: '🎲 ทอยเต๋า', character: '🧙 ตัวละคร', inventory: '🎒 กระเป๋า/ไอเท็ม',
  combat: '⚔️ การต่อสู้', autosay: '💬 Auto Say / Say',
};

function G(gid) {
  const g = (db.guilds[gid] ||= {});
  const s = (g.settings ||= {});
  s.modules ||= {};
  for (const k of Object.keys(MODULES)) s.modules[k] ??= true;
  s.ruleset ||= {};
  const d = { stats: ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'], base: 10, hp: 10, hpPerLevel: 5, modMode: 'dnd', gold: 50, initStat: 'DEX', xpPerLevel: 100 };
  for (const [k, v] of Object.entries(d)) s.ruleset[k] ??= v;
  s.autosay ||= {}; s.autosay.enabled ??= true; s.autosay.channels ||= []; s.autosay.categories ||= [];
  s.reply ||= {}; s.reply.show ??= true; s.reply.ping ??= true; s.reply.both ??= true;
  s.playerEdit ??= true; s.crit ??= true; s.paused ??= false; s.maxChars ??= 5; s.dmRole ??= null;
  g.users ||= {}; g.items ||= {}; g.combats ||= {}; g.logs ||= []; g.msgMap ||= {};
  return g;
}
const U = (g, uid) => (g.users[uid] ||= { active: null, autosay: true, macros: {}, chars: {} });
const activeChar = (g, uid) => { const u = g.users[uid]; return (u && u.chars[u.active]) || null; };

// =============================================================================
// ตัวช่วยทั่วไป
// =============================================================================
class UErr extends Error {}
const reply = (i, content) => i.reply({ content, flags: EPH });
const rnd = (n) => Math.floor(Math.random() * n) + 1;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const newId = () => Math.random().toString(36).slice(2, 8);
const isUrl = (s) => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s);
const fmtMod = (n) => (n >= 0 ? `+${n}` : `${n}`);
const ikey = (n) => String(n).trim().toLowerCase();
const DMONLY = 'ใช้ได้เฉพาะ DM / แอดมินเท่านั้น';
const isAdmin = (m) => m.permissions.has(PermissionFlagsBits.ManageGuild);
const isDM = (m, g) => isAdmin(m) || (!!g.settings.dmRole && m.roles.cache.has(g.settings.dmRole));
const bar = (v, m) => { const n = m > 0 ? Math.round(clamp(v / m, 0, 1) * 10) : 0; return '▰'.repeat(n) + '▱'.repeat(10 - n); };

const statKey = (g, name) => { const n = String(name).trim().toLowerCase(); return g.settings.ruleset.stats.find((k) => k.toLowerCase() === n) || null; };
const statVal = (g, c, k) => c.stats[k] ?? g.settings.ruleset.base;
const modOf = (g, score) => (g.settings.ruleset.modMode === 'flat' ? score : Math.floor((score - 10) / 2));
const profBonus = (lvl) => 2 + Math.floor((Math.max(1, lvl) - 1) / 4);

// =============================================================================
// ระบบทอยเต๋า  — รองรับ NdM, kh/kl, ! (ระเบิด), + - , ชื่อสถิติ, LVL, PROF
// =============================================================================
function evalFormula(raw, ctx = {}) {
  const f = String(raw).replace(/\s+/g, '');
  if (!f || f.length > 120) throw new UErr('สูตรไม่ถูกต้อง');
  const terms = f.match(/[+-]?[^+-]+/g);
  if (!terms || terms.join('') !== f) throw new UErr('สูตรไม่ถูกต้อง');
  let total = 0; const parts = [];
  for (const t of terms) {
    const sign = t[0] === '-' ? -1 : 1;
    const body = t.replace(/^[+-]/, '');
    let val; let txt;
    const m = body.match(/^(\d*)d(\d+)(?:(kh|kl)(\d+)?)?(!)?$/i);
    if (m) {
      const n = Math.min(+(m[1] || 1), 100); const sides = +m[2];
      if (n < 1 || sides < 1 || sides > 1000) throw new UErr('จำนวนเต๋าหรือจำนวนหน้าไม่ถูกต้อง');
      const rolls = [];
      for (let k = 0; k < n; k++) {
        let r = rnd(sides); let sum = r; let guard = 0;
        while (m[5] && r === sides && sides > 1 && guard++ < 20) { r = rnd(sides); sum += r; }
        rolls.push(sum);
      }
      let keep = rolls.map(() => true);
      if (m[3]) {
        const kN = Math.min(+(m[4] || 1), n); const high = m[3].toLowerCase() === 'kh';
        const idx = rolls.map((_, k) => k).sort((a, b) => (high ? rolls[b] - rolls[a] : rolls[a] - rolls[b]));
        keep = rolls.map(() => false); idx.slice(0, kN).forEach((k) => { keep[k] = true; });
      }
      val = rolls.reduce((s, v, k) => s + (keep[k] ? v : 0), 0);
      txt = `${body.toLowerCase()} [${rolls.map((v, k) => (keep[k] ? `${v}` : `~~${v}~~`)).join(', ')}]`;
    } else if (/^\d+$/.test(body)) { val = +body; txt = body; }
    else {
      const c = ctx.char; const g = ctx.g; const up = body.toUpperCase(); let key;
      if (c && up === 'LVL') { val = c.level; txt = `LVL(${val})`; }
      else if (c && up === 'PROF') { val = profBonus(c.level); txt = `PROF(${fmtMod(val)})`; }
      else if (c && g && (key = statKey(g, body))) { val = modOf(g, statVal(g, c, key)); txt = `${key}(${fmtMod(val)})`; }
      else throw new UErr(`ไม่รู้จัก "${body}" ในสูตร`);
    }
    total += sign * val;
    parts.push((parts.length ? (sign < 0 ? ' − ' : ' + ') : (sign < 0 ? '−' : '')) + txt);
  }
  return { total, text: parts.join('') };
}
function applyMode(f, mode) {
  const s = String(f).replace(/\s+/g, '');
  if (!mode || mode === 'normal') return s;
  const re = /(^|[+-])1?d20(?!\d|k)/i;
  if (!re.test(s)) throw new UErr('โหมดได้เปรียบ/เสียเปรียบใช้ได้เฉพาะสูตรที่มี d20');
  return s.replace(re, (_, p) => p + (mode === 'adv' ? '2d20kh1' : '2d20kl1'));
}

// =============================================================================
// ตัวละคร
// =============================================================================
function newChar(g, name, avatar, statsStr) {
  const rs = g.settings.ruleset;
  const c = { id: newId(), name, avatar: avatar || '', level: 1, xp: 0, hp: rs.hp, maxhp: rs.hp, gold: rs.gold, stats: {}, fields: {}, inv: {} };
  for (const k of rs.stats) c.stats[k] = rs.base;
  if (statsStr) for (const m of statsStr.matchAll(/([^\s,=:]+)\s*[=:]?\s*(\d+)/g)) { const k = statKey(g, m[1]); if (k) c.stats[k] = clamp(+m[2], 0, 999); }
  return c;
}
function addXp(g, c, n) {
  const rs = g.settings.ruleset; c.xp = Math.max(0, c.xp + n); let up = 0;
  while (c.xp >= c.level * rs.xpPerLevel && up < 50) { c.xp -= c.level * rs.xpPerLevel; c.level++; c.maxhp += rs.hpPerLevel; c.hp = c.maxhp; up++; }
  return up;
}
function editChar(g, c, field, value) {
  const f = String(field).trim(); const lf = f.toLowerCase(); const v = String(value).trim();
  const rel = /^[+-]\d/.test(v);
  const num = (cur) => { const n = Number(v); if (!Number.isFinite(n)) throw new UErr('ค่าต้องเป็นตัวเลข'); return rel ? cur + Math.trunc(n) : Math.trunc(n); };
  const key = statKey(g, f);
  if (lf === 'name') c.name = v.slice(0, 50) || c.name;
  else if (lf === 'avatar') { if (!isUrl(v)) throw new UErr('avatar ต้องเป็นลิงก์ที่ขึ้นต้นด้วย http(s)://'); c.avatar = v; }
  else if (lf === 'hp') c.hp = clamp(num(c.hp), 0, c.maxhp);
  else if (lf === 'maxhp') { c.maxhp = Math.max(1, num(c.maxhp)); c.hp = Math.min(c.hp, c.maxhp); }
  else if (lf === 'level') c.level = clamp(num(c.level), 1, 99);
  else if (lf === 'xp') c.xp = Math.max(0, num(c.xp));
  else if (lf === 'gold') c.gold = Math.max(0, num(c.gold));
  else if (key) c.stats[key] = clamp(num(statVal(g, c, key)), 0, 999);
  else {
    if (v === '-') delete c.fields[f];
    else { if (!(f in c.fields) && Object.keys(c.fields).length >= 15) throw new UErr('ข้อมูลเพิ่มเติมได้สูงสุด 15 ช่อง'); c.fields[f.slice(0, 30)] = v.slice(0, 200); }
  }
  return `✅ แก้ **${f}** ของ **${c.name}** แล้ว`;
}
const findChar = (u, name) => Object.values(u.chars).find((c) => c.name.toLowerCase() === String(name).trim().toLowerCase());
function charEmbed(g, c) {
  const rs = g.settings.ruleset;
  const e = new EmbedBuilder().setColor(COLOR).setTitle(c.name)
    .setDescription(`**Lv ${c.level}** · EXP ${c.xp}/${c.level * rs.xpPerLevel} · 🪙 ${c.gold}\n❤️ ${c.hp}/${c.maxhp} ${bar(c.hp, c.maxhp)}`);
  e.addFields({ name: 'สถิติ', value: rs.stats.map((k) => { const v = statVal(g, c, k); return `**${k}** ${v} (${fmtMod(modOf(g, v))})`; }).join('  ·  ') || '-' });
  const fl = Object.entries(c.fields);
  if (fl.length) e.addFields({ name: 'ข้อมูลอื่น', value: fl.map(([k, v]) => `**${k}:** ${v}`).join('\n').slice(0, 1000) });
  const inv = Object.values(c.inv);
  e.addFields({ name: 'กระเป๋า', value: inv.length ? inv.map((x) => `${x.name} ×${x.qty}`).join(', ').slice(0, 1000) : 'ว่าง' });
  if (isUrl(c.avatar)) e.setThumbnail(c.avatar);
  return e;
}

// ---------- กระเป๋า ----------
function invAdd(c, name, qty) { const k = ikey(name); const e = (c.inv[k] ||= { name: String(name).trim().slice(0, 50), qty: 0 }); e.qty += qty; }
function invTake(c, name, qty) { const k = ikey(name); const e = c.inv[k]; if (!e || e.qty < qty) return false; e.qty -= qty; if (e.qty <= 0) delete c.inv[k]; return true; }

// =============================================================================
// Webhook + Auto Say
// =============================================================================
const whCache = new Map();
const baseOf = (ch) => (ch.isThread() ? ch.parent : ch);
async function getWebhook(channel) {
  const base = baseOf(channel);
  if (!base || typeof base.fetchWebhooks !== 'function') throw new UErr('ช่องนี้ไม่รองรับการพูดผ่านตัวละคร');
  let wh = whCache.get(base.id);
  if (wh) return wh;
  const hooks = await base.fetchWebhooks();
  wh = hooks.find((h) => h.owner?.id === client.user.id && h.name === 'DnD Bot');
  if (!wh) wh = await base.createWebhook({ name: 'DnD Bot', reason: 'ระบบ Auto Say / Say' });
  whCache.set(base.id, wh);
  return wh;
}
const safeName = (n) => String(n).replace(/discord/gi, 'D1scord').replace(/clyde/gi, 'C1yde').replace(/[@#:`]/g, '').slice(0, 80) || 'ตัวละคร';
async function sendAs(channel, char, user, payload) {
  const go = async () => {
    const wh = await getWebhook(channel);
    return wh.send({
      ...payload, username: safeName(char.name),
      avatarURL: isUrl(char.avatar) ? char.avatar : user.displayAvatarURL(),
      threadId: channel.isThread() ? channel.id : undefined,
    });
  };
  try { return await go(); } catch (e) { whCache.delete(baseOf(channel)?.id); return go(); }
}
function rememberMsg(g, msgId, userId, c) {
  g.msgMap[msgId] = { userId, charId: c.id, charName: c.name, t: Date.now() };
  const k = Object.keys(g.msgMap);
  if (k.length > 3500) for (const x of k.slice(0, k.length - 3000)) delete g.msgMap[x];
  save();
}
function autosayCovers(g, channel) {
  const s = g.settings.autosay; const base = baseOf(channel);
  return !!base && (s.channels.includes(base.id) || (!!base.parentId && s.categories.includes(base.parentId)));
}

const queues = new Map();
function enqueue(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(fn).catch((e) => { lastError = { t: Date.now(), where: 'autosay', msg: String(e?.message || e) }; console.error(e); });
  queues.set(key, next);
  next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
}

async function handleAutosay(msg, g) {
  const s = g.settings;
  const u = U(g, msg.author.id); const char = activeChar(g, msg.author.id);
  if (!char || u.autosay === false) return;
  const text = msg.content || '';
  if (/^\s*-?#/.test(text)) return;                         // ขึ้นต้นด้วย # หรือ -# = คุยนอกบท
  if (!text.trim() && msg.attachments.size === 0) return;
  const perms = msg.channel.permissionsFor(msg.guild.members.me);
  if (!perms?.has([PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks])) return;

  const allowedUsers = new Set();
  for (const m of text.matchAll(/<@!?(\d+)>/g)) allowedUsers.add(m[1]);

  let replyLine = '';
  if (s.reply.show && msg.reference?.messageId) {
    let refUserId = null; let refName = null;
    const mapped = g.msgMap[msg.reference.messageId];
    if (mapped) { refUserId = mapped.userId; refName = mapped.charName; }
    else {
      const ref = await msg.channel.messages.fetch(msg.reference.messageId).catch(() => null);
      if (ref) { if (!ref.webhookId && !ref.author.bot) refUserId = ref.author.id; else refName = ref.author.username; }
    }
    const tag = refUserId ? `<@${refUserId}>` : null;
    if (tag || refName) {
      const label = tag && refName && s.reply.both ? `${refName} · ${tag}` : (tag || refName);
      replyLine = `\n-# (↪ ตอบถึง ${label})`;
      if (tag && s.reply.ping) allowedUsers.add(refUserId);
    }
  }
  let content = (text + replyLine).trim();
  if (content.length > 2000) content = text.slice(0, Math.max(0, 1999 - replyLine.length)) + '…' + replyLine;

  const files = [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
  const sent = await sendAs(msg.channel, char, msg.author, { content: content || undefined, files, allowedMentions: { parse: [], users: [...allowedUsers] } });
  rememberMsg(g, sent.id, msg.author.id, char);
  await msg.delete().catch(() => {});
}

// =============================================================================
// การต่อสู้ (ตัวช่วย)
// =============================================================================
const pcOf = (g, e) => g.users[e.userId]?.chars[e.charId];
const entryHp = (g, e) => (e.kind === 'enemy' ? e.hp : (pcOf(g, e)?.hp ?? 0));
const entryMax = (g, e) => (e.kind === 'enemy' ? e.maxhp : (pcOf(g, e)?.maxhp ?? 0));
function entryAc(g, e) {
  if (e.kind === 'enemy') return e.ac;
  const c = pcOf(g, e); if (!c) return 10;
  const f = Object.entries(c.fields).find(([k]) => k.toLowerCase() === 'ac');
  if (f && Number.isFinite(parseInt(f[1], 10))) return parseInt(f[1], 10);
  const k = statKey(g, g.settings.ruleset.initStat);
  return 10 + (k ? modOf(g, statVal(g, c, k)) : 0);
}
const findEntry = (cb, q) => { const s = String(q).toLowerCase().trim(); return cb.order.find((e) => e.name.toLowerCase() === s) || cb.order.find((e) => e.name.toLowerCase().includes(s)); };
const sortOrder = (cb) => cb.order.sort((a, b) => b.init - a.init);
function applyDamage(g, e, d) { if (e.kind === 'enemy') e.hp = Math.max(0, e.hp - d); else { const c = pcOf(g, e); if (c) c.hp = Math.max(0, c.hp - d); } }
function boardEmbed(g, cb) {
  const lines = cb.order.map((e) => {
    const hp = entryHp(g, e);
    return `${cb.cur === e.id ? '▶️' : '▫️'} **${e.name}** · init ${e.init} · HP ${hp}/${entryMax(g, e)} · AC ${entryAc(g, e)}${hp <= 0 ? ' 💀' : ''}`;
  });
  return new EmbedBuilder().setColor(0xef4444).setTitle(`⚔️ การต่อสู้ — รอบที่ ${cb.round}`)
    .setDescription(lines.join('\n') || 'ยังไม่มีผู้เข้าร่วม (ผู้เล่นใช้ /combat join, DM ใช้ /dm enemy add)');
}

// =============================================================================
// ตัวช่วยสร้างคำสั่ง
// =============================================================================
const modeOpt = (o) => o.setName('mode').setDescription('ปกติ / ได้เปรียบ / เสียเปรียบ').addChoices(
  { name: 'ปกติ', value: 'normal' }, { name: 'ได้เปรียบ (adv)', value: 'adv' }, { name: 'เสียเปรียบ (dis)', value: 'dis' });
const statOpt = (o) => o.setName('stat').setDescription('ชื่อสถิติ').setRequired(true).setAutocomplete(true);

const SETTING_KEYS = {
  autosay_enabled: { label: 'Auto Say ทั้งเซิร์ฟเวอร์', o: (s) => s.autosay, k: 'enabled' },
  reply_tag: { label: 'บรรทัด "ตอบถึง" ท้ายข้อความ', o: (s) => s.reply, k: 'show' },
  reply_ping: { label: 'แจ้งเตือนคนที่ถูกตอบ', o: (s) => s.reply, k: 'ping' },
  reply_both: { label: 'แสดงชื่อตัวละคร + แท็กผู้เล่น', o: (s) => s.reply, k: 'both' },
  player_edit: { label: 'ผู้เล่นแก้ชีทตัวเองได้', o: (s) => s, k: 'playerEdit' },
  crit: { label: 'คริติคอล (nat 20 ทอยดาเมจเพิ่ม)', o: (s) => s, k: 'crit' },
};
const settingsText = (s) => Object.entries(SETTING_KEYS).map(([key, d]) => `${d.o(s)[d.k] ? '🟢' : '⚫'} ${d.label} (\`${key}\`)`).join('\n');

function logA(g, i, text) { g.logs.push({ t: Date.now(), u: i.user.id, text }); if (g.logs.length > 200) g.logs.splice(0, g.logs.length - 200); save(); }
function autoBackup(gid) {
  try { const dir = path.join(DATA_DIR, 'backups'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${gid}-${Date.now()}.json`), JSON.stringify(db.guilds[gid])); } catch (e) { console.error('สำรองอัตโนมัติไม่สำเร็จ', e.message); }
}
function diagnose(guild, g) {
  const me = guild.members.me; const s = g.settings; const issues = [];
  const need = [[PermissionFlagsBits.ViewChannel, 'ดูช่อง'], [PermissionFlagsBits.SendMessages, 'ส่งข้อความ'], [PermissionFlagsBits.ManageMessages, 'ลบข้อความ'], [PermissionFlagsBits.ManageWebhooks, 'จัดการ Webhook']];
  const targets = new Map();
  for (const id of s.autosay.channels) { const c = guild.channels.cache.get(id); if (c) targets.set(c.id, c); else issues.push(`❓ ไม่พบช่อง ${id} (ถูกลบแล้ว?)`); }
  for (const id of s.autosay.categories) guild.channels.cache.filter((c) => c.parentId === id && c.type === ChannelType.GuildText).forEach((c) => targets.set(c.id, c));
  for (const c of [...targets.values()].slice(0, 40)) {
    const p = c.permissionsFor(me); const miss = need.filter(([f]) => !p?.has(f)).map((x) => x[1]);
    if (miss.length) issues.push(`⚠️ <#${c.id}> ขาดสิทธิ์: ${miss.join(', ')}`);
  }
  if (!s.autosay.channels.length && !s.autosay.categories.length) issues.push('ℹ️ ยังไม่ได้ตั้งช่อง Auto Say (ใช้ /admin channels)');
  return issues.length ? issues.join('\n') : '✅ ไม่พบปัญหา';
}
async function syncCommands(guild) {
  const g = G(guild.id);
  const body = COMMANDS.filter((c) => !c.module || g.settings.modules[c.module]).map((c) => c.data.toJSON());
  await guild.commands.set(body);
}

// =============================================================================
// คำสั่งทั้งหมด
// =============================================================================
const COMMANDS = [];

// ---------- /roll ----------
COMMANDS.push({
  module: 'roll',
  data: new SlashCommandBuilder().setName('roll').setDescription('ทอยเต๋า')
    .addSubcommand((s) => s.setName('formula').setDescription('ทอยตามสูตร เช่น 2d6+3, 1d20+STR, 4d6kh3')
      .addStringOption((o) => o.setName('formula').setDescription('สูตรทอย').setRequired(true)).addStringOption(modeOpt))
    .addSubcommand((s) => s.setName('check').setDescription('ทอยเช็คสถิติ (d20 + โบนัสสถิติ)')
      .addStringOption(statOpt).addStringOption(modeOpt)
      .addBooleanOption((o) => o.setName('proficient').setDescription('บวกโบนัสความชำนาญ'))
      .addIntegerOption((o) => o.setName('bonus').setDescription('โบนัสเพิ่มเติม')))
    .addSubcommand((s) => s.setName('save').setDescription('ทอย saving throw')
      .addStringOption(statOpt).addStringOption(modeOpt)
      .addBooleanOption((o) => o.setName('proficient').setDescription('บวกโบนัสความชำนาญ'))
      .addIntegerOption((o) => o.setName('bonus').setDescription('โบนัสเพิ่มเติม')))
    .addSubcommandGroup((gr) => gr.setName('macro').setDescription('มาโครสูตรทอยของคุณ')
      .addSubcommand((s) => s.setName('add').setDescription('บันทึกมาโคร')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อมาโคร เช่น ฟันดาบ').setRequired(true))
        .addStringOption((o) => o.setName('formula').setDescription('สูตร เช่น 1d20+STR+PROF').setRequired(true)))
      .addSubcommand((s) => s.setName('run').setDescription('ทอยด้วยมาโคร')
        .addStringOption((o) => o.setName('macro').setDescription('ชื่อมาโคร').setRequired(true).setAutocomplete(true)).addStringOption(modeOpt))
      .addSubcommand((s) => s.setName('list').setDescription('ดูมาโครทั้งหมดของคุณ'))
      .addSubcommand((s) => s.setName('remove').setDescription('ลบมาโคร')
        .addStringOption((o) => o.setName('macro').setDescription('ชื่อมาโคร').setRequired(true).setAutocomplete(true)))),
  async run(i, g) {
    const grp = i.options.getSubcommandGroup(false); const sub = i.options.getSubcommand();
    const u = U(g, i.user.id); const char = activeChar(g, i.user.id);
    const who = i.member?.displayName ?? i.user.username;
    const out = (title, formula, mode) => {
      const r = evalFormula(applyMode(formula, mode), { g, char });
      const e = new EmbedBuilder().setColor(COLOR).setTitle(title).setDescription(`${r.text} = **${r.total}**`).setFooter({ text: char ? char.name : who });
      return i.reply({ embeds: [e] });
    };
    if (grp === 'macro') {
      if (sub === 'add') {
        const name = i.options.getString('name', true).trim().slice(0, 30); const formula = i.options.getString('formula', true).replace(/\s+/g, '');
        evalFormula(formula, { g, char: char || { stats: {}, level: 1 } });
        if (!u.macros[ikey(name)] && Object.keys(u.macros).length >= 25) throw new UErr('มาโครได้สูงสุด 25 อัน');
        u.macros[ikey(name)] = { name, formula }; save();
        return reply(i, `✅ บันทึกมาโคร **${name}** = \`${formula}\``);
      }
      if (sub === 'list') {
        const l = Object.values(u.macros);
        return reply(i, l.length ? l.map((m) => `• **${m.name}** — \`${m.formula}\``).join('\n') : 'ยังไม่มีมาโคร (เพิ่มด้วย /roll macro add)');
      }
      const m = u.macros[ikey(i.options.getString('macro', true))];
      if (!m) throw new UErr('ไม่พบมาโครนี้');
      if (sub === 'remove') { delete u.macros[ikey(m.name)]; save(); return reply(i, `🗑️ ลบมาโคร **${m.name}** แล้ว`); }
      return out(`📜 ${m.name}`, m.formula, i.options.getString('mode'));
    }
    if (sub === 'formula') return out('🎲 ทอยเต๋า', i.options.getString('formula', true), i.options.getString('mode'));
    if (!char) throw new UErr('ยังไม่มีตัวละคร ใช้ /character create ก่อน');
    const key = statKey(g, i.options.getString('stat', true));
    if (!key) throw new UErr(`ไม่มีสถิตินี้ (สถิติที่มี: ${g.settings.ruleset.stats.join(', ')})`);
    const bonus = i.options.getInteger('bonus') || 0;
    const f = `1d20+${key}${i.options.getBoolean('proficient') ? '+PROF' : ''}${bonus ? (bonus > 0 ? '+' : '') + bonus : ''}`;
    return out(sub === 'check' ? `🎯 เช็ค ${key}` : `🛡️ Saving Throw ${key}`, f, i.options.getString('mode'));
  },
});

// ---------- /character ----------
COMMANDS.push({
  module: 'character',
  data: new SlashCommandBuilder().setName('character').setDescription('ตัวละครของคุณ')
    .addSubcommand((s) => s.setName('create').setDescription('สร้างตัวละครใหม่ (และเลือกใช้ทันที)')
      .addStringOption((o) => o.setName('name').setDescription('ชื่อตัวละคร').setRequired(true).setMaxLength(50))
      .addStringOption((o) => o.setName('avatar').setDescription('ลิงก์รูปตัวละคร (แนะนำลิงก์ถาวร เช่น imgur)'))
      .addStringOption((o) => o.setName('stats').setDescription('สถิติเริ่มต้น เช่น STR=16 DEX=12')))
    .addSubcommand((s) => s.setName('view').setDescription('ดูชีทตัวละคร')
      .addUserOption((o) => o.setName('user').setDescription('ดูของผู้เล่นคนอื่น')))
    .addSubcommand((s) => s.setName('list').setDescription('ดูตัวละครทั้งหมดของคุณ'))
    .addSubcommand((s) => s.setName('switch').setDescription('สลับตัวละครที่ใช้อยู่')
      .addStringOption((o) => o.setName('character').setDescription('ชื่อตัวละคร').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('edit').setDescription('แก้ชีท: name, avatar, hp, maxhp, level, xp, gold, สถิติ หรือช่องที่ตั้งเอง')
      .addStringOption((o) => o.setName('field').setDescription('ช่องที่จะแก้ (ช่องใหม่ = สร้างอัตโนมัติ)').setRequired(true))
      .addStringOption((o) => o.setName('value').setDescription('ค่าใหม่ (ใส่ +5 / -3 เพื่อบวกลบ, ใส่ - เพื่อลบช่องที่ตั้งเอง)').setRequired(true)))
    .addSubcommand((s) => s.setName('delete').setDescription('ลบตัวละคร')
      .addStringOption((o) => o.setName('character').setDescription('ชื่อตัวละคร').setRequired(true).setAutocomplete(true))
      .addBooleanOption((o) => o.setName('confirm').setDescription('ยืนยันการลบ (เลือก True)').setRequired(true))),
  async run(i, g) {
    const sub = i.options.getSubcommand(); const u = U(g, i.user.id);
    if (sub === 'create') {
      const name = i.options.getString('name', true).trim();
      if (Object.keys(u.chars).length >= g.settings.maxChars) throw new UErr(`สร้างได้สูงสุด ${g.settings.maxChars} ตัว`);
      if (findChar(u, name)) throw new UErr('คุณมีตัวละครชื่อนี้แล้ว');
      const av = i.options.getString('avatar');
      if (av && !isUrl(av)) throw new UErr('avatar ต้องเป็นลิงก์ที่ขึ้นต้นด้วย http(s)://');
      const c = newChar(g, name, av, i.options.getString('stats'));
      u.chars[c.id] = c; u.active = c.id; save();
      return i.reply({ content: `✨ สร้างและเลือกใช้ **${c.name}** แล้ว — แก้ค่าต่าง ๆ ด้วย \`/character edit\``, embeds: [charEmbed(g, c)] });
    }
    if (sub === 'view') {
      const t = i.options.getUser('user') || i.user; const c = activeChar(g, t.id);
      if (!c) throw new UErr(t.id === i.user.id ? 'ยังไม่มีตัวละคร ใช้ /character create' : 'ผู้เล่นคนนี้ยังไม่มีตัวละคร');
      return i.reply({ embeds: [charEmbed(g, c)] });
    }
    if (sub === 'list') {
      const l = Object.values(u.chars);
      return reply(i, l.length ? l.map((c) => `${c.id === u.active ? '▶️' : '▫️'} **${c.name}** (Lv ${c.level})`).join('\n') : 'ยังไม่มีตัวละคร');
    }
    if (sub === 'switch') {
      const c = findChar(u, i.options.getString('character', true)); if (!c) throw new UErr('ไม่พบตัวละครนี้');
      u.active = c.id; save(); return reply(i, `🔄 ตอนนี้ใช้ **${c.name}** แล้ว`);
    }
    if (sub === 'edit') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      if (!g.settings.playerEdit && !isDM(i.member, g)) throw new UErr('เซิร์ฟเวอร์นี้ให้ DM เป็นผู้แก้ชีทเท่านั้น');
      const msg = editChar(g, c, i.options.getString('field', true), i.options.getString('value', true)); save();
      return reply(i, msg);
    }
    if (sub === 'delete') {
      const c = findChar(u, i.options.getString('character', true)); if (!c) throw new UErr('ไม่พบตัวละครนี้');
      if (!i.options.getBoolean('confirm', true)) throw new UErr('ยกเลิก (ต้องเลือก confirm = True)');
      delete u.chars[c.id]; if (u.active === c.id) u.active = Object.keys(u.chars)[0] || null; save();
      return reply(i, `🗑️ ลบ **${c.name}** แล้ว`);
    }
  },
});

// ---------- /inventory ----------
COMMANDS.push({
  module: 'inventory',
  data: new SlashCommandBuilder().setName('inventory').setDescription('กระเป๋าและเงิน')
    .addSubcommand((s) => s.setName('view').setDescription('ดูกระเป๋า').addUserOption((o) => o.setName('user').setDescription('ดูของผู้เล่นอื่น')))
    .addSubcommand((s) => s.setName('use').setDescription('ใช้ไอเท็ม')
      .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('give').setDescription('ให้ไอเท็มผู้เล่นอื่น')
      .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
      .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)))
    .addSubcommand((s) => s.setName('drop').setDescription('ทิ้งไอเท็ม')
      .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)))
    .addSubcommand((s) => s.setName('pay').setDescription('โอนเงินให้ผู้เล่นอื่น')
      .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('จำนวนเงิน').setRequired(true).setMinValue(1))),
  async run(i, g) {
    const sub = i.options.getSubcommand();
    if (sub === 'view') {
      const t = i.options.getUser('user') || i.user; const c = activeChar(g, t.id);
      if (!c) throw new UErr('ไม่พบตัวละคร');
      const l = Object.entries(c.inv).map(([k, x]) => `• **${x.name}** ×${x.qty}${g.items[k]?.desc ? ` — ${g.items[k].desc}` : ''}`);
      return i.reply({ embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`🎒 กระเป๋าของ ${c.name}`).setDescription(`🪙 ${c.gold}\n${l.join('\n') || 'ว่าง'}`.slice(0, 4000))] });
    }
    const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
    if (sub === 'use') {
      const name = i.options.getString('item', true); const e = c.inv[ikey(name)];
      if (!e) throw new UErr('คุณไม่มีไอเท็มนี้');
      const def = g.items[ikey(name)]; invTake(c, name, 1); let extra = '';
      if (def?.heal) { const r = evalFormula(def.heal, { g, char: c }); const before = c.hp; c.hp = Math.min(c.maxhp, c.hp + r.total); extra = `\n💚 ฟื้นฟู ${r.text} = **${r.total}** (HP ${before} → ${c.hp}/${c.maxhp})`; }
      save();
      return i.reply({ content: `🧪 **${c.name}** ใช้ **${e.name}**${def?.desc ? ` — ${def.desc}` : ''}${extra}` });
    }
    if (sub === 'drop') {
      const name = i.options.getString('item', true); const n = i.options.getInteger('amount') || 1;
      if (!invTake(c, name, n)) throw new UErr('ไอเท็มไม่พอ'); save(); return reply(i, `🗑️ ทิ้ง ${name} ×${n} แล้ว`);
    }
    const target = i.options.getUser('user', true);
    if (target.id === i.user.id || target.bot) throw new UErr('เลือกผู้รับไม่ถูกต้อง');
    const tc = activeChar(g, target.id); if (!tc) throw new UErr('ผู้รับยังไม่มีตัวละคร');
    if (sub === 'give') {
      const name = i.options.getString('item', true); const n = i.options.getInteger('amount') || 1; const e = c.inv[ikey(name)];
      if (!e || e.qty < n) throw new UErr('ไอเท็มไม่พอ');
      const label = e.name; invTake(c, name, n); invAdd(tc, label, n); save();
      return i.reply({ content: `🎁 **${c.name}** ให้ **${label}** ×${n} แก่ **${tc.name}** (<@${target.id}>)`, allowedMentions: { parse: [] } });
    }
    if (sub === 'pay') {
      const n = i.options.getInteger('amount', true);
      if (c.gold < n) throw new UErr('เงินไม่พอ'); c.gold -= n; tc.gold += n; save();
      return i.reply({ content: `🪙 **${c.name}** โอน ${n} ให้ **${tc.name}**`, allowedMentions: { parse: [] } });
    }
  },
});

// ---------- /combat ----------
COMMANDS.push({
  module: 'combat',
  data: new SlashCommandBuilder().setName('combat').setDescription('การต่อสู้แบบเทิร์น (ต่อ 1 ช่อง)')
    .addSubcommand((s) => s.setName('start').setDescription('DM เริ่มการต่อสู้ในช่องนี้'))
    .addSubcommand((s) => s.setName('join').setDescription('เข้าร่วมการต่อสู้ด้วยตัวละครที่ใช้อยู่ (ทอย initiative)'))
    .addSubcommand((s) => s.setName('attack').setDescription('โจมตีเป้าหมาย')
      .addStringOption((o) => o.setName('target').setDescription('ชื่อเป้าหมาย').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('stat').setDescription('สถิติที่ใช้โจมตี (ค่าเริ่มต้น: สถิติแรก)').setAutocomplete(true))
      .addStringOption((o) => o.setName('damage').setDescription('สูตรดาเมจ เช่น 1d8+STR (ค่าเริ่มต้น 1d6)'))
      .addStringOption(modeOpt)
      .addBooleanOption((o) => o.setName('proficient').setDescription('บวกโบนัสความชำนาญ'))
      .addIntegerOption((o) => o.setName('bonus').setDescription('โบนัสโจมตีเพิ่มเติม'))
      .addStringOption((o) => o.setName('attacker').setDescription('(เฉพาะ DM) ชื่อศัตรูที่โจมตี').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('next').setDescription('จบเทิร์น / เริ่มเทิร์นถัดไป'))
    .addSubcommand((s) => s.setName('board').setDescription('ดูกระดานการต่อสู้'))
    .addSubcommand((s) => s.setName('end').setDescription('DM จบการต่อสู้')),
  async run(i, g) {
    const sub = i.options.getSubcommand(); const ch = i.channelId; const dm = isDM(i.member, g); const rs = g.settings.ruleset;
    if (sub === 'start') {
      if (!dm) throw new UErr(DMONLY);
      if (g.combats[ch]) throw new UErr('ช่องนี้กำลังสู้อยู่แล้ว (จบด้วย /combat end)');
      g.combats[ch] = { order: [], cur: null, round: 1 }; save();
      return i.reply({ content: '⚔️ **เริ่มการต่อสู้!** ผู้เล่นใช้ `/combat join` — DM ใช้ `/dm enemy add` เพิ่มศัตรู แล้วกด `/combat next` เพื่อเริ่มเทิร์นแรก', embeds: [boardEmbed(g, g.combats[ch])] });
    }
    const cb = g.combats[ch];
    if (!cb) throw new UErr('ช่องนี้ยังไม่มีการต่อสู้ (DM ใช้ /combat start)');
    if (sub === 'board') return i.reply({ embeds: [boardEmbed(g, cb)] });
    if (sub === 'end') { if (!dm) throw new UErr(DMONLY); delete g.combats[ch]; save(); return i.reply('🏁 จบการต่อสู้แล้ว'); }
    if (sub === 'join') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      if (cb.order.some((e) => e.kind === 'pc' && e.charId === c.id)) throw new UErr('ตัวละครนี้เข้าร่วมแล้ว');
      const k = statKey(g, rs.initStat); const r = evalFormula(`1d20${k ? '+' + k : ''}`, { g, char: c });
      cb.order.push({ id: newId(), kind: 'pc', name: c.name, init: r.total, userId: i.user.id, charId: c.id }); sortOrder(cb); save();
      return i.reply(`🎲 **${c.name}** เข้าสู้ — initiative ${r.text} = **${r.total}**`);
    }
    if (sub === 'next') {
      if (!cb.order.length) throw new UErr('ยังไม่มีผู้เข้าร่วม');
      const cur = cb.order.find((e) => e.id === cb.cur);
      if (cur && !dm && !(cur.kind === 'pc' && cur.userId === i.user.id)) throw new UErr('เฉพาะเจ้าของเทิร์นหรือ DM เท่านั้น');
      if (!cb.order.some((e) => entryHp(g, e) > 0)) throw new UErr('ไม่มีใครเหลือให้สู้แล้ว (DM ใช้ /combat end)');
      let idx = cur ? cb.order.indexOf(cur) : -1;
      for (let k = 0; k < cb.order.length; k++) {
        const prev = idx; idx = (idx + 1) % cb.order.length;
        if (prev !== -1 && idx <= prev) cb.round++;
        if (entryHp(g, cb.order[idx]) > 0) break;
      }
      const now = cb.order[idx]; cb.cur = now.id; save();
      return i.reply({ content: `🔔 รอบ ${cb.round} — เทิร์นของ **${now.name}**${now.kind === 'pc' ? ` (<@${now.userId}>)` : ''}`, embeds: [boardEmbed(g, cb)] });
    }
    if (sub === 'attack') {
      const u = U(g, i.user.id); const atkName = i.options.getString('attacker'); let atk; let char = null;
      if (atkName) {
        if (!dm) throw new UErr('ระบุ attacker ได้เฉพาะ DM');
        atk = findEntry(cb, atkName); if (!atk) throw new UErr('ไม่พบผู้โจมตีนี้');
        if (atk.kind === 'pc') char = pcOf(g, atk);
      } else {
        atk = cb.order.find((e) => e.kind === 'pc' && e.userId === i.user.id && e.charId === u.active);
        if (!atk) throw new UErr('คุณยังไม่ได้เข้าร่วม ใช้ /combat join ก่อน');
        char = activeChar(g, i.user.id);
        if (cb.cur && cb.cur !== atk.id && !dm) throw new UErr('ยังไม่ถึงเทิร์นของคุณ');
      }
      if (entryHp(g, atk) <= 0) throw new UErr('ผู้โจมตีล้มอยู่ โจมตีไม่ได้');
      const tgt = findEntry(cb, i.options.getString('target', true)); if (!tgt) throw new UErr('ไม่พบเป้าหมาย (ดูชื่อที่ /combat board)');
      const mode = i.options.getString('mode'); let bonus = i.options.getInteger('bonus') || 0; let label = '';
      if (char) {
        const k = statKey(g, i.options.getString('stat') || rs.stats[0]);
        if (k) { bonus += modOf(g, statVal(g, char, k)); label = k; }
        if (i.options.getBoolean('proficient')) bonus += profBonus(char.level);
      }
      const rolls = [rnd(20)]; if (mode === 'adv' || mode === 'dis') rolls.push(rnd(20));
      const nat = mode === 'adv' ? Math.max(...rolls) : mode === 'dis' ? Math.min(...rolls) : rolls[0];
      const total = nat + bonus; const ac = entryAc(g, tgt); const hit = nat === 20 || (nat !== 1 && total >= ac);
      let desc = `🎲 d20 [${rolls.join(', ')}]${rolls.length > 1 ? ` → ${nat}` : ''}${bonus ? ` ${fmtMod(bonus)}` : ''} = **${total}** vs AC ${ac}\n`;
      if (hit) {
        const f = (i.options.getString('damage') || '1d6').replace(/\s+/g, '');
        const r = evalFormula(f, { g, char }); let dmg = r.total; let txt = r.text;
        const crit = nat === 20 && g.settings.crit;
        if (crit) { const r2 = evalFormula(f, { g, char }); dmg += r2.total; txt += ` + ${r2.text}`; }
        dmg = Math.max(0, dmg); applyDamage(g, tgt, dmg);
        const left = entryHp(g, tgt);
        desc += `${crit ? '💥 **คริติคอล!** ' : '✅ โดน! '}ดาเมจ ${txt} = **${dmg}**\n${tgt.name}: HP ${left}/${entryMax(g, tgt)}${left <= 0 ? ' 💀 ล้มแล้ว' : ''}`;
      } else desc += nat === 1 ? '💨 พลาดอย่างเลวร้าย (nat 1)' : '❌ พลาด';
      save();
      return i.reply({ embeds: [new EmbedBuilder().setColor(hit ? 0xef4444 : 0x6b7280).setTitle(`⚔️ ${atk.name} โจมตี ${tgt.name}${label ? ` (${label})` : ''}`).setDescription(desc)] });
    }
  },
});

// ---------- /dm ----------
COMMANDS.push({
  data: new SlashCommandBuilder().setName('dm').setDescription('เครื่องมือสำหรับ DM')
    .addSubcommandGroup((gr) => gr.setName('item').setDescription('สร้างและจัดการไอเท็ม')
      .addSubcommand((s) => s.setName('create').setDescription('สร้างไอเท็มในแคตตาล็อก')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อไอเท็ม').setRequired(true).setMaxLength(50))
        .addStringOption((o) => o.setName('description').setDescription('คำอธิบาย').setMaxLength(200))
        .addStringOption((o) => o.setName('heal').setDescription('สูตรฟื้น HP เมื่อใช้ เช่น 2d4+2')))
      .addSubcommand((s) => s.setName('delete').setDescription('ลบไอเท็มออกจากแคตตาล็อก')
        .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('give').setDescription('ให้ไอเท็มแก่ผู้เล่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
        .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)))
      .addSubcommand((s) => s.setName('list').setDescription('ดูแคตตาล็อกไอเท็ม')))
    .addSubcommandGroup((gr) => gr.setName('enemy').setDescription('จัดการศัตรูในการต่อสู้ของช่องนี้')
      .addSubcommand((s) => s.setName('add').setDescription('เพิ่มศัตรู')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อศัตรู').setRequired(true).setMaxLength(40))
        .addIntegerOption((o) => o.setName('hp').setDescription('HP').setRequired(true).setMinValue(1))
        .addIntegerOption((o) => o.setName('ac').setDescription('AC').setRequired(true).setMinValue(0))
        .addIntegerOption((o) => o.setName('count').setDescription('จำนวนตัว (ค่าเริ่มต้น 1)').setMinValue(1).setMaxValue(10)))
      .addSubcommand((s) => s.setName('remove').setDescription('นำศัตรูออก')
        .addStringOption((o) => o.setName('target').setDescription('ชื่อศัตรู').setRequired(true).setAutocomplete(true))))
    .addSubcommand((s) => s.setName('reward').setDescription('แจกรางวัล (EXP / เงิน / ไอเท็ม)')
      .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
      .addIntegerOption((o) => o.setName('xp').setDescription('EXP'))
      .addIntegerOption((o) => o.setName('gold').setDescription('เงิน'))
      .addStringOption((o) => o.setName('item').setDescription('ไอเท็ม').setAutocomplete(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('จำนวนไอเท็ม').setMinValue(1)))
    .addSubcommand((s) => s.setName('secretroll').setDescription('ทอยลับ เห็นเฉพาะคุณ')
      .addStringOption((o) => o.setName('formula').setDescription('สูตรทอย').setRequired(true))),
  async run(i, g) {
    if (!isDM(i.member, g)) throw new UErr(DMONLY);
    const grp = i.options.getSubcommandGroup(false); const sub = i.options.getSubcommand();
    if (grp === 'item') {
      if (sub === 'list') {
        const l = Object.values(g.items);
        return reply(i, l.length ? l.map((x) => `• **${x.name}**${x.desc ? ` — ${x.desc}` : ''}${x.heal ? ` (ฟื้น ${x.heal})` : ''}`).join('\n').slice(0, 1900) : 'ยังไม่มีไอเท็มในแคตตาล็อก (สร้างด้วย /dm item create)');
      }
      if (sub === 'create') {
        const name = i.options.getString('name', true).trim(); const heal = i.options.getString('heal');
        if (heal) evalFormula(heal, { g, char: { stats: {}, level: 1 } });
        g.items[ikey(name)] = { name, desc: i.options.getString('description') || '', heal: heal ? heal.replace(/\s+/g, '') : '' };
        logA(g, i, `สร้างไอเท็ม ${name}`); return reply(i, `✅ สร้างไอเท็ม **${name}** แล้ว`);
      }
      if (sub === 'delete') {
        const k = ikey(i.options.getString('item', true)); if (!g.items[k]) throw new UErr('ไม่พบไอเท็มนี้');
        const n = g.items[k].name; delete g.items[k]; logA(g, i, `ลบไอเท็ม ${n}`); return reply(i, `🗑️ ลบ **${n}** ออกจากแคตตาล็อกแล้ว (ของที่ผู้เล่นถืออยู่ไม่หาย)`);
      }
      if (sub === 'give') {
        const t = i.options.getUser('user', true); const c = activeChar(g, t.id); if (!c) throw new UErr('ผู้เล่นคนนี้ยังไม่มีตัวละคร');
        const name = i.options.getString('item', true); const n = i.options.getInteger('amount') || 1;
        invAdd(c, g.items[ikey(name)]?.name || name, n); logA(g, i, `ให้ ${name} ×${n} แก่ ${c.name}`);
        return i.reply({ content: `🎁 ให้ **${name}** ×${n} แก่ **${c.name}** (<@${t.id}>)`, allowedMentions: { parse: [] } });
      }
    }
    if (grp === 'enemy') {
      const cb = g.combats[i.channelId]; if (!cb) throw new UErr('ช่องนี้ยังไม่มีการต่อสู้ (/combat start)');
      if (sub === 'add') {
        const name = i.options.getString('name', true).trim(); const hp = i.options.getInteger('hp', true); const ac = i.options.getInteger('ac', true); const n = i.options.getInteger('count') || 1;
        const added = [];
        for (let k = 1; k <= n; k++) { const nm = n > 1 ? `${name} ${k}` : name; cb.order.push({ id: newId(), kind: 'enemy', name: nm, init: rnd(20), hp, maxhp: hp, ac }); added.push(nm); }
        sortOrder(cb); save(); return i.reply({ content: `👹 เพิ่มศัตรู: ${added.join(', ')}`, embeds: [boardEmbed(g, cb)] });
      }
      if (sub === 'remove') {
        const e = findEntry(cb, i.options.getString('target', true)); if (!e || e.kind !== 'enemy') throw new UErr('ไม่พบศัตรูนี้');
        if (cb.cur === e.id) cb.cur = null; cb.order = cb.order.filter((x) => x.id !== e.id); save(); return reply(i, `🗑️ นำ **${e.name}** ออกแล้ว`);
      }
    }
    if (sub === 'reward') {
      const t = i.options.getUser('user', true); const c = activeChar(g, t.id); if (!c) throw new UErr('ผู้เล่นคนนี้ยังไม่มีตัวละคร');
      const xp = i.options.getInteger('xp') || 0; const gold = i.options.getInteger('gold') || 0; const item = i.options.getString('item'); const n = i.options.getInteger('amount') || 1;
      const parts = []; let up = 0;
      if (xp) { up = addXp(g, c, xp); parts.push(`EXP ${fmtMod(xp)}`); }
      if (gold) { c.gold = Math.max(0, c.gold + gold); parts.push(`🪙 ${fmtMod(gold)}`); }
      if (item) { invAdd(c, g.items[ikey(item)]?.name || item, n); parts.push(`${item} ×${n}`); }
      if (!parts.length) throw new UErr('ระบุรางวัลอย่างน้อย 1 อย่าง (xp / gold / item)');
      logA(g, i, `รางวัลแก่ ${c.name}: ${parts.join(', ')}`);
      return i.reply({ content: `🏆 **${c.name}** (<@${t.id}>) ได้รับ: ${parts.join(' · ')}${up ? `\n🎉 เลเวลอัป! ตอนนี้ Lv ${c.level}` : ''}`, allowedMentions: { parse: [] } });
    }
    if (sub === 'secretroll') {
      const r = evalFormula(i.options.getString('formula', true), { g, char: activeChar(g, i.user.id) });
      return reply(i, `🤫 ${r.text} = **${r.total}**`);
    }
  },
});

// ---------- /say และ /autosay ----------
COMMANDS.push({
  module: 'autosay',
  data: new SlashCommandBuilder().setName('say').setDescription('ให้ตัวละครของคุณพูดในช่องนี้')
    .addStringOption((o) => o.setName('text').setDescription('ข้อความ').setRequired(true).setMaxLength(2000)),
  async run(i, g) {
    const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร ใช้ /character create');
    await i.deferReply({ flags: EPH });
    const sent = await sendAs(i.channel, c, i.user, { content: i.options.getString('text', true), allowedMentions: { parse: [] } });
    rememberMsg(g, sent.id, i.user.id, c);
    await i.deleteReply();
  },
});
COMMANDS.push({
  module: 'autosay',
  data: new SlashCommandBuilder().setName('autosay').setDescription('ระบบพูดแทนตัวละครอัตโนมัติ')
    .addSubcommand((s) => s.setName('toggle').setDescription('เปิด/ปิด Auto Say ให้ตัวคุณเอง'))
    .addSubcommand((s) => s.setName('status').setDescription('ดูสถานะ Auto Say ของคุณ'))
    .addSubcommand((s) => s.setName('edit').setDescription('แก้ข้อความที่ตัวละครของคุณพูดไปแล้ว (ใช้ในช่องเดียวกับข้อความ)')
      .addStringOption((o) => o.setName('message').setDescription('ไอดีหรือลิงก์ข้อความ').setRequired(true))
      .addStringOption((o) => o.setName('text').setDescription('ข้อความใหม่').setRequired(true).setMaxLength(2000))),
  async run(i, g) {
    const sub = i.options.getSubcommand(); const u = U(g, i.user.id);
    if (sub === 'toggle') { u.autosay = u.autosay === false; save(); return reply(i, u.autosay ? '🟢 เปิด Auto Say ของคุณแล้ว' : '⚫ ปิด Auto Say ของคุณแล้ว (ข้อความจะส่งปกติ)'); }
    if (sub === 'status') {
      const c = activeChar(g, i.user.id);
      return reply(i, `Auto Say ของคุณ: ${u.autosay === false ? '⚫ ปิด' : '🟢 เปิด'}\nตัวละครที่ใช้พูด: ${c ? `**${c.name}**` : 'ยังไม่มี'}\nช่องนี้ใช้ Auto Say: ${g.settings.autosay.enabled && autosayCovers(g, i.channel) ? '🟢 ใช่' : '⚫ ไม่'}\nพิมพ์ \`#\` หรือ \`-#\` นำหน้าข้อความ = คุยนอกบท (ไม่ถูกแทนที่)`);
    }
    const id = String(i.options.getString('message', true)).match(/(\d{17,20})\s*$/)?.[1]; const m = id && g.msgMap[id];
    if (!m) throw new UErr('ไม่พบข้อความนี้ (ต้องเป็นข้อความที่บอทส่งแทนตัวละคร)');
    if (m.userId !== i.user.id && !isDM(i.member, g)) throw new UErr('แก้ได้เฉพาะข้อความของตัวเอง');
    await i.deferReply({ flags: EPH });
    try {
      const wh = await getWebhook(i.channel);
      await wh.editMessage(id, { content: i.options.getString('text', true), threadId: i.channel.isThread() ? i.channel.id : undefined, allowedMentions: { parse: [] } });
    } catch { throw new UErr('แก้ไม่สำเร็จ — ต้องใช้คำสั่งนี้ในช่องเดียวกับข้อความนั้น'); }
    return i.editReply('✅ แก้ข้อความแล้ว');
  },
});

// ---------- /admin ----------
COMMANDS.push({
  data: new SlashCommandBuilder().setName('admin').setDescription('แอดมิน: ตั้งค่า / ตรวจสถานะ / สำรองข้อมูล')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('setup').setDescription('คู่มือเริ่มต้นและตรวจความพร้อม'))
    .addSubcommand((s) => s.setName('status').setDescription('ดูสถานะทั้งหมดในหน้าเดียว'))
    .addSubcommand((s) => s.setName('diagnose').setDescription('ตรวจสิทธิ์บอทในช่อง Auto Say ที่ตั้งไว้'))
    .addSubcommand((s) => s.setName('modules').setDescription('เปิด/ปิดระบบทั้งโมดูล (ปิดแล้วคำสั่งหาย ข้อมูลยังอยู่)')
      .addStringOption((o) => o.setName('module').setDescription('โมดูล').setRequired(true).addChoices(...Object.entries(MODULES).map(([v, n]) => ({ name: n, value: v }))))
      .addBooleanOption((o) => o.setName('enabled').setDescription('เปิดหรือปิด').setRequired(true)))
    .addSubcommand((s) => s.setName('settings').setDescription('สวิตช์ฟีเจอร์ย่อย (ไม่ใส่ตัวเลือก = ดูค่าทั้งหมด)')
      .addStringOption((o) => o.setName('key').setDescription('สวิตช์ที่จะแก้').addChoices(...Object.entries(SETTING_KEYS).map(([v, d]) => ({ name: d.label, value: v }))))
      .addBooleanOption((o) => o.setName('value').setDescription('เปิดหรือปิด (ไม่ใส่ = สลับค่า)')))
    .addSubcommand((s) => s.setName('channels').setDescription('กำหนดช่อง/หมวดหมู่ที่ใช้ Auto Say')
      .addStringOption((o) => o.setName('action').setDescription('การกระทำ').setRequired(true).addChoices({ name: 'เพิ่ม', value: 'add' }, { name: 'ลบ', value: 'remove' }, { name: 'ดูรายการ', value: 'list' }))
      .addChannelOption((o) => o.setName('channel').setDescription('ช่องหรือหมวดหมู่').addChannelTypes(ChannelType.GuildCategory, ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('permissions').setDescription('ตั้งบทบาท DM')
      .addRoleOption((o) => o.setName('dm_role').setDescription('บทบาทที่นับเป็น DM'))
      .addBooleanOption((o) => o.setName('clear').setDescription('ล้างบทบาท DM')))
    .addSubcommand((s) => s.setName('ruleset').setDescription('ตั้งกฎของเซิร์ฟเวอร์ (ไม่ใส่ตัวเลือก = ดูค่า)')
      .addStringOption((o) => o.setName('stats').setDescription('ชื่อสถิติทั้งหมด คั่นด้วยจุลภาค เช่น STR,DEX,CON,INT,WIS,CHA'))
      .addIntegerOption((o) => o.setName('base').setDescription('ค่าสถิติเริ่มต้น').setMinValue(0).setMaxValue(99))
      .addIntegerOption((o) => o.setName('hp').setDescription('HP เริ่มต้น').setMinValue(1))
      .addIntegerOption((o) => o.setName('hp_per_level').setDescription('HP ที่เพิ่มต่อเลเวล').setMinValue(0))
      .addStringOption((o) => o.setName('modifier').setDescription('วิธีคิดโบนัสสถิติ').addChoices({ name: 'แบบ D&D ((ค่า-10)/2)', value: 'dnd' }, { name: 'ใช้ค่าสถิติตรง ๆ', value: 'flat' }))
      .addIntegerOption((o) => o.setName('gold').setDescription('เงินเริ่มต้น').setMinValue(0))
      .addStringOption((o) => o.setName('init_stat').setDescription('สถิติที่ใช้ทอย initiative'))
      .addIntegerOption((o) => o.setName('xp_per_level').setDescription('EXP ต่อเลเวล (เลเวล × ค่านี้)').setMinValue(1)))
    .addSubcommand((s) => s.setName('players').setDescription('ดูรายชื่อผู้เล่นและตัวละคร'))
    .addSubcommand((s) => s.setName('edit').setDescription('แก้ชีทตัวละครแทนผู้เล่น')
      .addUserOption((o) => o.setName('user').setDescription('ผู้เล่น').setRequired(true))
      .addStringOption((o) => o.setName('field').setDescription('ช่องที่จะแก้').setRequired(true))
      .addStringOption((o) => o.setName('value').setDescription('ค่าใหม่').setRequired(true))
      .addStringOption((o) => o.setName('char_name').setDescription('ชื่อตัวละคร (ไม่ใส่ = ตัวที่ใช้อยู่)')))
    .addSubcommand((s) => s.setName('backup').setDescription('ดาวน์โหลดไฟล์สำรองข้อมูลของเซิร์ฟเวอร์นี้'))
    .addSubcommand((s) => s.setName('restore').setDescription('ย้อนข้อมูลจากไฟล์สำรอง (สำรองของเดิมให้อัตโนมัติก่อน)')
      .addAttachmentOption((o) => o.setName('file').setDescription('ไฟล์ .json จาก /admin backup').setRequired(true)))
    .addSubcommand((s) => s.setName('logs').setDescription('ดูประวัติการกระทำของ DM/แอดมินล่าสุด'))
    .addSubcommand((s) => s.setName('pause').setDescription('พักระบบชั่วคราวทั้งเซิร์ฟเวอร์')
      .addBooleanOption((o) => o.setName('value').setDescription('True = พัก, False = กลับมาใช้งาน').setRequired(true)))
    .addSubcommand((s) => s.setName('whois').setDescription('ดูว่าข้อความที่ตัวละครพูดส่งโดยผู้เล่นคนไหน')
      .addStringOption((o) => o.setName('message').setDescription('ไอดีหรือลิงก์ข้อความ').setRequired(true)))
    .addSubcommand((s) => s.setName('reset').setDescription('ล้างข้อมูล (สำรองให้อัตโนมัติก่อน)')
      .addStringOption((o) => o.setName('scope').setDescription('ขอบเขต').setRequired(true).addChoices({ name: 'ตัวละครทั้งหมด', value: 'characters' }, { name: 'แคตตาล็อกไอเท็ม', value: 'items' }, { name: 'ทั้งหมด (ไม่รวมการตั้งค่า)', value: 'all' }))
      .addStringOption((o) => o.setName('confirm').setDescription('พิมพ์ RESET เพื่อยืนยัน').setRequired(true))),
  async run(i, g) {
    if (!isAdmin(i.member)) throw new UErr('ใช้ได้เฉพาะแอดมิน (ต้องมีสิทธิ์ Manage Server)');
    await i.deferReply({ flags: EPH });
    const sub = i.options.getSubcommand(); const s = g.settings; const rs = s.ruleset; const gid = i.guild.id;
    const say = (content) => i.editReply({ content: String(content).slice(0, 1990) });

    if (sub === 'setup') {
      return say(`**🧭 เริ่มต้นใช้งาน**\n1) \`/admin channels\` → เพิ่มช่องหรือหมวดหมู่ที่จะให้ตัวละครพูดอัตโนมัติ\n2) \`/admin permissions\` → ตั้งบทบาท DM\n3) \`/admin ruleset\` → ตั้งชื่อสถิติและค่าเริ่มต้นตามระบบของคุณ\n4) \`/admin modules\` / \`/admin settings\` → เปิด/ปิดระบบที่ต้องการ\n5) ผู้เล่นใช้ \`/character create\` แล้วพิมพ์ในช่องได้เลย\n\nถ้า Auto Say ไม่ทำงาน: ตรวจ Message Content Intent ใน Developer Portal และสิทธิ์ Manage Messages / Manage Webhooks ของบอท\n\n**ผลตรวจตอนนี้**\n${diagnose(i.guild, g)}`);
    }
    if (sub === 'diagnose') return say(`**🩺 ผลตรวจระบบ**\n${diagnose(i.guild, g)}`);
    if (sub === 'status') {
      const users = Object.values(g.users); const chars = users.reduce((n, u) => n + Object.keys(u.chars).length, 0);
      let size = 0; try { size = fs.statSync(DATA_FILE).size; } catch { /* ยังไม่มีไฟล์ */ }
      const up = Math.floor(process.uptime()); const e = new EmbedBuilder().setColor(COLOR).setTitle('📊 สถานะระบบ')
        .addFields(
          { name: 'โมดูล', value: Object.entries(MODULES).map(([k, n]) => `${s.modules[k] ? '🟢' : '⚫'} ${n}`).join('\n') },
          { name: 'สวิตช์', value: settingsText(s) },
          { name: 'ข้อมูล', value: `ผู้เล่น ${users.length} · ตัวละคร ${chars} · ไอเท็ม ${Object.keys(g.items).length} · ช่องที่กำลังสู้ ${Object.keys(g.combats).length}` },
          { name: 'Auto Say', value: `ช่อง ${s.autosay.channels.length} · หมวดหมู่ ${s.autosay.categories.length} · ข้อความที่บันทึก ${Object.keys(g.msgMap).length}` },
          { name: 'ระบบ', value: `${s.paused ? '⏸️ **พักอยู่**' : '▶️ ทำงานปกติ'} · ping ${client.ws.ping}ms · ออนไลน์ ${Math.floor(up / 3600)}ชม. ${Math.floor((up % 3600) / 60)}น. · RAM ${Math.round(process.memoryUsage().rss / 1048576)}MB · data ${Math.round(size / 1024)}KB\nบทบาท DM: ${s.dmRole ? `<@&${s.dmRole}>` : 'ยังไม่ตั้ง (แอดมินเป็น DM)'}` },
          { name: 'ข้อผิดพลาดล่าสุด', value: lastError ? `<t:${Math.floor(lastError.t / 1000)}:R> ${lastError.where}: ${lastError.msg}`.slice(0, 1000) : 'ไม่มี' },
        );
      return i.editReply({ embeds: [e] });
    }
    if (sub === 'modules') {
      const k = i.options.getString('module', true); const v = i.options.getBoolean('enabled', true);
      s.modules[k] = v; logA(g, i, `${v ? 'เปิด' : 'ปิด'}โมดูล ${k}`);
      await syncCommands(i.guild).catch((e) => { throw new UErr(`อัปเดตรายการคำสั่งไม่สำเร็จ: ${e.message}`); });
      return say(`${v ? '🟢 เปิด' : '⚫ ปิด'} ${MODULES[k]} แล้ว${v ? '' : ' (ข้อมูลยังอยู่ครบ)'} — รายการคำสั่งอัปเดตแล้ว`);
    }
    if (sub === 'settings') {
      const key = i.options.getString('key');
      if (!key) return say(`**⚙️ สวิตช์ทั้งหมด**\n${settingsText(s)}\n\nแก้ด้วย \`/admin settings key:… value:…\``);
      const d = SETTING_KEYS[key]; const o = d.o(s); const val = i.options.getBoolean('value'); o[d.k] = val === null ? !o[d.k] : val;
      logA(g, i, `ตั้ง ${key} = ${o[d.k]}`); return say(`${o[d.k] ? '🟢' : '⚫'} ${d.label}: **${o[d.k] ? 'เปิด' : 'ปิด'}**`);
    }
    if (sub === 'channels') {
      const act = i.options.getString('action', true); const ch = i.options.getChannel('channel'); const a = s.autosay;
      if (act === 'list') return say(`**💬 Auto Say**\nหมวดหมู่: ${a.categories.map((x) => `<#${x}>`).join(', ') || '—'}\nช่อง: ${a.channels.map((x) => `<#${x}>`).join(', ') || '—'}`);
      if (!ch) throw new UErr('ต้องเลือก channel');
      const arr = ch.type === ChannelType.GuildCategory ? a.categories : a.channels;
      if (act === 'add') { if (!arr.includes(ch.id)) arr.push(ch.id); } else { a.categories = a.categories.filter((x) => x !== ch.id); a.channels = a.channels.filter((x) => x !== ch.id); }
      logA(g, i, `${act === 'add' ? 'เพิ่ม' : 'ลบ'}ช่อง Auto Say ${ch.name}`);
      return say(`${act === 'add' ? '✅ เพิ่ม' : '🗑️ ลบ'} <#${ch.id}> ${act === 'add' ? 'ใน' : 'ออกจาก'} Auto Say แล้ว\n${diagnose(i.guild, g)}`);
    }
    if (sub === 'permissions') {
      const r = i.options.getRole('dm_role');
      if (i.options.getBoolean('clear')) s.dmRole = null; else if (r) s.dmRole = r.id;
      logA(g, i, 'ตั้งบทบาท DM'); return say(`บทบาท DM: ${s.dmRole ? `<@&${s.dmRole}>` : 'ยังไม่ตั้ง (มีแต่แอดมิน)'}`);
    }
    if (sub === 'ruleset') {
      const st = i.options.getString('stats');
      if (st) {
        const list = [...new Set(st.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean))];
        if (!list.length || list.length > 12) throw new UErr('ใส่สถิติ 1–12 ชื่อ');
        for (const n of list) if (!/^[\p{L}\p{N}_]{1,12}$/u.test(n) || /^\d+$/.test(n) || /^\d*d\d+/i.test(n) || ['LVL', 'PROF'].includes(n.toUpperCase())) throw new UErr(`ชื่อสถิติ "${n}" ใช้ไม่ได้ (ใช้ตัวอักษร/ตัวเลข/_ ไม่เกิน 12 ตัว, ห้ามเป็นตัวเลขล้วน, ห้ามหน้าตาเหมือนเต๋าเช่น d20, ห้ามใช้ LVL/PROF)`);
        rs.stats = list;
      }
      for (const [opt, key] of [['base', 'base'], ['hp', 'hp'], ['hp_per_level', 'hpPerLevel'], ['gold', 'gold'], ['xp_per_level', 'xpPerLevel']]) { const v = i.options.getInteger(opt); if (v !== null) rs[key] = v; }
      const mm = i.options.getString('modifier'); if (mm) rs.modMode = mm;
      const is = i.options.getString('init_stat'); if (is) { if (!statKey(g, is)) throw new UErr('init_stat ต้องเป็นชื่อสถิติที่มีอยู่'); rs.initStat = statKey(g, is); }
      if (!statKey(g, rs.initStat)) rs.initStat = rs.stats[0];
      logA(g, i, 'แก้กฎ (ruleset)');
      return say(`**📐 กฎของเซิร์ฟเวอร์**\nสถิติ: ${rs.stats.join(', ')}\nค่าสถิติเริ่มต้น ${rs.base} · HP เริ่มต้น ${rs.hp} (+${rs.hpPerLevel}/เลเวล) · เงินเริ่มต้น ${rs.gold}\nโบนัสสถิติ: ${rs.modMode === 'dnd' ? 'แบบ D&D' : 'ใช้ค่าตรง ๆ'} · initiative ใช้ ${rs.initStat} · EXP ต่อเลเวล = เลเวล × ${rs.xpPerLevel}`);
    }
    if (sub === 'players') {
      const l = Object.entries(g.users).filter(([, u]) => Object.keys(u.chars).length).slice(0, 25)
        .map(([id, u]) => `<@${id}> — ${Object.values(u.chars).map((c) => `${c.id === u.active ? '▶️' : ''}${c.name} (Lv${c.level})`).join(', ')}`);
      return i.editReply({ content: l.join('\n') || 'ยังไม่มีผู้เล่น', allowedMentions: { parse: [] } });
    }
    if (sub === 'edit') {
      const t = i.options.getUser('user', true); const u = g.users[t.id]; if (!u) throw new UErr('ผู้เล่นคนนี้ยังไม่มีข้อมูล');
      const cn = i.options.getString('char_name'); const c = cn ? findChar(u, cn) : activeChar(g, t.id); if (!c) throw new UErr('ไม่พบตัวละคร');
      const msg = editChar(g, c, i.options.getString('field', true), i.options.getString('value', true));
      logA(g, i, `แก้ชีท ${c.name}: ${i.options.getString('field')} = ${i.options.getString('value')}`); return say(msg);
    }
    if (sub === 'backup') return i.editReply({ content: '📦 ไฟล์สำรองข้อมูล', files: [{ attachment: Buffer.from(JSON.stringify(g, null, 1)), name: `backup-${gid}.json` }] });
    if (sub === 'restore') {
      const att = i.options.getAttachment('file', true); if (att.size > 8_000_000) throw new UErr('ไฟล์ใหญ่เกินไป');
      let data; try { data = JSON.parse(await (await fetch(att.url)).text()); } catch { throw new UErr('อ่านไฟล์ไม่ได้'); }
      if (!data || typeof data !== 'object' || !data.settings) throw new UErr('ไฟล์สำรองไม่ถูกต้อง');
      autoBackup(gid); db.guilds[gid] = data; const ng = G(gid); ng.logs.push({ t: Date.now(), u: i.user.id, text: 'ย้อนข้อมูลจากไฟล์สำรอง' }); save();
      await syncCommands(i.guild).catch(() => {}); return say('✅ ย้อนข้อมูลเรียบร้อย (ของเดิมถูกสำรองไว้ในโฟลเดอร์ backups ของบอท)');
    }
    if (sub === 'logs') {
      const l = g.logs.slice(-15).reverse().map((x) => `<t:${Math.floor(x.t / 1000)}:R> <@${x.u}> ${x.text}`);
      return i.editReply({ content: (l.join('\n') || 'ยังไม่มีประวัติ').slice(0, 1990), allowedMentions: { parse: [] } });
    }
    if (sub === 'pause') { s.paused = i.options.getBoolean('value', true); logA(g, i, s.paused ? 'พักระบบ' : 'เลิกพักระบบ'); return say(s.paused ? '⏸️ พักระบบแล้ว (เหลือเฉพาะ /admin และ /dm)' : '▶️ ระบบกลับมาทำงานแล้ว'); }
    if (sub === 'whois') {
      const id = String(i.options.getString('message', true)).match(/(\d{17,20})\s*$/)?.[1]; const m = id && g.msgMap[id];
      if (!m) throw new UErr('ไม่พบข้อความนี้ในบันทึก');
      return i.editReply({ content: `ข้อความนี้ส่งโดย <@${m.userId}> ในนามตัวละคร **${m.charName}** (<t:${Math.floor(m.t / 1000)}:R>)`, allowedMentions: { parse: [] } });
    }
    if (sub === 'reset') {
      if (i.options.getString('confirm', true) !== 'RESET') throw new UErr('พิมพ์คำว่า RESET (ตัวพิมพ์ใหญ่) ในช่อง confirm เพื่อยืนยัน');
      autoBackup(gid); const sc = i.options.getString('scope', true);
      if (sc === 'characters') { g.users = {}; g.combats = {}; g.msgMap = {}; } else if (sc === 'items') g.items = {}; else { g.users = {}; g.items = {}; g.combats = {}; g.msgMap = {}; }
      logA(g, i, `ล้างข้อมูล (${sc})`); return say('🧹 ล้างข้อมูลแล้ว (มีไฟล์สำรองก่อนล้างในโฟลเดอร์ backups)');
    }
  },
});

// =============================================================================
// Autocomplete
// =============================================================================
async function autocomplete(i) {
  const g = G(i.guild.id); const f = i.options.getFocused(true); const q = String(f.value).toLowerCase(); const u = g.users[i.user.id];
  let list = [];
  switch (f.name) {
    case 'stat': list = g.settings.ruleset.stats; break;
    case 'macro': list = Object.values(u?.macros || {}).map((m) => m.name); break;
    case 'character': list = Object.values(u?.chars || {}).map((c) => c.name); break;
    case 'item': list = i.commandName === 'dm' ? Object.values(g.items).map((x) => x.name) : Object.values(activeChar(g, i.user.id)?.inv || {}).map((x) => x.name); break;
    case 'target': case 'attacker': list = (g.combats[i.channelId]?.order || []).map((e) => e.name); break;
    default: break;
  }
  await i.respond(list.filter((x) => x.toLowerCase().includes(q)).slice(0, 25).map((x) => ({ name: x.slice(0, 100), value: x.slice(0, 100) })));
}

// =============================================================================
// ตัวบอท
// =============================================================================
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

client.once('ready', async () => {
  console.log(`✅ ออนไลน์แล้ว: ${client.user.tag} (${client.guilds.cache.size} เซิร์ฟเวอร์)`);
  console.log('ลิงก์เชิญบอท:', client.generateInvite({
    scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
    permissions: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks],
  }));
  for (const guild of client.guilds.cache.values()) await syncCommands(guild).catch((e) => console.error(`ลงทะเบียนคำสั่งใน ${guild.name} ไม่สำเร็จ:`, e.message));
  console.log('✅ ลงทะเบียนคำสั่งเรียบร้อย');
});

client.on('guildCreate', async (guild) => {
  await syncCommands(guild).catch((e) => console.error('ลงทะเบียนคำสั่งไม่สำเร็จ:', e.message));
  guild.systemChannel?.send('👋 สวัสดี! แอดมินพิมพ์ `/admin setup` เพื่อเริ่มตั้งค่า (เพิ่มช่อง Auto Say, ตั้งบทบาท DM, ตั้งกฎ)').catch(() => {});
});

client.on('interactionCreate', async (i) => {
  try {
    if (!i.guild) { if (i.isRepliable()) await i.reply({ content: 'ใช้ในเซิร์ฟเวอร์เท่านั้น', flags: EPH }); return; }
    if (i.isAutocomplete()) { await autocomplete(i); return; }
    if (!i.isChatInputCommand()) return;
    const g = G(i.guild.id);
    const def = COMMANDS.find((c) => c.data.name === i.commandName); if (!def) return;
    if (def.module && !g.settings.modules[def.module]) return void (await reply(i, 'ระบบนี้ถูกปิดอยู่ (แอดมินเปิดได้ที่ /admin modules)'));
    if (g.settings.paused && !['admin', 'dm'].includes(def.data.name)) return void (await reply(i, '⏸️ ระบบถูกพักชั่วคราวโดยแอดมิน'));
    await def.run(i, g);
  } catch (e) {
    if (i.isAutocomplete?.()) return;
    let msg;
    if (e instanceof UErr) msg = `⚠️ ${e.message}`;
    else { lastError = { t: Date.now(), where: i.commandName, msg: String(e?.message || e) }; console.error(e); msg = '❌ เกิดข้อผิดพลาดภายในบอท (แอดมินดูรายละเอียดได้ที่ /admin status)'; }
    if (i.deferred && !i.replied) await i.editReply({ content: msg }).catch(() => {});
    else if (i.replied) await i.followUp({ content: msg, flags: EPH }).catch(() => {});
    else await i.reply({ content: msg, flags: EPH }).catch(() => {});
  }
});

client.on('messageCreate', (msg) => {
  if (!msg.guild || msg.author.bot || msg.webhookId || msg.system) return;
  const g = G(msg.guild.id); const s = g.settings;
  if (!s.modules.autosay || !s.autosay.enabled || s.paused) return;
  if (!autosayCovers(g, msg.channel)) return;
  enqueue(msg.channel.id, () => handleAutosay(msg, g));
});

client.login(TOKEN).catch((e) => {
  const m = String(e?.message || e);
  if (/disallowed intents/i.test(m)) console.error('❌ ต้องเปิด "Message Content Intent" ใน Discord Developer Portal → Bot → Privileged Gateway Intents');
  else if (/invalid token|TokenInvalid/i.test(m)) console.error('❌ โทเคนไม่ถูกต้อง (ถ้าเพิ่ง Reset ให้ใช้โทเคนใหม่)');
  else console.error('❌ เข้าสู่ระบบไม่สำเร็จ:', m);
  process.exit(1);
});
