# Security

## Reporting a problem

Please do not write about a security problem in a public issue. On GitHub, open the "Security and quality" tab of this repository and press "Report a vulnerability". Only you and the maintainer can read that report.

If the button is missing, open an issue that says only that you have found a security problem, without any details.

Fixes go into the newest version.

## What stutterscope does with data

- **The library sends and stores nothing.** `src/*.js` and `dist/stutterscope.js` use no browser function that could. A test checks this. The measurements stay in the page until your code or you read them. The panel's button "Copy full report" copies them to the clipboard.
- **The command sends nothing either.** It starts a browser that is installed on your computer, with an empty temporary profile, puts the recorder into the pages of that window, and deletes the profile at the end. It does not read your own browser profile. The browser and the page you open use the internet as they always do.
- **Look at the output before you publish it.** `--json` contains the full address of the page, the browser and its version, and the name of the graphics chip.
