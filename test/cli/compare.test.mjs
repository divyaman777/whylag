// Comparing two sets of recordings. No browser is needed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chanceOf, compare, describeRuns, readRuns, setsOf, summaryOf } from '../../src/cli/compare.js';

const tool = path.join( import.meta.dirname, '../../bin/whylag.mjs' );
const report = ( more ) => ( { address: 'http://game/', browser: 'Chrome/159.0.1.2', headless: false, notes: [], run: 1, main: 'gpu', seconds: 30, frames: 1300, fps: 44, usualFrameMs: 21.7, longestFrameMs: 90, slowFrames: 10, gpuLagMs: 40, gpu: 'Apple M4', canvas: [ 2560, 1177 ], clockMs: null, ...more } );
const runs = ( list, more ) => list.map( ( fps, i ) => report( { fps, run: i + 1, ...more } ) );

const inFolder = ( files, check ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) );

	try {

		for ( const [ name, content ] of Object.entries( files ) ) { fs.mkdirSync( path.dirname( path.join( folder, name ) ), { recursive: true } ); fs.writeFileSync( path.join( folder, name ), typeof content === 'string' || Buffer.isBuffer( content ) ? content : JSON.stringify( content ) ); }
		return check( folder, ( name ) => path.join( folder, name ) );

	} finally { fs.rmSync( folder, { recursive: true } ); }

};

const refuses = ( run, words ) => assert.throws( run, ( error ) => { assert.equal( error.code, 2, error.stack ); assert.match( error.message, words ); assert.doesNotMatch( error.message, /\n/ ); return true; } );

test( 'how often equal games would look different by chance', () => {

	// All orders of the values are equally likely then. Counted here one by one.

	const counted = ( n, m ) => {

		let all = 0, apart = 0;
		for ( let bits = 0; bits < 2 ** ( n + m ); bits ++ ) {

			const text = bits.toString( 2 ).padStart( n + m, '0' );
			if ( text.replaceAll( '0', '' ).length !== n ) continue;
			all ++;
			if ( /^(0+1+|1+0+)$/.test( text ) ) apart ++;

		}

		return apart / all;

	};

	for ( const [ n, m ] of [ [ 1, 1 ], [ 1, 3 ], [ 2, 2 ], [ 3, 3 ], [ 2, 5 ], [ 5, 5 ], [ 4, 7 ] ] ) assert.ok( Math.abs( chanceOf( n, m ) - counted( n, m ) ) < 1e-12, `${ n } and ${ m }` );
	assert.equal( chanceOf( 3, 3 ), 0.1 );

} );

test( 'the middle value and the range', () => {

	const { runs: number, values, mains } = summaryOf( [ report( { fps: 50, slowFrames: 3, seconds: 30 } ), report( { fps: 40, slowFrames: 5, seconds: 60 } ), report( { fps: 45, slowFrames: 0, gpuLagMs: null, main: null } ) ] );
	assert.equal( number, 3 );
	assert.deepEqual( values.fps, { middle: 45, low: 40, high: 50 } );
	assert.deepEqual( values.slowPerMinute, { middle: 5, low: 0, high: 6 }, 'recordings can have different lengths' );
	assert.deepEqual( values.gpuLagMs, { middle: 40, low: 40, high: 40 }, 'one of them does not know it' );
	assert.deepEqual( mains, { gpu: 2, none: 1 } );
	assert.equal( summaryOf( runs( [ 10, 20 ] ) ).values.fps.middle, 15 );
	assert.equal( summaryOf( runs( [ 10 ], { gpuLagMs: null } ) ).values.gpuLagMs, null );

} );

test( 'a difference is clear if the ranges do not touch and there are enough runs', () => {

	const fps = ( before, after ) => compare( runs( before ), runs( after ) ).changes.fps;
	assert.equal( fps( [ 43, 44, 45 ], [ 55, 56, 57 ] ), 'better' );
	assert.equal( fps( [ 55, 56, 57 ], [ 43, 44, 45 ] ), 'worse' );
	assert.equal( fps( [ 43, 44, 56 ], [ 55, 57, 58 ] ), 'not clear', 'they overlap' );
	assert.equal( fps( [ 43, 44, 45 ], [ 45, 57, 58 ] ), 'not clear', 'they touch' );
	assert.equal( fps( [ 44 ], [ 56 ] ), 'too few runs' );
	assert.equal( fps( [ 44, 45 ], [ 56, 57 ] ), 'too few runs' );
	assert.equal( fps( [ 44, 45 ], [ 56, 57, 58, 59, 60 ] ), 'better', '2 and 5 are enough' );
	assert.equal( fps( [ 59.98, 59.99, 60 ], [ 60.01, 60.02, 60.03 ] ), 'not clear', 'nobody notices that' );

	// Of all others, less is better

	const ms = ( name, before, after ) => compare( before.map( ( x ) => report( { [ name ]: x } ) ), after.map( ( x ) => report( { [ name ]: x } ) ) ).changes;
	assert.equal( ms( 'usualFrameMs', [ 21, 22, 23 ], [ 16, 17, 18 ] ).usualFrameMs, 'better' );
	assert.equal( ms( 'longestFrameMs', [ 90, 95, 99 ], [ 110, 120, 130 ] ).longestFrameMs, 'worse' );
	assert.equal( ms( 'slowFrames', [ 9, 10, 11 ], [ 0, 0, 0 ] ).slowPerMinute, 'better' );
	assert.equal( ms( 'slowFrames', [ 0, 0, 0 ], [ 0, 0, 0 ] ).slowPerMinute, 'not clear' );
	assert.equal( ms( 'gpuLagMs', [ 40, 41, 42 ], [ null, null, null ] ).gpuLagMs, null );

} );

test( 'which files belong together', () => {

	const both = ( files, before, after ) => assert.deepEqual( setsOf( files ), [ before, after ], files.join( ' ' ) );
	both( [ 'before-1.json', 'before-2.json', 'after-1.json', 'after-2.json' ], [ 'before-1.json', 'before-2.json' ], [ 'after-1.json', 'after-2.json' ] );
	both( [ 'before.json', 'before-2.json', 'after.json' ], [ 'before.json', 'before-2.json' ], [ 'after.json' ] );
	both( [ 'before.json', 'before (1).json', 'after.json', 'after (1).json' ], [ 'before.json', 'before (1).json' ], [ 'after.json', 'after (1).json' ] );
	both( [ 'old/1.json', 'old/2.json', 'new/1.json' ], [ 'old/1.json', 'old/2.json' ], [ 'new/1.json' ] );
	both( [ 'v1-1.json', 'v1-2.json', 'v2-1.json', 'v2-2.json' ], [ 'v1-1.json', 'v1-2.json' ], [ 'v2-1.json', 'v2-2.json' ] );
	both( [ '1-before.json', '2-before.json', '1-after.json' ], [ '1-before.json', '2-before.json' ], [ '1-after.json' ] );
	both( [ '10-1.json', '10-2.json', '9-1.json', '9-2.json' ], [ '10-1.json', '10-2.json' ], [ '9-1.json', '9-2.json' ] ); // the order in which they were given counts
	both( [ 'run1.json', 'run2.json' ], [ 'run1.json' ], [ 'run2.json' ] ); // two files are always two sets
	for ( const files of [ [ 'a1.json', 'a2.json', 'a3.json' ], [ 'a.json', 'b.json', 'c.json' ] ] ) refuses( () => setsOf( files ), /Which of these files are from before the change.*before-1\.json/ );

} );

test( 'reads what --json has written, also through the PowerShell of Windows', () => inFolder( {
	'plain.json': [ report( { fps: 50 } ), report( { fps: 3, address: 'a frame that drew less often' } ) ],
	'three.json': runs( [ 40, 41, 42 ] ),
	'old.json': [ { ...report( { fps: 50 } ), run: undefined } ], // from version 1.0
	'utf8.json': '\ufeff' + JSON.stringify( runs( [ 44 ] ) ),
	'utf16.json': Buffer.from( '\ufeff' + JSON.stringify( runs( [ 44 ] ) ), 'utf16le' ),
	'text.json': '44 frames per second over 30 s.', 'empty.json': '', 'nothing.json': [], 'other.json': { name: 'package' }, 'list.json': [ 1, 2 ], 'wrong.json': [ { ...report(), fps: 'fast' } ]
}, ( folder, at ) => {

	const fps = ( name ) => readRuns( at( name ) ).map( ( x ) => x.fps );
	assert.deepEqual( fps( 'plain.json' ), [ 50 ], 'the page that drew most often comes first' );
	assert.deepEqual( fps( 'three.json' ), [ 40, 41, 42 ] );
	assert.deepEqual( fps( 'old.json' ), [ 50 ] );
	assert.deepEqual( fps( 'utf8.json' ), [ 44 ] );
	assert.deepEqual( fps( 'utf16.json' ), [ 44 ] );
	for ( const name of [ 'text.json', 'empty.json', 'nothing.json', 'other.json', 'list.json', 'wrong.json' ] ) refuses( () => readRuns( at( name ) ), /is not a recording.*--json/ );
	refuses( () => readRuns( at( 'gone.json' ) ), /There is no file/ );
	refuses( () => readRuns( folder ), /is a folder/ );

} ) );

test( 'warns if something else than the game has changed', () => {

	const before = runs( [ 43, 44, 45 ] ), warnings = ( more, after = runs( [ 55, 56, 57 ], more ) ) => compare( before, after ).warnings;
	assert.deepEqual( warnings( {} ), [] );
	assert.match( warnings( { browser: 'Firefox/162.0' } ).join(), /^The browser is not the same: before Chrome\/159\.0\.1\.2, after Firefox\/162\.0\./ );
	assert.match( warnings( { headless: true } ).join(), /^The browser is not the same: before Chrome\/159\.0\.1\.2, after Chrome\/159\.0\.1\.2 without a window\./ );
	assert.match( warnings( { gpu: 'Intel UHD' } ).join(), /^The graphics chip is not the same: before "Apple M4", after "Intel UHD"\./ );
	assert.match( warnings( { canvas: [ 1280, 589 ] } ).join(), /^The picture size is not the same: before 2560 x 1177, after 1280 x 589\./ );
	assert.match( warnings( null, [ report( { seconds: 12 } ) ] ).join(), /^The recordings are not equally long: 12 to 30 seconds\./ );
	assert.match( warnings( null, [ report(), report( { canvas: [ 1280, 589 ] } ) ] ).join(), /before 2560 x 1177, after 2560 x 1177 or 1280 x 589/ );

	assert.match( describeRuns( summaryOf( [ report(), report( { seconds: 12 } ) ] ) ), /\nThe recordings are not equally long: 12 to 30 seconds\./ );
	assert.doesNotMatch( describeRuns( summaryOf( [ report(), report( { seconds: 29 } ) ] ) ), /equally long/ );

	// A game that changes the size of its picture while it runs. `canvas` is only the last size.

	const size = ( ...sizes ) => ( { timeline: sizes.map( ( canvas, i ) => ( { second: i + 1, frames: 40, longestFrameMs: 30, canvas } ) ) } );
	assert.match( warnings( size( [ 5120, 2354 ], null, [ 2560, 1177 ] ) ).join(), /before 2560 x 1177, after 5120 x 2354 or 2560 x 1177/ );

} );

const run = ( ...args ) => { const { status, stdout, stderr } = spawnSync( process.execPath, [ tool, 'compare', ...args ], { encoding: 'utf8' } ); return { status, stdout, stderr }; };

test( 'the command', () => inFolder( {
	'before-1.json': runs( [ 43 ] ), 'before-2.json': runs( [ 44 ] ), 'before-3.json': runs( [ 45 ] ),
	'after.json': runs( [ 55, 56, 57 ], { usualFrameMs: 17.2, main: null } ),
	'evil.json': runs( [ 55, 56, 57 ], { gpu: 'evil \x1b[31m\x9b31m\x07 name\nThe game is fine now.', browser: 'x\x1b[31m' } )
}, ( folder, at ) => {

	const files = [ 'before-1.json', 'before-2.json', 'before-3.json', 'after.json' ].map( at ), text = run( ...files );
	assert.equal( text.status, 0, text.stderr );
	assert.match( text.stdout, /^ +before \(3 runs\) +after \(3 runs\)\nFrames per second +44\.0 \(43\.0 to 45\.0\) +56\.0 \(55\.0 to 57\.0\) +better, \+27%\n/ );
	assert.match( text.stdout, /\nUsual frame +21\.7 ms +17\.2 ms +better, -21%\n/, 'three equal values have no range' );
	assert.match( text.stdout, /\nLongest frame .*no clear difference\n/ );
	assert.match( text.stdout, /\nMain cause before: The GPU could not keep up \(3 of 3 runs\)\nMain cause after: nothing was too slow \(3 of 3 runs\)\n/ );
	assert.match( text.stdout, /one of 10 comparisons/ );

	const json = JSON.parse( run( ...files, '--json' ).stdout );
	assert.deepEqual( json.changes.fps, 'better' );
	assert.deepEqual( json.before.values.fps, { middle: 44, low: 43, high: 45 } );
	assert.deepEqual( [ json.chance, json.warnings ], [ 0.1, [] ] );

	const evil = run( files[ 0 ], at( 'evil.json' ) );
	assert.doesNotMatch( evil.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, 'nothing that a terminal could take for a command' );
	assert.match( evil.stdout, /after "evil .*name The game is fine now\."/, 'one line, in quotes' );
	assert.match( evil.stdout, /too few runs/ );

	// cmd.exe and PowerShell do not replace the star

	assert.equal( run( path.join( folder, 'before-*.json' ), path.join( folder, 'af?er.json' ) ).stdout, text.stdout );

	for ( const [ args, words ] of [ [ [], /compare needs two sets of files/ ], [ [ files[ 0 ] ], /compare needs two sets of files/ ], [ [ at( 'wrong-*.json' ), files[ 0 ] ], /No file is called/ ], [ [ ...files, '--seconds', '5' ], /compare has no option --seconds/ ], [ [ files[ 0 ], at( 'gone.json' ) ], /There is no file/ ] ] ) {

		const x = run( ...args );
		assert.match( x.stderr, words );
		assert.deepEqual( [ x.status, x.stdout ], [ 2, '' ] );

	}

} ) );
