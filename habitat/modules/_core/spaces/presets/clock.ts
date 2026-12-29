import { defineWidget } from 'ca:host';

// The clock widget: plain DOM, a one-second tick, cleanup on unmount.
// (Carried by the spaces module as an empty-canvas preset; the same
// source seeds the starter space from the backend.)
export default defineWidget({
  title: 'Clock',
  mount(el, ctx) {
    const line = document.createElement('div');
    line.style.cssText = 'font-size:28px;font-weight:600;color:var(--color-ice)';
    const sub = document.createElement('div');
    sub.style.cssText = 'color:var(--color-text-secondary);font-size:12px';
    el.append(line, sub);
    const tick = () => {
      const now = new Date();
      line.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      sub.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  },
});
