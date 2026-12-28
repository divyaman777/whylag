/**
 * What a page answers is in its own hands: it can replace the recorder in it, and every function of the browser. People read what this command
 * prints, and so do AI tools that can start programs. So no sentence of a page is passed on. The command only takes numbers, known words and short
 * names from it, and writes the text itself.
 */

import fs from 'node:fs';
import { CAUSES, describe, HINTS, summarize } from '../explain.js';
import { judge } from '../gpu-test.js';
import { explainedMs } from '../moments.js';
import { MISSING, MOST_SECONDS } from '../timeline.js';

/** The code of the recorder. Every word that it can say stands in there. */
export const LIBRARY = fs.readFileSync( new URL( '../../dist/whylag.js', import.meta.url ), 'utf8' );

const CHANGED = 'Something in this page has changed the recorder, or functions of the browser that the recorder needs.';
export const NO_USE = `${ CHANGED } So there is no answer.`;

/** A name that the page has chosen: one line, and not long. */
export const nameOf = ( text, most = 100 ) => typeof text === 'string' ? text.slice( 0, 10 * most ).replace( /[\s\p{C}]+/gu, ' ' ).trim().slice( 0, most ) : '';

/** The same for people. With spaces it could be read as a sentence of this tool, so it stands in quotes then. */
export const quoted = ( text, most ) => { const name = nameOf( text, most ); return name.includes( ' ' ) ? `"${ name.replaceAll( '"', "'" ) }"` : name; };

/** Keeps numbers, yes and no, also in lists and objects. Everything else becomes null, and names that the recorder does not know are left out. */
const numbers = ( x ) => typeof x === 'boolean' || Number.isFinite( x ) ? x : Array.isArray( x ) ? x.map( numbers )
	: x instanceof Object ? Object.fromEntries( Object.entries( x ).filter( ( [ key ] ) => /^\w+$/.test( key ) && LIBRARY.includes( key ) ).map( ( [ key, value ] ) => [ key, numbers( value ) ] ) ) : null;

/** A hint has one number at most, the first one in it. So it can be made again and compared. */
const hintOf = ( hint ) => { const n = Number( String( /\d[\d,]*/.exec( hint ) ?? 0 ).replaceAll( ',', '' ) ); return Object.values( HINTS ).some( ( make ) => make( n ) === hint ) ? hint : ''; };

const isCause = ( x ) => typeof x === 'string' && Object.hasOwn( CAUSES, x );
const causesOf = ( list ) => list.map( ( c ) => ( { ...numbers( c ), cause: c.cause, what: CAUSES[ c.cause ][ 0 ], fix: CAUSES[ c.cause ][ 1 ], hint: hintOf( c.hint ), next: isCause( c.next?.cause ) ? { ...numbers( c.next ), cause: c.next.cause } : null } ) );

// What the answers have to look like: a time or an amount for 0, yes or no for false, and a number or nothing for null

const isMaybe = ( x ) => x === null || Number.isFinite( x );
const isPair = ( x ) => Array.isArray( x ) && x.length === 2 && x.every( Number.isFinite );
const isLike = ( example, x ) => x instanceof Object && Object.entries( example ).every( ( [ key, y ] ) => typeof y === 'boolean' ? typeof x[ key ] === 'boolean' : y === null ? isMaybe( x[ key ] ) : Number.isFinite( x[ key ] ) && x[ key ] >= 0 );

const REPORT = { ...summarize( [], 50, 20 ), shadersBuilt: 0, shadersBuiltTwice: 0 }, CAUSE = { share: 0, ms: 0, frames: 0 }, MEASURED = { frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0, draws: 0, vertices: 0, bytes: 0 };
for ( const key of [ 'main', 'causes', 'otherCauses', 'timeline', 'slowest', 'missing' ] ) delete REPORT[ key ]; // no numbers

// What happened over time: seconds that follow each other, a stretch of them, and known words for what is missing

const isSize = ( x ) => isPair( x ) && x.every( ( n ) => Number.isInteger( n ) && n > 0 );
const isTimeline = ( list ) => Array.isArray( list ) && list.length <= MOST_SECONDS && list.every( ( x, i ) => isLike( { second: 1, frames: 0, longestFrameMs: 0, recordedMs: 0 }, x )
	&& [ x.second, x.frames, x.recordedMs ].every( Number.isInteger ) && x.second > 0 && x.second === list[ 0 ].second + i && x.recordedMs <= 1000 && ( x.canvas === null || isSize( x.canvas ) ) );
const isStretch = ( x, list ) => x === null || ( isLike( { from: 1, to: 1, fps: 0 }, x ) && x.from <= x.to && [ x.from, x.to ].every( ( n ) => list.some( ( { second } ) => second === n ) ) );
const isMissing = ( list ) => Array.isArray( list ) && list.length <= Object.keys( MISSING ).length && list.every( ( x ) => typeof x?.why === 'string' && Object.hasOwn( MISSING, x.why ) && isLike( { seconds: 0 }, x ) );

const isReport = ( r ) => isLike( REPORT, r ) && ( r.late === false || r.gpuFps !== null ) && isTimeline( r.timeline ) && isStretch( r.slowest, r.timeline ) && isMissing( r.missing )
	&& [ r.causes, r.otherCauses ].every( ( list ) => Array.isArray( list ) && list.every( ( c ) => isCause( c?.cause ) && isLike( CAUSE, c ) && c.calls instanceof Object ) );

/**
 * The answer to SNAPSHOT, see recorder.js.
 * @return {Object|null} `id`, `address`, `hidden`, `ms` and the `report`. Null if it cannot be used.
 */
export function pageOf( { id, address, hidden, ms, report } ) {

	if ( Number.isFinite( id ) === false || isReport( report ) === false ) return null;
	const { gpu, canvas, error, main, causes, otherCauses, timeline, slowest, missing, ...others } = report, url = URL.canParse( address ) ? new URL( address ) : { href: '' };
	url.username = url.password = '';

	return { id, address: nameOf( url.href, 1000 ), hidden: hidden === true, ms: Number.isFinite( ms ) ? ms : 0,
		report: { ...numbers( others ), timeline: timeline.map( ( { second, frames, longestFrameMs, recordedMs, canvas } ) => ( { second, frames, longestFrameMs, recordedMs, canvas } ) ),
			slowest: slowest && { from: slowest.from, to: slowest.to, fps: slowest.fps }, missing: missing.map( ( { why, seconds } ) => ( { why, seconds } ) ), main: isCause( main ) ? main : null, causes: causesOf( causes ), otherCauses: causesOf( otherCauses ), gpu: nameOf( gpu, 200 ), canvas: isPair( canvas ) ? canvas : null, error: error ? nameOf( error, 500 ) || 'unknown' : null, gpuTest: null } };

}

/** The report in words. Without a window (`headless`), a browser often draws with the processor, and that is no reason to check the graphics driver. */
export const inPlainWords = ( report, { headless = false } = {} ) => describe( { ...report, gpu: headless ? '' : quoted( report.gpu, 200 ), error: report.error && quoted( report.error, 200 ) } );

// How src/effects.js names the elements, for example "32 × div.glass (backdrop-filter), canvas#game (filter) and 2 more kinds"

const EFFECT = '(?:backdrop-filter|filter|mix-blend-mode)', KIND = `(?:\\d+ × )?[\\w:./[\\]#-]{1,150} \\(${ EFFECT }(?:, ${ EFFECT })*\\)`;
const ELEMENTS = new RegExp( `^${ KIND }(?:, ${ KIND })*(?: and \\d+ more kinds)?$` );

/**
 * The result of testGpu(), judged once more here. Null if it cannot be used. `report`: the one that it will stand in. If something was too slow there,
 * the test must not say that all is well, whatever the page answers.
 */
export function gpuTestOf( { measured }, report = { main: null } ) {

	const { gpuMs, effects, covered, stuck, place, ...others } = measured ?? {};
	const isFit = isLike( MEASURED, others ) && Object.entries( others ).every( ( [ key, x ] ) => key.startsWith( 'limited' ) || key === 'surelyCovered' ? typeof x === 'boolean' : isMaybe( x ) )
		&& ( gpuMs === null || ( Array.isArray( gpuMs ) && [ ...gpuMs, others.withoutGpuMs ].every( Number.isFinite ) && gpuMs.length === 4 ) );
	if ( isFit === false ) return null;

	const elements = ( text ) => typeof text === 'string' && text.length < 600 && ELEMENTS.test( text ) ? text : '';
	const checked = { ...numbers( measured ), effects: elements( effects ), covered: elements( covered ), stuck: elements( stuck ), place: [ 'worker', 'embedded' ].includes( place ) ? place : null };
	if ( report.main !== null && ! ( checked.recordedMs > 0 ) ) Object.assign( checked, { recordedMs: explainedMs( report ), slowSeconds: 0 } );
	return { ...judge( checked ), measured: checked };

}

/**
 * If the test has met a faster scene: how long to record, so that it begins in the slow part. `slowest` is the slowest part of the recording, its seconds
 * are counted from 1. The first one has to be over, because the test looks at the last second.
 */
export function wayThere( { gpuTest, slowest } ) {

	if ( gpuTest.faster === false || gpuTest.measured.slowSeconds === 0 || slowest === null || slowest.to < slowest.from + 2 ) return '';
	return ` To test the GPU where the game is slow, use --seconds ${ slowest.from + 1 }: then the recording ends there, if the game does the same again.`;

}

/** Why testGpu() did not work. Its own sentences stay as they are. */
export function whyNot( { problem } ) {

	const isOurs = typeof problem === 'string' && problem.startsWith( 'WhyLag: ' ) && LIBRARY.includes( `'${ problem }'` );
	return ( isOurs ? problem.replace( 'WhyLag: ', '' ) : quoted( problem ) ) || CHANGED;

}

/** The answer to FRAMES, see profile.js. Null if it cannot be used. */
export function framesOf( answer ) {

	return isPair( answer?.clock ) && Array.isArray( answer.frames ) && answer.frames.every( isPair ) ? answer : null;

}

/** The answer to WRONG_PAGE, see recorder.js: `why` and `hasCode`, or nothing. */
export const wrongOf = ( answer ) => answer?.why === 'ERR_ABORTED' || ( Number.isInteger( answer?.why ) && answer.why >= 400 && answer.why < 1000 ) ? { why: answer.why, hasCode: answer.hasCode === true } : undefined;
