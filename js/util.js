// Спільні дрібниці та вся арифметика трекера. Рахує один код і для стріму,
// і для модерки, тому цифри на екрані й у панелі не можуть розійтись.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Firebase віддає список то масивом, то об'єктом із числовими ключами.
export const toList = (v) => {
  if (v == null) return [];
  return (Array.isArray(v) ? v : Object.values(v)).filter((x) => x != null);
};

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/* ───────────────────────────── Формати ───────────────────────────── */

const NBSP = ' ';

// 1 234 567,5 — пробіли нерозривні, щоб сума не переносилась посеред числа.
export function money(n) {
  const v = Math.round(num(n) * 100) / 100;
  const [int, frac] = Math.abs(v).toString().split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return (v < 0 ? '−' : '') + grouped + (frac ? ',' + frac : '');
}

// 400к, 1.25кк — так суми пишуть у чаті, тож і на стрімі так само.
export function compact(n) {
  const v = num(n);
  if (!v) return '0';
  const abs = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (abs >= 1e6) return sign + parseFloat((abs / 1e6).toFixed(2)) + 'кк';
  if (abs >= 1e3) return sign + parseFloat((abs / 1e3).toFixed(1)) + 'к';
  return sign + parseFloat(abs.toFixed(2));
}

export const fmtX = (x) => num(x).toFixed(2) + 'x';

export function fmtTimer(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m ? `${m}м ${String(sec).padStart(2, '0')}с` : `${sec}с`;
}

// 75 → «1:15», 8107 → «2:15:07». Для таймера на плашці колеса.
export function fmtClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function fmtDate(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ───────────────────────────── DOM ───────────────────────────── */

// Пишемо в DOM лише коли значення справді інше: менше перемальовувань у OBS.
export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}
export function setHTML(el, html) {
  if (el && el._html !== html) { el.innerHTML = html; el._html = html; }
}

// Плавна поява і зникнення. Прихований елемент повністю виходить із потоку,
// щоб сусіди під ним піднялись на його місце.
export function setVisible(el, on, ms = 420) {
  if (!el || el._on === on) return;
  el._on = on;
  clearTimeout(el._hideTimer);
  if (on) {
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('is-in');
  } else {
    el.classList.remove('is-in');
    el._hideTimer = setTimeout(() => { el.hidden = true; }, ms);
  }
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  return wrapped;
}

// Не частіше ніж раз на ms, але останній виклик виконується завжди —
// інакше шар на стрімі зупинявся б не там, де його відпустили.
export function throttle(fn, ms) {
  let last = 0, timer = null, pending = null;
  return (...args) => {
    const now = Date.now();
    pending = args;
    if (now - last >= ms) { last = now; fn(...args); pending = null; return; }
    clearTimeout(timer);
    timer = setTimeout(() => { last = Date.now(); if (pending) fn(...pending); pending = null; }, ms - (now - last));
  };
}

/* ───────────────────────────── Іконки ───────────────────────────── */

// Назва слота — це ключ у базі, а Firebase не дозволяє в ключах . # $ / [ ]
const BAD_KEY = /[.#$/[\]%]/g;
export const iconKey = (name) =>
  String(name || '').trim().replace(BAD_KEY, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export const iconName = (key) => {
  try { return decodeURIComponent(key); } catch { return key; }
};

// Пошук іконки без урахування регістру: «sweet bonanza» знайде «Sweet Bonanza».
export function iconFinder(icons) {
  const map = new Map();
  Object.entries(icons || {}).forEach(([key, src]) => {
    if (typeof src === 'string' && src) map.set(iconName(key).trim().toLowerCase(), src);
  });
  return (name) => map.get(String(name || '').trim().toLowerCase());
}

export const initials = (name) => (String(name || '').trim().slice(0, 2) || '?');

/* ───────────────────────────── Бонусбай ───────────────────────────── */

export function calcSolo({ slots, activeIndex = 0, mode = 'hunt', startBalance, currency = '$' }) {
  let totalBuy = 0, totalWin = 0, opened = 0, restBuy = 0, openedBuy = 0, openedWin = 0, maxX = 0;

  slots.forEach((s, i) => {
    const buy = num(s.buy), win = num(s.win);
    totalBuy += buy;
    totalWin += win;
    // У ханті бонуска відкрита, коли в неї вже є виграш. У грі — ще й усі,
    // що лишились позаду поточної (нульовий виграш теж результат).
    const isOpened = mode === 'hunt' ? win > 0 : (win > 0 || i < activeIndex);
    if (isOpened) { opened++; openedBuy += buy; openedWin += win; } else restBuy += buy;
    if (buy > 0 && win > 0) maxX = Math.max(maxX, win / buy);
  });

  const deposit = num(startBalance);
  let third;
  if (mode === 'hunt') {
    // Який середній ікс потрібен на рештi бонусок, щоб відбити депозит.
    if (!slots.length || !deposit) third = { label: 'НУЖЕН X', value: '—' };
    else if (openedWin >= deposit) third = { label: 'НУЖЕН X', value: 'ОКУП', tone: 'win' };
    else if (!restBuy) third = { label: 'НУЖЕН X', value: 'НЕ ОКУП', tone: 'loss' };
    else third = { label: 'НУЖЕН X', value: fmtX((deposit - openedWin) / restBuy) };
  } else if (mode === 'bonusbuy') {
    third = { label: 'ВЫИГРЫШ', value: slots.length ? `${compact(openedWin)} ${currency}` : '—' };
  } else {
    const ok = totalWin >= totalBuy;
    third = !slots.length || !totalBuy
      ? { label: 'ИТОГ', value: '—' }
      : { label: 'ИТОГ', value: ok ? 'ОКУП' : 'НЕ ОКУП', tone: ok ? 'win' : 'loss' };
  }

  const focus = mode === 'hunt' && slots.length ? slots.length - 1 : activeIndex;

  const rows = slots.map((s, i) => {
    const buy = num(s.buy), win = num(s.win);
    let xText = '—', tone = 'pending';
    if (win > 0 && buy > 0) { xText = fmtX(win / buy); tone = win / buy >= 1 ? 'win' : 'loss'; }
    else if (win === 0 && i < activeIndex) { xText = fmtX(0); tone = 'loss'; }
    return {
      name: s.name || '', buy, win, currency: s.currency || '$', xText, tone,
      crown: mode === 'finish' && maxX > 0 && buy > 0 && win > 0 && win / buy === maxX,
      active: i === focus && mode !== 'finish',
    };
  });

  return {
    mode, rows, focus, opened, total: slots.length, totalBuy, totalWin, deposit,
    stats: [
      deposit > 0
        ? { label: 'СТАРТ', value: `${compact(deposit)} ${currency}` }
        : { label: 'ЗАКУП', value: `${compact(totalBuy)} ${currency}` },
      third,
      { label: 'СРЕДНИЙ X', value: fmtX(openedBuy > 0 ? openedWin / openedBuy : 0) },
    ],
  };
}

/* ───────────────────────────── Битва ───────────────────────────── */

const EMPTY_SIDE = () => ({ name: '', buy: 0, win: 0 });

// Раунди старого формату ({p1, p2}) читаємо так само, як нові ({p: [...]}).
export function battleShape(b) {
  b = b || {};
  const players = toList(b.players);
  if (!players.length) players.push(b.p1_name || 'Игрок 1', b.p2_name || 'Игрок 2');
  const rounds = toList(b.rounds).map((r) => {
    const sides = r.p ? toList(r.p) : [r.p1 || EMPTY_SIDE(), r.p2 || EMPTY_SIDE()];
    return { p: players.map((_, i) => ({ ...EMPTY_SIDE(), ...(sides[i] || {}) })) };
  });
  return {
    players, rounds,
    activeIndex: num(b.active_index),
    mode: b.display_mode || 'hunt',
    currency: b.currency || '₽',
    startBalance: num(b.start_balance),
    bonusX: b.bonus_x_enabled === true,
  };
}

export function calcBattle(raw) {
  const b = battleShape(raw);
  const { players, rounds, activeIndex, mode, bonusX } = b;
  const xOf = (p) => (num(p.buy) > 0 ? num(p.win) / num(p.buy) : 0);
  const isOpened = (r, i) => i < activeIndex || r.p.some((p) => num(p.win) > 0);

  // Найкращий ікс за всю битву — за нього дають бонусне очко.
  const best = { x: 0, round: -1, player: -1 };
  rounds.forEach((r, ri) => r.p.forEach((p, pi) => {
    if (num(p.buy) > 0 && num(p.win) > 0 && xOf(p) > best.x) Object.assign(best, { x: xOf(p), round: ri, player: pi });
  }));

  const stat = players.map(() => ({ buy: 0, win: 0, score: 0 }));
  let allBuy = 0, allWin = 0, opened = 0;
  rounds.forEach((r, ri) => {
    if (!isOpened(r, ri)) return;
    opened++;
    const xs = r.p.map(xOf);
    const top = Math.max(0, ...xs);
    r.p.forEach((p, pi) => {
      stat[pi].buy += num(p.buy);
      stat[pi].win += num(p.win);
      allBuy += num(p.buy);
      allWin += num(p.win);
      if (top > 0 && xs[pi] === top) stat[pi].score++;
    });
  });
  // Найкращий ікс завжди з уже зіграного раунду (виграш > 0), тож очко рахуємо
  // одразу. Стара версія не давала його, якщо найкращим був останній раунд.
  if (bonusX && best.player >= 0) stat[best.player].score++;

  const topScore = Math.max(0, ...stat.map((s) => s.score));
  const focus = mode === 'hunt' && rounds.length ? rounds.length - 1 : activeIndex;

  return {
    ...b, focus, opened, total: rounds.length, allBuy, allWin,
    avgX: allBuy > 0 ? allWin / allBuy : 0,
    playerStats: players.map((name, i) => ({
      name,
      win: stat[i].win,
      avgX: stat[i].buy > 0 ? stat[i].win / stat[i].buy : 0,
      score: stat[i].score,
      leader: mode === 'finish' && topScore > 0 && stat[i].score === topScore,
    })),
    rows: rounds.map((r, ri) => {
      const scored = isOpened(r, ri);
      const top = Math.max(0, ...r.p.map(xOf));
      return {
        active: ri === focus && mode !== 'finish',
        sides: r.p.map((p, pi) => {
          const win = num(p.win), x = xOf(p);
          return {
            name: p.name || 'Слот', buy: num(p.buy), win,
            xText: win > 0 ? fmtX(x) : scored ? fmtX(0) : '—',
            tone: win > 0 && x >= 1 ? 'win' : scored ? 'loss' : 'pending',
            winner: scored && top > 0 && x === top,
            best: bonusX && mode === 'finish' && best.x > 0 && ri === best.round && pi === best.player,
          };
        }),
      };
    }),
  };
}
