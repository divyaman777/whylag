/**
 * paceFrames() - keeps the GPU queue short, so that the game reacts quickly and does not freeze in bursts when the GPU is too slow.
 *
 *   import { paceFrames } from 'stutterscope';
 *   const pacing = paceFrames();   // before the game starts its loop
 *
 * Browsers let a page prepare new frames while many older ones still wait for the GPU. The player then sees an old picture. This function
 * skips a call of the game loop as long as `maxFrames` drawn frames are unfinished. It does not make the GPU faster.
 *
 * Uses only standard functions: fenceSync in WebGL 2, queue.onSubmittedWorkDone in WebGPU. In WebGL 1 it does nothing. Only loops that draw
 * are held back.
 *
 * @param {Object} [options]
 * @param {number} [options.maxFrames=2] - Frames that may wait for the GPU.
 * @return {{skipped: number, stop: Function}}
 */

import { createPatches } from './patches.js';

const TOO_LONG = 2000; // milliseconds. Rather an old picture than a game that stands still, whatever the reason.

export function paceFrames( { maxFrames = 2 } = {} ) {

	const root = globalThis, raf = root.requestAnimationFrame, caf = root.cancelAnimationFrame, { replace, restore } = createPatches();
	const waiting = [], calls = new Map(), drawing = new WeakSet(); // calls: our number -> the browser's number
	const pacing = { skipped: 0, stop: () => { stopped = true; restore(); } };
	let used = new Set(), current = null, next = - 1, stopped = false;

	const G = root.WebGL2RenderingContext?.prototype;
	for ( const name of [ 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer' ] ) replace( G, name, ( original ) => function () { used.add( this ); return original.apply( this, arguments ); } );
	replace( root.GPUQueue?.prototype, 'submit', ( original ) => function () { used.add( this ); return original.apply( this, arguments ); } );

	const isDone = ( { start, done, gl, sync } ) => done || performance.now() - start > TOO_LONG || ( sync !== null && ( gl.isContextLost() || gl.getSyncParameter( sync, gl.SYNC_STATUS ) === gl.SIGNALED ) );

	const isFull = () => {

		while ( waiting.length > 0 && waiting[ 0 ].every( isDone ) ) for ( const { gl, sync } of waiting.shift() ) if ( sync !== null ) gl.deleteSync( sync );
		return waiting.length >= maxFrames;

	};

	const drawn = () => {

		const frame = [];

		for ( const target of used ) {

			const entry = { start: performance.now(), done: false, gl: null, sync: null };

			if ( target.fenceSync === undefined ) {

				const done = () => { entry.done = true; };
				target.onSubmittedWorkDone().then( done, done );

			} else {

				entry.gl = target;
				entry.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
				target.flush();
				if ( entry.sync === null ) continue; // the context is lost

			}

			frame.push( entry );

		}

		if ( frame.length > 0 ) waiting.push( frame );

	};

	replace( root, 'requestAnimationFrame', () => function ( callback ) {

		if ( typeof callback !== 'function' ) return raf.apply( root, arguments ); // the browser complains

		// Some games pass a new function every time. A loop that was started by a drawing one belongs to it.

		const id = next --, parent = current, own = { draws: false }; // negative: never the same as a number the browser gives out

		const tick = ( time ) => {

			if ( stopped === false && ( drawing.has( callback ) || parent?.draws ) && isFull() ) {

				pacing.skipped ++;
				calls.set( id, raf.call( root, tick ) );
				return;

			}

			calls.delete( id );
			used = new Set();
			current = own;

			try { callback( time ); } finally {

				current = null;
				if ( stopped === false && used.size > 0 ) { own.draws = true; drawing.add( callback ); drawn(); }

			}

		};

		calls.set( id, raf.call( root, tick ) );
		return id;

	} );

	replace( root, 'cancelAnimationFrame', () => ( id ) => {

		caf.call( root, calls.has( id ) ? calls.get( id ) : id );
		calls.delete( id );

	} );

	return pacing;

}
