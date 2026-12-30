# WhyLag

**Tells you why a web game stutters, and how much faster it can get.**

It watches the WebGL and WebGPU functions of the browser. Every engine has to use them, so it does not depend on one engine. Tested with three.js, Babylon.js, PlayCanvas, Unity and Godot in Chrome and Firefox, and with our own test pages in Safari's engine. No dependencies. Nothing leaves your computer.

Its answer for our demo page with the problem "New shaders during play", shortened:

```
108.1 frames per second over 10.1 s. 37 of 1087 frames took longer than 50 ms, the longest 110 ms.
How much shorter the slow frames could be without each cause, at most:
 94%  The page waited for shaders, mostly in getProgramParameter. Build shaders before play. ...
Usual frame: 1 draw calls, 3 vertices. Most data in one frame: 0.0 MiB. Shaders built: 37.
These functions took the most time in the slow frames:
 99%  problems.shader  index.html:70:39
```

An FPS counter tells you *that* a game is slow. This tells you *why*, so you fix the right thing.

## Three ways to use it

**1. Check any game with one command.** It opens the game in a fresh window of your installed browser. Play until it closes.

```
npx --allow-git=root github:divyaman777/whylag https://example.com/game --skip 10 --seconds 30
```

| Option | What it does |
|---|---|
| `--skip 10` | Leaves out the first 10 seconds, the loading screen for example |
| `--seconds 30` | Records for 30 seconds. Ctrl+C ends it early and still prints the answer |
| `--click "Start"` | Waits for the button or link with this text and clicks it before the recording, so the page may also play sound. Repeat it for menus. `--skip` counts from the last click |
| `--runs 3` | Does all of this three times, each time with an empty profile, and gives the middle values |
| `--browser firefox` | `chrome`, `edge`, `chromium`, `firefox`, or the path of one |
| `--browser-flag=--mute-audio` | A switch for the browser itself. Can be repeated |
| `--json` | Prints all numbers, for scripts and AI coding tools. Also `timeline`: frames, longest frame and picture size of every second |

It needs Node.js 22 or later, and Git. npm 12 allows packages from GitHub only with `--allow-git=root`; older versions ignore it, some with a warning. The package will also be on npm.

The answer names the cause and the functions that took the most time. If the game was slower for a while, it also names this stretch, for example `Slowest: second 7 to 10, 21 frames per second.` Seconds count from the opening of the page, or from the end of `--skip`. If a part of the recording is missing, it says why. If the graphics chip may be the limit, a test at the end finds out what keeps it busy. The picture looks wrong during this test, usually for some seconds.

That test needs a slow moment. If the game runs faster at the end than where it was slow, the command waits up to 20 seconds for one. Go back to the slow place meanwhile, if you can. If none comes, the answer says so and names, where possible, the `--seconds` with which the recording ends in the slow part.

**Did a change help?** Record the game before and after it, three times each, and compare:

```
npx --allow-git=root github:divyaman777/whylag localhost:5173 --runs 3 --json > before.json
npx --allow-git=root github:divyaman777/whylag localhost:5173 --runs 3 --json > after.json
npx --allow-git=root github:divyaman777/whylag compare before.json after.json
```

This is the answer for a test page with a film over 24 blurred panels, before and after we hid the panels as the tool had recommended (laptop with an Intel chip, Chrome 159):

```
                               before (3 runs)             after (3 runs)
Frames per second              21.1 (20.6 to 21.1)         165 (165 to 165)            better, +684%
Usual frame                    47.9 ms (47.7 to 48.2 ms)   6.0 ms (6.0 to 6.1 ms)      better, -87%
...
Main cause before: The GPU could not keep up (3 of 3 runs)
Main cause after: nothing was too slow (3 of 3 runs)
```

It says "better" or "worse" only if the ranges do not touch and there are enough runs. With three and three, two equal games would still look like that in one of ten comparisons, in each line. With five and five, in one of 126. It also warns if the browser, the graphics chip or the picture size is not the same.

**2. Check a running game in any browser, Safari too.** Open the developer console, paste the content of [`dist/whylag.js`](dist/whylag.js), and a small panel appears. When you paste for the first time, Chrome and Firefox ask you to type `allow pasting`. In Safari, first switch on "Show features for web developers" in the advanced settings. If the game sits inside another page, select its frame in the console before.

**3. Build it into your game.**

```
npm install --allow-git=root github:divyaman777/whylag
```

```js
import { showPanel } from 'whylag';

if ( location.search.includes( 'debug' ) ) showPanel();
```

Without the panel, also inside a worker:

```js
import { diagnose } from 'whylag';

const scope = diagnose();
// ...play...
console.log( scope.text() );          // or scope.report() for the numbers
console.log( await scope.testGpu() ); // what keeps the GPU busy
```

`testGpu( { wait: 20 } )` waits up to 20 seconds until the game is as slow again as it was in the recording.

Types for TypeScript are included. With npm 12, also write `allow-git=root` into the file `.npmrc` of your project: `npm ci` needs it.

## What it can tell you

| Cause | In plain words | Usual fix |
|---|---|---|
| `shader` | The page waited for shaders | Build them behind the loading screen |
| `building` | The browser was building shaders, the page could not do anything about it | The same, and use fewer different ones |
| `pipeline` | The page waited while creating WebGPU pipelines | Create them before play |
| `read` | The page asked the GPU something and waited for the answer | No `readPixels()` or `getError()` during play |
| `upload` | Copying data to the GPU | Spread it over frames, update only what changed |
| `script` | The page's own JavaScript | Record a CPU profile |
| `gpu` | The GPU could not keep up | Run `testGpu()`, see below |
| `outside` | The page was busy outside its frame function | Look at timers, loading, garbage collection |
| `idle` | Nothing was busy with the game | A frame limit in the code, the browser or the screen, or HTML effects: run `testGpu()` |

It also counts shaders that were built twice, and tells you when the browser draws without a graphics chip.

**The percentages are gains, not time spent.** `54% script` means: without this JavaScript, the slow frames would be up to 54% shorter. They do not add up to 100%, because the page and the GPU work at the same time: 30 ms of JavaScript cost nothing while the GPU needs 50 ms anyway.

**They are upper limits.** If the page needs 50 ms per frame and the GPU 45, `script` is the right answer, but after 10% the GPU is the limit. The report cannot warn you: while the page works without a pause, the browser does not say when the GPU has finished. So fix the first cause, then measure again.

### What keeps the graphics chip busy

`testGpu()` lets the game go on and leaves something out, again and again. What makes the pictures come faster was the reason.

| Answer | What costs the most | Usual fix |
|---|---|---|
| `pixels` | Drawing the pixels | Lower render scale, cheaper full-screen effects |
| `geometry` | The vertices | Simpler models, do not draw what nobody sees |
| `commands` | The number of draw calls | Merge objects, use instancing |
| `effects` | HTML effects over the game, such as `backdrop-filter: blur()`. It names the elements, and says if nobody can see them | Remove them, make them much smaller, or hide what is covered |
| `compositing` | Showing the picture: the browser needs that time | Smaller canvas, no multisampling |
| `other` | New data in every frame, compute shaders | Upload less, compute less |

Glass menus over a game are easy to overlook. On our laptop, one blurred layer over the whole screen costs Firefox about 5 ms for every picture and Chrome 1 to 2 ms, 32 of them 340 ms and 45 ms. A game cannot see this work of the browser by itself.

**They cost the same when nobody sees them,** for example under a film. Firefox draws them anyway, Chrome does if one could see through the cover, as through most canvases. We measured it three times: under a canvas, 24 blurred layers cost Chrome at least 24 ms for every picture, and 5 cost Firefox at least 20 ms. With `visibility: hidden`, the page was as fast as without them.

## For AI coding tools

[`AI-GUIDE.md`](AI-GUIDE.md) tells tools like Claude Code how to find the cause, fix it, and prove with a second measurement that it helped. Copy it into your project.

## Fix shader stutter in three.js

`warmUp()` builds all shaders of a three.js game behind your loading screen, so that they do not interrupt play. It draws one object of every kind with your own `frame` function, a few at a time, and puts everything back.

```js
import { warmUp } from 'whylag/three-warmup';

// ...load the game, keep the loading screen...
const result = await warmUp( {
	renderer, scene,
	frame: () => composer.render(),   // exactly what your game calls to draw one frame
	extra: [ carModel ],              // objects that are added later
	onProgress: ( done ) => { bar.value = done; }
} );
if ( result.complete === false ) console.log( result.missing, result.notDrawn );
// ...start the loop of the game, remove the loading screen
```

It works with `WebGLRenderer` (tested with three.js 0.188 and with r128 from a script tag) and with `WebGPURenderer` (0.188, with WebGPU and with WebGL 2). Complete pages to copy from: [three-webgl.html](https://github.com/divyaman777/whylag/blob/main/examples/three-webgl.html), [three-r128.html](https://github.com/divyaman777/whylag/blob/main/examples/three-r128.html), [three-webgpu.html](https://github.com/divyaman777/whylag/blob/main/examples/three-webgpu.html).

The tests play a small game with all kinds of lights, materials and effects: nothing is built in play any more, and all pictures are the same as without `warmUp()`, pixel by pixel. A bigger one, without → with `warmUp()`:

| | Loading screen | Shaders built in play | Frames over 50 ms | Longest frame in play |
|---|---|---|---|---|
| `WebGLRenderer`, Chrome | 1.05 s → 2.83 s | 33 → 0 | 24 → 0 | 143 ms → 19 ms |
| `WebGLRenderer`, Firefox | 1.09 s → 2.94 s | 33 → 0 | 24 → 0 | 126 ms → 22 ms |
| `WebGLRenderer` r128, Chrome | 1.31 s → 3.76 s | 25 → 0 | 24 → 0 | 158 ms → 20 ms |
| `WebGLRenderer` r128, Firefox | 1.35 s → 3.83 s | 25 → 0 | 24 → 0 | 150 ms → 28 ms |
| `WebGPURenderer` with WebGPU, Chrome | 0.88 s → 1.09 s | 29 → 0 | 25 → 0 | 166 ms → 30 ms |
| `WebGPURenderer` with WebGL 2, Chrome | 1.23 s → 3.65 s | 29 → 0 | 26 → 0 | 240 ms → 27 ms |
| `WebGPURenderer` with WebGL 2, Firefox | 1.41 s → 4.02 s | 29 → 0 | 30 → 0 | 210 ms → 34 ms |

<sub>A drive of 12 seconds through a street with about 600 objects and 55 to 63 shaders, 1920 pixels wide, three.js 0.188 if not said otherwise. Laptop with Linux and an Intel chip, Chrome 159 and Firefox 161, empty caches as on a first visit. Middle value of three runs; the loading times of single runs are at most 6 % away from it. Repeat it with `node test/three-warmup/timing.mjs`.</sub>

- **The loading screen gets longer**, because all shaders are built there, not only those of the first picture. Only fewer different shaders shorten it.
- **In Firefox the picture stops for every shader while it is built**, also with functions that are called asynchronous. Behind the loading screen that means that a bar moves in small jumps. During play it is a stutter, so everything has to be built before.
- **Call it again** behind the next loading screen when the game changes the number of lights, fog, tone mapping or effects, or adds materials that `warmUp()` has never seen: then three.js needs other shaders.
- `renderer.compileAsync()` of three.js alone is not enough: in the same game 29 shaders were still built in play, instead of 33. It leaves out shadows and objects that come later, and a game with post-processing needs other shaders than those for drawing directly to the screen.

## Shorter reaction time

```js
import { paceFrames } from 'whylag';

paceFrames(); // before the game starts its loop
```

If the GPU is too slow, the pictures that the page has ordered wait in a queue, and the player sees an old one. This keeps the queue short, so the game reacts sooner. It does not raise the frame rate.

Measured with a GPU that is too slow, without → with `paceFrames()`:

| | A picture every | From the order until the picture is finished |
|---|---|---|
| Laptop, Chrome, WebGL 2 | 49.5 ms → 49.4 ms | 198 ms → 99 ms |
| Laptop, Chrome, WebGPU | 42.2 ms → 43.6 ms | 177 ms → 88 ms |
| Laptop, Firefox, WebGPU | 45.6 ms → 45.3 ms | 93 ms → 92 ms |
| Mac, Chrome, WebGL 2 and WebGPU | at most 2% longer | 98 to 225 ms → 36 to 129 ms |
| Mac, Safari's engine, WebGPU | at most 2% longer | 180 to 914 ms → 22 to 86 ms |
| Mac, Firefox, WebGPU | at most 2% longer | 40 to 90 ms → 28 to 86 ms |

<sub>Mac: several loads of 20 to 45 ms per picture, measured with the version before the last change of this function.</sub>

- **For WebGL games in Firefox it does nothing.** There, only about two pictures wait anyway. When we held the game back as well, the pictures came up to one picture later.
- **In Safari's engine with WebGL 2** it made no difference. In WebGL 1 it does nothing.
- **If JavaScript is the limit,** the frame rate stays the same: at most 4% difference with three different loads in each browser (laptop, our test page).

## How it works

A frame is over when both the page and the GPU are done with their part. The recorder measures both sides:

- **The page:** the time in your frame function, and in the browser functions that can block it.
- **The GPU:** after each frame a mark is left behind. Later the browser is asked whether the GPU has reached it. The answer only counts if the browser cannot have been late with the news.

From this it calculates for each frame how much shorter it would have been without each cause.

**Waiting or working?** If the GPU is far behind, Chrome stops the page inside an ordinary draw call. From outside, that looks like slow JavaScript. So after a long pause between two draw calls, every WebGL or WebGPU call is timed for a few frames: what passed inside the calls was waiting, the rest was JavaScript. This happens at most every 3 seconds, for at most 5% of the time, and the report leaves out the frames that it made much longer, unless they would have been slow anyway.

## How well it works

**A named cause counts as right only if the game gets faster without it, and more than without anything else, or nearly as much.** So we removed each problem and measured again. On the test pages, the gain also had to fit the reported percentage, within 20 points.

| Tested | Cases | Right |
|---|---|---|
| Test pages with known problems, laptop | 154 | 150 |
| Test pages with known problems, Mac: Chrome, Firefox, Safari's engine | 226 | 224 |
| Scenes in real engines, laptop | 138 | 135 |
| `testGpu()`, laptop | 33 | 33 |
| `testGpu()`, Mac | 33 | 33 |

<sub>Laptop: Intel Core i5-13420H with Intel UHD graphics, Linux, Chrome 159, Firefox 161. Mac: Mac mini with M4, macOS 27.2.1, Chrome 159, Firefox 162, Safari 27.2. Engines: Unity 6000.6 and 2022.3, Godot 4.7, three.js 0.188 and r128, Babylon.js 9.40, PlayCanvas 2.25. December 2026. On the Mac, 1.0.2 itself was tested. On the laptop, the pictures were recorded with the last versions before 1.0.0 and judged by the rules of 1.0.2. How the later changes were tested is in the changelog.</sub>

**Safari itself was not tested.** Its engine was: the WebKit of Safari 27.2 in a small program of our own. The browsers on the Mac were hidden, and still drew 60 pictures per second.

**Where it was wrong:**

- **Test pages, laptop:** the main cause was right in all 154 cases. In 4 of them a percentage did not fit, for example `script` 41% instead of 12% beside 64 MiB of new data.
- **Test pages, Mac:** the wrong cause in 2 of 226 cases, both in Firefox. 128 MiB of new data at once, in a game whose GPU needs 20 ms per picture, was called `gpu` instead of `upload`. Such a frame has two problems, see the limits below.
- **Engines,** all in Firefox: three.js with a texture of 4096 x 4096 pixels that is copied from a canvas in every frame (2 scenes, it said `gpu` instead of `upload`), and a Unity scene with 60,000 draw calls and heavy pixels (it said `outside` in one of two runs, and `testGpu()` found the pixels in both).
- **Harder on purpose, not in the table:** 49 engine scenes in which the page and the GPU are busy at the same time. Right in 46. In the other three, the page needed 82 to 93% as long as the GPU.

**Its own cost:**

- **All the time:** at most 0.2 ms per frame for 5,000 objects, drawn as an engine does it. For 60,000 draw calls and nothing else, 0.5 to 1.4 ms in Chrome and 1.4 to 2 ms in Firefox. In games of real engines with 60,000 draw calls, a frame took at most 0.1 ms longer in Chrome and 1 ms in Firefox.
- **While every call is timed,** so only in games with such long pauses. Measured with a page that does nothing else: with 18,000 calls per frame, it needed 5 to 7 ms instead of 0.7 in Chrome, and 3 to 8 instead of 2 in Firefox. With 180,000 calls it was 45 to 47 instead of 8, and 30 to 32 instead of 13. The frame after that is as fast as before.
- **The command:** a page that is limited by its own JavaScript lost 1 to 2% of its frame rate in Chrome, and 3.6% in Firefox.

Use it for finding problems, not in the version your players get.

## Limits

**Answers that can be wrong or too high**

- **The page and the GPU are nearly equally slow,** within about 10%. It can name either of them, and fixing it helps only until the other one is the limit.
- **A slow GPU can hide behind a busy page.** If the report says `script` or `outside` and names many draw calls, run `testGpu()` as well.
- **Two problems in the same frame,** such as a new shader and a heavy picture, very large uploads and a slow GPU, or new shaders and large uploads in every frame. Then the percentages are less exact, and the wrong one of the two can come first.
- **Reading back in the same frame.** If the page draws and then waits in `readPixels()`, the JavaScript in between can be named although the GPU was busy at the same time. The gain without the reading can be too high as well.
- **Shaders that are built late.** Some graphics drivers build a shader only when something is drawn with it. That looks like a slow GPU. The report gives a hint.
- **Textures from a canvas or an image in Firefox** cost time that no page can see. The report says `gpu` and gives a hint, and `testGpu()` finds out.
- **Games that keep WebGL functions in variables,** such as `const set = gl.uniform4f`, and draw thousands of objects. If the browser stops the page inside such a call, the report can say `script` instead of `gpu`. `testGpu()` found the GPU in our tests, and the command runs it by itself from 3,000 draw calls per picture. Phaser 3 and 4 keep some functions this way, but we saw the wrong answer only on a test page of our own.
- **`testGpu()` is less exact** with render bundles, indirect draw calls, occlusion queries and transform feedback. If it cannot tell whether the geometry or the draw calls cost more, it says `geometry or commands`.

- **"Probably covered by other elements"** means that a picture lies on top, for example a film. WhyLag looks at it once and in some places only, and not at all if it comes from another site. So look yourself before you hide what is below it.

**What it cannot see**

- **Only the command shows which functions are slow,** not the panel or the library. Their names are readable only if the game was built with them. Firefox needs version 154 or newer for this.
- **Games that draw in a worker:** the command sees them in Chrome, Edge and Chromium, not in Firefox.
- **HTML effects of the page around the game,** if the game runs in a worker or inside another page.
- **WebGL 1** cannot tell when the GPU has finished. The time shows up as `idle` there. `testGpu()` finds out more.
- **Clocks that were made imprecise** to protect against tracking (Tor Browser, Firefox with `resistFingerprinting`) are too rough. It says so and names no cause.
- **WebXR** is not supported.

**What it changes in the game**

- **During `testGpu()` the game draws less.** What it draws only once in that time, such as a shadow map that is never updated, stays wrong until the page is loaded again.
- **Started in the middle of a game** whose GPU is too slow, it can stop the game once for a moment.
- **If only the canvas fills the screen,** you can read the panel in Chrome, but not click it. Make an element around the canvas full-screen instead.

**Browsers and computers**

- **The command cannot start Safari.** Paste the console version there.
- **The command waits two minutes** for you to get past a login page. It accepts a certificate that nobody has signed only from your own computer. If your company forbids remote control of the browser, it cannot work.
- **Safari** shows only 30 pictures per second in low power mode, and for a page inside another site until somebody clicks. That is reported as `idle`.
- **Without a screen** (`--headless`), Chrome on Linux draws with the processor, so everything is much slower than for a player. Firefox on Linux has no WebGL then: use `xvfb-run`, or Chrome.
- **Browsers keep built shaders.** To see what a new player sees, use an empty browser profile. The command does that by itself, but the graphics driver may still remember some.
- **Measure in a visible window on a real computer.** Hidden browsers and virtual machines behave differently.
- **Windows:** tested in Chrome, Edge and Firefox, but only on computers without a graphics chip and without WebGPU. Whether the times are right there was not measured. **macOS:** the command was tested in Chrome and Firefox, always without a window. Phones were not tested.

## Development

`npm ci`, `npm test`. [`CONTRIBUTING.md`](CONTRIBUTING.md) explains the tests, [`SECURITY.md`](SECURITY.md) what the tool does with data. MIT licence.
