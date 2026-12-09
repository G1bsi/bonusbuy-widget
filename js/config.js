// Налаштування проєкту. Усе, що може знадобитись змінити руками, лежить тут.

// Ключі Firebase не секретні: доступ до бази обмежують правила бази, а не ключ.
export const FIREBASE = {
  apiKey: 'AIzaSyC3WVO3p4EwDec5J2PEooIoAkHxIfw6R8w',
  authDomain: 'bonusbyra.firebaseapp.com',
  databaseURL: 'https://bonusbyra-default-rtdb.europe-west1.firebasedatabase.app/',
  projectId: 'bonusbyra',
  storageBucket: 'bonusbyra.firebasestorage.app',
  messagingSenderId: '873732272758',
  appId: '1:873732272758:web:b71eb5ac35ea6b6bc26557',
};

// Обліковий запис модерки: у формі входу питаємо тільки пароль.
export const MOD_EMAIL = 'kostezezanos@gmail.com';

export const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';

// Сцена OBS і «рідна» ширина трекера, від якої рахується масштаб.
export const CANVAS = { w: 1920, h: 1080 };
export const TRACKER_W = 580;

export const DEFAULT_LAYOUT = {
  widget: { x: 0, y: 0, w: 580 },
  finance: { x: 710, y: 900, scale: 1 },
  stats: { x: 139, y: 954, scale: 1.32 },
  // прогноз стоїть від правого краю: r — де його правий бік, а росте він уліво
  predict: { r: 1896, y: 24, scale: 1 },
};

// Підказки назв у полі «слот». До них додаються всі назви, для яких є іконка.
export const SLOT_NAMES = [
  'Gates of Olympus', 'Gates of Olympus 1000', 'Sweet Bonanza', 'Sweet Bonanza 1000',
  'Sugar Rush', 'Sugar Rush 1000', 'Zeus vs Hades', 'Wanted Dead or a Wild',
  'RIP City', 'Mental', 'San Quentin', 'The Dog House', 'Big Bass Bonanza',
  'Fruit Party', 'Starlight Princess', 'Le Bandit', 'Chaos Crew 2', 'Hand of Anubis',
];

// Скриншот стріму, на якому в редакторах видно, куди що лягає.
// Модератор може замінити його своїм посиланням у вкладці «Позиции».
export const DEFAULT_STAGE_BG = 'https://github.com/G1bsi/DORNOD/blob/main/test%20(2).png?raw=true';

export const CURRENCIES =['$', '₽', '€', '₴'];

// Картинки стискаємо перед записом у базу, щоб OBS не тягнув мегабайти.
export const IMAGE_LIMITS = {
  layerMaxSide: 1280,   // шари на стрімі
  iconMaxSide: 160,     // іконки слотів
  heavyBytes: 300 * 1024,
};
