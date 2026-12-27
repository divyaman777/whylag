// stutterscope: paste this into the console of a running web game. It adds a small panel that says why the game stutters.
// Nothing leaves your computer.
( () => {

globalThis.stutterscope?.close?.();

const { createPatches } = ( () => {

/**
 * Replaces browser functions and puts them back. All parts of the library share one list, so they can be started and stopped in any order.
 */

const owners = new WeakMap(); // object -> Map( name -> { original, own, layers, current } )

function createPatches() {

	const mine = [];

	// `make` gets the function to call and returns the replacement.

	const replace = ( owner, name, make ) => {

		if ( ! owner || typeof owner[ name ] !== 'function' ) return;

		if ( owners.has( owner ) === false ) owners.set( owner, new Map() );

		const names = owners.get( owner );
		let entry = names.get( name );

		// Other code may have put its own function on top meanwhile. Then that one is the original from now on.

		if ( entry === undefined || entry.current !== owner[ name ] ) {

			entry = { original: owner[ name ], own: Object.hasOwn( owner, name ), layers: [], current: owner[ name ] };
			names.set( name, entry );

		}

		entry.layers.push( make );
		mine.push( { owner, name, entry, make } );
		apply( owner, name, entry );

	};

	const restore = () => {

		while ( mine.length > 0 ) {

			const { owner, name, entry, make } = mine.pop();
			entry.layers.splice( entry.layers.indexOf( make ), 1 );
			if ( owner[ name ] === entry.current ) apply( owner, name, entry );

		}

	};

	return { replace, restore };

}

function apply( owner, name, entry ) {

	const { original, own, layers } = entry;
	let current = original;

	for ( const make of layers ) {

		current = make( current );

		// Some code looks at these two.

		Object.defineProperties( current, { name: { value: name, configurable: true }, length: { value: original.length, configurable: true } } );

	}

	try {

		if ( layers.length === 0 && own === false ) delete owner[ name ]; else owner[ name ] = current;

	} catch { /* a frozen object: it stays as it is */ }

	entry.current = owner[ name ];

}

return { createPatches };

} )();

const { uploadSize } = ( () => {

/**
 * How many bytes a call hands to the GPU. Games made with Unity or Godot pass their whole memory together with an offset and a length, so
 * the size of the array alone would be far too much. Pictures count with their size in the texture.
 */

const COMPONENTS = { 0x1902: 1, 0x1903: 1, 0x1906: 1, 0x1907: 3, 0x1908: 4, 0x1909: 1, 0x190A: 2, 0x8227: 2, 0x8228: 2, 0x8C40: 3, 0x8C42: 4, 0x8D94: 1, 0x8D98: 3, 0x8D99: 4 };
const TYPES = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2 };
const PACKED = { 0x8033: 2, 0x8034: 2, 0x8363: 2, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4, 0x84FA: 4, 0x8DAD: 8 }; // one value for the whole pixel

const pixelBytes = ( format, type ) => PACKED[ type ] || ( COMPONENTS[ format ] || 4 ) * ( TYPES[ type ] || 1 );

/** `offset` and `length` count elements of the array. A length of 0 or none means everything behind the offset. */
const arrayBytes = ( data, offset = 0, length = 0 ) => {

	if ( ! data || ! ( data.byteLength > 0 ) ) return 0; // nothing, or a place in a buffer that is on the GPU already
	const unit = data.BYTES_PER_ELEMENT || 1, left = Math.max( 0, data.byteLength - offset * unit );
	return length > 0 ? Math.min( left, length * unit ) : left;

};

const imageBytes = ( width, height, depth, format, type, data, offset ) => {

	if ( ! data || typeof data !== 'object' ) return 0;
	const bytes = width * height * depth * pixelBytes( format, type );
	return data.byteLength >= 0 ? Math.min( bytes, arrayBytes( data, offset ) ) : bytes;

};

const pictureBytes = ( source, format, type ) => {

	const width = source.displayWidth || source.videoWidth || source.naturalWidth || source.width, height = source.displayHeight || source.videoHeight || source.naturalHeight || source.height;
	return width * height * pixelBytes( format, type );

};

const extent = ( size ) => Symbol.iterator in size ? [ ...size ] : [ size.width, size.height, size.depthOrArrayLayers ];

/** Function name -> size, from the arguments of the call. The names are different in WebGL and WebGPU. */
const uploadSize = {

	bufferData: ( a ) => arrayBytes( a[ 1 ], a[ 3 ], a[ 4 ] ),
	bufferSubData: ( a ) => arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	texImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 5 ], a[ 3 ], a[ 4 ] ) : imageBytes( a[ 3 ], a[ 4 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texSubImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 6 ], a[ 4 ], a[ 5 ] ) : imageBytes( a[ 4 ], a[ 5 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texImage3D: ( a ) => imageBytes( a[ 3 ], a[ 4 ], a[ 5 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ] ),
	texSubImage3D: ( a ) => imageBytes( a[ 5 ], a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ], a[ 11 ] ),
	compressedTexImage2D: ( a ) => arrayBytes( a[ 6 ], a[ 7 ], a[ 8 ] ),
	compressedTexSubImage2D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexImage3D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexSubImage3D: ( a ) => arrayBytes( a[ 9 ], a[ 10 ], a[ 11 ] ),

	writeBuffer: ( a ) => a[ 4 ] === 0 ? 0 : arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	writeTexture: ( a ) => {

		const { offset = 0, bytesPerRow, rowsPerImage } = a[ 2 ] || {}, [ , height = 1, depth = 1 ] = extent( a[ 3 ] ), left = a[ 1 ].byteLength - offset;
		return bytesPerRow === undefined ? left : Math.min( left, bytesPerRow * ( rowsPerImage ?? height ) * depth );

	},
	copyExternalImageToTexture: ( a ) => {

		const [ width, height = 1, depth = 1 ] = extent( a[ 2 ] );
		return width * height * depth * 4;

	}

};

return { uploadSize };

} )();

const { CAUSES, split, summarize, describe } = ( () => {

/**
 * Turns recorded frames into an answer. No browser functions are used here.
 *
 * The rule behind it: every millisecond of a frame belongs to exactly one part, and the parts add up to the whole frame. What the page
 * did is timed. While it does nothing, a light timer looks whether the GPU still has unfinished work ("gpu", or "building" if new
 * shaders were among it) or not ("idle"). Time in which this timer could not run is left over: something else kept the page busy ("outside").
 *
 * A cause is meant to answer: how much faster would the frame be without it? Therefore waiting for an answer from the GPU is divided, see
 * split().
 */

const CAUSES = {
	shader: [ 'The page waited for shaders', 'Build shaders before play. In WebGL, do not use a program or ask for LINK_STATUS, uniforms or attributes right after linkProgram: wait with KHR_parallel_shader_compile, or with a fenceSync where it is missing.' ],
	building: [ 'The browser was building shaders', 'Build all shaders behind the loading screen, or use fewer different ones.' ],
	pipeline: [ 'The page waited while creating WebGPU pipelines', 'Use createRenderPipelineAsync / createComputePipelineAsync, before play.' ],
	read: [ 'The page waited for an answer from the GPU', 'Avoid readPixels, getError, finish and getBufferSubData during play. Read through a pixel buffer and a fence.' ],
	upload: [ 'Copying data to the GPU', 'Upload less per frame: spread loading over frames, compress textures, update only what changed.' ],
	script: [ 'The page\'s own JavaScript', 'Record a CPU profile: game logic, scene updates, many separate objects or shader text generation take too long.' ],
	gpu: [ 'The GPU could not keep up', 'Draw fewer pixels (render scale, multisampling, effects), less geometry or fewer draw calls. testGpu() measures which of them matters.' ],
	idle: [ 'Nothing was busy: the page and the GPU waited for the next picture', 'The browser, the screen or the game itself limits the frame rate: battery saver, a slow screen, a frame limit in the code. If the page needs only slightly more time than one refresh of the screen, a small saving is enough.' ],
	outside: [ 'The page was busy outside its frame function', 'Look at timers, events, loading, decoding, garbage collection and page layout, or at other programs on the computer.' ]
};

const MUCH_DATA = 4 * 1048576, BIG_READ = 1048576; // bytes in one frame
const add = ( list, value ) => list.reduce( ( sum, x ) => sum + value( x ), 0 );
const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];

/** Splits the time of one frame. The parts are never negative and add up to `f.dt`. */
function split( f ) {

	const parts = { shader: f.shader, building: 0, pipeline: f.pipeline, read: f.read, upload: f.upload, script: Math.max( 0, f.callback - f.inside ), gpu: 0, idle: 0, outside: 0 };
	const timed = add( Object.values( parts ), ( ms ) => ms ), working = f.building ? 'building' : 'gpu';

	// Clocks are not exact, some browsers count whole milliseconds. So the parts can add up to slightly more than the frame.

	if ( timed > f.dt ) for ( const cause of Object.keys( parts ) ) parts[ cause ] *= f.dt / timed;

	let left = Math.max( 0, f.dt - timed );
	const take = ( ms ) => { const taken = Math.min( left, ms ); left -= taken; return taken; };

	parts[ working ] = take( f.waited );
	parts.idle = take( f.idle );
	parts.outside = left;

	// A small read takes no time itself, it waits until the GPU has caught up. Without it, the page and the GPU would work side by side, and
	// the frame would take as long as the slower of the two. Only what that saves is the fault of the read. The rest is the GPU's own time.

	if ( f.readBytes < BIG_READ ) {

		const fault = Math.min( parts.read, f.dt - parts.read );
		parts[ working ] += parts.read - fault;
		parts.read = fault;

	}

	return parts;

}

/** The causes of these frames, the largest first. */
function explain( frames ) {

	const lost = {}, total = add( frames, ( f ) => f.dt );
	for ( const cause of Object.keys( CAUSES ) ) lost[ cause ] = { ms: 0, frames: 0, builds: 0, data: 0, blind: 0 };

	for ( const f of frames ) {

		const parts = Object.entries( split( f ) );

		for ( const [ cause, ms ] of parts ) {

			const x = lost[ cause ];
			x.ms += ms;
			if ( f.builds > 0 ) x.builds += ms;
			if ( f.bytes >= MUCH_DATA ) x.data += ms;
			if ( f.blind ) x.blind += ms;

		}

		lost[ parts.reduce( ( a, b ) => b[ 1 ] > a[ 1 ] ? b : a )[ 0 ] ].frames ++;

	}

	// What else happened in the same frames. This is where to look first.

	const hint = ( cause, x ) => {

		const percent = ( ms ) => `${ Math.round( 100 * ms / x.ms ) }% of this was in frames that also`;
		if ( cause === 'script' && x.builds >= 0.5 * x.ms ) return `${ percent( x.builds ) } built shaders. Look at the shader generation first.`;
		if ( cause === 'gpu' && x.data >= 0.5 * x.ms ) return `${ percent( x.data ) } sent 4 MiB or more to the GPU. Look at the uploads first.`;
		if ( cause === 'idle' && x.blind >= 0.5 * x.ms ) return 'The page was idle, but WebGL 1 does not show whether the GPU was busy. testGpu() finds out.';
		return '';

	};

	return Object.entries( lost ).filter( ( [ , x ] ) => x.ms > 0 ).sort( ( a, b ) => b[ 1 ].ms - a[ 1 ].ms )
		.map( ( [ cause, x ] ) => ( { cause, share: x.ms / total, ms: Math.round( x.ms ), frames: x.frames, what: CAUSES[ cause ][ 0 ], fix: CAUSES[ cause ][ 1 ], hint: hint( cause, x ) } ) );

}

/** @return {Object} What the recording says, in numbers. */
function summarize( frames, slow, low ) {

	const times = frames.map( ( f ) => f.dt ), total = add( times, ( ms ) => ms );
	const slowFrames = frames.filter( ( f ) => f.dt > slow ), others = frames.filter( ( f ) => f.dt <= slow ), drawn = frames.filter( ( f ) => f.drew );
	const slowMs = add( slowFrames, ( f ) => f.dt ), otherFrameMs = others.length > 0 ? add( others, ( f ) => f.dt ) / others.length : 0;
	const causes = explain( slowFrames ), otherCauses = otherFrameMs > low ? explain( others ) : [];
	const lags = frames.map( ( f ) => f.lag ).filter( ( ms ) => ms !== null );

	// A few stutters must not hide that all other frames are too slow.

	const steady = otherCauses.length > 0 && slowMs < 0.1 * total;

	return {
		main: ( steady ? otherCauses : causes )[ 0 ]?.cause ?? otherCauses[ 0 ]?.cause ?? null, steady,
		seconds: total / 1000, frames: frames.length, drawnFrames: drawn.length, fps: total > 0 ? 1000 * frames.length / total : 0,
		usualFrameMs: middle( times ) ?? 0, longestFrameMs: times.reduce( ( a, b ) => Math.max( a, b ), 0 ),
		slowFrames: slowFrames.length, slowMs: Math.round( slowMs ), causes, otherFrameMs, otherCauses,
		framesWithBuilds: frames.filter( ( f ) => f.builds > 0 ).length, mostUploadedMiB: frames.reduce( ( most, f ) => Math.max( most, f.bytes ), 0 ) / 1048576,
		drawCalls: middle( drawn.map( ( f ) => f.draws ) ) ?? 0, vertices: middle( drawn.map( ( f ) => f.vertices ) ) ?? 0,
		drawnOutside: drawn.filter( ( f ) => f.strays > 0 ).length, gpuLagMs: middle( lags ) ?? null, gpuMeasured: lags.length > 0
	};

}

/** @return {string} The same in plain words. */
function describe( r, slow ) {

	if ( r.frames === 0 ) return 'Nothing recorded yet.';

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' );
	const lines = [ `${ r.fps.toFixed( 1 ) } frames per second over ${ r.seconds.toFixed( 1 ) } s. ${ r.slowFrames } of ${ r.frames } frames took longer than ${ slow } ms, the longest ${ Math.round( r.longestFrameMs ) } ms.` ];
	const list = ( causes, of ) => {

		for ( const c of causes ) if ( c.share >= 0.05 ) lines.push( `${ String( Math.round( 100 * c.share ) ).padStart( 3 ) }% of ${ of }: ${ c.what }. ${ c.hint || c.fix }` );

	};

	if ( /swiftshader|llvmpipe|softpipe|software|basic render/i.test( r.gpu ) ) lines.push( `The browser draws without a graphics chip (${ r.gpu }). Everything is slow then: check the browser's hardware acceleration and the graphics driver.` );
	if ( r.drawnFrames === 0 ) lines.push( 'No drawing was seen. A game that draws in a worker or inside another frame of the page has to be checked there.' );
	else if ( r.drawnFrames < 0.9 * r.frames ) lines.push( `Only ${ r.drawnFrames } of these frames drew something.` );
	if ( r.drawnFrames > 0 && r.drawnOutside > 0.5 * r.drawnFrames ) lines.push( 'The game draws outside the frame functions this tool can see: it uses a timer, or it was started before this tool. Its own JavaScript is then listed as "outside".' );

	if ( r.steady === false ) list( r.causes, 'the slow time' );
	if ( r.otherCauses.length > 0 ) lines.push( `${ r.steady === false ? 'Even without these, it would run at only' : r.slowFrames > 0 ? 'The main problem is not the few slow frames. Without them it would still run at only' : 'It runs steadily, but only at' } ${ ( 1000 / r.otherFrameMs ).toFixed( 0 ) } frames per second.` );
	list( r.otherCauses, 'the usual frame time' );
	if ( r.steady ) list( r.causes, 'the few slow frames' );
	if ( r.gpuTest !== null ) lines.push( r.gpuTest.text );

	lines.push( `Usual frame: ${ count( r.drawCalls ) } draw calls, ${ count( r.vertices ) } vertices. Most data in one frame: ${ r.mostUploadedMiB.toFixed( 1 ) } MiB. Shaders built: ${ r.shadersBuilt }${ r.shadersBuiltTwice > 0 ? `, ${ r.shadersBuiltTwice } of them with a text that had been built before` : '' }.` );
	return lines.join( '\n' );

}

return { CAUSES, split, summarize, describe };

} )();

const { testGpu, judge } = ( () => {

/**
 * testGpu() - finds out what keeps the GPU busy, by leaving work out. The game goes on as usual and is drawn normally, then with almost no
 * pixels, then with one triangle per draw call as well. The time that disappears belongs to what was left out.
 *
 * It works in every browser and needs no timer queries. The picture is wrong for about three seconds. Pictures that the game draws only
 * once during that time, for example a shadow map that is never updated, stay wrong until the page is loaded again.
 */


const SCISSOR_BOX = 0x0C10, SCISSOR_TEST = 0x0C11;
const DRAWS = { drawArrays: [ 2 ], drawElements: [ 1 ], drawRangeElements: [ 3 ], drawArraysInstanced: [ 2, 3 ], drawElementsInstanced: [ 1, 4 ] }; // arguments: vertices, copies
const OTHERS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const ENOUGH = 8; // frames per step

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

/**
 * @param {Function} framesSince - Gives the recorded frames from a point in time on.
 * @param {Object} [options]
 * @param {number} [options.rounds=2] - How often the three steps are repeated, so that a change in the game does not look like a result.
 * @param {number} [options.seconds=0.5] - Length of a step.
 */
async function testGpu( framesSince, { rounds = 2, seconds = 0.5 } = {} ) {

	const root = globalThis, patches = createPatches(), { replace } = patches;
	const cut = new Map(); // context -> what the game has set there: { on, box, native }
	const feedback = new WeakSet(); // contexts that record vertices. They must get all of them, or the game goes on with wrong data.
	let step = 'normal';

	const shorten = ( args, vertices, copies ) => {

		const short = [ ...args ];
		short[ vertices ] = Math.min( short[ vertices ], 3 );
		if ( copies !== undefined ) short[ copies ] = Math.min( short[ copies ] ?? 1, 1 );
		return short;

	};

	for ( const type of [ root.WebGLRenderingContext, root.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		const native = { enable: G.enable, disable: G.disable, scissor: G.scissor, isEnabled: G.isEnabled, getParameter: G.getParameter };

		// Only one pixel may be drawn. What the game sets meanwhile is kept for later.

		const limit = ( gl ) => {

			if ( step === 'normal' || cut.has( gl ) || gl.isContextLost() ) return;
			cut.set( gl, { native, on: native.isEnabled.call( gl, SCISSOR_TEST ), box: native.getParameter.call( gl, SCISSOR_BOX ) } );
			native.enable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, 0, 0, 1, 1 );

		};

		for ( const name of [ 'enable', 'disable' ] ) replace( G, name, ( original ) => function ( what ) {

			if ( what === SCISSOR_TEST && cut.has( this ) ) cut.get( this ).on = name === 'enable'; else return original.apply( this, arguments );

		} );

		replace( G, 'scissor', ( original ) => function () { if ( cut.has( this ) ) cut.get( this ).box = [ ...arguments ]; else return original.apply( this, arguments ); } );
		replace( G, 'isEnabled', ( original ) => function ( what ) { return what === SCISSOR_TEST && cut.has( this ) ? cut.get( this ).on : original.apply( this, arguments ); } );
		replace( G, 'getParameter', ( original ) => function ( what ) {

			if ( cut.has( this ) && what === SCISSOR_TEST ) return cut.get( this ).on;
			if ( cut.has( this ) && what === SCISSOR_BOX ) return new Int32Array( cut.get( this ).box );
			return original.apply( this, arguments );

		} );

		replace( G, 'beginTransformFeedback', ( original ) => function () { feedback.add( this ); return original.apply( this, arguments ); } );
		replace( G, 'endTransformFeedback', ( original ) => function () { feedback.delete( this ); return original.apply( this, arguments ); } );

		for ( const name of OTHERS ) replace( G, name, ( original ) => function () { limit( this ); return original.apply( this, arguments ); } );
		for ( const [ name, [ vertices, copies ] ] of Object.entries( DRAWS ) ) replace( G, name, ( original ) => function () {

			limit( this );
			return original.apply( this, step === 'oneTriangle' && feedback.has( this ) === false ? shorten( arguments, vertices, copies ) : arguments );

		} );

	}

	const Encoder = root.GPUCommandEncoder?.prototype, Pass = root.GPURenderPassEncoder?.prototype, scissor = Pass?.setScissorRect;

	replace( Encoder, 'beginRenderPass', ( original ) => function () {

		const pass = original.apply( this, arguments );
		if ( step !== 'normal' ) scissor.call( pass, 0, 0, 1, 1 );
		return pass;

	} );
	replace( Pass, 'setScissorRect', ( original ) => function () { if ( step === 'normal' ) return original.apply( this, arguments ); } );
	for ( const name of [ 'draw', 'drawIndexed' ] ) replace( Pass, name, ( original ) => function () { return original.apply( this, step === 'oneTriangle' ? shorten( arguments, 0, 1 ) : arguments ); } );

	const undo = () => {

		for ( const [ gl, { native, on, box } ] of cut ) {

			if ( on === false ) native.disable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, ...box );

		}

		cut.clear();

	};

	// How long the GPU works on a frame. If frames wait in a row for it, that is the time from one to the next. If not, it is the time from
	// the end of the drawing until the GPU has finished, and the time the page itself has waited for it. The smaller of the two is right in
	// both cases.

	const cost = ( f ) => f.lag === null ? f.dt : Math.min( f.dt, f.lag + f.read );
	const drawn = ( since ) => framesSince( since ).filter( ( f ) => f.drew );
	const frames = { normal: [], noPixels: [], oneTriangle: [] };

	const until = async ( count, ms, limit ) => {

		const start = performance.now();
		while ( performance.now() - start < limit && ( performance.now() - start < ms || drawn( start ).length < count ) ) await wait( 20 );
		return drawn( start );

	};

	const begun = performance.now(), nothing = 'stutterscope: hardly anything was drawn during the GPU test. The game has to run and be visible.';

	try {

		for ( let i = 0; i < rounds && ( i === 0 || performance.now() - begun < 8000 ); i ++ ) for ( const name of Object.keys( frames ) ) {

			if ( name === 'normal' ) undo();
			step = name;
			if ( ( await until( 4, 100, 2000 ) ).length === 0 ) throw new Error( nothing ); // these frames may still wait for work from before
			frames[ name ].push( ...await until( ENOUGH, 1000 * seconds, 4000 ) );

		}

	} finally {

		step = 'normal';
		undo();
		patches.restore();

	}

	if ( Object.values( frames ).some( ( list ) => list.length < 3 ) ) throw new Error( nothing );

	const value = ( list, get ) => middle( list.map( get ) );
	const [ frameMs, withoutPixelsMs, oneTriangleMs ] = Object.values( frames ).map( ( list ) => value( list, cost ) );
	return judge( { frameMs, withoutPixelsMs, oneTriangleMs, wholeMs: value( frames.normal, ( f ) => f.dt ), draws: value( frames.normal, ( f ) => f.draws ), vertices: value( frames.normal, ( f ) => f.vertices ), bytes: value( frames.normal, ( f ) => f.bytes ) } );

}

/** What the three times mean. `main` is null if the GPU is not what limits the game. */
function judge( { frameMs, withoutPixelsMs, oneTriangleMs, wholeMs, draws, vertices, bytes } ) {

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' ), ms = ( n ) => n < 10 ? n.toFixed( 1 ) : n.toFixed( 0 );
	const pixels = Math.max( 0, frameMs - withoutPixelsMs ), geometry = Math.max( 0, Math.min( frameMs, withoutPixelsMs ) - oneTriangleMs ), commands = Math.max( 0, frameMs - pixels - geometry );
	const share = ( part ) => frameMs > 0 ? part / frameMs : 0, shares = { pixels: share( pixels ), geometry: share( geometry ), commands: share( commands ) };
	const main = frameMs < 0.7 * wholeMs ? null : Object.keys( shares ).reduce( ( a, b ) => shares[ b ] > shares[ a ] ? b : a );

	const advice = {
		pixels: 'The pixels cost the most: lower the render scale, switch off multisampling, or make full-screen effects, shadows and transparent layers cheaper.',
		geometry: `The geometry costs the most, ${ count( vertices ) } vertices per frame: use simpler models (levels of detail) and do not draw what nobody sees.`,
		commands: `Fewer pixels or simpler models would hardly help. What is left is the number of commands: ${ count( draws ) } draw calls${ bytes >= 1048576 ? ` and ${ ( bytes / 1048576 ).toFixed( 1 ) } MiB of new data` : '' } per frame. Merge objects that share a material, or use instancing.`
	};

	const text = `GPU test: the GPU works about ${ ms( frameMs ) } ms on a frame, ${ ms( withoutPixelsMs ) } ms without pixels, and ${ ms( oneTriangleMs ) } ms with only one triangle per draw call. `
		+ ( main === null ? `A frame takes ${ ms( wholeMs ) } ms, so the GPU is not what limits this game right now.` : advice[ main ] );

	return { frameMs, withoutPixelsMs, oneTriangleMs, main, shares, text };

}

return { testGpu, judge };

} )();

const { diagnose } = ( () => {

/**
 * diagnose() - tells why a WebGL or WebGPU game stutters. Works with any engine, uses only standard browser functions.
 *
 *   import { diagnose } from 'stutterscope';
 *   const scope = diagnose();      // at the start, or later in a running game. In the worker, if the game draws there.
 *   ...play...
 *   console.log( scope.text() );   // or scope.report() for the numbers
 *
 * It wraps the browser functions that can make a page wait and measures how long they take. How the time of a frame is split is
 * explained in explain.js.
 */


const SHADER_QUERIES = [ 'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getShaderInfoLog', 'getUniformLocation', 'getAttribLocation', 'getActiveUniform', 'getActiveAttrib',
	'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniforms', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getFragDataLocation', 'getTransformFeedbackVarying',
	'uniformBlockBinding', 'validateProgram' ];
const READS = [ 'readPixels', 'finish', 'getError', 'getBufferSubData', 'clientWaitSync', 'getParameter', 'getIndexedParameter', 'checkFramebufferStatus', 'getUniform', 'getVertexAttrib', 'getTexParameter',
	'getBufferParameter', 'getRenderbufferParameter', 'getFramebufferAttachmentParameter', 'getInternalformatParameter', 'getQueryParameter', 'isEnabled', 'isTexture', 'isBuffer' ];
const GL_UPLOADS = [ 'bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexImage2D', 'compressedTexSubImage2D', 'compressedTexImage3D', 'compressedTexSubImage3D' ];
const GL_FILLS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const GL_COPIES = [ 'generateMipmap', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D' ];

// Which arguments tell the number of vertices and of copies

const GL_DRAWS = { drawArrays: [ 2 ], drawElements: [ 1 ], drawRangeElements: [ 3 ], drawArraysInstanced: [ 2, 3 ], drawElementsInstanced: [ 1, 4 ],
	drawArraysInstancedANGLE: [ 2, 3 ], drawElementsInstancedANGLE: [ 1, 4 ], drawArraysInstancedBaseInstanceWEBGL: [ 2, 3 ], drawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 4 ] };

// The same for calls that draw many objects at once: the list of vertex counts, where it starts, the list of copies, where it starts, and the number of draws

const GL_MULTI_DRAWS = { multiDrawArraysWEBGL: [ 3, 4, - 1, - 1, 5 ], multiDrawElementsWEBGL: [ 1, 2, - 1, - 1, 6 ], multiDrawArraysInstancedWEBGL: [ 3, 4, 5, 6, 7 ], multiDrawElementsInstancedWEBGL: [ 1, 2, 6, 7, 8 ],
	multiDrawArraysInstancedBaseInstanceWEBGL: [ 3, 4, 5, 6, 9 ], multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 2, 6, 7, 12 ] };

const COMPLETION_STATUS_KHR = 0x91B1;
const KEEP = 36000; // frames, 10 minutes at 60 per second
const BEAT = 4, LATE = 12; // milliseconds, see rest()
const STUCK = 10000; // no GPU needs this long for a frame. The browser has lost the answer.

let active = null;

/**
 * @param {Object} [options]
 * @param {number} [options.slow=50] - A frame longer than this many milliseconds counts as slow.
 * @param {number} [options.low=20] - If the other frames take longer than this on average, the report explains them as well.
 * @return {Object} `report()`, `text()`, `testGpu()`, `frames()`, `reset()` and `stop()`. A second call gives the running recorder.
 */
function diagnose( { slow = 50, low = 20 } = {} ) {

	if ( active !== null ) return active;

	const root = globalThis, page = root.document; // a worker has no document
	const raf = root.requestAnimationFrame, later = root.setTimeout, now = () => performance.now();

	if ( typeof raf !== 'function' ) throw new Error( 'stutterscope: there is no requestAnimationFrame here. Start it in the page, or in the worker that draws.' );

	const patches = createPatches(), { replace } = patches;
	const linked = new WeakSet(), unused = new WeakSet(); // shaders the browser may still be working on; programs that were not used yet
	const texts = new Map(), parts = new WeakMap(), programs = new Map(); // to find shaders that are built twice
	const touched = new Set(), waiting = []; // contexts and queues that got work since the last mark; marks the GPU has not reached

	let frames = [], built = 0, repeated = 0, gpuTest = null, testing = null;
	let running = true, stopped = 0, last = 0, lastTime = - 1, hidden = false;
	let inCallback = false, callbackStart = 0, lastBeat = 0, elsewhere = 0; // elsewhere: measured outside the frame function since the last beat
	let context = null, device = null, gpuName = '';

	const begin = ( t ) => ( { t, dt: 0, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, upload: 0, waited: 0, idle: 0,
		bytes: 0, readBytes: 0, builds: 0, firstUse: false, draws: 0, vertices: 0, strays: 0, drew: false, blind: false, building: false, hidden, test: testing !== null, lag: null } );

	let frame = begin( now() );

	// Measuring

	const add = ( part, start ) => {

		const ms = now() - start;
		frame[ part ] += ms;
		if ( inCallback ) frame.inside += ms; else elsewhere += ms;

	};

	const timed = ( owner, name, part, before ) => replace( owner, name, ( original ) => function () {

		if ( before !== undefined ) before( this, arguments );
		const start = now();
		try { return original.apply( this, arguments ); } finally { add( part, start ); }

	} );

	const upload = ( owner, name ) => timed( owner, name, 'upload', ( target, args ) => {

		// The page's call must never fail because of this.

		try { frame.bytes += uploadSize[ name ]( args ) || 0; } catch { /* the browser will complain about the arguments itself */ }
		touched.add( target );

	} );

	const drew = ( target, draws, vertices ) => {

		touched.add( target );
		frame.drew = true;
		frame.draws += draws;
		frame.vertices += vertices || 0;
		if ( inCallback === false ) frame.strays ++;

	};

	const builds = ( target ) => { touched.add( target ); frame.builds ++; built ++; };

	// WebGL

	const watchDraws = ( owner, contextOf ) => {

		for ( const [ name, [ vertices, copies ] ] of Object.entries( GL_DRAWS ) ) replace( owner, name, ( original ) => function () {

			drew( contextOf( this ), 1, arguments[ vertices ] * ( copies === undefined ? 1 : arguments[ copies ] ) );
			return original.apply( this, arguments );

		} );

		for ( const [ name, [ list, from, copies, copiesFrom, number ] ] of Object.entries( GL_MULTI_DRAWS ) ) replace( owner, name, ( original ) => function () {

			let vertices = 0;
			for ( let i = 0; i < arguments[ number ]; i ++ ) vertices += arguments[ list ]?.[ arguments[ from ] + i ] * ( copies < 0 ? 1 : arguments[ copies ]?.[ arguments[ copiesFrom ] + i ] );
			drew( contextOf( this ), arguments[ number ] || 0, vertices );
			return original.apply( this, arguments );

		} );

	};

	const contextOfExtension = new WeakMap(), watched = new WeakSet();

	for ( const type of [ root.WebGLRenderingContext, root.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		for ( const name of SHADER_QUERIES ) replace( G, name, ( original ) => function ( object, value ) {

			// Only the first question after a build can wait. The readiness question of the extension never does.

			if ( value === COMPLETION_STATUS_KHR || linked.has( object ) === false ) return original.apply( this, arguments );
			const start = now();
			try { return original.apply( this, arguments ); } finally { add( 'shader', start ); }

		} );

		for ( const name of READS ) timed( G, name, 'read', name === 'readPixels' ? ( gl, a ) => { frame.readBytes += 4 * a[ 2 ] * a[ 3 ] || 0; } : name === 'getBufferSubData' ? ( gl, a ) => { frame.readBytes += a[ 2 ]?.byteLength || 0; } : undefined );
		for ( const name of GL_UPLOADS ) upload( G, name );
		for ( const name of GL_FILLS ) replace( G, name, ( original ) => function () { drew( this, 0, 0 ); return original.apply( this, arguments ); } );
		for ( const name of GL_COPIES ) replace( G, name, ( original ) => function () { touched.add( this ); return original.apply( this, arguments ); } );
		watchDraws( G, ( gl ) => context = gl );

		// Some extensions have drawing functions of their own.

		replace( G, 'getExtension', ( original ) => function () {

			const extension = original.apply( this, arguments ), owner = extension && Object.getPrototypeOf( extension );

			if ( owner && owner !== Object.prototype ) {

				contextOfExtension.set( extension, this );
				if ( watched.has( owner ) === false ) { watched.add( owner ); watchDraws( owner, ( x ) => context = contextOfExtension.get( x ) || context ); }

			}

			return extension;

		} );

		replace( G, 'shaderSource', ( original ) => function ( shader, text ) {

			if ( texts.size > 5000 ) { texts.clear(); programs.clear(); } // a page that never stops inventing shaders must not fill the memory
			if ( texts.has( text ) === false ) texts.set( text, texts.size );
			if ( shader ) parts.set( shader, [ texts.get( text ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'attachShader', ( original ) => function ( program, shader ) {

			if ( program && shader ) parts.set( program, [ ...( parts.get( program ) || [] ), ...( parts.get( shader ) || [] ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'compileShader', ( original ) => function ( shader ) {

			if ( shader ) linked.add( shader );
			return original.apply( this, arguments );

		} );

		replace( G, 'linkProgram', ( original ) => function ( program ) {

			if ( program ) {

				const key = ( parts.get( program ) || [] ).join(), before = programs.get( key ) || 0;
				if ( key !== '' && before > 0 ) repeated ++;
				programs.set( key, before + 1 );
				linked.add( program );
				unused.add( program );
				builds( this );

			}

			return original.apply( this, arguments );

		} );

		// Browsers check here whether the program was linked, and wait for it. Graphics drivers finish a shader when it is used for the first
		// time, which can be many frames after the link.

		replace( G, 'useProgram', ( original ) => function ( program ) {

			if ( unused.delete( program ) === false ) return original.apply( this, arguments );
			frame.firstUse = true;
			const start = now();
			try { return original.apply( this, arguments ); } finally { add( 'shader', start ); }

		} );

	}

	// WebGPU

	const gpu = ( name ) => root[ name ]?.prototype;
	const copies = ( n ) => n === undefined ? 1 : n;
	const bundled = new WeakMap(); // a bundle, or its encoder -> [ draws, vertices ]
	const Device = gpu( 'GPUDevice' ), Queue = gpu( 'GPUQueue' ), Pass = gpu( 'GPURenderPassEncoder' ), Bundle = gpu( 'GPURenderBundleEncoder' );

	const creates = ( target ) => { device = target; builds( target.queue ); };
	for ( const name of [ 'createRenderPipeline', 'createComputePipeline' ] ) {

		timed( Device, name, 'pipeline', creates );
		replace( Device, name + 'Async', ( original ) => function () { device = this; built ++; return original.apply( this, arguments ); } ); // nothing waits for these

	}

	for ( const name of [ 'writeBuffer', 'writeTexture', 'copyExternalImageToTexture' ] ) upload( Queue, name );
	timed( gpu( 'GPUBuffer' ), 'unmap', 'upload' );
	replace( Queue, 'submit', ( original ) => function () { drew( this, 0, 0 ); return original.apply( this, arguments ); } );

	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect' ] ) {

		const vertices = name.endsWith( 'Indirect' ) ? () => 0 : ( a ) => a[ 0 ] * copies( a[ 1 ] ); // indirect: only the GPU knows

		replace( Pass, name, ( original ) => function () { frame.draws ++; frame.vertices += vertices( arguments ) || 0; return original.apply( this, arguments ); } );
		replace( Bundle, name, ( original ) => function () {

			const [ draws, sum ] = bundled.get( this ) || [ 0, 0 ];
			bundled.set( this, [ draws + 1, sum + ( vertices( arguments ) || 0 ) ] );
			return original.apply( this, arguments );

		} );

	}

	replace( Bundle, 'finish', ( original ) => function () { const bundle = original.apply( this, arguments ); bundled.set( bundle, bundled.get( this ) ); return bundle; } );
	replace( Pass, 'executeBundles', ( original ) => function ( list ) {

		const all = [ ...list ]; // may be something that can be read only once
		for ( const bundle of all ) { const [ draws, vertices ] = bundled.get( bundle ) || [ 0, 0 ]; frame.draws += draws; frame.vertices += vertices; }
		return original.call( this, all );

	} );

	// The GPU: after each piece of work a mark is left behind, and later the browser is asked whether the GPU has reached it. The mark has to
	// follow right after drawing. A browser can hold back the next frame until the GPU has caught up, and then the wait would be over already.

	const mark = () => {

		for ( const target of touched ) {

			const entry = { frame, start: now(), end: 0, gl: null, sync: null };

			if ( target.onSubmittedWorkDone !== undefined ) {

				const done = () => { entry.end = now(); };
				target.onSubmittedWorkDone().then( done, done );

			} else if ( target.fenceSync !== undefined ) {

				entry.gl = target;
				entry.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
				target.flush();
				if ( entry.sync === null ) continue; // the context is lost

			} else {

				frame.blind = true; // WebGL 1 cannot tell when the GPU has finished
				continue;

			}

			waiting.push( entry );

		}

		touched.clear();

	};

	const reached = ( { gl, sync, start, end } ) => {

		if ( end > 0 || now() - start > STUCK ) return true;
		return sync !== null && ( gl.isContextLost() || gl.getSyncParameter( sync, gl.SYNC_STATUS ) === gl.SIGNALED );

	};

	const settle = () => {

		for ( let i = 0; i < waiting.length; i ++ ) {

			const entry = waiting[ i ];
			if ( reached( entry ) === false ) continue;
			if ( entry.sync !== null ) entry.gl.deleteSync( entry.sync );
			entry.frame.lag = Math.max( entry.frame.lag, ( entry.end || now() ) - entry.start );
			waiting.splice( i --, 1 );

		}

	};

	// The page has done nothing since the last beat. Did the GPU have work meanwhile? If it finished in between, nobody knows when: half of
	// the time counts then, which is right on average. A late beat means that something else kept the page busy. It began at some point
	// before the beat was due, on average after half of the interval.

	const rest = ( t ) => {

		const before = waiting.length > 0, gap = Math.max( 0, t - lastBeat - elsewhere ), free = gap > LATE ? BEAT / 2 : gap;
		settle();
		const busy = waiting.length > 0 ? 1 : before ? 0.5 : 0;
		frame.waited += free * busy;
		frame.idle += free * ( 1 - busy );
		lastBeat = t;
		elsewhere = 0;

	};

	const beat = () => {

		if ( running === false ) return;
		rest( now() );
		later.call( root, beat, BEAT );

	};

	// Frames

	const isNew = ( f ) => f.builds > 0 || f.firstUse;
	const isBuilding = () => isNew( frame ) || waiting.some( ( entry ) => isNew( entry.frame ) ) || frames.slice( - 2 ).some( isNew );

	// A frame lasts from the first callback of one browser frame to that of the next. The time the browser passes to the callback is not
	// used for this: after a stall it lies in the past, and an 80 ms stall would look like 50 ms.

	const next = ( time ) => {

		mark(); // work outside requestAnimationFrame
		const t = now();
		rest( t );

		frame.dt = t - last;
		frame.building = isBuilding();
		if ( last > 0 && frame.hidden === false ) frames.push( frame );
		if ( frames.length > 1.2 * KEEP ) frames = frames.slice( - KEEP );

		last = t;
		lastTime = time;
		frame = begin( t );

	};

	const run = ( callback, time ) => {

		if ( running === false ) return callback( time );
		if ( time !== lastTime ) next( time ); else rest( now() );

		inCallback = true;
		callbackStart = now();
		try { callback( time ); } finally { mark(); follow(); }

	};

	// An async frame function goes on after its first `await` in microtasks. These run right after it and belong to it. Their end is found by
	// queueing behind them, until nothing has happened for a while. This takes some millionths of a second.

	const follow = () => {

		let quiet = 0, seen = now();

		const check = () => {

			const t = now();
			quiet = t - seen > 0.05 || touched.size > 0 ? 0 : quiet + 1;
			seen = t;
			mark();
			if ( quiet < 32 ) { queueMicrotask( check ); return; }
			frame.callback += t - Math.max( callbackStart, frame.t );
			inCallback = false;
			lastBeat = t;
			elsewhere = 0;

		};

		queueMicrotask( check );

	};

	replace( root, 'requestAnimationFrame', ( original ) => function ( callback ) {

		if ( typeof callback !== 'function' ) return original.apply( root, arguments ); // the browser complains
		return original.call( root, ( time ) => run( callback, time ) );

	} );

	const tick = ( time ) => {

		if ( running === false ) return;
		if ( time !== lastTime ) next( time );
		raf.call( root, tick );

	};

	// Browsers stop hidden pages. That is no stutter.

	const hide = () => { hidden = page.visibilityState !== 'visible'; frame.hidden = true; };

	if ( page ) {

		hidden = frame.hidden = page.visibilityState !== 'visible';
		page.addEventListener( 'visibilitychange', hide );

	}

	raf.call( root, tick );
	lastBeat = now();
	later.call( root, beat, BEAT );

	// Asked once, and only when a report is made, because the question can make the page wait.

	const findGpu = () => {

		if ( gpuName !== '' ) return gpuName;

		if ( device !== null && device.adapterInfo ) {

			gpuName = [ device.adapterInfo.vendor, device.adapterInfo.architecture, device.adapterInfo.description ].filter( Boolean ).join( ' ' );

		} else if ( context !== null && context.isContextLost() === false ) {

			const { read, inside } = frame, before = elsewhere;
			gpuName = String( context.getParameter( context.RENDERER ) );
			if ( /^(webkit webgl|mozilla)$/i.test( gpuName ) && context.getExtension( 'WEBGL_debug_renderer_info' ) !== null ) gpuName = String( context.getParameter( 0x9246 ) );
			Object.assign( frame, { read, inside } );
			elsewhere = before;

		}

		return gpuName;

	};

	const clock = () => running ? now() : stopped;

	/** `seconds`: only the last part of the recording */
	const recorded = ( seconds = Infinity ) => {

		const t = clock(), list = frames.filter( ( f ) => f.t + f.dt > t - 1000 * seconds && f.test === false );

		// A freeze that is not over yet

		if ( last > 0 && t - last > slow && frame.hidden === false && frame.test === false ) list.push( { ...frame, dt: t - last, building: isBuilding(), callback: frame.callback + ( inCallback ? t - Math.max( callbackStart, frame.t ) : 0 ) } );
		return list;

	};

	const report = ( seconds ) => ( { ...summarize( recorded( seconds ), slow, low ), shadersBuilt: built, shadersBuiltTwice: repeated, gpuTest,
		gpu: findGpu(), canvas: context !== null ? [ context.drawingBufferWidth, context.drawingBufferHeight ] : null } );

	const reset = () => {

		frames = [];
		built = repeated = 0;
		gpuTest = null;
		last = lastBeat = now();
		elsewhere = 0;
		frame = begin( last );

	};

	// The frames of the test are drawn differently on purpose. They are not part of the recording.

	const test = async ( options ) => {

		if ( running === false ) throw new Error( 'stutterscope: this recorder has been stopped.' );
		frame.test = true;

		try {

			return gpuTest = await testGpu( ( since ) => frames.filter( ( f ) => f.t >= since ), options );

		} finally {

			testing = null; // the frame that has begun already still belongs to the test

		}

	};

	const stop = () => {

		if ( running === false ) return;
		stopped = now();
		running = false;
		active = null;
		patches.restore();
		if ( page ) page.removeEventListener( 'visibilitychange', hide );
		for ( const { gl, sync } of waiting.splice( 0 ) ) if ( sync !== null ) gl.deleteSync( sync );

	};

	return active = {
		report, reset, stop,
		text: ( seconds ) => describe( report( seconds ), slow ),
		frames: ( seconds ) => recorded( seconds ).map( ( f ) => ( { start: f.t, ms: f.dt, parts: split( f ), drawCalls: f.draws, vertices: f.vertices, uploadedBytes: f.bytes, shadersBuilt: f.builds, gpuLagMs: f.lag } ) ),
		testGpu: ( options ) => testing ??= test( options )
	};

}

return { diagnose };

} )();

const { showPanel } = ( () => {

/**
 * showPanel() - shows the answer of diagnose() on top of the page and refreshes it every two seconds.
 *
 * @param {Object} [options] - `seconds`: how far to look back (default 20), and the options of diagnose().
 * @return {{scope: Object, close: Function}}
 */


function showPanel( { seconds = 20, ...options } = {} ) {

	const scope = diagnose( options ), box = document.createElement( 'section' ), output = document.createElement( 'div' ), aborter = new AbortController(), { signal } = aborter;
	box.setAttribute( 'aria-label', 'stutterscope' );
	box.style.cssText = 'position:fixed;inset:auto auto 8px 8px;z-index:2147483647;margin:0;max-width:min(560px,calc(100vw - 40px));max-height:calc(100vh - 40px);overflow:auto;box-sizing:border-box;padding:10px 12px;border:0;border-radius:6px;background:#111d;color:#fff;font:13px/1.45 system-ui,sans-serif;white-space:pre-wrap;text-align:left';
	box.append( output );

	const button = ( label, action ) => {

		const b = document.createElement( 'button' );
		b.type = 'button';
		b.textContent = label;
		b.style.cssText = 'margin:8px 8px 0 0;padding:4px 10px;border:1px solid #888;border-radius:4px;background:#333;color:#fff;font:inherit;cursor:pointer';
		b.addEventListener( 'click', action );
		box.append( b );
		return b;

	};

	let message = '', testing = false;

	const refresh = () => {

		if ( testing ) return;
		output.textContent = scope.text( seconds ) + message;
		const r = scope.report( seconds );
		test.hidden = [ ...r.causes, ...r.otherCauses ].some( ( c ) => ( c.cause === 'gpu' || c.cause === 'read' || c.cause === 'idle' ) && c.share >= 0.2 ) === false;

	};

	const test = button( 'Test the GPU', async () => {

		if ( testing ) return;
		testing = true;
		message = '';
		output.textContent = 'Testing the GPU for a few seconds. The picture is wrong meanwhile, this is intended.';
		try { await scope.testGpu(); } catch ( error ) { message = '\n' + error.message; }
		testing = false;
		refresh();

	} );

	const copy = button( 'Copy full report', async () => {

		const text = scope.text();
		try { await navigator.clipboard.writeText( text ); copy.textContent = 'Copied'; } catch { console.log( text ); copy.textContent = 'See the console'; }
		setTimeout( () => { copy.textContent = 'Copy full report'; }, 1500 );

	} );

	button( 'Start again', () => { message = ''; scope.reset(); refresh(); } );

	const timer = setInterval( refresh, 2000 );
	const close = () => { clearInterval( timer ); aborter.abort(); box.remove(); scope.stop(); };
	button( 'Close', close );

	// Keep clicks and keys away from the game.

	for ( const type of [ 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel', 'touchstart', 'touchend', 'keydown', 'keyup' ] ) box.addEventListener( type, ( event ) => event.stopPropagation() );

	refresh();
	( document.body || document.documentElement ).append( box );

	// As a popover the panel can be seen above a game that fills the whole screen. It has to be shown again after every change.

	if ( typeof box.showPopover === 'function' ) {

		box.popover = 'manual';
		const show = () => { if ( box.isConnected ) { if ( box.matches( ':popover-open' ) ) box.hidePopover(); box.showPopover(); } };
		show();
		document.addEventListener( 'fullscreenchange', show, { signal } );

	}

	return { scope, close };

}

return { showPanel };

} )();

const { paceFrames } = ( () => {

/**
 * paceFrames() - keeps the GPU queue short, so that the game reacts quickly and does not freeze in bursts when the GPU is too slow.
 *
 *   import { paceFrames } from 'stutterscope';
 *   const pacing = paceFrames();   // before the game starts its loop
 *
 * Browsers let a page prepare new frames while many older ones still wait for the GPU. The player then sees an old picture. This function
 * skips a call of the game loop as long as `maxFrames` drawn frames are unfinished. It does not make the GPU faster.
 *
 * Uses only standard functions: fenceSync in WebGL 2, queue.onSubmittedWorkDone in WebGPU. In WebGL 1 it does nothing. Only loops that draw
 * are held back.
 *
 * @param {Object} [options]
 * @param {number} [options.maxFrames=2] - Frames that may wait for the GPU.
 * @return {{skipped: number, stop: Function}}
 */


const TOO_LONG = 2000; // milliseconds. Rather an old picture than a game that stands still, whatever the reason.

function paceFrames( { maxFrames = 2 } = {} ) {

	const root = globalThis, raf = root.requestAnimationFrame, caf = root.cancelAnimationFrame, { replace, restore } = createPatches();
	const waiting = [], calls = new Map(), drawing = new WeakSet(); // calls: our number -> the browser's number
	const pacing = { skipped: 0, stop: () => { stopped = true; restore(); } };
	let used = new Set(), current = null, next = - 1, stopped = false;

	const G = root.WebGL2RenderingContext?.prototype;
	for ( const name of [ 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer' ] ) replace( G, name, ( original ) => function () { used.add( this ); return original.apply( this, arguments ); } );
	replace( root.GPUQueue?.prototype, 'submit', ( original ) => function () { used.add( this ); return original.apply( this, arguments ); } );

	const isDone = ( { start, done, gl, sync } ) => done || performance.now() - start > TOO_LONG || ( sync !== null && ( gl.isContextLost() || gl.getSyncParameter( sync, gl.SYNC_STATUS ) === gl.SIGNALED ) );

	const isFull = () => {

		while ( waiting.length > 0 && waiting[ 0 ].every( isDone ) ) for ( const { gl, sync } of waiting.shift() ) if ( sync !== null ) gl.deleteSync( sync );
		return waiting.length >= maxFrames;

	};

	const drawn = () => {

		const frame = [];

		for ( const target of used ) {

			const entry = { start: performance.now(), done: false, gl: null, sync: null };

			if ( target.fenceSync === undefined ) {

				const done = () => { entry.done = true; };
				target.onSubmittedWorkDone().then( done, done );

			} else {

				entry.gl = target;
				entry.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
				target.flush();
				if ( entry.sync === null ) continue; // the context is lost

			}

			frame.push( entry );

		}

		if ( frame.length > 0 ) waiting.push( frame );

	};

	replace( root, 'requestAnimationFrame', () => function ( callback ) {

		if ( typeof callback !== 'function' ) return raf.apply( root, arguments ); // the browser complains

		// Some games pass a new function every time. A loop that was started by a drawing one belongs to it.

		const id = next --, parent = current, own = { draws: false }; // negative: never the same as a number the browser gives out

		const tick = ( time ) => {

			if ( stopped === false && ( drawing.has( callback ) || parent?.draws ) && isFull() ) {

				pacing.skipped ++;
				calls.set( id, raf.call( root, tick ) );
				return;

			}

			calls.delete( id );
			used = new Set();
			current = own;

			try { callback( time ); } finally {

				current = null;
				if ( stopped === false && used.size > 0 ) { own.draws = true; drawing.add( callback ); drawn(); }

			}

		};

		calls.set( id, raf.call( root, tick ) );
		return id;

	} );

	replace( root, 'cancelAnimationFrame', () => ( id ) => {

		caf.call( root, calls.has( id ) ? calls.get( id ) : id );
		calls.delete( id );

	} );

	return pacing;

}

return { paceFrames };

} )();

const auto = globalThis.stutterscopeOptions || {};
globalThis.stutterscope = { diagnose, showPanel, paceFrames, ...( auto.panel === false || ! globalThis.document ? { scope: diagnose( auto ) } : showPanel( auto ) ) };

} )();
