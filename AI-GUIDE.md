# Guide for AI coding tools: make a web game run smoothly

Copy this file into your project, or add its content to `CLAUDE.md`, `AGENTS.md` or your tool's rules.

## Do not guess why the game is slow. Measure, fix the first cause, measure again.

1. Run `npx stutterscope <address> --skip 10 --seconds 30 --json` in a visible window while the game is being played. Use a computer with a graphics chip. If the report says "draws without a graphics chip", its numbers say nothing about real players.
2. Look at `main`, the cause that matters most. Its details are in `otherCauses` if `steady` is true, and in `causes` if not. If `main` is null, the game ran well: change nothing.
3. Fix that cause only, with the table below. If it has a `hint`, follow the hint first.
4. Run the same command again, at least three times before and three times after. Tell the user both results. If nothing improved, undo the change and say so.

To control the game yourself, add `dist/stutterscope.js` before the page's own scripts (for example with Playwright's `addInitScript`), set `window.stutterscopeOptions = { panel: false }` first, play, and read `window.stutterscope.scope.report()`.

| `cause` | Meaning | What to change |
|---|---|---|
| `shader` | The page waits for a shader | Build all shaders behind the loading screen. Never ask for `LINK_STATUS`, uniforms or attributes right after `linkProgram()` |
| `building` | The browser is building shaders, the page itself is idle | The same, and use fewer different materials |
| `pipeline` | The page waits while creating a WebGPU pipeline | `createRenderPipelineAsync()` before play |
| `read` | The page waits for an answer from the GPU | No `readPixels()`, `getError()`, `finish()` or `getBufferSubData()` during play |
| `upload` | Too much data is copied in one frame | Spread it over frames, compress textures, update only what changed |
| `script` | JavaScript takes too long | Record a CPU profile first |
| `gpu` | The graphics chip is too slow for this picture | Fewer pixels: lower render scale, smaller effect buffers, no multisampling on full-screen passes |
| `outside` | Something else: timers, loading, garbage collection, other programs | Look at timers, `JSON.parse`, image decoding and object creation per frame |

## Rules while writing the game

- Keep the loading screen until every shader the game needs has been built **and drawn once**. This includes shadows, effects, and objects that appear later.
- Do not add or remove lights, or switch fog, shadows or tone mapping during play. In three.js this builds new shaders. Set a light's `intensity` to 0 instead.
- Share materials and geometries. Do not create them in the game loop.
- Limit the render scale, for example `renderer.setPixelRatio( Math.min( devicePixelRatio, 1.5 ) )`, and lower it when `gpu` is the main cause.
- Test in Chrome **and** Firefox, with an empty browser profile. Browsers keep built shaders, so a second visit hides this problem.
