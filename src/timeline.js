/**
 * How the speed changes over time, and which part of the time was not recorded. One average hides both. No browser functions are used here.
 */

// Why a part of the recording can be missing. The command checks with this table that a page has not made up a reason.

export const MISSING = {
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
export const MOST_SECONDS = 3600; // in the list. Of a longer recording, it has the last hour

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
export function overTime( frames, from, to, low ) {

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
export function whatIsMissing( gaps, from, to ) {

	const ms = {};
	for ( const [ why, start, end ] of gaps ) ms[ why ] = ( ms[ why ] ?? 0 ) + Math.max( 0, Math.min( end, to ) - Math.max( start, from ) );
	return Object.entries( ms ).filter( ( x ) => x[ 1 ] >= WORTH ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).map( ( [ why, x ] ) => ( { why, seconds: x / 1000 } ) );

}

/** What the text says about a report: `missing`, and in `changes` what has changed during the recording. Empty if there is nothing to say. */
export function describeTime( { seconds, missing, timeline, slowest } ) {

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
