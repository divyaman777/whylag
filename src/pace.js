/**
 * paceFrames() - keeps the GPU queue short, so that the game reacts quickly and does not freeze in bursts when the GPU is too slow.
 *
 *   import { paceFrames } from 'stutterscope';
 *   const pacing = paceFrames();   // before the game starts its loop
 *
 * Browsers let a page prepare new frames while many older ones still wait for the GPU. The player then sees an old picture. This function
 * holds the game loop back while enough drawn frames are unfinished, and lets it go on as soon as the GPU has finished one. It does not make
 * the GPU faster, and it does not make it wait: if the browser tells late that a frame is finished, one more may wait.
 *
 * Uses only standard functions: fenceSync in WebGL 2, queue.onSubmittedWorkDone in WebGPU. Only loops that draw are held back.
 *
 * It does nothing in WebGL 1, and for WebGL games in Firefox. There, only about two pictures wait anyway. When the loop was held back as well, the
 * time until a picture was finished stayed the same or grew by up to one picture.
 *
 * @param {Object} [options]
 * @param {number} [options.maxFrames=3] - Frames that may wait for the GPU at most. While two are enough to keep it busy, it is two.
 * @return {{skipped: number, stop: Function}} skipped: how often a call of the game loop was held back.
 */

import { createPatches, nativeOf, originalOf } from './patches.js';

const TOO_LONG = 2000; // milliseconds. Rather an old picture than a game that stands still, whatever the reason.
const FORGET = 0.99; // a long pause counts a little less with every frame after it

const running = new Set(); // for each paceFrames(): the function that decides about a refresh of the screen

/** Are the game loops held back at this refresh of the screen? Then their frame is not over yet. */
export const isHolding = ( time ) => { let held = false; for ( const isHeld of running ) if ( isHeld( time ) ) held = true; return held; };

export function paceFrames( { maxFrames = 3 } = {} ) { return holdLoops( maxFrames ); }

/**
 * The same for testGpu(). It gives the browser no new picture for a while, and nobody has checked whether Firefox still lets only two wait then. So
 * it holds WebGL games back there as well (`everywhere`).
 */
export function holdLoops( maxFrames, everywhere = false ) {

	const root = globalThis, { replace, restore } = createPatches(), now = () => performance.now(), later = nativeOf( 'setTimeout' ), soon = nativeOf( 'queueMicrotask' );
	const most = Math.max( 1, maxFrames ), waiting = [], drawing = new WeakSet(), held = new Map(); // held: number of a call that waits for the GPU -> the browser's new number for it, and what to do
	let raf, caf, used = new Set(), current = null, stopped = false, looking = false;
	let refresh = null, full = false, early = false; // the last refresh of the screen, whether its calls are held back, and whether a loop has gone on after it
	let frame = null, began = 0; // what the loops have drawn together, and when they began
	let gpu = 0, pause = 0, freed = 0; // milliseconds that the GPU needs for a frame, and that pass from its end until the page has prepared another, at most. When the page heard of the last one

	const pacing = { skipped: 0, stop: () => { if ( stopped === false ) { stopped = true; running.delete( isHeld ); leave(); } } };
	const leave = () => { if ( stopped && held.size === 0 ) { restore(); channel.port1.close(); } }; // what is held back can still be cancelled until it runs, at the next refresh

	// Firefox before version 164 tells only with the next submit(), or up to 100 ms late, that the GPU has finished. Empty ones help.

	const firefox = Number( /Firefox\/(\d+)/.exec( root.navigator?.userAgent )?.[ 1 ] ), sleepy = firefox < 164, submit = originalOf( root.GPUQueue?.prototype, 'submit' );

	const draws = ( original ) => function () { const result = original.apply( this, arguments ); used.add( this ); return result; }; // not if the browser refuses the call
	const G = firefox > 0 && everywhere === false ? undefined : root.WebGL2RenderingContext?.prototype;
	for ( const name of [ 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer' ] ) replace( G, name, draws );
	replace( root.GPUQueue?.prototype, 'submit', draws );

	// In Safari, a lost device never tells that its work is finished.

	const met = new WeakSet(), lost = new WeakSet(); // devices, and the queues of those that are gone

	replace( root.GPUDevice?.prototype, 'createCommandEncoder', ( original ) => function () {

		if ( this && met.has( this ) === false ) { met.add( this ); this.lost?.then( () => { lost.add( this.queue ); goOn(); } ); }
		return original.apply( this, arguments );

	} );

	// A WebGL context that was lost does not know its old fences any more, also when it has come back. Asking about them would be an error that
	// the game sees.

	const isDone = ( { target, done, sync } ) => done || ( sync === null ? lost.has( target ) : target.isSync( sync ) === false || target.getSyncParameter( sync, target.SYNC_STATUS ) === target.SIGNALED );

	const isFull = () => {

		const t = now();

		while ( waiting.length > 0 && ( waiting[ 0 ].marks.every( isDone ) || t - waiting[ 0 ].end > TOO_LONG ) ) {

			const { end, page, marks } = waiting.shift(), took = t - Math.max( end, freed );
			for ( const { target, sync } of marks ) if ( sync !== null && target.isSync( sync ) ) target.deleteSync( sync );
			pause = Math.max( Math.min( page + took - gpu, ( most - 1 ) * gpu ), FORGET * pause ); // more would make no difference
			gpu += 0.2 * ( took - gpu );
			freed = t;

		}

		// The loop goes on when the GPU has finished the first of them. The others must last until the page has heard about it and has prepared
		// one more, or the GPU has nothing to do. Late news make that longer. Chrome on a Mac tells WebGPU pages up to a whole frame late, because
		// it hears nothing itself while it waits to show the page (CALayerTreeCoordinator::ApplyBackpressure).

		return waiting.length >= most || ( waiting.length - 1 ) * gpu > pause;

	};

	const drawn = () => {

		if ( frame === null ) waiting.push( frame = { end: 0, page: 0, marks: [] } );
		frame.end = now();
		frame.page = frame.end - began;

		for ( const target of used ) {

			const mark = { target, done: false, sync: null };

			if ( target.fenceSync === undefined ) {

				const done = () => { mark.done = true; goOn(); };
				const wake = () => { if ( isDone( mark ) || stopped ) return; submit.call( target, [] ); later.call( root, wake, 4 ); };
				target.onSubmittedWorkDone().then( done, done );
				if ( sleepy ) later.call( root, wake, 0 );

			} else {

				if ( target.isContextLost() ) continue; // Safari would give a fence that is never reached, also not when the context is back
				mark.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
				if ( mark.sync === null ) continue;
				target.flush();

			}

			frame.marks.push( mark );

		}

	};

	// An async frame function goes on after its first `await` in microtasks. These run right after it and belong to it, so what it has drawn is
	// looked at some rounds of them later.

	const settle = () => {

		if ( current !== null && used.size > 0 && stopped === false ) { current.draws = true; drawing.add( current.callback ); drawn(); }
		current = null;

	};

	const follow = ( call, rounds ) => { if ( current !== call ) return; if ( rounds > 0 ) soon.call( root, () => follow( call, rounds - 1 ) ); else settle(); };

	// What is held back goes on right after the news, not only at the next refresh: the GPU could run dry until then. In a hidden page this
	// happens once at most, because the next call comes only when the page is visible again.

	const goOn = () => {

		if ( stopped || held.size === 0 || isFull() ) return;
		full = false;
		early = true;
		frame = null;
		began = now();
		for ( const id of held.keys() ) soon.call( root, () => held.get( id )?.run() ); // each one alone, so that an error in one does not stop the others

	};

	// The first look comes right after the refresh. WebGL sends no news, so it is asked again every millisecond. A message in between, because
	// browsers slow down timers that start each other, Safari to 30 ms.

	const channel = new MessageChannel(), look = () => channel.port2.postMessage( 0 );
	const listen = () => { if ( looking === false ) { looking = true; look(); } };

	channel.port1.onmessage = () => {

		goOn();
		looking = stopped === false && held.size > 0 && waiting.length > 0 && waiting[ 0 ].marks.some( ( { sync } ) => sync !== null );
		if ( looking ) later.call( root, look, 1 );

	};

	const release = ( id ) => { held.delete( id ); leave(); };

	// All calls of one refresh are one frame. They are held back together or not at all.

	const isHeld = ( time ) => {

		if ( time !== refresh ) {

			refresh = time;
			began = now();
			frame = null;

			// What was drawn after the last refresh is shown now. If the loop drew the next picture already, nobody would see this one. It can do so
			// right after the refresh. When the GPU has nothing to do, one picture is given up, to get back to the usual order.

			full = isFull() || ( early && waiting.length > 0 );
			early = false;

		}

		return full;

	};

	running.add( isHeld );

	// Inside the recorder of diagnose(), so that it sees what the game does and not what is held back.

	replace( root, 'requestAnimationFrame', ( original ) => {

		raf = original;

		return function ( callback ) {

			if ( stopped || typeof callback !== 'function' || ( this ?? root ) !== root ) return raf.apply( this, arguments ); // the browser complains about the last two

			// Some games pass a new function every time. A loop that was started by a drawing one belongs to it.

			const parent = current, own = { id: 0, callback, draws: false };

			const run = ( time ) => {

				if ( held.has( own.id ) ) caf.call( root, held.get( own.id ).id );
				settle();
				used = new Set();
				current = own;
				try { callback( time ); } finally { release( own.id ); follow( own, 32 ); }

			};

			const tick = ( time ) => {

				if ( stopped || isHeld( time ) === false || ( drawing.has( callback ) === false && ! parent?.draws ) ) { run( time ); return; }

				// If it goes on before the next refresh, it still gets the time of this one. So the time never runs backwards for the game.

				pacing.skipped ++;
				const zone = root.Zone?.__symbol__ === undefined ? null : root.Zone.current; // Angular has to notice that its code runs
				held.set( own.id, { id: raf.call( root, tick ), run: zone === null ? () => run( time ) : () => zone.run( run, undefined, [ time ] ) } );
				listen();

			};

			return own.id = raf.call( root, tick ); // the game keeps this number, also when the call is held back and gets a new one from the browser

		};

	}, true );

	replace( root, 'cancelAnimationFrame', ( original ) => {

		caf = original;
		return function ( id ) {

			if ( arguments.length === 0 || ( this ?? root ) !== root ) return caf.apply( this, arguments ); // the browser complains
			caf.call( root, held.get( id )?.id ?? id );
			release( id );

		};

	}, true );

	return pacing;

}
