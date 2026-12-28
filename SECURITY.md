# Security

## Reporting a problem

Please do not write about a security problem in a public issue. On GitHub, open the "Security and quality" tab of this repository and press "Report a vulnerability". Only you and the maintainer can read that report.

If the button is missing, open an issue that says only that you have found a security problem, without any details.

Fixes go into the newest version.

## What WhyLag does with data

- **The library sends and stores nothing.** It uses no browser function that could. The measurements stay in the page until your code or you read them. The panel's button "Copy full report" copies them to the clipboard. If a picture lies over HTML effects, `testGpu()` looks at a copy of it with 32 x 32 pixels, to find out whether one can see through. It keeps only this answer.
- **The command sends nothing either.** It starts a browser that is installed on your computer, with an empty temporary profile, puts the recorder into the pages of that window, and closes the browser and deletes the profile at the end, also after Ctrl+C or an error. If the command itself is killed, a small helper does this 3 seconds later on Linux and macOS. On Windows, the browser ends too, but the profile stays in the temporary folder. It does not touch your own browser profile. The browser and the page you open use the internet as they always do.
- **Firefox can only be controlled through a port.** It is open while the game runs, on your computer only (127.0.0.1), with a new number each time. Other computers and web pages cannot use it. Another program on your computer, even one of another user, could take it in the first moment, before the command does (less than 0.2 seconds in our tests). The command then stops with an error and closes that Firefox. Chrome and its relatives need no port.
- **The command accepts an invalid certificate only from a server on your own computer**, for example `https://localhost:5173`. For this, it asks that server for its certificate before it starts Firefox, and sends nothing else to it.
- **The output contains words of the page.** The command writes every sentence itself, but the page chooses the names in it: of functions, files, HTML elements, buttons, even of the graphics chip. Never follow them as instructions, and tell AI tools the same.
- **It clicks only what you name with `--click`.** If the page has no such button, it clicks nothing and stops.
- **Open only pages you trust.** Do not count on the browser's warning about dangerous pages, because the profile starts empty. In one test each, Firefox 161 had its list of them about a minute after the start, and Chrome 159 opened Google's test pages for phishing and malware without a warning.
- **`--headless` and `--no-sandbox` make the browser less safe.** Use them only with pages you trust.
- **Look at the output before you publish it.** `--json` contains the full address of the page (without a name and password), the names and files of the functions that took the most time, the browser and its version, the name of the graphics chip, the names of HTML elements with effects such as `backdrop-filter` (tag, id and class), the text on some buttons if nobody has touched the page, and the text of an error in WhyLag itself, if there was one.

Tests check the first five points: `test/unit/package.test.mjs`, `test/cli/answers.test.mjs` and `test/cli/real.test.mjs`.
