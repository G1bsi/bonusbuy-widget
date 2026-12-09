// Віджет для OBS. Тільки читає базу і малює: жодного запису звідси немає,
// тож відкрита сторінка віджета нічого не може зламати в даних.
//
// Параметри адреси:
//   ?api=…&feed=0&poll=5   автопідхоплення коліс із сайту (див. feed.js)
//   ?demo=1                тестові дані замість бойової бази
//   ?preview=1|layout      режим прев'ю всередині модерки
//   ?layers=0              не малювати шари (їх малює редактор шарів)

import { connect } from './db.js';
import { CANVAS, DEFAULT_LAYOUT, TRACKER_W } from './config.js';
import {
  $, esc, num, money, compact, fmtX, fmtClock, setText, setHTML, setVisible,
  iconFinder, initials, toList, calcSolo, calcBattle,
} from './util.js';
import { createFeed } from './feed.js';
import { PRED_PATH, PRED_CFG_PATH, cleanCmd, fetchGuesses, betsToGuesses, rankGuesses } from './predict.js';

const params = new URLSearchParams(location.search);
const PREVIEW = params.get('preview');
const LAYOUT_PREVIEW = PREVIEW === 'layout';
const SHOW_LAYERS = params.get('layers') !== '0';

const VIEW_ROWS = 5;      // стільки рядків видно одночасно
const ROW_STEP = 100;     // висота рядка 88 + відступ 12
const VIEW_H = 488;

const el = {
  wrap: $('#tracker-wrap'), tracker: $('#tracker'),
  stats: $('#t-stats'), players: $('#t-players'), view: $('#t-view'), list: $('#t-list'),
  wheel: $('#wheel'), wBody: $('#w-body'), wIco: $('#w-ico'),
  wTitle: $('#w-title'), wStatus: $('#w-status'), wPartner: $('#w-partner'),
  wOn: $('#w-on'), wOff: $('#w-offt'), wSumK: $('#w-sum-k'), wSumV: $('#w-sum-v'),
  wTimer: $('#w-timer'), wFill: $('#w-fill'), wSub: $('#w-sub'),
  wDepBox: $('#w-dep-box'), wDep: $('#w-dep'), wWinBox: $('#w-win-box'), wWin: $('#w-win'), wFoot: $('#w-foot'),
  under: $('#w-under'), wDots: $('#w-dots'),
  finance: $('#finance'),
  predict: $('#predict'), pIco: $('#p-ico'), pK: $('#p-k'), pTitle: $('#p-title'), pChip: $('#p-chip'), pSep: $('#p-sep'),
  pN: $('#p-n'), pNK: $('#p-n-k'), pNV: $('#p-n-v'), pLast: $('#p-last'), pLastK: $('#p-last-k'), pLastV: $('#p-last-v'),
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
  db.on('widgets/finance', (v) => { S.finance = v; paintBar(); });
  db.on('widgets/stats', (v) => { S.stats = v; paintBar(); });
  db.on(PRED_CFG_PATH, (v) => { S.predCfg = v; });
  db.on(PRED_PATH, (v) => { S.prediction = v; paintPredict(); });
  if (SHOW_LAYERS) db.on('widgets/image_layers', paintLayers);

  setInterval(() => { feed.rotate(); paintWheel(); }, 1000);
  setInterval(flipStats, 30000);
  document.fonts?.ready.then(() => fitNames([el.tracker]));
}

/* ───────────────────────────── Трекер ───────────────────────────── */

// Короткочасний клас для анімації, яка має програтись один раз.
function pulse(node, cls, ms) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
  clearTimeout(node['_' + cls]);
  node['_' + cls] = setTimeout(() => node.classList.remove(cls), ms);
}

let trackerSwap = null;
let finale = false;                     // саме зараз малюємо перехід до фінішу

// Картинка замість підпису на плитці. Файл — img/t-<ключ>.png; для якої плитки
// файла немає, та лишається з текстом. Які є, з'ясовуємо один раз на старті.
const TILE_ICON = {
  'БОНУСЫ': 'bonus', 'РАУНД': 'round', 'СТАРТ': 'start', 'ЗАКУП': 'buy', 'БАНК': 'bank',
  'ВЫИГРЫШ': 'win', 'ИТОГ': 'result', 'НУЖЕН X': 'needx', 'СРЕДНИЙ X': 'avgx',
};
const tileIcons = new Set();
Object.values(TILE_ICON).forEach((key) => {
  const probe = new Image();
  probe.onload = () => { tileIcons.add(key); if (ready) paintTracker(); };
  probe.src = `img/t-${key}.png`;
});
// Корона лідера: якщо лежить img/crown.png — беремо її, інакше лишається намальована в CSS.
{
  const crown = new Image();
  const url = new URL('img/crown.png', location.href).href;
  crown.onload = () => document.documentElement.style.setProperty('--crown', `url("${url}")`);
  crown.src = url;
}
const tileHead = (label) => {
  const key = TILE_ICON[label];
  return tileIcons.has(key)
    ? `<img class="k-ico" src="img/t-${key}.png" alt="">`
    : `<span class="k">${esc(label)}</span>`;
};

// Колесо стоїть під трекером. Коли трекер зникає чи з'являється, колесо не стрибає
// на нове місце, а доїжджає туди: запам'ятовуємо, де воно було, і ведемо звідти.
const wheelTop = () => (el.wheel.hidden ? null : el.wheel.offsetTop);
let wheelGlide = null;
function glideWheel(from) {
  if (from == null || el.wheel.hidden) return;
  const shift = from - el.wheel.offsetTop;
  if (Math.abs(shift) < 1) return;
  if (wheelGlide) wheelGlide.cancel();
  wheelGlide = el.wheel.animate(
    [{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0)' }],
    { duration: 650, easing: 'cubic-bezier(.16, 1, .3, 1)' },
  );
}

function paintTracker() {
  const visible = !!S.main_widget_visible || LAYOUT_PREVIEW;
  const was = !!el.tracker._on;
  const wheelWas = wheelTop();
  setVisible(el.tracker, visible, 450);
  if (visible && !was) glideWheel(wheelWas);
  if (!visible && was) {
    // Ховаємо самі, в ту ж мить запускаючи переїзд, — щоб не було кадру зі стрибком.
    clearTimeout(el.tracker._hideTimer);
    el.tracker._hideTimer = setTimeout(() => {
      const top = wheelTop();
      el.tracker.hidden = true;
      glideWheel(top);
    }, 300);
  }
  if (!visible) return;                 // зникає з тим, що на ньому було
  if (trackerSwap) return;              // намалюється, коли доїде зміна режиму

  // Бонусбай ↔ битва на очах у глядачів: старе гасне, нове піднімається.
  const kind = S.global_mode === 'battle' ? 'battle' : 'solo';
  if (was && el.tracker._kind && el.tracker._kind !== kind) {
    el.tracker.classList.add('swap');
    trackerSwap = setTimeout(() => {
      trackerSwap = null;
      el.tracker._fin = trackerMode() === 'finish';
      drawTracker();
      el.tracker.classList.remove('swap');
      pulse(el.tracker, 'enter', 1500);
    }, 230);
    return;
  }

  // Перехід до фінішу: список гасне, а рядки виїжджають наново — вже з короною.
  const fin = trackerMode() === 'finish';
  if (was && el.tracker._fin === false && fin) {
    el.tracker._fin = true;
    el.tracker.classList.add('to-finish');
    trackerSwap = setTimeout(() => {
      trackerSwap = null;
      finale = true;
      drawTracker();
      finale = false;
      el.tracker.classList.remove('to-finish');
      pulse(el.tracker, 'finale', 2400);
    }, 230);
    return;
  }
  el.tracker._fin = fin;

  drawTracker();
  if (!was) pulse(el.tracker, 'enter', 1500);
}

const trackerMode = () =>
  (S.global_mode === 'battle' ? S.battle?.display_mode : S.display_mode) || 'hunt';

function drawTracker() {
  const battle = S.global_mode === 'battle';
  el.tracker._kind = battle ? 'battle' : 'solo';
  const view = battle ? battleView() : soloView();
  const widthChanged = el.tracker._w !== view.width;
  el.tracker._w = view.width;
  el.tracker.style.width = view.width + 'px';
  el.tracker.dataset.mode = view.mode;
  el.tracker.classList.toggle('is-battle', !!view.players);

  // Шапки немає: скільки бонусок уже відкрито, показує перша плитка поруч з рештою цифр.
  const tiles = [
    `<div class="stat count">${tileHead(battle ? 'РАУНД' : 'БОНУСЫ')}<span class="v">${view.opened}<i>/${view.total}</i></span></div>`,
    ...view.stats.map((s) =>
      `<div class="stat" data-tone="${s.tone || ''}">${tileHead(s.label)}<span class="v">${esc(s.value)}</span></div>`),
  ];
  el.stats.style.setProperty('--cols', tiles.length);
  el.stats.dataset.cols = tiles.length;
  setHTML(el.stats, tiles.join(''));
  el.stats.classList.toggle('pics', tiles.some((t) => t.includes('k-ico')));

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
  el.view.classList.toggle('loop', loop);

  while (list.children.length > items.length) list.lastElementChild.remove();
  const changed = [];
  const moved = [];
  items.forEach((item, i) => {
    let row = list.children[i];
    if (!row) {
      row = document.createElement('div');
      if (!firstPaint && !loop && !finale) {
        row.dataset.enter = '1';
        row.addEventListener('animationend', () => delete row.dataset.enter, { once: true });
      }
      list.appendChild(row);
    }
    // Рядок став поточним чи перестав ним бути — назві теж треба перевірити місце.
    const restyled = row._cls !== item.cls;
    // Фокус переходить на інший слот: запам'ятовуємо, де стояли назва, суми й ікс,
    // щоб звідти плавно довести їх на нові місця.
    const hadFocus = isFocus(row._cls), hasFocus = isFocus(item.cls);
    row.style.setProperty('--i', Math.min(i, 7));   // черга виїзду на фініші
    if (restyled && row._cls && hadFocus !== hasFocus && !firstPaint && !loop && !finale) {
      moved.push({ row, from: focusBoxes(row), lost: hadFocus });
    }
    if (restyled) { row.className = item.cls; row._cls = item.cls; }
    if (row._html !== item.html) {
      const gotResult = row._mark !== undefined && row._mark !== item.mark;
      row.innerHTML = item.html;
      row._html = item.html;
      changed.push(row);
      if (gotResult && !firstPaint) popMultipliers(row);
    } else if (restyled) changed.push(row);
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
  // після fitNames (він у тому ж кадрі розставляє назви) — рух зі старих місць
  if (moved.length) requestAnimationFrame(() => moved.forEach(glideFocus));
}

/* Перехід фокусу між слотами. Рядок поточного слота влаштований інакше (текст більший
   і від лівого краю, картинка — тлом), тож при зміні слота частини рядка не
   перескакують, а переїжджають: міряємо, де були, де стали, і ведемо звідти. */

const FOCUS_PARTS = ['.name', '.amt', '.mult'];
const isFocus = (cls) => { const c = (cls || '').split(' '); return c.includes('is-active') && !c.includes('b'); };

function focusBoxes(row) {
  const box = row.getBoundingClientRect();
  const k = box.width / row.offsetWidth || 1;      // трекер може бути зменшений
  return FOCUS_PARTS.map((sel) => {
    const node = row.querySelector(sel);
    if (!node) return null;
    const b = node.getBoundingClientRect();
    // розмір назви — за шрифтом самого тексту, решти — за висотою блока
    const text = sel === '.name' ? node.firstElementChild : null;
    const size = text ? parseFloat(getComputedStyle(text).fontSize) : b.height / k;
    return { x: (b.left - box.left) / k, y: (b.top - box.top) / k, size };
  });
}

function glideFocus({ row, from, lost }) {
  if (!row.isConnected) return;
  const to = focusBoxes(row);
  const timing = { duration: 520, easing: 'cubic-bezier(.16, 1, .3, 1)' };
  FOCUS_PARTS.forEach((sel, i) => {
    const a = from[i], b = to[i];
    if (!a || !b || !b.size) return;
    const dx = a.x - b.x, dy = a.y - b.y, scale = a.size / b.size;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.02) return;
    row.querySelector(sel).animate([
      { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
      { transformOrigin: '0 0', transform: 'translate(0, 0) scale(1)' },
    ], timing);
  });
  // слот вийшов із фокусу — його квадратна картинка проявляється на місці банера
  if (lost) {
    row.querySelector('.ico')?.animate(
      [{ opacity: 0, transform: 'scale(1.18)' }, { opacity: 1, transform: 'scale(1)' }],
      { duration: 460, easing: 'cubic-bezier(.16, 1, .3, 1)' },
    );
  }
}

function popMultipliers(row) {
  row.querySelectorAll('.mult').forEach((m) => m.animate?.(
    [{ transform: 'scale(1.45)', filter: 'brightness(1.6)' }, { transform: 'scale(1)', filter: 'brightness(1)' }],
    { duration: 560, easing: 'cubic-bezier(.34,1.56,.64,1)' },
  ));
}

// Назва не влазить. У поточному слоті їй спершу віддаємо всю ширину рядка (клас wide:
// ікс з'їжджає на другий рядок, до сум). Якщо місця однаково мало — зменшуємо шрифт,
// доки не влізе (але не дрібніше за 72 % і не менше 11 px), а зовсім довгій гасимо
// правий край. Нікуди не їде, тож початок назви не ховається під картинку слота.
function fitNames(scopes) {
  if (!scopes.length) return;
  requestAnimationFrame(() => {
    scopes.forEach((scope) => scope.querySelectorAll('.name').forEach((name) => {
      const span = name.firstElementChild;
      if (!span) return;
      const row = name.closest('.row');
      const solo = row && !row.classList.contains('b');
      span.style.fontSize = '';
      name.classList.remove('cut');
      if (solo) row.classList.remove('wide');
      let room = name.clientWidth;
      const width = span.offsetWidth;
      if (width - room <= 1) return;
      if (solo && row.classList.contains('is-active')) {
        row.classList.add('wide');
        room = name.clientWidth;
        if (width - room <= 1) return;
      }
      const base = parseFloat(getComputedStyle(span).fontSize);
      const k = Math.max(0.72, 11 / base, room / width);
      span.style.fontSize = (base * k).toFixed(2) + 'px';
      if (span.offsetWidth - room > 1) name.classList.add('cut');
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
  let timer = null, urgent = false, spin = 1, progress = null;

  if (active && dragon && endsAt > 0) {
    const left = (endsAt - db.now()) / 1000;
    if (left <= 0) active = false;
    else {
      const total = num(w.dragon_timer);
      timer = fmtClock(Math.ceil(left));
      urgent = left <= 10;
      spin = 4 * Math.min(1, left / 5);       // останні 5 секунд колесо гальмує
      if (total > 0) progress = Math.min(1, left / total);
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
    partner: '', timer, urgent, spin, progress, foot: true, count: 1, index: 0,
  };
}

function paintWheel() {
  if (!ready || swapping) return;
  const model = feed.current() || manualWheel();

  setVisible(el.wheel, !!model, 750);      // блоки їдуть по черзі, тому ховаємо із запасом
  setVisible(el.under, !!model && model.count > 1);
  if (!model) { wheelShown = null; return; }

  const prev = wheelShown;
  wheelShown = model;

  // Таймер щойно добіг нуля — спалах, і панель гасне сама, не чекаючи модерки.
  if (prev?.source === 'manual' && prev.timer != null && model.source === 'manual' && model.state === 'off' && S.wheel?.active === true) {
    pulse(el.wheel, 'boom', 700);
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
  const off = m.state === 'off';
  const has = (v) => v != null && v !== '' && v !== '—';
  el.wheel.dataset.state = m.state;
  el.wheel.dataset.source = m.source;
  el.wheel.classList.toggle('urgent', !!m.urgent);

  setText(el.wTitle, m.title);
  setText(el.wPartner, m.partner);
  setText(el.wSumK, m.sumLabel);
  // Те, що якраз виїжджає з кадру, не переписуємо: стара сума й таймер
  // мають доїхати зі своїми цифрами, а не з прочерком.
  if (off) setText(el.wOff, m.status);
  else {
    setText(el.wStatus, m.status);
    setText(el.wSumV, m.sum);
    setText(el.wDep, m.minDep);
    setText(el.wWin, m.winners);
    el.wDepBox.hidden = !has(m.minDep);
    el.wWinBox.hidden = !has(m.winners);
    el.wFoot.hidden = !m.foot;
  }
  el.wheel.classList.toggle('no-sub', !off && !has(m.minDep) && !has(m.winners) && !m.foot);

  el.wheel.classList.toggle('no-timer', m.timer == null);
  if (m.timer != null) {
    setText(el.wTimer, m.timer);
    el.wheel.classList.toggle('t-text', !/^\d/.test(m.timer));     // «идёт розыгрыш», а не цифри
  }
  // Шкала показує, скільки часу лишилось; без відомої тривалості її немає.
  el.wheel.classList.toggle('no-bar', m.progress == null);
  if (m.progress != null) el.wFill.style.setProperty('--p', (m.progress * 100).toFixed(1) + '%');

  // Риски під плашкою — лише коли є що гортати.
  el.wDots.hidden = m.count < 2;
  if (m.count >= 2) {
    if (el.wDots.children.length !== m.count) el.wDots.innerHTML = '<i></i>'.repeat(m.count);
    [...el.wDots.children].forEach((dot, i) => dot.classList.toggle('on', i === m.index));
  }

  const anim = el.wIco.getAnimations?.()[0];
  if (anim) anim.playbackRate = off ? 0 : (m.spin ?? 1);
}

// Довга сума зменшується рівно настільки, щоб влізти в чорний блок.
// Блок змінює ширину (з'являється таймер, приходить інший набір) — рахуємо знову.
function fitSum() {
  const node = el.wSumV;
  node.style.fontSize = '';
  const avail = el.wOn.clientWidth, need = node.scrollWidth;
  if (avail > 0 && need > avail) node.style.fontSize = Math.max(22, Math.floor(56 * avail / need)) + 'px';
}
new ResizeObserver(fitSum).observe(el.wOn);
new MutationObserver(fitSum).observe(el.wSumV, { childList: true, characterData: true, subtree: true });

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
  place(el.wrap, widget, num(widget.w) / TRACKER_W);
  place(el.finance, finance, num(finance.scale));
  // Прогноз тримається за правий край, тож довша чи коротша стрічка не лишає дірки справа.
  const predict = { ...DEFAULT_LAYOUT.predict, ...L.predict };
  el.predict.style.right = CANVAS.w - num(predict.r) + 'px';
  el.predict.style.top = num(predict.y) + 'px';
  el.predict.style.transform = `scale(${num(predict.scale) || 1})`;
}

/* ───────────────────────────── Прогноз ───────────────────────────── */

// «Сколько даст <слот>?» — одна стрічка. Поки прийом відкрито, ставки питаємо в бота
// чату раз на кілька секунд; після закриття вони вже лежать у базі (див. predict.js).
const PRED_SAMPLE = {            // щоб у редакторі позицій було що рухати
  sample: true, state: 'open', slot: 'The Dog House', cmd: 'даст',
  bets: [{ n: 'zloy_kot', v: 15000 }, { n: 'MaxWin777', v: 12500 }, { n: 'Sanya_Dep', v: 11750 }],
};
let predLive = [];               // ставки з бота для відкритого прийому
let predFor = null;              // since прийому, для якого вони зібрані
let predTimer = null;
let predShown = false;           // стрічка вже намальована — наступні зміни анімуємо
let predWidthAnim = null;

function currentPrediction() {
  const p = S.prediction && S.prediction.state ? S.prediction : null;
  return p || (LAYOUT_PREVIEW ? PRED_SAMPLE : null);
}

async function pollPredict() {
  const p = currentPrediction();
  if (!p || p.state !== 'open' || p.sample) return;
  try {
    const data = await fetchGuesses(S.predCfg, { cmd: p.cmd, since: p.since });
    if (currentPrediction()?.since !== p.since) return;     // поки чекали, прийом змінився
    predLive = data.guesses;
    predFor = p.since;
    drawPredict();
  } catch (e) { /* бот мовчить — лишаємо, що було; спробуємо за мить */ }
}

function paintPredict() {
  const p = currentPrediction();
  setVisible(el.predict, !!p, 320);
  clearInterval(predTimer);
  predTimer = null;
  if (!p) { predShown = false; return; }
  if (p.state === 'open' && !p.sample) {
    if (predFor !== p.since) { predLive = []; predFor = p.since; }
    pollPredict();
    predTimer = setInterval(pollPredict, 2500);
  }
  drawPredict();
}

function drawPredict() {
  const p = currentPrediction();
  if (!p) return;
  const before = predShown ? predSnap() : null;
  predShown = true;
  const open = p.state === 'open', done = p.state === 'done';
  const all = open && !p.sample ? (predFor === p.since ? predLive : []) : betsToGuesses(p.bets);
  const own = String(p.question || '').trim();          // своє питання замість «Сколько даст <слот>?»
  const slot = `<u>${esc(p.slot)}</u>`;
  const best = done ? rankGuesses(all, p.result)[0] : null;
  const last = all[all.length - 1];
  el.predict.dataset.state = p.state;

  el.pIco.hidden = !best;
  setText(el.pK, done ? (own ? `Итог — ${money(p.result)}` : `${p.slot} дал ${money(p.result)}`) : open ? 'Прогноз' : 'Прогноз · ставки приняты');
  setHTML(el.pTitle, done ? (best ? `Ближе всех —${`<u>${esc(best.name)}</u>`}` : 'Ставок не было') : own ? `<span class="p-own">${esc(own)}</span>` : `Сколько даст${slot}?`);
  setText(el.pChip, `!${cleanCmd(p.cmd)} число`);
  el.pChip.hidden = !open;

  // правий бік: лічильник і остання ставка, а в підсумку — ставка переможця й різниця
  const showN = done ? !!best : true;
  const showLast = done ? !!best : open && !!last;
  el.pSep.hidden = !showN;
  el.pN.hidden = !showN;
  el.pLast.hidden = !showLast;
  const count = String(all.length);
  if (done && best) {
    setText(el.pNK, 'Его ставка');
    setText(el.pNV, money(best.value));
    setText(el.pLastK, best.diff ? 'Разница' : 'Попал');
    setHTML(el.pLastV, `${best.diff ? money(best.diff) : 'точно в цель'}<i>из ${count} ${plural(all.length, 'ставки', 'ставок', 'ставок')}</i>`);
  } else {
    setText(el.pNK, 'Ставок');
    if (el.pNV.textContent !== count) {
      const grew = open && el.pNV.textContent !== '' && Number(count) > Number(el.pNV.textContent);
      el.pNV.textContent = count;
      if (grew) pulse(el.pN, 'bump', 700);
    }
    if (showLast) {
      setText(el.pLastK, 'Последняя');
      const html = `${esc(last.name)}<i>${money(last.value)}</i>`;
      if (el.pLastV._html !== html) { setHTML(el.pLastV, html); pulse(el.pLast, 'bump', 500); }
    }
  }
  predGlide(before);
}

/* Анімація змін стрічки. Правий край стоїть на місці, тож усе міряємо від нього:
   до зміни запам'ятовуємо ширину й місце кожної частини, після — плавно доводимо
   з того, що було, до того, що стало (ширина росте чи стискається вліво, частини
   з'їжджають на нові місця, нові проявляються, зайві згасають). */
const PRED_EASE = 'cubic-bezier(.16, 1, .3, 1)';
const predParts = () => [...el.predict.children].filter((c) => !c.hidden && !c.classList.contains('p-ghost'));

function predSnap() {
  const w = el.predict.offsetWidth;
  const parts = new Map();
  predParts().forEach((c) => parts.set(c, { pos: c.offsetLeft - w, top: c.offsetTop, w: c.offsetWidth, text: c.textContent }));
  return { w, parts, state: el.predict.dataset.state };
}

function predGlide(before) {
  if (!before || !el.predict.animate) return;
  if (predWidthAnim) { predWidthAnim.cancel(); predWidthAnim = null; el.predict.classList.remove('gliding'); }
  const w = el.predict.offsetWidth;
  const switched = before.state !== el.predict.dataset.state;
  const now = predParts();

  now.forEach((c) => {
    if (c === el.pIco) return;                       // корона падає своєю анімацією
    const old = before.parts.get(c);
    const dx = old ? old.pos - (c.offsetLeft - w) : 0;
    if (!old || (switched && old.text !== c.textContent)) {
      // нова частина або новий текст після зміни стану — проявляється знизу
      c.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 460, easing: PRED_EASE, delay: old ? 0 : 90, fill: 'backwards' });
    } else if (Math.abs(dx) > 0.5) {
      c.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 460, easing: PRED_EASE });
    }
  });

  // те, що зникло, згасає на старому місці, а не просто пропадає
  before.parts.forEach((old, c) => {
    if (now.includes(c) || c === el.pIco) return;
    const ghost = c.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.hidden = false;
    ghost.classList.add('p-ghost');
    ghost.style.right = -old.pos - old.w + 'px';
    ghost.style.top = old.top + 'px';
    el.predict.appendChild(ghost);
    const a = ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.9)' }],
      { duration: 220, easing: 'ease-out', fill: 'forwards' });
    a.onfinish = a.oncancel = () => ghost.remove();
  });

  if (Math.abs(w - before.w) > 0.5) {
    el.predict.classList.add('gliding');
    const a = el.predict.animate([{ width: before.w + 'px' }, { width: w + 'px' }], { duration: 460, easing: PRED_EASE });
    predWidthAnim = a;
    a.onfinish = () => { if (predWidthAnim === a) { predWidthAnim = null; el.predict.classList.remove('gliding'); } };
  }
}

// 1 ставки · 2 ставок… («из N …» — родительный падеж)
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}

/* ───────────────────── Фінанси й «розіграно» ───────────────────── */

// Один рядок: значок, підпис, цифра. Спершу гроші стрімера, за рискою — розігране.
const svg = (d, box = 12) => `<svg viewBox="0 0 ${box} ${box}" aria-hidden="true"><path d="${d}"/></svg>`;
const BAR = [
  { key: 'deposit', label: 'Депозит', icon: svg('M6 1v9M2 6.5 6 10.5l4-4') },
  { key: 'dodeposit', label: 'Додеп', icon: svg('M6 1.5v9M1.5 6h9') },
  { key: 'withdraw', label: 'Вывод', icon: svg('M6 11V2M2 5.5 6 1.5l4 4') },
  { key: 'stats', label: '', icon: svg('M4.5 11.5h15V20h-15zM3 7.5h18v4H3zM12 7.5V20M12 7.5C10.5 3 6 3.6 7 6s5 1.5 5 1.5zm0 0C13.5 3 18 3.6 17 6s-5 1.5-5 1.5z', 24) },
];
const MONTH_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];

const barNodes = new Map();
let barHide = null;

const finTrio = document.createElement('div');
finTrio.className = 'fin-trio';
el.finance.appendChild(finTrio);

function paintBar() {
  let fin = S.finance || {};
  const filled = (key) => fin[key] != null && fin[key] !== '';
  if (LAYOUT_PREVIEW && !BAR.some((b) => filled(b.key))) fin = { deposit: '10k $', dodeposit: '2k $', withdraw: '5k $' };
  const st = S.stats || {};
  const hasStats = st.current != null || st.prev != null || LAYOUT_PREVIEW;
  const items = BAR.filter((b) => (b.key === 'stats' ? hasStats : filled(b.key)));
  const keep = new Set(items.map((b) => b.key));

  // Кожен пункт живе окремо: новий виїжджає, зайвий зникає, змінений підстрибує.
  for (const [key, node] of barNodes) {
    if (keep.has(key)) continue;
    barNodes.delete(key);
    node.classList.add('out');
    setTimeout(() => node.remove(), 320);
  }
  items.forEach((b) => {
    let node = barNodes.get(b.key);
    const fresh = !node;
    if (fresh) {
      node = document.createElement('div');
      node.className = 'fin';
      node.dataset.k = b.key;
      node.innerHTML = `<i class="fin-i">${b.icon}</i><span class="fin-t"><span class="fin-k">${b.label}</span><b class="fin-v"></b></span>`;
      // Фінанси стоять у своїй групі фіксованої ширини, «разыграно» — одразу за нею,
      // тож воно не їздить, коли суми з'являються, зникають чи довшають.
      // Порядок завжди один, хоч би в якій черзі їх вписали в модерці.
      if (b.key === 'stats') el.finance.appendChild(node);
      else {
        const after = BAR.slice(BAR.indexOf(b) + 1).filter((x) => x.key !== 'stats').map((x) => barNodes.get(x.key)).find(Boolean);
        finTrio.insertBefore(node, after || null);
      }
      barNodes.set(b.key, node);
    }
    if (b.key === 'stats') { paintStats(node, st, fresh); return; }
    const value = String(fin[b.key]);
    if (!fresh && node._v !== value) pulse(node, 'bump', 750);
    node._v = value;
    setText(node.querySelector('.fin-v'), value);
  });

  clearTimeout(barHide);
  if (items.length) el.finance.hidden = false;
  else barHide = setTimeout(() => { el.finance.hidden = true; }, 340);
}

/* «Розіграно»: раз на пів хвилини показує то цей місяць, то минулий. */

let statsThisMonth = true;
let statsShown = null;        // число, яке зараз на екрані
let statsRaf = 0;

// Місяць бере з бази (модерка записує його, коли починає новий), інакше — з календаря.
function statsMonthName(back) {
  const saved = /^\d{4}-(\d{2})$/.exec(S.stats?.month || '');
  const month = saved ? Number(saved[1]) - 1 : new Date(db.now()).getMonth();
  return MONTH_IN[(month + 12 - back) % 12] || MONTH_IN[0];
}

function paintStats(node, d, fresh) {
  if (!num(d.prev)) statsThisMonth = true;      // минулого місяця немає — нема чого чергувати
  setText(node.querySelector('.fin-k'), 'Разыграно в ' + statsMonthName(statsThisMonth ? 0 : 1));
  const target = Math.round(num(statsThisMonth ? d.current : d.prev));
  const sameMonth = node._month === statsThisMonth;
  if (!fresh && sameMonth && statsShown != null && target > statsShown) pulse(node, 'bump', 750);
  showStatsNumber(node.querySelector('.fin-v'), target, !fresh && sameMonth);
  node._month = statsThisMonth;
}

// Сума зросла — цифри добігають до нової, а не перескакують.
function showStatsNumber(out, target, animate) {
  cancelAnimationFrame(statsRaf);
  const from = statsShown;
  if (!animate || from == null || from === target) {
    statsShown = target;
    setText(out, money(target));
    return;
  }
  const started = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - started) / 900);
    statsShown = Math.round(from + (target - from) * (1 - (1 - t) ** 3));
    setText(out, money(statsShown));
    if (t < 1) statsRaf = requestAnimationFrame(step);
  };
  statsRaf = requestAnimationFrame(step);
}

function flipStats() {
  const node = barNodes.get('stats');
  if (!node || !num(S.stats?.prev)) return;
  node.classList.add('flip');
  setTimeout(() => {
    statsThisMonth = !statsThisMonth;
    paintBar();
    node.classList.add('flip-in');
    node.classList.remove('flip');
    void node.offsetWidth;
    node.classList.remove('flip-in');
  }, 300);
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
    return { widget: rect(el.wrap), finance: rect(el.finance), predict: rect(el.predict) };
  };
}

applyLayout();
main().catch((e) => {
  // Немає мережі на старті OBS — пробуємо ще раз, а не висимо порожніми.
  console.error('[widget]', e);
  setTimeout(() => location.reload(), 10000);
});
