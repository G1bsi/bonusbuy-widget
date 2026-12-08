// Єдина точка доступу до даних. Віджет і модерка не знають, що під ними:
// справжній Firebase чи тестова «пісочниця» (?demo=1), яка живе в браузері
// й синхронізується між вкладками. Обидві реалізації мають однаковий набір
// методів, тому решта коду однакова для бойового і тестового режиму.

import { FIREBASE, FIREBASE_SDK, MOD_EMAIL } from './config.js';

export const DEMO = new URLSearchParams(location.search).has('demo');

// Firebase не приймає undefined, а порожні об'єкти вважає відсутніми.
const clean = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

export function connect({ auth = false } = {}) {
  return DEMO ? connectDemo() : connectFirebase(auth);
}

/* ───────────────────────────── Firebase ───────────────────────────── */

async function connectFirebase(withAuth) {
  const [{ initializeApp }, d] = await Promise.all([
    import(FIREBASE_SDK + 'firebase-app.js'),
    import(FIREBASE_SDK + 'firebase-database.js'),
  ]);
  const app = initializeApp(FIREBASE);
  const rdb = d.getDatabase(app);
  const R = (path) => (path ? d.ref(rdb, path) : d.ref(rdb));

  // Годинники в OBS і в модератора можуть розходитись на секунди, а таймер
  // колеса рахується від мітки часу. Тому всі беруть час сервера.
  let offset = 0;
  d.onValue(R('.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });

  const api = {
    demo: false,
    on(path, cb, { last } = {}) {
      const q = last ? d.query(R(path), d.limitToLast(last)) : R(path);
      return d.onValue(q, (s) => cb(s.val()), (e) => console.warn('[db] ' + path, e.message));
    },
    get: (path) => d.get(R(path)).then((s) => s.val()),
    set: (path, value) => d.set(R(path), clean(value)),
    update: (path, patch) => d.update(R(path), clean(patch)),
    remove: (path) => d.remove(R(path)),
    push(path, value) {
      const ref = d.push(R(path));
      return d.set(ref, clean(value)).then(() => ref.key);
    },
    now: () => Date.now() + offset,
    onConnection: (cb) => d.onValue(R('.info/connected'), (s) => cb(!!s.val())),
  };

  if (withAuth) {
    const a = await import(FIREBASE_SDK + 'firebase-auth.js');
    const au = a.getAuth(app);
    api.onAuth = (cb) => a.onAuthStateChanged(au, (user) => cb(!!user));
    api.signIn = (password) => a.signInWithEmailAndPassword(au, MOD_EMAIL, password);
    api.signOut = () => a.signOut(au);
  }
  return api;
}

/* ───────────────────────────── Пісочниця ───────────────────────────── */

const DEMO_KEY = 'bbw-demo';

function demoSeed() {
  return {
    global_mode: 'solo',
    main_widget_visible: true,
    display_mode: 'bonusbuy',
    active_index: 3,
    start_balance: 5000,
    start_balance_currency: '$',
    slots: [
      { name: 'Gates of Olympus 1000', buy: 400, win: 1280, currency: '$' },
      { name: 'Sweet Bonanza', buy: 200, win: 90, currency: '$' },
      { name: 'Wanted Dead or a Wild', buy: 500, win: 2450, currency: '$' },
      { name: 'Zeus vs Hades — Gods of War', buy: 300, win: 0, currency: '$' },
      { name: 'Sugar Rush 1000', buy: 400, win: 0, currency: '$' },
      { name: 'RIP City', buy: 250, win: 0, currency: '$' },
      { name: 'Mental', buy: 300, win: 0, currency: '$' },
    ],
    battle: {
      players: ['Костя', 'Чат'],
      currency: '$',
      start_balance: 2000,
      display_mode: 'bonusbuy',
      active_index: 1,
      bonus_x_enabled: true,
      rounds: [
        { p: [{ name: 'Sweet Bonanza', buy: 200, win: 640 }, { name: 'Sugar Rush', buy: 200, win: 120 }] },
        { p: [{ name: 'Mental', buy: 300, win: 0 }, { name: 'RIP City', buy: 300, win: 0 }] },
      ],
    },
    wheel: { enabled: true, active: true, mode: 'lootrun', amount: 300, winners: 10, min_dep: 20, dragon_timer: 180 },
    widgets: {
      finance: { deposit: '5k $', withdraw: '1.2k $' },
      stats: { current: 253900, prev: 700400 },
    },
  };
}

function connectDemo() {
  let state;
  const subs = new Set();
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(DEMO_KEY) : null;

  const load = () => {
    try { state = JSON.parse(localStorage.getItem(DEMO_KEY)); } catch { state = null; }
    if (!state || typeof state !== 'object') {
      state = demoSeed();
      localStorage.setItem(DEMO_KEY, JSON.stringify(state));
    }
  };
  load();

  const parts = (path) => String(path || '').split('/').filter(Boolean);

  const getAt = (path) => {
    let node = state;
    for (const key of parts(path)) {
      if (node == null || typeof node !== 'object') return null;
      node = node[key];
    }
    return node === undefined ? null : node;
  };

  // Як і в Firebase: null та порожні вузли з дерева зникають.
  const prune = (node) => {
    if (node == null || typeof node !== 'object') return node;
    // З кінця, щоб видалення з масиву не зсувало ще не пройдені елементи.
    for (const key of Object.keys(node).reverse()) {
      const child = prune(node[key]);
      const empty = child == null || (typeof child === 'object' && !Object.keys(child).length);
      if (empty) { if (Array.isArray(node)) node.splice(Number(key), 1); else delete node[key]; }
    }
    return node;
  };

  const setAt = (path, value) => {
    const keys = parts(path);
    if (!keys.length) { state = value || {}; return; }
    let node = state;
    keys.slice(0, -1).forEach((key) => {
      if (node[key] == null || typeof node[key] !== 'object') node[key] = {};
      node = node[key];
    });
    node[keys[keys.length - 1]] = value;
  };

  const emit = () => {
    subs.forEach((s) => {
      let value = getAt(s.path);
      if (s.last && value && typeof value === 'object') {
        value = Object.fromEntries(Object.entries(value).slice(-s.last));
      }
      const json = JSON.stringify(value);
      if (json === s.json) return;
      s.json = json;
      s.cb(JSON.parse(json));
    });
  };

  const commit = () => {
    prune(state);
    localStorage.setItem(DEMO_KEY, JSON.stringify(state));
    channel?.postMessage(1);
    emit();
    return Promise.resolve();
  };

  const reload = () => { load(); emit(); };
  if (channel) channel.onmessage = reload;
  window.addEventListener('storage', (e) => { if (e.key === DEMO_KEY) reload(); });

  return Promise.resolve({
    demo: true,
    on(path, cb, { last } = {}) {
      const sub = { path, cb, last, json: undefined };
      subs.add(sub);
      queueMicrotask(() => { if (subs.has(sub)) emit(); });
      return () => subs.delete(sub);
    },
    get: (path) => Promise.resolve(clean(getAt(path))),
    set(path, value) { setAt(path, clean(value)); return commit(); },
    update(path, patch) {
      Object.entries(clean(patch)).forEach(([key, value]) => setAt(`${path || ''}/${key}`, value));
      return commit();
    },
    remove(path) { setAt(path, null); return commit(); },
    push(path, value) {
      const key = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      setAt(`${path}/${key}`, clean(value));
      return commit().then(() => key);
    },
    now: () => Date.now(),
    onConnection: (cb) => cb(true),
    onAuth: (cb) => cb(true),
    signIn: () => Promise.resolve(),
    signOut() { localStorage.removeItem(DEMO_KEY); location.reload(); return Promise.resolve(); },
  });
}
