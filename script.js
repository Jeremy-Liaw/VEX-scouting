'use strict';

/* =====================================================================
 * VEX 情蒐站 — 前端邏輯
 * 資料來源：Google 試算表（透過 Apps Script）。寫入先存本機佇列、再上傳，場上網路不好也能用。
 * ===================================================================== */

const CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbxivEysYSclMikQs41HpjY_4yhZMPJIF1rzxWlY0QKzSCQzmoTYACV1-LAFvKMibgcULg/exec',            // ← 貼上 Apps Script「網頁應用程式」網址（/exec 結尾）；也可以在網頁「設定」裡填
  DEFAULT_TEAM: '3952B',  // 試算表 Config 分頁沒有 myTeam 時使用
  REFRESH_MS: 45000,      // 自動更新間隔
};

const SPEED  = ['極快', '快', '中', '慢'];            // 對應 4 3 2 1
const TOGGLE = ['超穩', '穩定', '一般', '不易成功'];   // 對應 4 3 2 1
const lvOf   = (list, t) => { const i = list.indexOf(t); return i < 0 ? 0 : 4 - i; };
const lvName = (list, v) => list[Math.min(3, Math.max(0, 4 - Math.round(v)))];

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
const EMPTY = () => ({ teams: [], schedule: [], scouting: [], photos: [], progress: [], config: {} });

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
  d.photos = (r.photos || []).map(p => ({ id: String(p.id), time: Number(p.time) || 0, by: p.by || '', team: normTeam(p.team) }));
  d.progress = (r.progress || []).map(normMatch);
  d.config = r.config || {};
  return d;
}

let DB = normalizeDB(store.get('vsc.db', {}));
let queue = store.get('vsc.queue', []);
const net = { online: true, last: store.get('vsc.last', 0) };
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
    case 'photo':
      if (!db.photos.some(p => p.id === op.id)) db.photos.push({ id: op.id, time: op.time, by: op.by || '', team: op.team });
      break;
    case 'setDone':
      db.progress = db.progress.filter(m => m !== op.match);
      if (op.done) db.progress.push(op.match);
      break;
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

async function flush() {
  const key = store.get('vsc.key', '');
  while (queue.length) {
    if (!key) { toastOnce('nokey', '請先到「設定」輸入通行碼，資料才能上傳'); return; }
    const op = queue[0];
    let res;
    try { res = await postJSON(Object.assign({}, op, { key })); }
    catch (e) { net.online = false; return; }
    if (!res.ok) {
      if (res.error === 'bad key') { toastOnce('badkey', '通行碼錯誤，請到「設定」修改'); return; }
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
const state = { tab: store.get('vsc.tab', 'collect'), flt: 'all' };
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
  X = { my, matches, matchMap, done, byTeam, info, teamList, cursor, mine, future, rel, relPast, agg: new Map() };
}

// 某一隊所有觀察的彙總：速度/Toggle 取平均，Skills 取最新，文字欄去重
function aggregate(team) {
  const hit = X.agg.get(team); if (hit) return hit;
  const rows = DB.scouting.filter(r => r.team === team).sort((a, b) => a.time - b.time);
  const metric = (key, list) => {
    const vals = rows.map(r => lvOf(list, r[key])).filter(v => v > 0);
    const n = vals.length, avg = n ? vals.reduce((a, b) => a + b, 0) / n : null;
    return { n, avg, label: n ? lvName(list, avg) : '', lv: n ? Math.round(avg) : 0 };
  };
  const uniq = key => {
    const seen = new Set(), out = [];
    rows.forEach(r => {
      const t = (r[key] || '').trim(); if (!t) return;
      const k = t.toLowerCase(); if (seen.has(k)) return; seen.add(k);
      out.push({ text: t, by: r.by, ref: r.matchRef });
    });
    return out;
  };
  const sk = rows.filter(r => r.skills !== '' && isFinite(Number(r.skills)));
  const a = {
    rows, n: rows.length,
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

/* ---------- 頁面 1：蒐集資訊 ---------- */
function teamCard(t) {
  const a = aggregate(t.team), isMe = t.team === X.my;
  const rels = (X.rel.get(t.team) || []).slice(0, 3).map(r => relChip(r, false)).join('');
  return `<div class="card hover team ${isMe ? 'me' : ''}" role="button" tabindex="0" data-act="collect" data-id="${esc(t.team)}">
    <div class="t-id">${esc(t.team)}${isMe ? '<span class="chip solid-blue">我們</span>' : ''}</div>
    <div class="t-name">${esc(t.name || '')}</div>
    <div class="chips">${isMe ? '' : obsChip(a.n)}${a.photos.length ? `<span class="chip gray">📷 ${a.photos.length}</span>` : ''}${rels}</div>
  </div>`;
}

function renderCollect() {
  const q = normTeam($('#fltQ').value), f = state.flt, all = X.teamList;
  let list = all.filter(t => !q || t.team.includes(q) || (t.name || '').toUpperCase().includes(q));
  if (f !== 'all') {
    list = list.filter(t => {
      if (t.team === X.my) return false;
      const n = aggregate(t.team).n;
      return f === 'none' ? n === 0 : f === 'low' ? n < 2 : X.rel.has(t.team);
    });
  }
  const scouted = all.filter(t => t.team !== X.my && aggregate(t.team).n > 0).length;
  $('#collectStat').textContent = all.length ? `共 ${all.length} 隊 · 已蒐集 ${scouted} 隊 · 顯示 ${list.length} 隊` : '';
  $('#teamGrid').innerHTML = list.length ? list.map(teamCard).join('')
    : emptyBlock(all.length ? '沒有符合的隊伍' : '試算表還沒有隊伍或賽程資料。<br>請在 Teams 分頁填入隊伍（或貼上賽程），再按右上角 ↻。');
  $$('.flt button').forEach(b => b.classList.toggle('on', b.dataset.f === f));
}

function openForm(team) {
  const t = X.info.get(team) || { team, name: '' }, a = aggregate(team);
  const st = { qp: '', speed: '', toggle: '', photos: [] };
  const dlg = $('#dlgForm');
  const seg = (key, list) => `<div class="segs" data-seg="${key}">${list.map(x => `<button type="button" data-v="${x}">${x}</button>`).join('')}</div>`;
  dlg.innerHTML = `
  <form class="sheet-in" id="scoutForm" autocomplete="off">
    <div class="sheet-h">
      <div><div class="sheet-t">${esc(team)} <span>${esc(t.name || '')}</span></div>
      <div class="sub">已蒐集 ${a.n} 場${a.n ? '（再多蒐集幾場，平均會更準）' : ''}</div></div>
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
      <div class="f"><label>機器照片 <em>選填 · 最多 3 張</em></label><div id="fThumbs" class="thumbs"></div>
        <label class="btn ghost filebtn"><input id="fFile" type="file" accept="image/*" multiple hidden>📷 拍照 / 選圖</label></div>
    </div>
    <div class="sheet-f"><button type="button" class="btn" data-act="closeDlg">取消</button><button type="submit" class="btn primary">送出這一場</button></div>
  </form>`;

  const form = $('#scoutForm', dlg);
  const ref = () => { const n = $('#fNum', dlg).value.replace(/\D/g, ''); return st.qp && n ? st.qp + n : ''; };
  const updRef = () => { $('#fRef', dlg).textContent = ref(); };
  const drawThumbs = () => {
    $('#fThumbs', dlg).innerHTML = st.photos.map((p, i) => `<div class="th"><img src="${p}" alt=""><button type="button" data-rm="${i}" aria-label="移除">✕</button></div>`).join('');
  };
  form.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { st.photos.splice(Number(rm.dataset.rm), 1); drawThumbs(); return; }
    const b = e.target.closest('.segs button'); if (!b) return;
    const key = b.parentNode.dataset.seg, v = b.dataset.v;
    st[key] = st[key] === v ? '' : v;                          // 再點一次＝取消選擇
    $$('button', b.parentNode).forEach(x => x.classList.toggle('on', x.dataset.v === st[key]));
    updRef();
  });
  $('#fNum', dlg).addEventListener('input', updRef);
  $('#fFile', dlg).addEventListener('change', async e => {
    for (const file of [...e.target.files]) {
      if (st.photos.length >= 3) { toast('最多 3 張'); break; }
      try { st.photos.push(await shrink(file)); } catch (err) { toast('無法讀取這張圖片'); }
    }
    e.target.value = ''; drawThumbs();
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const skills = $('#fSkills', dlg).value.trim(), special = $('#fSpecial', dlg).value.trim(), weak = $('#fWeak', dlg).value.trim();
    if (!st.speed && !st.toggle && !skills && !special && !weak && !st.photos.length) return toast('至少填一項再送出');
    if (skills && (!isFinite(Number(skills)) || Number(skills) < 0)) return toast('Skills 分數請輸入數字');
    const now = Date.now();
    const ops = [{ action: 'scout', id: uid(), time: now, team, matchRef: ref(), stackSpeed: st.speed, toggle: st.toggle, skills, special, weakness: weak }];
    st.photos.forEach(p => ops.push({ action: 'photo', id: uid(), time: now, team, data: p }));
    enqueue(...ops);
    dlg.close();
    toast(`已記錄 ${team} · 累計 ${aggregate(team).n} 場`);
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
  const intel = (!a.n && !a.photos.length)
    ? `<section class="card"><h3>情報</h3><div class="muted">還沒有這隊的情報。</div><button type="button" class="btn primary mt" data-act="collect" data-id="${esc(team)}">去蒐集這隊</button></section>`
    : `<section class="card"><h3>情報 <span class="sub">累計 ${a.n} 場觀察</span></h3>
      <div class="chips gap">${lvChip('循環速度', a.speed)}${lvChip('Toggle', a.toggle)}${skillChip(a)}</div>
      ${(a.speed.n < 2 || a.toggle.n < 2) && a.n ? '<div class="muted small mt">循環速度與 Toggle 穩定度建議看 2–3 場再參考，目前資料還不夠多。</div>' : ''}
      ${a.refs.length ? `<div class="kv"><span>觀察過的場次</span><div class="chips">${a.refs.map(r => `<button type="button" class="chip gray link" data-act="match" data-id="${esc(r)}">${esc(r)}</button>`).join('')}</div></div>` : ''}
      <h4>特別結構</h4>${list(a.specials, 'good')}
      <h4>弱點 / 值得注意</h4>${list(a.weaks, 'warn')}
      ${a.photos.length ? `<h4>機器照片</h4><div class="gallery">${a.photos.map(p => `<button type="button" class="ph" data-act="photo" data-id="${esc(p.id)}"><img data-pid="${esc(p.id)}" alt="機器照片"></button>`).join('')}</div>` : ''}
      <button type="button" class="btn primary mt" data-act="collect" data-id="${esc(team)}">再蒐集一場</button>
      <details class="raw"><summary>原始紀錄（${a.rows.length}）</summary>${a.rows.slice().reverse().map(r => `<div class="rawrow">
        <div><b>${fmtDT(r.time)}</b> ${esc(r.by)} ${r.matchRef ? `<span class="chip gray">${esc(r.matchRef)}</span>` : ''}<br>
        <small>循環 ${esc(r.stackSpeed || '—')} · Toggle ${esc(r.toggle || '—')} · Skills ${esc(r.skills || '—')}</small></div>
        <button type="button" class="btn small danger" data-act="delScout" data-id="${esc(r.id)}">刪除</button></div>`).join('')}
        ${a.photos.map(p => `<div class="rawrow"><div><b>${fmtDT(p.time)}</b> ${esc(p.by)} <small>照片</small></div><button type="button" class="btn small danger" data-act="delPhoto" data-id="${esc(p.id)}">刪除</button></div>`).join('')}
      </details></section>`;

  return `<section class="card hero"><div class="hero-id">${esc(team)}</div><div class="hero-name">${esc(t.name || '')}</div>
    <div class="sub">${esc(t.school || '')}</div><div class="chips gap">${tags}</div>${pastLine}</section>${watch}${intel}`;
}

function teamMini(team, matchId) {
  const isMe = team === X.my, t = X.info.get(team) || { name: '' }, a = aggregate(team);
  const rels = (X.rel.get(team) || []).filter(r => r.match.id !== matchId);
  const body = a.n
    ? `<div class="chips gap">${lvChip('循環', a.speed)}${lvChip('Toggle', a.toggle)}${skillChip(a)}</div>
       ${a.specials.length ? `<div class="snip good">${esc(a.specials[0].text)}</div>` : ''}${a.weaks.length ? `<div class="snip warn">${esc(a.weaks[0].text)}</div>` : ''}`
    : '<div class="muted small">尚無情報</div>';
  return `<div class="mini ${isMe ? 'me' : ''}" role="button" tabindex="0" data-act="team" data-id="${esc(team)}">
    <div class="mini-h"><b>${esc(team)}</b><span>${esc(t.name || '')}</span>${isMe ? '<span class="chip solid-blue">我們</span>' : ''}${a.photos.length ? '<span class="chip gray">📷</span>' : ''}</div>
    ${rels.length ? `<div class="chips gap">${rels.map(r => relChip(r, false)).join('')}</div>` : ''}${body}</div>`;
}

function matchDetail(id) {
  const m = X.matchMap.get(id), mineM = X.mine.find(x => x.id === id), isDone = X.done.has(id);
  const banner = mineM ? `<div class="mine-banner ${mineM.side}">★ 我們的比賽 · ${mineM.side === 'red' ? '紅' : '藍'}方${isDone ? ' · 已完成' : ''}</div>` : '';
  const ally = (side, teams) => `<section class="ally ${side}"><h3>${side === 'red' ? '紅方' : '藍方'}<small>${side === 'red' ? 'RED' : 'BLUE'}</small></h3>
    ${teams.map(t => teamMini(t, id)).join('') || '<div class="muted">未填隊伍</div>'}</section>`;
  return `<section class="card hero"><div class="hero-id">${esc(m.id)}</div><div class="sub">${esc(metaOf(m) || '未標示場地 / 時間')}</div>${banner}</section>
    <div class="allies">${ally('red', m.red)}${ally('blue', m.blue)}</div>`;
}

/* ---------- 頁面 3：關於自己 ---------- */
function renderMe() {
  const out = $('#meOut');
  if (!X.matches.length) { out.innerHTML = emptyBlock('試算表的 Schedule 分頁還沒有賽程。<br>貼上賽程後按右上角 ↻ 更新。'); return; }
  if (!X.mine.length) { out.innerHTML = emptyBlock(`賽程裡找不到我們（${esc(X.my)}）。<br>請確認 Config 分頁的 myTeam 與賽程隊號一致。`); return; }
  const total = X.mine.length, n = X.mine.filter(m => X.done.has(m.id)).length, next = X.future[0];
  const hero = `<section class="card hero-me"><div class="hm-top">
      <div><div class="sub">比賽進度</div><div class="big">${n}<span> / ${total}</span></div></div>
      ${next ? `<div class="next" role="button" tabindex="0" data-act="match" data-id="${esc(next.id)}"><div class="sub">下一場</div><b>${esc(next.id)}</b>
        <span class="chip ${next.side === 'red' ? 'solid-red' : 'solid-blue'}">${next.side === 'red' ? '紅方' : '藍方'}</span><small>${esc(metaOf(next))}</small></div>`
        : `<div class="next none">${n === total ? '全部打完了 🎉' : '沒有待打的場次'}</div>`}</div>
    <div class="prog"><i style="width:${n / total * 100}%"></i></div></section>`;
  const rows = X.mine.map(m => {
    const done = X.done.has(m.id), isNext = next && next.id === m.id;
    return `<div class="card mrow ${done ? 'done' : ''} ${isNext ? 'next-row' : ''}" role="button" tabindex="0" data-act="match" data-id="${esc(m.id)}">
      <button type="button" class="check ${done ? 'on' : ''}" data-act="done" data-id="${esc(m.id)}" aria-label="${done ? '取消完成' : '標記為已比完'}">${CHECK_SVG}</button>
      <div class="mrow-main">
        <div class="mrow-top"><b>${esc(m.id)}</b><span class="chip ${m.side === 'red' ? 'red' : 'blue'}">${m.side === 'red' ? '紅' : '藍'}方</span>${isNext ? '<span class="chip solid-blue">下一場</span>' : ''}</div>
        <div class="mrow-sub">隊友 <b>${esc(m.partners.join('、') || '—')}</b><br>對手 <b>${esc(m.opps.join('、') || '—')}</b></div>
      </div>
      <div class="mrow-meta">${esc(fieldLabel(m.field))}<br>${esc(m.time)}</div></div>`;
  }).join('');
  out.innerHTML = hero + `<div class="list">${rows}</div>`;
}

/* ---------- 設定、狀態列、分頁 ---------- */
function openSettings() {
  const dlg = $('#dlgSet');
  dlg.innerHTML = `<div class="sheet-in">
    <div class="sheet-h"><div class="sheet-t">設定</div><button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button></div>
    <div class="sheet-b">
      <div class="f"><label>你的名字（會記錄是誰蒐集的）</label><input id="sBy" type="text" value="${esc(store.get('vsc.by', ''))}"></div>
      <div class="f"><label>通行碼（向隊友索取；沒有通行碼只能看、不能寫）</label><input id="sKey" type="password" value="${esc(store.get('vsc.key', ''))}" autocomplete="off"></div>
      <div class="f"><label>API 網址（留空則使用 script.js 裡的 API_URL）</label><input id="sApi" type="text" value="${esc(store.get('vsc.api', ''))}" placeholder="https://script.google.com/macros/s/…/exec"></div>
      <div class="muted small">我方隊號：<b>${esc(X.my)}</b>（在試算表 Config 分頁的 myTeam 修改）<br>本機：${DB.teams.length} 隊 · ${DB.scouting.length} 筆情蒐 · 待上傳 ${queue.length} 筆</div>
      <button type="button" class="btn danger mt" data-act="clearCache">清除本機快取</button>
    </div>
    <div class="sheet-f"><button type="button" class="btn" data-act="closeDlg">取消</button><button type="button" class="btn primary" data-act="saveSet">儲存</button></div></div>`;
  dlg.showModal();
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
  b.hidden = !!apiUrl();
  b.innerHTML = '尚未連接試算表。請依 README 部署 Apps Script，再把網址貼到「設定」或 script.js 的 <code>API_URL</code>。';
}

function renderActive() {
  renderStatus();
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
  const id = el.dataset.id;
  switch (el.dataset.act) {
    case 'tab': showTab(el.dataset.tab); break;
    case 'refresh': sync(true); break;
    case 'settings': openSettings(); break;
    case 'flt': state.flt = el.dataset.f; renderCollect(); break;
    case 'collect': openForm(id); break;
    case 'team': case 'match': gotoView(id); break;
    case 'done': e.stopPropagation(); toggleDone(id); break;
    case 'back': { const prev = nav.pop(); $('#vq').value = prev ?? ''; renderView(); break; }
    case 'vclear': nav = []; $('#vq').value = ''; renderView(); $('#vq').focus(); break;
    case 'closeDlg': el.closest('dialog').close(); break;
    case 'photo': {
      const dlg = $('#dlgImg'); dlg.innerHTML = '<img alt="機器照片">'; dlg.showModal();
      getPhoto(id).then(src => { $('img', dlg).src = src; }).catch(() => { dlg.close(); toast('照片載入失敗'); });
      break;
    }
    case 'delScout': if (confirm('刪除這一筆情蒐紀錄？')) enqueue({ action: 'deleteScout', id }); break;
    case 'delPhoto': if (confirm('刪除這張照片？')) enqueue({ action: 'deletePhoto', id }); break;
    case 'saveSet':
      store.set('vsc.by', $('#sBy').value.trim()); store.set('vsc.key', $('#sKey').value.trim()); store.set('vsc.api', $('#sApi').value.trim());
      Object.keys(warned).forEach(k => delete warned[k]);
      $('#dlgSet').close(); toast('已儲存設定'); sync(true); break;
    case 'clearCache':
      if (queue.length && !confirm('還有未上傳的資料，確定要清除？')) break;
      ['vsc.db', 'vsc.queue', 'vsc.last'].forEach(store.del);
      DB = EMPTY(); queue = []; net.last = 0; photoCache.clear();
      $('#dlgSet').close(); rebuild(); renderActive(); sync(true); break;
  }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role=button]')) { e.preventDefault(); e.target.click(); }
});
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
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
sync(false);