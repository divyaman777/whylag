// What the test pages have in common. They run in a browser that test/run.mjs opens, and report to it with `finish()`.

export const query = new URLSearchParams( location.search );
export const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );
export const busy = ( ms ) => { const t = performance.now(); while ( performance.now() - t < ms ); };
export const middle = ( list ) => [ ...list ].sort( ( a, b ) => a - b )[ Math.floor( list.length / 2 ) ];
export const average = ( list ) => list.reduce( ( a, b ) => a + b, 0 ) / list.length;

/** Calls `frame` for some time like a game loop, and gives the length of each frame in milliseconds. */
export const play = ( ms, frame ) => new Promise( ( resolve ) => {

	const times = [];
	let i = 0, start = 0, last = 0;

	const loop = ( t ) => {

		if ( start === 0 ) start = t; else times.push( t - last );
		last = t;
		if ( t - start > ms ) return resolve( times );
		const result = frame( i ++ );
		requestAnimationFrame( loop );
		return result;

	};

	requestAnimationFrame( loop );

} );

/** Raises a load until a frame takes about `target` milliseconds on this computer. `frame( load )` draws one frame. */
export const calibrate = async ( frame, load, target, most ) => {

	const measure = async ( n ) => { await play( 120, () => frame( n ) ); return average( ( await play( 350, () => frame( n ) ) ).slice( 1 ) ); };

	while ( load < most && await measure( load ) < 0.8 * target ) load = Math.min( most, Math.ceil( load * 1.5 ) );

	for ( let i = 0; i < 6; i ++ ) { // the first guess is rough

		const ms = await measure( load );
		if ( Math.abs( ms - target ) < 0.1 * target ) break;
		load = Math.min( most, Math.max( 1, Math.round( load * target / ms ) ) );

	}

	await wait( 300 );
	return load;

};

/**
 * The same for WebGPU. There a browser may go on at full speed while the pictures pile up, so frame times say nothing, and raising the load
 * by them could block the whole computer. So at most two frames are under way. A single one would not do: a GPU with pauses runs slower.
 */
export const calibrateQueue = async ( queue, frame, load, target, most ) => {

	const awake = setInterval( () => queue.submit( [] ), 4 ); // see finished()

	const measure = async ( n ) => {

		let before = null, start = 0;

		for ( let i = 0; i < 12; i ++ ) {

			await new Promise( ( resolve ) => requestAnimationFrame( resolve ) );
			frame( n );
			const done = queue.onSubmittedWorkDone();
			await before;
			before = done;
			if ( i === 3 ) start = performance.now();

		}

		return ( performance.now() - start ) / 8;

	};

	let ms = await measure( load );
	while ( load < most && ms < 0.8 * target ) { load = Math.min( most, Math.ceil( load * Math.min( 4, Math.max( 1.2, target / Math.max( ms, 1 ) ) ) ) ); ms = await measure( load ); }
	clearInterval( awake );
	return Math.max( 1, Math.min( most, Math.round( load * target / ms ) ) );

};

/** Waits until the GPU has finished. Firefox before version 164 tells it only with the next submit(). */
export const finished = async ( queue ) => {

	let done = false;
	queue.onSubmittedWorkDone().then( () => { done = true; }, () => { done = true; } );
	while ( done === false ) { await new Promise( ( resolve ) => requestAnimationFrame( resolve ) ); queue.submit( [] ); }

};

/**
 * How much shorter the slow frames of a game really are without something. `times` are its frames, `without` those of the same game without it. If
 * some frames are slow there as well, as many of them stay slow in the same time. The others become usual ones. `events`: how often something else
 * happened in the game that makes a frame longer. These frames are the longest ones there.
 */
export const gainWithout = ( times, without, slow, events = 0 ) => {

	const sum = ( list ) => list.reduce( ( a, b ) => a + b, 0 ), now = times.filter( ( ms ) => ms > slow ), sorted = [ ...without ].sort( ( a, b ) => b - a ), same = sum( without ) / sum( times );
	if ( now.length === 0 ) return 0;
	const special = Math.min( without.length, Math.max( Math.round( events * same ), without.filter( ( ms ) => ms > slow ).length ) );
	const stay = special === without.length ? now.length : Math.min( now.length, special / same );
	return 1 - ( ( stay > 0 ? stay * average( sorted.slice( 0, special ) ) : 0 ) + ( stay < now.length ? ( now.length - stay ) * average( sorted.slice( special ) ) : 0 ) ) / sum( now );

};

/** How many milliseconds shorter an average frame would be without each cause, as diagnose() says. */
export const saidBy = ( r ) => {

	const said = {};
	for ( const [ causes, whole ] of [ [ r.causes, r.slowMs ], [ r.otherCauses, 1000 * r.seconds - r.slowMs ] ] ) for ( const x of causes ) said[ x.cause ] = ( said[ x.cause ] || 0 ) + x.share * whole / r.frames;
	return said;

};

export const createProgram = ( gl, vertex, fragment ) => {

	const program = gl.createProgram();

	for ( const [ type, text ] of [ [ gl.VERTEX_SHADER, vertex ], [ gl.FRAGMENT_SHADER, 'precision highp float;\nout vec4 color;\n' + fragment ] ] ) {

		const shader = gl.createShader( type );
		gl.shaderSource( shader, '#version 300 es\n' + text );
		gl.compileShader( shader );
		gl.attachShader( program, shader );

	}

	gl.linkProgram( program );
	return program;

};

export const FULL_SCREEN = 'void main() { gl_Position = vec4( vec2( gl_VertexID & 1, gl_VertexID >> 1 ) * 4.0 - 1.0, 0.0, 1.0 ); }';

let seed = Math.random();

/** The body of a shader that no browser and no driver has seen before, and that takes a while to build. */
export const newShader = ( type, position ) => {

	seed += 0.37;
	let text = `${ type } v = ${ position } * 0.01;\n`;
	for ( let i = 0; i < 260; i ++ ) text += `v = v.yzwx * ${ ( 1 + ( seed * i ) % 1 ).toFixed( 5 ) } + sin( v * ${ ( seed + i * 0.01 ).toFixed( 5 ) } ) + cos( v.zxyw + ${ ( i * 0.013 ).toFixed( 4 ) } );\n`;
	return text;

};

let sent = false;

/** Sends the result to test/run.mjs, which answers with the next page. `out` is a list of { name, ok, top, share }. */
export const finish = async ( result ) => {

	if ( sent ) return;
	sent = true;
	const browser = navigator.userAgent.match( /(Firefox|Edg|Chrome)\/[\d.]+/ )?.[ 0 ] || navigator.userAgent.match( /Version\/[\d.]+ Safari/ )?.[ 0 ] || 'unknown browser';
	const answer = await fetch( '/result', { method: 'POST', body: JSON.stringify( { tag: query.get( 'tag' ), page: location.pathname, ua: browser, visible: document.visibilityState, screenMs, ...result } ) } );
	const next = await answer.text();
	if ( next !== '' ) location.href = next; else document.title = 'done';

};

/** For a page that this browser cannot run. */
export const skip = async ( why ) => { await finish( { skipped: why, out: [] } ); await new Promise( () => {} ); };

// A mistake in a page must not look like a page that takes long.

addEventListener( 'error', ( event ) => finish( { error: String( event.error?.stack || event.message ) } ) );
addEventListener( 'unhandledrejection', ( event ) => finish( { error: String( event.reason?.stack || event.reason ) } ) );

/** How long the screen shows a picture. No frame can be shorter. */
export let screenMs = 0;
export const measureScreen = async ( frame ) => { await play( 300, frame ); return screenMs = middle( await play( 500, frame ) ); };
