// Дрібні елементи інтерфейсу модерки: сповіщення, підтвердження, перемикачі.

import { $ } from './util.js';

export function toast(text, kind = '') {
  const node = document.createElement('div');
  node.className = 'toast ' + kind;
  node.textContent = text;
  $('#toasts').appendChild(node);
  setTimeout(() => node.classList.add('out'), kind === 'err' ? 4200 : 1900);
  setTimeout(() => node.remove(), kind === 'err' ? 4500 : 2200);
}

// Помилку запису показуємо, а не ковтаємо: модератор має знати, що не збереглось.
export const guard = (promise, okText) =>
  Promise.resolve(promise).then(
    (v) => { if (okText) toast(okText); return v; },
    (e) => { toast('Не сохранилось: ' + (e?.message || e), 'err'); throw e; },
  );

// Власне вікно замість confirm(): не блокує сторінку і виглядає як решта панелі.
export function confirmBox({ title, text = '', ok = 'Да', danger = false }) {
  const dialog = $('#confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  const okBtn = $('#confirm-ok');
  okBtn.textContent = ok;
  okBtn.className = 'btn grow ' + (danger ? 'danger' : 'primary');
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

// Група кнопок «один із кількох». onPick викликається лише від кліку людини.
export function segment(root, onPick) {
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-v]');
    if (btn && root.contains(btn)) onPick(btn.dataset.v);
  });
  return (value) => root.querySelectorAll('button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === String(value)));
}

// Значення з бази не перетирає поле, у якому людина зараз друкує.
export function syncInput(input, value) {
  if (!input || document.activeElement === input) return;
  const next = value == null ? '' : String(value);
  if (input.value !== next) input.value = next;
}
export function syncCheck(input, value) {
  if (input && input.checked !== !!value) input.checked = !!value;
}

// Порожнє поле — це «не задано», а не нуль.
export const numOrNull = (input) => {
  const raw = String(input.value).trim().replace(',', '.');
  if (raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

export function fillSelect(select, options) {
  select.innerHTML = options.map((o) => `<option value="${o}">${o}</option>`).join('');
}
