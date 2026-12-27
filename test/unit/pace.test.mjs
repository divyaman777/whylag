import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { useZone } from './zone.mjs';
import { paceFrames } from '../../src/pace.js';
import { diagnose } from '../../src/diagnose.js';

let browser = null, pacing = null, scope = null;
afterEach( () => { pacing?.stop(); scope?.stop(); scope = null; browser?.close(); } );

// Plays with a GPU that needs 45 ms per frame, and measures how many frames wait at most and how fast the game runs.

const play = async ( loop, options = { ahead: 8 } ) => {

	browser = fakeBrowser( options );
	browser.cost.pixels = 45;
	pacing = paceFrames( { maxFrames: 2 } );
	const seen = { most: 0, frames: 0 }, open = [];
	const draw = () => {

		browser.context.drawArrays( 4, 0, 3 );
		open.push( browser.gpuFree );
		while ( open[ 0 ] <= browser.time ) open.shift();
		seen.most = Math.max( seen.most, open.length );
		seen.frames ++;

	};
	loop( draw );
	await browser.run( 5000 );
	return seen;

};

const loops = {
	'the same function every time': ( draw ) => { const f = () => { requestAnimationFrame( f ); draw(); }; requestAnimationFrame( f ); },
	'a new function every time': ( draw ) => { const f = () => { draw(); requestAnimationFrame( () => f() ); }; f(); },
	'a new function every time, asked for before drawing': ( draw ) => { const f = () => { requestAnimationFrame( () => f() ); draw(); }; requestAnimationFrame( () => f() ); },
	'an async function that waits before drawing': ( draw ) => { const f = async () => { requestAnimationFrame( f ); await null; draw(); }; requestAnimationFrame( f ); },
	'a new async function every time': ( draw ) => { const f = async () => { await null; await null; draw(); requestAnimationFrame( () => f() ); }; requestAnimationFrame( () => f() ); },
	'a loop that waits for each frame': async ( draw ) => { for ( ;; ) { await new Promise( requestAnimationFrame ); draw(); } }
};

for ( const [ name, loop ] of Object.entries( loops ) ) test( `at most two frames wait: ${ name }`, async () => {

	const paced = await play( loop );
	assert.ok( paced.most <= 3, `${ paced.most } frames waited` ); // the very first ones are not known to draw yet
	assert.ok( pacing.skipped > 50 );
	pacing.stop();
	browser.close();

	browser = fakeBrowser( { ahead: 8 } );
	assert.ok( paced.frames >= 5000 / 45 - 3, `${ paced.frames } frames, the GPU can do ${ 5000 / 45 }` );

} );

// While the page works, it hears nothing from the GPU. Pictures that have been finished meanwhile must not hold back the next one.

for ( const kind of [ 'WebGL', 'WebGPU', 'WebGPU in a Firefox that answers late' ] ) test( `does not slow down a game that is limited by its own work: ${ kind }`, async () => {

	const old = navigator.userAgent, webgpu = kind !== 'WebGL', sleepy = kind.includes( 'late' );
	if ( sleepy ) Object.defineProperty( navigator, 'userAgent', { value: 'Firefox/162.0', configurable: true } );

	try { for ( const [ work, ms ] of [ [ 45, 5 ], [ 20, 5 ], [ 30, 15 ], [ 30, 28 ] ] ) for ( const like of sleepy ? [ 'firefox' ] : [ 'chrome', 'firefox', 'safari' ] ) for ( const eager of [ false, true ] ) {

		const play = async ( paced ) => {

			browser = fakeBrowser( { refresh: 1000 / 60, ahead: 3, like, eager, sleepy } );
			browser.cost.pixels = ms;
			pacing = paced ? paceFrames() : null;
			let frames = 0;
			browser.play( ( i, gl ) => { frames ++; browser.busy( work ); if ( webgpu ) browser.device.queue.submit( [ {} ] ); else gl.drawArrays( 4, 0, 3 ); } );
			await browser.run( 4000 );
			pacing?.stop();
			browser.close();
			return frames;

		};

		const without = await play( false ), paced = await play( true );
		assert.ok( paced >= without - 2, `page ${ work } ms, GPU ${ ms } ms, ${ like }${ eager ? ', eager' : '' }: ${ without } frames without, ${ paced } with paceFrames()` );

	} } finally { Object.defineProperty( navigator, 'userAgent', { value: old, configurable: true } ); }

} );

// Without help, Firefox before version 164 answers with the next submit(). But there is none while the game waits.

for ( const recorder of [ false, true ] ) test( `WebGPU in a Firefox that answers late: keeps the frame rate${ recorder ? ', and the recorder does not take its help for drawing' : '' }`, async () => {

	const before = navigator.userAgent;
	Object.defineProperty( navigator, 'userAgent', { value: 'Firefox/162.0', configurable: true } );

	try {

		for ( const ms of [ 5, 15, 45 ] ) {

			browser = fakeBrowser( { ahead: 8, sleepy: true } );
			browser.cost.pixels = ms;
			scope = recorder ? diagnose() : null;
			pacing = paceFrames();
			let frames = 0;
			browser.play( () => { frames ++; browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } );
			await browser.run( 4000 );
			assert.ok( frames >= 4000 / Math.max( 10, ms ) - 12, `${ ms } ms: ${ frames } frames` );
			assert.ok( browser.gpuFree - browser.time <= 3 * ms, `${ ms } ms: ${ browser.gpuFree - browser.time } ms late` );
			if ( scope !== null ) { assert.ok( Math.abs( scope.report().drawnFrames - frames ) <= 2, `${ scope.report().drawnFrames } of ${ frames }` ); scope.stop(); }
			pacing.stop();
			browser.close();

		}

	} finally { Object.defineProperty( navigator, 'userAgent', { value: before, configurable: true } ); }

} );

test( 'other loops are not held back, and can be cancelled', async () => {

	let ticks = 0, cancelled = true;
	await play( ( draw ) => {

		loops[ 'the same function every time' ]( draw );
		const idle = () => { ticks ++; requestAnimationFrame( idle ); };
		requestAnimationFrame( idle );
		cancelAnimationFrame( requestAnimationFrame( () => { cancelled = false; } ) );
		cancelAnimationFrame( undefined );

	}, { ahead: 1000 } );
	assert.ok( ticks > 490, `${ ticks } ticks` );
	assert.equal( cancelled, true );

} );

test( 'a loop can be cancelled while it is held back', async () => {

	let id = 0, frames = 0;
	await play( ( draw ) => { const f = () => { id = requestAnimationFrame( f ); frames ++; draw(); }; id = requestAnimationFrame( f ); } );
	const before = frames;
	cancelAnimationFrame( id );
	await browser.run( 1000 );
	assert.equal( frames, before );

} );

test( 'a browser that never answers does not stop the game', async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = 1e9;
	pacing = paceFrames();
	let frames = 0;
	browser.play( ( i, gl ) => { frames ++; gl.drawArrays( 4, 0, 3 ); } );
	await browser.run( 9000 );
	assert.ok( frames >= 6, `${ frames } frames` );

} );

test( 'lost context, WebGL 1, errors, stop()', async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = 45;
	pacing = paceFrames();
	assert.throws( () => requestAnimationFrame( null ), TypeError );
	let frames = 0;
	browser.play( ( i, gl ) => { frames ++; gl.drawArrays( 4, 0, 3 ); if ( i === 3 ) throw new Error( 'from the game' ); if ( i === 5 ) gl.lost = true; } );
	await browser.run( 2000 );
	assert.equal( browser.errors.length, 1 );
	assert.ok( frames > 150, `${ frames } frames after the context was lost` );
	pacing.stop();
	assert.equal( globalThis.requestAnimationFrame, browser.native.requestAnimationFrame );
	assert.equal( globalThis.cancelAnimationFrame, browser.native.cancelAnimationFrame );
	browser.close();

	browser = fakeBrowser( { webgl1: true, ahead: 1000 } );
	browser.cost.pixels = 45;
	pacing = paceFrames();
	frames = 0;
	browser.play( ( i, gl ) => { frames ++; gl.drawArrays( 4, 0, 3 ); } );
	await browser.run( 1000 );
	assert.equal( pacing.skipped, 0 );
	assert.ok( frames > 95 );

} );

// Plays with a page and a GPU that need this many milliseconds per frame, at 60 Hz.

const game = async ( { page, gpu, webgpu = false, ms = 4000, recorder = '', maxFrames, ...options } ) => {

	browser = fakeBrowser( { refresh: 1000 / 60, ahead: 8, ...options } );
	browser.cost.pixels = gpu;
	if ( recorder === 'first' ) scope = diagnose();
	pacing = paceFrames( { maxFrames } );
	if ( recorder === 'last' ) scope = diagnose();
	const r = { times: [], begins: [], lags: [] };

	browser.play( ( i, gl ) => {

		r.begins.push( browser.time );
		browser.busy( page );
		if ( webgpu ) browser.device.queue.submit( [ {} ] ); else gl.drawArrays( 4, 0, 3 );
		r.lags.push( browser.gpuFree - browser.time );

	} );

	const raf = globalThis.requestAnimationFrame;
	raf( function follow( time ) { r.times.push( time ); raf( follow ); } );
	await browser.run( ms );
	return r;

};

const middle = ( list ) => [ ...list ].sort( ( a, b ) => a - b )[ list.length >> 1 ];

// The refresh of the screen comes every 16.7 ms. If the game waited for it each time, the GPU would run dry.

for ( const webgpu of [ false, true ] ) for ( const [ page, gpu, waiting ] of [ [ 5, 20, 2 ], [ 12, 20, 2 ], [ 18, 20, 3 ], [ 5, 33, 2 ], [ 30, 45, 2 ] ] ) test( `keeps the GPU busy with ${ waiting } frames: page ${ page } ms, GPU ${ gpu } ms, ${ webgpu ? 'WebGPU' : 'WebGL' }`, async () => {

	const { begins, lags } = await game( { page, gpu, webgpu } );
	assert.ok( begins.length >= 0.98 * 4000 / gpu - 2, `${ begins.length } frames, the GPU can do ${ 4000 / gpu }` );
	assert.ok( middle( lags ) <= waiting * gpu - page + 5, `${ middle( lags ) } ms late` );
	assert.ok( browser.shown >= begins.length - 2, `the player saw ${ browser.shown } of ${ begins.length }` );

} );

// Chrome on a Mac tells the page only when the next picture is finished too, now and then. Two are not enough then. And when it hears about two
// at once, the second one must not be drawn over the first one before the screen has shown that.

for ( const stuck of [ 1, 2, 5 ] ) for ( const [ page, gpu ] of [ [ 5, 17.5 ], [ 5, 20 ], [ 12, 20 ], [ 18, 20 ], [ 5, 33 ], [ 30, 45 ] ] ) test( `keeps the GPU busy although every ${ stuck }. news is late: page ${ page } ms, GPU ${ gpu } ms`, async () => {

	const { begins } = await game( { page, gpu, webgpu: true, stuck } );
	assert.ok( begins.length >= 0.98 * 4000 / gpu - 2, `${ begins.length } frames, the GPU can do ${ 4000 / gpu }` );
	assert.ok( browser.shown >= 0.98 * begins.length - 1, `the player saw ${ browser.shown } of ${ begins.length }` );

} );

test( 'when the GPU is fast again, the loop runs at the refresh again', async () => {

	const { begins } = await game( { page: 2, gpu: 30, webgpu: true, ms: 1500 } );
	assert.ok( pacing.skipped > 40, `held back ${ pacing.skipped } times` );
	browser.cost.pixels = 3;
	await browser.run( 200 );
	const before = begins.length, skipped = pacing.skipped;
	await browser.run( 1000 );
	assert.ok( begins.length - before >= 59, `${ begins.length - before } frames` );
	assert.equal( pacing.skipped, skipped );

} );

for ( const webgpu of [ false, true ] ) test( `the time never runs backwards for the game: ${ webgpu ? 'WebGPU' : 'WebGL' }`, async () => {

	browser = fakeBrowser( { refresh: 1000 / 60, ahead: 8 } );
	browser.cost.pixels = 21;
	pacing = paceFrames();
	const times = [];
	const loop = ( time ) => { requestAnimationFrame( loop ); times.push( time ); browser.busy( 3 ); if ( webgpu ) browser.device.queue.submit( [ {} ] ); else browser.context.drawArrays( 4, 0, 3 ); };
	requestAnimationFrame( loop );
	await browser.run( 3000 );
	assert.ok( times.length > 135, `${ times.length } frames` );
	for ( let i = 1; i < times.length; i ++ ) assert.ok( times[ i ] > times[ i - 1 ], `${ times[ i - 1 ] } and then ${ times[ i ] }` );

} );

// A game may ask for its context right after it was lost. The fences from before are gone then. In Safari, a lost device never tells the end of
// its work.

for ( const [ api, like ] of [ [ 'WebGL', 'chrome' ], [ 'WebGL', 'safari' ], [ 'WebGPU', 'safari' ], [ 'WebGPU', 'firefox' ] ] ) test( `what is lost does not hold the game back, and causes no errors: ${ api } in ${ like }`, async () => {

	const webgpu = api === 'WebGPU';
	browser = fakeBrowser( { refresh: 1000 / 60, ahead: 1000, like, sleepy: like === 'firefox' } );
	browser.cost.pixels = 100;
	pacing = paceFrames();
	const times = [];

	browser.play( ( i, gl ) => {

		times.push( browser.time );
		if ( webgpu ) { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } else gl.drawArrays( 4, 0, 3 );

	} );

	for ( let round = 0; round < 5; round ++ ) {

		await browser.run( 900 );
		for ( const { skipped } = pacing; pacing.skipped === skipped; ) await browser.run( 1 ); // until a call is held back
		const before = times.length;
		if ( webgpu ) { browser.device.lose(); browser.device = new browser.native.GPUDevice(); } else browser.context.lose();
		browser.gpuFree = browser.time;
		await browser.run( 40 ); // the game goes on, and draws, also while it has no context
		browser.context.restore();
		assert.ok( times.length > before + 1, 'the game goes on' );

	}

	assert.equal( browser.context.getError(), 0 );
	assert.deepEqual( browser.errors, [] );

} );

test( 'the game still runs in the zone of Angular, also when it goes on before the next refresh', async () => {

	browser = fakeBrowser( { refresh: 1000 / 60, ahead: 8 } );
	const angular = useZone(), inside = [];
	pacing = paceFrames();
	browser.cost.pixels = 45;
	angular.run( () => browser.play( ( i, gl ) => { inside.push( globalThis.Zone.current === angular ); gl.drawArrays( 4, 0, 3 ); } ) );
	await browser.run( 4000 );
	assert.ok( pacing.skipped > 100 && inside.length > 80 );
	assert.equal( inside.indexOf( false ), - 1 );
	pacing.stop();
	angular.close();

} );

test( 'less than one frame is not possible, and does not stop the game', async () => {

	for ( const maxFrames of [ 0, - 1, null ] ) {

		const { begins } = await game( { page: 5, gpu: 20, maxFrames } );
		assert.ok( begins.length > 100, `${ begins.length } frames` );
		pacing.stop();
		browser.close();

	}

	browser = pacing = null;

} );

test( 'two loops that draw are held back together', async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = 15;
	pacing = paceFrames();
	const frames = [ 0, 0 ];
	for ( const i of [ 0, 1 ] ) browser.play( ( n, gl ) => { frames[ i ] ++; gl.drawArrays( 4, 0, 3 ); } );
	await browser.run( 3000 );
	assert.ok( frames[ 0 ] >= 95 && frames[ 1 ] === frames[ 0 ], `${ frames }` );

} );

test( 'an error in one loop does not stop another one that is held back with it', async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = 15;
	pacing = paceFrames();
	let frames = 0;
	browser.play( ( n, gl ) => { gl.drawArrays( 4, 0, 3 ); throw new Error( 'from the game' ); } );
	browser.play( ( n, gl ) => { frames ++; gl.drawArrays( 4, 0, 3 ); } );
	await browser.run( 3000 );
	assert.ok( frames >= 95 && Math.abs( browser.errors.length - frames ) <= 1, `${ frames } frames, ${ browser.errors.length } errors` );

} );

test( 'the numbers for cancelAnimationFrame() are the ones of the browser: above zero and never used twice', async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = 45;
	const { requestAnimationFrame: original } = globalThis, given = [];
	pacing = paceFrames();
	const loop = () => { given.push( requestAnimationFrame( loop ), original( () => {} ) ); browser.context.drawArrays( 4, 0, 3 ); }; // the second one passes by, like a call that was made before paceFrames()
	given.push( requestAnimationFrame( loop ) );
	await browser.run( 2000 );
	assert.ok( pacing.skipped > 50 && given.length > 80 );
	assert.ok( given.every( ( id ) => Number.isInteger( id ) && id > 0 ) );
	assert.equal( new Set( given ).size, given.length );

} );

for ( const stopped of [ false, true ] ) for ( const waiting of [ false, true ] ) test( `a call that ${ waiting ? 'is held back' : 'waits for the next refresh' } can be cancelled${ stopped ? ' after stop()' : '' }`, async () => {

	browser = fakeBrowser( { ahead: 1000 } );
	browser.cost.pixels = waiting ? 300 : 1;
	pacing = paceFrames();
	let id = 0, frames = 0;
	const loop = () => { id = requestAnimationFrame( loop ); frames ++; browser.context.drawArrays( 4, 0, 3 ); };
	id = requestAnimationFrame( loop );
	await browser.run( 1000 );
	assert.equal( pacing.skipped > 0, waiting );
	if ( stopped ) pacing.stop();
	const before = frames;
	cancelAnimationFrame( id );
	await browser.run( 1000 );
	assert.equal( frames, before );
	if ( stopped ) for ( const name of [ 'requestAnimationFrame', 'cancelAnimationFrame' ] ) assert.equal( globalThis[ name ], browser.native[ name ] );

} );

test( 'after stop(), what is held back runs once, at the next refresh', async () => {

	const { begins } = await game( { page: 2, gpu: 300, ms: 1300, ahead: 1000 } ), before = begins.length;
	assert.ok( pacing.skipped > 0 );
	pacing.stop();
	const end = browser.time + 17;
	while ( begins.length === before && browser.time < end ) await browser.run( 1 );
	assert.equal( begins.length, before + 1 );
	for ( const name of [ 'requestAnimationFrame', 'cancelAnimationFrame' ] ) assert.equal( globalThis[ name ], browser.native[ name ] );
	await browser.run( 170 );
	assert.ok( begins.length - before >= 8, `${ begins.length - before } frames in 170 ms` ); // now every refresh again

} );

test( 'a page that is hidden meanwhile goes on once at most', async () => {

	const { begins } = await game( { page: 2, gpu: 200, ms: 1300 } );
	const before = begins.length;
	browser.refresh = 1e9;
	await browser.run( 5000 );
	assert.ok( begins.length - before <= 1, `${ begins.length - before } frames` );

} );

for ( const recorder of [ 'first', 'last' ] ) for ( const [ page, gpu ] of [ [ 3, 45 ], [ 3, 30 ], [ 10, 25 ] ] ) test( `the recorder sees the frames of the game, not those of the screen, started ${ recorder }: page ${ page } ms, GPU ${ gpu } ms`, async () => {

	const { begins } = await game( { page, gpu, recorder, ahead: 3 } );
	scope.reset();
	const from = begins.length;
	await browser.run( 4000 );
	const real = begins.slice( from ).map( ( t, i ) => t - begins[ from + i - 1 ] ).slice( 1 ), seen = scope.frames().map( ( f ) => f.ms ).slice( 1 );
	assert.ok( Math.abs( seen.length - real.length ) <= 1, `${ seen.length } instead of ${ real.length }` );
	assert.ok( Math.abs( Math.max( ...seen ) - Math.max( ...real ) ) < 1, `the longest takes ${ Math.max( ...seen ) } instead of ${ Math.max( ...real ) }` );

} );

for ( const recorder of [ 'first', 'last' ] ) for ( const webgpu of [ false, true ] ) test( `the recorder sees the drawing inside the frame function, started ${ recorder }: ${ webgpu ? 'WebGPU' : 'WebGL' }`, async () => {

	const { begins } = await game( { page: 5, gpu: 45, webgpu, recorder } ), r = scope.report();
	scope.stop();
	assert.equal( r.drawnOutside, 0 );
	assert.ok( Math.abs( r.drawnFrames - begins.length ) <= 2, `${ r.drawnFrames } of ${ begins.length }` );
	assert.equal( r.main, 'gpu' );

} );

// Firefox lets about two WebGL pictures wait by itself. Held back as well, the game reacted up to one picture later: 80 -> 122 ms.

test( 'leaves WebGL games in Firefox alone, but not WebGPU games', async () => {

	for ( const [ like, webgpu, isHeldBack ] of [ [ 'chrome', false, true ], [ 'safari', false, true ], [ 'firefox', false, false ], [ 'firefox', true, true ] ] ) {

		browser = fakeBrowser( { refresh: 1000 / 60, ahead: 8, like } );
		browser.cost.pixels = 45;
		pacing = paceFrames();
		browser.play( ( i, gl ) => { if ( webgpu ) browser.device.queue.submit( [ {} ] ); else gl.drawArrays( 4, 0, 3 ); } );
		await browser.run( 3000 );
		assert.equal( pacing.skipped > 20, isHeldBack, `${ like }, ${ webgpu ? 'WebGPU' : 'WebGL' }: ${ pacing.skipped } times` );
		if ( isHeldBack === false ) assert.equal( pacing.skipped, 0 );
		pacing.stop();
		browser.close();

	}

} );
