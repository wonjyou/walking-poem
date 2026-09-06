import {
  AdditiveBlending,
  AmbientLight,
  BackSide,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  BufferAttribute,
  FogExp2,
  FrontSide,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  Object3D,
  PlaneGeometry,
  RGBADepthPacking,
  Shape,
  ShaderMaterial,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";

const dummy = new Object3D();
const tint = new Color();

// Warm haze the woods dissolve into. The sky dome's horizon band and the
// distant ground skirt resolve to this same colour, so the horizon has no seam.
const HAZE = 0xd8c8a4;
const SUN_DIR = new Vector3(-0.34, 0.6, -0.72).normalize();
const SUN_DISTANCE = 900;

/* ------------------------------------------------------------------ noise */

function hash(x, z) {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function noise(x, z) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash(xi, zi);
  const b = hash(xi + 1, zi);
  const c = hash(xi, zi + 1);
  const d = hash(xi + 1, zi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, z) {
  return (
    noise(x, z) * 0.6 +
    noise(x * 2.3 + 13, z * 2.3 - 7) * 0.28 +
    noise(x * 5.1 - 5, z * 5.1 + 11) * 0.12
  );
}

// Local smoothstep. MathUtils.smoothstep takes (x, min, max) - the value
// first - which is easy to get backwards, so the edges lead here instead.
function falloff(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/* ---------------------------------------------------------------- seasons */

// The walk runs one year. Everything below -- crowns, floor, undergrowth,
// litter, what falls through the air, the light and the haze -- is a function
// of this one number, so the wood turns as a whole rather than in pieces.
// 0 spring, 1 summer, 2 autumn, 3 winter.
const SEASON_FROM = 50;
const SEASON_TO = -150;

export function seasonAt(z) {
  return falloff(0, 1, (SEASON_FROM - z) / (SEASON_FROM - SEASON_TO)) * 3;
}

// Blends the two authored hex values in sRGB, which is the space they were
// picked in. Color.lerp works in the linear working space, where a sixth of
// the way toward snow already reads as half white.
function blendHex(hexA, hexB, f, out) {
  const ar = ((hexA >> 16) & 255) / 255;
  const ag = ((hexA >> 8) & 255) / 255;
  const ab = (hexA & 255) / 255;
  const br = ((hexB >> 16) & 255) / 255;
  const bg = ((hexB >> 8) & 255) / 255;
  const bb = (hexB & 255) / 255;
  return out.setRGB(ar + (br - ar) * f, ag + (bg - ag) * f, ab + (bb - ab) * f, SRGBColorSpace);
}

/* --- the year as a uniform ------------------------------------------------
 *
 * The season belongs to where the WALKER is, not to where each tree stands.
 * Baking it per object put next winter in the distance while you were still in
 * spring; now every seasonal surface carries the colour it has in the two
 * neighbouring seasons and the shader crossfades the whole wood at once. Only
 * those two attributes are rebuilt, and only on crossing a boundary -- three
 * times in a walk.
 */
const seasonBlend = { value: 0 };
const seasonFull = { value: 1 };
const seasonal = [];

// The attributes hold sRGB, the space the palettes were picked in and the one
// an even-looking crossfade lives in; the conversion to linear happens after
// the mix, on the way into vColor.
const SEASON_HEAD = `
attribute vec3 seasonA;
attribute vec3 seasonB;
uniform float uSeasonBlend;
vec3 seasonLinear( vec3 c ) {
  return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( vec3( 0.04045 ), c ) );
}
`;

const SEASON_FULL_HEAD = `
uniform float uSeasonFull;
`;

// Scaling the local position resizes each crown about its own centre, so the
// canopy fills out for summer and thins to bare heads in winter.
const SEASON_FULL_BODY = `
	transformed *= uSeasonFull;
`;

// The shadow pass runs its own depth material, which never sees the tweaks
// above. Without a matching one, bare winter crowns would go on casting the
// shadows of full summer ones.
function seasonalDepthMaterial() {
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.customProgramCacheKey = () => "season-depth";
  depth.onBeforeCompile = (shader) => {
    shader.uniforms.uSeasonFull = seasonFull;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>" + SEASON_FULL_HEAD)
      .replace("#include <begin_vertex>", "#include <begin_vertex>" + SEASON_FULL_BODY);
  };
  return depth;
}

function seasonalMaterial(material, fullness) {
  material.vertexColors = true;
  // Three.js keys the program cache on onBeforeCompile.toString(), which is
  // identical for every material made here. Without this the first one
  // compiled would be handed to all the others, fullness variant included.
  material.customProgramCacheKey = () => (fullness ? "season-full" : "season");
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSeasonBlend = seasonBlend;
    let head = SEASON_HEAD;
    if (fullness) {
      shader.uniforms.uSeasonFull = seasonFull;
      head += SEASON_FULL_HEAD;
    }
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>" + head)
      .replace(
        "#include <color_vertex>",
        "vColor = seasonLinear( mix( seasonA, seasonB, uSeasonBlend ) );",
      );
    if (fullness) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>" + SEASON_FULL_BODY,
      );
    }
  };
  return material;
}

/* The bake runs over ~80k surfaces every time a season boundary is crossed, so
 * it works on plain sRGB triples. Going through Color there costs a linear
 * conversion on the way in, an HSL round trip for the per-instance shading and
 * another conversion on the way out -- all of it thrown away, since the
 * attributes want the sRGB it started from. */
function toTriple(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function setTriple(out, src) {
  out[0] = src[0];
  out[1] = src[1];
  out[2] = src[2];
}

function mixTriple(out, src, f) {
  out[0] += (src[0] - out[0]) * f;
  out[1] += (src[1] - out[1]) * f;
  out[2] += (src[2] - out[2]) * f;
}

// Toward white or toward black, standing in for an HSL lightness offset.
function shadeTriple(out, amount) {
  for (let i = 0; i < 3; i += 1) {
    out[i] = amount >= 0 ? out[i] + (1 - out[i]) * amount : out[i] * (1 + amount);
  }
}

function saturateTriple(out, amount) {
  const grey = 0.299 * out[0] + 0.587 * out[1] + 0.114 * out[2];
  const k = 1 + amount * 2;
  for (let i = 0; i < 3; i += 1) {
    out[i] = Math.max(0, Math.min(1, grey + (out[i] - grey) * k));
  }
}

function pickTriple(sets, season, r) {
  const set = sets[Math.min(3, Math.max(0, season))];
  return set[Math.floor(r * set.length) % set.length];
}

function registerSeasonal(geometry, count, instanced, paint, prepare) {
  const a = new Float32Array(count * 3);
  const b = new Float32Array(count * 3);
  // BufferAttribute, not Float32BufferAttribute: the latter copies the array
  // it is handed, so every rebake would write into a buffer nothing reads.
  const attrA = instanced ? new InstancedBufferAttribute(a, 3) : new BufferAttribute(a, 3);
  const attrB = instanced ? new InstancedBufferAttribute(b, 3) : new BufferAttribute(b, 3);
  geometry.setAttribute("seasonA", attrA);
  geometry.setAttribute("seasonB", attrB);

  const swatch = [0, 0, 0];

  function fill(target, season) {
    if (prepare) prepare(season);
    for (let k = 0; k < count; k += 1) {
      paint(k, season, swatch);
      target[k * 3] = swatch[0];
      target[k * 3 + 1] = swatch[1];
      target[k * 3 + 2] = swatch[2];
    }
  }

  seasonal.push(function bake(i) {
    fill(a, i);
    fill(b, Math.min(3, i + 1));
    attrA.needsUpdate = true;
    attrB.needsUpdate = true;
  });
}

const wash = { r: 0, g: 0, b: 0 };

// Pulls a colour part of the way toward a flat hex, in sRGB, for the overcast.
function washTo(color, hex, f) {
  if (f <= 0.001) return color;
  color.getRGB(wash, SRGBColorSpace);
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  return color.setRGB(
    wash.r + (r - wash.r) * f,
    wash.g + (g - wash.g) * f,
    wash.b + (b - wash.b) * f,
    SRGBColorSpace,
  );
}

// Each season gets a plateau it holds, with the change happening across the
// middle of its stretch. Without this the wood is permanently mid-transition,
// because you can see further than a season is long.
function seasonSlot(s) {
  const i = Math.min(2, Math.max(0, Math.floor(s)));
  return { i, f: falloff(0.18, 0.92, Math.min(1, Math.max(0, s - i))) };
}

// Picks the same slot out of two neighbouring seasons and blends, so a given
// tree keeps its character while its colour moves through the year.
function seasonPick(sets, s, r, out) {
  const { i, f } = seasonSlot(s);
  const a = sets[i];
  const b = sets[i + 1];
  return blendHex(
    a[Math.floor(r * a.length) % a.length],
    b[Math.floor(r * b.length) % b.length],
    f,
    out,
  );
}

function seasonColor(stops, s, out) {
  const { i, f } = seasonSlot(s);
  return blendHex(stops[i], stops[i + 1], f, out);
}

function seasonValue(stops, s) {
  const { i, f } = seasonSlot(s);
  return stops[i] + (stops[i + 1] - stops[i]) * f;
}

// Every palette runs light to dark, and seasonPick blends slot for slot, so a
// pale blossom becomes a pale leaf rather than crossing through mud on its way
// to the darkest green in the next season.
const CROWN = [
  [0xf2dbe6, 0xe6bcd0, 0xb5d47c, 0xa9d16b, 0x93c25c, 0x86b64e, 0x7fb04a, 0x6c9f42],
  [0x63a047, 0x5a9640, 0x568f3a, 0x4b8b35, 0x497f30, 0x437c2f, 0x3f7a2e, 0x3a6d28],
  [0xf2c24c, 0xefd06a, 0xe8a12a, 0xd9701a, 0xd94f2a, 0xb85a16, 0xa8471a, 0xc23a12],
  [0x8a7a6a, 0x857566, 0x7d6d5c, 0x7a6a56, 0x70604e, 0x6b5a48, 0x655648, 0x5c4c3c],
];

const FLOOR = [0x5f8a3a, 0x3f6b28, 0x6d6330, 0xd9e2ea];
const SCATTER = [0x8fa858, 0x6f8a3c, 0x9c7a3e, 0xe6ecf2];
const ROAD = [0x94804e, 0x8a7548, 0x967646, 0xc3c9d2];
const VERGE = [0x7fa63f, 0x63912f, 0x8d9440, 0xd2dae4];

const BUSH = [
  [0xd9c2d0, 0x7ba24c, 0x6a9440, 0x5c8438],
  [0x5b9046, 0x4d8236, 0x44742c, 0x3c6826],
  [0x8d6b26, 0x7a7a38, 0x6b5a2c, 0x5c6330],
  [0xc9d3dd, 0xb4bec8, 0x9aa4ad, 0x7d786c],
];

const FALLEN = [
  [0xe8d8e0, 0xdcc6d2, 0xc9b98f, 0xb9c48a],
  [0x88964e, 0x7a8a44, 0x6d7d3c, 0x5f6f34],
  [0xa88a52, 0xa8793a, 0x8e6531, 0x7c5a2d],
  [0xeef2f6, 0xe4eaf0, 0xd6dee8, 0xc8d2dc],
];

const DRIFT = [
  [0xfbeef2, 0xf8e8ee, 0xf2d8e4, 0xe8c2d4, 0xdcc8dc, 0xd2bcd2],
  [0xe4ee9e, 0xdbe89a, 0xcfe08a, 0xc8dc86, 0xbcd47a, 0xb0cc6e],
  [0xf8d264, 0xf0a832, 0xe8801f, 0xd2481c, 0xb03a16, 0x8f6a1e],
  [0xffffff, 0xfbfdff, 0xf4f8fc, 0xeef4fa, 0xe9eff7, 0xe2eaf4],
];

// How many of the drifting motes are in the air, how big, and how fast they
// settle. Summer is nearly still; winter is thick and slow.
const DRIFT_DENSITY = [0.5, 0.14, 0.8, 0]; // nothing left on the trees by winter
const DRIFT_SIZE = [0.9, 0.5, 1.05, 1];
const DRIFT_FALL = [0.55, 0.4, 0.6, 0.4];

// How full the canopy is. Summer thickens it, winter reduces it to bare heads,
// and the change from spring is a large part of telling those two apart.
// Derived once, after the palettes above are defined.
const CROWN_RGB = CROWN.map((set) => set.map(toTriple));
const BUSH_RGB = BUSH.map((set) => set.map(toTriple));
const FALLEN_RGB = FALLEN.map((set) => set.map(toTriple));
const FLOOR_RGB = FLOOR.map(toTriple);
const SCATTER_RGB = SCATTER.map(toTriple);
const ROAD_RGB = ROAD.map(toTriple);
const VERGE_RGB = VERGE.map(toTriple);

const CANOPY_FULL = [0.86, 1.1, 1, 0.42];

const DRIFT_BOX = 46;
const DRIFT_TOP = 15;

const HAZE_BY_SEASON = [0xdfe8e2, 0xd2dfa4, 0xd8c8a4, 0xdfe6ef];
const SKY_MID = [0xa9cfe6, 0xa8c6de, 0xa8c6de, 0xc4d3e3];
const SKY_ZENITH = [0x5f93c9, 0x4f86c4, 0x5c8dc4, 0x82a0c2];
const SUN_TINT = [0xffe0a8, 0xffd894, 0xffcf7a, 0xe2ebf8];
const KEY_TINT = [0xfdf4ea, 0xfff2c4, 0xffe2b4, 0xe8f0ff];
const KEY_POWER = [2.7, 3.7, 3.1, 2.2];
const HEMI_SKY = [0xd6ecfb, 0xc4dcf4, 0xcfe4f7, 0xdeeaf7];
const HEMI_GROUND = [0x5f6f34, 0x4a6428, 0x6f5c30, 0xb7c0ca];
const AMBIENT_TINT = [0xfff2de, 0xfff0d4, 0xfff0d4, 0xeef4ff];

/* ------------------------------------------------------------------- path */

export function pathCenters(z) {
  const wander = Math.sin(z * 0.042) * 2.1 + Math.sin(z * 0.017 + 1.7) * 1.4;
  if (z > -4) return { worn: wander, wild: wander, forked: false };
  const t = falloff(0, 1, (-4 - z) / 76);
  return {
    // The grassy road leaves at the shallower angle, so a walker holding their
    // line drifts onto it: the one less travelled by is the one you take.
    worn: wander - 3.2 - t * 21,
    wild: wander + 2.3 + t * 19,
    forked: true,
  };
}

function pathMix(x, z) {
  const { worn, wild, forked } = pathCenters(z);
  if (!forked) {
    const wornAmt = 1 - falloff(1.3, 3.1, Math.abs(x - worn));
    return { worn: wornAmt, wild: 0, any: wornAmt };
  }
  const wornAmt = 1 - falloff(1.1, 3.0, Math.abs(x - worn));
  const wildAmt = 1 - falloff(0.55, 2.0, Math.abs(x - wild));
  return { worn: wornAmt, wild: wildAmt, any: Math.max(wornAmt, wildAmt) };
}

/* -------------------------------------------------------------------- sky */

const SKY_VERT = [
  "varying vec3 vDir;",
  "void main() {",
  "  vDir = normalize((modelMatrix * vec4(position, 1.0)).xyz);",
  "  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);",
  "}",
].join("\n");

const SKY_FRAG = [
  "uniform vec3 uHaze;",
  "uniform vec3 uMid;",
  "uniform vec3 uZenith;",
  "uniform vec3 uSunTint;",
  "uniform vec3 uSunDir;",
  "varying vec3 vDir;",
  "void main() {",
  "  vec3 d = normalize(vDir);",
  "  vec3 col = mix(uHaze, uMid, smoothstep(-0.01, 0.20, d.y));",
  "  col = mix(col, uZenith, smoothstep(0.16, 0.78, d.y));",
  "  float s = max(dot(d, uSunDir), 0.0);",
  "  col += uSunTint * pow(s, 5.0) * 0.30;",
  "  col += uSunTint * pow(s, 48.0) * 0.85;",
  "  gl_FragColor = vec4(col, 1.0);",
  "}",
].join("\n");

function radialSprite() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,248,1)");
  g.addColorStop(0.08, "rgba(255,246,214,0.95)");
  g.addColorStop(0.22, "rgba(255,224,150,0.42)");
  g.addColorStop(0.55, "rgba(255,198,110,0.12)");
  g.addColorStop(1, "rgba(255,180,90,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new CanvasTexture(canvas);
}

function addSky(scene, lowPower) {
  const dome = new Mesh(
    new SphereGeometry(1400, 48, 28),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uHaze: { value: new Color(HAZE) },
        uMid: { value: new Color(0xa8c6de) },
        uZenith: { value: new Color(0x5c8dc4) },
        uSunTint: { value: new Color(0xffcf7a) },
        uSunDir: { value: SUN_DIR.clone() },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
    }),
  );
  dome.renderOrder = -1;
  scene.add(dome);

  const sunPos = SUN_DIR.clone().multiplyScalar(SUN_DISTANCE);

  const bloom = new Mesh(
    new PlaneGeometry(620, 620),
    new MeshBasicMaterial({
      map: radialSprite(),
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  bloom.position.copy(sunPos);
  bloom.lookAt(0, 0, 0);
  scene.add(bloom);
  const bloomMat = bloom.material;

  const disc = new Mesh(
    new SphereGeometry(26, 24, 18),
    new MeshBasicMaterial({ color: 0xfffbe8, fog: false }),
  );
  disc.position.copy(sunPos);
  scene.add(disc);

  // Key light. Kept near the walker so the shadow frustum stays tight; the
  // visual sun above sits far away along the same direction.
  const key = new DirectionalLight(0xffe2b4, 3.1);
  key.castShadow = !lowPower;
  key.shadow.mapSize.set(lowPower ? 1024 : 2048, lowPower ? 1024 : 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 280;
  key.shadow.camera.left = -58;
  key.shadow.camera.right = 58;
  key.shadow.camera.top = 58;
  key.shadow.camera.bottom = -58;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.07;
  scene.add(key);
  scene.add(key.target);

  // Under a closed canopy almost nothing reaches the floor directly, so the
  // sky/bounce fill is doing the real work and has to be generous.
  const hemi = new HemisphereLight(0xcfe4f7, 0x6f5c30, 1.9);
  const ambient = new AmbientLight(0xfff0d4, 0.5);
  scene.add(hemi);
  scene.add(ambient);

  return { key, hemi, ambient, bloomMat, sky: dome.material.uniforms };
}

/* ----------------------------------------------------------------- clouds */

const CLOUD_SPAN = 2600; // wrap width of the drifting band
const WIND = 3.4; // units per second, along +X

// Cumulus read as cumulus because of two things: a flat base where the air
// hits its condensation level, and billowing tops that catch the sun. So the
// puffs of one cloud share a base plane and get taller toward the middle,
// rather than being a symmetrical blob of spheres.
function addClouds(scene, lowPower) {
  const puffGeo = new IcosahedronGeometry(1, lowPower ? 1 : 2);
  const mesh = new InstancedMesh(
    puffGeo,
    new MeshLambertMaterial({ fog: false }),
    (lowPower ? 10 : 18) * 14,
  );

  const top = new Color(0xfffdf7);
  const base = new Color(0xb9bfcd);
  const shade = new Color();
  const puffs = [];
  const clouds = lowPower ? 10 : 18;
  let n = 0;

  for (let i = 0; i < clouds; i += 1) {
    const cx = (hash(i, 3) - 0.5) * CLOUD_SPAN;
    const cz = -900 + hash(i, 11) * 1500;
    const cy = 170 + hash(i, 23) * 150;
    const width = 130 + hash(i, 29) * 190;
    const count = 8 + Math.floor(hash(i, 7) * 6);

    for (let p = 0; p < count; p += 1) {
      // Spread along the cloud's length, tallest in the middle.
      const along = (p / (count - 1) - 0.5) * 2;
      const swell = 1 - along * along * 0.72;
      const h = hash(i * 5 + p, 13);
      const h2 = hash(p, i * 7 + 3);

      const sx = width * (0.16 + swell * 0.2) * (0.8 + h * 0.5);
      const sy = sx * (0.42 + swell * 0.34) * (0.85 + h2 * 0.3);
      const sz = sx * (0.7 + h2 * 0.4);
      const lift = sy * 0.72 + swell * width * 0.05;

      puffs.push({
        x: cx + along * width * 0.5 + (h - 0.5) * width * 0.1,
        y: cy + lift,
        z: cz + (h2 - 0.5) * width * 0.3,
        sx,
        sy,
        sz,
        bob: hash(p, i) * 6.283,
        churn: 0.04 + h * 0.05,
      });

      // Tops catch the light, bases stay cool and grey.
      shade.copy(base).lerp(top, Math.min(1, 0.3 + (lift / width) * 2.4 + h2 * 0.2));
      mesh.setColorAt(n, shade);
      n += 1;
    }
  }

  mesh.count = puffs.length;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);

  return function updateClouds(time) {
    for (let i = 0; i < puffs.length; i += 1) {
      const puff = puffs[i];
      // Steady wind, wrapped, plus a slow bob and churn so the shapes are
      // never quite still.
      let x = puff.x + time * WIND;
      x = ((x + CLOUD_SPAN * 0.5) % CLOUD_SPAN + CLOUD_SPAN) % CLOUD_SPAN - CLOUD_SPAN * 0.5;
      const breathe = 1 + Math.sin(time * puff.churn + puff.bob) * 0.07;

      dummy.position.set(x, puff.y + Math.sin(time * 0.07 + puff.bob) * 3.5, puff.z);
      dummy.rotation.set(0, time * 0.004 + puff.bob, 0);
      dummy.scale.set(puff.sx * breathe, puff.sy * breathe, puff.sz * breathe);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
}

/* ----------------------------------------------------------------- ground */


function groundHeight(x, z, worn, wild) {
  return (
    (fbm(x * 0.045, z * 0.045) - 0.5) * 2.6 +
    // The bare road has been walked into a smooth hollow. The grassy one is
    // still a path -- a shallower trough, and rougher, because less of it has
    // been walked flat.
    (fbm(x * 0.16, z * 0.16) - 0.5) * 0.5 * (1 - worn * 0.7 - wild * 0.3) -
    worn * 0.42 -
    wild * 0.17
  );
}

// Terrain height at any point, path depression included. The walker and the
// poem both stand on this so nothing floats or sinks on the rolling floor.
export function groundAt(x, z) {
  const mix = pathMix(x, z);
  return groundHeight(x, z, mix.worn, mix.wild);
}

// The four stops are hoisted out of the per-vertex loop by `prepare`.
let gFloor = FLOOR_RGB[0];
let gScatter = SCATTER_RGB[0];
let gRoad = ROAD_RGB[0];
let gVerge = VERGE_RGB[0];
let gMottle = 1;

function groundSeason(season) {
  const i = Math.min(3, Math.max(0, season));
  gFloor = FLOOR_RGB[i];
  gScatter = SCATTER_RGB[i];
  gRoad = ROAD_RGB[i];
  gVerge = VERGE_RGB[i];
  // Snow lies evenly, so the mottling eases off in winter.
  gMottle = i === 3 ? 0.3 : 1;
}

function groundColor(n, patch, worn, wild, out) {
  setTriple(out, gFloor);
  mixTriple(out, gScatter, n * 0.55 + patch * 0.35);
  shadeTriple(out, (n - 0.5) * 0.06 * gMottle);
  if (wild > 0.02) {
    mixTriple(out, gVerge, wild * 0.62);
    // Squared, so it draws only down the middle: the bare thread of a track
    // under the grass, rather than an evenly grassed strip that reads as more
    // forest floor. It wanted wear; it has had a little.
    mixTriple(out, gRoad, wild * wild * 0.55);
  }
  if (worn > 0.02) mixTriple(out, gRoad, worn * 0.92);
  return out;
}

// The walk is a long corridor, not a clearing, so the detailed floor is a
// rectangle pushed down-road rather than a square around the origin.
const GROUND_W = 300;
const GROUND_D = 620;
const GROUND_Z = -140;

function addGround(scene, lowPower) {
  const wSeg = lowPower ? 76 : 150;
  const dSeg = lowPower ? 150 : 310;
  const geo = new PlaneGeometry(GROUND_W, GROUND_D, wSeg, dSeg);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, GROUND_Z);
  const pos = geo.attributes.position;
  // The noise is the expensive part and never changes; caching it keeps a
  // season rebuild to palette lookups over 47k vertices.
  const gn = new Float32Array(pos.count);
  const gpatch = new Float32Array(pos.count);
  const gworn = new Float32Array(pos.count);
  const gwild = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const { worn, wild, any } = pathMix(x, z);
    pos.setY(i, groundHeight(x, z, worn, wild));
    gn[i] = fbm(x * 0.35, z * 0.35);
    gpatch[i] = fbm(x * 0.07 + 40, z * 0.07 - 20);
    gworn[i] = worn;
    gwild[i] = wild;
  }

  registerSeasonal(
    geo,
    pos.count,
    false,
    (k, season, out) => groundColor(gn[k], gpatch[k], gworn[k], gwild[k], out),
    groundSeason,
  );

  geo.computeVertexNormals();
  const floor = new Mesh(geo, seasonalMaterial(new MeshLambertMaterial({ side: FrontSide })));
  floor.receiveShadow = true;
  scene.add(floor);

  // Everything past the detailed floor is solid haze anyway; this only keeps
  // the horizon from ever showing the plane's edge.
  const skirtGeo = new PlaneGeometry(2400, 2400);
  skirtGeo.rotateX(-Math.PI / 2);
  const skirt = new Mesh(skirtGeo, new MeshLambertMaterial({ color: 0x7a7a44, side: FrontSide }));
  skirt.position.y = -1.2;
  scene.add(skirt);
}

/* ------------------------------------------------------------------ trees */

const BARK = [0x4a3527, 0x5c4231, 0x3d2d21, 0x6b5340, 0x54402f];

const hue = new Color();

function addTrees(scene, lowPower) {
  const trunkGeo = new CylinderGeometry(0.2, 0.5, 1, 8, 1, true);
  trunkGeo.translate(0, 0.5, 0);
  const canopyGeo = new IcosahedronGeometry(1, 1);

  // No `vertexColors` on any of these: three.js defines USE_COLOR from that
  // flag alone, and with no `color` attribute on the geometry the shader
  // multiplies by the default attribute value (0,0,0) and renders black.
  // InstancedMesh.setColorAt drives USE_INSTANCING_COLOR by itself.
  const trunkMat = new MeshLambertMaterial({ side: DoubleSide });
  // A little emissive keeps the undersides of the crowns from going flat black
  // when the sun is on the far side of them.
  const leafMat = seasonalMaterial(
    new MeshLambertMaterial({ flatShading: true, emissive: new Color(0x171004) }),
    true,
  );

  const spots = [];
  const step = lowPower ? 8.2 : 5.8;
  for (let x = -120; x <= 120; x += step) {
    for (let z = -390; z <= 120; z += step) {
      const jx = x + (hash(x, z) - 0.5) * 3.8;
      const jz = z + (hash(z, x) - 0.5) * 3.8;
      const c = pathCenters(jz);
      // Distance to whichever road is nearer, the worn one counted as the
      // wider of the two. Nothing grows inside the corridor and the stand
      // thickens away from it, so daylight actually reaches the road.
      const clear = Math.min(
        Math.abs(jx - c.worn) * 0.8,
        c.forked ? Math.abs(jx - c.wild) : Infinity,
      );
      if (clear < 3.5) continue;
      const thin = falloff(3.5, 12, clear);
      if (hash(jx * 1.7, jz * 1.3) > 0.18 + thin * 0.62) continue;
      spots.push([jx, jz]);
    }
  }

  const BLOBS = 3;
  const trunks = new InstancedMesh(trunkGeo, trunkMat, spots.length);
  const canopies = new InstancedMesh(canopyGeo, leafMat, spots.length * BLOBS);
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  canopies.castShadow = true;
  canopies.receiveShadow = true;
  canopies.customDepthMaterial = seasonalDepthMaterial();

  const crownPick = new Float32Array(spots.length * BLOBS);
  const crownSat = new Float32Array(spots.length * BLOBS);
  const crownLig = new Float32Array(spots.length * BLOBS);

  let blob = 0;
  spots.forEach(([x, z], i) => {
    const r = hash(x, z);
    const r2 = hash(z, x);
    const scale = 0.7 + r * 0.6; // saplings through full-grown
    const trunkH = (8 + r2 * 6) * scale;
    const girth = (0.55 + r2 * 0.42) * scale;
    const y = groundHeight(x, z, 0, 0) - 0.2;

    dummy.position.set(x, y, z);
    dummy.rotation.set((hash(x * 3, z) - 0.5) * 0.09, r2 * 6.283, (hash(x * 2, z) - 0.5) * 0.09);
    dummy.scale.set(girth, trunkH, girth);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    tint.setHex(BARK[Math.floor(hash(x * 5, z * 5) * BARK.length) % BARK.length]);
    trunks.setColorAt(i, tint);

    // One slot per tree, shaded a little per blob, so a tree reads as a tree
    // rather than a pile of unrelated coloured balls -- and so the whole tree
    // turns together when the season crossfades.
    const pick = hash(z * 7, x * 7);
    // Crowns start two thirds up a bare trunk and stay narrow enough that
    // light and sky still come through the stand.
    const crown = trunkH * 0.66;
    const spread = (1.35 + r * 1.5) * scale;

    for (let c = 0; c < BLOBS; c += 1) {
      const h = hash(x + c * 3.1, z - c * 1.7);
      const h2 = hash(z + c * 2.3, x + c * 4.1);
      const lift = crown + (c / (BLOBS - 1)) * trunkH * 0.28;
      const blobR = spread * (1.08 - c * 0.17) * (0.85 + h * 0.32);

      dummy.position.set(
        x + (h - 0.5) * spread * 0.9,
        y + lift + (h2 - 0.5) * 0.6,
        z + (h2 - 0.5) * spread * 0.9,
      );
      dummy.rotation.set(h * 3.14, h2 * 6.28, h * 1.57);
      dummy.scale.set(blobR, blobR * (0.72 + h2 * 0.3), blobR);
      dummy.updateMatrix();
      canopies.setMatrixAt(blob, dummy.matrix);
      crownPick[blob] = pick;
      crownSat[blob] = (h - 0.5) * 0.05;
      crownLig[blob] = (h2 - 0.5) * 0.13 - c * 0.03;
      blob += 1;
    }
  });

  registerSeasonal(canopyGeo, spots.length * BLOBS, true, (k, season, out) => {
    setTriple(out, pickTriple(CROWN_RGB, season, crownPick[k]));
    saturateTriple(out, crownSat[k]);
    shadeTriple(out, crownLig[k]);
  });

  trunks.instanceMatrix.needsUpdate = true;
  canopies.instanceMatrix.needsUpdate = true;
  if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
  scene.add(trunks);
  scene.add(canopies);
}

/* ------------------------------------------------------------ undergrowth */

function addUndergrowth(scene, lowPower) {
  const geo = new IcosahedronGeometry(0.5, 0);
  const mat = seasonalMaterial(new MeshLambertMaterial({ flatShading: true }));
  const cap = lowPower ? 1800 : 4200;
  const mesh = new InstancedMesh(geo, mat, cap);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const bushPick = new Float32Array(cap);
  const bushSat = new Float32Array(cap);
  const bushLig = new Float32Array(cap);
  let placed = 0;
  for (let guard = 0; placed < cap && guard < 140000; guard += 1) {
    const z = 80 - hash(guard, 17) * 300;
    const lane = pathCenters(z);
    const side = hash(guard, 23);
    const road = lane.forked && side > 0.35 ? lane.wild : lane.worn;
    const x = road + (hash(guard, 9) - 0.5) * 62;
    const mix = pathMix(x, z);
    if (mix.worn > 0.3) continue; // the road not taken is trodden bare
    // Thinned rather than cleared down the middle of the grassy road, so the
    // outline of a path survives the greenery growing over it.
    if (mix.wild > 0.6 && hash(guard, 101) > 0.3) continue;

    const y = groundHeight(x, z, mix.worn, mix.wild);
    const big = hash(guard, 31);
    const w = 0.3 + big * 0.55 + mix.wild * 0.38;

    dummy.position.set(x, y + w * 0.16, z);
    dummy.rotation.set(hash(x, guard) * 0.5, hash(x, z) * 6.283, hash(z, guard) * 0.5);
    dummy.scale.set(w * 1.25, w * (0.4 + big * 0.35), w * 1.25);
    dummy.updateMatrix();
    mesh.setMatrixAt(placed, dummy.matrix);

    bushPick[placed] = hash(guard, 43);
    bushSat[placed] = (big - 0.5) * 0.08;
    bushLig[placed] = (big - 0.5) * 0.09;
    placed += 1;
  }

  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;
  registerSeasonal(geo, cap, true, (k, season, out) => {
    setTriple(out, pickTriple(BUSH_RGB, season, bushPick[k]));
    saturateTriple(out, bushSat[k]);
    shadeTriple(out, bushLig[k]);
  });
  scene.add(mesh);
}

/* ------------------------------------------------------------ leaf litter */

// A pointed almond: two quadratics from base to tip and back. Cheap (five
// triangles) but it reads as a leaf where a rectangle or a pentagon read as
// confetti. Lies in XY; callers rotate it flat if they want it on the ground.
function leafGeometry(length, segments) {
  const shape = new Shape();
  const half = length * 0.5;
  const wide = length * 0.4;
  shape.moveTo(0, -half);
  shape.quadraticCurveTo(wide, -length * 0.1, 0, half);
  shape.quadraticCurveTo(-wide, -length * 0.1, 0, -half);
  return new ShapeGeometry(shape, segments);
}

// Vertex-coloured ground reads as a flat wash up close, because its triangles
// are metres wide. Scattered fallen leaves give the floor grain at the one
// distance the walker actually sees it.
function addLitter(scene, lowPower) {
  const geo = leafGeometry(0.24, 3);
  geo.rotateX(-Math.PI / 2);
  const mat = seasonalMaterial(new MeshLambertMaterial({ side: DoubleSide }));
  const cap = lowPower ? 9000 : 22000;
  const mesh = new InstancedMesh(geo, mat, cap);
  mesh.receiveShadow = true;

  const litterPick = new Float32Array(cap);
  const litterLig = new Float32Array(cap);
  let placed = 0;
  for (let guard = 0; placed < cap && guard < 200000; guard += 1) {
    const z = 80 - hash(guard, 53) * 300;
    const lane = pathCenters(z);
    const side = hash(guard, 59);
    const road = lane.forked && side > 0.5 ? lane.wild : lane.worn;
    const x = road + (hash(guard, 41) - 0.5) * 36;
    const mix = pathMix(x, z);
    const keep = hash(guard, 67);
    // Thickest where no step has trodden them: the grassy fork and the verges.
    if (mix.worn > 0.4 && keep > 0.1) continue;
    if (mix.any < 0.1 && keep > 0.78) continue;

    const r = hash(guard, 79);
    const w = 0.8 + r * 0.75;
    dummy.position.set(x, groundAt(x, z) + 0.03 + r * 0.02, z);
    dummy.rotation.set((hash(x, guard) - 0.5) * 0.5, hash(guard, 83) * 6.283, (hash(z, guard) - 0.5) * 0.5);
    dummy.scale.set(w, 1, w * (0.75 + r * 0.5));
    dummy.updateMatrix();
    mesh.setMatrixAt(placed, dummy.matrix);
    litterPick[placed] = hash(guard, 97);
    litterLig[placed] = (r - 0.5) * 0.09;
    placed += 1;
  }

  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;
  registerSeasonal(geo, cap, true, (k, season, out) => {
    setTriple(out, pickTriple(FALLEN_RGB, season, litterPick[k]));
    shadeTriple(out, litterLig[k]);
  });
  scene.add(mesh);
}

/* -------------------------------------------------------------------- rain */

const RAIN_BOX = 30;
const RAIN_TOP = 17;
const OVERCAST = 0xb6c0c9;

// A spring shower, heaviest through the middle of the season and dry again by
// summer. Nothing else in the year is weather, so this is the one thing that
// happens *to* the walker rather than around them.
function rainAmount(s) {
  return falloff(0.16, 0.52, s) * (1 - falloff(0.92, 1.32, s));
}

function addRain(scene, lowPower) {
  const COUNT = lowPower ? 420 : 1000;
  const geo = new PlaneGeometry(0.016, 0.9);
  const mat = new MeshBasicMaterial({
    color: 0xe2ecf6,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const mesh = new InstancedMesh(geo, mat, COUNT);
  mesh.frustumCulled = false; // it follows the camera, like the drift does
  mesh.visible = false;
  scene.add(mesh);

  // Drops are placed in a ring, never right on the lens: a 0.9m streak a
  // handspan from the camera fills half the screen as a white bar.
  function place(drop, i, seed) {
    const angle = hash(i + seed, 53) * 6.283;
    const radius = 2.6 + hash(i - seed, 59) * (RAIN_BOX * 0.5 - 2.6);
    drop.x = Math.cos(angle) * radius;
    drop.z = Math.sin(angle) * radius;
  }

  const drops = [];
  for (let i = 0; i < COUNT; i += 1) {
    const drop = {
      x: 0,
      y: hash(i, 37) * RAIN_TOP,
      z: 0,
      rate: 6.5 + hash(i, 43) * 4.5,
      len: 0.5 + hash(i, 47) * 0.55,
    };
    place(drop, i, 0);
    drops.push(drop);
  }

  return function updateRain(delta, time, focus) {
    const wet = rainAmount(seasonAt(focus.z));
    mesh.visible = wet > 0.02;
    if (!mesh.visible) return wet;

    mat.opacity = 0.12 + wet * 0.3;
    for (let i = 0; i < COUNT; i += 1) {
      const drop = drops[i];
      drop.y -= drop.rate * delta;
      if (drop.y < -0.4) {
        drop.y = RAIN_TOP;
        place(drop, i, time);
      }
      dummy.position.set(focus.x + drop.x, drop.y, focus.z + drop.z);
      dummy.rotation.set(0, 0, 0.14); // driven very slightly off vertical
      dummy.scale.set(1, drop.len * (0.5 + wet * 0.5), 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    return wet;
  };
}

/* ------------------------------------------------------------------ snow */

// Six points, alternating radius. Leaf-shaped snow was the giveaway that one
// system was standing in for both.
function snowflakeGeometry(size) {
  const shape = new Shape();
  const arms = 6;
  for (let i = 0; i < arms * 2; i += 1) {
    const angle = (i / (arms * 2)) * Math.PI * 2;
    const radius = i % 2 === 0 ? size : size * 0.36;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  return new ShapeGeometry(shape);
}

function addSnow(scene, lowPower) {
  const COUNT = lowPower ? 320 : 760;
  // Basic, not Lambert: snow should stay bright whichever way a flake is
  // turned, rather than going grey on its shaded side.
  const mat = new MeshBasicMaterial({
    color: 0xfdfeff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: DoubleSide,
  });
  const mesh = new InstancedMesh(snowflakeGeometry(0.075), mat, COUNT);
  mesh.frustumCulled = false;
  mesh.visible = false;
  scene.add(mesh);

  const flakes = [];
  for (let i = 0; i < COUNT; i += 1) {
    flakes.push({
      x: (hash(i, 61) - 0.5) * DRIFT_BOX,
      y: hash(i, 67) * DRIFT_TOP,
      z: (hash(i, 71) - 0.5) * DRIFT_BOX,
      rate: 0.32 + hash(i, 73) * 0.34, // gentle: it takes its time coming down
      sway: 0.25 + hash(i, 79) * 0.5,
      phase: hash(i, 83) * 6.283,
      spin: (hash(i, 89) - 0.5) * 0.7,
      size: 0.55 + hash(i, 97) * 0.6,
    });
  }

  return function updateSnow(delta, time, focus) {
    const cold = falloff(2.3, 2.95, seasonAt(focus.z));
    mesh.visible = cold > 0.01;
    if (!mesh.visible) return;
    mat.opacity = cold;

    for (let i = 0; i < COUNT; i += 1) {
      const flake = flakes[i];
      flake.y -= flake.rate * delta;
      if (flake.y < -0.5) {
        flake.y = DRIFT_TOP;
        flake.x = (hash(i + time, 61) - 0.5) * DRIFT_BOX;
        flake.z = (hash(i - time, 71) - 0.5) * DRIFT_BOX;
      }
      const drift = Math.sin(time * flake.sway + flake.phase);
      dummy.position.set(
        focus.x + flake.x + drift * 1.1,
        flake.y,
        focus.z + flake.z + Math.cos(time * flake.sway * 0.8 + flake.phase) * 0.9,
      );
      dummy.rotation.set(0, 0, time * flake.spin + flake.phase);
      dummy.scale.setScalar(flake.size * cold);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
}

/* ------------------------------------------------------------ what falls */

// One system carries blossom, seed fluff, leaves and snow. Which of those it
// is, how many are aloft and how fast they settle all follow the season the
// walker is standing in.
function addDrift(scene, lowPower) {
  const COUNT = lowPower ? 260 : 560;
  const geo = leafGeometry(0.3, 4);
  const mat = new MeshLambertMaterial({ side: DoubleSide, emissive: new Color(0x1f1f22) });
  const mesh = new InstancedMesh(geo, mat, COUNT);
  // These follow the camera, so the cached instance bounding sphere would go
  // stale immediately and cull the whole system.
  mesh.frustumCulled = false;
  const motes = [];

  for (let i = 0; i < COUNT; i += 1) {
    motes.push({
      x: (hash(i, 2) - 0.5) * DRIFT_BOX,
      y: hash(i, 4) * DRIFT_TOP,
      z: (hash(i, 6) - 0.5) * DRIFT_BOX,
      rate: 0.7 + hash(i, 8) * 0.7,
      swirl: 0.5 + hash(i, 10) * 1.4,
      phase: hash(i, 12) * 6.283,
      spin: (hash(i, 14) - 0.5) * 2.4,
      size: 0.75 + hash(i, 18) * 0.6,
      pick: hash(i, 20),
      rank: hash(i, 22), // decides whether this one is aloft at all
    });
  }
  scene.add(mesh);

  let painted = -1;
  function repaint(s) {
    for (let i = 0; i < COUNT; i += 1) {
      seasonPick(DRIFT, s, motes[i].pick, tint);
      mesh.setColorAt(i, tint);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    painted = s;
  }

  return function updateDrift(delta, time, focus) {
    const s = seasonAt(focus.z);
    if (Math.abs(s - painted) > 0.02) repaint(s);

    const density = seasonValue(DRIFT_DENSITY, s);
    const size = seasonValue(DRIFT_SIZE, s);
    const fall = seasonValue(DRIFT_FALL, s);
    // Snow tumbles less and hangs longer than a leaf does.
    const flutter = 1 - falloff(2.45, 3, s) * 0.7;

    for (let i = 0; i < COUNT; i += 1) {
      const mote = motes[i];
      if (mote.rank > density) {
        dummy.scale.setScalar(0);
        dummy.position.set(0, -50, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      mote.y -= mote.rate * fall * delta;
      if (mote.y < -0.5) {
        mote.y = DRIFT_TOP;
        mote.x = (hash(i + time, 2) - 0.5) * DRIFT_BOX;
        mote.z = (hash(i - time, 6) - 0.5) * DRIFT_BOX;
      }

      // The drift stays centred on the walker, so there is always weather
      // close by without simulating the whole wood.
      const wobble = Math.sin(time * mote.swirl + mote.phase) * flutter;
      dummy.position.set(
        focus.x + mote.x + wobble * 0.6,
        mote.y,
        focus.z + mote.z + Math.cos(time * mote.swirl * 0.7 + mote.phase) * 0.5 * flutter,
      );
      dummy.rotation.set(time * mote.spin * flutter, wobble * 2.2, time * mote.spin * 0.6 * flutter);
      dummy.scale.setScalar(mote.size * size);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
}

/* ----------------------------------------------------------------- public */

export function createForest(scene, { lowPower = false } = {}) {
  scene.background = new Color(HAZE);
  scene.fog = new FogExp2(HAZE, 0.0122);
  scene.fog.color = new Color(HAZE);

  const { key, hemi, ambient, bloomMat, sky } = addSky(scene, lowPower);
  const updateClouds = addClouds(scene, lowPower);
  addGround(scene, lowPower);
  addTrees(scene, lowPower);
  addUndergrowth(scene, lowPower);
  addLitter(scene, lowPower);
  const updateDrift = addDrift(scene, lowPower);
  const updateRain = addRain(scene, lowPower);
  const updateSnow = addSnow(scene, lowPower);

  const lightOffset = SUN_DIR.clone().multiplyScalar(130);

  const haze = new Color();
  let baked = -1;

  function turnTo(s) {
    const slot = seasonSlot(s);
    if (slot.i !== baked) {
      baked = slot.i;
      for (const bake of seasonal) bake(slot.i);
    }
    seasonBlend.value = slot.f;
    seasonFull.value = seasonValue(CANOPY_FULL, s);
  }

  turnTo(seasonAt(56));

  return {
    update(delta, time, camera) {
      turnTo(seasonAt(camera.position.z));
      key.target.position.set(camera.position.x, 0, camera.position.z);
      key.position.copy(key.target.position).add(lightOffset);

      // The baked geometry already carries the season it stands in; this moves
      // the light, sky and haze with the walker so the two never disagree.
      const s = seasonAt(camera.position.z);
      seasonColor(HAZE_BY_SEASON, s, haze);
      scene.fog.color.copy(haze);
      scene.background.copy(haze);
      sky.uHaze.value.copy(haze);
      seasonColor(SKY_MID, s, sky.uMid.value);
      seasonColor(SKY_ZENITH, s, sky.uZenith.value);
      seasonColor(SUN_TINT, s, sky.uSunTint.value);
      seasonColor(KEY_TINT, s, key.color);
      key.intensity = seasonValue(KEY_POWER, s);
      seasonColor(HEMI_SKY, s, hemi.color);
      seasonColor(HEMI_GROUND, s, hemi.groundColor);
      seasonColor(AMBIENT_TINT, s, ambient.color);

      // Rain greys everything it falls through, so it is applied on top of the
      // season rather than being another season of its own.
      const wet = updateRain(delta, time, camera.position);
      if (wet > 0.001) {
        washTo(haze, OVERCAST, wet * 0.82);
        washTo(sky.uMid.value, OVERCAST, wet * 0.85);
        washTo(sky.uZenith.value, 0x8d99a6, wet * 0.8);
        washTo(sky.uSunTint.value, OVERCAST, wet * 0.9);
        washTo(key.color, 0xd7dee6, wet * 0.85);
        washTo(hemi.color, 0xc2ccd6, wet * 0.7);
        key.intensity *= 1 - wet * 0.6;
        hemi.intensity = 1.9 + wet * 1.15;
        ambient.intensity = 0.5 + wet * 0.3;
        scene.fog.color.copy(haze);
        scene.background.copy(haze);
        sky.uHaze.value.copy(haze);
      }
      if (wet <= 0.001) {
        hemi.intensity = 1.9;
        ambient.intensity = 0.5;
      }
      bloomMat.opacity = 1 - wet * 0.9;

      updateClouds(time);
      updateDrift(delta, time, camera.position);
      updateSnow(delta, time, camera.position);
    },
  };
}
