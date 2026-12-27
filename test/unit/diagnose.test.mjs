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

// If every frame is late, the next one can come before the looks of the last one. They bring old news then.

for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const first of [ 'order', 'timer', 'message' ] ) test( `a timer in every frame is named, also if the looks at the GPU come late (${ like }, ${ first })`, async () => {

	start( { eager: true, like, first } );
	browser.cost.pixels = 2;
	browser.play( ( i, gl ) => { triangle( gl ); setTimeout( () => browser.busy( 38 ), 0 ); } );
	await browser.run( 500 );
	scope.reset();
	await browser.run( 2000 );
	const { causes } = scope.report();
	assert.equal( causes[ 0 ].cause, 'outside' );
	assert.ok( causes[ 0 ].share > 0.9, `${ causes[ 0 ].share }` );

} );

// Found in Unity games. The page's own task can run between the looks after a frame. The looks behind it still bring the news from before it.
// Many pages have a second frame function, for example for a frame counter, and so there are more looks per frame.

for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const kind of [ 'a timer', 'a message' ] ) test( `work between the looks at the GPU is not the GPU: ${ kind } (${ like })`, async () => {

	for ( const first of [ 'order', 'timer', 'message' ] ) for ( const gpuMs of [ 1, 5 ] ) for ( const loops of [ 1, 2 ] ) {

		start( { refresh: 6, ahead: 2, like, first } );
		if ( loops === 2 ) browser.play( () => {} );
		browser.cost.pixels = gpuMs;
		const channel = new MessageChannel(), order = kind === 'a message' ? () => channel.port2.postMessage( 0 ) : () => setTimeout( () => browser.busy( 70 ), 0 );
		channel.port1.onmessage = () => browser.busy( 70 );
		browser.play( ( i, gl ) => { if ( i % 30 === 0 ) order(); browser.busy( 4 ); if ( i % 30 === 10 ) order(); triangle( gl ); if ( i % 30 === 20 ) order(); } );
		await browser.run( 500 );
		await record( 4000 );
		const [ c ] = scope.report().causes, all = scope.frames().filter( ( f ) => f.ms > 35 );
		assert.equal( c.cause, 'outside', `${ first }, GPU ${ gpuMs } ms, ${ loops } frame functions` );
		near( c.share, 1 - 6 / ( all.reduce( ( sum, f ) => sum + f.ms, 0 ) / all.length ), 0.1, `${ first }, GPU ${ gpuMs } ms, ${ loops } frame functions, share` );
		scope.stop();
		browser.close();

	}

} );

// Measured in Chrome with WebGPU: the graphics process takes about 3.4 times as long for new data as the page, and the GPU goes on drawing.

const uploads = {
	'a large upload in every frame': { pixels: 2, mib: 64, every: 1, cause: 'upload' },
	'a large upload now and then': { pixels: 2, mib: 128, every: 20, cause: 'upload' },
	'a large upload now and then, while the GPU is the limit': { pixels: 20, mib: 192, every: 20, cause: 'upload' },
	'uploads beside a slow GPU cost nothing': { pixels: 50, mib: 16, every: 1, cause: 'gpu' },
	'uploads beside a slow GPU, now and then': { pixels: 50, mib: 16, every: 10, cause: 'gpu' }
};

for ( const [ name, { pixels, mib, every, cause } ] of Object.entries( uploads ) ) for ( const way of [ 'writeBuffer', 'mapped memory' ] ) test( `WebGPU names ${ cause }: ${ name } (${ way })`, async () => {

	const data = new Uint8Array( mib << 20 );

	const play = async ( size, load ) => {

		start( { ahead: 2 } );
		Object.assign( browser.cost, { pixels: load, mib: 0.17, mibAgain: 0.6, mibGpu: 0.12 } );

		browser.play( ( i ) => {

			const { device } = browser;
			device.createCommandEncoder();
			if ( size > 0 && i % every === 0 && way === 'writeBuffer' ) device.queue.writeBuffer( null, 0, data, 0, size << 20 );
			if ( size > 0 && i % every === 0 && way === 'mapped memory' ) { const buffer = device.createBuffer( { size: size << 20, usage: 4, mappedAtCreation: true } ); buffer.getMappedRange(); buffer.unmap(); }
			device.queue.submit( [ {} ] );

		} );

		await browser.run( 1000 );
		scope.reset();
		await browser.run( 6000 );
		const r = scope.report(), ms = 1000 * r.seconds / r.frames, said = {};
		for ( const [ causes, whole ] of [ [ r.causes, r.slowMs ], [ r.otherCauses, 1000 * r.seconds - r.slowMs ] ] ) for ( const x of causes ) said[ x.cause ] = ( said[ x.cause ] || 0 ) + x.share * whole / r.frames;
		scope.stop();
		browser.close();
		return { r, ms, said };

	};

	const { r, ms, said } = await play( mib, pixels ), without = ( cause === 'upload' ? await play( 0, pixels ) : await play( mib, 0 ) ).ms;
	assert.equal( ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes )[ 0 ].cause, cause );
	near( Math.max( browser.refresh, ms - said[ cause ] ), without, 0.15 * ms, 'milliseconds per frame without it' );
	if ( every === 1 && cause === 'gpu' ) assert.equal( r.causes[ 0 ].hint, '', 'does not send people to the uploads' );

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

for ( const like of [ 'chrome', 'firefox', 'safari' ] ) test( `a timer of the page right after a frame is not the GPU, although the GPU is the limit (${ like })`, async () => {

	start( { like } );
	browser.cost.pixels = 50;
	browser.play( ( i, gl ) => { triangle( gl ); setTimeout( () => browser.busy( 20 ), 0 ); } );
	await browser.run( 300 );
	await record( 2000 );
	const r = scope.report(), frames = scope.frames();
	assert.equal( r.main, 'gpu' );
	near( r.causes[ 0 ].share, 0.6, 0.05, 'share of the GPU' );
	near( total( frames, 'outside' ) / frames.length, 20, 1.5, 'work outside' );
	assert.deepEqual( r.causes[ 0 ].next.cause, 'outside' );

} );

// The GPU still had work when the frame function ended, but not for as long as the timer took.

for ( const webgpu of [ false, true ] ) test( `a long timer now and then is named, whatever the GPU does (${ webgpu ? 'WebGPU' : 'WebGL' })`, async () => {

	for ( const ms of [ 4, 20, 35 ] ) for ( const eager of [ false, true ] ) {

		const play = async ( timer ) => {

			start( { refresh: 6, ahead: 2, eager } );
			browser.cost.pixels = ms;
			browser.play( ( i, gl ) => { if ( webgpu ) { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } else triangle( gl ); } );
			const again = () => { browser.busy( 70 ); setTimeout( again, 160 ); };
			if ( timer ) setTimeout( again, 160 );
			await browser.run( 1000 );
			await record( 4000 );
			const list = scope.frames(), slow = list.filter( ( f ) => f.ms > 50 ), used = timer ? slow : list, r = scope.report();
			scope.stop();
			browser.close();
			return { r, ms: used.reduce( ( sum, f ) => sum + f.ms, 0 ) / used.length };

		};

		const { r, ms: long } = await play( true ), usual = ( await play( false ) ).ms;
		assert.equal( r.causes[ 0 ].cause, 'outside', `GPU ${ ms } ms` );
		near( r.causes[ 0 ].share, ( long - usual ) / long, 0.15, `GPU ${ ms } ms, share` );

	}

} );

// Assets that arrive during play are often sent to the GPU, built or read in a timer or a promise.

for ( const [ cause, cost, work ] of [
	[ 'upload', { mib: 0.8 }, ( gl, data ) => gl.bufferData( 0, data, 0 ) ],
	[ 'shader', { build: 70 }, ( gl ) => { const p = gl.createProgram(); gl.linkProgram( p ); gl.getProgramParameter( p, gl.LINK_STATUS ); } ],
	[ 'read', { trip: 3.5 }, ( gl ) => { for ( let i = 0; i < 20; i ++ ) gl.readPixels( 0, 0, 1280, 720 ); } ],
	[ 'script', {}, null ] // in the frame function itself
] ) test( `names rare work while the GPU is the limit: ${ cause }`, async () => {

	const data = new Uint8Array( 90 << 20 );

	for ( const ms of [ 20, 35 ] ) for ( const eager of [ false, true ] ) {

		const play = async ( rare ) => {

			start( { refresh: 6, ahead: 3, eager } );
			Object.assign( browser.cost, { pixels: ms, ...cost } );
			let late = 0;
			browser.play( ( i, gl ) => { triangle( gl ); if ( rare && work === null && browser.time > late ) { late = browser.time + 400; browser.busy( 80 ); } } );
			const again = () => { work( browser.context, data ); setTimeout( again, 300 ); };
			if ( rare && work !== null ) setTimeout( again, 300 );
			await browser.run( 1000 );
			await record( 4000 );
			const list = scope.frames(), used = rare ? list.filter( ( f ) => f.ms > 50 ) : list, r = scope.report();
			scope.stop();
			browser.close();
			return { r, ms: used.reduce( ( sum, f ) => sum + f.ms, 0 ) / used.length };

		};

		const { r, ms: long } = await play( true ), usual = ( await play( false ) ).ms;
		assert.equal( r.causes[ 0 ].cause, cause, `GPU ${ ms } ms${ eager ? ', eager' : '' }: ${ r.causes.map( ( c ) => `${ c.cause } ${ c.share.toFixed( 2 ) }` ).join( ', ' ) }, real ${ ( ( long - usual ) / long ).toFixed( 2 ) }` );
		assert.ok( r.causes[ 0 ].share > ( long - usual ) / long - 0.15, `GPU ${ ms } ms: ${ r.causes[ 0 ].share.toFixed( 2 ) }, real ${ ( ( long - usual ) / long ).toFixed( 2 ) }` ); // it can be more: the page does not know how long the GPU needs

	}

} );

// The page hears nothing from the GPU while it works. So the time until a picture is finished is not known then, and pacing would not help.

for ( const webgpu of [ false, true ] ) test( `does not take the length of a slow frame function for a delay of the GPU (${ webgpu ? 'WebGPU' : 'WebGL' })`, async () => {

	start( { refresh: 6, ahead: 3, eager: true } );
	browser.cost.pixels = 5;
	browser.play( ( i, gl ) => { browser.busy( 120 ); if ( webgpu ) { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } else triangle( gl ); } );
	await browser.run( 1000 );
	await record( 3000 );
	const r = scope.report();
	assert.equal( r.main, 'script' );
	assert.ok( r.gpuLagMs === null || r.gpuLagMs < 10, `${ r.gpuLagMs } ms` );
	assert.doesNotMatch( scope.text(), /paceFrames/ );

} );

test( 'counts the pictures the GPU really finishes, also when they have been piling up for a long time', async () => {

	start( { refresh: 16, ahead: Infinity } ); // a canvas that cannot be seen: Chrome does not hold the page back then
	browser.cost.pixels = 100;
	browser.play( () => { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } );
	await browser.run( 40000 );

	for ( const seconds of [ 5, undefined ] ) {

		const r = scope.report( seconds );
		assert.equal( r.main, 'gpu' );
		assert.equal( r.late, true );
		near( r.fps, 62.5, 1, 'pictures ordered' );
		near( r.gpuFps, 10, 0.5, 'pictures finished' );

	}

} );

test( 'a lost WebGPU device does not count as a slow GPU for ever', async () => {

	start();
	browser.play( () => { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } );
	await browser.run( 1000 );
	browser.device.lose();
	await browser.run( 500 );
	await record( 2000 );
	const r = scope.report();
	assert.equal( r.main, null );
	assert.equal( r.late, false );
	near( total( scope.frames(), 'gpu' ), 0, 1, 'waiting for the GPU' );

} );

for ( const sleepy of [ false, true ] ) test( `WebGPU: tells a slow page from a slow GPU${ sleepy ? ', also in a Firefox that answers late' : '' }`, async () => {

	for ( const [ cause, work, pixels ] of [ [ 'script', 45, 10 ], [ 'gpu', 10, 45 ] ] ) {

		start( { sleepy, like: sleepy ? 'firefox' : 'chrome' } );
		browser.cost.pixels = pixels;
		browser.play( () => { browser.device.createCommandEncoder(); browser.busy( work ); browser.device.queue.submit( [ {} ] ); } );
		await browser.run( 500 );
		await record( 2000 );
		const r = scope.report();
		assert.equal( r.main, cause );
		assert.ok( r.causes[ 0 ].share > 0.75, `${ cause }: ${ r.causes[ 0 ].share }` );
		scope.stop();
		browser.close();

	}

} );

test( 'WebGPU: counts the data that is sent through mapped memory', async () => {

	start();
	browser.cost.mib = 1;

	browser.play( ( i ) => {

		const send = browser.device.createBuffer( { size: 6 << 20, usage: 0x20 } ), get = browser.device.createBuffer( { size: 50 << 20, usage: 1 } );
		send.getMappedRange( 0, 2 << 20 );
		send.getMappedRange( 2 << 20 );
		send.unmap();
		get.getMappedRange(); // reading a result
		if ( i === - 1 ) get.unmap();
		browser.device.queue.submit( [ {} ] );

	} );

	await record( 500 );
	near( scope.report().mostUploadedMiB, 6, 0.01, 'data in one frame' );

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

test( 'the time a player needs to answer a question is no stutter', async () => {

	start();
	let answer = null;
	browser.play( ( i, gl ) => { triangle( gl ); if ( i === 50 ) answer = confirm( 'Again?' ); if ( i === 80 ) setTimeout( () => confirm(), 0 ); } );
	await browser.run( 12000 );
	const r = scope.report();
	assert.equal( answer, true );
	assert.equal( r.main, null );
	assert.ok( r.longestFrameMs < 15 );
	near( r.fps, 100, 1, 'frames per second' );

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
	assert.equal( r.drawCalls, 4 );
	assert.equal( r.objects, 6 );
	assert.equal( r.vertices, 6 + 30 + 1000 + 600 );
	assert.match( scope.text(), /4 draw calls for 6 objects, 1,636 vertices/ );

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

// Found by an independent review of the first version. Each of these gave a wrong answer once.

// The share of the slow frames, or of all frames if none is slow

const shareOf = ( cause ) => { const r = scope.report(); return ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes ).find( ( c ) => c.cause === cause )?.share ?? 0; };

test( 'a question that the browser answers itself does not hide the wait in the next one', async () => {

	for ( const first of [ null, ( gl ) => gl.getParameter( 0x8CA6 ), ( gl ) => gl.isEnabled( 0x0B71 ) ] ) for ( const second of [ ( gl ) => gl.readPixels( 0, 0, 1, 1, 0, 0, new Uint8Array( 4 ) ), ( gl ) => gl.readPixels(), ( gl ) => gl.getError() ] ) {

		start();
		browser.cost.pixels = 45;
		browser.play( ( i, gl ) => { triangle( gl ); first?.( gl ); second( gl ); } );
		await browser.run( 500 );
		await record( 2000 );
		assert.equal( scope.report().main, 'gpu' ); // without the question, the GPU would still need 45 ms
		assert.ok( shareOf( 'gpu' ) > 0.9 );
		assert.ok( shareOf( 'read' ) < 0.1 );
		scope.stop();
		browser.close();

	}

} );

test( 'two questions in a row: only the first one waits', async () => {

	start();
	Object.assign( browser.cost, { pixels: 20, trip: 5 } );
	browser.play( ( i, gl ) => { triangle( gl ); gl.getError(); gl.getError(); } );
	await browser.run( 500 );
	await record( 2000 );
	assert.equal( scope.report().otherCauses[ 0 ].cause, 'gpu' );
	near( shareOf( 'gpu' ), 24 / 30, 0.02, 'share of the GPU' );

} );

// Godot asks one harmless question in every frame, between its draw calls. Chrome's graphics process answers it, but it may be only so far ahead
// of the GPU: measured, the question took 12 ms per frame, and without it the game was not faster at all. All the waiting is in the question here,
// the next frame function comes at once. The wait shows that the GPU was at work meanwhile. That it was at work before as well turns out later.

test( 'a question that waits because the GPU is far behind is not the reason', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const eager of [ false, true ] ) for ( const lead of [ 60, 90 ] ) for ( const [ before, after ] of [ [ 24, 1 ], [ 12, 13 ], [ 1, 24 ] ] ) {

		start( { like, eager, lead, ahead: 9 } );
		browser.cost.command = 1;
		browser.play( ( i, gl ) => {

			for ( let k = 0; k < 20; k ++ ) { triangle( gl ); browser.busy( before / 20 ); }
			gl.getParameter( 0x0C11 );
			for ( let k = 0; k < 20; k ++ ) { triangle( gl ); browser.busy( after / 20 ); }

		} );
		await browser.run( 1000 );
		await record( 3000 );
		const name = `${ like }${ eager ? ', eager' : '' }, ${ lead } ms ahead, ${ before } ms before the question`, r = scope.report();
		near( r.slowMs / r.slowFrames, 40, 0.5, `${ name }: length of a frame` );
		assert.equal( r.main, 'gpu', name );
		near( shareOf( 'gpu' ), 15 / 40, 0.05, `${ name }: share of the GPU` );
		for ( const cause of [ 'read', 'script' ] ) assert.ok( shareOf( cause ) < 0.1, `${ name }: ${ cause } ${ shareOf( cause ) }` ); // without them, the GPU still needs 40 ms
		scope.stop();
		browser.close();

	}

} );

test( 'reading a few bytes into a large memory is a small question', async () => {

	for ( const [ array, length ] of [ [ new Uint8Array( 64 ), undefined ], [ new Uint8Array( 256 << 20 ), 64 ] ] ) {

		start();
		browser.cost.pixels = 45;
		browser.play( ( i, gl ) => { triangle( gl ); gl.getBufferSubData( 0, 0, array, 0, length ); } );
		await browser.run( 500 );
		await record( 1000 );
		assert.equal( scope.report().main, 'gpu' );
		scope.stop();
		browser.close();

	}

} );

test( 'pixels of a 2D canvas are a question to the GPU only if a 3D picture was drawn into it', async () => {

	for ( const with3D of [ false, true ] ) {

		start();
		Object.assign( browser.cost, with3D ? { pixels: 45 } : { pixels: 1, decode: 45 } );
		const canvas = new CanvasRenderingContext2D();
		browser.play( ( i, gl ) => { triangle( gl ); if ( with3D ) canvas.drawImage( gl.canvas, 0, 0 ); canvas.getImageData( 0, 0, 100, 100 ); } );
		await browser.run( 500 );
		await record( 2000 );
		assert.equal( scope.report().main, with3D ? 'gpu' : 'read' );
		assert.ok( shareOf( with3D ? 'gpu' : 'read' ) > 0.9 );
		assert.ok( shareOf( with3D ? 'read' : 'gpu' ) < 0.1 );
		scope.stop();
		browser.close();

	}

} );

// Chrome stops the page inside a WebGL call if too many commands are waiting. From outside, slow JavaScript between two draw calls looks the same.

test( 'JavaScript between draw calls is not the GPU, even if the GPU is behind', async () => {

	start( { refresh: 6, ahead: 2 } );
	browser.cost.pixels = 30 / 400;
	browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { if ( k === 200 && i % 20 === 0 ) browser.busy( 80 ); triangle( gl ); } } );
	await browser.run( 1000 );
	await record( 4000 );
	const { causes } = scope.report();
	assert.equal( causes[ 0 ].cause, 'script' );
	near( causes[ 0 ].share, 50 / 80, 0.1, 'share' ); // without it, the frame would take 30 ms

} );

test( 'a page that is stopped between draw calls waits for the GPU', async () => {

	start( { refresh: 6, ahead: 2, commands: 700 } );
	browser.cost.pixels = 60 / 400;
	browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) triangle( gl ); } );
	await browser.run( 1000 );
	await record( 4000 );
	assert.equal( scope.report().main, 'gpu' );
	assert.ok( shareOf( 'gpu' ) > 0.9 );

} );

// The question waits until the older picture is drawn. When the answer comes, nothing older is open any more. But the GPU was at work all the time, so
// the JavaScript before the question costs nothing.

for ( const like of [ 'chrome', 'safari' ] ) for ( const cheap of [ 0, 5 ] ) test( `a question at the end of the frame does not hide that the GPU was at work before it (${ like }${ cheap > 0 ? ', after some that do not wait' : '' })`, async () => {

	start( { like, refresh: 6, ahead: 2, lead: 40, eager: true } );

	browser.play( ( i, gl ) => {

		for ( let k = 0; k < cheap; k ++ ) gl.isEnabled( 0x0C11 );
		browser.cost.pixels = 40;
		triangle( gl );
		browser.busy( 25 );
		browser.cost.pixels = 0.01;
		for ( let k = 0; k < 40; k ++ ) triangle( gl ); // so nobody knows how much work the GPU has got since the last picture
		gl.getParameter( 0x0C11 );

	} );

	await browser.run( 1000 );
	await record( 4000 );
	near( scope.report().fps, 25, 0.5, 'frames per second' );
	assert.equal( scope.report().main, 'gpu', scope.text() );
	near( shareOf( 'gpu' ), 15 / 40, 0.05, 'the GPU' );
	near( shareOf( 'script' ), 0, 0.1, 'JavaScript' );
	near( shareOf( 'read' ), 0, 0.1, 'the question' );

} );

test( 'fences are thrown away, and there is a second one per frame only while questions wait', async () => {

	start( { refresh: 6, ahead: 2, lead: 40 } );
	browser.cost.pixels = 40;
	let asks = true, frames = 0;
	browser.play( ( i, gl ) => { frames ++; triangle( gl ); if ( asks ) gl.getParameter( 0x0C11 ); } );
	const count = async ( ms ) => { const before = [ frames, browser.fences.made ]; await browser.run( ms ); return ( browser.fences.made - before[ 1 ] ) / ( frames - before[ 0 ] ); };
	await browser.run( 1000 );
	near( await count( 4000 ), 2, 0.05, 'fences per frame' );
	assert.ok( browser.fences.open <= 6, `${ browser.fences.open } are left` );
	asks = false;
	await browser.run( 6000 );
	near( await count( 4000 ), 1, 0.05, 'fences per frame' );
	assert.equal( browser.context.getError(), 0 );
	scope.stop();
	assert.equal( browser.fences.open, 0 );

} );

// The queue has a fixed size. So in a scene that does not change, it is full at the same call each time, and here that is never a draw call.

test( 'a page that is always stopped in another call than a draw call waits for the GPU as well', async () => {

	start( { refresh: 6, ahead: 4, commands: 1400, left: 2 } );
	browser.cost.pixels = 60 / 400;
	browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { gl.uniform1f(); triangle( gl ); } } );
	await browser.run( 1000 );
	await record( 4000 );
	assert.equal( scope.report().main, 'gpu' );
	assert.ok( shareOf( 'gpu' ) > 0.9 );

} );

// Two parts cannot both be the limit, except by chance. So if the GPU never catches up and the page seems to have had no free time either, it was held
// back, wherever that was.

test( 'a page that is always stopped at the same call waits for the GPU, also if only one older picture is open', async () => {

	start( { refresh: 6, ahead: 2, commands: 700, left: 1 } );
	browser.cost.pixels = 60 / 400;
	browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { gl.uniform1f(); triangle( gl ); } } );
	await browser.run( 1000 );
	await record( 4000 );
	assert.equal( scope.report().main, 'gpu', scope.text() );
	assert.ok( shareOf( 'gpu' ) > 0.9 );

} );

// JavaScript between two draw calls looks like a stop from outside, and two older pictures are open here as well. The GPU is the limit all the same, but
// a faster one gains only the time that the page has left.

for ( const like of [ 'chrome', 'firefox' ] ) for ( const eager of [ false, true ] ) test( `JavaScript between draw calls is no waiting, however slow the GPU is (${ like }${ eager ? ', late frames' : '' })`, async () => {

	for ( const [ script, uniforms, commands ] of [ [ 25 ], [ 30 ], [ 34 ], [ 37 ], [ 0, 5, 2700 ], [ 20, 5, 2700 ] ] ) {

		start( { like, eager, refresh: 1000 / 165, ahead: 2, left: 2, commands } );
		browser.cost.pixels = 40 / 400;
		browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { if ( k === 200 ) browser.busy( script ); for ( let u = 0; u < uniforms; u ++ ) gl.uniform1f(); triangle( gl ); } } );
		await browser.run( 1000 );
		await record( 4000 );
		const name = `${ script } ms${ uniforms ? ', and the browser stops the page inside of calls' : '' }`;
		assert.equal( scope.report().main, 'gpu', name );
		near( shareOf( 'gpu' ), ( 40 - script ) / 40, 0.02, name );
		scope.stop();
		browser.close();

	}

} );

// As measured in Chrome: the next frame function begins at once, and only timers run before it. The messages come one frame late, and the older picture is
// finished by then.

test( 'a page that is stopped inside of calls waits for the GPU, also if the looks at the GPU come late', async () => {

	for ( const [ between, after ] of [ [ 0, 5 ], [ 15, 5 ], [ 0, 20 ] ] ) {

		start( { refresh: 1000 / 60, ahead: 3, left: 0, commands: 2700, eager: true, mail: true } );
		browser.cost.pixels = 50 / 400;
		browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { if ( k === 200 ) browser.busy( between ); for ( let u = 0; u < 5; u ++ ) gl.uniform1f(); triangle( gl ); } browser.busy( after ); } );
		await browser.run( 1000 );
		await record( 4000 );
		assert.equal( scope.report().main, 'gpu' );
		near( shareOf( 'gpu' ), ( 50 - between - after ) / 50, 0.02, 'the GPU' );
		near( shareOf( 'script' ), 0, 0.02, 'JavaScript' );
		scope.stop();
		browser.close();

	}

} );

test( 'a page that Firefox holds after the frame function waits for the GPU, but slow layout does not', async () => {

	const play = async ( cost, options = {} ) => {

		start( { like: 'firefox', refresh: 6, ahead: 2, ...options } );
		browser.cost.pixels = cost.gpu / 400;
		browser.cost.layout = cost.layout;
		browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) triangle( gl ); browser.busy( 8 ); } );
		await browser.run( 1000 );
		await record( 4000 );
		const shares = [ shareOf( 'gpu' ), shareOf( 'outside' ) ], { parts, ms } = scope.frames( 1 )[ 3 ];
		scope.stop();
		browser.close();
		return { shares, parts, ms };

	};

	const held = await play( { gpu: 50, layout: 0 }, { holds: 300 } );
	near( held.shares[ 0 ], 42 / 50, 0.05, 'the GPU' );
	near( held.shares[ 1 ], 0, 0.05, 'the browser' );

	const both = await play( { gpu: 50, layout: 25 } ); // the GPU is the limit, and the page has time left
	near( both.shares[ 0 ], 17 / 50, 0.05, 'the GPU' );
	near( both.parts.outside, 25, 1, 'milliseconds after the frame function' );

	const slow = await play( { gpu: 35, layout: 50 } ); // nobody sees when the GPU has finished, so the share is an upper limit
	near( slow.shares[ 0 ], 0, 0.05, 'the GPU' );
	near( slow.shares[ 1 ], 50 / 58, 0.05, 'the browser' );

} );

// Some games draw in a timer. Then no frame function tells where a pause begins, and the only frame loop is that of the recorder.

test( 'a timer that draws: slow JavaScript is no waiting, and a page that is stopped between draw calls does wait', async () => {

	const play = async ( gpu, script, uniforms = 0 ) => {

		start( { ahead: 2, left: 2 - uniforms, commands: 700, refresh: 1000 / 60 } );
		browser.cost.pixels = gpu / 800;
		const step = () => { for ( let k = 0; k < 800; k ++ ) { if ( k === 400 ) browser.busy( script ); for ( let i = 0; i < uniforms; i ++ ) browser.context.uniform1f(); triangle( browser.context ); } setTimeout( step, 1 ); };
		setTimeout( step, 0 );
		await browser.run( 1000 );
		await record( 4000 );
		const shares = [ shareOf( 'gpu' ), shareOf( 'outside' ) ];
		scope.stop();
		browser.close();
		return shares;

	};

	const [ gpu, outside ] = await play( 60, 3 );
	near( gpu, 1, 0.1, 'the GPU' );
	near( outside, 0, 0.1, 'the page' );

	const [ gpu2, outside2 ] = await play( 60, 3, 1 ); // never at a draw call
	near( gpu2, 1, 0.1, 'the GPU' );
	near( outside2, 0, 0.1, 'the page' );

	const [ gpu3, outside3 ] = await play( 5, 45 );
	near( gpu3, 0, 0.1, 'the GPU' );
	near( outside3, 1, 0.1, 'the page' );

} );

test( 'in a timer, what was measured between two draw calls is no pause either', async () => {

	start( { ahead: 2, commands: 700, refresh: 1000 / 60 } );
	browser.cost.pixels = 80 / 800;
	browser.cost.decode = 20;
	const canvas = new CanvasRenderingContext2D(), step = () => { browser.busy( 15 ); for ( let k = 0; k < 800; k ++ ) { if ( k === 20 ) canvas.getImageData( 0, 0, 100, 100 ); triangle( browser.context ); } setTimeout( step, 1 ); };
	setTimeout( step, 0 );
	await browser.run( 1000 );
	await record( 2000 );
	for ( const { ms, parts } of scope.frames().slice( 3, - 3 ) ) { near( ms, 80, 2, 'a frame' ); near( parts.read, 20, 1, 'the question' ); near( parts.outside, 15, 3, 'the page' ); near( parts.gpu, 45, 3, 'the GPU' ); }

} );

// This costs five times as much as the calls themselves.

test( 'every call is timed only now and then, and never during a test of the GPU', async () => {

	const games = {
		'the browser always stops the page at a uniform': [ 'gpu', { refresh: 6, ahead: 4, commands: 1400, left: 2 }, 60 / 400, ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { gl.uniform1f(); triangle( gl ); } } ],
		'at a draw call': [ 'gpu', { refresh: 6, ahead: 4, commands: 700, left: 2 }, 60 / 400, ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) triangle( gl ); } ],
		'the game works between two draw calls': [ 'script', { refresh: 6 }, 0.001, ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { if ( k === 300 ) browser.busy( 50 ); triangle( gl ); } } ]
	};

	for ( const [ name, [ main, options, pixels, work ] ] of Object.entries( games ) ) {

		start( options );
		browser.cost.pixels = pixels;
		const { uniform1f } = browser.context;
		let frames = 0, timed = 0, isTesting = false, tested = 0;
		browser.play( ( i, gl ) => { frames ++; if ( gl.uniform1f !== uniform1f ) { if ( isTesting ) tested ++; else timed ++; } work( i, gl ); } );
		await browser.run( 60000 );
		const r = scope.report();
		assert.equal( r.main, main, name );
		assert.ok( ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes )[ 0 ].share > 0.8, name );
		assert.ok( frames > 800 && timed > 20 && timed / frames < 0.06, `${ name }: ${ timed } of ${ frames } frames` );
		isTesting = true;
		scope.testGpu( { seconds: 0.3, rounds: 1 } ).catch( () => {} ).finally( () => { isTesting = false; } );
		await browser.run( 20000 );
		assert.equal( isTesting, false );
		assert.ok( tested <= 1, `${ name }: ${ tested } frames during the test` );
		scope.stop();
		browser.close();

	}

} );

test( 'long frames stay in the report, also if every call in them was timed', async () => {

	// Every 5 seconds something is loaded: a frame with a pause, then two long ones. So the timing begins right before these.

	for ( const long of [ 60, 75 ] ) {

		browser = fakeBrowser( { refresh: 1000 / 60, ahead: 2 } );
		scope = diagnose();
		browser.cost.pixels = 15 / 400;
		const { uniform1f } = browser.context;
		let last = 0, really = 0, timed = 0;

		browser.play( ( i, gl ) => {

			if ( last > 0 && browser.time - last > 50 ) really ++;
			last = browser.time;
			const at = i % 300, ms = at === 100 ? 25 : at === 101 || at === 102 ? long : 0;
			if ( ms > 25 && gl.uniform1f !== uniform1f ) timed ++;
			browser.busy( 5 );
			for ( let k = 0; k < 400; k ++ ) { if ( k === 200 && ms > 0 ) browser.busy( ms ); for ( let n = 0; n < 8; n ++ ) gl.uniform1f(); triangle( gl ); }

		} );

		await browser.run( 30000 );
		const r = scope.report();
		assert.ok( really >= 10 && timed >= 5, `${ really } long frames, ${ timed } of them timed` );
		assert.equal( r.slowFrames, really );
		assert.equal( r.main, 'script' );
		scope.stop();
		browser.close();

	}

} );

test( 'the calls of a game that runs well are never timed', async () => {

	browser = fakeBrowser( { refresh: 1000 / 60, ahead: 2 } );
	scope = diagnose();
	browser.cost.pixels = 14 / 400; // the last picture is not finished yet when the next one begins
	const { uniform1f } = browser.context;
	let timed = 0;
	browser.play( ( i, gl ) => { if ( gl.uniform1f !== uniform1f ) timed ++; browser.busy( 4 ); for ( let k = 0; k < 400; k ++ ) { if ( k === 200 ) browser.busy( 6 ); gl.uniform1f(); triangle( gl ); } } );
	await browser.run( 20000 );
	assert.equal( scope.report().main, null );
	assert.equal( timed, 0 );

} );

test( 'if functions call each other, no time counts twice when every call is timed', async () => {

	const tools = {

		'the page has put a function of its own on the prototype, which also works': ( G ) => {

			const { uniform1f } = G;
			G.uniform1f = function () { this.scissor( 0, 0, 1280, 720 ); browser.busy( 0.01 ); return uniform1f.apply( this, arguments ); };

		},

		// It keeps the functions that it finds. Later there is another round of timing on top of it.

		'a tool that is opened while the calls are timed': ( G, isTimed ) => {

			if ( isTimed === undefined ) return false;
			for ( const name of [ 'uniform1f', 'drawArrays' ] ) { const original = G[ name ]; G[ name ] = function () { return original.apply( this, arguments ); }; }

		}

	};

	for ( const [ name, open ] of Object.entries( tools ) ) for ( const commands of [ 1400, 1401, 1402 ] ) {

		browser = fakeBrowser( { refresh: 6, ahead: 4, left: 2, commands } );
		browser.cost.pixels = 60 / 400;
		const G = WebGL2RenderingContext.prototype;
		let isOpen = open( G ) !== false;
		scope = diagnose();
		const { uniform1f } = G;

		browser.play( ( i, gl ) => {

			if ( isOpen === false && G.uniform1f !== uniform1f ) { isOpen = true; open( G, true ); }
			for ( let k = 0; k < 400; k ++ ) { if ( k === 200 ) browser.busy( 20 ); gl.uniform1f(); triangle( gl ); }

		} );

		await browser.run( 6000 );
		const truth = await record( 12000 ), frames = scope.frames(), all = total( frames, 'script' ) + total( frames, 'gpu' );
		assert.ok( isOpen );
		near( total( frames, 'script' ) / all, truth.script / ( truth.script + truth.gpu ), 0.06, `${ name }, room for ${ commands }: script` );
		scope.stop();
		browser.close();

	}

} );

test( 'a game that keeps its draw function is not judged by its other calls', async () => {

	for ( const commands of [ 1400, 1401 ] ) { // the browser stops it at the draw call, or at the one before

		start( { refresh: 6, ahead: 4, left: 2, commands } );
		browser.cost.pixels = 60 / 400;
		const { drawArrays } = browser.context;
		browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { gl.uniform1f(); drawArrays.call( gl, 4, 0, 3 ); } } );
		await browser.run( 3000 );
		await record( 12000 );
		assert.equal( scope.report().main, 'gpu', `room for ${ commands }` );
		scope.stop();
		browser.close();

	}

} );

test( 'in a worker, a timer is no proof that the GPU is still busy', async () => {

	// Nobody has checked there whether the news comes before the timers. The model takes the worst case.

	start( { worker: true, refresh: 6, ahead: 4, eager: true, first: 'timer' } );
	browser.cost.pixels = 20 / 400;
	browser.play( ( i, gl ) => { for ( let k = 0; k < 400; k ++ ) { if ( k === 200 ) browser.busy( 45 ); triangle( gl ); } } );
	await browser.run( 3000 );
	await record( 6000 );
	const { main, causes } = scope.report();
	assert.equal( main, 'script' );
	assert.ok( causes[ 0 ].share > 0.9, String( causes[ 0 ].share ) );

} );

test( 'sees the draw calls of an extension that the game got before the recorder was started', async () => {

	browser = fakeBrowser();
	const extension = browser.context.getExtension( 'WEBGL_multi_draw' ), counts = new Int32Array( 40 ).fill( 300 );
	browser.play( ( i, gl ) => { gl.clear( 0 ); extension.multiDrawElementsWEBGL( 4, counts, 0, 0, counts, 0, 40 ); } );
	await browser.run( 500 );
	scope = diagnose();
	await browser.run( 500 );
	await record( 1000 );
	assert.equal( scope.report().objects, 40 );
	assert.equal( scope.report().vertices, 12000 );

} );

// The usual way to get at the context of an engine is to ask its canvas once more.

test( 'sees them also if somebody asks for the context again after the start', async () => {

	browser = fakeBrowser();
	const canvas = new HTMLCanvasElement(), gl = canvas.getContext( 'webgl2' ), extension = gl.getExtension( 'WEBGL_multi_draw' ), counts = new Int32Array( 40 ).fill( 300 );
	gl.useProgram( gl.createProgram() );
	browser.play( () => { gl.clear( 0 ); extension.multiDrawElementsWEBGL( 4, counts, 0, 0, counts, 0, 40 ); } );
	await browser.run( 500 );
	scope = diagnose();
	assert.equal( canvas.getContext( 'webgl2' ), gl );
	await browser.run( 500 );
	assert.equal( scope.report().objects, 40 );

} );

test( 'a new context is left as it is: no extension is switched on that the game does not ask for', async () => {

	start();
	const native = browser.native.WebGL2RenderingContext.prototype, asked = [];
	const canvas = new HTMLCanvasElement(), gl = canvas.getContext( 'webgl2' );
	scope.stop();
	native.getExtension = ( name ) => { asked.push( name ); return null; };
	scope = diagnose();
	assert.equal( canvas.getContext( 'webgl2' ), gl );
	browser.play( () => triangle( gl ) );
	await browser.run( 500 );
	assert.deepEqual( asked, [] );

} );

test( 'an extension of an unknown context does no harm', async () => {

	browser = fakeBrowser();
	const other = new WebGL2RenderingContext(), extension = other.getExtension( 'WEBGL_multi_draw' ), counts = new Int32Array( 40 ).fill( 300 );
	const second = Object.create( Object.getPrototypeOf( extension ) ); // of a context that never draws anything itself
	browser.play( ( i, gl ) => { triangle( gl ); gl.getExtension( 'WEBGL_multi_draw' ); second.multiDrawElementsWEBGL( 4, counts, 0, 0, counts, 0, 40 ); } );
	scope = diagnose();
	await browser.run( 1000 );
	assert.equal( scope.report().objects, 41 );
	assert.deepEqual( browser.errors, [] );
	let done = null;
	scope.testGpu().then( ( r ) => { done = r; }, ( error ) => { done = error; } );
	for ( let i = 0; i < 200 && done === null; i ++ ) await browser.run( 50 );
	assert.ok( 'main' in done, String( done ) );
	assert.deepEqual( browser.errors, [] );

} );

test( 'says that a clock with long steps is too rough, instead of guessing', async () => {

	for ( const clock of [ 1, 1000 / 60, 100 ] ) {

		start( { refresh: 1000 / 60, clock } );
		browser.cost.pixels = 45;
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 500 );
		await record( 3000 );
		const r = scope.report();
		assert.equal( r.main, clock === 1 ? 'gpu' : null );
		if ( clock === 1 ) assert.equal( r.clockMs, null ); else { near( r.clockMs, clock, 0.1, 'steps' ); assert.match( scope.text(), /only in steps of (17|100) ms.*too rough to find causes/ ); }
		scope.stop();
		browser.close();

	}

} );

test( 'a pause of the processor while the clock is measured is not a rough clock', async () => {

	let wrong = 0;

	for ( let at = 5; at < 200; at += 5 ) for ( const clock of [ 0, 1 ] ) {

		start( { refresh: 1000 / 60, clock } );
		browser.play( ( i, gl ) => { triangle( gl ); browser.busy( 45 ); } );
		await browser.run( 1000 );
		let time = browser.time, looks = 0;
		Object.defineProperty( browser, 'time', { get: () => time, set: ( t ) => { time = t; if ( ++ looks === at ) time += 8; }, configurable: true } );
		if ( scope.report().main !== 'script' ) wrong ++;
		scope.stop();
		browser.close();

	}

	assert.equal( wrong, 0 );

} );

// Safari holds back timers that were started by timers, by up to 30 ms: in low power mode, and in an embedded page until somebody clicks.

test( 'a browser that holds timers back is not a busy page', async () => {

	for ( const [ cause, pixels ] of [ [ 'idle', 1 ], [ 'gpu', 60 ] ] ) {

		start( { like: 'safari', refresh: 1000 / 30, nested: 30 } );
		browser.cost.pixels = pixels;
		browser.play( ( i, gl ) => { browser.busy( 2 ); triangle( gl ); } );
		await browser.run( 500 );
		await record( 4000 );
		assert.equal( scope.report().main, cause );
		assert.ok( shareOf( cause ) > 0.85 );
		near( total( scope.frames(), 'outside' ), 0, 50, 'busy outside' );
		scope.stop();
		browser.close();

	}

} );

// WebKit draws fewer pictures itself if the GPU is too slow for WebGPU, see `steps` in fake-browser.mjs. The page and the GPU have to wait then, but a
// faster GPU would show more. The rates are those that WebKit's own test expects: Tools/TestWebKitAPI/Tests/WebCore/WebGPUFramePacer.cpp

test( 'a browser that draws only at every second or third refresh, because the GPU is too slow', async () => {

	for ( const [ hertz, pixels, rate, cause ] of [ [ 60, 1000 / 60, 60, null ], [ 60, 17.8, 30, 'gpu' ], [ 60, 25, 30, 'gpu' ], [ 60, 45, 20, 'gpu' ], [ 60, 83, 12, 'gpu' ], [ 120, 45, 20, 'gpu' ] ] ) {

		start( { like: 'safari', refresh: 1000 / hertz, ahead: 9, steps: true } );
		browser.play( () => browser.device.queue.submit( [ {} ] ) );

		for ( const [ ms, fps, main ] of [ [ pixels, rate, cause ], [ 2, hertz, null ] ] ) { // when the GPU has less to do, the browser goes back

			browser.cost.pixels = ms;
			await browser.run( 2000 );
			await record( 3000 );
			const r = scope.report();
			near( r.fps, fps, 0.5, `frames per second with ${ ms } ms on the GPU` );
			assert.equal( r.main, main );

		}

		scope.stop();
		browser.close();

	}

} );

test( 'a worker whose page is hidden does not stutter', async () => {

	start( { worker: true, refresh: 1000 / 60 } );
	browser.play( ( i, gl ) => triangle( gl ) );
	await browser.run( 2000 );
	browser.refresh = 20000;
	await browser.run( 20000 );
	assert.equal( scope.report().main, null ); // also while it lasts
	browser.refresh = 1000 / 60;
	await browser.run( 2000 );
	const r = scope.report();
	assert.equal( r.main, null );
	assert.ok( r.longestFrameMs < 20 );
	near( r.fps, 60, 1, 'frames per second' );

	// A freeze of the game itself is a stutter.

	browser.play( ( i ) => { if ( i === 3 ) browser.busy( 1500 ); } );
	await browser.run( 4000 );
	assert.equal( scope.report().main, 'script' );

} );

// A game that is embedded in another page, for example of a portal, and the visitor scrolls on. Chrome stops the pictures then and lets timers run once
// per second, Firefox shows one picture per second. In Firefox, the observer does not notice it if the two pages belong to different sites.

test( 'an embedded game that nobody sees does not stutter', async () => {

	for ( const [ like, refresh, tells, nested ] of [ [ 'chrome', 4000, true, 1000 ], [ 'firefox', 1000, false, 0 ], [ 'firefox', 1000, true, 0 ] ] ) {

		start( { like, embedded: true, refresh: 1000 / 60, nested } );
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 2000 );
		if ( tells ) browser.scroll( false );
		browser.refresh = refresh;
		await browser.run( 4000 );
		assert.equal( scope.report().main, null, `${ like }: ${ scope.text() }` ); // also while it lasts
		browser.refresh = 1000 / 60;
		await browser.run( 700 );
		if ( tells ) browser.scroll( true );
		await browser.run( 1500 );
		assert.equal( scope.report().main, null, `${ like }: ${ scope.text() }` );
		assert.ok( scope.report().longestFrameMs < 20 );

		// A freeze is a stutter, also there.

		browser.play( ( i ) => { if ( i === 3 ) browser.busy( 1500 ); } );
		await browser.run( 4000 );
		assert.equal( scope.report().main, 'script', like );
		scope.stop();
		assert.equal( browser.observers.size, 0 );
		browser.close();

	}

} );

test( 'an embedded game that was scrolled itself is still seen', async () => {

	start( { embedded: true, refresh: 1000 / 60 } );
	browser.play( ( i, gl ) => { triangle( gl ); if ( i % 40 === 20 ) browser.busy( 300 ); } );
	browser.scroll( false, - 900 ); // the root element is above the window, the canvas below it is not
	await browser.run( 4000 );
	assert.equal( scope.report().main, 'script' );

} );

// Shaders that are built outside the frame function hold up everything the page orders later. Firefox does this also for createRenderPipelineAsync().

test( 'names building also if the shaders were ordered outside the frame function', async () => {

	const builds = {
		'WebGL in a timer': [ {}, () => { const { context } = browser; context.linkProgram( context.createProgram() ); } ],
		'WebGPU in a timer': [ {}, () => browser.device.createRenderPipeline() ],
		'WebGPU, async, in Firefox': [ { like: 'firefox' }, () => browser.device.createRenderPipelineAsync() ]
	};

	for ( const [ name, [ options, build ] ] of Object.entries( builds ) ) for ( const wait of [ 0, 5 ] ) {

		start( options );
		browser.cost.build = 200;
		browser.play( ( i, gl ) => { if ( name.startsWith( 'WebGPU' ) ) { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } else triangle( gl ); if ( i % 40 === 0 ) setTimeout( build, wait ); } );
		await browser.run( 1000 );
		await record( 6000 );
		assert.equal( scope.report().main, 'building', name );
		assert.ok( shareOf( 'building' ) > 0.85, `${ name }: ${ shareOf( 'building' ) }` );
		scope.stop();
		browser.close();

	}

	// Chrome builds them beside everything else. They are not to blame for a slow GPU then.

	for ( const pixels of [ 2, 45 ] ) {

		start( { ahead: 3 } );
		Object.assign( browser.cost, { build: 200, pixels } );
		browser.play( ( i ) => { browser.device.createCommandEncoder(); browser.device.queue.submit( [ { ms: i % 3 === 0 ? pixels : 0.9 * pixels } ] ); if ( i % 5 === 0 ) browser.device.createRenderPipelineAsync(); } );
		await browser.run( 1000 );
		await record( 6000 );
		assert.equal( scope.report().main, pixels === 2 ? null : 'gpu' );
		assert.equal( shareOf( 'building' ), 0 );
		scope.stop();
		browser.close();

	}

} );

// Measured in Chrome: 16 pipelines at once, and no new picture for 1.4 seconds. The page had nothing to do, and the GPU had finished everything.

test( 'a shader that is used while the browser still builds it is one cause, not two', async () => {

	// Half of the time the page waits for the next picture, then it waits inside useProgram(). Without the shader, both are gone.

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const pixels of [ 2, 20 ] ) {

		const usual = Math.max( 6, pixels ), time = async ( shader ) => {

			start( { like, refresh: 6 } );
			Object.assign( browser.cost, { pixels, build: 290 } );
			let last = 0;
			browser.play( ( i, gl ) => {

				triangle( gl );
				if ( shader === false || browser.time - last < 600 ) return;
				last = browser.time;
				const p = gl.createProgram();
				gl.linkProgram( p );
				setTimeout( () => gl.useProgram( p ), 150 );

			} );
			await browser.run( 6000 );
			return scope.report();

		};

		const r = await time( true ), gain = 1 - usual / ( r.slowMs / r.slowFrames ), name = `${ like }, GPU ${ pixels } ms`;
		assert.equal( r.main, 'shader', name );
		near( shareOf( 'shader' ), gain, 0.07, name );
		near( shareOf( 'building' ), 0, 0.03, name );
		scope.stop();
		browser.close();

	}

} );

test( 'names building if the browser is too busy with new shaders to show a picture', async () => {

	start();
	let burst = 0;
	browser.device.constructor.prototype.createRenderPipelineAsync = () => { burst = browser.time + 1400; return new Promise( ( resolve ) => setTimeout( resolve, 1500 ) ); };
	browser.play( ( i ) => { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); if ( i % 300 === 100 ) for ( let k = 0; k < 16; k ++ ) browser.device.createRenderPipelineAsync(); browser.refresh = burst > browser.time ? 1400 : 10; } );
	scope.stop();
	scope = diagnose();
	await browser.run( 500 );
	await record( 8000 );
	assert.equal( scope.report().main, 'building' );
	assert.ok( shareOf( 'building' ) > 0.95 );

} );

test( 'WebGL 1: a long pause after new shaders is building', async () => {

	start( { webgl1: true } );
	Object.assign( browser.cost, { build: 120, pixels: 2 } );
	browser.play( ( i, gl ) => { triangle( gl ); if ( i % 40 === 20 ) gl.linkProgram( gl.createProgram() ); } );
	await browser.run( 1000 );
	await record( 6000 );
	assert.equal( scope.report().main, 'building' );
	assert.ok( shareOf( 'building' ) > 0.8 );
	scope.stop();
	browser.close();

	// But not if the GPU is always busy, and the shaders are cheap

	start( { webgl1: true } );
	Object.assign( browser.cost, { build: 1, pixels: 45 } );
	browser.play( ( i, gl ) => { triangle( gl ); if ( i % 5 === 0 ) gl.linkProgram( gl.createProgram() ); } );
	await browser.run( 1000 );
	await record( 4000 );
	assert.equal( scope.report().main, 'idle' );
	near( shareOf( 'building' ), 0, 0.02, 'building' );

} );

test( 'Firefox copies large data a second time in its graphics process', async () => {

	const data = new Uint8Array( 192 << 20 );

	const play = async ( size ) => {

		start( { like: 'firefox', refresh: 6, ahead: 2 } );
		Object.assign( browser.cost, { pixels: 20, mib: 0.42, again: 1.1, mibGpu: 0.12 } );
		browser.play( ( i, gl ) => { triangle( gl ); if ( size > 0 && i % 20 === 0 ) gl.bufferSubData( 0, 0, data, 0, size << 20 ); } );
		await browser.run( 1000 );
		await record( 6000 );
		const slow = scope.frames().filter( ( f ) => f.ms > 35 ), list = size > 0 ? slow : scope.frames(), result = { cause: scope.report().causes[ 0 ]?.cause, share: shareOf( 'upload' ), ms: list.reduce( ( sum, f ) => sum + f.ms, 0 ) / list.length };
		scope.stop();
		browser.close();
		return result;

	};

	const { cause, share, ms } = await play( 192 ), usual = ( await play( 0 ) ).ms;
	assert.equal( cause, 'upload' );
	near( share, 1 - usual / ms, 0.15, 'share' );

} );
