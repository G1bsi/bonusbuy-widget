// Автопідхоплення коліс і розіграшів із сайту.
//
// Поки на сайті йде набір, панель колеса на стрімі заповнюється сама з
// публічного API. Набір скінчився — джерело замовкає, і панеллю знову керує
// модерка. Налаштовується лише адресою джерела в OBS:
//   ?api=https://api.example.com   адреса API (тільки https)
//   ?feed=0                        вимкнути автопідхоплення
//   ?poll=5                        як часто питати, секунди

import { money, num, fmtTimer } from './util.js';

const SHOW_MS = 8000;      // скільки тримаємо на екрані один набір
const IDLE_MS = 10000;     // як часто питаємо, коли нічого не йде

export function createFeed({ api, pollSeconds = 5, now = Date.now, onChange = () => {} }) {
  const base = String(api || '').replace(/\/+$/, '');
  const pollMs = Math.max(3, num(pollSeconds) || 5) * 1000;
  let list = [];
  let index = 0;
  let lastSwitch = 0;
  let timer = null;

  const json = (path) => fetch(base + path, { cache: 'no-store' }).then((r) => r.json());

  async function ask() {
    let delay = IDLE_MS;
    try {
      const [raffle, giveaway] = await Promise.all([json('/public/raffle'), json('/public/giveaway')]);
      // Колеса вперед і за терміновістю: першим показуємо те, що закриється
      // раніше. Розіграші без дедлайну йдуть слідом.
      const wheels = (raffle?.live || [])
        .map((r) => ({ ...r, kind: 'wheel' }))
        .sort((a, b) => new Date(a.closesAt || 0) - new Date(b.closesAt || 0));
      const giveaways = (giveaway?.live || [])
        .filter((g) => !g.finished)
        .map((g) => ({ ...g, kind: 'giveaway' }));
      replace(wheels.concat(giveaways));
      if (list.length) delay = pollMs;
    } catch {
      // Сайт недоступний — мовчимо і пробуємо пізніше. Показане лишається.
    }
    clearTimeout(timer);
    timer = setTimeout(ask, delay + Math.random() * 500);
  }

  // Оновлюємо список так, щоб показаний набір лишався показаним, навіть якщо
  // сусіди змінились. Інакше кожне опитування скидало б карусель на початок.
  function replace(next) {
    const shown = list[index];
    list = next;
    const keep = shown ? next.findIndex((n) => n.kind === shown.kind && n.id === shown.id) : -1;
    if (keep >= 0) index = keep;
    else { index = 0; lastSwitch = now(); }
    onChange();
  }

  if (base) ask();

  return {
    count: () => list.length,
    index: () => index,
    // Раз на секунду: чи час показати наступний набір.
    rotate() {
      if (list.length < 2 || now() - lastSwitch < SHOW_MS) return;
      lastSwitch = now();
      index = (index + 1) % list.length;
    },
    current() {
      if (!list.length) return null;
      if (index >= list.length) index = 0;
      return describe(list[index], now(), list.length, index);
    },
  };
}

// Перетворює запис API на те, що вміє малювати панель колеса.
function describe(item, nowMs, count, index) {
  const isWheel = item.kind === 'wheel';
  const audience = item.audience || {};
  const endsAt = item.closesAt ? new Date(item.closesAt).getTime() : null;
  const closed = endsAt != null && endsAt <= nowMs;

  let sum;
  if (isWheel) {
    const total = item.total != null ? num(item.total) : num(item.perWinner) * num(item.winners);
    sum = `${money(total)} ${item.currency || ''}`.trim();
  } else {
    const n = num(item.winnersCount) || 1;
    const prize = item.prizeKind === 'balance'
      ? `${money(item.amount)} ${item.currency || ''}`.trim()
      : (item.prizeText || 'приз');
    sum = (n > 1 ? `${n} × ` : '') + prize;
  }

  const minDep = num(isWheel ? audience.minDeposit : item.minDeposit);

  return {
    key: `${item.kind}:${item.id}`,
    source: 'feed',
    state: closed ? 'closed' : 'active',
    title: isWheel ? 'КОЛЕСО' : 'РОЗЫГРЫШ',
    status: closed ? 'НАБОР ЗАКРЫТ' : 'АКТИВНО',
    sumLabel: isWheel ? 'СУММА КОЛЕСА' : item.prizeKind === 'balance' ? 'СУММА РОЗЫГРЫША' : 'ПРИЗ',
    sum,
    minDep: minDep > 0 ? `${money(minDep)} $` : '—',
    winners: String(isWheel ? num(item.winners) || '—' : num(item.winnersCount) || 1),
    partner: (isWheel ? audience.operatorName || audience.depositOperatorName : item.operatorName) || '',
    // Час вийшов, а набір ще в ефірі — значить, іде сам розіграш.
    timer: endsAt == null ? null : closed ? 'идёт розыгрыш' : fmtTimer((endsAt - nowMs) / 1000),
    urgent: false,
    foot: false,
    count,
    index,
  };
}
