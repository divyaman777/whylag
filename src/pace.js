/**
 * paceFrames() - keeps the GPU queue short, so that the game reacts quickly and does not freeze in bursts when the GPU is too slow.
 *
 *   import { paceFrames } from 'stutterscope';
 *   const pacing = paceFrames();   // before the game starts its loop
 *
 * Browsers let a page prepare new frames while many older ones still wait for the GPU. The player then sees an old picture. This function
 * skips a call of the game loop as long as `maxFrames` drawn frames are unfinished. It does not make the GPU faster.
 *
 * Uses only standard functions: fenceSync in WebGL 2, queue.onSubmittedWorkDone in WebGPU. Only loops that draw are held back.
 *
 * @param {Object} [options]
 * @param {number} [options.maxFrames=2] - Frames that may wait for the GPU.
 * @return {{skipped: number, stop: Function}}
 */
export function paceFrames( { maxFrames = 2 } = {} ) {

	const raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
	const undo = [], waiting = [], live = new Map(), drawing = new WeakSet();
	const pacing = { skipped: 0, stop };
	let gl = null, queue = null, next = - 1, stopped = false;

	const replace = ( proto, name, make ) => {

		if ( ! proto || typeof proto[ name ] !== 'function' ) return;
		const original = proto[ name ], own = Object.hasOwn( proto, name ), replacement = make( original );
		proto[ name ] = replacement;
		undo.push( () => { if ( proto[ name ] === replacement ) { if ( own ) proto[ name ] = original; else delete proto[ name ]; } } );

	};

	const G = window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype, Q = window.GPUQueue && window.GPUQueue.prototype;

	for ( const name of [ 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements' ] ) {

		replace( G, name, ( original ) => function () { gl = this; return original.apply( this, arguments ); } );

	}

	replace( Q, 'submit', ( original ) => function () { queue = this; return original.apply( this, arguments ); } );

	const isFull = () => {

		while ( waiting.length > 0 ) {

			const entry = waiting[ 0 ];
			if ( entry.sync && ( entry.gl.isContextLost() || entry.gl.getSyncParameter( entry.sync, entry.gl.SYNC_STATUS ) === entry.gl.SIGNALED ) ) { entry.gl.deleteSync( entry.sync ); entry.done = true; }
			if ( entry.done === false ) break;
			waiting.shift();

		}

		return waiting.length >= maxFrames;

	};

	const drawn = () => {

		const entry = { done: false, gl, sync: null };

		if ( queue !== null ) {

			const done = () => { entry.done = true; };
			queue.onSubmittedWorkDone().then( done, done );

		} else {

			entry.sync = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
			gl.flush();
			if ( entry.sync === null ) return; // the context is lost

		}

		waiting.push( entry );

	};

	replace( window, 'requestAnimationFrame', () => ( callback ) => {

		const id = next --; // negative: never the same as a number the browser gives out

		const tick = ( t ) => {

			if ( live.has( id ) === false ) return;

			if ( stopped === false && drawing.has( callback ) && isFull() ) {

				pacing.skipped ++;
				live.set( id, raf.call( window, tick ) );
				return;

			}

			live.delete( id );
			gl = queue = null;

			try { callback( t ); } finally {

				if ( stopped === false && ( gl !== null || queue !== null ) ) { drawing.add( callback ); drawn(); }

			}

		};

		live.set( id, raf.call( window, tick ) );
		return id;

	} );

	replace( window, 'cancelAnimationFrame', () => ( id ) => {

		caf.call( window, live.has( id ) ? live.get( id ) : id );
		live.delete( id );

	} );

	function stop() {

		stopped = true;
		while ( undo.length > 0 ) undo.pop()();

	}

	return pacing;

}
