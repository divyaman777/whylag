/**
 * The code that is put into the game's pages and workers before their own code runs, and the questions to it.
 */

import { LIBRARY } from './answers.js';
import { OURS } from './profile.js';

/** In a worker, the recorder calls this function when it starts. */
export const STARTED = '__stutterscopeStarted';

// The recorder gets a private name, because the game may use this library itself.
//
// In a page it starts at once, before the game can keep a browser function for itself. In two places that is too early, and it waits for the
// first canvas instead:
// - A worker gets this code before it has loaded its own. If anything asks for `location` or a WebGL context then, Chrome 159 crashes (tested).
// - A new tab or frame begins as an empty page. The game's page takes over its `window`, but not its document and its frames.

export const RECORDER = `( () => {

const start = () => {

	globalThis.__stutterscope?.scope.stop();
	globalThis.stutterscopeOptions = { panel: false };
	${ LIBRARY }
	Object.defineProperty( globalThis, '__stutterscope', { value: { scope: stutterscope.scope, id: Math.random() }, configurable: true } );
	delete globalThis.stutterscope;
	delete globalThis.stutterscopeOptions;
	globalThis.${ STARTED }?.( '' );

};

if ( globalThis.document && /^(http|file)/.test( location.href ) ) return start();

let started = false;

for ( const canvas of [ globalThis.HTMLCanvasElement?.prototype, globalThis.OffscreenCanvas?.prototype ] ) {

	const original = canvas?.getContext;
	if ( original ) canvas.getContext = function () { if ( started === false ) { started = true; try { start(); } catch { /* the game comes first */ } } return original.apply( this, arguments ); };

}

} )();
//# sourceURL=${ OURS }`;

/** Gives the state of a recorder, or nothing where there is none. Whatever comes from a page goes through answers.js. */
export const SNAPSHOT = `( ( { scope, id } = {} ) => {
	if ( scope === undefined ) return;
	const begun = performance.now(), report = scope.report();
	return { id, address: String( location ), report, hidden: globalThis.document?.visibilityState === 'hidden', ms: performance.now() - begun };
} )( globalThis.__stutterscope )`;

export const RESET = 'globalThis.__stutterscope?.scope.reset()';

/** Finds out in one page what keeps the GPU busy. Gives the result, or the `problem`. */
export const testGpu = ( id ) => `globalThis.__stutterscope?.id === ${ id } ? __stutterscope.scope.testGpu().catch( ( error ) => ( { problem: error.message } ) ) : undefined`;

/** What is wrong with the page that was opened: the status of the server's answer, 404 for example. Nothing if it is all right. Only a page with code can still become a game. */
export const WRONG_PAGE = `( () => {
	if ( globalThis.top !== globalThis ) return;
	if ( location.href === 'about:blank' ) return { why: 'ERR_ABORTED' }; // Firefox does not say it when it gets a file to save
	const why = performance.getEntriesByType( 'navigation' )[ 0 ]?.responseStatus;
	return why >= 400 && document.querySelector( 'canvas' ) === null ? { why, hasCode: document.readyState === 'loading' || [ ...document.scripts ].some( ( x ) => x.src || x.text.trim() ) } : undefined;
} )()`;

/** Is the game there after all, or at least a good page of its own server? A login can be on another one. False if somebody has gone back to the empty page. */
export const isFine = ( host ) => `( () => {
	const isGood = location.host === ${ JSON.stringify( host ) } && performance.getEntriesByType( 'navigation' )[ 0 ]?.responseStatus < 400;
	if ( document.querySelector( 'canvas' ) !== null || ( globalThis.top === globalThis && isGood ) ) return true;
	if ( globalThis.top === globalThis && location.href === 'about:blank' ) return false;
} )()`;

/** Can this browser draw games at all? */
export const ABILITIES = `( async () => {
	const canvas = () => document.createElement( 'canvas' );
	return { webgl: ( canvas().getContext( 'webgl2' ) ?? canvas().getContext( 'webgl' ) ) !== null, webgpu: Boolean( await navigator.gpu?.requestAdapter().catch( () => null ) ), secure: isSecureContext };
} )()`;
