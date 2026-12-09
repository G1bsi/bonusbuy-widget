// Редактор позицій: де на сцені 1920×1080 стоять трекер, фінанси з «розіграно» і прогноз.
// Під рамками крутиться справжній віджет, тож видно реальний результат.
// Зміна зберігається, щойно блок відпустили; Ctrl+Z повертає попередній стан.

import { DEFAULT_LAYOUT, TRACKER_W } from './config.js';
import { $, num, clamp, debounce } from './util.js';
import { toast, guard } from './ui.js';
import { mountStage, getStageBg, setStageBg } from './stage.js';

const PATH = 'widgets/layout';

// fallback — приблизний розмір блока, поки прев'ю ще не завантажилось.
const BLOCKS = [
  { key: 'widget', label: 'Трекер и колесо', color: '#7cc4ff', fallback: { w: 580, h: 520 } },
  { key: 'finance', label: 'Финансы и разыграно', color: '#f39c12', fallback: { w: 520, h: 32 } },
  // right: блок прив'язаний правим краєм (поле r), росте вліво, тягнуть його за лівий нижній кут
  { key: 'predict', label: 'Прогноз', color: '#4ade80', fallback: { w: 800, h: 58 }, right: true },
];
// «Разыграно» в новом виджете стоит в одной строке с финансами и своей позиции
// не имеет. Но в базе она остаётся нетронутой: ею пользуется старый виджет.

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function normalize(raw) {
  raw = raw || {};
  const pick = (key) => ({ ...DEFAULT_LAYOUT[key], ...(raw[key] || {}) });
  const w = pick('widget'), f = pick('finance'), s = pick('stats'), p = pick('predict');
  return {
    widget: { x: Math.round(num(w.x)), y: Math.round(num(w.y)), w: Math.round(num(w.w)) || TRACKER_W },
    finance: { x: Math.round(num(f.x)), y: Math.round(num(f.y)), scale: num(f.scale) || 1 },
    stats: { x: Math.round(num(s.x)), y: Math.round(num(s.y)), scale: num(s.scale) || 1 },
    predict: { r: Math.round(num(p.r)), y: Math.round(num(p.y)), scale: num(p.scale) || 1 },
  };
}

export function initLayout({ db, tabHooks, getTab }) {
  const el = { stage: $('#lo-stage'), items: $('#lo-items') };

  let saved = normalize(null);     // те, що зараз у базі
  let draft = clone(saved);        // те, що на екрані (під час перетягування випереджає базу)
  let dragging = false;
  let selected = 'widget';
  let stage = null;
  let timer = null;
  let subscribed = false;
  const history = [];
  const boxes = {};
  const isRight = (key) => !!BLOCKS.find((b) => b.key === key)?.right;
  const xKey = (key) => (isRight(key) ? 'r' : 'x');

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
    box.classList.toggle('from-right', !!block.right);
    box.innerHTML = '<span></span><i class="handle" data-c="br"></i>';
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
      box.style.left = (block.right ? draft[block.key].r - w : draft[block.key].x) * scale + 'px';
      box.style.top = draft[block.key].y * scale + 'px';
      box.style.width = w * scale + 'px';
      box.style.height = h * scale + 'px';
      box.classList.toggle('is-sel', block.key === selected);
      box.firstElementChild.textContent = `${block.label} · ${Math.round(own * 100)}%`;
    });
  }

  // Прев'ю показує чернетку одразу, не чекаючи, поки запис повернеться з бази.
  function show() {
    try { stage?.win()?.bbwSetLayout?.(same(draft, saved) ? null : draft); } catch { /* ще вантажиться */ }
    place();
  }

  function save() {
    if (same(draft, saved)) return;
    history.push(clone(saved));
    if (history.length > 30) history.shift();
    saved = clone(draft);
    guard(db.set(PATH, draft));
  }
  const saveSoon = debounce(save, 500);

  /* ───────── Мышь, касание, клавиши ───────── */

  el.items.addEventListener('pointerdown', (e) => {
    const box = e.target.closest('.box');
    if (!box || e.button !== 0 || !stage) return;
    e.preventDefault();
    const key = box.dataset.key;
    selected = key;
    dragging = true;
    const scale = stage.scale();
    const resize = !!e.target.closest('.handle');
    const sx = e.clientX, sy = e.clientY;
    const start = { ...draft[key] }, startScale = getScale(key), startW = box.offsetWidth || 1;
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (resize) setScale(key, startScale * Math.max(0.05, (startW + (isRight(key) ? -dx : dx)) / startW));
      else {
        draft[key][xKey(key)] = Math.round(start[xKey(key)] + dx / scale);
        draft[key].y = Math.round(start.y + dy / scale);
      }
      show();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      dragging = false;
      save();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    place();
  });

  document.addEventListener('keydown', (e) => {
    if (getTab() !== 'layout' || e.target.closest('input, select, textarea, dialog')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      const prev = history.pop();
      if (!prev) { toast('Отменять нечего'); return; }
      draft = clone(prev);
      saved = clone(prev);
      guard(db.set(PATH, draft), 'Вернул как было');
      show();
      return;
    }
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') draft[selected][xKey(selected)] -= step;
    if (e.key === 'ArrowRight') draft[selected][xKey(selected)] += step;
    if (e.key === 'ArrowUp') draft[selected].y -= step;
    if (e.key === 'ArrowDown') draft[selected].y += step;
    show();
    saveSoon();
  });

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
          const next = normalize(value);
          // Поки блок тягнуть або запис ще в дорозі, екран важливіший за луну з бази.
          const mine = same(next, saved);
          saved = next;
          if (!dragging && !mine) draft = clone(saved);
          if (!dragging) show();
        });
      }
      stage = mountStage(el.stage, 'preview=layout', place);
      // Размеры блоков зависят от содержимого виджета, поэтому рамки
      // периодически сверяются с настоящим прев'ю.
      timer = setInterval(() => { if (!dragging) show(); }, 400);
      show();
    },
    close() {
      saveSoon.flush?.();
      clearInterval(timer);
      stage?.unmount();
      stage = null;
    },
  };
}
