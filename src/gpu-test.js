/**
 * testGpu() - finds out what keeps the GPU busy, by leaving work out. The game goes on as usual and is drawn normally, then with almost no
 * pixels, then with one triangle per draw call as well. The time that disappears belongs to what was left out.
 *
 * It works in every browser and needs no timer queries. The picture is wrong for about three seconds. Pictures that the game draws only
 * once during that time, for example a shadow map that is never updated, stay wrong until the page is loaded again.
 */

import { createPatches } from './patches.js';

const SCISSOR_BOX = 0x0C10, SCISSOR_TEST = 0x0C11;
const DRAWS = { drawArrays: [ 2 ], drawElements: [ 1 ], drawRangeElements: [ 3 ], drawArraysInstanced: [ 2, 3 ], drawElementsInstanced: [ 1, 4 ] }; // arguments: vertices, copies
const OTHERS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const ENOUGH = 8; // frames per step

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

/**
 * @param {Function} framesSince - Gives the recorded frames from a point in time on.
 * @param {Object} [options]
 * @param {number} [options.rounds=2] - How often the three steps are repeated, so that a change in the game does not look like a result.
 * @param {number} [options.seconds=0.5] - Length of a step.
 */
export async function testGpu( framesSince, { rounds = 2, seconds = 0.5 } = {} ) {

	const root = globalThis, patches = createPatches(), { replace } = patches;
	const cut = new Map(); // context -> what the game has set there: { on, box, native }
	const feedback = new WeakSet(); // contexts that record vertices. They must get all of them, or the game goes on with wrong data.
	let step = 'normal';

	const shorten = ( args, vertices, copies ) => {

		const short = [ ...args ];
		short[ vertices ] = Math.min( short[ vertices ], 3 );
		if ( copies !== undefined ) short[ copies ] = Math.min( short[ copies ] ?? 1, 1 );
		return short;

	};

	for ( const type of [ root.WebGLRenderingContext, root.WebGL2RenderingContext ] ) {

		const G = type && type.prototype;
		if ( ! G ) continue;

		const native = { enable: G.enable, disable: G.disable, scissor: G.scissor, isEnabled: G.isEnabled, getParameter: G.getParameter };

		// Only one pixel may be drawn. What the game sets meanwhile is kept for later.

		const limit = ( gl ) => {

			if ( step === 'normal' || cut.has( gl ) || gl.isContextLost() ) return;
			cut.set( gl, { native, on: native.isEnabled.call( gl, SCISSOR_TEST ), box: native.getParameter.call( gl, SCISSOR_BOX ) } );
			native.enable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, 0, 0, 1, 1 );

		};

		for ( const name of [ 'enable', 'disable' ] ) replace( G, name, ( original ) => function ( what ) {

			if ( what === SCISSOR_TEST && cut.has( this ) ) cut.get( this ).on = name === 'enable'; else return original.apply( this, arguments );

		} );

		replace( G, 'scissor', ( original ) => function () { if ( cut.has( this ) ) cut.get( this ).box = [ ...arguments ]; else return original.apply( this, arguments ); } );
		replace( G, 'isEnabled', ( original ) => function ( what ) { return what === SCISSOR_TEST && cut.has( this ) ? cut.get( this ).on : original.apply( this, arguments ); } );
		replace( G, 'getParameter', ( original ) => function ( what ) {

			if ( cut.has( this ) && what === SCISSOR_TEST ) return cut.get( this ).on;
			if ( cut.has( this ) && what === SCISSOR_BOX ) return new Int32Array( cut.get( this ).box );
			return original.apply( this, arguments );

		} );

		replace( G, 'beginTransformFeedback', ( original ) => function () { feedback.add( this ); return original.apply( this, arguments ); } );
		replace( G, 'endTransformFeedback', ( original ) => function () { feedback.delete( this ); return original.apply( this, arguments ); } );

		for ( const name of OTHERS ) replace( G, name, ( original ) => function () { limit( this ); return original.apply( this, arguments ); } );
		for ( const [ name, [ vertices, copies ] ] of Object.entries( DRAWS ) ) replace( G, name, ( original ) => function () {

			limit( this );
			return original.apply( this, step === 'oneTriangle' && feedback.has( this ) === false ? shorten( arguments, vertices, copies ) : arguments );

		} );

	}

	const Encoder = root.GPUCommandEncoder?.prototype, Pass = root.GPURenderPassEncoder?.prototype, scissor = Pass?.setScissorRect;

	replace( Encoder, 'beginRenderPass', ( original ) => function () {

		const pass = original.apply( this, arguments );
		if ( step !== 'normal' ) scissor.call( pass, 0, 0, 1, 1 );
		return pass;

	} );
	replace( Pass, 'setScissorRect', ( original ) => function () { if ( step === 'normal' ) return original.apply( this, arguments ); } );
	for ( const name of [ 'draw', 'drawIndexed' ] ) replace( Pass, name, ( original ) => function () { return original.apply( this, step === 'oneTriangle' ? shorten( arguments, 0, 1 ) : arguments ); } );

	const undo = () => {

		for ( const [ gl, { native, on, box } ] of cut ) {

			if ( on === false ) native.disable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, ...box );

		}

		cut.clear();

	};

	// How long the GPU works on a frame. If frames wait in a row for it, that is the time from one to the next. If not, it is the time from
	// the end of the drawing until the GPU has finished, and the time the page itself has waited for it. The smaller of the two is right in
	// both cases.

	const cost = ( f ) => f.lag === null ? f.dt : Math.min( f.dt, f.lag + f.read );
	const drawn = ( since ) => framesSince( since ).filter( ( f ) => f.drew );
	const frames = { normal: [], noPixels: [], oneTriangle: [] };

	const until = async ( count, ms, limit ) => {

		const start = performance.now();
		while ( performance.now() - start < limit && ( performance.now() - start < ms || drawn( start ).length < count ) ) await wait( 20 );
		return drawn( start );

	};

	const begun = performance.now(), nothing = 'stutterscope: hardly anything was drawn during the GPU test. The game has to run and be visible.';

	try {

		for ( let i = 0; i < rounds && ( i === 0 || performance.now() - begun < 8000 ); i ++ ) for ( const name of Object.keys( frames ) ) {

			if ( name === 'normal' ) undo();
			step = name;
			if ( ( await until( 4, 100, 2000 ) ).length === 0 ) throw new Error( nothing ); // these frames may still wait for work from before
			frames[ name ].push( ...await until( ENOUGH, 1000 * seconds, 4000 ) );

		}

	} finally {

		step = 'normal';
		undo();
		patches.restore();

	}

	if ( Object.values( frames ).some( ( list ) => list.length < 3 ) ) throw new Error( nothing );

	const value = ( list, get ) => middle( list.map( get ) );
	const [ frameMs, withoutPixelsMs, oneTriangleMs ] = Object.values( frames ).map( ( list ) => value( list, cost ) );
	return judge( { frameMs, withoutPixelsMs, oneTriangleMs, wholeMs: value( frames.normal, ( f ) => f.dt ), draws: value( frames.normal, ( f ) => f.draws ), vertices: value( frames.normal, ( f ) => f.vertices ), bytes: value( frames.normal, ( f ) => f.bytes ) } );

}

/** What the three times mean. `main` is null if the GPU is not what limits the game. */
export function judge( { frameMs, withoutPixelsMs, oneTriangleMs, wholeMs, draws, vertices, bytes } ) {

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' ), ms = ( n ) => n < 10 ? n.toFixed( 1 ) : n.toFixed( 0 );
	const pixels = Math.max( 0, frameMs - withoutPixelsMs ), geometry = Math.max( 0, Math.min( frameMs, withoutPixelsMs ) - oneTriangleMs ), commands = Math.max( 0, frameMs - pixels - geometry );
	const share = ( part ) => frameMs > 0 ? part / frameMs : 0, shares = { pixels: share( pixels ), geometry: share( geometry ), commands: share( commands ) };
	const main = frameMs < 0.7 * wholeMs ? null : Object.keys( shares ).reduce( ( a, b ) => shares[ b ] > shares[ a ] ? b : a );

	const advice = {
		pixels: 'The pixels cost the most: lower the render scale, switch off multisampling, or make full-screen effects, shadows and transparent layers cheaper.',
		geometry: `The geometry costs the most, ${ count( vertices ) } vertices per frame: use simpler models (levels of detail) and do not draw what nobody sees.`,
		commands: `Fewer pixels or simpler models would hardly help. What is left is the number of commands: ${ count( draws ) } draw calls${ bytes >= 1048576 ? ` and ${ ( bytes / 1048576 ).toFixed( 1 ) } MiB of new data` : '' } per frame. Merge objects that share a material, or use instancing.`
	};

	const text = `GPU test: the GPU works about ${ ms( frameMs ) } ms on a frame, ${ ms( withoutPixelsMs ) } ms without pixels, and ${ ms( oneTriangleMs ) } ms with only one triangle per draw call. `
		+ ( main === null ? `A frame takes ${ ms( wholeMs ) } ms, so the GPU is not what limits this game right now.` : advice[ main ] );

	return { frameMs, withoutPixelsMs, oneTriangleMs, main, shares, text };

}
