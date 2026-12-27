// Loads one version of three.js and creates renderers and games for the tests

/* global kind, root */

import { createGame, STEPS } from './game.js';
import { nonBlockingLinks } from '../../src/three-warmup.js';

export const old = kind === 'r128', classic = old || kind === 'webgl';
export const WIDTH = 320, HEIGHT = 200;

const script = ( file ) => new Promise( ( resolve, reject ) => {

	const element = document.createElement( 'script' );
	Object.assign( element, { src: root + file, onload: resolve, onerror: () => reject( new Error( `${ file } is missing` ) ) } );
	document.head.append( element );

} );

async function loadThree() {

	if ( old ) {

		await script( 'build/three.min.js' );
		for ( const name of [ 'CopyShader', 'LuminosityHighPassShader', 'GammaCorrectionShader', 'FXAAShader' ] ) await script( `examples/js/shaders/${ name }.js` );
		for ( const name of [ 'EffectComposer', 'RenderPass', 'ShaderPass', 'UnrealBloomPass' ] ) await script( `examples/js/postprocessing/${ name }.js` );
		await script( 'examples/js/objects/Reflector.js' );
		return globalThis.THREE;

	}

	const files = classic ? [ 'three', 'three/addons/objects/Reflector.js', ...[ 'EffectComposer', 'RenderPass', 'UnrealBloomPass', 'OutputPass', 'FXAAPass' ].map( ( name ) => `three/addons/postprocessing/${ name }.js` ) ]
		: [ 'three/webgpu', 'three/tsl', 'three/addons/tsl/display/BloomNode.js' ];
	return Object.assign( {}, ...await Promise.all( files.map( ( file ) => import( file ) ) ) );

}

export const THREE = await loadThree();

/** The name of the graphics chip, or null if this browser cannot do what the tests need. */
export async function findGpu() {

	if ( kind !== 'webgpu' ) {

		const gl = document.createElement( 'canvas' ).getContext( 'webgl2', { powerPreference: 'low-power' } ), info = gl && gl.getExtension( 'WEBGL_debug_renderer_info' );
		const name = gl && gl.getParameter( info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER );
		gl?.getExtension( 'WEBGL_lose_context' )?.loseContext();
		return name;

	}

	// A browser that has just been started may need a moment until it offers WebGPU.

	for ( let i = 0; navigator.gpu && i < 40; i ++ ) {

		const adapter = await navigator.gpu.requestAdapter( { powerPreference: 'low-power' } );
		if ( adapter !== null ) return [ adapter.info.vendor, adapter.info.architecture, adapter.info.description ].filter( Boolean ).join( ' ' ) || 'WebGPU';
		await new Promise( ( resolve ) => setTimeout( resolve, 250 ) );

	}

	return null;

}

export async function createRenderer( { helper = false, context: type = 'webgl2', ...options } = {} ) {

	const canvas = document.createElement( 'canvas' );
	let renderer, context;

	if ( kind !== 'webgpu' ) {

		context = canvas.getContext( type, { antialias: true, alpha: false, powerPreference: 'low-power' } );
		if ( context === null ) throw new Error( 'no WebGL' );
		if ( helper ) nonBlockingLinks( context );

	}

	if ( classic ) {

		renderer = new THREE.WebGLRenderer( { canvas, context, antialias: true, ...options } );
		if ( old ) renderer.outputEncoding = THREE.sRGBEncoding;

	} else {

		renderer = new THREE.WebGPURenderer( { canvas, antialias: true, alpha: false, powerPreference: 'low-power', ...( context ? { context, forceWebGL: true } : {} ), ...options } );
		await renderer.init();
		if ( kind === 'webgpu' && renderer.backend.isWebGPUBackend !== true ) throw new Error( 'no WebGPU' );

	}

	renderer.setPixelRatio( 1 );
	renderer.setSize( WIDTH, HEIGHT );
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.shadowMap.enabled = true;
	return renderer;

}

export async function start( { helper = false, renderer = {}, ...options } = {} ) {

	const game = createGame( THREE, kind, await createRenderer( { helper, ...renderer } ), options );
	game.end = () => { game.renderer.dispose(); if ( kind !== 'webgpu' ) game.renderer.getContext().getExtension( 'WEBGL_lose_context' )?.loseContext(); };
	return game;

}

const copy = Object.assign( document.createElement( 'canvas' ), { width: WIDTH, height: HEIGHT } ), context2d = copy.getContext( '2d', { willReadFrequently: true } );

/** The picture that was drawn a moment ago. Has to be called in the same task. */
export async function picture( { domElement, backend } ) {

	if ( kind !== 'webgpu' ) {

		context2d.drawImage( domElement, 0, 0, WIDTH, HEIGHT );
		return context2d.getImageData( 0, 0, WIDTH, HEIGHT ).data;

	}

	const { device } = backend, texture = domElement.getContext( 'webgpu' ).getCurrentTexture(), encoder = device.createCommandEncoder();
	const { width, height } = texture, bytesPerRow = Math.ceil( width * 4 / 256 ) * 256;
	const buffer = device.createBuffer( { size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ } );
	encoder.copyTextureToBuffer( { texture }, { buffer, bytesPerRow }, [ width, height ] );
	device.queue.submit( [ encoder.finish() ] );
	await buffer.mapAsync( GPUMapMode.READ );
	const all = new Uint8Array( buffer.getMappedRange() ), result = new Uint8Array( width * height * 4 );
	for ( let y = 0; y < height; y ++ ) result.set( all.subarray( y * bytesPerRow, y * bytesPerRow + width * 4 ), y * width * 4 );
	buffer.destroy();
	return result;

}

/** WebGPURenderer draws a `pass()` only once per frame of the browser */
export const nextFrame = () => new Promise( ( resolve ) => requestAnimationFrame( () => setTimeout( resolve, 0 ) ) );

/** Plays the script. Tells how many shaders that needed, how the pictures looked and how long the longest frame took. */
export async function playAll( game, { from = 0, to = STEPS } = {} ) {

	const start = COUNT.take(), { asked } = COUNT, pictures = [], built = [];

	for ( let step = from; step < to; step ++ ) {

		const before = COUNT.take();
		await nextFrame();
		game.play( step );
		pictures.push( await picture( game.renderer ) );
		const { built: b, used, drawn } = COUNT.since( before );
		built.push( Math.max( b, used, drawn ) );

	}

	if ( kind !== 'webgpu' && game.renderer.getContext().isContextLost() ) throw new Error( 'the browser lost the context, this says nothing' );
	if ( COUNT.asked !== asked ) throw new Error( `three.js goes on asking whether a shader is ready, ${ COUNT.asked - asked } times while playing` );
	return { count: COUNT.since( start ), pictures, built };

}

/** Compares two lists of pictures: number of values that differ, and the biggest difference */
export function compare( a, b ) {

	let different = 0, biggest = 0;
	const steps = [];

	a.forEach( ( one, step ) => {

		const other = b[ step ];
		let here = 0;
		for ( let i = 0; i < one.length; i ++ ) { const d = Math.abs( one[ i ] - other[ i ] ); if ( d > 0 ) { here ++; biggest = Math.max( biggest, d ); } }
		if ( here > 0 ) steps.push( step );
		different += here;

	} );

	return { different, biggest, steps };

}
