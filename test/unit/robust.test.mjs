// The recorder in situations that must not disturb it, and in which it must not disturb the game.

import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { afterEach, test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { useZone } from './zone.mjs';
import { diagnose } from '../../src/diagnose.js';

let browser = null, scope = null;
afterEach( () => { scope?.stop(); browser?.close(); scope = null; } );

const start = ( options ) => { browser = fakeBrowser( options ); scope = diagnose( { slow: 35 } ); return browser; };
const near = ( value, expected, tolerance, what ) => assert.ok( Math.abs( value - expected ) <= tolerance, `${ what }: ${ value.toFixed( 2 ) } instead of ${ expected.toFixed( 2 ) }` );
const triangle = ( gl ) => gl.drawArrays( 4, 0, 3 );
const sum = ( list ) => list.reduce( ( a, b ) => a + b, 0 );
v8.setFlagsFromString( '--expose-gc' );
const collectGarbage = vm.runInNewContext( 'gc' );
const shareOf = ( cause ) => { const r = scope.report(); return ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes ).find( ( c ) => c.cause === cause )?.share ?? 0; };

test( 'functions of the window can be called with and without `window.`, as ever', async () => {

	for ( const recorded of [ false, true ] ) {

		browser = fakeBrowser();
		if ( recorded ) scope = diagnose();
		const { canvas } = browser.context, calls = {
			requestAnimationFrame: [ () => {} ],
			confirm: [ 'Again?' ],
			createImageBitmap: [ canvas ] // the 3D picture, and below something else
		};

		for ( const [ name, args ] of Object.entries( calls ) ) {

			const bare = globalThis[ name ];
			assert.equal( await bare( ...args ) === undefined, false, name );
			assert.equal( await globalThis[ name ]( ...args ) === undefined, false, name );

		}

		await createImageBitmap( { width: 1 } );
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 500 );
		assert.deepEqual( browser.errors, [] );
		if ( recorded ) { assert.equal( scope.report().error, null ); scope.stop(); }
		browser.close();

	}

} );

test( 'a call that the browser refuses is refused as ever, and the recording goes on', async () => {

	for ( const recorded of [ false, true ] ) {

		browser = fakeBrowser();
		if ( recorded ) scope = diagnose();
		const { drawArrays, bufferData, useProgram, enable } = WebGL2RenderingContext.prototype;

		browser.play( ( i, gl ) => {

			for ( const refused of [ () => drawArrays( 4, 0, 3 ), () => drawArrays.call( {}, 4, 0, 3 ), () => bufferData.call( null, 0, null ), () => bufferData.call( gl, 0 ), () => gl.drawArrays.call( undefined ) ] ) assert.throws( refused, TypeError );
			useProgram.call( gl, null );
			enable.call( gl, 5 );
			triangle( gl );

		} );

		await browser.run( 1000 );
		assert.deepEqual( browser.errors, [] );
		if ( recorded ) { const r = scope.report(); assert.equal( r.error, null ); assert.ok( r.frames > 90 ); assert.equal( r.main, null ); scope.stop(); }
		browser.close();

	}

} );

test( 'the same if it is the last drawing of a frame', async () => {

	for ( const self of [ undefined, {} ] ) for ( const name of [ 'drawArrays', 'clear' ] ) for ( const pixels of [ 0.01, 60 / 400 ] ) {

		start( { refresh: 1000 / 60, ahead: 2, commands: 700 } );
		browser.cost.pixels = pixels;
		const { hasOwnProperty } = Object.prototype, refused = WebGL2RenderingContext.prototype[ name ];
		let touched = 0;

		browser.play( ( i, gl ) => {

			if ( Object.prototype.hasOwnProperty !== hasOwnProperty ) touched ++;
			for ( let k = 0; k < 400; k ++ ) triangle( gl );
			try { refused.call( self, 4, 0, 3 ); } catch { /* the game does not mind */ }

		} );

		await browser.run( 10000 );
		const r = scope.report(), what = `${ name } with ${ self === undefined ? 'nothing' : 'another object' }, ${ pixels } ms`;
		assert.equal( r.error, null, what );
		assert.ok( r.seconds > 9, `${ what }: ${ r.seconds } s` );
		assert.equal( touched, 0, `${ what }: other functions were replaced` );
		scope.stop();
		browser.close();

	}

} );

test( 'an error in this tool ends the recording, not the game, and the report says so', async () => {

	for ( const webgpu of [ false, true ] ) {

		start( webgpu ? {} : { like: 'safari' } );
		const own = new Error( 'something new in this browser' );
		let frames = 0;

		browser.play( ( i, gl ) => {

			frames = i;
			if ( webgpu ) { browser.device.createCommandEncoder(); browser.device.queue.submit( [ {} ] ); } else triangle( gl );
			if ( i === 30 ) { if ( webgpu ) GPUQueue.prototype.onSubmittedWorkDone = () => { throw own; }; else WebGL2RenderingContext.prototype.getSyncParameter = () => { throw own; }; }

		} );

		await browser.run( 1000 );
		assert.ok( frames > 90 );
		assert.deepEqual( browser.errors, [] );
		const r = scope.report();
		assert.match( r.error, /something new in this browser/ );
		assert.ok( r.frames >= 28 && r.frames <= 32, `${ r.frames } frames until then` );
		assert.match( scope.text(), /^The recording ended early because of an error in this tool, please report it: Error: something new/ );
		assert.equal( WebGL2RenderingContext.prototype.drawArrays, browser.context.constructor.prototype.drawArrays );
		assert.equal( requestAnimationFrame, browser.native.requestAnimationFrame );
		const next = diagnose(); // a new one can be started
		assert.notEqual( next, scope );
		next.stop();
		browser.close();
		scope = null;

	}

} );

// A game may ask for its context right after it was lost. The marks from before are gone then, and asking for one of them would be an error that
// the game sees. In Safari, marks made during the loss look valid later, but are not.

for ( const like of [ 'chrome', 'firefox', 'safari' ] ) test( `a context that is lost and comes back: no errors for the game, and the recording goes on (${ like })`, async () => {

	for ( const pause of [ 0, 3, 40 ] ) {

		start( { like, ahead: 3 } );
		browser.cost.pixels = 45;
		browser.play( ( i, gl ) => triangle( gl ) );
		await browser.run( 1000 );

		for ( let i = 0; i < 5; i ++ ) {

			browser.context.lose();
			browser.gpuFree = browser.time;
			await browser.run( pause );
			browser.context.restore();
			await browser.run( 300 );

		}

		scope.reset();
		await browser.run( 2000 );
		const r = scope.report();
		assert.equal( r.error, null );
		assert.equal( browser.context.error, 0 );
		assert.equal( r.main, 'gpu' );
		near( r.gpuFps, 1000 / 45, 1.5, 'pictures finished' );
		assert.equal( r.late, false );
		scope.stop();
		browser.close();

	}

} );

// In a worker, a long time without frames usually means that nobody looks at the page. But new shaders can stop the pictures as well.

test( 'a worker that waits long for its shaders is not hidden', async () => {

	start( { worker: true, ahead: 2 } );
	browser.cost.build = 1500;
	browser.play( ( i, gl ) => { triangle( gl ); if ( i === 100 ) gl.linkProgram( gl.createProgram() ); } );
	await browser.run( 5000 );
	assert.equal( scope.report().main, 'building' );
	near( scope.report().longestFrameMs, 1500, 30, 'the freeze' );

} );

// Whenever somebody starts again: the frames that are kept belong to the new part only, and nothing gets lost or counts twice.

test( 'reset() at any moment', async () => {

	const moments = {
		'between two frames': null,
		'in the frame function, before the work': ( i ) => { scope.reset(); browser.busy( 60 ); triangle( browser.context ); },
		'in the frame function, after it': ( i ) => { browser.busy( 60 ); triangle( browser.context ); scope.reset(); },
		'in the middle of it': ( i ) => { browser.busy( 20 ); triangle( browser.context ); scope.reset(); browser.busy( 40 ); },
		'after an await': async ( i ) => { browser.busy( 20 ); await null; scope.reset(); browser.busy( 40 ); triangle( browser.context ); },
		'in a timer': ( i ) => { triangle( browser.context ); setTimeout( () => { browser.busy( 30 ); scope.reset(); browser.busy( 30 ); }, 0 ); }
	};

	for ( const [ name, moment ] of Object.entries( moments ) ) {

		start( { ahead: 2 } );
		browser.cost.pixels = 4;
		browser.play( ( i, gl ) => { if ( i === 60 && moment !== null ) return moment( i ); browser.busy( 3 ); triangle( gl ); } );
		await browser.run( 500 );
		if ( moment === null ) scope.reset();
		const before = browser.time;
		await browser.run( 1000 );
		const frames = scope.frames(), r = scope.report();
		assert.ok( frames[ 0 ].start >= ( moment === null ? before - 1e-3 : before ), name );
		for ( const [ i, f ] of frames.entries() ) {

			near( sum( Object.values( f.parts ) ), f.ms, 1e-6, `${ name }: sum of the parts` );
			if ( i > 0 ) near( f.start, frames[ i - 1 ].start + frames[ i - 1 ].ms, 1e-6, `${ name }: no gap` );

		}

		near( 1000 * r.seconds, frames.at( - 1 ).start + frames.at( - 1 ).ms - frames[ 0 ].start, 1e-6, `${ name }: length` );
		assert.ok( frames.length > 70, name );
		assert.equal( r.error, null );
		scope.stop();
		browser.close();

	}

} );

// The picture that causes a stall can lie before reset(), and the page waits after it.

test( 'reset() in the middle of a stall does not hide its reason', async () => {

	for ( const like of [ 'chrome', 'firefox' ] ) for ( const after of [ 0, 30, 100 ] ) {

		start( { like, ahead: 2 } );
		Object.assign( browser.cost, { pixels: 2, build: 400 } );
		browser.play( ( i, gl ) => { triangle( gl ); if ( i === 150 ) gl.linkProgram( gl.createProgram() ); } );
		await browser.run( 1500 );
		while ( browser.calls.length > 0 ) { browser.calls.length = 0; await browser.run( 20 ); } // no picture any more: it has begun
		await browser.run( after );
		scope.reset();
		await browser.run( 2000 );
		const r = scope.report();
		assert.equal( r.main, 'building', `${ like }, ${ after } ms later: ${ r.causes.map( ( c ) => `${ c.cause } ${ c.share.toFixed( 2 ) }` ) }` );
		assert.ok( r.causes[ 0 ].share > 0.9, `${ r.causes[ 0 ].share }` );
		scope.stop();
		browser.close();

	}

} );

// A promise counts as handled as soon as anybody waits for it. The recorder waits for pipelines, but the page still has to hear of an error.

test( 'a pipeline that fails is reported to the page as ever', async () => {

	const others = process.listeners( 'unhandledRejection' ), seen = [];
	process.removeAllListeners( 'unhandledRejection' );
	process.on( 'unhandledRejection', ( error ) => seen.push( error.message ) );

	try {

		browser = fakeBrowser();
		GPUDevice.prototype.createRenderPipelineAsync = ( name ) => name === 'good' ? Promise.resolve( name ) : Promise.reject( new Error( name ) );
		scope = diagnose();
		browser.device.createRenderPipelineAsync( 'nobody looks' );
		await assert.rejects( browser.device.createRenderPipelineAsync( 'the page looks' ), /the page looks/ );
		assert.equal( await browser.device.createRenderPipelineAsync( 'good' ), 'good' );
		await new Promise( setImmediate );
		assert.deepEqual( seen, [ 'nobody looks' ] );

	} finally {

		process.removeAllListeners( 'unhandledRejection' );
		for ( const listener of others ) process.on( 'unhandledRejection', listener );

	}

} );

test( 'finds shaders that are built twice, without keeping their texts', async () => {

	start();
	const gl = browser.context, build = ( ...texts ) => { const program = gl.createProgram(); for ( const text of texts ) { const shader = gl.createShader(); gl.shaderSource( shader, text ); gl.attachShader( program, shader ); } gl.linkProgram( program ); };
	const long = ( i ) => Buffer.from( 'x'.repeat( 100000 ) + String( i ).padStart( 6, '0' ) ).toString( 'latin1' ); // equally long, only the end is different
	build( 'a', 'b' );
	build( 'a', 'c' );
	build( 'ab', '' );
	assert.equal( scope.report().shadersBuiltTwice, 0 );
	build( 'a', 'b' );
	assert.equal( scope.report().shadersBuiltTwice, 1 );
	build( long( 1 ), 'b' );
	build( long( 2 ), 'b' );
	assert.equal( scope.report().shadersBuiltTwice, 1 );
	build( long( 1 ), 'b' );
	assert.equal( scope.report().shadersBuiltTwice, 2 );
	assert.equal( scope.report().shadersBuilt, 7 );

	collectGarbage();
	const before = process.memoryUsage().heapUsed;
	for ( let i = 0; i < 400; i ++ ) build( long( 1000 + i ) );
	collectGarbage();
	const kept = ( process.memoryUsage().heapUsed - before ) / 1048576;
	assert.ok( kept < 4, `${ kept.toFixed( 1 ) } MiB are still in memory, of 38 MiB of shader texts` );

} );

// Some games stop all timers there are when a level ends, in a loop over all numbers.

test( 'a page that clears all timers does not stop the recording', async () => {

	for ( const [ cause, pixels ] of [ [ 'idle', 1 ], [ 'gpu', 60 ] ] ) {

		start( { refresh: 1000 / 30, ahead: 2 } );
		browser.cost.pixels = pixels;
		browser.play( ( i, gl ) => { browser.busy( 2 ); triangle( gl ); if ( i === 10 ) for ( let id = setTimeout( () => {}, 0 ); id > 0; id -- ) clearTimeout( id ); } );
		await browser.run( 3000 );
		scope.reset();
		await browser.run( 4000 );
		const r = scope.report();
		assert.equal( r.main, cause );
		assert.ok( ( r.steady || r.causes.length === 0 ? r.otherCauses : r.causes )[ 0 ].share > 0.85 );
		scope.stop();
		browser.close();

	}

} );

test( 'many small frame functions do not cost more than a few', async () => {

	const count = async ( loops ) => {

		browser = fakeBrowser( { refresh: 1000 / 60 } );
		let orders = 0;
		const { setTimeout: later, MessageChannel: Channel } = globalThis;
		globalThis.setTimeout = ( ...args ) => { orders ++; return later( ...args ); };
		globalThis.MessageChannel = class extends Channel { constructor() { super(); const { postMessage } = this.port2; this.port2.postMessage = ( data ) => { orders ++; postMessage( data ); }; } };
		scope = diagnose();
		for ( let i = 0; i < loops; i ++ ) browser.play( ( n, gl ) => { if ( i === loops - 1 ) triangle( gl ); } );
		browser.cost.pixels = 45;
		await browser.run( 1000 );
		scope.reset();
		orders = 0;
		await browser.run( 2000 );
		const r = scope.report();
		assert.equal( r.main, 'gpu', `${ loops } frame functions` );
		assert.ok( r.otherCauses[ 0 ].share > 0.9 );
		scope.stop();
		browser.close();
		return orders / r.frames;

	};

	const one = await count( 1 ), many = await count( 100 );
	assert.ok( many < 1.2 * one, `${ many.toFixed( 0 ) } messages and timers per frame instead of ${ one.toFixed( 0 ) }` );

} );

test( 'Angular does not check the page because of the recorder', async () => {

	for ( const work of [ async () => {}, () => scope.testGpu( { seconds: 0.1, rounds: 1 } ) ] ) {

		browser = fakeBrowser( { refresh: 1000 / 60 } );
		const angular = useZone();
		let frames = 0;

		angular.run( () => {

			scope = diagnose();
			browser.cost.pixels = 30;
			browser.play( ( i, gl ) => { frames ++; triangle( gl ); } );

		} );

		await browser.run( 1000 );
		angular.tasks = frames = 0;
		angular.run( work );
		await browser.run( 2000 );
		assert.ok( frames > 60 );
		assert.ok( Math.abs( angular.tasks - frames ) <= 2, `${ angular.tasks } tasks for ${ frames } frames` ); // only those of the game
		assert.equal( scope.report().main, 'gpu' );
		scope.stop();
		angular.close();
		browser.close();

	}

} );
