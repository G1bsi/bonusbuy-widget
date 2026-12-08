// Картинки зберігаються прямо в базі, тому кожен зайвий кілобайт OBS качає
// при кожному завантаженні віджета. Перед записом зменшуємо й перекодовуємо.

import { IMAGE_LIMITS } from './config.js';

export const isDataURL = (src) => typeof src === 'string' && src.startsWith('data:');
export const isVideoURL = (src) => /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(String(src || ''));

// Скільки приблизно байтів займає рядок у базі.
export const weight = (src) => (isDataURL(src) ? src.length : 0);

// Картинка, яку варто стиснути: у базі вона гальмує завантаження віджета.
export const isHeavy = (src) => weight(src) > IMAGE_LIMITS.heavyBytes;

export function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' МБ';
  if (n >= 1024) return Math.round(n / 1024) + ' КБ';
  return n + ' Б';
}

export const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Не удалось прочитать картинку'));
  img.src = src;
});

// Повертає data-URL не більший за maxSide по довшій стороні. Анімовані GIF і
// SVG не чіпаємо: перекодування вбило б анімацію або чіткість. Якщо після
// стиснення файл не став меншим — лишаємо оригінал.
export async function shrink(dataURL, maxSide, quality = 0.86) {
  if (!isDataURL(dataURL) || /^data:image\/(gif|svg)/i.test(dataURL)) return dataURL;
  const img = await loadImage(dataURL);
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  // WebP зберігає прозорість і важить у рази менше за PNG.
  let out = canvas.toDataURL('image/webp', quality);
  if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/png');
  return out.length < dataURL.length ? out : dataURL;
}

// Картинка з буфера обміну (Ctrl+V), якщо вона там є.
export function pastedImage(event) {
  for (const item of event.clipboardData?.items || []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  }
  return null;
}
