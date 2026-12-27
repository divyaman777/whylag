import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );

const start = ( options ) => { browser = fakeBrowser( options ); scope = diagnose( { slow: 35 } ); return browser; };
const total = ( frames, part ) => frames.reduce( ( sum, f ) => sum + f.parts[ part ], 0 );
const near = ( value, expected, tolerance, what ) => assert.ok( Math.abs( value - expected ) <= tolerance, `${ what }: ${ value.toFixed( 2 ) } instead of ${ expected.toFixed( 2 ) }` );
const triangle = ( gl ) => gl.drawArrays( 4, 0, 3 );

// Records from now on and compares the result with the books of the fake browser.

const record = async ( ms ) => {

	const before = { ...browser.truth };
	scope.reset();
	await browser.run( ms );
	return Object.fromEntries( Object.entries( browser.truth ).map( ( [ part, value ] ) => [ part, value - before[ part ] ] ) );

};

test( 'a game that runs well has no cause', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	await record( 1000 );
	const r = scope.report();
	assert.equal( r.main, null );
	assert.equal( r.slowFrames, 0 );
	near( r.fps, 100, 1, 'frames per second' );
	assert.equal( scope.text().split( '\n' ).length, 2 );

} );

const cases = {

	script: [ 'script', ( i, gl ) => { triangle( gl ); browser.busy( 45 ); } ],
	'script after an await': [ 'script', async ( i, gl ) => { await null; await null; browser.busy( 20 ); await null; triangle( gl ); browser.busy( 25 ); } ],
	'script in small steps between many awaits': [ 'script', async ( i, gl ) => { triangle( gl ); for ( let k = 0; k < 200; k ++ ) { for ( let n = 0; n < 10; n ++ ) await null; browser.busy( 0.25 ); } } ],
	'a slow GPU': [ 'gpu', ( i, gl ) => triangle( gl ), { pixels: 45 } ],
	'a slow GPU, drawing after an await': [ 'gpu', async ( i, gl ) => { await null; triangle( gl ); }, { pixels: 45 } ],
	'a program is used right after linking': [ 'shader', ( i, gl ) => { triangle( gl ); if ( i % 5 === 0 ) { const p = gl.createProgram(); gl.linkProgram( p ); gl.useProgram( p ); } }, { build: 60 } ],
	'a program is asked right after linking': [ 'shader', ( i, gl ) => { triangle( gl ); if ( i % 5 === 0 ) { const p = gl.createProgram(); gl.linkProgram( p ); gl.getProgramParameter( p, gl.LINK_STATUS ); } }, { build: 60 } ],
	'shaders are built while the page is idle': [ 'building', ( i, gl ) => { triangle( gl ); if ( i % 5 === 0 ) gl.linkProgram( gl.createProgram() ); }, { build: 80 } ],
	'large uploads': [ 'upload', ( i, gl ) => { triangle( gl ); gl.bufferData( 0, new Uint8Array( 4 << 20 ), 0 ); }, { mib: 10 } ],
	'a slow timer': [ 'outside', ( i, gl ) => { triangle( gl ); if ( i % 3 === 0 ) setTimeout( () => browser.busy( 60 ), 0 ); } ]

};

for ( const [ name, [ cause, frame, cost ] ] of Object.entries( cases ) ) test( `names ${ cause }: ${ name }`, async () => {

	start();
	Object.assign( browser.cost, cost );
	browser.play( frame );
	await browser.run( 200 );
	const truth = await record( 3000 ), r = scope.report();
	assert.equal( r.main, cause );
	const expected = truth[ cause === 'building' ? 'gpu' : cause ];
	near( total( scope.frames(), cause ), expected, 0.05 * expected + 20, 'milliseconds of the main cause' );

} );

test( 'a small read in front of a slow GPU is not the cause, because without it nothing would be faster', async () => {

	const speed = async ( frame, cost ) => { start(); Object.assign( browser.cost, cost ); browser.play( frame ); await browser.run( 500 ); await record( 5000 ); const r = scope.report(); scope.stop(); browser.close(); return r; };
	const work = ( ms, read ) => ( i, gl ) => { browser.busy( ms ); triangle( gl ); if ( read ) gl.readPixels( 0, 0, 1, 1 ); };

	for ( const [ script, gpu ] of [ [ 2, 50 ], [ 10, 45 ], [ 25, 25 ], [ 40, 12 ] ] ) {

		const slow = await speed( work( script, true ), { pixels: gpu } ), fixed = await speed( work( script, false ), { pixels: gpu } );
		const saved = slow.usualFrameMs - fixed.usualFrameMs, share = slow.causes.find( ( c ) => c.cause === 'read' ).share;
		near( share * slow.usualFrameMs, saved, 1, `what the read costs with ${ script } ms of script and ${ gpu } ms of GPU` );
		if ( script !== gpu ) assert.equal( slow.main, script < gpu ? 'gpu' : 'script' );

	}

} );

test( 'every millisecond of a frame belongs to exactly one part, whatever the page does', async () => {

	let seed = 7;
	const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647; // the same numbers in every run

	for ( let round = 0; round < 30; round ++ ) {

		start( { refresh: 4 + 14 * random(), ahead: Math.floor( 3 * random() ) } );
		Object.assign( browser.cost, { pixels: 40 * random() * random(), build: 50 * random(), mib: 2 * random() } );
		const often = ( chance ) => random() < chance, load = 30 * random() * random(), data = new Uint8Array( 5 << 20 );

		browser.play( async ( i, gl ) => {

			browser.busy( load * random() );
			if ( often( 0.8 ) ) triangle( gl );
			if ( often( 0.1 ) ) { const p = gl.createProgram(); gl.linkProgram( p ); if ( often( 0.5 ) ) gl.useProgram( p ); }
			if ( often( 0.1 ) ) gl.bufferSubData( 0, 0, data, 0, 1 + Math.floor( 4e6 * random() ) );
			if ( often( 0.2 ) ) setTimeout( () => browser.busy( 40 * random() ), 20 * random() );
			if ( often( 0.1 ) ) setTimeout( () => gl.bufferData( 0, data, 0 ), 20 * random() );
			if ( often( 0.3 ) ) { await null; browser.busy( 5 * random() ); if ( often( 0.5 ) ) triangle( gl ); }

		} );

		const truth = await record( 3000 ), frames = scope.frames(), whole = frames.reduce( ( sum, f ) => sum + f.ms, 0 );

		for ( const f of frames ) {

			near( Object.values( f.parts ).reduce( ( a, b ) => a + b ), f.ms, 1e-6, 'sum of the parts' );
			for ( const [ part, ms ] of Object.entries( f.parts ) ) assert.ok( ms >= 0, `${ part } is ${ ms }` );

		}

		// The recording starts and ends in the middle of a frame. Work that is found out only with the next beat can be off by a beat per frame.

		const edge = 80, blur = 4 * frames.length;
		for ( const part of [ 'shader', 'upload', 'script' ] ) near( total( frames, part ), truth[ part ], edge, `round ${ round }, ${ part }` );
		near( total( frames, 'gpu' ) + total( frames, 'building' ), truth.gpu, edge + blur / 2, `round ${ round }, gpu` );
		near( total( frames, 'gpu' ) + total( frames, 'building' ) + total( frames, 'idle' ) + total( frames, 'outside' ), truth.gpu + truth.idle + truth.outside, edge, `round ${ round }, rest` );
		near( whole, 3000, edge, 'length of the recording' );
		scope.stop();
		browser.close();

	}

} );

test( 'a browser or a screen with few pictures per second is not the fault of the page', async () => {

	start( { refresh: 1000 / 30 } );
	browser.play( ( i, gl ) => { browser.busy( 3 ); triangle( gl ); } );
	await record( 2000 );
	const r = scope.report();
	assert.equal( r.main, 'idle' );
	assert.equal( r.steady, true );
	near( r.otherCauses[ 0 ].share, 0.9, 0.02, 'share' );

} );

test( 'WebGL 1 says honestly that it cannot see the GPU', async () => {

	start( { webgl1: true } );
	browser.cost.pixels = 45;
	browser.play( ( i, gl ) => triangle( gl ) );
	await record( 2000 );
	const r = scope.report();
	assert.equal( r.gpuMeasured, false );
	assert.equal( r.main, 'idle' );
	assert.match( scope.text(), /WebGL 1 does not show whether the GPU was busy/ );

} );

test( 'stop() ends the recording: nothing is added later, and the answer stays', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 500 );
	scope.stop();
	const before = scope.report();
	await browser.run( 5000 );
	assert.deepEqual( scope.report(), before );
	assert.ok( before.longestFrameMs < 15 );
	assert.equal( scope.report( 1 ).frames, before.frames );

} );

test( 'a freeze is reported with its real length, also while it lasts', async () => {

	start();
	let during = null;
	browser.play( ( i, gl ) => { triangle( gl ); if ( i === 50 ) { browser.busy( 800 ); during = scope.report(); browser.busy( 100 ); } } );
	await browser.run( 3000 );
	near( during.longestFrameMs, 800, 1, 'during the freeze' );
	assert.equal( during.main, 'script' );
	near( scope.report().longestFrameMs, 900, 1, 'afterwards' );
	near( scope.report( 1 ).longestFrameMs, 10, 1, 'only the last second' );

} );

test( 'time in a hidden tab is no stutter', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 300 );
	browser.show( false );
	browser.busy( 4000 );
	browser.show( true );
	await browser.run( 300 );
	assert.ok( scope.report().longestFrameMs < 15 );
	assert.ok( scope.report().frames > 50 );

} );

test( 'a lost context does not count as a slow GPU for ever', async () => {

	start();
	browser.play( ( i, gl ) => triangle( gl ) );
	browser.cost.pixels = 100000;
	await browser.run( 100 );
	browser.cost.pixels = 0;
	browser.context.lost = true;
	browser.gpuFree = 0;
	await record( 1000 );
	assert.ok( total( scope.frames(), 'gpu' ) <= 4 ); // one beat, until it is noticed

} );

test( 'works in a worker, where there is no document', async () => {

	start( { worker: true } );
	browser.play( ( i, gl ) => { triangle( gl ); browser.busy( 45 ); } );
	await record( 1000 );
	assert.equal( scope.report().main, 'script' );

} );

test( 'says so when there is nothing to record with', () => {

	browser = fakeBrowser();
	globalThis.requestAnimationFrame = undefined;
	assert.throws( () => diagnose(), /requestAnimationFrame/ );

} );

test( 'counts draw calls and vertices, also in copies and in calls that draw many objects', async () => {

	start();
	browser.play( ( i, gl ) => {

		gl.drawArrays( 4, 0, 6 );
		gl.drawElements( 4, 30, 0, 0 );
		gl.drawElementsInstanced( 4, 10, 0, 0, 100 );
		gl.getExtension( 'WEBGL_multi_draw' ).multiDrawElementsWEBGL( 4, new Int32Array( [ 9, 100, 200, 300 ] ), 1, 0, new Int32Array( 4 ), 1, 3 );

	} );
	await record( 500 );
	const r = scope.report();
	assert.equal( r.drawCalls, 6 );
	assert.equal( r.vertices, 6 + 30 + 1000 + 600 );
	assert.match( scope.text(), /6 draw calls, 1,636 vertices/ );

} );

test( 'says that a game draws outside its frame functions', async () => {

	start();
	const loop = () => { setTimeout( loop, 16 ); triangle( browser.context ); browser.busy( 30 ); };
	setTimeout( loop, 0 );
	await record( 2000 );
	assert.ok( scope.report().drawnOutside > 0 );
	assert.match( scope.text(), /draws outside the frame functions/ );

} );

test( 'does not change what the page sees', async () => {

	browser = fakeBrowser();
	const names = [ 'requestAnimationFrame' ], P = WebGL2RenderingContext.prototype, native = Object.fromEntries( Object.getOwnPropertyNames( P ).map( ( name ) => [ name, P[ name ] ] ) );
	scope = diagnose();

	for ( const name of names ) assert.notEqual( globalThis[ name ], browser.native[ name ] );
	for ( const [ name, original ] of Object.entries( native ) ) if ( typeof original === 'function' ) { assert.equal( P[ name ].name, original.name ); assert.equal( P[ name ].length, original.length ); }
	assert.throws( () => requestAnimationFrame( 5 ), TypeError );
	assert.throws( () => requestAnimationFrame(), TypeError );

	// Errors of the page arrive where they would without the tool, and the recording goes on.

	browser.play( ( i, gl ) => { triangle( gl ); if ( i === 10 ) throw new Error( 'from the game' ); } );
	await browser.run( 1000 );
	assert.deepEqual( browser.errors.map( ( e ) => e.message ), [ 'from the game' ] );
	assert.ok( scope.report().frames > 90 );

	scope.stop();
	for ( const name of names ) assert.equal( globalThis[ name ], browser.native[ name ] );
	for ( const [ name, original ] of Object.entries( native ) ) assert.equal( P[ name ], original, name );

} );

test( 'a second call gives the running recorder, after stop() there is a new one', () => {

	start();
	assert.equal( diagnose(), scope );
	scope.stop();
	const next = diagnose();
	assert.notEqual( next, scope );
	next.stop();

} );
