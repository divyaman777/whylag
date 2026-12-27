import { diagnose } from './diagnose.js';

/**
 * showPanel() - shows the answer of diagnose() on top of the page and refreshes it every two seconds.
 *
 * @param {Object} [options] - `seconds`: how far to look back (default 20), and the options of diagnose().
 * @return {{scope: Object, close: Function}}
 */
export function showPanel( { seconds = 20, ...options } = {} ) {

	const scope = diagnose( options ), box = document.createElement( 'div' ), output = document.createElement( 'div' );
	box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:min(560px,calc(100vw - 40px));padding:10px 12px;border-radius:6px;background:#111d;color:#fff;font:13px/1.45 system-ui,sans-serif;white-space:pre-wrap;text-align:left';
	box.append( output );

	const button = ( label, action ) => {

		const b = document.createElement( 'button' );
		b.textContent = label;
		b.style.cssText = 'margin:8px 8px 0 0;padding:4px 10px;border:1px solid #888;border-radius:4px;background:#333;color:#fff;font:inherit;cursor:pointer';
		b.addEventListener( 'click', action );
		box.append( b );
		return b;

	};

	const refresh = () => { output.textContent = scope.text( seconds ); };
	const timer = setInterval( refresh, 2000 );
	const close = () => { clearInterval( timer ); box.remove(); scope.stop(); };

	const copy = button( 'Copy full report', async () => {

		const text = scope.text();
		try { await navigator.clipboard.writeText( text ); copy.textContent = 'Copied'; } catch { console.log( text ); copy.textContent = 'See the console'; }
		setTimeout( () => { copy.textContent = 'Copy full report'; }, 1500 );

	} );
	button( 'Start again', () => { scope.reset(); refresh(); } );
	button( 'Close', close );

	// Keep clicks away from the game.
	for ( const type of [ 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel', 'touchstart' ] ) box.addEventListener( type, ( event ) => event.stopPropagation() );

	refresh();
	( document.body || document.documentElement ).append( box );
	return { scope, close };

}
