// The test of the GPU has to meet the game where it is slow. These games are slow only now and then, at times that are known exactly.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';
import { judge } from '../../src/gpu-test.js';
import { summarize } from '../../src/explain.js';
import { isAsSlow, lastFrames, slowPart } from '../../src/moments.js';
import { frame } from './frame.mjs';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );
const end = () => { scope.stop(); browser.close(); scope = null; };

const TOO_SLOW = /The GPU could not keep up|The GPU finished only/, ENOUGH = /GPU is fast enough/;
const isHonest = ( text, what = '' ) => assert.ok( TOO_SLOW.test( text ) === false || ENOUGH.test( text ) === false, `${ what }\n${ text }` ); // never both in one answer

/**
 * A game with ten objects. The GPU needs `ms` milliseconds for them while `isSlow( second )` is true, and otherwise `fast`. `cause`: for what.
 */
const play = ( isSlow, { ms = 43, fast = 3, cause = 'pixels', options, extra } = {} ) => {

	browser = fakeBrowser( options );
	scope = diagnose();
	const begun = browser.time, draws = 10, vertices = 1000;

	browser.play( ( i, gl ) => {

		const all = isSlow( ( browser.time - begun ) / 1000, i ) ? ms : fast, own = cause === 'compositing' ? 0 : all / draws;
		Object.assign( browser.cost, { pixels: cause === 'pixels' ? own : 0.01, vertex: ( cause === 'geometry' ? own : 0.01 ) / vertices, command: cause === 'commands' ? own : 0.01, page: cause === 'compositing' ? all : 0 } );
		extra?.( i, gl );
		for ( let k = 0; k < draws; k ++ ) gl.drawElements( 4, vertices, 0, 0 );

	} );

};

const seconds = ( n ) => browser.run( 1000 * n );

/** Runs the test and gives its result, with the seconds since the start at which it changed something in the picture for the first time. */
const testNow = async ( options ) => {

	const begun = browser.time;
	let result = null, began = null;
	scope.testGpu( options ).then( ( r ) => { result = r; }, ( error ) => { result = error; } );
	for ( let i = 0; i < 1500 && result === null; i ++ ) { await browser.run( 50 ); if ( began === null && ( browser.context.on || result !== null ) ) began = browser.time; }
	return { ...result, error: result instanceof Error ? result.message : null, began: ( began - begun ) / 1000 };

};

test( 'slow for 20 seconds and then fast: never "could not keep up" and "fast enough" in one answer', async () => {

	for ( const [ like, ms, part ] of [ [ 'chrome', 43, 20 ], [ 'chrome', 84, 6 ], [ 'firefox', 43, 6 ], [ 'safari', 84, 6 ] ] ) { // the usual frames are too long, or they count as slow ones

		play( ( t ) => t < part, { ms, options: { like } } );
		await seconds( 1.5 * part );
		const r = await testNow(), text = scope.text(), what = `${ like } ${ ms }`;
		assert.match( text, TOO_SLOW, what );
		assert.doesNotMatch( text, ENOUGH, what );
		assert.deepEqual( [ r.main, r.faster ], [ null, true ], `${ what }: ${ r.text }` );
		assert.match( r.text, /^GPU test: the game was faster during the test than in the recording\. A picture took 10 ms, and (4[2-6]|8[3-7]) ms where it was slow\. So the test does not show what made it slow there/, what );
		assert.deepEqual( judge( JSON.parse( JSON.stringify( r.measured ) ) ).text, r.text ); // the command makes the sentences again from these numbers
		end();

	}

} );

test( 'the slow part can be short, or the fast one not very fast', async () => {

	for ( const [ what, length, isSlow, times ] of [
		[ '7 of 30 seconds', 30, ( t ) => t > 5 && t < 12, { ms: 45, options: { refresh: 17.5 } } ], // together 20.4 ms, so the average frame is hardly longer than a fast one
		[ 'the first 4 of 10 seconds', 10, ( t ) => t < 4, { ms: 30, fast: 18.5 } ],
		[ 'pictures pile up', 4.1, ( t ) => t < 4, { ms: 24, options: { refresh: 17, ahead: 1000 } } ] // the page orders 59 per second
	] ) {

		play( isSlow, times );
		await seconds( length );
		const r = await testNow(), text = scope.text();
		assert.match( text, TOO_SLOW, what );
		assert.doesNotMatch( text, ENOUGH, `${ what }\n${ text }` );
		assert.equal( r.faster, true, `${ what }: ${ r.text }` );
		assert.match( r.text, new RegExp( ` and ${ times.ms } ms where it was slow` ), what );
		end();

	}

} );

test( 'a few long pictures in a game that is fast otherwise: there is no slow moment to wait for, and the test says what it cannot know', async () => {

	const waits = [];
	play( ( t, i ) => i % 300 === 299, { ms: 84 } );
	await seconds( 10 );
	assert.equal( scope.report().main, 'gpu' );
	const r = await testNow( { wait: 20, onWait: ( x ) => waits.push( x ) } ), text = scope.text();
	assert.deepEqual( waits, [] );
	assert.ok( r.began < 2, `${ r.began } s` );
	assert.equal( r.faster, true );
	assert.match( r.text, /^GPU test: a picture took 1\d ms, and the slow ones of the recording took [78]\d ms\. There are too few of them for this test/ );
	isHonest( text );

} );

test( 'waits for a slow moment, and names the right cause there', async () => {

	for ( const [ like, cause ] of [ [ 'chrome', 'pixels' ], [ 'firefox', 'geometry' ], [ 'safari', 'commands' ] ] ) {

		const waits = [];
		play( ( t ) => t < 5 || t > 13, { cause, options: { like } } );
		await seconds( 10 );
		const r = await testNow( { wait: 20, onWait: ( isWaiting ) => waits.push( [ isWaiting, ( browser.time - 1000 ) / 1000 ] ) } ), what = `${ like } ${ cause }: ${ r.text }`;
		assert.deepEqual( [ r.main, r.faster ], [ cause, false ], what );
		assert.match( r.text, /^GPU test: a picture takes 4\d ms/ );
		assert.deepEqual( waits.map( ( [ isWaiting ] ) => isWaiting ), [ true, false ] );
		assert.equal( Math.round( waits[ 0 ][ 1 ] ), 10 );
		assert.ok( waits[ 1 ][ 1 ] > 13.5 && waits[ 1 ][ 1 ] < 14.5, `${ what }: slow from second 13, and the test began at ${ waits[ 1 ][ 1 ] }` );
		assert.ok( scope.report().seconds > 13, 'nothing is changed while it waits, so this time belongs to the recording' );
		end();

	}

} );

test( 'does not wait if the game is slow already, or if nobody asked for it', async () => {

	for ( const [ isSlow, options ] of [ [ () => true, { wait: 20 } ], [ ( t ) => t < 5, {} ], [ ( t ) => t < 5, undefined ], [ () => false, { wait: 20 } ] ] ) {

		let waits = 0;
		play( isSlow );
		await seconds( 10 );
		const r = await testNow( { ...options, onWait: () => { waits ++; } } );
		assert.equal( waits, 0 );
		assert.ok( r.began < 2, `${ r.began } s` );
		assert.equal( r.faster, isSlow( 0 ) && ! isSlow( 30 ) );
		if ( isSlow( 0 ) === false ) assert.match( r.text, ENOUGH ); // a game without problems still hears that it has none
		end();

	}

} );

test( 'gives up after the time that was given, and tests all the same', async () => {

	play( ( t ) => t < 5 );
	await seconds( 10 );
	const r = await testNow( { wait: 5 } );
	assert.ok( r.began >= 5 && r.began < 7, `${ r.began } s` );
	assert.equal( r.faster, true );
	isHonest( scope.text() );

} );

test( 'what costs the most in a faster scene is still worth a sentence', async () => {

	play( ( t ) => t < 5, { ms: 80, fast: 30, cause: 'geometry' } );
	await seconds( 8 );
	const r = await testNow();
	assert.deepEqual( [ r.main, r.faster ], [ null, true ] ); // whoever reads only `main` would work on the wrong thing
	assert.ok( r.shares.geometry > 0.6 && r.shares.pixels < 0.1 );
	assert.match( r.text, /A picture took 30 ms, and 8\d ms where it was slow\. So the test does not show what made it slow there.* In the faster scene, a picture takes 30 ms without pixels, and 10 ms with only one triangle per draw call\. The geometry costs the most/ );

} );

test( 'the answer fits the part of the recording that it stands in', async () => {

	// First the test in a menu, then a slow level, then the menu again

	play( ( t ) => t > 8 && t < 14 );
	await seconds( 3 );
	assert.match( ( await testNow() ).text, ENOUGH );
	assert.match( scope.text(), ENOUGH );
	await seconds( 15 - browser.time / 1000 );
	const level = scope.report( 5 );
	assert.equal( level.main, 'gpu' );
	assert.equal( level.gpuTest.faster, true );
	isHonest( scope.text( 5 ) );
	isHonest( scope.text() );
	await seconds( 10 );
	assert.equal( scope.report( 5 ).gpuTest.faster, false );
	assert.match( scope.text( 5 ), ENOUGH );

} );

test( 'a test in a fast scene does not become a good one when the slow part is long ago', async () => {

	play( ( t ) => t < 4 );
	await seconds( 6 );
	const r = await testNow();
	assert.equal( r.faster, true );
	await seconds( 20 );
	assert.equal( scope.report( 5 ).gpuTest.text, r.text ); // the panel shows the last 20 seconds only
	assert.doesNotMatch( scope.text( 5 ), ENOUGH );

} );

test( 'a second test does not take the frames of the first one for the game', async () => {

	let isBusy = true;
	play( () => false, { extra: () => { if ( isBusy ) browser.busy( 43 ); } } ); // slow in every step of the test
	await seconds( 4 );
	await testNow();
	isBusy = false;
	const waits = [], r = await testNow( { wait: 3, onWait: ( isWaiting ) => waits.push( isWaiting ) } );
	assert.deepEqual( [ waits, r.faster ], [ [ true, false ], true ], r.text );

} );

test( 'on a fast screen, 18 ms can be too long: then the test says what costs the most and not that the GPU is fast enough', async () => {

	play( () => true, { ms: 18, options: { refresh: 7, ahead: 1000 } } );
	await seconds( 2 );
	assert.equal( scope.report().late, true );
	const r = await testNow( { wait: 20 } );
	assert.deepEqual( [ r.main, r.faster ], [ 'pixels', false ], r.text );
	isHonest( scope.text() );

} );

// The game changes in the middle of the test. Whatever the test names then has to be the reason, or else it has to say that it does not know.

test( 'a game that gets fast during the test: no wrong cause', async () => {

	const moments = { pixels: [ 0.5, 1.5, 2.5 ], geometry: [ 0.5, 1.5, 2.5 ], commands: [ 1, 2.5, 3.5 ], compositing: [ 2.5, 4.1, 4.3, 4.5, 4.7 ] }; // the last one is only found in the last steps

	for ( const [ cause, list ] of Object.entries( moments ) ) for ( const after of [ ...list, 60 ] ) {

		play( ( t ) => t < 3 + after, { cause, options: { like: 'firefox' } } );
		await seconds( 3 );
		const r = await testNow(), what = `${ cause }, fast after ${ after } s: ${ r.text }`;
		if ( after === 60 ) assert.deepEqual( [ r.main, r.unclear, r.faster ], [ cause, false, false ], what ); else assert.ok( [ null, cause ].includes( r.main ), what );
		isHonest( scope.text(), what );
		end();

	}

} );

test( 'stop() ends the waiting', async () => {

	play( ( t ) => t < 5 );
	await seconds( 10 );
	let message = '';
	scope.testGpu( { wait: 20 } ).catch( ( error ) => { message = error.message; } );
	await seconds( 2 );
	scope.stop();
	await seconds( 1 );
	assert.equal( message, 'WhyLag: this recorder has been stopped.' );
	assert.deepEqual( browser.errors, [] );

} );

// The rules on their own. A list of [ how many seconds, how long a frame takes, what else is special ]

const recording = ( ...parts ) => { let t = 0; return parts.flatMap( ( [ length, dt, more ] ) => Array.from( { length: Math.round( 1000 * length / dt ) }, ( _, i ) => { const f = frame( { t, dt, waited: dt, behind: true, ...more?.( i ) } ); t += f.dt; return f; } ) ); };
const partOf = ( frames ) => slowPart( frames, summarize( frames, 50, 20 ), 20 );
const isLike = ( frames, pictureMs, seconds, what ) => { const part = partOf( frames ); assert.ok( Math.abs( part.pictureMs - pictureMs ) < 1 && Math.abs( part.seconds - seconds ) < 1.5, `${ what }: ${ JSON.stringify( part ) }` ); };

test( 'where a recording was slow', () => {

	isLike( recording( [ 20, 43 ], [ 10, 10 ] ), 43, 20, 'slow, then fast' );
	isLike( recording( [ 15, 10 ], [ 15, 43 ] ), 43, 15, 'the average is 16 ms, so the report finds nothing' );
	isLike( recording( [ 10, 84 ], [ 10, 25 ] ), 84, 10, 'the report explains the frames of 84 ms' );
	isLike( recording( [ 1, 300 ], [ 59, 25 ] ), 25, 59, 'the report explains the usual frames, not the loading' );
	isLike( recording( [ 14, 700 ] ), 700, 14, 'a very slow game' );
	isLike( recording( [ 30, 10 ] ), 0, 0, 'a fast game' );
	isLike( recording( [ 30, 20.01 ] ).map( ( f, i ) => ( { ...f, dt: 20 + ( i % 3 - 1 ) * 0.01 } ) ), 0, 0, 'a screen that shows 50 pictures per second' );
	isLike( recording( [ 28, 10 ], [ 2, 30 ] ), 0, 0, 'two seconds of 30, and the report finds nothing' );
	isLike( recording( [ 10, 10 ], [ 0.12, 120 ], [ 10, 10 ] ), 120, 0, 'a single long frame' );
	isLike( recording( [ 10, 10 ], [ 2, 2000 ], [ 10, 10 ] ), 2000, 0, 'a freeze of two seconds is a single frame too' );
	isLike( recording( [ 10, 38, ( i ) => ( { drew: i % 2 === 0 } ) ] ), 76, 10, 'a game that draws only in every second frame' );
	isLike( recording( [ 10, 7, ( i ) => ( { finished: i % 4 === 0 ? 1 : 0 } ) ] ), 28, 10, 'pictures pile up' );

} );

test( 'whether the game is as slow again', () => {

	const isSlow = ( before, after ) => { const frames = recording( ...before ), all = recording( ...before, ...after ), part = partOf( frames ), { t, dt } = all.at( - 1 ); return isAsSlow( lastFrames( all, part, t + dt ), part ); };
	const before = [ [ 10, 43 ], [ 5, 10 ] ], quiet = () => ( { drew: false } );

	assert.equal( isSlow( before, [] ), false );
	assert.equal( isSlow( before, [ [ 0.5, 43 ] ] ), false, 'half a second is too short' );
	assert.equal( isAsSlow( recording( [ 0.3, 43 ] ), partOf( recording( ...before ) ) ), false, 'also if nothing is known of the time before' );
	assert.equal( isSlow( before, [ [ 1.2, 43 ] ] ), true );
	assert.equal( isSlow( before, [ [ 1.2, 37 ] ] ), true, 'nearly as slow' );
	assert.equal( isSlow( before, [ [ 1.2, 30 ] ] ), false );
	assert.equal( isSlow( before, [ [ 0.9, 900 ], [ 0.1, 10 ] ] ), false, 'a single freeze' );
	assert.equal( isSlow( before, [ [ 1.2, 43, quiet ] ] ), false, 'nothing is drawn' );
	assert.equal( isSlow( [ [ 10, 43 ], [ 5, 10, ( i ) => ( { drew: i % 100 === 0 } ) ] ], [] ), false, 'a page that draws only when something changes' );
	assert.equal( isSlow( [ [ 10, 38, ( i ) => ( { drew: i % 2 === 0 } ) ], [ 5, 17, ( i ) => ( { drew: i % 2 === 0 } ) ] ], [] ), false, 'a game that draws only in every second frame' );
	assert.equal( isSlow( [ [ 6, 700 ], [ 5, 10 ] ], [ [ 4.2, 700 ] ] ), true, 'a very slow game' );
	assert.equal( isAsSlow( [], { pictureMs: 43, frameMs: 43, late: false } ), false );

} );
