// Types for dist/stutterscope.js, the version for the browser console. That is a plain script: it exports nothing and sets a global variable.
// In a TypeScript project that puts this script into a page (for example with Playwright), this line makes the names known:
//
//     import type {} from 'stutterscope/console';

import type { diagnose, paceFrames, PanelOptions, Scope, showPanel } from './index.js';

declare global {

	/** Set this before the script runs, if you need it. `panel: false` records without showing the panel. */
	var stutterscopeOptions: ( PanelOptions & { panel?: boolean | undefined } ) | undefined;

	/** Exists as soon as the script has run. */
	var stutterscope: {
		diagnose: typeof diagnose;
		showPanel: typeof showPanel;
		paceFrames: typeof paceFrames;
		/** The running recorder. */
		scope: Scope;
		/** Removes the panel and ends the recording. Missing if there is no panel. */
		close?: () => void;
	};

}
