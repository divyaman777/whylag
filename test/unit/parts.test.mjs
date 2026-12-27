import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frame } from './frame.mjs';
import { uploadSize } from '../../src/upload-size.js';
import { createPatches } from '../../src/patches.js';
import { describe, findExtras, savings, split, summarize } from '../../src/explain.js';

test( 'the size of an upload', () => {

	const heap = new Uint8Array( 64 << 20 ), floats = new Float32Array( 1000 ), RGBA = 0x1908, RGB = 0x1907, RED = 0x1903, BYTE = 0x1401, HALF = 0x140B, R11 = 0x8C3B;
	const cases = [

		[ 'bufferData', [ 0, 4096, 0 ], 0 ], // only makes room
		[ 'bufferData', [ 0, null, 0 ], 0 ],
		[ 'bufferData', [ 0, floats, 0 ], 4000 ],
		[ 'bufferData', [ 0, floats.buffer, 0 ], 4000 ],
		[ 'bufferData', [ 0, new DataView( floats.buffer, 100, 50 ), 0 ], 50 ],
		[ 'bufferData', [ 0, heap, 0, 1000, 256 ], 256 ],
		[ 'bufferData', [ 0, floats, 0, 100, 0 ], 3600 ], // 0 means everything behind the offset
		[ 'bufferSubData', [ 0, 0, floats ], 4000 ],
		[ 'bufferSubData', [ 0, 0, heap, 4096, 1024 ], 1024 ], // Unity and Godot
		[ 'bufferSubData', [ 0, 0, floats, 10, 20 ], 80 ],
		[ 'bufferSubData', [ 0, 0, floats, 990, 100 ], 40 ],
		[ 'texImage2D', [ 0, 0, RGBA, 256, 128, 0, RGBA, BYTE, null ], 0 ],
		[ 'texImage2D', [ 0, 0, RGBA, 256, 128, 0, RGBA, BYTE, 0 ], 0 ], // from a buffer on the GPU
		[ 'texImage2D', [ 0, 0, RGBA, 256, 128, 0, RGBA, BYTE, heap, 5000 ], 256 * 128 * 4 ],
		[ 'texImage2D', [ 0, 0, RGB, 256, 128, 0, RGB, HALF, heap, 0 ], 256 * 128 * 6 ],
		[ 'texImage2D', [ 0, 0, RGB, 256, 128, 0, RGB, R11, heap, 0 ], 256 * 128 * 4 ],
		[ 'texImage2D', [ 0, 0, RGBA, RGBA, BYTE, { width: 100, height: 50 } ], 20000 ],
		[ 'texImage2D', [ 0, 0, RGBA, RGBA, BYTE, { videoWidth: 100, videoHeight: 50, width: 1, height: 1 } ], 20000 ],
		[ 'texImage2D', [ 0, 0, RGBA, RGBA, BYTE, { naturalWidth: 100, naturalHeight: 50, width: 1, height: 1 } ], 20000 ],
		[ 'texImage2D', [ 0, 0, RGBA, 100, 50, 0, RGBA, BYTE, { width: 100, height: 50 } ], 20000 ],
		[ 'texImage2D', [ 0, 0, RGB, RGB, HALF, { width: 10, height: 10 } ], 600 ],
		[ 'texImage2D', [ 0, 0, RGBA, 10, 10, 0, RGBA, BYTE, new Uint8Array( 300 ), 100 ], 200 ], // the array ends earlier
		[ 'texSubImage2D', [ 0, 0, 0, 0, RGBA, BYTE, { width: 10, height: 10 } ], 400 ],
		[ 'texSubImage2D', [ 0, 0, 0, 0, RGB, HALF, { width: 10, height: 10 } ], 600 ],
		[ 'texSubImage2D', [ 0, 0, 0, 0, 10, 10, RED, BYTE, heap, 0 ], 100 ],
		[ 'texSubImage2D', [ 0, 0, 0, 0, 10, 10, RGB, HALF, heap, 0 ], 600 ],
		[ 'texSubImage2D', [ 0, 0, 0, 0, 10, 10, RED, BYTE, new Uint8Array( 60 ), 10 ], 50 ],
		[ 'texImage3D', [ 0, 0, RGBA, 8, 8, 8, 0, RGBA, BYTE, heap, 0 ], 2048 ],
		[ 'texImage3D', [ 0, 0, RGB, 8, 4, 2, 0, RGB, HALF, heap, 0 ], 384 ],
		[ 'texImage3D', [ 0, 0, RGBA, 8, 8, 8, 0, RGBA, BYTE, new Uint8Array( 1000 ), 400 ], 600 ],
		[ 'texSubImage3D', [ 0, 0, 0, 0, 0, 8, 8, 8, RED, BYTE, heap, 0 ], 512 ],
		[ 'texSubImage3D', [ 0, 0, 0, 0, 0, 8, 4, 2, RGB, HALF, heap, 0 ], 384 ],
		[ 'texSubImage3D', [ 0, 0, 0, 0, 0, 8, 8, 8, RED, BYTE, new Uint8Array( 500 ), 100 ], 400 ],
		[ 'compressedTexImage2D', [ 0, 0, 0, 64, 64, 0, heap, 77, 2048 ], 2048 ],
		[ 'compressedTexImage2D', [ 0, 0, 0, 64, 64, 0, new Uint8Array( 2048 ) ], 2048 ],
		[ 'compressedTexSubImage2D', [ 0, 0, 0, 0, 64, 64, 0, heap, 77, 2048 ], 2048 ],
		[ 'compressedTexImage3D', [ 0, 0, 0, 64, 64, 2, 0, heap, 77, 4096 ], 4096 ],
		[ 'compressedTexSubImage3D', [ 0, 0, 0, 0, 0, 64, 64, 2, 0, heap, 77, 4096 ], 4096 ],
		[ 'compressedTexImage2D', [ 0, 0, 0, 64, 64, 0, new Uint8Array( 2048 ), 48 ], 2000 ],
		[ 'compressedTexSubImage2D', [ 0, 0, 0, 0, 64, 64, 0, new Uint8Array( 2048 ), 48 ], 2000 ],
		[ 'compressedTexImage3D', [ 0, 0, 0, 64, 64, 2, 0, new Uint8Array( 2048 ), 48 ], 2000 ],
		[ 'compressedTexSubImage3D', [ 0, 0, 0, 0, 0, 64, 64, 2, 0, new Uint8Array( 2048 ), 48 ], 2000 ],
		[ 'writeBuffer', [ {}, 0, floats ], 4000 ],
		[ 'writeBuffer', [ {}, 0, floats, 10 ], 3960 ],
		[ 'writeBuffer', [ {}, 0, floats, 10, 20 ], 80 ],
		[ 'writeBuffer', [ {}, 0, floats, 10, 0 ], 0 ],
		[ 'writeBuffer', [ {}, 0, floats.buffer, 10, 20 ], 20 ],
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256 }, [ 64, 32 ] ], 8192 ],
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256, rowsPerImage: 32 }, { width: 64, height: 32, depthOrArrayLayers: 3 } ], 24576 ],
		[ 'writeTexture', [ {}, new Uint8Array( 300 ), { offset: 44 }, [ 64 ] ], 256 ],
		[ 'writeTexture', [ { texture: { format: 'bc7-rgba-unorm' } }, heap, { bytesPerRow: 1024 }, [ 256, 256 ] ], 65536 ], // compressed: 4 rows of pixels at once
		[ 'writeTexture', [ { texture: { format: 'astc-8x5-unorm' } }, heap, { bytesPerRow: 512 }, [ 256, 256 ] ], 26624 ],
		[ 'writeTexture', [ { texture: { format: 'rgba8unorm' } }, heap, { bytesPerRow: 1024 }, [ 256, 256 ] ], 262144 ],
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256 }, [ 64 ] ], 256 ], // one row
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256 }, { width: 64 } ], 256 ],
		[ 'writeTexture', [ {}, new Uint8Array( 1000 ), { bytesPerRow: 256, offset: 500 }, [ 64, 32 ] ], 500 ],
		[ 'copyExternalImageToTexture', [ {}, {}, { width: 100, height: 50 } ], 20000 ],
		[ 'copyExternalImageToTexture', [ {}, {}, [ 100, 50, 1 ] ], 20000 ],
		[ 'copyExternalImageToTexture', [ {}, {}, [ 100 ] ], 400 ]

	];

	for ( const [ name, args, bytes ] of cases ) assert.equal( uploadSize[ name ]( args ), bytes, `${ name }, ${ bytes } bytes expected` );

} );

test( 'replaced functions come back in any order', () => {

	const native = function work( a, b ) { return a + b; }, owner = { work: native }, child = Object.create( owner );
	const one = createPatches(), two = createPatches(), plus = ( n ) => ( original ) => function () { return original.apply( this, arguments ) + n; };

	one.replace( owner, 'work', plus( 10 ) );
	two.replace( owner, 'work', plus( 100 ) );
	assert.equal( owner.work( 1, 2 ), 113 );
	assert.equal( owner.work.name, 'work' );
	assert.equal( owner.work.length, 2 );
	one.restore();
	assert.equal( owner.work( 1, 2 ), 103 );
	two.restore();
	assert.equal( owner.work, native );

	// Inherited functions are not left behind as own ones.

	one.replace( child, 'work', plus( 1 ) );
	assert.equal( child.work( 1, 2 ), 4 );
	one.restore();
	assert.equal( Object.hasOwn( child, 'work' ), false );

	// Other code has put its own function on top. It must survive.

	one.replace( owner, 'work', plus( 10 ) );
	const ours = owner.work, theirs = owner.work = function ( a, b ) { return 2 * ours.call( this, a, b ); };
	one.restore();
	assert.equal( owner.work, theirs );
	two.replace( owner, 'work', plus( 1 ) );
	assert.equal( owner.work( 1, 2 ), 27 );
	two.restore();
	assert.equal( owner.work, theirs );

	// Nothing to replace, or not allowed

	one.replace( undefined, 'work', plus( 1 ) );
	one.replace( owner, 'missing', plus( 1 ) );
	one.replace( Object.freeze( { work: native } ), 'work', plus( 1 ) );
	one.restore();
	assert.equal( 'missing' in owner, false );

} );

const report = ( frames ) => ( { ...summarize( frames, 50, 20 ), shadersBuilt: 0, shadersBuiltTwice: 0, gpuTest: null, error: null, gpu: 'Fake GPU', canvas: null } );

test( 'clocks that count whole milliseconds do not give more than the frame', () => {

	const parts = split( frame( { callback: 12, inside: 4, upload: 4, waited: 5, idle: 5 } ) );
	assert.equal( Object.values( parts ).reduce( ( a, b ) => a + b ), 10 );
	assert.ok( Object.values( parts ).every( ( ms ) => ms >= 0 ) );

} );

test( 'building is what a picture with new shaders takes longer than the others', () => {

	// A frame every 50 ms. The GPU needs 50 ms per picture and is 100 ms behind. Pictures with new shaders take longer.

	const game = ( more ) => {

		let end = 100;
		const frames = Array.from( { length: 40 }, ( _, i ) => { const own = more( i ), f = { t: 50 * i, dt: 50, sent: 50 * i + 5, marked: true, readWait: 0, builds: 0, fresh: own.builds > 0, creating: false, bytes: 0, idle: 0, gpuCopy: 0, copy: 0, draws: 1, vertices: 3, ...own }; end += 50 + ( own.longer || 0 ); return { ...f, end: own.open ? 0 : end }; } );
		findExtras( frames, 2200, 100 );
		return frames.map( ( f ) => Math.round( f.building ) );

	};

	const sum = ( list ) => list.reduce( ( a, b ) => a + b, 0 );
	assert.equal( sum( game( ( i ) => ( { builds: i % 5 === 0 ? 1 : 0 } ) ) ), 0 ); // cheap shaders cost nothing
	assert.equal( sum( game( () => ( {} ) ) ), 0 );
	assert.equal( sum( game( ( i ) => i === 20 ? { fresh: true, longer: 40 } : {} ) ), 40 );
	assert.equal( sum( game( ( i ) => i === 20 ? { builds: 1, longer: 40, copy: 30 } : {} ) ), 10 ); // the copying of new data is no building
	assert.equal( sum( game( ( i ) => i === 20 ? { builds: 1, longer: 40, gpuCopy: 30 } : {} ) ), 10 );
	assert.equal( sum( game( ( i ) => i === 20 ? { longer: 40 } : i === 30 ? { builds: 1 } : {} ) ), 0 ); // a long picture without new shaders

	// The browser works on picture 20 from 1100 to 1190, first on its shaders. So it is in frame 22 that the page waits for them, and with more also in
	// the next ones.

	assert.deepEqual( game( ( i ) => i === 20 ? { builds: 1, longer: 40 } : {} ).map( ( ms, i ) => [ i, ms ] ).filter( ( x ) => x[ 1 ] > 0 ), [ [ 22, 40 ] ] );
	assert.deepEqual( game( ( i ) => i === 20 ? { builds: 1, longer: 120 } : {} ).map( ( ms, i ) => [ i, ms ] ).filter( ( x ) => x[ 1 ] > 0 ), [ [ 22, 50 ], [ 23, 50 ], [ 24, 20 ] ] );
	assert.equal( sum( game( ( i ) => i === 0 ? { builds: 1, longer: 40 } : {} ) ), 40 ); // the first picture is compared with later ones
	assert.equal( game( ( i ) => i === 39 ? { builds: 1, open: true } : {} )[ 39 ], 0 ); // not finished yet, but not late either
	assert.equal( game( ( i ) => i === 37 ? { builds: 1, open: true } : { marked: i < 38 } )[ 39 ], 50 ); // 250 ms so far instead of 50, so 200 ms are building, and they come first

} );

test( 'what a frame would save without each cause', () => {

	const saved = ( more ) => Object.fromEntries( Object.entries( savings( frame( { dt: 50, ...more } ) ) ).filter( ( [ , ms ] ) => ms > 0 ) );

	// The page works 30 ms, the GPU 50 ms at the same time. Only the GPU counts.

	assert.deepEqual( saved( { callback: 30, waited: 20, busy: 50, behind: true } ), { gpu: 20 } );

	// The page waits 45 ms for an answer. Without the question, the GPU still needs 45 ms. Without the GPU's work, nothing is left.

	assert.deepEqual( saved( { callback: 45, inside: 45, read: 45, readWait: 45, busy: 45, waited: 5 } ), { gpu: 50, read: 5 } );

	// Page and GPU take turns because of the question. Side by side they would need half the time.

	assert.deepEqual( saved( { callback: 50, inside: 25, read: 25, readWait: 25, busy: 25 } ), { script: 25, read: 25, gpu: 25 } );

	// Reading a lot of data takes time itself.

	assert.deepEqual( saved( { callback: 50, inside: 50, read: 50, readWait: 10, busy: 10 } ), { read: 40, gpu: 10 } );

	// The question comes before the drawing: the GPU was busy all the time, and only its own work counts.

	assert.deepEqual( saved( { callback: 50, inside: 20, read: 20, readWait: 20, busy: 50 } ), { gpu: 20 } );

	// The browser stops the page inside a drawing call or an upload until the GPU has caught up.

	assert.deepEqual( saved( { callback: 50, stops: 48, busy: 50, behind: true } ), { gpu: 48 } );
	assert.deepEqual( saved( { callback: 50, inside: 50, upload: 50, uploadWait: 49, busy: 50, behind: true } ).gpu, 49 );
	assert.deepEqual( saved( { callback: 50, stops: 48 } ), { gpu: 48, script: 2 } ); // the picture before was finished already: the stop came from this one
	assert.deepEqual( saved( { callback: 2, held: 46, stood: 46, waited: 2, busy: 50, behind: true } ), { gpu: 48 } );

	// A timer blocks the page for 40 ms after the frame function. The GPU still had work for 10 ms then, but not for all of it.

	assert.deepEqual( saved( { callback: 5, waited: 5, busy: 10, behind: true } ), { script: 5, gpu: 5, outside: 40 } );

} );

test( 'a few stutters do not hide that every frame is slow', () => {

	const frames = [ ...Array.from( { length: 100 }, () => frame( { dt: 28, waited: 27 } ) ), frame( { dt: 90, callback: 80 } ) ], r = report( frames ), text = describe( r );
	assert.equal( r.steady, true );
	assert.equal( r.main, 'gpu' );
	assert.equal( r.causes[ 0 ].cause, 'script' );
	assert.ok( text.indexOf( 'The GPU could not keep up' ) < text.indexOf( 'own JavaScript' ) );
	assert.match( text, /Without them it would still run at only 36 frames per second/ );
	assert.match( text, /How much shorter the usual frames could be without each cause, at most:\n 96%  The GPU/ );

} );

test( 'a report of nothing', () => {

	assert.equal( describe( report( [] ) ), 'Nothing recorded yet.' );
	assert.equal( report( [] ).main, null );
	assert.match( describe( report( [ frame( { drew: false } ) ] ) ), /No drawing was seen/ );

} );

test( 'hints tell where to look first', () => {

	const hint = ( more, others = {} ) => report( [ ...Array.from( { length: 9 }, () => frame( others ) ), frame( { dt: 100, ...more } ) ] ).causes[ 0 ].hint;
	assert.match( hint( { callback: 90, builds: 1 } ), /shader generation first/ );
	assert.match( hint( { waited: 90, bytes: 5e6 } ), /uploads first/ );
	assert.equal( hint( { waited: 90, bytes: 5e6 }, { bytes: 5e6 } ), '' ); // if every frame gets new data, that is not what makes some of them slow
	assert.match( hint( { waited: 90, bytes: 64 << 20 }, { bytes: 64 << 20 } ), /also sent about 64 MiB each to the GPU, and that can be the reason. testGpu\(\) measures/ ); // unless it is a lot
	assert.match( hint( { callback: 90, bytes: 5e6 } ), /how this data is made/ );
	assert.match( hint( { idle: 90, blind: true } ), /WebGL 1/ );
	assert.match( hint( { callback: 90, draws: 12345, orders: 12345 } ), /12,345 draw calls/ );
	assert.equal( hint( { callback: 90, draws: 12345 } ), '' ); // one call that draws many objects is no work for the page
	assert.match( hint( { waited: 90, draws: 12345 } ), /12,345 objects/ );
	assert.match( hint( { held: 90, draws: 12345, orders: 12345 } ), /directly after the frame function.*testGpu\(\) measures whether the GPU limits the game as well/ );
	assert.equal( hint( { held: 90, draws: 12345 } ), '' );
	assert.equal( hint( { held: 90 } ), '' );
	assert.equal( hint( { callback: 90 } ), '' );

} );

test( 'names the browser functions that took the time', () => {

	const text = ( more ) => describe( report( [ frame( { dt: 100, ...more } ) ] ) );
	assert.match( text( { callback: 90, inside: 90, upload: 90, calls: { upload: { texSubImage2D: 80, bufferData: 10 } } } ), /Copying data to the GPU, mostly in texSubImage2D\./ );
	assert.match( text( { callback: 99, inside: 99, read: 99, readWait: 98, calls: { read: { getError: 98 } } } ), /98%  The GPU could not keep up\. The page waited for it inside getError\./ );

} );

test( 'says what limits the game after the GPU', () => {

	const behind = { dt: 60, callback: 40, waited: 20, busy: 58, behind: true }, r = report( [ frame( behind ) ] );
	assert.deepEqual( r.causes[ 0 ].next, { cause: 'script', frameMs: 40 } );
	assert.deepEqual( report( [ frame( behind ), frame( { dt: 60, waited: 60 } ), frame( { ...behind, callback: 10, busy: 30 } ) ] ).causes.find( ( c ) => c.cause === 'gpu' ).next, { cause: 'script', frameMs: 40 } ); // only frames in which the GPU was the limit
	assert.equal( report( [ frame( { dt: 60, callback: 59, inside: 57, read: 57, readWait: 56, busy: 58, waited: 1, behind: true } ) ] ).causes[ 0 ].next.frameMs, 3 ); // waiting inside a question is not work of the page
	assert.match( describe( r ), /The page itself needs 40 ms per frame at the same time\. That is the next limit: the page's own JavaScript\./ );

} );

test( 'pictures that pile up are a slow GPU, although no frame is slow', () => {

	const game = ( finished, building ) => report( Array.from( { length: 180 }, ( _, i ) => frame( { dt: 1000 / 60, finished: finished( i ) ? 1 : 0, building: building ? 15 : 0 } ) ) );
	const r = game( ( i ) => i % 6 === 0 );
	assert.equal( r.main, 'gpu' );
	assert.equal( r.late, true );
	assert.equal( Math.round( r.gpuFps ), 10 );
	assert.match( describe( r ), /The GPU finished only 10 pictures per second.*paceFrames/ );
	assert.equal( game( ( i ) => i > 2 ).late, false );

	// Shaders are built behind a loading screen that goes on drawing.

	const loading = game( ( i ) => i % 60 === 0, true );
	assert.equal( loading.main, 'building' );
	assert.match( describe( loading ), /The GPU finished only 1 pictures per second.*Build all shaders behind the loading screen/ );

} );

test( 'advises paceFrames() for old pictures, but not if shaders are the reason', () => {

	const late = ( more ) => describe( report( Array.from( { length: 20 }, () => frame( { dt: 60, waited: 55, busy: 58, behind: true, drew: true, marked: true, finished: 1, lag: 180, ...more } ) ) ) );
	assert.match( late( {} ), /180 ms after the page has ordered it. That is how late the player sees a key press. paceFrames\(\) can shorten this, except for WebGL in Firefox\./ );
	assert.match( late( { building: 50 } ), /180 ms after the page has ordered it. That is how late the player sees a key press.$/m );

} );

test( 'ten minutes of frames are no problem', () => {

	const frames = Array.from( { length: 43200 }, ( _, i ) => frame( { dt: 16 + i % 3, callback: 5 } ) ), start = process.cpuUsage(), r = report( frames ), { user, system } = process.cpuUsage( start );
	assert.equal( r.frames, 43200 );
	assert.equal( r.usualFrameMs, 17 );
	assert.ok( user + system < 1.5e6, `${ ( user + system ) / 1000 } ms of the processor` );

} );
