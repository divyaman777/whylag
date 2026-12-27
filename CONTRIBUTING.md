# Contributing

## Reporting a mistake

The most useful report is a **wrong answer**: stutterscope names one cause, and you know that it is another one. Use the [bug report form](https://github.com/divyaman777/stutterscope/issues/new/choose). A good report has:

- all of the output of the command with `--json`, or the text of "Copy full report" from the panel
- the browser, the operating system and the graphics chip
- how you know the real cause, for example from a CPU profile
- a page where we can see it. Best of all is a small one that shows only this problem

## Setting up

You need [Node.js](https://nodejs.org) 22 or newer.

```
npm ci
npm test
```

## Tests

| Command | What it checks | What it needs |
|---|---|---|
| `npm test` | The calculations, in a simulated browser with exact times. The types. The package as users get it | Nothing else. One to three minutes |
| `npm run test:cli` | The command, in every browser it finds, or only in those that the variable `STUTTERSCOPE_BROWSERS` names | Chrome, Edge, Chromium or Firefox. Some minutes |
| `npm run test:browser -- firefox details.html unnoticed.html --hidden` | What does not depend on speed: details, and that a game gets the same answers and errors with the library as without it | The browser you name: `chrome`, `edge`, `firefox`, on a Mac also `safari` |
| `npm run test:browser -- firefox all` | The right answer for pages with a known problem | The same, a graphics chip, and a visible window. Leave the computer alone meanwhile |
| `npm run test:warmup` | The warm-up for three.js: counts the shaders of a small game and compares its pictures | Chrome or Firefox, and a graphics chip. About 12 minutes per browser. How to run only a part: see the top of `test/three-warmup/warmup.test.mjs` |

GitHub runs the first three for every change of the code. The other two need a real computer: run `test:browser` before and after you change how something is measured, and `test:warmup` after a change in `src/three-warmup.js`.

## Rules

1. **First a failing test.** Write a test that fails because of the mistake, then correct the code. A test that has never failed proves nothing.
2. Run a new test five times. One that fails now and then is worse than none.
3. After a change in `src`, run `npm run dist` and commit `dist/stutterscope.js` as well: people copy that file from here. `npm test` fails if it is out of date.
4. Every number in the documentation comes from a measurement. Say on which computer and in which browser, how often you repeated it, and what went wrong.
5. The library works without other packages, and in every browser that has WebGL. If a browser lacks a function, the library says what it cannot know instead of guessing.
