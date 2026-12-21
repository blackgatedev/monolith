// While Monolith isn't the focused window, nothing decorative needs to move: CSS animations pause via
// html[data-blurred] (app.css) and canvas loops check appActive(). Keeps the GPU idle in the background.
export const appActive = () => !document.hidden && document.hasFocus();

let installed = false;
export function installAppFocus() {
  if (installed) return;
  installed = true;
  const sync = () => document.documentElement.toggleAttribute('data-blurred', !appActive());
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
}
