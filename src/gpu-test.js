/**
 * testGpu() - finds out what makes the pictures slow, by leaving work out. The game goes on as usual and is drawn normally, without the HTML effects
 * of the page, with almost no pixels, and with only one triangle per draw call as well. If it is still slow then, and not because of the page
 * itself, it goes on without any draw calls, and last without a new picture for the browser to show. What is left are new data and compute
 * shaders. What counts is how fast the pictures come out each time: the time that disappears is what the game would gain.
 *
 * The game has to be slow while this runs. In a faster scene, something else can cost the most, see moments.js.
 *
 * It works in every browser and needs no timer queries. The picture is wrong for up to ten seconds, and longer in a very slow game or if the times
 * jump so much that more rounds are needed. What the game draws only once during that time, for example a shadow map that is never updated, stays
 * wrong until the page is loaded again.
 */

import { createPatches, nativeOf } from './patches.js';
import { GL_DRAWS, GL_MULTI_DRAWS } from './draw-calls.js';
import { findCovered, findEffects, nameEffects, switchOff } from './effects.js';
import { findStops, savings, split } from './explain.js';
import { ALIKE } from './moments.js';
import { holdLoops } from './pace.js';

const SCISSOR_BOX = 0x0C10, SCISSOR_TEST = 0x0C11;
const OTHERS = [ 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer' ];
const ENOUGH = 8; // frames per step
const MIB = 1048576, MUCH_DATA = 4 * MIB; // in one frame

const NOTICEABLE = 0.15; // of a frame. Smaller changes happen by chance.
const DRAW_MS = 0.05; // More than this no graphics side needs for a draw call with one triangle.
const LONGEST = 15000; // milliseconds. After that, no new round begins.

// By how many standard errors a gain has to differ from zero, so that only one in a hundred is chance: Student's t for 1, 2, 3, ... degrees of
// freedom.

const SURE = [ 31.82, 6.96, 4.54, 3.75, 3.36, 3.14, 3, 2.9, 2.82, 2.76, 2.72, 2.68, 2.65, 2.62, 2.6, 2.58 ];
const SHORT = 20; // milliseconds, see doubt()

const UNKNOWN = 'So it is not what the game draws. Look for other work in every frame, for example generateMipmap(), copies from one texture to another, or multisampling of a very large picture.';

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
const average = ( list ) => list.reduce( ( sum, x ) => sum + x, 0 ) / list.length;
const wait = ( ms ) => new Promise( ( resolve ) => nativeOf( 'setTimeout' ).call( globalThis, resolve, ms ) );

/**
 * @param {Object} recorder - What the running recorder knows: `framesSince( time )`, `isOpen( time )`: whether the GPU still has work that is
 * older, `extensions`: prototypes of WebGL extensions with drawing functions, `contextOf( extension )`, `onStop( end )`: calls `end` if the
 * recorder is stopped during the test, `low`: frames that are not longer than this are fast enough, and `part`: how slow the recording was where it was
 * slow, see slowPart().
 * @param {Object} [options]
 * @param {number} [options.rounds=2] - How often the steps are repeated, so that a change in the game does not look like a result. If the times
 * jump too much to tell, there are up to twice as many.
 * @param {number} [options.seconds=0.5] - Length of a step.
 */
export async function testGpu( { framesSince, isOpen, extensions, contextOf, onStop, low, part }, { rounds = 2, seconds = 0.5 } = {} ) {

	const root = globalThis, patches = createPatches(), { replace } = patches;
	const cut = new Map(); // context -> what the game has set there: { on, box, native }
	const feedback = new WeakSet(); // contexts that record vertices. They must get all of them, or the game goes on with wrong data.
	const natives = [ root.WebGLRenderingContext, root.WebGL2RenderingContext ].map( ( type ) => type && { type, ...Object.fromEntries( [ 'enable', 'disable', 'scissor', 'isEnabled', 'getParameter' ].map( ( name ) => [ name, type.prototype[ name ] ] ) ) } );
	let step = 'normal', stopped = false, over = false, hasDrawn = false, kept = 0, recorded = 0; // recorded: draw calls per frame that record vertices and had to stay
	const effects = findEffects(), wishes = [], working = []; // wishes: when the game wanted to draw while nothing was drawn, once per frame. working: how long the page was busy for each of them, per round
	let hasWished = false, covered = [], stuck = '', held = 0, laterMs = null; // covered: those of the effects that nobody sees. stuck: the names of effects that cannot be switched off. held: how often the game had to wait for the GPU without a new picture, per frame. laterMs: how long a picture takes after all steps, see check()

	// Only one pixel may be drawn: the first one of the place that the game draws itself. A pixel outside of it would stay wrong after the test. What the
	// game sets meanwhile is kept for later.

	const narrow = ( gl, { native, on, box: [ x, y, width, height ] } ) => { if ( on ) native.scissor.call( gl, x, y, Math.min( 1, width ), Math.min( 1, height ) ); else native.scissor.call( gl, 0, 0, 1, 1 ); };

	const limit = ( gl ) => {

		if ( step === 'normal' || cut.has( gl ) || gl.isContextLost() ) return;
		const native = natives.find( ( x ) => x && gl instanceof x.type ), own = { native, on: native.isEnabled.call( gl, SCISSOR_TEST ), box: native.getParameter.call( gl, SCISSOR_BOX ) };
		cut.set( gl, own );
		native.enable.call( gl, SCISSOR_TEST );
		narrow( gl, own );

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

	const wish = () => { if ( hasWished === false ) { hasWished = true; wishes.push( { t: performance.now(), end: 0, marked: false } ); } };

	const watchDraws = ( owner ) => {

		for ( const [ functions, less ] of [ [ GL_DRAWS, shorten ], [ GL_MULTI_DRAWS, shortenAll ] ] ) for ( const [ name, places ] of Object.entries( functions ) ) replace( owner, name, ( original ) => function () {

			if ( step === 'normal' ) return original.apply( this, arguments );
			const gl = contextOf( this );
			if ( gl === undefined ) return original.apply( this, arguments );
			limit( gl );
			if ( feedback.has( gl ) ) kept ++;
			if ( feedback.has( gl ) || step === 'noPixels' ) return original.apply( this, arguments );
			if ( step === 'noPicture' ) { wish(); if ( gl !== this ) gl.clear( 0 ); return; } // holdLoops() does not see the functions of extensions. The browser gets neither of them
			if ( step === 'noDraws' && hasDrawn ) return; // one stays: the recorder counts only frames in which something is drawn
			hasDrawn = true;
			return original.apply( this, less( arguments, places ) );

		} );

	};

	for ( const { type } of natives.filter( Boolean ) ) {

		const G = type.prototype;

		for ( const name of [ 'enable', 'disable' ] ) replace( G, name, ( original ) => function ( what ) {

			const own = what === SCISSOR_TEST ? cut.get( this ) : undefined;
			if ( own === undefined ) return original.apply( this, arguments );
			own.on = name === 'enable';
			narrow( this, own );

		} );

		replace( G, 'scissor', ( original ) => function () {

			const own = cut.get( this ), box = Array.from( arguments, ( value ) => value | 0 ).slice( 0, 4 ); // whole numbers, as in the browser
			if ( own === undefined || box.length < 4 || box[ 2 ] < 0 || box[ 3 ] < 0 ) return original.apply( this, arguments ); // a wrong size changes nothing, and the browser reports it
			own.box = box;
			narrow( this, own );

		} );

		replace( G, 'isEnabled', ( original ) => function ( what ) { return what === SCISSOR_TEST && cut.has( this ) ? cut.get( this ).on : original.apply( this, arguments ); } );
		replace( G, 'getParameter', ( original ) => function ( what ) {

			if ( cut.has( this ) && what === SCISSOR_TEST ) return cut.get( this ).on;
			if ( cut.has( this ) && what === SCISSOR_BOX ) return new Int32Array( cut.get( this ).box );
			return original.apply( this, arguments );

		} );

		replace( G, 'beginTransformFeedback', ( original ) => function () { feedback.add( this ); return original.apply( this, arguments ); } );
		replace( G, 'endTransformFeedback', ( original ) => function () { feedback.delete( this ); return original.apply( this, arguments ); } );
		for ( const name of OTHERS ) replace( G, name, ( original ) => function () { if ( step === 'noPicture' ) { wish(); return; } limit( this ); return original.apply( this, arguments ); } );
		watchDraws( G );

	}

	for ( const owner of extensions ) watchDraws( owner );

	const Encoder = root.GPUCommandEncoder?.prototype, Pass = root.GPURenderPassEncoder?.prototype, scissor = Pass?.setScissorRect;

	replace( Encoder, 'beginRenderPass', ( original ) => function () {

		const pass = original.apply( this, arguments );
		if ( step !== 'normal' ) scissor.call( pass, 0, 0, 1, 1 );
		return pass;

	} );
	replace( Pass, 'setScissorRect', ( original ) => function ( x, y, width, height ) { return step === 'normal' || arguments.length < 4 ? original.apply( this, arguments ) : original.call( this, x, y, Math.min( 1, width ), Math.min( 1, height ) ); } );
	for ( const name of [ 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', 'executeBundles' ] ) replace( Pass, name, ( original ) => function () {

		if ( step === 'noDraws' || step === 'noPicture' ) return;
		return original.apply( this, step === 'oneTriangle' && ( name === 'draw' || name === 'drawIndexed' ) ? shorten( arguments, [ 0, 1 ] ) : arguments );

	} );

	// In WebGPU, the canvas shows a new picture as soon as the game asks for its texture. So the game gets another texture of the same kind.

	const devices = new Set(), others = new Map(); // context -> that texture
	let isPossible = true;
	replace( root.GPUDevice?.prototype, 'createCommandEncoder', ( original ) => function () { devices.add( this ); return original.apply( this, arguments ); } );

	replace( root.GPUCanvasContext?.prototype, 'getCurrentTexture', ( original ) => function () {

		if ( step !== 'noPicture' ) return original.apply( this, arguments );
		wish();
		const { width, height } = this.canvas, other = others.get( this );
		if ( other?.width === width && other.height === height ) return other;
		const real = original.apply( this, arguments ), own = this.getConfiguration?.(), device = own?.device ?? ( devices.size === 1 ? [ ...devices ][ 0 ] : undefined );
		if ( device === undefined ) { isPossible = false; return real; }
		if ( other !== undefined ) old.push( other );
		others.set( this, device.createTexture( { size: [ real.width, real.height ], format: real.format, usage: real.usage, viewFormats: own?.viewFormats ?? ( /8unorm$/.test( real.format ) ? [ `${ real.format }-srgb` ] : [] ) } ) );
		return others.get( this );

	} );

	const old = []; // the game may still use them in this frame
	const raf = nativeOf( 'requestAnimationFrame' ), tick = () => { hasDrawn = hasWished = false; if ( over === false ) raf.call( root, tick ); };
	raf.call( root, () => { tick(); try { covered = findCovered( effects ); } catch { /* the page has changed the functions for this */ } } ); // the game has just drawn, because it asked for this frame earlier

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
		nativeOf( 'setTimeout' ).call( root, () => { for ( const texture of [ ...old, ...others.values() ] ) texture.destroy(); }, 2000 );

	};

	onStop( () => { stopped = true; end(); } );

	const until = async ( limit, isDone ) => { const start = performance.now(); while ( stopped === false && performance.now() - start < limit && isDone( performance.now() - start ) === false ) await wait( 20 ); };

	const play = async ( name ) => {

		step = name === 'noEffects' ? 'normal' : name;
		if ( step === 'normal' ) undo();
		const restore = name === 'noEffects' ? switchOff( effects, covered ) : null;
		if ( restore !== null ) stuck = nameEffects( findEffects() );
		const changed = performance.now(), drawn = ( since ) => name === 'noPicture' ? wishes.filter( ( f ) => f.t >= since ) : framesSince( since ).filter( ( f ) => f.drew );

		// A browser holds a game back if the pictures come too fast for the GPU. Without pictures nobody would, and compute shaders or new data could
		// pile up for many seconds.

		const pacing = name === 'noPicture' ? holdLoops( 2, true ) : null;

		try {

			await until( 5000, ( ms ) => ms > 100 && drawn( changed ).length >= 4 && isOpen( changed ) === false ); // the GPU may still work on older frames

			const start = performance.now(), skipped = pacing?.skipped;
			kept = 0;
			await until( 4000, ( ms ) => ms > 1000 * seconds && drawn( start ).length >= ENOUGH );
			const list = drawn( start );
			
			if ( pacing !== null ) {

				held = ( pacing.skipped - skipped ) / Math.max( 1, list.length );
				working.push( framesSince( start ).reduce( ( sum, f ) => sum + f.dt - f.waited - f.idle, 0 ) / Math.max( 1, list.length ) );
				if ( kept > 0 ) isPossible = false; // the browser takes them for a new picture

			} else if ( step !== 'normal' ) recorded = kept / Math.max( 1, list.length );

			await until( 4000, () => list.every( ( f ) => f.marked === false || f.end > 0 ) );
			return list;

		} finally { pacing?.stop(); restore?.(); }

	};

	const steps = { normal: [], noEffects: [], noPixels: [], oneTriangle: [], noDraws: [], noPicture: [] };

	const begun = performance.now(), isLate = () => performance.now() - begun > LONGEST;

	const repeat = async ( names, times = rounds ) => {

		for ( let i = 0; i < times && ( i === 0 || isLate() === false ); i ++ ) for ( const name of names ) {

			const list = await play( name );
			if ( stopped ) throw new Error( 'WhyLag: this recorder has been stopped.' );
			if ( name === 'noPicture' && ( list.length < 3 || isPossible === false ) ) return; // a game may wait for something that it has drawn
			if ( list.length < 3 ) throw new Error( 'WhyLag: hardly anything was drawn during the GPU test. The game has to run and be visible.' );
			steps[ name ].push( list );

		}

	};

	// Without draw calls and without a picture, the game is only tried after all other steps. If it gets fast by itself at that time, this looks like a gain.
	// So the game is drawn normally once more.

	const check = async () => {

		if ( steps.noDraws.length === 0 && steps.noPicture.length === 0 ) return;
		const list = await play( 'normal' );
		if ( stopped ) throw new Error( 'WhyLag: this recorder has been stopped.' );
		laterMs = list.length < 3 ? 0 : pace( list ); // 0: nothing is drawn any more, so it is another scene

	};

	const isLimit = ( list ) => list.length > 0 && list.filter( ( f ) => f.behind ).length > 0.5 * list.length;
	const usually = ( name ) => middle( steps.normal.flat().map( ( f ) => f[ name ] ) );

	// The time from one finished picture to the next. WebGL 1 does not tell when a picture is finished, so there it is the time from one frame
	// to the next, and nobody knows how long the GPU was busy. A busy page hears of a finished picture up to a frame too late. So all pairs of
	// pictures are compared, and the middle value counts.

	const pace = ( list ) => {

		const known = list.every( ( f ) => f.end > 0 ), times = list.map( ( f ) => known ? f.end : f.t );
		return middle( times.flatMap( ( from, i ) => times.slice( i + 1 ).map( ( to, k ) => ( to - from ) / ( k + 1 ) ) ) );

	};

	// While the GPU is the limit, this is also the time it needs for a picture. If not, it worked at some time between the first draw call and the
	// moment the page saw that the picture was finished. The page only knows for certain that it waited for the GPU. The truth is somewhere in
	// between, and the middle keeps the largest possible mistake small.

	const least = ( f ) => Math.min( f.dt, Math.max( f.exact ? f.lag : 0, f.waited, f.busy ) + f.readWait ), most = ( f ) => Math.max( least( f ), Math.min( f.dt, f.end - f.drewAt ) );
	const gpuTime = ( list, busy = ( f ) => ( least( f ) + most( f ) ) / 2 ) => isLimit( list ) ? pace( list ) : average( list.map( busy ) );

	// If the page and the GPU both had nothing to do, the screen or the game itself sets the pace. Then a frame takes as long without the GPU's work.

	const without = ( f ) => { const { gpu, building, idle } = savings( f ); return f.behind === false && idle > NOTICEABLE * f.dt ? f.dt : f.dt - gpu - building; };
	const stillMatters = ( lists ) => { const list = lists.flat(), ms = average( lists.map( pace ) ); return isLimit( list ) || ms - average( list.map( without ) ) > NOTICEABLE * ms; };
	const isKnown = () => steps.oneTriangle.flat().every( ( f ) => f.blind ) === false;

	// The part of the frames in which nothing was busy, at least: a game that limits itself by skipping frames has more free time, because only those
	// that draw are in these lists. And the part in which the page had to wait for whatever it was.

	const free = ( list ) => average( list.map( ( f ) => f.idle ) ) / average( list.map( ( f ) => f.dt ) );
	const waits = ( list ) => average( list.map( ( f ) => { const { gpu, building, idle } = split( f ); return gpu + building + idle; } ) ) / average( list.map( ( f ) => f.dt ) );
	const isSlow = ( lists ) => average( lists.map( pace ) ) > low && waits( lists.flat() ) > NOTICEABLE;
	const explain = () => findStops( Object.keys( steps ).filter( ( name ) => name !== 'noPicture' ).flatMap( ( name ) => steps[ name ].flat() ) ); // the recorder does not know the pictures that were not drawn

	const conclude = () => {

		explain();
		const known = isKnown(), normal = steps.normal.flat(), last = steps.oneTriangle.flat(), three = [ steps.normal, steps.noPixels, steps.oneTriangle ];
		const time = ( lists ) => lists.length > 0 ? average( lists.map( pace ) ) : null;

		const measured = {
			frameMs: time( steps.normal ), withoutEffectsMs: time( steps.noEffects ), withoutPixelsMs: time( steps.noPixels ), oneTriangleMs: time( steps.oneTriangle ), withoutDrawsMs: time( steps.noDraws ), withoutPictureMs: time( steps.noPicture ),
			gpuMs: known ? [ ...three, steps.noDraws ].map( ( lists ) => lists.length > 0 ? average( lists.map( ( list ) => gpuTime( list ) ) ) : 0 ) : null, gpuMostMs: known ? average( steps.normal.map( ( list ) => gpuTime( list, most ) ) ) : null, gpuLeastMs: known ? average( ( steps.noDraws.length > 0 ? steps.noDraws : steps.oneTriangle ).map( ( list ) => gpuTime( list, least ) ) ) : null, withoutGpuMs: known ? average( last.map( without ) ) : null, pageMs: steps.noPicture.length > 0 ? average( working ) : null,
			limited: known && stillMatters( steps.oneTriangle ), limitedWithoutDraws: known && isLimit( steps.noDraws.flat() ), limitedWithoutPicture: held > 0.5,
			gpuShare: known ? 1 - average( normal.map( without ) ) / average( normal.map( ( f ) => f.dt ) ) : waits( normal ), idleShare: free( normal ), idleAfter: free( last ),
			chance: doubt( Object.values( steps ).filter( ( lists ) => lists.length >= steps.normal.length ).map( ( lists ) => lists.map( pace ) ) ), gpuChance: known ? doubt( three.map( ( lists ) => lists.map( ( list ) => gpuTime( list ) ) ) ) : 0, laterMs, recordedMs: part.pictureMs, slowSeconds: part.seconds, low, recorded, effects: nameEffects( effects ), covered: nameEffects( covered ), surelyCovered: covered.length > 0 && covered.every( ( e ) => e.isCertain ), stuck, place: root.document === undefined ? 'worker' : root.parent !== undefined && root.parent !== root ? 'embedded' : null,
			...Object.fromEntries( [ 'draws', 'sealed', 'dispatches', 'vertices', 'bytes' ].map( ( name ) => [ name, usually( name ) ] ) )
		};

		return { ...judge( measured ), measured };

	};

	const names = [ 'normal', ...( effects.length > 0 ? [ 'noEffects' ] : [] ), 'noPixels', 'oneTriangle' ];
	let result;

	try {

		await repeat( names );
		explain();
		if ( usually( 'draws' ) > 0 && ( isKnown() && stillMatters( steps.oneTriangle ) || isSlow( steps.oneTriangle ) ) ) { await repeat( [ 'noDraws' ] ); names.push( 'noDraws' ); }
		explain();

		// Not in WebGL 1: without a picture nobody waits for the GPU, so everything would look fast.

		if ( isKnown() && isSlow( steps.noDraws.length > 0 ? steps.noDraws : steps.oneTriangle ) ) { await repeat( [ 'noPicture' ] ); if ( steps.noPicture.length > 0 ) names.push( 'noPicture' ); }
		await check();
		result = conclude();
		while ( result.unclear && steps.normal.length < 2 * rounds && isLate() === false ) { await repeat( names, 1 ); await check(); result = conclude(); }

	} finally { end(); }

	return result;

}

// How much two times differ, as a logarithm. Noise is a factor and not a number of milliseconds: a step with half the time also jumps half as far. But
// short times always jump by some milliseconds, because of timers and the refreshes of the screen.

const apart = ( longer, shorter ) => Math.log( ( longer + SHORT ) / ( shorter + SHORT ) );

/**
 * By how much two steps may differ by chance, see apart(), from the times of each step in each round. What all steps of a round have in common is a
 * change in the game. The rest is noise, and shows how far the difference between two steps can be off.
 */
export function doubt( steps ) {

	const rounds = Math.min( ...steps.map( ( list ) => list.length ) ), free = ( rounds - 1 ) * ( steps.length - 1 );
	if ( rounds < 2 ) return 0; // nobody knows
	const rows = Array.from( { length: rounds }, ( _, i ) => steps.map( ( list ) => apart( list[ i ], 0 ) ) ), columns = steps.map( ( _, s ) => average( rows.map( ( row ) => row[ s ] ) ) ), all = average( columns );
	const noise = rows.flatMap( ( row ) => { const mean = average( row ); return row.map( ( x, s ) => ( x - columns[ s ] - mean + all ) ** 2 ); } ).reduce( ( sum, x ) => sum + x, 0 ) / free;
	return SURE[ Math.min( SURE.length, free ) - 1 ] * Math.sqrt( 2 * noise / rounds );

}

/**
 * What the times mean. The shares tell how much shorter a frame gets without the HTML effects of the page, without the pixels, without the geometry,
 * without `commands`: everything else the GPU has to do for the draw calls, without `compositing`: what else the browser does to show a new
 * picture, and without `other`: new data and compute shaders. What was not measured is null: the page has no effects, or the game was fast enough
 * by then, or limited by the page itself. `main` is null if nothing of this limits the game, or if the game is fast enough. Whether it is, the recording
 * knows better than this short test: if something was too slow there, the GPU is never called fast enough here.
 *
 * `gpuMs`: how long the GPU was busy normally, without pixels, with one triangle, and without draw calls, `gpuMostMs`: how long at most normally,
 * `gpuLeastMs`: how long at least in the last of these steps, `withoutGpuMs`: what the page or the screen need anyway. All are null if nobody knows.
 * `pageMs`: how long the page was busy in the last step, without a new picture.
 * `limited`: the GPU was still the limit with one triangle, `limitedWithoutDraws`: and without any draw call, `limitedWithoutPicture`: and without a
 * new picture. `gpuShare`: how much shorter the usual frames would be without all of the GPU's work, `idleShare`: for which part of them nothing was
 * busy, `idleAfter`: the same with one triangle. `chance`: a smaller gain may be chance, see doubt(). Then `unclear` is true, and `main` is null.
 * `gpuChance`: the same for gains that are calculated from `gpuMs`.
 *
 * `recordedMs`: how long a picture took where the recording was slow, 0 if nothing was too slow, `slowSeconds`: how long it was like that, 0 if only single
 * pictures took too long. If the game was faster than that during the test, `faster` is true. Then `main` is null and only the text names what the test has
 * found, because it need not be the reason.
 * `laterMs`: how long a picture took after the last step, null if this was not tried.
 *
 * `effects`: the names of the HTML effects, `covered`: of those that nobody sees, probably or `surelyCovered`, `stuck`: of those that cannot be
 * switched off, `place`: 'worker' or 'embedded' if this test does not see all of the page.
 */
export function judge( { frameMs, withoutEffectsMs = null, withoutPixelsMs, oneTriangleMs, withoutDrawsMs = null, withoutPictureMs = null, gpuMs, gpuMostMs = gpuMs?.[ 0 ], gpuLeastMs = gpuMs?.[ withoutDrawsMs === null ? 2 : 3 ], withoutGpuMs, pageMs = withoutPictureMs, limited, limitedWithoutDraws = true, limitedWithoutPicture = true, gpuShare = 1, idleShare = 0, idleAfter = 0, chance = 0, gpuChance = 0, laterMs = null, recordedMs = 0, slowSeconds = 0, low = 0, draws, vertices, bytes, sealed = 0, dispatches = 0, recorded = 0, effects = '', covered = '', surelyCovered = false, stuck = '', place = null } ) {

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' ), ms = ( n ) => n < 10 ? n.toFixed( 1 ) : n.toFixed( 0 ), percent = ( part ) => `${ Math.round( 100 * part ) }%`, share = ( part ) => part === null ? null : frameMs > 0 ? part / frameMs : 0;

	// The gain without effects and without pixels is measured. For the others it has to be calculated, because the page or the screen may take over
	// in between: a frame takes as long as the slower one, and nothing can gain more than the time the GPU works on it.

	const html = withoutEffectsMs === null ? null : Math.max( 0, frameMs - withoutEffectsMs ), pixels = Math.max( 0, frameMs - withoutPixelsMs ), measured = Math.max( 0, Math.min( frameMs, withoutPixelsMs ) - oneTriangleMs );
	const gain = ( ms ) => Math.max( 0, Math.min( ms, frameMs - Math.max( withoutGpuMs, gpuMs[ 0 ] - ms ) ) );
	const most = withoutDrawsMs === null ? Infinity : Math.max( 0, frameMs - withoutDrawsMs ); // everything that belongs to the draw calls
	const geometry = gpuMs === null ? measured : Math.max( measured, Math.min( most, gain( gpuMs[ 1 ] - gpuMs[ 2 ] ) ) );

	// If the GPU was not the limit in the last step, its time there is only an upper bound. But then the rest cannot gain the most: with
	// frame = geometry + rest and rest < page, geometry gains frame - page, and the rest gains frame - max( page, geometry ).

	// The same goes for the step without any draw call: if the GPU was not the limit there, then the draw calls gain at least as much as the others.

	const known = withoutDrawsMs !== null && gpuMs !== null, seen = withoutDrawsMs === null ? 0 : Math.max( 0, Math.min( frameMs, withoutPixelsMs, oneTriangleMs ) - withoutDrawsMs );
	const drawing = gpuMs === null ? seen : Math.max( seen, Math.min( most, gain( gpuMs[ 2 ] - ( known ? gpuMs[ 3 ] : Math.min( html, gpuMs[ 2 ] ) ) ) ) );
	const left = limited || withoutDrawsMs !== null ? drawing : Math.min( drawing, Math.max( pixels, geometry ) );

	// The vertices of render bundles and indirect draws cannot be left out. And without any draw call the test has not seen what was drawn.

	const unsure = share( left ) >= NOTICEABLE && ( sealed > 0.1 * draws || draws === 0 );

	// A few draw calls with one triangle each take no time. So if that step was not played, what is left is something else.

	const few = withoutDrawsMs === null && unsure === false && left > DRAW_MS * draws, rest = few ? DRAW_MS * draws : left;

	// Work for the GPU that belongs neither to the draw calls nor to the picture, such as new data. If the GPU was not the limit in the last step any more,
	// nobody saw how long it takes: no time at all if the recorder knows of none, or else about half of the frame. HTML effects that change by themselves
	// go on without a new picture. But the step without effects still did all of this work, so it takes no longer than a frame there.

	const hasWork = recorded > 0.5 || dispatches > 0 || bytes >= MIB;
	const extra = withoutPictureMs === null ? null : Math.min( withoutEffectsMs ?? Infinity, limitedWithoutPicture ? withoutPictureMs : hasWork ? withoutPictureMs / 2 : 0 );
	const all = few ? left - rest : known === false ? null : limitedWithoutDraws ? gain( gpuMs[ 3 ] ) : Math.min( gain( gpuMs[ 3 ] ), Math.max( geometry, drawing ) );

	// What the browser needs to show a picture. The GPU is busy with that as well, but the game cannot always see it. Without it, a frame takes as long
	// as the slower one again: the page, or what the GPU has to do for the game. Here the longest it may have taken counts. The HTML effects stay.

	const compositing = extra === null || gpuMs === null ? null : Math.max( 0, frameMs - Math.max( withoutPictureMs, pageMs + html, gpuMostMs - Math.max( 0, gpuLeastMs - extra - html ) ) );
	const other = all === null ? null : few ? all : extra === null ? Math.max( 0, all - Math.max( 0, html - Math.max( 0, withoutDrawsMs - gpuMs[ 3 ] ) ) ) : Math.min( all, gain( extra ) );

	const gains = { effects: html, pixels, geometry: unsure ? null : geometry, commands: unsure ? null : rest, compositing, other };
	const shares = Object.fromEntries( Object.entries( gains ).map( ( [ name, gain ] ) => [ name, share( gain ) ] ) );
	const faster = frameMs < ALIKE * recordedMs, isFine = frameMs <= low && ( faster || ! ( recordedMs > 0 ) );
	const largest = Math.max( geometry, rest, ...Object.values( gains ) ), hasGain = isFine === false && share( largest ) >= NOTICEABLE;

	// What only the last steps have found does not count if the game was as fast as they are afterwards, see check().

	const hasChanged = laterMs !== null && largest > Math.max( html, pixels, measured ) && laterMs - ( frameMs - largest ) < NOTICEABLE * laterMs;
	const unclear = hasGain && ( hasChanged || apart( frameMs, frameMs - largest ) < Math.max( chance, largest === html || largest === pixels ? 0 : gpuChance ) );
	const found = hasGain === false || unclear ? null
		: unsure && Math.max( html, compositing, other ) <= Math.max( pixels, rest ) ? ( pixels >= rest ? 'pixels' : 'geometry or commands' )
			: Object.keys( shares ).reduce( ( a, b ) => shares[ b ] > shares[ a ] ? b : a );

	const work = [ recorded > 0.5 && `${ count( recorded ) } draw calls that record vertices (transform feedback)`, dispatches > 0 && `${ count( dispatches ) } calls of compute shaders`, bytes >= MIB && `${ ( bytes / MIB ).toFixed( 1 ) } MiB of new data` ].filter( Boolean ), others = [ `${ count( draws ) } draw calls`, ...other === null ? work : [] ];
	const unseen = stuck !== '' ? `These HTML effects could not be switched off for the test, so try it without them: ${ stuck }. `
		: place === 'worker' ? 'A worker cannot see the HTML effects of the page, such as backdrop-filter, so look for them first. '
			: place === 'embedded' ? 'This test cannot see the HTML effects of the page around the game, such as backdrop-filter, so look for them first. ' : '';
	const still = `Even ${ withoutDrawsMs === null ? 'with one triangle per draw call' : `without ${ recorded > 0.5 ? 'the other draw calls' : 'any draw call' }` }, a picture takes ${ ms( withoutDrawsMs ?? oneTriangleMs ) } ms`;
	const hiding = covered === '' ? '' : ` ${ covered === effects ? 'They' : 'Some' } are ${ surelyCovered ? '' : 'probably ' }covered by other elements, so nobody sees them. Hide ${ covered === effects ? 'them' : 'these' } with visibility: hidden while they are covered: ${ covered }.`;
	const advice = {
		effects: `The HTML effects of the page cost the most: without them, a picture takes ${ ms( withoutEffectsMs ?? 0 ) } ms. The browser has to draw them again for every new picture of the game.${ covered !== '' && covered === effects ? '' : ` Remove them, or make them much smaller: ${ effects }.` }${ hiding }`,
		pixels: 'The pixels cost the most: lower the render scale, switch off multisampling, or make full-screen effects, shadows and transparent layers cheaper.',
		geometry: `The geometry costs the most, ${ count( vertices ) } vertices per frame: use simpler models (levels of detail) and do not draw what nobody sees.`,
		commands: `Fewer pixels or simpler models would hardly help. What is left: ${ others.join( ' and ' ) } per frame. ${ dispatches > 0 && other === null ? 'Make the compute shaders cheaper, merge' : 'Merge' } objects that share a material, or use instancing.`,
		compositing: `${ still }, but only ${ ms( withoutPictureMs ?? 0 ) } ms if the browser gets no new picture to show. So the browser itself needs most of the time, to put the picture on the page. ${ unseen }Make the canvas smaller and switch off multisampling.`,
		other: `${ few ? `Even with one triangle per draw call, the GPU works for ${ ms( gpuMs[ 2 ] ) } ms on a picture, and ${ count( draws ) } draw calls cannot take that long.` : `${ still }.` } ${ work.length === 0 ? UNKNOWN : `What is left: ${ work.join( ' and ' ) } per frame.` } ${ [ dispatches > 0 && 'Make the compute shaders cheaper.', bytes >= MUCH_DATA && 'Upload less: smaller textures, only what has changed, and not in every frame.' ].filter( Boolean ).join( ' ' ) }`.trim(),
		'geometry or commands': `Fewer pixels would hardly help. The test cannot tell geometry and draw calls apart in this game, because of render bundles, indirect draws or calls it has not seen: ${ [ `${ count( vertices ) } vertices`, ...others ].join( ' and ' ) } per frame.`
	};

	const reason = `${ withoutPictureMs === null ? '' : 'It was not faster without a new picture either. ' }Look for a frame limit in the code, in the browser or of the screen.`;
	const free = gpuMs !== null && idleShare >= NOTICEABLE ? ` For at least ${ percent( idleShare ) } of the time neither the page nor the GPU had anything to do for the game. ${ reason }` : '';
	const nothing = isFine ? `This game runs at ${ count( 1000 / frameMs ) } pictures per second, so the GPU is fast enough.`
		: unclear ? 'The times change so much from one round to the next that this test cannot tell. Either the game does very different things at the moment, or something else keeps the graphics chip busy, for example another page or another program. Try it again in a quiet scene.'
			: gpuShare < NOTICEABLE ? `So the GPU is not what limits this game right now.${ free }`
				: gpuMs === null ? `None of these alone makes a noticeable difference. ${ work.length > 0 ? `WebGL 1 does not tell whether it is the ${ work.join( ' and ' ) } per frame, or something other than the GPU.` : 'It is something else, and WebGL 1 does not tell whether the GPU is busy with it.' }`
					: `None of these alone makes a noticeable difference.${ free }`;

	// What is the limit when that has been solved?

	const next = found === null || found === 'effects' || found === 'compositing' ? '' : share( html ) >= NOTICEABLE ? ` The HTML effects of the page cost ${ ms( html ) } ms as well${ covered !== '' && covered === effects ? '.' : `: ${ effects }.` }${ hiding }`
		: gpuMs !== null && limited === false && oneTriangleMs > 20 ? ` After that, something other than the GPU is the limit, at ${ ms( oneTriangleMs ) } ms${ idleAfter >= NOTICEABLE ? `, and for at least ${ percent( idleAfter ) } of that time neither the page nor the GPU has anything to do for the game. ${ reason }` : '.' }` : '';
	const less = `${ withoutEffectsMs === null ? '' : `${ ms( withoutEffectsMs ) } ms without HTML effects, ` }${ ms( withoutPixelsMs ) } ms without pixels, and ${ ms( oneTriangleMs ) } ms with only one triangle per draw call.`;
	const answer = found === null ? '' : `${ advice[ found ] }${ next }`;

	// In a faster scene, something else can cost the most. So nobody may take what was found there for the reason.

	const elsewhere = () => `${ slowSeconds > 0 ? `the game was faster during the test than in the recording. A picture took ${ ms( frameMs ) } ms, and ${ ms( recordedMs ) } ms where it was slow. So the test does not show what made it slow there. Try it again while it is slow.`
		: `a picture took ${ ms( frameMs ) } ms, and the slow ones of the recording took ${ ms( recordedMs ) } ms. There are too few of them for this test, so it does not show what made them slow.` }${ answer && ` In the faster scene, a picture takes ${ less } ${ answer }` }`;
	const text = `GPU test: ${ faster ? elsewhere() : `a picture takes ${ ms( frameMs ) } ms, ${ less } ${ answer || nothing }` }`, main = faster ? null : found;

	return { frameMs, withoutEffectsMs, withoutPixelsMs, oneTriangleMs, withoutDrawsMs, withoutPictureMs, main, unclear, faster, shares, text };

}

/** The same result next to another part of the recording. A test from a menu must not say that the GPU is fast enough for a level that was slow later. */
export function adapt( result, { pictureMs, seconds } ) {

	if ( pictureMs === 0 ) return result; // nothing in this part says anything else
	const measured = { ...result.measured, recordedMs: pictureMs, slowSeconds: seconds }, other = judge( measured );
	return other.text === result.text ? result : { ...other, measured };

}
