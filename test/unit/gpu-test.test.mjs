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
		assert.ok( Math.abs( r.frameMs - draws * ( cost.pixels + vertices * cost.vertex + cost.command ) ) <= 4, `${ main }: ${ r.frameMs } ms` );
		assert.ok( r.shares[ main ] > 0.85, `${ main }: ${ r.shares[ main ] }` );
		assert.ok( Math.abs( r.shares.pixels + r.shares.geometry + r.shares.commands - 1 ) < 1e-9 );
		assert.equal( scope.report().gpuTest, r );
		assert.ok( scope.text().includes( r.text ) );
		scope.stop();
		browser.close();

	}

} );

test( 'says so if the GPU is not the limit', async () => {

	const r = await run( { cost: { pixels: 5 }, frame: ( i, gl ) => { gl.drawArrays( 4, 0, 3 ); browser.busy( 40 ); } } );
	assert.equal( r.main, null );
	assert.match( r.text, /not what limits this game/ );

} );

test( 'works in WebGL 1, where nobody knows when the GPU has finished', async () => {

	const r = await run( { draws: 1, vertices: 3, cost: { pixels: 45 }, options: { webgl1: true } } );
	assert.equal( r.main, 'pixels' );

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

	const base = { wholeMs: 30, draws: 1000, vertices: 5000, bytes: 0 };
	assert.deepEqual( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).shares, { pixels: 0, geometry: 0, commands: 0 } );
	assert.equal( judge( { ...base, frameMs: 0, withoutPixelsMs: 0, oneTriangleMs: 0 } ).main, null );
	const slower = judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33 } ); // less work, but slower by chance
	assert.deepEqual( slower.shares, { pixels: 0, geometry: 0, commands: 1 } );
	assert.match( slower.text, /1,000 draw calls per frame/ );
	assert.match( judge( { ...base, frameMs: 30, withoutPixelsMs: 32, oneTriangleMs: 33, bytes: 12 << 20 } ).text, /12\.0 MiB of new data/ );

} );
