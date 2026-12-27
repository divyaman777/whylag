// The tests. Every one starts its own small game, the results are sent to the test runner one by one.

/* global kind, query, send, COUNT */

import { warmUp } from '../../src/three-warmup.js';
import { THREE, classic, compare, findGpu, nextFrame, old, playAll, start } from './setup.js';
import { STEPS } from './game.js';

const tests = [];
const test = ( name, run, where = true ) => { if ( where ) tests.push( { name, run } ); };

// tools

const same = ( actual, expected, what ) => { if ( Object.is( actual, expected ) === false ) throw new Error( `${ what }: ${ JSON.stringify( actual ) } instead of ${ JSON.stringify( expected ) }` ); };
const check = ( value, what ) => { if ( ! value ) throw new Error( what ); };
const numbers = ( { built, used, drawn, states } ) => `${ built } built, ${ used } used, ${ drawn } drawn, ${ states } states`;
const nothing = ( count, what ) => { for ( const [ name, value ] of Object.entries( count ) ) if ( value !== 0 ) throw new Error( `${ what }, shaders for the first time: ${ numbers( count ) } (${ name }). The last one: ${ COUNT.last }` ); };

const samePictures = ( a, b ) => {

	const { different, biggest, steps } = compare( a, b );
	if ( different > 0 ) throw new Error( `the picture is not the same in the steps ${ steps.join() }: ${ different } values differ, by up to ${ biggest }` );

};

/** Everything a warm-up could leave behind: all simple values of all objects, and what the renderer consists of */
function snapshot( { renderer, scenes, extra } ) {

	const result = new Map(), vector = () => ( { copy( v ) { return { x: v.x, y: v.y, z: v.z, w: v.w }; }, set( x, y ) { return { x, y }; } } );

	const simple = ( label, object, ...ignored ) => {

		// three.js computes the bounding volumes itself when it needs them

		for ( const name of Object.keys( object ) ) if ( name.startsWith( 'bounding' ) === false && ignored.includes( name ) === false && ( typeof object[ name ] !== 'object' || object[ name ] === null ) ) result.set( `${ label }.${ name }`, object[ name ] );

	};

	for ( const root of [ ...scenes, ...extra ] ) {

		root.traverse( ( object ) => {

			const label = `${ object.type } ${ object.uuid.slice( 0, 4 ) }`;
			simple( label, object, 'matrixWorldNeedsUpdate', 'version' ); // the version only makes three.js look at it again
			result.set( `${ label }.layers`, object.layers.mask );
			result.set( `${ label }.parent`, object.parent );
			result.set( `${ label }.children`, object.children.map( ( child ) => child.uuid ).join() );
			if ( object.geometry ) { simple( `${ label }.geometry`, object.geometry ); simple( `${ label }.drawRange`, object.geometry.drawRange ); }
			for ( const material of [ object.material || [] ].flat() ) simple( `${ label }.${ material.type }`, material, 'version' );
			if ( object.shadow ) { simple( `${ label }.shadow`, object.shadow ); result.set( `${ label }.shadow.itself`, object.shadow ); }

		} );

	}

	for ( const name of Object.keys( renderer ) ) if ( /^_(callDepth|current|info|lastFrame)/.test( name ) === false ) result.set( `renderer.${ name }`, renderer[ name ] );
	simple( 'renderer.shadowMap', renderer.shadowMap );
	simple( 'renderer.debug', renderer.debug || {} );
	result.set( 'pixel ratio', renderer.getPixelRatio() );
	result.set( 'size', JSON.stringify( renderer.getSize( vector() ) ) );
	result.set( 'viewport', JSON.stringify( renderer.getViewport( vector() ) ) );
	result.set( 'scissor', JSON.stringify( renderer.getScissor( vector() ) ) );
	result.set( 'target', renderer.getRenderTarget() );
	result.set( 'canvas', `${ renderer.domElement.width } x ${ renderer.domElement.height }` );
	if ( kind !== 'webgpu' ) result.set( 'context', Object.getOwnPropertyNames( renderer.getContext() ).join() );
	if ( classic ) result.set( 'programs', Object.getOwnPropertyNames( renderer.info.programs ).filter( ( name ) => isNaN( name ) ).join() );
	else for ( const name of [ 'backend', '_pipelines' ] ) for ( const key of Object.getOwnPropertyNames( renderer[ name ] ) ) result.set( `${ name }.${ key }`, renderer[ name ][ key ] );

	return result;

}

const unchanged = ( before, game ) => {

	const after = snapshot( game ), changed = [];
	for ( const label of new Set( [ ...before.keys(), ...after.keys() ] ) ) if ( Object.is( before.get( label ), after.get( label ) ) === false ) changed.push( `${ label }: ${ String( before.get( label ) ) } -> ${ String( after.get( label ) ) }` );
	if ( changed.length > 0 ) throw new Error( `changed by the warm-up: ${ changed.length } values, ${ changed.slice( 0, 6 ).join( '; ' ) }` );

};

const references = new Map();

/** The same game without the helper. It is the measure for the pictures, and shows how many shaders are built while playing. */
async function without( name, options = {}, prepare = () => {} ) {

	if ( references.has( name ) === false ) {

		const game = await start( options ), before = COUNT.take();
		await prepare( game );

		// In two cases the first frame looks different from all later ones, with or without this helper: r128 with one material for all
		// objects, like in the pre-pass of this game, and a broken shader with WebGPU, which makes the whole first frame invalid. A warm-up
		// has drawn frames already, so the game has to do the same here.

		if ( ( old && options.passes ) || ( kind === 'webgpu' && name === 'broken' ) ) { await nextFrame(); game.frame(); await game.renderer.backend?.device.queue.onSubmittedWorkDone(); }

		const { pictures } = await playAll( game );
		references.set( name, { pictures, count: COUNT.since( before ) } );
		game.end();

	}

	return references.get( name );

}

const warm = ( { renderer, scenes, frame, extra }, options = {} ) => warmUp( { renderer, scene: scenes, frame, extra, timeLimit: 1e9, ...options } );

const done = ( result ) => {

	same( result.lost, false, 'lost' );
	same( result.missing.length, 0, 'missing' );
	same( result.complete, true, 'complete' );

};

/** Warm-up, then the whole game: nothing may be built any more, and nothing may look different */
async function whole( name, options, { prepare = () => {}, helper = {}, setUp = {} } = {} ) {

	const expected = await without( name, options, prepare ), game = await start( { ...options, ...setUp } );
	await prepare( game );
	const result = await warm( game, helper );
	done( result );
	const { count, pictures } = await playAll( game );
	game.end();
	nothing( count, 'while playing' );
	samePictures( pictures, expected.pictures );
	return `while playing without the helper: ${ numbers( expected.count ) }; with it: ${ numbers( count ) }. ${ result.variants } variants in ${ result.steps } steps`;

}

/** Waits until a warm-up that ended early has cleaned up: shaders that are still being built keep it busy a little longer */
async function settled( { renderer } ) {

	const place = kind === 'webgpu' ? renderer.backend : renderer.getContext(), name = kind === 'webgpu' ? 'destroyPipeline' : 'linkProgram';
	while ( Object.hasOwn( place, name ) ) await nextFrame();

}

// tests: what the helper promises

test( 'all shaders are ready, drawn directly', () => whole( 'plain' ) );
test( 'all shaders are ready, with post-processing', () => whole( 'passes', { passes: true } ) );
test( 'also when the page prepared the context itself', () => whole( 'plain', {}, { setUp: { helper: true } } ), kind !== 'webgpu' );
test( 'also with every shader blocking the page', () => whole( 'plain', {}, { helper: { nonBlocking: false } } ) );
test( 'also with WebGL 1', () => whole( 'webgl1', { renderer: { context: 'webgl' } } ), old );

const withoutExtension = async ( callback ) => {

	const { prototype } = WebGL2RenderingContext, { getExtension } = prototype;
	prototype.getExtension = function ( name ) { return name === 'KHR_parallel_shader_compile' ? null : getExtension.call( this, name ); };
	try { return await callback(); } finally { prototype.getExtension = getExtension; }

};

test( 'also without KHR_parallel_shader_compile', () => withoutExtension( () => whole( 'plain' ) ), kind !== 'webgpu' );

test( 'without KHR_parallel_shader_compile, compileAsync() works afterwards', () => withoutExtension( async () => {

	// three.js asks for the extension once and remembers the answer. If the warm-up gave a wrong one, three.js would wait for ever.

	const game = await start(), { renderer, scene, camera } = game;
	done( await warm( game ) );
	if ( classic ) check( renderer.info.programs.every( ( program ) => program.isReady() === true ), 'three.js believes that some shaders are never ready' );
	scene.add( new THREE.Mesh( new THREE.BoxGeometry(), new THREE.MeshPhongMaterial( { flatShading: true } ) ) );
	const before = COUNT.take();
	await renderer.compileAsync( scene, camera );
	check( COUNT.since( before ).built > 0, 'nothing had to be built' );
	game.end();

} ), kind !== 'webgpu' && old === false );

test( 'also if private functions of three.js are missing', () => {

	// `renderer._pipelines` could have another name in the next version. Then every shader blocks the page, but none may be missing.

	const hide = ( game ) => {

		const { renderer } = game;
		game.renderer = new Proxy( renderer, { get( target, name ) { const value = name === '_pipelines' ? undefined : target[ name ]; return typeof value === 'function' ? value.bind( target ) : value; } } );

	};

	return whole( 'plain', {}, { prepare: hide } );

}, classic === false );

test( 'also with VSM shadows', () => whole( 'vsm', {}, { prepare: ( { renderer } ) => { renderer.shadowMap.type = THREE.VSMShadowMap; } } ) );

test( 'nothing is left behind', async () => {

	const game = await start(), { renderer } = game, progress = [];
	renderer.setPixelRatio( 1.5 );
	renderer.setViewport( 10, 5, 100, 50 );
	renderer.setScissor( 1, 2, 30, 40 );
	renderer.setRenderTarget( new ( THREE.WebGLRenderTarget || THREE.RenderTarget )( 64, 32 ) );
	game.frame();
	const before = snapshot( game );
	done( await warm( game, { onProgress: ( x ) => progress.push( x ) } ) );
	unchanged( before, game );
	check( progress.every( ( x, i ) => i === 0 || x >= progress[ i - 1 ] ) && progress.at( - 1 ) === 1, `progress went ${ progress.join( ' ' ) }` );
	game.end();

} );

test( 'it knows how many shaders were built, also when they block the page', async () => {

	// The final check depends on this number. WebGPU is left out because three.js has a few more pipelines there, for its textures.

	const notes = [];

	for ( const nonBlocking of [ true, false ] ) {

		const game = await start( { passes: true } ), before = COUNT.take(), result = await warm( game, { nonBlocking } );
		done( result );
		same( result.started, COUNT.since( before ).built, `shaders, nonBlocking: ${ nonBlocking }` );
		notes.push( result.started );
		game.end();

	}

	return `${ notes.join( ' and ' ) } shaders`;

}, kind !== 'webgpu' );

test( 'a second warm-up has nothing to do', async () => {

	const game = await start();
	done( await warm( game ) );
	const before = COUNT.take(), again = await warm( game );
	done( again );
	nothing( COUNT.since( before ), 'in the second warm-up' );
	game.end();
	return `${ again.steps } steps, ${ again.ms } ms`;

} );

test( 'two warm-ups at the same time', async () => {

	const game = await start();
	game.frame();
	const before = snapshot( game );
	for ( const result of await Promise.all( [ warm( game ), warm( game ) ] ) ) done( result );
	unchanged( before, game );
	nothing( ( await playAll( game ) ).count, 'while playing' );
	game.end();

} );

test( 'an object with morph targets arrives late', async () => {

	// r128 gives a shader one more attribute for every morph target in use, so each number of them can be new for the driver

	const build = ( { THREE, scene } ) => {

		const geometry = new THREE.BoxGeometry(), { position } = geometry.attributes, mesh = new THREE.Mesh( geometry, new THREE.MeshPhongMaterial( { morphTargets: true, color: 0x44aa66 } ) );
		geometry.morphAttributes.position = [ 0.2, 0.4, 0.6 ].map( ( size ) => new THREE.BufferAttribute( position.array.map( ( x ) => x * size ), 3 ) );
		mesh.updateMorphTargets();
		mesh.position.set( 0, 2, - 5 );
		scene.add( mesh );
		return mesh;

	};

	const game = await start( { build: ( { scene } ) => scene.children.filter( ( { morphTargetInfluences } ) => morphTargetInfluences ).forEach( ( object ) => object.removeFromParent?.() ?? scene.remove( object ) ) } );
	let mesh = null;
	done( await warm( game, { onProgress: ( x ) => { if ( mesh === null && x > 0.94 ) mesh = build( game ); } } ) );
	check( mesh !== null, 'it did not arrive' );
	const before = COUNT.take();

	for ( let i = 0; i <= 3; i ++ ) {

		await nextFrame();
		mesh.morphTargetInfluences.forEach( ( _, k, all ) => { all[ k ] = k < i ? 0.3 : 0; } );
		game.play( 0 );

	}

	nothing( COUNT.since( before ), 'while playing' );
	game.end();

} );

test( 'objects come and go while it runs', async () => {

	const change = ( { THREE, scene } ) => {

		const meshes = scene.children.filter( ( object ) => object.isMesh );
		scene.remove( meshes[ 1 ] );
		meshes[ 2 ].material = new THREE.MeshPhongMaterial( { vertexColors: true, flatShading: true } );
		meshes[ 3 ].geometry = meshes[ 2 ].geometry;
		const mesh = new THREE.Mesh( meshes[ 0 ].geometry, new THREE.MeshToonMaterial( { color: 0xff8800, transparent: true, side: THREE.DoubleSide } ) );
		mesh.position.set( 0, 2, - 6 );
		scene.add( mesh );

	};

	const expected = await without( 'changed', {}, change ), game = await start();
	let calls = 0;
	done( await warm( game, { onProgress: () => { if ( ++ calls === 4 ) change( game ); } } ) );
	const { count, pictures } = await playAll( game );
	game.end();
	nothing( count, 'while playing' );
	samePictures( pictures, expected.pictures );

} );

test( 'shaders that are thrown away while they are built', async () => {

	// Pictures that arrive during the loading screen are enough for that. WebGPURenderer goes on asking for ever whether such a shader is
	// ready, and stops with an error when the context is lost: playAll() would notice the first, the page the second.

	const game = await start(), { backend } = game.renderer, { createRenderPipeline } = backend, created = new Set();
	const map = new THREE.DataTexture( new Uint8Array( [ 200, 90, 90, 255 ] ), 1, 1, THREE.RGBAFormat );
	map.needsUpdate = true;
	backend.createRenderPipeline = function ( { material } ) { created.add( material ); return createRenderPipeline.apply( backend, arguments ); };
	let changed = 0;

	done( await warm( game, { onProgress: () => {

		for ( const material of created ) if ( material.isMeshStandardMaterial && material.map === null ) { material.map = map; material.needsUpdate = true; changed ++; }
		created.clear();

	} } ) );

	const { count } = await playAll( game );
	game.end();
	nothing( count, 'while playing' );
	check( changed > 0, 'no material was changed' );
	return `${ changed } materials changed right after their shader was started`;

}, classic === false );

test( 'shadow maps that are drawn only once', () => whole( 'once', {}, { prepare: ( { lights, renderer } ) => {

	for ( const { shadow } of lights ) { shadow.autoUpdate = false; shadow.needsUpdate = true; }
	if ( classic ) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; }

} } ) );

test( 'functions of the game that three.js calls', async () => {

	const calls = [], build = ( { THREE, scene } ) => {

		const mesh = new THREE.Mesh( new THREE.BoxGeometry(), new THREE.MeshStandardMaterial( { emissive: 0xffffff } ) );
		mesh.position.set( 0, 2, - 5 );
		mesh.onBeforeRender = function ( renderer, inScene, camera, geometry, material ) { check( this === mesh && inScene === scene && geometry === mesh.geometry, 'wrong values' ); calls.push( material ); material.emissive.setRGB( 0.5 + 0.5 * camera.rotation.y / 7, 0, 0 ); };
		scene.add( mesh );

	};

	await whole( 'calls', { build } );
	check( calls.length > 0, 'never called' );

} );

test( 'a mirror, which draws the scene once more', () => whole( 'mirror', { build: ( { THREE, scene } ) => {

	const geometry = new THREE.PlaneGeometry( 9, 4 ), material = classic ? null : new THREE.MeshBasicNodeMaterial();
	const mirror = classic ? new THREE.Reflector( geometry, { textureWidth: 128, textureHeight: 64 } ) : new THREE.Mesh( geometry, material );
	if ( classic === false ) { material.colorNode = THREE.reflector( { resolutionScale: 0.2 } ); mirror.add( material.colorNode.target ); }
	mirror.position.set( 0, 2, - 14 );
	scene.add( mirror );

} } ) );

test( 'one material for meshes that lack normals or texture coordinates', async () => {

	// WebGLRenderer does not notice such a difference and draws the mesh with the shader of the one before, whatever that was. All shaders
	// are ready, but one may meet a vertex layout for the first time, so `states` is not checked here. All shadows share one material.

	const build = ( { THREE, scene } ) => {

		const material = new THREE.MeshStandardMaterial( { color: 0xaaaaaa } ), map = new THREE.DataTexture( new Uint8Array( [ 200, 90, 90, 255 ] ), 1, 1, THREE.RGBAFormat );
		map.needsUpdate = true;
		const textured = new THREE.MeshStandardMaterial( { map } );

		for ( let i = 0; i < 12; i ++ ) {

			const geometry = new THREE.BoxGeometry(), mesh = new THREE.Mesh( geometry, i % 3 === 0 ? textured : material );
			if ( i % 3 > 0 ) geometry.deleteAttribute( [ 'normal', 'uv' ][ i % 2 ] );
			mesh.position.set( Math.sin( i ) * 6, 3, - Math.cos( i ) * 6 );
			mesh.castShadow = true;
			scene.add( mesh );

		}

	};

	const expected = await without( 'layouts', { build } ), game = await start( { build } );
	done( await warm( game ) );
	const { count, pictures } = await playAll( game );
	nothing( { ...count, states: 0 }, 'while playing' );
	samePictures( pictures, expected.pictures );
	game.end();
	return `${ count.states } of ${ expected.count.states } combinations of shader and vertex layout are new while playing`;

} );

test( 'frame() is the loop of the game, which asks for the next frame', async () => {

	const game = await start();
	let calls = 0;
	const loop = () => { calls ++; requestAnimationFrame( loop ); game.frame(); };
	const result = await warm( { ...game, frame: loop } ), during = calls;
	done( result );
	for ( let i = 0; i < 3; i ++ ) await nextFrame();
	same( calls, during, 'number of calls a moment later' );
	same( during, result.steps + 1, 'number of calls' );
	game.end();

} );

test( 'the example', async () => {

	const name = { r128: 'three-r128', webgl: 'three-webgl' }[ kind ] || 'three-webgpu', element = document.createElement( 'iframe' );
	const html = await ( await fetch( `../../examples/${ name }.html` ) ).text();
	element.srcdoc = html.replaceAll( /https:\/\/cdn.jsdelivr.net\/npm\/three@[\d.]+\//g, root ).replace( /https:\/\/cdnjs.cloudflare.com\/.*\/r128\//, `${ root }build/` ).replace( '<head>', '' ).replace( '<meta', '<base href="/examples/"><meta' )
		.replace( 'warmUp( {', 'warmUp( { timeLimit: 1e9,' );
	document.body.append( element );

	// It turns the camera once in about six seconds.

	const text = () => element.contentDocument?.querySelector( '#info' )?.textContent || '';
	while ( text() === '' ) await nextFrame();
	const start = performance.now();
	while ( performance.now() - start < 8000 ) await nextFrame();
	const [ , before, later ] = text().match( /(\d+)\D+(\d+)/ ).map( Number );
	element.remove();
	check( before > 20, `${ before } shaders before` );
	same( later, 0, 'shaders while playing' );
	return `${ before } shaders`;

} );

// what goes wrong

test( 'the time is up', async () => {

	const expected = await without( 'plain' ), game = await start();
	game.frame();
	const before = snapshot( game ), result = await warm( game, { timeLimit: 1 } );
	same( result.complete, false, 'complete' );
	check( result.missing.length > 0, 'nothing is missing' );
	await settled( game );
	game.frame();
	unchanged( before, game );
	samePictures( ( await playAll( game ) ).pictures, expected.pictures );
	game.end();

} );

test( 'frame() throws', async () => {

	const expected = await without( 'plain' ), game = await start(), mine = new Error( 'mine' );
	game.frame();
	const before = snapshot( game );
	let calls = 0;
	const error = await warm( { ...game, frame() { game.frame(); if ( ++ calls === 4 ) throw mine; } } ).then( () => 'none', ( e ) => e );
	same( error, mine, 'error' );
	await settled( game );
	game.frame();
	unchanged( before, game );
	done( await warm( game ) );
	const { count, pictures } = await playAll( game );
	nothing( count, 'while playing' );
	samePictures( pictures, expected.pictures );
	game.end();

} );

test( 'the browser takes the graphics device away', async () => {

	const game = await start(), { renderer } = game, extension = kind === 'webgpu' ? null : renderer.getContext().getExtension( 'WEBGL_lose_context' );
	let calls = 0;
	const result = await warm( game, { onProgress() { if ( ++ calls === 3 ) if ( extension ) extension.loseContext(); else renderer.backend.device.destroy(); } } );
	same( result.lost, true, 'lost' );
	same( result.complete, false, 'complete' );

	if ( classic ) {

		const restored = new Promise( ( resolve ) => renderer.domElement.addEventListener( 'webglcontextrestored', resolve ) );
		await new Promise( ( resolve ) => setTimeout( resolve, 50 ) );
		extension.restoreContext();
		await restored;
		await nextFrame();
		done( await warm( game ) );
		nothing( ( await playAll( game ) ).count, 'while playing' );

	}

	game.end();

} );

test( 'frame() draws nothing, or too late', async () => {

	const game = await start(), { warn } = console, warnings = [];
	console.warn = ( ...text ) => warnings.push( text.join( ' ' ) );

	try {

		for ( const frame of [ () => {}, async () => { await null; game.frame(); } ] ) {

			warnings.length = 0;
			const { complete, notDrawn } = await warm( { ...game, frame } );
			same( complete, false, 'complete' );
			check( notDrawn.length > 0, 'does not tell what was not drawn' );
			check( warnings.some( ( text ) => text.includes( 'frame' ) ), 'no warning' );

		}

	} finally { console.warn = warn; }

	game.end();

} );

test( 'objects that are never drawn', async () => {

	const game = await start(), other = new THREE.Mesh( new THREE.BoxGeometry(), new THREE.MeshBasicMaterial( { color: 1 } ) ), empty = new THREE.Mesh( new THREE.BufferGeometry(), new THREE.MeshBasicMaterial( { color: 2 } ) );
	empty.geometry.setAttribute( 'position', new THREE.BufferAttribute( new Float32Array( 0 ), 3 ) );
	other.layers.set( 5 );
	game.scene.add( other, empty );
	const result = await warm( game );
	done( result );
	same( result.notDrawn.length, 2, 'number of objects' );
	check( result.notDrawn.includes( other ) && result.notDrawn.includes( empty ), 'wrong objects' );
	game.end();

} );

test( 'a shader with an error', async () => {

	const { error } = console, errors = [];

	const build = ( { THREE, scene } ) => {

		const material = classic ? new THREE.ShaderMaterial( { fragmentShader: 'void main() { gl_FragColor = vec4( nonsense ); }' } ) : new THREE.MeshBasicNodeMaterial();
		if ( classic === false ) material.colorNode = kind === 'webgpu' ? THREE.wgslFn( 'fn broken() -> vec3f { return nonsense; }' )() : THREE.glslFn( 'vec3 broken() { return nonsense; }' )();
		const mesh = new THREE.Mesh( new THREE.BoxGeometry(), material );
		mesh.position.set( 0, 2, - 5 );
		scene.add( mesh );

	};

	console.error = ( ...text ) => errors.push( text.join( ' ' ) );

	try {

		const expected = await without( 'broken', { build } );
		check( errors.some( ( text ) => text.includes( 'nonsense' ) ), 'three.js itself does not report it' );
		errors.length = 0;
		const game = await start( { build } );
		done( await warm( game ) );
		check( errors.some( ( text ) => text.includes( 'nonsense' ) ), `not reported: ${ errors.join( ' ' ).slice( 0, 300 ) }` );
		samePictures( ( await playAll( game ) ).pictures, expected.pictures );
		game.end();

	} finally { console.error = error; }

} );

test( 'a hidden page', async () => {

	// The browser draws no frames then. It calls the functions that wait for one later, when the page is visible again. Nobody waits for
	// the game meanwhile, so the time limit must not run. To show that without a long test, the clock is much too fast while it is hidden.

	const { requestAnimationFrame: usual } = globalThis, now = performance.now.bind( performance ), waiting = [], game = await start( { passes: true } );
	let visible = false, extra = 0;
	Object.defineProperty( document, 'hidden', { value: true, configurable: true } );
	performance.now = () => now() + ( visible ? extra : extra += 1e10 );
	globalThis.requestAnimationFrame = ( callback ) => waiting.push( callback );
	setTimeout( () => { visible = true; delete document.hidden; globalThis.requestAnimationFrame = usual; waiting.forEach( ( callback ) => usual( callback ) ); }, 1500 );

	try {

		done( await warm( game, { timeLimit: 1e9 } ) );

	} finally { delete performance.now; }

	if ( classic === false ) same( visible, true, 'waited for the page' ); // WebGPURenderer draws a pass() only once per frame of the browser
	while ( visible === false ) await new Promise( ( resolve ) => setTimeout( resolve, 50 ) );
	nothing( ( await playAll( game ) ).count, 'while playing' );
	game.end();

} );

test( 'few pipelines at a time', async () => {

	const { prototype } = GPUDevice, { createRenderPipelineAsync } = prototype, game = await start( { passes: true } );
	let open = 0, most = 0;

	prototype.createRenderPipelineAsync = function ( descriptor ) {

		const result = createRenderPipelineAsync.call( this, descriptor ), close = () => { open --; };
		most = Math.max( most, ++ open );
		result.then( close, close );
		return result;

	};

	try { done( await warm( game ) ); } finally { prototype.createRenderPipelineAsync = createRenderPipelineAsync; }
	game.end();
	check( most <= 8, `${ most } at the same time` );
	return `${ most } at the same time`;

}, kind === 'webgpu' );

test( 'no step before the browser has drawn the last one', async () => {

	// A browser that is busy with shaders draws no frame for a while. More work for it would only make that longer.

	const { requestAnimationFrame: usual } = globalThis, game = await start();
	let calls = 0, most = 0;
	globalThis.requestAnimationFrame = ( callback ) => setTimeout( () => usual( ( time ) => { most = Math.max( most, calls ); calls = 0; callback( time ); } ), 400 );
	try { done( await warm( { ...game, frame() { calls ++; game.frame(); } } ) ); } finally { globalThis.requestAnimationFrame = usual; }
	same( most, 1, 'steps per frame' );
	game.end();

} );

// what it cannot know. If one of these starts to fail, the documentation has to change.

const notCovered = ( name, change ) => test( `not covered, needs another warm-up: ${ name }`, async () => {

	const game = await start();
	done( await warm( game ) );
	change( game );
	const before = COUNT.take();
	done( await warm( game ) );
	const { built } = COUNT.since( before );
	check( built > 0, 'nothing had to be built' );
	nothing( ( await playAll( game ) ).count, 'after another warm-up' );
	game.end();
	return `${ built } more shaders are needed`;

} );

notCovered( 'one more light', ( { scene } ) => { const light = new THREE.PointLight( 0xff0000, 5 ); light.position.y = 3; scene.add( light ); } );
notCovered( 'a light throws shadows later', ( { lights, scene } ) => { const light = lights[ 0 ].clone(); light.castShadow = true; scene.add( light ); } );
notCovered( 'other fog', ( { scene } ) => { scene.fog = new THREE.FogExp2( 0x99aabb, 0.02 ); if ( classic === false ) scene.fog.color.set( 0x99aabb ); } );
notCovered( 'other tone mapping', ( { renderer } ) => { renderer.toneMapping = THREE.ReinhardToneMapping; } );
notCovered( 'a material that is changed', ( { scene } ) => { const { material } = scene.children.find( ( object ) => object.isMesh ); material.flatShading = true; material.alphaTest = 0.1; material.needsUpdate = true; } );
notCovered( 'a material nobody told it about', ( { scene } ) => { const mesh = scene.children.find( ( object ) => object.isMesh ); mesh.material = new THREE.MeshPhongMaterial( { flatShading: true, emissive: 0x112233 } ); } );

// one line for each test

const only = ( query.get( 'only' ) || '' ).split( '|' ), gpu = await findGpu();
await send( gpu === null ? { skip: kind === 'webgpu' ? 'This browser has no WebGPU here' : 'This browser has no WebGL 2 here' } : { gpu } );

for ( const { name, run } of gpu === null ? [] : tests ) {

	if ( only.some( ( text ) => name.includes( text ) ) === false ) continue;
	const t = performance.now();
	await send( { start: name } );

	try {

		const note = await run();
		await send( { name, note, ms: Math.round( performance.now() - t ) } );

	} catch ( error ) {

		await send( { name, error: String( error.message ), stack: String( error.stack ).split( '\n' ).slice( 0, 6 ).join( ' < ' ), ms: Math.round( performance.now() - t ) } );

	}

}

await send( { end: true } );
