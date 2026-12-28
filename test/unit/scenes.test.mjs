// Games that change while they are recorded, and browsers that tell late what the GPU has finished. Each of these gave a wrong answer once.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { frame } from './frame.mjs';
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

// An effect that is too much for the GPU: 24 of 110 pictures take 50 ms, with as many draw calls as the others. Meanwhile there is something else that
// costs little. Without the effect, everything would be fast; without the other thing, nearly nothing would change.

const small = {

	'a small new shader in every third picture': ( i, gl ) => { if ( i % 3 === 0 ) gl.linkProgram( gl.createProgram() ); },
	'a small new shader in every third picture, used at once': ( i, gl ) => { if ( i % 3 === 0 ) { const program = gl.createProgram(); gl.linkProgram( program ); gl.useProgram( program ); } },
	'a question in every picture': ( i, gl ) => { gl.getParameter( 0x0C11 ); },
	'both': ( i, gl ) => { gl.getParameter( 0x0C11 ); if ( i % 3 === 0 ) gl.linkProgram( gl.createProgram() ); }

};

for ( const [ name, work ] of Object.entries( small ) ) for ( const like of [ 'chrome', 'firefox', 'safari' ] ) test( `a heavy effect is the reason, and not ${ name } (${ like })`, async () => {

	for ( const lead of [ 60, 110 ] ) for ( const ahead of [ 2, 3 ] ) {

		start( { like, ahead, lead, refresh: 6 } );
		browser.cost.build = 3;
		browser.play( ( i, gl ) => { const isHeavy = i % 110 >= 60 && i % 110 < 84; browser.cost.pixels = isHeavy ? 50 : 3; browser.busy( 1 ); if ( isHeavy ) work( i, gl ); triangle( gl ); } );
		await browser.run( 800 );
		scope.reset();
		await browser.run( 6000 );
		assert.equal( scope.report().main, 'gpu', `lead ${ lead }, ${ ahead } ahead: ${ says() }` );
		assert.ok( shareOf( 'gpu' ) > 0.5, `lead ${ lead }, ${ ahead } ahead: ${ says() }` );
		scope.stop();
		browser.close();

	}

} );

// A new shader in every third picture, used one picture later. Many drivers finish a shader only at the first draw call (Metal, Direct3D). Then light
// drawing with heavy shaders looks like heavy drawing with light shaders, in every number that a page can get. So the library must not promise that it is
// the drawing: it names the shaders, and says that this cannot be told as long as nearly every picture has new ones.

test( 'says so if new shaders and heavy drawing cannot be told apart', async () => {

	const hint = () => { const r = scope.report(); return ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes )[ 0 ].hint; };

	const play = async ( { like, ahead }, { heavy, build, firstDraw }, every = 3 ) => {

		start( { like, ahead, lead: 60, silent: like === 'chrome', refresh: 6 } );
		Object.assign( browser.cost, { build, firstDraw } );
		let next = null;

		browser.play( ( i, gl ) => {

			const isEffect = i % 110 >= 60 && i % 110 < 84;
			browser.cost.pixels = isEffect ? heavy : 3;
			browser.busy( 1 );
			if ( next !== null ) { gl.useProgram( next ); gl.drawArrays( 0, 0, 1 ); next = null; }
			if ( isEffect && i % every === 0 ) gl.linkProgram( next = gl.createProgram() );
			gl.useProgram( null );
			triangle( gl );

		} );

		await browser.run( 800 );
		scope.reset();
		await browser.run( 6000 );

	};

	for ( const like of [ 'chrome', 'safari' ] ) for ( const ahead of [ 2, 3 ] ) {

		const name = `${ like }, ${ ahead } ahead`;

		for ( const heavy of [ 40, 60 ] ) {

			await play( { like, ahead }, { heavy, build: 5, firstDraw: 0 } );
			assert.match( hint(), /cannot be told how long drawing alone takes.*run testGpu\(\)/, `${ name }, heavy drawing: ${ says() }` );
			scope.stop();
			browser.close();

		}

		for ( const [ build, firstDraw ] of [ [ 100, 60 ], [ 60, 60 ], [ 40, 80 ], [ 150, 30 ], [ 60, 20 ], [ 20, 60 ] ] ) {

			await play( { like, ahead }, { heavy: 3, build, firstDraw } );
			assert.match( scope.report().main, /^(shader|building)$/, `${ name }, shader ${ build } + ${ firstDraw } ms: ${ says() }` );
			assert.ok( shareOf( 'shader' ) + shareOf( 'building' ) > 0.75 && shareOf( 'gpu' ) < 0.1, `${ name }, shader ${ build } + ${ firstDraw } ms: ${ says() }` );
			scope.stop();
			browser.close();

		}

		await play( { like, ahead }, { heavy: 3, build: 150, firstDraw: 30 }, 24 ); // one in the whole effect: all others show how long drawing takes
		assert.doesNotMatch( hint(), /cannot be told/, name );
		scope.stop();
		browser.close();

	}

} );

// Macs build an old shader again when it is first drawn with blending or into another kind of render target. That takes 420 to 700 ms on a Mac mini M4, in
// Safari, Chrome and Firefox. Nobody can see it from the page, so it looks like a picture that is too much for the GPU.

test( 'tells about shaders that are built at a draw call if a single picture takes very long', async () => {

	const hint = () => { const { steady, causes, otherCauses } = scope.report(); return ( steady || causes.length === 0 ? otherCauses : causes )[ 0 ].hint; };

	const play = async ( like, prepare ) => {

		start( { like, ahead: 2, refresh: 6, silent: like === 'chrome' } );
		const programs = Array.from( { length: 8 }, () => ( { ready: 0, drawn: true } ) );
		browser.cost.pixels = 0.5;
		browser.play( ( i, gl ) => { prepare( i, programs ); browser.busy( 1 ); for ( const program of programs ) { gl.useProgram( program ); triangle( gl ); } } );
		await browser.run( 5000 );
		assert.equal( scope.report().main, 'gpu', `${ like }: ${ says() }` );

	};

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) {

		await play( like, ( i, programs ) => { browser.cost.firstDraw = 150; if ( i === 200 ) programs[ 3 ].drawn = programs[ 5 ].drawn = false; } );
		assert.match( hint(), /^These were single pictures, and they did not draw more.*first time.*built a shader/ );
		scope.stop();
		browser.close();

		await play( like, ( i ) => { browser.cost.pixels = i % 200 >= 100 && i % 200 < 130 ? 12 : 0.5; } ); // an effect of 30 pictures is something else
		assert.doesNotMatch( hint(), /single pictures/ );
		scope.stop();
		browser.close();

	}

} );

// Firefox draws HTML effects over a game by itself. Measured with 32 blurred layers: all frames took 80 to 90 ms. For the game's own fences, a picture was
// ready after 8 to 14 ms, but after 82 to 90 ms if they came behind the effects.

test( 'a picture is not special if the frames around it were just as long', async () => {

	start( { like: 'firefox', ahead: 2, refresh: 6 } );
	browser.cost.pixels = 10;
	browser.play( ( i, gl ) => { const isSeen = i % 40 >= 34; browser.cost.page = isSeen ? 70 : 0; browser.cost.hidden = isSeen ? 0 : 80; browser.busy( 1 ); triangle( gl ); } );
	await browser.run( 9000 );
	const { frames, slowFrames, causes, otherCauses } = scope.report();
	assert.ok( slowFrames > 0.9 * frames && causes.length > 1, says() );
	for ( const { hint } of [ ...causes, ...otherCauses ] ) assert.doesNotMatch( hint, /single pictures/, says() );

} );

test( 'one very heavy picture is the reason, and not the question that waits for it as in all the others', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) {

		start( { like, ahead: 2, lead: 20, refresh: 6 } );
		browser.play( ( i, gl ) => { browser.cost.pixels = i % 60 === 30 ? 120 : 5; gl.getParameter( 0x0C11 ); triangle( gl ); } );
		await browser.run( 800 );
		scope.reset();
		await browser.run( 6000 );
		assert.equal( scope.report().main, 'gpu', `${ like }: ${ says() }` );
		scope.stop();
		browser.close();

	}

} );

// But a question that comes now and then costs what it says.

test( 'a rare question is the reason for its wait, although the GPU is slow', async () => {

	const picture = new Uint8Array( 3840 * 2160 * 4 );

	for ( const like of [ 'chrome', 'firefox' ] ) {

		start( { like, ahead: 3, refresh: 6 } );
		Object.assign( browser.cost, { pixels: 18, trip: 22 } );
		browser.play( ( i, gl ) => { triangle( gl ); if ( i % 40 === 20 ) gl.readPixels( 0, 0, 3840, 2160, 6408, 5121, picture ); } ); // copying a large picture takes time as well
		await browser.run( 800 );
		scope.reset();
		await browser.run( 6000 );
		assert.equal( scope.report().main, 'read', `${ like }: ${ says() }` );
		scope.stop();
		browser.close();

	}

} );

// Below: frames as a browser has recorded them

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

// Recorded in Firefox too: every picture takes 21 ms, and a question only makes its own frame 11 ms longer. But then nothing is left to draw. So two
// pictures are let through at once here as well, and the third one waits for all of them. Without the question, none of these frames would be slow.

test( 'a short question is the reason for the long wait after it', () => {

	const question = frame( { dt: 32, callback: 32, inside: 32, read: 32, readWait: 4.5, busy: 4.5 } ), usual = Array.from( { length: 15 }, () => waits( 21 ) );
	const game = ( first, after ) => summarize( [].concat( ...Array.from( { length: 8 }, () => [ ...usual, first, ...after.map( waits ) ] ) ), 50, 20 ), share = ( r, cause ) => r.causes.find( ( c ) => c.cause === cause )?.share ?? 0;
	const r = game( question, [ 3, 5, 63 ] );
	assert.equal( r.main, 'read' );
	near( share( r, 'read' ), ( 18 + 16 ) / 63, 0.01, 'the question' );
	near( share( r, 'gpu' ), ( 63 - 18 - 16 ) / 63, 0.01, 'the GPU' );

	// If the page has not been faster before, or if it has not asked, the picture was heavy itself.

	for ( const [ first, after ] of [ [ question, [ 21, 21, 63 ] ], [ waits( 32 ), [ 3, 5, 63 ] ] ] ) { const r = game( first, after ); assert.equal( r.main, 'gpu' ); near( share( r, 'gpu' ), 1, 0.01, 'the GPU' ); }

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

// Only Safari stands still after the frame function until the GPU has caught up, and only in WebGPU: for 68 percent of the time in the recordings, in Chrome
// and Firefox for 0. If the page is busy there, that is its own work, for example the layout of a score that changes.

test( 'page layout beside a busy GPU is not waiting for the GPU', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const [ layout, main, gpu ] of [ [ 25, 'gpu', 1 - 30 / 40 ], [ 50, 'outside', 0 ] ] ) {

		start( { like, ahead: 2, refresh: 6 } );
		Object.assign( browser.cost, { pixels: 40, layout } );
		browser.play( ( i, gl ) => { browser.busy( 5 ); triangle( gl ); } );
		await browser.run( 800 );
		scope.reset();
		await browser.run( 4000 );
		assert.equal( scope.report().main, main, `${ like }, layout ${ layout } ms: ${ says() }` );
		near( shareOf( 'gpu' ), gpu, 0.1, `${ like }, layout ${ layout } ms: ${ says() }: GPU` );
		scope.stop();
		browser.close();

	}

} );

// Chrome with a slow GPU: every upload has to wait for room until an older picture is drawn. The page hears of that picture only after the next frame
// function, so it does not see that something older was open. But waiting for a copy never takes four times as long as the copying itself.

test( 'an upload that waits for older pictures is not the reason', () => {

	const play = ( heard ) => {

		const frames = Array.from( { length: 40 }, ( _, k ) => frame( { t: 1000 + 57 * k, dt: 57, callback: 56.6, inside: 56.4, upload: 56.4, uploadWait: 45, gpuCopy: 4.6, waited: 0.4, bytes: 16 << 20, sent: 1056.6 + 57 * k, end: 1056.6 + 57 * k + heard } ) );
		findExtras( frames, 5000 );
		return summarize( frames, 50, 20 );

	};

	const { main, causes } = play( 114 );
	assert.equal( main, 'gpu' );
	near( causes[ 0 ].share, 45.4 / 57, 0.05, 'the GPU' ); // measured: 0.81
	assert.equal( play( 1 ).main, 'upload' ); // a slow computer whose GPU has nothing to do

} );

test( 'a pause between draw calls was the browser only if one of about the same length is proven', () => {

	// In some frames every call was timed: [ length of the pause, how much of it was inside of calls, or null if nothing was timed, more ]

	const make = ( ...list ) => list.map( ( [ pause, inside, more ], i ) => frame( { t: 100 * i, dt: 100, callback: 90, pause, pauses: pause, orders: 9, timed: inside === null ? null : 50, stopped: inside ?? 0, busy: 90, behind: true, ...more } ) );
	const stops = ( ...list ) => { const frames = make( ...list ); findStops( frames ); return frames.map( ( f ) => Number( f.stops.toFixed( 9 ) ) ); };
	assert.deepEqual( stops( [ 30, null ], [ 28, 28 ], [ 60, null ], [ 64, 16 ], [ 45, null ], [ 10, null ], [ 0, 0 ] ), [ 30, 28, 12, 16, 0, 0, 0 ] ); // waiting, what is left of it without 48 ms of work, and two that nobody knows
	assert.deepEqual( stops( [ 30, 30 ], [ 30, null ], [ 30, null ], [ 30, 0 ] ), [ 30, 30, 0, 0 ] ); // the nearest one counts
	assert.deepEqual( stops( [ 0, 25 ], [ 30, null ] ), [ 25, 0 ] ); // before the first draw call
	assert.deepEqual( stops( [ 30, null ], [ 45, null ] ), [ 0, 0 ] ); // nothing is proven
	assert.deepEqual( stops( [ 30, 30, { untimed: 1 } ], [ 30, null ] ), [ 0, 0 ] ); // the game has kept a draw function, so not all were timed

	// Timing very many calls takes long itself: 26 ms for 120,000 were measured. So the page waits less in one of these frames, and more in the next.

	const many = { timed: 120000 };
	assert.deepEqual( stops( [ 29, 29, many ], [ 64, 64, many ], [ 42, null ], [ 100, null ] ), [ 29, 64, 42, 0 ] );
	assert.deepEqual( stops( [ 29, 29, many ], [ 31, 31, many ], [ 42, null ] ), [ 29, 31, 42 ] ); // all of them can be on one side
	assert.deepEqual( stops( [ 29, 0, many ], [ 42, null, { older: 2 } ] ), [ 0, 0 ] ); // it was work
	assert.deepEqual( stops( [ 29, 29, many ], [ 64, 32, many ], [ 42, null ] ), [ 29, 32, 0 ] ); // they do not agree
	assert.deepEqual( stops( [ 29, 29, { timed: 5000 } ], [ 42, null ] ), [ 29, 0 ] ); // timing some thousand calls changes nothing, so this is another kind of pause

	// Measured: 45 ms of JavaScript between the draw calls, and stops of 5 ms. In the second timed frame they were 27 ms long, because the timing itself took 26 ms.

	const stop = stops( [ 45, 0, many ], [ 45, 27.2, { ...many, pauses: 72.2 } ], [ 45, null, { pauses: 49.6 } ] )[ 2 ];
	near( stop, 4.6, 0.01, 'the stop' );

	// Frames from before the time that the report is about

	const [ early, late ] = make( [ 30, 30 ], [ 32, null ] );
	findStops( [ late ], [ early ] );
	assert.equal( late.stops, 32 );

	// Outside the frame function

	const stray = make( [ 30, null, { pauses: 0, strayPauses: 30 } ], [ 30, 0, { pauses: 0, strayPauses: 30, strayStopped: 15 } ] );
	findStops( stray );
	assert.deepEqual( stray.map( ( f ) => [ f.stops, f.strayStops ] ), [ [ 0, 15 ], [ 0, 15 ] ] );

	// What was measured counts more than what follows from the number of open pictures.

	assert.deepEqual( stops( [ 30, null, { older: 2 } ], [ 30, null, { older: 2 } ], [ 30, 0, { older: 2 } ] ), [ 0, 0, 0 ] );

	// Two older pictures were still open when the page had ordered this one, and not fewer than before: the page cannot be the slowest part.

	const open = ( ...list ) => { const frames = list.map( ( [ pause, older ] ) => frame( { dt: 100, callback: 90, pause, pauses: pause, older, busy: 90, behind: true } ) ); findStops( frames ); return frames.map( ( f ) => f.stops ); };
	assert.deepEqual( open( [ 30, 2 ], [ 30, 2 ], [ 70, 1 ] ), [ 30, 30, 0 ] );
	assert.deepEqual( open( [ 30, 1 ], [ 30, 1 ] ), [ 0, 0 ] ); // one can be open although the page is the slowest
	assert.deepEqual( open( [ 0, 4 ], [ 80, 2 ] ), [ 0, 0 ] ); // the GPU has worked off some meanwhile: slow JavaScript
	for ( const name of [ 'waited', 'idle', 'readWait', 'uploadWait' ] ) assert.deepEqual( stops( [ 30, null, { older: 2, [ name ]: 9 } ], [ 60, null, { older: 2, [ name ]: 11 } ] ), [ 30, 0 ], name ); // a page that had time left needed none of it for this

	// It is compared with all that are proven, in whatever order they came.

	const proven = [ 40, 10, 80, 20 ].map( ( pause ) => [ pause, 2 ] );
	assert.deepEqual( [ 5, 9, 14, 22, 28, 45, 57, 70, 99 ].map( ( pause ) => open( ...proven, [ pause, 1 ] ).at( - 1 ) ), [ 0, 9, 0, 22, 0, 45, 0, 70, 99 ] );

	// The page and the GPU both seem to have been busy all the time, over ten frames. Then the page was held back. Not if one of them had time left.

	const together = ( change = () => ( {} ), count = 10 ) => { const frames = Array.from( { length: count }, ( _, i ) => frame( { dt: 100, callback: 60, pause: 30, pauses: 35, strayPauses: 5, held: 35, older: 1, busy: 100, behind: true, waited: 5, ...change( i ) } ) ); findStops( frames ); return [ 'stops', 'strayStops', 'heldStops' ].map( ( name ) => frames.at( - 1 )[ name ] ); };
	assert.deepEqual( together(), [ 35, 5, 35 ] );
	assert.deepEqual( together( undefined, 9 ), [ 0, 0, 0 ] );
	for ( const name of [ 'waited', 'idle', 'readWait', 'uploadWait' ] ) assert.deepEqual( together( ( i ) => ( { waited: 5, [ name ]: i < 6 ? 15 : 5 } ) ), [ 0, 0, 0 ], name ); // 11 of 100 ms on average
	assert.deepEqual( together( ( i ) => ( { behind: i > 2 } ) ), [ 0, 0, 0 ] );
	assert.deepEqual( together( ( i ) => ( { behind: i > 0 } ) ), [ 35, 5, 35 ] );
	assert.deepEqual( together( ( i ) => ( { waited: 0, busy: i > 2 ? 100 : 0 } ) ), [ 0, 0, 0 ] );

	// What is proven is waiting for the GPU, the rest is the page.

	assert.deepEqual( Object.entries( savings( frame( { dt: 100, callback: 90, stops: 80, busy: 90, behind: true, waited: 5 } ) ) ).filter( ( [ , ms ] ) => ms > 0 ), [ [ 'script', 10 ], [ 'outside', 5 ], [ 'gpu', 85 ] ] );

} );
