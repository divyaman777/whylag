import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';
import { doubt, judge } from '../../src/gpu-test.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );

const near = ( value, expected, tolerance, what ) => assert.ok( Math.abs( value - expected ) <= tolerance, `${ what }: ${ value.toFixed( 2 ) } instead of ${ expected.toFixed( 2 ) }` );

const glass = { names: 'glass', style: { backdropFilter: 'blur( 10px )' }, ms: 10 }; // an HTML element over the game

// Runs the test in a game that draws `draws` objects with `vertices` vertices each.

const run = async ( { draws, vertices, cost, options, frame, elements = [] } ) => {

	browser = fakeBrowser( options );
	for ( const element of elements ) browser.addElement( element );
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
		const gain = whole - Math.max( 10, whole - times[ main ] ); // the screen shows a new picture every 10 ms
		assert.ok( Math.abs( r.frameMs - whole ) <= 1.5, `${ main }: ${ r.frameMs } ms` );
		assert.ok( Math.abs( r.shares[ main ] - gain / whole ) < 0.05, `${ main }: ${ r.shares[ main ] } instead of ${ gain / whole }` );
		assert.equal( scope.report().gpuTest, r );
		assert.deepEqual( judge( JSON.parse( JSON.stringify( r.measured ) ) ), ( ( { measured, ...answer } ) => answer )( r ) ); // eslint-disable-line no-unused-vars -- the command makes the answer again from these numbers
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
	let games = 0, loose = 0;

	for ( let round = 0; round < ( Number( process.env.MIXES ) || 60 ); round ++ ) {

		const mix = { before: some( 35 ), after: some( 35 ), pixels: some( 50 ), geometry: some( 50 ), commands: some( 50 ), other: round % 3 === 0 ? some( 40 ) : 0 }, draws = 10, refresh = 5 + 12 * random();
		if ( mix.other > 0 && games % 2 === 0 ) mix.commands = 0;
		mix.effects = round % 4 === 1 ? 40 * random() : 0;
		const isSeen = round % 8 !== 3 && round % 8 !== 5; // or no fence of the game waits for what the browser does with the picture. It only makes the next frame come later
		const options = { refresh, ahead: mix.other > 0 ? 2 : 1 + Math.floor( 3 * random() ), like: [ 'chrome', 'firefox', 'safari' ][ Math.floor( 3 * random() ) ] };
		const takes = ( m ) => { const shows = m.other + m.effects; return Math.max( refresh, m.before + m.after + ( isSeen ? 0 : shows ), m.pixels + m.geometry + m.commands + ( isSeen ? shows : 0 ) ); }, whole = takes( mix );
		if ( whole < 25 ) continue;
		games ++;

		const r = await run( { options, cost: { pixels: mix.pixels / draws, vertex: mix.geometry / draws / 1000, command: mix.commands / draws, [ isSeen ? 'page' : 'hidden' ]: mix.other }, elements: mix.effects > 0 ? [ { ...glass, ms: mix.effects, isSeen } ] : [], frame: ( i, gl ) => {

			browser.busy( mix.before );
			for ( let k = 0; k < draws; k ++ ) gl.drawElements( 4, 1000, 0, 0 );
			browser.busy( mix.after );

		} } );

		const real = { pixels: whole - takes( { ...mix, pixels: 0 } ), geometry: whole - takes( { ...mix, geometry: 0 } ), commands: whole - takes( { ...mix, commands: 0 } ), compositing: whole - takes( { ...mix, other: 0 } ), effects: whole - takes( { ...mix, effects: 0 } ) };

		// If the GPU finishes a picture while the page is busy, nobody can see when. The test assumes the middle, so geometry and draw calls can be wrong
		// by half of the page's time, one too high and the other too low. And what the browser does with the picture comes after everything the test can
		// ask for.

		const page = mix.before + mix.after, isHidden = ( m ) => ( m.before + m.pixels + m.geometry + m.commands + ( isSeen ? m.other + m.effects : 0 ) ) % takes( m ) < page;
		const unseen = r.main !== 'pixels' && isHidden( { ...mix, pixels: 0, geometry: 0 } ) || isSeen === false && isHidden( mix ) ? page / 2 + mix.other : 0;
		if ( unseen > 0.15 * whole + 2 ) loose ++;
		const gain = Math.max( ...Object.values( real ) ), limit = Math.max( 0.15 * whole + 2, unseen ), wrong = [];

		if ( r.main === null ? gain > limit : real[ r.main ] < gain - Math.max( limit, 2 * unseen ) ) wrong.push( `said ${ r.main }` );
		if ( Math.abs( r.frameMs - whole ) > limit ) wrong.push( `${ r.frameMs.toFixed( 1 ) } ms` );
		if ( r.main !== null && Math.abs( Math.min( r.shares[ r.main ] * whole, whole - refresh ) - real[ r.main ] ) > Math.max( 0.2 * whole, limit ) ) wrong.push( `share ${ r.shares[ r.main ].toFixed( 2 ) }` );
		if ( wrong.length > 0 ) failures.push( `${ whole.toFixed( 1 ) } ms, ${ wrong.join( ', ' ) }, gains ${ Object.entries( real ).map( ( [ name, ms ] ) => `${ name } ${ ms.toFixed( 1 ) }` ).join( ', ' ) } | ${ JSON.stringify( { ...mix, ...options }, ( key, x ) => typeof x === 'number' ? + x.toFixed( 1 ) : x ) }` );
		scope.stop();
		browser.close();

	}

	if ( process.env.SEED ) console.log( `${ games } games, ${ loose } with a larger limit` );
	assert.ok( games - loose > 20, `${ games } games, but nobody can know the answer in ${ loose } of them` );
	assert.deepEqual( failures, [], `${ failures.length } of ${ games } games` );

} );

test( 'finds out whether new data or the draw calls take long, by leaving out all draw calls', async () => {

	// 64 MiB in every frame, copied by the GPU or by the graphics process, and 1000 draw calls. Nobody sees how fast the screen is meanwhile.

	const data = new Uint8Array( 64 << 20 );

	for ( const [ like, cost, main, share ] of [
		[ 'chrome', { mibGpu: 0.5, command: 0.004 }, 'other', 32 / 36 ], // 32 + 4 ms
		[ 'chrome', { mibGpu: 0.1, command: 0.03 }, 'commands', 26.4 / 36.4 ], // 6.4 + 30 ms, and the screen shows a new picture every 10 ms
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

// The screen or the game itself sets the pace here. Then nothing gets faster if the GPU has less to do.

test( 'does not send anybody to work on draw calls while the page and the GPU wait for the next picture', async () => {

	for ( const [ what, refresh, work, command, text ] of [

		[ 'a game that runs at 60 pictures per second', 1000 / 60, 2, 0.035, /60 pictures per second/ ],
		[ 'the same with a GPU that nearly needs all of the time', 1000 / 60, 2, 0.075, /60 pictures per second/ ],
		[ 'a screen or a game with 30 pictures per second', 1000 / 30, 2, 0.06, /not what limits this game/ ]

	] ) {

		const r = await run( { cost: { command, pixels: 0.0001 }, options: { refresh, ahead: 2 }, frame: ( i, gl ) => { browser.busy( work ); for ( let k = 0; k < 200; k ++ ) gl.drawElements( 4, 30, 0, 0 ); } } );
		assert.equal( r.main, null, `${ what }: ${ r.text }` );
		assert.match( r.text, text );
		near( r.frameMs, refresh, 0.5, 'frame' );
		scope.stop();
		browser.close();

	}

} );

test( 'works in WebGL 1, where nobody knows when the GPU has finished', async () => {

	const r = await run( { draws: 1, vertices: 3, cost: { pixels: 45 }, options: { webgl1: true } } );
	assert.equal( r.main, 'pixels' );
	scope.stop();
	browser.close();

	// Many draw calls: the pictures come faster without them.

	const many = await run( { draws: 2000, vertices: 3, cost: { command: 0.02 }, options: { webgl1: true } } );
	assert.equal( many.main, 'commands' );
	near( many.shares.commands, 0.75, 0.02, 'draw calls' ); // 40 ms, and then the screen: 10 ms
	assert.match( many.text, /What is left: 2,000 draw calls per frame\. Merge objects/ );
	scope.stop();
	browser.close();

	// New data for the GPU: it says that it does not know.

	const data = new Uint8Array( 64 << 20 ), unknown = await run( { options: { webgl1: true }, cost: { mibGpu: 0.6 }, frame: ( i, gl ) => { gl.bufferData( 0, data ); gl.drawArrays( 4, 0, 3 ); } } );
	assert.equal( unknown.main, null );
	assert.match( unknown.text, /None of these alone makes a noticeable difference\. WebGL 1 does not tell whether it is the 64\.0 MiB of new data per frame, or something other than the GPU\.$/ );
	scope.stop();
	browser.close();

	// Slow JavaScript: the page was busy all the time.

	const script = await run( { options: { webgl1: true }, cost: {}, frame: ( i, gl ) => { browser.busy( 40 ); gl.drawArrays( 4, 0, 3 ); } } );
	assert.equal( script.main, null );
	assert.match( script.text, /So the GPU is not what limits this game right now\.$/ );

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
	assert.equal( r.main, 'other' ); // nothing got faster
	assert.match( r.text, /Even without the other draw calls, a picture takes 40 ms\. What is left: 1 draw calls that record vertices \(transform feedback\) per frame\.$/ );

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

// Glass menus over the game: with every new picture the browser has to draw them again, also if the game itself draws only one triangle. Measured with
// 32 blurred layers over a scene of 8 ms: 55 ms in Chrome, 82 ms in Firefox. The fences of the game are often finished before the browser begins.


const light = { draws: 700, vertices: 300, cost: { pixels: 0.005, vertex: 0.000005, command: 0.004 } }; // the game: 3.5 + 1 + 2.8 ms

test( 'finds the HTML effects of the page by switching them off, also if no fence can see them', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const isSeen of [ true, false ] ) for ( const isBusy of [ false, true ] ) for ( const webgl1 of [ false, true ] ) {

		const r = await run( { ...light, options: { like, webgl1 }, elements: Array( 4 ).fill( { ...glass, isSeen, isBusy } ) } ), what = `${ like } ${ isSeen } ${ isBusy } ${ webgl1 }: ${ r.text }`;
		assert.equal( r.main, 'effects', what );
		near( r.withoutEffectsMs, 10, 0.5, `${ what } without effects` ); // the screen
		near( r.shares.effects, 1 - 10 / r.frameMs, 0.02, `${ what } effects` );
		assert.ok( r.frameMs > 39 && Object.entries( r.shares ).every( ( [ name, x ] ) => name === 'effects' || x === null || x < 0.25 ), what );
		assert.match( r.text, /^GPU test: a picture takes 4\d ms, 10 ms without HTML effects, .* The HTML effects of the page cost the most: without them, a picture takes 10 ms\. .*: 4 × div\.glass \(backdrop-filter\)\.$/ );
		assert.ok( browser.elements.every( ( e ) => e.hasEffect() && e.animations.length === 0 ), 'they are on again' );
		scope.stop();
		browser.close();

	}

} );

test( 'says which effects nobody can see', async () => {

	const panel = { ...glass, box: [ 100, 100, 300, 200 ] }, cover = { style: { backgroundColor: 'rgb(1, 2, 3)' } }, film = { tag: 'canvas', alpha: () => browser.hasPicture() ? 255 : 0 }, confetti = { tag: 'canvas', alpha: 0 }, all = 'div.glass (backdrop-filter)';

	for ( const [ elements, words ] of [
		[ [ { ...panel, ms: 40 }, cover ], ` They are covered by other elements, so nobody sees them. Hide them with visibility: hidden while they are covered: ${ all }.` ],
		[ [ { ...panel, ms: 40 }, film ], ` They are probably covered by other elements, so nobody sees them. Hide them with visibility: hidden while they are covered: ${ all }.` ],
		[ [ { ...panel, ms: 40 }, confetti ], ` Remove them, or make them much smaller: ${ all }.` ],
		[ [ { ...panel, ms: 20 }, film, { ...glass, names: 'hud', ms: 20 } ], ` Remove them, or make them much smaller: div.hud (backdrop-filter), ${ all }. Some are probably covered by other elements, so nobody sees them. Hide these with visibility: hidden while they are covered: ${ all }.` ]
	] ) {

		const r = await run( { ...light, elements } );
		assert.equal( r.main, 'effects' );
		assert.ok( r.text.includes( `again for every new picture of the game.${ words }` ), r.text );
		assert.deepEqual( judge( JSON.parse( JSON.stringify( r.measured ) ) ).text, r.text );
		scope.stop();
		browser.close();

	}

	// Without the blur, the panel itself still has to be drawn. So the test does what the text recommends: it hides those that nobody sees, and no others.

	const own = { ...light, elements: [ { ...panel, ms: 10, own: 20 }, film ] }, hidden = await run( own );
	assert.equal( hidden.main, 'effects', hidden.text );
	near( hidden.withoutEffectsMs, 10, 0.5, 'without the covered panel' );
	assert.equal( browser.elements[ 0 ].look().visibility, 'visible', 'it is there again' );
	scope.stop();
	browser.close();

	const seen = await run( { ...own, elements: [ own.elements[ 0 ] ] } );
	near( seen.withoutEffectsMs, 27, 2, 'an effect that can be seen stays, only without the blur' );
	scope.stop();
	browser.close();

	// Also if something else costs more

	const pixels = await run( { draws: 10, vertices: 300, cost: { pixels: 3 }, elements: [ panel, film ] } );
	assert.equal( pixels.main, 'pixels' );
	assert.ok( pixels.text.endsWith( ` The HTML effects of the page cost 10 ms as well. They are probably covered by other elements, so nobody sees them. Hide them with visibility: hidden while they are covered: ${ all }.` ), pixels.text );

} );

test( 'names the effects that cannot be switched off', async () => {

	const r = await run( { ...light, elements: [ { ...glass, names: 'hud', isImportant: true, ms: 40 }, { ...glass, ms: 1 } ] } );
	assert.equal( r.main, 'compositing', r.text );
	near( r.withoutPictureMs, 10, 0.5, r.text );
	assert.match( r.text, /These HTML effects could not be switched off for the test, so try it without them: div\.hud \(backdrop-filter\)\./ );

} );

test( 'says if it cannot see the HTML of the page', async () => {

	for ( const [ options, words ] of [ [ { worker: true }, /A worker cannot see the HTML effects of the page/ ], [ { embedded: true }, /cannot see the HTML effects of the page around the game/ ], [ {}, /to put the picture on the page\. Make the canvas smaller/ ] ] ) {

		const r = await run( { ...light, cost: { ...light.cost, page: 40 }, options } );
		assert.equal( r.main, 'compositing', r.text );
		assert.match( r.text, words );
		scope.stop();
		browser.close();

	}

} );

test( 'effects are only named as the reason if they are', async () => {

	const pixels = await run( { draws: 10, vertices: 300, cost: { pixels: 3 }, elements: [ glass ] } ); // 30 + 10 ms
	assert.equal( pixels.main, 'pixels' );
	near( pixels.shares.effects, 0.25, 0.02, 'effects' );
	assert.match( pixels.text, /The pixels cost the most: .* The HTML effects of the page cost 10 ms as well: div\.glass \(backdrop-filter\)\.$/ );
	scope.stop();
	browser.close();

	const cheap = await run( { draws: 10, vertices: 300, cost: { pixels: 3 }, elements: [ { ...glass, ms: 1 } ] } );
	assert.equal( cheap.main, 'pixels' );
	assert.doesNotMatch( cheap.text, /The HTML effects/ );

} );

test( 'finds out how long the browser needs to show a picture, by giving it none', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const cost of [ { page: 40 }, { hidden: 40 } ] ) {

		const r = await run( { ...light, cost: { ...light.cost, ...cost }, options: { like } } ), what = `${ like } ${ JSON.stringify( cost ) }: ${ r.text }`;
		assert.equal( r.main, 'compositing', what );
		near( r.withoutPictureMs, 10, 0.5, what );
		assert.equal( r.withoutEffectsMs, null );
		assert.equal( r.shares.effects, null );
		assert.match( r.text, /Even without any draw call, a picture takes 4\d ms, but only 10 ms if the browser gets no new picture to show\. .*Make the canvas smaller/ );
		scope.stop();
		browser.close();

	}

	// In WebGL 1, nothing would wait for the GPU without a picture, so everything would look fast.

	const old = await run( { ...light, cost: { ...light.cost, page: 40 }, options: { webgl1: true } } );
	assert.deepEqual( [ old.main, old.withoutPictureMs ], [ null, null ] );
	assert.match( old.text, /None of these alone makes a noticeable difference\. It is something else, and WebGL 1 does not tell whether the GPU is busy with it\.$/ );

} );

test( 'a frame limit in the code stays in all steps, and then nothing else is blamed', async () => {

	for ( const like of [ 'chrome', 'firefox', 'safari' ] ) for ( const elements of [ [], [ { ...glass, ms: 1 } ] ] ) {

		let next = 0;
		const r = await run( { options: { like }, cost: { pixels: 0.5 }, elements, frame: ( i, gl ) => { if ( browser.time < next ) return; next = browser.time + 45; for ( let k = 0; k < 10; k ++ ) gl.drawElements( 4, 300, 0, 0 ); } } );
		assert.equal( r.main, null, r.text );
		near( r.withoutPictureMs, 50, 1, 'no new picture' );
		assert.match( r.text, /For at least \d+% of the time neither the page nor the GPU had anything to do for the game\. It was not faster without a new picture either\. Look for a frame limit in the code, in the browser or of the screen\.$/ );
		scope.stop();
		browser.close();

	}

} );

test( 'in WebGPU, the game gets a texture of its own that looks the same, as long as there must be no new picture', async () => {

	const got = [];
	const r = await run( { cost: { page: 40, pixels: 0.5 }, frame: () => {

		const canvas = browser.gpuCanvas, texture = canvas.getCurrentTexture(), encoder = browser.device.createCommandEncoder(), pass = encoder.beginRenderPass( {} );
		got.push( [ texture, canvas.canvas.width ] );
		if ( got.length === 200 ) canvas.canvas.width = 640; // the player makes the window smaller
		pass.draw( 3 );
		browser.device.queue.submit( [ encoder.finish() ] );

	} } );

	assert.equal( r.main, 'compositing', r.text );
	near( r.withoutPictureMs, 10, 0.5, r.text );
	for ( const [ texture, width ] of got ) assert.deepEqual( [ texture.width, texture.height, texture.format, texture.usage ], [ width, 720, 'bgra8unorm', 16 ] );
	assert.ok( browser.textures.length > 0 && browser.textures.length <= 4, `${ browser.textures.length } textures` );
	assert.equal( got.at( - 1 )[ 0 ].isReal, true, 'afterwards the game gets the real one again' );
	await browser.run( 2100 );
	assert.ok( browser.textures.every( ( texture ) => texture.gone ), 'they are not kept' );

} );

// Firefox draws HTML effects over a game by itself. Measured with 32 blurred layers: the game's own work was finished early, and still there was a new
// picture only every 62 to 86 ms, by turns, with nothing changed in the game. Then every step takes another time, and one of them looks like a gain.

test( 'names nothing if the gain may be chance', async () => {

	let seed = 11, wrong = 0, unclear = 0, right = 0;
	const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647;

	for ( let k = 0; k < 30; k ++ ) {

		let level = 70;
		const r = await run( { options: { like: k % 2 === 0 ? 'firefox' : 'chrome', ahead: 2 }, cost: { pixels: 0.1, vertex: 0.0001, command: 0.04 }, frame: ( i, gl ) => {

			if ( i % 9 === 0 ) level = [ 86, 83, 62, 63, 62, 75, 76 ][ Math.floor( 7 * random() ) ];
			const isSeen = random() < 0.3; // the game's fence has to wait for the effects only in some of the frames. In the others the next one just comes late
			browser.cost.page = isSeen ? level - 6 : 3;
			browser.refresh = isSeen ? 6 : level;
			for ( let k = 0; k < 20; k ++ ) gl.drawElements( 4, 1000, 0, 0 );

		} } );
		if ( [ 'pixels', 'geometry', 'commands' ].includes( r.main ) ) wrong ++;
		if ( r.unclear ) { unclear ++; assert.equal( r.main, null ); assert.match( r.text, /The times change so much from one round to the next that this test cannot tell\. .*Try it again in a quiet scene\.$/ ); }
		scope.stop();
		browser.close();

	}

	assert.ok( wrong <= 2 && unclear > 0, `${ wrong } of 30 tests name something that cannot help, ${ unclear } say that they cannot tell` );

	// A real gain is still found while the clock of the graphics chip goes up and down, here between 30 and 46 ms for the same picture

	for ( let k = 0; k < 12; k ++ ) {

		const r = await run( { options: { like: k % 2 === 0 ? 'firefox' : 'chrome', ahead: 2 }, cost: { vertex: 0.0001, command: 0.04 }, frame: ( i, gl ) => {

			if ( i % 9 === 0 ) browser.cost.pixels = ( 30 + 16 * random() ) / 20;
			for ( let k = 0; k < 20; k ++ ) gl.drawElements( 4, 1000, 0, 0 );

		} } );
		if ( r.main === 'pixels' ) right ++;
		scope.stop();
		browser.close();

	}

	assert.equal( right, 12 );

} );

test( 'doubt: what may be chance', () => {

	const x = Math.exp( 0.1 ), at = ( ...times ) => times.map( ( t ) => t - 20 ); // 20 ms are added to every time, because timers and the screen make short times jump as well
	assert.equal( doubt( [ [ 50, 50 ], [ 20, 20 ], [ 10, 10 ] ] ), 0 );
	assert.equal( doubt( [ [ 50 ], [ 20 ], [ 10 ] ] ), 0 ); // one round tells nothing
	assert.ok( doubt( [ at( 80, 80 * x ), at( 40, 40 * x ), at( 30, 30 * x ) ] ) < 1e-6 ); // the game has changed, and all steps with it
	const two = doubt( [ at( 80 * x, 80 ), at( 40, 40 * x ), at( 30, 30 ) ] );
	assert.ok( Math.abs( two - 6.96 * 0.1 * Math.sqrt( 0.5 ) ) < 1e-6, String( two ) ); // the residuals are +-0.05, +-0.05 and 0: a variance of 0.01 / 2
	assert.ok( doubt( [ at( 80 * x, 80, 80 * x, 80 ), at( 40, 40 * x, 40, 40 * x ), at( 30, 30, 30, 30 ) ] ) < two / 2 ); // more rounds, less doubt
	assert.ok( doubt( [ at( 80 * x, 80 ), at( 40, 40 * x ), at( 30, 30 ), at( 30, 30 ), at( 30, 30 ) ] ) < two / 2 ); // more steps as well
	assert.ok( doubt( [ [ 60, 60 ], [ 40, 40 ], [ 6, 8 ] ] ) < Math.log( 80 / 60 ) ); // two milliseconds are no reason to doubt that 40 is less than 60, although 8 is a third more than 6
	assert.ok( doubt( [ [ 150, 90 ], [ 21, 20 ], [ 140, 100 ], [ 125, 95 ] ] ) < Math.log( 140 / 40 ) ); // a slow game that jumps, and clearly faster without its effects

	const base = { draws: 700, vertices: 565194, bytes: 0, frameMs: 80, withoutPixelsMs: 77, oneTriangleMs: 40, gpuMs: [ 80, 77, 17 ], withoutGpuMs: 5, limited: false }; // the geometry gains 60 ms: 100 / 40 with the 20 ms
	assert.equal( judge( { ...base, chance: 0.9, gpuChance: 0.9 } ).main, 'geometry' );
	for ( const x of [ { chance: 0.93 }, { gpuChance: 0.93 } ] ) { const { main, unclear } = judge( { ...base, ...x } ); assert.deepEqual( [ main, unclear ], [ null, true ] ); }
	assert.equal( judge( { ...base, withoutPixelsMs: 35, oneTriangleMs: 35, gpuMs: [ 80, 20, 20 ], gpuChance: 9 } ).main, 'pixels' ); // measured without the GPU's times
	assert.equal( judge( { ...base, frameMs: 41, withoutPixelsMs: 41, gpuMs: [ 1, 1, 1 ], chance: 9 } ).unclear, false ); // nothing to gain anyway

} );

test( 'judge: when neither the page nor the GPU has anything to do', () => {

	const base = { draws: 700, vertices: 565194, bytes: 0, frameMs: 83, withoutPixelsMs: 80, oneTriangleMs: 78, gpuMs: [ 13, 12, 8 ], withoutGpuMs: 78, limited: false }, FREE = /Look for a frame limit in the code, in the browser or of the screen\.$/;
	const free = judge( { ...base, gpuShare: 0.05, idleShare: 0.6 } );
	assert.equal( free.main, null );
	assert.match( free.text, /So the GPU is not what limits this game right now\. For at least 60% of the time neither the page nor the GPU had anything to do for the game\. / );
	assert.match( free.text, FREE );
	assert.doesNotMatch( free.text, /new picture/ );
	assert.match( judge( { ...base, gpuShare: 0.05, idleShare: 0.6, withoutPictureMs: 77 } ).text, /It was not faster without a new picture either\. Look for a frame limit/ );
	assert.doesNotMatch( judge( { ...base, gpuShare: 0.05, idleShare: 0.1 } ).text, /had anything to do/ );

	// The recorder has seen that the GPU matters, but nothing that was left out helps

	assert.match( judge( { ...base, gpuShare: 0.5, idleShare: 0.4 } ).text, /None of these alone makes a noticeable difference\. For at least 40% of the time neither/ );

	// A frame limit is still there when the GPU has less to do

	const more = { ...base, oneTriangleMs: 62, withoutGpuMs: 62 };
	assert.equal( judge( { ...more, gpuShare: 0.05, idleShare: 0.6 } ).main, 'geometry' ); // it was measured
	assert.match( judge( { ...more, idleAfter: 0.7 } ).text, /something other than the GPU is the limit, at 62 ms, and for at least 70% of that time neither the page nor the GPU has anything to do for the game\. Look for a frame limit/ );
	assert.match( judge( more ).text, /something other than the GPU is the limit, at 62 ms\.$/ );

} );

// One triangle in a very large picture with multisampling: the GPU works for 17 ms, and that is not the draw call.

test( 'does not blame a few draw calls for what is left', async () => {

	const r = await run( { draws: 1, vertices: 3, cost: { pixels: 8, page: 17 }, options: { refresh: 7, ahead: 2 } } );
	assert.equal( r.main, 'other', r.text );

	// The same if the last step was not played, because something else was the limit by then

	const base = { draws: 2, vertices: 6, bytes: 0, frameMs: 25, withoutPixelsMs: 24, oneTriangleMs: 24, gpuMs: [ 16, 15, 14 ], withoutGpuMs: 8, limited: true }, few = judge( base );
	assert.equal( few.main, 'other' );
	assert.match( few.text, /Even with one triangle per draw call, the GPU works for 14 ms on a picture, and 2 draw calls cannot take that long\. So it is not what the game draws/ );
	assert.equal( judge( { ...base, draws: 1000 } ).main, 'commands' );
	assert.equal( judge( { ...base, sealed: 2, vertices: 1e7 } ).main, 'geometry or commands' ); // a render bundle can hold much more

} );

test( 'judge: numbers that are not perfect', () => {

	const base = { draws: 1000, vertices: 5000, bytes: 0, gpuMs: [ 30, 32, 33 ], withoutGpuMs: 2, limited: true };
	assert.deepEqual( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).shares, { effects: null, pixels: 0, geometry: 0, commands: 0, compositing: null, other: null } );
	assert.equal( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).main, null );
	const slower = judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33 } ); // less work, but slower by chance
	assert.deepEqual( slower.shares, { effects: null, pixels: 0, geometry: 0, commands: 28 / 30, compositing: null, other: null } );
	assert.match( slower.text, /1,000 draw calls per frame/ );
	assert.match( judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33, bytes: 12 << 20 } ).text, /1,000 draw calls and 12\.0 MiB of new data per frame/ );

} );

test( 'judge: effects that change by themselves go on without a new picture', () => {

	// Measured with 8 blurred layers in Chrome. Without them, the page was as fast as the screen, although all its other work was still done.

	const r = judge( { draws: 1, vertices: 3, bytes: 0, frameMs: 47.6, withoutEffectsMs: 17.4, withoutPixelsMs: 56.6, oneTriangleMs: 58, withoutDrawsMs: 70.5, withoutPictureMs: 52.1, gpuMs: [ 44, 53.2, 59.8, 70.5 ], withoutGpuMs: 7.4, pageMs: 0.9, limited: true, low: 20, effects: '8 × p (backdrop-filter)' } );
	assert.equal( r.main, 'effects' );
	assert.ok( r.shares.other < 0.4, String( r.shares.other ) );

} );

test( 'judge: says what the test could not leave out', () => {

	// Geometry inside render bundles or indirect draws

	const base = { draws: 20, vertices: 5e6, bytes: 0, sealed: 20, gpuMs: [ 50, 48, 48 ], withoutGpuMs: 2, limited: true }, sealed = judge( { ...base, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 } );
	assert.equal( sealed.main, 'geometry or commands' );
	assert.deepEqual( sealed.shares, { effects: null, pixels: 0.04, geometry: null, commands: null, compositing: null, other: null } );
	assert.match( sealed.text, /cannot tell .* apart.*5,000,000 vertices and 20 draw calls/ );
	assert.equal( judge( { ...base, frameMs: 50, withoutPixelsMs: 10, oneTriangleMs: 10, gpuMs: [ 50, 10, 10 ] } ).main, 'pixels' );
	assert.equal( judge( { ...base, frameMs: 50, withoutPixelsMs: 30, oneTriangleMs: 30, gpuMs: [ 50, 1, 1 ], withoutGpuMs: 30, limited: false } ).main, 'pixels' );
	assert.equal( judge( { ...base, draws: 0, sealed: 0, vertices: 0, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 } ).main, 'geometry or commands' ); // the draw calls were not seen

	// With a step without any draw call, what is left is known, also with render bundles.

	const data = { ...base, bytes: 64 << 20, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48, withoutDrawsMs: 40, gpuMs: [ 50, 48, 48, 40 ] };
	assert.equal( judge( data ).main, 'other' );
	assert.deepEqual( judge( data ).shares, { effects: null, pixels: 0.04, geometry: null, commands: null, compositing: null, other: 0.8 } );
	assert.equal( judge( { ...data, sealed: 0, withoutDrawsMs: 10, gpuMs: [ 50, 48, 48, 10 ] } ).main, 'commands' );
	assert.match( judge( { ...data, bytes: 0, dispatches: 3 } ).text, /What is left: 3 calls of compute shaders per frame\. Make the compute shaders cheaper\.$/ );
	assert.match( judge( { ...data, dispatches: 3 } ).text, /What is left: 3 calls of compute shaders and 64\.0 MiB of new data per frame\. Make the compute shaders cheaper\. Upload less/ );

	// Compute shaders

	const compute = { ...base, sealed: 0, dispatches: 14, frameMs: 50, withoutPixelsMs: 48, oneTriangleMs: 48 };
	assert.match( judge( { ...compute, draws: 2000 } ).text, /2,000 draw calls and 14 calls of compute shaders per frame/ );
	assert.match( judge( compute ).text, /20 draw calls cannot take that long\. What is left: 14 calls of compute shaders per frame/ );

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

	const whole = ( list, box ) => list.map( ( [ vertices, copies ] ) => JSON.stringify( [ 'draw', vertices, copies, box ] ) );
	const draws = {
		drawArrays: [ [ 4, 0, 300 ], [ 300, 1 ], [ 3, 1 ] ],
		drawElements: [ [ 1, 2, 0, 0 ], [ 2, 1 ], [ 2, 1 ] ], // a line stays a line
		drawArraysInstanced: [ [ 4, 0, 6, 50 ], [ 300, 50 ], [ 3, 1 ] ],
		drawElementsInstanced: [ [ 4, 3, 0, 0, 20 ], [ 60, 20 ], [ 3, 1 ] ]
	};

	for ( const [ name, [ args, full, short ] ] of Object.entries( draws ) ) for ( const own of [ null, [ 5, 6, 70, 80 ] ] ) {

		const given = [ ...args ], pixel = own === null ? [ 0, 0, 1, 1 ] : [ 5, 6, 1, 1 ]; // where the game draws itself: any other pixel would stay wrong afterwards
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

test( 'WebGL: the one pixel follows the game to every place that it draws, and a wrong place is reported as usual', async () => {

	const places = [ [ 5, 6, 70, 80 ], [ 100, 200, 30, 0 ], [ - 4, 7, 20, 20 ] ], codes = new Set(), boxes = new Set();

	const { during, after } = await steps( ( i, gl ) => {

		gl.enable( gl.SCISSOR_TEST );
		for ( const place of places ) { gl.scissor( ...place ); gl.drawArrays( 4, 0, 3 ); }
		gl.disable( gl.SCISSOR_TEST );
		gl.drawArrays( 4, 0, 3 );
		gl.enable( gl.SCISSOR_TEST );
		gl.scissor( 1.7, '2', 30, 40 );
		gl.scissor( 9, 9, - 1, 40 );
		codes.add( gl.error );
		gl.error = 0;
		boxes.add( [ ...gl.getParameter( gl.SCISSOR_BOX ) ].map( Math.trunc ).join() );
		gl.drawArrays( 4, 0, 3 );

	} );

	const drawn = ( list ) => list.map( ( box ) => JSON.stringify( [ 'draw', 3, 1, box ] ) ), normal = drawn( [ ...places, null, [ 1.7, '2', 30, 40 ] ] );
	assert.deepEqual( during.sort(), [ ...normal, ...drawn( [ [ 5, 6, 1, 1 ], [ 100, 200, 1, 0 ], [ - 4, 7, 1, 1 ], [ 0, 0, 1, 1 ], [ 1, 2, 1, 1 ] ] ) ].sort() );
	assert.deepEqual( after.filter( ( call ) => call.includes( 'draw' ) ).sort(), normal.sort() );
	assert.deepEqual( [ ...codes ], [ 0x0501 ] );
	assert.deepEqual( [ ...boxes ], [ '1,2,30,40' ] );
	assert.deepEqual( browser.errors, [] );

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
	assert.deepEqual( [ ...new Set( counted.slice( 1 ) ) ].sort( ( a, b ) => a - b ), [ 0, 1, 15 ] ); // none: when the browser gets no new picture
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

	const all = ( list, box ) => list.map( ( [ vertices, copies ] ) => JSON.stringify( [ 'draw', vertices, copies, box ] ) ), full = [ [ 300, 4 ], [ 600, 1 ] ];

	for ( const own of [ null, [ 5, 6, 70, 80 ] ] ) {

		const pixel = own === null ? [ 0, 0, 1, 1 ] : [ 5, 6, 1, 1 ];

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
