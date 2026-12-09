// Прогнози «Сколько даст <слот>?». Глядачі пишуть у чат «!даст 15000»,
// ставки збирає бот чату (чат Kick уміє читати тільки він) і віддає їх за
// адресою /api/guesses. Модерка і віджет лише питають їх звідти.
//
// У базі:
//   widgets/prediction      { state, slot, cmd, since, until, bets, result }
//     state  open   — прийом іде: ставки беремо в бота (вікно since…зараз)
//            closed — прийом закрито: ставки вже лежать у bets
//            done   — введено підсумок: показуємо, хто був найближче
//     since/until — за годинником бота, щоб не залежати від годинника ПК
//     bets  — [{ n: нік, v: число }] у порядку надходження
//   widgets/prediction_cfg  { bot, channel } — адреса сайту бота й канал Kick

import { DEMO } from './db.js';
import { num } from './util.js';

export const PRED_PATH = 'widgets/prediction';
export const PRED_CFG_PATH = 'widgets/prediction_cfg';
export const DEFAULT_CMD = 'даст';
export const MAX_BETS = 800;          // більше в базу не кладемо

// Команда — одне слово до 24 знаків: саме так її розбирає бот.
export const cleanCmd = (cmd) => String(cmd ?? '').trim().toLowerCase().replace(/^!+\s*/, '').split(/[\s!]+/)[0].slice(0, 24) || DEFAULT_CMD;
export const cleanBot = (url) => String(url ?? '').trim().replace(/\/+$/, '');
export const cleanChannel = (ch) => String(ch ?? '').trim().toLowerCase().replace(/^@/, '');

// Ставки з бота: { now, live, guesses: [{ name, value, ts }] }.
// Кидає помилку, якщо бот не налаштований або не відповідає.
export async function fetchGuesses(cfg, { cmd, since = 0, until = 0 } = {}) {
  if (DEMO) return demoGuesses({ since, until });
  const bot = cleanBot(cfg?.bot);
  if (!bot) throw new Error('Не задан адрес бота');
  const query = new URLSearchParams({ cmd: cleanCmd(cmd), since: String(Math.floor(num(since))) });
  const channel = cleanChannel(cfg?.channel);
  if (channel) query.set('channel', channel);
  if (until) query.set('until', String(Math.ceil(num(until))));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${bot}/api/guesses?${query}`, { cache: 'no-store', signal: ctrl.signal });
    if (res.status === 404) throw new Error('Бот не знает такой канал');
    if (!res.ok) throw new Error('Бот ответил ошибкой ' + res.status);
    const data = await res.json();
    return {
      now: num(data.now) || Date.now(),
      live: data.live !== false,
      guesses: (Array.isArray(data.guesses) ? data.guesses : [])
        .map((g) => ({ name: String(g.name ?? ''), value: num(g.value), ts: num(g.ts) }))
        .filter((g) => g.name),
    };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Бот не отвечает' : (e.message || 'Бот недоступен'));
  } finally {
    clearTimeout(timer);
  }
}

// bets із бази → той самий вигляд, що й у відповіді бота
export const betsToGuesses = (bets) =>
  (Array.isArray(bets) ? bets : Object.values(bets || {}))
    .filter((b) => b && b.n)
    .map((b, i) => ({ name: String(b.n), value: num(b.v), ts: i }));

export const guessesToBets = (guesses) =>
  guesses.slice(0, MAX_BETS).map((g) => ({ n: g.name, v: g.value }));

// Хто ближче до підсумку. За рівної різниці перемагає той, хто написав раніше.
export function rankGuesses(guesses, result) {
  const target = num(result);
  return guesses
    .map((g, i) => ({ ...g, diff: Math.abs(g.value - target), order: i }))
    .sort((a, b) => a.diff - b.diff || a.order - b.order);
}

/* ───────── Пісочниця: бота немає, ставки «пишуть» вигадані глядачі ───────── */

const DEMO_NAMES = [
  'zloy_kot', 'MaxWin777', 'babka_na_lave', 'Sanya_Dep', 'ne_tilt', 'KingOfBonus', 'tihiy_omut', 'xXFreeSpinXx',
  'mamin_luduk', 'Dodep_Petrovich', 'lucky_ded', 'SugarDaddy1000', 'skam_ili_net', 'vova_all_in', 'pelmen_v_shoke',
  'BonusHunterUA', 'kotleta_po_kievski', 'wild_na_5', 'okup_budet', 'Retrigger', 'dimon_x5000', 'chay_s_limonom',
  'NoBalanceNoCry', 'bigwin_or_bed', 'scatter_gde', 'tolik_minus', 'OlympusEnjoyer', 'prosto_glyazhu', 'zanos_plz', 'x100_ili_spat',
];

function demoGuesses({ since, until }) {
  const now = Date.now();
  const end = until ? Math.min(until, now) : now;
  const guesses = [];
  // новий «глядач» раз на ~1.3 с; числа залежать лише від since, тож список не скаче між опитуваннями
  let seed = Math.floor(num(since) / 1000) % 2147483647 || 1;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < DEMO_NAMES.length; i += 1) {
    const ts = num(since) + 900 + i * 1300 + Math.floor(rnd() * 500);
    const value = Math.round((800 + rnd() * rnd() * 60000) / 50) * 50;
    if (ts <= end) guesses.push({ name: DEMO_NAMES[i], value, ts });
  }
  return Promise.resolve({ now, live: true, guesses });
}
