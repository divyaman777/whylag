/**
 * diagnose() - tells why a WebGL or WebGPU game stutters. Works with any engine, uses only standard browser functions.
 *
 *   import { diagnose } from 'whylag';
 *   const scope = diagnose();      // at the start, or later in a running game. In the worker, if the game draws there.
 *   ...play...
 *   console.log( scope.text() );   // or scope.report() for the numbers
 *
 * It wraps the browser functions that can make a page wait and measures how long they take. After every frame it looks whether the GPU
 * still has older work. How this becomes an answer is explained in explain.js.
 */

import { createPatches, nativeOf, originalOf } from './patches.js';
import { isHolding } from './pace.js';
import { DRAWING_EXTENSIONS, GL_DRAWS, GL_MULTI_DRAWS } from './draw-calls.js';
import { arrayBytes, uploadSize } from './upload-size.js';
import { COARSE, describe, findExtras, findStops, split, summarize } from './explain.js';
import { adapt, testGpu } from './gpu-test.js';
import { isAsSlow, lastFrames, slowPart, until } from './moments.js';

// The first of these questions after a build waits until the shader is ready.

const SHADER_QUERIES = [ 'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getShaderInfoLog', 'getUniformLocation', 'getAttribLocation', 'getActiveUniform', 'getActiveAttrib',
	'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniforms', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getFragDataLocation', 'getTransformFeedbackVarying',
	'uniformBlockBinding', 'validateProgram' ];
const ANSWERED_EARLIER = [ 0x8B85, 0x8B80, 0x8B4F, 0x8B83 ]; // ATTACHED_SHADERS, DELETE_STATUS, SHADER_TYPE, VALIDATE_STATUS

// Other questions. Before the answer comes, the graphics process has to work off everything the page has ordered before. For some, the GPU has
// to finish it as well. Which ones the browser can answer itself is different in each browser. All that are missing here answered at once in
// Chrome and in Firefox.

const PROCESS = 1, GPU = 2; // who has to be ready before the answer comes
const QUESTIONS = [ 'getError', 'clientWaitSync', 'getParameter', 'getIndexedParameter', 'checkFramebufferStatus', 'getUniform', 'getVertexAttrib', 'getTexParameter', 'getSamplerParameter',
	'getBufferParameter', 'getRenderbufferParameter', 'getFramebufferAttachmentParameter', 'getInternalformatParameter', 'getQueryParameter', 'isEnabled', 'isTexture', 'isBuffer', 'isProgram', 'isShader',
	'isFramebuffer', 'isRenderbuffer', 'isSampler', 'isQuery', 'isVertexArray', 'isTransformFeedback' ];

const GL_UPLOADS = [ 'bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexImage2D', 'compressedTexSubImage2D', 'compressedTexImage3D', 'compressedTexSubImage3D' ];
const GL_FILLS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const GL_COPIES = [ 'generateMipmap', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D' ];

const COMPLETION_STATUS_KHR = 0x91B1;
const KEEP = 36000, LEAD = 100; // frames. 10 minutes at 60 per second, see recorded()
const BEAT = 4, LATE = 12, AT_ONCE = 1; // milliseconds, see rest()
const NEXT_BEAT = 4; // a kind of message, see beat() and look()
const AWAY = 900; // milliseconds, see isAway()
const SILENT = 1000; // milliseconds. If there was no beat for so long, there will be none any more.
const TRIP = 1, SEND = 0.2, COPY = 0.7; // milliseconds a question, an upload and each MiB of data take while the GPU has nothing to do
const DOUBTS = 120; // frames, see askBefore()
const OPEN = 50; // see working()
const PAUSE = 4, CROWD = 250; // milliseconds between two draw calls, and draw calls that wait for the GPU, see drew()
const STOP = 2; // milliseconds in a single call, see closely()
const ROUND = 4, LONGEST_ROUND = 16, ENOUGH = 2; // frames in which every call is timed, and how many of them must have a pause, see plan()
const REST = 3000, EFFORT = 0.05; // milliseconds until the next round, and the part of the time that all rounds may take
const SWITCH = 5, TIMED = 0.001; // milliseconds that a round and every timed call can cost at most, see isDistorted()
const GPU_TYPES = [ 'GPURenderPassEncoder', 'GPURenderBundleEncoder', 'GPUComputePassEncoder', 'GPUCommandEncoder', 'GPUQueue', 'GPUDevice', 'GPUBuffer', 'GPUTexture' ];
const MIB = 1048576, MAP_READ = 1; // GPUBufferUsage.MAP_READ

// New data is copied up to three times: by the page into shared memory, which can be timed, by the browser's graphics process, and by the GPU.
// How long the second and the third copy take was measured on a laptop and on a Mac, as a multiple of the page's own part. For memory that was
// mapped, the page's part is not known, so the milliseconds per MiB of an average computer have to do.

const COPIES = {
	chrome: { gl: [ 0, 0.4 ], gpu: [ 3.4, 1.5 ] },
	firefox: { gl: [ 1, 0.25 ], gpu: [ 1.5, 0.6 ] },
	safari: { gl: [ 1.2, 0.1 ], gpu: [ 1.1, 0.6 ] }
};
const MAPPED = [ 0.4, 0.1 ];
const LEAST = 0.04; // milliseconds per MiB for the GPU's own copy, also if the data never was in the page's memory (a video, another canvas)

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
	const raf = nativeOf( 'requestAnimationFrame' ), later = nativeOf( 'setTimeout' ), soon = nativeOf( 'queueMicrotask' ), submit = originalOf( root.GPUQueue?.prototype, 'submit' ), now = () => performance.now();

	if ( typeof raf !== 'function' ) throw new Error( 'WhyLag: there is no requestAnimationFrame here. Start it in the page, or in the worker that draws.' );

	const patches = createPatches(), { replace } = patches;
	const linked = new WeakSet(), unused = new WeakSet(); // shaders the browser may still be working on; programs that were not used yet
	const parts = new WeakMap(), programs = new Map(); // to find shaders that are built twice: a shader or program -> numbers of its texts; these -> how often
	const touched = new Set(), waiting = []; // contexts and queues that got work since the last mark; marks the GPU has not reached, the oldest first
	let newest = null; // the last one of `touched`
	const canvases = new WeakSet(); // canvases that show 3D pictures
	const met = new WeakSet(), lost = new WeakSet(); // WebGPU devices, and the queues of those that are gone
	const channel = new MessageChannel();

	// Firefox before version 164 tells only with the next submit(), or up to 100 ms late, that the GPU has finished. An empty one helps.

	const agent = root.navigator?.userAgent, firefox = Number( /Firefox\/(\d+)/.exec( agent )?.[ 1 ] ), sleepy = firefox < 164; // NaN in other browsers
	const kind = firefox > 0 ? 'firefox' : /Chrom(e|ium)\//.test( agent ) ? 'chrome' : 'safari', copyTimes = COPIES[ kind ];

	let frames = [], earlier = null, built = 0, repeated = 0, gpuTest = null, testing = null, isTesting = false, endTest = null; // testing: until testGpu() is done, isTesting: only while it changes something
	let running = true, broken = null, stopped = 0, last = 0, lastTime = - 1, hidden = false;
	let inCallback = false, callbackStart = 0, lastBeat = 0, elsewhere = 0; // elsewhere: measured outside the frame function since the last beat
	let round = 0, askedFor = null, due = 0, beats = 0; // see askNow(): its number, the last frame that began with one, how many looks are due at once, and in a sleepy Firefox how many beats are left before the answer can be trusted
	let awake = 0, held = false, sure = false; // when the page last came back from a longer piece of work; whether that was the frame function; whether everything is known that the GPU had finished by then
	let known = 0, planned = 0, chain = 0; // until when it is clear whether the GPU was at work; when the next beat should come, and which row of beats is the last one
	const open = []; // times before that for which it is not clear yet, see working()
	const plans = [], asking = []; // when the last beats should have come; pieces of work for which the answer is on its way, see askNow()
	let calls = 0, lastDraw = 0, inside = 0, insideThen = 0, shortest = Infinity, crowd = 0, isDrawing = false; // see drew()
	let timing = 0, caught = 0, patience = ROUND, roundStart = 0, nextRound = 0; // see plan()
	let depth = 0, nested = 0; // see closely()
	const closer = createPatches();
	let copyStart = 0, copyFrom = 0, copyUntil = 0; // see copyAgain(): when the graphics process began to copy, until when this is counted already, when it will be ready

	// For questions: who has nothing to do since the last one: nobody (0), the graphics process, or the GPU as well. A point in time, how many
	// milliseconds of work the GPU has got since then at most, and the number of draw calls at that time.

	let asked = 0, since = 0, pending = 0, callsThen = 0;
	let inner = false; // inside a function that is measured already, or that belongs to this tool
	let context = null, device = null, gpuName = '', stepMs = null;
	let begun = now(), replied = 0, seenAgain = 0; // when the recording has begun; when somebody last replied to a question, and when the game last came back into sight
	let latest = null; // the last picture that was drawn, see see()
	const gaps = []; // what was not recorded since the recording has begun, see lose()

	// What is known about a frame. Times are milliseconds.
	//
	//   The page      callback: length of the frame function. inside: the part of it that was measured in browser functions. held: how long nothing
	//                 else could run directly after it.
	//   Waiting       waited: the page had nothing to do, the GPU had. idle: both had nothing to do. readWait, uploadWait, pauses, strayPauses,
	//                 stood: time in which the browser may have kept the page waiting for the GPU inside questions, inside uploads, between draw
	//                 calls, the same outside the frame function, and directly after the frame function. Safari always does the last one in WebGPU,
	//                 for the others see held. pause: the longest of the pauses. stops, strayStops, heldStops: which part of pauses, strayPauses and
	//                 held was such a wait, see findStops(). timed: if every call was timed in this frame, how many (or else null), untimed: how many
	//                 draw calls could not be. stopped, strayStopped: how long the page was inside of those that took long.
	//   The GPU       busy: how long it was at work for certain, see working(). behind: it still had older work after the frame function. older: how
	//                 many older frames, only in Chrome. marked: the browser will tell when it has finished this frame, which was ordered at `sent`.
	//                 end: when it had. lag: how long that took. exact: the page was idle then, so the time is right. finished: how many frames
	//                 were finished meanwhile, mostly older ones. blind: nobody can tell (WebGL 1).
	//   New data      bytes. copy, gpuCopy: how long the graphics process and the GPU copy it. copying: how long the former did during this
	//                 frame, see copyAgain(). copyWait: how long the page waited meanwhile. still: how long the browser held it back meanwhile,
	//                 only in Safari, see split().
	//   New shaders   builds: how many. fresh: the browser may be building some for this frame. creating: or for an older one.
	//   Drawing       drew: something was drawn, the first at `drewAt`. draws: objects. orders: draw calls of the page, one can draw many objects.
	//                 sealed: objects whose vertices only the GPU knows, or that cannot be changed. strays: drawn outside the frame function.
	//                 picture: the largest one that was drawn, see see().
	//   This tool     hidden: not to be counted. test: from testGpu(). old: from before the last reset(). building, sending, stalled, blocked,
	//                 drawing, mixed, single: see findExtras().

	const begin = ( t ) => ( { t, dt: 0, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, readWait: 0, busy: 0, upload: 0, uploadWait: 0, copying: 0, copyWait: 0, still: 0, copy: 0, gpuCopy: 0, pauses: 0, strayPauses: 0, pause: 0, timed: timing > 0 ? 0 : null, untimed: 0, stopped: 0, strayStopped: 0, stops: 0, strayStops: 0, held: 0, heldStops: 0, stood: 0, waited: 0, idle: 0, behind: false, older: 0,
		bytes: 0, builds: 0, fresh: false, creating: openPipelines >= atOnce, draws: 0, orders: 0, sealed: 0, dispatches: 0, vertices: 0, strays: 0, drew: false, drewAt: 0, marked: false, sent: 0, blind: false, building: 0, drawing: 0, mixed: false, single: false, blocked: 0, sending: null, stalled: 0, hidden, test: isTesting, lag: null, end: 0, exact: true, finished: 0, calls: null, old: false, picture: null } );

	// Pipelines that are being built while the page goes on. Firefox and Safari build them one after the other with drawing, so one is enough to
	// stop the picture. Chrome builds them beside everything else, until all threads are busy with them: measured on a computer with 12 threads, 4 at
	// once changed nothing, 8 cost 60 ms, and with 16 there was no new picture for 1.4 seconds.

	let openPipelines = 0;
	const atOnce = kind === 'chrome' ? Math.max( 2, ( root.navigator?.hardwareConcurrency || 8 ) / 2 ) : 1;
	let frame = begin( now() );

	// The GPU has been at work from one point in time to the other, without a pause. Nothing the page did meanwhile has cost any time. This often
	// turns out later, so older frames get their part of it. A later proof can also cover a time that was left open before: a question shows only
	// that the GPU was at work while the page waited, but then an older picture turns out to be unfinished still.

	const working = ( from, until ) => {

		const all = [ ...open, [ known, Infinity ] ];
		open.length = 0;

		for ( const [ start, end ] of all ) {

			const a = Math.max( start, from ), b = Math.min( end, until );
			if ( b > a ) atWork( a, b );
			for ( const rest of b > a ? [ [ start, a ], [ b, end ] ] : [ [ start, end ] ] ) if ( rest[ 1 ] > rest[ 0 ] && rest[ 1 ] !== Infinity ) open.push( rest );

		}

		known = Math.max( known, until );
		if ( open.length > OPEN ) open.splice( 0, open.length - OPEN );

	};

	const atWork = ( from, until ) => {

		for ( let i = frames.length, f = frame; f !== undefined; f = frames[ -- i ] ) {

			f.busy += Math.max( 0, Math.min( until, f === frame ? Infinity : f.t + f.dt ) - Math.max( from, f.t ) );
			if ( f.t <= from ) return;

		}

	};

	// An error in this tool must never stop the game. The recording ends then, and the report says so.

	const safely = ( callback ) => {

		if ( running === false ) return;
		try { callback(); } catch ( error ) { broken = String( error?.stack ?? error ); stop(); }

	};

	// Measuring

	const book = ( ms ) => { inside += ms; if ( inCallback ) frame.inside += ms; else elsewhere += ms; };

	const add = ( part, start, name ) => {

		const ms = now() - start;
		frame[ part ] += ms;
		book( ms );

		if ( ms >= 0.1 ) {

			const list = ( frame.calls ??= {} )[ part ] ??= {};
			list[ name ] = ( list[ name ] || 0 ) + ms;

		}

		return ms;

	};

	// Runs a browser function and tells how long it took. Functions that are called inside of it are part of it.

	const measure = ( original, self, args, tell ) => {

		if ( inner ) return original.apply( self, args );
		const start = now();
		inner = true;
		try { return original.apply( self, args ); } finally { inner = false; tell( start ); }

	};

	const timed = ( owner, name, part, before ) => replace( owner, name, ( original ) => function () {

		if ( before !== undefined ) before( this );
		return measure( original, this, arguments, ( start ) => add( part, start, name ) );

	} );

	// A question to the GPU. The way there and back and the copying belong to the question itself, the rest is waiting for the GPU. If the GPU
	// has got no work since the last question, there is nothing to wait for.

	const answered = ( start, name, who, bytes ) => {

		const ms = add( 'read', start, name ), wait = asked >= who ? 0 : Math.max( 0, ms - TRIP - COPY * ( bytes || 0 ) / MIB );
		if ( ms >= 0.1 ) asked = Math.max( asked, who ); // otherwise the browser may have answered it itself
		if ( ms >= TRIP && ms > longest ) { longest = ms; slowest = questions; }
		if ( wait === 0 ) return;
		frame.readWait += wait;
		frame.copyWait += isCopying( start, start + wait );

		// If this takes longer than the work the GPU has got meanwhile, it has been busy since then. That may have begun in the last frame.

		working( callsThen === calls && wait > pending ? since : start, start + wait );

	};

	// When the answer comes, the GPU has often finished everything, and nobody can tell any more that it was at work until then. So it is asked right
	// before. Browsers tell the state of a fence only once per task and repeat it until the next one, but the first answer is always new. So a second
	// fence is kept for this moment. That is only done while there are questions that take long, and before the longest one of a frame.

	let questions = 0, longest = 0, slowest = 0, expected = 0, doubts = 0; // number of the last question in this frame, the longest one: its time and its number, the same number in the frames before, and for how many more frames this counts

	const askBefore = () => {

		for ( const entry of waiting ) {

			const { target, second, start } = entry;
			if ( second === null || isGone( entry ) ) continue;
			entry.second = null;
			const isOpen = target.getSyncParameter( second, target.SYNC_STATUS ) !== target.SIGNALED;
			target.deleteSync( second );
			if ( isOpen ) { working( start, now() ); return; }

		}

	};

	const question = ( owner, name, who, size ) => replace( owner, name, ( original ) => function () {

		if ( inner === false && ++ questions === expected ) safely( askBefore );
		return measure( original, this, arguments, ( start ) => answered( start, name, who, size?.( arguments ) ) );

	} );

	const work = ( target, atMost = Infinity ) => { // for every draw call, so it has to be quick

		if ( target !== newest ) { touched.add( target ); newest = target; }
		asked = 0;
		if ( pending !== Infinity ) pending += atMost;

	};

	const from = ( t ) => { since = t; pending = 0; callsThen = calls; };

	// The graphics process copies new data before it goes on with the next command, the GPU does it between its other work.

	const isCopying = ( from, until ) => Math.max( 0, Math.min( until, copyUntil ) - Math.max( from, copyStart ) ); // for how long meanwhile

	const copied = ( t ) => {

		const until = Math.min( copyUntil, t );
		if ( until > copyFrom ) { frame.copying += until - copyFrom; copyFrom = until; }

	};

	const copyAgain = ( ms, gpuMs ) => {

		const t = now();
		frame.gpuCopy += gpuMs;
		copied( t );
		if ( copyUntil < t ) copyStart = copyFrom = copyUntil = t;
		copyUntil += ms;
		frame.copy += ms;
		pending += 1.2 * ms;

	};

	const send = ( original, self, args, name, bytes, [ again, onGpu ], factor ) => {

		frame.bytes += bytes;

		return measure( original, self, args, ( start ) => {

			const ms = add( 'upload', start, name ), wait = Math.max( 0, ms - SEND - COPY * bytes / MIB );
			frame.uploadWait += wait;
			const base = factor ?? ms - wait;
			copyAgain( again * base, Math.max( onGpu * base, LEAST * bytes / MIB ) );

		} );

	};

	const upload = ( owner, name, times ) => replace( owner, name, ( original ) => function () {

		let bytes = 0;
		try { bytes = uploadSize[ name ]( arguments ) || 0; } catch { /* the browser will complain about the arguments itself */ }
		work( this, 0.5 * bytes / MIB );
		return send( original, this, arguments, name, bytes, times );

	} );

	// These functions only pass work on. If one takes long, the GPU's side is not ready for more, or it is building shaders.

	const passOn = ( original, self, args ) => measure( original, self, args, ( start ) => { const ms = now() - start; frame.waited += ms; book( ms ); } );

	// Chrome stops the page inside any WebGL call when too many commands are waiting: with a slow GPU, 2000 ordinary draw calls are enough. From
	// outside, that is one long pause between two draw calls, much longer than the others, and JavaScript between them looks the same. To tell them
	// apart, every single call would have to be timed, and that costs too much to do it all the time. So it is done for a few frames after such a
	// pause (`timing` > 0), and then there is a rest. What was inside of the calls is waiting. findStops() uses that for the other frames as well.

	const beginDrawing = () => {

		// The browser stops the page only while the GPU is behind. WebGL 1 does not tell whether it is.

		lastDraw = 0;
		crowd = waiting.length > 0 ? waiting.reduce( ( sum, entry ) => sum + entry.frame.draws, 0 ) : context !== null && context.fenceSync === undefined ? frames.slice( - 2 ).reduce( ( sum, f ) => sum + f.draws, 0 ) : - Infinity;

	};

	const drew = ( target, draws, vertices ) => {

		if ( target !== undefined ) work( target );
		if ( frame.drew === false ) { frame.drew = true; frame.drewAt = now(); }
		frame.draws += draws;
		if ( draws > 0 ) { frame.orders ++; if ( timing > 0 && depth === 0 ) frame.untimed ++; }
		frame.vertices += vertices || 0;

		if ( inCallback === false ) {

			// A timer for example. The microtask comes when it is over, and the time until the next one is no pause.

			frame.strays ++;
			if ( isDrawing === false ) { isDrawing = true; beginDrawing(); soon.call( root, () => { isDrawing = false; } ); }

		}

		if ( ( ++ calls & 15 ) !== 0 && lastDraw > 0 ) return;

		const t = now(), gap = t - lastDraw - inside + insideThen;

		if ( lastDraw > 0 ) {

			if ( gap > PAUSE && gap > 4 * shortest && crowd + frame.draws >= CROWD ) { frame[ inCallback ? 'pauses' : 'strayPauses' ] += gap; frame.pause = Math.max( frame.pause, gap ); }
			shortest = Math.min( shortest, gap );

		}

		lastDraw = t;
		insideThen = inside;
		from( t );

	};

	// These can call each other: other tools put functions of their own in between, and somebody may have kept one from an earlier round. So each one
	// counts without the others inside of it (`nested`).

	const closely = ( original ) => function () {

		if ( timing === 0 || inner ) return original.apply( this, arguments ); // the game may have kept this function
		const others = nested, then = inside, start = now();
		nested = 0;
		depth ++;

		try { return original.apply( this, arguments ); } finally {

			const ms = now() - start - inside + then, own = ms - nested;
			nested = others + ms;
			depth --;
			frame.timed ++;
			if ( own > STOP ) frame[ inCallback ? 'stopped' : 'strayStopped' ] += own;

		}

	};

	const plan = ( t ) => { // between two frames

		const isPause = frame.pause > 0, isLong = t - last > low; // a game that runs well needs no explanation

		if ( timing > 0 ) {

			if ( isPause ) caught ++;
			if ( -- timing > 0 && caught < ENOUGH && endTest === null ) return;

			// Pauses that come only now and then need more patience.

			patience = caught > 0 ? ROUND : Math.min( LONGEST_ROUND, 2 * patience );
			timing = 0;
			closer.restore();
			nextRound = t + Math.max( REST, ( t - roundStart ) / EFFORT );

		} else if ( isPause && isLong && t >= nextRound && endTest === null ) {

			timing = patience;
			caught = 0;
			roundStart = t;
			const types = context === null ? [] : [ Object.getPrototypeOf( context ), ...extensions ];
			if ( device !== null ) types.push( ...GPU_TYPES.map( ( name ) => root[ name ]?.prototype ) );
			for ( const type of types ) for ( const [ name, { value } ] of Object.entries( Object.getOwnPropertyDescriptors( type ?? {} ) ) ) if ( name !== 'constructor' && typeof value === 'function' ) closer.replace( type, name, closely );

		}

	};

	// The texts of shaders can be long, so only a number of 53 bits is kept of each. That two different ones get the same number is about as likely
	// as one in a billion for 5000 texts.

	const numberOf = ( text ) => {

		let a = 0x9E3779B9, b = 0x5F356495;
		for ( let i = 0; i < text.length; i ++ ) { const c = text.charCodeAt( i ); a = Math.imul( a ^ c, 0x85EBCA77 ); b = Math.imul( b ^ c, 0xC2B2AE3D ); a ^= a >>> 15; b ^= b >>> 13; }
		return ( b & 0x1FFFFF ) * 0x100000000 + ( a >>> 0 );

	};

	const fresh = ( target ) => { work( target ); frame.fresh = true; };
	const builds = ( target ) => { fresh( target ); frame.builds ++; built ++; };

	// How large the picture is. For `drawingBufferWidth`, Firefox has to ask its graphics process after every change, and the page would wait there
	// (0.8 ms with 3,000 draw calls on their way, measured in Firefox 161). So the size of the canvas counts, which every browser knows at once. A game
	// can draw into several canvases. Then the largest one is its picture. Each frame only gets a reference to it, and a picture is a new object when its
	// size has changed. `of` tells which ones belong together.

	const pictures = new WeakMap(); // the context of a canvas -> its picture

	const see = ( target ) => {

		const { width, height } = target.canvas ?? {};
		if ( ! ( Number.isInteger( width ) && Number.isInteger( height ) && width > 0 && height > 0 ) ) return;
		let picture = pictures.get( target );
		if ( picture?.width !== width || picture.height !== height ) { picture = { width, height, of: picture?.of ?? {} }; pictures.set( target, picture ); }
		if ( frame.picture === null || frame.picture.of === picture.of || width * height > frame.picture.width * frame.picture.height ) frame.picture = picture;

	};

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

	// Some extensions have drawing functions of their own. If the recorder was started late, the game may have their objects already. Asking
	// the context again gives the same ones.

	const contextOfExtension = new WeakMap(), extensions = new Set(), known3d = new WeakSet(); // extensions: the prototypes. known3d: contexts whose extensions are known
	const contextOf = ( x ) => x?.isContextLost === undefined ? contextOfExtension.get( x ) : x;
	const drawingWith = ( gl ) => { if ( gl !== context && gl?.isContextLost !== undefined ) context = gl; return gl; }; // a call without its context fails in the browser as well

	const watchExtension = ( gl, extension ) => {

		const owner = extension && Object.getPrototypeOf( extension );
		if ( ! owner || owner === Object.prototype || contextOfExtension.has( extension ) ) return;
		contextOfExtension.set( extension, gl );
		if ( extensions.has( owner ) ) return;
		extensions.add( owner );
		watchDraws( owner, ( x ) => context = contextOf( x ) ?? context );

	};

	const findExtensions = ( gl ) => {

		if ( gl.getExtension === undefined || known3d.has( gl ) ) return;
		known3d.add( gl );
		for ( const name of [ ...DRAWING_EXTENSIONS, 'OES_vertex_array_object' ] ) watchExtension( gl, originalOf( Object.getPrototypeOf( gl ), 'getExtension' ).call( gl, name ) );

	};

	// A canvas always gives the same context. If the recorder was started late, this one may be old. No browser asks the graphics process for these.

	const isUnused = ( gl ) => gl.isContextLost() === false && [ gl.CURRENT_PROGRAM, gl.ARRAY_BUFFER_BINDING, gl.TEXTURE_BINDING_2D ].every( ( name ) => originalOf( Object.getPrototypeOf( gl ), 'getParameter' ).call( gl, name ) === null );

	for ( const type of [ root.HTMLCanvasElement, root.OffscreenCanvas ] ) replace( type?.prototype, 'getContext', ( original ) => function () {

		const result = original.apply( this, arguments );
		if ( result?.getExtension !== undefined && known3d.has( result ) === false && isUnused( result ) ) known3d.add( result ); // a new one: getExtension() below will see everything
		return result;

	} );

	for ( const type of [ root.WebGLRenderingContext, root.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		for ( const name of SHADER_QUERIES ) replace( G, name, ( original ) => function ( object, value ) {

			// The readiness question of the extension never waits.

			if ( value === COMPLETION_STATUS_KHR ) return original.apply( this, arguments );
			const building = linked.has( object ) && ANSWERED_EARLIER.includes( value ) === false;
			return measure( original, this, arguments, ( start ) => { if ( building ) { linked.delete( object ); add( 'shader', start, name ); } else answered( start, name, PROCESS ); } );

		} );

		for ( const name of QUESTIONS ) question( G, name, PROCESS );
		question( G, 'finish', GPU );
		question( G, 'getBufferSubData', GPU, ( a ) => arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ) );

		// With a pixel buffer, readPixels() only orders the copy.

		replace( G, 'readPixels', ( original ) => function () {

			if ( typeof arguments[ 6 ] === 'number' ) { work( this ); return original.apply( this, arguments ); }
			return measure( original, this, arguments, ( start ) => answered( start, 'readPixels', GPU, 4 * arguments[ 2 ] * arguments[ 3 ] * ( arguments[ 6 ]?.BYTES_PER_ELEMENT || 1 ) ) );

		} );

		for ( const name of GL_UPLOADS ) upload( G, name, copyTimes.gl );
		for ( const name of GL_FILLS ) replace( G, name, ( original ) => function () { drew( drawingWith( this ), 0, 0 ); return original.apply( this, arguments ); } );
		for ( const name of GL_COPIES ) replace( G, name, ( original ) => function () { work( this ); return original.apply( this, arguments ); } );
		watchDraws( G, drawingWith );

		replace( G, 'getExtension', ( original ) => function () { const extension = original.apply( this, arguments ); watchExtension( this, extension ); return extension; } );

		replace( G, 'shaderSource', ( original ) => function ( shader, text ) {

			if ( shader ) parts.set( shader, [ numberOf( String( text ) ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'attachShader', ( original ) => function ( program, shader ) {

			if ( program && shader ) parts.set( program, [ ...( parts.get( program ) || [] ), ...( parts.get( shader ) || [] ) ] );
			return original.apply( this, arguments );

		} );

		replace( G, 'compileShader', ( original ) => function ( shader ) {

			if ( shader ) linked.add( shader );
			fresh( this );
			return original.apply( this, arguments );

		} );

		replace( G, 'linkProgram', ( original ) => function ( program ) {

			if ( program ) {

				if ( programs.size > 5000 ) programs.clear(); // a page that never stops inventing shaders must not fill the memory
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
			frame.fresh = true;
			return measure( original, this, arguments, ( start ) => add( 'shader', start, 'useProgram' ) );

		} );

	}

	// Taking a picture of the canvas is a question as well. Making a file of it takes time in any case.

	for ( const type of [ root.HTMLCanvasElement, root.OffscreenCanvas ] ) for ( const name of [ 'toDataURL', 'toBlob', 'convertToBlob' ] ) timed( type?.prototype, name, 'read' );

	const copyPicture = ( owner, name ) => replace( owner, name, ( original ) => function ( source ) {

		if ( canvases.has( source ) === false ) return original.apply( this, arguments );
		if ( name === 'drawImage' && this ) withPicture.add( this );
		return measure( original, this, arguments, ( start ) => answered( start, name, GPU ) );

	} );

	// Only a 2D canvas with a copy of a 3D picture has to wait for the GPU. In all others, the time goes into the reading itself.

	const withPicture = new WeakSet();

	for ( const type of [ root.CanvasRenderingContext2D, root.OffscreenCanvasRenderingContext2D ] ) {

		copyPicture( type?.prototype, 'drawImage' );
		replace( type?.prototype, 'getImageData', ( original ) => function () {

			return measure( original, this, arguments, ( start ) => { if ( withPicture.has( this ) ) answered( start, 'getImageData', GPU, 4 * arguments[ 2 ] * arguments[ 3 ] ); else add( 'read', start, 'getImageData' ); } );

		} );

	}

	copyPicture( root, 'createImageBitmap' );

	// WebGPU

	const gpu = ( name ) => root[ name ]?.prototype;
	const copies = ( n ) => n === undefined ? 1 : n;
	const bundled = new WeakMap(); // a bundle, or its encoder -> [ draws, vertices ]
	const Device = gpu( 'GPUDevice' ), Queue = gpu( 'GPUQueue' ), Pass = gpu( 'GPURenderPassEncoder' ), Bundle = gpu( 'GPURenderBundleEncoder' );

	// After a device is lost, some browsers never answer again.

	const meet = ( target ) => {

		if ( ! target?.lost ) return; // called on something else, the browser complains
		device = target;
		if ( met.has( target ) ) return;
		met.add( target );
		target.lost.then( () => lost.add( target.queue ) );

	};

	replace( Device, 'createCommandEncoder', ( original ) => function () { meet( this ); return original.apply( this, arguments ); } );

	const creates = ( target ) => { meet( target ); builds( target?.queue ); };
	for ( const name of [ 'createRenderPipeline', 'createComputePipeline' ] ) {

		timed( Device, name, 'pipeline', creates );

		// The page does not wait for these.

		replace( Device, name + 'Async', ( original ) => function () {

			meet( this );
			work( this?.queue );
			built ++;
			if ( ++ openPipelines >= atOnce ) frame.fresh = true;

			// The page gets the promise that comes after this one. Otherwise the browser would not report an error that the page does not handle.

			return original.apply( this, arguments ).finally( () => { openPipelines --; } );

		} );

	}

	for ( const name of [ 'writeBuffer', 'writeTexture', 'copyExternalImageToTexture' ] ) upload( Queue, name, copyTimes.gpu );

	// Memory that was mapped for writing is sent when it is unmapped.

	const mapped = new WeakMap(); // a buffer -> bytes

	replace( gpu( 'GPUBuffer' ), 'getMappedRange', ( original ) => function () {

		const range = original.apply( this, arguments );
		if ( ( this.usage & MAP_READ ) === 0 ) mapped.set( this, ( mapped.get( this ) || 0 ) + range.byteLength );
		return range;

	} );

	timed( Device, 'createBuffer', 'upload' ); // slow if its memory is mapped at once
	replace( gpu( 'GPUBuffer' ), 'unmap', ( original ) => function () {

		const bytes = mapped.get( this ) || 0;
		mapped.delete( this );
		return send( original, this, arguments, 'unmap', bytes, MAPPED, bytes / MIB );

	} );

	replace( Queue, 'submit', ( original ) => function () { drew( this, 0, 0 ); return passOn( original, this, arguments ); } );
	replace( gpu( 'GPUCanvasContext' ), 'getCurrentTexture', ( original ) => function () { if ( this?.canvas ) { canvases.add( this.canvas ); see( this ); } return passOn( original, this, arguments ); } );

	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect' ] ) {

		const indirect = name.endsWith( 'Indirect' ), vertices = indirect ? () => 0 : ( a ) => a[ 0 ] * copies( a[ 1 ] ); // indirect: only the GPU knows

		replace( Pass, name, ( original ) => function () { frame.draws ++; frame.orders ++; if ( indirect ) frame.sealed ++; frame.vertices += vertices( arguments ) || 0; return original.apply( this, arguments ); } );
		replace( Bundle, name, ( original ) => function () {

			const [ draws, sum ] = bundled.get( this ) || [ 0, 0 ];
			if ( this ) bundled.set( this, [ draws + 1, sum + ( vertices( arguments ) || 0 ) ] );
			return original.apply( this, arguments );

		} );

	}

	replace( Bundle, 'finish', ( original ) => function () { const bundle = original.apply( this, arguments ); bundled.set( bundle, bundled.get( this ) ); return bundle; } );
	replace( Pass, 'executeBundles', ( original ) => function ( list ) {

		if ( ! list?.[ Symbol.iterator ] ) return original.apply( this, arguments ); // the browser complains
		const all = [ ...list ]; // may be something that can be read only once
		frame.orders ++;
		for ( const bundle of all ) { const [ draws, vertices ] = bundled.get( bundle ) || [ 0, 0 ]; frame.draws += draws; frame.sealed += draws; frame.vertices += vertices; }
		return original.call( this, all );

	} );

	for ( const name of [ 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect' ] ) replace( gpu( 'GPUComputePassEncoder' ), name, ( original ) => function () { frame.dispatches ++; return original.apply( this, arguments ); } );

	// A context that was lost does not know its old fences any more, also when it has come back. Asking for one would be an error that the game
	// sees. isSync() is none, and no browser asks the graphics process for it.

	const isLost = ( target ) => lost.has( target ) || target.isContextLost?.() === true;
	const isGone = ( { target, sync } ) => isLost( target ) || ( sync !== null && target.isSync( sync ) === false );

	// Something that is drawn with for the first time. A call without its context fails in the browser as well: such a target is none.

	const meetTarget = ( target ) => {

		try {

			if ( isLost( target ) ) return false;
			if ( target.onSubmittedWorkDone !== undefined ) return true;
			findExtensions( target );
			return target.isContextLost !== undefined;

		} catch { return false; }

	};

	// The GPU: after each piece of work a mark is left behind, and later the browser is asked whether the GPU has reached it. The mark has to
	// follow right after drawing. A browser can hold back the next frame until the GPU has caught up, and then the wait would be over already.

	const mark = () => {

		for ( const target of touched ) {

			if ( meetTarget( target ) === false ) continue;
			const entry = { frame, target, start: now(), end: 0, sync: null, second: null };

			if ( target.onSubmittedWorkDone !== undefined ) {

				const done = () => { entry.end = now(); };
				target.onSubmittedWorkDone().then( done, done );

			} else {

				if ( target.canvas ) { canvases.add( target.canvas ); if ( frame.drew ) see( target ); }
				if ( target.fenceSync === undefined ) { frame.blind = true; continue; } // WebGL 1 cannot tell when the GPU has finished

				// Safari builds missing shaders inside fenceSync().

				passOn( () => {

					entry.sync = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 );
					if ( doubts > 0 && kind !== 'firefox' ) entry.second = target.fenceSync( target.SYNC_GPU_COMMANDS_COMPLETE, 0 ); // see askBefore()
					target.flush();

				}, null, [] );
				if ( entry.sync === null ) continue; // the context is lost

			}

			if ( frame.marked === false ) frame.sent = entry.start;
			frame.marked = true;
			waiting.push( entry );

		}

		if ( touched.size > 0 && callsThen !== calls ) from( now() );
		touched.clear();
		newest = null;

	};

	const reached = ( { target, sync, end } ) => sync === null ? end > 0 : target.getSyncParameter( sync, target.SYNC_STATUS ) === target.SIGNALED;

	const forget = ( { target, sync, second } ) => { if ( sync !== null ) target.deleteSync( sync ); if ( second !== null ) target.deleteSync( second ); };

	const markOutside = () => { if ( touched.size > 0 ) mark(); }; // with the next look. Otherwise it would seem that the page and the GPU had nothing to do.

	const settle = () => {

		const open = []; // marks are reached in their order, so one that is open is enough

		for ( let i = 0; i < waiting.length; i ++ ) {

			const entry = waiting[ i ];
			if ( open.includes( entry.target ) ) continue;
			if ( isGone( entry ) ) { waiting.splice( i --, 1 ); entry.frame.marked = false; continue; }

			if ( reached( entry ) === false ) {

				open.push( entry.target );
				if ( sleepy && entry.sync === null ) submit.call( entry.target, [] );
				continue;

			}

			waiting.splice( i --, 1 );
			forget( entry );
			if ( entry.frame.lag === null ) frame.finished ++;
			entry.frame.end = entry.end || now();
			entry.frame.lag = Math.max( entry.frame.lag, entry.frame.end - entry.start );
			if ( sure === false ) entry.frame.exact = false; // it may have been finished while the page was busy

		}

	};

	// The page has done nothing since the last look. Did the GPU have work meanwhile? If it finished in between, nobody knows when: half of
	// the time counts then, which is right on average. A late look means that something else kept the page busy. It began at some point
	// before the look was due, on average after half of the interval. The looks after a longer piece of work are due at once.

	const rest = ( t ) => {

		const before = waiting.length > 0, gap = Math.max( 0, t - lastBeat - elsewhere ), late = due === 0 && gap > LATE, free = due > 0 ? Math.min( gap, AT_ONCE ) : late ? BEAT / 2 : gap;
		if ( late ) awake = t;
		settle();
		const busy = waiting.length > 0 ? 1 : before ? 0.5 : 0;
		frame.waited += free * busy;
		if ( before ) frame.copyWait += isCopying( t - free, t );
		frame.idle += free * ( 1 - busy );
		if ( held ) frame.held += gap - free;
		if ( held && kind === 'safari' && device !== null ) { frame.stood += gap - free; frame.still += isCopying( lastBeat, t - free ); }
		held = false;
		lastBeat = t;
		elsewhere = 0;
		return late;

	};

	// The most important look is the one right after a longer piece of work, above all the frame function: is the GPU still busy with an older
	// frame? Browsers answer with old news at first, because the news comes with a task of its own, or with two: in Chrome and Safari a fence
	// may be asked only once per task, in Firefox a message brings the answer, in WebGPU one task takes it from the graphics process and the
	// next one brings it here. If the page is busy, the next frame function or a timer of the page can come in between.
	//
	// But tasks of one kind keep their order. So at the end of the work, a timer is started and a message is sent. They wait behind everything
	// that had arrived then. If a fence is still open after both, whenever that is, the GPU had not finished at the end of the work. Nothing is
	// known about the time after that. In WebGPU, a second message, sent by the timer, waits behind the second task. A sleepy Firefox needs an
	// empty submit() first, and time to answer. If the next frame comes earlier, the page was not waiting for the GPU.
	//
	// The same is true for two beats in a row: at the second one, there is news about everything the GPU had finished when the first one was due.
	//
	// If Chrome stops the page inside of a call, only timers run before the next frame function, and every message comes one frame late. But there,
	// the news about a fence waits in the queue of the timers, behind the last question. So the timer from before the work, which comes after it, has
	// fresh news already, though not about what was ordered meanwhile. Nobody has checked this order in workers, so it counts only in pages.

	const decide = ( f, until ) => {

		if ( waiting.length === 0 ) return;
		working( waiting[ 0 ].start, until );
		if ( waiting[ 0 ].frame.t >= f.t ) return;
		f.behind = true;
		if ( kind === 'chrome' ) f.older = Math.max( f.older, new Set( waiting.filter( ( entry ) => entry.frame.t < f.t ).map( ( entry ) => entry.frame ) ).size ); // Safari tells it up to five frames late while the page is busy

	};

	// Another timer and message are sent before the frame function runs, so one of them arrives before all timers and messages of the page. If it
	// is late, the browser itself has held the page back. If the page is busy, the next frame function can come before the last looks, so they
	// carry the number of their round.

	const post = ( kind, itsRound ) => channel.port2.postMessage( [ kind, itsRound ] );
	const ask = () => { due = 0; post( 0, ++ round ); later.call( root, look, 0, 5, round ); };

	const askNow = ( t ) => {

		const last = asking[ asking.length - 1 ], again = last?.itsRound === round; // a page can have many frame functions, one after the other
		lastBeat = awake = t;
		elsewhere = 0;
		if ( again && t - last.end < AT_ONCE ) return;
		if ( again ) round ++;
		due = again ? 3 : 5;
		sure = false;
		asking.push( { itsRound: round, frame, end: t, left: 2 } );
		post( 1, round );
		later.call( root, look, 0, 2, round );

	};

	// Safari holds a timer back for up to 30 ms if it was started by a timer, in low power mode and in an embedded page that nobody has clicked
	// yet. A timer that was started by a message is punctual. So each beat sends a message, and that starts the next one.

	const beat = ( itsChain ) => safely( () => {

		if ( itsChain !== chain ) return;
		const t = now(), end = awake, late = rest( t );
		if ( waiting.length > 0 && plans.length > ( sleepy ? 1 : 0 ) ) working( waiting[ 0 ].start, plans[ 0 ] );
		if ( beats > 0 && -- beats === 0 ) { decide( frame, end ); sure = true; }
		if ( late ) { ask(); askNow( t ); }
		markOutside();
		plans.push( planned );
		if ( plans.length > ( sleepy ? 2 : 1 ) ) plans.shift();
		post( NEXT_BEAT, chain );

	} );

	const goOn = () => {

		const t = now();
		if ( rest( t ) ) { ask(); askNow( t ); }
		markOutside();
		planned = t + BEAT;
		later.call( root, beat, BEAT, chain );

	};

	// which: 0 for the message and 5 for the timer before the work, 1 and 2 for the same after it, 3 for the message that the latter sends

	const look = ( which, itsRound ) => safely( () => {

		rest( now() );
		markOutside();
		if ( itsRound === round ) due --;
		if ( which === 0 ) return;
		const work = asking.find( ( x ) => x.itsRound === itsRound ), webgpu = waiting.length > 0 && waiting[ 0 ].sync === null;
		if ( which === 5 ) { if ( kind === 'chrome' && page && webgpu === false && work !== undefined && waiting[ 0 ]?.frame.t < work.frame.t ) decide( work.frame, work.end ); return; }
		if ( which === 2 ) post( 3, itsRound );
		if ( which === 3 ) asking.splice( asking.indexOf( work ), 1 ); else if ( -- work.left > 0 || webgpu ) return;
		if ( webgpu && sleepy ) { if ( itsRound === round ) beats = 2; return; }
		decide( work.frame, work.end );
		if ( itsRound === round ) sure = true;

	} );

	channel.port1.onmessage = ( { data: [ which, number ] } ) => { if ( which !== NEXT_BEAT ) look( which, number ); else if ( number === chain ) safely( goOn ); };

	// Frames

	// A frame lasts from the first callback of one browser frame to that of the next. The time the browser passes to the callback is not
	// used for this: after a stall it lies in the past, and an 80 ms stall would look like 50 ms.

	// Browsers stop the pictures of a page that nobody sees, or show one per second. That is no stutter. If the whole page is hidden, it is told so,
	// see hide(). If it is embedded in another page that was scrolled on, an observer notices, but not in Firefox when the two belong to different
	// sites. And a worker is told nothing. But then there is no picture for a long time, and nobody is busy, also not with new shaders.

	const embedded = page !== undefined && root.parent !== undefined && root.parent !== root;
	let unseen = false, away = false; // away: the last frame was one of those

	const isAway = ( f, ms ) => {

		if ( ms <= slow || unseen || seenAgain > last ) return ms > slow; // the news that it is in sight again can come before the first picture
		return ( embedded || page === undefined ) && ms > ( away ? slow : AWAY ) && f.idle > 0.9 * ms && [ f, ...frames.slice( - 2 ) ].some( ( x ) => x.fresh || x.creating ) === false;

	};

	const observer = embedded && root.IntersectionObserver ? new root.IntersectionObserver( ( list ) => {

		const { isIntersecting, boundingClientRect: r } = list[ list.length - 1 ];
		if ( unseen ) seenAgain = now();
		unseen = isIntersecting === false && r.bottom > 0 && r.top < root.innerHeight && r.right > 0 && r.left < root.innerWidth; // not if the game's page itself was scrolled

	} ) : null;

	// The command starts this before the page has any element, but not before its first picture.

	if ( observer !== null ) raf.call( root, () => { if ( running && page.documentElement ) observer.observe( page.documentElement ); } );

	// Why the frame that is under way does not count, or null. The words are explained in timeline.js.

	const whyLost = ( isLongAway ) => {

		if ( last === 0 ) return frame.hidden ? 'hidden' : 'start'; // nothing was shown yet
		if ( frame.hidden ) return replied > last ? 'question' : 'hidden';
		return isLongAway === false ? null : unseen || seenAgain > last ? 'unseen' : 'away';

	};

	const lose = ( why, to ) => {

		const from = last === 0 ? begun : last, before = gaps[ gaps.length - 1 ];
		if ( before?.[ 0 ] === why && before[ 2 ] === from ) before[ 2 ] = to; else gaps.push( [ why, from, to ] );

	};

	// Only the last frames of a long recording are kept.

	const shorten = () => {

		frames = frames.slice( - KEEP );
		const { t } = frames[ 0 ];
		while ( gaps.length > 0 && gaps[ 0 ][ 1 ] < t ) gaps.shift(); // what was missing there belongs to this now
		gaps.unshift( [ 'old', begun, t ] );

	};

	const change = ( t ) => {

		copied( t );
		frame.dt = t - last;
		away = isAway( frame, frame.dt );
		const why = whyLost( away );
		if ( why === null ) frames.push( frame ); else lose( why, t );
		if ( frame.picture !== null ) latest = frame.picture;
		last = t;
		frame = begin( t );

	};

	const next = ( time ) => {

		mark(); // work outside requestAnimationFrame
		const t = now(), late = rest( t );
		beats = 0;
		if ( late ) { ask(); askNow( t ); } // a longer piece of work right before this frame
		plan( t );
		change( t );
		if ( frames.length > 1.2 * KEEP ) shorten();
		lastTime = time;
		if ( longest > 0 ) { expected = slowest; doubts = DOUBTS; } else if ( doubts > 0 && -- doubts === 0 ) expected = 0;
		questions = longest = 0;
		if ( t - planned > SILENT ) { chain ++; plans.length = 0; goOn(); } // some pages clear all timers there are, also this one

	};

	const isNext = ( time ) => time !== lastTime && isHolding( time ) === false; // what paceFrames() holds back is still the same frame

	const run = ( callback, time ) => {

		if ( running === false ) return callback( time );

		safely( () => {

			if ( isNext( time ) ) next( time ); else rest( now() );
			inCallback = true;
			callbackStart = now();
			beginDrawing();
			if ( askedFor !== frame ) { askedFor = frame; ask(); } // nothing else can come between the frame functions of one frame

		} );

		try { callback( time ); } finally { safely( () => { mark(); follow(); } ); }

	};

	// An async frame function goes on after its first `await` in microtasks. These run right after it and belong to it. Their end is found by
	// queueing behind them, until nothing has happened for a while. This takes some millionths of a second.

	const follow = () => {

		let quiet = 0, seen = now();

		const check = () => safely( () => {

			const t = now();
			quiet = t - seen > 0.05 || touched.size > 0 ? 0 : quiet + 1;
			seen = t;
			mark();
			if ( quiet < 32 ) { soon.call( root, check ); return; }
			frame.callback += t - Math.max( callbackStart, frame.t );
			inCallback = false;
			held = true;
			askNow( t );

		} );

		soon.call( root, check );

	};

	replace( root, 'requestAnimationFrame', ( original ) => function ( callback ) {

		if ( typeof callback !== 'function' ) return original.apply( this, arguments ); // the browser complains
		return original.call( this, ( time ) => run( callback, time ) );

	} );

	const tick = ( time ) => {

		if ( running === false ) return;
		safely( () => { if ( isNext( time ) ) next( time ); } );
		raf.call( root, tick );

	};

	// The page stands still until the player has answered. That is no stutter either.

	for ( const name of [ 'alert', 'confirm', 'prompt', 'print' ] ) replace( root, name, ( original ) => function () { try { return original.apply( this, arguments ); } finally { frame.hidden = true; replied = now(); } } );

	// Browsers stop hidden pages. That is no stutter.

	const hide = () => { hidden = page.visibilityState !== 'visible'; frame.hidden = true; };

	if ( page ) {

		hidden = frame.hidden = page.visibilityState !== 'visible';
		page.addEventListener( 'visibilitychange', hide );

	}

	raf.call( root, tick );
	lastBeat = now();
	goOn();

	// Asked once, and only when a report is made, because the question can make the page wait.

	const findGpu = () => {

		if ( gpuName !== '' ) return gpuName;

		if ( device !== null && device.adapterInfo ) {

			gpuName = [ device.adapterInfo.vendor, device.adapterInfo.architecture, device.adapterInfo.description ].filter( Boolean ).join( ' ' );

		} else if ( context?.isContextLost() === false ) {

			inner = true;
			gpuName = String( context.getParameter( context.RENDERER ) );
			if ( /^(webkit webgl|mozilla)$/i.test( gpuName ) && context.getExtension( 'WEBGL_debug_renderer_info' ) !== null ) gpuName = String( context.getParameter( 0x9246 ) );
			inner = false;

		}

		return gpuName;

	};

	// Browsers that protect against tracking have a clock with long steps. This is measured once: from one change to the next.

	const clockStep = () => {

		const change = () => { const t = now(); let after = t; for ( let i = 0; i < 1e7 && after === t; i ++ ) after = now(); return after; };

		if ( stepMs === null ) {

			stepMs = Infinity;
			for ( let i = 0, t = change(); i < 3 && stepMs > COARSE; i ++ ) { const next = change(); stepMs = Math.min( stepMs, next - t ); t = next; } // another program can take the processor for a moment, and that looks like a long step

		}

		return stepMs;

	};

	const clock = () => running ? now() : stopped;
	const lastMarked = ( list, to ) => { for ( let i = to - 1; i >= 0; i -- ) if ( list[ i ].marked ) return list[ i ]; };

	// If every call is timed, the frame takes longer. That is not the game's fault, so these frames are left out, unless this is only a small part of
	// them, or they would have been slow all the same: the timing often begins in the middle of a stutter.

	const isDistorted = ( f ) => { const more = SWITCH + f.timed * TIMED; return f.timed !== null && more > 0.1 * f.dt && f.dt - more <= slow; };

	/** `seconds`: only the last part of the recording. `wanted`: its frames, `all`: some before them as well. */
	const recorded = ( seconds = Infinity ) => {

		// The frames before show what is usual, and the reason for a long frame may be in them. But hours of recording must not make this slow.

		const t = clock(), since = t - 1000 * seconds, isWanted = ( f ) => f.old === false && f.t + f.dt > since;
		let first = frames.length;
		while ( first > 0 && isWanted( frames[ first - 1 ] ) ) first --;
		const from = Math.max( 0, first - LEAD ), list = frames.slice( from ).filter( ( f ) => f.test === false );

		// A freeze that is not over yet

		if ( last > 0 && t - last > slow && frame.hidden === false && frame.test === false && isAway( frame, t - last ) === false ) list.push( { ...frame, dt: t - last, callback: frame.callback + ( inCallback ? t - Math.max( callbackStart, frame.t ) : 0 ) } );
		const older = lastMarked( frames, from ) ?? earlier; // the last picture before them
		findExtras( list, t, older === null ? 0 : older.end || t );

		const known = []; // what the last round before them has found out
		for ( let i = from - 1; i >= 0 && known.length < ENOUGH; i -- ) if ( frames[ i ].timed !== null && frames[ i ].pause > 0 ) known.push( frames[ i ] );
		findStops( list, known );

		const own = list.filter( isWanted ), undistorted = own.filter( ( f ) => isDistorted( f ) === false ), wanted = undistorted.length > 0 ? undistorted : own;
		return { wanted, all: list, time: { from: Math.max( begun, since ), to: t, gaps: notRecorded( t, frames.slice( from ).filter( ( f ) => f.test && isWanted( f ) ), own.length > wanted.length ? own.filter( isDistorted ) : [] ) } };

	};

	// Everything that is not in the report: `gaps`, the frames of testGpu(), those that are left out because every call was timed, and the frame that is
	// under way.

	const notRecorded = ( t, tested, timed ) => {

		const why = last > 0 && frame.test ? 'test' : whyLost( isAway( frame, t - last ) );
		return [ ...gaps, ...tested.map( ( f ) => [ 'test', f.t, f.t + f.dt ] ), ...timed.map( ( f ) => [ 'timing', f.t, f.t + f.dt ] ), ...( why === null ? [] : [ [ why, last === 0 ? begun : last, t ] ] ) ];

	};

	const summary = ( { wanted, all, time } ) => summarize( wanted, slow, low, clockStep(), all, time );
	const report = ( seconds ) => {

		const list = recorded( seconds ), r = summary( list ), test = gpuTest === null ? null : adapt( gpuTest, slowPart( list.wanted, r, low ) );
		return { ...r, shadersBuilt: built, shadersBuiltTwice: repeated, gpuTest: test, error: broken, gpu: findGpu(), canvas: sizeOf( r.timeline ) };

	};

	// The last size of the picture. If nothing was drawn in this part of the recording, the one from before. It is a copy, because Firefox sends an object
	// that is twice in an answer only once to the command.

	const sizeOf = ( timeline ) => {

		const last = timeline.filter( ( s ) => s.canvas !== null ).pop(), picture = frame.picture ?? latest;
		return last ? [ ...last.canvas ] : picture && [ picture.width, picture.height ];

	};

	// Some frames are kept: the reason for a long frame can be in one that came before it. The frame that is under way is cut in two.

	const reset = () => {

		const t = now();
		if ( inCallback ) frame.callback += t - Math.max( callbackStart, frame.t ); else rest( t );
		change( t );
		lastDraw = 0;
		earlier = lastMarked( frames, frames.length - LEAD ) ?? earlier;
		frames = frames.slice( - LEAD );
		for ( const f of frames ) f.old = true;
		begun = t;
		gaps.length = 0;
		built = repeated = 0;
		gpuTest = null;

	};

	// The frames of the test are drawn differently on purpose. They are not part of the recording. While it waits for a slow moment, nothing is changed.

	const test = async ( { wait = 0, onWait = () => {}, ...options } = {} ) => {

		if ( running === false ) throw new Error( 'WhyLag: this recorder has been stopped.' );
		const list = recorded(), part = slowPart( list.wanted, summary( list ), low ), isReady = () => running === false || isAsSlow( lastFrames( frames, part, now() ), part );

		if ( wait > 0 && part.seconds > 0 && isReady() === false ) {

			onWait( true );
			await until( isReady, 1000 * wait );
			onWait( false );
			if ( running === false ) throw new Error( 'WhyLag: this recorder has been stopped.' );

		}

		isTesting = frame.test = true;

		try {

			return gpuTest = await testGpu( { framesSince: ( time ) => frames.filter( ( f ) => f.t >= time ), isOpen: ( time ) => waiting.some( ( entry ) => entry.frame.t < time ), extensions, contextOf, onStop: ( end ) => { endTest = end; }, low, part }, options );

		} finally {

			isTesting = false; // the frame that has begun already still belongs to the test
			endTest = null;

		}

	};

	const stop = () => {

		if ( running === false ) return;
		stopped = now();
		running = false;
		active = null;
		if ( endTest !== null ) endTest();
		closer.restore();
		patches.restore();
		channel.port1.close();
		if ( page ) page.removeEventListener( 'visibilitychange', hide );
		observer?.disconnect();
		for ( const entry of waiting.splice( 0 ) ) if ( isGone( entry ) === false ) forget( entry );

	};

	return active = {
		report, reset, stop,
		text: ( seconds ) => describe( report( seconds ) ),
		frames: ( seconds ) => recorded( seconds ).wanted.map( ( f ) => ( { start: f.t, ms: f.dt, parts: split( f ), drawCalls: f.orders, objects: f.draws, vertices: f.vertices, uploadedBytes: f.bytes, shadersBuilt: f.builds, gpuLagMs: f.exact ? f.lag : null } ) ),
		testGpu: ( options ) => testing ??= test( options ).finally( () => { testing = null; } )
	};

}
