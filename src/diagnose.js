/**
 * diagnose() - tells why a WebGL or WebGPU page stutters. Works with any engine, uses only standard browser functions.
 *
 *   import { diagnose } from 'stutterscope';
 *   const scope = diagnose();      // at the start, or later in a running game
 *   ...play...
 *   console.log( scope.text() );   // or scope.report() for the numbers
 *
 * How it works: every frame that takes longer than `slow` is split into the parts below. If the other frames are too slow
 * as well (`low`), they are split the same way. The parts are measured, not guessed. What is left over is time in which the page was idle. A light timer checks then whether the GPU still has unfinished frames ("gpu", or "building" if
 * shaders were among them). If it has none, or the page was busy elsewhere, the time is called "outside".
 */

const CAUSES = {
	shader: [ 'The page waited for shaders', 'Build shaders before play. In WebGL, do not read LINK_STATUS, uniforms or attributes right after linkProgram: use KHR_parallel_shader_compile, or a fenceSync where it is missing.' ],
	building: [ 'The browser was building shaders', 'Build all shaders behind the loading screen, or use fewer different ones.' ],
	pipeline: [ 'The page waited while creating WebGPU pipelines', 'Use createRenderPipelineAsync / createComputePipelineAsync, before play.' ],
	read: [ 'The page waited for an answer from the GPU', 'Avoid readPixels, getError, finish and getBufferSubData during play. Read through a pixel buffer and a fence.' ],
	upload: [ 'Copying data to the GPU', 'Upload less per frame: spread loading over frames, compress textures, update only what changed.' ],
	script: [ 'The page\'s own JavaScript', 'Record a CPU profile: game logic, scene updates or shader text generation take too long.' ],
	gpu: [ 'The GPU could not keep up', 'Draw fewer pixels (render scale, multisampling, effects) or limit waiting frames with paceFrames().' ],
	outside: [ 'Something outside the frame function', 'Timers, loading, decoding, garbage collection, or another program on the computer.' ]
};

const SHADER_QUERIES = [ 'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getShaderInfoLog', 'getUniformLocation', 'getAttribLocation', 'getActiveUniform', 'getActiveAttrib',
	'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniforms', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'uniformBlockBinding', 'validateProgram' ];
const READS = [ 'readPixels', 'finish', 'getError', 'getBufferSubData', 'clientWaitSync', 'getParameter', 'checkFramebufferStatus' ];
const UPLOADS = [ 'bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexImage2D', 'compressedTexSubImage2D', 'compressedTexImage3D', 'compressedTexSubImage3D' ];
const DRAWS = [ 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer' ];
const COMPLETION_STATUS_KHR = 0x91B1;

let active = null;

/**
 * @param {Object} [options]
 * @param {number} [options.slow=50] - A frame longer than this many milliseconds counts as slow.
 * @param {number} [options.low=20] - If the other frames take longer than this on average, the report explains them as well.
 * @return {{report: Function, text: Function, reset: Function, stop: Function}}
 */
export function diagnose( { slow = 50, low = 20 } = {} ) {

	if ( active !== null ) return active;

	const KEEP = 36000; // frames, 10 minutes at 60 per second
	const MUCH_DATA = 4 * 1048576; // bytes in one frame

	const now = () => performance.now();
	const undo = [], waiting = []; // waiting: frames the GPU has not finished
	const linked = new WeakSet(), sources = new Map(), texts = new WeakMap(), programs = new Map(), unused = new Set(); // unused: linked, but not drawn with yet
	const raf = window.requestAnimationFrame;
	let frames = [], frame = null, last = 0, lastTime = 0, inCallback = false, running = true, built = 0, repeated = 0, gl = null, queue = null, unmarked = false, context = null, device = null, gpuName = '';

	const begin = ( t ) => ( { t, dt: 0, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, upload: 0, bytes: 0, builds: 0, firstUse: false, drew: false, waited: 0, building: false, hidden: document.visibilityState !== 'visible', lag: null } );
	frame = begin( now() );

	const replace = ( proto, name, make ) => {

		if ( ! proto || typeof proto[ name ] !== 'function' ) return;
		const original = proto[ name ], own = Object.hasOwn( proto, name ), replacement = make( original );
		proto[ name ] = replacement;
		undo.push( () => { if ( proto[ name ] === replacement ) { if ( own ) proto[ name ] = original; else delete proto[ name ]; } } );

	};

	const add = ( part, start ) => { const ms = now() - start; frame[ part ] += ms; if ( inCallback ) frame.inside += ms; };
	const timed = ( proto, name, part, before ) => replace( proto, name, ( original ) => function () {

		if ( before ) before.call( this, arguments );
		const start = now();
		try { return original.apply( this, arguments ); } finally { add( part, start ); }

	} );

	// WebGL

	for ( const type of [ window.WebGLRenderingContext, window.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		for ( const name of SHADER_QUERIES ) replace( G, name, ( original ) => function ( object, value ) {

			// Only the first question after a build can wait. The readiness question of the extension never does.

			if ( value === COMPLETION_STATUS_KHR || object === null || linked.has( object ) === false ) return original.apply( this, arguments );
			const start = now();
			try { return original.apply( this, arguments ); } finally { add( 'shader', start ); }

		} );

		for ( const name of READS ) timed( G, name, 'read' );
		for ( const name of UPLOADS ) timed( G, name, 'upload', ( a ) => { for ( const x of a ) if ( x && x.byteLength > 0 ) frame.bytes += x.byteLength; } );
		for ( const name of DRAWS ) replace( G, name, ( original ) => function () { gl = context = this; queue = null; unmarked = frame.drew = true; return original.apply( this, arguments ); } );

		replace( G, 'shaderSource', ( original ) => function ( shader, text ) {

			if ( sources.has( text ) === false ) sources.set( text, sources.size );
			texts.set( shader, [ sources.get( text ) ] );
			return original.apply( this, arguments );

		} );
		replace( G, 'attachShader', ( original ) => function ( program, shader ) { texts.set( program, [ ...( texts.get( program ) || [] ), ...( texts.get( shader ) || [] ) ] ); return original.apply( this, arguments ); } );
		replace( G, 'compileShader', ( original ) => function ( shader ) { linked.add( shader ); return original.apply( this, arguments ); } );
		// Graphics drivers finish a shader when it is used for the first time, which can be many frames after the link.

		replace( G, 'useProgram', ( original ) => function ( program ) { if ( unused.size > 0 && unused.delete( program ) ) frame.firstUse = true; return original.apply( this, arguments ); } );
		replace( G, 'deleteProgram', ( original ) => function ( program ) { unused.delete( program ); return original.apply( this, arguments ); } );
		replace( G, 'linkProgram', ( original ) => function ( program ) {

			gl = this;
			unmarked = true;
			linked.add( program );
			unused.add( program );
			frame.builds ++;
			built ++;
			const key = ( texts.get( program ) || [] ).join(), count = programs.get( key ) || 0;
			if ( key !== '' && count > 0 ) repeated ++;
			programs.set( key, count + 1 );
			return original.apply( this, arguments );

		} );

	}

	// WebGPU

	const D = window.GPUDevice && window.GPUDevice.prototype, Q = window.GPUQueue && window.GPUQueue.prototype;
	const count = function () { device = this; frame.builds ++; built ++; };
	for ( const name of [ 'createRenderPipeline', 'createComputePipeline' ] ) { timed( D, name, 'pipeline', count ); replace( D, name + 'Async', ( original ) => function () { count.call( this ); return original.apply( this, arguments ); } ); }
	timed( Q, 'writeBuffer', 'upload', ( [ , , data, , size ] ) => { frame.bytes += size === undefined ? data.byteLength : size * ( data.BYTES_PER_ELEMENT || 1 ); } );
	timed( Q, 'writeTexture', 'upload', ( [ , data ] ) => { frame.bytes += data.byteLength; } );
	timed( Q, 'copyExternalImageToTexture', 'upload' );
	replace( Q, 'submit', ( original ) => function () { queue = this; gl = null; unmarked = frame.drew = true; return original.apply( this, arguments ); } );

	// Frames

	const finished = ( entry ) => {

		if ( entry.done === true || entry.sync === undefined ) return entry.done === true;
		return entry.gl.isContextLost() || entry.gl.getSyncParameter( entry.sync, entry.gl.SYNC_STATUS ) === entry.gl.SIGNALED;

	};

	const settle = () => {

		while ( waiting.length > 0 && finished( waiting[ 0 ] ) ) {

			const entry = waiting.shift();
			if ( entry.sync ) entry.gl.deleteSync( entry.sync );
			entry.frame.lag = now() - entry.start;

		}

	};

	// The timer runs only while frames are unfinished. A long gap between two calls means that the page was busy, so it is not counted.

	let timer = 0, lastPoll = 0;

	const poll = () => {

		const t = now(), gap = t - lastPoll;
		settle();
		if ( waiting.length > 0 && gap < 20 ) frame.waited += gap;
		lastPoll = t;
		timer = running && waiting.length > 0 ? setTimeout( poll, 4 ) : 0;

	};

	// Marks the end of the work the GPU got so far. This has to happen right after drawing: a browser can hold back the next frame until
	// the GPU has caught up, and then the wait would already be over.

	const mark = () => {

		if ( unmarked === false ) return;
		unmarked = false;

		const entry = { frame, start: now() };

		if ( queue !== null ) {

			queue.onSubmittedWorkDone().then( () => { entry.done = true; }, () => { entry.done = true; } );

		} else if ( gl.fenceSync !== undefined ) {

			entry.gl = gl;
			entry.sync = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
			gl.flush();
			if ( entry.sync === null ) return; // the context is lost

		} else {

			return; // WebGL 1 cannot tell when the GPU has finished

		}

		waiting.push( entry );
		if ( timer === 0 ) { lastPoll = now(); timer = setTimeout( poll, 4 ); }

	};

	const builds = ( f ) => f.builds > 0 || f.firstUse;
	const isBuilding = () => builds( frame ) || waiting.some( ( entry ) => builds( entry.frame ) ) || frames.slice( - 2 ).some( builds );

	// A frame lasts from the first callback of one browser frame to that of the next. The time the browser passes to the callback is not
	// used for this: after a stall it lies in the past, and an 80 ms stall would look like 50 ms.

	const next = ( time ) => {

		const t = now();

		mark(); // work outside requestAnimationFrame
		settle();

		frame.dt = t - last;
		frame.building = isBuilding();
		lastTime = time;

		if ( last > 0 && frame.hidden === false ) frames.push( frame );
		if ( frames.length > 1.2 * KEEP ) frames = frames.slice( - KEEP );

		last = t;
		frame = begin( t );

	};

	replace( window, 'requestAnimationFrame', ( original ) => function ( callback ) {

		return original.call( window, ( t ) => {

			if ( running && t > lastTime ) next( t );
			const start = now(), outer = inCallback;
			inCallback = true;
			try { callback( t ); } finally { inCallback = outer; if ( outer === false ) { mark(); frame.callback += now() - start; } }

		} );

	} );

	// Browsers stop hidden pages. That is no stutter.

	const hide = () => { frame.hidden = true; };
	document.addEventListener( 'visibilitychange', hide );
	undo.push( () => document.removeEventListener( 'visibilitychange', hide ) );

	const tick = ( t ) => { if ( running === false ) return; if ( t > lastTime ) next( t ); raf.call( window, tick ); };
	raf.call( window, tick );

	// Splits the time of these frames into its causes, the largest first.

	const explain = ( list ) => {

		const lost = Object.fromEntries( Object.keys( CAUSES ).map( ( key ) => [ key, { ms: 0, frames: 0, builds: 0, data: 0 } ] ) );
		let total = 0;

		for ( const f of list ) {

			const parts = { shader: f.shader, pipeline: f.pipeline, read: f.read, upload: f.upload, script: Math.max( 0, f.callback - f.inside ) };
			const sum = Object.values( parts ).reduce( ( a, b ) => a + b, 0 ), rest = Math.max( 0, f.dt - sum );

			// Clocks are not exact, so the parts can add up to slightly more than the frame.

			if ( sum > f.dt ) for ( const key of Object.keys( parts ) ) parts[ key ] *= f.dt / sum;

			parts[ f.building ? 'building' : 'gpu' ] = Math.min( rest, f.waited );
			parts.outside = rest - Math.min( rest, f.waited );

			for ( const [ key, ms ] of Object.entries( parts ) ) {

				lost[ key ].ms += ms;
				if ( f.builds > 0 ) lost[ key ].builds += ms;
				if ( f.bytes >= MUCH_DATA ) lost[ key ].data += ms;

			}

			lost[ Object.entries( parts ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] )[ 0 ][ 0 ] ].frames ++;
			total += f.dt;

		}

		// What else happened in the same frames. This is where to look first.

		const hint = ( cause, x ) => {

			if ( cause === 'script' && x.builds >= 0.5 * x.ms ) return `${ Math.round( 100 * x.builds / x.ms ) }% of this was in frames that also built shaders. Look at the shader generation first.`;
			if ( cause === 'gpu' && x.data >= 0.5 * x.ms ) return `${ Math.round( 100 * x.data / x.ms ) }% of this was in frames that also sent 4 MiB or more to the GPU. Look at the uploads first.`;
			return '';

		};

		return Object.entries( lost ).map( ( [ cause, x ] ) => ( { cause, share: x.ms / total, ms: Math.round( x.ms ), frames: x.frames, what: CAUSES[ cause ][ 0 ], fix: CAUSES[ cause ][ 1 ], hint: x.ms > 0 ? hint( cause, x ) : '' } ) )
			.filter( ( x ) => x.ms > 0 ).sort( ( a, b ) => b.ms - a.ms );

	};

	// Asked once, and only when a report is made, because the question can make the page wait.

	const findGpu = () => {

		if ( gpuName !== '' ) return gpuName;

		if ( device !== null && device.adapterInfo ) {

			gpuName = [ device.adapterInfo.vendor, device.adapterInfo.architecture, device.adapterInfo.description ].filter( Boolean ).join( ' ' );

		} else if ( context !== null && context.isContextLost() === false ) {

			const before = frame.read, inside = frame.inside;
			gpuName = String( context.getParameter( context.getExtension( 'WEBGL_debug_renderer_info' ) ? 0x9246 : context.RENDERER ) );
			frame.read = before;
			frame.inside = inside;

		}

		return gpuName;

	};

	// `seconds`: only the last part of the recording

	const report = ( seconds = Infinity ) => {

		const all = frames.filter( ( f ) => f.t + f.dt > now() - 1000 * seconds );

		// A freeze that is not over yet

		const since = now() - last;
		if ( last > 0 && since > slow && frame.hidden === false ) all.push( { ...frame, dt: since, building: isBuilding() } );

		const times = all.map( ( f ) => f.dt ).sort( ( a, b ) => a - b ), total = times.reduce( ( a, b ) => a + b, 0 );
		const usual = times.length > 0 ? times[ Math.floor( times.length / 2 ) ] : 0;
		const slowFrames = all.filter( ( f ) => f.dt > slow ), sum = ( list, value ) => list.reduce( ( a, f ) => a + value( f ), 0 );
		const others = all.filter( ( f ) => f.dt <= slow ), otherMs = others.length > 0 ? sum( others, ( f ) => f.dt ) / others.length : 0;
		const lags = all.map( ( f ) => f.lag ).filter( ( x ) => x !== null ).sort( ( a, b ) => a - b );

		const slowMs = sum( slowFrames, ( f ) => f.dt ), causes = explain( slowFrames ), otherCauses = otherMs > low ? explain( others ) : [];

		// A few stutters must not hide that all other frames are too slow.

		const steady = otherCauses.length > 0 && slowMs < 0.1 * total;

		return { main: ( steady ? otherCauses : causes )[ 0 ]?.cause ?? otherCauses[ 0 ]?.cause ?? null, steady, seconds: total / 1000, frames: all.length, drawnFrames: all.filter( ( f ) => f.drew ).length, fps: total > 0 ? 1000 * all.length / total : 0, usualFrameMs: usual, longestFrameMs: times.at( - 1 ) || 0,
			slowFrames: slowFrames.length, slowMs: Math.round( slowMs ), causes,
			otherFrameMs: otherMs, otherCauses,
			shadersBuilt: built, shadersBuiltTwice: repeated, framesWithBuilds: all.filter( ( f ) => f.builds > 0 ).length, mostUploadedMiB: Math.max( 0, ...all.map( ( f ) => f.bytes ) ) / 1048576, gpuLagMs: lags[ Math.floor( lags.length / 2 ) ] ?? null, gpuMeasured: lags.length > 0, gpu: findGpu(), canvas: context !== null ? [ context.drawingBufferWidth, context.drawingBufferHeight ] : null };

	};

	const text = ( seconds ) => {

		const r = report( seconds ), lines = [ `${ r.fps.toFixed( 1 ) } frames per second over ${ r.seconds.toFixed( 1 ) } s. ${ r.slowFrames } of ${ r.frames } frames took longer than ${ slow } ms, the longest ${ Math.round( r.longestFrameMs ) } ms.` ];
		const add = ( causes, of ) => {

			for ( const c of causes ) if ( c.share >= 0.05 ) lines.push( `${ String( Math.round( 100 * c.share ) ).padStart( 3 ) }% of ${ of }: ${ c.what }. ${ c.hint || c.fix }` );

		};

		if ( r.frames === 0 ) return 'Nothing recorded yet.';
		if ( /swiftshader|llvmpipe|softpipe|software|basic render/i.test( r.gpu ) ) lines.push( `The browser draws without a graphics chip (${ r.gpu }). Everything is slow then: check the browser's hardware acceleration and the graphics driver.` );
		if ( r.drawnFrames === 0 ) lines.push( 'No drawing was seen. A game that draws in a worker or inside another frame of the page has to be checked there.' );
		else if ( r.gpuMeasured === false ) lines.push( 'WebGL 1 cannot tell when the GPU has finished. A GPU that is too slow is therefore listed as "outside".' );
		else if ( r.drawnFrames < 0.9 * r.frames ) lines.push( `Only ${ r.drawnFrames } of these frames drew something.` );
		if ( r.steady === false ) add( r.causes, 'the slow time' );
		if ( r.otherCauses.length > 0 ) lines.push( `${ r.steady === false ? 'Even without these, it would run at only' : r.slowFrames > 0 ? 'The main problem is not the few slow frames. Without them it would still run at only' : 'It runs steadily, but only at' } ${ ( 1000 / r.otherFrameMs ).toFixed( 0 ) } frames per second.` );
		add( r.otherCauses, 'the usual frame time' );
		if ( r.steady ) add( r.causes, 'the few slow frames' );
		lines.push( `Shaders built: ${ r.shadersBuilt }${ r.shadersBuiltTwice > 0 ? `, ${ r.shadersBuiltTwice } of them with a text that had been built before` : '' }. Most data in one frame: ${ r.mostUploadedMiB.toFixed( 1 ) } MiB.` );
		return lines.join( '\n' );

	};

	const reset = () => { frames = []; built = 0; repeated = 0; };
	const stop = () => { running = false; while ( undo.length > 0 ) undo.pop()(); active = null; };

	return active = { report, text, reset, stop, frames: () => frames.slice() };

}
