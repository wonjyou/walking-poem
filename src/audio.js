export function createAudio() {
  const dock = document.getElementById("audio-dock");
  const muteBtn = document.getElementById("mute");
  const slider = document.getElementById("volume");

  const music = new Audio("./assets/thebeauty.mp3");
  music.loop = true;
  music.preload = "auto";

  let level = Number(slider.value);
  let muted = false;
  let started = false;
  let gain = null;

  // Every volume change is a ramp, so muting eases the wood into silence
  // instead of cutting it off mid-phrase.
  let applied = 0;
  let rampFrom = 0;
  let rampTo = 0;
  let rampAt = 0;
  let rampMs = 0;
  let ramping = false;

  const FADE_IN = 14000;
  const FADE_MUTE = 1400;
  const FADE_NUDGE = 140;

  // iOS Safari ignores HTMLMediaElement.volume outright, so the fade-in and the
  // slider are both dead there unless the audio goes through a WebAudio gain
  // node. createMediaElementSource silences a file:// resource though, so the
  // double-click-the-html case keeps using .volume.
  function buildGraph() {
    if (gain || window.location.protocol === "file:") return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(music);
      gain = ctx.createGain();
      source.connect(gain).connect(ctx.destination);
      if (ctx.state === "suspended") ctx.resume();
      music.volume = 1;
    } catch {
      gain = null;
    }
  }

  function applyGain(value) {
    if (gain) gain.gain.value = value;
    else music.volume = value;
  }

  function currentGain() {
    return muted ? 0 : level;
  }

  function step(now) {
    const t = rampMs > 0 ? Math.min(1, (now - rampAt) / rampMs) : 1;
    const eased = t * t * (3 - 2 * t);
    applied = rampFrom + (rampTo - rampFrom) * eased;
    applyGain(applied);
    if (t < 1) {
      requestAnimationFrame(step);
      return;
    }
    ramping = false;
    // Only now, once it has actually faded out. Some mobile browsers ignore
    // volume but honour muted, and setting it up front would cut the ramp.
    music.muted = muted && applied <= 0.0001;
  }

  function ease(next, duration) {
    if (!muted) music.muted = false;
    rampFrom = applied;
    rampTo = next;
    rampAt = performance.now();
    rampMs = duration;
    if (!ramping) {
      ramping = true;
      requestAnimationFrame(step);
    }
  }

  // The track is a two-stop gradient, so the filled portion has to be told
  // where the thumb is.
  function paintTrack() {
    slider.style.setProperty("--fill", `${(muted ? 0 : level) * 100}%`);
  }
  paintTrack();

  // Called on every fresh start, including starting over, so the song always
  // begins at the top rather than resuming wherever it had got to.
  function start() {
    dock.hidden = false;
    music.loop = true;
    try {
      music.currentTime = 0;
    } catch {
      // Not seekable yet; it will start from the beginning anyway.
    }
    if (started) {
      applied = 0;
      applyGain(0);
    }
    started = true;
    // Both of these have to happen inside the tap that started the walk, or
    // mobile browsers refuse to play.
    buildGraph();
    applied = 0;
    applyGain(0);
    const attempt = music.play();
    if (attempt && attempt.catch) attempt.catch(() => {});
    ease(currentGain(), FADE_IN);
  }

  function setMuted(next) {
    muted = next;
    muteBtn.classList.toggle("is-muted", muted);
    muteBtn.setAttribute("aria-pressed", String(muted));
    muteBtn.setAttribute("aria-label", muted ? "Unmute" : "Mute");
    paintTrack(); // the control reads as switched at once; the sound eases
  }

  muteBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    setMuted(!muted);
    ease(currentGain(), FADE_MUTE);
  });

  slider.addEventListener("input", () => {
    level = Number(slider.value);
    if (muted) setMuted(false);
    // Short, so dragging the slider still feels direct.
    ease(currentGain(), FADE_NUDGE);
    paintTrack();
  });

  // At the end of the walk the song is allowed to finish rather than coming
  // round again; starting over puts it back on.
  function settle() {
    music.loop = false;
  }

  return { start, settle, dock };
}
