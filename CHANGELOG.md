# Changelog

Follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-28

The first version on npm. 1.0.3 was prepared, but never published. Most of this answers a report about a test of a real web page with 1.0.2.

### Added

- **`--click "Start"`** presses the button or link with this text before the recording, with a real mouse click, also inside frames. It can be repeated for menus.
- **The answer says so if nobody clicked or pressed a key,** because the recording can then show only a waiting screen. It names the buttons that can be seen.
- **`whylag compare before.json after.json`** shows whether a change helped: the middle value and the range of each side, and the main cause before and after. It says "better" or "worse" only if the ranges do not touch and there are enough runs. Otherwise it says "no clear difference" or "too few runs to tell". It warns if the browser, the graphics chip, the picture size or the length is not the same.
- **`--runs 3`** repeats the whole recording, each time with an empty profile, and prints the middle values and the ranges.
- **How the speed changes over time.** The text names the slowest stretch (`Slowest: second 7 to 10, 21 frames per second.`) and says if the picture changed its size. The report has `timeline`, an entry for every second, and `slowest`.
- **Why seconds are missing.** `missing` gives the reason, for example a hidden window. The command also says if the page was loaded again, or that the reason is not known.
- **`testGpu()` says if nobody can see an HTML effect,** because a film or another element lies on top, and recommends `visibility: hidden`. It says "probably" if the cover is a picture. Then it looks at a small copy of this picture first: if one can see through it, the effect does not count as covered. During the test, covered elements are hidden completely, because their blur is only a part of what they cost.

### Changed

- **The GPU is tested where the game is slow.** The command waits up to 20 seconds for such a moment, and so does `testGpu( { wait: 20 } )`. Before, one answer could say "The GPU could not keep up" and "the GPU is fast enough". If no slow moment comes, `gpuTest.faster` is true, and the text has both times.
- `npx whylag` and `npm install whylag` replace the long commands that fetched it from GitHub. Git is not needed any more.
- With `--json`, every entry has `run`, the number of the recording.
- `--help` lists `--browser-flag`.
- `dist/whylag.js` names its version and its license in the first line.
- `SECURITY.md` says plainly that you cannot count on the browser's warning about dangerous pages.

### Fixed

- `testGpu()` blamed the draw calls if the game got faster by itself during the test.
- `canvas` was null in WebGPU. With several canvases, the largest one counts now.
- **Firefox did not always open the game on a very busy computer with Windows,** and the command stopped with `Expected "context" to be a string`. Its first tab was not connected to its window then, and it stayed like that. Or Firefox stopped answering during the start. This happened in 6 of 68 starts, always three at a time. Now the command notices it and starts Firefox again.
- With the command in Chrome, a game in a frame of another site that was scrolled out of sight was said to freeze. On Windows, the report named four seconds of JavaScript (`outside`) that nobody had run.

### Tested

- **Laptop** (Intel chip, Linux, Chrome 159, Firefox 162): all test pages with known problems. Chrome: 74 of 77 cases right. One was wrong (`script` beside 64 MiB of new data, see the README), and of two the library says that it cannot tell. Firefox: 67 of 67, without WebGPU. `testGpu()`: 23 of 23 in both. One page was measured twice, because other work on the laptop had disturbed it the first time. Four of the nine pages ran before the last repair, the one for a game out of sight. In them, the game is always in sight.
- **GitHub's computers** with Windows and Linux, without a graphics chip: the command in Chrome and Firefox, only its basics in Edge (Windows), and in all three everything of the library that does not depend on speed. Windows had no WebGPU there.
- **Mac mini with M4:** the command in Chrome and Firefox without a window, and everything of the library that does not depend on speed in Safari's engine. The times were not measured there again.

## [1.0.2] - 2026-12-28

### Fixed

- **A short `readPixels()` in a game with a slow GPU was called `gpu` in Firefox.** The frame with the question took only a little longer than usual, but a later one waited for all the pictures that the question had held back. This wait now belongs to the question. Three of our recordings had a wrong answer because of this, and all three are right now.
- **Too much `gpu` in a frame with JavaScript between the draw calls of many objects.** The library took over the wait of another frame that had waited longer. In the worst recording it said 18 ms for the GPU where there was nothing to gain. Now it says 5 ms.
- **`testGpu()` could leave one wrong pixel** in the lower left corner of a WebGL game that draws only a part of its canvas, until the game drew there again. The single pixel that the test lets through is now inside the part that the game draws.
- During `testGpu()`, the browser reports a wrong size in `scissor()` or `setScissorRect()` as usual. Before, nobody noticed it.

### Changed

- The list of limits in the README. New: games that keep WebGL functions in variables. Gone: game loops with `setTimeout()` in Chrome. The answer there was right in six of six recordings with 3,000 to 60,000 draw calls, three of them made with 1.0.1.
- A test page waits until the browser draws. In one run on Windows, Firefox did not show a single picture during the first measurement. The library rightly said `idle`, but the test expected something else.

## [1.0.1] - 2026-12-28

### Fixed

- **The command could miss a game that the page opens in a new tab by itself right at the start,** in Chrome and its relatives. Chrome usually blocks such tabs, so this is rare. If the new tab came at a bad moment, the command put the first tab in front of it. A hidden tab does not draw, so the answer was "No game was seen". This happened on Windows. If this moment is forced on Linux, 1.0.0 saw no frame in nine of nine recordings, and 1.0.1 at least 105 in each.
- **On Windows, Edge left a file** (`cv_debug.log`) in the temporary folder.

### Changed

- The tests with real browsers also run on Windows, in Chrome, Edge and Firefox. Each browser gets a computer of its own.
- Only a test that has failed is repeated if the whole computer stood still meanwhile. Before, tests that had passed were repeated too, and on Windows that took more than half an hour.
- If the browser takes the drawing context away from a test page, the page starts again, three times at most, and says so. Chrome does this on Windows computers without a graphics chip.

## [1.0.0] - 2026-12-28

The project was called stutterscope before. Version 0.1.0 still has that name.

**Version 0.1.0 gave wrong answers in the cases listed under "Fixed", although its tests were green.** If you have used it, measure again.

### Added

- **`testGpu()`** finds out what keeps the graphics chip busy by leaving something out: pixels, geometry, draw calls, HTML effects such as `backdrop-filter`, showing the picture, new data. It says so if the times jump too much to tell.
- **The command** also works with Firefox. It names the JavaScript functions that took the most time, and runs `testGpu()` at the end if the graphics chip may be the limit. New options: `--headless`, `--no-sandbox`, `--help`, `--version`. `--browser` also takes a name, not only a path.
- The cause `idle`: nothing was busy with the game. The reason is a frame limit, or HTML effects.
- `warmUp()` works with `WebGLRenderer` too, tested with three.js 0.188 and r128, and was tested with WebGPU. In 0.1.0 it was only for `WebGPURenderer`, and only tested with WebGL 2.
- Works in workers with an OffscreenCanvas, and with Angular (zone.js).
- The report counts draw calls, objects and vertices, and says so when pictures pile up in front of the GPU.
- Types for TypeScript and for the suggestions of editors, also for the console version (`whylag/console`).

### Changed

- `share` now says how much shorter the slow frames could be at most without a cause. In 0.1.0 it was the time that the cause took, and that is something else, because the page and the GPU work side by side.
- After a long pause between two draw calls, every WebGL or WebGPU call is timed for a few frames, at most every three seconds. That tells whether the browser had stopped the page or JavaScript was working.
- `paceFrames()` lets three pictures wait at most, and only two while two are enough. In 0.1.0 it was two. It leaves WebGL games in Firefox alone: only about two pictures wait there anyway, and holding the game back as well made them come up to one picture later.
- Needs Node.js 22 or later. In 0.1.0 it was 20.11.

### Fixed

Wrong answers of 0.1.0:

- **A slow GPU was blamed on a harmless question that waited for it.** In a Godot game with one `getParameter()` per frame, it said `read`. Without that question nothing got faster.
- **In Chrome, a slow GPU was blamed on whatever the page did meanwhile.** One 10 MiB texture per frame was called `upload` 96%, and 30,000 small draw calls `script` 100%. Without them, the frames were 0% and 9% shorter.
- **Uploads from a big buffer were counted as a whole.** In that Godot game it said 1284 MiB, and it was 0.02.
- **JavaScript after an `await`** in the game loop was called `outside`.
- **Waiting in `useProgram()`** was blamed on JavaScript.
- **In Safari,** waiting for shaders was blamed on JavaScript, and in WebGPU a slow GPU was called `outside`.
- **After `stop()`,** `text()` reported a freeze that never happened.

Other mistakes of 0.1.0:

- **`paceFrames()` made WebGPU games slower.** In Firefox 162, code that waits in the same way brought a game from 52 to 19 pictures per second.
- `paceFrames()` did nothing for async game loops, and `maxFrames: 0` stopped the game for ever.
- Bundlers left out `import 'whylag/console'`.

### How the last changes were tested

The table in the README comes from the versions just before 1.0.0. After that, two independent reviews and the measurements led to these changes: slow frames stay in the report also if every call in them was timed, the calls of a game that runs well are never timed, calls inside of other calls count only once, a refused draw call does not end the recording, `testGpu()` is not misled by HTML effects that change by themselves, and `paceFrames()` leaves WebGL in Firefox alone. Each of them has a test that fails without the change.

## [0.1.0] - 2026-12-27

First version. It was not published on npm.
