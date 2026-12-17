'use strict';

/* =====================================================================
 * Skills / Interview 排程與時間軸（「關於自己」頁使用）
 * 這個檔案要在 script.js 之前載入；只定義函式與常數，不會自己執行。
 * ===================================================================== */

// Skills：Driving 3 次 + Auto 3 次，每一格是固定的 id（driving1 … auto3）
const SKILL_SLOTS = [1, 2, 3].map(n => ({ id: 'driving' + n, kind: 'driving', n }))
  .concat([1, 2, 3].map(n => ({ id: 'auto' + n, kind: 'auto', n })));
const KIND_NAME = { driving: 'Driving', auto: 'Auto', interview: 'Interview' };

/* ---------- 時間：把「12/18 09:30」「09:30」「9:30 AM」轉成可以比較的分鐘數 ---------- */
function parseWhen(s) {
  s = String(s || '').trim();
  const t = /(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/.exec(s);
  if (!t) return null;
  let h = +t[1];
  const mi = +t[2], ap = t[3] && t[3].toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  const d = /(?:\d{4}[-\/])?(\d{1,2})[-\/](\d{1,2})/.exec(s.slice(0, t.index));
  return (d ? (+d[1] * 31 + +d[2]) : 0) * 1440 + h * 60 + mi;
}
const dayOf = s => {
  const d = /(?:\d{4}[-\/])?(\d{1,2})[-\/](\d{1,2})/.exec(String(s || '').split(/\d{1,2}:\d{2}/)[0]);
  return d ? `${+d[1]}/${+d[2]}` : '';
};
const minToClock = m => `${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
const padTime = t => /^\d{1,2}:\d{2}$/.test(t || '') ? t.padStart(5, '0') : '';
const fmtGap = d => d < 60 ? `${d} 分鐘` : `${Math.floor(d / 60)} 小時${d % 60 ? ' ' + (d % 60) + ' 分' : ''}`;

/* ---------- 排程資料 ---------- */
const planKey = p => parseWhen((p.day ? p.day + ' ' : '') + p.time);
const planTitle = p => p.kind === 'interview' ? (p.label || 'Interview') : `${KIND_NAME[p.kind]} ${p.n}`;
const planWhen = p => [p.day, p.time].filter(Boolean).join(' ');
const planById = id => DB.plans.find(p => p.id === id) || null;
const slotPlan = slot => planById(slot.id) || { id: slot.id, kind: slot.kind, n: slot.n, label: '', day: '', time: '', place: '', note: '', score: '', done: false };
const planOp = p => ({ action: 'savePlan', id: p.id, kind: p.kind, n: p.n, label: p.label, day: p.day, time: p.time, place: p.place, note: p.note, score: p.score, done: p.done });
function interviews() {
  return DB.plans.filter(p => p.kind === 'interview')
    .sort((a, b) => (planKey(a) ?? 1e9) - (planKey(b) ?? 1e9));
}

/* ---------- 時間軸：我們的比賽 + 已排時間的 Skills / Interview ---------- */
function buildTimeline() {
  const list = X.mine.map(m => ({ type: 'match', m, key: parseWhen(m.time) }));
  const hasKeys = list.some(x => x.key != null);
  const plans = DB.plans.filter(p => p.time)
    .map(p => ({ type: 'plan', p, key: planKey(p) })).filter(x => x.key != null).sort((a, b) => a.key - b.key);
  plans.forEach(x => {
    if (!hasKeys) { list.push(x); return; }                      // 賽程沒有時間 → 無法穿插，接在最後
    const i = list.findIndex(y => y.key != null && y.key > x.key);
    if (i < 0) list.push(x); else list.splice(i, 0, x);
  });
  // 還沒完成的排程如果離某場「還沒打的比賽」太近，標記警告
  const ms = list.filter(y => y.type === 'match' && y.key != null && !X.done.has(y.m.id));
  list.forEach(x => {
    if (x.type !== 'plan' || x.p.done) return;
    const near = ms.map(y => ({ y, d: Math.abs(y.key - x.key) })).filter(o => o.d < CONFIG.CLASH_MIN).sort((a, b) => a.d - b.d)[0];
    if (near) x.clash = near;
  });
  return list;
}

function planRow(p, clash, flat) {
  const isIv = p.kind === 'interview';
  const sub = [p.place, p.score !== '' ? `分數 ${p.score}` : '', p.note].filter(Boolean).join(' · ');
  const warn = clash ? `<span class="chip solid-red">⚠ ${clash.d ? `離 ${esc(clash.y.m.id)} 只有 ${clash.d} 分` : `和 ${esc(clash.y.m.id)} 同時`}</span>` : '';
  return `<div class="card mrow plan ${p.kind} ${p.done ? 'done' : ''} ${flat ? 'flat' : ''}" role="button" tabindex="0" data-act="plan" data-id="${esc(p.id)}">
    <button type="button" class="check ${p.done ? 'on' : ''}" data-act="planDone" data-id="${esc(p.id)}" aria-label="${p.done ? '取消完成' : '標記為已完成'}">${CHECK_SVG}</button>
    <div class="mrow-main"><div class="mrow-top"><b>${esc(planTitle(p))}</b><span class="chip ${isIv ? 'violet' : 'amber'}">${isIv ? '面試' : 'Skills'}</span>${warn}</div>
    ${sub ? `<div class="mrow-sub">${esc(sub)}</div>` : ''}</div>
    <div class="mrow-meta">${esc(p.day)}${p.day ? '<br>' : ''}${esc(p.time || '未排時間')}</div></div>`;
}

function timelineHtml() {
  const tl = buildTimeline();
  const next = X.future[0];
  let prevKey = null, html = '';
  tl.forEach(x => {
    if (x.key != null && prevKey != null) {
      const d = x.key - prevKey;
      if (d > 0 && d <= 720) html += `<div class="gapline"><span>相隔 ${fmtGap(d)}</span></div>`;
    }
    if (x.key != null) prevKey = x.key;
    html += x.type === 'match' ? matchRow(x.m, next && next.id === x.m.id) : planRow(x.p, x.clash);
  });
  return `<h3 class="sec">時間軸 <span class="sub">我們的比賽 · Skills · Interview</span></h3><div class="list tl">${html}</div>`;
}

/* ---------- Skills 與 Interview 卡片 ---------- */
function skillsCardHtml() {
  const slots = SKILL_SLOTS.map(slotPlan);
  const best = kind => {
    const v = slots.filter(p => p.kind === kind && p.score !== '' && isFinite(Number(p.score))).map(p => Number(p.score));
    return v.length ? Math.max(...v) : null;
  };
  const bd = best('driving'), ba = best('auto');
  const used = kind => slots.filter(p => p.kind === kind && p.done).length;
  const tile = p => `<div class="slot ${p.done ? 'done' : ''} ${p.time ? '' : 'empty'}" role="button" tabindex="0" data-act="plan" data-id="${esc(p.id)}">
      <b>第 ${p.n} 次</b><span>${p.time ? esc(planWhen(p)) : '未排時間'}</span><small>${p.score !== '' ? '分數 ' + esc(p.score) : esc(p.place || '\u00a0')}</small>${p.done ? '<i>✓</i>' : ''}</div>`;
  const group = (kind, title) => `<div class="slot-h"><h4>${title}</h4><span class="sub">已完成 ${used(kind)} / 3</span></div>
      <div class="slots">${slots.filter(p => p.kind === kind).map(tile).join('')}</div>`;
  const total = bd == null && ba == null ? '—' : (bd || 0) + (ba || 0);
  return `<section class="card"><h3>Skills 排程 <span class="sub">Driving 3 次 · Auto 3 次</span></h3>
    <div class="chips"><span class="lv lv0"><em>最佳 Driving</em>${bd == null ? '—' : bd}</span><span class="lv lv0"><em>最佳 Auto</em>${ba == null ? '—' : ba}</span><span class="lv lv3"><em>合計</em>${total}</span></div>
    ${group('driving', 'Driving（操控）')}${group('auto', 'Auto（自動）')}
    <div class="muted small mt">點格子設定時間；打完填入分數並標記完成。排好時間的會自動穿插到上面的時間軸。</div></section>`;
}

function interviewCardHtml() {
  const list = interviews();
  return `<section class="card"><h3>Interview 面試</h3>
    ${list.length ? `<div class="list">${list.map(p => planRow(p, null, true)).join('')}</div>` : '<div class="muted">還沒有排面試。時間確定後按下面新增。</div>'}
    <button type="button" class="btn primary mt" data-act="addIv">＋ 新增面試</button></section>`;
}

/* ---------- 空檔：我們兩場「還沒打」的比賽之間，前後都留得出緩衝的時段 ---------- */
function freeWindows() {
  const ms = X.mine.filter(m => !X.done.has(m.id) && m.order > X.cursor)
    .map(m => ({ m, key: parseWhen(m.time) })).filter(x => x.key != null);
  const out = [];
  for (let i = 0; i + 1 < ms.length; i++) {
    const a = ms[i], b = ms[i + 1], gap = b.key - a.key;
    if (gap >= 2 * CONFIG.CLASH_MIN && gap <= 720) {
      const mid = Math.round((a.key + gap / 2) / 5) * 5;
      out.push({ label: `${a.m.id}→${b.m.id} ${minToClock(mid)}`, time: minToClock(mid), day: dayOf(a.m.time) });
    }
  }
  return out.slice(0, 8);
}

/* ---------- 編輯視窗 ---------- */
function openPlan(id) {
  const slot = SKILL_SLOTS.find(s => s.id === id);
  const p = id ? (slot ? slotPlan(slot) : planById(id))
    : { id: 'iv' + Date.now().toString(36), kind: 'interview', n: 0, label: '', day: '', time: '', place: '', note: '', score: '', done: false, isNew: true };
  if (!p) return;
  const isIv = p.kind === 'interview';
  const exists = DB.plans.some(x => x.id === p.id);
  const wins = freeWindows();
  const dlg = $('#dlgPlan');
  dlg.innerHTML = `<form class="sheet-in" id="planForm" autocomplete="off">
    <div class="sheet-h"><div><div class="sheet-t">${p.isNew ? '新增面試' : esc(planTitle(p))}</div>
      <div class="sub">${isIv ? 'Interview · 填入面試的時間與地點' : 'Skills · 在場次之間安排這一次'}</div></div>
      <button type="button" class="x" data-act="closeDlg" aria-label="關閉">✕</button></div>
    <div class="sheet-b">
      ${isIv ? `<div class="f"><label>名稱</label><input id="plLabel" type="text" maxlength="40" value="${esc(p.label)}" placeholder="例：Design 面試"></div>` : ''}
      <div class="row2">
        <div class="f"><label>時間</label><input id="plTime" type="time" value="${esc(padTime(p.time))}"></div>
        <div class="f"><label>日期 <em>選填</em></label><input id="plDay" type="text" inputmode="numeric" maxlength="5" value="${esc(p.day)}" placeholder="12/18"></div>
      </div>
      ${wins.length ? `<div class="f"><label>空檔建議 <em>點一下帶入時間</em></label><div class="opts">${wins.map(w => `<button type="button" data-win="${esc(w.time)}" data-day="${esc(w.day)}">${esc(w.label)}</button>`).join('')}</div></div>` : ''}
      <div class="f"><label>${isIv ? '面試地點' : '場地 / 位置'} <em>選填</em></label><input id="plPlace" type="text" maxlength="40" value="${esc(p.place)}"></div>
      ${isIv ? '' : `<div class="f"><label>分數 <em>打完再填</em></label><input id="plScore" type="text" inputmode="numeric" maxlength="4" value="${esc(p.score)}" placeholder="例：38"></div>`}
      <div class="f"><label>備註 <em>選填</em></label><input id="plNote" type="text" maxlength="100" value="${esc(p.note)}"></div>
      <label class="check-line"><input id="plDone" type="checkbox" ${p.done ? 'checked' : ''}> 這一項已經完成</label>
    </div>
    <div class="sheet-f">${exists ? `<button type="button" class="btn danger" data-act="planDel" data-id="${esc(p.id)}">${isIv ? '刪除' : '清除'}</button><span class="grow"></span>` : ''}
      <button type="button" class="btn" data-act="closeDlg">取消</button><button type="submit" class="btn primary">儲存</button></div></form>`;
  const form = $('#planForm', dlg);
  form.addEventListener('click', e => {
    const w = e.target.closest('[data-win]'); if (!w) return;
    $('#plTime', dlg).value = padTime(w.dataset.win);
    if (w.dataset.day) $('#plDay', dlg).value = w.dataset.day;
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const val = k => { const el = $('#' + k, dlg); return el ? el.value.trim() : ''; };
    const day = val('plDay'), time = val('plTime'), score = val('plScore');
    if (day && !/^\d{1,2}\/\d{1,2}$/.test(day)) return toast('日期請寫成 月/日，例如 12/18');
    if (score && (!isFinite(Number(score)) || Number(score) < 0)) return toast('分數請輸入數字');
    if (isIv && !val('plLabel') && !time) return toast('請至少填名稱或時間');
    const rec = { action: 'savePlan', id: p.id, kind: p.kind, n: p.n, label: isIv ? val('plLabel') : '', day, time,
      place: val('plPlace'), note: val('plNote'), score: isIv ? '' : score, done: $('#plDone', dlg).checked };
    if (!isIv && !time && !day && !rec.place && !rec.note && !score && !rec.done) {      // 整格清空 = 清除
      if (exists) enqueue({ action: 'deletePlan', id: p.id });
    } else enqueue(rec);
    dlg.close();
    toast('已儲存');
  });
  dlg.showModal();
}

function togglePlanDone(id) {
  const slot = SKILL_SLOTS.find(s => s.id === id), p = slot ? slotPlan(slot) : planById(id);
  if (p) enqueue(Object.assign(planOp(p), { done: !p.done }));
}

// 給 script.js 的事件分派呼叫；有處理就回傳 true
function handlePlanAct(act, el, e) {
  const id = el.dataset.id;
  switch (act) {
    case 'plan': openPlan(id); return true;
    case 'planDone': e.stopPropagation(); togglePlanDone(id); return true;
    case 'addIv': openPlan(null); return true;
    case 'planDel':
      if (confirm('確定刪除這一項排程？')) { enqueue({ action: 'deletePlan', id }); $('#dlgPlan').close(); }
      return true;
  }
  return false;
}