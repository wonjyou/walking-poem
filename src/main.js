import { ACESFilmicToneMapping, PCFSoftShadowMap, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { createAudio } from "./audio.js";
import { createForest } from "./forest.js";
import { createPoem, IN_END, LAST_AT, LINES, stationOf } from "./poem.js";
import { createWalk } from "./walk.js";

const canvas = document.getElementById("forest");
const startLayer = document.getElementById("start");
const endLayer = document.getElementById("ending");
const whiteout = document.getElementById("whiteout");
const rail = document.getElementById("rail");
const poemLayer = document.getElementById("poem");

// Phones pay for the shadow pass and the tree count more than anything else,
// so the scene is built lighter there rather than just dropped to a lower
// resolution.
const coarse = window.matchMedia("(hover: none) and (pointer: coarse)").matches;
const lowPower = coarse || Math.min(window.innerWidth, window.innerHeight) < 620;

const renderer = new WebGLRenderer({
  canvas,
  antialias: !lowPower,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, lowPower ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
// Late-afternoon light runs well over 1.0; without a tone curve the whole
// wood clips to white paper.
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.22;
renderer.shadowMap.enabled = !lowPower;
renderer.shadowMap.type = PCFSoftShadowMap;

const scene = new Scene();
const camera = new PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 4000);
const forest = createForest(scene, { lowPower });
const poem = createPoem(document.getElementById("poem"));
const walk = createWalk(camera, canvas);
const audio = createAudio();

let playing = false;
let ended = false;
let last = performance.now();

// Past the last line the wood gives out into white, and the card arrives once
// it has gone over completely.
const WHITE_FROM = LAST_AT - 5;
const WHITE_TO = LAST_AT - 24;
const END_AT = LAST_AT - 26;

let whitened = -1;

function ease(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}

window.addEventListener("resize", resize);
// Mobile browsers resize the viewport when their chrome slides away, and some
// engines report that on visualViewport rather than window.
window.addEventListener("orientationchange", () => window.setTimeout(resize, 250));
if (window.visualViewport) window.visualViewport.addEventListener("resize", resize);

function begin() {
  if (playing) return;
  playing = true;
  startLayer.classList.add("is-gone");
  rail.hidden = false;
  walk.start();
  audio.start();
}

// The cover says to press up, so pressing up had better start it.
document.addEventListener("keydown", (event) => {
  if (playing) return;
  if (event.code === "ArrowUp" || event.code === "KeyW" || event.code === "Space") begin();
});

/* --- the rail ------------------------------------------------------------
 *
 * One mark per line down the right edge: where you are in the poem, and a way
 * to go straight to any of it.
 */
const marks = LINES.map((line, index) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rail-tick";
  button.setAttribute("aria-label", `Line ${index + 1}: ${line}`);

  const label = document.createElement("span");
  label.className = "rail-label";
  label.textContent = line;
  const dash = document.createElement("span");
  dash.className = "rail-mark";
  button.append(label, dash);

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    jumpToLine(index);
  });
  return button;
});

const cursor = document.createElement("span");
cursor.className = "rail-cursor";
const list = document.createElement("div");
list.className = "rail-list";
list.append(...marks, cursor);
rail.append(list);

const RAIL_FROM = stationOf(0);
const RAIL_TO = stationOf(LINES.length - 1);
let here = -1;

function paintRail(z) {
  const progress = Math.max(0, Math.min(1, (RAIL_FROM - z) / (RAIL_FROM - RAIL_TO)));
  cursor.style.top = `${(progress * 100).toFixed(2)}%`;

  const index = Math.max(0, Math.min(LINES.length - 1, Math.round(progress * (LINES.length - 1))));
  if (index === here) return;
  if (marks[here]) marks[here].classList.remove("is-here");
  marks[index].classList.add("is-here");
  here = index;
}

function jumpToLine(index) {
  if (!playing) begin();
  // Arrive just as the line comes into focus, with its hold still ahead.
  walk.travelTo(stationOf(index) + IN_END);
  if (ended) {
    ended = false;
    endLayer.classList.add("is-gone");
    window.setTimeout(() => {
      endLayer.hidden = true;
    }, 1200);
  }
  poem.update(walk.position());
}

// Anywhere on the cover starts the walk. The button stays for keyboard and
// screen-reader users, and its click bubbles up to here.
startLayer.addEventListener("click", begin);

// Starting over goes all the way back to the cover, so the walk begins the way
// it did the first time: a title, a click, and the song from the top.
endLayer.addEventListener("click", () => {
  if (!ended) return;
  ended = false;
  playing = false;
  endLayer.classList.add("is-gone");
  window.setTimeout(() => {
    endLayer.hidden = true;
  }, 1200);
  walk.reset();
  poem.update(walk.position());
  whiteout.style.opacity = "0";
  whitened = 0;
  audio.dock.classList.remove("on-light");
  rail.classList.remove("on-light");
  rail.hidden = true;
  startLayer.classList.remove("is-gone");
});

function frame(now) {
  const delta = Math.min(0.05, (now - last) / 1000);
  last = now;
  const { position, travelling } = walk.update(delta);
  if (playing) {
    // The poem keeps tracking position through a glide, but the layer is
    // faded out: crossing ten stations in a second would otherwise strobe.
    poem.update(position);
    poemLayer.style.opacity = travelling ? "0" : "1";
    paintRail(position.z);
  }
  if (playing) {
    const white = ease((WHITE_FROM - position.z) / (WHITE_FROM - WHITE_TO));
    if (Math.abs(white - whitened) > 0.002) {
      whitened = white;
      whiteout.style.opacity = white.toFixed(3);
      audio.dock.classList.toggle("on-light", white > 0.55);
      rail.classList.toggle("on-light", white > 0.55);
    }
  }
  if (playing && !ended && position.z < END_AT) {
    ended = true;
    audio.settle();
    endLayer.hidden = false;
    // Flush layout so the veil has a transparent state to transition from.
    // Deferring this to a nested rAF instead leaves the card invisible for as
    // long as the next frame takes, and the frame that crosses into the last
    // season is the most expensive one in the walk.
    void endLayer.offsetHeight;
    endLayer.classList.remove("is-gone");
  }
  forest.update(delta, now * 0.001, camera);
  renderer.render(scene, camera);
}

renderer.setAnimationLoop(frame);
