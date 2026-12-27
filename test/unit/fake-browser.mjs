// A browser without a screen for the unit tests. Time passes only when a test says so, and the fake keeps its own exact books about where
// every millisecond went (`truth`). So the answers of the library can be checked against the truth, not against a measurement.

const flush = () => new Promise( setImmediate.bind( globalThis ) ); // runs all microtasks, also those that queue new ones

export function fakeBrowser( { refresh = 10, webgl1 = false, worker = false, ahead = 1 } = {} ) {

	const b = {
		time: 1000, gpuFree: 0, refresh, truth: { shader: 0, read: 0, upload: 0, script: 0, gpu: 0, idle: 0, outside: 0 },
		cost: { command: 0, vertex: 0, pixels: 0, build: 0, mib: 0 }, // milliseconds per draw call, per vertex, per draw that fills the screen, per shader, per MiB
		errors: [], calls: []
	};

	let where = 'outside', timers = [], frames = new Map(), ids = 0, lastFrame = 0, ends = [], drew = false;

	/** The page works for this long. */
	b.busy = ( ms, part = where ) => { b.time += ms; b.truth[ part ] += ms; };
	const gpu = ( ms ) => { b.gpuFree = Math.max( b.gpuFree, b.time ) + ms; };
	const waitUntil = ( time, part ) => { if ( time > b.time ) b.busy( time - b.time, part ); };

	const jump = ( time ) => {

		if ( time <= b.time ) return;
		const working = Math.min( time, Math.max( b.gpuFree, b.time ) ) - b.time;
		b.truth.gpu += working;
		b.truth.idle += time - b.time - working;
		b.time = time;

	};

	const call = async ( part, callback, ...args ) => {

		where = part;
		try { callback( ...args ); } catch ( error ) { b.errors.push( error ); }
		await flush();
		where = 'outside';

	};

	/** Lets this much time pass. */
	b.run = async ( ms ) => {

		const end = b.time + ms;

		for ( ;; ) {

			timers.sort( ( x, y ) => x.time - y.time || x.id - y.id );
			const timer = timers.length > 0 ? timers[ 0 ].time : Infinity;
			const gate = ends.length > ahead ? ends[ ends.length - 1 - ahead ] : 0; // too many pictures are still waiting for the GPU
			const frame = frames.size > 0 ? Math.max( lastFrame + b.refresh, gate ) : Infinity;
			const event = Math.max( b.time, Math.min( timer, frame ) );
			if ( event > end ) { jump( end ); return; }
			jump( event );

			if ( frame <= timer ) {

				const list = [ ...frames ];
				lastFrame = b.time;
				drew = false;
				frames = new Map( list );
				for ( const [ id, callback ] of list ) if ( frames.delete( id ) ) await call( 'script', callback, b.time - b.time % 1 );
				if ( drew ) { ends.push( b.gpuFree ); if ( ends.length > 10 ) ends.shift(); }

			} else await call( 'outside', timers.shift().callback );

		}

	};

	// Browser functions

	const page = Object.assign( new EventTarget(), { visibilityState: 'visible' } );
	b.show = ( visible ) => { page.visibilityState = visible ? 'visible' : 'hidden'; page.dispatchEvent( new Event( 'visibilitychange' ) ); };

	class Context {

		constructor() { this.lost = false; this.scissored = false; this.on = false; this.box = [ 0, 0, 1280, 720 ]; this.drawingBufferWidth = 1280; this.drawingBufferHeight = 720; }
		isContextLost() { return this.lost; }
		flush() {}
		getExtension( name ) { return name === 'WEBGL_multi_draw' ? multiDraw : null; }
		getParameter( name ) { b.calls.push( [ 'getParameter', name ] ); return name === this.RENDERER ? 'Fake GPU 1' : name === 0x0C10 ? new Int32Array( this.box ) : null; }
		isEnabled( name ) { return name === 0x0C11 ? this.on : false; }
		enable( name ) { if ( name === 0x0C11 ) this.on = true; }
		disable( name ) { if ( name === 0x0C11 ) this.on = false; }
		scissor( ...box ) { this.box = box; }
		work( vertices ) { drew = true; b.calls.push( [ 'draw', vertices ] ); gpu( b.cost.command + b.cost.vertex * vertices + ( this.on && this.box[ 2 ] * this.box[ 3 ] <= 1 ? 0 : b.cost.pixels ) ); }
		clear() { drew = true; }
		drawArrays( mode, first, count ) { this.work( count ); }
		drawElements( mode, count, type, offset ) { this.work( count ); } // eslint-disable-line no-unused-vars
		drawArraysInstanced( mode, first, count, copies ) { this.work( count * copies ); }
		drawElementsInstanced( mode, count, type, offset, copies ) { this.work( count * copies ); }
		createProgram() { return { ready: 0 }; }
		createShader() { return {}; }
		shaderSource() {}
		compileShader() {}
		attachShader() {}
		deleteProgram() {}
		linkProgram( program ) { program.ready = Math.max( b.gpuFree, b.time ) + b.cost.build; b.gpuFree = program.ready; } // the browser builds and draws in one thread
		getProgramParameter( program, name ) { if ( name === 0x91B1 ) return program.ready <= b.time; waitUntil( program.ready, 'shader' ); return true; }
		useProgram( program ) { if ( program ) waitUntil( program.ready, 'shader' ); }
		readPixels() { waitUntil( b.gpuFree, 'read' ); }
		bufferData( target, data ) { b.busy( b.cost.mib * data.byteLength / 1048576, 'upload' ); }
		bufferSubData( target, offset, data, from = 0, length = 0 ) { b.busy( b.cost.mib * ( length || data.byteLength - from ) / 1048576, 'upload' ); }
		beginTransformFeedback() {}
		endTransformFeedback() {}

	}

	Object.assign( Context.prototype, { RENDERER: 0x1F01, LINK_STATUS: 0x8B82, SCISSOR_TEST: 0x0C11, SCISSOR_BOX: 0x0C10, SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119 } );

	class Context2 extends Context {}

	Object.assign( Context2.prototype, {
		...Object.fromEntries( Object.getOwnPropertyNames( Context.prototype ).filter( ( name ) => name !== 'constructor' ).map( ( name ) => [ name, Context.prototype[ name ] ] ) ),
		fenceSync() { return this.lost ? null : { time: b.gpuFree }; },
		deleteSync( sync ) { sync.deleted = true; },
		getSyncParameter( sync ) { if ( sync.deleted ) throw new Error( 'deleted' ); return b.time >= sync.time ? this.SIGNALED : 0; }
	} );

	const multiDraw = Object.create( { multiDrawElementsWEBGL( mode, counts, from, type, offsets, offsetsFrom, number ) { for ( let i = 0; i < number; i ++ ) b.context.work( counts[ from + i ] ); } } );

	const globals = {
		performance: { now: () => b.time },
		requestAnimationFrame( callback ) { if ( typeof callback !== 'function' ) throw new TypeError( 'not a function' ); frames.set( ++ ids, callback ); return ids; },
		cancelAnimationFrame( id ) { frames.delete( id ); },
		setTimeout( callback, ms = 0 ) { timers.push( { id: ++ ids, time: b.time + ms, callback } ); return ids; },
		clearTimeout( id ) { timers = timers.filter( ( t ) => t.id !== id ); },
		document: worker ? undefined : page,
		WebGLRenderingContext: Context,
		WebGL2RenderingContext: webgl1 ? undefined : Context2
	};

	const before = Object.fromEntries( Object.keys( globals ).map( ( name ) => [ name, Object.getOwnPropertyDescriptor( globalThis, name ) ] ) );
	for ( const [ name, value ] of Object.entries( globals ) ) Object.defineProperty( globalThis, name, { value, configurable: true, writable: true } );

	b.context = webgl1 ? new Context() : new Context2();
	b.native = globals;
	b.close = () => { for ( const [ name, descriptor ] of Object.entries( before ) ) if ( descriptor ) Object.defineProperty( globalThis, name, descriptor ); else delete globalThis[ name ]; };

	/** Starts a game loop. `frame` gets the number of the frame and the context. */
	b.play = ( frame ) => { let i = 0; const loop = () => { requestAnimationFrame( loop ); return frame( i ++, b.context ); }; requestAnimationFrame( loop ); };

	return b;

}
