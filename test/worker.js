// The part of details.html that runs in a worker: a game loop on an OffscreenCanvas with 80 ms of JavaScript per frame.

import { diagnose } from '../src/diagnose.js';

const gl = new OffscreenCanvas( 64, 64 ).getContext( 'webgl2' );

if ( typeof requestAnimationFrame !== 'function' ) postMessage( { missing: 'no requestAnimationFrame' } );
else if ( gl === null ) postMessage( { missing: 'no WebGL 2' } );
else {

	const raf = globalThis.requestAnimationFrame, scope = diagnose();
	let on = true;
	const loop = () => { gl.clear( gl.COLOR_BUFFER_BIT ); const t = performance.now(); while ( performance.now() - t < 80 ); if ( on ) requestAnimationFrame( loop ); };
	requestAnimationFrame( loop );

	setTimeout( () => {

		on = false;
		const { main, drawnFrames, gpu } = scope.report();
		scope.stop();
		postMessage( { main, drawnFrames, gpu, restored: globalThis.requestAnimationFrame === raf } );

	}, 1200 );

}
