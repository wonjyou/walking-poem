import { Euler, Vector3 } from "three";
import { groundAt, pathCenters } from "./forest.js";

const EYE = 1.68;
const STICK = 78; // pixels of drag for a full push
const DEAD = 10; // pixels of slop before anything moves

// A wheel notch is a shove that fades, not a jump to a new position: it feeds
// the same drive input the keys do, so it accelerates, bobs and holds to the
// road identically. Scrolling down walks forward, the way scrolling down
// advances any long read.
const WHEEL_GAIN = 0.0055;
const WHEEL_FADE = 3.6; // per second
const WHEEL_LINE = 16; // deltaMode 1 is lines, 2 is pages
const WHEEL_PAGE = 400;

function clamp(v) {
  return Math.max(-1, Math.min(1, v));
}

function axis(delta) {
  const past = Math.abs(delta) - DEAD;
  if (past <= 0) return 0;
  return clamp(Math.sign(delta) * (past / STICK));
}

const SPEED = 2.2; // an unhurried walking pace; the poem is the point
const TURN = 1.35;
const LOOK = 0.0032;
const START_Z = 46;

export function createWalk(camera, canvas) {
  const startX = pathCenters(START_Z).worn;
  camera.rotation.order = "YXZ";
  camera.position.set(startX, groundAt(startX, START_Z) + EYE, START_Z);
  camera.rotation.set(0, 0, 0);

  const keys = { forward: false, back: false, left: false, right: false };

  let started = false;
  let dragging = false;
  let steering = false; // a touch drag drives; a mouse drag looks
  let lastX = 0;
  let lastY = 0;
  let originX = 0;
  let originY = 0;
  const stick = { drive: 0, turn: 0 };
  let wheel = 0;
  let glide = null;
  let bob = 0;
  const heading = new Vector3();
  const euler = new Euler(0, 0, 0, "YXZ");
  let speed = 0;

  function onKey(event, down) {
    switch (event.code) {
      case "ArrowUp":
      case "KeyW":
        keys.forward = down;
        break;
      case "ArrowDown":
      case "KeyS":
        keys.back = down;
        break;
      case "ArrowLeft":
      case "KeyA":
        keys.left = down;
        break;
      case "ArrowRight":
      case "KeyD":
        keys.right = down;
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  document.addEventListener("keydown", (e) => onKey(e, true));
  document.addEventListener("keyup", (e) => onKey(e, false));

  canvas.addEventListener("pointerdown", (event) => {
    if (!started || event.button !== 0) return;
    dragging = true;
    steering = event.pointerType === "touch";
    lastX = event.clientX;
    lastY = event.clientY;
    originX = event.clientX;
    originY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!dragging) return;

    if (steering) {
      // There are no arrow keys on a phone, so the drag itself is the control:
      // how far you have pulled from where you first touched, up to STICK px,
      // is how hard you are walking and turning.
      stick.drive = axis(originY - event.clientY);
      stick.turn = axis(event.clientX - originX);
      return;
    }

    euler.setFromQuaternion(camera.quaternion);
    euler.y -= (event.clientX - lastX) * LOOK;
    euler.x -= (event.clientY - lastY) * LOOK;
    euler.x = Math.max(-1.15, Math.min(1.2, euler.x));
    camera.quaternion.setFromEuler(euler);
    lastX = event.clientX;
    lastY = event.clientY;
  });

  function endDrag(event) {
    if (!dragging) return;
    dragging = false;
    steering = false;
    stick.drive = 0;
    stick.turn = 0;
    if (event && canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  }

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  window.addEventListener(
    "wheel",
    (event) => {
      if (!started) return;
      event.preventDefault();
      let dy = event.deltaY;
      if (event.deltaMode === 1) dy *= WHEEL_LINE;
      else if (event.deltaMode === 2) dy *= WHEEL_PAGE;
      wheel = clamp(wheel + dy * WHEEL_GAIN);
    },
    { passive: false },
  );

  // A held key survives losing focus otherwise, and you come back walking.
  window.addEventListener("blur", () => clearInput());

  function clearInput() {
    keys.forward = false;
    keys.back = false;
    keys.left = false;
    keys.right = false;
    dragging = false;
    steering = false;
    stick.drive = 0;
    stick.turn = 0;
    wheel = 0;
  }

  return {
    start() {
      started = true;
    },
    position() {
      return camera.position;
    },
    // Used by the rail. Travels the road to that point rather than cutting to
    // it, over a time that grows with the distance, and arrives facing down
    // the road so a jump never leaves you looking into the trees.
    travelTo(z) {
      const from = camera.position.z;
      clearInput();
      speed = 0;
      glide = {
        from,
        to: z,
        t: 0,
        span: Math.min(1.9, Math.max(0.75, Math.abs(z - from) / 95)),
      };
    },
    travelling() {
      return glide !== null;
    },
    reset() {
      glide = null;
      camera.position.set(startX, groundAt(startX, START_Z) + EYE, START_Z);
      camera.rotation.set(0, 0, 0);
      speed = 0;
      bob = 0;
      clearInput();
    },
    update(delta) {
      if (!started) return { moving: false, position: camera.position, travelling: false };

      if (glide) {
        glide.t = Math.min(1, glide.t + delta / glide.span);
        const e = glide.t * glide.t * (3 - 2 * glide.t);
        camera.position.z = glide.from + (glide.to - glide.from) * e;

        const lane = pathCenters(camera.position.z);
        const road = lane.forked ? lane.wild : lane.worn;
        const pull = Math.min(1, delta * 7);
        camera.position.x += (road - camera.position.x) * pull;
        camera.position.y = groundAt(camera.position.x, camera.position.z) + EYE;

        // Ease the heading back down the road too, so arriving never leaves
        // you facing the trees.
        euler.setFromQuaternion(camera.quaternion);
        euler.y += (0 - euler.y) * pull;
        euler.x += (0 - euler.x) * pull;
        camera.quaternion.setFromEuler(euler);

        if (glide.t >= 1) glide = null;
        return { moving: true, position: camera.position, travelling: true };
      }

      const turn = clamp(Number(keys.right) - Number(keys.left) + stick.turn);
      if (turn) {
        euler.setFromQuaternion(camera.quaternion);
        euler.y -= turn * TURN * delta;
        camera.quaternion.setFromEuler(euler);
      }

      const drive = clamp(Number(keys.forward) - Number(keys.back) + stick.drive + wheel);
      wheel -= wheel * Math.min(1, delta * WHEEL_FADE);
      const target = drive * SPEED;
      speed += (target - speed) * Math.min(1, delta * 6);

      heading.set(0, 0, -1).applyQuaternion(camera.quaternion);
      heading.y = 0;
      if (heading.lengthSq() > 0.0001) heading.normalize();
      camera.position.addScaledVector(heading, speed * delta);

      // Past the fork the two roads are far apart, and walking straight would
      // put you in the trees between them. A gentle pull toward whichever road
      // is nearer keeps you on one of them without taking the wheel: steer and
      // you still cross over.
      const lane = pathCenters(camera.position.z);
      const road =
        lane.forked &&
        Math.abs(camera.position.x - lane.wild) < Math.abs(camera.position.x - lane.worn)
          ? lane.wild
          : lane.worn;
      const grip = Math.min(1, delta * 0.55) * Math.min(1, Math.abs(speed) / SPEED);
      camera.position.x += (road - camera.position.x) * grip;

      camera.position.x = Math.max(-44, Math.min(44, camera.position.x));
      camera.position.z = Math.max(-172, Math.min(56, camera.position.z));

      // Ride the terrain rather than a flat plane, with a footfall sway that
      // scales with how fast you are actually moving.
      bob += Math.abs(speed) * delta * 2.6;
      const floor = groundAt(camera.position.x, camera.position.z);
      const sway = Math.sin(bob) * 0.045 * Math.min(1, Math.abs(speed) / SPEED);
      camera.position.y += (floor + EYE + sway - camera.position.y) * Math.min(1, delta * 10);

      return { moving: Math.abs(speed) > 0.4, position: camera.position, travelling: false };
    },
  };
}
