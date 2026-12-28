/**
 * Turns recorded frames into an answer. No browser functions are used here.
 *
 * Two things work on a frame at the same time: the page and the GPU. The frame takes as long as the slower of the two. So the time that
 * was spent on something does not tell what it costs: 30 ms of JavaScript cost nothing while the GPU needs 50 ms anyway. split() tells
 * what was going on in a frame, savings() how much shorter the frame would have been without each cause.
 */

import { describeTime, overTime, whatIsMissing } from './timeline.js';

export const CAUSES = {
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
export const COARSE = 5; // milliseconds. With such a clock nothing can be said.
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

export const HINTS = {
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
export function findExtras( frames, now, before = 0 ) {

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
export function findStops( frames, known = [] ) {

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
export function split( f ) {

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
export function savings( f, usual ) {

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
export function habits( frames, slow ) {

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
export function summarize( frames, slow, low, clock = 0, all = frames, { from = 0, to = 0, gaps = [] } = {} ) {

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
export function describe( r ) {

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
