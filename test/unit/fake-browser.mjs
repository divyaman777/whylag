// A browser without a screen for the unit tests. Time passes only when a test says so, and the fake keeps its own exact books about where
// every millisecond went (`truth`). So the answers of the library can be checked against the truth, not against a measurement.
//
// It behaves like the real ones where this matters, each of these was measured in Chrome, Firefox and Safari:
//   ahead     pictures that may wait for the GPU before the browser holds back the next frame
//   commands  draw calls and uniforms that may wait for the graphics process. If there are more, the browser stops the page inside a call until there
//             is room again (only Chrome does that). The graphics process begins with a picture when only `left` older ones wait for the GPU
//   like      'chrome', 'firefox' or 'safari': the name of the browser, and how the page hears that the GPU has finished. Chrome and Safari: a
//             fence may be asked once, then again after a task that waits behind the timers (Chrome, see webgl_sync.cc) or behind the messages
//             (Safari, and Chrome in a worker, where this was not checked). Firefox: the news is a task of its own. In WebGPU, the news needs two tasks one after the other in Chrome, one in the
//             others. In WebGL, the graphics process copies new data once more, but not in Chrome. In Firefox it builds shaders one after the
//             other with drawing, also those the page does not wait for. In Safari, a page that has used WebGPU stands still after the frame
//             function until the graphics process has worked off everything.
//   first     timers and messages wait in two queues, and each keeps its order. If both have something to do: 'order' takes what came first,
//             'timer' or 'message' prefers one of them (Chrome holds timers back for a moment when a key was pressed)
//   sleepy    WebGPU tells only with the next submit(), or 100 ms late, that the GPU has finished (Firefox before version 164)
//   clock     steps of the clock, for browsers that protect against tracking
//   silent    while the graphics process builds shaders or copies data, it cannot tell either that older pictures are finished (Chrome)
//   nested    timers that were started by timers wait for up to so many milliseconds (Safari in low power mode)
//   stuck     the news about every so many pictures comes only when the next one is finished too, if there is one (WebGPU in Chrome on a Mac:
//             its graphics process sleeps while it waits to show the page, see CALayerTreeCoordinator::ApplyBackpressure)
//   lead      the graphics process may be only so many milliseconds ahead of the GPU. Whatever it is asked for waits then, also a harmless question
//             and a new shader
//   steps     what WebKit does with WebGPU since October 2026, after Safari 27.2 (read in WebGPUFramePacer.cpp and PresentationContextIOSurface.mm, not
//             measured): at most two pictures wait for the GPU, and the page stands still after the frame function until there is room. If that
//             happens four times in a row, there are new pictures only at every second, third, ... refresh, so that the GPU can keep up
//   eager     if the next frame is late already, it comes before everything that was ordered after the last frame function (Chrome with a busy
//             page)
//   mail      a message needs two tasks, the second one is ordered by the first. If the next frame is late already, it comes between them (Chrome,
//             measured in a page that is stopped inside of calls: of what was ordered in a frame, only the timers ran before the next)
//   holds     after a picture with at least so many commands, the page stands still after the frame function until the next one may begin (Firefox,
//             measured in a Unity game with 60,000 draw calls)
//   embedded  the page is part of another one. `browser.scroll( isVisible )` is what its observer is told
//
// The graphics process and the GPU work side by side. The first one builds shaders and, in WebGPU, copies new data, while the GPU draws older
// pictures. The GPU copies new data once more itself, between its other work.

const flush = () => new Promise( setImmediate.bind( globalThis ) ); // runs all microtasks, also those that queue new ones

export function fakeBrowser( { refresh = 10, webgl1 = false, worker = false, ahead = 1, commands = Infinity, left = 1, embedded = false, like = 'chrome', first = 'order', sleepy = false, stuck = 0, eager = false, mail = false, lead = Infinity, clock = 0, nested = 0, steps = false, holds = Infinity, silent = like === 'chrome' } = {} ) {

	const b = {
		time: 1000, gpuFree: 0, refresh, truth: { shader: 0, read: 0, upload: 0, script: 0, gpu: 0, idle: 0, outside: 0 },
		cost: { command: 0, vertex: 0, pixels: 0, build: 0, mib: 0, mibGpu: 0, mibAgain: 0, again: 0, trip: 0, firstDraw: 0, page: 0, hidden: 0, layout: 0 }, // milliseconds per draw call, per vertex, per draw that fills the screen, per shader, per MiB for the page, for the GPU and for the graphics process (WebGPU; in WebGL: `again` times as long as the page), per question, for the first draw with a new shader (Metal and Direct3D finish it there), for the GPU to put a picture on the page, for the same if no fence of the game notices it, and for the layout of the page after the frame functions
		errors: [], calls: [], textures: [], elements: [], shown: 0, fences: { made: 0, open: 0 } // shown: how many pictures the player has seen
	};

	let where = 'outside', submitted = false, tasks = [], frames = new Map(), ids = 0, lastFrame = 0, ends = [], drew = false, queue = [ 0 ], border = 0, prepared = 0, preparing = 0, level = 0, pictures = [], answers = 0, showing = 0, asks = false; // showing: until when the browser itself is busy with the last picture. asks: whether the game uses getCurrentTexture().
	// level: how many timers have started each other. prepared: when the graphics process has copied and built everything

	const post = ( kind, time, callback, ...args ) => { const task = { kind, id: ++ ids, time, callback, args, queue: kind === 'timer' || ( kind === 'news' && like === 'chrome' && worker === false ) ? 'timer' : 'message' }; if ( mail && kind === 'message' ) task.callback = () => { tasks.push( { ...task, id: ++ ids, time: b.time, callback } ); }; tasks.push( task ); return task; };
	const pick = () => ( first !== 'order' && tasks.find( ( t ) => t.time <= b.time && t.queue === first ) ) || tasks[ 0 ];
	const told = ( time ) => silent && prepared > b.time && prepared - time < preparing ? Math.max( time, prepared ) : time; // when the page can hear of something that is finished at this time
	const allow = ( sync ) => post( 'news', b.time, () => { sync.may = true; } );

	/** The page works for this long. */
	b.busy = ( ms, part = where ) => { b.time += ms; b.truth[ part ] += ms; };
	const gpu = ( ms ) => { b.gpuFree = Math.max( b.gpuFree, prepared, b.time ) + ms; };
	const copyAgain = ( bytes ) => { prepare( b.cost.mibAgain * bytes / 1048576 ); gpu( b.cost.mibGpu * bytes / 1048576 ); };
	const prepare = ( ms ) => { if ( prepared <= b.time ) preparing = 0; preparing += ms; return prepared = Math.max( prepared, b.time, b.gpuFree - lead ) + ms; }; // preparing: how long the graphics process is at it without a pause
	const waitUntil = ( time, part ) => { if ( time > b.time ) b.busy( time - b.time, part ); };

	// How many commands the page has ordered for each picture. The last one is the next picture.

	const order = () => {

		queue[ queue.length - 1 ] ++;
		if ( commands === Infinity ) return;
		const starts = queue.map( ( _, i ) => ends.at( i - queue.length - left ) ?? 0 ); // when the graphics process begins with them
		for ( const start of starts ) if ( queue.reduce( ( sum, n, i ) => starts[ i ] > b.time ? sum + n : sum, 0 ) > commands ) waitUntil( start, 'gpu' );

	};

	const jump = ( time ) => {

		if ( time <= b.time ) return;
		const working = Math.min( time, Math.max( b.gpuFree, prepared, b.time ) ) - b.time;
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

	// WebKit's frame pacing: there is a new picture at every so many refreshes (`every`). It goes back to more only after 500 ms without a wait.

	/** The page that this one is embedded in was scrolled: `isVisible` tells the observer whether the visitor still sees this one. */
	const observers = new Set();
	b.scroll = ( isVisible, top = 0 ) => { for ( const { callback } of observers ) callback( [ { isIntersecting: isVisible, boundingClientRect: { top, bottom: top + 720, left: 0, right: 1280 } } ] ); };
	b.observers = observers;

	/** Chrome lets all timers of a frame of another site wait for the next full second while it is out of sight (measured in version 159). */
	let dozing = false;
	b.doze = ( isDozing ) => { dozing = isDozing; if ( isDozing === false ) for ( const task of tasks ) if ( task.due !== undefined ) task.time = Math.max( b.time, task.due ); };

	const flying = [], hertz = Math.round( 1000 / refresh ), divisors = Array.from( { length: hertz }, ( _, i ) => i + 1 ).filter( ( n ) => hertz % n === 0 );
	let every = 1, stalls = 0, costs = [], changed = 0, shownAt = 0, longest = 0; // longest: the longest submit() for the next picture. That is what WebKit takes for its cost

	const present = () => {

		const start = b.time, enough = () => { const ms = [ ...costs ].sort( ( x, y ) => x - y )[ costs.length >> 1 ]; return divisors.find( ( n ) => n * refresh >= 0.98 * ms ) ?? divisors.at( - 1 ); };
		let cost = 0;
		while ( flying.length >= 2 ) { const oldest = flying.shift(); waitUntil( oldest.end, 'gpu' ); cost = oldest.cost; }
		flying.push( { end: b.gpuFree, cost: longest } );
		longest = 0;

		if ( b.time - shownAt > 350 ) { every = 1; stalls = 0; costs = []; }
		shownAt = b.time;
		const waited = b.time - start >= 1;
		if ( waited !== stalls > 0 ) costs = [];
		stalls = waited ? stalls + 1 : 0;
		if ( cost > 0 && cost <= 350 ) costs = [ ...costs, cost ].slice( - 16 );
		if ( waited ) { changed = b.time; if ( stalls % 4 === 0 && costs.length > 0 ) every = Math.max( every, enough() ); }
		else if ( costs.length >= 2 && b.time - changed >= 500 && enough() < every ) { every = enough(); changed = b.time; costs = []; }

	};

	/** Lets this much time pass. */
	b.run = async ( ms ) => {

		const end = b.time + ms;
		let waited = false;

		for ( ;; ) {

			tasks.sort( ( x, y ) => x.time - y.time || x.id - y.id );
			const task = tasks[ 0 ]?.time ?? Infinity;
			const gate = ends.length > ahead ? ends[ ends.length - 1 - ahead ] : 0; // too many pictures are still waiting for the GPU
			const frame = frames.size > 0 ? Math.max( lastFrame + every * b.refresh, gate, showing ) : Infinity;
			const event = Math.max( b.time, Math.min( task, frame ) );
			if ( event > end ) { jump( end ); return; }
			jump( event );

			if ( frame <= event && ( task > event || waited || ( eager && tasks.every( ( t ) => t.id > border || t.time > b.time ) ) ) ) { // short tasks come first, but not for ever

				waited = false;
				const list = [ ...frames ], stamp = b.time - b.time % 1; // the same for all of them
				lastFrame = b.time;
				frames = new Map( list );
				for ( const [ id, callback ] of list ) if ( frames.delete( id ) ) await call( 'script', callback, stamp );
				b.busy( b.cost.layout, 'outside' );
				if ( queue.at( - 1 ) >= holds ) waitUntil( ends.at( - ahead ) ?? 0, 'gpu' );
				if ( submitted && like === 'safari' ) waitUntil( prepared, 'gpu' );
				if ( submitted && steps ) present();
				submitted = false;
				if ( drew || b.elements.some( ( e ) => e.isBusy && e.hasEffect() ) ) { drew = false; b.shown ++; const page = effects( true ); if ( page > 0 ) gpu( page ); showing = b.time + effects( false ); ends.push( b.gpuFree ); queue.push( 0 ); if ( ends.length > 20 ) ends.shift(); if ( queue.length > 10 ) queue.shift(); } // also what was drawn before this refresh. Only the last picture is seen
				border = ids;

			} else {

				const next = pick();
				tasks.splice( tasks.indexOf( next ), 1 );
				waited = frame <= b.time && ( tasks[ 0 ]?.time ?? Infinity ) > b.time;
				await call( 'outside', next.callback, ...next.args );

			}

		}

	};

	// Browser functions

	const page = Object.assign( new EventTarget(), { visibilityState: 'visible', documentElement: {}, querySelectorAll: () => b.elements, createElement: () => ( { getContext: () => new CanvasRenderingContext2D() } ),

		// What lies at a point, the uppermost first: later elements lie on earlier ones. Browsers leave out what ignores the mouse and what is under an open dialog.

		elementsFromPoint: ( x, y ) => b.elements.filter( ( e ) => e.isVisible && e.isInert === false && e.look().pointerEvents !== 'none' && x >= e.box[ 0 ] && x < e.box[ 0 ] + e.box[ 2 ] && y >= e.box[ 1 ] && y < e.box[ 1 ] + e.box[ 3 ] ).reverse() } );
	b.hasPicture = () => drew; // a WebGL canvas is empty again as soon as the browser has shown it
	b.show = ( visible ) => { page.visibilityState = visible ? 'visible' : 'hidden'; page.dispatchEvent( new Event( 'visibilitychange' ) ); };

	// An HTML element over the game. If it has an effect such as backdrop-filter, the browser draws it again for every new picture. That takes `ms`, and the
	// fences of the game see it (`isSeen`) or not. `own`: how long it takes to draw the element itself, until it is hidden. `isBusy`: the element itself changes in every frame, also if the game does not draw.
	// `isImportant`: its styles win over animations. `alpha`: how opaque a picture of `size` is, from 0 to 255, also as a function of the place in it (0 to 1)
	// that is asked when somebody copies it. Null: it comes from another site, so nobody may look at it.

	const plain = { content: 'normal', backdropFilter: 'none', filter: 'none', mixBlendMode: 'normal', opacity: '1', pointerEvents: 'auto', backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', backgroundClip: 'border-box', clipPath: 'none', maskImage: 'none', visibility: 'visible', objectFit: 'fill', objectPosition: '50% 50%' };

	class Element {

		constructor( { tag = 'div', id = '', names = '', style = {}, pseudo = {}, box = [ 0, 0, 1280, 720 ], isVisible = true, ms = 0, own = 0, isSeen = true, isBusy = false, isImportant = false, inside = null, parent = null, isInert = false, alpha = 255, size = [ 300, 150 ] } ) {

			Object.assign( this, { localName: tag, id, names, style, pseudo, box, isVisible, ms, own, isSeen, isBusy, isImportant, animations: [], shadowRoot: inside && { querySelectorAll: () => inside, host: this }, parentElement: parent, isInert, root: page, alpha } );
			const [ width, height ] = tag === 'img' ? [ 'naturalWidth', 'naturalHeight' ] : tag === 'video' ? [ 'videoWidth', 'videoHeight' ] : [ 'width', 'height' ];
			if ( tag !== 'div' ) [ this[ width ], this[ height ] ] = size;
			for ( const e of inside ?? [] ) e.root = this.shadowRoot;

		}

		getAttribute( name ) { return name === 'class' ? this.names || null : null; }
		getBoundingClientRect() { const [ left, top, width, height ] = this.box; return { left, top, right: left + width, bottom: top + height }; }
		checkVisibility() { return this.isVisible; }
		getRootNode() { return this.root; }
		contains( other ) { for ( let e = other; e; e = e.parentElement ) if ( e === this ) return true; return false; }
		animate( [ frame ], { pseudoElement = null } ) { const animation = { frame, pseudoElement, isPaused: false, pause() { this.isPaused = true; }, cancel: () => { this.animations = this.animations.filter( ( a ) => a !== animation ); } }; this.animations.push( animation ); return animation; }
		look( pseudo = null ) { return { ...plain, ...( pseudo === null ? this.style : this.pseudo[ pseudo ] ), ...( this.isImportant ? null : this.animations.filter( ( a ) => a.isPaused && a.pseudoElement === pseudo ).at( - 1 )?.frame ) }; }
		hasEffect() { return [ null, '::before', '::after' ].some( ( pseudo ) => [ 'backdropFilter', 'filter', 'mixBlendMode' ].some( ( key ) => this.look( pseudo )[ key ] !== plain[ key ] ) ); }

	}

	const effects = ( isSeen ) => b.elements.filter( ( e ) => e.isSeen === isSeen ).reduce( ( sum, e ) => sum + ( e.hasEffect() ? e.ms : 0 ) + ( e.look().visibility === 'hidden' ? 0 : e.own ), b.cost[ isSeen ? 'page' : 'hidden' ] ); // milliseconds
	b.addElement = ( options ) => { const element = new Element( options ); b.elements.push( element ); return element; };

	class Context {

		constructor() { this.lost = false; this.losses = 0; this.error = 0; this.on = false; this.program = null; this.box = [ 0, 0, 1280, 720 ]; this.canvas = null; }
		isContextLost() { return this.lost; }
		lose() { this.lost = true; this.losses ++; } // everything that was created before is gone for ever, also when the context comes back
		restore() { this.lost = false; }
		flush() {}
		getExtension( name ) { return name === 'WEBGL_multi_draw' ? multiDraw : null; }
		getParameter( name ) { b.calls.push( [ 'getParameter', name ] ); waitUntil( b.gpuFree - lead, 'read' ); return name === this.RENDERER ? 'Fake GPU 1' : name === 0x0C10 ? new Int32Array( this.box ) : name === 0x0C11 ? this.on : name === 0x8B8D ? this.program : null; }
		isEnabled( name ) { return name === 0x0C11 ? this.on : false; }
		enable( name ) { if ( name === 0x0C11 ) this.on = true; }
		disable( name ) { if ( name === 0x0C11 ) this.on = false; }
		scissor( ...box ) { if ( box[ 2 ] < 0 || box[ 3 ] < 0 ) this.error = 0x0501; else this.box = box; }
		// Not on the prototype: there the recorder would take them for functions of the browser.

		static #real( self ) { if ( self instanceof Context ) return self; throw new TypeError( 'Illegal invocation' ); }
		static work( self, vertices, copies = 1 ) { return Context.#work.call( Context.#real( self ), vertices, copies ); }
		static send( self, bytes ) { return Context.#send.call( Context.#real( self ), bytes ); }
		static #work( vertices, copies = 1 ) {

			drew = true;
			if ( b.calls.length < 1000 ) b.calls.push( [ 'draw', vertices, copies, this.on ? this.box : null ] );
			order();
			if ( this.program?.ready >= 0 && this.program.drawn !== true ) { this.program.drawn = true; prepare( b.cost.firstDraw ); }
			gpu( b.cost.command + b.cost.vertex * vertices + ( this.on && this.box[ 2 ] * this.box[ 3 ] <= 1 ? 0 : b.cost.pixels ) );

		}

		uniform1f() { order(); }
		clear() { drew = true; }
		drawArrays( mode, first, count ) { Context.work( this, count ); }
		drawElements( mode, count, type, offset ) { Context.work( this, count ); } // eslint-disable-line no-unused-vars
		drawArraysInstanced( mode, first, count, copies ) { Context.work( this, count * copies, copies ); }
		drawElementsInstanced( mode, count, type, offset, copies ) { Context.work( this, count * copies, copies ); }
		createProgram() { return { ready: 0 }; }
		createShader() { return {}; }
		shaderSource() {}
		compileShader() {}
		attachShader() {}
		deleteProgram() {}
		linkProgram( program ) { program.ready = prepare( b.cost.build ); }
		getProgramParameter( program, name ) { if ( name === 0x91B1 ) return program.ready <= b.time; waitUntil( program.ready, 'shader' ); return true; }
		useProgram( program ) { this.program = program; if ( program ) waitUntil( program.ready, 'shader' ); }
		readPixels() { waitUntil( Math.max( b.gpuFree, prepared ), 'read' ); b.busy( b.cost.trip, 'read' ); }
		getError() { this.readPixels(); const { error } = this; this.error = 0; return error; }
		getBufferSubData() { this.readPixels(); }
		static #send( bytes ) {

			const ms = b.cost.mib * bytes / 1048576;
			b.busy( ms, 'upload' );
			if ( like !== 'chrome' ) prepare( b.cost.again * ms );
			gpu( b.cost.mibGpu * bytes / 1048576 );

		}
		bufferData( target, data ) { Context.send( this, data.byteLength ); }
		bufferSubData( target, offset, data, from = 0, length = 0 ) { Context.send( this, length || data.byteLength - from ); }
		beginTransformFeedback() {}
		endTransformFeedback() {}

	}

	Object.assign( Context.prototype, { RENDERER: 0x1F01, LINK_STATUS: 0x8B82, SCISSOR_TEST: 0x0C11, SCISSOR_BOX: 0x0C10, SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119, CURRENT_PROGRAM: 0x8B8D, ARRAY_BUFFER_BINDING: 0x8894, TEXTURE_BINDING_2D: 0x8069 } );

	class Context2 extends Context {}

	Object.assign( Context2.prototype, {
		...Object.fromEntries( Object.getOwnPropertyNames( Context.prototype ).filter( ( name ) => name !== 'constructor' ).map( ( name ) => [ name, Context.prototype[ name ] ] ) ),
		fenceSync() {

			// Also while the context is lost. In Chrome and Firefox, such a fence is never valid. In Safari it looks valid when the context is back.

			const sync = { losses: this.lost && like !== 'safari' ? null : this.losses, broken: this.lost, time: Math.max( b.gpuFree, prepared ), reached: false, may: false, deleted: false };
			b.fences.made ++;
			b.fences.open ++;
			if ( like === 'firefox' ) post( 'news', Math.max( b.time, sync.time ), () => { sync.reached = true; } ); else allow( sync );
			return sync;

		},
		isSync( sync ) { return this.lost === false && sync.deleted === false && sync.losses === this.losses; },
		deleteSync( sync ) { if ( sync.losses !== this.losses ) this.error = 0x0502; if ( sync.deleted === false ) b.fences.open --; sync.deleted = true; },
		getSyncParameter( sync ) {

			if ( this.lost ) return null;
			if ( sync.losses !== this.losses ) { this.error = 0x0502; return null; }
			if ( sync.broken ) { this.error = 0x0501; return 0; }

			if ( sync.deleted ) throw new Error( 'deleted' );
			if ( sync.may && sync.reached === false ) { sync.may = false; if ( b.time >= told( sync.time ) ) sync.reached = true; else allow( sync ); }
			return sync.reached ? this.SIGNALED : 0;

		}
	} );

	// WebGPU

	class GPUQueue {

		submit( list ) {

			// A game that asks for the picture of the canvas shows a new one only then.

			if ( list.length > 0 ) { const ms = list[ 0 ].ms ?? b.cost.pixels; submitted = true; drew = drew || asks === false; longest = Math.max( longest, ms ); gpu( ms ); pictures.push( b.gpuFree ); } // a test that does not care about passes submits [ {} ]
			if ( sleepy ) for ( const task of tasks ) if ( task.done <= b.time ) task.time = Math.min( task.time, b.time + 1 );

		}
		writeBuffer( buffer, offset, data, from = 0, length = data.byteLength - from ) { b.busy( b.cost.mib * length / 1048576, 'upload' ); copyAgain( length ); }
		onSubmittedWorkDone() {

			return new Promise( ( resolve ) => {

				if ( b.device.gone ) return; // Safari never answers then
				const done = Math.max( b.gpuFree, prepared, b.time );
				const tell = () => { if ( like === 'chrome' ) post( 'news', told( done ), resolve ).device = b.device; else resolve(); };
				const later = () => { while ( pictures[ 0 ] <= b.time ) pictures.shift(); post( 'news', pictures[ 0 ] ?? b.time, tell ).device = b.device; };
				post( 'news', done + ( sleepy ? 100 : 0 ), stuck > 0 && ++ answers % stuck === 0 ? later : tell ).device = b.device;
				if ( sleepy ) tasks.at( - 1 ).done = done;

			} );

		}

	}

	class GPUBuffer {

		constructor( { size, usage } ) { this.size = size; this.usage = usage; }
		getMappedRange( offset = 0, size = this.size - offset ) { return new ArrayBuffer( size ); }
		unmap() { b.busy( b.cost.mib * this.size / 1048576, 'upload' ); copyAgain( this.size ); }

	}

	class GPURenderPassEncoder {

		constructor( encoder ) { this.encoder = encoder; this.box = null; }
		setScissorRect( ...box ) { this.box = box; }
		draw( vertices, copies = 1 ) {

			if ( b.calls.length < 1000 ) b.calls.push( [ 'draw', vertices, copies, this.box ] );
			this.encoder.ms += b.cost.command + b.cost.vertex * vertices * copies + ( this.box !== null && this.box[ 2 ] * this.box[ 3 ] <= 1 ? 0 : b.cost.pixels );

		}
		drawIndexed( indices, copies = 1 ) { this.draw( indices, copies ); }
		end() {}

	}

	class GPUCommandEncoder {

		constructor() { this.ms = 0; }
		beginRenderPass() { return new GPURenderPassEncoder( this ); }
		finish() { return { ms: this.ms }; }

	}

	class GPUDevice {

		constructor() { this.queue = new GPUQueue(); this.gone = false; this.lost = new Promise( ( resolve ) => { this.lose = () => { this.gone = true; tasks = tasks.filter( ( t ) => t.device !== this ); resolve( { reason: 'unknown' } ); }; } ); }
		createCommandEncoder() { return new GPUCommandEncoder(); }
		createRenderPipeline() { prepare( b.cost.build ); return {}; }
		createRenderPipelineAsync() { const ready = like === 'firefox' ? prepare( b.cost.build ) : b.time + b.cost.build; return new Promise( ( resolve ) => post( 'news', ready, resolve, {} ) ); }
		createShaderModule() { return {}; }
		createTexture( { size: [ width, height ], format, usage } ) { b.textures.push( { width, height, format, usage, device: this, gone: false, destroy() { this.gone = true; } } ); return b.textures.at( - 1 ); }
		createBuffer( descriptor ) { return new GPUBuffer( descriptor ); }

	}

	class GPUCanvasContext {

		getCurrentTexture() { asks = drew = true; return { width: this.canvas.width, height: this.canvas.height, format: 'bgra8unorm', usage: 16, isReal: true }; }
		getConfiguration() { return { device: b.device, format: 'bgra8unorm', viewFormats: [] }; }

	}

	// A 2D canvas. Reading its pixels waits for the GPU only if a 3D picture was drawn into it. Anything else takes as long as `b.cost.decode` says.

	class CanvasRenderingContext2D {

		drawImage( source, left, top, width, height ) {

			if ( source === b.context.canvas ) this.has3D = true;
			if ( source instanceof Element ) this.copy = source.alpha === null ? null : Array.from( { length: width * height }, ( _, i ) => typeof source.alpha === 'number' ? source.alpha : source.alpha( ( i % width + 0.5 ) / width, ( Math.floor( i / width ) + 0.5 ) / height ) );

		}

		getImageData() {

			if ( this.has3D ) b.context.readPixels();
			b.busy( b.cost.decode || 0, 'read' );
			if ( this.copy === null ) throw new Error( 'SecurityError' );
			return { data: this.copy?.flatMap( ( alpha ) => [ 0, 0, 0, alpha ] ) };

		}

	}

	class HTMLCanvasElement { getContext() { return b.context; } }

	const multiDraw = Object.create( {
		multiDrawElementsWEBGL( mode, counts, from, type, offsets, offsetsFrom, number ) { for ( let i = 0; i < number; i ++ ) Context.work( b.context, counts[ from + i ] ); },
		multiDrawArraysInstancedWEBGL( mode, firsts, firstsFrom, counts, from, copies, copiesFrom, number ) { for ( let i = 0; i < number; i ++ ) Context.work( b.context, counts[ from + i ] * copies[ copiesFrom + i ], copies[ copiesFrom + i ] ); }
	} );

	// A page may call these with or without `window.` in front, but not as functions of something else.

	const ofWindow = ( owner ) => { if ( owner !== undefined && owner !== globalThis ) throw new TypeError( 'Illegal invocation' ); };

	const globals = {
		performance: { now: () => clock > 0 ? Math.floor( ( b.time += 0.01 ) / clock ) * clock : b.time += 1e-6 }, // looking at the clock takes a moment
		requestAnimationFrame( callback ) { ofWindow( this ); if ( typeof callback !== 'function' ) throw new TypeError( 'not a function' ); frames.set( ++ ids, callback ); return ids; },
		cancelAnimationFrame( id ) { frames.delete( id ); },
		setTimeout( callback, ms = 0, ...args ) {

			const own = level + 1, due = b.time + ms, late = dozing ? 1000 - due % 1000 : nested > 0 && own > 5 ? nested - due % nested : 0;
			const task = post( 'timer', due + late, () => { level = own; try { callback( ...args ); } finally { level = 0; } } );
			if ( dozing ) task.due = due;
			return task.id;

		},
		MessageChannel: class { constructor() { this.port1 = { onmessage: null, close: () => { this.port1.onmessage = null; } }; this.port2 = { postMessage: ( data ) => post( 'message', b.time, () => this.port1.onmessage?.( { data } ) ) }; } },
		queueMicrotask( callback ) { Promise.resolve().then( callback ).catch( ( error ) => b.errors.push( error ) ); },
		clearTimeout( id ) { tasks = tasks.filter( ( t ) => t.id !== id ); },
		confirm() { ofWindow( this ); b.busy( 4000 ); return true; },
		createImageBitmap( source ) { ofWindow( this ); if ( source === b.context.canvas ) b.context.readPixels(); return Promise.resolve( {} ); },
		parent: embedded ? {} : undefined, innerWidth: 1280, innerHeight: 720,
		IntersectionObserver: class {

			constructor( callback ) { this.callback = callback; }
			observe() { observers.add( this ); }
			disconnect() { observers.delete( this ); }

		},
		document: worker ? undefined : page, innerWidth: 1280, innerHeight: 720, getComputedStyle: ( element, pseudo ) => element.look( pseudo ),
		WebGLRenderingContext: Context,
		WebGL2RenderingContext: webgl1 ? undefined : Context2,
		GPUDevice, GPUQueue, GPUBuffer, GPUCommandEncoder, GPURenderPassEncoder, GPUCanvasContext, CanvasRenderingContext2D, HTMLCanvasElement,
		navigator: { userAgent: { chrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', firefox: `Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/${ sleepy ? 161 : 165 }.0`, safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15' }[ sleepy ? 'firefox' : like ] }
	};

	const before = Object.fromEntries( Object.keys( globals ).map( ( name ) => [ name, Object.getOwnPropertyDescriptor( globalThis, name ) ] ) );
	for ( const [ name, value ] of Object.entries( globals ) ) Object.defineProperty( globalThis, name, { value, configurable: true, writable: true } );

	b.context = webgl1 ? new Context() : new Context2();
	b.context.canvas = Object.assign( new HTMLCanvasElement(), { width: 1280, height: 720 } );
	b.device = new GPUDevice();
	b.gpuCanvas = Object.assign( new GPUCanvasContext(), { canvas: { width: 1280, height: 720 } } );
	b.native = globals;
	b.close = () => { for ( const [ name, descriptor ] of Object.entries( before ) ) if ( descriptor ) Object.defineProperty( globalThis, name, descriptor ); else delete globalThis[ name ]; };

	/** Starts a game loop. `frame` gets the number of the frame and the context. */
	b.play = ( frame ) => { let i = 0; const loop = () => { requestAnimationFrame( loop ); return frame( i ++, b.context ); }; requestAnimationFrame( loop ); };

	return b;

}
