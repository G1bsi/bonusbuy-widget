// Редактор шарів: картинки, відео й текст поверх стріму.
// Усе, що модератор робить на сцені, одразу летить у базу — глядачі бачать
// рух шару наживо. Щоб не засипати базу, записи проріджуються.

import { IMAGE_LIMITS } from './config.js';
import { $, esc, num, throttle, setText } from './util.js';
import { toast, guard, confirmBox } from './ui.js';
import { readFile, shrink, isVideoURL, weight, isHeavy, fmtBytes } from './images.js';
import { mountStage } from './stage.js';

const PATH = 'widgets/image_layers';
const HANDLES = ['tl', 'tr', 'bl', 'br'].map((c) => `<i class="handle" data-c="${c}"></i>`).join('');
const round1 = (v) => Math.round(v * 10) / 10;

export function initLayers({ db, tabHooks, getTab }) {
  const el = {
    pad: $('#ly-pad'), stage: $('#ly-stage'), items: $('#ly-items'), list: $('#ly-list'),
    count: $('#ly-count'), empty: $('#ly-empty'), toolbar: $('#ly-toolbar'), selText: $('#ly-sel'),
  };

  let layers = {};          // локальна копія: під час перетягування вона «головна»
  let overrides = {};       // поля, змінені під час перетягування, — луна з бази їх не перетирає
  const pending = {};       // зміни, що чекають запису
  const sel = new Set();
  const nodes = new Map();
  let stage = null;
  let frameEl = null;
  let busy = false;
  let subscribed = false;

  const X = (L) => L.xPercent ?? 50;
  const Y = (L) => L.yPercent ?? 80;
  const sizeField = (L) => (L.type === 'text' ? 'fontSize' : 'size');
  const sizeOf = (L) => num(L[sizeField(L)]) || (L.type === 'text' ? 60 : 400);
  const maxZ = () => Object.values(layers).reduce((max, L) => Math.max(max, num(L.z)), 0);
  const newId = (i = 0) => `L${Date.now()}_${i}${Math.random().toString(36).slice(2, 6)}`;
  const groupOf = (id) => {
    const gid = layers[id]?.groupId;
    return gid ? Object.keys(layers).filter((k) => layers[k].groupId === gid) : [id];
  };

  /* ───────── Запис ───────── */

  const flush = throttle(() => {
    const patch = {};
    Object.entries(pending).forEach(([id, fields]) => {
      delete pending[id];
      if (!layers[id]) return;               // шар тим часом видалили — не воскрешаємо
      Object.entries(fields).forEach(([key, value]) => { patch[`${id}/${key}`] = value; });
    });
    if (Object.keys(patch).length) db.update(PATH, patch).catch((e) => toast('Не сохранилось: ' + e.message, 'err'));
  }, 70);

  function change(id, fields, live = false) {
    if (!layers[id]) return;
    Object.assign(layers[id], fields);
    if (live) overrides[id] = { ...overrides[id], ...fields };
    pending[id] = { ...pending[id], ...fields };
    flush();
  }

  function onData(value) {
    const next = value || {};
    Object.entries(overrides).forEach(([id, fields]) => { if (next[id]) Object.assign(next[id], fields); });
    layers = next;
    [...sel].forEach((id) => { if (!layers[id]) sel.delete(id); });
    if (!busy) render();
  }

  /* ───────── Сцена ───────── */

  function bbox(ids) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    ids.forEach((id) => {
      const L = layers[id];
      if (!L) return;
      minX = Math.min(minX, X(L)); maxX = Math.max(maxX, X(L));
      minY = Math.min(minY, Y(L)); maxY = Math.max(maxY, Y(L));
    });
    const padX = Math.max(3, (maxX - minX) * 0.08), padY = Math.max(3, (maxY - minY) * 0.08);
    return { minX: minX - padX, maxX: maxX + padX, minY: minY - padY, maxY: maxY + padY };
  }

  function renderStage() {
    if (!stage) return;
    const scale = stage.scale();
    const single = sel.size === 1 ? [...sel][0] : null;

    for (const [id, node] of nodes) if (!layers[id]) { node.remove(); nodes.delete(id); }

    Object.entries(layers).forEach(([id, L]) => {
      if (!L || typeof L !== 'object') return;
      const key = L.type === 'text' ? 'text' : `${L.type}|${L.src}`;
      let node = nodes.get(id);
      if (!node || node._key !== key) {
        node?.remove();
        node = document.createElement('div');
        node.dataset.id = id;
        node._key = key;
        node.innerHTML = L.type === 'text' ? '<span class="txt"></span>'
          : L.type === 'video' ? `<video src="${esc(L.src)}" muted loop autoplay playsinline></video>`
          : `<img src="${esc(L.src)}" alt="" draggable="false">`;
        el.items.appendChild(node);
        nodes.set(id, node);
      }
      node.className = 'it' + (L.visible ? '' : ' is-off') + (L.locked ? ' is-locked' : '')
        + (sel.has(id) ? ' is-sel' : L.groupId ? ' in-group' : '');
      node.style.left = X(L) + '%';
      node.style.top = Y(L) + '%';
      node.style.zIndex = num(L.z) || 1;

      const media = node.firstElementChild;
      if (L.type === 'text') {
        setText(media, L.text || '');
        media.style.color = L.color || '#ffffff';
        media.style.fontSize = sizeOf(L) * scale + 'px';
      } else {
        media.style.width = sizeOf(L) * scale + 'px';
      }
      media.style.transform = L.flipX ? 'scaleX(-1)' : '';

      // Уголки — лише в одного вибраного шару; у групи спільна рамка.
      const want = id === single && !L.locked;
      const has = !!node.querySelector('.handle');
      if (want && !has) node.insertAdjacentHTML('beforeend', HANDLES);
      if (!want && has) node.querySelectorAll('.handle').forEach((h) => h.remove());
    });

    frameEl?.remove();
    frameEl = null;
    if (sel.size >= 2) {
      const b = bbox([...sel]);
      frameEl = document.createElement('div');
      frameEl.className = 'gframe';
      frameEl.style.cssText = `left:${b.minX}%;top:${b.minY}%;width:${b.maxX - b.minX}%;height:${b.maxY - b.minY}%`;
      frameEl.innerHTML = HANDLES;
      el.items.appendChild(frameEl);
    }
  }

  /* ───────── Список ───────── */

  function rowHTML(id, L, n) {
    const isText = L.type === 'text';
    const title = isText ? (L.text || 'Текст') : `${L.type === 'video' ? 'Видео' : 'Картинка'} ${n}`;
    const thumb = isText ? `<span style="color:${esc(L.color || '#fff')}">Aa</span>`
      : L.type === 'video' ? '▶'
      : `<img src="${esc(L.src)}" alt="" loading="lazy">`;
    const bytes = isText ? 0 : weight(L.src);
    const heavy = !isText && isHeavy(L.src);
    const info = [
      `x ${Math.round(X(L))}%`, `y ${Math.round(Y(L))}%`, `${sizeOf(L)} px`,
      bytes ? `<span class="${heavy ? 'heavy' : ''}">${fmtBytes(bytes)}</span>` : '',
      L.groupId ? 'в группе' : '', L.locked ? 'закреплён' : '',
    ].filter(Boolean).join(' · ');

    const btn = (act, label, hint, on = false) =>
      `<button type="button" class="icon-btn${on ? ' on' : ''}" data-act="${act}" title="${hint}">${label}</button>`;

    const tools = !sel.has(id) ? '' : '<div class="ly-tools">'
      + (isText
        ? `<input type="text" data-f="text" value="${esc(L.text || '')}" aria-label="Текст">`
          + `<input type="color" data-f="color" value="${esc(L.color || '#ffffff')}" title="Цвет">`
        : '')
      + btn('float', '〰', 'Покачивание', L.float !== false)
      + btn('lock', '🔒', 'Закрепить: не двигать мышью', !!L.locked)
      + btn('flip', '⇄', 'Отзеркалить', !!L.flipX)
      + btn('front', '⤒', 'Поверх остальных')
      + (heavy ? '<button type="button" class="btn sm" data-act="shrink" title="Уменьшить вес картинки в базе">Сжать</button>' : '')
      + '</div>';

    return `<div class="ly-head"><div class="ly-thumb">${thumb}</div>`
      + `<div class="ly-title"><b>${esc(title)}</b><small>${info}</small></div>`
      + btn('vis', L.visible ? 'На стриме' : 'Скрыт', 'Показать или скрыть на стриме', !!L.visible).replace('icon-btn', 'btn sm')
      + btn('del', '✕', 'Удалить').replace('icon-btn', 'icon-btn danger')
      + `</div>${tools}`;
  }

  function renderList() {
    const ids = Object.keys(layers).sort((a, b) => num(layers[b].z) - num(layers[a].z));
    setText(el.count, ids.length ? String(ids.length) : '');
    el.empty.hidden = ids.length > 0;

    const old = new Map([...el.list.children].map((node) => [node.dataset.id, node]));
    ids.forEach((id, i) => {
      const L = layers[id];
      let row = old.get(id);
      old.delete(id);
      if (!row) { row = document.createElement('div'); row.dataset.id = id; }
      if (el.list.children[i] !== row) el.list.insertBefore(row, el.list.children[i] || null);
      const cls = 'ly-row' + (sel.has(id) ? ' is-sel' : '') + (L.visible ? ' is-on' : '');
      if (row.className !== cls) row.className = cls;
      const html = rowHTML(id, L, ids.length - i);
      const typing = row.contains(document.activeElement) && document.activeElement.matches('input[type="text"]');
      if (row._html !== html && !typing) { row.innerHTML = html; row._html = html; }
    });
    old.forEach((node) => node.remove());
  }

  function renderToolbar() {
    const n = sel.size;
    setText(el.selText, n ? `Выбрано: ${n}` : 'Ничего не выбрано');
    const grouped = [...sel].some((id) => layers[id]?.groupId);
    const can = { toggle: n > 0, group: n >= 2, ungroup: grouped, dup: n > 0, del: n > 0 };
    el.toolbar.querySelectorAll('[data-act]').forEach((b) => { b.disabled = !can[b.dataset.act]; });
  }

  function render() { renderStage(); renderList(); renderToolbar(); }

  /* ───────── Действия ───────── */

  function add(layer) {
    const count = Object.keys(layers).length;
    const id = newId();
    // Новый слой появляется скрытым под кадром: его спокойно ставят на место
    // и только потом показывают зрителям.
    return guard(db.set(`${PATH}/${id}`, {
      xPercent: 15 + ((count * 22) % 70), yPercent: 118,
      visible: false, locked: false, float: true, z: maxZ() + 1, ...layer,
    })).then(() => { sel.clear(); sel.add(id); render(); });
  }

  async function addFile(file) {
    try {
      const src = await shrink(await readFile(file), IMAGE_LIMITS.layerMaxSide);
      await add({ type: 'image', src, size: 400 });
      toast(isHeavy(src)
        ? `Слой добавлен, но картинка тяжёлая (${fmtBytes(src.length)}) — лучше дать ссылку`
        : `Слой добавлен · ${fmtBytes(src.length)}`, isHeavy(src) ? 'err' : '');
    } catch (e) {
      toast(e.message || 'Не удалось добавить картинку', 'err');
    }
  }

  function setVisible(ids, visible) {
    ids.forEach((id) => change(id, { visible }));
    render();
  }

  function duplicate() {
    const ids = [...sel];
    if (!ids.length) return;
    const base = maxZ();
    const gid = ids.length >= 2 ? 'G' + Date.now() : null;
    const patch = {};
    ids.forEach((id, i) => {
      const copy = JSON.parse(JSON.stringify(layers[id]));
      copy.xPercent = X(copy) + 4;
      copy.yPercent = Y(copy) + 4;
      copy.z = base + 1 + i;
      if (gid) copy.groupId = gid; else delete copy.groupId;
      patch[newId(i)] = copy;
    });
    guard(db.update(PATH, patch)).then(() => {
      sel.clear();
      Object.keys(patch).forEach((id) => sel.add(id));
      render();
    });
  }

  async function removeLayers(ids) {
    if (!ids.length) return;
    const ok = await confirmBox({
      title: ids.length > 1 ? `Удалить слои: ${ids.length}?` : 'Удалить слой?',
      text: 'Со стрима он исчезнет сразу.', ok: 'Удалить', danger: true,
    });
    if (!ok) return;
    const patch = {};
    ids.forEach((id) => { patch[id] = null; sel.delete(id); delete pending[id]; });
    guard(db.update(PATH, patch));
  }

  async function shrinkLayer(id) {
    const L = layers[id];
    try {
      const out = await shrink(L.src, IMAGE_LIMITS.layerMaxSide);
      if (out.length >= L.src.length) { toast('Меньше сделать не получилось'); return; }
      const before = L.src.length;
      await guard(db.set(`${PATH}/${id}/src`, out));
      toast(`Сжато: ${fmtBytes(before)} → ${fmtBytes(out.length)}`);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  const rowActions = {
    vis(id) { setVisible(sel.size >= 2 && sel.has(id) ? [...sel] : [id], !layers[id].visible); },
    float(id) { change(id, { float: layers[id].float === false }); render(); },
    lock(id) { change(id, { locked: !layers[id].locked }); render(); },
    flip(id) { change(id, { flipX: !layers[id].flipX }); render(); },
    front(id) { change(id, { z: maxZ() + 1 }); render(); },
    del(id) { removeLayers([id]); },
    shrink: shrinkLayer,
  };

  el.list.addEventListener('click', (e) => {
    const row = e.target.closest('.ly-row');
    if (!row || !layers[row.dataset.id]) return;
    const id = row.dataset.id;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) { rowActions[act](id); return; }
    if (e.target.closest('input')) return;
    sel.clear();
    groupOf(id).forEach((member) => sel.add(member));
    render();
  });
  el.list.addEventListener('input', (e) => {
    const id = e.target.closest('.ly-row')?.dataset.id;
    const field = e.target.dataset.f;
    if (!id || !field || !layers[id]) return;
    if (field === 'text' && !e.target.value.trim()) return;
    change(id, { [field]: e.target.value });
    renderStage();
  });
  el.list.addEventListener('focusout', () => setTimeout(renderList));

  el.toolbar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const ids = [...sel];
    if (!act || !ids.length) return;
    if (act === 'toggle') setVisible(ids, ids.some((id) => !layers[id].visible));
    if (act === 'group') { const gid = 'G' + Date.now(); ids.forEach((id) => change(id, { groupId: gid })); render(); }
    if (act === 'ungroup') { ids.forEach((id) => change(id, { groupId: null })); render(); }
    if (act === 'dup') duplicate();
    if (act === 'del') removeLayers(ids);
  });

  // ── Добавление
  $('#ly-drop').addEventListener('click', () => $('#ly-file').click());
  $('#ly-file').addEventListener('change', (e) => { if (e.target.files[0]) addFile(e.target.files[0]); e.target.value = ''; });
  $('#ly-drop').addEventListener('dragover', (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); });
  $('#ly-drop').addEventListener('dragleave', (e) => e.currentTarget.classList.remove('over'));
  $('#ly-drop').addEventListener('drop', (e) => {
    e.preventDefault();
    e.currentTarget.classList.remove('over');
    const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
    if (file) addFile(file);
  });
  $('#ly-url-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = $('#ly-url').value.trim();
    if (!url) return;
    add({ type: isVideoURL(url) ? 'video' : 'image', src: url, size: 400 });
    $('#ly-url').value = '';
  });
  $('#ly-text-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#ly-text').value.trim();
    if (!text) return;
    add({ type: 'text', text, color: '#ffffff', fontSize: 60 });
    $('#ly-text').value = '';
  });

  /* ───────── Мышь и касание на сцене ───────── */

  function drag(e, onMove, onEnd) {
    e.preventDefault();
    busy = true;
    const move = (ev) => onMove(ev);
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onEnd?.(ev);
      render();
      // Даём последней записи дойти до базы и вернуться, потом снова верим базе.
      setTimeout(() => { busy = false; overrides = {}; render(); }, 300);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function startMove(e, id) {
    const members = groupOf(id);
    if (e.shiftKey) {
      const all = members.every((m) => sel.has(m));
      members.forEach((m) => (all ? sel.delete(m) : sel.add(m)));
    } else if (!sel.has(id)) {
      sel.clear();
      members.forEach((m) => sel.add(m));
    }
    render();
    if (!sel.has(id)) return;

    const rect = el.stage.getBoundingClientRect();
    const starts = new Map([...sel].filter((k) => !layers[k].locked).map((k) => [k, { x: X(layers[k]), y: Y(layers[k]) }]));
    if (!starts.size) return;
    const sx = e.clientX, sy = e.clientY;
    drag(e, (ev) => {
      const dx = ((ev.clientX - sx) / rect.width) * 100;
      const dy = ((ev.clientY - sy) / rect.height) * 100;
      starts.forEach((s, k) => change(k, { xPercent: round1(s.x + dx), yPercent: round1(s.y + dy) }, true));
      renderStage();
    });
  }

  // Размер меняется от центра. Протащил уголок через центр — слой отзеркалился.
  function startResize(e, id, corner) {
    const L = layers[id];
    const half = Math.max(4, nodes.get(id).getBoundingClientRect().width / 2);
    const sign = corner === 'tr' || corner === 'br' ? 1 : -1;
    const startSize = sizeOf(L), startFlip = !!L.flipX, field = sizeField(L), sx = e.clientX;
    const min = L.type === 'text' ? 8 : 20;
    drag(e, (ev) => {
      const k = (half + (ev.clientX - sx) * sign) / half;
      change(id, { [field]: Math.max(min, Math.round(Math.abs(k) * startSize)), flipX: k < 0 ? !startFlip : startFlip }, true);
      renderStage();
    });
  }

  // Группа масштабируется целиком относительно противоположного угла рамки.
  function startGroupResize(e, corner) {
    const ids = [...sel].filter((id) => !layers[id].locked);
    if (ids.length < 2) return;
    const b = bbox([...sel]);
    const right = corner === 'tr' || corner === 'br', bottom = corner === 'bl' || corner === 'br';
    const ax = right ? b.minX : b.maxX, ay = bottom ? b.minY : b.maxY;
    const startDist = Math.max(1, Math.hypot((right ? b.maxX : b.minX) - ax, (bottom ? b.maxY : b.minY) - ay));
    const rect = el.stage.getBoundingClientRect();
    const starts = new Map(ids.map((id) => [id, { x: X(layers[id]), y: Y(layers[id]), size: sizeOf(layers[id]) }]));
    drag(e, (ev) => {
      const mx = ((ev.clientX - rect.left) / rect.width) * 100;
      const my = ((ev.clientY - rect.top) / rect.height) * 100;
      const k = Math.max(0.05, Math.hypot(mx - ax, my - ay) / startDist);
      starts.forEach((s, id) => change(id, {
        xPercent: round1(ax + (s.x - ax) * k),
        yPercent: round1(ay + (s.y - ay) * k),
        [sizeField(layers[id])]: Math.max(8, Math.round(s.size * k)),
      }, true));
      renderStage();
    });
  }

  // Рамка выделения по пустому месту.
  function startMarquee(e) {
    const padRect = el.pad.getBoundingClientRect();
    const rect = el.stage.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, shift = e.shiftKey;
    let box = null;
    drag(e, (ev) => {
      if (!box && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      if (!box) { box = document.createElement('div'); box.className = 'marquee'; el.pad.appendChild(box); }
      box.style.left = Math.min(sx, ev.clientX) - padRect.left + 'px';
      box.style.top = Math.min(sy, ev.clientY) - padRect.top + 'px';
      box.style.width = Math.abs(ev.clientX - sx) + 'px';
      box.style.height = Math.abs(ev.clientY - sy) + 'px';
    }, (ev) => {
      if (!shift) sel.clear();
      if (!box) return;
      box.remove();
      const x1 = ((Math.min(sx, ev.clientX) - rect.left) / rect.width) * 100;
      const x2 = ((Math.max(sx, ev.clientX) - rect.left) / rect.width) * 100;
      const y1 = ((Math.min(sy, ev.clientY) - rect.top) / rect.height) * 100;
      const y2 = ((Math.max(sy, ev.clientY) - rect.top) / rect.height) * 100;
      Object.entries(layers).forEach(([id, L]) => {
        if (X(L) >= x1 && X(L) <= x2 && Y(L) >= y1 && Y(L) <= y2) groupOf(id).forEach((m) => sel.add(m));
      });
    });
  }

  el.pad.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !stage) return;
    const handle = e.target.closest('.handle');
    const item = e.target.closest('.it');
    if (handle && handle.parentElement === frameEl) startGroupResize(e, handle.dataset.c);
    else if (handle && item) startResize(e, item.dataset.id, handle.dataset.c);
    else if (item) startMove(e, item.dataset.id);
    else startMarquee(e);
  });

  document.addEventListener('keydown', (e) => {
    if (getTab() !== 'layers' || e.target.closest('input, select, textarea, dialog')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(); return; }
    if (!sel.size) return;
    if (e.key === 'Delete') { e.preventDefault(); removeLayers([...sel]); }
    else if (e.key === 'Escape') { sel.clear(); render(); }
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 2 : 0.5;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      sel.forEach((id) => {
        const L = layers[id];
        if (!L.locked) change(id, { xPercent: round1(X(L) + dx), yPercent: round1(Y(L) + dy) });
      });
      render();
    }
  });

  tabHooks.layers = {
    open() {
      // Слои качаем только когда редактор открыли: в них бывают тяжёлые картинки.
      if (!subscribed) { subscribed = true; db.on(PATH, onData); }
      stage = mountStage(el.stage, 'preview=1&layers=0', renderStage);
      render();
    },
    close() { stage?.unmount(); stage = null; },
  };

  return { addFile };
}
