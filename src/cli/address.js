/**
 * Addresses: what was typed, and why a page did not open.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Problem } from './options.js';

/** The addresses to try for what was typed, in this order. "localhost:5173" has no scheme, although it looks like it. */
export function addresses( typed ) {

	const wrong = ( why ) => { throw new Problem( `"${ typed }" ${ why }`, 2 ); };
	const examples = 'is not an address. Examples: localhost:5173, https://example.com/game, dist/index.html.';

	// Servers print 0.0.0.0 when they listen everywhere. As an address it means this computer too, but browsers switch WebGPU off there.

	const complete = ( address ) => { const url = new URL( address ); if ( url.hostname === '0.0.0.0' ) url.hostname = 'localhost'; return url; };

	if ( /^(https?|file):/i.test( typed ) ) return URL.canParse( typed ) ? [ complete( typed ).href ] : wrong( examples );

	const end = typed.search( /[?#]/ ), file = end > 0 && fs.existsSync( typed ) === false ? typed.slice( 0, end ) : typed;

	if ( file !== '' && fs.existsSync( file ) ) {

		if ( fs.statSync( file ).isDirectory() ) wrong( 'is a folder. Start a web server for it and give its address, for example localhost:8080.' );
		return [ pathToFileURL( path.resolve( file ) ).href + typed.slice( file.length ) ];

	}

	if ( /^[a-z][a-z\d+.-]*:\/\//i.test( typed ) ) wrong( 'cannot be opened. Only http, https and file addresses work.' );
	if ( /^:?\d+$/.test( typed ) ) wrong( `is only a number. Did you mean localhost:${ typed.replace( ':', '' ) }?` );
	if ( /^([a-z]:)?[\\/]|^\.\.?[\\/]|^~|^([^/:]*|(?!localhost\/)[^/.:]+\/.*)\.html?$/i.test( file ) ) throw new Problem( `There is no file "${ file }".`, 2 );
	if ( URL.canParse( 'http://' + typed ) === false ) wrong( examples );

	// Browsers try https first for the internet. Development servers and devices at home mostly have only http.

	const { hostname } = complete( 'http://' + typed );
	const near = hostname.includes( '.' ) === false || /\.(localhost|local)$/.test( hostname ) || net.isIP( hostname ) > 0;
	return ( near ? [ 'http://', 'https://' ] : [ 'https://', 'http://' ] ).map( ( scheme ) => complete( scheme + typed ).href );

}

/** Is this address on this computer? Nobody else can answer there, so a certificate that is not valid does no harm. */
export function isThisComputer( address ) {

	return /^(.+\.)?localhost$|^127\.\d+\.\d+\.\d+$|^\[::1\]$/.test( new URL( address ).hostname );

}

// What Chrome and Firefox call the same mistake. The rest is shown as the browser says it. `answered`: somebody was there.

const REASONS = [
	[ /CONNECTION_REFUSED/, 'nothing answers there. Is the server of the game running?' ],
	[ /NAME_NOT_RESOLVED|UNKNOWN_HOST/, 'there is no server with this name, or no connection to the internet.' ],
	[ /INTERNET_DISCONNECTED|NS_ERROR_OFFLINE/, 'there is no connection to the internet.' ],
	[ /TIMED_OUT|NET_TIMEOUT|did not answer within/, 'the server did not answer in time.' ],
	[ /EMPTY_RESPONSE|CONNECTION_RESET|CONNECTION_CLOSED|NET_RESET|NET_INTERRUPT/, 'the server closed the connection without an answer.' ],
	[ /ERR_SSL|SSL_ERROR|ERR_INVALID_HTTP_RESPONSE/, 'the server does not speak this kind of http or https.' ],
	[ /ERR_CERT|SEC_ERROR|MOZILLA_PKIX/, 'its certificate is not valid. That is only accepted for addresses on this computer.', true ],
	[ /UNSAFE_PORT|PORT_ACCESS|deniedPortAccess/, 'browsers do not open this port, for safety.' ],
	[ /TOO_MANY_REDIRECTS|REDIRECT_LOOP/, 'the server sends the browser from address to address without an end.', true ],
	[ /FILE_NOT_FOUND/, 'there is no such file, or this browser cannot see it. One from the snap store of Linux only sees your home folder.' ],
	[ /ERR_ABORTED|BINDING_ABORTED/, 'the server sent a file to save, or nothing, instead of a page.', true ]
];

/** @param {string|number} why - What the browser says, or the status of the server's answer. */
export function didNotOpen( address, why ) {

	const [ , words, answered = false ] = typeof why === 'number' ? [ null, `the server answered ${ why }${ why === 404 ? ' (not found)' : why === 401 || why === 403 ? ' (not allowed)' : '' }.`, true ] : REASONS.find( ( [ code ] ) => code.test( why ) ) ?? [ null, `${ why }.` ];
	return Object.assign( new Problem( `${ address } did not open: ${ words }` ), { answered } );

}
