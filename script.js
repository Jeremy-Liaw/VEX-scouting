'use strict';

/* =====================================================================
 * VEX 情蒐站 — 前端邏輯
 * 資料來源：Google 試算表（透過 Apps Script）。寫入先存本機佇列、再上傳，場上網路不好也能用。
 * ===================================================================== */

const CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbw-OEVV73PK9CUFWg10eEXtbEtHP3fEVgmDqYOMbwMAoa5ibs_G5Z58G0nt0wcvhxqIMQ/exec',            // ← 貼上 Apps Script「網頁應用程式」網址（/exec 結尾）；也可以在網頁「設定」裡填
  DEFAULT_TEAM: '3952B',  // 試算表 Config 分頁沒有 myTeam 時使用
  REFRESH_MS: 45000,      // 自動更新間隔
  CLASH_MIN: 10,          // Skills / 面試排程離我們的比賽少於幾分鐘就顯示警告
};

const SPEED  = ['極快', '快', '中', '慢'];            // 對應 4 3 2 1
const TOGGLE = ['超穩', '穩定', '一般', '不易成功'];   // 對應 4 3 2 1
const lvOf   = (list, t) => { const i = list.indexOf(t); return i < 0 ? 0 : 4 - i; };
const lvName = (list, v) => list[Math.min(3, Math.max(0, 4 - Math.round(v)))];

// 開場機器檢查的「結構觀察項目」。每個項目是單選（再點一次取消），可以自行增減選項與項目；
// k 是代碼（只能英文字母與數字，會存進試算表 Pits 分頁的 items 欄）
const PIT_ITEMS = [
  { k: 'chassis', label: '底盤',        opts: ['4 輪', '6 輪', '全向輪', 'Mecanum', 'H-drive', '其他'] },
  { k: 'intake',  label: '取物方式',     opts: ['滾輪吸取', '夾爪', '推板', '其他'] },
  { k: 'stack',   label: '疊放機構',     opts: ['升降臂', '滑軌', '固定高度', '無', '其他'] },
  { k: 'toggle',  label: 'Toggle 機構',  opts: ['專用機構', '用本體推', '無'] },
  { k: 'endgame', label: '終局動作',     opts: ['有', '沒有', '不確定'] },
  { k: 'build',   label: '製作品質',     opts: ['精緻', '普通', '陽春'] },
];
// 圖說的快速選項（點一下就填入）
const CAPTION_PRESETS = ['整體', '正面', '側面', '俯視', '取物機構', '疊放機構', 'Toggle 機構', '底盤'];

/* ---------- 小工具 ---------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normTeam = s => String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');
const normMatch = normTeam;
const uid = () => 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = n => String(n).padStart(2, '0');
const fmtClock = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const fmtDT = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${fmtClock(t)}`; };
const fieldLabel = f => f ? (/^\d+$/.test(f) ? '場地 ' + f : f) : '';
const metaOf = m => [fieldLabel(m.field), m.time].filter(Boolean).join(' · ');
const emptyBlock = html => `<div class="empty">${html}</div>`;
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k)    { try { localStorage.removeItem(k); } catch (e) {} },
};

let toastTimer;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 2600);
}
const warned = {};
function toastOnce(key, msg) { if (warned[key]) return; warned[key] = true; toast(msg); }

/* ---------- 資料與本機佇列 ---------- */
const EMPTY = () => ({ teams: [], schedule: [], scouting: [], pits: [], photos: [], plans: [], progress: [], config: {} });

function normalizeDB(r) {
  const d = EMPTY();
  d.teams = (r.teams || []).map(t => ({ team: normTeam(t.team), name: t.name || '', school: t.school || '' })).filter(t => t.team);
  d.schedule = (r.schedule || []).map(m => ({
    match: normMatch(m.match), red1: normTeam(m.red1), red2: normTeam(m.red2),
    blue1: normTeam(m.blue1), blue2: normTeam(m.blue2), field: String(m.field || ''), time: String(m.time || ''),
  })).filter(m => m.match);
  d.scouting = (r.scouting || []).map(s => ({
    id: String(s.id), time: Number(s.time) || 0, by: s.by || '', team: normTeam(s.team), matchRef: normMatch(s.matchRef),
    stackSpeed: s.stackSpeed || '', toggle: s.toggle || '', skills: s.skills == null ? '' : String(s.skills),
    special: s.special || '', weakness: s.weakness || '',
  }));
  d.pits = (r.pits || []).map(p => ({
    id: String(p.id), time: Number(p.time) || 0, by: p.by || '', team: normTeam(p.team),
    items: p.items && typeof p.items === 'object' ? p.items : {}, special: p.special || '', weakness: p.weakness || '',
  }));
  d.photos = (r.photos || []).map(p => ({
    id: String(p.id), time: Number(p.time) || 0, by: p.by || '', team: normTeam(p.team),
    caption: p.caption || '', source: p.source === 'pit' ? 'pit' : 'match',
  }));
  d.plans = (r.plans || []).filter(p => p && ['driving', 'auto', 'interview'].includes(p.kind)).map(p => ({
    id: String(p.id), kind: p.kind, n: Number(p.n) || 0, label: p.label || '', day: p.day || '', time: p.time || '',
    place: p.place || '', note: p.note || '', score: p.score == null ? '' : String(p.score),
    done: p.done === true || String(p.done).toUpperCase() === 'TRUE', by: p.by || '',
  }));
  d.progress = (r.progress || []).map(normMatch);
  d.config = r.config || {};
  return d;
}

let DB = normalizeDB(store.get('vsc.db', {}));
let queue = store.get('vsc.queue', []);
const net = { online: true, last: store.get('vsc.last', 0), old: false };   // old：後端 Code.gs 版本太舊
const photoCache = new Map();
const apiUrl = () => String(store.get('vsc.api', '') || CONFIG.API_URL || '').trim();
const saveDB = () => store.set('vsc.db', DB);
const saveQueue = () => { if (!store.set('vsc.queue', queue)) toastOnce('quota', '手機儲存空間不足，請盡快連上網路上傳'); };

function applyOp(db, op) {
  switch (op.action) {
    case 'scout':
      if (!db.scouting.some(r => r.id === op.id)) {
        db.scouting.push({
          id: op.id, time: op.time, by: op.by || '', team: op.team, matchRef: op.matchRef || '',
          stackSpeed: op.stackSpeed || '', toggle: op.toggle || '', skills: op.skills == null ? '' : String(op.skills),
          special: op.special || '', weakness: op.weakness || '',
        });
      }
      break;
    case 'pit':
      if (!db.pits.some(r => r.id === op.id)) {
        db.pits.push({ id: op.id, time: op.time, by: op.by || '', team: op.team, items: op.items || {}, special: op.special || '', weakness: op.weakness || '' });
      }
      break;
    case 'photo':
      if (!db.photos.some(p => p.id === op.id)) {
        db.photos.push({ id: op.id, time: op.time, by: op.by || '', team: op.team, caption: op.caption || '', source: op.source === 'pit' ? 'pit' : 'match' });
      }
      break;
    case 'setCaption': { const p = db.photos.find(x => x.id === op.id); if (p) p.caption = op.caption || ''; break; }
    case 'setNow': db.config = Object.assign({}, db.config, { nowMatch: op.match || '' }); break;
    case 'setDone':
      db.progress = db.progress.filter(m => m !== op.match);
      if (op.done) db.progress.push(op.match);
      break;
    case 'savePlan': {
      const rec = {
        id: op.id, kind: op.kind, n: op.n || 0, label: op.label || '', day: op.day || '', time: op.time || '',
        place: op.place || '', note: op.note || '', score: op.score == null ? '' : String(op.score), done: !!op.done, by: op.by || '',
      };
      const i = db.plans.findIndex(p => p.id === op.id);
      if (i >= 0) db.plans[i] = rec; else db.plans.push(rec);
      break;
    }
    case 'deletePlan':  db.plans = db.plans.filter(p => p.id !== op.id); break;
    case 'deletePit':   db.pits = db.pits.filter(r => r.id !== op.id); break;
    case 'deleteScout': db.scouting = db.scouting.filter(r => r.id !== op.id); break;
    case 'deletePhoto': db.photos = db.photos.filter(p => p.id !== op.id); break;
  }
}

function enqueue(...ops) {
  ops.forEach(op => { op.by = op.by || store.get('vsc.by', ''); queue.push(op); applyOp(DB, op); });
  saveDB(); saveQueue(); rebuild(); renderActive(); sync(false);
}

/* ---------- 與 Apps Script 溝通 ---------- */
// POST 不設 Content-Type（=text/plain），避免瀏覽器預檢（CORS preflight）
const postJSON = payload => fetch(apiUrl(), { method: 'POST', body: JSON.stringify(payload) }).then(r => r.json());

const NEW_ACTIONS = ['pit', 'deletePit', 'setCaption', 'savePlan', 'deletePlan', 'setNow'];   // 舊版後端不認得的動作

async function flush() {
  const key = store.get('vsc.key', '');
  while (queue.length) {
    if (!key) return;                                       // 沒有隊伍代碼：開啟畫面時已經跳出輸入視窗
    const op = queue[0];
    if (net.old && NEW_ACTIONS.includes(op.action)) { toastOnce('old', '後端 Code.gs 還沒更新，新功能的資料先存在這支手機'); return; }
    let res;
    try { res = await postJSON(Object.assign({}, op, { key })); }
    catch (e) { net.online = false; return; }
    if (!res.ok) {
      if (res.error === 'bad key') { store.del('vsc.key'); openGate('隊伍代碼不正確或已更換，請重新輸入'); return; }
      if (/^EDIT_KEY/.test(res.error || '')) { toastOnce('nokeyset', '後端還沒設定 EDIT_KEY'); return; }
      toast('有一筆資料被伺服器拒絕：' + res.error);       // 其他錯誤：丟掉這筆，避免卡死整個佇列
    } else if (op.action === 'photo') {
      photoCache.set(op.id, op.data);
    }
    queue.shift(); saveQueue(); net.online = true;
  }
}

let syncing = false, again = false;
async function sync(manual) {
  if (syncing) { again = true; return; }
  syncing = true;
  try { await doSync(manual); } finally { syncing = false; }
  if (again) { again = false; sync(false); }
}
async function doSync(manual) {
  const u = apiUrl();
  if (!u) { if (manual) toast('尚未設定 API 網址'); renderStatus(); return; }
  await flush();
  try {
    const r = await fetch(u + (u.includes('?') ? '&' : '?') + 'action=all&t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'error');
    net.old = (j.v || 1) < 2;
    DB = normalizeDB(j);
    queue.forEach(op => applyOp(DB, op));                 // 還沒上傳的先疊在上面
    saveDB();
    net.online = true; net.last = Date.now(); store.set('vsc.last', net.last);
    if (manual) toast('已同步');
  } catch (e) {
    net.online = false;
    if (manual) toast('連線失敗，先使用本機資料');
  }
  rebuild(); renderActive();
}

async function getPhoto(id) {
  if (photoCache.has(id)) return photoCache.get(id);
  const op = queue.find(o => o.action === 'photo' && o.id === id);
  if (op) return op.data;
  const u = apiUrl();
  const r = await fetch(u + (u.includes('?') ? '&' : '?') + 'action=photo&id=' + encodeURIComponent(id));
  const j = await r.json();
  if (!j.ok) throw new Error(j.error);
  photoCache.set(id, j.data);
  return j.data;
}
function hydratePhotos(root) {
  $$('img[data-pid]', root).forEach(async img => {
    try { img.src = await getPhoto(img.dataset.pid); img.classList.add('ok'); }
    catch (e) { img.parentNode.classList.add('bad'); }
  });
}

async function shrink(file, max = 1000, q = 0.8) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const s = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- 衍生資料：賽程、關係、平均 ---------- */
let X = {};
const state = { tab: store.get('vsc.tab', 'collect'), flt: 'all', mode: store.get('vsc.mode', 'match') };
let nav = [];

function rebuild() {
  const my = normTeam(DB.config.myTeam || CONFIG.DEFAULT_TEAM);
  const matches = DB.schedule.map((m, i) => ({
    id: m.match, order: i, field: m.field, time: m.time,
    red: [m.red1, m.red2].filter(Boolean), blue: [m.blue1, m.blue2].filter(Boolean),
  }));
  const matchMap = new Map(); matches.forEach(m => matchMap.set(m.id, m));
  const done = new Set(DB.progress);

  const byTeam = new Map();
  matches.forEach(m => [...m.red, ...m.blue].forEach(t => { if (!byTeam.has(t)) byTeam.set(t, []); byTeam.get(t).push(m); }));

  const info = new Map();
  DB.teams.forEach(t => info.set(t.team, t));
  byTeam.forEach((_, t) => { if (!info.has(t)) info.set(t, { team: t, name: '', school: '' }); });
  const teamList = [...info.values()].sort((a, b) => a.team.localeCompare(b.team, undefined, { numeric: true }));

  let cursor = -1;                                           // 我們比到哪裡（已完成場次中最後面的一場）
  matches.forEach(m => { if (done.has(m.id) && m.order > cursor) cursor = m.order; });
  // 場內目前打到哪一場（手動輸入）：該場之前的都算已經過去；沒填就完全沿用上面的算法
  const now = matches.find(m => m.id === normMatch(String(DB.config.nowMatch || ''))) || null;
  if (now && now.order - 1 > cursor) cursor = now.order - 1;

  const mine = matches.filter(m => m.red.includes(my) || m.blue.includes(my)).map(m => {
    const side = m.red.includes(my) ? 'red' : 'blue';
    const own = side === 'red' ? m.red : m.blue, opp = side === 'red' ? m.blue : m.red;
    return Object.assign({}, m, { side, partners: own.filter(t => t !== my), opps: opp });
  });
  const isFuture = m => !done.has(m.id) && m.order > cursor;
  const future = mine.filter(isFuture);

  const rel = new Map(), relPast = new Map();
  const add = (map, t, match, role) => { if (!map.has(t)) map.set(t, []); map.get(t).push({ match, role }); };
  mine.forEach(m => {
    const map = isFuture(m) ? rel : relPast;
    m.partners.forEach(t => add(map, t, m, 'partner'));
    m.opps.forEach(t => add(map, t, m, 'opp'));
  });
  X = { my, matches, matchMap, done, byTeam, info, teamList, cursor, now, mine, future, rel, relPast, agg: new Map() };
}

// 某一隊所有觀察的彙總：速度/Toggle 取平均，Skills 取最新，文字欄去重；開場機器檢查（pit）也一起算進特別結構與弱點
function aggregate(team) {
  const hit = X.agg.get(team); if (hit) return hit;
  const rows = DB.scouting.filter(r => r.team === team).sort((a, b) => a.time - b.time);
  const pitRows = DB.pits.filter(r => r.team === team).sort((a, b) => a.time - b.time);
  const metric = (key, list) => {
    const vals = rows.map(r => lvOf(list, r[key])).filter(v => v > 0);
    const n = vals.length, avg = n ? vals.reduce((a, b) => a + b, 0) / n : null;
    return { n, avg, label: n ? lvName(list, avg) : '', lv: n ? Math.round(avg) : 0 };
  };
  const uniq = key => {
    const seen = new Set(), out = [];
    const take = (text, by, ref) => {
      const t = (text || '').trim(); if (!t) return;
      const k = t.toLowerCase(); if (seen.has(k)) return; seen.add(k);
      out.push({ text: t, by, ref });
    };
    pitRows.forEach(r => take(r[key], r.by, '開場'));
    rows.forEach(r => take(r[key], r.by, r.matchRef));
    return out;
  };
  const pitItems = {};
  pitRows.forEach(r => Object.keys(r.items).forEach(k => { if (r.items[k]) pitItems[k] = r.items[k]; }));   // 取最新的
  const sk = rows.filter(r => r.skills !== '' && isFinite(Number(r.skills)));
  const a = {
    rows, n: rows.length,
    pit: { n: pitRows.length, rows: pitRows, items: pitItems },
    speed: metric('stackSpeed', SPEED), toggle: metric('toggle', TOGGLE),
    skills: sk.length ? Number(sk[sk.length - 1].skills) : null,
    refs: [...new Set(rows.map(r => r.matchRef).filter(Boolean))],
    specials: uniq('special'), weaks: uniq('weakness'),
    photos: DB.photos.filter(p => p.team === team).sort((a, b) => a.time - b.time),
  };
  X.agg.set(team, a);
  return a;
}

/* ---------- 共用的小元件 ---------- */
const obsChip = n => `<span class="chip ${n === 0 ? 'gray' : n === 1 ? 'red' : n === 2 ? 'blue' : 'solid-blue'}">${n ? n + ' 場' : '未蒐集'}</span>`;
function relChip(r, link) {
  const cls = r.role === 'partner' ? 'blue' : 'red', txt = (r.role === 'partner' ? '隊友 ' : '對手 ') + esc(r.match.id);
  return link ? `<button type="button" class="chip ${cls} link" data-act="match" data-id="${esc(r.match.id)}">${txt}</button>` : `<span class="chip ${cls}">${txt}</span>`;
}
function lvChip(label, m) {
  if (!m.n) return `<span class="lv lv0"><em>${label}</em>—</span>`;
  return `<span class="lv lv${m.lv}"><em>${label}</em>${esc(m.label)}<small>${m.avg.toFixed(1)}·${m.n}場</small></span>`;
}
const skillChip = a => `<span class="lv lv0"><em>Skills</em>${a.skills == null ? '—' : a.skills}</span>`;
const pitChip = n => n ? `<span class="chip solid-blue">已檢查 ${n}</span>` : '<span class="chip gray">未檢查</span>';
function pitChips(items, max) {
  return PIT_ITEMS.filter(it => items[it.k]).slice(0, max || 99)
    .map(it => `<span class="chip gray"><em>${esc(it.label)}</em>${esc(items[it.k])}</span>`).join('');
}

/* ---------- 頁面 1：蒐集資訊（場次觀察 / 開場機器） ---------- */
function teamCard(t) {
  const a = aggregate(t.team), isMe = t.team === X.my, pit = state.mode === 'pit';
  const rels = (X.rel.get(t.team) || []).slice(0, 3).map(r => relChip(r, false)).join('');
  const main = isMe ? '' : pit ? pitChip(a.pit.n) : obsChip(a.n);
  return `<div class="card hover team ${isMe ? 'me' : ''}" role="button" tabindex="0" data-act="${pit ? 'pitform' : 'collect'}" data-id="${esc(t.team)}">
    <div class="t-id">${esc(t.team)}${isMe ? '<span class="chip solid-blue">我們</span>' : ''}</div>
    <div class="t-name">${esc(t.name || '')}</div>
    <div class="chips">${main}${!pit && a.pit.n ? '<span class="chip gray">🔧</span>' : ''}${a.photos.length ? `<span class="chip gray">📷 ${a.photos.length}</span>` : ''}${rels}</div>
  </div>`;
}

function renderCollect() {
  const pit = state.mode === 'pit';
  if (pit && state.flt === 'low') state.flt = 'all';
  $('#collectDesc').textContent = pit
    ? '開場測機時逛各隊的位置：拍機器、記下結構。同一隊可以有很多筆紀錄。'
    : '選一隊開始填寫。同一隊可以蒐集很多場，系統會自動平均。';
  $$('.mode button').forEach(b => b.classList.toggle('on', b.dataset.m === state.mode));
  $('.flt [data-f=low]').hidden = pit;
  $('.flt [data-f=none]').textContent = pit ? '未檢查' : '未蒐集';

  const q = normTeam($('#fltQ').value), f = state.flt, all = X.teamList;
  const cnt = t => pit ? aggregate(t.team).pit.n : aggregate(t.team).n;
  let list = all.filter(t => !q || t.team.includes(q) || (t.name || '').toUpperCase().includes(q));
  if (f !== 'all') {
    list = list.filter(t => {
      if (t.team === X.my) return false;
      const n = cnt(t);
      return f === 'none' ? n === 0 : f === 'low' ? n < 2 : X.rel.has(t.team);
    });
  }
  const done = all.filter(t => t.team !== X.my && cnt(t) > 0).length;
  $('#collectStat').textContent = all.length ? `共 ${all.length} 隊 · 已${pit ? '檢查' : '蒐集'} ${done} 隊 · 顯示 ${list.length} 隊` : '';
  $('#teamGrid').innerHTML = list.length ? list.map(teamCard).join('')
    : emptyBlock(all.length ? '沒有符合的隊伍' : '試算表還沒有隊伍或賽程資料。<br>請在 Teams 分頁填入隊伍（或貼上賽程），再按右上角 ↻。');
  $$('.flt button').forEach(b => b.classList.toggle('on', b.dataset.f === f));
}

/* 照片選擇器（場次表單、開場表單共用）：縮圖 + 圖說輸入 + 快速圖說 */
function bindPhotos(dlg, st, max) {
  const box = $('#fThumbs', dlg);
  const draw = () => {
    box.innerHTML = st.photos.map((p, i) => `<div class="th2">
      <div class="th2-img"><img src="${p.data}" alt=""><button type="button" data-rm="${i}" aria-label="移除">✕</button></div>
      <div class="th2-cap"><input type="text" class="cap" data-cap="${i}" maxlength="60" value="${esc(p.caption)}" placeholder="圖說：這張圖是什麼？">
      <div class="presets">${CAPTION_PRESETS.map(t => `<button type="button" data-preset="${i}" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div></div></div>`).join('');
  };
  box.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { st.photos.splice(Number(rm.dataset.rm), 1); draw(); return; }
    const pr = e.target.closest('[data-preset]');
    if (pr) { const i = Number(pr.dataset.preset); st.photos[i].caption = pr.dataset.t; $(`[data-cap="${i}"]`, box).value = pr.dataset.t; }
  });
  box.addEventListener('input', e => { const c = e.target.closest('[data-cap]'); if (c) st.photos[Number(c.dataset.cap)].caption = c.value; });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.cap')) { e.preventDefault(); e.target.blur(); } });
  $('#fFile', dlg).addEventListener('change', async e => {
    for (const file of [...e.target.files]) {
      if (st.photos.length >= max) { toast(`最多 ${max} 張`); break; }
      try { st.photos.push({ data: await shrink(file), caption: '' }); } catch (err) { toast('無法讀取這張圖片'); }
    }
    e.target.value = ''; draw();
  });
  draw();
}
const photoBlock = max => `<div class="f"><label>機器照片 <em>選填 · 最多 ${max} 張，可以寫圖說</em></label><div id="fThumbs" class="thumbs2"></div>
  <label class="btn ghost filebtn"><input id="fFile" type="file" accept="image/*" multiple hidden>📷 拍照 / 選圖</label></div>`;
const photoOps = (list, team, now, source) => list.map(p => ({ action: 'photo', id: uid(), time: now, team, data: p.data, caption: (p.caption || '').trim(), source }));

function openForm(team) {
  const t = X.info.get(team) || { team, name: '' }, a = aggregate(team);
  const st = { qp: '', speed: '', toggle: '', photos: [] };
  const dlg = $('#dlgForm');
  const seg = (key, list) => `<div class="segs" data-seg="${key}">${list.map(x => `<button type="button" data-v="${x}">${x}</button>`).join('')}</div>`;
  dlg.innerHTML = `
  <form class="sheet-in" id="scoutForm" autocomplete="off">
    <div class="sheet-h">
      <div><div class="sheet-t">${esc(team)} <span>${esc(t.name || '')}</span></div>
      <div class="sub">場次觀察 · 已蒐集 ${a.n} 場${a.n ? '（再多蒐集幾場，平均會更準）' : ''}</div></div>
      <button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button>
    </div>
    <div class="sheet-b">
      ${a.n ? `<div class="chips gap">${lvChip('循環', a.speed)}${lvChip('Toggle', a.toggle)}${skillChip(a)}</div>` : ''}
      <div class="f"><label>觀察場次 <em>選填</em></label>
        <div class="qp"><div class="segs small" data-seg="qp"><button type="button" data-v="Q">Q</button><button type="button" data-v="P">P</button></div>
        <input id="fNum" type="text" inputmode="numeric" maxlength="3" placeholder="場次號，例：26"><b id="fRef" class="ref"></b></div></div>
      <div class="f"><label>疊 Pin + Cup 循環速度</label>${seg('speed', SPEED)}</div>
      <div class="f"><label>Skills Driver 分數</label><input id="fSkills" type="text" inputmode="numeric" maxlength="4" placeholder="例：38"></div>
      <div class="f"><label>轉 Toggle 穩定度</label>${seg('toggle', TOGGLE)}</div>
      <div class="f"><label>特別結構</label><textarea id="fSpecial" rows="2" maxlength="300" placeholder="例：雙層吸取、可一次疊 3 杯"></textarea></div>
      <div class="f"><label>弱點、值得注意的地方</label><textarea id="fWeak" rows="2" maxlength="300" placeholder="例：自動期容易卡柱、轉 Toggle 慢"></textarea></div>
      ${photoBlock(3)}
    </div>
    <div class="sheet-f"><button type="button" class="btn" data-act="closeDlg">取消</button><button type="submit" class="btn primary">送出這一場</button></div>
  </form>`;

  const form = $('#scoutForm', dlg);
  const ref = () => { const n = $('#fNum', dlg).value.replace(/\D/g, ''); return st.qp && n ? st.qp + n : ''; };
  const updRef = () => { $('#fRef', dlg).textContent = ref(); };
  form.addEventListener('click', e => {
    const b = e.target.closest('.segs button'); if (!b) return;
    const key = b.parentNode.dataset.seg, v = b.dataset.v;
    st[key] = st[key] === v ? '' : v;                          // 再點一次＝取消選擇
    $$('button', b.parentNode).forEach(x => x.classList.toggle('on', x.dataset.v === st[key]));
    updRef();
  });
  $('#fNum', dlg).addEventListener('input', updRef);
  bindPhotos(dlg, st, 3);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const skills = $('#fSkills', dlg).value.trim(), special = $('#fSpecial', dlg).value.trim(), weak = $('#fWeak', dlg).value.trim();
    if (!st.speed && !st.toggle && !skills && !special && !weak && !st.photos.length) return toast('至少填一項再送出');
    if (skills && (!isFinite(Number(skills)) || Number(skills) < 0)) return toast('Skills 分數請輸入數字');
    const now = Date.now();
    enqueue({ action: 'scout', id: uid(), time: now, team, matchRef: ref(), stackSpeed: st.speed, toggle: st.toggle, skills, special, weakness: weak },
      ...photoOps(st.photos, team, now, 'match'));
    dlg.close();
    toast(`已記錄 ${team} · 累計 ${aggregate(team).n} 場`);
  });
  dlg.showModal();
}

/* 開場機器檢查：比賽開始前大家測機時，記錄機器結構與照片（和場次觀察是分開的紀錄） */
function openPitForm(team) {
  const t = X.info.get(team) || { team, name: '' }, a = aggregate(team);
  const st = { items: {}, photos: [] };
  const dlg = $('#dlgForm');
  dlg.innerHTML = `
  <form class="sheet-in" id="pitForm" autocomplete="off">
    <div class="sheet-h">
      <div><div class="sheet-t">${esc(team)} <span>${esc(t.name || '')}</span></div>
      <div class="sub">開場機器檢查 · 已有 ${a.pit.n} 筆紀錄</div></div>
      <button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button>
    </div>
    <div class="sheet-b">
      ${a.pit.n ? `<div class="chips gap">${pitChips(a.pit.items)}</div>` : ''}
      ${PIT_ITEMS.map(it => `<div class="f"><label>${esc(it.label)}</label><div class="opts" data-seg="${it.k}">${it.opts.map(o => `<button type="button" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div></div>`).join('')}
      <div class="f"><label>特別結構</label><textarea id="pSpecial" rows="2" maxlength="300" placeholder="例：雙層升降、側面有擋板"></textarea></div>
      <div class="f"><label>弱點、值得注意的地方</label><textarea id="pWeak" rows="2" maxlength="300" placeholder="例：重心偏高、線路外露"></textarea></div>
      ${photoBlock(5)}
    </div>
    <div class="sheet-f"><button type="button" class="btn" data-act="closeDlg">取消</button><button type="submit" class="btn primary">儲存機器紀錄</button></div>
  </form>`;
  const form = $('#pitForm', dlg);
  form.addEventListener('click', e => {
    const b = e.target.closest('.opts button'); if (!b) return;
    const key = b.parentNode.dataset.seg, v = b.dataset.v;
    if (st.items[key] === v) delete st.items[key]; else st.items[key] = v;       // 再點一次＝取消選擇
    $$('button', b.parentNode).forEach(x => x.classList.toggle('on', x.dataset.v === st.items[key]));
  });
  bindPhotos(dlg, st, 5);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const special = $('#pSpecial', dlg).value.trim(), weak = $('#pWeak', dlg).value.trim();
    if (!Object.keys(st.items).length && !special && !weak && !st.photos.length) return toast('至少填一項再儲存');
    const now = Date.now();
    enqueue({ action: 'pit', id: uid(), time: now, team, items: Object.assign({}, st.items), special, weakness: weak },
      ...photoOps(st.photos, team, now, 'pit'));
    dlg.close();
    toast(`已記錄 ${team} 的機器 · 累計 ${aggregate(team).pit.n} 筆`);
  });
  dlg.showModal();
}

/* ---------- 頁面 2：檢視資料 ---------- */
function suggest(q) {
  const teams = X.teamList.filter(t => t.team.includes(q) || (t.name || '').toUpperCase().includes(q)).slice(0, 8)
    .map(t => ({ kind: 'team', id: t.team, sub: t.name || t.school || '' }));
  const ms = X.matches.filter(m => m.id.startsWith(q)).slice(0, 8)
    .map(m => ({ kind: 'match', id: m.id, sub: [m.red.join(' ') + ' vs ' + m.blue.join(' '), metaOf(m)].filter(Boolean).join(' · ') }));
  return /^[A-Z]/.test(q) && ms.length ? [...ms, ...teams] : [...teams, ...ms];
}

function viewHome() {
  const next = X.future[0];
  const meet = [...X.rel.keys()].sort((a, b) => X.rel.get(a)[0].match.order - X.rel.get(b)[0].match.order);
  return `<div class="card tip"><b>怎麼查？</b><br>輸入<b>隊號</b>（例 3952B）看那隊的情報、我們何時會遇到、該去看哪幾場；輸入<b>場次</b>（例 Q26）看紅藍雙方每一隊的情報。</div>
  ${next ? `<div class="card hover next-card" role="button" tabindex="0" data-act="match" data-id="${esc(next.id)}">
      <div class="sub">我們的下一場</div><div class="nc"><b>${esc(next.id)}</b><span class="chip ${next.side === 'red' ? 'solid-red' : 'solid-blue'}">${next.side === 'red' ? '紅方' : '藍方'}</span><small>${esc(metaOf(next))}</small></div></div>` : ''}
  ${meet.length ? `<h3 class="sec">接下來會遇到的隊伍</h3><div class="grid">${meet.slice(0, 18).map(t => {
      const info = X.info.get(t) || { team: t };
      return `<div class="card hover team" role="button" tabindex="0" data-act="team" data-id="${esc(t)}"><div class="t-id">${esc(t)}</div><div class="t-name">${esc(info.name || '')}</div>
      <div class="chips">${X.rel.get(t).slice(0, 3).map(r => relChip(r, false)).join('')}</div></div>`; }).join('')}</div>` : ''}`;
}

function renderView() {
  const raw = $('#vq').value, q = normMatch(raw), out = $('#viewOut');
  $('#btnBack').hidden = !nav.length;
  $('#vqClear').hidden = !raw;
  if (!q) { out.innerHTML = viewHome(); return; }
  if (X.matchMap.has(q)) { out.innerHTML = matchDetail(q); hydratePhotos(out); return; }
  if (X.info.has(q))     { out.innerHTML = teamDetail(q);  hydratePhotos(out); return; }
  const sug = suggest(q);
  out.innerHTML = sug.length
    ? `<div class="list">${sug.map(s => `<div class="card hover sug" role="button" tabindex="0" data-act="${s.kind}" data-id="${esc(s.id)}">
        <span class="chip ${s.kind === 'team' ? 'blue' : 'red'}">${s.kind === 'team' ? '隊伍' : '場次'}</span><b>${esc(s.id)}</b><small>${esc(s.sub)}</small></div>`).join('')}</div>`
    : emptyBlock(`找不到「${esc(raw)}」`);
}

function gotoView(q) {
  const cur = $('#vq').value.trim(), n = normMatch(cur);
  if (cur && n !== normMatch(q) && (X.matchMap.has(n) || X.info.has(n))) { nav.push(cur); if (nav.length > 30) nav.shift(); }
  $('#vq').value = q;
  showTab('view');
  window.scrollTo({ top: 0 });
}

function teamDetail(team) {
  const t = X.info.get(team), a = aggregate(team), isMe = team === X.my;
  const fut = X.rel.get(team) || [], past = X.relPast.get(team) || [];
  const tags = isMe ? '<span class="chip solid-blue">這是我們</span>'
    : fut.length ? fut.map(r => relChip(r, true)).join('')
    : `<span class="chip gray">${X.matches.length ? '之後不會遇到' : '尚無賽程資料'}</span>`;
  const pastLine = past.length ? `<div class="sub">已比過：${past.map(r => esc(r.match.id) + (r.role === 'partner' ? ' 隊友' : ' 對手')).join('、')}</div>` : '';

  const theirs = X.byTeam.get(team) || [];
  const watch = fut.length ? `<section class="card"><h3>遇到前，可以先去看他的比賽</h3>${fut.map(r => {
    const before = theirs.filter(m => m.order < r.match.order);
    const upcoming = before.filter(m => m.order > X.cursor).length;
    const chips = before.length ? before.map(m => {
      const isPast = m.order <= X.cursor, seen = a.refs.includes(m.id);
      const meta = metaOf(m) || (isPast ? '已過' : '');
      return `<button type="button" class="mchip ${isPast ? 'past' : ''} ${seen ? 'seen' : ''}" data-act="match" data-id="${esc(m.id)}"><b>${esc(m.id)}</b><small>${esc(meta)}</small>${seen ? '<i>✓</i>' : ''}</button>`;
    }).join('') : '<div class="muted">在這場之前，他沒有其他比賽可以看。</div>';
    return `<div class="meet"><div class="meet-h">${relChip(r, true)}<span>之前他共打 <b>${before.length}</b> 場${before.length ? `，還沒開始 <b>${upcoming}</b> 場` : ''}</span></div><div class="mchips">${chips}</div></div>`;
  }).join('')}<div class="muted small">虛線＝我們已經比過這之後的場次（可能已結束）；✓＝這隊在那場已經蒐集過。</div></section>` : '';

  const list = (items, cls) => items.length
    ? `<ul class="notes ${cls}">${items.map(i => `<li>${esc(i.text)}<small>${esc([i.by, i.ref].filter(Boolean).join(' · '))}</small></li>`).join('')}</ul>` : '<div class="muted">—</div>';
  const pitCard = a.pit.n
    ? `<section class="card"><h3>開場機器檢查 <span class="sub">${a.pit.n} 筆紀錄</span></h3><div class="chips">${pitChips(a.pit.items) || '<span class="muted">（沒有填結構項目）</span>'}</div></section>` : '';
  const buttons = `<div class="btnrow mt"><button type="button" class="btn primary" data-act="collect" data-id="${esc(team)}">${a.n ? '再蒐集一場' : '蒐集場次情報'}</button>
    <button type="button" class="btn" data-act="pitform" data-id="${esc(team)}">記錄開場機器</button></div>`;
  const gallery = a.photos.length ? `<h4>機器照片</h4><div class="gallery">${a.photos.map(p => `<figure class="shot">
      <button type="button" class="ph" data-act="photo" data-id="${esc(p.id)}"><img data-pid="${esc(p.id)}" alt="${esc(p.caption || '機器照片')}"></button>
      <figcaption>${p.caption ? esc(p.caption) : '<span class="muted">沒有圖說</span>'}${p.source === 'pit' ? ' <span class="chip gray">開場</span>' : ''}</figcaption></figure>`).join('')}</div>` : '';
  const rawRows = [
    ...a.rows.map(r => ({ time: r.time, html: `<div class="rawrow"><div><b>${fmtDT(r.time)}</b> ${esc(r.by)} ${r.matchRef ? `<span class="chip gray">${esc(r.matchRef)}</span>` : ''}<br>
        <small>循環 ${esc(r.stackSpeed || '—')} · Toggle ${esc(r.toggle || '—')} · Skills ${esc(r.skills || '—')}</small></div>
        <button type="button" class="btn small danger" data-act="delScout" data-id="${esc(r.id)}">刪除</button></div>` })),
    ...a.pit.rows.map(r => ({ time: r.time, html: `<div class="rawrow"><div><b>${fmtDT(r.time)}</b> ${esc(r.by)} <span class="chip gray">開場</span><br>
        <small>${esc(PIT_ITEMS.filter(it => r.items[it.k]).map(it => it.label + ' ' + r.items[it.k]).join(' · ') || '（沒有填結構項目）')}</small></div>
        <button type="button" class="btn small danger" data-act="delPit" data-id="${esc(r.id)}">刪除</button></div>` })),
    ...a.photos.map(p => ({ time: p.time, html: `<div class="rawrow"><div><b>${fmtDT(p.time)}</b> ${esc(p.by)} <small>照片${p.caption ? '：' + esc(p.caption) : ''}</small></div>
        <button type="button" class="btn small danger" data-act="delPhoto" data-id="${esc(p.id)}">刪除</button></div>` })),
  ].sort((x, y) => y.time - x.time).map(x => x.html).join('');

  const hasAny = a.n || a.photos.length || a.pit.n;
  const intel = !hasAny
    ? `<section class="card"><h3>情報</h3><div class="muted">還沒有這隊的情報。</div>${buttons}</section>`
    : `<section class="card"><h3>情報 <span class="sub">${a.n ? `累計 ${a.n} 場觀察` : '尚無場次觀察'}</span></h3>
      ${a.n ? `<div class="chips gap">${lvChip('循環速度', a.speed)}${lvChip('Toggle', a.toggle)}${skillChip(a)}</div>` : ''}
      ${a.n && (a.speed.n < 2 || a.toggle.n < 2) ? '<div class="muted small mt">循環速度與 Toggle 穩定度建議看 2–3 場再參考，目前資料還不夠多。</div>' : ''}
      ${a.refs.length ? `<div class="kv"><span>觀察過的場次</span><div class="chips">${a.refs.map(r => `<button type="button" class="chip gray link" data-act="match" data-id="${esc(r)}">${esc(r)}</button>`).join('')}</div></div>` : ''}
      <h4>特別結構</h4>${list(a.specials, 'good')}
      <h4>弱點 / 值得注意</h4>${list(a.weaks, 'warn')}
      ${gallery}${buttons}
      <details class="raw"><summary>原始紀錄（${a.rows.length + a.pit.n + a.photos.length}）</summary>${rawRows}</details></section>`;

  return `<section class="card hero"><div class="hero-id">${esc(team)}</div><div class="hero-name">${esc(t.name || '')}</div>
    <div class="sub">${esc(t.school || '')}</div><div class="chips gap">${tags}</div>${pastLine}</section>${watch}${pitCard}${intel}`;
}

function teamMini(team, matchId) {
  const isMe = team === X.my, t = X.info.get(team) || { name: '' }, a = aggregate(team);
  const rels = (X.rel.get(team) || []).filter(r => r.match.id !== matchId);
  const body = a.n
    ? `<div class="chips gap">${lvChip('循環', a.speed)}${lvChip('Toggle', a.toggle)}${skillChip(a)}</div>`
    : a.pit.n ? `<div class="chips gap">${pitChips(a.pit.items, 3) || '<span class="muted small">已檢查機器</span>'}</div>`
    : '<div class="muted small">尚無情報</div>';
  const snips = `${a.specials.length ? `<div class="snip good">${esc(a.specials[0].text)}</div>` : ''}${a.weaks.length ? `<div class="snip warn">${esc(a.weaks[0].text)}</div>` : ''}`;
  return `<div class="mini ${isMe ? 'me' : ''}" role="button" tabindex="0" data-act="team" data-id="${esc(team)}">
    <div class="mini-h"><b>${esc(team)}</b><span>${esc(t.name || '')}</span>${isMe ? '<span class="chip solid-blue">我們</span>' : ''}${a.pit.n ? '<span class="chip gray">🔧</span>' : ''}${a.photos.length ? '<span class="chip gray">📷</span>' : ''}</div>
    ${rels.length ? `<div class="chips gap">${rels.map(r => relChip(r, false)).join('')}</div>` : ''}${body}${snips}</div>`;
}

function matchDetail(id) {
  const m = X.matchMap.get(id), mineM = X.mine.find(x => x.id === id), isDone = X.done.has(id);
  const banner = mineM ? `<div class="mine-banner ${mineM.side}">★ 我們的比賽 · ${mineM.side === 'red' ? '紅' : '藍'}方${isDone ? ' · 已完成' : ''}</div>` : '';
  const ally = (side, teams) => `<section class="ally ${side}"><h3>${side === 'red' ? '紅方' : '藍方'}<small>${side === 'red' ? 'RED' : 'BLUE'}</small></h3>
    ${teams.map(t => teamMini(t, id)).join('') || '<div class="muted">未填隊伍</div>'}</section>`;
  return `<section class="card hero"><div class="hero-id">${esc(m.id)}</div><div class="sub">${esc(metaOf(m) || '未標示場地 / 時間')}</div>${banner}</section>
    <div class="allies">${ally('red', m.red)}${ally('blue', m.blue)}</div>`;
}

/* ---------- 頁面 3：關於自己（比賽 + Skills + Interview，排程邏輯在 plan.js） ---------- */
function matchRow(m, isNext) {
  const done = X.done.has(m.id);
  return `<div class="card mrow ${done ? 'done' : ''} ${isNext ? 'next-row' : ''}" role="button" tabindex="0" data-act="match" data-id="${esc(m.id)}">
    <button type="button" class="check ${done ? 'on' : ''}" data-act="done" data-id="${esc(m.id)}" aria-label="${done ? '取消完成' : '標記為已比完'}">${CHECK_SVG}</button>
    <div class="mrow-main">
      <div class="mrow-top"><b>${esc(m.id)}</b><span class="chip ${m.side === 'red' ? 'red' : 'blue'}">${m.side === 'red' ? '紅' : '藍'}方</span>${isNext ? '<span class="chip solid-blue">下一場</span>' : ''}</div>
      <div class="mrow-sub">隊友 <b>${esc(m.partners.join('、') || '—')}</b><br>對手 <b>${esc(m.opps.join('、') || '—')}</b></div>
    </div>
    <div class="mrow-meta">${esc(fieldLabel(m.field))}<br>${esc(m.time)}</div></div>`;
}

// 場上進度：輸入目前場次，系統就知道打到哪、離我們的下一場還有幾場
function nowCardHtml() {
  const now = X.now, next = X.future[0];
  let line = '<span class="muted">還沒設定。輸入場上正在打的場次（例：Q12）。</span>';
  if (now) {
    line = `場上正在打 <b>${esc(now.id)}</b>`;
    if (next) {
      const gap = next.order - now.order;
      line += gap > 0 ? `，離我們的 <b>${esc(next.id)}</b> 還有 <b>${gap}</b> 場` : gap === 0 ? `，<b>就是我們的 ${esc(next.id)}！</b>` : '';
    }
  }
  const nx = now ? X.matches[now.order + 1] : null;
  return `<section class="card nowcard"><div class="sub">場上進度</div><div class="now-line">${line}</div>
    <div class="row2 now-in"><input id="nowIn" type="text" inputmode="text" autocapitalize="characters" placeholder="目前場次" value="${esc(now ? now.id : '')}" autocomplete="off">
      <button type="button" class="btn primary" data-act="setNow">更新</button></div>
    <div class="btnrow">${nx ? `<button type="button" class="btn small" data-act="nowNext" data-id="${esc(nx.id)}">下一場 → ${esc(nx.id)}</button>` : ''}
      ${now ? '<button type="button" class="btn small" data-act="nowClear">清除</button>' : ''}</div></section>`;
}

function renderMe() {
  let html;
  if (!X.matches.length) html = emptyBlock('試算表的 Schedule 分頁還沒有賽程。<br>貼上賽程後按右上角 ↻ 更新。');
  else if (!X.mine.length) html = emptyBlock(`賽程裡找不到我們（${esc(X.my)}）。<br>請確認 Config 分頁的 myTeam 與賽程隊號一致。`);
  else {
    const total = X.mine.length, n = X.mine.filter(m => X.done.has(m.id)).length, next = X.future[0];
    html = `<section class="card hero-me"><div class="hm-top">
        <div><div class="sub">比賽進度</div><div class="big">${n}<span> / ${total}</span></div></div>
        ${next ? `<div class="next" role="button" tabindex="0" data-act="match" data-id="${esc(next.id)}"><div class="sub">下一場</div><b>${esc(next.id)}</b>
          <span class="chip ${next.side === 'red' ? 'solid-red' : 'solid-blue'}">${next.side === 'red' ? '紅方' : '藍方'}</span><small>${esc(metaOf(next))}</small></div>`
          : `<div class="next none">${n === total ? '全部打完了 🎉' : '沒有待打的場次'}</div>`}</div>
      <div class="prog"><i style="width:${n / total * 100}%"></i></div></section>` + nowCardHtml() + timelineHtml();
  }
  $('#meOut').innerHTML = html + skillsCardHtml() + interviewCardHtml();
}

/* ---------- 設定、隊伍代碼、狀態列、分頁 ---------- */
function openSettings() {
  const dlg = $('#dlgSet');
  dlg.innerHTML = `<div class="sheet-in">
    <div class="sheet-h"><div class="sheet-t">設定</div><button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button></div>
    <div class="sheet-b">
      <div class="f"><label>你的名字（會記錄是誰蒐集的）</label><input id="sBy" type="text" value="${esc(store.get('vsc.by', ''))}"></div>
      <div class="f"><label>隊伍代碼（向隊長索取；沒有代碼只能看、不能寫）</label><input id="sKey" type="password" value="${esc(store.get('vsc.key', ''))}" autocomplete="off"></div>
      <div class="f"><label>API 網址（留空則使用 script.js 裡的 API_URL）</label><input id="sApi" type="text" value="${esc(store.get('vsc.api', ''))}" placeholder="https://script.google.com/macros/s/…/exec"></div>
      <div class="muted small">我方隊號：<b>${esc(X.my)}</b>（在試算表 Config 分頁的 myTeam 修改）<br>本機：${DB.teams.length} 隊 · ${DB.scouting.length} 筆場次觀察 · ${DB.pits.length} 筆開場紀錄 · 待上傳 ${queue.length} 筆</div>
      <button type="button" class="btn danger mt" data-act="clearCache">清除本機快取</button>
    </div>
    <div class="sheet-f"><button type="button" class="btn" data-act="closeDlg">取消</button><button type="button" class="btn primary" data-act="saveSet">儲存</button></div></div>`;
  dlg.showModal();
}

// 驗證隊伍代碼：'ok' 正確、'bad' 錯誤、'noserverkey' 後端沒設定、'offline' 連不上（先存起來）、'nourl' 還沒設定網址
async function verifyKey(key) {
  if (!apiUrl()) return 'nourl';
  try {
    const res = await postJSON({ action: 'ping', key });
    if (res.ok || res.error === 'unknown action') return 'ok';      // 舊版後端沒有 ping，但代碼對了就會走到 unknown action
    if (res.error === 'bad key') return 'bad';
    if (/^EDIT_KEY/.test(res.error || '')) return 'noserverkey';
    return 'offline';
  } catch (e) { return 'offline'; }
}

// 第一次開啟（或代碼失效）時跳出的視窗：必須填好名字與隊伍代碼才能進入；填好後這支裝置會記住
function openGate(msg) {
  const dlg = $('#dlgGate');
  if (dlg.open) { $('#gErr', dlg).textContent = msg || ''; return; }
  dlg.innerHTML = `<form class="sheet-in" id="gateForm" autocomplete="off">
    <div class="gate-top"><div class="logo big" aria-hidden="true"><i></i><i></i></div>
      <div class="sheet-t">歡迎使用 VEX 情蒐站</div>
      <p class="sub">請輸入隊長給你的「隊伍代碼」和你的名字。<br>填好後這支手機會記住，之後就不用再輸入了。</p></div>
    <div class="sheet-b">
      <div class="f"><label>你的名字</label><input id="gName" type="text" maxlength="20" value="${esc(store.get('vsc.by', ''))}" placeholder="例：Jeremy" autocomplete="off"></div>
      <div class="f"><label>隊伍代碼</label><input id="gKey" type="password" autocomplete="off" placeholder="向隊長索取"></div>
      <label class="check-line"><input id="gShow" type="checkbox"> 顯示代碼</label>
      <div id="gErr" class="gerr" role="alert">${esc(msg || '')}</div>
    </div>
    <div class="sheet-f"><button type="submit" id="gBtn" class="btn primary wide">進入</button></div></form>`;
  $('#gShow', dlg).addEventListener('change', e => { $('#gKey', dlg).type = e.target.checked ? 'text' : 'password'; });
  $('#gateForm', dlg).addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#gName', dlg).value.trim(), key = $('#gKey', dlg).value.trim(), err = $('#gErr', dlg), btn = $('#gBtn', dlg);
    if (!name || !key) { err.textContent = '請填寫名字和隊伍代碼'; return; }
    btn.disabled = true; btn.textContent = '驗證中…'; err.textContent = '';
    const r = await verifyKey(key);
    btn.disabled = false; btn.textContent = '進入';
    if (r === 'bad') { err.textContent = '隊伍代碼不正確，請再確認'; return; }
    if (r === 'noserverkey') { err.textContent = '後端還沒設定 EDIT_KEY，請隊長先到 Apps Script 設定'; return; }
    store.set('vsc.by', name); store.set('vsc.key', key);
    Object.keys(warned).forEach(k => delete warned[k]);
    dlg.close();
    toast(r === 'offline' ? '目前連不上伺服器，代碼先存起來，連線後會自動驗證' : `歡迎，${name}`);
    sync(false);
  });
  dlg.showModal();
  ($('#gName', dlg).value ? $('#gKey', dlg) : $('#gName', dlg)).focus();
}

function renderStatus() {
  const el = $('#sync'); let txt, cls = 'pill';
  if (!apiUrl()) { txt = '未連線'; cls += ' warn'; }
  else if (queue.length) { txt = `待上傳 ${queue.length}`; cls += ' warn'; }
  else if (!net.online) { txt = '離線'; cls += ' bad'; }
  else if (net.last) { txt = '已同步 ' + fmtClock(net.last); cls += ' ok'; }
  else { txt = '同步中…'; }
  el.textContent = txt; el.className = cls;
  $('#subTitle').textContent = 'Override · ' + X.my;
  const b = $('#banner');
  if (!apiUrl()) { b.hidden = false; b.innerHTML = '尚未連接試算表。請依 README 部署 Apps Script，再把網址貼到「設定」或 script.js 的 <code>API_URL</code>。'; }
  else if (net.old) { b.hidden = false; b.innerHTML = '後端 <code>Code.gs</code> 版本太舊，新功能（開場機器、Skills / Interview 排程、圖說）需要更新：貼上新版後，到「部署 → 管理部署作業」建立新版本。'; }
  else b.hidden = true;
}

function renderActive() {
  renderStatus();
  const ae = document.activeElement;                          // 正在打字時不要重畫，避免輸入被清掉（背景同步會觸發）
  if (ae && ae.matches && ae.matches('#nowIn,#vq,#fltQ') && !renderActive.force) { renderStatus(); return; }
  ({ collect: renderCollect, view: renderView, me: renderMe })[state.tab]();
}

function showTab(name) {
  state.tab = name; store.set('vsc.tab', name);
  ['collect', 'view', 'me'].forEach(n => { $('#page-' + n).hidden = n !== name; });
  $$('.tabs button').forEach(b => { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  renderActive();
}

/* ---------- 事件 ---------- */
function toggleDone(id) { enqueue({ action: 'setDone', match: id, done: !X.done.has(id) }); }

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const id = el.dataset.id, act = el.dataset.act;
  switch (act) {
    case 'tab': showTab(el.dataset.tab); break;
    case 'refresh': sync(true); break;
    case 'settings': openSettings(); break;
    case 'mode': state.mode = el.dataset.m; store.set('vsc.mode', state.mode); renderCollect(); break;
    case 'flt': state.flt = el.dataset.f; renderCollect(); break;
    case 'collect': openForm(id); break;
    case 'pitform': openPitForm(id); break;
    case 'team': case 'match': gotoView(id); break;
    case 'done': e.stopPropagation(); toggleDone(id); break;
    case 'back': { const prev = nav.pop(); $('#vq').value = prev ?? ''; renderView(); break; }
    case 'vclear': nav = []; $('#vq').value = ''; renderView(); $('#vq').focus(); break;
    case 'closeDlg': el.closest('dialog').close(); break;
    case 'photo': {                                           // 放大看照片，順便編輯圖說
      const p = DB.photos.find(x => x.id === id); if (!p) break;
      const dlg = $('#dlgImg');
      dlg.innerHTML = `<div class="sheet-in lb">
        <div class="sheet-h"><div><div class="sheet-t">${esc(p.team)} <span>${p.source === 'pit' ? '開場機器' : '場次觀察'}</span></div><div class="sub">${esc(p.by)} · ${fmtDT(p.time)}</div></div>
          <button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button></div>
        <div class="sheet-b"><div class="lb-img"><img alt="${esc(p.caption || '機器照片')}"></div>
          <div class="f mt"><label>圖說</label><input id="lbCap" type="text" maxlength="80" value="${esc(p.caption)}" placeholder="這張圖是什麼？例：前視圖，雙層升降"></div></div>
        <div class="sheet-f"><button type="button" class="btn danger" data-act="delPhoto" data-id="${esc(id)}">刪除照片</button><span class="grow"></span>
          <button type="button" class="btn primary" data-act="saveCap" data-id="${esc(id)}">儲存圖說</button></div></div>`;
      dlg.showModal();
      getPhoto(id).then(src => { const im = $('.lb-img img', dlg); if (im) im.src = src; }).catch(() => { dlg.close(); toast('照片載入失敗'); });
      break;
    }
    case 'setNow': {
      const v = normMatch($('#nowIn').value);
      if (v && !X.matchMap.has(v)) { toast('賽程裡找不到場次 ' + v); break; }
      $('#nowIn').blur(); enqueue({ action: 'setNow', match: v }); toast(v ? '已更新場上進度' : '已清除'); break;
    }
    case 'nowNext': enqueue({ action: 'setNow', match: id }); break;
    case 'nowClear': enqueue({ action: 'setNow', match: '' }); break;
    case 'saveCap': enqueue({ action: 'setCaption', id, caption: $('#lbCap').value.trim() }); $('#dlgImg').close(); toast('已儲存圖說'); break;
    case 'delScout': if (confirm('刪除這一筆場次觀察？')) enqueue({ action: 'deleteScout', id }); break;
    case 'delPit': if (confirm('刪除這一筆開場機器紀錄？')) enqueue({ action: 'deletePit', id }); break;
    case 'delPhoto':
      if (confirm('刪除這張照片？')) { enqueue({ action: 'deletePhoto', id }); const d = $('#dlgImg'); if (d.open) d.close(); }
      break;
    case 'saveSet':
      store.set('vsc.by', $('#sBy').value.trim()); store.set('vsc.key', $('#sKey').value.trim()); store.set('vsc.api', $('#sApi').value.trim());
      Object.keys(warned).forEach(k => delete warned[k]);
      $('#dlgSet').close(); toast('已儲存設定'); sync(true); break;
    case 'clearCache':
      if (queue.length && !confirm('還有未上傳的資料，確定要清除？')) break;
      ['vsc.db', 'vsc.queue', 'vsc.last'].forEach(store.del);
      DB = EMPTY(); queue = []; net.last = 0; photoCache.clear();
      $('#dlgSet').close(); rebuild(); renderActive(); sync(true); break;
    default: handlePlanAct(act, el, e);
  }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role=button]')) { e.preventDefault(); e.target.click(); }
});
// 點視窗外面可關閉的只有「看照片」和「設定」；填資料的表單與隊伍代碼視窗不會被誤觸關掉
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d && ['dlgImg', 'dlgSet'].includes(d.id)) d.close(); }));
$('#dlgGate').addEventListener('cancel', e => e.preventDefault());       // 隊伍代碼視窗不能用 Esc 關掉
$('#fltQ').addEventListener('input', renderCollect);
$('#vq').addEventListener('input', renderView);
$('#vq').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const q = normMatch(e.target.value);
  if (X.matchMap.has(q) || X.info.has(q)) return;
  const s = suggest(q)[0]; if (s) { e.preventDefault(); gotoView(s.id); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(false); });
window.addEventListener('online', () => sync(false));
setInterval(() => { if (!document.hidden) sync(false); }, CONFIG.REFRESH_MS);

rebuild();
showTab(state.tab);
if (!store.get('vsc.key', '')) openGate();                               // 還沒填隊伍代碼 → 跳出視窗
sync(false);