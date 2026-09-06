export const LINES = [
  "Two roads diverged in a yellow wood,",
  "And sorry I could not travel both",
  "And be one traveler, long I stood",
  "And looked down one as far as I could",
  "To where it bent in the undergrowth;",
  "Then took the other, as just as fair,",
  "And having perhaps the better claim,",
  "Because it was grassy and wanted wear;",
  "Though as for that the passing there",
  "Had worn them really about the same,",
  "And both that morning equally lay",
  "In leaves no step had trodden black.",
  "Oh, I kept the first for another day!",
  "Yet knowing how way leads on to way,",
  "I doubted if I should ever come back.",
  "I shall be telling this with a sigh",
  "Somewhere ages and ages hence:",
  "Two roads diverged in a wood, and I—",
  "I took the one less traveled by,",
  "And that has made all the difference.",
];

// Each line owns a stretch of road. `ahead` below is how far the walker still
// has to go to reach a line's station, in metres: it counts down through the
// window and turns negative once the line is behind them.
export const FIRST_AT = 34;
export const SPACING = 9.25;
export const LAST_AT = FIRST_AT - (LINES.length - 1) * SPACING;

export const IN_START = 4.2; // words begin gathering
export const IN_END = 1.2; // fully gathered
const OUT_START = -1; // starts coming toward you
export const OUT_END = -3.6; // gone

export function stationOf(index) {
  return FIRST_AT - index * SPACING;
}

// SPACING is wider than IN_START - OUT_END, so a line has always finished
// leaving before the next begins arriving, with empty road in between.

const FAR = 0.34; // how small a line starts, far down the road
const NEAR = 0.85; // how much it swells as it passes you

function ease(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function createPoem(layer) {
  // The approach is driven by the walker, but the scale and blur are still a
  // lot of motion; with reduced motion asked for, the line only fades.
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Bumped on resize so the fit below is measured again at the new width.
  let generation = 0;
  window.addEventListener("resize", () => {
    generation += 1;
  });
  // The serif loads after first paint, and it is wider than the fallback.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      generation += 1;
    });
  }

  const verses = LINES.map((line, index) => {
    const el = document.createElement("div");
    el.className = "poem-line";

    el.textContent = line;

    layer.append(el);
    return { el, z: stationOf(index), live: false, gen: -1 };
  });

  // Lines never wrap, so a long one is set smaller instead. This drives
  // font-size rather than a transform: a transform leaves the layout box at
  // full width, and the line then centres on that box and hangs off the edge.
  function refit(verse) {
    if (verse.gen === generation) return;
    verse.gen = generation;
    verse.el.style.setProperty("--fit", "1");
    const natural = verse.el.offsetWidth; // measured at full size
    const room = layer.clientWidth * 0.94;
    const ratio = natural > 0 && natural > room ? room / natural : 1;
    verse.el.style.setProperty("--fit", ratio.toFixed(4));
  }

  function rest(verse) {
    if (!verse.live) return;
    verse.live = false;
    verse.el.classList.remove("is-live", "is-visible");
    verse.el.removeAttribute("style");
    verse.gen = -1; // the style wipe took --fit with it
  }

  return {
    update(position) {
      // Only ever one line: the nearest station whose window we are inside.
      let active = null;
      let best = Infinity;
      for (const verse of verses) {
        const ahead = position.z - verse.z;
        if (ahead > IN_START || ahead < OUT_END) continue;
        if (Math.abs(ahead) < best) {
          best = Math.abs(ahead);
          active = verse;
        }
      }

      for (const verse of verses) {
        if (verse !== active) rest(verse);
      }
      if (!active) return;

      const shown = active;
      if (!shown.live) {
        shown.live = true;
        shown.el.classList.add("is-live");
      }

      refit(shown);
      const ahead = position.z - shown.z;

      // Every stage is a function of where the walker is, not of a timer, so
      // the line tracks their pace exactly: it starts small and soft far down
      // the road, sharpens as they close on it, then swells past them.
      if (ahead > IN_END) {
        const e = ease((IN_START - ahead) / (IN_START - IN_END));
        shown.el.style.opacity = e.toFixed(3);
        if (calm) return;
        shown.el.style.filter = `blur(${((1 - e) * 20).toFixed(2)}px)`;
        shown.el.style.transform = `scale(${(FAR + (1 - FAR) * e).toFixed(3)})`;
        return;
      }

      if (ahead > OUT_START) {
        shown.el.style.opacity = "1";
        shown.el.style.filter = "none";
        shown.el.style.transform = "scale(1)";
        return;
      }

      const t = ease((OUT_START - ahead) / (OUT_START - OUT_END));
      shown.el.style.opacity = (1 - t).toFixed(3);
      if (calm) return;
      shown.el.style.filter = `blur(${(t * 20).toFixed(2)}px)`;
      shown.el.style.transform = `scale(${(1 + t * NEAR).toFixed(3)})`;
    },
  };
}
