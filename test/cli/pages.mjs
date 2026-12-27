// A small server with difficult pages for the tests. Only this computer can reach it.
import http from 'node:http';

const draw = `const gl = canvas.getContext( 'webgl2' ) || canvas.getContext( 'webgl' ), program = gl.createProgram();
	for ( const [ type, text ] of [ [ gl.VERTEX_SHADER, 'void main() { gl_Position = vec4( 0, 0, 0, 1 ); gl_PointSize = 9.0; }' ], [ gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4( 1 ); }' ] ] ) { const s = gl.createShader( type ); gl.shaderSource( s, text ); gl.compileShader( s ); gl.attachShader( program, s ); }
	gl.linkProgram( program ); gl.useProgram( program );
	const frame = () => { gl.clear( gl.COLOR_BUFFER_BIT ); gl.drawArrays( gl.POINTS, 0, 1 ); requestAnimationFrame( frame ); }; requestAnimationFrame( frame );`;
const page = ( code, body = '<canvas id="c"></canvas>' ) => `<!doctype html><meta charset="utf-8"><title>test</title>${ body }<script>${ code }</script>`;
const game = ( code = '' ) => page( `const canvas = document.getElementById( 'c' ); ${ draw } ${ code }` );

// A game whose recorder always says these words. What it really says depends on the speed of the computer, and test/run.mjs checks that. These pages
// are for what the command does next.

const says = ( words, code = '' ) => game( `const { scope } = __stutterscope; scope.text = () => '${ words }'; ${ code }` );

// The inside of a function that takes a known time

const work = ( ms ) => `const end = performance.now() + ${ ms }; let x = 0; while ( performance.now() < end ) for ( let i = 0; i < 1000; i ++ ) x = Math.sin( x + i ); return x;`;
const slow = `function findPaths() { ${ work( 45 ) } } function sortObjects() { ${ work( 20 ) } } ${ draw.replace( 'const frame = () => {', 'const frame = () => { findPaths(); sortObjects();' ) }`;
const toWorker = ( file ) => page( `const canvas = document.getElementById( 'c' ).transferControlToOffscreen(); new Worker( '${ file }' ).postMessage( canvas, [ canvas ] );` );

const files = {
	'/game': game(),
	'/large': game( 'canvas.width = innerWidth; canvas.height = innerHeight;' ),
	'/nothing': page( '' ),
	'/reload': game( "if ( ! sessionStorage.again ) setTimeout( () => { sessionStorage.again = 1; location.reload(); }, 1200 );" ),
	'/away': page( "setTimeout( () => { location = '/game'; }, 300 );" ),
	'/alert': game( "setTimeout( () => alert( 'Do you want to play?' ), 300 );" ),
	'/leave': game( "addEventListener( 'beforeunload', ( e ) => e.preventDefault() );" ),
	'/loop': game( 'setTimeout( () => { for ( ; ; ); }, 700 );' ),
	'/popup': page( "open( '/game' );" ),
	'/written': page( `const w = open(); w.document.write( ${ JSON.stringify( game() ).replaceAll( '</script>', '<\\/script>' ) } ); w.document.close();` ),
	'/frame': page( '', '<iframe src="/game"></iframe>' ),
	'/two': page( '', '<iframe src="/game?first"></iframe><iframe src="/game?second"></iframe>' ),
	'/worker': toWorker( '/worker.js' ),
	'/worker.js': `onmessage = ( { data: canvas } ) => { ${ slow } };`,
	'/script': page( `const canvas = document.getElementById( 'c' ); ${ slow }` ),
	'/timer': game( `WebAssembly.instantiateStreaming( fetch( '/level.wasm' ) ).then( ( { instance: { exports: { readLevel } } } ) => {
		setInterval( () => { const end = performance.now() + 120; while ( performance.now() < end ) readLevel( 100000 ); }, 300 ); } );` ),
	'/gpu': says( 'The GPU could not keep up. testGpu() measures why.' ),
	'/gpu-fails': says( 'testGpu() finds out.', "scope.testGpu = () => Promise.reject( new Error( 'stutterscope: not today.' ) );" ),
	'/gpu-hangs': says( 'testGpu() finds out.', 'scope.testGpu = () => new Promise( () => {} );' ),
	'/webgpu': page( `( async () => {
		const adapter = await navigator.gpu?.requestAdapter(), device = await adapter?.requestDevice(), context = document.getElementById( 'c' ).getContext( 'webgpu' );
		if ( ! device ) return;
		let isLost = false; device.lost.then( () => { isLost = true; } ); // submit() goes on without an error then, but nothing is drawn any more
		context.configure( { device, format: navigator.gpu.getPreferredCanvasFormat() } );
		const frame = () => {
			if ( isLost ) return;
			const encoder = device.createCommandEncoder();
			encoder.beginRenderPass( { colorAttachments: [ { view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [ 0, 1, 0, 1 ] } ] } ).end();
			device.queue.submit( [ encoder.finish() ] ); requestAnimationFrame( frame );
		}; requestAnimationFrame( frame );
	} )();` ),
	'/no-webgl': page( "HTMLCanvasElement.prototype.getContext = () => null; Object.defineProperty( navigator, 'gpu', { value: undefined } );" ),
	'/evil': game( "WebGLRenderingContext.prototype.getParameter = WebGL2RenderingContext.prototype.getParameter = () => 'evil \\x1b[31m\\x9b31m\\x07 name';" ),
	'/own': game( "window.stutterscope = 'mine'; window.stutterscopeOptions = 'mine'; setTimeout( () => { document.title = stutterscope + stutterscopeOptions; }, 500 );" )
};

// ( func $readLevel ( export "readLevel" ) ( param i32 ) loop local.get 0 i32.const 1 i32.sub local.tee 0 br_if 0 end ), with its name

const wasm = Buffer.from( '0061736d0100000001050160017f0003020100070d0109726561644c6576656c00000a10010e000340200041016b22000d000b0b0013046e616d65010c010009726561644c6576656c', 'hex' );

const special = {
	'/level.wasm': ( q, r ) => r.writeHead( 200, { 'content-type': 'application/wasm' } ).end( wasm ),
	'/redirect': ( q, r ) => r.writeHead( 302, { location: '/game' } ).end(),
	'/circle': ( q, r ) => r.writeHead( 302, { location: '/circle' } ).end(),
	'/file-to-save': ( q, r ) => r.writeHead( 200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="a.zip"' } ).end( 'x' ),
	'/empty': ( q, r ) => r.writeHead( 204 ).end(),
	'/hang-up': ( q, r ) => r.destroy(),
	'/never': () => {},
	'/slow': ( q, r ) => setTimeout( () => r.writeHead( 200, { 'content-type': 'text/html' } ).end( game() ), 3000 ),
	'/game-with-404': ( q, r ) => r.writeHead( 404, { 'content-type': 'text/html' } ).end( game() ) // some hosts answer like this and send the game all the same
};

const answer = ( q, r ) => {

	const { pathname } = new URL( q.url, 'http://x' );
	if ( special[ pathname ] ) return special[ pathname ]( q, r );
	if ( pathname === '/other-frame' ) return r.writeHead( 200, { 'content-type': 'text/html' } ).end( page( '', `<iframe src="http://localhost:${ q.socket.localPort }/game"></iframe>` ) ); // another site than 127.0.0.1
	if ( files[ pathname ] === undefined ) return r.writeHead( 404, { 'content-type': 'text/html' } ).end( page( '', 'Not found' ) );
	r.writeHead( 200, { 'content-type': pathname.endsWith( '.js' ) ? 'text/javascript' : 'text/html', 'cache-control': 'no-store' } ).end( files[ pathname ] );

};

/** @return {Promise<Object>} `at` is the start of every address, `close()` ends it. */
export async function serve( { create = ( handler ) => http.createServer( handler ), port = 0 } = {} ) {

	const server = create( answer );
	await new Promise( ( resolve, reject ) => server.on( 'error', reject ).listen( port, '127.0.0.1', resolve ) );
	return { at: `127.0.0.1:${ server.address().port }`, port: server.address().port, close: () => { server.close(); server.closeAllConnections(); } };

}

if ( process.argv[ 1 ] === import.meta.filename ) console.log( ( await serve( { port: Number( process.argv[ 2 ] ?? 0 ) } ) ).at );
