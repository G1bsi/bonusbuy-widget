// Модерка: вхід, вкладки та все керування ефіром. Редактори шарів і позицій
// винесені в окремі файли (mod-layers.js, mod-layout.js).

import { connect } from './db.js';
import { CURRENCIES, SLOT_NAMES, IMAGE_LIMITS } from './config.js';
import {
  $, esc, num, clamp, toList, money, compact, fmtX, fmtTimer, fmtDate, debounce, setHTML, setText,
  iconKey, iconName, iconFinder, initials, calcSolo, calcBattle,
} from './util.js';
import { toast, guard, confirmBox, segment, syncInput, syncCheck, numOrNull, fillSelect } from './ui.js';
import { readFile, shrink, pastedImage, weight, fmtBytes } from './images.js';
import { initLayers } from './mod-layers.js';
import { initLayout } from './mod-layout.js';
import {
  PRED_PATH, PRED_CFG_PATH, DEFAULT_CMD, cleanCmd, cleanBot, cleanChannel,
  fetchGuesses, betsToGuesses, guessesToBets, rankGuesses,
} from './predict.js';

let db = null;
const S = {};                    // останній відомий стан бази
const listeners = {};
const tabHooks = {};             // що робити, коли вкладку відкрили / закрили
let currentTab = 'live';
let findIcon = () => undefined;
let layersEditor = null;

// Підписка на вузол бази. Кілька змін поспіль зливаються в одне перемалювання.
function watch(key, path, opts) {
  db.on(path, (value) => {
    S[key] = value;
    // Пошук іконок оновлюємо одразу: усі перемальовування вже бачать нові.
    if (key === 'icons') findIcon = iconFinder(value);
    (listeners[key] || []).forEach((run) => run());
  }, opts);
}
function onChange(keys, render) {
  let queued = false;
  const run = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; render(); });
  };
  keys.forEach((key) => (listeners[key] ||= []).push(run));
  return run;
}

/* ───────────────────────────── Вхід ───────────────────────────── */

const AUTH_ERRORS = {
  'auth/invalid-credential': 'Неверный пароль.',
  'auth/wrong-password': 'Неверный пароль.',
  'auth/too-many-requests': 'Слишком много попыток. Подожди пару минут.',
  'auth/network-request-failed': 'Нет связи с сервером.',
};

async function boot() {
  try {
    db = await connect({ auth: true });
  } catch (e) {
    console.error(e);
    $('#boot').textContent = 'Не удалось подключиться. Проверь интернет и обнови страницу.';
    return;
  }

  $('#demo-badge').hidden = !db.demo;
  if (db.demo) $('#logout').textContent = 'Сбросить тест';

  let started = false;
  db.onAuth((signedIn) => {
    $('#boot').hidden = true;
    $('#login').hidden = signedIn;
    $('#app').hidden = !signedIn;
    if (signedIn && !started) { started = true; start(); }
    if (!signedIn) $('#login-pass').focus();
  });

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#login-err');
    const btn = $('#login-btn');
    err.hidden = true;
    btn.disabled = true;
    try {
      await db.signIn($('#login-pass').value);
      $('#login-pass').value = '';
    } catch (error) {
      err.textContent = AUTH_ERRORS[error.code] || 'Не получилось войти: ' + error.message;
      err.hidden = false;
    }
    btn.disabled = false;
  });

  $('#logout').addEventListener('click', () => db.signOut());
}

// Згортання карток: клік по заголовку ховає вміст картки. Що згорнуто — пам'ятає
// цей браузер (у базу не пишемо: у кожного модератора свій екран і свої звички).
function initFolds() {
  const KEY = 'bbw-mod-folded';
  let shut;
  try { shut = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { shut = new Set(); }
  document.querySelectorAll('main .card').forEach((card) => {
    const head = card.querySelector(':scope > h2');
    if (!head) return;
    const id = head.firstChild.textContent.trim();     // назва картки без лічильника
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fold';
    head.appendChild(btn);
    const paint = () => {
      const on = shut.has(id);
      card.classList.toggle('shut', on);
      btn.setAttribute('aria-expanded', String(!on));
      btn.title = on ? 'Развернуть' : 'Свернуть';
      btn.setAttribute('aria-label', `${btn.title}: ${id}`);
    };
    head.addEventListener('click', () => {
      if (shut.has(id)) shut.delete(id); else shut.add(id);
      try { localStorage.setItem(KEY, JSON.stringify([...shut])); } catch { /* приватний режим */ }
      paint();
    });
    paint();
  });
}

function start() {
  const ctx = { db, tabHooks, getTab: () => currentTab };
  initFolds();
  initTabs();
  initTop();
  initSolo();
  initBattle();
  initWheel();
  initFinance();
  initPredict();
  initStats();
  initIcons();
  initArchive();
  layersEditor = initLayers(ctx);
  initLayout(ctx);

  [
    ['global_mode', 'global_mode'], ['visible', 'main_widget_visible'],
    ['slots', 'slots'], ['active_index', 'active_index'], ['display_mode', 'display_mode'],
    ['start_balance', 'start_balance'], ['currency', 'start_balance_currency'],
    ['battle', 'battle'], ['icons', 'custom_icons'], ['wheel', 'wheel'],
    ['finance', 'widgets/finance'], ['stats', 'widgets/stats'],
    ['prediction', PRED_PATH], ['prediction_cfg', PRED_CFG_PATH],
  ].forEach(([key, path]) => watch(key, path));
  watch('stats_log', 'widgets/stats_log', { last: 50 });

  db.onConnection((ok) => $('#conn').classList.toggle('ok', ok));
  document.addEventListener('paste', onPaste);

  const fromHash = location.hash.slice(1);
  if (fromHash && $(`.panel[data-panel="${CSS.escape(fromHash)}"]`)) openTab(fromHash);
}

/* ───────────────────────────── Вкладки ───────────────────────────── */

function initTabs() {
  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (btn) openTab(btn.dataset.tab);
  });
}

function openTab(name) {
  if (name === currentTab) return;
  tabHooks[currentTab]?.close?.();
  currentTab = name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('on', p.dataset.panel === name));
  history.replaceState(null, '', '#' + name);
  tabHooks[name]?.open?.();
}

function initTop() {
  const setMode = segment($('#global-mode'), (v) => guard(db.set('global_mode', v)));
  $('#tracker-visible').addEventListener('change', (e) => guard(db.set('main_widget_visible', e.target.checked)));
  onChange(['global_mode', 'visible'], () => {
    const battle = S.global_mode === 'battle';
    setMode(battle ? 'battle' : 'solo');
    $('#solo').hidden = battle;
    $('#solo-end').hidden = battle;
    $('#battle').hidden = !battle;
    syncCheck($('#tracker-visible'), S.visible);
  });
}

/* ───────────────────────────── Спільне ───────────────────────────── */

const icoInner = (name) => {
  const src = findIcon(name);
  return esc(initials(name)) + (src ? `<img src="${esc(src)}" alt="" onerror="this.remove()">` : '');
};

const currencyOptions = (selected) => {
  const list = CURRENCIES.includes(selected) ? CURRENCIES : [...CURRENCIES, selected];
  return list.map((c) => `<option${c === selected ? ' selected' : ''}>${esc(c)}</option>`).join('');
};

const totalsHTML = (rows) => rows.map(([label, value, tone]) =>
  `<dt>${esc(label)}</dt><dd class="${tone || ''}">${esc(value)}</dd>`).join('');

const signed = (n, cur) => (n > 0 ? '+' : '') + money(n) + ' ' + cur;

// Список із полями вводу. Перемальовуємо порядково і не чіпаємо рядок,
// у якому людина зараз друкує, — інакше курсор вилітав би з поля.
function patchQueue(container, rows) {
  if (container._drag) return;
  while (container.children.length > rows.length) container.lastElementChild.remove();
  rows.forEach((row, i) => {
    let node = container.children[i];
    if (!node) { node = document.createElement('div'); container.appendChild(node); }
    node.className = 'q-row' + (row.active ? ' is-active' : '');
    node.dataset.i = i;
    if (node._html === row.html) return;
    if (node.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    node.innerHTML = row.html;
    node._html = row.html;
  });
}

// Перетягування рядків. Якщо бібліотека не завантажилась, черга просто
// лишається без сортування, решта працює.
async function makeSortable(container, onMove) {
  try {
    const { default: Sortable } = await import('https://cdn.jsdelivr.net/npm/sortablejs@1.15.6/modular/sortable.esm.js');
    Sortable.create(container, {
      handle: '.grip', animation: 150,
      onStart: () => { container._drag = true; },
      onEnd: (e) => {
        container._drag = false;
        if (e.oldIndex !== e.newIndex) onMove(e.oldIndex, e.newIndex);
      },
    });
  } catch (e) {
    console.warn('Сортировка недоступна', e);
  }
}

// Куди зсунеться «поточний» індекс після перестановки елемента.
function movedIndex(active, from, to) {
  if (active === from) return to;
  if (active > from && active <= to) return active - 1;
  if (active < from && active >= to) return active + 1;
  return active;
}
function removedIndex(active, removed, lengthBefore) {
  if (removed < active) return active - 1;
  if (removed === active && active >= lengthBefore - 1) return Math.max(0, lengthBefore - 2);
  return active;
}
const moveItem = (list, from, to) => { const copy = [...list]; copy.splice(to, 0, copy.splice(from, 1)[0]); return copy; };

// Поле з іконкою: клік — вибір файлу, Ctrl+V, перетягування або посилання.
// more/pick — необов'язковий схований рядок із посиланням і кнопкою файла:
// з ним клік по квадрату розкриває рядок, без нього одразу відкриває вибір файла.
function iconPicker({ drop, file, url, name, more = null, pick = null }) {
  let picked = '';
  const paint = (src) => { drop.innerHTML = src ? `<img src="${esc(src)}" alt="">` : '+'; };
  const showExisting = () => { if (!picked) paint(findIcon(name.value)); };
  const setFile = async (f) => {
    try {
      picked = await shrink(await readFile(f), IMAGE_LIMITS.iconMaxSide);
      url.value = '';
      paint(picked);
      showMore(false);
    } catch (e) { toast(e.message, 'err'); }
  };
  const showMore = (on) => {
    if (!more) return;
    more.hidden = !on;
    drop.setAttribute('aria-expanded', String(on));
    if (on) url.focus();
  };
  drop.addEventListener('click', () => { if (more) showMore(more.hidden); else file.click(); });
  pick?.addEventListener('click', () => file.click());
  file.addEventListener('change', () => { if (file.files[0]) setFile(file.files[0]); file.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) setFile(f);
  });
  url.addEventListener('input', () => { picked = url.value.trim(); if (picked) paint(picked); else showExisting(); });
  name.addEventListener('input', showExisting);
  return {
    get: () => picked,
    setFile,
    refresh: showExisting,
    clear() { picked = ''; url.value = ''; paint(''); showMore(false); },
  };
}

const saveIcon = (name, src) => db.set('custom_icons/' + iconKey(name), src);

let addPicker = null;
let iconsPicker = null;

function onPaste(e) {
  const file = pastedImage(e);
  if (!file) return;
  if (currentTab === 'live' && S.global_mode !== 'battle') { e.preventDefault(); addPicker.setFile(file); }
  else if (currentTab === 'icons') { e.preventDefault(); iconsPicker.setFile(file); }
  else if (currentTab === 'layers') { e.preventDefault(); layersEditor.addFile(file); }
}

/* ───────────────────────────── Бонусбай ───────────────────────────── */

function soloState() {
  const slots = toList(S.slots);
  return {
    slots,
    active: clamp(num(S.active_index), 0, Math.max(0, slots.length - 1)),
    mode: S.display_mode || 'hunt',
    currency: S.currency || '$',
  };
}

// Точковий запис поля слота. Якщо список у базі чомусь не щільний масив,
// переписуємо його цілком — так індекси гарантовано збігаються.
function writeSlot(index, fields, extra = {}) {
  const { slots } = soloState();
  if (Array.isArray(S.slots) && S.slots.length === slots.length) {
    const patch = { ...extra };
    Object.entries(fields).forEach(([key, value]) => { patch[`slots/${index}/${key}`] = value; });
    return guard(db.update('', patch));
  }
  const next = slots.map((s, i) => (i === index ? { ...s, ...fields } : s));
  return guard(db.update('', { ...extra, slots: next }));
}

function initSolo() {
  const queue = $('#queue');
  const setMode = segment($('#solo-mode'), (v) => guard(db.set('display_mode', v)));
  fillSelect($('#solo-currency'), CURRENCIES);

  // ── Додати слот
  let addCurrency = '$';
  $('#add-cur').innerHTML = CURRENCIES.map((c) => `<button type="button" data-v="${c}">${c}</button>`).join('');
  const setAddCurrency = segment($('#add-cur'), (v) => { addCurrency = v; setAddCurrency(v); });
  setAddCurrency(addCurrency);
  addPicker = iconPicker({
    drop: $('#add-drop'), file: $('#add-file'), url: $('#add-url'), name: $('#add-name'),
    more: $('#add-more'), pick: $('#add-pick'),
  });

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#add-name').value.trim();
    const buy = numOrNull($('#add-buy'));
    if (!name || !(buy > 0)) { toast('Нужны название и сумма покупки', 'err'); return; }
    const icon = addPicker.get();
    if (icon) saveIcon(name, icon).catch(() => toast('Иконка не сохранилась', 'err'));
    const { slots } = soloState();
    await guard(db.set('slots', [...slots, { name, buy, win: 0, currency: addCurrency }]));
    $('#add-name').value = '';
    $('#add-buy').value = '';
    addPicker.clear();
    $('#add-name').focus();
  });

  // ── Поточний слот
  $('#cur-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const { slots, active } = soloState();
    if (!slots.length) return;
    const win = numOrNull($('#cur-win')) ?? 0;
    const last = active >= slots.length - 1;
    // Останній слот — одразу підсумок, інакше переходимо до наступного.
    writeSlot(active, { win }, last ? { display_mode: 'finish' } : { display_mode: 'bonusbuy', active_index: active + 1 });
    $('#cur-win').value = '';
  });
  const step = (dir) => {
    const { slots, active } = soloState();
    if (slots.length) guard(db.set('active_index', clamp(active + dir, 0, slots.length - 1)));
  };
  $('#cur-prev').addEventListener('click', () => step(-1));
  $('#cur-next').addEventListener('click', () => step(1));

  // ── Черга
  queue.addEventListener('change', (e) => {
    const row = e.target.closest('.q-row');
    const field = e.target.dataset.f;
    if (!row || !field) return;
    const index = Number(row.dataset.i);
    const value = field === 'buy' || field === 'win' ? num(e.target.value) : e.target.value;
    const extra = {};
    if (field === 'win') {
      // Усі бонуски з результатом — показуємо підсумок, інакше гра триває.
      const next = soloState().slots.map((s, i) => (i === index ? { ...s, win: value } : s));
      extra.display_mode = next.every((s) => num(s.win) > 0 || num(s.buy) === 0) ? 'finish' : 'bonusbuy';
    }
    writeSlot(index, { [field]: value }, extra);
  });
  queue.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const index = Number(btn.closest('.q-row').dataset.i);
    const { slots, active } = soloState();
    if (btn.dataset.act === 'go') return guard(db.set('active_index', index));
    if (btn.dataset.act === 'del') {
      const ok = await confirmBox({ title: 'Удалить слот?', text: slots[index]?.name || '', ok: 'Удалить', danger: true });
      if (!ok) return;
      guard(db.update('', {
        slots: slots.filter((_, i) => i !== index),
        active_index: removedIndex(active, index, slots.length),
      }));
    }
  });
  queue.addEventListener('focusout', () => setTimeout(render));
  makeSortable(queue, (from, to) => {
    const { slots, active } = soloState();
    guard(db.update('', { slots: moveItem(slots, from, to), active_index: movedIndex(active, from, to) })).catch(render);
  });

  // ── Сесія
  const saveBalance = () => guard(db.update('', {
    start_balance: numOrNull($('#solo-balance')),
    start_balance_currency: $('#solo-currency').value,
  }));
  $('#solo-balance').addEventListener('change', saveBalance);
  $('#solo-currency').addEventListener('change', saveBalance);

  $('#solo-archive').addEventListener('click', async () => {
    const { slots, currency } = soloState();
    const reset = { active_index: 0, display_mode: 'hunt', slots: null, start_balance: null };
    if (!slots.length) { await guard(db.update('', reset), 'Сессия сброшена'); return; }
    const ok = await confirmBox({
      title: 'Закрыть стрим?',
      text: `Бонусок в очереди: ${slots.length}. Они уйдут в архив, очередь и стартовый баланс очистятся.`,
      ok: 'Сохранить в архив', danger: true,
    });
    if (!ok) return;
    const sum = (key) => slots.reduce((total, s) => total + num(s[key]), 0);
    await guard(db.push('archives', {
      date: fmtDate(), ts: db.now(), slots_count: slots.length,
      total_spent: sum('buy'), total_win: sum('win'),
      start_balance: num(S.start_balance) || null, currency, slots,
    }));
    await guard(db.update('', reset), 'Сессия сохранена в архив');
  });

  // ── Малювання
  let shownIndex = -1;
  function render() {
    const { slots, active, mode, currency } = soloState();
    const c = calcSolo({ slots, activeIndex: num(S.active_index), mode, startBalance: S.start_balance, currency });
    setMode(mode);

    const cur = slots[active];
    setText($('#cur-pos'), slots.length ? `${active + 1} из ${slots.length}` : '');
    setText($('#cur-name'), cur ? cur.name : 'Очередь пуста');
    setText($('#cur-buy'), cur ? `покупка ${money(cur.buy)} ${cur.currency || '$'}` : 'Добавь слот ниже');
    setHTML($('#cur-ico'), icoInner(cur?.name));
    // Перейшли на інший слот — поле виграшу показує вже його значення.
    const winInput = $('#cur-win');
    const saved = cur && num(cur.win) ? String(cur.win) : '';
    if (shownIndex !== active) { winInput.value = saved; shownIndex = active; }
    else syncInput(winInput, saved);

    setText($('#queue-count'), slots.length ? `${c.opened} из ${slots.length} открыто` : '');
    $('#queue-empty').hidden = slots.length > 0;
    patchQueue(queue, slots.map((s, i) => {
      const row = c.rows[i];
      const cur2 = s.currency || '$';
      return {
        active: i === active,
        html: `<span class="grip" title="Перетащить">⠿</span><span class="q-n">${i + 1}</span>`
          + `<input class="q-name" data-f="name" value="${esc(s.name)}" list="slot-names" aria-label="Название">`
          + `<input class="q-num" data-f="buy" type="number" step="any" value="${num(s.buy)}" aria-label="Покупка">`
          + `<select data-f="currency" aria-label="Валюта">${currencyOptions(cur2)}</select>`
          + `<span class="q-arr">→</span>`
          + `<input class="q-num${row.win > 0 ? ' won' : ''}" data-f="win" type="number" step="any" value="${row.win || ''}" placeholder="0" aria-label="Выигрыш">`
          + `<span class="q-x" data-tone="${row.tone}">${row.xText}</span>`
          + `<button type="button" class="icon-btn" data-act="go" title="Сделать текущим">▶</button>`
          + `<button type="button" class="icon-btn danger" data-act="del" title="Удалить">✕</button>`,
      };
    }));

    syncInput($('#solo-balance'), S.start_balance ?? '');
    if (document.activeElement !== $('#solo-currency')) $('#solo-currency').value = currency;
    const profit = c.totalWin - c.totalBuy;
    setHTML($('#solo-totals'), totalsHTML([
      ['Закуплено бонусов', `${money(c.totalBuy)} ${currency}`],
      ['Общий выигрыш', `${money(c.totalWin)} ${currency}`],
      ['Результат', signed(profit, currency), profit > 0 ? 'pos' : profit < 0 ? 'neg' : ''],
      ['Стартовый баланс', c.deposit ? `${money(c.deposit)} ${currency}` : '—'],
    ]));
  }
  onChange(['slots', 'active_index', 'display_mode', 'start_balance', 'currency', 'icons'], render);
}

/* ───────────────────────────── Битва ───────────────────────────── */

function initBattle() {
  const queue = $('#b-queue');
  const state = () => calcBattle(S.battle);
  const setMode = segment($('#battle-mode'), (v) => guard(db.set('battle/display_mode', v)));
  fillSelect($('#b-currency'), CURRENCIES);

  // Раунди завжди пишемо цілим списком у новому форматі: старі записи
  // ({p1, p2}) після першої ж правки стають звичайними.
  const saveRounds = (rounds, extra = {}) => guard(db.update('battle', { rounds, ...extra }));

  $('#b-win-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const b = state();
    const round = b.rounds[b.activeIndex];
    if (!round) return;
    const rounds = b.rounds.map((r, ri) => (ri !== b.activeIndex ? r : {
      p: r.p.map((p, pi) => ({ ...p, win: numOrNull($(`#b-win-grid [data-p="${pi}"]`)) ?? 0 })),
    }));
    const last = b.activeIndex >= b.rounds.length - 1;
    saveRounds(rounds, last ? { display_mode: 'finish' } : { display_mode: 'bonusbuy', active_index: b.activeIndex + 1 });
  });

  const step = (dir) => {
    const b = state();
    if (b.rounds.length) guard(db.set('battle/active_index', clamp(b.activeIndex + dir, 0, b.rounds.length - 1)));
  };
  $('#b-prev').addEventListener('click', () => step(-1));
  $('#b-next').addEventListener('click', () => step(1));

  $('#b-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = state();
    const sides = b.players.map((_, i) => ({
      name: $(`#b-add-grid [data-n="${i}"]`).value.trim() || 'Слот',
      buy: numOrNull($(`#b-add-grid [data-b="${i}"]`)) ?? 0,
      win: 0,
    }));
    await saveRounds([...b.rounds, { p: sides }]);
    $('#b-add-grid').querySelectorAll('input').forEach((input) => { input.value = ''; });
    $('#b-add-grid input')?.focus();
  });

  // ── Гравці та банк
  const changePlayers = (delta) => {
    const b = state();
    if (delta < 0 && b.players.length <= 2) { toast('Минимум два игрока', 'err'); return; }
    const players = delta > 0 ? [...b.players, `Игрок ${b.players.length + 1}`] : b.players.slice(0, -1);
    const rounds = b.rounds.map((r) => ({
      p: delta > 0 ? [...r.p, { name: '', buy: 0, win: 0 }] : r.p.slice(0, -1),
    }));
    guard(db.update('battle', { players, rounds }));
  };
  $('#b-player-add').addEventListener('click', () => changePlayers(1));
  $('#b-player-del').addEventListener('click', () => changePlayers(-1));
  $('#b-players').addEventListener('change', (e) => {
    if (e.target.dataset.pn == null) return;
    const players = [...state().players];
    players[Number(e.target.dataset.pn)] = e.target.value.trim() || `Игрок ${Number(e.target.dataset.pn) + 1}`;
    guard(db.set('battle/players', players));
  });
  const saveBank = () => guard(db.update('battle', {
    start_balance: numOrNull($('#b-balance')),
    currency: $('#b-currency').value,
  }));
  $('#b-balance').addEventListener('change', saveBank);
  $('#b-currency').addEventListener('change', saveBank);
  $('#b-bonus').addEventListener('change', (e) => guard(db.set('battle/bonus_x_enabled', e.target.checked)));

  $('#b-reset').addEventListener('click', async () => {
    const ok = await confirmBox({
      title: 'Сбросить битву?', text: 'Все раунды и общий банк будут удалены. Игроки останутся.',
      ok: 'Сбросить', danger: true,
    });
    if (ok) guard(db.update('battle', { rounds: null, active_index: 0, display_mode: 'hunt', start_balance: null }), 'Битва сброшена');
  });

  // ── Черга раундів
  queue.addEventListener('change', (e) => {
    const row = e.target.closest('.q-row');
    const field = e.target.dataset.f;
    if (!row || !field) return;
    const ri = Number(row.dataset.i);
    const pi = Number(e.target.dataset.p);
    const value = field === 'name' ? e.target.value : num(e.target.value);
    const rounds = state().rounds.map((r, i) => (i !== ri ? r : {
      p: r.p.map((p, k) => (k === pi ? { ...p, [field]: value } : p)),
    }));
    saveRounds(rounds, field === 'win' ? { display_mode: 'bonusbuy' } : {});
  });
  queue.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const index = Number(btn.closest('.q-row').dataset.i);
    const b = state();
    if (btn.dataset.act === 'go') return guard(db.set('battle/active_index', index));
    if (btn.dataset.act === 'del') {
      const ok = await confirmBox({ title: `Удалить раунд ${index + 1}?`, ok: 'Удалить', danger: true });
      if (ok) saveRounds(b.rounds.filter((_, i) => i !== index), { active_index: removedIndex(b.activeIndex, index, b.rounds.length) });
    }
  });
  queue.addEventListener('focusout', () => setTimeout(render));
  makeSortable(queue, (from, to) => {
    const b = state();
    saveRounds(moveItem(b.rounds, from, to), { active_index: movedIndex(b.activeIndex, from, to) }).catch(render);
  });

  // ── Малювання
  let shownRound = -1;
  function render() {
    const b = state();
    const cur = b.currency;
    const active = clamp(b.activeIndex, 0, Math.max(0, b.rounds.length - 1));
    const round = b.rounds[active];
    setMode(b.mode);
    setText($('#b-pos'), b.rounds.length ? `${active + 1} из ${b.rounds.length}` : 'раундов нет');

    // Розмітку сіток міняємо лише коли змінився склад, значення — окремо,
    // щоб не збивати те, що модератор якраз вводить.
    setHTML($('#b-win-grid'), b.players.map((name, i) =>
      `<label class="pcell"><b>${esc(name)}</b>`
      + `<span class="muted">${round ? `${esc(round.p[i].name || 'Слот')} · ${money(round.p[i].buy)} ${esc(cur)}` : '—'}</span>`
      + `<input type="number" step="any" min="0" inputmode="decimal" placeholder="Выигрыш" data-p="${i}"></label>`
    ).join(''));
    const forced = shownRound !== active;
    shownRound = active;
    b.players.forEach((_, i) => {
      const input = $(`#b-win-grid [data-p="${i}"]`);
      const saved = round && num(round.p[i].win) ? String(round.p[i].win) : '';
      if (forced) input.value = saved; else syncInput(input, saved);
    });

    setHTML($('#b-add-grid'), b.players.map((name, i) =>
      `<div class="pcell"><b>${esc(name)}</b>`
      + `<input type="text" list="slot-names" placeholder="Слот" autocomplete="off" data-n="${i}">`
      + `<input type="number" step="any" min="0" inputmode="decimal" placeholder="Покупка" data-b="${i}"></div>`
    ).join(''));

    setHTML($('#b-players'), b.players.map((_, i) =>
      `<label class="pcell"><b>Игрок ${i + 1}</b><input type="text" data-pn="${i}"></label>`).join(''));
    b.players.forEach((name, i) => syncInput($(`#b-players [data-pn="${i}"]`), name));

    syncInput($('#b-balance'), b.startBalance || '');
    if (document.activeElement !== $('#b-currency')) {
      if (!CURRENCIES.includes(cur)) fillSelect($('#b-currency'), [...CURRENCIES, cur]);
      $('#b-currency').value = cur;
    }
    syncCheck($('#b-bonus'), b.bonusX);

    setHTML($('#b-totals'), totalsHTML([
      ['Закуплено бонусов', `${money(b.allBuy)} ${cur}`],
      ['Общий выигрыш', `${money(b.allWin)} ${cur}`],
      ...b.playerStats.map((p) => [`${p.name}: очки · выигрыш`, `${p.score} · ${compact(p.win)} ${cur}`]),
    ]));

    setText($('#b-count'), b.rounds.length ? `${b.opened} из ${b.rounds.length} сыграно` : '');
    $('#b-empty').hidden = b.rounds.length > 0;
    patchQueue(queue, b.rounds.map((r, ri) => ({
      active: ri === active,
      html: `<span class="grip" title="Перетащить">⠿</span><span class="q-n">${ri + 1}</span><div class="q-sides">`
        + r.p.map((p, pi) => {
          const side = b.rows[ri].sides[pi];
          return `<div class="q-side"><b>P${pi + 1}</b>`
            + `<input class="q-name" data-f="name" data-p="${pi}" value="${esc(p.name)}" list="slot-names" placeholder="${esc(b.players[pi])}" aria-label="Слот">`
            + `<input class="q-num" data-f="buy" data-p="${pi}" type="number" step="any" value="${num(p.buy)}" aria-label="Покупка">`
            + `<span class="q-arr">→</span>`
            + `<input class="q-num${num(p.win) > 0 ? ' won' : ''}" data-f="win" data-p="${pi}" type="number" step="any" value="${num(p.win) || ''}" placeholder="0" aria-label="Выигрыш">`
            + `<span class="q-x" data-tone="${side.tone}">${side.xText}</span></div>`;
        }).join('')
        + `</div><button type="button" class="icon-btn" data-act="go" title="Сделать текущим">▶</button>`
        + `<button type="button" class="icon-btn danger" data-act="del" title="Удалить">✕</button>`,
    })));
  }
  onChange(['battle', 'icons'], render);
}

/* ───────────────────────────── Колесо ───────────────────────────── */

function initWheel() {
  const el = {
    enabled: $('#w-enabled'), active: $('#w-active'), amount: $('#w-amount'), winners: $('#w-winners'),
    dep: $('#w-dep'), min: $('#w-min'), sec: $('#w-sec'),
  };
  const wheel = () => S.wheel || {};
  const timerSeconds = () => Math.max(0, Math.round((numOrNull(el.min) || 0) * 60 + (numOrNull(el.sec) || 0)));
  const deadline = (seconds) => db.now() + seconds * 1000;

  el.enabled.addEventListener('change', () => guard(db.set('wheel/enabled', el.enabled.checked)));

  el.active.addEventListener('change', () => {
    const on = el.active.checked;
    const patch = { active: on, dragon_ends_at: null };
    if (on && wheel().mode === 'dragon') {
      const total = timerSeconds();
      if (!total) { toast('Сначала задай таймер', 'err'); el.active.checked = false; return; }
      // Віджет рахує час від цієї мітки, тож таймер однаковий у всіх.
      patch.dragon_timer = total;
      patch.dragon_ends_at = deadline(total);
    }
    guard(db.update('wheel', patch));
  });

  const setMode = segment($('#w-mode'), (mode) => {
    const patch = { mode, dragon_ends_at: null };
    if (mode === 'dragon' && wheel().active === true && timerSeconds()) patch.dragon_ends_at = deadline(timerSeconds());
    guard(db.update('wheel', patch));
  });

  // Зберігаємо після паузи в наборі: інакше «15» спершу записалося б як «1».
  const saveFields = debounce(() => {
    const w = wheel();
    const total = timerSeconds();
    const patch = {
      amount: numOrNull(el.amount) || 0,
      winners: numOrNull(el.winners) || 0,
      min_dep: numOrNull(el.dep) || 0,
      dragon_timer: total,
    };
    // Поміняли таймер на ходу — відлік починається заново.
    if (w.active === true && w.mode === 'dragon' && total && total !== num(w.dragon_timer)) patch.dragon_ends_at = deadline(total);
    guard(db.update('wheel', patch));
  }, 450);
  [el.amount, el.winners, el.dep, el.min, el.sec].forEach((input) => input.addEventListener('input', saveFields));

  onChange(['wheel'], () => {
    const w = wheel();
    const dragon = w.mode === 'dragon';
    syncCheck(el.enabled, w.enabled);
    syncCheck(el.active, w.active === true);
    setMode(dragon ? 'dragon' : 'lootrun');
    syncInput(el.amount, w.amount || '');
    syncInput(el.winners, w.winners || '');
    syncInput(el.dep, w.min_dep || '');
    const total = num(w.dragon_timer);
    syncInput(el.min, Math.floor(total / 60) || '');
    syncInput(el.sec, total % 60 || '');
    $('#w-timer-row').hidden = !dragon;
    setText($('#w-hint'), dragon
      ? 'Таймер запускается, когда включаешь «Колесо активно». Когда время выйдет, колесо погаснет само.'
      : 'Если на сайте идёт набор, панель на стриме показывает его, а не эти значения.');
    tick();
  });

  // Час вийшов — вимикаємо «активно» в базі. На стрімі панель гасне й сама,
  // навіть якщо модерка закрита.
  let handled = 0;
  function tick() {
    const w = wheel();
    const endsAt = num(w.dragon_ends_at);
    if (!(w.active === true && w.mode === 'dragon' && endsAt)) { setText($('#w-left'), ''); return; }
    const left = (endsAt - db.now()) / 1000;
    setText($('#w-left'), left > 0 ? 'осталось ' + fmtTimer(Math.ceil(left)) : 'время вышло');
    if (left <= 0 && handled !== endsAt) {
      handled = endsAt;
      db.update('wheel', { active: false, dragon_ends_at: null }).catch(() => { handled = 0; });
    }
  }
  setInterval(tick, 1000);
}

/* ───────────────────────────── Фінанси на стрімі ───────────────────────────── */

function initFinance() {
  const fields = { deposit: $('#fin-deposit'), dodeposit: $('#fin-dodeposit'), withdraw: $('#fin-withdraw') };
  const save = debounce(() => {
    const patch = {};
    Object.entries(fields).forEach(([key, input]) => { patch[key] = input.value.trim() || null; });
    guard(db.update('widgets/finance', patch));
  }, 500);
  Object.values(fields).forEach((input) => input.addEventListener('input', save));
  onChange(['finance'], () => {
    const data = S.finance || {};
    Object.entries(fields).forEach(([key, input]) => syncInput(input, data[key] ?? ''));
  });
}

/* ───────────────────────────── Прогноз ───────────────────────────── */

// «Сколько даст <слот>?» Ставки з чату збирає бот (див. predict.js); тут —
// відкрити прийом, закрити його (ставки переїжджають у базу) і ввести підсумок.
function initPredict() {
  const el = {
    state: $('#pr-state'), setup: $('#pr-setup'), live: $('#pr-live'),
    slot: $('#pr-slot'), cmd: $('#pr-cmd'), example: $('#pr-example'), open: $('#pr-open'),
    mode: $('#pr-mode'), slotField: $('#pr-slot-field'), ownField: $('#pr-own-field'), question: $('#pr-question'), hint: $('#pr-hint'),
    q: $('#pr-q'), count: $('#pr-count'), list: $('#pr-list'), err: $('#pr-err'),
    close: $('#pr-close'), form: $('#pr-result-form'), result: $('#pr-result'), clear: $('#pr-clear'),
    bot: $('#pr-bot'), channel: $('#pr-channel'), test: $('#pr-test'), testOut: $('#pr-test-out'),
  };
  const STATE = { open: 'приём идёт', closed: 'приём закрыт', done: 'итог показан' };
  const pred = () => (S.prediction && S.prediction.state ? S.prediction : null);
  const cfg = () => S.prediction_cfg || {};
  let live = [];          // ставки з бота, поки прийом відкрито
  let liveFor = 0;        // для якого прийому (since) вони зібрані
  let timer = null;

  // ── Підключення до бота
  const saveCfg = debounce(() => guard(db.set(PRED_CFG_PATH, {
    bot: cleanBot(el.bot.value) || null, channel: cleanChannel(el.channel.value) || null,
  })), 600);
  el.bot.addEventListener('input', saveCfg);
  el.channel.addEventListener('input', saveCfg);
  onChange(['prediction_cfg'], () => {
    syncInput(el.bot, cfg().bot ?? '');
    syncInput(el.channel, cfg().channel ?? '');
  });
  el.test.addEventListener('click', async () => {
    el.testOut.textContent = 'Проверяю…';
    try {
      const data = await fetchGuesses(cfg(), { cmd: DEFAULT_CMD, since: Date.now() + 1e9 });
      el.testOut.textContent = data.live ? 'Бот на связи и слушает чат' : 'Бот отвечает, но чат сейчас не слушает';
    } catch (e) { el.testOut.textContent = e.message; }
  });

  // ── Про що питаємо: слот («Сколько даст …?») чи своє питання зі своєю командою
  const MODE_KEY = 'bbw-pred-mode';
  let mode = localStorage.getItem(MODE_KEY) === 'own' ? 'own' : 'slot';
  const example = () => {
    const word = el.cmd.value.trim() ? cleanCmd(el.cmd.value) : (mode === 'own' ? 'команда' : DEFAULT_CMD);
    el.example.textContent = `!${word} 15000`;
  };
  const paintMode = () => {
    const own = mode === 'own';
    el.mode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    el.slotField.hidden = own;
    el.ownField.hidden = !own;
    el.cmd.placeholder = own ? 'одно слово, без «!»' : DEFAULT_CMD;
    el.hint.textContent = own ? 'На стриме появится твой вопрос.' : 'На стриме появится окно «Сколько даст …?».';
    example();
  };
  el.mode.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (!b || b.dataset.mode === mode) return;
    mode = b.dataset.mode;
    localStorage.setItem(MODE_KEY, mode);
    paintMode();
    (mode === 'own' ? el.question : el.slot).focus();
  });
  el.cmd.addEventListener('input', example);
  paintMode();

  // ── Відкрити прийом
  el.open.addEventListener('click', async () => {
    const own = mode === 'own';
    const slot = own ? null : el.slot.value.trim();
    const question = own ? el.question.value.trim().replace(/\s+/g, ' ') : null;
    if (!own && !slot) { toast('Впиши название слота', 'err'); el.slot.focus(); return; }
    if (own && !question) { toast('Впиши вопрос', 'err'); el.question.focus(); return; }
    if (own && !el.cmd.value.trim()) { toast('Впиши команду для чата', 'err'); el.cmd.focus(); return; }
    const cmd = cleanCmd(el.cmd.value);
    let since;
    // час беремо з бота: саме за його годинником він мітить повідомлення
    try { since = (await fetchGuesses(cfg(), { cmd, since: Date.now() + 1e9 })).now; }
    catch (e) { toast(`${e.message}. Приём не открыт — проверь подключение к боту.`, 'err'); el.bot.focus(); return; }
    live = []; liveFor = since;
    guard(db.set(PRED_PATH, { state: 'open', slot, question, cmd, since }), 'Приём ставок открыт');
  });

  // ── Закрити: ставки з бота переїжджають у базу, далі бот уже не потрібен
  el.close.addEventListener('click', async () => {
    const p = pred();
    if (!p || p.state !== 'open') return;
    let guesses = live, until = Date.now();
    try {
      const data = await fetchGuesses(cfg(), { cmd: p.cmd, since: p.since });
      guesses = data.guesses; until = data.now;
    } catch (e) {
      const ok = await confirmBox({
        title: 'Бот не отвечает', ok: 'Закрыть так',
        text: `${e.message}. Закрыть приём с теми ставками, что уже получены (${live.length})?`,
      });
      if (!ok) return;
    }
    guard(db.set(PRED_PATH, { ...p, state: 'closed', until, bets: guessesToBets(guesses) }), `Приём закрыт, ставок: ${guesses.length}`);
  });

  // ── Підсумок
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const result = numOrNull(el.result);
    if (result == null || result < 0) { toast(pred()?.question ? 'Впиши итог — правильное число' : 'Впиши, сколько дал слот', 'err'); return; }
    guard(db.update(PRED_PATH, { state: 'done', result }), 'Победитель на стриме');
  });

  el.clear.addEventListener('click', async () => {
    const p = pred();
    if (p?.state === 'open') {
      const ok = await confirmBox({ title: 'Убрать прогноз?', text: 'Приём ещё идёт — ставки не сохранятся.', ok: 'Убрать', danger: true });
      if (!ok) return;
    }
    el.result.value = '';
    guard(db.remove(PRED_PATH));
  });

  // ── Екран
  const guesses = () => {
    const p = pred();
    if (!p) return [];
    return p.state === 'open' ? (liveFor === p.since ? live : []) : betsToGuesses(p.bets);
  };
  function paintList() {
    const p = pred();
    if (!p) return;
    const all = guesses();
    setText(el.count, String(all.length));
    const row = (g, cls = '') => `<div class="pr-row ${cls}"><b>${esc(g.name)}</b><span>${money(g.value)}</span>`
      + (g.diff != null ? `<i>${g.diff ? '±' + money(g.diff) : 'точно'}</i>` : '') + '</div>';
    const html = p.state === 'done'
      ? rankGuesses(all, p.result).slice(0, 12).map((g, i) => row(g, i ? '' : 'win')).join('')
      : all.slice(-12).reverse().map((g) => row(g)).join('');
    setHTML(el.list, html || '<p class="empty">Ставок пока нет.</p>');
  }
  async function poll() {
    const p = pred();
    if (!p || p.state !== 'open') return;
    try {
      const data = await fetchGuesses(cfg(), { cmd: p.cmd, since: p.since });
      if (pred()?.since !== p.since) return;            // поки чекали, прийом змінився
      live = data.guesses; liveFor = p.since;
      el.err.hidden = data.live;
      if (!data.live) el.err.textContent = 'Бот сейчас не слушает чат — новые ставки не приходят.';
    } catch (e) {
      el.err.hidden = false;
      el.err.textContent = `${e.message} — список не обновляется.`;
    }
    paintList();
  }

  onChange(['prediction', 'slots', 'active_index'], () => {
    const p = pred();
    setText(el.state, p ? STATE[p.state] || '' : '');
    el.clear.textContent = p?.state === 'done' ? 'Убрать со стрима' : 'Отменить и убрать';
    el.setup.hidden = !!p;
    el.live.hidden = !p;
    clearInterval(timer); timer = null;
    if (!p) {
      // зручний старт: підставляємо поточний слот трекера
      const { slots, active } = soloState();
      if (!el.slot.value && document.activeElement !== el.slot && slots[active]) el.slot.value = slots[active].name || '';
      el.err.hidden = true;
      return;
    }
    el.q.innerHTML = `${p.question ? esc(p.question) : `Сколько даст ${esc(p.slot)}?`}<small>!${esc(cleanCmd(p.cmd))} число</small>`;
    el.result.placeholder = p.question ? 'Итог: правильное число' : 'Итог: сколько дал слот';
    el.close.hidden = p.state !== 'open';
    el.form.hidden = p.state === 'open';
    if (p.state !== 'open') el.err.hidden = true;
    if (p.state === 'closed' && !el.result.value && document.activeElement !== el.result) {
      // якщо слот уже відкрито в трекері — його виграш і є підсумок
      const hit = p.slot && soloState().slots.find((x) => String(x.name || '').toLowerCase() === String(p.slot).toLowerCase() && num(x.win) > 0);
      if (hit) el.result.value = num(hit.win);
    }
    if (p.state === 'done') syncInput(el.result, p.result ?? '');
    paintList();
    if (p.state === 'open') { poll(); timer = setInterval(poll, 3000); }
  });
}

/* ───────────────────────────── Розіграші ───────────────────────────── */

function initStats() {
  const stats = () => ({ current: num(S.stats?.current), prev: num(S.stats?.prev) });
  const log = (entry) => db.push('widgets/stats_log', { date: fmtDate(), ts: db.now(), ...entry });
  // позначка «почали новий місяць» у журналі: за нею видно, до якого місяця належить запис
  const MONTH_MARK = '— новый месяц';
  const isMonthMark = (entry) => !num(entry.amount) && String(entry.note || '').startsWith(MONTH_MARK);

  $('#st-add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const amount = numOrNull($('#st-add'));
    if (!amount) { toast('Введи сумму', 'err'); return; }
    const total = stats().current + amount;
    guard(db.set('widgets/stats/current', total), `Добавлено ${money(amount)}`);
    log({ amount, total, note: $('#st-note').value.trim() || null });
    $('#st-add').value = '';
    $('#st-note').value = '';
    $('#st-add').focus();
  });

  const setter = (input, key, label) => () => {
    const value = numOrNull(input);
    if (value == null) return;
    guard(db.set('widgets/stats/' + key, value), label + ' обновлён');
    input.value = '';
  };
  $('#st-set-cur-btn').addEventListener('click', setter($('#st-set-cur'), 'current', 'Этот месяц'));
  $('#st-set-prev-btn').addEventListener('click', setter($('#st-set-prev'), 'prev', 'Прошлый месяц'));

  $('#st-reset').addEventListener('click', async () => {
    const { current } = stats();
    const ok = await confirmBox({
      title: 'Начать новый месяц?',
      text: `Текущая сумма (${money(current)}) станет «прошлым месяцем», счётчик обнулится.`,
      ok: 'Начать', danger: true,
    });
    if (!ok) return;
    // Місяць записуємо, щоб віджет підписав суму правильно, навіть якщо
    // «новий місяць» натиснули не першого числа.
    const now = new Date(db.now());
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    guard(db.set('widgets/stats', { current: 0, prev: current, month }), 'Новый месяц начат');
    log({ amount: 0, total: 0, note: `${MONTH_MARK} (было: ${money(current)})` });
  });

  // Запис додали помилково — його можна прибрати. Сума зменшується там, куди запис
  // потрапив: у цьому місяці, у минулому (якщо після нього вже почали новий місяць)
  // або ніде, якщо запис ще старіший.
  $('#st-log').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    const all = Object.entries(S.stats_log || {});
    const at = all.findIndex(([key]) => key === btn.dataset.del);
    if (at < 0) return;
    const [key, entry] = all[at];
    const amount = num(entry.amount);
    const later = all.slice(at + 1);
    const months = later.filter(([, x]) => isMonthMark(x)).length;
    const target = !amount ? null : months === 0 ? 'current' : months === 1 ? 'prev' : null;
    const before = target ? stats()[target] : 0;
    const after = Math.max(0, before - amount);
    const text = target === 'current' ? `«Этот месяц» уменьшится на ${money(amount)}: ${money(before)} → ${money(after)}.`
      : target === 'prev' ? `Запись из прошлого месяца: «прошлый месяц» уменьшится на ${money(amount)}: ${money(before)} → ${money(after)}.`
      : 'Запись старше прошлого месяца — суммы не изменятся.';
    const ok = await confirmBox({
      title: `Удалить запись +${money(amount)}?`, text, ok: 'Удалить', danger: true,
    });
    if (!ok) return;
    const writes = [db.remove('widgets/stats_log/' + key)];
    if (target) {
      writes.push(db.set('widgets/stats/' + target, after));
      // «итого» в пізніших записах того ж місяця теж зсуваємо, щоб журнал не брехав
      for (const [laterKey, x] of later) {
        if (isMonthMark(x)) break;
        if (num(x.amount)) writes.push(db.set(`widgets/stats_log/${laterKey}/total`, Math.max(0, num(x.total) - amount)));
      }
    }
    guard(Promise.all(writes), 'Запись удалена');
  });

  onChange(['stats'], () => {
    setText($('#st-cur'), money(Math.round(stats().current)));
    setText($('#st-prev'), money(Math.round(stats().prev)));
  });
  onChange(['stats_log'], () => {
    const entries = Object.entries(S.stats_log || {}).reverse();
    setHTML($('#st-log'), entries.length ? entries.map(([key, entry]) =>
      `<div class="log-row"><span class="d">${esc(entry.date)}</span>`
      + `<span class="a">${num(entry.amount) ? '+' + money(entry.amount) : ''}</span>`
      + `<span class="t">${esc(entry.note || '')}${num(entry.amount) ? ` · итого ${money(entry.total)}` : ''}</span>`
      + (num(entry.amount)
        ? `<button type="button" class="icon-btn danger" data-del="${esc(key)}" title="Удалить запись" aria-label="Удалить запись">✕</button>`
        : '<span></span>')
      + '</div>'
    ).join('') : '<p class="empty">Записей пока нет.</p>');
  });
}

/* ───────────────────────────── Іконки ───────────────────────────── */

function initIcons() {
  iconsPicker = iconPicker({ drop: $('#ic-drop'), file: $('#ic-file'), url: $('#ic-url'), name: $('#ic-name') });

  $('#ic-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#ic-name').value.trim();
    const src = iconsPicker.get();
    if (!name) { toast('Введи название слота', 'err'); return; }
    if (!src) { toast('Добавь картинку: файл, ссылка или Ctrl+V', 'err'); return; }
    await guard(saveIcon(name, src), 'Иконка сохранена');
    $('#ic-name').value = '';
    iconsPicker.clear();
  });

  $('#ic-grid').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn) return;
    const ok = await confirmBox({ title: 'Удалить иконку?', text: iconName(btn.dataset.key), ok: 'Удалить', danger: true });
    if (ok) guard(db.remove('custom_icons/' + btn.dataset.key));
  });

  const render = () => {
    const icons = Object.entries(S.icons || {}).filter(([, src]) => typeof src === 'string');
    const query = $('#ic-search').value.trim().toLowerCase();
    const shown = icons
      .map(([key, src]) => ({ key, src, name: iconName(key) }))
      .filter((icon) => !query || icon.name.toLowerCase().includes(query))
      .sort((a, b) => a.name.localeCompare(b.name));
    const bytes = icons.reduce((total, [, src]) => total + weight(src), 0);
    setText($('#ic-count'), icons.length ? `${icons.length} · ${fmtBytes(bytes)} в базе` : '');
    $('#ic-empty').hidden = shown.length > 0;
    setText($('#ic-empty'), icons.length ? 'Ничего не найдено.' : 'Иконок пока нет.');
    setHTML($('#ic-grid'), shown.map((icon) =>
      `<div class="ic"><img src="${esc(icon.src)}" alt="" loading="lazy"><span>${esc(icon.name)}</span>`
      + `<button type="button" class="icon-btn danger" data-key="${esc(icon.key)}" title="Удалить">✕</button></div>`
    ).join(''));
  };
  $('#ic-search').addEventListener('input', render);

  onChange(['icons'], () => {
    const names = new Set([...SLOT_NAMES, ...Object.keys(S.icons || {}).map(iconName)]);
    setHTML($('#slot-names'), [...names].map((name) => `<option value="${esc(name)}">`).join(''));
    addPicker?.refresh();
    iconsPicker.refresh();
    render();
  });
}

/* ───────────────────────────── Архів ───────────────────────────── */

function initArchive() {
  // Архів буває великим і в ефірі не потрібен — качаємо, лише коли відкрили.
  let subscribed = false;
  tabHooks.archive = { open() { if (!subscribed) { subscribed = true; watch('archives', 'archives'); } } };

  $('#ar-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn) return;
    e.preventDefault();
    const ok = await confirmBox({ title: 'Удалить запись из архива?', text: btn.dataset.date, ok: 'Удалить', danger: true });
    if (ok) guard(db.remove('archives/' + btn.dataset.key), 'Удалено');
  });

  onChange(['archives'], () => {
    const sessions = Object.entries(S.archives || {}).reverse();
    setText($('#ar-count'), sessions.length ? String(sessions.length) : '');
    $('#ar-empty').hidden = sessions.length > 0;
    setHTML($('#ar-list'), sessions.map(([key, session]) => {
      const slots = toList(session.slots);
      const cur = session.currency || slots[0]?.currency || '$';
      const spent = num(session.total_spent), win = num(session.total_win);
      const profit = win - spent;
      const rows = slots.map((s, i) => {
        const x = num(s.buy) > 0 ? num(s.win) / num(s.buy) : 0;
        const c = s.currency || cur;
        return `<div class="ar-slot"><span>${i + 1}. ${esc(s.name)} · ${money(s.buy)} ${esc(c)}</span>`
          + `<span class="${x >= 1 ? 'pos' : 'neg'}">${money(s.win)} ${esc(c)} · ${fmtX(x)}</span></div>`;
      }).join('');
      return `<details class="ar"><summary><div><b>${esc(session.date || '')}</b>`
        + `<small>бонусок: ${num(session.slots_count) || slots.length} · закуп ${money(spent)} ${esc(cur)} · выигрыш ${money(win)} ${esc(cur)}</small></div>`
        + `<span class="sum ${profit >= 0 ? 'pos' : 'neg'}">${signed(profit, esc(cur))}</span>`
        + `<button type="button" class="icon-btn danger" data-key="${esc(key)}" data-date="${esc(session.date || '')}" title="Удалить">✕</button>`
        + `</summary><div class="ar-body">${rows}</div></details>`;
    }).join(''));
  });
}

boot();
