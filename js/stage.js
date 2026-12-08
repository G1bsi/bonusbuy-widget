// «Сцена» для редакторів шарів і позицій: кадр 16:9, у якому крутиться
// справжній віджет у зменшеному масштабі. Модератор бачить рівно те, що
// буде на стрімі, а не умовні прямокутники.

import { DEMO } from './db.js';
import { CANVAS, DEFAULT_STAGE_BG } from './config.js';

const BG_KEY = 'bbw-stage-bg';

export const getStageBg = () => localStorage.getItem(BG_KEY) ?? DEFAULT_STAGE_BG;

export function setStageBg(url) {
  localStorage.setItem(BG_KEY, url);
  document.querySelectorAll('.stage').forEach(paintBg);
}

function paintBg(stage) {
  const url = getStageBg();
  stage.style.backgroundImage = url ? `url("${url.replace(/"/g, '%22')}")` : '';
}

export function mountStage(stage, query, onResize) {
  paintBg(stage);
  const frame = document.createElement('iframe');
  frame.className = 'stage-frame';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.src = `widget.html?${query}${DEMO ? '&demo=1' : ''}`;
  stage.prepend(frame);

  let scale = 1;
  const fit = () => {
    scale = (stage.clientWidth || 1) / CANVAS.w;
    frame.style.transform = `scale(${scale})`;
    onResize?.(scale);
  };
  const observer = new ResizeObserver(fit);
  observer.observe(stage);
  fit();

  return {
    scale: () => scale,
    // Вікно віджета: через нього редактор позицій керує прев'ю напряму.
    win() { try { return frame.contentWindow; } catch { return null; } },
    unmount() { observer.disconnect(); frame.remove(); },
  };
}
