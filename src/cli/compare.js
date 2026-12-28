/**
 * Compares recordings from before and after a change of the game. Games and computers are never as fast as the last time, so one recording of each
 * proves nothing. A difference is clear if every recording of one side is better than every one of the other, and if chance alone would hardly do
 * that, see chanceOf().
 */

import fs from 'node:fs';
import path from 'node:path';
import { CAUSES } from '../explain.js';
import { quoted } from './answers.js';
import { Problem } from './options.js';

const ENOUGH = 0.1; // One in ten. That is what three recordings of each side can reach.
const NOTICEABLE = 0.03; // Nobody notices a smaller difference, also if it is always there.
const LONGER = 1.25; // times. Recordings that differ more may show different parts of the game.

const round = ( n ) => n.toFixed( n < 100 ? 1 : 0 ), ms = ( n ) => `${ round( n ) } ms`;

// What is compared: its name, how it is written, and whether more of it is better

const VALUES = {
	fps: [ 'Frames per second', round, true ],
	usualFrameMs: [ 'Usual frame', ms, false ],
	longestFrameMs: [ 'Longest frame', ms, false ],
	slowPerMinute: [ 'Slow frames per minute', round, false ],
	gpuLagMs: [ 'GPU finishes a picture after', ms, false ]
};

/**
 * How often two games that are equal would look different here. If only chance decides, the values of both sides can come in any order, and all orders
 * are equally likely. In two of them, all of one side are lower than all of the other.
 */
export function chanceOf( n, m ) {

	let orders = 1;
	for ( let i = 1; i <= n; i ++ ) orders *= ( m + i ) / i;
	return 2 / Math.round( orders );

}

// Files

const isFolder = ( file ) => { try { return fs.statSync( file ).isDirectory(); } catch { return false; } };

/** The recordings in a file that `whylag --json` has written, one for each run: the page that drew most often. */
export function readRuns( file ) {

	if ( isFolder( file ) ) throw new Problem( `${ file } is a folder. Name the files in it, for example ${ path.join( file, '*.json' ) }.`, 2 );
	let bytes, pages = null;
	try { bytes = fs.readFileSync( file ); } catch ( error ) { throw new Problem( error.code === 'ENOENT' ? `There is no file ${ file }.` : `${ file } cannot be read: ${ error.message }.`, 2 ); }

	// The PowerShell of Windows writes two bytes for every letter, and a mark at the start that says so. JSON.parse() knows no marks.

	try { pages = JSON.parse( bytes.toString( bytes[ 0 ] === 0xFF && bytes[ 1 ] === 0xFE ? 'utf16le' : 'utf8' ).replace( /^\ufeff/, '' ) ); } catch { /* said below */ }

	const runs = new Map();
	for ( const page of Array.isArray( pages ) ? pages : [] ) if ( runs.has( page?.run ) === false ) runs.set( page?.run, page );
	if ( runs.size === 0 || [ ...runs.values() ].some( ( x ) => [ 'fps', 'usualFrameMs', 'longestFrameMs', 'slowFrames', 'seconds' ].every( ( name ) => Number.isFinite( x?.[ name ] ) ) === false ) ) throw new Problem( `${ file } is not a recording. Make one with: whylag <address> --json > ${ path.basename( file ) }`, 2 );
	return [ ...runs.values() ];

}

/** Replaces * and ? in the name of a file. On Windows, nobody else does it. */
export function expand( files ) {

	return files.flatMap( ( file ) => {

		const name = path.basename( file );
		if ( /[*?]/.test( name ) === false || fs.existsSync( file ) ) return [ file ];
		const pattern = new RegExp( `^${ name.replace( /[.+^${}()|[\]\\]/g, '\\$&' ).replaceAll( '*', '.*' ).replaceAll( '?', '.' ) }$`, process.platform === 'win32' ? 'i' : '' );
		let found = [];
		try { found = fs.readdirSync( path.dirname( file ) ).filter( ( x ) => pattern.test( x ) ).sort(); } catch { /* no such folder */ }
		if ( found.length === 0 ) throw new Problem( `No file is called ${ file }.`, 2 );
		return found.map( ( x ) => path.join( path.dirname( file ), x ) );

	} );

}

/** Which files are from before the change, and which from after it: before-1.json and before-2.json only differ in their number. */
export function setsOf( files ) {

	if ( files.length === 2 ) return files.map( ( file ) => [ file ] );
	const without = ( numbers ) => ( file ) => path.join( path.dirname( file ), path.basename( file, path.extname( file ) ).replace( numbers, '' ) );

	for ( const numbers of [ /[\s._-]*\(?\d+\)?$/, /\d+/g ] ) { // the number at the end, or else any number

		const sets = Map.groupBy( files, without( numbers ) ); // no object: that would put names that are numbers in another order
		if ( sets.size === 2 ) return [ ...sets.values() ];

	}

	throw new Problem( 'Which of these files are from before the change, and which from after it? Give them names like before-1.json, before-2.json and after-1.json, after-2.json.', 2 );

}

// Numbers

const middle = ( list ) => { const i = list.length / 2; return Number.isInteger( i ) ? ( list[ i - 1 ] + list[ i ] ) / 2 : list[ Math.floor( i ) ]; };
const different = ( list ) => [ ...new Set( list ) ];
const sizesOf = ( { timeline, canvas } ) => different( [ ...Array.isArray( timeline ) ? timeline.map( ( x ) => x?.canvas ) : [], canvas ].filter( ( x ) => Array.isArray( x ) && x.length === 2 && x.every( Number.isFinite ) ).map( ( x ) => x.join( ' x ' ) ) );

const lengths = ( seconds ) => { const shortest = Math.min( ...seconds ), longest = Math.max( ...seconds ); return longest > LONGER * shortest ? [ `The recordings are not equally long: ${ Math.round( shortest ) } to ${ Math.round( longest ) } seconds. They may show different parts of the game.` ] : []; };

/** @return {Object} `values`: the middle value and the range of each, null if no recording knows it. `mains`: how often each main cause was named. */
export function summaryOf( runs ) {

	const values = Object.fromEntries( Object.keys( VALUES ).map( ( name ) => {

		const list = runs.map( ( r ) => name === 'slowPerMinute' ? 60 * r.slowFrames / r.seconds : r[ name ] ).filter( Number.isFinite ).sort( ( a, b ) => a - b );
		return [ name, list.length > 0 ? { middle: middle( list ), low: list[ 0 ], high: list[ list.length - 1 ] } : null ];

	} ) );

	const mains = {};
	for ( const { main, clockMs } of runs ) { const name = Object.hasOwn( CAUSES, main ) ? main : Number.isFinite( clockMs ) ? 'unknown' : 'none'; mains[ name ] = ( mains[ name ] ?? 0 ) + 1; }

	return {
		runs: runs.length, values, mains, seconds: [ Math.min( ...runs.map( ( r ) => r.seconds ) ), Math.max( ...runs.map( ( r ) => r.seconds ) ) ],
		browsers: different( runs.map( ( r ) => quoted( r.browser, 50 ) + ( r.headless === true ? ' without a window' : '' ) ) ), chips: different( runs.map( ( r ) => quoted( r.gpu, 100 ) || 'unknown' ) ), sizes: different( runs.flatMap( sizesOf ) )
	};

}

/**
 * @return {Object} `before` and `after`, see summaryOf(). `changes`: for each value 'better', 'worse', 'not clear', 'too few runs', or null if it is not
 * known. `chance`: how often equal games would look better or worse, see chanceOf(). `warnings`: what else was different.
 */
export function compare( before, after ) {

	const a = summaryOf( before ), b = summaryOf( after ), chance = chanceOf( before.length, after.length );

	const changes = Object.fromEntries( Object.entries( VALUES ).map( ( [ name, [ , , isMoreBetter ] ] ) => {

		const x = a.values[ name ], y = b.values[ name ];
		if ( x === null || y === null ) return [ name, null ];
		if ( ( x.low <= y.high && y.low <= x.high ) || Math.abs( y.middle - x.middle ) < NOTICEABLE * Math.max( x.middle, y.middle ) ) return [ name, 'not clear' ];
		return [ name, chance > ENOUGH ? 'too few runs' : ( y.middle > x.middle ) === isMoreBetter ? 'better' : 'worse' ];

	} ) );

	const warnings = [ [ 'The browser', 'browsers', 'That alone can change the numbers.' ], [ 'The graphics chip', 'chips', 'That alone changes the numbers.' ], [ 'The picture size', 'sizes', 'Fewer pixels are less work for the GPU.' ] ]
		.filter( ( [ , name ] ) => different( [ ...a[ name ], ...b[ name ] ] ).length > 1 ).map( ( [ what, name, why ] ) => `${ what } is not the same: before ${ a[ name ].join( ' or ' ) || 'unknown' }, after ${ b[ name ].join( ' or ' ) || 'unknown' }. ${ why }` );

	return { before: a, after: b, changes, chance, warnings: [ ...warnings, ...lengths( [ ...a.seconds, ...b.seconds ] ) ] };

}

// Words

const spell = ( x, write ) => x === null ? 'unknown' : x.low === x.high ? write( x.middle ) : `${ write( x.middle ) } (${ write( x.low ).replace( / ms$/, '' ) } to ${ write( x.high ) })`;
const count = ( runs ) => `${ runs } run${ runs === 1 ? '' : 's' }`;
const causes = ( { mains, runs } ) => Object.entries( mains ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).map( ( [ name, n ] ) => `${ name === 'none' ? 'nothing was too slow' : name === 'unknown' ? 'unknown, the clock of this browser is too rough' : CAUSES[ name ][ 0 ] } (${ n } of ${ count( runs ) })` ).join( ', ' );

const table = ( rows ) => rows.map( ( row ) => row.map( ( text, i ) => i === row.length - 1 ? text : text.padEnd( Math.max( ...rows.map( ( x ) => x[ i ].length ) ) + 3 ) ).join( '' ).trimEnd() ).join( '\n' );

/** Several runs of the same game. */
export const describeRuns = ( summary ) => [ `${ count( summary.runs ) }: the middle value, and the lowest and the highest.`,
	table( Object.entries( VALUES ).map( ( [ name, [ what, write ] ] ) => [ what, spell( summary.values[ name ], write ) ] ) ), `Main cause: ${ causes( summary ) }`, ...lengths( summary.seconds ) ].join( '\n' );

/** The result of compare() in plain words. */
export function describeChange( { before, after, changes, chance, warnings } ) {

	const words = ( name ) => {

		const x = before.values[ name ], y = after.values[ name ], change = changes[ name ];
		if ( change !== 'better' && change !== 'worse' ) return { 'not clear': 'no clear difference', 'too few runs': 'too few runs to tell' }[ change ] ?? '';
		return `${ change }${ x.middle > 0 ? `, ${ y.middle > x.middle ? '+' : '-' }${ Math.round( 100 * Math.abs( y.middle / x.middle - 1 ) ) }%` : '' }`;

	};

	const often = Math.round( 1 / chance ), isEnough = chance <= ENOUGH;

	return [ table( [ [ '', `before (${ count( before.runs ) })`, `after (${ count( after.runs ) })`, '' ], ...Object.entries( VALUES ).map( ( [ name, [ what, write ] ] ) => [ what, spell( before.values[ name ], write ), spell( after.values[ name ], write ), words( name ) ] ) ] ),
		`Main cause before: ${ causes( before ) }`, `Main cause after: ${ causes( after ) }`, '',
		isEnough ? `"Better" and "worse" mean that the ranges do not touch. In each line, two equal games would look like that in one of ${ often } comparisons.`
			: `This cannot tell a change from chance: two equal games would look different in ${ often === 1 ? 'every comparison' : `one of ${ often } comparisons` }. Record at least three times before and three times after the change, for example with --runs 3.`,
		...warnings ].join( '\n' );

}
