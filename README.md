# stutterscope

**Tells you why a web game stutters, in plain words.** It uses only standard browser functions, so it does not depend on the engine: tested with three.js, Babylon.js, PlayCanvas and plain WebGL and WebGPU. No dependencies. Nothing leaves your computer.

```
Graphics: ANGLE (Intel, Mesa Intel(R) Graphics (RPL-P), OpenGL 4.6), picture 1920 x 894
19.5 frames per second over 20.1 s. 167 of 392 frames took longer than 50 ms, the longest 512 ms.
 54% of the slow time: The page's own JavaScript. Record a CPU profile: ...
 24% of the slow time: The page waited for shaders. Build shaders before play. ...
Shaders built: 136, 86 of them with a text that had been built before.
```

An FPS counter tells you *that* a game is slow. This tells you *why*, so you fix the right thing.

## Three ways to use it

**1. Check any game with one command.** It opens a fresh window of your installed Chrome or Edge. Play until it closes.

```
npx stutterscope https://example.com/game --skip 10 --seconds 30
```

`--skip` leaves out the loading screen. `--json` prints all numbers, for scripts and AI coding tools.

**2. Check a running game in any browser, Firefox too.** Open the developer console, paste the content of [`dist/stutterscope.js`](dist/stutterscope.js), and a small panel appears. If the game sits inside another page, select its frame in the console first.

**3. Build it into your game.**

```js
import { showPanel } from 'stutterscope';

if ( location.search.includes( 'debug' ) ) showPanel();
```

Without the panel:

```js
import { diagnose } from 'stutterscope';

const scope = diagnose();
// ...play...
console.log( scope.text() );       // or scope.report() for the numbers
```

## What it can tell you

| Cause | In plain words | Usual fix |
|---|---|---|
| `shader` | The page waited for shaders | Build them behind the loading screen |
| `building` | The browser was building shaders | The same, and use fewer different ones |
| `pipeline` | The page waited while creating WebGPU pipelines | `createRenderPipelineAsync()` before play |
| `read` | The page waited for an answer from the GPU | No `readPixels()` or `getError()` during play |
| `upload` | Too much data copied at once | Spread it over frames |
| `script` | The page's own JavaScript | Record a CPU profile |
| `gpu` | The GPU could not keep up | Draw fewer pixels |
| `outside` | Timers, loading, garbage collection, other programs | Look outside the game loop |

It also counts shaders that were built twice, and tells you when the browser draws without a graphics chip.

## For AI coding tools

[`AI-GUIDE.md`](AI-GUIDE.md) tells tools like Claude Code how to find the cause, fix it, and prove with a second measurement that it helped. Copy it into your project.

## Fix shader stutter in three.js

For games that use three.js's `WebGPURenderer`, also in its WebGL 2 mode. Builds the shaders behind your loading screen, without freezing the page in Firefox.

```js
import { nonBlockingLinks, warmUp } from 'stutterscope/three-warmup';

const context = canvas.getContext( 'webgl2', { antialias: true } );
nonBlockingLinks( context ); // before the renderer is created
const renderer = new THREE.WebGPURenderer( { canvas, context, forceWebGL: true } );
await renderer.init();
// ...load the game, keep the loading screen...
await warmUp( { renderer, scene, frame: () => pipeline.render(), extra: [ carModel ], onProgress: ( done ) => { bar.value = done; } } );
```

Measured on a published three.js city driving game, on a local copy (first visit, middle of 3 runs, one laptop):

| | Loading screen | Frames per second, first 40 s of play |
|---|---|---|
| Firefox | 15 s → 41 s | 6.6 → 20.6 |
| Chrome | 11 s → 31 s | 10.9 → 21.5 |

**The loading screen gets longer.** Browsers build shaders one after the other, here about 0.1 s each. In our tests, only fewer different shaders shortened it. The game needed five small edits. On WebGPU it is untested, and it uses one private field of three.js (`renderer._pipelines`), tested with 0.186 and 0.188. For `WebGLRenderer`, see [`@adatechnology/game-render-three`](https://www.npmjs.com/package/@adatechnology/game-render-three).

## Shorter reaction time

```js
import { paceFrames } from 'stutterscope';

paceFrames(); // before the game starts its loop
```

When the GPU is too slow, browsers let several finished frames wait, and the player sees an old picture. This lets at most two wait. It does not raise the frame rate.

## How it works

Each slow frame is split into parts that are measured, not guessed: the time inside the drawing functions that can block, and the rest of your frame function. While the page is idle, a light timer checks whether the GPU still has unfinished frames.

## How well it works

Measured on 27 December 2026 on one laptop (Linux, Intel graphics), in visible windows with empty profiles.

- **Known problems:** ten test cases, each with one problem we built in on purpose, or none. Three rounds each in Chrome 159 and Firefox 161: the right cause in 60 of 60, with at least 93% of the time given to it. Two more rounds with the final version: 40 of 40. WebGPU (Chrome only): 6 of 6. For large WebGPU uploads it names the GPU and adds the hint to look at the uploads first.
- **Two published games,** on local copies: its answers match what we had found before with other measurements. In one, the GPU limits the frame rate. In the other, shaders are built again and again during play. Both use three.js.
- **Engines:** normal play, slow JavaScript and new shaders were recognised in small scenes made with Babylon.js 9.40 and PlayCanvas 2.25 (one run each).
- **Its own cost,** middle of 3 runs, lowest and highest in brackets:

| Game | Browser | Without, frames per second | With |
|---|---|---|---|
| Simple scene, limited by the GPU | Chrome | 35.3 (35.2 to 35.6) | 35.5 (35.1 to 35.6) |
| | Firefox | 35.1 (34.9 to 35.2) | 35.1 (35.0 to 35.4) |
| City driving game that builds many shaders | Chrome | 18.9 (17.3 to 19.0) | 18.1 (18.1 to 18.6) |
| | Firefox | 10.5 (10.4 to 10.7) | 12.2 (9.6 to 12.4) |

The second game varies a lot between runs, so a small cost is possible there. Use the tool for finding problems, not in the version your players get.

Not tested: Windows, macOS, phones, Safari, Unity.

Repeat the tests: `npm test` (Chrome) and `node test/run.mjs firefox`.

## Limits

- **It names the kind of problem, not the line of code.** For `script`, record a CPU profile next.
- **WebGL 1** cannot tell when the GPU has finished, so a slow GPU is listed as `outside` there.
- **Games that draw in a worker** are not seen.
- Browsers keep built shaders. To see what a new player sees, use an empty browser profile. The command above does that by itself, but the graphics driver may still remember some.
- Measure in a visible window on a real computer. Hidden browsers and virtual machines behave differently.
