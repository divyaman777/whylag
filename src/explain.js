/**
 * Turns recorded frames into an answer. No browser functions are used here.
 *
 * The rule behind it: every millisecond of a frame belongs to exactly one part, and the parts add up to the whole frame. What the page
 * did is timed. While it does nothing, a light timer looks whether the GPU still has unfinished work ("gpu", or "building" if new
 * shaders were among it) or not ("idle"). Time in which this timer could not run is left over: something else kept the page busy ("outside").
 *
 * A cause is meant to answer: how much faster would the frame be without it? Therefore waiting for an answer from the GPU is divided, see
 * split().
 */

export const CAUSES = {
	shader: [ 'The page waited for shaders', 'Build shaders before play. In WebGL, do not use a program or ask for LINK_STATUS, uniforms or attributes right after linkProgram: wait with KHR_parallel_shader_compile, or with a fenceSync where it is missing.' ],
	building: [ 'The browser was building shaders', 'Build all shaders behind the loading screen, or use fewer different ones.' ],
	pipeline: [ 'The page waited while creating WebGPU pipelines', 'Use createRenderPipelineAsync / createComputePipelineAsync, before play.' ],
	read: [ 'The page waited for an answer from the GPU', 'Avoid readPixels, getError, finish and getBufferSubData during play. Read through a pixel buffer and a fence.' ],
	upload: [ 'Copying data to the GPU', 'Upload less per frame: spread loading over frames, compress textures, update only what changed.' ],
	script: [ 'The page\'s own JavaScript', 'Record a CPU profile: game logic, scene updates, many separate objects or shader text generation take too long.' ],
	gpu: [ 'The GPU could not keep up', 'Draw fewer pixels (render scale, multisampling, effects), less geometry or fewer draw calls. testGpu() measures which of them matters.' ],
	idle: [ 'Nothing was busy: the page and the GPU waited for the next picture', 'The browser, the screen or the game itself limits the frame rate: battery saver, a slow screen, a frame limit in the code. If the page needs only slightly more time than one refresh of the screen, a small saving is enough.' ],
	outside: [ 'The page was busy outside its frame function', 'Look at timers, events, loading, decoding, garbage collection and page layout, or at other programs on the computer.' ]
};

const MUCH_DATA = 4 * 1048576, BIG_READ = 1048576; // bytes in one frame
const add = ( list, value ) => list.reduce( ( sum, x ) => sum + value( x ), 0 );
const middle = ( list ) => list.sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];

/** Splits the time of one frame. The parts are never negative and add up to `f.dt`. */
export function split( f ) {

	const parts = { shader: f.shader, building: 0, pipeline: f.pipeline, read: f.read, upload: f.upload, script: Math.max( 0, f.callback - f.inside ), gpu: 0, idle: 0, outside: 0 };
	const timed = add( Object.values( parts ), ( ms ) => ms ), working = f.building ? 'building' : 'gpu';

	// Clocks are not exact, some browsers count whole milliseconds. So the parts can add up to slightly more than the frame.

	if ( timed > f.dt ) for ( const cause of Object.keys( parts ) ) parts[ cause ] *= f.dt / timed;

	let left = Math.max( 0, f.dt - timed );
	const take = ( ms ) => { const taken = Math.min( left, ms ); left -= taken; return taken; };

	parts[ working ] = take( f.waited );
	parts.idle = take( f.idle );
	parts.outside = left;

	// A small read takes no time itself, it waits until the GPU has caught up. Without it, the page and the GPU would work side by side, and
	// the frame would take as long as the slower of the two. Only what that saves is the fault of the read. The rest is the GPU's own time.

	if ( f.readBytes < BIG_READ ) {

		const fault = Math.min( parts.read, f.dt - parts.read );
		parts[ working ] += parts.read - fault;
		parts.read = fault;

	}

	return parts;

}

/** The causes of these frames, the largest first. */
function explain( frames ) {

	const lost = {}, total = add( frames, ( f ) => f.dt );
	for ( const cause of Object.keys( CAUSES ) ) lost[ cause ] = { ms: 0, frames: 0, builds: 0, data: 0, blind: 0 };

	for ( const f of frames ) {

		const parts = Object.entries( split( f ) );

		for ( const [ cause, ms ] of parts ) {

			const x = lost[ cause ];
			x.ms += ms;
			if ( f.builds > 0 ) x.builds += ms;
			if ( f.bytes >= MUCH_DATA ) x.data += ms;
			if ( f.blind ) x.blind += ms;

		}

		lost[ parts.reduce( ( a, b ) => b[ 1 ] > a[ 1 ] ? b : a )[ 0 ] ].frames ++;

	}

	// What else happened in the same frames. This is where to look first.

	const hint = ( cause, x ) => {

		const percent = ( ms ) => `${ Math.round( 100 * ms / x.ms ) }% of this was in frames that also`;
		if ( cause === 'script' && x.builds >= 0.5 * x.ms ) return `${ percent( x.builds ) } built shaders. Look at the shader generation first.`;
		if ( cause === 'gpu' && x.data >= 0.5 * x.ms ) return `${ percent( x.data ) } sent 4 MiB or more to the GPU. Look at the uploads first.`;
		if ( cause === 'idle' && x.blind >= 0.5 * x.ms ) return 'The page was idle, but WebGL 1 does not show whether the GPU was busy. testGpu() finds out.';
		return '';

	};

	return Object.entries( lost ).filter( ( [ , x ] ) => x.ms > 0 ).sort( ( a, b ) => b[ 1 ].ms - a[ 1 ].ms )
		.map( ( [ cause, x ] ) => ( { cause, share: x.ms / total, ms: Math.round( x.ms ), frames: x.frames, what: CAUSES[ cause ][ 0 ], fix: CAUSES[ cause ][ 1 ], hint: hint( cause, x ) } ) );

}

/** @return {Object} What the recording says, in numbers. */
export function summarize( frames, slow, low ) {

	const times = frames.map( ( f ) => f.dt ), total = add( times, ( ms ) => ms );
	const slowFrames = frames.filter( ( f ) => f.dt > slow ), others = frames.filter( ( f ) => f.dt <= slow ), drawn = frames.filter( ( f ) => f.drew );
	const slowMs = add( slowFrames, ( f ) => f.dt ), otherFrameMs = others.length > 0 ? add( others, ( f ) => f.dt ) / others.length : 0;
	const causes = explain( slowFrames ), otherCauses = otherFrameMs > low ? explain( others ) : [];
	const lags = frames.map( ( f ) => f.lag ).filter( ( ms ) => ms !== null );

	// A few stutters must not hide that all other frames are too slow.

	const steady = otherCauses.length > 0 && slowMs < 0.1 * total;

	return {
		main: ( steady ? otherCauses : causes )[ 0 ]?.cause ?? otherCauses[ 0 ]?.cause ?? null, steady,
		seconds: total / 1000, frames: frames.length, drawnFrames: drawn.length, fps: total > 0 ? 1000 * frames.length / total : 0,
		usualFrameMs: middle( times ) ?? 0, longestFrameMs: times.reduce( ( a, b ) => Math.max( a, b ), 0 ),
		slowFrames: slowFrames.length, slowMs: Math.round( slowMs ), causes, otherFrameMs, otherCauses,
		framesWithBuilds: frames.filter( ( f ) => f.builds > 0 ).length, mostUploadedMiB: frames.reduce( ( most, f ) => Math.max( most, f.bytes ), 0 ) / 1048576,
		drawCalls: middle( drawn.map( ( f ) => f.draws ) ) ?? 0, vertices: middle( drawn.map( ( f ) => f.vertices ) ) ?? 0,
		drawnOutside: drawn.filter( ( f ) => f.strays > 0 ).length, gpuLagMs: middle( lags ) ?? null, gpuMeasured: lags.length > 0
	};

}

/** @return {string} The same in plain words. */
export function describe( r, slow ) {

	if ( r.frames === 0 ) return 'Nothing recorded yet.';

	const count = ( n ) => Math.round( n ).toLocaleString( 'en-US' );
	const lines = [ `${ r.fps.toFixed( 1 ) } frames per second over ${ r.seconds.toFixed( 1 ) } s. ${ r.slowFrames } of ${ r.frames } frames took longer than ${ slow } ms, the longest ${ Math.round( r.longestFrameMs ) } ms.` ];
	const list = ( causes, of ) => {

		for ( const c of causes ) if ( c.share >= 0.05 ) lines.push( `${ String( Math.round( 100 * c.share ) ).padStart( 3 ) }% of ${ of }: ${ c.what }. ${ c.hint || c.fix }` );

	};

	if ( /swiftshader|llvmpipe|softpipe|software|basic render/i.test( r.gpu ) ) lines.push( `The browser draws without a graphics chip (${ r.gpu }). Everything is slow then: check the browser's hardware acceleration and the graphics driver.` );
	if ( r.drawnFrames === 0 ) lines.push( 'No drawing was seen. A game that draws in a worker or inside another frame of the page has to be checked there.' );
	else if ( r.drawnFrames < 0.9 * r.frames ) lines.push( `Only ${ r.drawnFrames } of these frames drew something.` );
	if ( r.drawnFrames > 0 && r.drawnOutside > 0.5 * r.drawnFrames ) lines.push( 'The game draws outside the frame functions this tool can see: it uses a timer, or it was started before this tool. Its own JavaScript is then listed as "outside".' );

	if ( r.steady === false ) list( r.causes, 'the slow time' );
	if ( r.otherCauses.length > 0 ) lines.push( `${ r.steady === false ? 'Even without these, it would run at only' : r.slowFrames > 0 ? 'The main problem is not the few slow frames. Without them it would still run at only' : 'It runs steadily, but only at' } ${ ( 1000 / r.otherFrameMs ).toFixed( 0 ) } frames per second.` );
	list( r.otherCauses, 'the usual frame time' );
	if ( r.steady ) list( r.causes, 'the few slow frames' );
	if ( r.gpuTest !== null ) lines.push( r.gpuTest.text );

	lines.push( `Usual frame: ${ count( r.drawCalls ) } draw calls, ${ count( r.vertices ) } vertices. Most data in one frame: ${ r.mostUploadedMiB.toFixed( 1 ) } MiB. Shaders built: ${ r.shadersBuilt }${ r.shadersBuiltTwice > 0 ? `, ${ r.shadersBuiltTwice } of them with a text that had been built before` : '' }.` );
	return lines.join( '\n' );

}
