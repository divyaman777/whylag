// How the speed changes over time, and why some of the time is missing in a recording
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { frame } from './frame.mjs';
import { diagnose } from '../../src/diagnose.js';
import { describe, summarize } from '../../src/explain.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = browser = null; } );

const start = ( options ) => { browser = fakeBrowser( options ); scope = diagnose(); return browser; };
const near = ( value, expected, tolerance, what ) => assert.ok( Math.abs( value - expected ) <= tolerance, `${ what }: ${ value } instead of ${ expected }` );
const triangle = ( gl ) => gl.drawArrays( 4, 0, 3 );
const triangleGpu = () => { const { device, gpuCanvas } = browser, encoder = device.createCommandEncoder(); gpuCanvas.getCurrentTexture(); encoder.beginRenderPass( {} ).draw( 3 ); device.queue.submit( [ encoder.finish() ] ); };
const lines = ( words ) => scope.text().split( '\n' ).filter( ( line ) => words.test( line ) );
const sum = ( list, value ) => list.reduce( ( all, x ) => all + value( x ), 0 );

/** The report about frames of these lengths, one after the other. */
const reportOf = ( times, more = {} ) => {

	let t = 0;
	const frames = times.map( ( dt ) => { const f = frame( { t, dt, sent: t, end: t + 1, idle: dt } ); t += dt; return f; } );
	return { ...summarize( frames, 50, 20, 0, frames, { from: 0, to: t, ...more } ), shadersBuilt: 0, shadersBuiltTwice: 0, gpu: 'Fake GPU', gpuTest: null, error: null };

};

/** Lengths of frames: so many of them in every second. */
const perSecond = ( ...numbers ) => numbers.flatMap( ( n ) => Array( n ).fill( 1000 / n ) );

// The list

test( 'a game that is slow in the first seconds: one entry per second, and the slow stretch', async () => {

	start();
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( browser.time - begun < 3000 ? 40 : 23 ); } );
	await browser.run( 500 );
	scope.reset();
	const begun = browser.time;
	await browser.run( 7900 );
	const r = scope.report();

	assert.equal( r.timeline.length, 8 );
	assert.deepEqual( r.timeline.map( ( x ) => x.second ), [ 1, 2, 3, 4, 5, 6, 7, 8 ] );
	assert.deepEqual( r.timeline.map( ( x ) => x.frames > 30 ), [ false, false, false, true, true, true, true, true ] );
	assert.equal( sum( r.timeline, ( x ) => x.frames ), r.frames );
	near( r.timeline[ 0 ].longestFrameMs, 40, 0.5, 'longest frame' );
	near( r.timeline[ 6 ].longestFrameMs, 23, 0.5, 'longest frame' );
	assert.deepEqual( r.timeline.slice( 0, 7 ).map( ( x ) => x.recordedMs ), Array( 7 ).fill( 1000 ) );
	assert.deepEqual( [ r.slowest.from, r.slowest.to ], [ 1, 3 ] );
	near( r.slowest.fps, 25, 0.5, 'frames per second' );
	assert.deepEqual( lines( /Slowest/ ), [ 'Slowest: second 1 to 3, 25 frames per second.' ] );
	assert.deepEqual( r.missing, [] );

} );

test( 'only the last seconds: they are counted from 1 again', async () => {

	start();
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( browser.time - begun < 6000 ? 23 : 60 ); } );
	const begun = browser.time;
	await browser.run( 8900 );
	const r = scope.report( 6 );
	assert.equal( r.timeline.length, 6 );
	assert.deepEqual( [ r.timeline[ 0 ].second, r.slowest.from, r.slowest.to ], [ 1, 4, 6 ] ); // 2.9 s to 8.9 s: it is slow from 6 s on
	assert.equal( scope.report( 100 ).timeline.length, 9, 'not more than was recorded' );

} );

test( 'a long freeze: seconds without a new frame stay in the list', async () => {

	start();
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( i === 100 ? 3300 : 1 ); } ); // 100 frames of 10 ms
	await browser.run( 200 );
	scope.reset();
	await browser.run( 7000 );
	const { timeline, slowest, frames } = scope.report();
	assert.equal( timeline.length, 7 );
	assert.deepEqual( timeline.map( ( x ) => x.frames > 0 ), [ true, false, false, false, true, true, true ] );
	assert.deepEqual( timeline.slice( 0, 6 ).map( ( x ) => x.recordedMs ), Array( 6 ).fill( 1000 ), 'the freeze itself was recorded' );
	near( timeline[ 0 ].longestFrameMs, 3300, 15, 'the freeze belongs to the second in which it began' );
	assert.equal( sum( timeline, ( x ) => x.frames ), frames );
	assert.equal( slowest, null, 'one long frame is a stutter, and the first line of the text names it' );

} );

test( 'in a very long recording, only the last hour is listed', () => {

	const { timeline, frames } = reportOf( Array( 4000 ).fill( 1000 ) );
	assert.equal( timeline.length, 3600 );
	assert.deepEqual( [ timeline[ 0 ].second, timeline.at( - 1 ).second, frames ], [ 401, 4000, 4000 ] );

} );

test( 'nothing is twice in the report', async () => {

	start(); // Firefox sends an object to the command only once. In every other place, there is only a number for it, and the whole answer cannot be used.
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( browser.time - begun < 3000 ? 40 : 5 ); if ( i === 500 ) confirm( 'Again?' ); } );
	const begun = browser.time;
	await browser.run( 12000 );
	const r = scope.report(), seen = new Set(), walk = ( x ) => { if ( x instanceof Object ) { assert.ok( seen.has( x ) === false, JSON.stringify( x ) ); seen.add( x ); Object.values( x ).forEach( walk ); } };
	assert.ok( r.slowest !== null && r.missing.length > 0 && r.canvas !== null );
	walk( r );

} );

// The slow stretch

test( 'what a player would call slow', () => {

	const slowest = ( ...numbers ) => { const { slowest: x } = reportOf( perSecond( ...numbers ) ); return x && [ x.from, x.to, Math.round( x.fps ) ]; };

	assert.deepEqual( slowest( 24, 27, 32, 41, 43, 44, 42, 41, 44, 43 ), [ 1, 3, 28 ] ); // measured on a real page, after a start
	assert.deepEqual( slowest( 60, 60, 60, 60, 60, 60, 21, 20, 22, 21, 60, 60, 60, 60 ), [ 7, 10, 21 ] );
	assert.deepEqual( slowest( ...Array( 20 ).fill( 25 ), ...Array( 5 ).fill( 60 ) ), [ 1, 20, 25 ], 'also if it is slow for most of the time' );
	assert.deepEqual( slowest( 60, 60, 60, 60, 15, 60, 60, 60, 60 ), [ 5, 5, 15 ], 'only one second, but a very slow one' );
	assert.deepEqual( slowest( 60, 60, 60, 60, 40, 41, 40, 60, 60, 60, 25, 24, 60, 60, 60 ), [ 11, 12, 25 ], 'the slowest of two' );
	assert.deepEqual( slowest( 60, 60, 60, 30, 31, 49, 29, 30, 60, 60, 60 ), [ 4, 8, 34 ], 'one better second in between does not end it' );

	assert.equal( slowest( 60, 58, 60, 55, 57, 60, 59, 54, 56, 60 ), null, 'the usual ups and downs' );
	assert.equal( slowest( 30, 28, 30, 27, 28, 30, 29, 26, 28, 30 ), null, 'the same in a slow game' );
	assert.equal( slowest( 120, 120, 120, 120, 60, 60, 60, 60, 120, 120, 120 ), null, '60 pictures per second are fast enough' );
	assert.equal( slowest( 60, 30 ), null, 'too short to tell' );

	const inSteps = ( n ) => [ ...Array( n - 1 ).fill( 0 ), 100 ]; // the clock of some browsers only knows steps of 100 ms
	const steps = reportOf( [ ...Array( 40 ).fill( 6 ), ...Array( 40 ).fill( 2 ), ...Array( 40 ).fill( 6 ) ].flatMap( inSteps ) ).slowest;
	assert.deepEqual( [ steps?.from, steps?.to, Math.round( steps?.fps ) ], [ 5, 8, 20 ] );

	const stutter = perSecond( 60, 60, 60, 60, 60, 60, 60, 60 );
	stutter[ 200 ] = 900;
	assert.equal( reportOf( stutter ).slowest, null, 'one long frame is no slow stretch' );
	stutter[ 215 ] = stutter[ 230 ] = stutter[ 245 ] = 500;
	assert.notEqual( reportOf( stutter ).slowest, null, 'four of them in a row are' );

} );

test( 'a second that was recorded only in part is not slow', async () => {

	start();
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( 24 ); } );
	await browser.run( 200 );
	scope.reset();

	for ( let i = 0; i < 4; i ++ ) { // nobody sees the page for 700 ms, again and again

		await browser.run( 2300 );
		browser.show( false );
		browser.busy( 700 );
		browser.show( true );

	}

	await browser.run( 2040 );
	const { timeline, slowest, fps } = scope.report();
	assert.equal( slowest, null, JSON.stringify( timeline ) );
	assert.ok( timeline.some( ( x ) => x.frames < 0.5 * fps ), 'such seconds have fewer frames' );
	for ( const x of timeline ) assert.ok( x.recordedMs === 0 || x.frames / x.recordedMs * 1000 > 0.7 * fps, JSON.stringify( x ) );

} );

test( 'while nothing is drawn, nobody knows how fast the game is', async () => {

	start(); // a loading screen of 5 s that runs at 100 pictures per second, then a steady game with 40
	browser.play( ( i, gl ) => { if ( browser.time - begun > 5000 ) { triangle( gl ); browser.busy( 25 ); } } );
	const begun = browser.time;
	await browser.run( 15000 );
	assert.equal( scope.report().slowest, null, JSON.stringify( scope.report().slowest ) );

} );

// The size of the picture

for ( const [ api, draw, canvasOf ] of [ [ 'WebGL', ( i, gl ) => triangle( gl ), () => browser.context.canvas ], [ 'WebGPU', triangleGpu, () => browser.gpuCanvas.canvas ] ] ) test( `${ api }: a game that makes its picture smaller`, async () => {

	start();
	browser.play( draw );
	await browser.run( 200 );
	assert.deepEqual( scope.report().canvas, [ 1280, 720 ] );
	assert.deepEqual( lines( /size/ ), [] );
	scope.reset();
	await browser.run( 2500 );
	Object.assign( canvasOf(), { width: 800, height: 450 } );
	await browser.run( 1700 );
	const r = scope.report();
	assert.deepEqual( r.timeline.map( ( x ) => x.canvas[ 0 ] ), [ 1280, 1280, 800, 800, 800 ] );
	assert.deepEqual( r.canvas, [ 800, 450 ] );
	assert.deepEqual( lines( /size/ ), [ 'The picture changed its size in second 3, from 1280 x 720 to 800 x 450.' ] );

	for ( const width of [ 640, 960, 1600 ] ) { Object.assign( canvasOf(), { width, height: width * 9 / 16 } ); await browser.run( 1000 ); }
	assert.deepEqual( lines( /size/ ), [ 'The picture changed its size 4 times, first in second 3, between 640 x 360 and 1600 x 900.' ] );

	// Nothing was drawn since then, but the size is still known

	scope.reset();
	assert.deepEqual( scope.report().canvas, [ 1600, 900 ] );

} );

test( 'with several canvases, the largest one is the picture', async () => {

	start();
	const map = new WebGL2RenderingContext();
	map.canvas = { width: 200, height: 200 };
	browser.play( ( i, gl ) => { if ( i % 2 === 0 ) triangle( gl ); else triangle( map ); } ); // by turns
	await browser.run( 2000 );
	browser.context.canvas.width = 1000;
	await browser.run( 1500 );
	const r = scope.report();
	assert.deepEqual( r.timeline.map( ( x ) => x.canvas ), [ [ 1280, 720 ], [ 1280, 720 ], [ 1000, 720 ], [ 1000, 720 ] ] );
	assert.deepEqual( r.canvas, [ 1000, 720 ] );

} );

test( 'a second without a picture has no size, and the next one has not changed it', async () => {

	start();
	let isDrawing = true;
	browser.play( ( i, gl ) => { if ( isDrawing ) triangle( gl ); } );
	await browser.run( 200 );
	scope.reset();
	await browser.run( 1000 );
	isDrawing = false;
	await browser.run( 2000 );
	isDrawing = true;
	await browser.run( 900 );
	assert.deepEqual( scope.report().timeline.map( ( x ) => x.canvas?.[ 0 ] ?? null ), [ 1280, null, null, 1280 ] );
	assert.deepEqual( lines( /size/ ), [] );

} );

// What is missing, and why

const reasons = ( r ) => Object.fromEntries( r.missing.map( ( { why, seconds } ) => [ why, + seconds.toFixed( 1 ) ] ) );

/** Everything that passed is either in the frames or missing for a reason that is told. */
const isComplete = ( r, seconds ) => near( r.seconds + sum( r.missing, ( x ) => x.seconds ), seconds, 0.12, 'seconds' );

test( 'a hidden window', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 200 );
	scope.reset();
	await browser.run( 2000 );
	browser.show( false );
	browser.busy( 4000 );
	assert.deepEqual( reasons( scope.report() ), { hidden: 4 }, 'also while it lasts' );
	browser.show( true );
	await browser.run( 2000 );
	const r = scope.report();
	assert.deepEqual( reasons( r ), { hidden: 4 } );
	isComplete( r, 8 );
	assert.deepEqual( r.timeline.map( ( x ) => x.recordedMs > 500 ), [ true, true, false, false, false, false, true, true ] );
	assert.deepEqual( lines( /missing/ ), [ '4.0 s are missing here: the window was hidden or covered by another one, and browsers stop hidden pages.' ] );
	assert.deepEqual( scope.report( 1.5 ).missing, [], 'not in this part' );

} );

test( 'a page that was hidden from the start', async () => {

	browser = fakeBrowser();
	browser.show( false );
	scope = diagnose();
	browser.busy( 3000 );
	assert.equal( scope.text(), 'Nothing recorded yet. 3.0 s are missing here: the window was hidden or covered by another one, and browsers stop hidden pages.' );
	browser.show( true );
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 2000 );
	assert.deepEqual( reasons( scope.report() ), { hidden: 3 } );

} );

test( 'a page that needs long until its first picture', async () => {

	start();
	browser.busy( 1500 );
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 1500 );
	assert.deepEqual( reasons( scope.report() ), { start: 1.5 } );
	assert.match( lines( /missing/ )[ 0 ], /the page had not shown its first picture yet\.$/ );

} );

test( 'a question that the player has to answer', async () => {

	start();
	browser.play( ( i, gl ) => { triangle( gl ); if ( i === 100 ) confirm( 'Again?' ); } );
	await browser.run( 200 );
	scope.reset();
	await browser.run( 8000 );
	const r = scope.report();
	assert.deepEqual( reasons( r ), { question: 4 } );
	isComplete( r, 8 );
	assert.match( lines( /missing/ )[ 0 ], /^4\.0 s are missing here: the page had asked a question/ );

} );

test( 'an embedded game that was scrolled out of sight, and one of which nobody knows', async () => {

	for ( const [ tells, expected, isEarly ] of [ [ true, 'unseen' ], [ true, 'unseen', true ], [ false, 'away' ] ] ) {

		browser = fakeBrowser( { embedded: true, refresh: 1000 / 60, nested: isEarly ? 1000 : 0 } ); // Chrome slows down the timers there
		const { documentElement } = document;
		if ( isEarly ) document.documentElement = null; // in Chrome, the command starts the recorder before the page has any element
		scope = diagnose();
		Object.assign( document, { documentElement } );
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 200 );
		scope.reset();
		await browser.run( 2000 );
		if ( tells ) browser.scroll( false );
		browser.refresh = 5000;
		await browser.run( 3000 );
		near( reasons( scope.report() )[ expected ], 3, 0.1, 'also while it lasts' );
		await browser.run( 2500 );
		if ( tells ) browser.scroll( true );
		browser.refresh = 1000 / 60;
		await browser.run( 2000 );
		const r = scope.report();
		assert.deepEqual( Object.keys( reasons( r ) ), [ expected ] );
		isComplete( r, 9.5 );
		scope.stop();
		browser.close();

	}

} );

test( 'in Chrome, the news that a frame is in sight again can come before its first picture', async () => {

	// Measured in Chrome 159 on Windows: no picture for 4 seconds, only one timer per second, the news after 4000 ms and the picture after 4017. On Linux,
	// the picture came first.

	for ( const isNewsFirst of [ true, false ] ) {

		browser = fakeBrowser( { embedded: true, refresh: 1000 / 60 } );
		scope = diagnose();
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 200 );
		scope.reset();
		await browser.run( 2000 );
		browser.scroll( false );
		browser.doze( true );
		browser.refresh = 4017;
		await browser.run( 4000 );
		browser.doze( false );
		if ( isNewsFirst ) browser.scroll( true );
		browser.refresh = 1000 / 60;
		await browser.run( 20 );
		if ( isNewsFirst === false ) browser.scroll( true );
		await browser.run( 3000 );
		const r = scope.report();
		assert.deepEqual( Object.keys( reasons( r ) ), [ 'unseen' ], JSON.stringify( { isNewsFirst, main: r.main, longest: r.longestFrameMs } ) );
		near( reasons( r ).unseen, 4, 0.1 );
		assert.ok( r.main === null && r.longestFrameMs < 50 );
		scope.stop();
		browser.close();

	}

} );

test( 'the test of the GPU', async () => {

	start();
	browser.cost.pixels = 30;
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 200 );
	scope.reset();
	await browser.run( 5000 );
	const result = scope.testGpu();
	await browser.run( 15000 );
	await result;
	const r = scope.report();
	assert.deepEqual( Object.keys( reasons( r ) ), [ 'test' ] );
	isComplete( r, 20 );
	assert.equal( lines( /testGpu\(\) was running/ ).length, 1 );

} );

test( 'frames in which every call was timed', () => {

	const r = reportOf( Array( 100 ).fill( 20 ), { gaps: [ [ 'timing', 2000, 3200 ], [ 'hidden', 3200, 3500 ], [ 'hidden', 9000, 9900 ] ], to: 4000 } );
	assert.deepEqual( reasons( r ), { timing: 1.2 }, '0.3 s are not worth a word, and the rest was later' );
	assert.match( describe( r ), /\n1\.2 s are missing here: the recorder had timed every single call there, and that takes time itself\.\n/ );

} );

test( 'several reasons, the most important one first, and little that is missing is not in the text', () => {

	const r = reportOf( Array( 100 ).fill( 20 ), { gaps: [ [ 'question', 2000, 3000 ], [ 'hidden', 3000, 5000 ], [ 'question', 5000, 5500 ] ], to: 5500 } );
	assert.deepEqual( reasons( r ), { hidden: 2, question: 1.5 } );
	assert.match( describe( r ), /\n2\.0 s are missing here: the window was hidden [^.]*\. And 1\.5 s: the page had asked a question/ );
	const long = reportOf( Array( 1500 ).fill( 20 ), { gaps: [ [ 'question', 30000, 31000 ] ], to: 31000 } );
	assert.deepEqual( reasons( long ), { question: 1 } );
	assert.doesNotMatch( describe( long ), /missing/, 'one second of thirty' );
	const short = reportOf( Array( 100 ).fill( 20 ), { gaps: [ [ 'start', 2000, 2700 ] ], to: 2700 } );
	assert.deepEqual( reasons( short ), { start: 0.7 } );
	assert.doesNotMatch( describe( short ), /missing/, 'less than one second' );

} );

test( 'after reset(), nothing is missing any more', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 1000 );
	browser.show( false );
	browser.busy( 4000 );
	browser.show( true );
	await browser.run( 1000 );
	scope.reset();
	await browser.run( 1500 );
	const r = scope.report();
	assert.deepEqual( [ r.missing, r.timeline.length ], [ [], 2 ] );

} );

test( 'a recording of more than ten minutes keeps the last ones, and the times stay right', async () => {

	start( { refresh: 10 } );
	browser.play( () => {} );
	await browser.run( 20000 );
	browser.show( false );
	browser.busy( 5000 ); // this is missing twice, but it counts only once
	browser.show( true );
	await browser.run( 474900 ); // nearly 50,000 frames, 36,000 to 43,200 are kept
	const r = scope.report(), first = r.timeline.findIndex( ( x ) => x.frames > 0 );
	assert.ok( r.frames >= 36000 && r.frames < 43300, `${ r.frames }` );
	assert.equal( sum( r.timeline, ( x ) => x.frames ), r.frames );
	assert.equal( r.timeline.length, 500 );
	assert.deepEqual( Object.keys( reasons( r ) ), [ 'old' ] );
	isComplete( r, 500 );
	near( first, r.missing[ 0 ].seconds, 1, 'the first second that was kept' );
	assert.match( lines( /missing/ )[ 0 ], /^\d+\.\d s are missing here: only the last part of a long recording is kept, 36,000 frames or some more\.$/ );

} );
