// Віджет для OBS. Тільки читає базу і малює: жодного запису звідси немає,
// тож відкрита сторінка віджета нічого не може зламати в даних.
//
// Параметри адреси:
//   ?api=…&feed=0&poll=5   автопідхоплення коліс із сайту (див. feed.js)
//   ?demo=1                тестові дані замість бойової бази
//   ?preview=1|layout      режим прев'ю всередині модерки
//   ?layers=0              не малювати шари (їх малює редактор шарів)

import { connect } from './db.js';
import { DEFAULT_LAYOUT, TRACKER_W } from './config.js';
import {
  $, esc, num, money, compact, fmtX, fmtTimer, setText, setHTML, setVisible,
  iconFinder, initials, toList, calcSolo, calcBattle,
} from './util.js';
import { createFeed } from './feed.js';

const params = new URLSearchParams(location.search);
const PREVIEW = params.get('preview');
const LAYOUT_PREVIEW = PREVIEW === 'layout';
const SHOW_LAYERS = params.get('layers') !== '0';

const VIEW_ROWS = 5;      // стільки рядків видно одночасно
const ROW_STEP = 100;     // висота рядка 88 + відступ 12
const VIEW_H = 488;
const STATE_LABEL = { hunt: 'СБОР', bonusbuy: 'ИГРА', finish: 'ИТОГ' };

const el = {
  wrap: $('#tracker-wrap'), tracker: $('#tracker'),
  title: $('#t-title'), state: $('#t-state'), count: $('#t-count'), bar: $('#t-bar'),
  stats: $('#t-stats'), players: $('#t-players'), view: $('#t-view'), list: $('#t-list'),
  wheel: $('#wheel'), wBody: $('#w-body'), wDeco: $('#w-deco'), wTitle: $('#w-title'),
  wPartner: $('#w-partner'), wSumK: $('#w-sum-k'), wSumV: $('#w-sum-v'), wDep: $('#w-dep'),
  wWin: $('#w-win'), wFoot: $('#w-foot'), under: $('#w-under'), wTimer: $('#w-timer'), wDots: $('#w-dots'),
  finance: $('#finance'), statsBox: $('#stats'), statsLine: $('#stats-line'), statsNum: $('#stats-num'),
  layers: $('#layers'),
};

const S = {};                       // останній відомий стан бази
let db = null;
let feed = null;
let ready = false;                  // усі ключі трекера вже прийшли хоч раз
let firstPaint = true;
let findIcon = () => undefined;
let layoutOverride = null;          // прев'ю позицій із модерки, ще не збережене

/* ───────────────────────────── Запуск ───────────────────────────── */

const TRACKER_KEYS = [
  'global_mode', 'main_widget_visible', 'display_mode', 'active_index',
  'start_balance', 'start_balance_currency', 'slots', 'battle', 'custom_icons', 'wheel',
];

async function main() {
  db = await connect();

  feed = createFeed({
    api: params.get('feed') === '0' ? '' : params.get('api'),
    pollSeconds: params.get('poll'),
    now: () => db.now(),
    onChange: paintWheel,
  });

  // Слухаємо окремі ключі, а не всю базу: зміна одного поля не тягне решту.
  // Перший кадр малюємо, коли прийшло все, — без миготіння проміжних станів.
  const waiting = new Set(TRACKER_KEYS);
  let queued = false;
  const schedule = () => {
    if (waiting.size || queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      ready = true;
      paintTracker();
      paintWheel();
      firstPaint = false;
    });
  };
  TRACKER_KEYS.forEach((key) => db.on(key, (value) => {
    S[key] = value;
    if (key === 'custom_icons') findIcon = iconFinder(value);
    waiting.delete(key);
    schedule();
  }));

  db.on('widgets/layout', (v) => { S.layout = v; applyLayout(); });
  db.on('widgets/finance', paintFinance);
  db.on('widgets/stats', (v) => { S.stats = v; paintStats(); });
  if (SHOW_LAYERS) db.on('widgets/image_layers', paintLayers);

  setInterval(() => { feed.rotate(); paintWheel(); }, 1000);
  setInterval(flipStats, 30000);
  document.fonts?.ready.then(() => fitNames([el.tracker]));
}

/* ───────────────────────────── Трекер ───────────────────────────── */

function paintTracker() {
  const visible = !!S.main_widget_visible || LAYOUT_PREVIEW;
  setVisible(el.tracker, visible);
  if (!visible) return;

  const view = S.global_mode === 'battle' ? battleView() : soloView();
  const widthChanged = el.tracker._w !== view.width;
  el.tracker._w = view.width;
  el.tracker.style.width = view.width + 'px';
  el.tracker.dataset.mode = view.mode;
  el.tracker.classList.toggle('is-battle', !!view.players);

  setText(el.title, view.title);
  setText(el.state, STATE_LABEL[view.mode] || STATE_LABEL.hunt);
  setHTML(el.count, `<b>${view.opened}</b>/${view.total}`);
  el.bar.style.width = (view.total ? (view.opened / view.total) * 100 : 0) + '%';

  el.stats.style.setProperty('--cols', view.stats.length);
  setHTML(el.stats, view.stats.map((s) =>
    `<div class="stat" data-tone="${s.tone || ''}"><span class="k">${esc(s.label)}</span><span class="v">${esc(s.value)}</span></div>`
  ).join(''));

  el.players.hidden = !view.players;
  if (view.players) setHTML(el.players, view.players);

  paintRows(view, widthChanged);
}

function iconHTML(name) {
  const src = findIcon(name);
  const img = src ? `<img src="${esc(src)}" alt="" onerror="this.remove()">` : '';
  return `<div class="ico">${esc(initials(name))}${img}</div>`;
}

function amountsHTML(buy, win, currency) {
  const cur = esc(currency);
  const won = win > 0 ? `<span class="arr">→</span><span class="won">${money(win)} ${cur}</span>` : '';
  return `<div class="amt"><span>${money(buy)} ${cur}</span>${won}</div>`;
}

function soloView() {
  const c = calcSolo({
    slots: toList(S.slots),
    activeIndex: num(S.active_index),
    mode: S.display_mode || 'hunt',
    startBalance: S.start_balance,
    currency: S.start_balance_currency || '$',
  });
  return {
    title: 'БОНУСБАЙ', mode: c.mode, opened: c.opened, total: c.total, stats: c.stats,
    players: null, focus: c.focus, width: TRACKER_W,
    rows: c.rows.map((r) => ({
      cls: 'row' + (r.active ? ' is-active' : '') + (r.crown ? ' is-crown' : ''),
      mark: r.xText,
      html: iconHTML(r.name)
        + `<div class="info"><div class="name"><span>${esc(r.name)}</span></div>${amountsHTML(r.buy, r.win, r.currency)}</div>`
        + `<div class="mult" data-tone="${r.tone}">${r.xText}</div>`,
    })),
  };
}

function battleView() {
  const b = calcBattle(S.battle);
  const players = b.playerStats.map((p, i) =>
    (i ? '<div class="p-vs">VS</div>' : '')
    + `<div class="player${p.leader ? ' is-leader' : ''}">`
    + `<div class="p-name">${esc(p.name)}</div><div class="p-avg">Средний ${fmtX(p.avgX)}</div>`
    + `<div class="p-score">${p.score}</div></div>`
  ).join('');

  return {
    title: 'БИТВА СЛОТОВ', mode: b.mode, opened: b.opened, total: b.total,
    stats: [
      { label: 'БАНК', value: `${compact(b.startBalance)} ${b.currency}` },
      { label: 'СРЕДНИЙ X', value: fmtX(b.avgX) },
    ],
    players, focus: b.focus,
    // Кожному гравцеві потрібна своя колонка, тому трекер розширюється.
    width: Math.max(TRACKER_W, b.players.length * 280),
    rows: b.rows.map((r) => ({
      cls: 'row b' + (r.active ? ' is-active' : ''),
      mark: r.sides.map((s) => s.xText).join('|'),
      html: r.sides.map((s) =>
        `<div class="side${s.best ? ' is-best' : s.winner ? ' is-winner' : ''}">${iconHTML(s.name)}`
        + `<div class="info"><div class="top"><div class="name"><span>${esc(s.name)}</span></div>`
        + `<div class="mult" data-tone="${s.tone}">${s.xText}${s.best ? ' ★' : ''}</div></div>`
        + `${amountsHTML(s.buy, s.win, b.currency)}</div></div>`
      ).join('<div class="vs">VS</div>'),
    })),
  };
}

// Оновлюємо тільки ті рядки, що справді змінились: картинки не блимають,
// а OBS не перемальовує весь список через одну нову цифру.
function paintRows({ rows, focus, mode }, refit) {
  const list = el.list;
  const n = rows.length;
  el.view.hidden = !n;

  // Підсумок: якщо рядків більше, ніж влазить, список їде по колу.
  // Для безшовності малюємо його двічі поспіль.
  const loop = mode === 'finish' && n > VIEW_ROWS;
  const items = loop ? rows.concat(rows) : rows;

  while (list.children.length > items.length) list.lastElementChild.remove();
  const changed = [];
  items.forEach((item, i) => {
    let row = list.children[i];
    if (!row) {
      row = document.createElement('div');
      if (!firstPaint && !loop) {
        row.dataset.enter = '1';
        row.addEventListener('animationend', () => delete row.dataset.enter, { once: true });
      }
      list.appendChild(row);
    }
    if (row._cls !== item.cls) { row.className = item.cls; row._cls = item.cls; }
    if (row._html !== item.html) {
      const gotResult = row._mark !== undefined && row._mark !== item.mark;
      row.innerHTML = item.html;
      row._html = item.html;
      changed.push(row);
      if (gotResult && !firstPaint) popMultipliers(row);
    }
    row._mark = item.mark;
  });

  if (loop) {
    list.style.setProperty('--loop-shift', -(n * ROW_STEP) + 'px');
    list.style.setProperty('--loop-dur', n * 3.5 + 's');
    list.style.transform = '';
    list.classList.add('loop');
  } else {
    list.classList.remove('loop');
    // Тримаємо активний рядок третім зверху, поки є куди гортати.
    const maxScroll = Math.max(0, n * ROW_STEP - 12 - VIEW_H);
    const y = focus >= 2 ? Math.min(maxScroll, (focus - 2) * ROW_STEP) : 0;
    list.style.transform = `translateY(${-y}px)`;
  }

  fitNames(refit ? [el.tracker] : changed);
}

function popMultipliers(row) {
  row.querySelectorAll('.mult').forEach((m) => m.animate?.(
    [{ transform: 'scale(1.4)' }, { transform: 'scale(1)' }],
    { duration: 520, easing: 'cubic-bezier(.34,1.56,.64,1)' },
  ));
}

// Назва не влазить — вмикаємо їй прокрутку туди-назад на потрібну відстань.
function fitNames(scopes) {
  if (!scopes.length) return;
  requestAnimationFrame(() => {
    scopes.forEach((scope) => scope.querySelectorAll('.name').forEach((name) => {
      const span = name.firstElementChild;
      if (!span) return;
      const over = span.offsetWidth - name.clientWidth;
      if (over > 2) {
        name.style.setProperty('--pan', -(over + 14) + 'px');
        name.style.setProperty('--pan-dur', Math.max(7, over / 16 + 5) + 's');
        name.classList.add('scroll');
      } else {
        name.classList.remove('scroll');
      }
    }));
  });
}

/* ───────────────────────────── Колесо ───────────────────────────── */

// Панель одна, джерел два: набори з сайту (якщо зараз ідуть) мають пріоритет,
// інакше показуємо те, що виставлено в модерці.

let wheelShown = null;
let swapping = false;

// Коли закінчується таймер Dragon. Нова модерка пише в базу мітку закінчення,
// тож оновлення джерела в OBS відлік не скидає. Стара модерка мітки не ставить,
// а лише вмикає «активно» — тоді рахуємо самі від моменту, коли це побачили.
let dragonOn = null;          // null — ще не знаємо, яким колесо було до нас
let dragonTotal = 0;
let dragonLocal = 0;

function dragonDeadline(w) {
  const on = w.active === true && w.mode === 'dragon';
  const total = num(w.dragon_timer);
  let endsAt = num(w.dragon_ends_at);
  if (!on) dragonLocal = 0;
  else if (endsAt > db.now()) dragonLocal = 0;
  else {
    if (dragonOn !== true || total !== dragonTotal) {
      // Мітка в минулому на старті сторінки — це таймер, що вже вийшов.
      const expired = dragonOn === null && endsAt > 0;
      dragonLocal = expired || !total ? 0 : db.now() + total * 1000;
    }
    if (dragonLocal) endsAt = dragonLocal;
  }
  dragonOn = on;
  dragonTotal = total;
  return on ? endsAt : 0;
}

function manualWheel() {
  const w = S.wheel || {};
  const endsAt = dragonDeadline(w);
  if (!w.enabled && !LAYOUT_PREVIEW) return null;

  const dragon = w.mode === 'dragon';
  let active = w.active === true || (LAYOUT_PREVIEW && !w.enabled);
  let timer = null, urgent = false, spin = 1;

  if (active && dragon && endsAt > 0) {
    const left = (endsAt - db.now()) / 1000;
    if (left <= 0) active = false;
    else {
      timer = fmtTimer(Math.ceil(left));
      urgent = left <= 10;
      spin = 4 * Math.min(1, left / 5);       // останні 5 секунд колесо гальмує
    }
  }

  const show = (v, text) => (active && num(v) > 0 ? text : '—');
  return {
    key: 'manual', source: 'manual', state: active ? 'active' : 'off',
    title: 'КОЛЕСО', status: active ? 'АКТИВНО' : 'НЕ АКТИВНО',
    sumLabel: 'СУММА КОЛЕСА',
    sum: show(w.amount, `${money(w.amount)} $`),
    minDep: show(w.min_dep, `${money(w.min_dep)} $`),
    winners: show(w.winners, String(num(w.winners))),
    partner: '', timer, urgent, spin, foot: true, count: 1, index: 0,
  };
}

function paintWheel() {
  if (!ready || swapping) return;
  const model = feed.current() || manualWheel();

  setVisible(el.wheel, !!model);
  setVisible(el.under, !!model && (model.timer != null || model.count > 1));
  if (!model) { wheelShown = null; return; }

  const prev = wheelShown;
  wheelShown = model;

  // Таймер щойно добіг нуля — спалах, і панель гасне сама, не чекаючи модерки.
  if (prev?.source === 'manual' && prev.timer != null && model.source === 'manual' && model.state === 'off' && S.wheel?.active === true) {
    el.wheel.classList.remove('boom');
    void el.wheel.offsetWidth;
    el.wheel.classList.add('boom');
  }

  // Інший набір із сайту — свайп замість тихої підміни цифр на місці.
  if (prev?.source === 'feed' && model.source === 'feed' && prev.key !== model.key) {
    swapping = true;
    el.wBody.classList.add('out');
    setTimeout(() => {
      fillWheel(feed.current() || manualWheel() || model);
      el.wBody.classList.remove('out');
      el.wBody.classList.add('from-right');
      void el.wBody.offsetWidth;
      el.wBody.classList.remove('from-right');
      swapping = false;
    }, 220);
    return;
  }
  fillWheel(model);
}

function fillWheel(m) {
  el.wheel.dataset.state = m.state;
  el.wheel.dataset.source = m.source;
  setHTML(el.wTitle, `${esc(m.title)}<em>✱</em>${esc(m.status)}`);
  setText(el.wPartner, m.partner);
  setText(el.wSumK, m.sumLabel);
  setText(el.wSumV, m.sum);
  setText(el.wDep, m.minDep);
  setText(el.wWin, m.winners);
  el.wFoot.hidden = !m.foot;

  el.wTimer.hidden = m.timer == null;
  setText(el.wTimer, m.timer || '');
  el.wTimer.classList.toggle('urgent', !!m.urgent);

  // Крапки — лише коли є що гортати; одна крапка нічого не повідомляє.
  el.wDots.hidden = m.count < 2;
  if (m.count >= 2) {
    if (el.wDots.children.length !== m.count) el.wDots.innerHTML = '<i></i>'.repeat(m.count);
    [...el.wDots.children].forEach((dot, i) => dot.classList.toggle('on', i === m.index));
  }

  const anim = el.wDeco.getAnimations?.()[0];
  if (anim) anim.playbackRate = m.state === 'off' ? 0 : (m.spin ?? 1);
}

/* ───────────────────────────── Позиції ───────────────────────────── */

function applyLayout() {
  const L = layoutOverride || S.layout || {};
  const place = (node, box, scale) => {
    node.style.left = num(box.x) + 'px';
    node.style.top = num(box.y) + 'px';
    node.style.transform = `scale(${scale || 1})`;
  };
  const widget = { ...DEFAULT_LAYOUT.widget, ...L.widget };
  const finance = { ...DEFAULT_LAYOUT.finance, ...L.finance };
  const stats = { ...DEFAULT_LAYOUT.stats, ...L.stats };
  place(el.wrap, widget, num(widget.w) / TRACKER_W);
  place(el.finance, finance, num(finance.scale));
  place(el.statsBox, stats, num(stats.scale));
}

/* ───────────────────────────── Фінанси ───────────────────────────── */

const FINANCE = [
  { key: 'deposit', label: 'ДЕПОЗИТ' },
  { key: 'dodeposit', label: 'ДОДЕП' },
  { key: 'withdraw', label: 'ВЫВОД' },
];

function paintFinance(data) {
  data = data || {};
  const filled = (d) => FINANCE.filter((f) => d[f.key] != null && d[f.key] !== '');
  if (LAYOUT_PREVIEW && !filled(data).length) data = { deposit: '10k $', dodeposit: '2k $', withdraw: '5k $' };
  const items = filled(data);
  setHTML(el.finance, items.map((f) =>
    `<div class="fin-item"><span class="fin-k">${f.label}:</span><span class="fin-v ${f.key}">${esc(data[f.key])}</span></div>`
  ).join(''));
  el.finance.hidden = !items.length;
}

/* ───────────────────────────── «Розіграно» ───────────────────────────── */

// Напис раз на пів хвилини перемикається між цим і минулим місяцем.
let statsThisMonth = true;

function paintStats() {
  const d = S.stats || {};
  const has = d.current != null || d.prev != null || LAYOUT_PREVIEW;
  el.statsBox.hidden = !has;
  if (!has) return;
  if (!num(d.prev)) statsThisMonth = true;      // минулого місяця немає — нема чого чергувати
  setText(el.statsLine, statsThisMonth ? 'Разыграно в этом' : 'Разыграно в прошлом');
  setText(el.statsNum, money(Math.round(num(statsThisMonth ? d.current : d.prev))));
}

function flipStats() {
  if (el.statsBox.hidden || !num(S.stats?.prev)) return;
  el.statsBox.style.opacity = '0';
  setTimeout(() => {
    statsThisMonth = !statsThisMonth;
    paintStats();
    el.statsBox.style.opacity = '1';
  }, 500);
}

/* ───────────────────────────── Шари ───────────────────────────── */

const layerNodes = new Map();

function paintLayers(layers) {
  layers = layers || {};

  for (const [id, node] of layerNodes) {
    if (layers[id]) continue;
    layerNodes.delete(id);
    node.classList.remove('on');                  // спершу з'їжджає вниз, потім зникає
    setTimeout(() => node.remove(), 650);
  }

  Object.entries(layers).forEach(([id, L]) => {
    if (!L || typeof L !== 'object') return;
    let node = layerNodes.get(id);
    const isNew = !node;
    if (isNew) {
      const media = L.type === 'text' ? '<div class="l-text"></div>'
        : L.type === 'video' ? '<video autoplay loop muted playsinline></video>'
        : '<img alt="">';
      node = document.createElement('div');
      node.className = 'layer';
      node.innerHTML = `<div class="l-slide"><div class="l-float">${media}</div></div>`;
      el.layers.appendChild(node);
      layerNodes.set(id, node);
    }

    const media = node.querySelector('.l-text, video, img');
    if (L.type === 'text') {
      setText(media, L.text || '');
      media.style.color = L.color || '#ffffff';
      media.style.fontSize = (num(L.fontSize) || 60) + 'px';
      node.style.width = 'auto';
    } else {
      if (node._src !== L.src) { media.src = L.src || ''; node._src = L.src; }
      node.style.width = (num(L.size) || 400) + 'px';
    }
    media.style.transform = L.flipX ? 'scaleX(-1)' : '';
    node.style.zIndex = num(L.z) || 1;
    node.style.left = (L.xPercent ?? 50) + '%';
    node.style.top = (L.yPercent ?? 80) + '%';
    node.classList.toggle('float', L.float !== false);

    if (isNew && L.visible) {
      // Два кадри: браузер має побачити сховане положення, інакше в'їзду не буде.
      requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('on')));
    } else {
      node.classList.toggle('on', !!L.visible);
    }
  });
}

/* ───────────────────────────── Прев'ю в модерці ───────────────────────────── */

if (PREVIEW) {
  document.documentElement.classList.add('preview');
  // Модерка показує ще не збережені позиції, передаючи їх сюди напряму.
  window.bbwSetLayout = (layout) => {
    layoutOverride = layout || null;
    applyLayout();
  };
  // Реальні розміри блоків, щоб рамки в редакторі збігались із картинкою.
  window.bbwRects = () => {
    const rect = (node) => {
      const b = node.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    return { widget: rect(el.wrap), finance: rect(el.finance), stats: rect(el.statsBox) };
  };
}

applyLayout();
main().catch((e) => {
  // Немає мережі на старті OBS — пробуємо ще раз, а не висимо порожніми.
  console.error('[widget]', e);
  setTimeout(() => location.reload(), 10000);
});
