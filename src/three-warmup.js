/**
 * Builds the shaders of a three.js game behind the loading screen, so that they do not interrupt the game later.
 *
 *   import { warmUp } from 'stutterscope/three-warmup';
 *
 *   const result = await warmUp( {
 *       renderer, scene,
 *       frame: () => composer.render(),      // exactly what the game calls to draw one frame, with all passes
 *       extra: [ carModel, nextTile ],       // objects that will be added later
 *       onProgress: ( done ) => { bar.value = done; }
 *   } );
 *
 *   if ( result.complete === false ) console.log( result.missing, result.notDrawn );
 *
 * Works with WebGLRenderer and with WebGPURenderer. The tests in test/three-warmup play a scripted game and count: after `complete: true`
 * nothing is built or used for the first time any more, and all pictures are the same as without the warm-up. Tested on Linux with an Intel
 * chip, in Chrome 159 and Firefox 161:
 *  - three.js 0.188: WebGLRenderer, WebGPURenderer with WebGPU and with WebGL 2. Firefox has WebGPU on Linux only behind two settings.
 *  - three.js r128: WebGLRenderer, with WebGL 2 and WebGL 1.
 *
 * How it works
 *  1. One object per different material and geometry layout is picked, also among hidden objects, objects behind the camera and `extra`.
 *  2. They are switched on a few at a time and the game's own frame function is called. Every pass (shadow, pre-pass, ambient
 *     occlusion, main pass, bloom, output) then asks for the shaders it will need in play, so nothing about the passes is guessed.
 *  3. A shader that is not ready does not block meanwhile, the draw of that object is left out and tried again later.
 *  4. At the end one of each is drawn at once, as in play. If that needs nothing new, everything is ready.
 *
 * Objects are only changed during a call of `frame` and put back at once, so the game can go on loading and adding objects. These are
 * included when they arrive before the end. The canvas shows unfinished pictures meanwhile, so keep the loading screen in front of it.
 *
 * A loading bar moves in small jumps, because browsers cannot show new pictures while they are busy with shaders. In Firefox (measured on
 * Linux) the picture stops for every shader as long as it is built, also with functions that are called asynchronous, like
 * `renderer.compileAsync()` or `createRenderPipelineAsync()` of WebGPU. So nothing can be built unnoticed during play there, all of it has
 * to be done before.
 *
 * What it cannot know: shaders are still built later if the game
 *  - changes the number of lights, or of lights with shadows, also through lights in `extra`,
 *  - switches fog, tone mapping, colour space, the type of shadows, clipping planes or an effect that `frame` does not draw yet,
 *  - changes a material so that it needs `needsUpdate`, or adds objects and materials that `warmUp()` has never seen.
 * Call it again after such a change, behind the next loading screen. What is ready already takes almost no time then.
 *
 * `frame` is called many times with a part of the scene. It must only draw. If it draws something only once, like a reflection that is never
 * updated, let it do that again afterwards.
 */

const COMPLETION_STATUS_KHR = 0x91B1;
const NOT_READY = {}; // thrown to leave out a draw, see collectPrograms()

const isHidden = () => globalThis.document !== undefined && document.hidden;

/**
 * Continues after the browser has drawn a frame. That takes long while it is busy with shaders, and more work would only make it longer.
 * Browsers draw no frames of hidden pages, and perhaps of others that nobody sees, so after a while it goes on without one.
 */
const nextFrame = () => new Promise( ( resolve ) => {

	let checks = 0;
	const go = () => { clearInterval( timer ); setTimeout( resolve, 0 ); }, timer = setInterval( () => { if ( isHidden() || ++ checks === 20 ) go(); }, 250 );
	requestAnimationFrame( go );

} );

/** How much has been drawn in this frame. The number of draw calls would also count those without any content. */
const amount = ( { info: { render } } ) => render.triangles + render.lines + render.points;

/** Replaces a function of an object. Returns a function that puts the old one back. */
function replace( object, name, create ) {

	const usual = object[ name ], own = Object.prototype.hasOwnProperty.call( object, name ), mine = create( usual );
	object[ name ] = mine;

	return () => {

		if ( object[ name ] !== mine ) return; // somebody else has replaced it again
		if ( own ) object[ name ] = usual; else delete object[ name ];

	};

}

const contexts = new WeakMap(); // context -> result of deferLinks()

/**
 * The work behind `nonBlockingLinks()`, with more to hold on to: `busy()` tells how many programs are not finished, `leaveOut = true`
 * makes a question about one of them throw NOT_READY, `onError` gets programs that cannot be linked, `stop()` undoes everything.
 *
 * @return {?Object} null if the browser has no way to tell when a program is ready (WebGL 1 in Firefox).
 */
function deferLinks( gl, groupTime = 100 ) {

	if ( contexts.has( gl ) ) return contexts.get( gl );

	const native = gl.getExtension( 'KHR_parallel_shader_compile' ) !== null;
	if ( native === false && gl.fenceSync === undefined ) return null;

	const { linkProgram, getProgramParameter, getUniformLocation, getUniformBlockIndex } = gl;
	const waiting = new Set(); // programs to link, not handed to the browser yet
	const running = new Set(); // programs the browser is working on
	const unfinished = new WeakSet(); // both, and those deleted meanwhile: they are never reported as finished, like the extension does
	const undo = [];
	let fence = null, timer = 0, group = 1, startTime = 0;

	const isFinished = () => {

		if ( native === false ) return gl.getSyncParameter( fence, gl.SYNC_STATUS ) === gl.SIGNALED;

		for ( const program of running ) if ( getProgramParameter.call( gl, program, COMPLETION_STATUS_KHR ) === false ) return false;
		return true;

	};

	const pump = () => {

		timer = 0;

		if ( gl.isContextLost() ) { waiting.clear(); running.clear(); fence = null; startTime = 0; return; }

		if ( startTime > 0 && isFinished() ) {

			// Some drivers build side by side. A group of one that takes 70 of 100 ms has to grow, or nobody would ever notice.
			// But it is never more than twice as big as the last one: many slow shaders can follow a quick one.

			const { size } = running, part = Math.max( 1, performance.now() - startTime ) / groupTime;
			group = Math.max( 1, Math.min( 16, 2 * size, Math.max( Math.round( size / part ), part < 0.8 ? size + 1 : 0 ) ) );
			startTime = 0;

			for ( const program of running ) {

				unfinished.delete( program );

				if ( getProgramParameter.call( gl, program, gl.LINK_STATUS ) ) {

					// browsers fetch the lists of uniforms and blocks once, with the first question

					getUniformLocation.call( gl, program, '_' );
					getUniformBlockIndex?.call( gl, program, '_' );

				} else links.onError( program );

			}

			running.clear();
			if ( fence !== null ) gl.deleteSync( fence );
			fence = null;

		}

		if ( startTime === 0 && waiting.size > 0 ) {

			startTime = performance.now();

			for ( const program of waiting ) {

				waiting.delete( program );
				running.add( program );
				linkProgram.call( gl, program );
				if ( running.size >= group ) break;

			}

			if ( native === false ) fence = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
			gl.flush();

		}

		if ( startTime > 0 ) timer = setTimeout( pump, 1 );

	};

	const linkNow = ( p ) => {

		if ( unfinished.has( p ) === false ) return;
		if ( links.leaveOut ) throw NOT_READY;
		if ( waiting.delete( p ) ) linkProgram.call( gl, p );
		unfinished.delete( p );

	};

	const links = {

		started: 0,
		leaveOut: false,
		onError: () => {},
		busy: () => waiting.size + running.size,

		stop() {

			clearTimeout( timer );
			for ( const program of waiting ) linkProgram.call( gl, program );
			while ( undo.length > 0 ) undo.pop()();
			contexts.delete( gl );

		}

	};

	undo.push( replace( gl, 'linkProgram', ( usual ) => ( p ) => {

		if ( gl.isContextLost() ) return usual.call( gl, p ); // createProgram() may give null then

		links.started ++;
		running.delete( p );
		unfinished.add( p );
		waiting.add( p );
		if ( timer === 0 ) timer = setTimeout( pump, 0 );

	} ) );

	undo.push( replace( gl, 'getProgramParameter', ( usual ) => ( p, name ) => {

		if ( name !== COMPLETION_STATUS_KHR ) linkNow( p );
		else if ( unfinished.has( p ) ) return gl.isContextLost();
		else if ( native === false ) return true;

		return usual.call( gl, p, name );

	} ) );

	undo.push( replace( gl, 'deleteProgram', ( usual ) => ( p ) => { waiting.delete( p ); running.delete( p ); usual.call( gl, p ); } ) );

	for ( const name of [ 'getProgramInfoLog', 'getUniformLocation', 'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniform', 'getActiveUniforms',
		'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getActiveAttrib', 'getAttribLocation', 'getFragDataLocation', 'getUniform',
		'getTransformFeedbackVarying', 'uniformBlockBinding', 'useProgram', 'validateProgram', 'attachShader', 'detachShader', 'bindAttribLocation', 'transformFeedbackVaryings' ] ) {

		if ( gl[ name ] !== undefined ) undo.push( replace( gl, name, ( usual ) => ( p, ...rest ) => { linkNow( p ); return usual.call( gl, p, ...rest ); } ) );

	}

	contexts.set( gl, links );
	return links;

}

/**
 * Builds the programs of a WebGL context without blocking the page, in every browser. The picture can still stop for each group in Firefox.
 * three.js asks "is this program ready?" with KHR_parallel_shader_compile and falls back to waiting where it is missing (Firefox). This
 * function answers that question itself:
 *
 *  - Programs are handed to the browser in small groups. The next group follows when the last one is finished.
 *  - Without the extension, a fence behind the group tells when that is.
 *  - All results are read before the next group is handed over. A read waits for everything queued before it, also in Chrome.
 *  - The group size follows from how long the last group took, since browsers cannot show new frames while they link.
 *
 * Whoever asks for a program too early gets the normal, blocking behaviour.
 *
 * `warmUp()` does this by itself while it runs. Call it before the renderer is created if you also use `renderer.compileAsync()`.
 *
 * @param {WebGL2RenderingContext|WebGLRenderingContext} gl - The context.
 * @param {number} [groupTime=100] - Milliseconds a group should take.
 * @return {boolean} false if it is not possible: WebGL 1 in a browser without the extension.
 */
export function nonBlockingLinks( gl, groupTime = 100 ) {

	if ( deferLinks( gl, groupTime ) === null ) return false;

	// three.js asks for the extension once and remembers the answer. So warmUp(), which takes everything back at the end, does not do this.

	replace( gl, 'getExtension', ( usual ) => ( name ) => name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR } : usual.call( gl, name ) );
	return true;

}

/**
 * WebGLRenderer: while this is active, the draw of an object in `own` is left out as long as a shader it needs is not ready.
 *
 * All draws go through the public function `renderer.renderBufferDirect()`. The first thing three.js does with a shader there is to ask
 * for its uniforms, and that question blocks the page until the shader is ready. Nothing has been changed for the draw by then, so it
 * can be given up with an exception that is caught around it.
 */
function collectPrograms( renderer, nonBlocking, isLost ) {

	const gl = renderer.getContext(), prepared = contexts.has( gl ), links = nonBlocking ? deferLinks( gl ) : null;
	const { debug } = renderer, checks = debug.checkShaderErrors, startedBefore = links === null ? 0 : links.started, materials = new Set();

	// The usual check for errors asks questions that block, so it is done here when a shader is finished.

	const onError = ( program ) => {

		if ( checks === false ) return;
		const shaders = gl.getAttachedShaders( program ) || [], find = ( type ) => shaders.find( ( shader ) => gl.getShaderParameter( shader, gl.SHADER_TYPE ) === type );
		if ( typeof debug.onShaderError === 'function' ) debug.onShaderError( gl, program, find( gl.VERTEX_SHADER ), find( gl.FRAGMENT_SHADER ) );
		else console.error( 'warmUp: this shader has an error and will not be drawn.', gl.getProgramInfoLog( program ), ...shaders.map( ( shader ) => gl.getShaderInfoLog( shader ) ) );

	};

	const waitFor = ( leaveOut ) => {

		if ( links === null ) return;
		links.leaveOut = leaveOut;
		debug.checkShaderErrors = checks && leaveOut === false;

	};

	let objects = new Set(), choose = true, drawn = new Set(), leftOut = new Set(), built = 0;
	const stopCounting = links === null ? replace( gl, 'linkProgram', ( usual ) => ( program ) => { built ++; usual.call( gl, program ); } ) : null;

	const undo = replace( renderer, 'renderBufferDirect', ( usual ) => function ( camera, scene, geometry, material, object ) {

		// An environment map can be prepared in the middle of a draw, that is a render() inside of this function.

		const own = objects.has( object ), before = amount( renderer ), outer = links !== null && links.leaveOut;

		// three.js looks for another shader only when something has changed that it knows of. Which one an object gets can depend on
		// what was drawn before with the same material. This makes it choose for every object, so the right one of each is built.

		if ( own && choose ) { material.needsUpdate = true; materials.add( material ); }

		waitFor( own );

		try {

			usual.apply( renderer, arguments );
			if ( own && amount( renderer ) !== before ) drawn.add( object );

		} catch ( error ) {

			if ( error !== NOT_READY ) throw error;
			material.needsUpdate = true;
			leftOut.add( object );

		} finally {

			waitFor( outer );

		}

	} );

	// Makes three.js go on like with a scene that was never drawn

	const forget = () => { for ( const material of materials ) material.needsUpdate = true; };

	const collector = {

		nonBlocking: links !== null,
		started: () => links === null ? built : links.started - startedBefore,
		busy: () => links === null ? 0 : links.busy(),

		begin( set, usualChoice ) {

			[ objects, choose, drawn, leftOut ] = [ set, usualChoice === false, new Set(), new Set() ];
			if ( usualChoice ) forget();

		},

		end() { objects = new Set(); return { drawn, leftOut }; },

		async stop() {

			undo();
			forget();
			while ( collector.busy() > 0 && isLost() === false ) await nextFrame();
			if ( links === null ) return stopCounting();
			links.onError = () => {};
			if ( prepared === false ) links.stop();

		}

	};

	if ( links !== null ) links.onError = onError;
	return collector;

}

/**
 * WebGPURenderer: the same with private functions of three.js, there is no public way (issue #36123). `render()` leaves out draws whose
 * pipeline is not ready, but it only creates pipelines without waiting when it is called by `compileAsync()`.
 *
 * Without these functions it still works, but every shader blocks the page while it is built.
 */
function collectPipelines( renderer, nonBlocking, isLost, most ) {

	const { backend, _pipelines: pipelines } = renderer, building = new Set(), unwanted = new Set();
	let started = 0, objects = new Set(), drawn = new Set(), leftOut = new Set(), limited = false;

	const undo = [ replace( backend, 'createRenderPipeline', ( usual ) => function () { started ++; return usual.apply( backend, arguments ); } ) ];

	if ( typeof pipelines?.getForRender !== 'function' || typeof pipelines.isReady !== 'function' ) {

		return { nonBlocking: false, started: () => started, busy: () => 0, begin() {}, end: ( found ) => ( { drawn: found, leftOut } ), async stop() { undo[ 0 ](); } };

	}

	const gl = backend.isWebGLBackend === true ? renderer.getContext() : null, prepared = contexts.has( gl );
	const links = nonBlocking && gl !== null ? deferLinks( gl ) : null, { parallel } = backend;
	if ( links !== null && ! parallel ) backend.parallel = { COMPLETION_STATUS_KHR };

	undo.push(

		replace( pipelines, 'getForRender', ( usual ) => ( renderObject, promises = null ) => {

			const own = objects.has( renderObject.object ), list = promises || ( own && nonBlocking ? [] : null ), length = list === null ? 0 : list.length;

			// The picture stands still when the browser builds too many at the same time. The next steps ask again.

			if ( own && nonBlocking && limited && building.size >= most && pipelines.get( renderObject ).pipeline === undefined ) {

				leftOut.add( renderObject.object );
				return;

			}

			const pipeline = usual.call( pipelines, renderObject, list );

			for ( const promise of list === null ? [] : list.slice( length ) ) {

				building.add( pipeline );
				promise.finally( () => { building.delete( pipeline ); if ( unwanted.delete( pipeline ) ) backend.destroyPipeline( pipeline ); } );

			}

			if ( own && pipelines.isReady( renderObject ) === false ) leftOut.add( renderObject.object );
			return pipeline;

		} ),

		replace( backend, 'draw', ( usual ) => function ( { object } ) {

			const before = amount( renderer );
			usual.apply( backend, arguments );
			if ( objects.has( object ) && amount( renderer ) !== before ) drawn.add( object );

		} )

	);

	// When a pipeline is deleted before it is ready, three.js goes on asking for it in every frame, and stops with an error when the context
	// is lost. So that has to wait.

	const deleteAtOnce = replace( backend, 'destroyPipeline', ( usual ) => function ( pipeline ) {

		if ( building.has( pipeline ) ) unwanted.add( pipeline ); else usual.call( backend, pipeline );

	} );

	return {

		nonBlocking,
		started: () => started,
		busy: () => building.size,
		begin( set, usualChoice ) { [ objects, drawn, leftOut, limited ] = [ set, new Set(), new Set(), usualChoice === false ]; },
		end() { objects = new Set(); return { drawn, leftOut }; },

		async stop() {

			for ( const f of undo ) f();
			while ( building.size > 0 && isLost() === false ) await nextFrame();
			deleteAtOnce();
			if ( links === null ) return;
			backend.parallel = parallel;
			if ( prepared === false ) links.stop();

		}

	};

}

/** Objects with the same key are expected to use the same shaders. If that is wrong, a shader is left for play. */
function variantKey( object, classic ) {

	const { type, material, geometry, castShadow, receiveShadow, skeleton, instanceMatrix, instanceColor, morphTexture, count, customDepthMaterial, customDistanceMaterial } = object;
	const { index, groups, morphAttributes } = geometry, kind = ( a ) => [ a.itemSize, a.normalized, a.gpuType, a.array && a.array.constructor.name, a.data && a.data.stride, a.offset, a.meshPerAttribute ].join();
	let mirrored = false;

	if ( classic === false ) { // part of a WebGPU pipeline

		object.updateWorldMatrix( true, false );
		mirrored = object.matrixWorld.determinant() < 0;

	}

	return [
		[ material, customDepthMaterial, customDistanceMaterial ].flat().map( ( m ) => m ? m.uuid : '' ), Array.isArray( material ) ? groups.map( ( group ) => group.materialIndex ) : '',
		type, castShadow, receiveShadow, mirrored, index ? kind( index ) : '', Object.entries( geometry.attributes ).map( ( [ name, a ] ) => `${ name }:${ kind( a ) }` ).sort(),
		Object.entries( morphAttributes ).map( ( [ name, targets ] ) => `${ name }:${ targets.length }` ), skeleton ? skeleton.bones.length : 0,
		instanceMatrix ? [ instanceMatrix.count, !! instanceColor, !! morphTexture ] : count > 1 ? object.uuid : ''
	].join( '|' );

}

async function gpuFinished( renderer, late ) {

	if ( renderer.backend?.isWebGPUBackend === true ) return renderer.backend.device.queue.onSubmittedWorkDone();

	const gl = renderer.getContext();
	if ( gl.fenceSync === undefined ) return; // WebGL 1
	const fence = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
	gl.flush();
	while ( gl.isContextLost() === false && gl.getSyncParameter( fence, gl.SYNC_STATUS ) !== gl.SIGNALED && late() === false ) await nextFrame();
	gl.deleteSync( fence );

}

const turns = new WeakMap(); // renderer -> promise for the end of its last warm-up

/**
 * @param {Object} options
 * @param {WebGLRenderer|WebGPURenderer} options.renderer - The renderer.
 * @param {Scene|Array<Scene>} options.scene - The scene or scenes drawn by `frame`.
 * @param {Function} options.frame - Draws one frame the way the game does, before it returns.
 * @param {Array<Object3D>} [options.extra] - Objects that are added to the first scene later. Their lights are ignored.
 * @param {Function} [options.onProgress] - Called with a number from 0 to 1.
 * @param {number} [options.timeLimit=40000] - Milliseconds. After this the helper stops and tells what is missing. Time in which the page is hidden does not count.
 * @param {number} [options.slice=50] - Milliseconds of page time per step the helper aims for.
 * @param {number} [options.inFlight=8] - When so many shaders are being built, the next ones have to wait.
 * @param {number} [options.pixelRatio=0.05] - Used while warming up, so that the GPU has little to draw. Shaders do not depend on it.
 * @param {boolean} [options.nonBlocking=true] - false: every shader blocks the page while it is built, as three.js does by itself.
 * @return {Promise<Object>} What was done and what is missing, see types/three-warmup.d.ts.
 */
export async function warmUp( options ) {

	// Two at the same time would undo each other's changes, so the second one waits.

	const { renderer } = options, rest = [];
	const result = Promise.resolve( turns.get( renderer ) ).then( () => run( options, rest ) );
	turns.set( renderer, result.catch( () => {} ).then( () => Promise.all( rest ) ) );
	return result;

}

async function run( { renderer, scene, frame, extra = [], onProgress = () => {}, timeLimit = 40000, slice = 50, inFlight = 8, pixelRatio = 0.05, nonBlocking = true }, rest ) {

	if ( typeof renderer.init === 'function' ) await renderer.init();

	const { backend } = renderer, classic = backend === undefined, webgpu = classic === false && backend.isWebGPUBackend === true;
	const gl = webgpu ? null : renderer.getContext();
	let lost = false; // the browser took the graphics device away, nothing can be built any more
	const onLost = () => { lost = true; };
	if ( webgpu ) backend.device.lost.then( onLost );
	else gl.canvas.addEventListener( 'webglcontextlost', onLost );

	const isLost = () => lost || ( gl !== null && gl.isContextLost() );
	const start = performance.now(), scenes = [ scene ].flat();
	let waited = 0, last = start, unseen = isHidden();

	// Nobody waits in front of a hidden page, and browsers slow it down, so that time does not count.

	const late = () => {

		const now = performance.now(), hidden = isHidden();
		if ( hidden === false && unseen === false ) waited += now - last;
		[ last, unseen ] = [ now, hidden ];
		return waited > timeLimit || isLost();

	};


	const variants = new Map(); // key -> { key, object, tries }, everything that is not finished
	const waiting = []; // those that were not drawn yet
	const active = new Set(); // those that are being drawn
	const known = new Set(); // keys that are finished
	const keys = new Map(); // object -> its key
	const drawnOnce = new Set(); // shadow maps and render bundles the game does not update by itself
	const ready = [], notDrawn = []; // objects
	let batch = 1, steps = 0, longestStep = 0, shortestStep = Infinity, transmissive = null;
	let checked = false, repeated = 0, morphs = null; // see below

	// Calls `callback` with the objects set up for the warm-up and puts everything back at once, so the game never notices.
	// `objects` are to be drawn. Everything else is kept out of the render lists, also what has been added a moment ago.
	// `inUse` is the number of morph targets, -1 leaves them as they are. Returns the objects that are still there, with their keys.

	const prepared = ( objects, callback, inUse = - 1 ) => {

		const undo = [], found = new Map();
		const keep = ( object, name ) => { const usual = object[ name ]; undo.push( () => { object[ name ] = usual; } ); };
		const set = ( object, name, value ) => { if ( object[ name ] !== value ) { keep( object, name ); object[ name ] = value; } };

		const visit = ( object, shown, isExtra ) => {

			shown = shown && object.visible;

			if ( object.isLight === true ) {

				// Hidden lights stay off: another set of lights would mean other shaders.

				set( object, 'visible', shown && isExtra === false );
				if ( object.visible && object.castShadow && object.shadow.autoUpdate === false ) drawnOnce.add( object.shadow );

			} else {

				set( object, 'visible', true );
				if ( object.isLOD === true ) set( object, 'autoUpdate', false ); // would hide all levels but one
				if ( object.isBundleGroup === true ) drawnOnce.add( object );

			}

			if ( ( object.isMesh || object.isLine || object.isPoints || object.isSprite ) && object.material && object.geometry ) {

				const { material, geometry, morphTargetInfluences: influences } = object;
				let entry = keys.get( object );

				if ( entry === undefined || entry.material !== material || entry.geometry !== geometry ) {

					entry = { material, geometry, key: variantKey( object, classic ) };
					keys.set( object, entry );
					if ( transmissive === null && material.transmission > 0 ) transmissive = object;

				}

				const { key } = entry;

				if ( known.has( key ) === false && variants.has( key ) === false ) {

					const variant = { key, object, tries: 0 };
					variants.set( key, variant );
					waiting.push( variant );

				}

				if ( objects.has( object ) ) {

					found.set( object, key );
					set( object, 'frustumCulled', false );
					for ( const name of [ 'boundingSphere', 'boundingBox' ] ) if ( object[ name ] !== undefined ) keep( object, name ); // three.js computes them once

					// Something has to be drawn, graphics drivers finish a shader only when it is used for the first time.

					for ( const m of [ material ].flat() ) if ( m ) set( m, 'visible', true );
					if ( geometry.drawRange.count === 0 ) set( geometry.drawRange, 'count', 3 );
					if ( geometry.instanceCount === 0 ) set( geometry, 'instanceCount', 1 );
					if ( object.isInstancedMesh === true && object.count === 0 && object.instanceMatrix.count > 0 ) set( object, 'count', 1 );
					if ( object.isBatchedMesh === true ) set( object, 'perObjectFrustumCulled', false );

					if ( influences && inUse >= 0 ) set( object, 'morphTargetInfluences', influences.map( ( _, i ) => i < inUse ? 0.01 : 0 ) );

				} else {

					set( object.layers, 'mask', 0 );

				}

			}

			for ( const child of object.children ) visit( child, shown, isExtra );

		};

		const inside = ( object ) => object !== null && ( scenes.includes( object ) || inside( object.parent ) ), guests = [];

		try {

			for ( const object of extra ) {

				if ( inside( object ) ) continue;

				// not with add(), the game may listen to its events

				const { parent } = object, { children } = scenes[ 0 ];
				children.push( object );
				object.parent = scenes[ 0 ];
				guests.push( object );
				undo.push( () => { children.splice( children.indexOf( object ), 1 ); object.parent = parent; } );

			}

			for ( const s of scenes ) for ( const child of s.children ) visit( child, true, guests.includes( child ) );
			for ( const item of drawnOnce ) item.needsUpdate = true;
			callback();

		} finally {

			while ( undo.length > 0 ) undo.pop()();

		}

		return found;

	};

	// If this is the loop of the game, it asks for the next frame itself. With every step that would start one more loop.

	const draw = () => {

		const undo = replace( globalThis, 'requestAnimationFrame', ( usual ) => ( callback ) => callback === frame ? 0 : usual( callback ) );
		try { frame(); } finally { undo(); }

	};

	if ( classic && renderer.shadowMap.autoUpdate === false ) drawnOnce.add( renderer.shadowMap );
	prepared( new Set(), () => {} ); // fills the list

	const { width, height } = renderer.domElement, usualRatio = renderer.getPixelRatio(), lowRatio = usualRatio * Math.min( 1, Math.max( pixelRatio, 8 / Math.min( width, height ) ) );
	const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
	const viewport = renderer.getViewport( { copy: ( { x, y, z, w } ) => [ x, y, z, w ] } );
	const collector = ( classic ? collectPrograms : collectPipelines )( renderer, nonBlocking, isLost, inFlight );

	try {

		renderer.setPixelRatio( lowRatio );

		while ( checked === false && repeated < 5 && late() === false ) {

			// The browser builds shaders and draws in the same thread. So it gets only a few shaders at a time, and nothing is drawn
			// just to pass the time: that would make the building take longer.

			const more = waiting.length > 0 && collector.busy() < inFlight;

			if ( more === false && collector.busy() > 0 ) { await nextFrame(); continue; }
			if ( more ) for ( const variant of waiting.splice( 0, batch ) ) active.add( variant );

			// At last one of each kind is drawn at once, the way the game does it. Everything is ready if nothing new is needed for that.
			// Old versions of three.js give a shader one attribute for every morph target in use, and some drivers finish it again for each
			// number of them. So before that, all these numbers are drawn once.

			const check = active.size === 0, objects = new Set( check ? ready : [ ...active ].map( ( { object } ) => object ) );
			if ( check === false ) morphs = null;
			else if ( morphs === null ) morphs = Math.max( 0, ...ready.map( ( { geometry: { attributes }, morphTargetInfluences: { length } = [] } ) => attributes.morphTarget0 || attributes.morphNormal0 ? Math.min( 8, length ) + 1 : 0 ) );
			if ( classic && transmissive !== null ) objects.add( transmissive ); // makes three.js draw everything else once more, with other shaders

			collector.begin( objects, check );
			const before = collector.started(), t = performance.now(), found = prepared( objects, draw, check ? morphs - 1 : Infinity );
			const { drawn, leftOut } = collector.end( found ), isNew = collector.started() > before;

			steps ++;
			if ( found.has( transmissive ) === false ) transmissive = null;

			if ( check ) {

				if ( isNew || leftOut.size > 0 ) repeated ++;
				else if ( morphs > 0 ) morphs --;
				else checked = variants.size === 0;

			}

			for ( const variant of active ) {

				const { key, object } = variant;

				if ( found.get( object ) === key ) { // otherwise it left the scene or got another material

					if ( drawn.has( object ) && leftOut.has( object ) === false ) {

						ready.push( object );

					} else {

						if ( leftOut.has( object ) && ( isNew || collector.busy() > 0 ) ) continue;
						if ( isHidden() ) continue; // WebGPURenderer draws no pass() in a hidden page
						if ( ++ variant.tries < 3 ) continue;
						notDrawn.push( object );

					}

					known.add( key );

				}

				variants.delete( key );
				active.delete( variant );

			}

			onProgress( 0.95 * known.size / Math.max( 1, known.size + variants.size ) );
			const page = performance.now() - t;
			await nextFrame();

			// Some drivers finish a shader when it is drawn for the first time. The browser stands still then, but only after this function.

			const ms = isHidden() ? page : performance.now() - t;
			longestStep = Math.max( longestStep, ms );
			shortestStep = Math.min( shortestStep, ms );

			// Every step also costs a whole frame of the game. If that alone is long, small steps would only add up.

			if ( more ) batch = Math.max( 1, Math.min( isNew ? 16 : 256, Math.round( batch * Math.min( 2, Math.max( slice, 2 * shortestStep ) / Math.max( ms, 1 ) ) ) ) );

		}

	} finally {

		if ( gl !== null ) gl.canvas.removeEventListener( 'webglcontextlost', onLost );

		if ( renderer.getPixelRatio() === lowRatio ) {

			renderer.setPixelRatio( usualRatio );
			renderer.setViewport( ...viewport );

		}

		renderer.setRenderTarget( target, face, level );

		// Objects appear when their shaders arrive. What is drawn only once has to be drawn again then.

		const again = () => { for ( const item of drawnOnce ) item.needsUpdate = true; };
		rest.push( collector.stop().then( () => { if ( checked === false ) again(); } ) );
		again();

	}

	const complete = checked && isLost() === false && ( ready.length > 0 || notDrawn.length === 0 );
	if ( ready.length === 0 && notDrawn.length > 0 ) console.warn( 'warmUp: frame() has drawn none of the objects. It has to draw them before it returns, so use render() and not renderAsync().' );

	if ( complete ) {

		draw();
		await gpuFinished( renderer, late );

	}

	onProgress( 1 );

	return {
		complete, lost: isLost(), ms: Math.round( performance.now() - start ), variants: known.size, missing: [ ...variants.values() ].map( ( { object } ) => object ), notDrawn,
		steps, longestStep: Math.round( longestStep ), started: collector.started(), nonBlocking: collector.nonBlocking
	};

}
