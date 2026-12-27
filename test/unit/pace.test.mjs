import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { paceFrames } from '../../src/pace.js';

let browser = null, pacing = null;
afterEach( () => { pacing?.stop(); browser?.close(); } );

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
	'a new function every time, asked for before drawing': ( draw ) => { const f = () => { requestAnimationFrame( () => f() ); draw(); }; requestAnimationFrame( () => f() ); }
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
