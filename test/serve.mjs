// node test/serve.mjs [port] [result file]: serves this folder on this computer only and stores what the test pages report
import http from 'http'; import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const root = path.join( path.dirname( fileURLToPath( import.meta.url ) ), '..' ), port = + ( process.argv[ 2 ] || 8960 ), out = process.argv[ 3 ] || path.join( root, 'test/results.jsonl' );
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };
http.createServer( async ( q, r ) => {
	if ( q.method === 'POST' ) { let body = ''; for await ( const c of q ) body += c; fs.appendFileSync( out, body + '\n' ); return r.end( 'ok' ); }
	const file = path.join( root, path.normalize( decodeURIComponent( new URL( q.url, 'http://x' ).pathname ) ) );
	if ( ! file.startsWith( root + path.sep ) || ! fs.existsSync( file ) || ! fs.statSync( file ).isFile() ) { r.writeHead( 404 ); return r.end(); }
	r.writeHead( 200, { 'content-type': types[ path.extname( file ) ] || 'application/octet-stream', 'cache-control': 'no-store' } ); fs.createReadStream( file ).pipe( r );
} ).listen( port, '127.0.0.1' );
