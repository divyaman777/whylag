import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uploadSize } from '../../src/upload-size.js';
import { createPatches } from '../../src/patches.js';
import { describe, split, summarize } from '../../src/explain.js';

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
		[ 'texSubImage2D', [ 0, 0, 0, 0, RGBA, BYTE, { width: 10, height: 10 } ], 400 ],
		[ 'texSubImage2D', [ 0, 0, 0, 0, 10, 10, RED, BYTE, heap, 0 ], 100 ],
		[ 'texImage3D', [ 0, 0, RGBA, 8, 8, 8, 0, RGBA, BYTE, heap, 0 ], 2048 ],
		[ 'texSubImage3D', [ 0, 0, 0, 0, 0, 8, 8, 8, RED, BYTE, heap, 0 ], 512 ],
		[ 'compressedTexImage2D', [ 0, 0, 0, 64, 64, 0, heap, 77, 2048 ], 2048 ],
		[ 'compressedTexImage2D', [ 0, 0, 0, 64, 64, 0, new Uint8Array( 2048 ) ], 2048 ],
		[ 'compressedTexSubImage2D', [ 0, 0, 0, 0, 64, 64, 0, heap, 77, 2048 ], 2048 ],
		[ 'compressedTexImage3D', [ 0, 0, 0, 64, 64, 2, 0, heap, 77, 4096 ], 4096 ],
		[ 'compressedTexSubImage3D', [ 0, 0, 0, 0, 0, 64, 64, 2, 0, heap, 77, 4096 ], 4096 ],
		[ 'writeBuffer', [ {}, 0, floats ], 4000 ],
		[ 'writeBuffer', [ {}, 0, floats, 10 ], 3960 ],
		[ 'writeBuffer', [ {}, 0, floats, 10, 20 ], 80 ],
		[ 'writeBuffer', [ {}, 0, floats, 10, 0 ], 0 ],
		[ 'writeBuffer', [ {}, 0, floats.buffer, 10, 20 ], 20 ],
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256 }, [ 64, 32 ] ], 8192 ],
		[ 'writeTexture', [ {}, heap, { bytesPerRow: 256, rowsPerImage: 32 }, { width: 64, height: 32, depthOrArrayLayers: 3 } ], 24576 ],
		[ 'writeTexture', [ {}, new Uint8Array( 300 ), { offset: 44 }, [ 64 ] ], 256 ],
		[ 'copyExternalImageToTexture', [ {}, {}, { width: 100, height: 50 } ], 20000 ],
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

const frame = ( more ) => ( { t: 0, dt: 10, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, upload: 0, waited: 0, idle: 0, bytes: 0, readBytes: 0, builds: 0, draws: 1, vertices: 3, strays: 0, drew: true, blind: false, building: false, lag: null, ...more } );
const report = ( frames ) => ( { ...summarize( frames, 50, 20 ), shadersBuilt: 0, shadersBuiltTwice: 0, gpuTest: null, gpu: 'Fake GPU', canvas: null } );

test( 'clocks that count whole milliseconds do not give more than the frame', () => {

	const parts = split( frame( { callback: 12, inside: 4, upload: 4, waited: 5, idle: 5 } ) );
	assert.equal( Object.values( parts ).reduce( ( a, b ) => a + b ), 10 );
	assert.ok( Object.values( parts ).every( ( ms ) => ms >= 0 ) );

} );

test( 'a big read keeps its whole time, a small one only what it costs', () => {

	assert.equal( split( frame( { dt: 50, callback: 45, inside: 45, read: 45, readBytes: 4 } ) ).read, 5 );
	assert.equal( split( frame( { dt: 50, callback: 45, inside: 45, read: 45, readBytes: 4 } ) ).gpu, 40 );
	assert.equal( split( frame( { dt: 50, callback: 45, inside: 45, read: 45, readBytes: 32e6 } ) ).read, 45 );

} );

test( 'a few stutters do not hide that every frame is slow', () => {

	const frames = [ ...Array.from( { length: 100 }, () => frame( { dt: 28, waited: 27 } ) ), frame( { dt: 90, callback: 80 } ) ], r = report( frames ), text = describe( r, 50 );
	assert.equal( r.steady, true );
	assert.equal( r.main, 'gpu' );
	assert.equal( r.causes[ 0 ].cause, 'script' );
	assert.ok( text.indexOf( 'The GPU could not keep up' ) < text.indexOf( 'own JavaScript' ) );
	assert.match( text, /Without them it would still run at only 36 frames per second/ );

} );

test( 'a report of nothing', () => {

	assert.equal( describe( report( [] ), 50 ), 'Nothing recorded yet.' );
	assert.equal( report( [] ).main, null );
	assert.match( describe( report( [ frame( { drew: false } ) ] ), 50 ), /No drawing was seen/ );

} );

test( 'hints tell where to look first', () => {

	const hint = ( more ) => report( [ frame( { dt: 100, ...more } ) ] ).causes[ 0 ].hint;
	assert.match( hint( { callback: 90, builds: 1 } ), /shader generation first/ );
	assert.match( hint( { waited: 90, bytes: 5e6 } ), /uploads first/ );
	assert.match( hint( { idle: 90, blind: true } ), /WebGL 1/ );
	assert.equal( hint( { callback: 90 } ), '' );

} );

test( 'ten minutes of frames are no problem', () => {

	const frames = Array.from( { length: 43200 }, ( _, i ) => frame( { dt: 16 + i % 3, callback: 5 } ) ), start = performance.now(), r = report( frames );
	assert.equal( r.frames, 43200 );
	assert.equal( r.usualFrameMs, 17 );
	assert.ok( performance.now() - start < 1000 );

} );
