// Редактор позицій: де на сцені 1920×1080 стоять трекер, фінанси й «розіграно».
// Під рамками крутиться справжній віджет, тож видно реальний результат.
// На стрім зміни йдуть лише після «Сохранить» — посеред ефіру нічого не стрибає.

import { DEFAULT_LAYOUT, TRACKER_W } from './config.js';
import { $, num, clamp } from './util.js';
import { toast, guard, syncInput } from './ui.js';
import { mountStage, getStageBg, setStageBg } from './stage.js';

const PATH = 'widgets/layout';

// fallback — приблизний розмір блока, поки прев'ю ще не завантажилось.
const BLOCKS = [
  { key: 'widget', label: 'Трекер и колесо', color: '#7cc4ff', fallback: { w: 580, h: 520 } },
  { key: 'finance', label: 'Финансы', color: '#f39c12', fallback: { w: 430, h: 30 } },
  { key: 'stats', label: 'Разыграно', color: '#f5c518', fallback: { w: 190, h: 40 } },
];

const clone = (v) => JSON.parse(JSON.stringify(v));

function normalize(raw) {
  raw = raw || {};
  const pick = (key) => ({ ...DEFAULT_LAYOUT[key], ...(raw[key] || {}) });
  const w = pick('widget'), f = pick('finance'), s = pick('stats');
  return {
    widget: { x: Math.round(num(w.x)), y: Math.round(num(w.y)), w: Math.round(num(w.w)) || TRACKER_W },
    finance: { x: Math.round(num(f.x)), y: Math.round(num(f.y)), scale: num(f.scale) || 1 },
    stats: { x: Math.round(num(s.x)), y: Math.round(num(s.y)), scale: num(s.scale) || 1 },
  };
}

export function initLayout({ db, tabHooks, getTab }) {
  const el = {
    stage: $('#lo-stage'), items: $('#lo-items'), fields: $('#lo-fields'),
    save: $('#lo-save'), revert: $('#lo-revert'), reset: $('#lo-reset'),
  };

  let saved = normalize(null);
  let draft = clone(saved);
  let dirty = false;
  let selected = 'widget';
  let stage = null;
  let pushed = false;        // чернетку вже передано у прев'ю
  let timer = null;
  let subscribed = false;
  const boxes = {};

  const getScale = (key) => (key === 'widget' ? draft.widget.w / TRACKER_W : draft[key].scale);
  const setScale = (key, value) => {
    const s = clamp(value, 0.15, 6);
    if (key === 'widget') draft.widget.w = Math.round(TRACKER_W * s);
    else draft[key].scale = Math.round(s * 1000) / 1000;
  };

  /* ───────── Рамки на сцені ───────── */

  BLOCKS.forEach((block) => {
    const box = document.createElement('div');
    box.className = 'box';
    box.dataset.key = block.key;
    box.style.setProperty('--c', block.color);
    box.innerHTML = `<span>${block.label}</span><i class="handle" data-c="br"></i>`;
    el.items.appendChild(box);
    boxes[block.key] = box;
  });

  function place() {
    if (!stage) return;
    const scale = stage.scale();
    let rects = null;
    try { rects = stage.win()?.bbwRects?.(); } catch { /* прев'ю ще вантажиться */ }
    BLOCKS.forEach((block) => {
      const box = boxes[block.key];
      const rect = rects?.[block.key];
      const own = getScale(block.key);
      const w = rect && rect.w > 4 ? rect.w : block.fallback.w * own;
      const h = rect && rect.h > 4 ? rect.h : block.fallback.h * own;
      box.style.left = draft[block.key].x * scale + 'px';
      box.style.top = draft[block.key].y * scale + 'px';
      box.style.width = w * scale + 'px';
      box.style.height = h * scale + 'px';
      box.classList.toggle('is-sel', block.key === selected);
    });
  }

  function push() {
    const win = stage?.win();
    if (!win?.bbwSetLayout) return false;
    win.bbwSetLayout(dirty ? draft : null);
    return true;
  }

  function apply(changed = true) {
    if (changed) dirty = true;
    pushed = push();
    place();
    renderFields();
  }

  /* ───────── Поля справа ───────── */

  el.fields.innerHTML = BLOCKS.map((block) =>
    `<div class="lo-block" data-key="${block.key}" style="--c:${block.color}"><b>${block.label}</b><div class="line">`
    + '<label class="field grow"><span>X</span><input type="number" data-f="x"></label>'
    + '<label class="field grow"><span>Y</span><input type="number" data-f="y"></label>'
    + '<label class="field grow"><span>Размер, %</span><input type="number" data-f="scale" min="15" max="600"></label>'
    + '</div></div>'
  ).join('');

  function renderFields() {
    BLOCKS.forEach(({ key }) => {
      const root = el.fields.querySelector(`[data-key="${key}"]`);
      root.classList.toggle('is-sel', key === selected);
      syncInput(root.querySelector('[data-f="x"]'), draft[key].x);
      syncInput(root.querySelector('[data-f="y"]'), draft[key].y);
      syncInput(root.querySelector('[data-f="scale"]'), Math.round(getScale(key) * 100));
    });
    el.save.disabled = !dirty;
    el.revert.disabled = !dirty;
  }

  el.fields.addEventListener('input', (e) => {
    const key = e.target.closest('.lo-block')?.dataset.key;
    const field = e.target.dataset.f;
    if (!key || !field || e.target.value === '') return;
    selected = key;
    if (field === 'scale') setScale(key, num(e.target.value) / 100);
    else draft[key][field] = Math.round(num(e.target.value));
    apply();
  });
  el.fields.addEventListener('click', (e) => {
    const key = e.target.closest('.lo-block')?.dataset.key;
    if (key && key !== selected) { selected = key; place(); renderFields(); }
  });

  /* ───────── Мышь, касание, стрелки ───────── */

  el.items.addEventListener('pointerdown', (e) => {
    const box = e.target.closest('.box');
    if (!box || e.button !== 0 || !stage) return;
    e.preventDefault();
    const key = box.dataset.key;
    selected = key;
    const scale = stage.scale();
    const resize = !!e.target.closest('.handle');
    const sx = e.clientX, sy = e.clientY;
    const start = { ...draft[key] }, startScale = getScale(key), startW = box.offsetWidth || 1;
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (resize) setScale(key, startScale * Math.max(0.05, (startW + dx) / startW));
      else {
        draft[key].x = Math.round(start.x + dx / scale);
        draft[key].y = Math.round(start.y + dy / scale);
      }
      apply();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    place();
    renderFields();
  });

  document.addEventListener('keydown', (e) => {
    if (getTab() !== 'layout' || !e.key.startsWith('Arrow') || e.target.closest('input, select, textarea, dialog')) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') draft[selected].x -= step;
    if (e.key === 'ArrowRight') draft[selected].x += step;
    if (e.key === 'ArrowUp') draft[selected].y -= step;
    if (e.key === 'ArrowDown') draft[selected].y += step;
    apply();
  });

  /* ───────── Кнопки ───────── */

  el.save.addEventListener('click', async () => {
    await guard(db.set(PATH, draft), 'Позиции сохранены');
    saved = clone(draft);
    dirty = false;
    apply(false);
  });
  el.revert.addEventListener('click', () => { draft = clone(saved); dirty = false; apply(false); });
  el.reset.addEventListener('click', () => { draft = normalize(null); apply(); });

  $('#bg-url').value = getStageBg();
  $('#bg-form').addEventListener('submit', (e) => {
    e.preventDefault();
    setStageBg($('#bg-url').value.trim());
    toast('Фон обновлён');
  });

  tabHooks.layout = {
    open() {
      if (!subscribed) {
        subscribed = true;
        db.on(PATH, (value) => {
          saved = normalize(value);
          if (!dirty) { draft = clone(saved); apply(false); }
        });
      }
      stage = mountStage(el.stage, 'preview=layout', place);
      pushed = false;
      // Размеры блоков зависят от содержимого виджета, поэтому рамки
      // периодически сверяются с настоящим прев'ю.
      timer = setInterval(() => { if (!pushed) pushed = push(); place(); }, 400);
      apply(false);
    },
    close() {
      clearInterval(timer);
      stage?.unmount();
      stage = null;
      if (dirty) toast('Позиции изменены, но не сохранены', 'err');
    },
  };
}
