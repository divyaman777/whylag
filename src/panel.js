/**
 * showPanel() - shows the answer of diagnose() on top of the page and refreshes it every two seconds.
 *
 * @param {Object} [options] - `seconds`: how far to look back (default 20), and the options of diagnose().
 * @return {{scope: Object, close: Function}}
 */

import { diagnose } from './diagnose.js';
import { describe } from './explain.js';

export function showPanel( { seconds = 20, ...options } = {} ) {

	const scope = diagnose( options ), box = document.createElement( 'section' ), output = document.createElement( 'div' ), aborter = new AbortController(), { signal } = aborter;
	box.setAttribute( 'aria-label', 'stutterscope' );
	box.style.cssText = 'position:fixed;inset:auto auto 8px 8px;z-index:2147483647;margin:0;max-width:min(560px,calc(100vw - 40px));max-height:calc(100vh - 40px);overflow:auto;box-sizing:border-box;padding:10px 12px;border:0;border-radius:6px;background:#111d;color:#fff;font:13px/1.45 system-ui,sans-serif;white-space:pre-wrap;text-align:left';
	box.append( output );

	const button = ( label, action ) => {

		const b = document.createElement( 'button' );
		b.type = 'button';
		b.textContent = label;
		b.style.cssText = 'margin:8px 8px 0 0;padding:4px 10px;border:1px solid #888;border-radius:4px;background:#333;color:#fff;font:inherit;cursor:pointer';
		b.addEventListener( 'click', action );
		box.append( b );
		return b;

	};

	let message = '', testing = false;

	const refresh = () => {

		if ( testing ) return;
		const r = scope.report( seconds );
		output.textContent = describe( r ) + message;
		test.hidden = [ ...r.causes, ...r.otherCauses ].some( ( c ) => ( c.cause === 'gpu' || c.cause === 'read' || c.cause === 'idle' ) && c.share >= 0.2 ) === false;

	};

	const test = button( 'Test the GPU', async () => {

		if ( testing ) return;
		testing = true;
		message = '';
		output.textContent = 'Testing the GPU for a few seconds. The picture is wrong meanwhile, this is intended.';
		try { await scope.testGpu(); } catch ( error ) { message = '\n' + error.message; }
		testing = false;
		refresh();

	} );

	const copy = button( 'Copy full report', async () => {

		const text = scope.text();
		try { await navigator.clipboard.writeText( text ); copy.textContent = 'Copied'; } catch { console.log( text ); copy.textContent = 'See the console'; }
		setTimeout( () => { copy.textContent = 'Copy full report'; }, 1500 );

	} );

	button( 'Start again', () => { message = ''; scope.reset(); refresh(); } );

	const timer = setInterval( refresh, 2000 );
	const close = () => { clearInterval( timer ); aborter.abort(); box.remove(); scope.stop(); };
	button( 'Close', close );

	// Keep clicks and keys away from the game.

	for ( const type of [ 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel', 'touchstart', 'touchend', 'keydown', 'keyup' ] ) box.addEventListener( type, ( event ) => event.stopPropagation() );

	refresh();
	document.body.append( box );

	// As a popover the panel can be seen above a game that fills the whole screen. It has to be shown again after every change. Chrome takes
	// clicks only inside the full-screen element, so the panel moves into it. If that is the canvas itself, the panel can only be read.

	const show = () => {

		const full = document.fullscreenElement, place = full && /^(canvas|video|iframe|img)$/i.test( full.tagName ) === false ? full : document.body;
		if ( box.isConnected === false ) return;
		if ( box.parentNode !== place ) place.append( box );
		if ( box.popover !== 'manual' ) return;
		if ( box.matches( ':popover-open' ) ) box.hidePopover();
		box.showPopover();

	};

	if ( typeof box.showPopover === 'function' ) box.popover = 'manual';
	show();
	document.addEventListener( 'fullscreenchange', show, { signal } );

	return { scope, close };

}
