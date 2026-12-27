// node test/serve.mjs [port] [result file] - serves this folder on this computer only, for the demo. Results of test pages are added to the file.
// test/run.mjs uses the same server.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const root = path.join( import.meta.dirname, '..' );
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json' };

// Goes into every test page. A mistake that keeps lib.js from running must not look like a page that takes long.
const WATCH = `<script>
addEventListener( 'error', ( { message, filename, lineno, target } ) => fetch( '/result', { method: 'POST', body: JSON.stringify( { tag: new URLSearchParams( location.search ).get( 'tag' ), ua: navigator.userAgent,
	error: message ? message + ' (' + filename + ':' + lineno + ')' : 'Could not load ' + ( target.src || 'a file' ) } ) } ), true );
</script>
`;

/** `onResult( text )` gets what a test page sends. The page gets back what it returns: the address of the next page, or nothing. */
export const serve = ( port, onResult, onPage = () => {} ) => new Promise( ( resolve, reject ) => {

	const server = http.createServer( async ( request, response ) => {

		if ( request.method === 'POST' ) {

			let body = '';
			for await ( const chunk of request.setEncoding( 'utf8' ) ) body += chunk;
			return response.end( onResult( body ) || '' );

		}

		let file = '', found = false;

		try {

			file = path.join( root, decodeURIComponent( new URL( request.url, 'http://localhost' ).pathname ).replace( /\/$/, '/index.html' ) );
			found = file.startsWith( root + path.sep ) && fs.statSync( file ).isFile();

		} catch { /* no such file, or not an address */ }

		if ( found === false ) return response.writeHead( 404 ).end();

		response.writeHead( 200, { 'content-type': types[ path.extname( file ) ] || 'application/octet-stream', 'cache-control': 'no-store' } );
		if ( path.dirname( file ) !== import.meta.dirname || file.endsWith( '.html' ) === false ) return fs.createReadStream( file ).pipe( response );

		onPage( request.url );
		response.end( fs.readFileSync( file, 'utf8' ).replace( /^<!doctype html>/i, ( start ) => start + WATCH ) );

	} );

	server.on( 'error', reject );
	server.listen( port, '127.0.0.1', () => resolve( server ) );

} );

if ( process.argv[ 1 ] && fs.realpathSync( process.argv[ 1 ] ) === import.meta.filename ) {

	const [ port = 8960, results = path.join( root, 'test', 'results.jsonl' ) ] = process.argv.slice( 2 );
	await serve( Number( port ), ( text ) => fs.appendFileSync( results, text + '\n' ) );
	console.log( `http://127.0.0.1:${ port }/demo/` );

}
