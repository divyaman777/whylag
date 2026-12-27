/**
 * Finish building the shaders of a three.js game (WebGPURenderer) before play starts.
 *
 *   import { nonBlockingLinks, warmUp } from 'stutterscope/three-warmup';
 *
 *   const context = canvas.getContext( 'webgl2', { antialias: true } );
 *   nonBlockingLinks( context );                                         // before the renderer is created, WebGL 2 only
 *   const renderer = new THREE.WebGPURenderer( { canvas, context, forceWebGL: true } );
 *   await renderer.init();
 *   ...
 *   const result = await warmUp( {
 *       renderer, scene,
 *       frame: () => pipeline.render(),      // exactly what the game calls to draw one frame, all passes included
 *       extra: [ carModel, nextTile ],       // objects that will be added later
 *       timeLimit: 40000,                    // never holds the loading screen longer than this
 *       onProgress: ( done ) => { bar.value = done; }
 *   } );
 *
 * How it works
 *  1. One object per different material and geometry layout is picked, also among hidden objects, objects behind the camera and `extra`.
 *  2. They are switched on a few at a time and the game's own frame function is called. Every pass (shadow, pre-pass, ambient
 *     occlusion, main pass, bloom, output) then asks for the shaders it will need in play, so nothing about the passes is guessed.
 *  3. A shader that is not ready does not block meanwhile, its draw is left out. This needs the private field `renderer._pipelines`.
 *     If it is missing, the helper still works, but the page is blocked while each shader is linked.
 *  4. At the end the whole scene is drawn once and the helper waits until the GPU has finished.
 *
 * Objects are only changed during a call of `frame` and put back at once, so the game can go on loading and adding objects. These are
 * included when they arrive before the end. `warmUp` can be called again later, only new variants are handled then.
 *
 * Tested with three.js 0.188 and r186 on WebGL 2, in Firefox 161 and Chrome 159. WebGPU: written for it, but not tested.
 *
 * `frame` should only draw. Do not run the game's normal render loop meanwhile, and cover the canvas with the loading screen.
 */

const COMPLETION_STATUS_KHR = 0x91B1;

/** Continues after the browser had the chance to draw a frame. The timer covers hidden pages, where no frames are drawn. */
const nextFrame = () => new Promise( ( resolve ) => {

	const timer = setTimeout( resolve, 250 );
	requestAnimationFrame( () => { clearTimeout( timer ); setTimeout( resolve, 0 ); } );

} );

/**
 * Builds the programs of a WebGL 2 context without blocking the page, in every browser. three.js asks "is this program ready?" with
 * KHR_parallel_shader_compile and falls back to waiting where it is missing (Firefox). This function answers that question itself:
 *
 *  - Programs are handed to the browser in small groups. The next group follows when the last one is finished.
 *  - Without the extension, a fence behind the group tells when that is.
 *  - All results are read before the next group is handed over. A read waits for everything queued before it, also in Chrome.
 *  - The group size follows from how long the last group took, since browsers cannot show new frames while they link.
 *
 * Whoever asks for a program too early gets the normal, blocking behaviour.
 *
 * @param {WebGL2RenderingContext} gl - The context. Call this before the renderer is created.
 * @param {number} [groupTime=100] - Milliseconds a group should take.
 */
export function nonBlockingLinks( gl, groupTime = 100 ) {

	const { getExtension, linkProgram, getProgramParameter, deleteProgram, getUniformLocation, getUniformBlockIndex } = gl;
	const native = getExtension.call( gl, 'KHR_parallel_shader_compile' ) !== null;

	const waiting = new Set(); // programs to link, not handed to the browser yet
	const running = new Set(); // programs the browser is working on
	const done = new WeakSet(); // programs whose results can be read without waiting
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

			group = Math.max( 1, Math.min( 16, Math.round( group * groupTime / ( performance.now() - startTime ) ) ) );
			startTime = 0;

			for ( const program of running ) {

				if ( getProgramParameter.call( gl, program, gl.LINK_STATUS ) ) {

					// browsers fetch the lists of uniforms and blocks once, with the first question

					getUniformLocation.call( gl, program, '_' );
					getUniformBlockIndex.call( gl, program, '_' );

				}

				done.add( program );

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

		if ( waiting.delete( p ) === false ) return;
		linkProgram.call( gl, p );
		done.add( p );

	};

	gl.getExtension = ( name ) => name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR } : getExtension.call( gl, name );

	gl.linkProgram = ( p ) => {

		if ( gl.isContextLost() ) return; // createProgram() gives null then

		running.delete( p );
		done.delete( p );
		waiting.add( p );
		if ( timer === 0 ) timer = setTimeout( pump, 0 );

	};

	gl.getProgramParameter = ( p, name ) => {

		if ( name === COMPLETION_STATUS_KHR ) return done.has( p ) || gl.isContextLost();
		linkNow( p );
		return getProgramParameter.call( gl, p, name );

	};

	gl.deleteProgram = ( p ) => {

		waiting.delete( p );
		running.delete( p );
		done.delete( p ); // never reported as finished, like the extension does
		deleteProgram.call( gl, p );

	};

	for ( const name of [ 'getProgramInfoLog', 'getUniformLocation', 'getUniformBlockIndex', 'getUniformIndices', 'getActiveUniform', 'getActiveUniforms',
		'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getActiveAttrib', 'getAttribLocation', 'getFragDataLocation', 'getUniform',
		'getTransformFeedbackVarying', 'uniformBlockBinding', 'useProgram', 'validateProgram', 'detachShader' ] ) {

		const original = gl[ name ];
		gl[ name ] = ( p, ...rest ) => { linkNow( p ); return original.call( gl, p, ...rest ); };

	}

	return true;

}

/**
 * While active, `render()` creates pipelines like `compileAsync()` does, without waiting for them. three.js leaves out draws whose
 * pipeline is not ready. Same idea as `compileFrame()` in three.js issue #36123. three.js 0.188 has no public way to ask for this.
 *
 * @return {?{take: Function, started: number, stop: Function}} null if it is not possible here.
 */
function collectPipelines( renderer ) {

	const { backend, _pipelines: pipelines } = renderer;

	if ( pipelines === undefined || pipelines === null || typeof pipelines.getForRender !== 'function' ) return null;
	if ( backend.isWebGLBackend === true && ! backend.parallel ) return null;

	const { getForRender } = pipelines, changed = Object.hasOwn( pipelines, 'getForRender' );
	const stop = () => { if ( changed ) pipelines.getForRender = getForRender; else delete pipelines.getForRender; };
	let list = [];
	const collector = { started: 0, stop, take: () => { const taken = list; list = []; return taken; } };

	pipelines.getForRender = ( renderObject, promises = null ) => {

		const own = [], pipeline = getForRender.call( pipelines, renderObject, promises || own );

		for ( const promise of own ) {

			// three.js never resolves the promise of a pipeline that was thrown away before it was ready, therefore `usedTimes`

			const entry = { ready: false, get done() { return this.ready || pipeline.usedTimes === 0; } };
			promise.finally( () => { entry.ready = true; } );
			list.push( entry );
			collector.started ++;

		}

		return pipeline;

	};

	return collector;

}

const warmed = new WeakMap(); // renderer -> keys of the variants that are finished

/** Objects with the same key are expected to use the same shaders. If that is wrong, a shader is left for play. */
function variantKey( object ) {

	const { type, material, geometry, castShadow, receiveShadow, skeleton, instanceMatrix, instanceColor, morphTexture, count } = object;
	const attributes = Object.entries( geometry.attributes ).map( ( [ name, a ] ) => [ name, a.itemSize, a.normalized, a.array && a.array.constructor.name ].join() );

	return [
		[ material ].flat().map( ( m ) => m.uuid ), type, castShadow, receiveShadow, geometry.index !== null, attributes.sort(),
		Object.keys( geometry.morphAttributes ), skeleton ? skeleton.bones.length : 0,
		instanceMatrix ? [ instanceMatrix.count, !! instanceColor, !! morphTexture ] : count > 1 ? object.uuid : ''
	].join( '|' );

}

async function gpuFinished( renderer, late ) {

	const { backend } = renderer;

	if ( backend.isWebGPUBackend === true ) return backend.device.queue.onSubmittedWorkDone();

	const gl = renderer.getContext();
	const fence = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
	gl.flush();
	while ( gl.getSyncParameter( fence, gl.SYNC_STATUS ) !== gl.SIGNALED && gl.isContextLost() === false && late() === false ) await nextFrame();
	gl.deleteSync( fence );

}

/**
 * @param {Object} options
 * @param {WebGPURenderer} options.renderer - The initialized renderer.
 * @param {Scene|Array<Scene>} options.scene - The scene or scenes drawn by `frame`.
 * @param {Function} options.frame - Draws one frame the way the game does.
 * @param {Array<Object3D>} [options.extra] - Objects that are added to the first scene later. Their lights are ignored.
 * @param {Function} [options.onProgress] - Called with a number from 0 to 1.
 * @param {number} [options.timeLimit=40000] - Milliseconds. After this the helper stops and tells what is missing.
 * @param {number} [options.slice=50] - Milliseconds of page time per step the helper aims for.
 * @param {number} [options.inFlight=8] - Shaders the browser gets at the same time.
 * @param {number} [options.pixelRatio=0.05] - Used while warming up, so that the GPU has little to draw. Shaders do not depend on it.
 * @param {boolean} [options.nonBlocking=true] - false: use public three.js functions only.
 * @return {Promise<Object>} `{ complete, lost, ms, variants, missing, ... }`, `missing` lists the objects that were not finished in time, `lost` tells that the browser took the graphics device away.
 */
export async function warmUp( { renderer, scene, frame, extra = [], onProgress = () => {}, timeLimit = 40000, slice = 50, inFlight = 8, pixelRatio = 0.05, nonBlocking = true } ) {

	const { backend } = renderer;
	let lost = false; // the browser took the graphics device away, nothing can be built any more
	if ( backend.isWebGPUBackend === true ) backend.device.lost.then( () => { lost = true; } );

	const isLost = () => lost || ( backend.isWebGLBackend === true && renderer.getContext().isContextLost() );
	const start = performance.now(), late = () => performance.now() - start > timeLimit || isLost();
	const scenes = [ scene ].flat();
	const known = warmed.get( renderer ) || new Set();
	warmed.set( renderer, known );

	const variants = new Map(); // key -> object, everything that is not finished
	const waiting = []; // keys that were not drawn yet
	const keys = new Map(); // object -> its key
	const groups = []; // variants that are being drawn, with the shaders they wait for
	const shadows = new Set(); // shadow maps the game does not update by itself
	const collector = nonBlocking ? collectPipelines( renderer ) : null;
	const building = () => groups.reduce( ( sum, group ) => sum + group.shaders.filter( ( shader ) => shader.done === false ).length, 0 );
	const usualRatio = renderer.getPixelRatio(), lowRatio = usualRatio * pixelRatio;
	let batch = 1, finished = 0, steps = 0, longestStep = 0;

	// Calls `callback` with the objects set up for the warm-up and puts everything back at once, so the game never notices.
	// `drawn` are the objects to draw. Everything else is kept out of the render lists, also what has been added a moment ago.

	const prepared = ( drawn, callback ) => {

		const undo = [], found = new Set();
		const set = ( object, name, value ) => {

			const usual = object[ name ];
			if ( usual === value ) return;
			undo.push( () => { object[ name ] = usual; } );
			object[ name ] = value;

		};

		const visit = ( object, shown, isExtra ) => {

			shown = shown && object.visible;

			if ( object.isLight === true ) {

				// Hidden lights stay off: another set of lights would mean other shaders.

				set( object, 'visible', shown && isExtra === false );
				if ( object.visible && object.castShadow && object.shadow.autoUpdate === false ) shadows.add( object.shadow );

			} else {

				set( object, 'visible', true );
				if ( object.isLOD === true ) set( object, 'autoUpdate', false ); // would hide all levels but one

			}

			if ( ( object.isMesh || object.isLine || object.isPoints || object.isSprite ) && object.material ) {

				let entry = keys.get( object );

				if ( entry === undefined || entry.material !== object.material || entry.geometry !== object.geometry ) {

					entry = { material: object.material, geometry: object.geometry, key: variantKey( object ) };
					keys.set( object, entry );

				}

				const { key } = entry;

				if ( known.has( key ) === false && variants.has( key ) === false ) { variants.set( key, object ); waiting.push( key ); }

				if ( drawn.has( object ) ) {

					found.add( object );
					set( object, 'frustumCulled', false );
					if ( object.isInstancedMesh === true && object.count === 0 ) set( object, 'count', 1 );

				} else {

					set( object.layers, 'mask', 0 );

				}

			}

			for ( const child of object.children ) visit( child, shown, isExtra );

		};

		const guests = extra.filter( ( object ) => object.parent === null );

		try {

			for ( const object of guests ) { scenes[ 0 ].add( object ); undo.push( () => scenes[ 0 ].remove( object ) ); }
			for ( const s of scenes ) for ( const child of s.children ) visit( child, true, guests.includes( child ) );
			for ( const shadow of shadows ) shadow.needsUpdate = true;
			callback();

		} finally {

			while ( undo.length > 0 ) undo.pop()();

		}

		return found;

	};

	prepared( new Set(), () => {} ); // fills the list

	try {

		renderer.setPixelRatio( lowRatio );

		while ( variants.size > 0 && late() === false ) {

			// The browser builds shaders and draws in the same thread. So it gets only a few shaders at a time, and nothing is drawn
			// just to pass the time: that would make the building take longer.

			const more = waiting.length > 0 && building() < inFlight;

			if ( more === false && building() > 0 ) { await nextFrame(); continue; }

			const added = { keys: more ? waiting.splice( 0, batch ) : [], shaders: [] };
			const ready = groups.filter( ( group ) => group.shaders.every( ( shader ) => shader.done ) );
			groups.push( added );

			const t = performance.now();
			const found = prepared( new Set( groups.flatMap( ( group ) => group.keys.map( ( key ) => variants.get( key ) ) ) ), frame );
			const ms = performance.now() - t;

			steps ++;
			longestStep = Math.max( longestStep, ms );

			if ( collector !== null ) added.shaders = collector.take();
			if ( added.shaders.length === 0 ) ready.push( added );
			if ( more ) batch = Math.max( 1, Math.min( 16, Math.round( batch * Math.min( 2, slice / Math.max( ms, 1 ) ) ) ) );

			// These objects were really drawn now. That matters: graphics drivers finish a shader only when it is used for the first time.

			for ( const group of ready ) {

				for ( const key of group.keys ) {

					if ( found.has( variants.get( key ) ) ) { known.add( key ); finished ++; } // otherwise it left the scene
					variants.delete( key );

				}

				groups.splice( groups.indexOf( group ), 1 );

			}

			onProgress( 0.95 * finished / ( finished + variants.size ) );
			await nextFrame();

		}

	} finally {

		if ( collector !== null ) collector.stop();
		if ( renderer.getPixelRatio() === lowRatio ) renderer.setPixelRatio( usualRatio );
		for ( const shadow of shadows ) shadow.needsUpdate = true;

	}

	const complete = variants.size === 0 && isLost() === false;

	if ( complete && steps > 0 ) {

		frame();
		await gpuFinished( renderer, late );

	} else if ( complete === false && shadows.size > 0 ) {

		// Objects appear when their shaders arrive. A shadow map that is drawn only once has to be drawn again then.

		( async () => {

			for ( let i = 0; i < 1000 && building() > 0; i ++ ) await nextFrame();
			for ( const shadow of shadows ) shadow.needsUpdate = true;

		} )();

	}

	onProgress( 1 );

	return { complete, lost: isLost(), ms: Math.round( performance.now() - start ), variants: finished, missing: [ ...variants.values() ], steps, longestStep: Math.round( longestStep ), started: collector !== null ? collector.started : null, nonBlocking: collector !== null };

}
