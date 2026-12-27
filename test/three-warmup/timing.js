// Measures the loading screen and the first seconds of play in the street of street.js. Opened by timing.mjs.
//
//   &mode=none    the game as it is, the shaders are built when three.js needs them
//   &mode=three   three.js's own compileAsync() (r128: compile()) before play
//   &mode=warm    warmUp() before play, &options={...} are more options for it

/* global kind, query, send, COUNT */

import { warmUp } from '../../src/three-warmup.js';
import { THREE, classic, createRenderer, findGpu, old } from './setup.js';
import { createStreet } from './street.js';

const mode = query.get( 'mode' ) || 'warm', playTime = 12000;
const gpu = await findGpu();
if ( gpu === null ) { await send( { skip: 'no graphics' } ); await send( { end: true } ); throw new Error( 'no graphics' ); }

COUNT.simple = true; // the full count would slow down every draw

const frames = [], nextFrame = () => new Promise( ( resolve ) => requestAnimationFrame( resolve ) );
( function beat() { frames.push( performance.now() ); requestAnimationFrame( beat ); } )();

/** Length of all frames of the page between two points in time */
const lengths = ( from, to ) => { const all = [ from, ...frames.filter( ( t ) => t > from && t < to ), to ]; return all.slice( 1 ).map( ( t, i ) => t - all[ i ] ); };

const gpuFinished = async ( { backend } ) => {

	if ( backend?.isWebGPUBackend ) return backend.device.queue.onSubmittedWorkDone();
	const gl = renderer.getContext(), fence = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
	gl.flush();
	while ( gl.getSyncParameter( fence, gl.SYNC_STATUS ) !== gl.SIGNALED ) await nextFrame();

};

const renderer = await createRenderer();
renderer.setSize( innerWidth, innerHeight );
document.body.style.margin = 0;
document.body.append( renderer.domElement );
const street = createStreet( THREE, { old, classic }, renderer ), { scene, camera, frame, extra, place } = street;
place( 0 );
await new Promise( ( resolve ) => setTimeout( resolve, 1000 ) );

// loading: until the first picture of the game is there

const start = performance.now();
let result = null;
if ( mode === 'warm' ) result = await warmUp( { renderer, scene, frame, extra, ...JSON.parse( query.get( 'options' ) || '{}' ) } );
if ( mode === 'three' ) if ( old ) renderer.compile( scene, camera ); else await renderer.compileAsync( scene, camera );
frame();
await gpuFinished( renderer );
const loaded = performance.now(), before = COUNT.take();

// play

const played = [];
let last = performance.now();
const begin = last;

while ( last - begin < playTime ) {

	await nextFrame();
	const now = performance.now();
	played.push( now - last );
	last = now;
	place( ( now - begin ) / playTime );
	frame();

}

const round = ( x ) => Math.round( x ), since = COUNT.since( before );

await send( {
	kind, mode, gpu, size: [ renderer.domElement.width, renderer.domElement.height ], visible: document.visibilityState === 'visible',
	loading: round( loaded - start ), loadingLongest: round( Math.max( ...lengths( start, loaded ) ) ), loadingShaders: before.built,
	longest: round( Math.max( ...played ) ), over50: played.filter( ( ms ) => ms > 50 ).length, over100: played.filter( ( ms ) => ms > 100 ).length, fps: round( played.length / ( last - begin ) * 1000 ),
	stood: round( played.filter( ( ms ) => ms > 50 ).reduce( ( sum, ms ) => sum + ms, 0 ) ), playShaders: since.built, playUsed: since.used,
	warm: result && { complete: result.complete, variants: result.variants, steps: result.steps, started: result.started, longestStep: result.longestStep, missing: result.missing.length, notDrawn: result.notDrawn.length }
} );

await send( { end: true } );
