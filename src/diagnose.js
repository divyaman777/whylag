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

import { createPatches } from './patches.js';
import { uploadSize } from './upload-size.js';
import { describe, split, summarize } from './explain.js';
import { testGpu } from './gpu-test.js';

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
export function diagnose( { slow = 50, low = 20 } = {} ) {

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
