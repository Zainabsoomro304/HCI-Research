/**
 * How a simulated person moves, clicks, types, scrolls and reads. Everything goes through Playwright's real input
 * devices (mouse, wheel, keyboard), so the page receives the same events a person's browser would send.
 */
import type { Locator, Page } from "@playwright/test";
import type { Persona } from "../personas";
import { Rng, clamp } from "./rng";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/** QWERTY neighbours for plausible typos. */
const NEIGHBOURS: Record<string, string> = {
  a: "sqz", b: "vgn", c: "xdv", d: "sfe", e: "wrd", f: "dgr", g: "fht", h: "gjy", i: "uok", j: "hku", k: "jli", l: "ko",
  m: "nj", n: "bmh", o: "ipl", p: "o", q: "wa", r: "etf", s: "adw", t: "ryg", u: "yij", v: "cbf", w: "qes", x: "zsc",
  y: "tuh", z: "xa",
};
const URDU_LETTERS = "ابپتٹثجچحخدڈذرڑزژسشصضطظعغفقکگلمنوہھءیے";

export class Human {
  private x: number;
  private y: number;
  readonly rng: Rng;
  /** Multiplies every pause (pace control for time caps; 1 = the persona's natural pace). */
  pace = 1;

  constructor(
    readonly page: Page,
    readonly persona: Persona,
    rng: Rng,
  ) {
    this.rng = rng;
    this.x = rng.uniform(200, persona.viewport.width - 200);
    this.y = rng.uniform(150, persona.viewport.height - 150);
  }

  get slowness(): number {
    const { age, techConfidence } = this.persona.background;
    return Math.exp(0.012 * (age - 58) - 0.08 * (techConfidence - 4));
  }

  async wait(ms: number) {
    await sleep(ms * this.pace);
  }

  /** A short, natural hesitation. */
  async pause(medianMs = 350, logSd = 0.45) {
    await this.wait(this.rng.logNormal(medianMs * this.slowness, logSd));
  }

  /** Time to read `words` words at the persona's speed (skim = share actually read). */
  async read(words: number, skim = 1) {
    const ms = (words * skim * 60_000) / this.persona.timing.readingWpm;
    await this.wait(this.rng.logNormal(Math.max(250, ms), 0.25));
  }

  async readText(text: string, skim = 1) {
    await this.read(text.split(/\s+/).filter(Boolean).length, skim);
  }

  /** Moves along a slightly curved path, sometimes overshooting the target and correcting. */
  async moveTo(tx: number, ty: number) {
    const { speedPxPerS, overshootProb, jitterPx } = this.persona.mouse;
    const r = this.rng;
    const path = async (fx: number, fy: number, ex: number, ey: number, speed: number) => {
      const dist = Math.hypot(ex - fx, ey - fy);
      if (dist < 2) return;
      const durationMs = clamp((dist / speed) * 1000 * r.uniform(0.85, 1.2) + 60, 80, 2200);
      const steps = clamp(Math.round(durationMs / 16), 6, 120);
      // One control point off the straight line: a gentle curve whose bend varies from move to move.
      const bend = r.normal(0, 0.12) * dist;
      const nx = -(ey - fy) / dist;
      const ny = (ex - fx) / dist;
      const cx = (fx + ex) / 2 + nx * bend;
      const cy = (fy + ey) / 2 + ny * bend;
      for (let i = 1; i <= steps; i++) {
        const t0 = i / steps;
        const t = t0 < 0.5 ? 2 * t0 * t0 : 1 - (-2 * t0 + 2) ** 2 / 2; // ease in and out
        const px = (1 - t) ** 2 * fx + 2 * (1 - t) * t * cx + t * t * ex + r.normal(0, jitterPx * 0.3);
        const py = (1 - t) ** 2 * fy + 2 * (1 - t) * t * cy + t * t * ey + r.normal(0, jitterPx * 0.3);
        await this.page.mouse.move(px, py);
        await sleep(durationMs / steps - 3);
      }
      await this.page.mouse.move(ex, ey);
    };
    const dist = Math.hypot(tx - this.x, ty - this.y);
    if (dist > 120 && r.chance(overshootProb)) {
      const over = r.uniform(6, 26);
      const ox = tx + ((tx - this.x) / dist) * over + r.normal(0, 4);
      const oy = ty + ((ty - this.y) / dist) * over + r.normal(0, 4);
      await path(this.x, this.y, ox, oy, speedPxPerS);
      await sleep(r.uniform(60, 180));
      await path(ox, oy, tx, ty, speedPxPerS * 0.35);
    } else {
      await path(this.x, this.y, tx, ty, speedPxPerS);
    }
    this.x = tx;
    this.y = ty;
  }

  /** Scrolls with the mouse wheel until the element is comfortably on screen. */
  async bringIntoView(target: Locator) {
    const vh = this.persona.viewport.height;
    for (let guard = 0; guard < 40; guard++) {
      const box = await target.boundingBox();
      if (!box) {
        await sleep(150);
        continue;
      }
      const top = box.y;
      const bottom = box.y + box.height;
      const topLimit = 90;
      const bottomLimit = vh - 70;
      if (top >= topLimit && bottom <= bottomLimit) return;
      const centreOffset = top + box.height / 2 - vh * this.rng.uniform(0.4, 0.6);
      const ticks = clamp(Math.round(Math.abs(centreOffset) / 110), 1, 6);
      for (let i = 0; i < ticks; i++) {
        await this.page.mouse.wheel(0, Math.sign(centreOffset) * this.rng.uniform(90, 130));
        await sleep(this.rng.uniform(25, 80));
      }
      await sleep(this.rng.uniform(120, 350) * this.pace);
    }
  }

  /** Scrolls by roughly `dy` pixels in wheel ticks, with natural pauses. */
  async scroll(dy: number) {
    let left = Math.abs(dy);
    const dir = Math.sign(dy);
    while (left > 20) {
      const burst = this.rng.int(1, 4);
      for (let i = 0; i < burst && left > 20; i++) {
        const step = Math.min(left, this.rng.uniform(90, 130));
        await this.page.mouse.wheel(0, dir * step);
        left -= step;
        await sleep(this.rng.uniform(25, 70));
      }
      await this.wait(this.rng.uniform(150, 600));
    }
  }

  /** A random point inside the element, away from its edges. */
  private pointIn(box: { x: number; y: number; width: number; height: number }) {
    const fx = clamp(0.5 + this.rng.normal(0, 0.16), 0.2, 0.8);
    const fy = clamp(0.5 + this.rng.normal(0, 0.14), 0.25, 0.75);
    return { x: box.x + box.width * fx, y: box.y + box.height * fy };
  }

  /** Moves to the element (scrolling first if needed) and clicks inside it, not at its exact centre. */
  async click(target: Locator, opts: { scroll?: boolean } = {}) {
    await target.waitFor({ state: "visible", timeout: 30_000 });
    if (opts.scroll !== false) await this.bringIntoView(target);
    let box = await target.boundingBox();
    for (let i = 0; !box && i < 20; i++) {
      await sleep(100);
      box = await target.boundingBox();
    }
    if (!box) throw new Error("element has no box");
    const p = this.pointIn(box);
    await this.moveTo(p.x, p.y);
    await sleep(this.rng.uniform(60, 220) * this.slowness);
    // The page may have shifted (an adaptation, a re-render): re-aim if the element moved away from the pointer.
    const again = await target.boundingBox();
    if (again && (p.x < again.x || p.x > again.x + again.width || p.y < again.y || p.y > again.y + again.height)) {
      const q = this.pointIn(again);
      await this.moveTo(q.x, q.y);
      await sleep(this.rng.uniform(60, 160));
    }
    await this.page.mouse.down();
    await sleep(this.rng.uniform(55, 140));
    await this.page.mouse.up();
  }

  /** Hovers over something for a moment, as when looking at it. */
  async look(target: Locator, ms: number) {
    const box = await target.boundingBox().catch(() => null);
    if (box && box.y > 40 && box.y < this.persona.viewport.height - 40) {
      const p = this.pointIn(box);
      await this.moveTo(p.x, p.y);
    }
    await this.wait(ms);
  }

  /** Types with uneven key timing, sometimes making a typo and fixing it with Backspace. */
  async type(text: string, typoProb = this.persona.errors.typoProb) {
    const r = this.rng;
    const keyMs = () => r.logNormal(190 * this.slowness, 0.35);
    let typoDone = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (!typoDone && i > 0 && i < text.length - 1 && r.chance(typoProb / Math.max(3, text.length / 2))) {
        typoDone = true;
        const wrong = /[a-z]/i.test(ch) ? r.pick((NEIGHBOURS[ch.toLowerCase()] ?? "e").split("")) : r.pick(URDU_LETTERS.split(""));
        await this.page.keyboard.type(wrong);
        await sleep(keyMs());
        const extra = r.int(0, Math.min(2, text.length - i - 1));
        for (let k = 0; k < extra; k++) {
          await this.page.keyboard.type(text[i + 1 + k]!);
          await sleep(keyMs());
        }
        await sleep(r.uniform(300, 800) * this.slowness); // notices the mistake
        for (let k = 0; k <= extra; k++) {
          await this.page.keyboard.press("Backspace");
          await sleep(r.uniform(90, 200));
        }
      }
      await this.page.keyboard.type(ch);
      await sleep(keyMs());
    }
  }
}
