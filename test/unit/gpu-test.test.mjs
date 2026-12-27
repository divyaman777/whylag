import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';
import { judge } from '../../src/gpu-test.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );

// Runs the test in a game that draws `draws` objects with `vertices` vertices each.

const run = async ( { draws, vertices, cost, options, frame } ) => {

	browser = fakeBrowser( options );
	scope = diagnose();
	Object.assign( browser.cost, cost );
	browser.play( frame || ( ( i, gl ) => { for ( let k = 0; k < draws; k ++ ) gl.drawElements( 4, vertices, 0, 0 ); } ) );
	await browser.run( 1000 );

	let result = null;
	scope.testGpu().then( ( r ) => { result = r; }, ( error ) => { result = error; } );
	for ( let i = 0; i < 400 && result === null; i ++ ) await browser.run( 50 );
	return result;

};

test( 'finds pixels, geometry and draw calls', async () => {

	const cases = {
		pixels: { draws: 10, vertices: 300, cost: { pixels: 4, vertex: 0.001, command: 0.05 } }, // 40 + 3 + 0.5 ms
		geometry: { draws: 10, vertices: 100000, cost: { pixels: 0.3, vertex: 0.00004, command: 0.05 } }, // 3 + 40 + 0.5 ms
		commands: { draws: 4000, vertices: 30, cost: { pixels: 0.0005, vertex: 0.00001, command: 0.01 } } // 2 + 1.2 + 40 ms
	};

	for ( const [ main, setting ] of Object.entries( cases ) ) {

		const r = await run( setting ), { draws, vertices, cost } = setting;
		assert.equal( r.main, main );
		const times = { pixels: draws * cost.pixels, geometry: draws * vertices * cost.vertex, commands: draws * cost.command }, whole = Object.values( times ).reduce( ( a, b ) => a + b );
		const gain = whole - ( main === 'commands' ? 0 : Math.max( 10, whole - times[ main ] ) ) - ( main === 'commands' ? whole - times.commands : 0 ); // the screen shows a new picture every 10 ms
		assert.ok( Math.abs( r.frameMs - whole ) <= 1.5, `${ main }: ${ r.frameMs } ms` );
		assert.ok( Math.abs( r.shares[ main ] - gain / whole ) < 0.05, `${ main }: ${ r.shares[ main ] } instead of ${ gain / whole }` );
		assert.equal( scope.report().gpuTest, r );
		assert.ok( scope.text().includes( r.text ) );
		scope.stop();
		browser.close();

	}

} );

// The page and the GPU work side by side, so a picture takes as long as the slower one. Random games are played again without pixels, without
// geometry and without the cost of draw calls. The answer has to be the one that gains the most, and the gain has to be right.

test( 'the answer is what gains the most when it is taken away, also if the page itself is busy', async () => {

	let seed = Number( process.env.SEED ) || 5;
	const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647, some = ( most ) => random() < 0.4 ? 0 : most * random(), failures = [];
	let games = 0;

	for ( let round = 0; round < ( Number( process.env.MIXES ) || 60 ); round ++ ) {

		const mix = { before: some( 35 ), after: some( 35 ), pixels: some( 50 ), geometry: some( 50 ), commands: some( 50 ) }, draws = 10, refresh = 5 + 12 * random();
		const options = { refresh, ahead: 1 + Math.floor( 3 * random() ), like: [ 'chrome', 'firefox', 'safari' ][ Math.floor( 3 * random() ) ] };
		const takes = ( m ) => Math.max( refresh, m.before + m.after, m.pixels + m.geometry + m.commands ), whole = takes( mix );
		if ( whole < 25 ) continue;
		games ++;

		const r = await run( { options, cost: { pixels: mix.pixels / draws, vertex: mix.geometry / draws / 1000, command: mix.commands / draws }, frame: ( i, gl ) => {

			browser.busy( mix.before );
			for ( let k = 0; k < draws; k ++ ) gl.drawElements( 4, 1000, 0, 0 );
			browser.busy( mix.after );

		} } );

		const real = { pixels: whole - takes( { ...mix, pixels: 0 } ), geometry: whole - takes( { ...mix, geometry: 0 } ), commands: whole - takes( { ...mix, commands: 0 } ) };

		// If the page needs longer than what is left for the GPU in the last step, nobody can see how long the GPU works meanwhile. The test
		// assumes the middle, so geometry and draw calls can be wrong by half of the page's time.

		const page = mix.before + mix.after, unseen = r.main !== 'pixels' && mix.commands < page ? page / 2 : 0;
		const gain = Math.max( ...Object.values( real ) ), limit = Math.max( 0.15 * whole + 2, unseen ), wrong = [];

		if ( r.main === null ? gain > limit : real[ r.main ] < gain - limit ) wrong.push( `said ${ r.main }` );
		if ( Math.abs( r.frameMs - whole ) > limit ) wrong.push( `${ r.frameMs.toFixed( 1 ) } ms` );
		if ( r.main !== null && Math.abs( Math.min( r.shares[ r.main ] * whole, whole - refresh ) - real[ r.main ] ) > limit ) wrong.push( `share ${ r.shares[ r.main ].toFixed( 2 ) }` );
		if ( wrong.length > 0 ) failures.push( `${ whole.toFixed( 1 ) } ms, ${ wrong.join( ', ' ) }, gains ${ Object.entries( real ).map( ( [ name, ms ] ) => `${ name } ${ ms.toFixed( 1 ) }` ).join( ', ' ) } | ${ JSON.stringify( { ...mix, ...options }, ( key, x ) => typeof x === 'number' ? + x.toFixed( 1 ) : x ) }` );
		scope.stop();
		browser.close();

	}

	assert.ok( games > 20 );
	assert.deepEqual( failures, [], `${ failures.length } of ${ games } games` );

} );

test( 'finds out whether new data or the draw calls take long, by leaving out all draw calls', async () => {

	// 64 MiB in every frame, copied by the GPU or by the graphics process, and 1000 draw calls. Nobody sees how fast the screen is meanwhile.

	const data = new Uint8Array( 64 << 20 );

	for ( const [ like, cost, main, share ] of [
		[ 'chrome', { mibGpu: 0.5, command: 0.004 }, 'other', 32 / 36 ], // 32 + 4 ms
		[ 'chrome', { mibGpu: 0.1, command: 0.03 }, 'commands', 30 / 36.4 ], // 6.4 + 30 ms
		[ 'firefox', { mib: 0.05, again: 10, command: 0.004 }, 'other', 28 / 32 ] // 3.2 ms for the page, then 32 ms, and the GPU draws for 4 ms meanwhile
	] ) {

		const r = await run( { options: { like }, cost, frame: ( i, gl ) => { gl.bufferData( 0, data ); for ( let k = 0; k < 1000; k ++ ) gl.drawArrays( 4, 0, 300 ); } } );
		assert.equal( r.main, main, `${ like } ${ JSON.stringify( cost ) }: ${ r.text }` );
		assert.ok( Math.abs( r.shares[ main ] - share ) < 0.08, `${ like }: ${ r.shares[ main ] } instead of ${ share }` );
		assert.match( r.text, main === 'other' ? /Even without any draw call, a picture takes \d+ ms\. What is left: 64\.0 MiB of new data per frame\. Upload less/ : /What is left: 1,000 draw calls per frame\. Merge objects/ );
		assert.ok( r.withoutDrawsMs < r.frameMs + 1 );
		scope.stop();
		browser.close();

	}

} );

test( 'finds geometry that is drawn through an extension', async () => {

	const counts = new Int32Array( 40 ).fill( 25000 ), offsets = new Int32Array( 40 ), before = counts.slice();
	const frame = ( i, gl ) => gl.getExtension( 'WEBGL_multi_draw' ).multiDrawElementsWEBGL( 4, counts, 10, 0x1405, offsets, 10, 30 );
	const r = await run( { cost: { pixels: 0.05, vertex: 0.00005, command: 0.05 }, frame } ); // 1.5 + 37.5 + 1.5 ms
	assert.equal( r.main, 'geometry' );
	assert.ok( Math.abs( r.shares.geometry - 30.5 / 40.5 ) < 0.08, `${ r.shares.geometry }` );
	assert.deepEqual( counts, before );

} );

test( 'finds the reason for a wait inside a question', async () => {

	const r = await run( { cost: { pixels: 30 }, frame: ( i, gl ) => { browser.busy( 25 ); gl.drawArrays( 4, 0, 3 ); gl.readPixels(); } } );
	assert.equal( r.main, 'pixels' );
	assert.ok( Math.abs( r.shares.pixels - 30 / 55 ) < 0.05, `${ r.shares.pixels }` );
	assert.match( r.text, /After that, something other than the GPU is the limit, at 2[5-7] ms/ );

} );

test( 'says so if the GPU is not the limit', async () => {

	const r = await run( { cost: { pixels: 5 }, frame: ( i, gl ) => { gl.drawArrays( 4, 0, 3 ); browser.busy( 40 ); } } );
	assert.equal( r.main, null );
	assert.match( r.text, /not what limits this game/ );

} );

test( 'works in WebGL 1, where nobody knows when the GPU has finished', async () => {

	const r = await run( { draws: 1, vertices: 3, cost: { pixels: 45 }, options: { webgl1: true } } );
	assert.equal( r.main, 'pixels' );
	scope.stop();
	browser.close();

	// Many draw calls or slow JavaScript: it says that it does not know.

	const unknown = await run( { draws: 2000, vertices: 3, cost: { command: 0.02 }, options: { webgl1: true } } );
	assert.equal( unknown.main, null );
	assert.match( unknown.text, /WebGL 1 does not tell whether it is the 2,000 draw calls per frame, or something other than the GPU/ );

} );

test( 'the game keeps its own scissor, sees its own values, and gets everything back', async () => {

	const seen = new Set();
	const r = await run( { cost: { pixels: 30 }, frame: ( i, gl ) => {

		gl.enable( gl.SCISSOR_TEST );
		gl.scissor( 10, 20, 300, 400 );
		gl.drawArrays( 4, 0, 3 );
		seen.add( [ gl.isEnabled( gl.SCISSOR_TEST ), ...gl.getParameter( gl.SCISSOR_BOX ) ].join() );
		if ( i % 2 === 0 ) gl.disable( gl.SCISSOR_TEST );
		seen.add( gl.isEnabled( gl.SCISSOR_TEST ) );
		gl.scissor( 0, 0, 1280, 720 );
		gl.drawArrays( 4, 0, 3 );

	} } );

	assert.equal( r.main, 'pixels' );
	assert.deepEqual( [ ...seen ].sort(), [ false, 'true,10,20,300,400', true ].sort() );
	await browser.run( 200 );
	assert.deepEqual( browser.context.box, [ 0, 0, 1280, 720 ] );
	const native = Object.getOwnPropertyDescriptor( WebGL2RenderingContext.prototype, 'scissor' ).value;
	scope.stop();
	assert.equal( WebGL2RenderingContext.prototype.scissor, native ); // the test took its own changes back at its end already

} );

test( 'recorded vertices stay complete', async () => {

	const r = await run( { cost: { vertex: 0.0004 }, frame: ( i, gl ) => { gl.beginTransformFeedback( 0 ); gl.drawArrays( 0, 0, 100000 ); gl.endTransformFeedback(); } } );
	assert.ok( browser.calls.filter( ( [ name ] ) => name === 'draw' ).every( ( [ , vertices ] ) => vertices === 100000 ) );
	assert.equal( r.main, 'commands' ); // nothing got faster

} );

test( 'its frames are not part of the recording, and a second call waits for the first', async () => {

	browser = fakeBrowser();
	scope = diagnose();
	browser.cost.pixels = 45;
	browser.play( ( i, gl ) => gl.drawArrays( 4, 0, 3 ) );
	await browser.run( 1000 );
	const before = scope.report().frames, first = scope.testGpu();
	assert.equal( scope.testGpu(), first );
	let done = false;
	first.then( () => { done = true; } );
	while ( done === false ) await browser.run( 50 );
	assert.ok( scope.report().frames - before <= 3 );
	await browser.run( 1000 );
	assert.ok( scope.report().frames - before > 15 );
	assert.equal( scope.report().usualFrameMs, 45 );

} );

test( 'fails with a clear message if nothing is drawn, and after stop()', async () => {

	assert.match( String( await run( { cost: {}, frame: () => {} } ) ), /hardly anything was drawn/ );
	scope.stop();
	await assert.rejects( scope.testGpu(), /has been stopped/ );

} );

test( 'judge: numbers that are not perfect', () => {

	const base = { draws: 1000, vertices: 5000, bytes: 0, gpuMs: [ 30, 32, 33 ], withoutGpuMs: 2, limited: true };
	assert.deepEqual( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).shares, { pixels: 0, geometry: 0, commands: 0, other: null } );
	assert.equal( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).main, null );
	const slower = judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33 } ); // less work, but slower by chance
	assert.deepEqual( slower.shares, { pixels: 0, geometry: 0, commands: 28 / 30, other: null } );
	assert.match( slower.text, /1,000 draw calls per frame/ );
	assert.match( judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33, bytes: 12 << 20 } ).text, /1,000 draw calls and 12\.0 MiB of new data per frame/ );

} );

test( 'judge: says what the test could not leave out', () => {

	// Geometry inside render bundles or indirect draws

	const base = { draws: 20, vertices: 5e6, bytes: 0, sealed: 20, gpuMs: [ 50, 48, 48 ], withoutGpuMs: 2, limited: true }, sealed = judge( { ...base, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 } );
	assert.equal( sealed.main, 'geometry or commands' );
	assert.deepEqual( sealed.shares, { pixels: 0.04, geometry: null, commands: null, other: null } );
	assert.match( sealed.text, /cannot tell .* apart.*5,000,000 vertices and 20 draw calls/ );
	assert.equal( judge( { ...base, frameMs: 50, withoutPixelsMs: 10, oneTriangleMs: 10, gpuMs: [ 50, 10, 10 ] } ).main, 'pixels' );
	assert.equal( judge( { ...base, frameMs: 50, withoutPixelsMs: 30, oneTriangleMs: 30, gpuMs: [ 50, 1, 1 ], withoutGpuMs: 30, limited: false } ).main, 'pixels' );
	assert.equal( judge( { ...base, draws: 0, sealed: 0, vertices: 0, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 } ).main, 'geometry or commands' ); // the draw calls were not seen

	// With a step without any draw call, what is left is known, also with render bundles.

	const data = { ...base, bytes: 64 << 20, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48, withoutDrawsMs: 40, gpuMs: [ 50, 48, 48, 40 ] };
	assert.equal( judge( data ).main, 'other' );
	assert.deepEqual( judge( data ).shares, { pixels: 0.04, geometry: null, commands: null, other: 0.8 } );
	assert.equal( judge( { ...data, sealed: 0, withoutDrawsMs: 10, gpuMs: [ 50, 48, 48, 10 ] } ).main, 'commands' );
	assert.match( judge( { ...data, bytes: 0, dispatches: 3 } ).text, /What is left: 3 calls of compute shaders per frame\. Make the compute shaders cheaper\.$/ );
	assert.match( judge( { ...data, dispatches: 3 } ).text, /What is left: 3 calls of compute shaders and 64\.0 MiB of new data per frame\. Make the compute shaders cheaper\. Upload less/ );

	// Compute shaders

	assert.match( judge( { ...base, sealed: 0, dispatches: 14, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 } ).text, /20 draw calls and 14 calls of compute shaders per frame/ );

} );

test( 'stop() during the test gives the picture back at once', async () => {

	browser = fakeBrowser();
	scope = diagnose();
	browser.cost.pixels = 5;
	browser.play( ( i, gl ) => { gl.scissor( 1, 2, 30, 40 ); gl.drawArrays( 4, 0, 300 ); } );
	await browser.run( 1000 );
	const P = WebGL2RenderingContext.prototype, native = browser.context.constructor.prototype;
	let error = null;
	scope.testGpu().catch( ( e ) => { error = e; } );
	for ( let i = 0; i < 100 && browser.context.on === false; i ++ ) await browser.run( 20 );
	assert.equal( browser.context.on, true ); // only one pixel is drawn now
	scope.stop();
	assert.equal( browser.context.on, false );
	assert.deepEqual( browser.context.box, [ 1, 2, 30, 40 ] );
	browser.calls.length = 0;
	await browser.run( 500 );
	assert.ok( browser.calls.every( ( [ name, vertices ] ) => name !== 'draw' || vertices === 300 ) );
	assert.match( String( error ), /has been stopped/ );
	assert.equal( P, native );
	assert.deepEqual( browser.errors, [] );

} );

// What a frame looks like for the browser in each step. The test runs in the middle of a game, which must not notice anything.

const steps = async ( frame, options ) => {

	browser = fakeBrowser( options );
	scope = diagnose();
	browser.cost.pixels = 5;
	browser.play( frame );
	await browser.run( 1000 );
	let done = false;
	scope.testGpu( { rounds: 1, seconds: 0.2 } ).then( () => { done = true; } );
	const seen = new Set();
	while ( done === false ) { browser.calls.length = 0; await browser.run( 20 ); for ( const call of browser.calls ) if ( call[ 0 ] === 'draw' ) seen.add( JSON.stringify( call ) ); }
	browser.calls.length = 0;
	await browser.run( 100 );
	return { during: [ ...seen ], after: [ ...new Set( browser.calls.map( ( call ) => JSON.stringify( call ) ) ) ] };

};

test( 'WebGL: one pixel, then one triangle and one copy per draw call, then everything as before', async () => {

	const whole = ( list, box ) => list.map( ( [ vertices, copies ] ) => JSON.stringify( [ 'draw', vertices, copies, box ] ) ), pixel = [ 0, 0, 1, 1 ];
	const draws = {
		drawArrays: [ [ 4, 0, 300 ], [ 300, 1 ], [ 3, 1 ] ],
		drawElements: [ [ 1, 2, 0, 0 ], [ 2, 1 ], [ 2, 1 ] ], // a line stays a line
		drawArraysInstanced: [ [ 4, 0, 6, 50 ], [ 300, 50 ], [ 3, 1 ] ],
		drawElementsInstanced: [ [ 4, 3, 0, 0, 20 ], [ 60, 20 ], [ 3, 1 ] ]
	};

	for ( const [ name, [ args, full, short ] ] of Object.entries( draws ) ) for ( const own of [ null, [ 5, 6, 70, 80 ] ] ) {

		const given = [ ...args ];
		const { during, after } = await steps( ( i, gl ) => { if ( own !== null ) { gl.enable( gl.SCISSOR_TEST ); gl.scissor( ...own ); } gl[ name ]( ...args ); if ( own !== null ) gl.disable( gl.SCISSOR_TEST ); } );
		assert.deepEqual( during.sort(), [ ...whole( [ full ], own ), ...whole( [ full ], pixel ), ...whole( [ short ], pixel ) ].filter( ( x, i, all ) => all.indexOf( x ) === i ).sort(), name );
		assert.deepEqual( after, whole( [ full ], own ), name );
		assert.deepEqual( args, given );
		assert.equal( browser.context.on, false );
		assert.deepEqual( browser.context.box, own ?? [ 0, 0, 1280, 720 ] );
		assert.deepEqual( browser.errors, [] );
		scope.stop();
		browser.close();

	}

} );

test( 'WebGL: many objects with copies in one call', async () => {

	const counts = Int32Array.of( 99, 30, 2, 60 ), copies = Int32Array.of( 99, 99, 5, 1, 7 ), before = [ counts.slice(), copies.slice() ];
	const { during, after } = await steps( ( i, gl ) => gl.getExtension( 'WEBGL_multi_draw' ).multiDrawArraysInstancedWEBGL( 4, counts, 0, counts, 1, copies, 2, 3 ) );
	const all = ( list, box ) => list.map( ( [ vertices, n ] ) => JSON.stringify( [ 'draw', vertices, n, box ] ) );
	const full = [ [ 150, 5 ], [ 2, 1 ], [ 420, 7 ] ], short = [ [ 3, 1 ], [ 2, 1 ] ];
	assert.deepEqual( during.sort(), [ ...all( full, null ), ...all( full, [ 0, 0, 1, 1 ] ), ...all( [ short[ 0 ] ], [ 0, 0, 1, 1 ] ) ].sort() );
	assert.deepEqual( after.sort(), all( full, null ).sort() );
	assert.deepEqual( [ counts, copies ], before );

} );

test( 'WebGL: the game sees its own values meanwhile, and all others are answered by the browser', async () => {

	const seen = new Set();
	await steps( ( i, gl ) => {

		gl.scissor( 1, 2, 3, 4 );
		if ( i % 2 === 0 ) gl.enable( gl.SCISSOR_TEST ); else gl.disable( gl.SCISSOR_TEST );
		gl.drawArrays( 4, 0, 30 );
		seen.add( JSON.stringify( [ i % 2, gl.isEnabled( gl.SCISSOR_TEST ), gl.getParameter( gl.SCISSOR_TEST ), [ ...gl.getParameter( gl.SCISSOR_BOX ) ], gl.isEnabled( 0x0B71 ), gl.getParameter( gl.RENDERER ) ] ) );
		gl.enable( 0x0B71 );

	} );
	assert.deepEqual( [ ...seen ].sort(), [ '[0,true,true,[1,2,3,4],false,"Fake GPU 1"]', '[1,false,false,[1,2,3,4],false,"Fake GPU 1"]' ] );

} );

test( 'WebGL: without draw calls, one of them stays, and its lists get short', async () => {

	const data = new Uint8Array( 64 << 20 ), counts = Int32Array.of( 300, 400, 500 ), offsets = new Int32Array( 3 ), counted = [];
	const r = await run( { cost: { mibGpu: 0.6, command: 0.01 }, frame: ( i, gl ) => {

		counted.push( browser.calls.filter( ( [ name ] ) => name === 'draw' ).length );
		browser.calls.length = 0;
		gl.bufferData( 0, data );
		for ( let k = 0; k < 5; k ++ ) gl.getExtension( 'WEBGL_multi_draw' ).multiDrawElementsWEBGL( 4, counts, 0, 0x1405, offsets, 0, 3 );

	} } );
	assert.equal( r.main, 'other' );
	await browser.run( 200 );
	assert.deepEqual( [ ...new Set( counted.slice( 1 ) ) ].sort( ( a, b ) => a - b ), [ 1, 15 ] );
	assert.equal( counted.at( - 1 ), 15 ); // everything as before
	assert.deepEqual( counts, Int32Array.of( 300, 400, 500 ) );

} );

test( 'WebGPU: the same, and finds pixels and geometry', async () => {

	const frame = ( own ) => () => {

		const { device } = browser, encoder = device.createCommandEncoder(), pass = encoder.beginRenderPass( {} );
		if ( own !== null ) pass.setScissorRect( ...own );
		pass.draw( 300, 4 );
		pass.drawIndexed( 600 );
		pass.end();
		device.queue.submit( [ encoder.finish() ] );

	};

	const all = ( list, box ) => list.map( ( [ vertices, copies ] ) => JSON.stringify( [ 'draw', vertices, copies, box ] ) ), full = [ [ 300, 4 ], [ 600, 1 ] ], pixel = [ 0, 0, 1, 1 ];

	for ( const own of [ null, [ 5, 6, 70, 80 ] ] ) {

		const { during, after } = await steps( frame( own ) );
		assert.deepEqual( during.sort(), [ ...all( full, own ), ...all( full, pixel ), ...all( [ [ 3, 1 ] ], pixel ) ].sort() );
		assert.deepEqual( after.sort(), all( full, own ).sort() );
		scope.stop();
		browser.close();

	}

	for ( const [ main, cost ] of [ [ 'pixels', { pixels: 20, vertex: 0.002, command: 0.1 } ], [ 'geometry', { pixels: 1, vertex: 0.02, command: 0.1 } ] ] ) {

		const r = await run( { cost, frame: frame( null ) } );
		assert.equal( r.main, main );
		scope.stop();
		browser.close();

	}

} );

test( 'takes as long as it was told, and longer in a slow game', async () => {

	const time = async ( options, pixels ) => {

		browser = fakeBrowser();
		scope = diagnose();
		browser.cost.pixels = pixels;
		browser.play( ( i, gl ) => gl.drawArrays( 4, 0, 3 ) );
		await browser.run( 1000 );
		const from = browser.time;
		let done = false;
		scope.testGpu( options ).then( () => { done = true; } );
		while ( done === false ) await browser.run( 10 );
		const ms = browser.time - from;
		scope.stop();
		browser.close();
		return ms;

	};

	// Three steps, each about 0.1 s to get started

	const short = await time( { rounds: 1, seconds: 0.3 }, 1 ), usual = await time( undefined, 1 ), slow = await time( { rounds: 1, seconds: 0.3 }, 200 );
	assert.ok( short > 1200 && short < 1600, `${ short }` );
	assert.ok( usual > 3600 && usual < 4400, `${ usual }` );
	assert.ok( slow > 3000 && slow < 5000, `${ slow }` ); // at least 8 pictures in the first step

} );
