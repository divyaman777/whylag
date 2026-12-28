/**
 * When is the game slow? Many games have slow and fast parts. The test of the GPU has to run while the game is as slow as it was in the recording, or
 * else it says what takes time in another scene, and nothing about the problem.
 */

import { nativeOf } from './patches.js';

// The game is as slow as in the recording if its pictures take at least this part of the time. Less than that is not chance. In 87 tests of pages that
// always draw the same, in Chrome, Firefox and Safari, a picture of the test took at least 0.92 times as long as one of the recording before it. And the
// average of a single second was never below 0.83 times the usual one, at 535 moments of such pages in Chrome and Firefox.

export const ALIKE = 0.8;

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
export const explainedMs = ( { late, steady, gpuFps, slowFrames, slowMs, otherFrameMs } ) => late && gpuFps > 0 ? 1000 / gpuFps : steady || slowFrames === 0 ? otherFrameMs : slowMs / slowFrames;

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
export function slowPart( frames, report, low ) {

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
export function lastFrames( frames, { pictureMs }, now ) {

	const since = now - Math.max( PIECE, ENOUGH * pictureMs );
	let first = frames.length;
	while ( first > 0 && frames[ first - 1 ].t >= since && frames[ first - 1 ].test === false ) first --;
	return frames.slice( first );

}

/** Are these frames as slow as that part? Less than half a second does not say. And a page that draws nothing is not slow, whatever its frames do. */
export const isAsSlow = ( frames, part ) => {

	if ( frames.length === 0 ) return false;
	const { time, ms, frames: number, pictures } = measure( frames, part.late );
	return time > PIECE / 2 && pictures > 0 && ( part.late ? ms / pictures >= ALIKE * part.pictureMs : ms / number >= ALIKE * part.frameMs );

};

/** Waits until this is so, but not longer than so many milliseconds. */
export async function until( isSo, limit ) {

	for ( const end = performance.now() + limit; performance.now() < end && isSo() === false; ) await new Promise( ( resolve ) => nativeOf( 'setTimeout' ).call( globalThis, resolve, 100 ) );

}
