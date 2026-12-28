// WhyLag 1.1.0 | MIT License | https://github.com/divyaman777/whylag
// Paste this into the console of a running web game. It adds a small panel that says why the game stutters.
// Nothing leaves your computer.
( () => {

globalThis.whylag?.close?.();

const { originalOf, nativeOf, createPatches } = ( () => {

/**
 * Replaces browser functions and puts them back. All parts of the library share one list, so they can be started and stopped in any order.
 */

const owners = new WeakMap(); // object -> Map( name -> { original, own, layers, current } )

/** The browser's own function, also while it is replaced. */
const originalOf = ( owner, name ) => { const entry = owners.get( owner )?.get( name ); return entry?.layers.length > 0 ? entry.original : owner?.[ name ]; };

/**
 * A browser function for this library's own tasks. In an Angular page, zone.js has replaced some of them, and Angular checks the whole page after
 * every task. That must not happen for these.
 */
const nativeOf = ( name ) => globalThis[ globalThis.Zone?.__symbol__?.( name ) ] ?? originalOf( globalThis, name );

function createPatches() {

	const mine = [];

	// `make` gets the function to call and returns the replacement. The later one gets the call first, except with `inside`.

	const replace = ( owner, name, make, inside = false ) => {

		if ( ! owner || typeof owner[ name ] !== 'function' ) return;

		if ( owners.has( owner ) === false ) owners.set( owner, new Map() );

		const names = owners.get( owner );
		let entry = names.get( name );

		// Other code may have put its own function on top meanwhile. Then that one is the original from now on.

		if ( entry === undefined || entry.current !== owner[ name ] ) {

			entry = { original: owner[ name ], own: Object.prototype.hasOwnProperty.call( owner, name ), layers: [], current: owner[ name ] };
			names.set( name, entry );

		}

		if ( inside ) entry.layers.unshift( make ); else entry.layers.push( make );
		mine.push( { owner, name, entry, make } );
		apply( owner, name, entry );

	};

	const restore = () => {

		while ( mine.length > 0 ) {

			const { owner, name, entry, make } = mine.pop();
			entry.layers.splice( entry.layers.indexOf( make ), 1 );
			if ( owner[ name ] === entry.current ) apply( owner, name, entry );

		}

	};

	return { replace, restore };

}

function apply( owner, name, entry ) {

	const { original, own, layers } = entry;
	let current = original;

	for ( const make of layers ) {

		current = make( current );

		// Some code looks at these two.

		Object.defineProperties( current, { name: { value: name, configurable: true }, length: { value: original.length, configurable: true } } );

	}

	try {

		if ( layers.length === 0 && own === false ) delete owner[ name ]; else owner[ name ] = current;

	} catch { /* a frozen object: it stays as it is */ }

	entry.current = owner[ name ];

}

return { originalOf, nativeOf, createPatches };

} )();

const { isHolding, paceFrames, holdLoops } = ( () => {

/**
 * paceFrames() - keeps the GPU queue short, so that the game reacts quickly and does not freeze in bursts when the GPU is too slow.
 *
 *   import { paceFrames } from 'whylag';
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


const TOO_LONG = 2000; // milliseconds. Rather an old picture than a game that stands still, whatever the reason.
const FORGET = 0.99; // a long pause counts a little less with every frame after it

const running = new Set(); // for each paceFrames(): the function that decides about a refresh of the screen

/** Are the game loops held back at this refresh of the screen? Then their frame is not over yet. */
const isHolding = ( time ) => { let held = false; for ( const isHeld of running ) if ( isHeld( time ) ) held = true; return held; };

function paceFrames( { maxFrames = 3 } = {} ) { return holdLoops( maxFrames ); }

/**
 * The same for testGpu(). It gives the browser no new picture for a while, and nobody has checked whether Firefox still lets only two wait then. So
 * it holds WebGL games back there as well (`everywhere`).
 */
function holdLoops( maxFrames, everywhere = false ) {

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

return { isHolding, paceFrames, holdLoops };

} )();

const { GL_DRAWS, DRAWING_EXTENSIONS, GL_MULTI_DRAWS } = ( () => {

/**
 * The drawing functions of WebGL and its extensions, and which of their arguments tell how much is drawn.
 */

// The number of vertices and of copies

const GL_DRAWS = {
	drawArrays: [ 2 ], drawElements: [ 1 ], drawRangeElements: [ 3 ], drawArraysInstanced: [ 2, 3 ], drawElementsInstanced: [ 1, 4 ],
	drawArraysInstancedANGLE: [ 2, 3 ], drawElementsInstancedANGLE: [ 1, 4 ], drawArraysInstancedBaseInstanceWEBGL: [ 2, 3 ], drawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 4 ]
};

// The extensions these functions belong to, also those below

const DRAWING_EXTENSIONS = [ 'ANGLE_instanced_arrays', 'WEBGL_multi_draw', 'WEBGL_draw_instanced_base_vertex_base_instance', 'WEBGL_multi_draw_instanced_base_vertex_base_instance' ];

// Many objects at once: the list of vertex counts, where it starts, the list of copies, where it starts, and the number of draws

const GL_MULTI_DRAWS = {
	multiDrawArraysWEBGL: [ 3, 4, - 1, - 1, 5 ], multiDrawElementsWEBGL: [ 1, 2, - 1, - 1, 6 ], multiDrawArraysInstancedWEBGL: [ 3, 4, 5, 6, 7 ], multiDrawElementsInstancedWEBGL: [ 1, 2, 6, 7, 8 ],
	multiDrawArraysInstancedBaseInstanceWEBGL: [ 3, 4, 5, 6, 9 ], multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 2, 6, 7, 12 ]
};

return { GL_DRAWS, DRAWING_EXTENSIONS, GL_MULTI_DRAWS };

} )();

const { arrayBytes, uploadSize } = ( () => {

/**
 * How many bytes a call hands to the GPU. Games made with Unity or Godot pass their whole memory together with an offset and a length, so
 * the size of the array alone would be far too much. Pictures count with their size in the texture.
 */

const COMPONENTS = { 0x1902: 1, 0x1903: 1, 0x1906: 1, 0x1907: 3, 0x1908: 4, 0x1909: 1, 0x190A: 2, 0x8227: 2, 0x8228: 2, 0x8C40: 3, 0x8C42: 4, 0x8D94: 1, 0x8D98: 3, 0x8D99: 4 };
const TYPES = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2 };
const PACKED = { 0x8033: 2, 0x8034: 2, 0x8363: 2, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4, 0x84FA: 4, 0x8DAD: 8 }; // one value for the whole pixel

const pixelBytes = ( format, type ) => PACKED[ type ] || ( COMPONENTS[ format ] || 4 ) * ( TYPES[ type ] || 1 );

/** `offset` and `length` count elements of the array. A length of 0 or none means everything behind the offset. */
const arrayBytes = ( data, offset = 0, length = 0 ) => {

	if ( ! data || ! ( data.byteLength > 0 ) ) return 0; // nothing, or a place in a buffer that is on the GPU already
	const unit = data.BYTES_PER_ELEMENT || 1, left = Math.max( 0, data.byteLength - offset * unit );
	return length > 0 ? Math.min( left, length * unit ) : left;

};

const imageBytes = ( width, height, depth, format, type, data, offset ) => {

	if ( ! data || typeof data !== 'object' ) return 0;
	const bytes = width * height * depth * pixelBytes( format, type );
	return data.byteLength >= 0 ? Math.min( bytes, arrayBytes( data, offset ) ) : bytes;

};

const pictureBytes = ( source, format, type ) => {

	const width = source.displayWidth || source.videoWidth || source.naturalWidth || source.width, height = source.displayHeight || source.videoHeight || source.naturalHeight || source.height;
	return width * height * pixelBytes( format, type );

};

const rowsOfBlock = ( format ) => /^(bc|etc2|eac)/.test( format ) ? 4 : Number( /^astc-\d+x(\d+)/.exec( format )?.[ 1 ] ?? 1 ); // compressed textures

const extent = ( size ) => Symbol.iterator in size ? [ ...size ] : [ size.width, size.height, size.depthOrArrayLayers ];

/** Function name -> size, from the arguments of the call. The names are different in WebGL and WebGPU. */
const uploadSize = {

	bufferData: ( a ) => arrayBytes( a[ 1 ], a[ 3 ], a[ 4 ] ),
	bufferSubData: ( a ) => arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	texImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 5 ], a[ 3 ], a[ 4 ] ) : imageBytes( a[ 3 ], a[ 4 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texSubImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 6 ], a[ 4 ], a[ 5 ] ) : imageBytes( a[ 4 ], a[ 5 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texImage3D: ( a ) => imageBytes( a[ 3 ], a[ 4 ], a[ 5 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ] ),
	texSubImage3D: ( a ) => imageBytes( a[ 5 ], a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ], a[ 11 ] ),
	compressedTexImage2D: ( a ) => arrayBytes( a[ 6 ], a[ 7 ], a[ 8 ] ),
	compressedTexSubImage2D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexImage3D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexSubImage3D: ( a ) => arrayBytes( a[ 9 ], a[ 10 ], a[ 11 ] ),

	writeBuffer: ( a ) => a[ 4 ] === 0 ? 0 : arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	writeTexture: ( a ) => {

		const { offset = 0, bytesPerRow, rowsPerImage } = a[ 2 ] || {}, [ , height = 1, depth = 1 ] = extent( a[ 3 ] ), left = a[ 1 ].byteLength - offset;
		return bytesPerRow === undefined ? left : Math.min( left, bytesPerRow * ( rowsPerImage ?? Math.ceil( height / rowsOfBlock( a[ 0 ]?.texture?.format ) ) ) * depth );

	},
	copyExternalImageToTexture: ( a ) => {

		const [ width, height = 1, depth = 1 ] = extent( a[ 2 ] );
		return width * height * depth * 4;

	}

};

return { arrayBytes, uploadSize };

} )();

const { MISSING, MOST_SECONDS, overTime, whatIsMissing, describeTime } = ( () => {

/**
 * How the speed changes over time, and which part of the time was not recorded. One average hides both. No browser functions are used here.
 */

// Why a part of the recording can be missing. The command checks with this table that a page has not made up a reason.

const MISSING = {
	hidden: 'the window was hidden or covered by another one, and browsers stop hidden pages',
	unseen: 'the game was scrolled out of sight, and browsers stop what nobody sees',
	away: 'there was no new picture for a long time although nothing was busy, so probably nobody could see the game',
	question: 'the page had asked a question, and the game stood still until somebody answered',
	test: 'testGpu() was running, and the game is drawn differently then',
	timing: 'the recorder had timed every single call there, and that takes time itself',
	start: 'the page had not shown its first picture yet',
	old: 'only the last part of a long recording is kept, 36,000 frames or some more'
};

const SECOND = 1000; // milliseconds
const WORTH = 500; // milliseconds. What is missing for a shorter time is not worth a word
const MUCH = 0.05; // of the recording. If less is missing, or less than a second, the text says nothing
const MOST_SECONDS = 3600; // in the list. Of a longer recording, it has the last hour

// The slow stretch is what a player would call slow: a state that lasts, and not a single stutter, which the first line of the text names already. So
// three seconds together are compared with the three fastest ones, and they have to be slow without their longest frame as well.
//
// No game is equally fast in every second. Measured with a real one while only its camera turned: 80 recordings in Chrome and Firefox, put together to
// 8,000 recordings of 30 seconds by chance. Only those that had one of two recordings with real stutters in them got a slow stretch. But the first
// three seconds after the start of a real game had 24, 27 and 32 pictures, and later ones 41 to 44. That is less than 0.7 of the fastest three.

const TOGETHER = 3, SLOWER = 0.8;
const ENOUGH = 0.5; // of a second. If less of it was recorded, it does not tell how fast the game was.

const add = ( list, value ) => list.reduce( ( sum, x ) => sum + value( x ), 0 );

/**
 * @param {Object[]} frames - The recorded ones, the oldest first.
 * @param {number} from - The start of the recording in milliseconds, `to`: its end. `low`: with shorter frames, a game is fast enough.
 * @return {Object} `timeline`: what happened in each second, `slowest`: the stretch that a player would call slow, or null, see types/index.d.ts.
 */
function overTime( frames, from, to, low ) {

	const number = Math.max( 0, Math.ceil( ( to - from - 1 ) / SECOND ) ), first = Math.max( 0, number - MOST_SECONDS ); // a last millisecond is no second

	// A frame counts where it began. But `pictures` and `ms` share it out to all the seconds in which it lies. `long`: the frame that has the largest part
	// of a second, `most`: how much that is.

	const seconds = Array.from( { length: number - first }, ( _, i ) => ( { start: from + ( first + i ) * SECOND, frames: 0, longest: 0, pictures: 0, ms: 0, isDrawn: false, long: null, most: 0, picture: null } ) );

	for ( const f of frames ) {

		const end = f.t + f.dt, began = Math.min( number - 1, Math.max( 0, Math.floor( ( f.t - from ) / SECOND ) ) ) - first;
		if ( began < 0 ) continue;

		const s = seconds[ began ];
		s.frames ++;
		s.longest = Math.max( s.longest, f.dt );

		// The largest picture counts. If it gets smaller itself, its new size counts.

		if ( f.picture && ( s.picture === null || f.picture.of === s.picture.of || areaOf( f.picture ) > areaOf( s.picture ) ) ) s.picture = f.picture;

		if ( f.dt === 0 ) { s.pictures ++; s.isDrawn ||= f.drew; } // some browsers tell the time only in rough steps

		for ( let i = began; f.dt > 0 && i < seconds.length && seconds[ i ].start < end; i ++ ) {

			const part = seconds[ i ], ms = Math.min( end, part.start + SECOND ) - Math.max( f.t, part.start );
			part.ms += ms;
			part.pictures += ms / f.dt;
			part.isDrawn ||= f.drew;
			if ( ms > part.most ) { part.most = ms; part.long = f; }

		}

	}

	return {
		timeline: seconds.map( ( s, i ) => ( { second: first + i + 1, frames: s.frames, longestFrameMs: s.longest, recordedMs: Math.round( s.ms ), canvas: s.picture && [ s.picture.width, s.picture.height ] } ) ),
		slowest: slowStretch( seconds, first, low )
	};

}

const areaOf = ( { width, height } ) => width * height;

function slowStretch( seconds, first, low ) {

	// Pictures per millisecond in every three seconds that follow each other. `without`: without the longest frame. If hardly anything is left then, it
	// was a freeze. Nobody knows how fast a game is as long as it does not draw, for example behind a loading screen.

	const rates = seconds.slice( 0, 1 - TOGETHER ).map( ( { start }, i ) => {

		const part = seconds.slice( i, i + TOGETHER ), ms = add( part, ( s ) => s.ms ), pictures = add( part, ( s ) => s.pictures );
		if ( ms < ENOUGH * TOGETHER * SECOND || part.some( ( s ) => s.ms > 0 && s.isDrawn === false ) ) return null;

		const inside = ( f ) => Math.min( f.t + f.dt, start + TOGETHER * SECOND ) - Math.max( f.t, start );
		const longest = part.map( ( s ) => s.long ).filter( Boolean ).reduce( ( a, b ) => inside( b ) > inside( a ) ? b : a ), left = ms - inside( longest );
		return { with: pictures / ms, without: left < ENOUGH * SECOND ? Infinity : ( pictures - inside( longest ) / longest.dt ) / left };

	} );

	const known = rates.filter( Boolean ), limit = Math.min( SLOWER * Math.max( ...known.map( ( x ) => x.with ) ), 1 / low ), least = Math.min( ...known.map( ( x ) => x.without ) );
	if ( known.length === 0 || least >= limit ) return null;

	// All around them that is slow as well belongs to the stretch, also with a better second in between. It begins and ends with a slow second.

	let from = rates.findIndex( ( x ) => x?.without === least ), to = from;
	while ( rates[ from - 1 ]?.with < limit ) from --;
	while ( rates[ to + 1 ]?.with < limit ) to ++;
	const slow = seconds.slice( from, to + TOGETHER ).filter( ( s ) => s.ms >= ENOUGH * SECOND && s.pictures / s.ms < limit );
	if ( slow.length === 0 ) return null;

	const start = seconds.indexOf( slow[ 0 ] ), end = seconds.indexOf( slow[ slow.length - 1 ] ), stretch = seconds.slice( start, end + 1 );
	return { from: first + start + 1, to: first + end + 1, fps: SECOND * add( stretch, ( s ) => s.pictures ) / add( stretch, ( s ) => s.ms ) };

}

/**
 * @param {Array[]} gaps - What was not recorded: `[ why, from, to ]`, `why` is a word from `MISSING`.
 * @return {Object[]} How many seconds are missing for each reason, the most important one first. What is hardly worth a word is left out.
 */
function whatIsMissing( gaps, from, to ) {

	const ms = {};
	for ( const [ why, start, end ] of gaps ) ms[ why ] = ( ms[ why ] ?? 0 ) + Math.max( 0, Math.min( end, to ) - Math.max( start, from ) );
	return Object.entries( ms ).filter( ( x ) => x[ 1 ] >= WORTH ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).map( ( [ why, x ] ) => ( { why, seconds: x / 1000 } ) );

}

/** What the text says about a report: `missing`, and in `changes` what has changed during the recording. Empty if there is nothing to say. */
function describeTime( { seconds, missing, timeline, slowest } ) {

	const all = add( missing, ( x ) => x.seconds ), changes = [];
	const text = all < 1 || all <= MUCH * ( seconds + all ) ? '' : missing.map( ( { why, seconds: s }, i ) => `${ i === 0 ? '' : 'And ' }${ s.toFixed( 1 ) } s${ i === 0 ? ' are missing here' : '' }: ${ MISSING[ why ] }.` ).join( ' ' );

	if ( slowest !== null ) changes.push( `Slowest: second ${ slowest.from }${ slowest.to > slowest.from ? ` to ${ slowest.to }` : '' }, ${ slowest.fps.toFixed( 0 ) } frames per second.` );

	const known = timeline.filter( ( s ) => s.canvas !== null ), changed = known.filter( ( s, i ) => i > 0 && String( s.canvas ) !== String( known[ i - 1 ].canvas ) ), size = ( canvas ) => canvas.join( ' x ' );

	if ( changed.length === 1 ) changes.push( `The picture changed its size in second ${ changed[ 0 ].second }, from ${ size( known[ 0 ].canvas ) } to ${ size( changed[ 0 ].canvas ) }.` );

	if ( changed.length > 1 ) {

		const sizes = known.map( ( s ) => s.canvas ).sort( ( a, b ) => a[ 0 ] * a[ 1 ] - b[ 0 ] * b[ 1 ] );
		changes.push( `The picture changed its size ${ changed.length } times, first in second ${ changed[ 0 ].second }, between ${ size( sizes[ 0 ] ) } and ${ size( sizes[ sizes.length - 1 ] ) }.` );

	}

	return { missing: text, changes };

}

return { MISSING, MOST_SECONDS, overTime, whatIsMissing, describeTime };

} )();

const { CAUSES, COARSE, HINTS, findExtras, findStops, split, savings, habits, summarize, describe } = ( () => {

/**
 * Turns recorded frames into an answer. No browser functions are used here.
 *
 * Two things work on a frame at the same time: the page and the GPU. The frame takes as long as the slower of the two. So the time that
 * was spent on something does not tell what it costs: 30 ms of JavaScript cost nothing while the GPU needs 50 ms anyway. split() tells
 * what was going on in a frame, savings() how much shorter the frame would have been without each cause.
 */


const CAUSES = {
	shader: [ 'The page waited for shaders', 'Build shaders before play. In WebGL, do not use a program or ask for LINK_STATUS, uniforms or attributes right after linkProgram: wait with KHR_parallel_shader_compile, or with a fenceSync where it is missing.' ],
	building: [ 'The browser was building shaders', 'Build all shaders behind the loading screen, or use fewer different ones. During play, ask for only a few at a time.' ],
	pipeline: [ 'The page waited while creating WebGPU pipelines', 'Create all pipelines before play. createRenderPipelineAsync and createComputePipelineAsync keep the page free, but in some browsers the picture still stops until the shaders are ready.' ],
	read: [ 'The page read pixels back or asked the GPU, and waited for the answer', 'Avoid readPixels, getError, finish and getBufferSubData during play. Read through a pixel buffer and a fence.' ],
	upload: [ 'Copying data to the GPU', 'Upload less per frame: spread loading over frames, compress textures, update only what changed.' ],
	script: [ 'The page\'s own JavaScript', 'Record a CPU profile: game logic, scene updates, many separate objects or shader text generation take too long.' ],
	gpu: [ 'The GPU could not keep up', 'Draw fewer pixels (render scale, multisampling, effects), less geometry or fewer draw calls, and no HTML effects such as backdrop-filter over the game. testGpu() measures which of them matters.' ],
	idle: [ 'Nothing was busy with the game: the page and the GPU waited for the next picture', 'The browser, the screen or the game itself limits the frame rate: battery saver, a slow screen, a frame limit in the code, or HTML effects over the game such as backdrop-filter. testGpu() tells whether it is the effects. Safari shows only 30 pictures per second in low power mode, and in a page that is embedded in another site until somebody clicks. If the page needs only slightly more time than one refresh of the screen, a small saving is enough.' ],
	outside: [ 'The page was busy outside its frame function', 'Look at timers, events, loading, decoding, garbage collection and page layout, or at other programs on the computer.' ]
};

const WORK = [ 'shader', 'pipeline', 'read', 'upload', 'script', 'outside' ]; // what keeps the page itself busy
const DRAWS = [ 'gpu', 'idle' ]; // what is no stall
const NEW = [ 'shader', 'building', 'pipeline' ]; // new shaders
const COARSE = 5; // milliseconds. With such a clock nothing can be said.
const MIB = 1048576, MUCH_DATA = 4 * MIB, MANY_DRAWS = 3000; // in one frame
const FEW = 5, MANY = 15, NEAR = 120; // frames that show what is usual, and how far away they may be
const ROW = 7; // pictures that are looked at together, see findExtras()
const SINGLE = 5, SINGLE_MS = 50; // times the usual, and at least so long: a picture that is not like the others
const LONG = 2; // times the copying itself. Waiting for the copies of older data took 1.1 times as long at most, in all browsers.
const STOCK = 3; // pictures. So many can wait for the GPU before a browser holds the page back: about 3 in Firefox and Safari, up to 5 in Chrome.
const FEW_DRAWS = 100, FEW_VERTICES = 1e5; // Every GPU for games does this in about a millisecond.
const SKIPPED = 2.5, SKIP = 10; // times the usual, milliseconds. If the page had nothing to do for so long, the browser has skipped at least one picture.
const STAGES = 2; // of the browser's graphics side
const ALIKE = 1.25; // Two stops are about as long if one takes at most so many times as long as the other.
const TIMING = 0.00025, AGREE = 0.1; // milliseconds that it takes to time a call; parts of a pause. See findStops()
const STREAK = 10, ALWAYS = 0.8, NEVER = 0.1; // frames, and parts of their time. See findStops()
const WAITING = 0.03; // of a frame. If the page waited for less than this, it did not wait for the GPU.
const ASKED = 0.5, NOTICED = 0.25; // of a usual frame. A question that took so long and made its own frame so much longer, see habits()
const LIMITED = 0.15; // The GPU counts as the limit of a frame if it had nothing to do for less than this part of it.
const MOST = 0.67; // of the wait. If copying takes so long, the data is the reason and not the drawing.
const SMALL = 0.1; // of the time that new shaders took
const SHORTER = 0.25; // The shorter ones of a list: a quarter is even shorter.
const HELD_UP = 0.33; // of the additional wait
const COPY_AT_MOST = 1.3; // milliseconds per MiB. The slowest way that was measured: another canvas as a texture, in Firefox on a laptop. The page cannot see how long that takes.
const EASY = 1.2; // If leaving out a question gains nearly as much as something else, it comes first: it costs neither quality nor much work.

const add = ( list, value ) => list.reduce( ( sum, x ) => sum + value( x ), 0 );
const middle = ( list ) => [ ...list ].sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];

// The news about finished pictures often comes in bundles: 60 ms for one, 0 for the next two. So the averages of 5 in a row are compared, and the
// one in the middle is what is usual. A few long ones do not change it. `part`: 0.5 for the middle, less for the shorter ones.

const typical = ( list, part = 0.5 ) => {

	const n = part < 0.5 && list.length < MANY ? 1 : Math.min( FEW, list.length );
	const averages = list.slice( n - 1 ).map( ( _, i ) => add( list.slice( i, i + n ), ( x ) => x ) / n );
	return averages.sort( ( a, b ) => a - b )[ Math.floor( part * ( averages.length - 1 ) ) ];

};

/**
 * What is usual around place `i` of a list: the closest 15 that are alike before it and after it. A game changes, from a menu to a level for
 * example. So the higher value of both sides counts, and if there are some only on one side, nothing can be said. An exception are the beginning
 * and the end of the recording, where nearly nothing is on the other side. If `isAlike` gives undefined, that one does not count at all.
 *
 * `part`: see typical(). If only the shorter ones show what is usual, it is the lower value of both sides.
 */
const around = ( list, i, isAlike, value, part ) => {

	const sides = [ - 1, 1 ].map( ( step ) => {

		const found = [];
		let others = 0;

		for ( let k = i + step; list[ k ] !== undefined && Math.abs( k - i ) <= NEAR && found.length < MANY; k += step ) {

			const alike = isAlike( list[ k ], k );
			if ( alike ) found.push( value( list[ k ] ) ); else if ( alike === false ) others ++;

		}

		return { found, others };

	} );

	const full = sides.filter( ( side ) => side.found.length >= FEW );
	if ( full.length === 0 || full.length === 1 && sides.some( ( side ) => side.found.length < FEW && side.others >= FEW ) ) return null;
	return Math[ part === undefined ? 'max' : 'min' ]( ...full.map( ( side ) => typical( side.found, part ) ) );

};

const largest = ( object ) => Object.keys( object ).reduce( ( a, b ) => object[ b ] > object[ a ] ? b : a );
const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' );

// Where to look first. The command checks with this table that a hint is one of ours and not something that the page has made up, so every number in
// a hint has to come from its argument `n`.

const mixed = ( cause ) => () => `${ CAUSES[ cause ][ 1 ] } New shaders came so often then that it cannot be told how long drawing alone takes. If it is still slow without them, run testGpu().`;

const HINTS = {
	builds: ( n ) => `${ n }% of this was in frames that also built shaders. Look at the shader generation first.`,
	uploads: ( n ) => `${ n }% of this was in frames that also sent 4 MiB or more to the GPU. Look at the uploads first.`,
	making: ( n ) => `${ n }% of this was in frames that also sent 4 MiB or more to the GPU. Look first at how this data is made.`,
	single: () => 'These were single pictures, and they did not draw more than the others. If something appeared for the first time then, the graphics driver has built a shader for it. Some drivers do this only at the first draw call, and Macs again when an old shader is first used with blending or for another kind of render target. Draw such things once while the game loads.',
	data: ( n ) => `These frames also sent about ${ count( n ) } MiB each to the GPU, and that can be the reason. testGpu() measures whether pixels, geometry, draw calls or this data matters.`,
	orders: ( n ) => `These frames had about ${ count( n ) } draw calls. Merge objects that share a material or use instancing first. If that is not enough, record a CPU profile. testGpu() measures whether the GPU limits the game as well.`,
	objects: ( n ) => `These frames drew about ${ count( n ) } objects, and that can be the reason. testGpu() measures whether pixels, geometry or the number of objects matters.`,
	afterwards: ( n ) => `Most of it came directly after the frame function. These frames had about ${ count( n ) } draw calls, and the browser has to work them off there. Merge objects that share a material or use instancing first. testGpu() measures whether the GPU limits the game as well.`,
	shader: mixed( 'shader' ), building: mixed( 'building' ), pipeline: mixed( 'pipeline' ),
	blind: () => 'The page was idle, but WebGL 1 does not show whether the GPU was busy. testGpu() finds out.'
};

/**
 * Building shaders and copying large data is done by the browser's graphics side after the page has ordered it. All the page sees is that such a
 * picture takes longer. This finds out by how much: how much longer the page would have to wait for it than for similar pictures without. The
 * result is written to `f.building` and `f.sending`, for all frames in which the page waited. The page waits inside questions and after the frame
 * function. If there are no similar pictures without large data close by, `f.sending` is null.
 *
 * `now` counts for pictures that are not finished yet, `before` is when the GPU had finished what came before these frames.
 *
 * `f.stalled`: the page had nothing to do for much longer than usual, because the browser was too busy with new shaders to show a picture. That
 * happens in Chrome if a page asks for many pipelines at once. And WebGL 1 does not tell when the GPU has finished, so there it looks like this too.
 *
 * `f.drawing`: how long the GPU needs for the pictures around this one at least, also while an effect makes them heavier.
 *
 * `f.mixed`: too many pictures there have something to do with new shaders or large data. So nobody can tell how long drawing alone takes.
 *
 * `f.single`: the page waited for a single picture that took far longer than all around it, although it draws about as much.
 *
 * `f.blocked`: how long an upload had to wait for older pictures. Large data has to wait for room until the graphics process has worked off what
 * came before. If that takes much longer than the copying, and the last picture was still not finished afterwards, then it is held up by the GPU.
 */
function findExtras( frames, now, before = 0 ) {

	const pictures = [], mayBuild = ( f ) => f !== undefined && ( f.fresh || f.creating ), isFresh = ( f, i ) => mayBuild( f ) || mayBuild( frames[ i - 1 ] ) || mayBuild( frames[ i - 2 ] );

	frames.forEach( ( f, i ) => {

		f.building = f.stalled = f.blocked = f.drawing = 0;
		f.sending = null;
		f.mixed = f.single = false;
		if ( f.idle <= SKIP || isFresh( f, i ) === false ) return;
		const idle = ( x ) => x.idle, usual = around( frames, i, ( x, k ) => isFresh( x, k ) === false, idle ) ?? around( frames, i, () => true, idle, SHORTER ) ?? 0;
		if ( f.idle > SKIPPED * usual && f.idle - usual > SKIP ) f.stalled = f.idle - usual;

	} );

	for ( const f of frames ) {

		if ( f.marked === false ) continue; // WebGL 1
		const from = Math.max( before, f.sent ), until = Math.max( from, f.end || now );
		pictures.push( { f, from, until, ms: f.readWait + until - from, cause: null, least: 0 } );
		if ( f.uploadWait > LONG * ( f.upload - f.uploadWait ) && before - f.sent > 0.5 * f.dt ) f.blocked = f.uploadWait;
		before = until;

	}

	const own = ( x ) => x.ms, busyPage = ( { f } ) => f.dt - f.waited - f.idle, isSpecial = ( f ) => mayBuild( f ) || f.bytes >= MUCH_DATA;
	const isLess = ( f, most ) => mayBuild( f ) === false && f.bytes <= most, similar = ( f ) => Math.max( MUCH_DATA, ALIKE * f.bytes );

	// A picture of the menu does not show how long one of the level would take without new data. So only pictures that draw about as much count.

	const isClose = ( a, b, few ) => Math.max( a, b ) <= 2 * Math.min( a, b ) + few;
	const isScene = ( a, b ) => isClose( a.draws, b.draws, FEW_DRAWS ) && isClose( a.vertices, b.vertices, FEW_VERTICES );

	// While Chrome's graphics process builds a shader or copies large data, it does not even tell that older pictures are finished. The news about
	// all of them comes afterwards. So the pictures that were not finished when such work was ordered are looked at together with this one: the page
	// has to wait for as long as the latest of them is behind its usual time.

	let cause = null;

	for ( const p of [ ...pictures ].reverse() ) {

		if ( cause !== null && p.until > cause.f.sent && isLess( p.f, mayBuild( cause.f ) ? similar( cause.f ) : cause.f.bytes / FEW ) ) p.cause = cause;
		else if ( isSpecial( p.f ) ) cause = p;

	}

	// An effect can make some pictures heavier, although as much is drawn as before. How to know that it was not the new shader or the new data? A shader
	// delays the news about one picture: the oldest one that is not finished. Large data delay its own as well, because the GPU has to copy too. And
	// if the page itself is busy for longer than in the other frames, it hears late of one. All others come in time or at once. So if more pictures
	// than that took long, one after the other, then drawing them took so long.

	// If the news of several pictures comes together, the first one seems to have taken all the time. The others prove nothing.

	const isMeasured = ( { f, from, until } ) => until - from >= 1 || from <= f.sent;

	const rows = pictures.map( ( _, from ) => {

		const row = pictures.slice( from, from + ROW ), times = row.map( ( x ) => x.until - x.from ).sort( ( a, b ) => b - a ), most = middle( row.map( busyPage ) ) + SKIP;
		let late = 0; // how many of them can be late for such a reason. What was ordered before the last one was finished counts as well.
		for ( let k = from; k < pictures.length && ( k < from + ROW || pictures[ k ].f.sent < row[ row.length - 1 ].until ); k ++ ) if ( isSpecial( pictures[ k ].f ) || busyPage( pictures[ k ] ) > most ) late += pictures[ k ].f.bytes >= MUCH_DATA ? 2 : 1;
		const rest = times.slice( late ), isEven = rest.length > 0 && times[ times.length - 1 ] > 0.5 * times[ 0 ], isEnough = rest.length >= 3 || isEven;
		return { isKnown: isEven || row.filter( isMeasured ).length - late >= 3, ms: isEnough ? add( rest, ( ms ) => ms ) / rest.length : 0, wait: middle( row.map( ( x ) => x.f.readWait ) ) };

	} );

	pictures.forEach( ( p, k ) => {

		const near = rows.slice( Math.max( 0, k - ROW + 1 ), k + 1 ), { ms, wait } = near.reduce( ( a, b ) => b.ms > a.ms ? b : a );
		p.f.drawing = ms;
		p.f.mixed = near.every( ( row ) => row.isKnown === false );
		p.least = ms + wait;

	} );

	let i = 0, group = [];

	// The frames that a picture was on its way in. The pictures have to come in their order.

	const during = ( from, until ) => {

		while ( i < frames.length && frames[ i ].t + frames[ i ].dt <= from ) i ++;
		let k = i;
		while ( k < frames.length && frames[ k ].t < until ) k ++;
		return frames.slice( i, k );

	};

	pictures.forEach( ( { f, from, until }, k ) => {

		if ( until - from < SINGLE_MS || isSpecial( f ) ) return;
		const usual = ( length ) => around( pictures, k, ( x ) => isScene( x.f, f ) ? true : undefined, length ), ms = usual( ( x ) => x.until - x.from ), waited = during( from, until );

		// If no frame had to wait longer than all the others, only the news was different.

		if ( ms !== null && until - from > SINGLE * ms && waited.some( ( x ) => x.dt > 2 * usual( ( y ) => y.f.dt ) ) ) for ( const x of waited ) x.single = true;

	} );

	i = 0;

	pictures.forEach( ( p, k ) => {

		group.push( p );
		if ( p.cause !== null ) return;
		const together = group, { f } = p, find = ( most ) => around( pictures, k, ( x ) => isScene( x.f, f ) ? x.cause === null && isLess( x.f, most ) : undefined, own );
		group = [];
		if ( isSpecial( f ) === false ) return;

		// If something is being built all the time, there are no pictures without. But building stops only some of them, so the shorter ones show what is
		// usual.

		let usual = f.bytes >= MUCH_DATA ? find( f.bytes / FEW ) : null;
		const measured = usual !== null;
		if ( mayBuild( f ) ) usual ??= find( similar( f ) ) ?? around( pictures, k, ( x ) => isScene( x.f, f ) ? x.f.bytes <= similar( f ) : undefined, own, SHORTER ) ?? typical( pictures.filter( ( x ) => isScene( x.f, f ) ).map( own ), SHORTER );
		if ( usual === null ) return;
		usual = Math.max( usual, p.least );

		// How far they are behind. This work is not the reason for what was late already when it was ordered. But if a later picture is in time again,
		// only the news was late.

		let behind = 0, most = 0;
		const late = together.map( ( x ) => behind += x.ms - usual ), since = together[ 0 ].until - f.sent + f.readWait, earlier = Math.max( 0, Math.min( late[ 0 ] - since, ...late ) );
		const extra = together.map( ( x, n ) => { const ms = Math.min( late[ n ] - earlier, n === 0 ? since : Infinity ), more = Math.max( 0, ms - most ); most += more; return [ x, more ]; } ); // [ picture, how much more it is behind than those before it ]

		// `data`: which part of it is copying. None if the other pictures have as much data.

		const data = most === 0 || f.bytes >= MUCH_DATA && measured === false ? 0 : mayBuild( f ) ? Math.min( 1, Math.max( f.gpuCopy, f.copy ) / most ) : 1;
		if ( measured ) f.sending ??= 0;

		const share = ( f, ms ) => {

			if ( measured ) f.sending = ( f.sending ?? 0 ) + ms * data;
			f.building += ms * ( 1 - data );

		};

		// The graphics process begins with such work before it draws the picture.

		for ( let [ { from, until }, rest ] of extra ) {

			from = Math.max( from, f.sent );
			const waits = [ [ f, until === p.until ? f.readWait : 0 ], ...during( from, until ).map( ( x ) => [ x, Math.min( until, x.t + x.dt ) - Math.max( from, x.t ) ] ) ];
			for ( const [ x, wait ] of waits ) { const ms = Math.min( rest, wait ); if ( ms > 0 ) share( x, ms ); rest -= ms; }

		}

	} );

}

/**
 * Finds out which long pauses were the browser, which holds the page back until the GPU has caught up: `f.stops` between draw calls, `f.strayStops` the
 * same outside the frame function, `f.heldStops` directly after it. From outside they look like work of the page.
 *
 * In some frames every single call was timed, see plan() in diagnose.js. There it is known: what was inside of the calls was waiting, and the rest was
 * work. The other frames with a pause of about the same length are like the nearest one of those. Timing very many calls takes long itself, so the page
 * waits that much less in one of these frames, or more in the next. That counts only if all of them agree: if other programs keep the computer busy,
 * they interrupt the page inside of calls too. `known`: such frames from before.
 *
 * If no frame like that was timed, for example because such a pause came only once, there are two other proofs. Both need a page that did not wait
 * anywhere else, because otherwise it had time left for this work.
 *
 * The first one is the number of pictures that the GPU's side has not finished when the page has ordered the next one. That side has two stages which
 * work at the same time, the graphics process and the GPU. If the page is the slowest of the three, a picture has passed both after two frames at the
 * latest. So if two older ones are still open, and not fewer than before, the page is not the slowest: it was held back.
 *
 * The second one needs some frames in a row. Two cannot be the limit at the same time, except by chance: the faster one has to wait now and then. So
 * if the GPU's side was at work all the time and never caught up, and the page seems to have had nothing to wait for either, it was held back.
 *
 * If there is no proof at all, the pauses were work.
 */
function findStops( frames, known = [] ) {

	const isTimed = ( f ) => f.timed > 0 && f.untimed === 0; // some games keep the browser's functions and call them directly
	const timed = known.filter( isTimed ), proven = [], tight = new Set(), row = { dt: 0, busy: 0, behind: 0, free: 0 };
	let before = 0; // older pictures that were open after the last frame function

	const freeOf = ( f ) => f.waited + f.idle + f.readWait + f.uploadWait;
	const isAlike = ( a, b, more = 0 ) => ( a <= ALIKE * b && b <= ALIKE * a ) || Math.abs( a - b ) <= more;

	const count = ( f, sign ) => {

		row.dt += sign * f.dt;
		row.busy += sign * Math.min( f.dt, busyOf( f ) );
		row.behind += isBehind( f ) ? sign * f.dt : 0;
		row.free += sign * freeOf( f );

	};

	frames.forEach( ( f, i ) => {

		if ( f.pause > 0 && isTimed( f ) ) timed.push( f );
		if ( f.pause > 0 && f.older >= STAGES && f.older >= before && freeOf( f ) < NEVER * f.dt ) proven.push( f.pause );
		if ( f.marked ) before = f.older;

		count( f, 1 );
		if ( i >= STREAK ) count( frames[ i - STREAK ], - 1 );
		if ( i >= STREAK - 1 && Math.min( row.busy, row.behind ) > ALWAYS * row.dt && row.free < NEVER * row.dt ) for ( const x of frames.slice( i - STREAK + 1, i + 1 ) ) tight.add( x );

	} );

	for ( const { pause } of tight ) if ( pause > 0 ) proven.push( pause );
	proven.sort( ( a, b ) => a - b );

	const isProven = ( ms ) => {

		let low = 0, high = proven.length;
		while ( low < high ) { const i = ( low + high ) >> 1; if ( proven[ i ] < ms ) low = i + 1; else high = i; }
		return isAlike( ms, proven[ low - 1 ] ) || isAlike( ms, proven[ low ] );

	};

	// Which part of its pauses a frame spent waiting

	const allOf = ( f ) => f.pauses + f.strayPauses, partIn = ( f ) => Math.min( 1, ( f.stopped + f.strayStopped ) / allOf( f ) );
	const parts = timed.map( partIn ), agree = Math.max( ...parts ) - Math.min( ...parts ) < AGREE;

	const partOf = ( f ) => {

		if ( f.pause === 0 ) return 0;
		let best = null;
		for ( const x of timed ) if ( isAlike( x.pause, f.pause, agree ? TIMING * x.timed : 0 ) && ( best === null || Math.abs( x.t - f.t ) < Math.abs( best.t - f.t ) ) ) best = x;
		if ( best === null ) return Number( isProven( f.pause ) );

		// It cannot have waited for longer than what is left without the work of the other one, which may have waited longer.

		const part = partIn( best ), work = ( 1 - part ) * allOf( best );
		return Math.max( 0, Math.min( part, 1 - work / allOf( f ) ) );

	};

	for ( const f of frames ) {

		const isKnown = isTimed( f ), part = isKnown ? 0 : partOf( f );
		f.stops = isKnown ? f.stopped : part * f.pauses;
		f.strayStops = isKnown ? f.strayStopped : part * f.strayPauses;
		f.heldStops = tight.has( f ) ? f.held : 0;

	}

}

// How long the GPU's side was at work for certain, and whether it still had older pictures to finish after the frame function

const busyOf = ( f ) => Math.max( f.busy, f.blocked ), isBehind = ( f ) => f.behind || f.blocked > 0;

/** What was going on in a frame. The parts are never negative and add up to `f.dt`. */
function split( f ) {

	const parts = { shader: f.shader, building: 0, pipeline: f.pipeline, read: f.read, upload: f.upload, script: Math.max( 0, f.callback - f.inside ), gpu: 0, idle: 0, outside: 0 };
	const timed = add( Object.values( parts ), ( ms ) => ms );

	// Clocks are not exact, some browsers count whole milliseconds. So the parts can add up to slightly more than the frame.

	if ( timed > f.dt ) for ( const cause of Object.keys( parts ) ) parts[ cause ] *= f.dt / timed;

	let left = Math.max( 0, f.dt - timed );
	const take = ( ms ) => { const taken = Math.min( left, ms ); left -= taken; return taken; };

	parts.gpu = take( f.waited );
	parts.idle = take( f.idle );
	parts.outside = left;

	// A browser can hold the page back between draw calls, inside an upload, or directly after the frame function (Safari in WebGPU, Firefox after
	// many draw calls), until the GPU has caught up. The first is proven, see findStops(). The others cannot have been longer than the GPU was at work
	// with something older.

	const move = ( part, ms ) => { const moved = Math.min( parts[ part ], ms ); parts[ part ] -= moved; parts.gpu += moved; return moved; };
	let most = busyOf( f ) - move( 'script', f.stops ) - move( 'outside', f.strayStops );
	if ( isBehind( f ) ) for ( const [ part, ms ] of [ [ 'outside', Math.max( f.stood, f.heldStops ) ], [ 'upload', f.uploadWait ] ] ) most -= move( part, Math.min( ms, Math.max( 0, most ) ) );

	// Safari also stands still there until its graphics process has built the new shaders and copied the new data.

	move( 'outside', Math.max( 0, Math.min( f.stood, f.building + ( f.sending ?? f.still ) - parts.gpu ) ) );

	const built = Math.min( parts.gpu, f.building ), stalled = Math.min( parts.idle, f.stalled );
	parts.gpu -= built;
	parts.idle -= stalled;
	parts.building = built + stalled;
	return parts;

}

/**
 * How many milliseconds shorter the frame would be without each cause. This is an upper limit: something else may take over earlier.
 * `usual`: what is usual around this frame, see habits(). Without its cause, a slow frame would be like the others, and not shorter. It would also
 * not be shorter than the GPU needs for the pictures around it.
 */
function savings( f, usual ) {

	const least = usual === undefined ? 0 : Math.max( usual.dt, f.drawing );
	const parts = split( f ), stalled = Math.min( parts.building, f.stalled ), onGpu = parts.gpu + parts.building - stalled, wait = Math.min( parts.read, f.readWait ), waited = onGpu + wait;

	// How long the GPU's side was at work for certain. While it is, no change to the page makes the frame shorter. If nothing older was on its way,
	// copying new data and drawing came one after the other. What it did for the cause itself does not count: without the cause, that is gone as well.

	const behind = isBehind( f ), stops = Math.min( f.stops, f.callback ) + f.strayStops, busy = behind ? Math.max( busyOf( f ), stops ) : Math.max( f.busy - f.copying, f.copying ) + stops;
	const other = { shader: busy - f.building, pipeline: busy - f.building, upload: behind ? busy : Math.max( 0, f.busy - f.copying ) + stops };

	// If the page did not have to wait at all, the page is the limit, also if an older picture is still on its way. The graphics side has two
	// stages that work side by side, the browser's graphics process and the GPU. A picture passes both, so each of them may need as little as
	// half of the time.

	const spare = ( cause ) => Math.max( f.dt - Math.max( 0, other[ cause ] ?? busy ), waited < WAITING * f.dt ? f.dt / 2 : 0 );
	const saved = Object.fromEntries( WORK.map( ( cause ) => [ cause, Math.max( 0, Math.min( parts[ cause ], spare( cause ) ) ) ] ) );

	// While the page needs longer than usual, the GPU goes on with the pictures it has in stock. But the next frame starts too late all the same,
	// and what moves makes a jump.

	if ( usual !== undefined ) for ( const cause of WORK ) saved[ cause ] = Math.max( saved[ cause ], Math.min( parts[ cause ] - usual.parts[ cause ], f.dt - Math.max( least, cause === 'read' ? onGpu : waited ), cause === 'read' ? parts.read - wait + ( usual.stock ?? Infinity ) : Infinity ) );

	// Without the drawing, there would be nothing to wait for but new shaders and the copying of new data. That belongs to these causes.

	const built = Math.min( waited, f.building ), sent = Math.min( waited - built, f.sending ?? 0 ), drawing = waited - built - sent;
	saved.idle = parts.idle;
	saved.building = built + stalled;
	saved.gpu = drawing;
	saved.upload += sent;

	// While the graphics process is held up by such work, the page does not hear either that older pictures are finished. So if the page had to
	// wait longer than usual, that belongs to this work as a whole.

	const more = usual === undefined ? 0 : Math.min( f.dt - least, waited - Math.max( usual.parts.gpu, f.drawing ) );
	for ( const [ cause, ms ] of [ [ 'upload', sent ], [ 'building', built ] ] ) if ( ms > HELD_UP * more ) saved[ cause ] += Math.max( 0, more - ms );

	// If the page waited for a shader while the browser was still building, that is one cause and not two.

	const own = parts.pipeline > parts.shader ? 'pipeline' : 'shader', together = parts[ own ] + saved.building;

	if ( parts[ own ] > SMALL * together ) {

		const most = Math.max( spare( own ), usual === undefined ? 0 : f.dt - Math.max( least, waited - built ) );
		saved[ own ] = Math.max( saved[ own ], Math.min( together, most ) );
		saved.building = 0;

	}

	// If the copying of large data could not be measured, see findExtras(): the GPU does it between its other work, the graphics process may do it as
	// well. While the GPU draws an older picture, only the slower of the two counts. If there is none, the page waits for one after the other.

	if ( f.sending === null ) {

		const both = Math.min( drawing, f.gpuCopy + f.copyWait + f.still ), least = Math.max( f.gpuCopy, f.copying, f.still > 0 ? f.callback + f.still : 0 );
		saved.gpu = behind ? Math.min( drawing, f.dt - Math.min( f.dt, least ) ) : drawing - both;
		saved.upload += behind ? Math.min( drawing + parts.upload, f.gpuCopy ) : both;
		if ( f.copying > 0 && f.copying >= MOST * drawing ) saved.upload = Math.max( saved.upload, Math.min( drawing + parts.upload, f.dt ) );

	}

	// Older pictures can have to be drawn before a shader is ready. The page would have waited for these all the same, only at another place.

	saved.gpu += Math.min( Math.max( 0, parts[ own ] - saved[ own ] ), f.drawing );

	if ( usual === undefined ) return saved;

	// A part of the wait can belong to an earlier stall, see habits().

	const { stall } = usual, longer = Math.max( 0, f.dt - usual.dt ), echo = stall === null ? 0 : Math.min( longer, Math.max( 0, drawing - usual.parts.gpu ), stall.credit );
	if ( echo > 0 ) for ( const cause of Object.keys( saved ) ) if ( DRAWS.includes( cause ) === false ) saved[ cause ] += echo * Math.min( 1, stall.saved[ cause ] / stall.longer );
	if ( echo > 0 && stall.isQuestion ) saved.gpu = Math.max( 0, saved.gpu - echo );

	for ( const cause of Object.keys( saved ) ) saved[ cause ] = Math.max( 0, Math.min( saved[ cause ], longer + usual.saved[ cause ] ) );
	return saved;

}

const limited = ( f ) => { const parts = split( f ); return isBehind( f ) && f.dt - busyOf( f ) < LIMITED * f.dt && parts.gpu + parts.building + f.readWait >= WAITING * f.dt; };

/**
 * What was usual around each slow frame: the average of up to 15 frames before it that were not slow (at the start: after it).
 *
 * `stall`: the last longer frame before, if something other than the GPU was the reason for it. Meanwhile the GPU has worked off the pictures
 * that were waiting. So the browser lets the page order some at once (about 3 in Firefox, 5 and more in Chrome), and the page has to wait until
 * these are drawn. In Firefox, nothing is waiting any more then, and the next frames are shorter than usual once more. `credit` is the time that
 * the page has been faster than usual since the stall and right after the wait. So much of the wait belongs to the stall. It is over when some
 * frames in a row have been as long as usual again (`calm`).
 *
 * A question to the GPU is such a stall too, although it may take only a little longer than a usual frame: the page has waited until nothing was left
 * to draw. So the same happens afterwards as after a long stall (`most`: up to `STOCK` pictures), and one frame waits for all of these pictures. The
 * GPU needs as long as always for each of them. So what this frame waits longer than usual belongs to the question alone.
 *
 * `stock`: how much waiting inside questions to the GPU can cost at most. Without them, the page could go on until `STOCK` pictures wait for the
 * GPU, but then the browser holds it back all the same. Several slow frames in a row share this time.
 */
function habits( frames, slow ) {

	const found = new Map(), keys = Object.keys( CAUSES );
	const about = ( i ) => ( { i, dt: frames[ i ].dt, parts: split( frames[ i ] ), saved: savings( frames[ i ] ) } );
	const own = ( f ) => f.dt - f.building - ( f.sending ?? 0 ), isUsual = ( f ) => f.dt <= slow && f.dt - own( f ) <= LIMITED * f.dt;
	const mean = ( list, value ) => add( list, value ) / list.length, means = ( list, name ) => Object.fromEntries( keys.map( ( cause ) => [ cause, mean( list, ( x ) => x[ name ][ cause ] ) ] ) );
	const faster = ( from, dt ) => { let ms = 0, most = 0; for ( const f of frames.slice( from, from + FEW ) ) { ms += dt - own( f ); most = Math.max( most, ms ); } return most; }; // the frames from there on, in total
	let recent = [], stall = null, asked = 0; // asked: what questions have cost in this row of slow frames

	frames.forEach( ( f, i ) => {

		recent = recent.filter( ( x ) => x.i >= i - 2 * MANY ).slice( - MANY );
		let list = recent;

		if ( list.length < FEW && f.dt > slow ) {

			list = [];
			for ( let k = i + 1; k < frames.length && k <= i + 2 * MANY && list.length < MANY; k ++ ) if ( isUsual( frames[ k ] ) ) list.push( about( k ) );

		}

		const dt = list.length >= FEW ? mean( list, ( x ) => x.dt ) : 0, longer = f.dt - dt, hasAsked = f.behind === false && f.read > ASKED * dt && longer > NOTICED * dt;
		let isStall = false;

		if ( dt > 0 && ( f.dt > slow || longer > dt || hasAsked ) ) {

			const usual = { dt, parts: means( list, 'parts' ), saved: means( list, 'saved' ), stall: null, stock: Math.max( 0, STOCK * dt - asked ) }, saved = savings( f, usual ), first = largest( saved ), isQuestion = hasAsked && first === 'read';
			asked += Math.min( saved.read, f.readWait );
			isStall = ( longer > dt || isQuestion ) && DRAWS.includes( first ) === false;
			if ( f.dt > slow ) found.set( f, { ...usual, stall: stall && { ...stall, credit: Math.min( stall.credit + faster( i + 1, dt ), stall.most ) } } );
			if ( isStall ) stall = { longer, most: isQuestion ? Math.max( longer, STOCK * dt ) : longer, isQuestion, saved, credit: 0, calm: 0, frames: 0 };

		}

		if ( f.dt <= slow ) asked = 0;
		if ( isStall ) return;

		if ( stall !== null ) {

			const credit = Math.min( stall.credit + dt - own( f ), stall.most ), calm = Math.abs( own( f ) - dt ) < 0.25 * dt ? stall.calm + 1 : 0;
			stall = credit > 0 && calm < 3 && stall.frames < MANY ? { ...stall, credit, calm, frames: stall.frames + 1 } : null;

		}

		if ( stall === null && isUsual( f ) ) recent.push( about( i ) );

	} );

	return found;

}

/** The causes of these frames, the one that costs the most first. `all`: every recorded frame. */
function explain( frames, all, usual = new Map() ) {

	const lost = {}, page = Object.fromEntries( WORK.map( ( cause ) => [ cause, 0 ] ) ), total = add( frames, ( f ) => f.dt );
	const often = all.filter( ( f ) => f.bytes >= MUCH_DATA ).length > 0.25 * all.length; // data in every frame says nothing about the slow ones
	let behind = 0; // frames in which the GPU was the limit
	for ( const cause of Object.keys( CAUSES ) ) lost[ cause ] = { ms: 0, frames: 0, builds: 0, data: 0, bytes: 0, blind: 0, mixed: 0, single: 0, draws: 0, orders: 0, held: 0, waited: 0, calls: {} };

	for ( const f of frames ) {

		const saved = savings( f, usual.get( f ) );

		for ( const [ cause, ms ] of Object.entries( saved ) ) {

			const x = lost[ cause ];
			x.ms += ms;
			x.draws += ms * f.draws;
			x.orders += ms * f.orders;
			if ( f.builds > 0 ) x.builds += ms;
			x.bytes += ms * f.bytes;
			if ( f.bytes >= MUCH_DATA ) x.data += ms;
			if ( f.blind ) x.blind += ms;
			if ( f.mixed ) x.mixed += ms;
			if ( f.single ) x.single += ms;

		}

		lost.outside.held += Math.min( saved.outside || 0, f.held );
		lost.gpu.waited += Math.min( saved.gpu || 0, f.readWait );
		lost[ largest( saved ) ].frames ++;
		if ( limited( f ) ) { const parts = split( f ); behind ++; for ( const cause of WORK ) page[ cause ] += parts[ cause ] - ( cause === 'read' ? Math.min( parts.read, f.readWait ) : 0 ); }

		for ( const [ cause, calls ] of Object.entries( f.calls || {} ) ) for ( const [ name, ms ] of Object.entries( calls ) ) lost[ cause ].calls[ name ] = ( lost[ cause ].calls[ name ] || 0 ) + ms;

	}

	// What else happened in the same frames

	const hint = ( cause, x ) => {

		const percent = ( ms ) => Math.round( 100 * ms / x.ms ), draws = x.draws / x.ms, orders = x.orders / x.ms, mib = x.bytes / x.ms / MIB; // one draw call can draw many objects: that is work for the GPU's side, but not for the page
		if ( cause === 'script' && x.builds >= 0.5 * x.ms ) return HINTS.builds( percent( x.builds ) );
		if ( cause === 'gpu' && x.data >= 0.5 * x.ms && often === false ) return HINTS.uploads( percent( x.data ) );
		if ( cause === 'gpu' && x.single >= 0.5 * x.ms ) return HINTS.single();
		if ( cause === 'gpu' && COPY_AT_MOST * mib >= 0.5 * total / frames.length ) return HINTS.data( mib );
		if ( cause === 'script' && orders >= MANY_DRAWS ) return HINTS.orders( orders );
		if ( cause === 'script' && x.data >= 0.5 * x.ms ) return HINTS.making( percent( x.data ) );
		if ( cause === 'gpu' && draws >= MANY_DRAWS ) return HINTS.objects( draws );
		if ( cause === 'outside' && orders >= MANY_DRAWS && x.held >= 0.5 * x.ms ) return HINTS.afterwards( orders );
		if ( NEW.includes( cause ) && x.mixed >= 0.5 * x.ms ) return HINTS[ cause ]();
		if ( cause === 'idle' && x.blind >= 0.5 * x.ms ) return HINTS.blind();
		return '';

	};

	// Which browser functions took the time

	const names = ( cause, x ) => Object.fromEntries( Object.entries( cause === 'gpu' && x.waited >= 0.5 * x.ms ? lost.read.calls : x.calls ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).slice( 0, 5 ).map( ( [ name, ms ] ) => [ name, Math.round( ms ) ] ) );

	// What the page did while the GPU was the limit. That is what limits the frames once the GPU is fast enough.

	const pageMs = behind > 0 ? add( Object.values( page ), ( ms ) => ms ) / behind : 0;
	const rank = ( [ cause, x ] ) => cause === 'read' ? EASY * x.ms : x.ms;

	return Object.entries( lost ).filter( ( [ , x ] ) => x.ms > 0 ).sort( ( a, b ) => rank( b ) - rank( a ) ).map( ( [ cause, x ] ) => ( {
		cause, share: Math.min( 1, x.ms / total ), ms: Math.round( x.ms ), frames: x.frames, what: CAUSES[ cause ][ 0 ], fix: CAUSES[ cause ][ 1 ], hint: hint( cause, x ), calls: names( cause, x ),
		next: cause === 'gpu' && pageMs > 0 ? { cause: largest( page ), frameMs: pageMs } : null
	} ) );

}

/**
 * @param {number} [clock] - Steps of the browser's clock in milliseconds.
 * @param {Object[]} [all] - The same frames and some before them.
 * @param {Object} [time] - When the recording began and ended (`from`, `to`), and what was not recorded in between, see timeline.js.
 * @return {Object} What the recording says, in numbers.
 */
function summarize( frames, slow, low, clock = 0, all = frames, { from = 0, to = 0, gaps = [] } = {} ) {

	const times = frames.map( ( f ) => f.dt ), total = add( times, ( ms ) => ms ), seconds = total / 1000;
	const slowFrames = frames.filter( ( f ) => f.dt > slow ), others = frames.filter( ( f ) => f.dt <= slow ), drawn = frames.filter( ( f ) => f.drew );
	const slowMs = add( slowFrames, ( f ) => f.dt ), otherFrameMs = others.length > 0 ? add( others, ( f ) => f.dt ) / others.length : 0;
	const isCoarse = clock > COARSE, causes = isCoarse ? [] : explain( slowFrames, frames, habits( all, slow ) ), otherCauses = isCoarse || otherFrameMs <= low ? [] : explain( others, frames );

	// The page can order pictures faster than the GPU finishes them. Then no frame is slow, but the player sees older and older pictures.

	const marked = drawn.filter( ( f ) => f.marked ), finished = add( frames, ( f ) => f.finished ), left = marked.length - finished;
	const gpuFps = marked.length > 0 && seconds > 0 ? finished / seconds : null, late = left > 10 && left > 0.2 * marked.length;
	const working = add( frames, ( f ) => f.building ) > 0.5 * total ? 'building' : 'gpu';

	// A few stutters must not hide that all other frames are too slow.

	const steady = otherCauses.length > 0 && slowMs < 0.1 * total;

	return {
		main: isCoarse ? null : late ? working : ( steady ? otherCauses : causes )[ 0 ]?.cause ?? otherCauses[ 0 ]?.cause ?? null, steady, late,
		seconds, frames: frames.length, drawnFrames: drawn.length, fps: total > 0 ? frames.length / seconds : 0, gpuFps,
		usualFrameMs: middle( times ) ?? 0, longestFrameMs: times.reduce( ( a, b ) => Math.max( a, b ), 0 ),
		slow, slowFrames: slowFrames.length, slowMs: Math.round( slowMs ), causes, otherFrameMs, otherCauses,
		framesWithBuilds: frames.filter( ( f ) => f.builds > 0 ).length, mostUploadedMiB: frames.reduce( ( most, f ) => Math.max( most, f.bytes ), 0 ) / MIB,
		drawCalls: middle( drawn.map( ( f ) => f.orders ) ) ?? 0, objects: middle( drawn.map( ( f ) => f.draws ) ) ?? 0, vertices: middle( drawn.map( ( f ) => f.vertices ) ) ?? 0,
		drawnOutside: drawn.filter( ( f ) => f.strays > 0 ).length, gpuLagMs: middle( marked.filter( ( f ) => f.lag !== null && f.exact ).map( ( f ) => f.lag ) ) ?? null, gpuMeasured: marked.length > 0, clockMs: isCoarse ? clock : null,
		...overTime( frames, from, to, low ), missing: whatIsMissing( gaps, from, to )
	};

}

/** @return {string} The same in plain words. */
function describe( r ) {

	const failure = r.error === null ? '' : `The recording ended early because of an error in this tool, please report it: ${ r.error }\n`;
	const time = describeTime( r );
	if ( r.frames === 0 ) return `${ failure }Nothing recorded yet. ${ time.missing }`.trim();

	const lines = [ `${ r.fps.toFixed( 1 ) } frames per second over ${ r.seconds.toFixed( 1 ) } s. ${ r.slowFrames } of ${ r.frames } frames took longer than ${ r.slow } ms, the longest ${ Math.round( r.longestFrameMs ) } ms.` ];
	const list = ( causes, which, frameMs ) => {

		if ( causes.length === 0 ) return;
		lines.push( `How much shorter ${ which } could be without each cause, at most:` );

		for ( const c of causes ) if ( c.share >= 0.05 || c === causes[ 0 ] ) {

			const total = Object.values( c.calls ).reduce( ( a, b ) => a + b, 0 ), names = Object.entries( c.calls ).filter( ( [ , ms ] ) => ms >= 0.2 * total ).map( ( [ name ] ) => name ).slice( 0, 3 ).join( ' and ' );
			lines.push( `${ String( Math.round( 100 * c.share ) ).padStart( 3 ) }%  ${ c.what }${ names === '' ? '' : c.cause === 'gpu' ? `. The page waited for it inside ${ names }` : `, mostly in ${ names }` }. ${ c.hint || c.fix }` );

		}

		const { next } = causes[ 0 ];
		if ( next && next.frameMs >= 0.3 * frameMs ) lines.push( `      The page itself needs ${ Math.round( next.frameMs ) } ms per frame at the same time. That is the next limit: ${ CAUSES[ next.cause ][ 0 ].replace( /^The /, 'the ' ) }.` );

	};

	if ( time.missing !== '' ) lines.push( time.missing );
	lines.push( ...time.changes );
	if ( r.clockMs !== null ) lines.push( `This browser tells the time only in steps of ${ r.clockMs.toFixed( 0 ) } ms, probably to protect against tracking. That is too rough to find causes. Use another browser, or switch this protection off for the test.` );
	if ( /swiftshader|llvmpipe|softpipe|software|basic render/i.test( r.gpu ) ) lines.push( `The browser draws without a graphics chip (${ r.gpu }). Everything is slow then: check the browser's hardware acceleration and the graphics driver.` );
	if ( r.drawnFrames === 0 ) lines.push( 'No drawing was seen. A game that draws in a worker or inside another frame of the page has to be checked there. If the page shows no 3D picture at all, check whether WebGL works in this browser.' );
	else if ( r.drawnFrames < 0.9 * r.frames ) lines.push( `Only ${ r.drawnFrames } of these frames drew something.` );
	if ( r.drawnFrames > 0 && r.drawnOutside > 0.5 * r.drawnFrames ) lines.push( 'The game draws outside the frame functions this tool can see: it uses a timer, or it was started before this tool. Its own JavaScript is then listed as "outside".' );
	if ( r.late ) lines.push( `The GPU finished only ${ r.gpuFps.toFixed( 0 ) } pictures per second. The others pile up, so the player sees an old picture. ${ r.main === 'building' ? CAUSES.building[ 0 ] + '. ' + CAUSES.building[ 1 ] : 'Give the GPU less to do. paceFrames() keeps the delay short.' }` );

	if ( r.steady === false ) list( r.causes, 'the slow frames', r.slowMs / r.slowFrames );
	if ( r.otherCauses.length > 0 ) lines.push( `${ r.steady === false ? 'Even without these, it would run at only' : r.slowFrames > 0 ? 'The main problem is not the few slow frames. Without them it would still run at only' : 'It runs steadily, but only at' } ${ ( 1000 / r.otherFrameMs ).toFixed( 0 ) } frames per second.` );
	list( r.otherCauses, 'the usual frames', r.otherFrameMs );
	if ( r.steady ) list( r.causes, 'the few slow frames', r.slowMs / r.slowFrames );
	if ( r.late === false && r.gpuLagMs > 100 ) lines.push( `The GPU finishes a picture ${ Math.round( r.gpuLagMs ) } ms after the page has ordered it. That is how late the player sees a key press.${ r.main === 'shader' || r.main === 'building' ? '' : ' paceFrames() can shorten this, except for WebGL in Firefox.' }` );
	if ( r.gpuTest !== null ) lines.push( r.gpuTest.text );

	lines.push( `Usual frame: ${ count( r.drawCalls ) } draw calls${ r.objects > r.drawCalls ? ` for ${ count( r.objects ) } objects` : '' }, ${ count( r.vertices ) } vertices. Most data in one frame: ${ r.mostUploadedMiB.toFixed( 1 ) } MiB. Shaders built: ${ r.shadersBuilt }${ r.shadersBuiltTwice > 0 ? `, ${ r.shadersBuiltTwice } of them with a text that had been built before` : '' }.` );
	return failure + lines.join( '\n' );

}

return { CAUSES, COARSE, HINTS, findExtras, findStops, split, savings, habits, summarize, describe };

} )();

const { findEffects, findCovered, switchOff, nameEffects } = ( () => {

/**
 * HTML effects such as `backdrop-filter: blur( 10px )`. If they lie over a game, the browser has to draw them again for every new picture. That is
 * the browser's own work, so a game cannot see how long it takes. testGpu() switches the effects off for a moment and measures the difference.
 */


const NAMES = { 'backdrop-filter': [ 'backdropFilter', 'webkitBackdropFilter' ], filter: [ 'filter' ], 'mix-blend-mode': [ 'mixBlendMode' ] };
const OFF = { backdropFilter: 'none', webkitBackdropFilter: 'none', filter: 'none', mixBlendMode: 'normal' };
const PLACES = [ 0, 0.25, 0.5, 0.75, 1 ]; // in what can be seen of an element, from one edge to the other
const PATIENCE = 100; // milliseconds for all of them, see findCovered()
const PICTURES = [ 'canvas', 'video', 'img' ], FRAMES = [ 'iframe', 'object', 'embed' ]; // nobody can look into the frames
const MOST_PICTURES = 4, GRID = 32; // places in a row and in a column, see lookThrough()

/** The elements with such effects that can be seen at the moment, the largest first. A worker has none. */
function findEffects() {

	const found = [], look = ( owner ) => {

		for ( const element of owner.querySelectorAll( '*' ) ) {

			if ( element.shadowRoot ) look( element.shadowRoot );

			for ( const pseudoElement of [ null, '::before', '::after' ] ) {

				const style = getComputedStyle( element, pseudoElement ), effects = Object.keys( NAMES ).filter( ( name ) => NAMES[ name ].some( ( key ) => /^(none|normal)?$/.test( style[ key ] ?? '' ) === false ) );
				if ( effects.length === 0 || ( pseudoElement !== null && /^(none|normal)$/.test( style.content ) ) ) continue;
				if ( element.checkVisibility?.( { opacityProperty: true, visibilityProperty: true } ) === false ) continue;
				const box = element.getBoundingClientRect(), size = ( from, to, all ) => Math.max( 0, Math.min( to, all ) - Math.max( from, 0 ) );
				const area = size( box.left, box.right, innerWidth ) * size( box.top, box.bottom, innerHeight );
				if ( area > 0 ) found.push( { element, pseudoElement, area, name: `${ nameOf( element ) }${ pseudoElement ?? '' } (${ effects.join( ', ' ) })` } );

			}

		}

	};

	if ( globalThis.document?.querySelectorAll ) look( document );
	return found.sort( ( a, b ) => b.area - a.area );

}

/**
 * Those of the effects that lie under something else, so that nobody sees them. Browsers draw them all the same: Firefox always, Chrome if a page could
 * see through the cover, as through most canvases. Measured three times with a canvas on top: 24 blurred layers cost at least 24 ms per picture in
 * Chrome, 5 cost at least 20 ms in Firefox. With `visibility: hidden`, the page was as fast as without them.
 *
 * `isCertain`: one plain element covers all of it. Otherwise it is only likely, because the cover is a picture or has an unusual shape, or because the
 * effect can be larger than its element. The page stands still meanwhile. So if there are very many, the smallest ones are not looked at.
 *
 * It has to be called in a frame, after the game has drawn. Later, a WebGL canvas is empty, and it looks as if one could see through it.
 */
function findCovered( effects ) {

	const page = globalThis.document, found = [], boxOf = ( element ) => element.getBoundingClientRect();
	if ( effects.length === 0 || page?.elementsFromPoint === undefined ) return found;
	let end = performance.now() + PATIENCE;

	const outer = ( element ) => { let e = element; for ( let root = e.getRootNode(); root !== page && root?.host; root = e.getRootNode() ) e = root.host; return e; }; // the browser only names what lies outside of a shadow root
	const boxes = effects.map( ( { element } ) => boxOf( element ) ), looks = new Map(), pictures = new Map(), stacks = new Map(); // what is known about an element, about its picture, and about a point
	const know = ( map, key, ask ) => { if ( map.has( key ) === false ) map.set( key, ask() ); return map.get( key ); };
	const lookOf = ( element ) => know( looks, element, () => describeCover( element ) ), at = ( x, y ) => know( stacks, `${ x } ${ y }`, () => page.elementsFromPoint( x, y ) );

	// The first look waits until the GPU has finished all pictures that are still in its queue. This time does not count.

	const lookInto = ( element ) => { const start = performance.now(), isClear = pictures.size < MOST_PICTURES ? lookThrough( element ) : () => true; end += performance.now() - start; return isClear; };

	/** Does this element hide what lies below it at this point? True: certainly, false: probably, null: no. */
	const hides = ( cover, below, x, y ) => {

		let { isSure } = lookOf( cover );
		if ( isSure === false && PICTURES.includes( cover.localName ) && know( pictures, cover, () => lookInto( cover ) )?.( x, y ) ) return null;
		for ( let e = cover; e && isSure !== null && e.contains( below ) === false; e = e.parentElement ) { const { isFaint, isShaped } = lookOf( e ); isSure = isFaint ? null : isSure && isShaped === false; } // what contains both changes both
		return isSure;

	};

	// The browser tells what lies at a point, but leaves out what ignores the mouse. An animation that stands still changes that for this moment, see
	// switchOff(). Nobody sees it, because nothing is drawn meanwhile.

	const isNear = ( a ) => boxes.some( ( b ) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom );
	const ignored = [ ...page.querySelectorAll( '*' ) ].filter( ( element ) => lookOf( element ).isIgnored && isNear( boxOf( element ) ) );
	const animations = ignored.map( ( element ) => element.animate( [ { pointerEvents: 'auto' }, { pointerEvents: 'auto' } ], { duration: 1e9 } ) );
	for ( const animation of animations ) animation.pause();

	try {

		effects.forEach( ( effect, i ) => {

			if ( performance.now() > end ) return;
			const element = outer( effect.element ), { left, top, right, bottom } = boxes[ i ], place = ( from, to, all, part ) => { const a = Math.max( from, 0 ) + 1, b = Math.min( to, all ) - 1; return a + part * ( b - a ); };
			const points = PLACES.flatMap( ( h ) => PLACES.map( ( v ) => { const x = place( left, right, innerWidth, h ), y = place( top, bottom, innerHeight, v ); return { x, y, list: at( x, y ) }; } ) ).filter( ( { list } ) => list.includes( element ) );
			if ( points.length < PLACES.length ** 2 / 2 ) return; // round corners do not belong to it. But if it is hardly there at all, something else is going on, such as an open dialog

			const covers = points.map( ( { x, y, list } ) => list.slice( 0, list.indexOf( element ) ).filter( ( cover ) => element.contains( cover ) === false ).map( ( cover ) => [ cover, hides( cover, element, x, y ) ] ).filter( ( [ , how ] ) => how !== null ) );
			if ( covers.some( ( list ) => list.length === 0 ) ) return;

			const isWhole = covers[ 0 ].some( ( [ cover, isSure ] ) => isSure && covers.every( ( list ) => list.some( ( [ other ] ) => other === cover ) ) ); // several together can leave a gap
			found.push( { ...effect, isCertain: isWhole && effect.pseudoElement === null && / \(backdrop-filter\)$/.test( effect.name ) } );

		} );

	} finally { for ( const animation of animations ) animation.cancel(); }

	return found;

}

/**
 * What matters of an element that could hide others. `isSure`: it hides what is below it, true: certainly, false: probably, null: no. `isFaint`: it and its
 * content let light through. `isShaped`: it can have holes. `isIgnored`: by the mouse.
 */
function describeCover( element ) {

	const style = getComputedStyle( element ), isSet = ( value ) => /^(none)?$/.test( value ?? '' ) === false;
	const hasColour = /^$|^transparent$|^rgba|\//.test( style.backgroundColor ) === false && /^(border|padding|content)-box$/.test( style.backgroundClip );
	return {
		isSure: hasColour ? true : isSet( style.backgroundImage ) || PICTURES.includes( element.localName ) || FRAMES.includes( element.localName ) ? false : null, isFaint: Number( style.opacity ) < 1 || style.mixBlendMode !== 'normal',
		isShaped: isSet( style.filter ) || isSet( style.clipPath ) || isSet( style.maskImage ?? style.webkitMaskImage ), isIgnored: style.pointerEvents === 'none'
	};

}

/**
 * Looks at a small copy of a picture. The result tells for a point of the window whether one can see through the picture there. Null: nobody may look,
 * because the picture comes from another site.
 */
function lookThrough( element ) {

	const width = element.naturalWidth ?? element.videoWidth ?? element.width, height = element.naturalHeight ?? element.videoHeight ?? element.height;
	if ( ( width > 0 && height > 0 ) === false ) return () => true; // there is no picture yet

	try {

		const context = Object.assign( document.createElement( 'canvas' ), { width: GRID, height: GRID } ).getContext( '2d' ), prototype = Object.getPrototypeOf( context );
		originalOf( prototype, 'drawImage' ).call( context, element, 0, 0, GRID, GRID );
		const { data } = originalOf( prototype, 'getImageData' ).call( context, 0, 0, GRID, GRID );

		// A video usually keeps its shape and leaves the rest of its box free

		const { objectFit, objectPosition } = getComputedStyle( element ), box = element.getBoundingClientRect(), space = [ box.right - box.left, box.bottom - box.top ], ratios = [ space[ 0 ] / width, space[ 1 ] / height ];
		const scale = { contain: Math.min( ...ratios ), 'scale-down': Math.min( 1, ...ratios ), cover: Math.max( ...ratios ), none: 1 }[ objectFit ];
		const size = scale === undefined ? space : [ scale * width, scale * height ], position = ( objectPosition ?? '' ).split( ' ' ).map( ( part ) => /%$/.test( part ) ? parseFloat( part ) / 100 : 0.5 );
		const cell = ( at, from, i ) => Math.floor( GRID * ( at - from - ( space[ i ] - size[ i ] ) * ( position[ i ] ?? 0.5 ) ) / size[ i ] ), isInside = ( n ) => n >= 0 && n < GRID;
		return ( x, y ) => { const column = cell( x, box.left, 0 ), row = cell( y, box.top, 1 ); return ( isInside( column ) && isInside( row ) && data[ 4 * ( row * GRID + column ) + 3 ] > 250 ) === false; };

	} catch { return null; }

}

/**
 * Switches them off, and returns a function that switches them on again. Those that the page has marked as `!important` stay on. The `covered` ones are
 * hidden completely, because that is what helps the most: without its blur, a panel still has to be drawn. But not if the keyboard is in there. It would
 * not come back.
 */
function switchOff( effects, covered = [] ) {

	// An animation that stands still wins over the styles of the page and changes none of them. So no transition starts, and no script notices.

	const isHidden = ( element, pseudoElement ) => pseudoElement === null && covered.some( ( x ) => x.element === element && x.pseudoElement === null ) && element.contains( document.activeElement ) === false;
	const animations = effects.map( ( { element, pseudoElement } ) => { const off = isHidden( element, pseudoElement ) ? { ...OFF, visibility: 'hidden' } : OFF; return element.animate( [ off, off ], { duration: 1e9, pseudoElement } ); } );
	for ( const animation of animations ) animation.pause();
	return () => { for ( const animation of animations ) animation.cancel(); };

}

/** The three largest, for example "32 × div.glass (backdrop-filter), canvas#game (filter)". */
function nameEffects( effects ) {

	const times = new Map();
	for ( const { name } of effects ) times.set( name, ( times.get( name ) ?? 0 ) + 1 );
	return [ ...times ].slice( 0, 3 ).map( ( [ name, count ] ) => count > 1 ? `${ count } × ${ name }` : name ).join( ', ' ) + ( times.size > 3 ? ` and ${ times.size - 3 } more kinds` : '' );

}

// The class that sounds like an effect, if there are several.

function nameOf( element ) {

	const clean = ( name ) => name.replace( /[^\w:./[\]-]/g, '' ).slice( 0, 40 ), names = ( element.getAttribute( 'class' ) ?? '' ).split( /\s+/ ).filter( Boolean ), name = names.find( ( x ) => /blur|glass|filter|backdrop|blend/i.test( x ) ) ?? names[ 0 ];
	return `${ clean( element.localName ) }${ element.id ? `#${ clean( element.id ) }` : '' }${ name ? `.${ clean( name ) }` : '' }`;

}

return { findEffects, findCovered, switchOff, nameEffects };

} )();

const { ALIKE, explainedMs, slowPart, lastFrames, isAsSlow, until } = ( () => {

/**
 * When is the game slow? Many games have slow and fast parts. The test of the GPU has to run while the game is as slow as it was in the recording, or
 * else it says what takes time in another scene, and nothing about the problem.
 */


// The game is as slow as in the recording if its pictures take at least this part of the time. Less than that is not chance. In 87 tests of pages that
// always draw the same, in Chrome, Firefox and Safari, a picture of the test took at least 0.92 times as long as one of the recording before it. And the
// average of a single second was never below 0.83 times the usual one, at 535 moments of such pages in Chrome and Firefox.

const ALIKE = 0.8;

const PIECE = 1000, ENOUGH = 5; // milliseconds and pictures. Shorter pieces say more about chance than about the game

/**
 * `time`: how long all these frames take together. The rest is without the longest one, because one freeze does not make a slow part: `ms`, how many
 * `frames` they are, how many of them have `drawn` something, and how many `pictures` the player got. If they pile up (`late`), these are the ones that the
 * GPU has finished.
 */
const measure = ( frames, late ) => {

	const longest = frames.reduce( ( a, b ) => b.dt > a.dt ? b : a ), list = late || frames.length < 2 ? frames : frames.filter( ( f ) => f !== longest );
	const add = ( value ) => list.reduce( ( sum, f ) => sum + value( f ), 0 ), drawn = add( ( f ) => f.drew ? 1 : 0 );
	return { time: frames.reduce( ( sum, f ) => sum + f.dt, 0 ), ms: add( ( f ) => f.dt ), frames: list.length, drawn, pictures: late ? add( ( f ) => f.finished ) : drawn };

};

const cut = ( frames ) => {

	const pieces = [];
	let piece = null, ms = 0, pictures = 0;

	for ( const f of frames ) {

		if ( piece === null ) { pieces.push( piece = [] ); ms = pictures = 0; }
		piece.push( f );
		ms += f.dt;
		if ( f.drew ) pictures ++;
		if ( ms >= PIECE && pictures >= ENOUGH ) piece = null;

	}

	if ( piece !== null && pieces.length > 1 ) pieces.pop(); // too short
	return pieces;

};

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];

/** How long the pictures take on average that the report explains: all if they pile up, the usual ones, or the slow ones. */
const explainedMs = ( { late, steady, gpuFps, slowFrames, slowMs, otherFrameMs } ) => late && gpuFps > 0 ? 1000 / gpuFps : steady || slowFrames === 0 ? otherFrameMs : slowMs / slowFrames;

/**
 * How slow was the recording where it was slow? If the report explains the slow frames, these are the seconds that consist of such frames, or else all in
 * which a frame took longer than `low`. The report takes the average of the whole recording. So it can find nothing wrong although the game was slow for a
 * while. Then these seconds count if they are a tenth of the time, and if a game that is fast enough is clearly faster.
 *
 * @param {Object[]} frames - The recording.
 * @param {Object} report - What it says, see summarize().
 * @param {number} low - Frames that are not longer than this are fast enough.
 * @return {Object} `pictureMs`: how long a picture took there, 0 if nothing was too slow. `frameMs`: the same for a frame, because some games draw only
 * in every second one. `seconds`: how long the recording was like that, 0 if only single frames were too long.
 */
function slowPart( frames, report, low ) {

	const { main, late, steady, slow } = report;
	const pieces = cut( frames ).map( ( piece ) => measure( piece, late ) ).filter( ( p ) => p.pictures > 0 ), longer = ( limit ) => pieces.filter( ( p ) => p.ms > limit * p.frames );
	const slowest = steady ? [] : longer( slow ), list = late ? pieces.filter( ( p ) => p.pictures < ALIKE * p.drawn ) : slowest.length > 0 ? slowest : longer( main === null ? low / ALIKE : low );
	const seconds = list.reduce( ( sum, p ) => sum + p.time, 0 ) / 1000;
	if ( main === null && seconds < 0.1 * report.seconds ) return { pictureMs: 0, frameMs: 0, seconds: 0, late };

	// The middle one: the game may have changed in the first and in the last of these seconds

	if ( list.length > 0 ) return { pictureMs: middle( list.map( ( p ) => p.ms / p.pictures ) ), frameMs: middle( list.map( ( p ) => p.ms / p.frames ) ), seconds, late };
	const single = explainedMs( report );
	return { pictureMs: single, frameMs: single, seconds: 0, late };

}

/** The last frames, enough to compare them with such a part. The game is different while it is tested. */
function lastFrames( frames, { pictureMs }, now ) {

	const since = now - Math.max( PIECE, ENOUGH * pictureMs );
	let first = frames.length;
	while ( first > 0 && frames[ first - 1 ].t >= since && frames[ first - 1 ].test === false ) first --;
	return frames.slice( first );

}

/** Are these frames as slow as that part? Less than half a second does not say. And a page that draws nothing is not slow, whatever its frames do. */
const isAsSlow = ( frames, part ) => {

	if ( frames.length === 0 ) return false;
	const { time, ms, frames: number, pictures } = measure( frames, part.late );
	return time > PIECE / 2 && pictures > 0 && ( part.late ? ms / pictures >= ALIKE * part.pictureMs : ms / number >= ALIKE * part.frameMs );

};

/** Waits until this is so, but not longer than so many milliseconds. */
async function until( isSo, limit ) {

	for ( const end = performance.now() + limit; performance.now() < end && isSo() === false; ) await new Promise( ( resolve ) => nativeOf( 'setTimeout' ).call( globalThis, resolve, 100 ) );

}

return { ALIKE, explainedMs, slowPart, lastFrames, isAsSlow, until };

} )();

const { testGpu, doubt, judge, adapt } = ( () => {

/**
 * testGpu() - finds out what makes the pictures slow, by leaving work out. The game goes on as usual and is drawn normally, without the HTML effects
 * of the page, with almost no pixels, and with only one triangle per draw call as well. If it is still slow then, and not because of the page
 * itself, it goes on without any draw calls, and last without a new picture for the browser to show. What is left are new data and compute
 * shaders. What counts is how fast the pictures come out each time: the time that disappears is what the game would gain.
 *
 * The game has to be slow while this runs. In a faster scene, something else can cost the most, see moments.js.
 *
 * It works in every browser and needs no timer queries. The picture is wrong for up to ten seconds, and longer in a very slow game or if the times
 * jump so much that more rounds are needed. What the game draws only once during that time, for example a shadow map that is never updated, stays
 * wrong until the page is loaded again.
 */


const SCISSOR_BOX = 0x0C10, SCISSOR_TEST = 0x0C11;
const OTHERS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const ENOUGH = 8; // frames per step
const MIB = 1048576, MUCH_DATA = 4 * MIB; // in one frame

const NOTICEABLE = 0.15; // of a frame. Smaller changes happen by chance.
const DRAW_MS = 0.05; // More than this no graphics side needs for a draw call with one triangle.
const LONGEST = 15000; // milliseconds. After that, no new round begins.

// By how many standard errors a gain has to differ from zero, so that only one in a hundred is chance: Student's t for 1, 2, 3, ... degrees of
// freedom.

const SURE = [ 31.82, 6.96, 4.54, 3.75, 3.36, 3.14, 3, 2.9, 2.82, 2.76, 2.72, 2.68, 2.65, 2.62, 2.6, 2.58 ];
const SHORT = 20; // milliseconds, see doubt()

const UNKNOWN = 'So it is not what the game draws. Look for other work in every frame, for example generateMipmap(), copies from one texture to another, or multisampling of a very large picture.';

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
const average = ( list ) => list.reduce( ( sum, x ) => sum + x, 0 ) / list.length;
const wait = ( ms ) => new Promise( ( resolve ) => nativeOf( 'setTimeout' ).call( globalThis, resolve, ms ) );

/**
 * @param {Object} recorder - What the running recorder knows: `framesSince( time )`, `isOpen( time )`: whether the GPU still has work that is
 * older, `extensions`: prototypes of WebGL extensions with drawing functions, `contextOf( extension )`, `onStop( end )`: calls `end` if the
 * recorder is stopped during the test, `low`: frames that are not longer than this are fast enough, and `part`: how slow the recording was where it was
 * slow, see slowPart().
 * @param {Object} [options]
 * @param {number} [options.rounds=2] - How often the steps are repeated, so that a change in the game does not look like a result. If the times
 * jump too much to tell, there are up to twice as many.
 * @param {number} [options.seconds=0.5] - Length of a step.
 */
async function testGpu( { framesSince, isOpen, extensions, contextOf, onStop, low, part }, { rounds = 2, seconds = 0.5 } = {} ) {

	const root = globalThis, patches = createPatches(), { replace } = patches;
	const cut = new Map(); // context -> what the game has set there: { on, box, native }
	const feedback = new WeakSet(); // contexts that record vertices. They must get all of them, or the game goes on with wrong data.
	const natives = [ root.WebGLRenderingContext, root.WebGL2RenderingContext ].map( ( type ) => type && { type, ...Object.fromEntries( [ 'enable', 'disable', 'scissor', 'isEnabled', 'getParameter' ].map( ( name ) => [ name, type.prototype[ name ] ] ) ) } );
	let step = 'normal', stopped = false, over = false, hasDrawn = false, kept = 0, recorded = 0; // recorded: draw calls per frame that record vertices and had to stay
	const effects = findEffects(), wishes = [], working = []; // wishes: when the game wanted to draw while nothing was drawn, once per frame. working: how long the page was busy for each of them, per round
	let hasWished = false, covered = [], stuck = '', held = 0, laterMs = null; // covered: those of the effects that nobody sees. stuck: the names of effects that cannot be switched off. held: how often the game had to wait for the GPU without a new picture, per frame. laterMs: how long a picture takes after all steps, see check()

	// Only one pixel may be drawn: the first one of the place that the game draws itself. A pixel outside of it would stay wrong after the test. What the
	// game sets meanwhile is kept for later.

	const narrow = ( gl, { native, on, box: [ x, y, width, height ] } ) => { if ( on ) native.scissor.call( gl, x, y, Math.min( 1, width ), Math.min( 1, height ) ); else native.scissor.call( gl, 0, 0, 1, 1 ); };

	const limit = ( gl ) => {

		if ( step === 'normal' || cut.has( gl ) || gl.isContextLost() ) return;
		const native = natives.find( ( x ) => x && gl instanceof x.type ), own = { native, on: native.isEnabled.call( gl, SCISSOR_TEST ), box: native.getParameter.call( gl, SCISSOR_BOX ) };
		cut.set( gl, own );
		native.enable.call( gl, SCISSOR_TEST );
		narrow( gl, own );

	};

	// One triangle and one copy per draw call. `args` belongs to the replaced function, so it can be changed. The game's own lists cannot.

	const shorten = ( args, [ vertices, copies ] ) => {

		if ( args[ vertices ] > 3 ) args[ vertices ] = 3;
		if ( args[ copies ] > 1 ) args[ copies ] = 1;
		return args;

	};

	const shortenAll = ( args, [ list, from, copies, copiesFrom, number ] ) => {

		const short = [ ...args ];
		const atMost = ( most, list, from ) => { short[ list ] = Int32Array.from( { length: args[ number ] }, ( _, i ) => Math.min( most, args[ list ][ args[ from ] + i ] ) ); short[ from ] = 0; };
		atMost( 3, list, from );
		if ( copies >= 0 ) atMost( 1, copies, copiesFrom );
		if ( step === 'noDraws' ) short[ number ] = Math.min( 1, args[ number ] );
		return short;

	};

	const wish = () => { if ( hasWished === false ) { hasWished = true; wishes.push( { t: performance.now(), end: 0, marked: false } ); } };

	const watchDraws = ( owner ) => {

		for ( const [ functions, less ] of [ [ GL_DRAWS, shorten ], [ GL_MULTI_DRAWS, shortenAll ] ] ) for ( const [ name, places ] of Object.entries( functions ) ) replace( owner, name, ( original ) => function () {

			if ( step === 'normal' ) return original.apply( this, arguments );
			const gl = contextOf( this );
			if ( gl === undefined ) return original.apply( this, arguments );
			limit( gl );
			if ( feedback.has( gl ) ) kept ++;
			if ( feedback.has( gl ) || step === 'noPixels' ) return original.apply( this, arguments );
			if ( step === 'noPicture' ) { wish(); if ( gl !== this ) gl.clear( 0 ); return; } // holdLoops() does not see the functions of extensions. The browser gets neither of them
			if ( step === 'noDraws' && hasDrawn ) return; // one stays: the recorder counts only frames in which something is drawn
			hasDrawn = true;
			return original.apply( this, less( arguments, places ) );

		} );

	};

	for ( const { type } of natives.filter( Boolean ) ) {

		const G = type.prototype;

		for ( const name of [ 'enable', 'disable' ] ) replace( G, name, ( original ) => function ( what ) {

			const own = what === SCISSOR_TEST ? cut.get( this ) : undefined;
			if ( own === undefined ) return original.apply( this, arguments );
			own.on = name === 'enable';
			narrow( this, own );

		} );

		replace( G, 'scissor', ( original ) => function () {

			const own = cut.get( this ), box = Array.from( arguments, ( value ) => value | 0 ).slice( 0, 4 ); // whole numbers, as in the browser
			if ( own === undefined || box.length < 4 || box[ 2 ] < 0 || box[ 3 ] < 0 ) return original.apply( this, arguments ); // a wrong size changes nothing, and the browser reports it
			own.box = box;
			narrow( this, own );

		} );

		replace( G, 'isEnabled', ( original ) => function ( what ) { return what === SCISSOR_TEST && cut.has( this ) ? cut.get( this ).on : original.apply( this, arguments ); } );
		replace( G, 'getParameter', ( original ) => function ( what ) {

			if ( cut.has( this ) && what === SCISSOR_TEST ) return cut.get( this ).on;
			if ( cut.has( this ) && what === SCISSOR_BOX ) return new Int32Array( cut.get( this ).box );
			return original.apply( this, arguments );

		} );

		replace( G, 'beginTransformFeedback', ( original ) => function () { feedback.add( this ); return original.apply( this, arguments ); } );
		replace( G, 'endTransformFeedback', ( original ) => function () { feedback.delete( this ); return original.apply( this, arguments ); } );
		for ( const name of OTHERS ) replace( G, name, ( original ) => function () { if ( step === 'noPicture' ) { wish(); return; } limit( this ); return original.apply( this, arguments ); } );
		watchDraws( G );

	}

	for ( const owner of extensions ) watchDraws( owner );

	const Encoder = root.GPUCommandEncoder?.prototype, Pass = root.GPURenderPassEncoder?.prototype, scissor = Pass?.setScissorRect;

	replace( Encoder, 'beginRenderPass', ( original ) => function () {

		const pass = original.apply( this, arguments );
		if ( step !== 'normal' ) scissor.call( pass, 0, 0, 1, 1 );
		return pass;

	} );
	replace( Pass, 'setScissorRect', ( original ) => function ( x, y, width, height ) { return step === 'normal' || arguments.length < 4 ? original.apply( this, arguments ) : original.call( this, x, y, Math.min( 1, width ), Math.min( 1, height ) ); } );
	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', 'executeBundles' ] ) replace( Pass, name, ( original ) => function () {

		if ( step === 'noDraws' || step === 'noPicture' ) return;
		return original.apply( this, step === 'oneTriangle' && ( name === 'draw' || name === 'drawIndexed' ) ? shorten( arguments, [ 0, 1 ] ) : arguments );

	} );

	// In WebGPU, the canvas shows a new picture as soon as the game asks for its texture. So the game gets another texture of the same kind.

	const devices = new Set(), others = new Map(); // context -> that texture
	let isPossible = true;
	replace( root.GPUDevice?.prototype, 'createCommandEncoder', ( original ) => function () { devices.add( this ); return original.apply( this, arguments ); } );

	replace( root.GPUCanvasContext?.prototype, 'getCurrentTexture', ( original ) => function () {

		if ( step !== 'noPicture' ) return original.apply( this, arguments );
		wish();
		const { width, height } = this.canvas, other = others.get( this );
		if ( other?.width === width && other.height === height ) return other;
		const real = original.apply( this, arguments ), own = this.getConfiguration?.(), device = own?.device ?? ( devices.size === 1 ? [ ...devices ][ 0 ] : undefined );
		if ( device === undefined ) { isPossible = false; return real; }
		if ( other !== undefined ) old.push( other );
		others.set( this, device.createTexture( { size: [ real.width, real.height ], format: real.format, usage: real.usage, viewFormats: own?.viewFormats ?? ( /8unorm$/.test( real.format ) ? [ `${ real.format }-srgb` ] : [] ) } ) );
		return others.get( this );

	} );

	const old = []; // the game may still use them in this frame
	const raf = nativeOf( 'requestAnimationFrame' ), tick = () => { hasDrawn = hasWished = false; if ( over === false ) raf.call( root, tick ); };
	raf.call( root, () => { tick(); try { covered = findCovered( effects ); } catch { /* the page has changed the functions for this */ } } ); // the game has just drawn, because it asked for this frame earlier

	const undo = () => {

		for ( const [ gl, { native, on, box } ] of cut ) {

			if ( on === false ) native.disable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, ...box );

		}

		cut.clear();

	};

	const end = () => {

		step = 'normal'; // other code may have put its own functions on top of these
		over = true;
		undo();
		patches.restore();
		nativeOf( 'setTimeout' ).call( root, () => { for ( const texture of [ ...old, ...others.values() ] ) texture.destroy(); }, 2000 );

	};

	onStop( () => { stopped = true; end(); } );

	const until = async ( limit, isDone ) => { const start = performance.now(); while ( stopped === false && performance.now() - start < limit && isDone( performance.now() - start ) === false ) await wait( 20 ); };

	const play = async ( name ) => {

		step = name === 'noEffects' ? 'normal' : name;
		if ( step === 'normal' ) undo();
		const restore = name === 'noEffects' ? switchOff( effects, covered ) : null;
		if ( restore !== null ) stuck = nameEffects( findEffects() );
		const changed = performance.now(), drawn = ( since ) => name === 'noPicture' ? wishes.filter( ( f ) => f.t >= since ) : framesSince( since ).filter( ( f ) => f.drew );

		// A browser holds a game back if the pictures come too fast for the GPU. Without pictures nobody would, and compute shaders or new data could
		// pile up for many seconds.

		const pacing = name === 'noPicture' ? holdLoops( 2, true ) : null;

		try {

			await until( 5000, ( ms ) => ms > 100 && drawn( changed ).length >= 4 && isOpen( changed ) === false ); // the GPU may still work on older frames

			const start = performance.now(), skipped = pacing?.skipped;
			kept = 0;
			await until( 4000, ( ms ) => ms > 1000 * seconds && drawn( start ).length >= ENOUGH );
			const list = drawn( start );
			
			if ( pacing !== null ) {

				held = ( pacing.skipped - skipped ) / Math.max( 1, list.length );
				working.push( framesSince( start ).reduce( ( sum, f ) => sum + f.dt - f.waited - f.idle, 0 ) / Math.max( 1, list.length ) );
				if ( kept > 0 ) isPossible = false; // the browser takes them for a new picture

			} else if ( step !== 'normal' ) recorded = kept / Math.max( 1, list.length );

			await until( 4000, () => list.every( ( f ) => f.marked === false || f.end > 0 ) );
			return list;

		} finally { pacing?.stop(); restore?.(); }

	};

	const steps = { normal: [], noEffects: [], noPixels: [], oneTriangle: [], noDraws: [], noPicture: [] };

	const begun = performance.now(), isLate = () => performance.now() - begun > LONGEST;

	const repeat = async ( names, times = rounds ) => {

		for ( let i = 0; i < times && ( i === 0 || isLate() === false ); i ++ ) for ( const name of names ) {

			const list = await play( name );
			if ( stopped ) throw new Error( 'WhyLag: this recorder has been stopped.' );
			if ( name === 'noPicture' && ( list.length < 3 || isPossible === false ) ) return; // a game may wait for something that it has drawn
			if ( list.length < 3 ) throw new Error( 'WhyLag: hardly anything was drawn during the GPU test. The game has to run and be visible.' );
			steps[ name ].push( list );

		}

	};

	// Without draw calls and without a picture, the game is only tried after all other steps. If it gets fast by itself at that time, this looks like a gain.
	// So the game is drawn normally once more.

	const check = async () => {

		if ( steps.noDraws.length === 0 && steps.noPicture.length === 0 ) return;
		const list = await play( 'normal' );
		if ( stopped ) throw new Error( 'WhyLag: this recorder has been stopped.' );
		laterMs = list.length < 3 ? 0 : pace( list ); // 0: nothing is drawn any more, so it is another scene

	};

	const isLimit = ( list ) => list.length > 0 && list.filter( ( f ) => f.behind ).length > 0.5 * list.length;
	const usually = ( name ) => middle( steps.normal.flat().map( ( f ) => f[ name ] ) );

	// The time from one finished picture to the next. WebGL 1 does not tell when a picture is finished, so there it is the time from one frame
	// to the next, and nobody knows how long the GPU was busy. A busy page hears of a finished picture up to a frame too late. So all pairs of
	// pictures are compared, and the middle value counts.

	const pace = ( list ) => {

		const known = list.every( ( f ) => f.end > 0 ), times = list.map( ( f ) => known ? f.end : f.t );
		return middle( times.flatMap( ( from, i ) => times.slice( i + 1 ).map( ( to, k ) => ( to - from ) / ( k + 1 ) ) ) );

	};

	// While the GPU is the limit, this is also the time it needs for a picture. If not, it worked at some time between the first draw call and the
	// moment the page saw that the picture was finished. The page only knows for certain that it waited for the GPU. The truth is somewhere in
	// between, and the middle keeps the largest possible mistake small.

	const least = ( f ) => Math.min( f.dt, Math.max( f.exact ? f.lag : 0, f.waited, f.busy ) + f.readWait ), most = ( f ) => Math.max( least( f ), Math.min( f.dt, f.end - f.drewAt ) );
	const gpuTime = ( list, busy = ( f ) => ( least( f ) + most( f ) ) / 2 ) => isLimit( list ) ? pace( list ) : average( list.map( busy ) );

	// If the page and the GPU both had nothing to do, the screen or the game itself sets the pace. Then a frame takes as long without the GPU's work.

	const without = ( f ) => { const { gpu, building, idle } = savings( f ); return f.behind === false && idle > NOTICEABLE * f.dt ? f.dt : f.dt - gpu - building; };
	const stillMatters = ( lists ) => { const list = lists.flat(), ms = average( lists.map( pace ) ); return isLimit( list ) || ms - average( list.map( without ) ) > NOTICEABLE * ms; };
	const isKnown = () => steps.oneTriangle.flat().every( ( f ) => f.blind ) === false;

	// The part of the frames in which nothing was busy, at least: a game that limits itself by skipping frames has more free time, because only those
	// that draw are in these lists. And the part in which the page had to wait for whatever it was.

	const free = ( list ) => average( list.map( ( f ) => f.idle ) ) / average( list.map( ( f ) => f.dt ) );
	const waits = ( list ) => average( list.map( ( f ) => { const { gpu, building, idle } = split( f ); return gpu + building + idle; } ) ) / average( list.map( ( f ) => f.dt ) );
	const isSlow = ( lists ) => average( lists.map( pace ) ) > low && waits( lists.flat() ) > NOTICEABLE;
	const explain = () => findStops( Object.keys( steps ).filter( ( name ) => name !== 'noPicture' ).flatMap( ( name ) => steps[ name ].flat() ) ); // the recorder does not know the pictures that were not drawn

	const conclude = () => {

		explain();
		const known = isKnown(), normal = steps.normal.flat(), last = steps.oneTriangle.flat(), three = [ steps.normal, steps.noPixels, steps.oneTriangle ];
		const time = ( lists ) => lists.length > 0 ? average( lists.map( pace ) ) : null;

		const measured = {
			frameMs: time( steps.normal ), withoutEffectsMs: time( steps.noEffects ), withoutPixelsMs: time( steps.noPixels ), oneTriangleMs: time( steps.oneTriangle ), withoutDrawsMs: time( steps.noDraws ), withoutPictureMs: time( steps.noPicture ),
			gpuMs: known ? [ ...three, steps.noDraws ].map( ( lists ) => lists.length > 0 ? average( lists.map( ( list ) => gpuTime( list ) ) ) : 0 ) : null, gpuMostMs: known ? average( steps.normal.map( ( list ) => gpuTime( list, most ) ) ) : null, gpuLeastMs: known ? average( ( steps.noDraws.length > 0 ? steps.noDraws : steps.oneTriangle ).map( ( list ) => gpuTime( list, least ) ) ) : null, withoutGpuMs: known ? average( last.map( without ) ) : null, pageMs: steps.noPicture.length > 0 ? average( working ) : null,
			limited: known && stillMatters( steps.oneTriangle ), limitedWithoutDraws: known && isLimit( steps.noDraws.flat() ), limitedWithoutPicture: held > 0.5,
			gpuShare: known ? 1 - average( normal.map( without ) ) / average( normal.map( ( f ) => f.dt ) ) : waits( normal ), idleShare: free( normal ), idleAfter: free( last ),
			chance: doubt( Object.values( steps ).filter( ( lists ) => lists.length >= steps.normal.length ).map( ( lists ) => lists.map( pace ) ) ), gpuChance: known ? doubt( three.map( ( lists ) => lists.map( ( list ) => gpuTime( list ) ) ) ) : 0, laterMs, recordedMs: part.pictureMs, slowSeconds: part.seconds, low, recorded, effects: nameEffects( effects ), covered: nameEffects( covered ), surelyCovered: covered.length > 0 && covered.every( ( e ) => e.isCertain ), stuck, place: root.document === undefined ? 'worker' : root.parent !== undefined && root.parent !== root ? 'embedded' : null,
			...Object.fromEntries( [ 'draws', 'sealed', 'dispatches', 'vertices', 'bytes' ].map( ( name ) => [ name, usually( name ) ] ) )
		};

		return { ...judge( measured ), measured };

	};

	const names = [ 'normal', ...( effects.length > 0 ? [ 'noEffects' ] : [] ), 'noPixels', 'oneTriangle' ];
	let result;

	try {

		await repeat( names );
		explain();
		if ( usually( 'draws' ) > 0 && ( isKnown() && stillMatters( steps.oneTriangle ) || isSlow( steps.oneTriangle ) ) ) { await repeat( [ 'noDraws' ] ); names.push( 'noDraws' ); }
		explain();

		// Not in WebGL 1: without a picture nobody waits for the GPU, so everything would look fast.

		if ( isKnown() && isSlow( steps.noDraws.length > 0 ? steps.noDraws : steps.oneTriangle ) ) { await repeat( [ 'noPicture' ] ); if ( steps.noPicture.length > 0 ) names.push( 'noPicture' ); }
		await check();
		result = conclude();
		while ( result.unclear && steps.normal.length < 2 * rounds && isLate() === false ) { await repeat( names, 1 ); await check(); result = conclude(); }

	} finally { end(); }

	return result;

}

// How much two times differ, as a logarithm. Noise is a factor and not a number of milliseconds: a step with half the time also jumps half as far. But
// short times always jump by some milliseconds, because of timers and the refreshes of the screen.

const apart = ( longer, shorter ) => Math.log( ( longer + SHORT ) / ( shorter + SHORT ) );

/**
 * By how much two steps may differ by chance, see apart(), from the times of each step in each round. What all steps of a round have in common is a
 * change in the game. The rest is noise, and shows how far the difference between two steps can be off.
 */
function doubt( steps ) {

	const rounds = Math.min( ...steps.map( ( list ) => list.length ) ), free = ( rounds - 1 ) * ( steps.length - 1 );
	if ( rounds < 2 ) return 0; // nobody knows
	const rows = Array.from( { length: rounds }, ( _, i ) => steps.map( ( list ) => apart( list[ i ], 0 ) ) ), columns = steps.map( ( _, s ) => average( rows.map( ( row ) => row[ s ] ) ) ), all = average( columns );
	const noise = rows.flatMap( ( row ) => { const mean = average( row ); return row.map( ( x, s ) => ( x - columns[ s ] - mean + all ) ** 2 ); } ).reduce( ( sum, x ) => sum + x, 0 ) / free;
	return SURE[ Math.min( SURE.length, free ) - 1 ] * Math.sqrt( 2 * noise / rounds );

}

/**
 * What the times mean. The shares tell how much shorter a frame gets without the HTML effects of the page, without the pixels, without the geometry,
 * without `commands`: everything else the GPU has to do for the draw calls, without `compositing`: what else the browser does to show a new
 * picture, and without `other`: new data and compute shaders. What was not measured is null: the page has no effects, or the game was fast enough
 * by then, or limited by the page itself. `main` is null if nothing of this limits the game, or if the game is fast enough. Whether it is, the recording
 * knows better than this short test: if something was too slow there, the GPU is never called fast enough here.
 *
 * `gpuMs`: how long the GPU was busy normally, without pixels, with one triangle, and without draw calls, `gpuMostMs`: how long at most normally,
 * `gpuLeastMs`: how long at least in the last of these steps, `withoutGpuMs`: what the page or the screen need anyway. All are null if nobody knows.
 * `pageMs`: how long the page was busy in the last step, without a new picture.
 * `limited`: the GPU was still the limit with one triangle, `limitedWithoutDraws`: and without any draw call, `limitedWithoutPicture`: and without a
 * new picture. `gpuShare`: how much shorter the usual frames would be without all of the GPU's work, `idleShare`: for which part of them nothing was
 * busy, `idleAfter`: the same with one triangle. `chance`: a smaller gain may be chance, see doubt(). Then `unclear` is true, and `main` is null.
 * `gpuChance`: the same for gains that are calculated from `gpuMs`.
 *
 * `recordedMs`: how long a picture took where the recording was slow, 0 if nothing was too slow, `slowSeconds`: how long it was like that, 0 if only single
 * pictures took too long. If the game was faster than that during the test, `faster` is true. Then `main` is null and only the text names what the test has
 * found, because it need not be the reason.
 * `laterMs`: how long a picture took after the last step, null if this was not tried.
 *
 * `effects`: the names of the HTML effects, `covered`: of those that nobody sees, probably or `surelyCovered`, `stuck`: of those that cannot be
 * switched off, `place`: 'worker' or 'embedded' if this test does not see all of the page.
 */
function judge( { frameMs, withoutEffectsMs = null, withoutPixelsMs, oneTriangleMs, withoutDrawsMs = null, withoutPictureMs = null, gpuMs, gpuMostMs = gpuMs?.[ 0 ], gpuLeastMs = gpuMs?.[ withoutDrawsMs === null ? 2 : 3 ], withoutGpuMs, pageMs = withoutPictureMs, limited, limitedWithoutDraws = true, limitedWithoutPicture = true, gpuShare = 1, idleShare = 0, idleAfter = 0, chance = 0, gpuChance = 0, laterMs = null, recordedMs = 0, slowSeconds = 0, low = 0, draws, vertices, bytes, sealed = 0, dispatches = 0, recorded = 0, effects = '', covered = '', surelyCovered = false, stuck = '', place = null } ) {

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' ), ms = ( n ) => n < 10 ? n.toFixed( 1 ) : n.toFixed( 0 ), percent = ( part ) => `${ Math.round( 100 * part ) }%`, share = ( part ) => part === null ? null : frameMs > 0 ? part / frameMs : 0;

	// The gain without effects and without pixels is measured. For the others it has to be calculated, because the page or the screen may take over
	// in between: a frame takes as long as the slower one, and nothing can gain more than the time the GPU works on it.

	const html = withoutEffectsMs === null ? null : Math.max( 0, frameMs - withoutEffectsMs ), pixels = Math.max( 0, frameMs - withoutPixelsMs ), measured = Math.max( 0, Math.min( frameMs, withoutPixelsMs ) - oneTriangleMs );
	const gain = ( ms ) => Math.max( 0, Math.min( ms, frameMs - Math.max( withoutGpuMs, gpuMs[ 0 ] - ms ) ) );
	const most = withoutDrawsMs === null ? Infinity : Math.max( 0, frameMs - withoutDrawsMs ); // everything that belongs to the draw calls
	const geometry = gpuMs === null ? measured : Math.max( measured, Math.min( most, gain( gpuMs[ 1 ] - gpuMs[ 2 ] ) ) );

	// If the GPU was not the limit in the last step, its time there is only an upper bound. But then the rest cannot gain the most: with
	// frame = geometry + rest and rest < page, geometry gains frame - page, and the rest gains frame - max( page, geometry ).

	// The same goes for the step without any draw call: if the GPU was not the limit there, then the draw calls gain at least as much as the others.

	const known = withoutDrawsMs !== null && gpuMs !== null, seen = withoutDrawsMs === null ? 0 : Math.max( 0, Math.min( frameMs, withoutPixelsMs, oneTriangleMs ) - withoutDrawsMs );
	const drawing = gpuMs === null ? seen : Math.max( seen, Math.min( most, gain( gpuMs[ 2 ] - ( known ? gpuMs[ 3 ] : Math.min( html, gpuMs[ 2 ] ) ) ) ) );
	const left = limited || withoutDrawsMs !== null ? drawing : Math.min( drawing, Math.max( pixels, geometry ) );

	// The vertices of render bundles and indirect draws cannot be left out. And without any draw call the test has not seen what was drawn.

	const unsure = share( left ) >= NOTICEABLE && ( sealed > 0.1 * draws || draws === 0 );

	// A few draw calls with one triangle each take no time. So if that step was not played, what is left is something else.

	const few = withoutDrawsMs === null && unsure === false && left > DRAW_MS * draws, rest = few ? DRAW_MS * draws : left;

	// Work for the GPU that belongs neither to the draw calls nor to the picture, such as new data. If the GPU was not the limit in the last step any more,
	// nobody saw how long it takes: no time at all if the recorder knows of none, or else about half of the frame. HTML effects that change by themselves
	// go on without a new picture. But the step without effects still did all of this work, so it takes no longer than a frame there.

	const hasWork = recorded > 0.5 || dispatches > 0 || bytes >= MIB;
	const extra = withoutPictureMs === null ? null : Math.min( withoutEffectsMs ?? Infinity, limitedWithoutPicture ? withoutPictureMs : hasWork ? withoutPictureMs / 2 : 0 );
	const all = few ? left - rest : known === false ? null : limitedWithoutDraws ? gain( gpuMs[ 3 ] ) : Math.min( gain( gpuMs[ 3 ] ), Math.max( geometry, drawing ) );

	// What the browser needs to show a picture. The GPU is busy with that as well, but the game cannot always see it. Without it, a frame takes as long
	// as the slower one again: the page, or what the GPU has to do for the game. Here the longest it may have taken counts. The HTML effects stay.

	const compositing = extra === null || gpuMs === null ? null : Math.max( 0, frameMs - Math.max( withoutPictureMs, pageMs + html, gpuMostMs - Math.max( 0, gpuLeastMs - extra - html ) ) );
	const other = all === null ? null : few ? all : extra === null ? Math.max( 0, all - Math.max( 0, html - Math.max( 0, withoutDrawsMs - gpuMs[ 3 ] ) ) ) : Math.min( all, gain( extra ) );

	const gains = { effects: html, pixels, geometry: unsure ? null : geometry, commands: unsure ? null : rest, compositing, other };
	const shares = Object.fromEntries( Object.entries( gains ).map( ( [ name, gain ] ) => [ name, share( gain ) ] ) );
	const faster = frameMs < ALIKE * recordedMs, isFine = frameMs <= low && ( faster || ! ( recordedMs > 0 ) );
	const largest = Math.max( geometry, rest, ...Object.values( gains ) ), hasGain = isFine === false && share( largest ) >= NOTICEABLE;

	// What only the last steps have found does not count if the game was as fast as they are afterwards, see check().

	const hasChanged = laterMs !== null && largest > Math.max( html, pixels, measured ) && laterMs - ( frameMs - largest ) < NOTICEABLE * laterMs;
	const unclear = hasGain && ( hasChanged || apart( frameMs, frameMs - largest ) < Math.max( chance, largest === html || largest === pixels ? 0 : gpuChance ) );
	const found = hasGain === false || unclear ? null
		: unsure && Math.max( html, compositing, other ) <= Math.max( pixels, rest ) ? ( pixels >= rest ? 'pixels' : 'geometry or commands' )
			: Object.keys( shares ).reduce( ( a, b ) => shares[ b ] > shares[ a ] ? b : a );

	const work = [ recorded > 0.5 && `${ count( recorded ) } draw calls that record vertices (transform feedback)`, dispatches > 0 && `${ count( dispatches ) } calls of compute shaders`, bytes >= MIB && `${ ( bytes / MIB ).toFixed( 1 ) } MiB of new data` ].filter( Boolean ), others = [ `${ count( draws ) } draw calls`, ...other === null ? work : [] ];
	const unseen = stuck !== '' ? `These HTML effects could not be switched off for the test, so try it without them: ${ stuck }. `
		: place === 'worker' ? 'A worker cannot see the HTML effects of the page, such as backdrop-filter, so look for them first. '
			: place === 'embedded' ? 'This test cannot see the HTML effects of the page around the game, such as backdrop-filter, so look for them first. ' : '';
	const still = `Even ${ withoutDrawsMs === null ? 'with one triangle per draw call' : `without ${ recorded > 0.5 ? 'the other draw calls' : 'any draw call' }` }, a picture takes ${ ms( withoutDrawsMs ?? oneTriangleMs ) } ms`;
	const hiding = covered === '' ? '' : ` ${ covered === effects ? 'They' : 'Some' } are ${ surelyCovered ? '' : 'probably ' }covered by other elements, so nobody sees them. Hide ${ covered === effects ? 'them' : 'these' } with visibility: hidden while they are covered: ${ covered }.`;
	const advice = {
		effects: `The HTML effects of the page cost the most: without them, a picture takes ${ ms( withoutEffectsMs ?? 0 ) } ms. The browser has to draw them again for every new picture of the game.${ covered !== '' && covered === effects ? '' : ` Remove them, or make them much smaller: ${ effects }.` }${ hiding }`,
		pixels: 'The pixels cost the most: lower the render scale, switch off multisampling, or make full-screen effects, shadows and transparent layers cheaper.',
		geometry: `The geometry costs the most, ${ count( vertices ) } vertices per frame: use simpler models (levels of detail) and do not draw what nobody sees.`,
		commands: `Fewer pixels or simpler models would hardly help. What is left: ${ others.join( ' and ' ) } per frame. ${ dispatches > 0 && other === null ? 'Make the compute shaders cheaper, merge' : 'Merge' } objects that share a material, or use instancing.`,
		compositing: `${ still }, but only ${ ms( withoutPictureMs ?? 0 ) } ms if the browser gets no new picture to show. So the browser itself needs most of the time, to put the picture on the page. ${ unseen }Make the canvas smaller and switch off multisampling.`,
		other: `${ few ? `Even with one triangle per draw call, the GPU works for ${ ms( gpuMs[ 2 ] ) } ms on a picture, and ${ count( draws ) } draw calls cannot take that long.` : `${ still }.` } ${ work.length === 0 ? UNKNOWN : `What is left: ${ work.join( ' and ' ) } per frame.` } ${ [ dispatches > 0 && 'Make the compute shaders cheaper.', bytes >= MUCH_DATA && 'Upload less: smaller textures, only what has changed, and not in every frame.' ].filter( Boolean ).join( ' ' ) }`.trim(),
		'geometry or commands': `Fewer pixels would hardly help. The test cannot tell geometry and draw calls apart in this game, because of render bundles, indirect draws or calls it has not seen: ${ [ `${ count( vertices ) } vertices`, ...others ].join( ' and ' ) } per frame.`
	};

	const reason = `${ withoutPictureMs === null ? '' : 'It was not faster without a new picture either. ' }Look for a frame limit in the code, in the browser or of the screen.`;
	const free = gpuMs !== null && idleShare >= NOTICEABLE ? ` For at least ${ percent( idleShare ) } of the time neither the page nor the GPU had anything to do for the game. ${ reason }` : '';
	const nothing = isFine ? `This game runs at ${ count( 1000 / frameMs ) } pictures per second, so the GPU is fast enough.`
		: unclear ? 'The times change so much from one round to the next that this test cannot tell. Either the game does very different things at the moment, or something else keeps the graphics chip busy, for example another page or another program. Try it again in a quiet scene.'
			: gpuShare < NOTICEABLE ? `So the GPU is not what limits this game right now.${ free }`
				: gpuMs === null ? `None of these alone makes a noticeable difference. ${ work.length > 0 ? `WebGL 1 does not tell whether it is the ${ work.join( ' and ' ) } per frame, or something other than the GPU.` : 'It is something else, and WebGL 1 does not tell whether the GPU is busy with it.' }`
					: `None of these alone makes a noticeable difference.${ free }`;

	// What is the limit when that has been solved?

	const next = found === null || found === 'effects' || found === 'compositing' ? '' : share( html ) >= NOTICEABLE ? ` The HTML effects of the page cost ${ ms( html ) } ms as well${ covered !== '' && covered === effects ? '.' : `: ${ effects }.` }${ hiding }`
		: gpuMs !== null && limited === false && oneTriangleMs > 20 ? ` After that, something other than the GPU is the limit, at ${ ms( oneTriangleMs ) } ms${ idleAfter >= NOTICEABLE ? `, and for at least ${ percent( idleAfter ) } of that time neither the page nor the GPU has anything to do for the game. ${ reason }` : '.' }` : '';
	const less = `${ withoutEffectsMs === null ? '' : `${ ms( withoutEffectsMs ) } ms without HTML effects, ` }${ ms( withoutPixelsMs ) } ms without pixels, and ${ ms( oneTriangleMs ) } ms with only one triangle per draw call.`;
	const answer = found === null ? '' : `${ advice[ found ] }${ next }`;

	// In a faster scene, something else can cost the most. So nobody may take what was found there for the reason.

	const elsewhere = () => `${ slowSeconds > 0 ? `the game was faster during the test than in the recording. A picture took ${ ms( frameMs ) } ms, and ${ ms( recordedMs ) } ms where it was slow. So the test does not show what made it slow there. Try it again while it is slow.`
		: `a picture took ${ ms( frameMs ) } ms, and the slow ones of the recording took ${ ms( recordedMs ) } ms. There are too few of them for this test, so it does not show what made them slow.` }${ answer && ` In the faster scene, a picture takes ${ less } ${ answer }` }`;
	const text = `GPU test: ${ faster ? elsewhere() : `a picture takes ${ ms( frameMs ) } ms, ${ less } ${ answer || nothing }` }`, main = faster ? null : found;

	return { frameMs, withoutEffectsMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs, withoutPictureMs, main, unclear, faster, shares, text };

}

/** The same result next to another part of the recording. A test from a menu must not say that the GPU is fast enough for a level that was slow later. */
function adapt( result, { pictureMs, seconds } ) {

	if ( pictureMs === 0 ) return result; // nothing in this part says anything else
	const measured = { ...result.measured, recordedMs: pictureMs, slowSeconds: seconds }, other = judge( measured );
	return other.text === result.text ? result : { ...other, measured };

}

return { testGpu, doubt, judge, adapt };

} )();

const { diagnose } = ( () => {

/**
 * diagnose() - tells why a WebGL or WebGPU game stutters. Works with any engine, uses only standard browser functions.
 *
 *   import { diagnose } from 'whylag';
 *   const scope = diagnose();      // at the start, or later in a running game. In the worker, if the game draws there.
 *   ...play...
 *   console.log( scope.text() );   // or scope.report() for the numbers
 *
 * It wraps the browser functions that can make a page wait and measures how long they take. After every frame it looks whether the GPU
 * still has older work. How this becomes an answer is explained in explain.js.
 */


// The first of these questions after a build waits until the shader is ready.

const SHADER_QUERIES = [ 'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getShaderInfoLog', 'getUniformLocation', 'getAttribLocation', 'getActiveUniform', 'getActiveAttrib',
	'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniforms', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getFragDataLocation', 'getTransformFeedbackVarying',
	'uniformBlockBinding', 'validateProgram' ];
const ANSWERED_EARLIER = [ 0x8B85, 0x8B80, 0x8B4F, 0x8B83 ]; // ATTACHED_SHADERS, DELETE_STATUS, SHADER_TYPE, VALIDATE_STATUS

// Other questions. Before the answer comes, the graphics process has to work off everything the page has ordered before. For some, the GPU has
// to finish it as well. Which ones the browser can answer itself is different in each browser. All that are missing here answered at once in
// Chrome and in Firefox.

const PROCESS = 1, GPU = 2; // who has to be ready before the answer comes
const QUESTIONS = [ 'getError', 'clientWaitSync', 'getParameter', 'getIndexedParameter', 'checkFramebufferStatus', 'getUniform', 'getVertexAttrib', 'getTexParameter', 'getSamplerParameter',
	'getBufferParameter', 'getRenderbufferParameter', 'getFramebufferAttachmentParameter', 'getInternalformatParameter', 'getQueryParameter', 'isEnabled', 'isTexture', 'isBuffer', 'isProgram', 'isShader',
	'isFramebuffer', 'isRenderbuffer', 'isSampler', 'isQuery', 'isVertexArray', 'isTransformFeedback' ];

const GL_UPLOADS = [ 'bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexImage2D', 'compressedTexSubImage2D', 'compressedTexImage3D', 'compressedTexSubImage3D' ];
const GL_FILLS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const GL_COPIES = [ 'generateMipmap', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D' ];

const COMPLETION_STATUS_KHR = 0x91B1;
const KEEP = 36000, LEAD = 100; // frames. 10 minutes at 60 per second, see recorded()
const BEAT = 4, LATE = 12, AT_ONCE = 1; // milliseconds, see rest()
const NEXT_BEAT = 4; // a kind of message, see beat() and look()
const AWAY = 900; // milliseconds, see isAway()
const SILENT = 1000; // milliseconds. If there was no beat for so long, there will be none any more.
const TRIP = 1, SEND = 0.2, COPY = 0.7; // milliseconds a question, an upload and each MiB of data take while the GPU has nothing to do
const DOUBTS = 120; // frames, see askBefore()
const OPEN = 50; // see working()
const PAUSE = 4, CROWD = 250; // milliseconds between two draw calls, and draw calls that wait for the GPU, see drew()
const STOP = 2; // milliseconds in a single call, see closely()
const ROUND = 4, LONGEST_ROUND = 16, ENOUGH = 2; // frames in which every call is timed, and how many of them must have a pause, see plan()
const REST = 3000, EFFORT = 0.05; // milliseconds until the next round, and the part of the time that all rounds may take
const SWITCH = 5, TIMED = 0.001; // milliseconds that a round and every timed call can cost at most, see isDistorted()
const GPU_TYPES = [ 'GPURenderPassEncoder', 'GPURenderBundleEncoder', 'GPUComputePassEncoder', 'GPUCommandEncoder', 'GPUQueue', 'GPUDevice', 'GPUBuffer', 'GPUTexture' ];
const MIB = 1048576, MAP_READ = 1; // GPUBufferUsage.MAP_READ

// New data is copied up to three times: by the page into shared memory, which can be timed, by the browser's graphics process, and by the GPU.
// How long the second and the third copy take was measured on a laptop and on a Mac, as a multiple of the page's own part. For memory that was
// mapped, the page's part is not known, so the milliseconds per MiB of an average computer have to do.

const COPIES = {
	chrome: { gl: [ 0, 0.4 ], gpu: [ 3.4, 1.5 ] },
	firefox: { gl: [ 1, 0.25 ], gpu: [ 1.5, 0.6 ] },
	safari: { gl: [ 1.2, 0.1 ], gpu: [ 1.1, 0.6 ] }
};
const MAPPED = [ 0.4, 0.1 ];
const LEAST = 0.04; // milliseconds per MiB for the GPU's own copy, also if the data never was in the page's memory (a video, another canvas)

let active = null;

/**
 * @param {Object} [options]
 * @param {number} [options.slow=50] - A frame longer than this many milliseconds counts as slow.
 * @param {number} [options.low=20] - If the other frames take longer than this on average, the report explains them as well.
 * @return {Object} `report()`, `text()`, `testGpu()`, `frames()`, `reset()` and `stop()`. A second call gives the running recorder.
 */
function diagnose( { slow = 50, low = 20 } = {} ) {

	if ( active !== null ) return active;

	const root = globalThis, page = root.document; // a worker has no document
	const raf = nativeOf( 'requestAnimationFrame' ), later = nativeOf( 'setTimeout' ), soon = nativeOf( 'queueMicrotask' ), submit = originalOf( root.GPUQueue?.prototype, 'submit' ), now = () => performance.now();

	if ( typeof raf !== 'function' ) throw new Error( 'WhyLag: there is no requestAnimationFrame here. Start it in the page, or in the worker that draws.' );

	const patches = createPatches(), { replace } = patches;
	const linked = new WeakSet(), unused = new WeakSet(); // shaders the browser may still be working on; programs that were not used yet
	const parts = new WeakMap(), programs = new Map(); // to find shaders that are built twice: a shader or program -> numbers of its texts; these -> how often
	const touched = new Set(), waiting = []; // contexts and queues that got work since the last mark; marks the GPU has not reached, the oldest first
	let newest = null; // the last one of `touched`
	const canvases = new WeakSet(); // canvases that show 3D pictures
	const met = new WeakSet(), lost = new WeakSet(); // WebGPU devices, and the queues of those that are gone
	const channel = new MessageChannel();

	// Firefox before version 164 tells only with the next submit(), or up to 100 ms late, that the GPU has finished. An empty one helps.

	const agent = root.navigator?.userAgent, firefox = Number( /Firefox\/(\d+)/.exec( agent )?.[ 1 ] ), sleepy = firefox < 164; // NaN in other browsers
	const kind = firefox > 0 ? 'firefox' : /Chrom(e|ium)\//.test( agent ) ? 'chrome' : 'safari', copyTimes = COPIES[ kind ];

	let frames = [], earlier = null, built = 0, repeated = 0, gpuTest = null, testing = null, isTesting = false, endTest = null; // testing: until testGpu() is done, isTesting: only while it changes something
	let running = true, broken = null, stopped = 0, last = 0, lastTime = - 1, hidden = false;
	let inCallback = false, callbackStart = 0, lastBeat = 0, elsewhere = 0; // elsewhere: measured outside the frame function since the last beat
	let round = 0, askedFor = null, due = 0, beats = 0; // see askNow(): its number, the last frame that began with one, how many looks are due at once, and in a sleepy Firefox how many beats are left before the answer can be trusted
	let awake = 0, held = false, sure = false; // when the page last came back from a longer piece of work; whether that was the frame function; whether everything is known that the GPU had finished by then
	let known = 0, planned = 0, chain = 0; // until when it is clear whether the GPU was at work; when the next beat should come, and which row of beats is the last one
	const open = []; // times before that for which it is not clear yet, see working()
	const plans = [], asking = []; // when the last beats should have come; pieces of work for which the answer is on its way, see askNow()
	let calls = 0, lastDraw = 0, inside = 0, insideThen = 0, shortest = Infinity, crowd = 0, isDrawing = false; // see drew()
	let timing = 0, caught = 0, patience = ROUND, roundStart = 0, nextRound = 0; // see plan()
	let depth = 0, nested = 0; // see closely()
	const closer = createPatches();
	let copyStart = 0, copyFrom = 0, copyUntil = 0; // see copyAgain(): when the graphics process began to copy, until when this is counted already, when it will be ready

	// For questions: who has nothing to do since the last one: nobody (0), the graphics process, or the GPU as well. A point in time, how many
	// milliseconds of work the GPU has got since then at most, and the number of draw calls at that time.

	let asked = 0, since = 0, pending = 0, callsThen = 0;
	let inner = false; // inside a function that is measured already, or that belongs to this tool
	let context = null, device = null, gpuName = '', stepMs = null;
	let begun = now(), replied = 0, seenAgain = 0; // when the recording has begun; when somebody last replied to a question, and when the game last came back into sight
	let latest = null; // the last picture that was drawn, see see()
	const gaps = []; // what was not recorded since the recording has begun, see lose()

	// What is known about a frame. Times are milliseconds.
	//
	//   The page      callback: length of the frame function. inside: the part of it that was measured in browser functions. held: how long nothing
	//                 else could run directly after it.
	//   Waiting       waited: the page had nothing to do, the GPU had. idle: both had nothing to do. readWait, uploadWait, pauses, strayPauses,
	//                 stood: time in which the browser may have kept the page waiting for the GPU inside questions, inside uploads, between draw
	//                 calls, the same outside the frame function, and directly after the frame function. Safari always does the last one in WebGPU,
	//                 for the others see held. pause: the longest of the pauses. stops, strayStops, heldStops: which part of pauses, strayPauses and
	//                 held was such a wait, see findStops(). timed: if every call was timed in this frame, how many (or else null), untimed: how many
	//                 draw calls could not be. stopped, strayStopped: how long the page was inside of those that took long.
	//   The GPU       busy: how long it was at work for certain, see working(). behind: it still had older work after the frame function. older: how
	//                 many older frames, only in Chrome. marked: the browser will tell when it has finished this frame, which was ordered at `sent`.
	//                 end: when it had. lag: how long that took. exact: the page was idle then, so the time is right. finished: how many frames
	//                 were finished meanwhile, mostly older ones. blind: nobody can tell (WebGL 1).
	//   New data      bytes. copy, gpuCopy: how long the graphics process and the GPU copy it. copying: how long the former did during this
	//                 frame, see copyAgain(). copyWait: how long the page waited meanwhile. still: how long the browser held it back meanwhile,
	//                 only in Safari, see split().
	//   New shaders   builds: how many. fresh: the browser may be building some for this frame. creating: or for an older one.
	//   Drawing       drew: something was drawn, the first at `drewAt`. draws: objects. orders: draw calls of the page, one can draw many objects.
	//                 sealed: objects whose vertices only the GPU knows, or that cannot be changed. strays: drawn outside the frame function.
	//                 picture: the largest one that was drawn, see see().
	//   This tool     hidden: not to be counted. test: from testGpu(). old: from before the last reset(). building, sending, stalled, blocked,
	//                 drawing, mixed, single: see findExtras().

	const begin = ( t ) => ( { t, dt: 0, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, readWait: 0, busy: 0, upload: 0, uploadWait: 0, copying: 0, copyWait: 0, still: 0, copy: 0, gpuCopy: 0, pauses: 0, strayPauses: 0, pause: 0, timed: timing > 0 ? 0 : null, untimed: 0, stopped: 0, strayStopped: 0, stops: 0, strayStops: 0, held: 0, heldStops: 0, stood: 0, waited: 0, idle: 0, behind: false, older: 0,
		bytes: 0, builds: 0, fresh: false, creating: openPipelines >= atOnce, draws: 0, orders: 0, sealed: 0, dispatches: 0, vertices: 0, strays: 0, drew: false, drewAt: 0, marked: false, sent: 0, blind: false, building: 0, drawing: 0, mixed: false, single: false, blocked: 0, sending: null, stalled: 0, hidden, test: isTesting, lag: null, end: 0, exact: true, finished: 0, calls: null, old: false, picture: null } );

	// Pipelines that are being built while the page goes on. Firefox and Safari build them one after the other with drawing, so one is enough to
	// stop the picture. Chrome builds them beside everything else, until all threads are busy with them: measured on a computer with 12 threads, 4 at
	// once changed nothing, 8 cost 60 ms, and with 16 there was no new picture for 1.4 seconds.

	let openPipelines = 0;
	const atOnce = kind === 'chrome' ? Math.max( 2, ( root.navigator?.hardwareConcurrency || 8 ) / 2 ) : 1;
	let frame = begin( now() );

	// The GPU has been at work from one point in time to the other, without a pause. Nothing the page did meanwhile has cost any time. This often
	// turns out later, so older frames get their part of it. A later proof can also cover a time that was left open before: a question shows only
	// that the GPU was at work while the page waited, but then an older picture turns out to be unfinished still.

	const working = ( from, until ) => {

		const all = [ ...open, [ known, Infinity ] ];
		open.length = 0;

		for ( const [ start, end ] of all ) {

			const a = Math.max( start, from ), b = Math.min( end, until );
			if ( b > a ) atWork( a, b );
			for ( const rest of b > a ? [ [ start, a ], [ b, end ] ] : [ [ start, end ] ] ) if ( rest[ 1 ] > rest[ 0 ] && rest[ 1 ] !== Infinity ) open.push( rest );

		}

		known = Math.max( known, until );
		if ( open.length > OPEN ) open.splice( 0, open.length - OPEN );

	};

	const atWork = ( from, until ) => {

		for ( let i = frames.length, f = frame; f !== undefined; f = frames[ -- i ] ) {

			f.busy += Math.max( 0, Math.min( until, f === frame ? Infinity : f.t + f.dt ) - Math.max( from, f.t ) );
			if ( f.t <= from ) return;

		}

	};

	// An error in this tool must never stop the game. The recording ends then, and the report says so.

	const safely = ( callback ) => {

		if ( running === false ) return;
		try { callback(); } catch ( error ) { broken = String( error?.stack ?? error ); stop(); }

	};

	// Measuring

	const book = ( ms ) => { inside += ms; if ( inCallback ) frame.inside += ms; else elsewhere += ms; };

	const add = ( part, start, name ) => {

		const ms = now() - start;
		frame[ part ] += ms;
		book( ms );

		if ( ms >= 0.1 ) {

			const list = ( frame.calls ??= {} )[ part ] ??= {};
			list[ name ] = ( list[ name ] || 0 ) + ms;

		}

		return ms;

	};

	// Runs a browser function and tells how long it took. Functions that are called inside of it are part of it.

	const measure = ( original, self, args, tell ) => {

		if ( inner ) return original.apply( self, args );
		const start = now();
		inner = true;
		try { return original.apply( self, args ); } finally { inner = false; tell( start ); }

	};

	const timed = ( owner, name, part, before ) => replace( owner, name, ( original ) => function () {

		if ( before !== undefined ) before( this );
		return measure( original, this, arguments, ( start ) => add( part, start, name ) );

	} );

	// A question to the GPU. The way there and back and the copying belong to the question itself, the rest is waiting for the GPU. If the GPU
	// has got no work since the last question, there is nothing to wait for.

	const answered = ( start, name, who, bytes ) => {

		const ms = add( 'read', start, name ), wait = asked >= who ? 0 : Math.max( 0, ms - TRIP - COPY * ( bytes || 0 ) / MIB );
		if ( ms >= 0.1 ) asked = Math.max( asked, who ); // otherwise the browser may have answered it itself
		if ( ms >= TRIP && ms > longest ) { longest = ms; slowest = questions; }
		if ( wait === 0 ) return;
		frame.readWait += wait;
		frame.copyWait += isCopying( start, start + wait );

		// If this takes longer than the work the GPU has got meanwhile, it has been busy since then. That may have begun in the last frame.

		working( callsThen === calls && wait > pending ? since : start, start + wait );

	};

	// When the answer comes, the GPU has often finished everything, and nobody can tell any more that it was at work until then. So it is asked right
	// before. Browsers tell the state of a fence only once per task and repeat it until the next one, but the first answer is always new. So a second
	// fence is kept for this moment. That is only done while there are questions that take long, and before the longest one of a frame.

	let questions = 0, longest = 0, slowest = 0, expected = 0, doubts = 0; // number of the last question in this frame, the longest one: its time and its number, the same number in the frames before, and for how many more frames this counts

	const askBefore = () => {

		for ( const entry of waiting ) {

			const { target, second, start } = entry;
			if ( second === null || isGone( entry ) ) continue;
			entry.second = null;
			const isOpen = target.getSyncParameter( second, target.SYNC_STATUS ) !== target.SIGNALED;
			target.deleteSync( second );
			if ( isOpen ) { working( start, now() ); return; }

		}

	};

	const question = ( owner, name, who, size ) => replace( owner, name, ( original ) => function () {

		if ( inner === false && ++ questions === expected ) safely( askBefore );
		return measure( original, this, arguments, ( start ) => answered( start, name, who, size?.( arguments ) ) );

	} );

	const work = ( target, atMost = Infinity ) => { // for every draw call, so it has to be quick

		if ( target !== newest ) { touched.add( target ); newest = target; }
		asked = 0;
		if ( pending !== Infinity ) pending += atMost;

	};

	const from = ( t ) => { since = t; pending = 0; callsThen = calls; };

	// The graphics process copies new data before it goes on with the next command, the GPU does it between its other work.

	const isCopying = ( from, until ) => Math.max( 0, Math.min( until, copyUntil ) - Math.max( from, copyStart ) ); // for how long meanwhile

	const copied = ( t ) => {

		const until = Math.min( copyUntil, t );
		if ( until > copyFrom ) { frame.copying += until - copyFrom; copyFrom = until; }

	};

	const copyAgain = ( ms, gpuMs ) => {

		const t = now();
		frame.gpuCopy += gpuMs;
		copied( t );
		if ( copyUntil < t ) copyStart = copyFrom = copyUntil = t;
		copyUntil += ms;
		frame.copy += ms;
		pending += 1.2 * ms;

	};

	const send = ( original, self, args, name, bytes, [ again, onGpu ], factor ) => {

		frame.bytes += bytes;

		return measure( original, self, args, ( start ) => {

			const ms = add( 'upload', start, name ), wait = Math.max( 0, ms - SEND - COPY * bytes / MIB );
			frame.uploadWait += wait;
			const base = factor ?? ms - wait;
			copyAgain( again * base, Math.max( onGpu * base, LEAST * bytes / MIB ) );

		} );

	};

	const upload = ( owner, name, times ) => replace( owner, name, ( original ) => function () {

		let bytes = 0;
		try { bytes = uploadSize[ name ]( arguments ) || 0; } catch { /* the browser will complain about the arguments itself */ }
		work( this, 0.5 * bytes / MIB );
		return send( original, this, arguments, name, bytes, times );

	} );

	// These functions only pass work on. If one takes long, the GPU's side is not ready for more, or it is building shaders.

	const passOn = ( original, self, args ) => measure( original, self, args, ( start ) => { const ms = now() - start; frame.waited += ms; book( ms ); } );

	// Chrome stops the page inside any WebGL call when too many commands are waiting: with a slow GPU, 2000 ordinary draw calls are enough. From
	// outside, that is one long pause between two draw calls, much longer than the others, and JavaScript between them looks the same. To tell them
	// apart, every single call would have to be timed, and that costs too much to do it all the time. So it is done for a few frames after such a
	// pause (`timing` > 0), and then there is a rest. What was inside of the calls is waiting. findStops() uses that for the other frames as well.

	const beginDrawing = () => {

		// The browser stops the page only while the GPU is behind. WebGL 1 does not tell whether it is.

		lastDraw = 0;
		crowd = waiting.length > 0 ? waiting.reduce( ( sum, entry ) => sum + entry.frame.draws, 0 ) : context !== null && context.fenceSync === undefined ? frames.slice( - 2 ).reduce( ( sum, f ) => sum + f.draws, 0 ) : - Infinity;

	};

	const drew = ( target, draws, vertices ) => {

		if ( target !== undefined ) work( target );
		if ( frame.drew === false ) { frame.drew = true; frame.drewAt = now(); }
		frame.draws += draws;
		if ( draws > 0 ) { frame.orders ++; if ( timing > 0 && depth === 0 ) frame.untimed ++; }
		frame.vertices += vertices || 0;

		if ( inCallback === false ) {

			// A timer for example. The microtask comes when it is over, and the time until the next one is no pause.

			frame.strays ++;
			if ( isDrawing === false ) { isDrawing = true; beginDrawing(); soon.call( root, () => { isDrawing = false; } ); }

		}

		if ( ( ++ calls & 15 ) !== 0 && lastDraw > 0 ) return;

		const t = now(), gap = t - lastDraw - inside + insideThen;

		if ( lastDraw > 0 ) {

			if ( gap > PAUSE && gap > 4 * shortest && crowd + frame.draws >= CROWD ) { frame[ inCallback ? 'pauses' : 'strayPauses' ] += gap; frame.pause = Math.max( frame.pause, gap ); }
			shortest = Math.min( shortest, gap );

		}

		lastDraw = t;
		insideThen = inside;
		from( t );

	};

	// These can call each other: other tools put functions of their own in between, and somebody may have kept one from an earlier round. So each one
	// counts without the others inside of it (`nested`).

	const closely = ( original ) => function () {

		if ( timing === 0 || inner ) return original.apply( this, arguments ); // the game may have kept this function
		const others = nested, then = inside, start = now();
		nested = 0;
		depth ++;

		try { return original.apply( this, arguments ); } finally {

			const ms = now() - start - inside + then, own = ms - nested;
			nested = others + ms;
			depth --;
			frame.timed ++;
			if ( own > STOP ) frame[ inCallback ? 'stopped' : 'strayStopped' ] += own;

		}

	};

	const plan = ( t ) => { // between two frames

		const isPause = frame.pause > 0, isLong = t - last > low; // a game that runs well needs no explanation

		if ( timing > 0 ) {

			if ( isPause ) caught ++;
			if ( -- timing > 0 && caught < ENOUGH && endTest === null ) return;

			// Pauses that come only now and then need more patience.

			patience = caught > 0 ? ROUND : Math.min( LONGEST_ROUND, 2 * patience );
			timing = 0;
			closer.restore();
			nextRound = t + Math.max( REST, ( t - roundStart ) / EFFORT );

		} else if ( isPause && isLong && t >= nextRound && endTest === null ) {

			timing = patience;
			caught = 0;
			roundStart = t;
			const types = context === null ? [] : [ Object.getPrototypeOf( context ), ...extensions ];
			if ( device !== null ) types.push( ...GPU_TYPES.map( ( name ) => root[ name ]?.prototype ) );
			for ( const type of types ) for ( const [ name, { value } ] of Object.entries( Object.getOwnPropertyDescriptors( type ?? {} ) ) ) if ( name !== 'constructor' && typeof value === 'function' ) closer.replace( type, name, closely );

		}

	};

	// The texts of shaders can be long, so only a number of 53 bits is kept of each. That two different ones get the same number is about as likely
	// as one in a billion for 5000 texts.

	const numberOf = ( text ) => {

		let a = 0x9E3779B9, b = 0x5F356495;
		for ( let i = 0; i < text.length; i ++ ) { const c = text.charCodeAt( i ); a = Math.imul( a ^ c, 0x85EBCA77 ); b = Math.imul( b ^ c, 0xC2B2AE3D ); a ^= a >>> 15; b ^= b >>> 13; }
		return ( b & 0x1FFFFF ) * 0x100000000 + ( a >>> 0 );

	};

	const fresh = ( target ) => { work( target ); frame.fresh = true; };
	const builds = ( target ) => { fresh( target ); frame.builds ++; built ++; };

	// How large the picture is. For `drawingBufferWidth`, Firefox has to ask its graphics process after every change, and the page would wait there
	// (0.8 ms with 3,000 draw calls on their way, measured in Firefox 161). So the size of the canvas counts, which every browser knows at once. A game
	// can draw into several canvases. Then the largest one is its picture. Each frame only gets a reference to it, and a picture is a new object when its
	// size has changed. `of` tells which ones belong together.

	const pictures = new WeakMap(); // the context of a canvas -> its picture

	const see = ( target ) => {

		const { width, height } = target.canvas ?? {};
		if ( ! ( Number.isInteger( width ) && Number.isInteger( height ) && width > 0 && height > 0 ) ) return;
		let picture = pictures.get( target );
		if ( picture?.width !== width || picture.height !== height ) { picture = { width, height, of: picture?.of ?? {} }; pictures.set( target, picture ); }
		if ( frame.picture === null || frame.picture.of === picture.of || width * height > frame.picture.width * frame.picture.height ) frame.picture = picture;

	};

	// WebGL

	const watchDraws = ( owner, contextOf ) => {

		for ( const [ name, [ vertices, copies ] ] of Object.entries( GL_DRAWS ) ) replace( owner, name, ( original ) => function () {

			drew( contextOf( this ), 1, arguments[ vertices ] * ( copies === undefined ? 1 : arguments[ copies ] ) );
			return original.apply( this, arguments );

		} );

		for ( const [ name, [ list, from, copies, copiesFrom, number ] ] of Object.entries( GL_MULTI_DRAWS ) ) replace( owner, name, ( original ) => function () {

			let vertices = 0;
			for ( let i = 0; i < arguments[ number ]; i ++ ) vertices += arguments[ list ]?.[ arguments[ from ] + i ] * ( copies < 0 ? 1 : arguments[ copies ]?.[ arguments[ copiesFrom ] + i ] );
			drew( contextOf( this ), arguments[ number ] || 0, vertices );
			return original.apply( this, arguments );

		} );

	};

	// Some extensions have drawing functions of their own. If the recorder was started late, the game may have their objects already. Asking
	// the context again gives the same ones.

	const contextOfExtension = new WeakMap(), extensions = new Set(), known3d = new WeakSet(); // extensions: the prototypes. known3d: contexts whose extensions are known
	const contextOf = ( x ) => x?.isContextLost === undefined ? contextOfExtension.get( x ) : x;
	const drawingWith = ( gl ) => { if ( gl !== context && gl?.isContextLost !== undefined ) context = gl; return gl; }; // a call without its context fails in the browser as well

	const watchExtension = ( gl, extension ) => {

		const owner = extension && Object.getPrototypeOf( extension );
		if ( ! owner || owner === Object.prototype || contextOfExtension.has( extension ) ) return;
		contextOfExtension.set( extension, gl );
		if ( extensions.has( owner ) ) return;
		extensions.add( owner );
		watchDraws( owner, ( x ) => context = contextOf( x ) ?? context );

	};

	const findExtensions = ( gl ) => {

		if ( gl.getExtension === undefined || known3d.has( gl ) ) return;
		known3d.add( gl );
		for ( const name of [ ...DRAWING_EXTENSIONS, 'OES_vertex_array_object' ] ) watchExtension( gl, originalOf( Object.getPrototypeOf( gl ), 'getExtension' ).call( gl, name ) );

	};

	// A canvas always gives the same context. If the recorder was started late, this one may be old. No browser asks the graphics process for these.

	const isUnused = ( gl ) => gl.isContextLost() === false && [ gl.CURRENT_PROGRAM, gl.ARRAY_BUFFER_BINDING, gl.TEXTURE_BINDING_2D ].every( ( name ) => originalOf( Object.getPrototypeOf( gl ), 'getParameter' ).call( gl, name ) === null );

	for ( const type of [ root.HTMLCanvasElement, root.OffscreenCanvas ] ) replace( type?.prototype, 'getContext', ( original ) => function () {

		const result = original.apply( this, arguments );
		if ( result?.getExtension !== undefined && known3d.has( result ) === false && isUnused( result ) ) known3d.add( result ); // a new one: getExtension() below will see everything
		return result;

	} );

	for ( const type of [ root.WebGLRenderingContext, root.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		for ( const name of SHADER_QUERIES ) replace( G, name, ( original ) => function ( object, value ) {

			// The readiness question of the extension never waits.

			if ( value === COMPLETION_STATUS_KHR ) return original.apply( this, arguments );
			const building = linked.has( object ) && ANSWERED_EARLIER.includes( value ) === false;
			return measure( original, this, arguments, ( start ) => { if ( building ) { linked.delete( object ); add( 'shader', start, name ); } else answered( start, name, PROCESS ); } );

		} );

		for ( const name of QUESTIONS ) question( G, name, PROCESS );
		question( G, 'finish', GPU );
		question( G, 'getBufferSubData', GPU, ( a ) => arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ) );

		// With a pixel buffer, readPixels() only orders the copy.

		replace( G, 'readPixels', ( original ) => function () {

			if ( typeof arguments[ 6 ] === 'number' ) { work( this ); return original.apply( this, arguments ); }
			return measure( original, this, arguments, ( start ) => answered( start, 'readPixels', GPU, 4 * arguments[ 2 ] * arguments[ 3 ] * ( arguments[ 6 ]?.BYTES_PER_ELEMENT || 1 ) ) );

		} );

		for ( const name of GL_UPLOADS ) upload( G, name, copyTimes.gl );
		for ( const name of GL_FILLS ) replace( G, name, ( original ) => function () { drew( drawingWith( this ), 0, 0 ); return original.apply( this, arguments ); } );
		for ( const name of GL_COPIES ) replace( G, name, ( original ) => function () { work( this ); return original.apply( this, arguments ); } );
		watchDraws( G, drawingWith );

		replace( G, 'getExtension', ( original ) => function () { const extension = original.apply( this, arguments ); watchExtension( this, extension ); return extension; } );

		replace( G, 'shaderSource', ( original ) => function ( shader, text ) {

			if ( shader ) parts.set( shader, [ numberOf( String( text ) ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'attachShader', ( original ) => function ( program, shader ) {

			if ( program && shader ) parts.set( program, [ ...( parts.get( program ) || [] ), ...( parts.get( shader ) || [] ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'compileShader', ( original ) => function ( shader ) {

			if ( shader ) linked.add( shader );
			fresh( this );
			return original.apply( this, arguments );

		} );

		replace( G, 'linkProgram', ( original ) => function ( program ) {

			if ( program ) {

				if ( programs.size > 5000 ) programs.clear(); // a page that never stops inventing shaders must not fill the memory
				const key = ( parts.get( program ) || [] ).join(), before = programs.get( key ) || 0;
				if ( key !== '' && before > 0 ) repeated ++;
				programs.set( key, before + 1 );
				linked.add( program );
				unused.add( program );
				builds( this );

			}

			return original.apply( this, arguments );

		} );

		// Browsers check here whether the program was linked, and wait for it. Graphics drivers finish a shader when it is used for the first
		// time, which can be many frames after the link.

		replace( G, 'useProgram', ( original ) => function ( program ) {

			if ( unused.delete( program ) === false ) return original.apply( this, arguments );
			frame.fresh = true;
			return measure( original, this, arguments, ( start ) => add( 'shader', start, 'useProgram' ) );

		} );

	}

	// Taking a picture of the canvas is a question as well. Making a file of it takes time in any case.

	for ( const type of [ root.HTMLCanvasElement, root.OffscreenCanvas ] ) for ( const name of [ 'toDataURL', 'toBlob', 'convertToBlob' ] ) timed( type?.prototype, name, 'read' );

	const copyPicture = ( owner, name ) => replace( owner, name, ( original ) => function ( source ) {

		if ( canvases.has( source ) === false ) return original.apply( this, arguments );
		if ( name === 'drawImage' && this ) withPicture.add( this );
		return measure( original, this, arguments, ( start ) => answered( start, name, GPU ) );

	} );

	// Only a 2D canvas with a copy of a 3D picture has to wait for the GPU. In all others, the time goes into the reading itself.

	const withPicture = new WeakSet();

	for ( const type of [ root.CanvasRenderingContext2D, root.OffscreenCanvasRenderingContext2D ] ) {

		copyPicture( type?.prototype, 'drawImage' );
		replace( type?.prototype, 'getImageData', ( original ) => function () {

			return measure( original, this, arguments, ( start ) => { if ( withPicture.has( this ) ) answered( start, 'getImageData', GPU, 4 * arguments[ 2 ] * arguments[ 3 ] ); else add( 'read', start, 'getImageData' ); } );

		} );

	}

	copyPicture( root, 'createImageBitmap' );

	// WebGPU

	const gpu = ( name ) => root[ name ]?.prototype;
	const copies = ( n ) => n === undefined ? 1 : n;
	const bundled = new WeakMap(); // a bundle, or its encoder -> [ draws, vertices ]
	const Device = gpu( 'GPUDevice' ), Queue = gpu( 'GPUQueue' ), Pass = gpu( 'GPURenderPassEncoder' ), Bundle = gpu( 'GPURenderBundleEncoder' );

	// After a device is lost, some browsers never answer again.

	const meet = ( target ) => {

		if ( ! target?.lost ) return; // called on something else, the browser complains
		device = target;
		if ( met.has( target ) ) return;
		met.add( target );
		target.lost.then( () => lost.add( target.queue ) );

	};

	replace( Device, 'createCommandEncoder', ( original ) => function () { meet( this ); return original.apply( this, arguments ); } );

	const creates = ( target ) => { meet( target ); builds( target?.queue ); };
	for ( const name of [ 'createRenderPipeline', 'createComputePipeline' ] ) {

		timed( Device, name, 'pipeline', creates );

		// The page does not wait for these.

		replace( Device, name + 'Async', ( original ) => function () {

			meet( this );
			work( this?.queue );
			built ++;
			if ( ++ openPipelines >= atOnce ) frame.fresh = true;

			// The page gets the promise that comes after this one. Otherwise the browser would not report an error that the page does not handle.

			return original.apply( this, arguments ).finally( () => { openPipelines --; } );

		} );

	}

	for ( const name of [ 'writeBuffer', 'writeTexture', 'copyExternalImageToTexture' ] ) upload( Queue, name, copyTimes.gpu );

	// Memory that was mapped for writing is sent when it is unmapped.

	const mapped = new WeakMap(); // a buffer -> bytes

	replace( gpu( 'GPUBuffer' ), 'getMappedRange', ( original ) => function () {

		const range = original.apply( this, arguments );
		if ( ( this.usage & MAP_READ ) === 0 ) mapped.set( this, ( mapped.get( this ) || 0 ) + range.byteLength );
		return range;

	} );

	timed( Device, 'createBuffer', 'upload' ); // slow if its memory is mapped at once
	replace( gpu( 'GPUBuffer' ), 'unmap', ( original ) => function () {

		const bytes = mapped.get( this ) || 0;
		mapped.delete( this );
		return send( original, this, arguments, 'unmap', bytes, MAPPED, bytes / MIB );

	} );

	replace( Queue, 'submit', ( original ) => function () { drew( this, 0, 0 ); return passOn( original, this, arguments ); } );
	replace( gpu( 'GPUCanvasContext' ), 'getCurrentTexture', ( original ) => function () { if ( this?.canvas ) { canvases.add( this.canvas ); see( this ); } return passOn( original, this, arguments ); } );

	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect' ] ) {

		const indirect = name.endsWith( 'Indirect' ), vertices = indirect ? () => 0 : ( a ) => a[ 0 ] * copies( a[ 1 ] ); // indirect: only the GPU knows

		replace( Pass, name, ( original ) => function () { frame.draws ++; frame.orders ++; if ( indirect ) frame.sealed ++; frame.vertices += vertices( arguments ) || 0; return original.apply( this, arguments ); } );
		replace( Bundle, name, ( original ) => function () {

			const [ draws, sum ] = bundled.get( this ) || [ 0, 0 ];
			if ( this ) bundled.set( this, [ draws + 1, sum + ( vertices( arguments ) || 0 ) ] );
			return original.apply( this, arguments );

		} );

	}

	replace( Bundle, 'finish', ( original ) => function () { const bundle = original.apply( this, arguments ); bundled.set( bundle, bundled.get( this ) ); return bundle; } );
	replace( Pass, 'executeBundles', ( original ) => function ( list ) {

		if ( ! list?.[ Symbol.iterator ] ) return original.apply( this, arguments ); // the browser complains
		const all = [ ...list ]; // may be something that can be read only once
		frame.orders ++;
		for ( const bundle of all ) { const [ draws, vertices ] = bundled.get( bundle ) || [ 0, 0 ]; frame.draws += draws; frame.sealed += draws; frame.vertices += vertices; }
		return original.call( this, all );

	} );

	for ( const name of [ 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect' ] ) replace( gpu( 'GPUComputePassEncoder' ), name, ( original ) => function () { frame.dispatches ++; return original.apply( this, arguments ); } );

	// A context that was lost does not know its old fences any more, also when it has come back. Asking for one would be an error that the game
	// sees. isSync() is none, and no browser asks the graphics process for it.

	const isLost = ( target ) => lost.has( target ) || target.isContextLost?.() === true;
	const isGone = ( { target, sync } ) => isLost( target ) || ( sync !== null && target.isSync( sync ) === false );

	// Something that is drawn with for the first time. A call without its context fails in the browser as well: such a target is none.

	const meetTarget = ( target ) => {

		try {

			if ( isLost( target ) ) return false;
			if ( target.onSubmittedWorkDone !== undefined ) return true;
			findExtensions( target );
			return target.isContextLost !== undefined;

		} catch { return false; }

	};

	// The GPU: after each piece of work a mark is left behind, and later the browser is asked whether the GPU has reached it. The mark has to
	// follow right after drawing. A browser can hold back the next frame until the GPU has caught up, and then the wait would be over already.

	const mark = () => {

		for ( const target of touched ) {

			if ( meetTarget( target ) === false ) continue;
			const entry = { frame, target, start: now(), end: 0, sync: null, second: null };

			if ( target.onSubmittedWorkDone !== undefined ) {

				const done = () => { entry.end = now(); };
				target.onSubmittedWorkDone().then( done, done );

			} else {

				if ( target.canvas ) { canvases.add( target.canvas ); if ( frame.drew ) see( target ); }
				if ( target.fenceSync === undefined ) { frame.blind = true; continue; } // WebGL 1 cannot tell when the GPU has finished

				// Safari builds missing shaders inside fenceSync().

				passOn( () => {

					entry.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
					if ( doubts > 0 && kind !== 'firefox' ) entry.second = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 ); // see askBefore()
					target.flush();

				}, null, [] );
				if ( entry.sync === null ) continue; // the context is lost

			}

			if ( frame.marked === false ) frame.sent = entry.start;
			frame.marked = true;
			waiting.push( entry );

		}

		if ( touched.size > 0 && callsThen !== calls ) from( now() );
		touched.clear();
		newest = null;

	};

	const reached = ( { target, sync, end } ) => sync === null ? end > 0 : target.getSyncParameter( sync, target.SYNC_STATUS ) === target.SIGNALED;

	const forget = ( { target, sync, second } ) => { if ( sync !== null ) target.deleteSync( sync ); if ( second !== null ) target.deleteSync( second ); };

	const markOutside = () => { if ( touched.size > 0 ) mark(); }; // with the next look. Otherwise it would seem that the page and the GPU had nothing to do.

	const settle = () => {

		const open = []; // marks are reached in their order, so one that is open is enough

		for ( let i = 0; i < waiting.length; i ++ ) {

			const entry = waiting[ i ];
			if ( open.includes( entry.target ) ) continue;
			if ( isGone( entry ) ) { waiting.splice( i --, 1 ); entry.frame.marked = false; continue; }

			if ( reached( entry ) === false ) {

				open.push( entry.target );
				if ( sleepy && entry.sync === null ) submit.call( entry.target, [] );
				continue;

			}

			waiting.splice( i --, 1 );
			forget( entry );
			if ( entry.frame.lag === null ) frame.finished ++;
			entry.frame.end = entry.end || now();
			entry.frame.lag = Math.max( entry.frame.lag, entry.frame.end - entry.start );
			if ( sure === false ) entry.frame.exact = false; // it may have been finished while the page was busy

		}

	};

	// The page has done nothing since the last look. Did the GPU have work meanwhile? If it finished in between, nobody knows when: half of
	// the time counts then, which is right on average. A late look means that something else kept the page busy. It began at some point
	// before the look was due, on average after half of the interval. The looks after a longer piece of work are due at once.

	const rest = ( t ) => {

		const before = waiting.length > 0, gap = Math.max( 0, t - lastBeat - elsewhere ), late = due === 0 && gap > LATE, free = due > 0 ? Math.min( gap, AT_ONCE ) : late ? BEAT / 2 : gap;
		if ( late ) awake = t;
		settle();
		const busy = waiting.length > 0 ? 1 : before ? 0.5 : 0;
		frame.waited += free * busy;
		if ( before ) frame.copyWait += isCopying( t - free, t );
		frame.idle += free * ( 1 - busy );
		if ( held ) frame.held += gap - free;
		if ( held && kind === 'safari' && device !== null ) { frame.stood += gap - free; frame.still += isCopying( lastBeat, t - free ); }
		held = false;
		lastBeat = t;
		elsewhere = 0;
		return late;

	};

	// The most important look is the one right after a longer piece of work, above all the frame function: is the GPU still busy with an older
	// frame? Browsers answer with old news at first, because the news comes with a task of its own, or with two: in Chrome and Safari a fence
	// may be asked only once per task, in Firefox a message brings the answer, in WebGPU one task takes it from the graphics process and the
	// next one brings it here. If the page is busy, the next frame function or a timer of the page can come in between.
	//
	// But tasks of one kind keep their order. So at the end of the work, a timer is started and a message is sent. They wait behind everything
	// that had arrived then. If a fence is still open after both, whenever that is, the GPU had not finished at the end of the work. Nothing is
	// known about the time after that. In WebGPU, a second message, sent by the timer, waits behind the second task. A sleepy Firefox needs an
	// empty submit() first, and time to answer. If the next frame comes earlier, the page was not waiting for the GPU.
	//
	// The same is true for two beats in a row: at the second one, there is news about everything the GPU had finished when the first one was due.
	//
	// If Chrome stops the page inside of a call, only timers run before the next frame function, and every message comes one frame late. But there,
	// the news about a fence waits in the queue of the timers, behind the last question. So the timer from before the work, which comes after it, has
	// fresh news already, though not about what was ordered meanwhile. Nobody has checked this order in workers, so it counts only in pages.

	const decide = ( f, until ) => {

		if ( waiting.length === 0 ) return;
		working( waiting[ 0 ].start, until );
		if ( waiting[ 0 ].frame.t >= f.t ) return;
		f.behind = true;
		if ( kind === 'chrome' ) f.older = Math.max( f.older, new Set( waiting.filter( ( entry ) => entry.frame.t < f.t ).map( ( entry ) => entry.frame ) ).size ); // Safari tells it up to five frames late while the page is busy

	};

	// Another timer and message are sent before the frame function runs, so one of them arrives before all timers and messages of the page. If it
	// is late, the browser itself has held the page back. If the page is busy, the next frame function can come before the last looks, so they
	// carry the number of their round.

	const post = ( kind, itsRound ) => channel.port2.postMessage( [ kind, itsRound ] );
	const ask = () => { due = 0; post( 0, ++ round ); later.call( root, look, 0, 5, round ); };

	const askNow = ( t ) => {

		const last = asking[ asking.length - 1 ], again = last?.itsRound === round; // a page can have many frame functions, one after the other
		lastBeat = awake = t;
		elsewhere = 0;
		if ( again && t - last.end < AT_ONCE ) return;
		if ( again ) round ++;
		due = again ? 3 : 5;
		sure = false;
		asking.push( { itsRound: round, frame, end: t, left: 2 } );
		post( 1, round );
		later.call( root, look, 0, 2, round );

	};

	// Safari holds a timer back for up to 30 ms if it was started by a timer, in low power mode and in an embedded page that nobody has clicked
	// yet. A timer that was started by a message is punctual. So each beat sends a message, and that starts the next one.

	const beat = ( itsChain ) => safely( () => {

		if ( itsChain !== chain ) return;
		const t = now(), end = awake, late = rest( t );
		if ( waiting.length > 0 && plans.length > ( sleepy ? 1 : 0 ) ) working( waiting[ 0 ].start, plans[ 0 ] );
		if ( beats > 0 && -- beats === 0 ) { decide( frame, end ); sure = true; }
		if ( late ) { ask(); askNow( t ); }
		markOutside();
		plans.push( planned );
		if ( plans.length > ( sleepy ? 2 : 1 ) ) plans.shift();
		post( NEXT_BEAT, chain );

	} );

	const goOn = () => {

		const t = now();
		if ( rest( t ) ) { ask(); askNow( t ); }
		markOutside();
		planned = t + BEAT;
		later.call( root, beat, BEAT, chain );

	};

	// which: 0 for the message and 5 for the timer before the work, 1 and 2 for the same after it, 3 for the message that the latter sends

	const look = ( which, itsRound ) => safely( () => {

		rest( now() );
		markOutside();
		if ( itsRound === round ) due --;
		if ( which === 0 ) return;
		const work = asking.find( ( x ) => x.itsRound === itsRound ), webgpu = waiting.length > 0 && waiting[ 0 ].sync === null;
		if ( which === 5 ) { if ( kind === 'chrome' && page && webgpu === false && work !== undefined && waiting[ 0 ]?.frame.t < work.frame.t ) decide( work.frame, work.end ); return; }
		if ( which === 2 ) post( 3, itsRound );
		if ( which === 3 ) asking.splice( asking.indexOf( work ), 1 ); else if ( -- work.left > 0 || webgpu ) return;
		if ( webgpu && sleepy ) { if ( itsRound === round ) beats = 2; return; }
		decide( work.frame, work.end );
		if ( itsRound === round ) sure = true;

	} );

	channel.port1.onmessage = ( { data: [ which, number ] } ) => { if ( which !== NEXT_BEAT ) look( which, number ); else if ( number === chain ) safely( goOn ); };

	// Frames

	// A frame lasts from the first callback of one browser frame to that of the next. The time the browser passes to the callback is not
	// used for this: after a stall it lies in the past, and an 80 ms stall would look like 50 ms.

	// Browsers stop the pictures of a page that nobody sees, or show one per second. That is no stutter. If the whole page is hidden, it is told so,
	// see hide(). If it is embedded in another page that was scrolled on, an observer notices, but not in Firefox when the two belong to different
	// sites. And a worker is told nothing. But then there is no picture for a long time, and nobody is busy, also not with new shaders.

	const embedded = page !== undefined && root.parent !== undefined && root.parent !== root;
	let unseen = false, away = false; // away: the last frame was one of those

	const isAway = ( f, ms ) => {

		if ( ms <= slow || unseen || seenAgain > last ) return ms > slow; // the news that it is in sight again can come before the first picture
		return ( embedded || page === undefined ) && ms > ( away ? slow : AWAY ) && f.idle > 0.9 * ms && [ f, ...frames.slice( - 2 ) ].some( ( x ) => x.fresh || x.creating ) === false;

	};

	const observer = embedded && root.IntersectionObserver ? new root.IntersectionObserver( ( list ) => {

		const { isIntersecting, boundingClientRect: r } = list[ list.length - 1 ];
		if ( unseen ) seenAgain = now();
		unseen = isIntersecting === false && r.bottom > 0 && r.top < root.innerHeight && r.right > 0 && r.left < root.innerWidth; // not if the game's page itself was scrolled

	} ) : null;

	// The command starts this before the page has any element, but not before its first picture.

	if ( observer !== null ) raf.call( root, () => { if ( running && page.documentElement ) observer.observe( page.documentElement ); } );

	// Why the frame that is under way does not count, or null. The words are explained in timeline.js.

	const whyLost = ( isLongAway ) => {

		if ( last === 0 ) return frame.hidden ? 'hidden' : 'start'; // nothing was shown yet
		if ( frame.hidden ) return replied > last ? 'question' : 'hidden';
		return isLongAway === false ? null : unseen || seenAgain > last ? 'unseen' : 'away';

	};

	const lose = ( why, to ) => {

		const from = last === 0 ? begun : last, before = gaps[ gaps.length - 1 ];
		if ( before?.[ 0 ] === why && before[ 2 ] === from ) before[ 2 ] = to; else gaps.push( [ why, from, to ] );

	};

	// Only the last frames of a long recording are kept.

	const shorten = () => {

		frames = frames.slice( - KEEP );
		const { t } = frames[ 0 ];
		while ( gaps.length > 0 && gaps[ 0 ][ 1 ] < t ) gaps.shift(); // what was missing there belongs to this now
		gaps.unshift( [ 'old', begun, t ] );

	};

	const change = ( t ) => {

		copied( t );
		frame.dt = t - last;
		away = isAway( frame, frame.dt );
		const why = whyLost( away );
		if ( why === null ) frames.push( frame ); else lose( why, t );
		if ( frame.picture !== null ) latest = frame.picture;
		last = t;
		frame = begin( t );

	};

	const next = ( time ) => {

		mark(); // work outside requestAnimationFrame
		const t = now(), late = rest( t );
		beats = 0;
		if ( late ) { ask(); askNow( t ); } // a longer piece of work right before this frame
		plan( t );
		change( t );
		if ( frames.length > 1.2 * KEEP ) shorten();
		lastTime = time;
		if ( longest > 0 ) { expected = slowest; doubts = DOUBTS; } else if ( doubts > 0 && -- doubts === 0 ) expected = 0;
		questions = longest = 0;
		if ( t - planned > SILENT ) { chain ++; plans.length = 0; goOn(); } // some pages clear all timers there are, also this one

	};

	const isNext = ( time ) => time !== lastTime && isHolding( time ) === false; // what paceFrames() holds back is still the same frame

	const run = ( callback, time ) => {

		if ( running === false ) return callback( time );

		safely( () => {

			if ( isNext( time ) ) next( time ); else rest( now() );
			inCallback = true;
			callbackStart = now();
			beginDrawing();
			if ( askedFor !== frame ) { askedFor = frame; ask(); } // nothing else can come between the frame functions of one frame

		} );

		try { callback( time ); } finally { safely( () => { mark(); follow(); } ); }

	};

	// An async frame function goes on after its first `await` in microtasks. These run right after it and belong to it. Their end is found by
	// queueing behind them, until nothing has happened for a while. This takes some millionths of a second.

	const follow = () => {

		let quiet = 0, seen = now();

		const check = () => safely( () => {

			const t = now();
			quiet = t - seen > 0.05 || touched.size > 0 ? 0 : quiet + 1;
			seen = t;
			mark();
			if ( quiet < 32 ) { soon.call( root, check ); return; }
			frame.callback += t - Math.max( callbackStart, frame.t );
			inCallback = false;
			held = true;
			askNow( t );

		} );

		soon.call( root, check );

	};

	replace( root, 'requestAnimationFrame', ( original ) => function ( callback ) {

		if ( typeof callback !== 'function' ) return original.apply( this, arguments ); // the browser complains
		return original.call( this, ( time ) => run( callback, time ) );

	} );

	const tick = ( time ) => {

		if ( running === false ) return;
		safely( () => { if ( isNext( time ) ) next( time ); } );
		raf.call( root, tick );

	};

	// The page stands still until the player has answered. That is no stutter either.

	for ( const name of [ 'alert', 'confirm', 'prompt', 'print' ] ) replace( root, name, ( original ) => function () { try { return original.apply( this, arguments ); } finally { frame.hidden = true; replied = now(); } } );

	// Browsers stop hidden pages. That is no stutter.

	const hide = () => { hidden = page.visibilityState !== 'visible'; frame.hidden = true; };

	if ( page ) {

		hidden = frame.hidden = page.visibilityState !== 'visible';
		page.addEventListener( 'visibilitychange', hide );

	}

	raf.call( root, tick );
	lastBeat = now();
	goOn();

	// Asked once, and only when a report is made, because the question can make the page wait.

	const findGpu = () => {

		if ( gpuName !== '' ) return gpuName;

		if ( device !== null && device.adapterInfo ) {

			gpuName = [ device.adapterInfo.vendor, device.adapterInfo.architecture, device.adapterInfo.description ].filter( Boolean ).join( ' ' );

		} else if ( context?.isContextLost() === false ) {

			inner = true;
			gpuName = String( context.getParameter( context.RENDERER ) );
			if ( /^(webkit webgl|mozilla)$/i.test( gpuName ) && context.getExtension( 'WEBGL_debug_renderer_info' ) !== null ) gpuName = String( context.getParameter( 0x9246 ) );
			inner = false;

		}

		return gpuName;

	};

	// Browsers that protect against tracking have a clock with long steps. This is measured once: from one change to the next.

	const clockStep = () => {

		const change = () => { const t = now(); let after = t; for ( let i = 0; i < 1e7 && after === t; i ++ ) after = now(); return after; };

		if ( stepMs === null ) {

			stepMs = Infinity;
			for ( let i = 0, t = change(); i < 3 && stepMs > COARSE; i ++ ) { const next = change(); stepMs = Math.min( stepMs, next - t ); t = next; } // another program can take the processor for a moment, and that looks like a long step

		}

		return stepMs;

	};

	const clock = () => running ? now() : stopped;
	const lastMarked = ( list, to ) => { for ( let i = to - 1; i >= 0; i -- ) if ( list[ i ].marked ) return list[ i ]; };

	// If every call is timed, the frame takes longer. That is not the game's fault, so these frames are left out, unless this is only a small part of
	// them, or they would have been slow all the same: the timing often begins in the middle of a stutter.

	const isDistorted = ( f ) => { const more = SWITCH + f.timed * TIMED; return f.timed !== null && more > 0.1 * f.dt && f.dt - more <= slow; };

	/** `seconds`: only the last part of the recording. `wanted`: its frames, `all`: some before them as well. */
	const recorded = ( seconds = Infinity ) => {

		// The frames before show what is usual, and the reason for a long frame may be in them. But hours of recording must not make this slow.

		const t = clock(), since = t - 1000 * seconds, isWanted = ( f ) => f.old === false && f.t + f.dt > since;
		let first = frames.length;
		while ( first > 0 && isWanted( frames[ first - 1 ] ) ) first --;
		const from = Math.max( 0, first - LEAD ), list = frames.slice( from ).filter( ( f ) => f.test === false );

		// A freeze that is not over yet

		if ( last > 0 && t - last > slow && frame.hidden === false && frame.test === false && isAway( frame, t - last ) === false ) list.push( { ...frame, dt: t - last, callback: frame.callback + ( inCallback ? t - Math.max( callbackStart, frame.t ) : 0 ) } );
		const older = lastMarked( frames, from ) ?? earlier; // the last picture before them
		findExtras( list, t, older === null ? 0 : older.end || t );

		const known = []; // what the last round before them has found out
		for ( let i = from - 1; i >= 0 && known.length < ENOUGH; i -- ) if ( frames[ i ].timed !== null && frames[ i ].pause > 0 ) known.push( frames[ i ] );
		findStops( list, known );

		const own = list.filter( isWanted ), undistorted = own.filter( ( f ) => isDistorted( f ) === false ), wanted = undistorted.length > 0 ? undistorted : own;
		return { wanted, all: list, time: { from: Math.max( begun, since ), to: t, gaps: notRecorded( t, frames.slice( from ).filter( ( f ) => f.test && isWanted( f ) ), own.length > wanted.length ? own.filter( isDistorted ) : [] ) } };

	};

	// Everything that is not in the report: `gaps`, the frames of testGpu(), those that are left out because every call was timed, and the frame that is
	// under way.

	const notRecorded = ( t, tested, timed ) => {

		const why = last > 0 && frame.test ? 'test' : whyLost( isAway( frame, t - last ) );
		return [ ...gaps, ...tested.map( ( f ) => [ 'test', f.t, f.t + f.dt ] ), ...timed.map( ( f ) => [ 'timing', f.t, f.t + f.dt ] ), ...( why === null ? [] : [ [ why, last === 0 ? begun : last, t ] ] ) ];

	};

	const summary = ( { wanted, all, time } ) => summarize( wanted, slow, low, clockStep(), all, time );
	const report = ( seconds ) => {

		const list = recorded( seconds ), r = summary( list ), test = gpuTest === null ? null : adapt( gpuTest, slowPart( list.wanted, r, low ) );
		return { ...r, shadersBuilt: built, shadersBuiltTwice: repeated, gpuTest: test, error: broken, gpu: findGpu(), canvas: sizeOf( r.timeline ) };

	};

	// The last size of the picture. If nothing was drawn in this part of the recording, the one from before. It is a copy, because Firefox sends an object
	// that is twice in an answer only once to the command.

	const sizeOf = ( timeline ) => {

		const last = timeline.filter( ( s ) => s.canvas !== null ).pop(), picture = frame.picture ?? latest;
		return last ? [ ...last.canvas ] : picture && [ picture.width, picture.height ];

	};

	// Some frames are kept: the reason for a long frame can be in one that came before it. The frame that is under way is cut in two.

	const reset = () => {

		const t = now();
		if ( inCallback ) frame.callback += t - Math.max( callbackStart, frame.t ); else rest( t );
		change( t );
		lastDraw = 0;
		earlier = lastMarked( frames, frames.length - LEAD ) ?? earlier;
		frames = frames.slice( - LEAD );
		for ( const f of frames ) f.old = true;
		begun = t;
		gaps.length = 0;
		built = repeated = 0;
		gpuTest = null;

	};

	// The frames of the test are drawn differently on purpose. They are not part of the recording. While it waits for a slow moment, nothing is changed.

	const test = async ( { wait = 0, onWait = () => {}, ...options } = {} ) => {

		if ( running === false ) throw new Error( 'WhyLag: this recorder has been stopped.' );
		const list = recorded(), part = slowPart( list.wanted, summary( list ), low ), isReady = () => running === false || isAsSlow( lastFrames( frames, part, now() ), part );

		if ( wait > 0 && part.seconds > 0 && isReady() === false ) {

			onWait( true );
			await until( isReady, 1000 * wait );
			onWait( false );
			if ( running === false ) throw new Error( 'WhyLag: this recorder has been stopped.' );

		}

		isTesting = frame.test = true;

		try {

			return gpuTest = await testGpu( { framesSince: ( time ) => frames.filter( ( f ) => f.t >= time ), isOpen: ( time ) => waiting.some( ( entry ) => entry.frame.t < time ), extensions, contextOf, onStop: ( end ) => { endTest = end; }, low, part }, options );

		} finally {

			isTesting = false; // the frame that has begun already still belongs to the test
			endTest = null;

		}

	};

	const stop = () => {

		if ( running === false ) return;
		stopped = now();
		running = false;
		active = null;
		if ( endTest !== null ) endTest();
		closer.restore();
		patches.restore();
		channel.port1.close();
		if ( page ) page.removeEventListener( 'visibilitychange', hide );
		observer?.disconnect();
		for ( const entry of waiting.splice( 0 ) ) if ( isGone( entry ) === false ) forget( entry );

	};

	return active = {
		report, reset, stop,
		text: ( seconds ) => describe( report( seconds ) ),
		frames: ( seconds ) => recorded( seconds ).wanted.map( ( f ) => ( { start: f.t, ms: f.dt, parts: split( f ), drawCalls: f.orders, objects: f.draws, vertices: f.vertices, uploadedBytes: f.bytes, shadersBuilt: f.builds, gpuLagMs: f.exact ? f.lag : null } ) ),
		testGpu: ( options ) => testing ??= test( options ).finally( () => { testing = null; } )
	};

}

return { diagnose };

} )();

const { showPanel } = ( () => {

/**
 * showPanel() - shows the answer of diagnose() on top of the page and refreshes it every two seconds.
 *
 * @param {Object} [options] - `seconds`: how far to look back (default 20), and the options of diagnose().
 * @return {{scope: Object, close: Function}}
 */


function showPanel( { seconds = 20, ...options } = {} ) {

	const scope = diagnose( options ), box = document.createElement( 'section' ), output = document.createElement( 'div' ), aborter = new AbortController(), { signal } = aborter;
	box.setAttribute( 'aria-label', 'WhyLag' );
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

return { showPanel };

} )();

const auto = globalThis.whylagOptions || {};
globalThis.whylag = { diagnose, showPanel, paceFrames, ...( auto.panel === false || ! globalThis.document ? { scope: diagnose( auto ) } : showPanel( auto ) ) };

} )();
