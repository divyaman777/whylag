/**
 * testGpu() - finds out what keeps the GPU busy, by leaving work out. The game goes on as usual and is drawn normally, then with almost no
 * pixels, then with one triangle per draw call as well. If the GPU is still busy then, and the game also sends much data or uses compute
 * shaders, it goes on without any draw calls. What counts is how fast finished pictures come out each time: the time that disappears is what
 * the game would gain.
 *
 * It works in every browser and needs no timer queries. The picture is wrong for three to four seconds. Pictures that the game draws only
 * once during that time, for example a shadow map that is never updated, stay wrong until the page is loaded again.
 */

import { createPatches, originalOf } from './patches.js';
import { GL_DRAWS, GL_MULTI_DRAWS } from './draw-calls.js';
import { findStops, savings } from './explain.js';

const SCISSOR_BOX = 0x0C10, SCISSOR_TEST = 0x0C11;
const OTHERS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const ENOUGH = 8; // frames per step
const MIB = 1048576, MUCH_DATA = 4 * MIB; // in one frame

const NOTICEABLE = 0.15; // of a frame. Smaller changes happen by chance.

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
const average = ( list ) => list.reduce( ( sum, x ) => sum + x, 0 ) / list.length;
const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

/**
 * @param {Object} recorder - What the running recorder knows: `framesSince( time )`, `isOpen( time )`: whether the GPU still has work that is
 * older, `extensions`: prototypes of WebGL extensions with drawing functions, `contextOf( extension )`, and `onStop( end )`: calls `end` if the
 * recorder is stopped during the test.
 * @param {Object} [options]
 * @param {number} [options.rounds=2] - How often the steps are repeated, so that a change in the game does not look like a result.
 * @param {number} [options.seconds=0.5] - Length of a step.
 */
export async function testGpu( { framesSince, isOpen, extensions, contextOf, onStop }, { rounds = 2, seconds = 0.5 } = {} ) {

	const root = globalThis, patches = createPatches(), { replace } = patches;
	const cut = new Map(); // context -> what the game has set there: { on, box, native }
	const feedback = new WeakSet(); // contexts that record vertices. They must get all of them, or the game goes on with wrong data.
	const natives = [ root.WebGLRenderingContext, root.WebGL2RenderingContext ].map( ( type ) => type && { type, ...Object.fromEntries( [ 'enable', 'disable', 'scissor', 'isEnabled', 'getParameter' ].map( ( name ) => [ name, type.prototype[ name ] ] ) ) } );
	let step = 'normal', stopped = false, over = false, hasDrawn = false;

	// Only one pixel may be drawn. What the game sets meanwhile is kept for later.

	const limit = ( gl ) => {

		if ( step === 'normal' || cut.has( gl ) || gl.isContextLost() ) return;
		const native = natives.find( ( x ) => x && gl instanceof x.type );
		cut.set( gl, { native, on: native.isEnabled.call( gl, SCISSOR_TEST ), box: native.getParameter.call( gl, SCISSOR_BOX ) } );
		native.enable.call( gl, SCISSOR_TEST );
		native.scissor.call( gl, 0, 0, 1, 1 );

	};

	// One triangle and one copy per draw call. `args` belongs to the replaced function, so it can be changed. The game's own lists cannot.

	const shorten = ( args, [ vertices, copies ] ) => {

		if ( args[ vertices ] > 3 ) args[ vertices ] = 3;
		if ( args[ copies ] > 1 ) args[ copies ] = 1;
		return args;

	};

	const shortenAll = ( args, [ list, from, copies, copiesFrom, number ] ) => {

		const short = [ ...args ];
		const atMost = ( most, list, from ) => { short[ list ] = Int32Array.from( { length: args[ number ] }, ( _, i ) => Math.min( most, args[ list ][ args[ from ] + i ] ) ); short[ from ] = 0; };
		atMost( 3, list, from );
		if ( copies >= 0 ) atMost( 1, copies, copiesFrom );
		if ( step === 'noDraws' ) short[ number ] = Math.min( 1, args[ number ] );
		return short;

	};

	const watchDraws = ( owner ) => {

		for ( const [ functions, less ] of [ [ GL_DRAWS, shorten ], [ GL_MULTI_DRAWS, shortenAll ] ] ) for ( const [ name, places ] of Object.entries( functions ) ) replace( owner, name, ( original ) => function () {

			if ( step === 'normal' ) return original.apply( this, arguments );
			const gl = contextOf( this );
			if ( gl === undefined ) return original.apply( this, arguments );
			limit( gl );
			if ( feedback.has( gl ) || step === 'noPixels' ) return original.apply( this, arguments );
			if ( step === 'noDraws' && hasDrawn ) return; // one stays: the recorder counts only frames in which something is drawn
			hasDrawn = true;
			return original.apply( this, less( arguments, places ) );

		} );

	};

	for ( const { type } of natives.filter( Boolean ) ) {

		const G = type.prototype;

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
		watchDraws( G );

	}

	for ( const owner of extensions ) watchDraws( owner );

	const Encoder = root.GPUCommandEncoder?.prototype, Pass = root.GPURenderPassEncoder?.prototype, scissor = Pass?.setScissorRect;

	replace( Encoder, 'beginRenderPass', ( original ) => function () {

		const pass = original.apply( this, arguments );
		if ( step !== 'normal' ) scissor.call( pass, 0, 0, 1, 1 );
		return pass;

	} );
	replace( Pass, 'setScissorRect', ( original ) => function () { if ( step === 'normal' ) return original.apply( this, arguments ); } );
	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', 'executeBundles' ] ) replace( Pass, name, ( original ) => function () {

		if ( step === 'noDraws' ) return;
		return original.apply( this, step === 'oneTriangle' && ( name === 'draw' || name === 'drawIndexed' ) ? shorten( arguments, [ 0, 1 ] ) : arguments );

	} );

	const raf = originalOf( root, 'requestAnimationFrame' ), tick = () => { hasDrawn = false; if ( over === false ) raf.call( root, tick ); };
	raf.call( root, tick );

	const undo = () => {

		for ( const [ gl, { native, on, box } ] of cut ) {

			if ( on === false ) native.disable.call( gl, SCISSOR_TEST );
			native.scissor.call( gl, ...box );

		}

		cut.clear();

	};

	const end = () => {

		step = 'normal'; // other code may have put its own functions on top of these
		over = true;
		undo();
		patches.restore();

	};

	onStop( () => { stopped = true; end(); } );

	const drawn = ( since ) => framesSince( since ).filter( ( f ) => f.drew );
	const until = async ( limit, isDone ) => { const start = performance.now(); while ( stopped === false && performance.now() - start < limit && isDone( performance.now() - start ) === false ) await wait( 20 ); };

	const play = async ( name ) => {

		if ( name === 'normal' ) undo();
		step = name;
		const changed = performance.now();
		await until( 5000, ( ms ) => ms > 100 && drawn( changed ).length >= 4 && isOpen( changed ) === false ); // the GPU may still work on older frames

		const start = performance.now();
		await until( 4000, ( ms ) => ms > 1000 * seconds && drawn( start ).length >= ENOUGH );
		const list = drawn( start );
		await until( 4000, () => list.every( ( f ) => f.marked === false || f.end > 0 ) );
		return list;

	};

	const steps = { normal: [], noPixels: [], oneTriangle: [], noDraws: [] };

	const repeat = async ( names ) => {

		const begun = performance.now();

		for ( let i = 0; i < rounds && ( i === 0 || performance.now() - begun < 8000 ); i ++ ) for ( const name of names ) {

			const list = await play( name );
			if ( stopped ) throw new Error( 'stutterscope: this recorder has been stopped.' );
			if ( list.length < 3 ) throw new Error( 'stutterscope: hardly anything was drawn during the GPU test. The game has to run and be visible.' );
			steps[ name ].push( list );

		}

	};

	const isLimit = ( list ) => list.filter( ( f ) => f.behind ).length > 0.5 * list.length;
	const usually = ( name ) => middle( steps.normal.flat().map( ( f ) => f[ name ] ) );

	try {

		await repeat( [ 'normal', 'noPixels', 'oneTriangle' ] );
		if ( isLimit( steps.oneTriangle.flat() ) && usually( 'draws' ) > 0 && ( usually( 'bytes' ) >= MUCH_DATA || usually( 'dispatches' ) > 0 ) ) await repeat( [ 'noDraws' ] );

	} finally { end(); }

	findStops( Object.values( steps ).flat( 2 ) );

	// The time from one finished picture to the next. WebGL 1 does not tell when a picture is finished, so there it is the time from one frame
	// to the next, and nobody knows how long the GPU was busy. A busy page hears of a finished picture up to a frame too late. So all pairs of
	// pictures are compared, and the middle value counts.

	const pace = ( list ) => {

		const known = list.every( ( f ) => f.end > 0 ), times = list.map( ( f ) => known ? f.end : f.t );
		return middle( times.flatMap( ( from, i ) => times.slice( i + 1 ).map( ( to, k ) => ( to - from ) / ( k + 1 ) ) ) );

	};

	const last = steps.oneTriangle.flat(), known = last.every( ( f ) => f.blind ) === false;

	// While the GPU is the limit, this is also the time it needs for a picture. If not, it worked at some time between the first draw call and the
	// moment the page saw that the picture was finished. The page only knows for certain that it waited for the GPU. The truth is somewhere in
	// between, and the middle keeps the largest possible mistake small.

	const busy = ( f ) => { const least = Math.min( f.dt, ( f.exact ? f.lag : 0 ) + f.readWait ); return ( least + Math.max( least, Math.min( f.dt, f.end - f.drewAt ) ) ) / 2; };
	const played = Object.values( steps ).filter( ( lists ) => lists.length > 0 );
	const gpuMs = known ? played.map( ( lists ) => average( lists.map( ( list ) => isLimit( list ) ? pace( list ) : average( list.map( busy ) ) ) ) ) : null;
	const withoutGpuMs = known ? average( last.map( ( f ) => { const { gpu = 0, building = 0 } = savings( f ); return f.dt - gpu - building; } ) ) : null;
	const usual = Object.fromEntries( [ 'draws', 'sealed', 'dispatches', 'vertices', 'bytes' ].map( ( name ) => [ name, usually( name ) ] ) );
	const [ frameMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs = null ] = played.map( ( lists ) => average( lists.map( pace ) ) );
	const limited = known && ( isLimit( last ) || oneTriangleMs - withoutGpuMs > NOTICEABLE * oneTriangleMs );
	return judge( { frameMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs, gpuMs, withoutGpuMs, limited, ...usual } );

}

/**
 * What the times mean. The shares tell how much shorter a frame gets without the pixels, without the geometry, without `commands`: everything
 * else the GPU has to do for the draw calls, and without `other`: new data and compute shaders. That is null if it was not measured, because
 * there is little of it. `main` is null if the GPU is not what limits the game. `gpuMs`: how long the GPU was busy in each of the steps,
 * `withoutGpuMs`: what the page or the screen need anyway. Both are null if nobody knows. `limited`: the GPU was still the limit with one triangle.
 */
export function judge( { frameMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs = null, gpuMs, withoutGpuMs, limited, draws, vertices, bytes, sealed = 0, dispatches = 0 } ) {

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' ), ms = ( n ) => n < 10 ? n.toFixed( 1 ) : n.toFixed( 0 ), share = ( part ) => frameMs > 0 ? part / frameMs : 0;

	// The gain without pixels is measured. For the others it has to be calculated, because the page or the screen may take over in between: a
	// frame takes as long as the slower one, and nothing can gain more than the time the GPU works on it.

	const pixels = Math.max( 0, frameMs - withoutPixelsMs ), measured = Math.max( 0, Math.min( frameMs, withoutPixelsMs ) - oneTriangleMs );
	const gain = ( ms ) => Math.max( 0, Math.min( ms, frameMs - Math.max( withoutGpuMs, gpuMs[ 0 ] - ms ) ) );
	const geometry = gpuMs === null ? measured : Math.max( measured, gain( gpuMs[ 1 ] - gpuMs[ 2 ] ) );

	// If the GPU was not the limit in the last step, its time there is only an upper bound. But then the rest cannot gain the most: with
	// frame = geometry + rest and rest < page, geometry gains frame - page, and the rest gains frame - max( page, geometry ).

	const other = withoutDrawsMs === null || gpuMs === null ? null : gain( gpuMs[ 3 ] ), drawing = gpuMs === null ? 0 : gain( gpuMs[ 2 ] - ( other === null ? 0 : gpuMs[ 3 ] ) );
	const rest = limited ? drawing : Math.min( drawing, Math.max( pixels, geometry ) );

	// The vertices of render bundles and indirect draws cannot be left out. And without any draw call the test has not seen what was drawn.

	const unsure = share( rest ) >= NOTICEABLE && ( sealed > 0.1 * draws || draws === 0 );
	const shares = { pixels: share( pixels ), geometry: unsure ? null : share( geometry ), commands: unsure ? null : share( rest ), other: other === null ? null : share( other ) };
	const main = share( Math.max( pixels, geometry, rest, other ) ) < NOTICEABLE ? null
		: unsure && other <= Math.max( pixels, rest ) ? ( pixels >= rest ? 'pixels' : 'geometry or commands' )
			: Object.keys( shares ).reduce( ( a, b ) => shares[ b ] > shares[ a ] ? b : a );

	const work = [ dispatches > 0 && `${ count( dispatches ) } calls of compute shaders`, bytes >= MIB && `${ ( bytes / MIB ).toFixed( 1 ) } MiB of new data` ].filter( Boolean ), others = [ `${ count( draws ) } draw calls`, ...other === null ? work : [] ];
	const advice = {
		pixels: 'The pixels cost the most: lower the render scale, switch off multisampling, or make full-screen effects, shadows and transparent layers cheaper.',
		geometry: `The geometry costs the most, ${ count( vertices ) } vertices per frame: use simpler models (levels of detail) and do not draw what nobody sees.`,
		commands: `Fewer pixels or simpler models would hardly help. What is left: ${ others.join( ' and ' ) } per frame. ${ dispatches > 0 && other === null ? 'Make the compute shaders cheaper, merge' : 'Merge' } objects that share a material, or use instancing.`,
		other: `Even without any draw call, a picture takes ${ ms( withoutDrawsMs ?? 0 ) } ms. What is left: ${ work.join( ' and ' ) } per frame. ${ [ dispatches > 0 && 'Make the compute shaders cheaper.', bytes >= MUCH_DATA && 'Upload less: smaller textures, only what has changed, and not in every frame.' ].filter( Boolean ).join( ' ' ) }`,
		'geometry or commands': `Fewer pixels would hardly help. The test cannot tell geometry and draw calls apart in this game, because of render bundles, indirect draws or calls it has not seen: ${ [ `${ count( vertices ) } vertices`, ...others ].join( ' and ' ) } per frame.`
	};

	const nothing = gpuMs === null ? `Neither pixels nor geometry matter. WebGL 1 does not tell whether it is the ${ others.join( ' and ' ) } per frame, or something other than the GPU.` : 'So the GPU is not what limits this game right now.';
	const text = `GPU test: a picture takes ${ ms( frameMs ) } ms, ${ ms( withoutPixelsMs ) } ms without pixels, and ${ ms( oneTriangleMs ) } ms with only one triangle per draw call. ${ main === null ? nothing : advice[ main ] }`
		+ ( main !== null && gpuMs !== null && limited === false && oneTriangleMs > 20 ? ` After that, something other than the GPU is the limit, at ${ ms( oneTriangleMs ) } ms.` : '' );

	return { frameMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs, main, shares, text };

}
