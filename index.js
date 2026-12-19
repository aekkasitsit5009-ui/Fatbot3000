'use strict';
/* =============================================================================
   Fatbot3000 v2.1 — บอท D&D ปรับแต่งได้ (ไฟล์เดียวจบ)
   ต้องมีตัวแปร TOKEN (ใส่ในไฟล์ .env หรือช่อง Environment ของโฮสต์)
   เพิ่มบอทเข้าเซิร์ฟเวอร์แล้วคำสั่งจะลงทะเบียนเองอัตโนมัติ
============================================================================= */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
  Client, GatewayIntentBits, SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ChannelType, MessageFlags,
  OAuth2Scopes, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle,
} = require('discord.js');

const TOKEN = process.env.TOKEN || process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('❌ ไม่พบ TOKEN — ใส่ TOKEN=โทเคนบอท ในไฟล์ .env หรือช่อง Environment Variables ของโฮสต์');
  process.exit(1);
}
const EPH = MessageFlags.Ephemeral;
const COLOR = 0x8b5cf6;
const BOT_VERSION = '2.5.0';
const perf = { arrivals: [], lags: [] }; // วัดความเร็ว: คำสั่งถึงบอทช้าแค่ไหน / event loop หน่วงไหม
let lastError = null;

// =============================================================================
// ข้อมูล (เก็บเป็นไฟล์ data.json — บันทึกทุกครั้งที่มีการเปลี่ยนแปลง และตอนปิดบอท)
// =============================================================================
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
let db = { guilds: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); db.guilds ||= {}; } catch { /* เริ่มใหม่ */ }
for (const gg of Object.values(db.guilds)) { // อัปเกรดข้อมูลจากเวอร์ชันเก่า
  for (const u of Object.values(gg.users || {})) for (const c of Object.values(u.chars || {})) { c.effects ||= []; c.bio ??= ''; }
}
let saveTimer = null;
function flush() {
  try { fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DATA_FILE + '.tmp', DATA_FILE); }
  catch (e) { console.error('บันทึกข้อมูลไม่สำเร็จ:', e.message); }
}
function save() { if (saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 1000); }
process.on('exit', flush);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
process.on('unhandledRejection', (e) => { lastError = { t: Date.now(), where: 'unhandled', msg: String(e?.message || e) }; console.error(e); });

const MODULES = {
  roll: '🎲 ทอยเต๋า', character: '🧙 ตัวละคร', inventory: '🎒 กระเป๋า/ไอเท็ม', combat: '⚔️ การต่อสู้',
  status: '🩸 สถานะ/เอฟเฟกต์', environment: '🌡️ สภาพแวดล้อม (ร้อน/หนาว/ออกซิเจน)', keyword: '🔖 คีย์เวิร์ด (แอดมิน)', qte: '🎮 QTE มินิเกม', npc: '🎭 NPC (สำหรับ DM)', autosay: '💬 Auto Say / Say',
};
const MODULE_DESC = {
  roll: 'คำสั่ง /roll และมาโคร', character: 'สร้าง/ดู/แก้ตัวละคร', inventory: 'กระเป๋า ไอเท็ม และการให้ของ',
  combat: 'ลำดับเทิร์นและการโจมตี', status: 'พิษ บาดเจ็บ ฯลฯ พร้อมแต้มเต๋าที่ปรับ', npc: 'DM สร้าง/พูด/ทอยในนาม NPC',
  autosay: 'ให้ตัวละครพูดผ่านชื่อและรูปตัวเอง', environment: '/envi แผงระดับความร้อน/หนาว/ออกซิเจน ปรับด้วยปุ่ม +/−', keyword: 'แท็กผู้เล่น + คีย์เวิร์ด เช่น +hp -hp =hp (ใช้ร่วมกับ Auto Say)', qte: 'มินิเกม QTE: ประกาศ เข้าร่วม พร้อม เริ่ม ตอบในแชท',
};
const FEATURES = {
  hp: '❤️ ระบบ HP', stats: '📊 ค่าสถานะ (STR/DEX…)', money: '🪙 เงินและสกุลเงิน', level: '⭐ เลเวลและ EXP', bio: '📖 ประวัติตัวละคร',
};
const FEATURE_DESC = {
  hp: 'ปิดแล้วซ่อน HP จากชีท ฟอร์ม และกล่องสรุป', stats: 'ปิดแล้วซ่อนค่าสถานะและคำสั่งเช็ค/เซฟ',
  money: 'ปิดแล้วซ่อนเงิน การโอน และรางวัลเป็นเงิน', level: 'ปิดแล้วซ่อนเลเวล EXP และรางวัล EXP', bio: 'ปิดแล้วซ่อนช่องประวัติ',
};
const SETTING_KEYS = {
  autosay_enabled: { label: 'Auto Say ทั้งเซิร์ฟเวอร์', o: (s) => s.autosay, k: 'enabled' },
  reply_tag: { label: 'บรรทัด "ตอบถึง" ท้ายข้อความ', o: (s) => s.reply, k: 'show' },
  reply_ping: { label: 'แจ้งเตือนคนที่ถูกตอบ', o: (s) => s.reply, k: 'ping' },
  reply_both: { label: 'แสดงชื่อตัวละคร + แท็กผู้เล่น', o: (s) => s.reply, k: 'both' },
  header_box: { label: 'กล่องสรุป HP/สถานะ บนข้อความพูด', o: (s) => s, k: 'statusBox' },
  player_edit: { label: 'ผู้เล่นแก้ชีทตัวเองได้', o: (s) => s, k: 'playerEdit' },
  crit: { label: 'คริติคอล (nat 20 ทอยดาเมจเพิ่ม)', o: (s) => s, k: 'crit' },
  aliases: { label: 'ชื่อย่อคำสั่ง (/char /inv)', o: (s) => s, k: 'aliases' },
  cloud_backup: { label: 'สำรองข้อมูลขึ้นคลาวด์อัตโนมัติ (ช่อง dnd-bot-backup)', o: (s) => s, k: 'cloudBackup' },
};
const settingsText = (s) => Object.entries(SETTING_KEYS).map(([key, d]) => `${d.o(s)[d.k] ? '🟢' : '⚫'} ${d.label} (\`${key}\`)`).join('\n');

function nextNpcNo(g) {
  const used = new Set(Object.values(g.npcs).map((n) => n.no).filter(Boolean)); let k = 1;
  while (used.has(k)) k += 1;
  return k;
}
function G(gid) {
  const g = (db.guilds[gid] ||= {});
  const s = (g.settings ||= {});
  s.modules ||= {}; for (const k of Object.keys(MODULES)) s.modules[k] ??= true;
  s.features ||= {}; for (const k of Object.keys(FEATURES)) s.features[k] ??= true;
  s.ruleset ||= {};
  const d = { stats: ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'], base: 10, hp: 10, hpPerLevel: 5, modMode: 'dnd', gold: 50, currency: 'เหรียญ', initStat: 'DEX', xpPerLevel: 100 };
  for (const [k, v] of Object.entries(d)) s.ruleset[k] ??= v;
  s.autosay ||= {}; s.autosay.enabled ??= true; s.autosay.channels ||= []; s.autosay.categories ||= [];
  s.reply ||= {}; s.reply.show ??= true; s.reply.ping ??= true; s.reply.both ??= true;
  s.playerEdit ??= true; s.crit ??= true; s.paused ??= false; s.maxChars ??= 5; s.dmRole ??= null;
  s.statusBox ??= true; s.aliases ??= false; s.storageChannel ??= null; s.backupChannel ??= null; s.cloudBackup ??= true; s.lastBackupHash ??= '';
  g.users ||= {}; g.items ||= {}; g.combats ||= {}; g.logs ||= []; g.msgMap ||= {}; g.npcs ||= {}; g.effects ||= {}; g.areas ||= {}; g.areaLinks ||= {}; g.keywords ||= {};
  for (const n of Object.values(g.npcs)) if (!n.no) n.no = nextNpcNo(g);
  for (const a of Object.values(g.areas)) {
    if (a.temperature !== undefined || a.oxygen !== undefined) { // แปลงค่าอุณหภูมิ/ออกซิเจนแบบเดิมเป็นระดับ 0–4 (ครั้งเดียว)
      const t = a.temperature; const o = a.oxygen;
      a.heat ??= t == null ? 0 : t >= 50 ? 4 : t >= 42 ? 3 : t >= 35 ? 2 : t >= 30 ? 1 : 0;
      a.cold ??= t == null ? 0 : t <= -30 ? 4 : t <= -15 ? 3 : t <= 0 ? 2 : t <= 10 ? 1 : 0;
      a.oxy ??= o == null ? 0 : o < 12 ? 4 : o < 15 ? 3 : o < 18 ? 2 : o < 20 ? 1 : 0;
      delete a.temperature; delete a.oxygen; delete a.humidity; delete a.pressure;
    }
    a.heat ??= 0; a.cold ??= 0; a.oxy ??= 0;
  }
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
function numArg(cur, raw) {
  const v = String(raw ?? '').trim(); if (v === '') return cur;
  const n = Number(v); if (!Number.isFinite(n)) throw new UErr(`"${v}" ไม่ใช่ตัวเลข`);
  return /^[+-]\d/.test(v) ? cur + Math.trunc(n) : Math.trunc(n);
}
function validStatNames(str) {
  const list = [...new Set(String(str).split(/[,\n]+/).map((x) => x.trim()).filter(Boolean))];
  if (!list.length || list.length > 12) throw new UErr('ใส่ชื่อสถิติ 1–12 ชื่อ คั่นด้วยจุลภาค');
  for (const n of list) {
    if (!/^[\p{L}\p{M}\p{N}_]{1,12}$/u.test(n) || /^\d+$/.test(n) || /^\d*d\d+/i.test(n) || ['LVL', 'PROF'].includes(n.toUpperCase())) {
      throw new UErr(`ชื่อสถิติ "${n}" ใช้ไม่ได้ (ตัวอักษร/ตัวเลข/_ ไม่เกิน 12 ตัว, ห้ามเป็นตัวเลขล้วน, ห้ามหน้าตาเหมือนเต๋าเช่น d20, ห้ามใช้ LVL/PROF)`);
    }
  }
  return list;
}

// =============================================================================
// ระบบทอยเต๋า  — NdM, kh/kl, ! (ระเบิด), + - , ชื่อสถิติ, LVL, PROF  + ปรับแต้มจากเอฟเฟกต์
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
      if (c && up === 'LVL') { val = c.level ?? 1; txt = `LVL(${val})`; }
      else if (c && up === 'PROF') { val = profBonus(c.level ?? 1); txt = `PROF(${fmtMod(val)})`; }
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

// ---------- สถานะ/เอฟเฟกต์ ----------
// ผลกระทบจากสภาพแวดล้อม: ระดับ 0–4 ต่อชนิด (GM ปรับเอง ไม่เพิ่มตามเวลา) นับเป็นเอฟเฟกต์ที่ปรับแต้มเต๋าร่วมกับสถานะเดิม
const ENVK = { heat: { icon: '🔥', name: 'Heat Stress' }, cold: { icon: '❄️', name: 'Cold Stress' }, oxy: { icon: '💨', name: 'Oxygen Deprivation' } };
const SEV = [{ n: 'Normal', mod: 0 }, { n: 'Mild', mod: 0 }, { n: 'Moderate', mod: -1 }, { n: 'Severe', mod: -2 }, { n: 'Critical', mod: -3 }];
const envOf = (ent) => (ent.env ||= { areaId: null, heat: 0, cold: 0, oxy: 0 });
const envEffects = (ent) => (ent?.env ? Object.keys(ENVK).filter((k) => ent.env[k] > 0).map((k) => ({ id: `env-${k}`, name: `${ENVK[k].name} L${ent.env[k]}`, mod: SEV[ent.env[k]].mod, turns: null })) : []);
const fxAll = (ent, g) => [...(g.settings.modules.status ? (ent?.effects || []) : []), ...(g.settings.modules.environment ? envEffects(ent) : [])];
const effMod = (ent, g) => (ent ? fxAll(ent, g).reduce((n, e) => n + (e.mod || 0), 0) : 0);
const effLine = (list) => list.map((x) => `${x.name}${x.turns != null ? `(${x.turns})` : ''}${x.mod ? ` ${fmtMod(x.mod)}🎲` : ''}`).join(' · ');
function rollFx(g, ent, formula) {
  const r = evalFormula(formula, { g, char: ent });
  if (!ent) return r;
  const fx = fxAll(ent, g); const m = fx.reduce((n, e) => n + (e.mod || 0), 0); if (!m) return r;
  const names = fx.filter((x) => x.mod).map((x) => `${x.name} ${fmtMod(x.mod)}`).join(', ');
  return { total: r.total + m, text: `${r.text} ${m < 0 ? '−' : '+'} ${Math.abs(m)} 🎲 (${names})` };
}
function addEffect(g, ent, name, mod, turns, desc) {
  const clean = String(name).replace(/`/g, '').trim().slice(0, 30); if (!clean) throw new UErr('ใส่ชื่อสถานะ');
  const tpl = g.effects[ikey(clean)];
  const eff = { id: newId(), name: tpl?.name || clean, desc: desc ?? tpl?.desc ?? '', mod: mod ?? tpl?.mod ?? 0, turns: turns ?? tpl?.turns ?? null };
  ent.effects = (ent.effects || []).filter((x) => ikey(x.name) !== ikey(eff.name));
  if (ent.effects.length >= 15) throw new UErr('ติดสถานะได้สูงสุด 15 อย่าง');
  ent.effects.push(eff); return eff;
}
function removeEffect(ent, name) {
  const q = ikey(name); const list = ent.effects || [];
  const idx = list.findIndex((x) => ikey(x.name) === q || x.id === name); const at = idx >= 0 ? idx : list.findIndex((x) => ikey(x.name).includes(q));
  if (at < 0) return null; return list.splice(at, 1)[0];
}
function tickEffects(ent) {
  const gone = [];
  ent.effects = (ent.effects || []).filter((e) => { if (e.turns == null) return true; e.turns -= 1; if (e.turns <= 0) { gone.push(e.name); return false; } return true; });
  return gone;
}
// กล่องสรุปบนสุดของข้อความ:  [ x/y HP ❤️ | สถานะ(เทิร์นที่เหลือ) | -n 🎲 | ]
function headerOf(g, ent) {
  const s = g.settings; if (!s.statusBox || !ent || ent.hideHeader) return '';
  const parts = [];
  if (s.features.hp) parts.push(`${ent.hp}/${ent.maxhp} HP ❤️`);
  if (s.modules.status || s.modules.environment) {
    parts.push(fxAll(ent, g).map((e) => (e.turns != null ? `${e.name}(${e.turns})` : e.name)).join(', '));
    const m = effMod(ent, g); parts.push(m ? `${fmtMod(m)} 🎲` : '');
  }
  if (!parts.length) return '';
  return `-# \`[ ${parts.join(' | ')} | ]\``;
}
// สรุปสภาพแวดล้อม (อุณหภูมิ/ออกซิเจน) ของพื้นที่ที่ตัวละครเข้าร่วมอยู่ — แนบเป็นตัวเล็กท้ายข้อความ
function envFootOf(g, ent) {
  const s = g.settings; if (!s.statusBox || !ent || ent.hideHeader || !s.modules.environment) return '';
  const a = ent.env?.areaId ? g.areas[ent.env.areaId] : null; if (!a) return '';
  const l = Object.keys(ENVK).filter((k) => a[k] > 0).map((k) => `${ENVK[k].icon}L${a[k]}`);
  return l.length ? `-# \`[ ${l.join(' | ')} | ]\`` : '';
}
// ข้อความที่เป็นอีโมจิล้วน (หนึ่งตัวหรือหลายตัว): ไม่ใส่กล่องสรุป/สภาพแวดล้อม/รูปแบบ
const EMOJI_UNIT = String.raw`(?:<a?:\w+:\d+>|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)`;
const EMOJI_ONLY = new RegExp(`^(?:${EMOJI_UNIT}\\s*)+$`, 'u');
const isEmojiOnly = (t) => EMOJI_ONLY.test(String(t).trim());
// รูปแบบข้อความของตัวละคร/NPC (บล็อคโค้ด / อ้างอิง / ตัวเอียง)
// ส่วนที่นำหน้าด้วย "<" (ที่ต้นบรรทัดหรือหลังช่องว่าง จนจบบรรทัด) จะไม่ถูกคลุมด้วยรูปแบบ และตัด "<" ออก ส่วนอื่นยังคลุมตามปกติ
const FMT_MARK = /(^|\s)<(?![@#:!&/]|a:|t:|https?:|3(?!\d))/;
function styleText(st, t) {
  if (!st || !String(t).trim()) return t;
  const items = [];
  for (const line of t.split('\n')) {
    const m = line.match(FMT_MARK);
    if (!m) { items.push(line.trim() ? { k: 's', t: line } : { k: 'b', t: '' }); continue; }
    const at = m.index + m[1].length; const head = line.slice(0, at).trimEnd(); const tail = line.slice(at + 1).trimStart();
    if (head) items.push({ k: 's', t: head });
    if (tail || !head) items.push({ k: 'p', t: tail, same: !!head });
  }
  const out = []; let block = null;
  const flush = () => {
    if (!block) return;
    while (block.length && block[block.length - 1] === '') block.pop();
    while (block.length && block[0] === '') block.shift();
    if (block.length) out.push('```\n' + block.join('\n') + '\n```');
    block = null;
  };
  for (const it of items) {
    if (st === 'code') {
      if (it.k === 's') (block ||= []).push(it.t.replace(/```/g, "'''"));
      else if (it.k === 'b') { if (block) block.push(''); else out.push(''); }
      else { flush(); out.push(it.t); }
    } else if (st === 'quote') out.push(it.k === 's' ? `> ${it.t}` : it.t);
    else if (st === 'italic') {
      if (it.k === 's') out.push(`*${it.t.replace(/\*/g, '')}*`);
      else if (it.k === 'p' && it.same) out[out.length - 1] += ` ${it.t}`;
      else out.push(it.t);
    } else out.push(it.t);
  }
  flush();
  return out.join('\n');
}
function compose(head, text, rl, ent = null, foot = '') {
  const one = isEmojiOnly(text); const st = one ? '' : (ent?.style || '');
  const h = one ? '' : head; const f = one ? '' : foot; const r = rl.replace(/^\n/, '');
  const build = (body) => [h, body.trim() ? body : '', f, r].filter(Boolean).join('\n').trim();
  let raw = text;
  for (let k = 0; k < 4; k++) {
    const c = build(styleText(st, raw));
    if (c.length <= 2000) return c;
    raw = `${raw.slice(0, Math.max(0, raw.length - (c.length - 2000) - 2))}…`;
  }
  return build(raw).slice(0, 2000);
}

// =============================================================================
// ตัวละคร / NPC
// =============================================================================
function newEnt(g, name, statsStr) {
  const rs = g.settings.ruleset;
  const e = { id: newId(), name, avatarRef: null, avatar: '', bio: '', hp: rs.hp, maxhp: rs.hp, stats: {}, fields: {}, effects: [] };
  for (const k of rs.stats) e.stats[k] = rs.base;
  if (statsStr) for (const m of statsStr.matchAll(/([^\s,=:]+)\s*[=:]?\s*(\d+)/g)) { const k = statKey(g, m[1]); if (k) e.stats[k] = clamp(+m[2], 0, 999); }
  return e;
}
const newChar = (g, name, statsStr) => Object.assign(newEnt(g, name, statsStr), { level: 1, xp: 0, gold: g.settings.ruleset.gold, inv: {} });
const newNpc = (g, name, statsStr) => Object.assign(newEnt(g, name, statsStr), { level: 1 });
const findChar = (u, name) => Object.values(u.chars).find((c) => c.name.toLowerCase() === String(name).trim().toLowerCase());
function findNpc(g, name) {
  const q = ikey(name); const l = Object.values(g.npcs);
  return l.find((n) => ikey(n.name) === q) || l.find((n) => ikey(n.name).includes(q));
}
const needNpc = (g, name) => { const n = findNpc(g, name); if (!n) throw new UErr('ไม่พบ NPC นี้ (ดูรายการด้วย /npc list)'); n.effects ||= []; return n; };
function addXp(g, c, n) {
  const rs = g.settings.ruleset; c.xp = Math.max(0, c.xp + n); let up = 0;
  while (c.xp >= c.level * rs.xpPerLevel && up < 50) { c.xp -= c.level * rs.xpPerLevel; c.level++; c.maxhp += rs.hpPerLevel; c.hp = c.maxhp; up++; }
  return up;
}
function editEnt(g, ent, field, value, isNpc = false) {
  const F = g.settings.features; const f = String(field).trim(); const lf = f.toLowerCase(); const v = String(value).trim(); const key = statKey(g, f);
  const need = (ok, name) => { if (!ok) throw new UErr(`ระบบ${name}ถูกปิดอยู่`); };
  const pcOnly = () => { if (isNpc) throw new UErr('ช่องนี้ใช้กับ NPC ไม่ได้'); };
  if (lf === 'name') ent.name = v.slice(0, 50) || ent.name;
  else if (lf === 'bio') { need(F.bio, 'ประวัติ'); ent.bio = v.slice(0, 1000); }
  else if (lf === 'hp') { need(F.hp, ' HP '); ent.hp = clamp(numArg(ent.hp, v), 0, ent.maxhp); }
  else if (lf === 'maxhp') { need(F.hp, ' HP '); ent.maxhp = Math.max(1, numArg(ent.maxhp, v)); ent.hp = Math.min(ent.hp, ent.maxhp); }
  else if (lf === 'level') { pcOnly(); need(F.level, 'เลเวล'); ent.level = clamp(numArg(ent.level, v), 1, 99); }
  else if (lf === 'xp') { pcOnly(); need(F.level, 'เลเวล'); ent.xp = Math.max(0, numArg(ent.xp, v)); }
  else if (lf === 'gold') { pcOnly(); need(F.money, 'เงิน'); ent.gold = Math.max(0, numArg(ent.gold, v)); }
  else if (key) { need(F.stats, 'ค่าสถานะ'); ent.stats[key] = clamp(numArg(statVal(g, ent, key), v), 0, 999); }
  else if (v === '-') delete ent.fields[f];
  else {
    if (!(f in ent.fields) && Object.keys(ent.fields).length >= 15) throw new UErr('ข้อมูลเพิ่มเติมได้สูงสุด 15 ช่อง');
    ent.fields[f.slice(0, 30)] = v.slice(0, 200);
  }
  return `✅ แก้ **${f}** ของ **${ent.name}** แล้ว`;
}
async function entEmbed(g, ent, kind) {
  const s = g.settings; const F = s.features; const rs = s.ruleset; const pc = kind === 'c';
  const e = new EmbedBuilder().setColor(pc ? COLOR : 0xf59e0b).setTitle(`${pc ? '' : '🎭 '}${ent.name}`);
  const lines = []; const top = [];
  if (pc && F.level) top.push(`**Lv ${ent.level}** · EXP ${ent.xp}/${ent.level * rs.xpPerLevel}`);
  if (pc && F.money) top.push(`🪙 ${ent.gold} ${rs.currency}`);
  if (top.length) lines.push(top.join(' · '));
  if (F.hp) lines.push(`❤️ ${ent.hp}/${ent.maxhp} ${bar(ent.hp, ent.maxhp)}`);
  if (F.bio && ent.bio) lines.push(`*${ent.bio}*`);
  { const fx = fxAll(ent, g); if (fx.length) lines.push(`🩸 ${effLine(fx)}`); }
  if (s.modules.environment && ent.env?.areaId && g.areas[ent.env.areaId]) lines.push(`📍 ${g.areas[ent.env.areaId].name}`);
  if (lines.length) e.setDescription(lines.join('\n').slice(0, 4000));
  if (F.stats) e.addFields({ name: 'สถิติ', value: rs.stats.map((k) => { const v = statVal(g, ent, k); return `**${k}** ${v} (${fmtMod(modOf(g, v))})`; }).join('  ·  ').slice(0, 1000) || '-' });
  const fl = Object.entries(ent.fields);
  if (fl.length) e.addFields({ name: 'ข้อมูลอื่น', value: fl.map(([k, v]) => `**${k}:** ${v}`).join('\n').slice(0, 1000) });
  if (pc && s.modules.inventory) {
    const inv = Object.values(ent.inv);
    e.addFields({ name: 'กระเป๋า', value: inv.length ? inv.map((x) => `${x.name} ×${x.qty}`).join(', ').slice(0, 1000) : 'ว่าง' });
  }
  const url = await avatarUrl(ent); if (url) e.setThumbnail(url);
  return e;
}
function invAdd(c, name, qty) { const k = ikey(name); const e = (c.inv[k] ||= { name: String(name).trim().slice(0, 50), qty: 0 }); e.qty += qty; }
function invTake(c, name, qty) { const k = ikey(name); const e = c.inv[k]; if (!e || e.qty < qty) return false; e.qty -= qty; if (e.qty <= 0) delete c.inv[k]; return true; }

// =============================================================================
// รูปภาพ: อัปโหลดจากเครื่อง → เก็บในช่องส่วนตัวของบอท → ดึงลิงก์สดใหม่ทุกครั้งที่ใช้
// =============================================================================
const urlCache = new Map();
async function avatarUrl(ent) {
  if (ent.avatarRef) {
    const k = ent.avatarRef.msg; const hit = urlCache.get(k);
    if (hit && hit.exp > Date.now()) return hit.url;
    try {
      const ch = await client.channels.fetch(ent.avatarRef.ch); const m = await ch.messages.fetch(ent.avatarRef.msg);
      const url = m.attachments.first()?.url;
      if (url) { urlCache.set(k, { url, exp: Date.now() + 3 * 3600 * 1000 }); return url; }
    } catch { /* ใช้ลิงก์สำรองด้านล่าง */ }
  }
  return isUrl(ent.avatar) ? ent.avatar : null;
}
const storageChannel = (guild, g) => privateChannel(guild, g, 'storageChannel', 'dnd-bot-storage', 'ที่เก็บรูปตัวละครของบอท — ห้ามลบข้อความในช่องนี้');
async function storeImage(i, g, att) {
  if (!att.contentType?.startsWith('image/')) throw new UErr('ไฟล์ต้องเป็นรูปภาพ');
  if (att.size > 8 * 1024 * 1024) throw new UErr('รูปใหญ่เกิน 8MB');
  const ch = await storageChannel(i.guild, g);
  const m = await ch.send({ content: `🖼️ อัปโหลดโดย <@${i.user.id}>`, files: [{ attachment: att.url, name: att.name || 'image.png' }], allowedMentions: { parse: [] } });
  return { ch: ch.id, msg: m.id };
}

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
async function sendAs(channel, ent, user, payload) {
  const av = (await avatarUrl(ent)) || user.displayAvatarURL();
  const go = async () => {
    const wh = await getWebhook(channel);
    return wh.send({ ...payload, username: safeName(ent.name), avatarURL: av, threadId: channel.isThread() ? channel.id : undefined });
  };
  try { return await go(); } catch (e) { whCache.delete(baseOf(channel)?.id); return go(); }
}
function rememberMsg(g, msgId, userId, ent, rl = '') {
  g.msgMap[msgId] = { userId, charId: ent.id, charName: ent.name, rl, t: Date.now() };
  const k = Object.keys(g.msgMap);
  if (k.length > 2000) for (const x of k.slice(0, k.length - 1500)) delete g.msgMap[x];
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
const hintAt = new Map();
async function hintNoChar(msg) {
  if (!msg.content?.trim() && !msg.attachments.size) return;
  if (Date.now() - (hintAt.get(msg.author.id) || 0) < 10 * 60 * 1000) return;
  hintAt.set(msg.author.id, Date.now());
  const m = await msg.channel.send({ content: `<@${msg.author.id}> ช่องนี้ใช้ระบบพูดแทนตัวละคร แต่คุณยังไม่มีตัวละคร — พิมพ์ \`/character\` เลือก option \`create\` เพื่อสร้าง (พิมพ์ \`#\` นำหน้าข้อความ = คุยนอกบท)`, allowedMentions: { users: [msg.author.id] } }).catch(() => null);
  if (m) setTimeout(() => m.delete().catch(() => {}), 20000);
}
async function hintNoNpc(msg, no) {
  const m = await msg.channel.send({ content: `<@${msg.author.id}> ไม่พบ NPC หมายเลข ${no} — ดูรายการและหมายเลขได้ที่ /npc (option: list)`, allowedMentions: { users: [msg.author.id] } }).catch(() => null);
  if (m) setTimeout(() => m.delete().catch(() => {}), 12000);
}
async function handleAutosay(msg, g) {
  const s = g.settings;
  const u = U(g, msg.author.id);
  const text0 = msg.content || '';
  if (/^\s*(?:-?#|d)/i.test(text0)) return false;                 // ขึ้นต้นด้วย #, -# หรือ d = ไม่แทนที่ (คุยนอกบท / ใช้บอททอยเต๋าอื่น)
  let speaker = activeChar(g, msg.author.id); let text = text0;
  // DM พิมพ์ npc<เลข> นำหน้า = ให้ NPC ตัวนั้นพูด (ตัดส่วนนำหน้าออก แล้วทำงานแบบ Auto Say ตามปกติ)
  const nm = text0.match(/^\s*npc\s*(\d{1,3})(?:\s*[:：]\s*|\s+|$)([\s\S]*)$/i);
  if (nm && isDM(msg.member, g)) {
    const npc = Object.values(g.npcs).find((n) => n.no === +nm[1]);
    if (!npc) { await hintNoNpc(msg, +nm[1]); return false; }
    npc.effects ||= []; speaker = npc; text = nm[2];
  } else if (u.autosay === false) return false;
  if (!speaker) { await hintNoChar(msg); return false; }           // ยังไม่มีตัวละคร: บอกวิธีสร้าง ไม่ปล่อยให้เงียบ
  if (!text.trim() && msg.attachments.size === 0) return false;
  const perms = msg.channel.permissionsFor(msg.guild.members.me);
  if (!perms?.has([PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks])) return false;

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
      const url = `https://discord.com/channels/${msg.guildId}/${msg.reference.channelId || msg.channelId}/${msg.reference.messageId}`;
      replyLine = `\n-# (↪ ตอบถึง ${label} · [กดดูข้อความ](<${url}>))`;
      if (tag && s.reply.ping) allowedUsers.add(refUserId);
    }
  }
  // คีย์เวิร์ดของแอดมิน: อ่านจากข้อความที่ Auto Say จะโพสต์ (หลังตัด npc<เลข> แล้ว) และทำครั้งเดียว ไม่ซ้ำกับต้นฉบับที่ถูกลบ
  const kw = await runKeywords(msg, g, text);
  const kwLines = kw ? [...kw.lines, ...kw.errors.map((e) => `⚠️ ${e}`)].map((l) => `-# ${l.replace(/\n/g, ' ').slice(0, 300)}`).join('\n') : '';
  const content = compose(headerOf(g, speaker), text, replyLine, speaker, [envFootOf(g, speaker), kwLines].filter(Boolean).join('\n'));
  const files = [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
  const sent = await sendAs(msg.channel, speaker, msg.author, { content: content || undefined, files, allowedMentions: { parse: [], users: [...allowedUsers] } });
  rememberMsg(g, sent.id, msg.author.id, speaker, replyLine);
  await msg.delete().catch(() => {});
  return true;
}

// =============================================================================
// การต่อสู้ (ตัวช่วย) — ผู้เล่น (pc), NPC (npc), ศัตรูชั่วคราว (enemy)
// =============================================================================
const entOfE = (g, e) => (e.kind === 'pc' ? g.users[e.userId]?.chars[e.charId] : e.kind === 'npc' ? g.npcs[e.npcId] : e);
const entryHp = (g, e) => entOfE(g, e)?.hp ?? 0;
const entryMax = (g, e) => entOfE(g, e)?.maxhp ?? 0;
function entryAc(g, e) {
  if (e.kind === 'enemy') return e.ac;
  const c = entOfE(g, e); if (!c) return 10;
  const f = Object.entries(c.fields || {}).find(([k]) => k.toLowerCase() === 'ac');
  if (f && Number.isFinite(parseInt(f[1], 10))) return parseInt(f[1], 10);
  const k = statKey(g, g.settings.ruleset.initStat);
  return 10 + (k ? modOf(g, statVal(g, c, k)) : 0);
}
const findEntry = (cb, q) => { const s = String(q).toLowerCase().trim(); return cb.order.find((e) => e.name.toLowerCase() === s) || cb.order.find((e) => e.name.toLowerCase().includes(s)); };
const sortOrder = (cb) => cb.order.sort((a, b) => b.init - a.init);
function applyDamage(g, e, d) { const t = entOfE(g, e); if (t) t.hp = Math.max(0, t.hp - d); }
function boardEmbed(g, cb) {
  const lines = cb.order.map((e) => {
    const hp = entryHp(g, e);
    return `${cb.cur === e.id ? '▶️' : '▫️'} ${e.kind === 'npc' ? '🎭 ' : ''}**${e.name}** · init ${e.init} · HP ${hp}/${entryMax(g, e)} · AC ${entryAc(g, e)}${hp <= 0 ? ' 💀' : ''}`;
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
const modInt = (o) => o.setName('mod').setDescription('แต้มเต๋าที่ปรับ เช่น -1 หรือ +2 (0 = ไม่กระทบการทอย)').setMinValue(-20).setMaxValue(20);
const turnsInt = (o) => o.setName('turns').setDescription('ระยะเวลา (จำนวนเทิร์น) ไม่ใส่ = ติดจนกว่าจะลบ').setMinValue(1).setMaxValue(99);

function logA(g, i, text) { g.logs.push({ t: Date.now(), u: i.user.id, text }); if (g.logs.length > 200) g.logs.splice(0, g.logs.length - 200); save(); }
const stableJson = (g) => JSON.stringify(g, (k, v) => (k === 'lastBackupHash' || k === 'msgMap' ? undefined : v));
const mb = (n) => (n / 1048576).toFixed(1);
async function dirSize(p) {
  let n = 0;
  try {
    for (const e of await fs.promises.readdir(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) n += await dirSize(f); else n += (await fs.promises.stat(f).catch(() => null))?.size || 0;
    }
  } catch { /* ไม่มีโฟลเดอร์ */ }
  return n;
}
function pruneLocalBackups(keep = 3) {
  try {
    const dir = path.join(DATA_DIR, 'backups');
    const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of files.slice(keep)) fs.unlinkSync(path.join(dir, x.f));
  } catch { /* ไม่มีโฟลเดอร์ */ }
}
function localBackup(gid) {
  try { const dir = path.join(DATA_DIR, 'backups'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${gid}-${Date.now()}.json`), stableJson(db.guilds[gid])); pruneLocalBackups(); }
  catch (e) { console.error('สำรองในเครื่องไม่สำเร็จ', e.message); }
}
// ช่องส่วนตัวบน Discord (คลาวด์ฟรี) สำหรับเก็บรูป/ไฟล์สำรอง แยกจากข้อมูลส่วนอื่น — ไม่กินพื้นที่โฮสต์
async function privateChannel(guild, g, key, name, topic) {
  const id = g.settings[key];
  if (id) { const ch = await guild.channels.fetch(id).catch(() => null); if (ch?.isTextBased()) return ch; }
  const me = guild.members.me;
  const found = guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name === name
    && c.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory]));
  if (found) { g.settings[key] = found.id; save(); return found; }
  try {
    const ch = await guild.channels.create({
      name, type: ChannelType.GuildText, topic, reason: 'ที่เก็บข้อมูลของบอท',
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages] },
      ],
    });
    g.settings[key] = ch.id; save(); return ch;
  } catch {
    throw new UErr(`บอทสร้างช่อง ${name} ไม่ได้ — ให้สิทธิ์ Manage Channels แก่บอท หรือสร้างช่องส่วนตัวเองแล้วตั้งด้วย /admin (option: storage)`);
  }
}
async function cloudBackup(guild, g, reason = 'อัตโนมัติ') {
  const ch = await privateChannel(guild, g, 'backupChannel', 'dnd-bot-backup', 'ไฟล์สำรองข้อมูลของบอท — ห้ามลบข้อความในช่องนี้');
  const json = stableJson(g);
  const m = await ch.send({ content: `📦 สำรองข้อมูล (${reason}) · <t:${Math.floor(Date.now() / 1000)}:f>`, files: [{ attachment: Buffer.from(json), name: `backup-${guild.id}-${Date.now()}.json` }], allowedMentions: { parse: [] } });
  g.settings.lastBackupHash = crypto.createHash('md5').update(json).digest('hex'); save();
  const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null); // เก็บไว้เฉพาะ 10 ไฟล์ล่าสุด
  if (msgs) {
    const mine = [...msgs.values()].filter((x) => x.author.id === client.user.id && x.attachments.size).sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    for (const old of mine.slice(10)) await old.delete().catch(() => {});
  }
  return ch;
}
async function safeBackup(guild, g, reason) {
  try { await cloudBackup(guild, g, reason); return 'cloud'; } catch { localBackup(guild.id); return 'local'; }
}
async function periodicBackups() {
  for (const guild of client.guilds.cache.values()) {
    const g = db.guilds[guild.id]; if (!g?.settings?.cloudBackup) continue;
    if (!Object.keys(g.users || {}).length && !Object.keys(g.npcs || {}).length) continue;
    if (crypto.createHash('md5').update(stableJson(g)).digest('hex') === g.settings.lastBackupHash) continue;
    await cloudBackup(guild, g, 'อัตโนมัติ').catch((e) => console.error(`สำรองขึ้นคลาวด์ไม่สำเร็จ (${guild.name}):`, e.message));
  }
}
// ถ้าโฮสต์ล้างไฟล์ (เริ่มใหม่ไม่มีข้อมูลของเซิร์ฟเวอร์นี้) ให้กู้จากช่อง dnd-bot-backup อัตโนมัติ
async function restoreIfEmpty(guild) {
  if (db.guilds[guild.id]) return;
  const ch = guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name === 'dnd-bot-backup'); if (!ch) return;
  const msgs = await ch.messages.fetch({ limit: 30 });
  const m = [...msgs.values()].filter((x) => x.author.id === client.user.id && x.attachments.size).sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0]; if (!m) return;
  const data = JSON.parse(await (await fetch(m.attachments.first().url)).text()); if (!data?.settings) return;
  db.guilds[guild.id] = data; G(guild.id); save(); console.log(`♻️ กู้ข้อมูลของ ${guild.name} จากช่องสำรองแล้ว`);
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
    const ev = c.permissionsFor(guild.roles.everyone);
    const evMiss = [[PermissionFlagsBits.UseApplicationCommands, 'ใช้คำสั่ง /'], [PermissionFlagsBits.SendMessages, 'ส่งข้อความ'], [PermissionFlagsBits.ViewChannel, 'ดูช่อง']].filter(([f]) => !ev?.has(f)).map((x) => x[1]);
    if (evMiss.length) issues.push(`ℹ️ <#${c.id}>: @everyone ไม่มีสิทธิ์ ${evMiss.join(', ')} — ถ้าไม่มีบทบาทผู้เล่นที่ให้สิทธิ์นี้ ผู้เล่นทั่วไปจะใช้บอทในช่องนี้ไม่ได้ (แอดมินใช้ได้เพราะข้ามข้อจำกัดของช่อง)`);
  }
  if (!s.autosay.channels.length && !s.autosay.categories.length) issues.push('ℹ️ ยังไม่ได้ตั้งช่อง Auto Say (ใช้ /admin channels)');
  if (!s.storageChannel) issues.push('ℹ️ ยังไม่มีช่องเก็บรูป — บอทจะสร้างให้เองตอนมีคนอัปโหลดรูปครั้งแรก (ต้องมีสิทธิ์ Manage Channels) หรือกำหนดเองด้วย /admin storage');
  else if (!guild.channels.cache.get(s.storageChannel)) issues.push('⚠️ ช่องเก็บรูปถูกลบไปแล้ว — ใช้ /admin storage เพื่อกำหนดใหม่ (รูปเดิมจะหาย)');
  if (s.cloudBackup && !s.backupChannel) issues.push('ℹ️ ยังไม่มีช่องสำรองข้อมูลบนคลาวด์ — บอทจะสร้าง dnd-bot-backup ให้เองเมื่อมีข้อมูลผู้เล่น (ต้องมีสิทธิ์ Manage Channels) หรือกำหนดเองด้วย /admin option:storage kind:backups');
  return issues.length ? issues.join('\n') : '✅ ไม่พบปัญหา';
}

// =============================================================================
// คำสั่งทั้งหมด (สร้างใหม่ตามการตั้งค่าของแต่ละเซิร์ฟเวอร์ — ระบบที่ปิดจะไม่โผล่ในคำสั่ง)
// =============================================================================
const COMMANDS = [];
const ALIASES = { character: 'char', inventory: 'inv' };
const ALIAS_REV = Object.fromEntries(Object.entries(ALIASES).map(([k, v]) => [v, k]));
// แปลงคำสั่งแบบ subcommand ให้เป็น "คำสั่งเดียว + เมนูตัวเลือก (option)" — รายการคำสั่งใน Discord จะสั้นลงมาก
// ผู้ใช้พิมพ์ /roll แล้วเลือกสิ่งที่ต้องการทำจากรายการ "option" ส่วนช่องอื่นเป็นช่องเสริมที่ระบุไว้ว่าใช้กับรายการไหน
function toChoiceCommand(json) {
  const subs = (json.options || []).filter((o) => o.type === 1 || o.type === 2);
  if (!subs.length) return json;
  const actions = [];
  for (const o of subs) {
    if (o.type === 1) actions.push({ value: o.name, label: `${o.name} — ${o.description}`, opts: o.options || [] });
    else for (const sc of o.options || []) actions.push({ value: `${o.name}.${sc.name}`, label: `${o.name} ${sc.name} — ${sc.description}`, opts: sc.options || [] });
  }
  if (actions.length > 25) throw new Error(`/${json.name} มีรายการเกิน 25`);
  const merged = new Map();
  for (const a of actions) {
    for (const op of a.opts) {
      let m = merged.get(op.name);
      if (!m) { m = { ...op, required: false, _use: [] }; merged.set(op.name, m); }
      else {
        if (m.type !== op.type) throw new Error(`ตัวเลือก "${op.name}" ชนิดไม่ตรงกันใน /${json.name}`);
        if (op.autocomplete) m.autocomplete = true;
        if (op.channel_types || m.channel_types) m.channel_types = [...new Set([...(m.channel_types || []), ...(op.channel_types || [])])];
        if (op.choices || m.choices) { const all = new Map(); for (const c of [...(m.choices || []), ...(op.choices || [])]) all.set(c.value, c); m.choices = [...all.values()]; }
        for (const k of ['min_value', 'max_value', 'min_length', 'max_length']) {
          if (m[k] === undefined || op[k] === undefined) delete m[k];
          else m[k] = k.startsWith('min') ? Math.min(m[k], op[k]) : Math.max(m[k], op[k]);
        }
      }
      m._use.push(a.value);
    }
  }
  const opts = [...merged.values()].map(({ _use, ...m }) => {
    let desc = m.description;
    if (_use.length < actions.length) {
      const tag = ` (ใช้กับ: ${[...new Set(_use.map((v) => v.split('.').pop()))].join(', ')})`.slice(0, 60);
      desc = desc.slice(0, 100 - tag.length) + tag;
    }
    return { ...m, description: desc.slice(0, 100) };
  });
  return {
    ...json,
    options: [{ type: 3, name: 'option', description: 'ตัวเลือก — เลือกสิ่งที่ต้องการทำ', required: true,
      choices: actions.map((a) => ({ name: a.label.slice(0, 100), value: a.value })) }, ...opts],
  };
}
// ทำให้ handler เดิมที่ใช้ getSubcommand()/getSubcommandGroup() ทำงานต่อได้ โดยอ่านจากตัวเลือก "option"
// กันคำสั่งหลุด "ไม่ตอบสนอง": ถ้าคำสั่งใช้เวลาเกิน ~2.2 วินาที บอทจะกดรับไว้ก่อน (ตอบแบบเห็นคนเดียว) แล้วค่อยส่งผลตามมา
function ackGuard(i, ms = 2200) {
  const timer = setTimeout(() => { if (!i.deferred && !i.replied) i.deferReply({ flags: EPH }).catch(() => {}); }, ms);
  const origReply = i.reply.bind(i); const origDefer = i.deferReply.bind(i);
  i.reply = (opts) => {
    clearTimeout(timer);
    if (i.deferred && !i.replied) { const o = typeof opts === 'string' ? { content: opts } : { ...opts }; delete o.flags; delete o.ephemeral; return i.editReply(o); }
    return origReply(opts);
  };
  i.deferReply = (opts) => { clearTimeout(timer); if (i.deferred || i.replied) return Promise.resolve(); return origDefer(opts); };
  return { clear: () => clearTimeout(timer) };
}
function shimOptions(i) {
  const o = i.options; const act = o.getString('option');
  if (act) { const [a, b] = act.split('.'); o.getSubcommandGroup = () => (b ? a : null); o.getSubcommand = () => (b ?? a); }
  for (const m of ['getString', 'getInteger', 'getNumber', 'getBoolean', 'getUser', 'getChannel', 'getRole', 'getAttachment']) {
    const orig = o[m].bind(o);
    o[m] = (name, required) => {
      const v = orig(name, false);
      if (v === null && required) throw new UErr(`รายการนี้ต้องกรอกช่อง "${name}" ด้วย (ดูช่องเสริมที่ระบุว่า "ใช้กับ" รายการที่เลือก)`);
      return v;
    };
  }
}
async function syncCommands(guild) {
  const g = G(guild.id); const body = [];
  for (const d of COMMANDS) {
    if (d.module && !g.settings.modules[d.module]) continue;
    body.push(toChoiceCommand(d.build(g).toJSON()));
    if (g.settings.aliases && ALIASES[d.name]) body.push(toChoiceCommand(d.build(g).setName(ALIASES[d.name]).toJSON()));
  }
  try { await guild.commands.set(body); }
  catch (e) {
    // ถ้าลงทะเบียนแบบรวมไม่ผ่าน (เช่นมีคำสั่งหนึ่งผิดเงื่อนไขของ Discord) ให้ลงทีละคำสั่ง เพื่อให้คำสั่งที่ถูกต้องยังอัปเดตได้
    console.error(`❌ ลงทะเบียนคำสั่งแบบรวมไม่สำเร็จ (${guild.name}):`, e.message, JSON.stringify(e.rawError?.errors ?? '').slice(0, 1000));
    const failed = [];
    for (const cmd of body) { try { await guild.commands.create(cmd); } catch (e2) { failed.push(`/${cmd.name}: ${e2.message}`); console.error(`   ✗ /${cmd.name}:`, e2.message); } }
    lastError = { t: Date.now(), where: 'syncCommands', msg: failed.length ? failed.join(' | ').slice(0, 800) : e.message };
  }
}

// ---------- /roll (แผงเมนูที่เห็นคนเดียว: ทอยตามสูตร / มาโคร / เช็คสถิติ) ----------
const MODE_LABEL = { normal: 'ปกติ', adv: 'ได้เปรียบ', dis: 'เสียเปรียบ' };
const textRow = (id, label, style, val, req = true) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label.slice(0, 45)).setStyle(style).setRequired(req);
  if (val !== undefined && val !== null && String(val) !== '') t.setValue(String(val).slice(0, 4000));
  return new ActionRowBuilder().addComponents(t);
};
function rollPanel(g, uid, mode = 'normal') {
  const u = U(g, uid); const char = activeChar(g, uid); const F = g.settings.features; const rs = g.settings.ruleset;
  const e = new EmbedBuilder().setColor(COLOR).setTitle('🎲 แผงทอยเต๋า').setDescription([
    `โหมด: **${MODE_LABEL[mode]}** (มีผลกับสูตรที่มี d20) · ตัวละคร: ${char ? `**${char.name}**` : 'ยังไม่มี'}`,
    '• **ทอยตามสูตร** — กรอกสูตร เช่น `2d6+3`, `1d20+STR`, `4d6kh3`',
    '• **มาโคร** — เลือกจากรายการเพื่อทอยทันที หรือสร้าง/ลบมาโครของคุณ',
    F.stats ? '• **เช็ค / เซฟ** — เลือกสถิติเพื่อทอย d20 + โบนัส' : null,
    '_แผงนี้เห็นคนเดียว แต่ผลการทอยจะโพสต์ในแชทให้ทุกคนเห็น_',
  ].filter(Boolean).join('\n'));
  const rows = [];
  rows.push(new ActionRowBuilder().addComponents(...['normal', 'adv', 'dis'].map((m) => new ButtonBuilder().setCustomId(`rl:mode:${m}`).setLabel(MODE_LABEL[m]).setStyle(m === mode ? ButtonStyle.Success : ButtonStyle.Secondary))));
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`rl:formula:${mode}`).setLabel('ทอยตามสูตร').setEmoji('🎲').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('rl:macroadd').setLabel('สร้างมาโคร').setEmoji('➕').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('rl:macrodel').setLabel('ลบมาโคร').setEmoji('🗑️').setStyle(ButtonStyle.Secondary).setDisabled(!Object.keys(u.macros).length)));
  const macros = Object.values(u.macros).slice(0, 25);
  if (macros.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rl:macro:${mode}`).setPlaceholder('📜 เลือกมาโครเพื่อทอย')
    .addOptions(macros.map((m) => ({ label: m.name.slice(0, 100), value: ikey(m.name).slice(0, 100), description: m.formula.slice(0, 100) })))));
  if (F.stats && char) {
    const opts = rs.stats.map((k) => ({ label: k, value: k, description: `ค่า ${statVal(g, char, k)} (${fmtMod(modOf(g, statVal(g, char, k)))})` }));
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rl:check:${mode}`).setPlaceholder('🎯 เช็คสถิติ (d20 + โบนัส)').addOptions(opts)));
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rl:save:${mode}`).setPlaceholder('🛡️ Saving Throw (d20 + โบนัส)').addOptions(opts)));
  }
  return { embeds: [e], components: rows };
}
async function rollPost(i, g, char, title, formula, mode) {
  const r = rollFx(g, char, applyMode(formula, mode));
  const who = i.member?.displayName ?? i.user.username;
  const e = new EmbedBuilder().setColor(COLOR).setTitle(title).setDescription(`${r.text} = **${r.total}**`)
    .setAuthor({ name: `${who} ทอยเต๋า`, iconURL: i.user.displayAvatarURL() }).setFooter({ text: char ? `${char.name} · ${who}` : who });
  const payload = { content: `🎲 <@${i.user.id}>`, embeds: [e], allowedMentions: { parse: [] } }; // แท็กชื่อผู้ทอยไว้ (ไม่ ping) กันสับสนเวลาหลายคนทอยติดกัน
  await i.deferUpdate();
  try { await i.channel.send(payload); } catch { await i.followUp(payload); }
}
async function rollComponent(i, g, a, b) {
  const uid = i.user.id; const u = U(g, uid); const char = activeChar(g, uid); const mode = b === 'adv' || b === 'dis' ? b : 'normal';
  const S = TextInputStyle.Short;
  if (i.isButton()) {
    if (a === 'mode') return i.update(rollPanel(g, uid, mode));
    if (a === 'formula') return i.showModal(new ModalBuilder().setCustomId(`rm:formula:${mode}`).setTitle(`ทอยตามสูตร (${MODE_LABEL[mode]})`).addComponents(textRow('formula', 'สูตร เช่น 2d6+3, 1d20+STR, 4d6kh3', S, '1d20')));
    if (a === 'macroadd') {
      if (Object.keys(u.macros).length >= 25) throw new UErr('มาโครได้สูงสุด 25 อัน — ลบอันเก่าก่อน');
      return i.showModal(new ModalBuilder().setCustomId('rm:macroadd').setTitle('สร้างมาโคร').addComponents(textRow('name', 'ชื่อมาโคร เช่น ฟันดาบ', S, ''), textRow('formula', 'สูตร เช่น 1d20+STR+PROF', S, '')));
    }
    if (a === 'macrodel') {
      const l = Object.values(u.macros).slice(0, 25); if (!l.length) throw new UErr('ยังไม่มีมาโคร');
      return i.reply({ content: '🗑️ เลือกมาโครที่จะลบ', flags: EPH, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rl:delsel').setPlaceholder('เลือกมาโคร')
        .addOptions(l.map((m) => ({ label: m.name.slice(0, 100), value: ikey(m.name).slice(0, 100), description: m.formula.slice(0, 100) }))))] });
    }
    return undefined;
  }
  if (i.isStringSelectMenu()) {
    const v = i.values[0];
    if (a === 'delsel') { const m = u.macros[v]; delete u.macros[v]; save(); return i.update({ content: `🗑️ ลบมาโคร **${m?.name || v}** แล้ว (เปิด /roll ใหม่เพื่อรีเฟรชแผง)`, components: [] }); }
    if (a === 'macro') { const m = u.macros[v]; if (!m) throw new UErr('ไม่พบมาโครนี้'); return rollPost(i, g, char, `📜 ${m.name}`, m.formula, mode); }
    if (a === 'check' || a === 'save') {
      if (!char) throw new UErr('ยังไม่มีตัวละคร ใช้ /character (option: create) ก่อน');
      const key = statKey(g, v); if (!key) throw new UErr('ไม่พบสถิตินี้');
      return rollPost(i, g, char, a === 'check' ? `🎯 เช็ค ${key}` : `🛡️ Saving Throw ${key}`, `1d20+${key}`, mode);
    }
  }
  return undefined;
}
async function rollModal(i, g, a, b) {
  const uid = i.user.id; const u = U(g, uid); const char = activeChar(g, uid);
  if (a === 'formula') return rollPost(i, g, char, '🎲 ทอยเต๋า', i.fields.getTextInputValue('formula'), b === 'adv' || b === 'dis' ? b : 'normal');
  if (a === 'macroadd') {
    const name = i.fields.getTextInputValue('name').trim().slice(0, 30); const formula = i.fields.getTextInputValue('formula').replace(/\s+/g, '');
    if (!name) throw new UErr('ใส่ชื่อมาโคร');
    evalFormula(formula, { g, char: char || { stats: {}, level: 1 } });
    if (!u.macros[ikey(name)] && Object.keys(u.macros).length >= 25) throw new UErr('มาโครได้สูงสุด 25 อัน');
    u.macros[ikey(name)] = { name, formula }; save();
    return i.isFromMessage() ? i.update(rollPanel(g, uid)) : i.reply({ ...rollPanel(g, uid), flags: EPH });
  }
  return undefined;
}
COMMANDS.push({
  name: 'roll', module: 'roll',
  build() { return new SlashCommandBuilder().setName('roll').setDescription('เปิดแผงทอยเต๋า: ทอยตามสูตร / มาโคร / เช็คสถิติ (เห็นคนเดียว)'); },
  async run(i, g) { return i.reply({ ...rollPanel(g, i.user.id), flags: EPH }); },
});

// ---------- /character ----------
function editPanel(g, kind, ent) {
  const F = g.settings.features; const rs = g.settings.ruleset; const opts = [];
  opts.push({ label: 'ข้อมูลพื้นฐาน', value: 'basic', description: F.bio ? 'แก้ชื่อ และประวัติ/คำอธิบาย' : 'แก้ชื่อ' });
  opts.push({ label: 'รูปภาพ', value: 'image', description: 'วิธีเปลี่ยนรูปโปรไฟล์ (อัปโหลดจากเครื่อง)' });
  if (F.hp) opts.push({ label: 'HP', value: 'hp', description: 'เลือดปัจจุบันและเลือดสูงสุด' });
  if (F.stats) opts.push({ label: 'ค่าสถานะ', value: 'stats', description: rs.stats.join(', ').slice(0, 90) });
  if (kind === 'c' && (F.money || F.level)) opts.push({ label: [F.money && 'เงิน', F.level && 'เลเวล/EXP'].filter(Boolean).join(' / '), value: 'wallet', description: 'ปรับเงิน เลเวล และ EXP' });
  opts.push({ label: 'รูปแบบข้อความ', value: 'style', description: 'ปกติ / บล็อคโค้ด / อ้างอิง / ตัวเอียง (ตอนพูดผ่าน Auto Say/Say)' });
  opts.push({ label: ent.hideHeader ? 'เปิดกล่องสรุป HP/สถานะ' : 'ปิดกล่องสรุป HP/สถานะ', value: 'header', description: 'ซ่อน/แสดงกล่อง [ HP | สถานะ | 🎲 ] บนข้อความที่พูด' });
  opts.push({ label: 'ข้อมูลอื่น ๆ', value: 'fields', description: 'ช่องที่ตั้งเอง เช่น อาชีพ เผ่า อายุ' });
  const menu = new StringSelectMenuBuilder().setCustomId(`ee:${kind}:${ent.id}`).setPlaceholder('เลือกหมวดที่ต้องการแก้').addOptions(opts);
  const e = new EmbedBuilder().setColor(kind === 'c' ? COLOR : 0xf59e0b).setTitle(`✏️ แก้ไข: ${ent.name}`)
    .setDescription(opts.map((o) => `**${o.label}** — ${o.description}`).join('\n') + '\n\n💡 ช่องตัวเลขใส่ `+5` หรือ `-3` เพื่อบวก/ลบจากค่าเดิมได้');
  return { embeds: [e], components: [new ActionRowBuilder().addComponents(menu)], flags: EPH };
}
function buildModal(g, kind, cat, ent) {
  const F = g.settings.features; const rs = g.settings.ruleset;
  const m = new ModalBuilder().setCustomId(`em:${kind}:${cat}:${ent.id}`);
  const S = TextInputStyle.Short; const P = TextInputStyle.Paragraph;
  const inp = (id, label, style, val, req) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label.slice(0, 45)).setStyle(style).setRequired(!!req);
    if (val !== undefined && val !== null && String(val) !== '') t.setValue(String(val).slice(0, 4000));
    return new ActionRowBuilder().addComponents(t);
  };
  if (cat === 'basic') { m.setTitle('ข้อมูลพื้นฐาน').addComponents(inp('name', 'ชื่อ', S, ent.name, true)); if (F.bio) m.addComponents(inp('bio', 'ประวัติ / คำอธิบาย', P, ent.bio, false)); }
  else if (cat === 'hp') m.setTitle('HP').addComponents(inp('hp', 'HP ปัจจุบัน (+5 / -3 ได้)', S, ent.hp, true), inp('maxhp', 'HP สูงสุด', S, ent.maxhp, true));
  else if (cat === 'stats') m.setTitle('ค่าสถานะ').addComponents(inp('stats', `บรรทัดละ 1 ค่า เช่น ${rs.stats[0]}=10`, P, rs.stats.map((k) => `${k}=${statVal(g, ent, k)}`).join('\n'), true));
  else if (cat === 'wallet') {
    m.setTitle('เงิน / เลเวล / EXP');
    if (F.money) m.addComponents(inp('gold', `เงิน (${rs.currency})`, S, ent.gold, true));
    if (F.level) m.addComponents(inp('level', 'เลเวล', S, ent.level, true), inp('xp', 'EXP', S, ent.xp, true));
  } else if (cat === 'fields') m.setTitle('ข้อมูลอื่น ๆ').addComponents(inp('fields', 'บรรทัดละ 1 ช่อง รูปแบบ ชื่อ: ค่า', P, Object.entries(ent.fields).map(([k, v]) => `${k}: ${v}`).join('\n'), false));
  else return null;
  return m;
}
function resolveEnt(i, g, kind, id) {
  if (kind === 'c') { const c = g.users[i.user.id]?.chars[id]; if (!c) throw new UErr('ไม่พบตัวละครนี้ (อาจถูกลบแล้ว)'); c.effects ||= []; return c; }
  if (!isDM(i.member, g)) throw new UErr(DMONLY);
  const n = g.npcs[id]; if (!n) throw new UErr('ไม่พบ NPC นี้ (อาจถูกลบแล้ว)'); n.effects ||= []; return n;
}
async function editSelect(i, g, kind, id) {
  const ent = resolveEnt(i, g, kind, id); const cat = i.values[0];
  if (kind === 'c' && !g.settings.playerEdit && !isDM(i.member, g)) throw new UErr('เซิร์ฟเวอร์นี้ให้ DM เป็นผู้แก้ชีทเท่านั้น');
  if (cat === 'header') { ent.hideHeader = !ent.hideHeader; save(); return i.reply({ content: ent.hideHeader ? `🙈 ปิดกล่องสรุป HP/สถานะบนข้อความของ **${ent.name}** แล้ว` : `👁️ เปิดกล่องสรุป HP/สถานะบนข้อความของ **${ent.name}** แล้ว`, flags: EPH }); }
  if (cat === 'style') {
    const menu = new StringSelectMenuBuilder().setCustomId(`es:${kind}:${ent.id}`).setPlaceholder('เลือกรูปแบบข้อความ').addOptions([
      { label: 'ปกติ', value: 'normal', description: 'ข้อความธรรมดา', default: !ent.style },
      { label: 'บล็อคโค้ด', value: 'code', description: 'ใส่ข้อความในกล่องโค้ด (เหมาะกับ NPC บางตัว)', default: ent.style === 'code' },
      { label: 'อ้างอิง', value: 'quote', description: 'ขึ้นต้นบรรทัดด้วย > แบบคำพูด', default: ent.style === 'quote' },
      { label: 'ตัวเอียง', value: 'italic', description: 'ข้อความตัวเอียง', default: ent.style === 'italic' }]);
    return i.reply({ content: `🎨 รูปแบบข้อความของ **${ent.name}**`, components: [new ActionRowBuilder().addComponents(menu)], flags: EPH });
  }
  if (cat === 'image') return i.reply({ content: kind === 'c' ? '🖼️ เปลี่ยนรูปด้วยคำสั่ง `/character image` แล้วกดแนบรูปจากเครื่อง (รองรับมือถือ/แท็บเล็ต)' : `🖼️ เปลี่ยนรูปด้วย \`/npc edit npc:${ent.name}\` แล้วกดแนบรูปในช่อง image`, flags: EPH });
  const modal = buildModal(g, kind, cat, ent); if (!modal) throw new UErr('ไม่รู้จักหมวดนี้');
  return i.showModal(modal);
}
async function editModal(i, g, kind, cat, id) {
  const ent = resolveEnt(i, g, kind, id); const F = g.settings.features; const isNpc = kind === 'n';
  if (kind === 'c' && !g.settings.playerEdit && !isDM(i.member, g)) throw new UErr('เซิร์ฟเวอร์นี้ให้ DM เป็นผู้แก้ชีทเท่านั้น');
  const v = (k) => { try { return i.fields.getTextInputValue(k); } catch { return null; } };
  if (cat === 'basic') {
    const n = v('name'); if (n && n.trim()) ent.name = n.trim().slice(0, 50);
    if (F.bio && v('bio') !== null) ent.bio = v('bio').trim().slice(0, 1000);
  } else if (cat === 'hp') {
    if (v('maxhp')?.trim()) editEnt(g, ent, 'maxhp', v('maxhp'), isNpc);
    if (v('hp')?.trim()) editEnt(g, ent, 'hp', v('hp'), isNpc);
  } else if (cat === 'stats') {
    for (const m of String(v('stats')).matchAll(/([^\s,=:]+)\s*[=:]?\s*(\d+)/g)) { const k = statKey(g, m[1]); if (k) ent.stats[k] = clamp(+m[2], 0, 999); }
  } else if (cat === 'wallet') {
    for (const f of ['gold', 'level', 'xp']) if (v(f)?.trim()) editEnt(g, ent, f, v(f), false);
  } else if (cat === 'fields') {
    const out = {};
    for (const line of String(v('fields') || '').split('\n')) { const m = line.match(/^\s*([^:：]+)[:：]\s*(.*)$/); if (m && m[2].trim()) out[m[1].trim().slice(0, 30)] = m[2].trim().slice(0, 200); }
    if (Object.keys(out).length > 15) throw new UErr('ข้อมูลเพิ่มเติมได้สูงสุด 15 ช่อง');
    ent.fields = out;
  }
  save();
  return i.reply({ content: '✅ บันทึกแล้ว', embeds: [await entEmbed(g, ent, kind)], flags: EPH });
}

async function styleSelect(i, g, kind, id) {
  const ent = resolveEnt(i, g, kind, id); const v = i.values[0];
  ent.style = v === 'normal' ? '' : v; save();
  return i.update({ content: `✅ ตั้งรูปแบบข้อความของ **${ent.name}** เป็น ${{ normal: 'ปกติ', code: 'บล็อคโค้ด', quote: 'อ้างอิง', italic: 'ตัวเอียง' }[v]} แล้ว`, components: [] });
}
COMMANDS.push({
  name: 'character', module: 'character',
  build(g) {
    const F = g.settings.features;
    const b = new SlashCommandBuilder().setName('character').setDescription('ตัวละครของคุณ')
      .addSubcommand((s) => {
        s.setName('create').setDescription('สร้างตัวละครใหม่ (และเลือกใช้ทันที)')
          .addStringOption((o) => o.setName('name').setDescription('ชื่อตัวละคร').setRequired(true).setMaxLength(50))
          .addAttachmentOption((o) => o.setName('image').setDescription('รูปตัวละคร — กดแนบจากเครื่องได้เลย'));
        if (F.bio) s.addStringOption((o) => o.setName('bio').setDescription('ประวัติ/คำอธิบายตัวละคร').setMaxLength(1000));
        if (F.stats) s.addStringOption((o) => o.setName('stats').setDescription('สถิติเริ่มต้น เช่น STR=16 DEX=12'));
        return s;
      })
      .addSubcommand((s) => s.setName('view').setDescription('ดูชีทตัวละคร').addUserOption((o) => o.setName('user').setDescription('ดูของผู้เล่นคนอื่น')))
      .addSubcommand((s) => s.setName('list').setDescription('ดูตัวละครทั้งหมดของคุณ'))
      .addSubcommand((s) => s.setName('switch').setDescription('สลับตัวละครที่ใช้อยู่')
        .addStringOption((o) => o.setName('character').setDescription('ชื่อตัวละคร').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('edit').setDescription('แก้ไขชีท — เลือกหมวดจากรายการ (ชื่อ HP ค่าสถานะ ฯลฯ)'))
      .addSubcommand((s) => s.setName('image').setDescription('เปลี่ยนรูปตัวละคร — อัปโหลดจากเครื่อง')
        .addAttachmentOption((o) => o.setName('image').setDescription('รูปที่ต้องการใช้').setRequired(true)))
      .addSubcommand((s) => s.setName('delete').setDescription('ลบตัวละคร')
        .addStringOption((o) => o.setName('character').setDescription('ชื่อตัวละคร').setRequired(true).setAutocomplete(true))
        .addBooleanOption((o) => o.setName('confirm').setDescription('ยืนยันการลบ (เลือก True)').setRequired(true)));
    return b;
  },
  async run(i, g) {
    const sub = i.options.getSubcommand(); const u = U(g, i.user.id);
    if (sub === 'create') {
      await i.deferReply();
      const name = i.options.getString('name', true).trim();
      if (Object.keys(u.chars).length >= g.settings.maxChars) throw new UErr(`สร้างได้สูงสุด ${g.settings.maxChars} ตัว`);
      if (findChar(u, name)) throw new UErr('คุณมีตัวละครชื่อนี้แล้ว');
      const c = newChar(g, name, i.options.getString('stats'));
      const bio = i.options.getString('bio'); if (bio && g.settings.features.bio) c.bio = bio.trim();
      const att = i.options.getAttachment('image'); if (att) c.avatarRef = await storeImage(i, g, att);
      u.chars[c.id] = c; u.active = c.id; save();
      return i.editReply({ content: `✨ สร้างและเลือกใช้ **${c.name}** แล้ว — แก้ข้อมูลได้ด้วย \`/character edit\``, embeds: [await entEmbed(g, c, 'c')] });
    }
    if (sub === 'view') {
      const t = i.options.getUser('user') || i.user; const c = activeChar(g, t.id);
      if (!c) throw new UErr(t.id === i.user.id ? 'ยังไม่มีตัวละคร ใช้ /character create' : 'ผู้เล่นคนนี้ยังไม่มีตัวละคร');
      await i.deferReply(); return i.editReply({ embeds: [await entEmbed(g, c, 'c')] });
    }
    if (sub === 'list') {
      const l = Object.values(u.chars);
      return reply(i, l.length ? l.map((c) => `${c.id === u.active ? '▶️' : '▫️'} **${c.name}**${g.settings.features.level ? ` (Lv ${c.level})` : ''}`).join('\n') : 'ยังไม่มีตัวละคร');
    }
    if (sub === 'switch') {
      const c = findChar(u, i.options.getString('character', true)); if (!c) throw new UErr('ไม่พบตัวละครนี้');
      u.active = c.id; save(); return reply(i, `🔄 ตอนนี้ใช้ **${c.name}** แล้ว`);
    }
    if (sub === 'edit') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      if (!g.settings.playerEdit && !isDM(i.member, g)) throw new UErr('เซิร์ฟเวอร์นี้ให้ DM เป็นผู้แก้ชีทเท่านั้น');
      return i.reply(editPanel(g, 'c', c));
    }
    if (sub === 'image') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      if (!g.settings.playerEdit && !isDM(i.member, g)) throw new UErr('เซิร์ฟเวอร์นี้ให้ DM เป็นผู้แก้ชีทเท่านั้น');
      await i.deferReply({ flags: EPH });
      c.avatarRef = await storeImage(i, g, i.options.getAttachment('image', true)); c.avatar = ''; save();
      return i.editReply({ content: `🖼️ เปลี่ยนรูปของ **${c.name}** แล้ว`, embeds: [await entEmbed(g, c, 'c')] });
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
  name: 'inventory', module: 'inventory',
  build(g) {
    const b = new SlashCommandBuilder().setName('inventory').setDescription('กระเป๋าและไอเท็ม')
      .addSubcommand((s) => s.setName('view').setDescription('ดูกระเป๋า').addUserOption((o) => o.setName('user').setDescription('ดูของผู้เล่นอื่น')))
      .addSubcommand((s) => s.setName('use').setDescription('ใช้ไอเท็ม')
        .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('give').setDescription('ให้ไอเท็มผู้เล่นอื่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
        .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)))
      .addSubcommand((s) => s.setName('drop').setDescription('ทิ้งไอเท็ม')
        .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)));
    if (g.settings.features.money) {
      b.addSubcommand((s) => s.setName('pay').setDescription('โอนเงินให้ผู้เล่นอื่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('จำนวนเงิน').setRequired(true).setMinValue(1)));
    }
    return b;
  },
  async run(i, g) {
    const sub = i.options.getSubcommand(); const F = g.settings.features; const rs = g.settings.ruleset;
    if (sub === 'view') {
      const t = i.options.getUser('user') || i.user; const c = activeChar(g, t.id);
      if (!c) throw new UErr('ไม่พบตัวละคร');
      const l = Object.entries(c.inv).map(([k, x]) => `• **${x.name}** ×${x.qty}${g.items[k]?.desc ? ` — ${g.items[k].desc}` : ''}`);
      return i.reply({ embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`🎒 กระเป๋าของ ${c.name}`).setDescription(`${F.money ? `🪙 ${c.gold} ${rs.currency}\n` : ''}${l.join('\n') || 'ว่าง'}`.slice(0, 4000))] });
    }
    const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
    if (sub === 'use') {
      const name = i.options.getString('item', true); const e = c.inv[ikey(name)];
      if (!e) throw new UErr('คุณไม่มีไอเท็มนี้');
      const def = g.items[ikey(name)]; invTake(c, name, 1); let extra = '';
      if (def?.heal && F.hp) { const r = evalFormula(def.heal, { g, char: c }); const before = c.hp; c.hp = Math.min(c.maxhp, c.hp + r.total); extra = `\n💚 ฟื้นฟู ${r.text} = **${r.total}** (HP ${before} → ${c.hp}/${c.maxhp})`; }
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
      if (!F.money) throw new UErr('ระบบเงินถูกปิดอยู่');
      const n = i.options.getInteger('amount', true);
      if (c.gold < n) throw new UErr('เงินไม่พอ'); c.gold -= n; tc.gold += n; save();
      return i.reply({ content: `🪙 **${c.name}** โอน ${n} ${rs.currency} ให้ **${tc.name}**`, allowedMentions: { parse: [] } });
    }
  },
});

// ---------- /status ----------
COMMANDS.push({
  name: 'status', module: 'status',
  build() {
    return new SlashCommandBuilder().setName('status').setDescription('สถานะผิดปกติ/เอฟเฟกต์ของตัวละคร')
      .addSubcommand((s) => s.setName('list').setDescription('ดูสถานะที่ติดอยู่')
        .addUserOption((o) => o.setName('user').setDescription('ดูของผู้เล่นคนอื่น')))
      .addSubcommand((s) => s.setName('add').setDescription('(DM) ใส่สถานะให้ตัวละครของผู้เล่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้เล่น (ใช้ตัวละครที่เลือกอยู่)').setRequired(true))
        .addStringOption((o) => o.setName('name').setDescription('ชื่อสถานะ เช่น พิษ บาดเจ็บ อ่อนแรง').setRequired(true).setMaxLength(30).setAutocomplete(true))
        .addIntegerOption(modInt).addIntegerOption(turnsInt)
        .addStringOption((o) => o.setName('detail').setDescription('คำอธิบายสถานะ').setMaxLength(200)))
      .addSubcommand((s) => s.setName('remove').setDescription('(DM) ลบสถานะเฉพาะรายการ')
        .addUserOption((o) => o.setName('user').setDescription('ผู้เล่น').setRequired(true))
        .addStringOption((o) => o.setName('effect').setDescription('สถานะที่จะลบ').setRequired(true).setAutocomplete(true)))
      .addSubcommand((s) => s.setName('clear').setDescription('(DM) ล้างสถานะทั้งหมดของตัวละคร')
        .addUserOption((o) => o.setName('user').setDescription('ผู้เล่น').setRequired(true)))
      .addSubcommand((s) => s.setName('define').setDescription('(DM) บันทึกสถานะสำเร็จรูปไว้ใช้ซ้ำ')
        .addStringOption((o) => o.setName('name').setDescription('ชื่อสถานะ').setRequired(true).setMaxLength(30))
        .addIntegerOption(modInt).addIntegerOption(turnsInt)
        .addStringOption((o) => o.setName('detail').setDescription('คำอธิบายสถานะ').setMaxLength(200)));
  },
  async run(i, g) {
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const t = i.options.getUser('user') || i.user; const c = activeChar(g, t.id); if (!c) throw new UErr('ไม่พบตัวละคร');
      const l = (c.effects || []).map((x) => `• **${x.name}**${x.turns != null ? ` (เหลือ ${x.turns} เทิร์น)` : ''}${x.mod ? ` — ${fmtMod(x.mod)} 🎲` : ''}${x.desc ? `\n　${x.desc}` : ''}`);
      return i.reply({ embeds: [new EmbedBuilder().setColor(0xdc2626).setTitle(`🩸 สถานะของ ${c.name}`).setDescription((l.join('\n') || 'ไม่มีสถานะติดอยู่') + (headerOf(g, c) ? `\n\n${headerOf(g, c)}` : ''))] });
    }
    if (!isDM(i.member, g)) throw new UErr(DMONLY);
    if (sub === 'define') {
      const name = i.options.getString('name', true).replace(/`/g, '').trim();
      g.effects[ikey(name)] = { name, mod: i.options.getInteger('mod') ?? 0, turns: i.options.getInteger('turns'), desc: i.options.getString('detail') || '' };
      logA(g, i, `บันทึกสถานะสำเร็จรูป ${name}`); return reply(i, `✅ บันทึกสถานะ **${name}** แล้ว — ใช้ได้ด้วย /status add`);
    }
    const t = i.options.getUser('user', true); const c = activeChar(g, t.id); if (!c) throw new UErr('ผู้เล่นคนนี้ยังไม่มีตัวละคร');
    c.effects ||= [];
    const post = (text) => i.reply({ content: `${text}\n${headerOf(g, c)}`.trim(), allowedMentions: { parse: [] } });
    if (sub === 'add') {
      const e = addEffect(g, c, i.options.getString('name', true), i.options.getInteger('mod'), i.options.getInteger('turns'), i.options.getString('detail'));
      save(); logA(g, i, `ใส่สถานะ ${e.name} ให้ ${c.name}`);
      return post(`🩸 **${c.name}** (<@${t.id}>) ติดสถานะ **${e.name}**${e.mod ? ` ${fmtMod(e.mod)} 🎲` : ''}${e.turns != null ? ` · ${e.turns} เทิร์น` : ''}${e.desc ? `\n_${e.desc}_` : ''}`);
    }
    if (sub === 'remove') {
      const e = removeEffect(c, i.options.getString('effect', true)); if (!e) throw new UErr('ไม่พบสถานะนี้ในตัวละคร');
      save(); logA(g, i, `ลบสถานะ ${e.name} ของ ${c.name}`); return post(`💚 **${c.name}** หายจากสถานะ **${e.name}**`);
    }
    if (sub === 'clear') { c.effects = []; save(); logA(g, i, `ล้างสถานะของ ${c.name}`); return post(`✨ ล้างสถานะทั้งหมดของ **${c.name}** แล้ว`); }
  },
});

// ---------- /combat ----------
const atkCfg = (g, e) => { const ent = entOfE(g, e); if (!ent) return {}; ent.atk ||= {}; return ent.atk; };
const parseMode = (t) => (/adv|ได้เปรียบ/i.test(t || '') ? 'adv' : /dis|เสียเปรียบ/i.test(t || '') ? 'dis' : 'normal');
function performAttack(g, cb, atk, tgt, o = {}) {
  const rs = g.settings.ruleset; const char = atk.kind === 'enemy' ? null : entOfE(g, atk);
  if (entryHp(g, atk) <= 0) throw new UErr('ผู้โจมตีล้มอยู่ โจมตีไม่ได้');
  const mode = o.mode; let bonus = o.bonus || 0; let label = ''; const fxNote = [];
  if (char && g.settings.features.stats) {
    const k = statKey(g, o.stat || rs.stats[0]);
    if (k) { bonus += modOf(g, statVal(g, char, k)); label = k; }
  }
  if (char && o.proficient) bonus += profBonus(char.level ?? 1);
  if (char) { const m = effMod(char, g); if (m) { bonus += m; fxNote.push(`เอฟเฟกต์ ${fmtMod(m)} 🎲`); } }
  const rolls = [rnd(20)]; if (mode === 'adv' || mode === 'dis') rolls.push(rnd(20));
  const nat = mode === 'adv' ? Math.max(...rolls) : mode === 'dis' ? Math.min(...rolls) : rolls[0];
  const total = nat + bonus; const ac = entryAc(g, tgt); const hit = nat === 20 || (nat !== 1 && total >= ac);
  let desc = `🎲 d20 [${rolls.join(', ')}]${rolls.length > 1 ? ` → ${nat}` : ''}${bonus ? ` ${fmtMod(bonus)}` : ''}${fxNote.length ? ` (${fxNote.join(', ')})` : ''} = **${total}** vs AC ${ac}\n`;
  if (hit) {
    const f = String(o.damage || '1d6').replace(/\s+/g, '');
    const r = evalFormula(f, { g, char }); let dmg = r.total; let txt = r.text;
    const crit = nat === 20 && g.settings.crit;
    if (crit) { const r2 = evalFormula(f, { g, char }); dmg += r2.total; txt += ` + ${r2.text}`; }
    dmg = Math.max(0, dmg); applyDamage(g, tgt, dmg);
    const left = entryHp(g, tgt);
    desc += `${crit ? '💥 **คริติคอล!** ' : '✅ โดน! '}ดาเมจ ${txt} = **${dmg}**\n${tgt.name}: HP ${left}/${entryMax(g, tgt)}${left <= 0 ? ' 💀 ล้มแล้ว' : ''}`;
  } else desc += nat === 1 ? '💨 พลาดอย่างเลวร้าย (nat 1)' : '❌ พลาด';
  return new EmbedBuilder().setColor(hit ? 0xef4444 : 0x6b7280).setTitle(`⚔️ ${atk.name} โจมตี ${tgt.name}${label ? ` (${label})` : ''}`).setDescription(desc);
}
function advanceTurn(g, cb) {
  if (!cb.order.some((e) => entryHp(g, e) > 0)) throw new UErr('ไม่มีใครเหลือให้สู้แล้ว (DM ใช้ /combat option: end)');
  const cur = cb.order.find((e) => e.id === cb.cur); const notes = [];
  if (cur && g.settings.modules.status) {
    const ent = entOfE(g, cur);
    if (ent?.effects?.length) { const gone = tickEffects(ent); if (gone.length) notes.push(`✨ ${cur.name}: ${gone.join(', ')} หมดผลแล้ว`); }
  }
  let idx = cur ? cb.order.indexOf(cur) : -1;
  for (let k = 0; k < cb.order.length; k++) {
    const prev = idx; idx = (idx + 1) % cb.order.length;
    if (prev !== -1 && idx <= prev) cb.round++;
    if (entryHp(g, cb.order[idx]) > 0) break;
  }
  const now = cb.order[idx]; cb.cur = now.id; save();
  return { now, note: notes.length ? `\n${notes.join('\n')}` : '' };
}
// ข้อความเทิร์น: มีเมนูเลือกเป้าหมายเพื่อโจมตี + ปุ่ม จบเทิร์น / ตั้งค่าโจมตี / กระดาน (กดได้เฉพาะเจ้าของเทิร์นหรือ DM)
function turnPayload(g, cb, e, note = '') {
  const cfg = atkCfg(g, e); const rs = g.settings.ruleset; const rows = [];
  const targets = cb.order.filter((x) => x.id !== e.id && entryHp(g, x) > 0).slice(0, 25);
  if (targets.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`cb:atk:${e.id}`).setPlaceholder('⚔️ โจมตี — เลือกเป้าหมาย')
    .addOptions(targets.map((x) => ({ label: x.name.slice(0, 100), value: x.id, description: `HP ${entryHp(g, x)}/${entryMax(g, x)} · AC ${entryAc(g, x)}` })))));
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`cb:end:${e.id}`).setLabel('จบเทิร์น').setEmoji('⏭️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`cb:cfg:${e.id}`).setLabel('ตั้งค่าโจมตี').setEmoji('⚙️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`cb:board:${e.id}`).setLabel('กระดาน').setEmoji('📋').setStyle(ButtonStyle.Secondary)));
  return {
    content: `🔔 รอบ ${cb.round} — เทิร์นของ **${e.name}**${e.kind === 'pc' ? ` (<@${e.userId}>)` : ''}${note}\n-# โจมตีด้วย ${g.settings.features.stats ? (cfg.stat || rs.stats[0]) : 'ไม่ใช้สถิติ'} · ดาเมจ ${cfg.damage || '1d6'} · โหมด ${MODE_LABEL[cfg.mode || 'normal']} (ปรับที่ปุ่ม ⚙️)`,
    embeds: [boardEmbed(g, cb)], components: rows,
  };
}
async function combatComponent(i, g, a, b) {
  const cb = g.combats[i.channelId]; if (!cb) throw new UErr('การต่อสู้นี้จบไปแล้ว');
  const e = cb.order.find((x) => x.id === b); if (!e) throw new UErr('ไม่พบผู้เข้าร่วมคนนี้แล้ว');
  if (a === 'board') return i.reply({ embeds: [boardEmbed(g, cb)], flags: EPH });
  if (cb.cur !== e.id) throw new UErr('เทิร์นนี้จบไปแล้ว — ใช้ปุ่มจากข้อความเทิร์นล่าสุด');
  if (!(e.kind === 'pc' && e.userId === i.user.id) && !isDM(i.member, g)) throw new UErr('ยังไม่ถึงเทิร์นของคุณ (ปุ่มนี้ใช้ได้เฉพาะเจ้าของเทิร์นหรือ DM)');
  const cfg = atkCfg(g, e); const rs = g.settings.ruleset;
  if (i.isModalSubmit()) {
    if (a !== 'cfgm') return undefined;
    if (g.settings.features.stats) { const k = statKey(g, i.fields.getTextInputValue('stat')); if (!k) throw new UErr(`ไม่มีสถิตินี้ (มี: ${rs.stats.join(', ')})`); cfg.stat = k; }
    const dmg = i.fields.getTextInputValue('damage').replace(/\s+/g, '') || '1d6';
    evalFormula(dmg, { g, char: e.kind === 'enemy' ? null : entOfE(g, e) || null });
    cfg.damage = dmg; cfg.mode = parseMode(i.fields.getTextInputValue('mode')); save();
    return i.reply({ content: `✅ บันทึกการตั้งค่าโจมตีของ **${e.name}** แล้ว (${cfg.stat || '-'} · ${cfg.damage} · ${MODE_LABEL[cfg.mode]})`, flags: EPH });
  }
  if (a === 'cfg') {
    const S = TextInputStyle.Short; const m = new ModalBuilder().setCustomId(`cb:cfgm:${e.id}`).setTitle(`ตั้งค่าโจมตีของ ${e.name}`.slice(0, 45));
    if (g.settings.features.stats) m.addComponents(textRow('stat', `สถิติที่ใช้โจมตี (${rs.stats.join('/')})`, S, cfg.stat || rs.stats[0]));
    m.addComponents(textRow('damage', 'สูตรดาเมจ เช่น 1d8+STR', S, cfg.damage || '1d6'), textRow('mode', 'โหมด: ปกติ / adv / dis', S, cfg.mode || 'ปกติ', false));
    return i.showModal(m);
  }
  if (a === 'end') {
    const { now, note } = advanceTurn(g, cb);
    await i.update({ components: [] });
    return i.followUp(turnPayload(g, cb, now, note));
  }
  if (a === 'atk') {
    const tgt = cb.order.find((x) => x.id === i.values[0]); if (!tgt) throw new UErr('ไม่พบเป้าหมายนี้แล้ว');
    const embed = performAttack(g, cb, e, tgt, { stat: cfg.stat, damage: cfg.damage, mode: cfg.mode }); save();
    await i.update(turnPayload(g, cb, e));
    return i.followUp({ content: `⚔️ <@${i.user.id}>`, embeds: [embed], allowedMentions: { parse: [] } });
  }
  return undefined;
}
COMMANDS.push({
  name: 'combat', module: 'combat',
  build(g) {
    const atk = (s) => {
      s.setName('attack').setDescription('โจมตีเป้าหมาย (หรือใช้เมนู/ปุ่มบนข้อความเทิร์นที่ง่ายกว่า)')
        .addStringOption((o) => o.setName('target').setDescription('ชื่อเป้าหมาย').setRequired(true).setAutocomplete(true));
      if (g.settings.features.stats) s.addStringOption((o) => o.setName('stat').setDescription('สถิติที่ใช้โจมตี (ค่าเริ่มต้น: สถิติแรก)').setAutocomplete(true));
      s.addStringOption((o) => o.setName('damage').setDescription('สูตรดาเมจ เช่น 1d8+STR (ค่าเริ่มต้น 1d6)'))
        .addStringOption(modeOpt)
        .addBooleanOption((o) => o.setName('proficient').setDescription('บวกโบนัสความชำนาญ'))
        .addIntegerOption((o) => o.setName('bonus').setDescription('โบนัสโจมตีเพิ่มเติม'))
        .addStringOption((o) => o.setName('attacker').setDescription('(เฉพาะ DM) ชื่อศัตรู/NPC ที่โจมตี').setAutocomplete(true));
      return s;
    };
    return new SlashCommandBuilder().setName('combat').setDescription('การต่อสู้แบบเทิร์น (ต่อ 1 ช่อง) — ถึงเทิร์นใครคนนั้นกดปุ่มได้เลย')
      .addSubcommand((s) => s.setName('start').setDescription('DM เริ่มการต่อสู้ในช่องนี้'))
      .addSubcommand((s) => s.setName('join').setDescription('เข้าร่วมด้วยตัวละครที่ใช้อยู่ (ทอย initiative)'))
      .addSubcommand(atk)
      .addSubcommand((s) => s.setName('next').setDescription('เริ่มเทิร์นถัดไป (ข้อความเทิร์นมีปุ่มจบเทิร์นอยู่แล้ว)'))
      .addSubcommand((s) => s.setName('board').setDescription('ดูกระดานการต่อสู้'))
      .addSubcommand((s) => s.setName('end').setDescription('DM จบการต่อสู้'));
  },
  async run(i, g) {
    const sub = i.options.getSubcommand(); const ch = i.channelId; const dm = isDM(i.member, g); const rs = g.settings.ruleset;
    if (sub === 'start') {
      if (!dm) throw new UErr(DMONLY);
      if (g.combats[ch]) throw new UErr('ช่องนี้กำลังสู้อยู่แล้ว (จบด้วย /combat option: end)');
      g.combats[ch] = { order: [], cur: null, round: 1 }; save();
      return i.reply({ content: '⚔️ **เริ่มการต่อสู้!** ผู้เล่นใช้ `/combat` option `join` — DM ใช้ `/dm` option `enemy.add` เพิ่มศัตรู แล้วกด `/combat` option `next` เพื่อเริ่มเทิร์นแรก จากนั้นถึงเทิร์นใครก็กดปุ่มบนข้อความเทิร์นได้เลย', embeds: [boardEmbed(g, g.combats[ch])] });
    }
    const cb = g.combats[ch];
    if (!cb) throw new UErr('ช่องนี้ยังไม่มีการต่อสู้ (DM ใช้ /combat option: start)');
    if (sub === 'board') return i.reply({ embeds: [boardEmbed(g, cb)] });
    if (sub === 'end') { if (!dm) throw new UErr(DMONLY); delete g.combats[ch]; save(); return i.reply('🏁 จบการต่อสู้แล้ว'); }
    if (sub === 'join') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      if (cb.order.some((e) => e.kind === 'pc' && e.charId === c.id)) throw new UErr('ตัวละครนี้เข้าร่วมแล้ว');
      const k = statKey(g, rs.initStat); const r = rollFx(g, c, `1d20${k && g.settings.features.stats ? '+' + k : ''}`);
      cb.order.push({ id: newId(), kind: 'pc', name: c.name, init: r.total, userId: i.user.id, charId: c.id }); sortOrder(cb); save();
      return i.reply(`🎲 **${c.name}** เข้าสู่การต่อสู้ — initiative ${r.text} = **${r.total}**`);
    }
    if (sub === 'next') {
      if (!cb.order.length) throw new UErr('ยังไม่มีผู้เข้าร่วม');
      const cur = cb.order.find((e) => e.id === cb.cur);
      if (cur && !dm && !(cur.kind === 'pc' && cur.userId === i.user.id)) throw new UErr('เฉพาะเจ้าของเทิร์นหรือ DM เท่านั้น');
      const { now, note } = advanceTurn(g, cb);
      return i.reply(turnPayload(g, cb, now, note));
    }
    if (sub === 'attack') {
      const u = U(g, i.user.id); const atkName = i.options.getString('attacker'); let atk;
      if (atkName) {
        if (!dm) throw new UErr('ระบุ attacker ได้เฉพาะ DM');
        atk = findEntry(cb, atkName); if (!atk) throw new UErr('ไม่พบผู้โจมตีนี้');
      } else {
        atk = cb.order.find((e) => e.kind === 'pc' && e.userId === i.user.id && e.charId === u.active);
        if (!atk) throw new UErr('คุณยังไม่ได้เข้าร่วม ใช้ /combat option: join ก่อน');
        if (cb.cur && cb.cur !== atk.id && !dm) throw new UErr('ยังไม่ถึงเทิร์นของคุณ');
      }
      const tgt = findEntry(cb, i.options.getString('target', true)); if (!tgt) throw new UErr('ไม่พบเป้าหมาย (ดูชื่อที่ /combat option: board)');
      const stat = i.options.getString('stat'); const damage = i.options.getString('damage'); const cfg = atkCfg(g, atk);
      if (stat && statKey(g, stat)) cfg.stat = statKey(g, stat);
      if (damage) cfg.damage = damage.replace(/\s+/g, '');
      const embed = performAttack(g, cb, atk, tgt, { stat: stat || cfg.stat, damage: damage || cfg.damage, mode: i.options.getString('mode'), proficient: i.options.getBoolean('proficient'), bonus: i.options.getInteger('bonus') || 0 });
      save(); return i.reply({ embeds: [embed] });
    }
  },
});

// ---------- /npc ----------
COMMANDS.push({
  name: 'npc', module: 'npc',
  build(g) {
    const F = g.settings.features; const npcOpt = (o) => o.setName('npc').setDescription('ชื่อ NPC').setRequired(true).setAutocomplete(true);
    return new SlashCommandBuilder().setName('npc').setDescription('(DM) จัดการและสวมบทบาท NPC')
      .addSubcommand((s) => {
        s.setName('add').setDescription('สร้าง NPC ใหม่ (กรอกแค่ชื่อก่อนก็ได้)')
          .addStringOption((o) => o.setName('name').setDescription('ชื่อ NPC').setRequired(true).setMaxLength(50))
          .addAttachmentOption((o) => o.setName('image').setDescription('รูปโปรไฟล์ — แนบจากเครื่องได้เลย'));
        if (F.bio) s.addStringOption((o) => o.setName('bio').setDescription('ประวัติ/คำอธิบาย').setMaxLength(1000));
        if (F.hp) s.addIntegerOption((o) => o.setName('hp').setDescription('HP ปัจจุบัน').setMinValue(0)).addIntegerOption((o) => o.setName('maxhp').setDescription('HP สูงสุด').setMinValue(1));
        if (F.stats) s.addStringOption((o) => o.setName('stats').setDescription('ค่าสถานะ เช่น STR=14 DEX=10'));
        return s;
      })
      .addSubcommand((s) => s.setName('edit').setDescription('แก้ไข NPC — เลือกหมวดจากรายการ (แนบรูปใหม่ได้)')
        .addStringOption(npcOpt).addAttachmentOption((o) => o.setName('image').setDescription('เปลี่ยนรูปโปรไฟล์')))
      .addSubcommand((s) => s.setName('delete').setDescription('ลบ NPC (ต้องยืนยัน)')
        .addStringOption(npcOpt).addBooleanOption((o) => o.setName('confirm').setDescription('ยืนยันการลบ (เลือก True)').setRequired(true)))
      .addSubcommand((s) => s.setName('say').setDescription('ส่งข้อความในนาม NPC (พร้อมกล่องสรุป HP/สถานะ)')
        .addStringOption(npcOpt).addStringOption((o) => o.setName('text').setDescription('ข้อความ').setRequired(true).setMaxLength(2000)))
      .addSubcommand((s) => s.setName('status').setDescription('จัดการ HP และสถานะของ NPC')
        .addStringOption(npcOpt)
        .addStringOption((o) => o.setName('action').setDescription('ทำอะไร').setRequired(true).addChoices(
          { name: 'HP — เพิ่ม/ลด/กำหนดค่า', value: 'hp' }, { name: 'ใส่สถานะ', value: 'add' }, { name: 'ลบสถานะเฉพาะรายการ', value: 'remove' },
          { name: 'ล้างสถานะทั้งหมด', value: 'clear' }, { name: 'ดูสถานะปัจจุบัน', value: 'view' }))
        .addStringOption((o) => o.setName('value').setDescription('ใช้กับ HP: -10 ลด, +5 เพิ่ม, 20 กำหนดเป็น 20'))
        .addStringOption((o) => o.setName('effect').setDescription('ชื่อสถานะ (ใส่/ลบ)').setMaxLength(30).setAutocomplete(true))
        .addIntegerOption(modInt).addIntegerOption(turnsInt)
        .addStringOption((o) => o.setName('detail').setDescription('คำอธิบายสถานะ').setMaxLength(200)))
      .addSubcommand((s) => s.setName('roll').setDescription('ทอยเต๋าในนาม NPC (คำนวณค่าสถานะและเอฟเฟกต์ให้)')
        .addStringOption(npcOpt).addStringOption((o) => o.setName('formula').setDescription('สูตร เช่น 1d20+STR, 2d6, d100').setRequired(true))
        .addStringOption(modeOpt).addBooleanOption((o) => o.setName('secret').setDescription('ทอยลับ เห็นเฉพาะ DM')))
      .addSubcommand((s) => s.setName('view').setDescription('ดูชีท NPC (เห็นเฉพาะ DM)').addStringOption(npcOpt))
      .addSubcommand((s) => s.setName('list').setDescription('ดูรายชื่อ NPC ทั้งหมด'));
  },
  async run(i, g) {
    if (!isDM(i.member, g)) throw new UErr(DMONLY);
    const sub = i.options.getSubcommand(); const F = g.settings.features; const rs = g.settings.ruleset;
    if (sub === 'list') {
      const l = Object.values(g.npcs).sort((a, b) => a.no - b.no).map((n) => `**${n.no}.** ${n.name}${F.hp ? ` — HP ${n.hp}/${n.maxhp}` : ''}${n.effects?.length ? ` · 🩸 ${n.effects.length}` : ''}`);
      return reply(i, ((l.join('\n') || 'ยังไม่มี NPC (สร้างด้วย /npc option: add)') + (l.length ? '\n\n💬 ให้ NPC พูด: พิมพ์ `npc1 ข้อความ` (เลขตามรายการ) ในช่อง Auto Say — ข้อความจะถูกส่งในนาม NPC นั้น' : '')).slice(0, 1900));
    }
    if (sub === 'add') {
      await i.deferReply({ flags: EPH });
      const name = i.options.getString('name', true).trim();
      if (findNpc(g, name) && ikey(findNpc(g, name).name) === ikey(name)) throw new UErr('มี NPC ชื่อนี้แล้ว');
      if (Object.keys(g.npcs).length >= 100) throw new UErr('มี NPC ได้สูงสุด 100 ตัว');
      const n = newNpc(g, name, i.options.getString('stats'));
      const bio = i.options.getString('bio'); if (bio && F.bio) n.bio = bio.trim();
      const mx = i.options.getInteger('maxhp'); const cu = i.options.getInteger('hp');
      if (mx !== null || cu !== null) { n.maxhp = mx ?? cu ?? rs.hp; n.hp = Math.min(cu ?? n.maxhp, n.maxhp); }
      const att = i.options.getAttachment('image'); if (att) n.avatarRef = await storeImage(i, g, att);
      n.no = nextNpcNo(g); g.npcs[n.id] = n; logA(g, i, `สร้าง NPC ${n.name}`);
      return i.editReply({ content: `🎭 สร้าง NPC **${n.name}** แล้ว (หมายเลข **${n.no}** — พิมพ์ \`npc${n.no} ข้อความ\` ในช่อง Auto Say เพื่อให้ NPC พูด) — แก้รายละเอียดเพิ่มได้ด้วย \`/npc edit\``, embeds: [await entEmbed(g, n, 'n')] });
    }
    const npc = needNpc(g, i.options.getString('npc', true));
    if (sub === 'view') { await i.deferReply({ flags: EPH }); return i.editReply({ embeds: [await entEmbed(g, npc, 'n')] }); }
    if (sub === 'edit') {
      const att = i.options.getAttachment('image');
      if (att) { await i.deferReply({ flags: EPH }); npc.avatarRef = await storeImage(i, g, att); npc.avatar = ''; save(); const p = editPanel(g, 'n', npc); delete p.flags; return i.editReply({ content: '🖼️ เปลี่ยนรูปแล้ว — เลือกหมวดที่ต้องการแก้ต่อได้เลย', ...p }); }
      return i.reply(editPanel(g, 'n', npc));
    }
    if (sub === 'delete') {
      if (!i.options.getBoolean('confirm', true)) throw new UErr('ยกเลิก (ต้องเลือก confirm = True)');
      for (const cb of Object.values(g.combats)) { if (cb.order.some((e) => e.npcId === npc.id)) { if (cb.order.find((e) => e.id === cb.cur)?.npcId === npc.id) cb.cur = null; cb.order = cb.order.filter((e) => e.npcId !== npc.id); } }
      delete g.npcs[npc.id]; logA(g, i, `ลบ NPC ${npc.name}`);
      return reply(i, `🗑️ ลบ NPC **${npc.name}** แล้ว (และนำออกจากการต่อสู้ที่ค้างอยู่)`);
    }
    if (sub === 'say') {
      await i.deferReply({ flags: EPH });
      const sent = await sendAs(i.channel, npc, i.user, { content: compose(headerOf(g, npc), i.options.getString('text', true), '', npc, envFootOf(g, npc)), allowedMentions: { parse: [] } });
      rememberMsg(g, sent.id, i.user.id, npc); return i.deleteReply();
    }
    if (sub === 'roll') {
      const r = rollFx(g, npc, applyMode(i.options.getString('formula', true), i.options.getString('mode')));
      const e = new EmbedBuilder().setColor(0xf59e0b).setTitle(`🎲 ${npc.name} ทอยเต๋า`).setDescription(`${r.text} = **${r.total}**`).setFooter({ text: 'NPC' });
      return i.options.getBoolean('secret') ? i.reply({ embeds: [e], flags: EPH }) : i.reply({ embeds: [e] });
    }
    if (sub === 'status') {
      const act = i.options.getString('action', true); const val = i.options.getString('value'); const eff = i.options.getString('effect');
      const done = (t) => { save(); return i.reply({ content: `${t}\n${headerOf(g, npc)}`.trim() }); };
      if (act === 'view') return reply(i, `${headerOf(g, npc) || '(ไม่มีข้อมูล)'}\n${npc.effects.map((x) => `• **${x.name}**${x.turns != null ? ` (${x.turns} เทิร์น)` : ''}${x.mod ? ` ${fmtMod(x.mod)} 🎲` : ''}${x.desc ? ` — ${x.desc}` : ''}`).join('\n')}`.trim());
      if (act === 'hp') {
        if (!F.hp) throw new UErr('ระบบ HP ถูกปิดอยู่'); if (val === null) throw new UErr('ใส่ค่าในช่อง value เช่น -10, +5 หรือ 20');
        const before = npc.hp; npc.hp = clamp(numArg(npc.hp, val), 0, npc.maxhp);
        return done(`❤️ **${npc.name}** HP ${before} → **${npc.hp}**/${npc.maxhp}${npc.hp <= 0 ? ' 💀' : ''}`);
      }
      if (!g.settings.modules.status) throw new UErr('ระบบสถานะถูกปิดอยู่');
      if (act === 'clear') { npc.effects = []; return done(`✨ ล้างสถานะทั้งหมดของ **${npc.name}** แล้ว`); }
      if (!eff) throw new UErr('ใส่ชื่อสถานะในช่อง effect');
      if (act === 'add') { const e = addEffect(g, npc, eff, i.options.getInteger('mod'), i.options.getInteger('turns'), i.options.getString('detail')); return done(`🩸 **${npc.name}** ติดสถานะ **${e.name}**${e.mod ? ` ${fmtMod(e.mod)} 🎲` : ''}${e.turns != null ? ` · ${e.turns} เทิร์น` : ''}`); }
      if (act === 'remove') { const e = removeEffect(npc, eff); if (!e) throw new UErr('ไม่พบสถานะนี้'); return done(`💚 **${npc.name}** หายจากสถานะ **${e.name}**`); }
    }
  },
});

// ---------- /envi (แผงระดับ ความร้อน / ความหนาว / ออกซิเจน — ปรับด้วยปุ่ม +/− เหมือนแผงทอยเต๋า) ----------
const ENVN = {
  heat: ['ปกติ', 'อุ่น/ร้อนเล็กน้อย', 'ร้อนจัด', 'ร้อนรุนแรง', 'ร้อนวิกฤต'],
  cold: ['ปกติ', 'เย็น/หนาวเล็กน้อย', 'หนาวจัด', 'หนาวรุนแรง', 'หนาววิกฤต'],
  oxy: ['ปกติ', 'อากาศเบาบางเล็กน้อย', 'ออกซิเจนน้อย', 'ขาดแคลนหนัก', 'แทบไม่มีออกซิเจน'],
};
const ENV_TH = { heat: 'ความร้อน', cold: 'ความหนาว', oxy: 'ออกซิเจนขาด' };
const ENV_KEYS = Object.keys(ENVK);
const getLv = (t, k) => (t.kind === 'a' ? (t.ent[k] || 0) : envOf(t.ent)[k] || 0);
const setLv = (t, k, v) => { if (t.kind === 'a') t.ent[k] = v; else envOf(t.ent)[k] = v; };
// ลำดับความสำคัญ: Thread > Channel > Category
function resolveArea(g, channel) {
  const chain = [channel.id];
  if (channel.isThread()) { chain.push(channel.parentId); const p = channel.parent; if (p?.parentId) chain.push(p.parentId); }
  else if (channel.parentId) chain.push(channel.parentId);
  for (const id of chain) { const aid = g.areaLinks[id]; if (aid && g.areas[aid]) return { area: g.areas[aid], via: id }; }
  return null;
}
const areaLinksOf = (g, a) => Object.entries(g.areaLinks).filter(([, id]) => id === a.id).map(([cid]) => `<#${cid}>`);
function occupantsOf(g, areaId) {
  const out = [];
  for (const [uid, u] of Object.entries(g.users)) for (const c of Object.values(u.chars)) if (c.env?.areaId === areaId) out.push({ tok: `c-${uid}-${c.id}`, name: c.name, ent: c, owner: uid, npc: false });
  for (const n of Object.values(g.npcs)) if (n.env?.areaId === areaId) out.push({ tok: `n-${n.id}`, name: n.name, ent: n, npc: true });
  return out;
}
const sevLines = (ent) => { const v = envOf(ent); return ENV_KEYS.map((k) => `${ENVK[k].icon} ${ENVK[k].name}: **L${v[k]} ${ENVN[k][v[k]]}**${SEV[v[k]].mod ? ` (${fmtMod(SEV[v[k]].mod)} 🎲)` : ''}`); };
const sevShort = (ent) => { const v = envOf(ent); const l = ENV_KEYS.filter((k) => v[k] > 0).map((k) => `${ENVK[k].icon}L${v[k]}`); return l.length ? l.join(' ') : 'ปกติ'; };
function areaEmbed(g, a, withLinks = true) {
  const e = new EmbedBuilder().setColor(0x0ea5e9).setTitle(`🌡️ ${a.name}`);
  const d = []; if (a.sensation) d.push(`*${a.sensation}*`); if (a.description) d.push(a.description);
  d.push(ENV_KEYS.map((k) => `${ENVK[k].icon} ${ENV_TH[k]}: **L${a[k] || 0} ${ENVN[k][a[k] || 0]}**`).join('\n'));
  e.setDescription(d.join('\n\n').slice(0, 4000));
  if (a.type) e.addFields({ name: 'ประเภท', value: a.type, inline: true });
  if (withLinks) { const l = areaLinksOf(g, a); if (l.length) e.addFields({ name: 'ผูกกับ', value: l.join(', ').slice(0, 1000) }); }
  return e;
}
function resolveTok(g, tok) {
  const [kind, x, y] = String(tok).split('-');
  if (kind === 'a' && g.areas[x]) return { kind, tok, ent: g.areas[x], label: `📍 ${g.areas[x].name}` };
  if (kind === 'c' && g.users[x]?.chars[y]) { const c = g.users[x].chars[y]; c.effects ||= []; return { kind, tok, ent: c, owner: x, label: c.name }; }
  if (kind === 'n' && g.npcs[x]) { const n = g.npcs[x]; n.effects ||= []; return { kind, tok, ent: n, label: `🎭 ${n.name}` }; }
  throw new UErr('ไม่พบเป้าหมายนี้แล้ว (อาจถูกลบ) — เลือกเป้าหมายใหม่ที่เมนู 🎯');
}
function defaultTok(g, i, dm) {
  const own = activeChar(g, i.user.id); const ownTok = own ? `c-${i.user.id}-${own.id}` : null;
  if (!dm) return ownTok;
  const r = resolveArea(g, i.channel); if (r) return `a-${r.area.id}`;
  const n = Object.values(g.npcs)[0];
  return ownTok || (n ? `n-${n.id}` : null);
}
const evBtn = (id, label, emoji, style = ButtonStyle.Secondary, dis = false) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style).setDisabled(!!dis);
  if (emoji) b.setEmoji(emoji);
  return b;
};
const lvRow = (tok, k, lv, withMod) => new ActionRowBuilder().addComponents(
  evBtn(`ev:adj:${tok}:${k}:-1`, '−', null, ButtonStyle.Secondary, lv <= 0),
  evBtn(`ev:noop:${k}`, `${ENVK[k].icon} ${ENV_TH[k]} L${lv} ${ENVN[k][lv]}${withMod && SEV[lv].mod ? ` (${fmtMod(SEV[lv].mod)}🎲)` : ''}`, null, lv > 0 ? ButtonStyle.Danger : ButtonStyle.Secondary, true),
  evBtn(`ev:adj:${tok}:${k}:1`, '+', null, ButtonStyle.Success, lv >= 4),
  evBtn(`ev:adj:${tok}:${k}:0`, '0', null, ButtonStyle.Secondary, lv === 0));
function targetSelectRow(g, i, t) {
  const opts = []; const seen = new Set();
  const add = (value, label, description) => {
    if (seen.has(value) || opts.length >= 25) return; seen.add(value);
    opts.push({ label: label.slice(0, 100), value, description: description?.slice(0, 100), default: value === t.tok });
  };
  add(t.tok, t.label, 'เป้าหมายปัจจุบัน');
  const r = resolveArea(g, i.channel);
  if (r) {
    add(`a-${r.area.id}`, `📍 พื้นที่: ${r.area.name}`, 'ระดับของพื้นที่นี้');
    for (const o of occupantsOf(g, r.area.id)) add(o.tok, o.npc ? `🎭 ${o.name}` : o.name, `อยู่ในพื้นที่ · ${sevShort(o.ent)}`);
  }
  for (const n of Object.values(g.npcs).sort((x, y) => x.no - y.no)) add(`n-${n.id}`, `🎭 ${n.name}`, `NPC หมายเลข ${n.no}`);
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('ev:tgt').setPlaceholder('🎯 เลือกเป้าหมาย (พื้นที่ / ตัวละคร / NPC)').addOptions(opts));
}
function envPanel(g, i, tok) {
  const dm = isDM(i.member, g);
  if (!dm) tok = defaultTok(g, i, false);
  else if (!tok) tok = defaultTok(g, i, true);
  if (!tok) {
    const e = new EmbedBuilder().setColor(0x0ea5e9).setTitle('🌡️ แผงสภาพแวดล้อม').setDescription(dm
      ? 'ยังไม่มีเป้าหมาย — กด ⚙️ เพื่อสร้างพื้นที่และผูกกับห้องนี้ หรือ 🔎 เพื่อหาตัวละคร/NPC'
      : 'คุณยังไม่มีตัวละคร — สร้างด้วย /character');
    return { embeds: [e], components: dm ? [new ActionRowBuilder().addComponents(evBtn('ev:mgr', 'จัดการพื้นที่', '⚙️', ButtonStyle.Primary), evBtn('ev:find', 'หาเป้าหมาย', '🔎'))] : [] };
  }
  const t = resolveTok(g, tok); const lines = [];
  if (t.kind === 'a') {
    const a = t.ent; if (a.sensation) lines.push(`*${a.sensation}*`); if (a.description) lines.push(a.description);
    lines.push('**ระดับของพื้นที่** — แสดงเป็นกล่องเล็กท้ายข้อความของผู้อยู่ในพื้นที่ (ไม่ปรับแต้มให้อัตโนมัติ — ใช้ปุ่ม ⬇️ เมื่อต้องการส่งระดับนี้ให้ผู้อยู่ในพื้นที่)');
    lines.push(ENV_KEYS.map((k) => `${ENVK[k].icon} ${ENV_TH[k]}: **L${a[k] || 0} ${ENVN[k][a[k] || 0]}**`).join('\n'));
    lines.push(`ผูกกับ: ${areaLinksOf(g, a).join(', ') || '—'} · ผู้อยู่ในพื้นที่ ${occupantsOf(g, a.id).length} ตัว`);
  } else {
    const v = envOf(t.ent); const ar = v.areaId ? g.areas[v.areaId] : null; const m = effMod(t.ent, g);
    lines.push(ar ? `📍 อยู่ที่ **${ar.name}**${ar.sensation ? `\n*${ar.sensation}*` : ''}` : '📍 ยังไม่ได้เข้าพื้นที่ใด');
    lines.push(sevLines(t.ent).join('\n')); lines.push(`รวมปรับแต้มเต๋า: **${m ? `${fmtMod(m)} 🎲` : '0'}**`);
  }
  const e = new EmbedBuilder().setColor(0x0ea5e9).setTitle(`🌡️ แผงสภาพแวดล้อม — ${t.label}`).setDescription(lines.join('\n').slice(0, 4000));
  const rows = [];
  if (dm) {
    for (const k of ENV_KEYS) rows.push(lvRow(tok, k, getLv(t, k), t.kind !== 'a'));
    rows.push(targetSelectRow(g, i, t));
    const inArea = t.kind !== 'a' && !!envOf(t.ent).areaId;
    rows.push(new ActionRowBuilder().addComponents(
      evBtn('ev:mgr', 'จัดการพื้นที่', '⚙️'), evBtn('ev:find', 'หาเป้าหมาย', '🔎'), evBtn(`ev:rst:${tok}`, 'รีเซ็ตทั้งหมด', '🧯'),
      t.kind === 'a' ? evBtn(`ev:apply:${tok}`, 'ใช้กับผู้อยู่ในพื้นที่', '⬇️', ButtonStyle.Primary)
        : inArea ? evBtn(`ev:leave:${tok}`, 'ออกจากพื้นที่', '🚶') : evBtn(`ev:enter:${tok}`, 'เข้าพื้นที่ห้องนี้', '🚪', ButtonStyle.Primary),
      evBtn(`ev:pub:${tok}`, 'ส่งสรุปเข้าแชท', '📋')));
  } else {
    const inArea = !!envOf(t.ent).areaId;
    rows.push(new ActionRowBuilder().addComponents(
      evBtn(`ev:enter:${tok}`, 'เข้าพื้นที่ห้องนี้', '🚪', ButtonStyle.Primary), evBtn(`ev:leave:${tok}`, 'ออกจากพื้นที่', '🚶', ButtonStyle.Secondary, !inArea),
      evBtn('ev:info', 'ข้อมูลพื้นที่ห้องนี้', '📍'), evBtn(`ev:ref:${tok}`, 'รีเฟรช', '🔄')));
  }
  return { embeds: [e], components: rows };
}
function mgrPanel(g, i, sel, confirmDel = false, note = '') {
  const areas = Object.values(g.areas).slice(0, 25); const r = resolveArea(g, i.channel); const has = !!(sel && g.areas[sel]); const sid = has ? sel : 'x';
  const e = new EmbedBuilder().setColor(0x0ea5e9).setTitle('⚙️ จัดการพื้นที่').setDescription([
    note,
    `ที่นี่ (${i.channel.isThread() ? 'เธรด' : 'ห้อง'}): ${r ? `ใช้พื้นที่ **${r.area.name}** (ผูกที่ <#${r.via}>)` : 'ยังไม่มีพื้นที่'}`,
    'เลือกพื้นที่ในเมนู แล้วผูกกับห้อง/เธรด/Category หรือแก้ไข (ลำดับความสำคัญ: Thread > Channel > Category)',
    areas.length ? areas.map((a) => `• **${a.name}** — ${areaLinksOf(g, a).join(', ') || 'ยังไม่ผูก'}`).join('\n') : 'ยังไม่มีพื้นที่ — กด ➕ สร้างพื้นที่ใหม่',
  ].filter(Boolean).join('\n').slice(0, 4000));
  const rows = [];
  if (areas.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('ev:msel').setPlaceholder('เลือกพื้นที่')
    .addOptions(areas.map((a) => ({ label: a.name.slice(0, 100), value: a.id, description: areaLinksOf(g, a).length ? 'ผูกไว้แล้ว' : 'ยังไม่ผูก', default: a.id === sel })))));
  rows.push(new ActionRowBuilder().addComponents(...(confirmDel && has
    ? [evBtn(`ev:delyes:${sid}`, `ยืนยันลบ ${g.areas[sid].name}`, '✅', ButtonStyle.Danger), evBtn(`ev:delno:${sid}`, 'ยกเลิก', '↩️')]
    : [evBtn(`ev:bind:${sid}`, 'ผูกห้อง/เธรดนี้', '🔗', ButtonStyle.Primary, !has), evBtn(`ev:bindcat:${sid}`, 'ผูก Category นี้', '📁', ButtonStyle.Primary, !has),
      evBtn(`ev:unbind:${sid}`, 'เลิกผูกที่นี่', '❌', ButtonStyle.Secondary, !has), evBtn(`ev:edit:${sid}`, 'แก้ไข', '✏️', ButtonStyle.Secondary, !has),
      evBtn(`ev:del:${sid}`, 'ลบ', '🗑️', ButtonStyle.Danger, !has)])));
  rows.push(new ActionRowBuilder().addComponents(evBtn('ev:new', 'สร้างพื้นที่ใหม่', '➕', ButtonStyle.Success), evBtn(`ev:occ:${sid}`, 'ใครอยู่ในพื้นที่', '👥', ButtonStyle.Secondary, !has), evBtn('ev:back', 'กลับแผงระดับ', '⬅️')));
  return { embeds: [e], components: rows };
}
function areaModal(a) {
  const S = TextInputStyle.Short; const P = TextInputStyle.Paragraph;
  return new ModalBuilder().setCustomId(a ? `evm:edit:${a.id}` : 'evm:new').setTitle(a ? 'แก้ไขพื้นที่' : 'สร้างพื้นที่ใหม่').addComponents(
    textRow('name', 'ชื่อพื้นที่', S, a?.name || '', true), textRow('type', 'ประเภท เช่น ถ้ำ ทะเลทราย ขั้วโลก', S, a?.type || '', false),
    textRow('sensation', 'คำบรรยายความรู้สึกเมื่ออยู่ในพื้นที่', P, a?.sensation || '', false), textRow('description', 'คำอธิบายพื้นที่', P, a?.description || '', false));
}
async function postPublic(i, payload) { try { await i.channel.send(payload); } catch { await i.followUp(payload); } }
async function envComponent(i, g, a, b, c, d) {
  const dm = isDM(i.member, g); const needDM = () => { if (!dm) throw new UErr(DMONLY); };
  if (i.isStringSelectMenu()) {
    needDM(); const v = i.values[0];
    if (a === 'tgt') return i.update(envPanel(g, i, v));
    if (a === 'msel') return i.update(mgrPanel(g, i, v));
    return undefined;
  }
  switch (a) {
    case 'noop': return i.deferUpdate();
    case 'ref': return i.update(envPanel(g, i, b));
    case 'adj': {
      needDM(); const t = resolveTok(g, b); if (!ENVK[c]) throw new UErr('ไม่รู้จักชนิดนี้');
      const cur = getLv(t, c); const nl = d === '0' ? 0 : clamp(cur + Number(d), 0, 4); setLv(t, c, nl); save();
      logA(g, i, `${ENVK[c].name} ของ ${t.label}: L${cur} → L${nl}`); return i.update(envPanel(g, i, b));
    }
    case 'rst': { needDM(); const t = resolveTok(g, b); for (const k of ENV_KEYS) setLv(t, k, 0); save(); logA(g, i, `รีเซ็ตระดับของ ${t.label}`); return i.update(envPanel(g, i, b)); }
    case 'apply': {
      needDM(); const t = resolveTok(g, b); if (t.kind !== 'a') throw new UErr('ใช้ได้กับเป้าหมายที่เป็นพื้นที่เท่านั้น');
      const occ = occupantsOf(g, t.ent.id); for (const o of occ) for (const k of ENV_KEYS) envOf(o.ent)[k] = t.ent[k] || 0;
      save(); logA(g, i, `ใช้ระดับของ ${t.label} กับผู้อยู่ในพื้นที่ ${occ.length} ตัว`);
      await i.update(envPanel(g, i, b)); return i.followUp({ content: `⬇️ ส่งระดับของ **${t.ent.name}** ให้ผู้อยู่ในพื้นที่ ${occ.length} ตัวแล้ว`, flags: EPH });
    }
    case 'find': needDM(); return i.showModal(new ModalBuilder().setCustomId('evm:find').setTitle('หาตัวละคร / NPC').addComponents(textRow('q', 'ชื่อตัวละครหรือ NPC', TextInputStyle.Short, '', true)));
    case 'mgr': needDM(); return i.update(mgrPanel(g, i, null));
    case 'back': needDM(); return i.update(envPanel(g, i, null));
    case 'new': needDM(); return i.showModal(areaModal(null));
    case 'edit': { needDM(); if (!g.areas[b]) throw new UErr('เลือกพื้นที่ก่อน'); return i.showModal(areaModal(g.areas[b])); }
    case 'del': { needDM(); if (!g.areas[b]) throw new UErr('เลือกพื้นที่ก่อน'); return i.update(mgrPanel(g, i, b, true)); }
    case 'delno': needDM(); return i.update(mgrPanel(g, i, b));
    case 'delyes': {
      needDM(); const ar = g.areas[b]; if (!ar) throw new UErr('ไม่พบพื้นที่นี้แล้ว');
      for (const [cid, aid] of Object.entries(g.areaLinks)) if (aid === ar.id) delete g.areaLinks[cid];
      const occ = occupantsOf(g, ar.id); for (const o of occ) o.ent.env.areaId = null;
      delete g.areas[ar.id]; save(); logA(g, i, `ลบพื้นที่ ${ar.name}`);
      return i.update(mgrPanel(g, i, null, false, `🗑️ ลบพื้นที่ **${ar.name}** แล้ว (นำผู้อยู่ในพื้นที่ ${occ.length} ตัวออก ระดับที่ติดตัวยังคงเดิม)`));
    }
    case 'bind': case 'bindcat': case 'unbind': {
      needDM(); const ar = g.areas[b]; if (!ar) throw new UErr('เลือกพื้นที่ก่อน');
      const base = i.channel.isThread() ? i.channel.parent : i.channel; const catId = base?.parentId; let note;
      if (a === 'bind') { g.areaLinks[i.channel.id] = ar.id; note = `🔗 ผูก **${ar.name}** กับ${i.channel.isThread() ? 'เธรด' : 'ห้อง'}นี้แล้ว`; }
      else if (a === 'bindcat') { if (!catId) throw new UErr('ห้องนี้ไม่ได้อยู่ใน Category'); g.areaLinks[catId] = ar.id; note = `📁 ผูก **${ar.name}** กับ Category <#${catId}> แล้ว`; }
      else if (g.areaLinks[i.channel.id]) { delete g.areaLinks[i.channel.id]; note = '❌ เลิกผูกพื้นที่ของห้อง/เธรดนี้แล้ว'; }
      else if (catId && g.areaLinks[catId] === ar.id) { delete g.areaLinks[catId]; note = `❌ เลิกผูก Category <#${catId}> แล้ว`; }
      else throw new UErr('ที่นี่ไม่ได้ผูกพื้นที่นี้ไว้โดยตรง');
      save(); logA(g, i, note.replace(/[<>#]/g, '')); return i.update(mgrPanel(g, i, b, false, note));
    }
    case 'occ': {
      needDM(); const ar = g.areas[b]; if (!ar) throw new UErr('เลือกพื้นที่ก่อน'); const occ = occupantsOf(g, ar.id);
      return i.reply({ content: `👥 **${ar.name}** — ผู้อยู่ในพื้นที่ ${occ.length} ตัว\n${occ.map((o) => `• ${o.npc ? '🎭 ' : ''}**${o.name}**${o.owner ? ` (<@${o.owner}>)` : ''} — ${sevShort(o.ent)}`).join('\n') || 'ไม่มี'}`.slice(0, 1900), flags: EPH, allowedMentions: { parse: [] } });
    }
    case 'info': {
      const r = resolveArea(g, i.channel); if (!r) throw new UErr('ห้อง/เธรดนี้ยังไม่มีพื้นที่');
      return i.reply({ embeds: [areaEmbed(g, r.area, false)], flags: EPH });
    }
    case 'enter': {
      const t = resolveTok(g, b); if (t.kind === 'a') throw new UErr('เลือกตัวละครหรือ NPC'); if (t.owner !== i.user.id) needDM();
      const r = resolveArea(g, i.channel); if (!r) throw new UErr('ห้อง/เธรดนี้ยังไม่มีพื้นที่ — ให้ DM ผูกที่ ⚙️ จัดการพื้นที่');
      const v = envOf(t.ent); const moved = v.areaId && v.areaId !== r.area.id; v.areaId = r.area.id; save();
      await i.deferUpdate();
      await postPublic(i, { content: `🚪 **${t.label}** เข้าสู่ **${r.area.name}**${moved ? ' (ย้ายจากพื้นที่เดิม)' : ''}`, embeds: [areaEmbed(g, r.area, false)], allowedMentions: { parse: [] } });
      return i.editReply(envPanel(g, i, b));
    }
    case 'leave': {
      const t = resolveTok(g, b); if (t.kind === 'a') throw new UErr('เลือกตัวละครหรือ NPC'); if (t.owner !== i.user.id) needDM();
      const v = envOf(t.ent); if (!v.areaId) throw new UErr('ไม่ได้อยู่ในพื้นที่ใด'); const ar = g.areas[v.areaId]; v.areaId = null; save();
      const any = ENV_KEYS.some((k) => v[k] > 0);
      await i.deferUpdate();
      await postPublic(i, { content: `🚶 **${t.label}** ออกจาก **${ar?.name || 'พื้นที่'}** แล้ว${any ? ' — ระดับผลกระทบที่ติดตัวยังอยู่จนกว่า DM จะลด' : ''}`, allowedMentions: { parse: [] } });
      return i.editReply(envPanel(g, i, b));
    }
    case 'pub': {
      needDM(); const t = resolveTok(g, b);
      const e = t.kind === 'a' ? areaEmbed(g, t.ent) : new EmbedBuilder().setColor(0x0ea5e9).setTitle(`🌡️ ผลกระทบของ ${t.label}`).setDescription(`${sevLines(t.ent).join('\n')}\nรวมปรับแต้มเต๋า: **${effMod(t.ent, g) ? `${fmtMod(effMod(t.ent, g))} 🎲` : '0'}**`);
      await i.deferUpdate(); return postPublic(i, { embeds: [e], allowedMentions: { parse: [] } });
    }
    default: return undefined;
  }
}
async function envModal(i, g, a, b) {
  if (!isDM(i.member, g)) throw new UErr(DMONLY);
  const f = (k) => i.fields.getTextInputValue(k).trim();
  const done = (payload) => (i.isFromMessage() ? i.update(payload) : i.reply({ ...payload, flags: EPH }));
  if (a === 'find') {
    const q = ikey(f('q')); const c = [];
    for (const [uid, u] of Object.entries(g.users)) for (const ch of Object.values(u.chars)) c.push({ tok: `c-${uid}-${ch.id}`, n: ikey(ch.name) });
    for (const n of Object.values(g.npcs)) c.push({ tok: `n-${n.id}`, n: ikey(n.name) });
    const hit = c.find((x) => x.n === q) || c.find((x) => x.n.includes(q)); if (!hit) throw new UErr('ไม่พบตัวละครหรือ NPC ชื่อนี้');
    return done(envPanel(g, i, hit.tok));
  }
  const name = f('name'); if (!name) throw new UErr('ใส่ชื่อพื้นที่');
  const apply = (ar) => { ar.name = name.slice(0, 50); ar.type = f('type').slice(0, 100); ar.sensation = f('sensation').slice(0, 1000); ar.description = f('description').slice(0, 1000); };
  const dup = Object.values(g.areas).find((x) => ikey(x.name) === ikey(name));
  if (a === 'new') {
    if (dup) throw new UErr('มีพื้นที่ชื่อนี้แล้ว'); if (Object.keys(g.areas).length >= 50) throw new UErr('มีพื้นที่ได้สูงสุด 50 แห่ง');
    const ar = { id: newId(), heat: 0, cold: 0, oxy: 0 }; apply(ar); g.areas[ar.id] = ar; save(); logA(g, i, `สร้างพื้นที่ ${ar.name}`);
    return done(mgrPanel(g, i, ar.id, false, `✅ สร้างพื้นที่ **${ar.name}** แล้ว — กด 🔗 เพื่อผูกกับห้อง/เธรดนี้`));
  }
  if (a === 'edit') {
    const ar = g.areas[b]; if (!ar) throw new UErr('ไม่พบพื้นที่นี้แล้ว'); if (dup && dup.id !== ar.id) throw new UErr('มีพื้นที่ชื่อนี้แล้ว');
    apply(ar); save(); logA(g, i, `แก้พื้นที่ ${ar.name}`); return done(mgrPanel(g, i, ar.id, false, `✅ แก้ไข **${ar.name}** แล้ว`));
  }
  return undefined;
}
COMMANDS.push({
  name: 'envi', module: 'environment',
  build() { return new SlashCommandBuilder().setName('envi').setDescription('เปิดแผงสภาพแวดล้อม: ระดับความร้อน / ความหนาว / ออกซิเจน (เห็นคนเดียว)'); },
  async run(i, g) {
    if (!isDM(i.member, g) && !activeChar(g, i.user.id)) throw new UErr('ยังไม่มีตัวละคร — สร้างด้วย /character (option: create)');
    return i.reply({ ...envPanel(g, i, null), flags: EPH });
  },
});

// ---------- คีย์เวิร์ด: แอดมินแท็กผู้เล่น แล้วตามด้วย +hp -hp =hp ... (คั่นหลายอันด้วย ,) ----------
const KW_BASE = new Set(['hp', 'maxhp', 'gold', 'xp', 'heat', 'cold', 'oxy', 'status']);
const KW_RE = /^([+\-=])\s*([\p{L}\p{M}\p{N}_]+)(?:\s+(\S+))?$/u;
const kwSeen = new Map();
const kwKind = (g, name) => { const k = ikey(name); return KW_BASE.has(k) ? 'base' : g.keywords[k] ? 'macro' : g.effects[k] ? 'status' : null; };
function parseTokens(g, body, allowMacro = true) {
  const toks = []; let known = false; let error = null;
  for (const raw of body.split(/[,，、]/).map((x) => x.trim()).filter(Boolean)) {
    const m = raw.match(KW_RE);
    if (!m) {
      const h = raw.match(/^([+\-=])\s*([\p{L}\p{M}\p{N}_]+)/u); // ขึ้นต้นเหมือนคีย์เวิร์ดที่รู้จักแต่รูปแบบผิด → แจ้งเตือน (ไม่เมินเงียบ)
      if (h && kwKind(g, h[2])) known = true;
      error ||= `รูปแบบไม่ถูก "${raw}" — ต้องเป็น +hp 5 / -hp 2d4 / =hp 10 และห้ามมีข้อความต่อท้ายค่า`; continue;
    }
    const kind = kwKind(g, m[2]);
    if (!kind) { toks.push({ unknown: m[2] }); continue; }
    if (kind === 'macro' && !allowMacro) { error ||= `ห้ามเรียกคีย์เวิร์ดซ้อนกัน ("${m[2]}")`; continue; }
    known = true; toks.push({ sign: m[1], name: m[2], value: m[3] ?? null, kind });
  }
  if (known) { const u = toks.find((t) => t.unknown); if (u) error ||= `ไม่รู้จักคีย์เวิร์ด "${u.unknown}" (ดู /keyword option: list)`; }
  return { toks: toks.filter((t) => !t.unknown), known, error };
}
function expandTokens(g, toks) {
  const out = [];
  for (const t of toks) {
    if (t.kind !== 'macro') { out.push(t); continue; }
    if (t.sign !== '+') throw new UErr(`เรียกคีย์เวิร์ด "${t.name}" ด้วย + เช่น +${t.name}`);
    const r = parseTokens(g, g.keywords[ikey(t.name)].actions, false);
    if (r.error) throw new UErr(`คีย์เวิร์ด "${t.name}" ผิดรูปแบบ: ${r.error}`);
    out.push(...r.toks);
  }
  return out;
}
function applyKwOp(g, ent, op) {
  const F = g.settings.features; const { sign, name, value } = op; const key = ikey(name);
  const need = (ok, nm) => { if (!ok) throw new UErr(`ระบบ${nm}ถูกปิดอยู่`); };
  const amount = () => { if (value == null) throw new UErr('ต้องมีค่า เช่น 5 หรือ 2d6'); return evalFormula(value, { g, char: ent }).total; };
  const calc = (cur, v) => (sign === '+' ? cur + v : sign === '-' ? cur - v : v);
  if (key === 'hp') { need(F.hp, ' HP '); const b = ent.hp; ent.hp = clamp(calc(b, amount()), 0, ent.maxhp); return `❤️ HP ${b}→${ent.hp}/${ent.maxhp}`; }
  if (key === 'maxhp') { need(F.hp, ' HP '); const b = ent.maxhp; ent.maxhp = Math.max(1, calc(b, amount())); ent.hp = Math.min(ent.hp, ent.maxhp); return `❤️ HP สูงสุด ${b}→${ent.maxhp}`; }
  if (key === 'gold') { need(F.money, 'เงิน'); const b = ent.gold; ent.gold = Math.max(0, calc(b, amount())); return `🪙 ${b}→${ent.gold}`; }
  if (key === 'xp') {
    need(F.level, 'เลเวล'); const v = amount(); const lv = ent.level;
    if (sign === '+') addXp(g, ent, v); else ent.xp = Math.max(0, sign === '-' ? ent.xp - v : v);
    return `⭐ EXP ${sign}${v}${ent.level > lv ? ` · 🎉 Lv${ent.level}` : ''}`;
  }
  if (ENVK[key]) {
    const v = envOf(ent); const b = v[key]; let n;
    if (sign === '=') { if (value == null) throw new UErr('=' + name + ' ต้องมีระดับ 0–4'); n = Number(value); } else n = b + (sign === '+' ? 1 : -1) * (value == null ? 1 : Number(value));
    if (!Number.isInteger(n)) throw new UErr('ระดับต้องเป็นจำนวนเต็ม');
    v[key] = clamp(n, 0, 4); return `${ENVK[key].icon} ${ENVK[key].name} L${b}→L${v[key]}`;
  }
  if (key === 'status') { if (sign !== '-') throw new UErr('ใช้ได้เฉพาะ -status (ล้างสถานะทั้งหมด)'); ent.effects = []; return '💚 ล้างสถานะทั้งหมด'; }
  if (op.kind === 'status') {
    if (sign === '=') throw new UErr('สถานะใช้ได้เฉพาะ + (ใส่) หรือ - (ลบ)');
    if (sign === '+') { const turns = value == null ? null : Number(value); if (turns !== null && !Number.isInteger(turns)) throw new UErr('ค่าหลังชื่อสถานะคือจำนวนเทิร์น'); const e = addEffect(g, ent, name, null, turns, null); return `🩸 +${e.name}${e.turns != null ? `(${e.turns})` : ''}`; }
    const e = removeEffect(ent, name); if (!e) throw new UErr(`ไม่ได้ติด ${name}`); return `💚 −${e.name}`;
  }
  throw new UErr('ไม่รู้จักคีย์เวิร์ด');
}
// คืน { lines, errors } ถ้าข้อความนี้เป็นคีย์เวิร์ดของแอดมิน มิฉะนั้นคืน null (ทำครั้งเดียวต่อข้อความ)
async function runKeywords(msg, g, text) {
  if (!g.settings.modules.keyword || !msg.member || !isDM(msg.member, g)) return null;
  if (!/<@!?\d+>/.test(text) || kwSeen.has(msg.id)) return null;
  let pending = []; const groups = []; const errors = [];
  for (const p of text.split(/(<@!?\d+>)/)) {
    const m = p.match(/^<@!?(\d+)>$/);
    if (m) { pending.push(m[1]); continue; }
    const body = p.trim(); if (!body || !pending.length) continue;
    const r = parseTokens(g, body);
    if (r.known) { if (r.error) errors.push(r.error); else groups.push({ uids: [...new Set(pending)], toks: r.toks }); }
    pending = [];
  }
  if (!groups.length && !errors.length) return null;
  kwSeen.set(msg.id, Date.now()); for (const [k, t] of kwSeen) if (Date.now() - t > 600000) kwSeen.delete(k);
  const lines = [];
  for (const gr of groups) {
    let ops; try { ops = expandTokens(g, gr.toks); } catch (e) { if (e instanceof UErr) { errors.push(e.message); continue; } throw e; }
    for (const uid of gr.uids.slice(0, 10)) {
      const ent = activeChar(g, uid); if (!ent) { errors.push(`<@${uid}> ยังไม่มีตัวละคร`); continue; }
      ent.effects ||= []; const out = [];
      for (const op of ops) { try { out.push(applyKwOp(g, ent, op)); } catch (e) { if (e instanceof UErr) out.push(`⚠️ ${op.sign}${op.name}: ${e.message}`); else throw e; } }
      lines.push(`✅ ${ent.name} — ${out.join(' · ')}`);
    }
  }
  save(); return { lines, errors };
}
async function postKeywordResult(msg, kw) {
  const text = [...kw.lines, ...kw.errors.map((e) => `⚠️ ${e}`)].join('\n').slice(0, 1800);
  const m = await msg.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
  if (m && !kw.lines.length) setTimeout(() => m.delete().catch(() => {}), 15000);
}
COMMANDS.push({
  name: 'keyword', module: 'keyword',
  build() {
    return new SlashCommandBuilder().setName('keyword').setDescription('(DM) คีย์เวิร์ดสำหรับผู้เล่น: แท็กผู้เล่นแล้วตามด้วย +hp -hp =hp ...')
      .addSubcommand((sc) => sc.setName('help').setDescription('วิธีใช้คีย์เวิร์ดและตัวอย่าง'))
      .addSubcommand((sc) => sc.setName('list').setDescription('ดูคีย์เวิร์ดทั้งหมด'))
      .addSubcommand((sc) => sc.setName('add').setDescription('บันทึกคีย์เวิร์ดใหม่ (ชุดคำสั่งลัด)')
        .addStringOption((o) => o.setName('kwname').setDescription('ชื่อคีย์เวิร์ด เช่น โดนดาบ (ไม่เกิน 20 ตัว)').setMaxLength(20).setAutocomplete(true))
        .addStringOption((o) => o.setName('actions').setDescription('สิ่งที่ทำ เช่น -hp 1d8, +พิษ 3').setMaxLength(300)))
      .addSubcommand((sc) => sc.setName('remove').setDescription('ลบคีย์เวิร์ดที่บันทึกไว้').addStringOption((o) => o.setName('kwname').setDescription('ชื่อคีย์เวิร์ด').setAutocomplete(true)));
  },
  async run(i, g) {
    if (!isDM(i.member, g)) throw new UErr(DMONLY);
    const sub = i.options.getSubcommand();
    if (sub === 'help') {
      return reply(i, [
        '**🔖 วิธีใช้คีย์เวิร์ด (เฉพาะ DM/แอดมิน)**',
        'แท็กผู้เล่น แล้วตามด้วยคีย์เวิร์ด คั่นหลายอันด้วย `,` (ตัวพิมพ์เล็ก/ใหญ่ไม่สำคัญ)',
        '`@Ria +hp 5, -gold 10` · `@Ria =hp 12` · `@A @B -hp 2d4`',
        '**พื้นฐาน:** `hp` `maxhp` `gold` `xp` (ใช้ + − =) · `heat` `cold` `oxy` ระดับ 0–4 (`+heat` = เพิ่ม 1, `=oxy 0`) · `-status` = ล้างสถานะทั้งหมด',
        '**สถานะ:** ที่ตั้งไว้ด้วย /status (option: define) เช่น `+พิษ 3` (ติด 3 เทิร์น) · `-พิษ`',
        '**คีย์เวิร์ดที่บันทึกเอง:** เรียกด้วย + เช่น `@Ria +โดนดาบ` (สร้างด้วย /keyword option: add)',
        'ค่าเป็นตัวเลขหรือลูกเต๋าได้ (`2d6`, `1d8+2`) และห้ามมีข้อความต่อท้ายค่า ถ้าพิมพ์ในช่อง Auto Say ผลจะแนบเป็นบรรทัดเล็กท้ายข้อความที่โพสต์',
      ].join('\n'));
    }
    if (sub === 'list') {
      const l = Object.values(g.keywords).map((k) => `• **+${k.name}** → \`${k.actions}\``);
      const st = Object.values(g.effects).map((x) => `+${x.name}`);
      return reply(i, `**พื้นฐาน:** ${[...KW_BASE].join(', ')}\n**สถานะ (/status define):** ${st.join(', ') || '—'}\n**ที่บันทึกเอง:**\n${l.join('\n') || '—'}`.slice(0, 1900));
    }
    const name = (i.options.getString('kwname', true) || '').trim();
    if (sub === 'remove') {
      const k = ikey(name); if (!g.keywords[k]) throw new UErr('ไม่พบคีย์เวิร์ดนี้'); const n = g.keywords[k].name; delete g.keywords[k]; logA(g, i, `ลบคีย์เวิร์ด ${n}`);
      return reply(i, `🗑️ ลบคีย์เวิร์ด **${n}** แล้ว`);
    }
    if (!/^[\p{L}\p{M}\p{N}_]{1,20}$/u.test(name)) throw new UErr('ชื่อคีย์เวิร์ดใช้ได้เฉพาะตัวอักษร/ตัวเลข/_ ไม่เกิน 20 ตัว');
    if (KW_BASE.has(ikey(name)) || g.effects[ikey(name)]) throw new UErr('ชื่อนี้ซ้ำกับคีย์เวิร์ดพื้นฐานหรือสถานะที่มีอยู่');
    const actions = i.options.getString('actions', true).trim(); const r = parseTokens(g, actions, false);
    if (r.error || !r.known || r.toks.length !== actions.split(/[,，、]/).filter((x) => x.trim()).length) throw new UErr(r.error || 'actions ต้องเป็นคีย์เวิร์ดที่รู้จักคั่นด้วย , เช่น -hp 1d8, +พิษ 3');
    g.keywords[ikey(name)] = { name, actions }; logA(g, i, `บันทึกคีย์เวิร์ด ${name}`);
    return reply(i, `✅ บันทึกคีย์เวิร์ด **+${name}** = \`${actions}\` — ใช้ได้เลย เช่น \`@ผู้เล่น +${name}\``);
  },
});

// ---------- /qte (มินิเกม Quick Time Event: เรียงลูกศร) ----------
const qtes = new Map();
const QTE_SPEED = Number(process.env.QTE_SPEED) || 1; // ใช้เร่งเวลาตอนทดสอบเท่านั้น
const qsleep = (ms) => new Promise((r) => setTimeout(r, ms / QTE_SPEED));
const QDIR = { L: '⬅️', U: '⬆️', D: '⬇️', R: '➡️' };
const QOPP = { L: 'R', R: 'L', U: 'D', D: 'U' }; const QCW = { L: 'U', U: 'R', R: 'D', D: 'L' };
const QCCW = Object.fromEntries(Object.entries(QCW).map(([k, v]) => [v, k]));
const arrowsText = (a) => a.map((x) => QDIR[x]).join('');
function makePuzzle(len) {
  for (;;) {
    const seq = Array.from({ length: len }, () => 'LUDR'[Math.floor(Math.random() * 4)]); const S = arrowsText(seq);
    const kind = ['opp', 'even', 'odd', 'rev', 'cw', 'ccw'][Math.floor(Math.random() * 6)]; let ans; let text;
    if (kind === 'opp') { ans = seq.map((x) => QOPP[x]); text = `จงสลับ ${S} ในทิศทางตรงกันข้าม`; }
    else if (kind === 'even') { ans = seq.map((x, k) => (k % 2 === 1 ? QOPP[x] : x)); text = `จงเปลี่ยนทิศทางตรงข้ามเป็นตำแหน่งที่ลงเลขคู่ของ ${S}`; }
    else if (kind === 'odd') { ans = seq.map((x, k) => (k % 2 === 0 ? QOPP[x] : x)); text = `จงเปลี่ยนทิศทางตรงข้ามเป็นตำแหน่งที่ลงเลขคี่ของ ${S}`; }
    else if (kind === 'rev') { ans = [...seq].reverse(); text = `จงเรียงลำดับใหม่จากหลังไปหน้าของ ${S}`; }
    else if (kind === 'cw') { ans = seq.map((x) => QCW[x]); text = `จงวนรอบลูกศรไปตามเข็มนาฬิกา 1 รอบ ของ ${S}`; }
    else { ans = seq.map((x) => QCCW[x]); text = `จงวนรอบลูกศรทวนเข็มนาฬิกา 1 รอบ ของ ${S}`; }
    if (ans.join('') !== seq.join('')) return { kind, seq, ans, text };
  }
}
const QMAP = { '⬅': 'L', '←': 'L', '<': 'L', '⬆': 'U', '↑': 'U', '^': 'U', '⬇': 'D', '↓': 'D', v: 'D', '➡': 'R', '→': 'R', '>': 'R' };
const QWORDS = { ซ้าย: 'L', left: 'L', ขึ้น: 'U', บน: 'U', up: 'U', ลง: 'D', ล่าง: 'D', down: 'D', ขวา: 'R', right: 'R' };
function parseArrows(text) {
  const t = String(text).toLowerCase().replace(/:arrow_left:/g, '⬅').replace(/:arrow_up:/g, '⬆').replace(/:arrow_down:/g, '⬇').replace(/:arrow_right:/g, '➡').replace(/\uFE0F/g, '').trim();
  const out = [];
  for (const tok of t.split(/[\s,]+/).filter(Boolean)) {
    if (QWORDS[tok]) { out.push(QWORDS[tok]); continue; }
    for (const ch of tok) { const d = QMAP[ch]; if (!d) return null; out.push(d); }
  }
  return out.length ? out : null;
}
function qteLobby(game) {
  const ps = [...game.players.entries()]; const ready = ps.filter(([, v]) => v.ready).length;
  const e = new EmbedBuilder().setColor(0x8b5cf6).setTitle(`🎮 QTE — ${game.title}`).setDescription(
    `${game.note ? `${game.note}\n\n` : ''}เกม: **เรียงลูกศร** · ${game.rounds} รอบ · ${game.time} วินาที/รอบ · ลูกศร ${game.length} ตัว · ตอบได้ ${game.tries} ครั้ง/รอบ\n`
    + 'กด 🙋 เข้าร่วม (หรือพิมพ์ `/qte` option `join`) แล้วกด ✅ เมื่อพร้อม — DM จะเป็นคนกดเริ่ม')
    .addFields({ name: `ผู้เข้าร่วม ${ps.length} คน · พร้อมแล้ว ${ready}`, value: ps.length ? ps.map(([id, v]) => `${v.ready ? '✅' : '⏳'} <@${id}>`).join('\n').slice(0, 1000) : 'ยังไม่มีใครเข้าร่วม' });
  return { embeds: [e], components: [
    new ActionRowBuilder().addComponents(evBtn('qt:join', 'เข้าร่วม', '🙋', ButtonStyle.Primary), evBtn('qt:ready', 'เตรียมพร้อม / ยกเลิกพร้อม', '✅', ButtonStyle.Success), evBtn('qt:leave', 'ออก', '🚪')),
    new ActionRowBuilder().addComponents(evBtn('qt:remind', 'ถามความพร้อม (DM)', '📣'), evBtn('qt:start', 'เริ่ม (DM)', '▶️', ButtonStyle.Danger), evBtn('qt:cancel', 'ยกเลิก (DM)', '❌')),
  ] };
}
const qteLoading = (game, bar) => new EmbedBuilder().setColor(0xf59e0b).setTitle(`⏳ LOADING QTE  ${bar}`).setDescription([
  '**📖 วิธีเล่น: เรียงลูกศร**',
  '1️⃣ บอทประกาศโจทย์ลูกศร เช่น "จงสลับ ➡️⬇️ ในทิศทางตรงกันข้าม" โจทย์ไม่ซ้ำกันแต่ละรอบ',
  '2️⃣ คิดผลลัพธ์ แล้วพิมพ์ **ลูกศรเรียงต่อกัน** ลงแชทให้เร็วที่สุด เช่น ⬅️⬆️',
  `3️⃣ ตอบได้ ${game.tries} ครั้งต่อรอบ — ถูกบอทติ๊ก ✅ ผิดติ๊ก ❌ (พิมพ์ ⬅️⬆️⬇️➡️ หรือ ← ↑ ↓ → หรือคำว่า ซ้าย ขึ้น ลง ขวา ก็ได้)`,
  `4️⃣ มี ${game.rounds} รอบ รอบละ ${game.time} วินาที บอทจะนับถอยหลังในแชท`,
  '5️⃣ จบเกมบอทสรุปว่าใครผ่าน (ถูกทุกรอบ) พร้อมแท็กชื่อ',
  '', 'เตรียมตัวให้พร้อม... เกมกำลังจะเริ่ม!']).setFooter({ text: `ผู้เล่น ${game.players.size} คน` });
const qteAllDone = (game, rd) => [...game.players.keys()].every((u) => { const r = rd.tries.get(u); return r && (r.ok || r.n >= game.tries); });
async function runQte(game, ch) {
  const names = (ids) => ids.map((u) => `<@${u}>`).join(' ') || '—';
  try {
    game.phase = 'loading';
    for (let n = 0; n <= 5; n++) {
      if (game.cancelled) return;
      await game.lobbyMsg.edit({ content: '', embeds: [qteLoading(game, `${'▰'.repeat(n)}${'▱'.repeat(5 - n)}`)], components: [] }).catch(() => {});
      await qsleep(2000);
    }
    for (const c of ['# 3', '# 2', '# 1']) { if (game.cancelled) return; await ch.send(c).catch(() => {}); await qsleep(1000); }
    if (game.cancelled) return;
    await ch.send('# 🚀 GO!').catch(() => {});
    for (let r = 1; r <= game.rounds; r++) {
      if (game.cancelled) return;
      const puzzle = makePuzzle(game.length); const rd = { n: r, puzzle, startedAt: Date.now(), tries: new Map() };
      game.round = rd; game.phase = 'play';
      await ch.send({ content: `**🎯 รอบ ${r}/${game.rounds}** · ⏱️ ${game.time} วินาที\n## ${puzzle.text}\nพิมพ์คำตอบเป็นลูกศรเรียงต่อกันลงแชทเลย!`, allowedMentions: { parse: [] } }).catch(() => {});
      const end = rd.startedAt + game.time * 1000; const posted = new Set();
      while (Date.now() < end && !game.cancelled && !qteAllDone(game, rd)) {
        const left = Math.ceil((end - Date.now()) / 1000);
        for (const m of [30, 20, 10, 5, 4, 3, 2, 1]) if (m < game.time && left <= m && !posted.has(m)) { posted.add(m); await ch.send(`⏳ **${m}**`).catch(() => {}); }
        await qsleep(250);
      }
      if (game.cancelled) return;
      game.phase = 'between';
      for (const u of game.players.keys()) { const t = rd.tries.get(u); (game.scores.get(u) || game.scores.set(u, []).get(u)).push({ ok: !!t?.ok, t: t?.t ?? null }); }
      const okIds = [...game.players.keys()].filter((u) => rd.tries.get(u)?.ok); const noIds = [...game.players.keys()].filter((u) => !rd.tries.get(u)?.ok);
      await ch.send({ content: `⏰ ${qteAllDone(game, rd) ? 'ทุกคนตอบครบแล้ว' : 'หมดเวลา!'}${game.rounds > 1 ? `\n**รอบ ${r}** — ✅ ${names(okIds)}  ❌ ${names(noIds)}` : ''}`, allowedMentions: { parse: [] } }).catch(() => {});
      await qsleep(1500);
    }
    const rows = [...game.players.keys()].map((u) => { const res = game.scores.get(u) || []; return { u, res, pass: res.length === game.rounds && res.every((x) => x.ok), ok: res.filter((x) => x.ok).length, time: res.reduce((a, x) => a + (x.t || 0), 0) }; });
    const pass = rows.filter((x) => x.pass).sort((a, b) => a.time - b.time); const fail = rows.filter((x) => !x.pass);
    const e = new EmbedBuilder().setColor(pass.length ? 0x22c55e : 0xef4444).setTitle('🏁 สรุปผล QTE')
      .addFields({ name: `✅ ผ่าน (${pass.length})`, value: pass.map((x, k) => `${k + 1}. <@${x.u}> — ${(x.time / 1000).toFixed(1)} วิ`).join('\n').slice(0, 1000) || 'ไม่มี' },
        { name: `❌ ไม่ผ่าน (${fail.length})`, value: fail.map((x) => `<@${x.u}> — ถูก ${x.ok}/${game.rounds} รอบ`).join('\n').slice(0, 1000) || 'ไม่มี' });
    await ch.send({ content: `🏁 สรุปผล QTE — ผ่าน: ${names(pass.map((x) => x.u))} | ไม่ผ่าน: ${names(fail.map((x) => x.u))}`, embeds: [e], allowedMentions: { users: [...game.players.keys()] } }).catch(() => {});
    await game.lobbyMsg.edit({ content: '', embeds: [new EmbedBuilder().setColor(0x6b7280).setTitle(`🎮 QTE — ${game.title} (จบแล้ว)`)], components: [] }).catch(() => {});
  } finally { game.phase = 'done'; if (qtes.get(game.channelId) === game) qtes.delete(game.channelId); }
}
async function qteAnswer(msg, game) {
  const rd = game.round; if (!rd || game.phase !== 'play') return;
  const rec = rd.tries.get(msg.author.id) || { n: 0, ok: false, t: null };
  if (rec.ok || rec.n >= game.tries) return;
  const ans = parseArrows(msg.content || ''); if (!ans) return;
  rec.n += 1; const ok = ans.join('') === rd.puzzle.ans.join('');
  if (ok) { rec.ok = true; rec.t = Date.now() - rd.startedAt; }
  rd.tries.set(msg.author.id, rec);
  await msg.react(ok ? '✅' : '❌').catch(() => {});
}
function qteRemind(game, ch) {
  const wait = [...game.players.entries()].filter(([, v]) => !v.ready).map(([id]) => `<@${id}>`);
  return ch.send({ content: `📣 **เช็คความพร้อม QTE!** ${wait.length ? `ยังไม่พร้อม: ${wait.join(' ')} — กดปุ่ม ✅ ได้เลย` : 'ทุกคนพร้อมแล้ว 🎉 รอ DM กดเริ่ม'}`, allowedMentions: { users: [...game.players.keys()] } });
}
function qteLobbyFor(i, g) {
  const game = qtes.get(i.channelId); if (!game || game.phase !== 'lobby') throw new UErr('ช่องนี้ไม่มี QTE ที่เปิดรับอยู่ (DM ประกาศด้วย /qte option: create)');
  return game;
}
async function qteComponent(i, g, a) {
  const game = qteLobbyFor(i, g); const dm = isDM(i.member, g); const uid = i.user.id;
  const needDM = () => { if (!dm) throw new UErr(DMONLY); };
  if (a === 'join') { if (!game.players.has(uid)) { if (game.players.size >= 30) throw new UErr('เต็มแล้ว (สูงสุด 30 คน)'); game.players.set(uid, { ready: false }); } return i.update(qteLobby(game)); }
  if (a === 'leave') { game.players.delete(uid); return i.update(qteLobby(game)); }
  if (a === 'ready') { const p = game.players.get(uid); if (!p) throw new UErr('กด 🙋 เข้าร่วมก่อน'); p.ready = !p.ready; return i.update(qteLobby(game)); }
  if (a === 'remind') { needDM(); await i.deferUpdate(); return qteRemind(game, i.channel); }
  if (a === 'start') { needDM(); if (!game.players.size) throw new UErr('ยังไม่มีผู้เข้าร่วม'); await i.deferUpdate(); runQte(game, i.channel).catch((e) => { lastError = { t: Date.now(), where: 'qte', msg: String(e?.message || e) }; console.error(e); }); return undefined; }
  if (a === 'cancel') { needDM(); game.cancelled = true; qtes.delete(game.channelId); return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0x6b7280).setTitle('❌ ยกเลิก QTE แล้ว')], components: [] }); }
  return undefined;
}
COMMANDS.push({
  name: 'qte', module: 'qte',
  build() {
    return new SlashCommandBuilder().setName('qte').setDescription('มินิเกม QTE: ประกาศ เข้าร่วม เตรียมพร้อม เริ่ม (คล้าย /combat)')
      .addSubcommand((sc) => sc.setName('create').setDescription('(DM) ประกาศ QTE ในช่องนี้ แล้วให้ผู้เล่นกดเข้าร่วม')
        .addStringOption((o) => o.setName('game').setDescription('เกม').addChoices({ name: 'เรียงลูกศร (พิมพ์ลูกศรตอบ)', value: 'arrows' }))
        .addIntegerOption((o) => o.setName('time').setDescription('เวลาต่อรอบ (วินาที) ค่าเริ่มต้น 15').setMinValue(5).setMaxValue(120))
        .addIntegerOption((o) => o.setName('rounds').setDescription('จำนวนรอบ ค่าเริ่มต้น 1').setMinValue(1).setMaxValue(5))
        .addIntegerOption((o) => o.setName('length').setDescription('จำนวนลูกศรต่อโจทย์ ค่าเริ่มต้น 5').setMinValue(3).setMaxValue(8))
        .addIntegerOption((o) => o.setName('tries').setDescription('ตอบได้กี่ครั้งต่อรอบ ค่าเริ่มต้น 1').setMinValue(1).setMaxValue(3))
        .addStringOption((o) => o.setName('title').setDescription('ชื่อเหตุการณ์ เช่น หนีหินถล่ม').setMaxLength(60))
        .addStringOption((o) => o.setName('note').setDescription('คำบรรยายเหตุการณ์').setMaxLength(300)))
      .addSubcommand((sc) => sc.setName('join').setDescription('เข้าร่วม QTE ของช่องนี้'))
      .addSubcommand((sc) => sc.setName('leave').setDescription('ออกจาก QTE ของช่องนี้'))
      .addSubcommand((sc) => sc.setName('ready').setDescription('เตรียมพร้อม / ยกเลิกพร้อม'))
      .addSubcommand((sc) => sc.setName('remind').setDescription('(DM) ประกาศถามความพร้อม แท็กคนที่ยังไม่พร้อม'))
      .addSubcommand((sc) => sc.setName('start').setDescription('(DM) เริ่ม QTE (กดได้แม้บางคนยังไม่พร้อม)'))
      .addSubcommand((sc) => sc.setName('cancel').setDescription('(DM) ยกเลิก QTE ของช่องนี้'))
      .addSubcommand((sc) => sc.setName('status').setDescription('ดูสถานะ QTE ของช่องนี้'));
  },
  async run(i, g) {
    const sub = i.options.getSubcommand(); const dm = isDM(i.member, g); const uid = i.user.id; const cur = qtes.get(i.channelId);
    if (sub === 'create') {
      if (!dm) throw new UErr(DMONLY); if (cur) throw new UErr('ช่องนี้มี QTE อยู่แล้ว (ยกเลิกด้วย /qte option: cancel)');
      const game = { guildId: i.guild.id, channelId: i.channelId, host: uid, phase: 'lobby', cancelled: false, players: new Map(), scores: new Map(), round: null,
        title: i.options.getString('title') || 'เรียงลูกศร', note: i.options.getString('note') || '', time: i.options.getInteger('time') || 15,
        rounds: i.options.getInteger('rounds') || 1, length: i.options.getInteger('length') || 5, tries: i.options.getInteger('tries') || 1 };
      try { game.lobbyMsg = await i.channel.send(qteLobby(game)); } catch { throw new UErr('บอทส่งข้อความในช่องนี้ไม่ได้ — ตรวจสิทธิ์ Send Messages'); }
      qtes.set(i.channelId, game); return reply(i, '📣 ประกาศ QTE แล้ว — รอผู้เล่นกดเข้าร่วม แล้วกด ▶️ เริ่ม เมื่อพร้อม');
    }
    if (sub === 'status') {
      if (!cur) return reply(i, 'ช่องนี้ไม่มี QTE');
      return reply(i, `🎮 QTE **${cur.title}** — สถานะ: ${{ lobby: 'เปิดรับผู้เล่น', loading: 'กำลังโหลด', play: `กำลังเล่นรอบ ${cur.round?.n}/${cur.rounds}`, between: 'พักระหว่างรอบ' }[cur.phase] || cur.phase} · ผู้เล่น ${cur.players.size} คน`);
    }
    if (sub === 'cancel') {
      if (!dm) throw new UErr(DMONLY); if (!cur) throw new UErr('ช่องนี้ไม่มี QTE'); cur.cancelled = true; qtes.delete(i.channelId);
      await cur.lobbyMsg?.edit({ content: '', embeds: [new EmbedBuilder().setColor(0x6b7280).setTitle('❌ ยกเลิก QTE แล้ว')], components: [] }).catch(() => {}); return reply(i, '❌ ยกเลิก QTE แล้ว');
    }
    const game = qteLobbyFor(i, g); const refresh = () => game.lobbyMsg.edit(qteLobby(game)).catch(() => {});
    if (sub === 'join') { if (game.players.has(uid)) throw new UErr('คุณเข้าร่วมแล้ว'); if (game.players.size >= 30) throw new UErr('เต็มแล้ว (สูงสุด 30 คน)'); game.players.set(uid, { ready: false }); await refresh(); return reply(i, '🙋 เข้าร่วม QTE แล้ว — กดปุ่ม ✅ ในประกาศเมื่อพร้อม (หรือ /qte option: ready)'); }
    if (sub === 'leave') { game.players.delete(uid); await refresh(); return reply(i, '🚪 ออกจาก QTE แล้ว'); }
    if (sub === 'ready') { const p = game.players.get(uid); if (!p) throw new UErr('เข้าร่วมก่อนด้วย /qte option: join'); p.ready = !p.ready; await refresh(); return reply(i, p.ready ? '✅ คุณพร้อมแล้ว' : '⏳ ยกเลิกสถานะพร้อมแล้ว'); }
    if (!dm) throw new UErr(DMONLY);
    if (sub === 'remind') { await qteRemind(game, i.channel); return reply(i, '📣 ประกาศถามความพร้อมแล้ว'); }
    if (sub === 'start') { if (!game.players.size) throw new UErr('ยังไม่มีผู้เข้าร่วม'); runQte(game, i.channel).catch((e) => { lastError = { t: Date.now(), where: 'qte', msg: String(e?.message || e) }; console.error(e); }); return reply(i, '▶️ เริ่ม QTE แล้ว'); }
    return undefined;
  },
});

// ---------- /dm ----------
COMMANDS.push({
  name: 'dm',
  build(g) {
    const F = g.settings.features; const M = g.settings.modules;
    const b = new SlashCommandBuilder().setName('dm').setDescription('เครื่องมือสำหรับ DM');
    if (M.inventory) {
      b.addSubcommandGroup((gr) => gr.setName('item').setDescription('สร้างและจัดการไอเท็ม')
        .addSubcommand((s) => {
          s.setName('create').setDescription('สร้างไอเท็มในแคตตาล็อก')
            .addStringOption((o) => o.setName('name').setDescription('ชื่อไอเท็ม').setRequired(true).setMaxLength(50))
            .addStringOption((o) => o.setName('description').setDescription('คำอธิบาย').setMaxLength(200));
          if (F.hp) s.addStringOption((o) => o.setName('heal').setDescription('สูตรฟื้น HP เมื่อใช้ เช่น 2d4+2'));
          return s;
        })
        .addSubcommand((s) => s.setName('delete').setDescription('ลบไอเท็มออกจากแคตตาล็อก')
          .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true)))
        .addSubcommand((s) => s.setName('give').setDescription('ให้ไอเท็มแก่ผู้เล่น')
          .addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true))
          .addStringOption((o) => o.setName('item').setDescription('ชื่อไอเท็ม').setRequired(true).setAutocomplete(true))
          .addIntegerOption((o) => o.setName('amount').setDescription('จำนวน').setMinValue(1)))
        .addSubcommand((s) => s.setName('list').setDescription('ดูแคตตาล็อกไอเท็ม')));
    }
    if (M.combat) {
      b.addSubcommandGroup((gr) => gr.setName('enemy').setDescription('จัดการศัตรู/NPC ในการต่อสู้ของช่องนี้')
        .addSubcommand((s) => s.setName('add').setDescription('เพิ่มศัตรูชั่วคราว')
          .addStringOption((o) => o.setName('name').setDescription('ชื่อศัตรู').setRequired(true).setMaxLength(40))
          .addIntegerOption((o) => o.setName('hp').setDescription('HP').setRequired(true).setMinValue(1))
          .addIntegerOption((o) => o.setName('ac').setDescription('AC').setRequired(true).setMinValue(0))
          .addIntegerOption((o) => o.setName('count').setDescription('จำนวนตัว (ค่าเริ่มต้น 1)').setMinValue(1).setMaxValue(10)))
        .addSubcommand((s) => s.setName('addnpc').setDescription('นำ NPC ที่สร้างไว้เข้าการต่อสู้ (ใช้ HP/สถานะของ NPC จริง)')
          .addStringOption((o) => o.setName('npc').setDescription('ชื่อ NPC').setRequired(true).setAutocomplete(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('นำศัตรู/NPC ออกจากการต่อสู้')
          .addStringOption((o) => o.setName('target').setDescription('ชื่อ').setRequired(true).setAutocomplete(true))));
    }
    if (F.level || F.money || M.inventory) {
      b.addSubcommand((s) => {
        s.setName('reward').setDescription('แจกรางวัลให้ผู้เล่น').addUserOption((o) => o.setName('user').setDescription('ผู้รับ').setRequired(true));
        if (F.level) s.addIntegerOption((o) => o.setName('xp').setDescription('EXP'));
        if (F.money) s.addIntegerOption((o) => o.setName('gold').setDescription('เงิน'));
        if (M.inventory) s.addStringOption((o) => o.setName('item').setDescription('ไอเท็ม').setAutocomplete(true)).addIntegerOption((o) => o.setName('amount').setDescription('จำนวนไอเท็ม').setMinValue(1));
        return s;
      });
    }
    b.addSubcommand((s) => s.setName('secretroll').setDescription('ทอยลับ เห็นเฉพาะคุณ').addStringOption((o) => o.setName('formula').setDescription('สูตรทอย').setRequired(true)));
    return b;
  },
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
      if (sub === 'addnpc') {
        const npc = needNpc(g, i.options.getString('npc', true));
        if (cb.order.some((e) => e.npcId === npc.id)) throw new UErr('NPC ตัวนี้อยู่ในการต่อสู้แล้ว');
        const k = statKey(g, g.settings.ruleset.initStat); const r = rollFx(g, npc, `1d20${k && g.settings.features.stats ? '+' + k : ''}`);
        cb.order.push({ id: newId(), kind: 'npc', npcId: npc.id, name: npc.name, init: r.total }); sortOrder(cb); save();
        return i.reply({ content: `🎭 **${npc.name}** เข้าสู่การต่อสู้ — initiative ${r.text} = **${r.total}**`, embeds: [boardEmbed(g, cb)] });
      }
      if (sub === 'remove') {
        const e = findEntry(cb, i.options.getString('target', true)); if (!e || e.kind === 'pc') throw new UErr('ไม่พบศัตรู/NPC นี้');
        if (cb.cur === e.id) cb.cur = null; cb.order = cb.order.filter((x) => x.id !== e.id); save(); return reply(i, `🗑️ นำ **${e.name}** ออกแล้ว`);
      }
    }
    if (sub === 'reward') {
      const F = g.settings.features; const t = i.options.getUser('user', true); const c = activeChar(g, t.id); if (!c) throw new UErr('ผู้เล่นคนนี้ยังไม่มีตัวละคร');
      const xp = F.level ? (i.options.getInteger('xp') || 0) : 0; const gold = F.money ? (i.options.getInteger('gold') || 0) : 0;
      const item = g.settings.modules.inventory ? i.options.getString('item') : null; const n = i.options.getInteger('amount') || 1;
      const parts = []; let up = 0;
      if (xp) { up = addXp(g, c, xp); parts.push(`EXP ${fmtMod(xp)}`); }
      if (gold) { c.gold = Math.max(0, c.gold + gold); parts.push(`🪙 ${fmtMod(gold)} ${g.settings.ruleset.currency}`); }
      if (item) { invAdd(c, g.items[ikey(item)]?.name || item, n); parts.push(`${item} ×${n}`); }
      if (!parts.length) throw new UErr('ระบุรางวัลอย่างน้อย 1 อย่าง');
      logA(g, i, `รางวัลแก่ ${c.name}: ${parts.join(', ')}`);
      return i.reply({ content: `🏆 **${c.name}** (<@${t.id}>) ได้รับ: ${parts.join(' · ')}${up ? `\n🎉 เลเวลอัป! ตอนนี้ Lv ${c.level}` : ''}`, allowedMentions: { parse: [] } });
    }
    if (sub === 'secretroll') {
      const r = rollFx(g, activeChar(g, i.user.id), i.options.getString('formula', true));
      return reply(i, `🤫 ${r.text} = **${r.total}**`);
    }
  },
});

// ---------- /say และ /autosay ----------
COMMANDS.push({
  name: 'say', module: 'autosay',
  build() {
    return new SlashCommandBuilder().setName('say').setDescription('ให้ตัวละครของคุณพูดในช่องนี้')
      .addStringOption((o) => o.setName('text').setDescription('ข้อความ').setRequired(true).setMaxLength(1900));
  },
  async run(i, g) {
    const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร ใช้ /character create');
    await i.deferReply({ flags: EPH });
    const sent = await sendAs(i.channel, c, i.user, { content: compose(headerOf(g, c), i.options.getString('text', true), '', c, envFootOf(g, c)), allowedMentions: { parse: [] } });
    rememberMsg(g, sent.id, i.user.id, c);
    await i.deleteReply();
  },
});
COMMANDS.push({
  name: 'autosay', module: 'autosay',
  build() {
    return new SlashCommandBuilder().setName('autosay').setDescription('ระบบพูดแทนตัวละครอัตโนมัติ')
      .addSubcommand((s) => s.setName('toggle').setDescription('เปิด/ปิด Auto Say ให้ตัวคุณเอง'))
      .addSubcommand((s) => s.setName('status').setDescription('ดูสถานะ Auto Say ของคุณ (DM จะเห็นรายการ NPC พร้อมหมายเลข)'))
      .addSubcommand((s) => s.setName('header').setDescription('เปิด/ปิดกล่องสรุป HP/สถานะ บนข้อความของตัวละครที่ใช้อยู่'))
      .addSubcommand((s) => s.setName('edit').setDescription('แก้ข้อความที่ตัวละครของคุณพูดไปแล้ว (ใช้ในช่องเดียวกับข้อความ)')
        .addStringOption((o) => o.setName('message').setDescription('ไอดีหรือลิงก์ข้อความ').setRequired(true))
        .addStringOption((o) => o.setName('text').setDescription('ข้อความใหม่').setRequired(true).setMaxLength(1900)));
  },
  async run(i, g) {
    const sub = i.options.getSubcommand(); const u = U(g, i.user.id);
    if (sub === 'toggle') { u.autosay = u.autosay === false; save(); return reply(i, u.autosay ? '🟢 เปิด Auto Say ของคุณแล้ว' : '⚫ ปิด Auto Say ของคุณแล้ว (ข้อความจะส่งปกติ)'); }
    if (sub === 'header') {
      const c = activeChar(g, i.user.id); if (!c) throw new UErr('ยังไม่มีตัวละคร');
      c.hideHeader = !c.hideHeader; save();
      return reply(i, c.hideHeader ? `🙈 ปิดกล่องสรุป HP/สถานะบนข้อความของ **${c.name}** แล้ว` : `👁️ เปิดกล่องสรุป HP/สถานะบนข้อความของ **${c.name}** แล้ว`);
    }
    if (sub === 'status') {
      const c = activeChar(g, i.user.id);
      const npcs = isDM(i.member, g) && Object.keys(g.npcs).length ? `\nNPC (พิมพ์ \`npc<เลข> ข้อความ\` เพื่อให้พูด): ${Object.values(g.npcs).sort((a, b) => a.no - b.no).map((n) => `${n.no}=${n.name}`).join(', ')}` : '';
      return reply(i, `Auto Say ของคุณ: ${u.autosay === false ? '⚫ ปิด' : '🟢 เปิด'}\nตัวละครที่ใช้พูด: ${c ? `**${c.name}**${c.hideHeader ? ' (ปิดกล่องสรุป)' : ''}` : 'ยังไม่มี'}\nช่องนี้ใช้ Auto Say: ${g.settings.autosay.enabled && autosayCovers(g, i.channel) ? '🟢 ใช่' : '⚫ ไม่'}\nพิมพ์ \`#\`, \`-#\` หรือ \`d\` นำหน้าข้อความ = ไม่ถูกแทนที่ (คุยนอกบท)${npcs}`);
    }
    const id = String(i.options.getString('message', true)).match(/(\d{17,20})\s*$/)?.[1]; const m = id && g.msgMap[id];
    if (!m) throw new UErr('ไม่พบข้อความนี้ (ต้องเป็นข้อความที่บอทส่งแทนตัวละคร)');
    if (m.userId !== i.user.id && !isDM(i.member, g)) throw new UErr('แก้ได้เฉพาะข้อความของตัวเอง');
    await i.deferReply({ flags: EPH });
    const ent = g.users[m.userId]?.chars[m.charId] || g.npcs[m.charId];
    try {
      const wh = await getWebhook(i.channel);
      await wh.editMessage(id, { content: compose(headerOf(g, ent), i.options.getString('text', true), m.rl || '', ent, envFootOf(g, ent)), threadId: i.channel.isThread() ? i.channel.id : undefined, allowedMentions: { parse: [] } });
    } catch { throw new UErr('แก้ไม่สำเร็จ — ต้องใช้คำสั่งนี้ในช่องเดียวกับข้อความนั้น'); }
    return i.editReply('✅ แก้ข้อความแล้ว (กล่องสรุปอัปเดตเป็นค่าล่าสุด)');
  },
});

// ---------- /admin ----------
function panelPayload(g) {
  const s = g.settings; const rs = s.ruleset;
  const e = new EmbedBuilder().setColor(COLOR).setTitle('⚙️ แผงตั้งค่าระบบ')
    .setDescription('ติ๊กไว้ = เปิด · ระบบที่ปิดจะไม่แสดงในชีทตัวละคร ฟอร์มแก้ไข และคำสั่งที่เกี่ยวข้อง (ข้อมูลยังอยู่ครบ เปิดกลับมาได้)')
    .addFields(
      { name: 'ค่าพื้นฐาน', value: `❤️ HP เริ่มต้น **${rs.hp}** (+${rs.hpPerLevel}/เลเวล) · 🪙 เงินเริ่มต้น **${rs.gold}** ${rs.currency} · EXP ต่อเลเวล ×${rs.xpPerLevel}\n📊 สถิติ: ${rs.stats.join(', ')} (เริ่มที่ ${rs.base}) · โบนัส: ${rs.modMode === 'dnd' ? 'แบบ D&D' : 'ค่าตรง ๆ'} · initiative: ${rs.initStat}` },
      { name: 'ที่เก็บบนคลาวด์ (Discord — ไม่กินพื้นที่โฮสต์)', value: `🖼️ รูป: ${s.storageChannel ? `<#${s.storageChannel}>` : 'บอทสร้างให้ตอนอัปโหลดรูปครั้งแรก'}\n📦 ไฟล์สำรอง: ${s.backupChannel ? `<#${s.backupChannel}>` : 'บอทสร้างให้เมื่อมีข้อมูลผู้เล่น'}` },
    );
  const sel = (id, ph, map, desc, state) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(ph)
    .setMinValues(0).setMaxValues(Object.keys(map).length)
    .addOptions(Object.entries(map).map(([k, label]) => ({ label: typeof label === 'string' ? label : label.label, value: k, description: desc[k]?.slice(0, 100), default: !!state(k) }))));
  const sw = Object.fromEntries(Object.entries(SETTING_KEYS).map(([k, d]) => [k, { label: d.label }]));
  return {
    embeds: [e],
    components: [
      sel('ap:modules', 'โมดูลระบบ (ติ๊ก = เปิด)', MODULES, MODULE_DESC, (k) => s.modules[k]),
      sel('ap:features', 'องค์ประกอบของชีทตัวละคร (ติ๊ก = เปิด)', FEATURES, FEATURE_DESC, (k) => s.features[k]),
      sel('ap:switches', 'สวิตช์ฟีเจอร์ย่อย (ติ๊ก = เปิด)', sw, {}, (k) => SETTING_KEYS[k].o(s)[SETTING_KEYS[k].k]),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ap:base').setLabel('ค่าพื้นฐาน (HP / เงิน / EXP)').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('ap:stats').setLabel('ชื่อสถิติ').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('ap:refresh').setLabel('รีเฟรช').setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}
async function adminComponent(i, g, a) {
  if (!isAdmin(i.member)) throw new UErr('ใช้ได้เฉพาะแอดมิน (ต้องมีสิทธิ์ Manage Server)');
  const s = g.settings; const rs = s.ruleset;
  if (i.isStringSelectMenu()) {
    await i.deferUpdate();
    if (a === 'modules') for (const k of Object.keys(MODULES)) s.modules[k] = i.values.includes(k);
    else if (a === 'features') for (const k of Object.keys(FEATURES)) s.features[k] = i.values.includes(k);
    else if (a === 'switches') for (const [k, d] of Object.entries(SETTING_KEYS)) d.o(s)[d.k] = i.values.includes(k);
    logA(g, i, `ปรับแผงตั้งค่า (${a})`);
    await syncCommands(i.guild).catch((e) => console.error('sync:', e.message));
    return i.editReply(panelPayload(g));
  }
  if (i.isButton()) {
    if (a === 'refresh') return i.update(panelPayload(g));
    const S = TextInputStyle.Short; const row = (id, label, val) => new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label.slice(0, 45)).setStyle(S).setRequired(true).setValue(String(val)));
    if (a === 'base') {
      return i.showModal(new ModalBuilder().setCustomId('ap:base').setTitle('ค่าพื้นฐาน').addComponents(
        row('hp', 'HP สูงสุดพื้นฐานของตัวละครใหม่', rs.hp), row('hpl', 'HP ที่เพิ่มต่อเลเวล', rs.hpPerLevel), row('gold', 'เงินเริ่มต้น', rs.gold),
        row('cur', 'ชื่อสกุลเงิน เช่น เหรียญ / ทอง', rs.currency), row('xpl', 'EXP ต่อเลเวล (เลเวล × ค่านี้)', rs.xpPerLevel)));
    }
    if (a === 'stats') {
      return i.showModal(new ModalBuilder().setCustomId('ap:stats').setTitle('ชื่อสถิติและกฎ').addComponents(
        row('names', 'ชื่อสถิติ คั่นด้วยจุลภาค (1-12 ชื่อ)', rs.stats.join(',')), row('base', 'ค่าสถิติเริ่มต้น', rs.base),
        row('mode', 'โบนัส: dnd (ค่า-10)/2 หรือ flat (ค่าตรง ๆ)', rs.modMode), row('init', 'สถิติที่ใช้ทอย initiative', rs.initStat)));
    }
  }
  if (i.isModalSubmit()) {
    const f = (k) => i.fields.getTextInputValue(k).trim();
    const int = (k, min) => { const n = Number(f(k)); if (!Number.isInteger(n) || n < min) throw new UErr(`ค่า "${f(k)}" ไม่ถูกต้อง (ต้องเป็นจำนวนเต็ม ≥ ${min})`); return n; };
    if (a === 'base') { rs.hp = int('hp', 1); rs.hpPerLevel = int('hpl', 0); rs.gold = int('gold', 0); rs.xpPerLevel = int('xpl', 1); rs.currency = f('cur').slice(0, 20) || 'เหรียญ'; }
    if (a === 'stats') {
      const names = validStatNames(f('names')); const mode = f('mode').toLowerCase();
      if (!['dnd', 'flat'].includes(mode)) throw new UErr('โหมดโบนัสต้องเป็น dnd หรือ flat');
      rs.stats = names; rs.base = int('base', 0); rs.modMode = mode;
      rs.initStat = names.find((n) => n.toLowerCase() === f('init').toLowerCase()) || names[0];
    }
    logA(g, i, `แก้กฎพื้นฐาน (${a})`);
    return i.isFromMessage() ? i.update(panelPayload(g)) : i.reply({ ...panelPayload(g), flags: EPH });
  }
}
COMMANDS.push({
  name: 'admin',
  build() {
    return new SlashCommandBuilder().setName('admin').setDescription('แอดมิน: ตั้งค่า / ตรวจสถานะ / สำรองข้อมูล')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) => s.setName('panel').setDescription('แผงตั้งค่าแบบกดเลือก (เปิด/ปิดระบบ ค่าพื้นฐาน) — เริ่มที่นี่'))
      .addSubcommand((s) => s.setName('setup').setDescription('คู่มือเริ่มต้นและตรวจความพร้อม'))
      .addSubcommand((s) => s.setName('status').setDescription('ดูสถานะทั้งหมดในหน้าเดียว'))
      .addSubcommand((s) => s.setName('diagnose').setDescription('ตรวจสิทธิ์บอทและความพร้อมของระบบ'))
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
      .addSubcommand((s) => s.setName('storage').setDescription('กำหนดช่องส่วนตัวบน Discord สำหรับเก็บรูป/ไฟล์สำรอง (ไม่ตั้ง = บอทสร้างเอง)')
        .addStringOption((o) => o.setName('kind').setDescription('ชนิดที่เก็บ').setRequired(true).addChoices({ name: 'รูปตัวละคร', value: 'images' }, { name: 'ไฟล์สำรองข้อมูล', value: 'backups' }))
        .addChannelOption((o) => o.setName('channel').setDescription('ช่องข้อความที่บอทเข้าถึงได้ และคนทั่วไปไม่ควรเห็น').addChannelTypes(ChannelType.GuildText).setRequired(true)))
      .addSubcommand((s) => s.setName('cloudbackup').setDescription('สำรองข้อมูลขึ้นช่อง dnd-bot-backup บน Discord ทันที (ไม่กินพื้นที่โฮสต์)'))
      .addSubcommand((s) => s.setName('cleanup').setDescription('ล้างไฟล์สำรองในเครื่องและแคชที่ไม่จำเป็น เพื่อคืนพื้นที่โฮสต์'))
      .addSubcommand((s) => s.setName('players').setDescription('ดูรายชื่อผู้เล่นและตัวละคร'))
      .addSubcommand((s) => s.setName('edit').setDescription('แก้ชีทตัวละครแทนผู้เล่น')
        .addUserOption((o) => o.setName('user').setDescription('ผู้เล่น').setRequired(true))
        .addStringOption((o) => o.setName('field').setDescription('ช่องที่จะแก้ เช่น hp, gold, STR, name, bio').setRequired(true))
        .addStringOption((o) => o.setName('newvalue').setDescription('ค่าใหม่ (+5/-3 ได้)').setRequired(true))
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
        .addStringOption((o) => o.setName('scope').setDescription('ขอบเขต').setRequired(true).addChoices({ name: 'ตัวละครทั้งหมด', value: 'characters' }, { name: 'NPC ทั้งหมด', value: 'npcs' }, { name: 'แคตตาล็อกไอเท็ม', value: 'items' }, { name: 'ทั้งหมด (ไม่รวมการตั้งค่า)', value: 'all' }))
        .addStringOption((o) => o.setName('confirm').setDescription('พิมพ์ RESET เพื่อยืนยัน').setRequired(true)));
  },
  async run(i, g) {
    if (!isAdmin(i.member)) throw new UErr('ใช้ได้เฉพาะแอดมิน (ต้องมีสิทธิ์ Manage Server)');
    await i.deferReply({ flags: EPH });
    const sub = i.options.getSubcommand(); const s = g.settings; const rs = s.ruleset; const gid = i.guild.id;
    const say = (content) => i.editReply({ content: String(content).slice(0, 1990) });

    if (sub === 'panel') return i.editReply(panelPayload(g));
    if (sub === 'setup') {
      return say(`**🧭 เริ่มต้นใช้งาน**\n1) \`/admin panel\` → เปิด/ปิดระบบ ตั้ง HP/เงิน/EXP และชื่อสถิติ\n2) \`/admin channels\` → เพิ่มช่องหรือหมวดหมู่ที่จะให้ตัวละครพูดอัตโนมัติ\n3) \`/admin permissions\` → ตั้งบทบาท DM\n4) ผู้เล่นใช้ \`/character create\` (แนบรูปจากเครื่องได้) แล้วพิมพ์ในช่องได้เลย\n\nถ้า Auto Say ไม่ทำงาน: ตรวจ Message Content Intent ใน Developer Portal และสิทธิ์ Manage Messages / Manage Webhooks ของบอท\n\n**ผลตรวจตอนนี้**\n${diagnose(i.guild, g)}`);
    }
    if (sub === 'diagnose') return say(`**🩺 ผลตรวจระบบ**\n${diagnose(i.guild, g)}`);
    if (sub === 'status') {
      const users = Object.values(g.users); const chars = users.reduce((n, u) => n + Object.keys(u.chars).length, 0);
      let size = 0; try { size = fs.statSync(DATA_FILE).size; } catch { /* ยังไม่มีไฟล์ */ }
      const up = Math.floor(process.uptime());
      const [prjSz, nmSz, bkSz] = await Promise.all([dirSize(__dirname), dirSize(path.join(__dirname, 'node_modules')), dirSize(path.join(DATA_DIR, 'backups'))]);
      const e = new EmbedBuilder().setColor(COLOR).setTitle('📊 สถานะระบบ').addFields(
        { name: 'โมดูล', value: Object.entries(MODULES).map(([k, n]) => `${s.modules[k] ? '🟢' : '⚫'} ${n}`).join('\n') },
        { name: 'ชีทตัวละคร', value: Object.entries(FEATURES).map(([k, n]) => `${s.features[k] ? '🟢' : '⚫'} ${n}`).join('\n') },
        { name: 'สวิตช์', value: settingsText(s) },
        { name: 'ข้อมูล', value: `ผู้เล่น ${users.length} · ตัวละคร ${chars} · NPC ${Object.keys(g.npcs).length} · ไอเท็ม ${Object.keys(g.items).length} · สถานะสำเร็จรูป ${Object.keys(g.effects).length} · ช่องที่กำลังสู้ ${Object.keys(g.combats).length}` },
        { name: 'Auto Say', value: `ช่อง ${s.autosay.channels.length} · หมวดหมู่ ${s.autosay.categories.length} · ข้อความที่บันทึก ${Object.keys(g.msgMap).length}` },
        { name: 'ระบบ', value: `v${BOT_VERSION} · ${s.paused ? '⏸️ **พักอยู่**' : '▶️ ทำงานปกติ'} · ping ${client.ws.ping}ms · ออนไลน์ ${Math.floor(up / 3600)}ชม. ${Math.floor((up % 3600) / 60)}น. · RAM ${Math.round(process.memoryUsage().rss / 1048576)}MB · data ${Math.round(size / 1024)}KB\nบทบาท DM: ${s.dmRole ? `<@&${s.dmRole}>` : 'ยังไม่ตั้ง (แอดมินเป็น DM)'} · ช่องเก็บรูป: ${s.storageChannel ? `<#${s.storageChannel}>` : 'ยังไม่มี'}` },
        { name: 'ความเร็วการตอบสนอง', value: (() => {
          const a = perf.arrivals; const avg = a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0; const mx = a.length ? Math.max(...a) : 0; const lag = perf.lags.length ? Math.max(...perf.lags) : 0;
          return `คำสั่งถึงบอทช้า (เฉลี่ย/สูงสุด) **${avg}/${mx} ms** จาก ${a.length} คำสั่งล่าสุด · event loop หน่วงสูงสุด **${lag} ms** (5 นาทีล่าสุด)\nถ้าเลขเหล่านี้เกิน ~1500 ms ปัญหาอยู่ที่โฮสต์/เครือข่าย ไม่ใช่โค้ดคำสั่ง`;
        })() },
        { name: 'พื้นที่บนโฮสต์', value: `โปรเจกต์ทั้งหมด **${mb(prjSz)} MB** (ลิมิตโฮสต์ของคุณ 256 MB)\nnode_modules ${mb(nmSz)} MB · data.json ${mb(size)} MB · สำรองในเครื่อง ${mb(bkSz)} MB\nรูปและไฟล์สำรองอยู่บน Discord ไม่กินพื้นที่โฮสต์: รูป ${s.storageChannel ? `<#${s.storageChannel}>` : '—'} · สำรอง ${s.backupChannel ? `<#${s.backupChannel}>` : '—'}` },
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
      if (!key) return say(`**⚙️ สวิตช์ทั้งหมด**\n${settingsText(s)}\n\nแก้ด้วย \`/admin settings key:… value:…\` หรือใช้ \`/admin panel\``);
      const d = SETTING_KEYS[key]; const o = d.o(s); const val = i.options.getBoolean('value'); o[d.k] = val === null ? !o[d.k] : val;
      logA(g, i, `ตั้ง ${key} = ${o[d.k]}`);
      if (key === 'aliases') await syncCommands(i.guild).catch(() => {});
      return say(`${o[d.k] ? '🟢' : '⚫'} ${d.label}: **${o[d.k] ? 'เปิด' : 'ปิด'}**`);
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
    if (sub === 'storage') {
      const ch = i.options.getChannel('channel', true); const kind = i.options.getString('kind', true);
      if (kind === 'images') s.storageChannel = ch.id; else s.backupChannel = ch.id;
      logA(g, i, `ตั้งช่อง${kind === 'images' ? 'เก็บรูป' : 'สำรองข้อมูล'} ${ch.name}`);
      return say(`✅ ใช้ <#${ch.id}> ${kind === 'images' ? 'เก็บรูปตัวละคร' : 'เก็บไฟล์สำรองข้อมูล'} (ตรวจให้แน่ใจว่าบอทมองเห็น/ส่งไฟล์ได้ และคนทั่วไปไม่เห็นช่องนี้)`);
    }
    if (sub === 'cloudbackup') {
      const ch = await cloudBackup(i.guild, g, 'สั่งโดยแอดมิน');
      return say(`📦 สำรองข้อมูลขึ้น <#${ch.id}> แล้ว (เก็บไฟล์ล่าสุด 10 ไฟล์ — ไม่กินพื้นที่โฮสต์) กู้คืนด้วย /admin option:restore แนบไฟล์นั้น`);
    }
    if (sub === 'cleanup') {
      const bk = await dirSize(path.join(DATA_DIR, 'backups'));
      fs.rmSync(path.join(DATA_DIR, 'backups'), { recursive: true, force: true });
      try { fs.unlinkSync(`${DATA_FILE}.tmp`); } catch { /* ไม่มีไฟล์ */ }
      const keys = Object.keys(g.msgMap); if (keys.length > 1000) for (const k of keys.slice(0, keys.length - 1000)) delete g.msgMap[k];
      g.logs = g.logs.slice(-50); urlCache.clear(); save();
      return say(`🧹 ล้างเรียบร้อย — คืนพื้นที่จากไฟล์สำรองในเครื่อง ${mb(bk)} MB และตัดข้อมูลบันทึกเก่าที่ไม่จำเป็น\nถ้ายังเต็ม ให้ดูส่วน "พื้นที่บนโฮสต์" ที่ /admin option:status ว่าอะไรใหญ่ที่สุด`);
    }
    if (sub === 'players') {
      const l = Object.entries(g.users).filter(([, u]) => Object.keys(u.chars).length).slice(0, 25)
        .map(([id, u]) => `<@${id}> — ${Object.values(u.chars).map((c) => `${c.id === u.active ? '▶️' : ''}${c.name}${s.features.level ? ` (Lv${c.level})` : ''}`).join(', ')}`);
      return i.editReply({ content: l.join('\n') || 'ยังไม่มีผู้เล่น', allowedMentions: { parse: [] } });
    }
    if (sub === 'edit') {
      const t = i.options.getUser('user', true); const u = g.users[t.id]; if (!u) throw new UErr('ผู้เล่นคนนี้ยังไม่มีข้อมูล');
      const cn = i.options.getString('char_name'); const c = cn ? findChar(u, cn) : activeChar(g, t.id); if (!c) throw new UErr('ไม่พบตัวละคร');
      const msg = editEnt(g, c, i.options.getString('field', true), i.options.getString('newvalue', true));
      logA(g, i, `แก้ชีท ${c.name}: ${i.options.getString('field')} = ${i.options.getString('newvalue')}`); return say(msg);
    }
    if (sub === 'backup') return i.editReply({ content: '📦 ไฟล์สำรองข้อมูล (รูปตัวละครเก็บอยู่ในช่องเก็บรูป ไม่ได้อยู่ในไฟล์นี้)', files: [{ attachment: Buffer.from(JSON.stringify(g, null, 1)), name: `backup-${gid}.json` }] });
    if (sub === 'restore') {
      const att = i.options.getAttachment('file', true); if (att.size > 8_000_000) throw new UErr('ไฟล์ใหญ่เกินไป');
      let data; try { data = JSON.parse(await (await fetch(att.url)).text()); } catch { throw new UErr('อ่านไฟล์ไม่ได้'); }
      if (!data || typeof data !== 'object' || !data.settings) throw new UErr('ไฟล์สำรองไม่ถูกต้อง');
      await safeBackup(i.guild, g, 'ก่อนย้อนข้อมูล'); db.guilds[gid] = data; const ng = G(gid);
      for (const u of Object.values(ng.users)) for (const c of Object.values(u.chars)) { c.effects ||= []; c.bio ??= ''; }
      ng.logs.push({ t: Date.now(), u: i.user.id, text: 'ย้อนข้อมูลจากไฟล์สำรอง' }); save();
      await syncCommands(i.guild).catch(() => {}); return say('✅ ย้อนข้อมูลเรียบร้อย (ข้อมูลเดิมถูกสำรองไว้ให้ก่อนแล้ว)');
    }
    if (sub === 'logs') {
      const l = g.logs.slice(-15).reverse().map((x) => `<t:${Math.floor(x.t / 1000)}:R> <@${x.u}> ${x.text}`);
      return i.editReply({ content: (l.join('\n') || 'ยังไม่มีประวัติ').slice(0, 1990), allowedMentions: { parse: [] } });
    }
    if (sub === 'pause') { s.paused = i.options.getBoolean('value', true); logA(g, i, s.paused ? 'พักระบบ' : 'เลิกพักระบบ'); return say(s.paused ? '⏸️ พักระบบแล้ว (เหลือเฉพาะ /admin และ /dm)' : '▶️ ระบบกลับมาทำงานแล้ว'); }
    if (sub === 'whois') {
      const id = String(i.options.getString('message', true)).match(/(\d{17,20})\s*$/)?.[1]; const m = id && g.msgMap[id];
      if (!m) throw new UErr('ไม่พบข้อความนี้ในบันทึก');
      return i.editReply({ content: `ข้อความนี้ส่งโดย <@${m.userId}> ในนาม **${m.charName}** (<t:${Math.floor(m.t / 1000)}:R>)`, allowedMentions: { parse: [] } });
    }
    if (sub === 'reset') {
      if (i.options.getString('confirm', true) !== 'RESET') throw new UErr('พิมพ์คำว่า RESET (ตัวพิมพ์ใหญ่) ในช่อง confirm เพื่อยืนยัน');
      await safeBackup(i.guild, g, 'ก่อนล้างข้อมูล'); const sc = i.options.getString('scope', true);
      if (sc === 'characters') { g.users = {}; g.combats = {}; g.msgMap = {}; } else if (sc === 'npcs') { g.npcs = {}; g.combats = {}; } else if (sc === 'items') g.items = {};
      else { g.users = {}; g.items = {}; g.npcs = {}; g.effects = {}; g.areas = {}; g.areaLinks = {}; g.keywords = {}; g.combats = {}; g.msgMap = {}; }
      logA(g, i, `ล้างข้อมูล (${sc})`); return say('🧹 ล้างข้อมูลแล้ว (สำรองก่อนล้างไว้ให้แล้ว)');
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
    case 'npc': list = Object.values(g.npcs).map((n) => n.name); break;
    case 'area': list = Object.values(g.areas).map((a) => a.name); break;
    case 'kwname': list = Object.values(g.keywords).map((k) => k.name); break;
    case 'item': list = i.commandName === 'dm' ? Object.values(g.items).map((x) => x.name) : Object.values(activeChar(g, i.user.id)?.inv || {}).map((x) => x.name); break;
    case 'target': case 'attacker': list = (g.combats[i.channelId]?.order || []).map((e) => e.name); break;
    case 'name': if (i.commandName === 'status') list = Object.values(g.effects).map((x) => x.name); break;
    case 'effect': {
      if (i.commandName === 'npc') { const n = findNpc(g, i.options.getString('npc') || ''); list = [...(n?.effects || []).map((x) => x.name), ...Object.values(g.effects).map((x) => x.name)]; }
      else { const uid = i.options.get('user')?.value; list = ((uid && activeChar(g, uid)?.effects) || []).map((x) => x.name); }
      break;
    }
    default: break;
  }
  await i.respond([...new Set(list)].filter((x) => x.toLowerCase().includes(q)).slice(0, 25).map((x) => ({ name: x.slice(0, 100), value: x.slice(0, 100) })));
}

async function handleComponent(i) {
  const g = G(i.guild.id); const [p, a, b, c, d] = i.customId.split(':');
  if (p === 'ap') return adminComponent(i, g, a);
  if (p === 'qt') return qteComponent(i, g, a);
  if (p === 'ev') return envComponent(i, g, a, b, c, d);
  if (p === 'evm' && i.isModalSubmit()) return envModal(i, g, a, b);
  if (p === 'rl') return rollComponent(i, g, a, b);
  if (p === 'rm' && i.isModalSubmit()) return rollModal(i, g, a, b);
  if (p === 'cb') return combatComponent(i, g, a, b);
  if (p === 'es' && i.isStringSelectMenu()) return styleSelect(i, g, a, b);
  if (p === 'ee' && i.isStringSelectMenu()) return editSelect(i, g, a, b);
  if (p === 'em' && i.isModalSubmit()) return editModal(i, g, a, b, c);
}

// =============================================================================
// ตัวบอท
// =============================================================================
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

client.once('ready', async () => {
  console.log(`✅ Fatbot3000 v${BOT_VERSION} ออนไลน์แล้ว: ${client.user.tag} (${client.guilds.cache.size} เซิร์ฟเวอร์)`);
  console.log('ลิงก์เชิญบอท:', client.generateInvite({
    scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
    permissions: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ManageChannels],
  }));
  for (const guild of client.guilds.cache.values()) await restoreIfEmpty(guild).catch((e) => console.error('กู้ข้อมูลไม่สำเร็จ:', e.message));
  for (const guild of client.guilds.cache.values()) await syncCommands(guild).catch((e) => console.error(`ลงทะเบียนคำสั่งใน ${guild.name} ไม่สำเร็จ:`, e.message));
  console.log('✅ ลงทะเบียนคำสั่งเรียบร้อย');
  let lastTick = Date.now();
  setInterval(() => { const n = Date.now(); perf.lags.push(Math.max(0, n - lastTick - 1000)); lastTick = n; if (perf.lags.length > 300) perf.lags.shift(); }, 1000);
  setTimeout(periodicBackups, 2 * 60 * 1000); setInterval(periodicBackups, 6 * 3600 * 1000);
});

client.on('guildCreate', async (guild) => {
  await syncCommands(guild).catch((e) => console.error('ลงทะเบียนคำสั่งไม่สำเร็จ:', e.message));
  guild.systemChannel?.send('👋 สวัสดี! แอดมินพิมพ์ `/admin panel` เพื่อเริ่มตั้งค่า (เปิด/ปิดระบบ, HP/เงิน/EXP, ชื่อสถิติ) แล้วใช้ `/admin channels` เลือกช่อง Auto Say').catch(() => {});
});

client.on('interactionCreate', async (i) => {
  let guard = null;
  try {
    if (!i.guild) { if (i.isRepliable()) await i.reply({ content: 'ใช้ในเซิร์ฟเวอร์เท่านั้น', flags: EPH }); return; }
    if (i.isAutocomplete()) { await autocomplete(i); return; }
    if (i.isStringSelectMenu() || i.isButton() || i.isModalSubmit()) { await handleComponent(i); return; }
    if (!i.isChatInputCommand()) return;
    perf.arrivals.push(Date.now() - i.createdTimestamp); if (perf.arrivals.length > 50) perf.arrivals.shift();
    guard = ackGuard(i);
    const g = G(i.guild.id);
    const name = ALIAS_REV[i.commandName] || i.commandName;
    const def = COMMANDS.find((c) => c.name === name); if (!def) return;
    if (def.module && !g.settings.modules[def.module]) return void (await reply(i, 'ระบบนี้ถูกปิดอยู่ (แอดมินเปิดได้ที่ /admin panel)'));
    if (g.settings.paused && !['admin', 'dm'].includes(def.name)) return void (await reply(i, '⏸️ ระบบถูกพักชั่วคราวโดยแอดมิน'));
    shimOptions(i);
    await def.run(i, g);
    guard?.clear();
  } catch (e) {
    guard?.clear();
    if (i.isAutocomplete?.()) return;
    let msg;
    if (e instanceof UErr) msg = `⚠️ ${e.message}`;
    else { lastError = { t: Date.now(), where: i.commandName || i.customId, msg: String(e?.message || e) }; console.error(e); msg = '❌ เกิดข้อผิดพลาดภายในบอท (แอดมินดูรายละเอียดได้ที่ /admin status)'; }
    if (i.deferred && !i.replied) await i.editReply({ content: msg }).catch(() => {});
    else if (i.replied) await i.followUp({ content: msg, flags: EPH }).catch(() => {});
    else await i.reply({ content: msg, flags: EPH }).catch(() => {});
  }
});

client.on('messageCreate', (msg) => {
  if (!msg.guild || msg.author.bot || msg.webhookId || msg.system) return;
  const g = G(msg.guild.id); const s = g.settings; if (s.paused) return;
  // ระหว่างรอบ QTE: คำตอบของผู้เล่นที่เข้าร่วมจะอ่านจากข้อความจริง (ไม่ถูก Auto Say แทนที่) เพื่อให้บอทติ๊ก ✅/❌ ได้
  const qg = qtes.get(msg.channelId);
  if (qg && qg.phase === 'play' && qg.players.has(msg.author.id)) { enqueue(msg.channel.id, () => qteAnswer(msg, qg)); return; }
  const auto = s.modules.autosay && s.autosay.enabled && autosayCovers(g, msg.channel);
  const text = msg.content || '';
  const maybeKw = s.modules.keyword && /<@!?\d+>/.test(text) && /[+\-=]\s*[\p{L}\p{M}\p{N}_]/u.test(text);
  if (!auto && !maybeKw) return;
  enqueue(msg.channel.id, async () => {
    const replaced = auto ? await handleAutosay(msg, g) : false;
    if (!replaced) { const kw = await runKeywords(msg, g, text); if (kw) await postKeywordResult(msg, kw); }
  });
});

client.login(TOKEN).catch((e) => {
  const m = String(e?.message || e);
  if (/disallowed intents/i.test(m)) console.error('❌ ต้องเปิด "Message Content Intent" ใน Discord Developer Portal → Bot → Privileged Gateway Intents');
  else if (/invalid token|TokenInvalid/i.test(m)) console.error('❌ โทเคนไม่ถูกต้อง (ถ้าเพิ่ง Reset ให้ใช้โทเคนใหม่)');
  else console.error('❌ เข้าสู่ระบบไม่สำเร็จ:', m);
  process.exit(1);
});