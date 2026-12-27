// Games that change while they are recorded, and browsers that tell late what the GPU has finished. Each of these gave a wrong answer once.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';
import { findExtras, findStops, savings, summarize } from '../../src/explain.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );

const start = ( options ) => { browser = fakeBrowser( options ); scope = diagnose( { slow: 35 } ); return browser; };
const near = ( value, expected, tolerance, what ) => assert.ok( Math.abs( value - expected ) <= tolerance, `${ what }: ${ value.toFixed( 2 ) } instead of ${ expected.toFixed( 2 ) }` );
const triangle = ( gl ) => gl.drawArrays( 4, 0, 3 );
const submit = () => { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); };
const shareOf = ( cause, r = scope.report() ) => ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes ).find( ( c ) => c.cause === cause )?.share ?? 0;
const says = () => { const r = scope.report(); return `slow: ${ r.causes.map( ( c ) => `${ c.cause } ${ c.share.toFixed( 2 ) }` ).join( ', ' ) }; others: ${ r.otherCauses.map( ( c ) => `${ c.cause } ${ c.share.toFixed( 2 ) }` ).join( ', ' ) }`; };

// A menu without new data, and a level that gets some in every frame. The menu does not show how long the pictures of the level would take without
// the data, because the level draws more as well.

for ( const order of [ 'menu, level', 'level, menu', 'menu, level, menu' ] ) for ( const extra of [ 'data', 'shaders', 'data and shaders' ] ) test( `${ extra } in every picture of a level is not blamed for the slow drawing there (${ order })`, async () => {

	const data = new Uint8Array( 16 << 20 );

	for ( const like of [ 'chrome', 'firefox' ] ) for ( const api of [ 'WebGL', 'WebGPU' ] ) {

		start( { like, ahead: 2, refresh: 6 } );
		Object.assign( browser.cost, { mib: 0.1, again: 1, mibAgain: 0.3, mibGpu: 0.05, build: 1 } );
		let level = false;

		browser.play( ( i, gl ) => {

			const { device } = browser;
			if ( level && extra.includes( 'data' ) ) if ( api === 'WebGL' ) gl.bufferData( 0, data ); else device.queue.writeBuffer( null, 0, data );
			if ( level && extra.includes( 'shaders' ) ) if ( api === 'WebGL' ) gl.linkProgram( gl.createProgram() ); else device.createRenderPipelineAsync();
			if ( api === 'WebGL' ) { for ( let k = 0; k < ( level ? 600 : 1 ); k ++ ) triangle( gl ); return; }
			const encoder = device.createCommandEncoder(), pass = encoder.beginRenderPass( {} );
			for ( let k = 0; k < ( level ? 600 : 1 ); k ++ ) pass.draw( 3 );
			device.queue.submit( [ encoder.finish() ] );

		} );

		for ( const part of order.split( ', ' ) ) {

			level = part === 'level';
			browser.cost.pixels = level ? 0.1 : 2; // 60 ms
			await browser.run( 2500 );

		}

		assert.equal( scope.report().main, 'gpu', `${ like }, ${ api }: ${ says() }` );
		assert.ok( shareOf( 'gpu' ) > 0.75, `${ like }, ${ api }: ${ says() }` );
		scope.stop();
		browser.close();

	}

} );

// What was usual in the menu says nothing about a level that is always slow.

test( 'what is usual is forgotten when the game changes', async () => {

	for ( const [ cause, work, pixels ] of [ [ 'script', 60, 2 ], [ 'gpu', 2, 60 ] ] ) {

		start( { ahead: 2, refresh: 6 } );
		browser.cost.pixels = 2;
		let level = false;
		browser.play( ( i, gl ) => { triangle( gl ); browser.busy( level ? work : 1 ); } );
		await browser.run( 1500 );
		level = true;
		browser.cost.pixels = pixels;
		await browser.run( 6000 );
		assert.equal( scope.report().main, cause );
		near( shareOf( cause ), 1 - 6 / 60, 0.08, cause );
		scope.stop();
		browser.close();

	}

} );

// Some engines ask for pipelines all the time, or for one that never gets ready. This alone is no reason for anything.

test( 'a pipeline that never gets ready does not hide what else is slow', async () => {

	const scenes = {
		gpu: [ { pixels: 50 }, () => {} ],
		script: [ { pixels: 4 }, () => browser.busy( 50 ) ],
		upload: [ { pixels: 4, mib: 0.4, mibGpu: 0.1 }, ( i ) => { if ( i % 20 === 0 ) browser.device.queue.writeBuffer( null, 0, new Uint8Array( 128 << 20 ) ); } ],
		building: [ { pixels: 4, build: 150 }, ( i ) => { if ( i % 30 === 0 ) browser.device.createRenderPipeline(); } ]
	};

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const [ cause, [ cost, work ] ] of Object.entries( scenes ) ) {

		start( { like, ahead: 2, refresh: 6 } );
		Object.assign( browser.cost, cost );
		const native = browser.device.constructor.prototype.createRenderPipelineAsync;
		browser.device.constructor.prototype.createRenderPipelineAsync = () => new Promise( () => {} );
		scope.stop();
		scope = diagnose( { slow: 35 } );
		browser.device.createRenderPipelineAsync();
		browser.play( ( i ) => { work( i ); submit(); } );
		await browser.run( 1000 );
		scope.reset();
		await browser.run( 5000 );
		assert.equal( scope.report().main, cause, `${ like }: ${ says() }` );
		assert.ok( shareOf( cause ) > 0.7, `${ like }: ${ says() }` );
		assert.ok( cause === 'building' || shareOf( 'building' ) < 0.15, `${ like }: ${ says() }` );
		scope.stop();
		browser.close();
		assert.equal( typeof native, 'function' );

	}

} );

// Chrome on a Mac: every other picture is told of only when the next one is finished as well.

test( 'late news about finished pictures', async () => {

	for ( const stuck of [ 2, 3 ] ) for ( const [ cause, work, pixels ] of [ [ 'gpu', 2, 50 ], [ 'script', 50, 10 ], [ 'gpu', 25, 50 ] ] ) {

		start( { stuck, ahead: 2, refresh: 1000 / 60 } );
		browser.cost.pixels = pixels;
		browser.play( () => { browser.busy( work ); submit(); } );
		await browser.run( 1000 );
		scope.reset();
		await browser.run( 5000 );
		assert.equal( scope.report().main, cause, `every ${ stuck }., ${ pixels } ms: ${ says() }` );
		assert.ok( shareOf( cause ) > 1 - Math.max( 1000 / 60, cause === 'gpu' ? work : pixels ) / 50 - 0.1, `every ${ stuck }., ${ pixels } ms: ${ says() }` );
		assert.ok( shareOf( cause === 'gpu' ? 'building' : 'gpu' ) < 0.1, `every ${ stuck }., ${ pixels } ms: ${ says() }` );
		scope.stop();
		browser.close();

	}

} );

test( 'how old a picture is counts only if the page was free to see it', async () => {

	start( { ahead: 2, refresh: 1000 / 60 } );
	browser.cost.pixels = 12;
	browser.play( ( i, gl ) => { triangle( gl ); if ( i % 2 === 1 ) browser.busy( 40 ); } );
	await browser.run( 500 );
	scope.reset();
	await browser.run( 3000 );
	const known = scope.frames().map( ( f ) => f.gpuLagMs ).filter( ( ms ) => ms !== null );
	assert.ok( known.length > 0.3 * scope.report().frames && known.length < 0.7 * scope.report().frames, `${ known.length } of ${ scope.report().frames }` );
	for ( const ms of known ) near( ms, 12, 4.5, 'age' );

} );

// Below: frames as a browser has recorded them

const frame = ( more ) => ( { t: 0, dt: 10, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, readWait: 0, busy: 0, upload: 0, uploadWait: 0, copying: 0, copyWait: 0, still: 0, copy: 0, gpuCopy: 0, pauses: 0, pause: 0, stopped: 0, stops: 0, held: 0, waited: 0, idle: 0, behind: false, bytes: 0, builds: 0, draws: 1, orders: 1, vertices: 3, strays: 0, drew: true, marked: true, blind: false, fresh: false, creating: false, building: 0, sending: null, stalled: 0, lag: 1, exact: true, calls: null, ...more } );
const waits = ( dt ) => frame( { dt, waited: dt, busy: dt, behind: true } );

// Firefox with a slow GPU: during 90 ms of JavaScript, the GPU has finished everything. Then two pictures are let through at once, the third one waits
// for all of them, and nothing is waiting any more. So the next one comes early as well. Without the JavaScript, all would take 22 ms.

test( 'the wait after a stall belongs to the stall, also what is made good for after it', () => {

	const echo = [ 8, 2, 70, 26, 6 ], game = ( list ) => summarize( [].concat( ...Array.from( { length: 8 }, () => [ ...Array.from( { length: 15 }, () => waits( 22 ) ), frame( { dt: 90, callback: 90 } ), ...list.map( waits ) ] ) ), 50, 20 );
	const r = game( echo ), share = ( cause ) => r.causes.find( ( c ) => c.cause === cause ).share;
	assert.equal( r.main, 'script' );
	near( share( 'script' ), ( 68 + 14 + 20 + 12 ) / 160, 0.01, 'JavaScript' );
	near( share( 'gpu' ), 70 / 160, 0.01, 'the GPU' );

	// If the page has not been faster before or after it, the GPU was slow itself.

	near( game( [ 22, 22, 22, 22, 70 ] ).causes.find( ( c ) => c.cause === 'gpu' ).share, 70 / 160, 0.01, 'the GPU' );
	near( game( [ 22, 22, 22, 22, 70 ] ).causes.find( ( c ) => c.cause === 'script' ).share, 68 / 160, 0.01, 'JavaScript' );

} );

// Every picture takes 20 ms, and the page always sends the next one just before it hears that the last but one is finished. One frame also sends much
// data, which costs 20 ms on the other side.

for ( const [ what, news, work ] of [ [ 'was in time', 0, 0 ], [ 'was in time, only the news about it came late', 10, 0 ], [ 'took longer', 0, 60 ] ] ) test( `what large data costs is found, also if the picture before it ${ what }`, () => {

	const n = 30, end = ( k ) => 1000 + 20 * k + ( k === n - 2 ? news : 0 ) + ( k >= n - 2 ? work : 0 ) + ( k >= n ? 20 : 0 ), sent = ( k ) => end( k - 2 ) - 1, start = ( k ) => sent( k ) - ( k === n ? 5 : 0 );
	const list = Array.from( { length: 60 }, ( _, k ) => ( { ...waits( start( k + 1 ) - start( k ) ), t: start( k ), sent: sent( k ), end: end( k ) } ) );
	Object.assign( list[ n ], { callback: 5, inside: 5, upload: 5, waited: list[ n ].dt - 5, bytes: 64 << 20, copy: 8, gpuCopy: 4 } );
	findExtras( list, end( 59 ) );
	near( list.reduce( ( sum, f ) => sum + f.sending, 0 ), 20, 2, 'milliseconds' );
	near( list[ n + 1 ].sending, 20, 2, 'milliseconds in the next frame, which waits for them' );

} );

test( 'a pause between draw calls was the browser only if one of about the same length is proven', () => {

	const stops = ( ...list ) => { const frames = list.map( ( [ pause, stopped ] ) => frame( { dt: 100, callback: 90, pause, pauses: pause, stopped, busy: 90, behind: true } ) ); findStops( frames ); return frames.map( ( f ) => f.stops ); };
	assert.deepEqual( stops( [ 30, 0 ], [ 0, 28 ], [ 60, 0 ], [ 0, 62 ], [ 45, 0 ], [ 10, 0 ], [ 0, 0 ] ), [ 30, 0, 60, 0, 0, 0, 0 ] ); // two kinds of stops, and JavaScript
	assert.deepEqual( stops( [ 30, 0 ], [ 45, 0 ] ), [ 0, 0 ] ); // nothing is proven
	assert.deepEqual( stops( [ 30, 26 ], [ 60, 0 ] ), [ 30, 0 ] ); // by the frame itself

	// What is proven is waiting for the GPU, the rest is the page.

	assert.deepEqual( Object.entries( savings( frame( { dt: 100, callback: 90, stops: 80, busy: 90, behind: true, waited: 5 } ) ) ).filter( ( [ , ms ] ) => ms > 0 ), [ [ 'script', 10 ], [ 'outside', 5 ], [ 'gpu', 85 ] ] );

} );
