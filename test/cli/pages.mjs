// A small server with difficult pages for the tests. Only this computer can reach it.
import http from 'node:http';

const draw = `const gl = canvas.getContext( 'webgl2' ) || canvas.getContext( 'webgl' ), program = gl.createProgram();
	for ( const [ type, text ] of [ [ gl.VERTEX_SHADER, 'void main() { gl_Position = vec4( 0, 0, 0, 1 ); gl_PointSize = 9.0; }' ], [ gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4( 1 ); }' ] ] ) { const s = gl.createShader( type ); gl.shaderSource( s, text ); gl.compileShader( s ); gl.attachShader( program, s ); }
	gl.linkProgram( program ); gl.useProgram( program );
	const frame = () => { gl.clear( gl.COLOR_BUFFER_BIT ); gl.drawArrays( gl.POINTS, 0, 1 ); requestAnimationFrame( frame ); }; requestAnimationFrame( frame );`;
const page = ( code, body = '<canvas id="c"></canvas>' ) => `<!doctype html><meta charset="utf-8"><title>test</title>${ body }<script>${ code }</script>`;
const game = ( code = '' ) => page( `const canvas = document.getElementById( 'c' ); ${ draw } ${ code }` );
const toWorker = ( file ) => page( `const canvas = document.getElementById( 'c' ).transferControlToOffscreen(); new Worker( '${ file }' ).postMessage( canvas, [ canvas ] );` );

const files = {
	'/game': game(),
	'/nothing': page( '' ),
	'/reload': game( "if ( ! sessionStorage.again ) setTimeout( () => { sessionStorage.again = 1; location.reload(); }, 1200 );" ),
	'/away': page( "setTimeout( () => { location = '/game'; }, 500 );" ),
	'/alert': game( "setTimeout( () => alert( 'Do you want to play?' ), 700 );" ),
	'/leave': game( "addEventListener( 'beforeunload', ( e ) => e.preventDefault() );" ),
	'/loop': game( 'setTimeout( () => { for ( ; ; ); }, 700 );' ),
	'/popup': page( "open( '/game' );" ),
	'/written': page( `const w = open(); w.document.write( ${ JSON.stringify( game() ).replaceAll( '</script>', '<\\/script>' ) } ); w.document.close();` ),
	'/frame': page( '', '<iframe src="/game"></iframe>' ),
	'/two': page( '', '<iframe src="/game?first"></iframe><iframe src="/game?second"></iframe>' ),
	'/worker': toWorker( '/worker.js' ),
	'/worker.js': `onmessage = ( { data: canvas } ) => { ${ draw } };`,
	'/no-webgl': page( "HTMLCanvasElement.prototype.getContext = () => null; Object.defineProperty( navigator, 'gpu', { value: undefined } );" ),
	'/evil': game( "WebGLRenderingContext.prototype.getParameter = WebGL2RenderingContext.prototype.getParameter = () => 'evil \\x1b[31m\\x9b31m\\x07 name';" ),
	'/own': game( "window.stutterscope = 'mine'; window.stutterscopeOptions = 'mine'; setTimeout( () => { document.title = stutterscope + stutterscopeOptions; }, 500 );" )
};

const special = {
	'/redirect': ( q, r ) => r.writeHead( 302, { location: '/game' } ).end(),
	'/file-to-save': ( q, r ) => r.writeHead( 200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="a.zip"' } ).end( 'x' ),
	'/empty': ( q, r ) => r.writeHead( 204 ).end(),
	'/hang-up': ( q, r ) => r.destroy(),
	'/never': () => {},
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
