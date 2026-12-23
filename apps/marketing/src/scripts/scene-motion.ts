// Scroll motion for the homepage illustrations. Small parts move (one dot in
// the hero; waves, dots and bars in the closing scene; the code-drawn parts of
// the section drawings). The horses stay still.
// With reduced motion, or without this script, the drawings rest as built.
import { closingState, heroDot } from "./scene";

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const set = (el: Element | null, name: string, value: string | number) => el?.setAttribute(name, String(value));

const heroDotEl = document.querySelector("[data-hero-dot]");
const hero = heroDotEl?.closest("section") ?? null;
const closing = document.querySelector<SVGSVGElement>("[data-closing-art]");
const waves = closing ? [...closing.querySelectorAll("[data-wave]")] : [];
const bars = closing ? [...closing.querySelectorAll("[data-bar]")] : [];
const waveDots = closing ? [...closing.querySelectorAll("[data-wave-dot]")] : [];
const arcDots = closing ? [...closing.querySelectorAll("[data-arc-dot]")] : [];
const sceneArts = [...document.querySelectorAll<HTMLElement>("[data-scene]")].filter((el) => el.querySelector("svg"));

function draw() {
  if (reduced.matches) return;
  if (heroDotEl && hero) {
    const [x, y] = heroDot(clamp(window.scrollY / (hero.offsetHeight * 0.9), 0, 1));
    set(heroDotEl, "cx", x.toFixed(1));
    set(heroDotEl, "cy", y.toFixed(1));
  }
  for (const art of sceneArts) {
    const rect = art.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
    // 0 as the drawing enters the viewport, 1 by the time it nears the middle.
    const q = clamp(((window.innerHeight - rect.top) / (window.innerHeight + rect.height) - 0.15) / 0.45, 0, 1);
    art.style.setProperty("--p", (q * q * (3 - 2 * q)).toFixed(3));
  }
  if (closing) {
    const rect = closing.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return;
    const state = closingState(clamp((window.innerHeight - rect.top) / (window.innerHeight + rect.height), 0, 1));
    waves.forEach((el) => set(el, "d", state.waves[Number(el.getAttribute("data-wave"))]));
    bars.forEach((el, i) => set(el, "d", state.bars[i]));
    waveDots.forEach((el, i) => { set(el, "cx", state.dots[i][0].toFixed(1)); set(el, "cy", state.dots[i][1].toFixed(1)); });
    arcDots.forEach((el, i) => { set(el, "cx", state.arcDots[i][0].toFixed(1)); set(el, "cy", state.arcDots[i][1].toFixed(1)); });
  }
}

let queued = false;
const schedule = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; draw(); });
};

window.addEventListener("scroll", schedule, { passive: true });
window.addEventListener("resize", schedule);
draw();
