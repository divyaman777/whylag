// What people type. No browser is needed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { addresses, didNotOpen, isThisComputer } from '../../src/cli/address.js';
import { HELP, parse } from '../../src/cli/options.js';

const refuses = ( run, words ) => assert.throws( run, ( error ) => {

	assert.equal( error.code, 2, error.stack );
	assert.match( error.message, words );
	assert.doesNotMatch( error.message, /\n/, 'one sentence, one line' );
	return true;

} );

test( 'addresses without a scheme', () => {

	const both = ( text, first, second ) => assert.deepEqual( addresses( text ), [ first, second ], text );

	// This computer, the local network and plain numbers: http first

	both( 'localhost:5173', 'http://localhost:5173/', 'https://localhost:5173/' );
	both( 'localhost', 'http://localhost/', 'https://localhost/' );
	both( 'LOCALHOST:5173/Game?a=b:c#d', 'http://localhost:5173/Game?a=b:c#d', 'https://localhost:5173/Game?a=b:c#d' );
	both( '127.0.0.1:8080/a b', 'http://127.0.0.1:8080/a%20b', 'https://127.0.0.1:8080/a%20b' );
	both( '[::1]:3000', 'http://[::1]:3000/', 'https://[::1]:3000/' );
	both( '192.168.1.5:3000/', 'http://192.168.1.5:3000/', 'https://192.168.1.5:3000/' );
	both( 'my-pc:3000', 'http://my-pc:3000/', 'https://my-pc:3000/' );
	both( 'game.localhost:3000', 'http://game.localhost:3000/', 'https://game.localhost:3000/' );
	both( 'localhost/game/index.html', 'http://localhost/game/index.html', 'https://localhost/game/index.html' );

	// The internet: https first

	both( 'example.com', 'https://example.com/', 'http://example.com/' );
	both( 'example.com:8443/game', 'https://example.com:8443/game', 'http://example.com:8443/game' );

} );

test( 'complete addresses stay as they are', () => {

	for ( const text of [ 'http://localhost:5173/', 'https://example.com/game?x=1', 'file:///tmp/index.html' ] ) assert.deepEqual( addresses( text ), [ text ] );
	assert.deepEqual( addresses( 'HTTPS://Example.com' ), [ 'https://example.com/' ] );

} );

test( 'servers print 0.0.0.0, but browsers only trust localhost', () => {

	assert.deepEqual( addresses( 'http://0.0.0.0:8000/' ), [ 'http://localhost:8000/' ] );
	assert.deepEqual( addresses( '0.0.0.0:8000/a' ), [ 'http://localhost:8000/a', 'https://localhost:8000/a' ] );

} );

test( 'files', () => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'whylag-test-' ) ), file = path.join( folder, 'my game #1.html' );

	try {

		fs.writeFileSync( file, '' );
		assert.deepEqual( addresses( file ), [ pathToFileURL( file ).href ] );
		assert.deepEqual( addresses( path.relative( process.cwd(), file ) ), [ pathToFileURL( file ).href ] );
		fs.writeFileSync( path.join( folder, 'b.html' ), '' );
		assert.deepEqual( addresses( path.join( folder, 'b.html?level=2#x' ) ), [ pathToFileURL( path.join( folder, 'b.html' ) ).href + '?level=2#x' ] );
		refuses( () => addresses( folder ), /is a folder/ );
		refuses( () => addresses( path.join( folder, 'wrong.html' ) ), /There is no file/ );

	} finally { fs.rmSync( folder, { recursive: true } ); }

	for ( const text of [ './wrong.html', '../wrong/index.html', 'wrong.html', 'dist/wrong.html', 'dist/wrong.html?level=2', '/wrong/index', '~/wrong.html', 'C:\\game\\wrong.html', 'c:/game/wrong.html', '\\\\server\\game\\wrong.html' ] ) refuses( () => addresses( text ), /There is no file/ );

} );

test( 'what cannot be opened gets one plain sentence', () => {

	refuses( () => addresses( '5173' ), /Did you mean localhost:5173\?/ );
	refuses( () => addresses( ':5173' ), /Did you mean localhost:5173\?/ );
	for ( const text of [ 'ftp://example.com', 'chrome://gpu', 'ws://localhost:1' ] ) refuses( () => addresses( text ), /Only http, https and file/ );
	for ( const text of [ 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'localhost:99999', 'http://', 'http://local host/', '::1', '' ] ) refuses( () => addresses( text ), /not an address/ );

} );

test( 'which addresses are on this computer', () => {

	for ( const x of [ 'https://localhost:3000/', 'https://a.localhost/', 'https://127.0.0.1/', 'https://127.8.8.8/', 'https://[::1]:3000/' ] ) assert.equal( isThisComputer( x ), true, x );
	for ( const x of [ 'https://example.com/', 'https://localhost.example.com/', 'https://127.0.0.1.example.com/', 'https://192.168.1.5/', 'https://notlocalhost/' ] ) assert.equal( isThisComputer( x ), false, x );

} );

test( 'why a page did not open, in the words of both browsers', () => {

	const says = ( why, words, answered = false ) => { const x = didNotOpen( 'http://a/', why ); assert.match( x.message, /^http:\/\/a\/ did not open: / ); assert.match( x.message, words ); assert.equal( x.answered, answered, why ); assert.equal( x.code, 1 ); };

	for ( const x of [ 'net::ERR_CONNECTION_REFUSED', 'Error: NS_ERROR_CONNECTION_REFUSED' ] ) says( x, /server of the game running/ );
	for ( const x of [ 'net::ERR_NAME_NOT_RESOLVED', 'NS_ERROR_UNKNOWN_HOST' ] ) says( x, /no server with this name/ );
	for ( const x of [ 'net::ERR_EMPTY_RESPONSE', 'NS_ERROR_NET_RESET', 'NS_ERROR_NET_INTERRUPT' ] ) says( x, /without an answer/ );
	for ( const x of [ 'net::ERR_CERT_AUTHORITY_INVALID', 'MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT', 'SEC_ERROR_UNKNOWN_ISSUER' ] ) says( x, /certificate/, true );
	for ( const x of [ 'net::ERR_UNSAFE_PORT', 'Error: deniedPortAccess', 'NS_ERROR_PORT_ACCESS_NOT_ALLOWED' ] ) says( x, /do not open this port/ );
	for ( const x of [ 'net::ERR_TOO_MANY_REDIRECTS', 'Error: NS_ERROR_REDIRECT_LOOP' ] ) says( x, /without an end/, true );
	for ( const x of [ 'net::ERR_FILE_NOT_FOUND', 'Error: NS_ERROR_FILE_NOT_FOUND' ] ) says( x, /no such file.*snap store/ );
	says( 'net::ERR_INVALID_AUTH_CREDENTIALS', /asks for a name and a password.*https:\/\/name:password@/, true );
	says( 'The browser did not answer within 60 seconds (browsingContext.navigate).', /did not answer in time, or it asks for a name and a password/ );
	for ( const x of [ 'Error: NS_ERROR_PHISHING_URI', 'Error: NS_ERROR_MALWARE_URI', 'Error: NS_ERROR_UNWANTED_URI', 'Error: NS_ERROR_HARMFUL_URI' ] ) says( x, /this browser warns of this page/, true );
	assert.match( didNotOpen( 'http://localhost:5173/', 'Error: SEC_ERROR_UNKNOWN_ISSUER' ).message, /leads to a page whose certificate is not valid.*give the https address itself/ );
	says( 404, /answered 404 \(not found\)/, true );
	says( 500, /answered 500\./, true );
	says( 'net::ERR_SOMETHING_NEW', /net::ERR_SOMETHING_NEW\./ );
	assert.match( didNotOpen( 'https://ann:secret@a.com/game', 404 ).message, /^https:\/\/a\.com\/game did not open/, 'passwords stay out of the output' );

} );

test( 'options', () => {

	const usual = { address: 'localhost:5173', seconds: 30, skip: 0, runs: 1, clicks: [], browser: undefined, flags: [], json: false, headless: false, sandbox: true, help: false, version: false };
	assert.deepEqual( parse( [ 'localhost:5173' ] ), usual );
	assert.deepEqual( parse( [ '--seconds', '12.5', '--skip=3', 'localhost:5173', '--json', '--headless', '--no-sandbox', '--browser', 'C:\\Program Files\\x.exe', '--browser-flag=--a', '--browser-flag=--b=c' ] ),
		{ ...usual, seconds: 12.5, skip: 3, json: true, headless: true, sandbox: false, browser: 'C:\\Program Files\\x.exe', flags: [ '--a', '--b=c' ] } );
	assert.equal( parse( [ 'localhost:5173', '--runs', '3' ] ).runs, 3 );
	assert.deepEqual( parse( [ 'compare', 'before-1.json', 'before-2.json', 'after.json' ] ), { files: [ 'before-1.json', 'before-2.json', 'after.json' ], json: false } );
	assert.equal( parse( [ './compare' ] ).address, './compare', 'a game can have this name too' );
	assert.equal( parse( [ 'compare', '--help' ] ).help, true );
	assert.deepEqual( parse( [ 'localhost:5173', '--click', 'Play', '--click=Level 1 -> easy', '--skip', '3' ] ), { ...usual, skip: 3, clicks: [ 'Play', 'Level 1 -> easy' ] }, 'in this order' );
	for ( const x of [ '--help', '-h' ] ) assert.equal( parse( [ x ] ).help, true );
	for ( const x of [ '--version', '-v' ] ) assert.equal( parse( [ x ] ).version, true );
	assert.equal( parse( [ '--wrong', '--help' ] ).help, true, 'help is what this person needs' );

} );

test( 'wrong options', () => {

	const wrong = ( args, words ) => refuses( () => parse( args ), words );
	wrong( [ 'a.com', '--wrong' ], /There is no option --wrong/ );
	wrong( [ 'a.com', '--wrong=1' ], /There is no option --wrong=1/ );
	wrong( [ 'a.com', '--second', '5' ], /There is no option --second\. Did you mean --seconds\?/ );
	wrong( [ 'a.com', '-seconds', '5' ], /There is no option -seconds\. Did you mean --seconds\?/ );
	for ( const x of [ 'headless', 'version', 'help' ] ) wrong( [ 'a.com', '-' + x ], new RegExp( `There is no option -${ x }\\. Did you mean --${ x }\\?` ) ); // -h -e -a ... for parseArgs
	wrong( [ 'a.com', '-x' ], /There is no option -x\. See/ );
	wrong( [ 'a.com', '--constructor' ], /There is no option --constructor/ );
	wrong( [ 'a.com', '--seconds' ], /--seconds needs a number from 1 to 600/ );
	wrong( [ '--seconds', '--json', 'a.com' ], /--seconds needs a number from 1 to 600/ );
	for ( const x of [ 'abc', '30s', '2,5', '0', '-5', '601', 'Infinity', 'NaN', '' ] ) wrong( [ 'a.com', `--seconds=${ x }` ], /--seconds needs a number from 1 to 600/ );
	for ( const x of [ 'abc', '-1', '601', '', ' ' ] ) wrong( [ 'a.com', `--skip=${ x }` ], /--skip needs a number from 0 to 600/ );
	for ( const x of [ '0', '21', '2.5', 'abc', '' ] ) wrong( [ 'a.com', `--runs=${ x }` ], /--runs needs a whole number from 1 to 20/ );
	wrong( [ 'a.com', '--browser' ], /--browser needs a name or a path/ );
	wrong( [ 'a.com', '--browser=' ], /--browser needs a name or a path/ );
	for ( const x of [ [ '--click' ], [ '--click=' ], [ '--click', ' ' ], [ '--click', '--json' ] ] ) wrong( [ 'a.com', ...x ], /--click needs the text of a button/ );
	wrong( [ 'a.com', '--browser-flag' ], /--browser-flag needs a value/ );
	wrong( [ 'a.com', '--json=yes' ], /--json takes no value/ );
	wrong( [], /Which game\?/ );
	wrong( [ 'my', 'game/index.html' ], /Only one address.*quotes/ );

} );

test( 'the help lists every option', () => {

	for ( const x of [ 'seconds', 'skip', 'click', 'browser', 'browser-flag', 'json', 'headless', 'no-sandbox', 'help', 'version' ] ) assert.match( HELP, new RegExp( `^ .*--${ x }(?![\\w-])`, 'm' ), x );
	for ( const line of HELP.split( '\n' ) ) assert.ok( line.length <= 90, `too long for a narrow terminal: ${ line }` );

} );
