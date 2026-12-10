# The Road Not Taken

A walk through a wood, in which Robert Frost's poem arrives one line at a time as you follow the road.

**[▶ Try it live](https://wonjyou.github.io/walking-poem/)**

[![A low-poly wood with a dirt road running ahead and the line "Two roads diverged in a yellow wood," floating over it](docs/screenshot.png)](https://wonjyou.github.io/walking-poem/)

Built with [Three.js](https://threejs.org). No framework, no bundler config beyond a single esbuild
call, and no server required.

## Open it

Walk it online at **https://wonjyou.github.io/walking-poem/**, or double-click `index.html`, or open that file from your browser.

If you change anything under `src/`, rebuild the bundle first:

```bash
npm install
npm run build     # or: npm run watch
```

`app.js` is the built bundle and is committed, which is what lets the page run straight off the
filesystem and deploy as a static site with no build step.

## Walk

- Click anywhere on the cover, or press <kbd>↑</kbd>, to begin. *The Beauty* fades in over 14 seconds.
- **Desktop** — arrow keys or WASD to move and turn, or the scroll wheel to walk (scroll down to go
  forward). Drag the woods to look around, including up at the sun and the clouds. Hover the speaker
  to change volume, click it to mute.
- **Touch** — drag up and down to walk, left and right to turn. The volume slider stays out, since
  there is no hover to open it with.
- The rail down the right edge shows where you are in the poem. Click any mark and the walk travels
  the road to it, the poem fading out and back as you go.
- Muting eases the sound down over about a second rather than cutting it.
- Walk on past the last line and the wood gives out into white. The closing card starts the whole
  thing over from the cover.

## What is in the wood

The road wanders, and forks. The grassy road leaves at the shallower angle, so a walker holding
their line drifts onto it — the one less travelled by is the one you take. It is still a path: a
shallow trough with a bare thread worn down its middle, under grass and bushes growing over it. The
road you didn't take stays trodden smooth and bare. A gentle pull keeps you on whichever you are
nearer; steer and you still cross over.

The walk runs a full year. Blossom and fresh green at the trailhead give way to deep summer, then to
a yellow wood, and finally to bare brown crowns over snow. A shower comes through mid-spring, greying
the light and smothering the sun until it clears. Petals, seed fluff, falling leaves and snow each
have their season; the canopy fills out for summer and thins to bare heads by winter.

One line of the poem is on screen at a time. Every stage of it is a function of where you are
standing rather than of a timer, so it tracks your pace exactly: a line starts small and soft far
down the road, sharpens and grows as you close on it, holds while you reach it, then swells past you
and blurs away — gone before the next begins, with a stretch of empty road between them.

The poem is public domain (1916). The song is *The Beauty*, in `assets/thebeauty.mp3`.

## How it fits together

| File | Holds |
| --- | --- |
| `src/forest.js` | The world: road, ground, trees, undergrowth, litter, weather, sky, light, and the season engine |
| `src/poem.js` | Where each line stands, and how it arrives, holds and leaves |
| `src/walk.js` | Movement, looking, the road's pull, and the rail's jumps |
| `src/audio.js` | Playback, and every volume change as a ramp |
| `src/main.js` | Renderer setup, the frame loop, the rail, the cover and the ending |

Everything the walker sees — poem stations, litter, undergrowth, tree placement, ground height,
every colour — is derived from `pathCenters` / `groundAt` / `seasonAt` in `forest.js` rather than
from authored coordinates. Move the road or the calendar and all of it moves together.

### The season engine

The season belongs to **where the walker is**, not to where each tree stands. An earlier version
baked it per object, which put next winter in the distance while you were still in spring. Now every
seasonal surface carries two colours — the one it has in the current season and the one it has in
the next — and a single `uSeasonBlend` uniform crossfades the whole wood at once. The two attributes
are rebuilt only when a boundary is crossed, three times in a walk.

## Notes for the next change

Five traps, each of which cost real time here:

- **`MathUtils.smoothstep` takes `(x, min, max)` — the value first.** Called the other way round it
  returns a constant, which made `pathMix` report `1.0` everywhere: no trees were placed at all and
  the whole world rendered as one dirt path. `forest.js` uses a local `falloff(edge0, edge1, x)`
  instead, which reads in the usual order.
- **Never set `vertexColors: true` on a material whose geometry has no `color` attribute.** Three.js
  defines `USE_COLOR` from the flag alone, and the shader then multiplies by the default attribute
  value `(0, 0, 0)`, so everything renders black. `setColorAt` needs no flag.
- **`Float32BufferAttribute` copies the array it is given; `BufferAttribute` and
  `InstancedBufferAttribute` do not.** A rebake writing into the original array never reached the
  ground, which rendered black while every instanced surface was fine.
- **Three.js keys the shader program cache on `onBeforeCompile.toString()`.** Every material built by
  one factory has an identical source string, so the first one compiled is handed to all the rest,
  variants included. `customProgramCacheKey` keeps them apart.
- **An `InstancedMesh` caches its instance bounding sphere on the first frustum test.** The drift,
  rain and snow are repositioned around the camera every frame, so that sphere goes stale and the
  whole system is culled the moment you walk away from the start. They set `frustumCulled = false`.

Two more worth knowing:

- `seasonPick` blends the **same slot** of two palettes. Keep each palette ordered light to dark, or
  a pale blossom in slot 4 blends toward the darkest green in slot 4 and passes through mud.
- `SPACING` in `poem.js` must stay wider than `IN_START - OUT_END`, or two lines share the screen.

## Performance

Roughly 1M triangles in 9 draw calls, plus a shadow pass. A season crossing rebuilds ~80k colours on
the main thread; it works in sRGB triples rather than through `Color`, which took that from 73 ms to
under 6 ms.

`lowPower` in `main.js` (a coarse pointer, or a viewport under 620 px on its short side) thins the
trees, halves the shadow map, turns shadows off entirely and caps the pixel ratio. Tune that first
if a device struggles.
