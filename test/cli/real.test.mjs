// The command itself, with the real browsers of this computer and without a window. All in one file, because node runs files side by side.
//   STUTTERSCOPE_CHROME_FLAGS  switches for Chrome and its relatives, separated by spaces
//   STUTTERSCOPE_BROWSERS      only these, for example "chrome,firefox". One that is missing is a mistake then. Without it, it is skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { findBrowser } from '../../src/cli/browsers.js';
import { openChrome } from '../../src/cli/chrome.js';
import { openFirefox } from '../../src/cli/firefox.js';
import { open } from '../../src/cli/main.js';
import { serve } from './pages.mjs';

const tool = path.join( import.meta.dirname, '../../bin/stutterscope.mjs' ), windows = process.platform === 'win32';
const asked = process.env.STUTTERSCOPE_BROWSERS, names = ( asked ?? 'chrome,edge,chromium,firefox' ).split( ',' );
const chromeFlags = ( process.env.STUTTERSCOPE_CHROME_FLAGS ?? '' ).split( ' ' ).filter( Boolean );
const noScreen = [ 'win32', 'darwin' ].includes( process.platform ) === false && ! process.env.DISPLAY && ! process.env.WAYLAND_DISPLAY;

/** The reason to leave the tests of a browser out, or false. */
const missing = ( name ) => {

	if ( names.includes( name ) === false ) return `${ name } was not asked for`;
	let reason = false;
	try { findBrowser( name ); } catch { reason = `${ name } is not installed`; }
	if ( name === 'firefox' && noScreen ) reason ||= 'without a screen, Firefox has no WebGL on Linux (use xvfb-run)';
	if ( reason && asked !== undefined ) throw new Error( `STUTTERSCOPE_BROWSERS names ${ name }, but ${ reason }` );
	return reason;

};
const ps = () => windows ? [] : spawnSync( 'ps', [ '-A', '-ww', '-o', 'pid=,ppid=,args=' ], { encoding: 'utf8', maxBuffer: 1e8 } ).stdout.split( '\n' );

/** The programs in which a browser runs its pages. */
const pagesOf = ( browser ) => {

	const all = ps().map( ( x ) => x.trim().split( /\s+/ ) ), below = ( pid ) => all.filter( ( x ) => x[ 1 ] === String( pid ) ).flatMap( ( x ) => [ x, ...below( x[ 0 ] ) ] );
	return below( browser ).filter( ( x ) => x.includes( '--type=renderer' ) || x.at( - 1 ) === 'tab' ).map( ( [ pid ] ) => parseInt( pid ) );

};

const server = await serve(), commands = new Set(), folders = new Set();
test.after( () => server.close() );

// If this test is stopped itself, everything it has started ends too

for ( const signal of [ 'SIGINT', 'SIGTERM' ] ) process.on( signal, () => process.exit( 1 ) );
process.on( 'exit', () => { for ( const command of commands ) command.kill(); for ( const folder of folders ) fs.rmSync( folder, { recursive: true, force: true } ); } );

// Sometimes a whole computer stands still for seconds. A recording from that time says nothing, so it is made again.

let stood = 0, tick = Date.now();
setInterval( () => { stood = Math.max( stood, Date.now() - tick ); tick = Date.now(); }, 100 ).unref();

async function run( ...all ) {

	for ( let i = 0; ; i ++ ) {

		stood = 0;
		const result = await runOnce( ...all ).catch( ( error ) => error );
		if ( stood >= 1000 && i < 4 ) continue;
		if ( result instanceof Error ) throw result;
		return result;

	}

}

/** Runs the command and checks that no folder and no program of it is left. `during` gets the running command. */
async function runOnce( name, args, { during, flags = [], headless = true, env = {} } = {} ) {

	const folder = fs.mkdtempSync( path.join( windows ? os.tmpdir() : '/tmp', 'st-' ) ); // short, because Chrome puts a socket there, and their names have a limit
	const all = [ tool, ...args, '--browser', name, ...( headless ? [ '--headless' ] : [] ), ...[ ...( name === 'firefox' ? [] : chromeFlags ), ...flags ].map( ( x ) => `--browser-flag=${ x }` ) ];
	const child = spawn( process.execPath, all, { env: { ...process.env, TMPDIR: folder, TMP: folder, TEMP: folder, ...env }, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	const result = { out: '', err: '', profile: null };
	commands.add( child );
	folders.add( folder );
	child.stdout.setEncoding( 'utf8' ).on( 'data', ( text ) => { result.out += text; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', ( text ) => { result.err += text; } );
	const end = new Promise( ( resolve ) => child.on( 'close', ( code ) => { commands.delete( child ); resolve( code ); } ) );

	const says = async ( words ) => { for ( let i = 0; i < 1200 && commands.has( child ) && words.test( result.err ) === false; i ++ ) await sleep( 50 ); assert.match( result.err, words ); };
	const browser = async () => { // the browser this command has started

		for ( let i = 0; i < 200 && commands.has( child ); i ++ ) {

			// The shell that cleans up after a killed command (launch.js) is a child too and names the folder. It can be there first.

			const profile = /(?:--profile |--user-data-dir=)(\S*stutterscope-\S+)/, line = ps().find( ( x ) => x.trim().split( /\s+/ )[ 1 ] === String( child.pid ) && profile.test( x ) );
			if ( line ) { result.profile = line.match( profile )[ 1 ]; return parseInt( line ); }
			await sleep( 50 );

		}

	};

	if ( windows === false && ( during || name === 'firefox' ) ) result.pid = await browser();
	const work = during?.( { child, says, pid: result.pid } );
	work?.catch( () => {} ); // if it fails, that is told below
	result.code = await end;
	await work;

	const left = () => [ ...fs.readdirSync( folder ), ...[ result.profile ].filter( ( x ) => x && fs.existsSync( x ) ), ...ps().filter( ( x ) => x.includes( result.profile ?? folder ) ) ];

	// If the command itself was killed, others clean up, and that takes a moment. On Windows, the folder stays. It can be deleted once the browser has ended.

	for ( let i = 0; i < 200 && result.code === null && left().length > 0; i ++ ) {

		await sleep( 100 );
		if ( windows ) try { for ( const file of left() ) fs.rmSync( path.join( folder, file ), { recursive: true } ); } catch { /* it still runs */ }

	}

	assert.deepEqual( left(), [], 'a folder or a program was left' );
	fs.rmdirSync( folder );
	folders.delete( folder );
	assert.doesNotMatch( result.err, /\n\s+at |UnhandledPromise/, 'no stack traces' );
	if ( args.includes( '--json' ) && result.code === 0 ) result.pages = JSON.parse( result.out );
	return result;

}

for ( const name of names ) {

	const skip = missing( name );
	const record = ( page, more = {} ) => run( name, [ `${ server.at }${ page }`, '--seconds', String( more.seconds ?? 1 ), '--json' ], more );
	const plays = ( result, address ) => {

		assert.equal( result.code, 0, result.err );
		assert.match( result.pages[ 0 ].address, address );
		assert.ok( result.pages[ 0 ].drawnFrames > 1, `${ result.pages[ 0 ].drawnFrames } frames` );

	};
	const fails = ( result, words, code = 1 ) => { assert.match( result.err.trim().split( '\n' ).pop(), words ); assert.equal( result.out, '' ); assert.equal( result.code, code ); };

	test( `${ name }: a game`, { skip }, async ( t ) => {

		await t.test( 'JSON', async () => {

			const x = await record( '/game' );
			plays( x, /^http:\/\/127\.0\.0\.1:\d+\/game$/ );
			assert.equal( x.pages.length, 1 );
			assert.match( x.pages[ 0 ].browser, name === 'firefox' ? /Firefox/i : /Chrom|Edg/ );
			assert.equal( x.pages[ 0 ].headless, true );
			assert.match( x.pages[ 0 ].notes.join(), /do not stand for real players/ );
			assert.match( x.err, /Recording for 1 second in / );

		} );

		await t.test( 'text', async () => {

			const x = await run( name, [ `${ server.at }/game`, '--seconds', '1' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.out, /do not stand for real players/ );
			assert.match( x.out, /^Graphics: ./m );
			assert.match( x.out, /frames per second over/ );

		} );

		await t.test( 'WebGPU', async ( t ) => {

			const x = await record( '/webgpu', { seconds: 3 } ); // drawn by the processor, it needs a moment
			if ( x.code === 1 && /No game was seen/.test( x.err ) && ( name === 'firefox' || process.platform !== 'linux' ) ) return t.skip( 'this browser has no adapter for WebGPU here' );
			plays( x, /webgpu$/ );
			const { drawnFrames, frames } = x.pages[ 0 ];
			assert.ok( drawnFrames > 0.5 * frames, `the graphics device was lost: only ${ drawnFrames } of ${ frames } frames drew something` );

		} );

		await t.test( '--skip leaves the start out', async () => {

			const x = await run( name, [ `${ server.at }/game`, '--seconds', '1', '--skip', '2', '--json' ] );
			plays( x, /game/ );
			assert.ok( x.pages[ 0 ].seconds < 2.5, `${ x.pages[ 0 ].seconds } seconds` );

		} );

		await t.test( 'without a window, the page is as large as on a screen', async () => {

			const x = await record( '/large' ), [ { canvas: [ width, height ] } ] = x.pages;
			plays( x, /large$/ );
			assert.ok( width >= 1800 && height >= 800, `${ width } x ${ height }` );

		} );

	} );

	if ( name !== 'chrome' && name !== 'firefox' ) continue; // the relatives of Chrome are driven in the same way

	test( `${ name }: difficult pages`, { skip }, async ( t ) => {

		await t.test( 'another address follows', async () => plays( await record( '/redirect' ), /\/game$/ ) );
		await t.test( 'the page goes to another one', async () => plays( await record( '/away', { seconds: 2 } ), /\/game$/ ) );
		await t.test( 'the page loads itself again', async () => { const x = await record( '/reload', { seconds: 2.5 } ); plays( x, /\/reload$/ ); assert.equal( x.pages.length, 2, 'what was recorded before stays' ); } );
		await t.test( 'the page asks a question', async () => plays( await record( '/alert' ), /\/alert$/ ) );
		await t.test( 'the page does not want to be left', async () => plays( await record( '/leave' ), /\/leave$/ ) );
		await t.test( 'a frame of the same site', async () => plays( await record( '/frame' ), /127\.0\.0\.1:\d+\/game$/ ) );
		await t.test( 'a frame of another site', async () => plays( await record( '/other-frame' ), /localhost:\d+\/game$/ ) );
		await t.test( 'two games in one page', async () => { const x = await record( '/two' ); plays( x, /\/game\?/ ); assert.deepEqual( x.pages.map( ( p ) => p.address.split( '?' )[ 1 ] ).sort(), [ 'first', 'second' ] ); } );
		await t.test( 'the game uses our names itself', async () => plays( await record( '/own' ), /\/own$/ ) );
		await t.test( 'an error page that shows the game all the same', async () => plays( await record( '/game-with-404' ), /404$/ ) );
		await t.test( 'a file', async () => {

			const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'stutterscope test ' ) ), file = path.join( folder, 'my game.html' ); // with spaces
			folders.add( folder );
			fs.writeFileSync( file, await ( await fetch( `http://${ server.at }/game` ) ).text() );
			const x = await run( name, [ file, '--seconds', '1', '--json' ] );
			if ( path.basename( fs.realpathSync( findBrowser( name ).program ) ) === 'snap' ) fails( x, /cannot see it.*snap store/ ); else plays( x, /^file:.*my%20game\.html$/ );
			fs.rmSync( folder, { recursive: true } );

		} );
		await t.test( 'words from the page cannot command the terminal', async () => {

			const x = await run( name, [ `${ server.at }/evil`, '--seconds', '1' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.out, /evil/ );
			assert.doesNotMatch( x.out, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/ );

		} );
		await t.test( 'a slow server', async () => plays( await record( '/slow' ), /\/slow$/ ) );
		await t.test( 'an endless loop', async () => {

			const x = await record( '/loop' );
			if ( name === 'firefox' ) return fails( x, /does not answer any more.*endless loop/ ); // only Chrome can stop such a loop
			plays( x, /\/loop$/ );
			assert.ok( x.pages[ 0 ].longestFrameMs > 1000, `${ x.pages[ 0 ].longestFrameMs } ms` );

		} );

	} );

	test( `${ name }: the functions that take the time`, { skip }, async ( t ) => {

		await t.test( 'in the frame function', async () => {

			const x = await record( '/script', { seconds: 2 } );
			plays( x, /script$/ );
			assert.equal( x.pages[ 0 ].main, 'script' );
			const [ first, second ] = x.pages[ 0 ].functions ?? [];
			assert.deepEqual( [ first?.name, second?.name ], [ 'findPaths', 'sortObjects' ], JSON.stringify( x.pages[ 0 ].functions ) );
			const ratio = first.ms / second.ms;
			assert.ok( ratio > 1.5 && ratio < 3.4 && first.share > 0.2 && first.share < 0.8, `45 and 20 ms, but ${ first.ms } and ${ second.ms }, ${ first.share }` );
			assert.match( first.file, /\/script$/ );
			assert.equal( first.line, 1 );

		} );

		await t.test( 'in a timer and in WebAssembly, as text', async () => {

			const x = await run( name, [ `${ server.at }/timer`, '--seconds', '2' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.out, /The page was busy outside its frame function/ );
			assert.match( x.out, /\nThese functions took the most time in the slow frames:\n +\d+%  readLevel  level\.wasm:1:\d+\n/ );

		} );

	} );

	test( `${ name }: the GPU is tested at the end if the recorder recommends it`, { skip }, async ( t ) => {

		const tests = ( x, address ) => { plays( x, address ); assert.match( x.err, /Testing the GPU/ ); };

		await t.test( 'the answer', async () => {

			const x = await record( '/gpu' );
			tests( x, /\/gpu$/ );
			assert.match( x.pages[ 0 ].gpuTest?.text ?? '', /^GPU test: / );
			assert.equal( typeof x.pages[ 0 ].gpuTest.unclear, 'boolean' );

		} );
		await t.test( 'the test fails', async () => {

			const x = await record( '/gpu-fails' );
			tests( x, /fails$/ );
			assert.equal( x.pages[ 0 ].gpuTest, null );
			assert.ok( x.pages[ 0 ].notes.includes( 'The GPU test did not work: not today.' ), x.pages[ 0 ].notes.join( ' ' ) );

		} );
		await t.test( 'Ctrl+C during the test', { skip: windows && 'a program cannot send Ctrl+C on Windows' }, async () => {

			const x = await record( '/gpu-hangs', { during: async ( { child, says } ) => { await says( /Testing the GPU/ ); child.kill( 'SIGINT' ); } } );
			tests( x, /hangs$/ );
			assert.equal( x.pages[ 0 ].gpuTest, null );
			assert.equal( x.pages[ 0 ].notes.length, 1, 'the recording itself was not stopped early' );

		} );

	} );

	test( `${ name }: no answer, but the reason`, { skip }, async ( t ) => {

		await t.test( 'nothing is drawn', async () => fails( await record( '/nothing' ), /No game was seen/ ) );
		if ( name === 'firefox' ) await t.test( 'a worker', async () => fails( await record( '/worker' ), /Firefox does not let this tool into workers/ ) );
		await t.test( 'no WebGL and no WebGPU', async () => fails( await record( '/no-webgl' ), /neither WebGL nor WebGPU/ ) );
		await t.test( 'not found', async () => fails( await record( '/missing' ), /did not open: the server answered 404/ ) );

	} );

	test( `${ name }: addresses that do not open`, { skip }, async () => {

		const gone = await serve();
		gone.close();

		const browser = await ( name === 'firefox' ? openFirefox( findBrowser( name ), { headless: true, flags: [], list: [] } ) : openChrome( findBrowser( name ), { headless: true, sandbox: true, flags: chromeFlags } ) );

		try {

			for ( const [ address, words ] of [
				[ `http://${ gone.at }/`, /nothing answers there/ ],
				[ `http://${ server.at }/hang-up`, /closed the connection without an answer/ ],
				[ `http://${ server.at }/file-to-save`, /a file to save, or nothing/ ],
				[ `http://${ server.at }/empty`, /a file to save, or nothing/ ],
				[ `http://${ server.at }/circle`, /from address to address without an end/ ],
				[ `https://${ server.at }/game`, /does not speak this kind of http/ ],
				[ 'http://127.0.0.1:9/', /do not open this port/ ],
				[ 'http://name.invalid/', /no server with this name/ ],
				[ `file://${ windows ? '/C:' : '' }/there/is/no/such/file.html`, /no such file/ ]
			] ) await open( browser, [ address ] ).then( () => assert.fail( `${ address } opened` ), ( problem ) => assert.match( problem.message, words, address ) );

			await open( browser, [ `http://${ gone.at }/`, `http://${ server.at }/game` ] ); // the second address is tried too, and the browser still works

		} finally { await browser.close(); }

	} );

	test( `${ name }: interruptions`, { skip }, async ( t ) => {

		const posix = { skip: windows && 'a program cannot send Ctrl+C on Windows' };

		await t.test( 'Ctrl+C prints the answer', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 1200 ); child.kill( 'SIGINT' ); child.kill( 'SIGINT' ); } } ); // npm passes it on a second time at once
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /Stopped after \d seconds?\./ );

		} );
		await t.test( 'Ctrl+C twice quits', posix, async () => {

			// After the first one, the command waits 3 s for the last look at a page that hangs

			fails( await record( '/loop', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 2500 ); child.kill( 'SIGINT' ); await sleep( 400 ); child.kill( 'SIGINT' ); } } ), /./, 130 );

		} );
		await t.test( 'Ctrl+C before the page is open', posix, async () => fails( await run( name, [ `${ server.at }/never` ], { during: async ( { child } ) => { await sleep( 300 ); child.kill( 'SIGINT' ); } } ), /Stopped before there was an answer/, 130 ) );
		await t.test( 'the command itself is killed', async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 500 ); child.kill( 'SIGKILL' ); } } );
			assert.deepEqual( [ x.code, x.out ], [ null, '' ] );

		} );
		await t.test( 'the page crashes', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { says, pid } ) => { await says( /Recording/ ); await sleep( 1700 ); for ( const page of pagesOf( pid ) ) process.kill( page, 'SIGKILL' ); } } );
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /The page crashed after \d seconds?\./ );

		} );
		await t.test( 'the browser is killed', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { says, pid } ) => { await says( /Recording/ ); await sleep( 1700 ); process.kill( pid, 'SIGKILL' ); } } );
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /The browser was closed after \d seconds?\./ );

		} );

	} );

}

test( 'chrome: new tabs and workers', { skip: missing( 'chrome' ) }, async ( t ) => {

	const record = ( page ) => run( 'chrome', [ `${ server.at }${ page }`, '--seconds', '2', '--json' ], { flags: [ '--disable-popup-blocking' ] } );
	const plays = ( x, address ) => { assert.equal( x.code, 0, x.err ); assert.match( x.pages[ 0 ].address, address ); assert.ok( x.pages[ 0 ].drawnFrames > 1 ); };

	await t.test( 'a new tab', async () => plays( await record( '/popup' ), /\/game$/ ) );
	await t.test( 'a new tab that the page writes itself', async () => plays( await record( '/written' ), /\/written$/ ) );
	await t.test( 'a worker', async () => {

		const x = await record( '/worker' );
		plays( x, /\/worker\.js$/ );
		assert.equal( x.pages[ 0 ].main, 'script' );
		assert.equal( x.pages[ 0 ].functions?.[ 0 ]?.name, 'findPaths', JSON.stringify( x.pages[ 0 ].functions ) );

	} );

} );

test( 'a certificate that nobody has signed', async ( t ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'stutterscope-test-' ) ), [ key, cert ] = [ 'key', 'cert' ].map( ( x ) => path.join( folder, x ) );
	const made = spawnSync( 'openssl', [ 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost' ] ).status === 0;
	const secure = made ? await serve( { create: ( handler ) => https.createServer( { key: fs.readFileSync( key ), cert: fs.readFileSync( cert ) }, handler ) } ) : null;
	fs.rmSync( folder, { recursive: true } );

	for ( const name of [ 'chrome', 'firefox' ] ) await t.test( name, { skip: made ? missing( name ) : 'openssl is missing' }, async () => {

		const x = await run( name, [ `localhost:${ secure.port }/game`, '--seconds', '1', '--json' ] );
		assert.equal( x.code, 0, x.err );
		assert.match( x.pages[ 0 ].address, /^https:/ );

	} );

	secure?.close();

} );

// What src/cli/firefox.js says about the port

test( 'firefox: nobody else can use the port', { skip: missing( 'firefox' ) }, async () => {

	const real = globalThis.WebSocket, page = `http://${ server.at }/game`;
	let address;
	globalThis.WebSocket = class extends real { constructor( url, ...more ) { super( url, ...more ); address = String( url ); } };
	const firefox = await openFirefox( findBrowser( 'firefox' ), { headless: true, flags: [], list: [ page ] } );
	globalThis.WebSocket = real;

	try {

		const { hostname, port } = new URL( address );
		assert.equal( hostname, '127.0.0.1' );

		// Only this computer: its other addresses do not answer

		const connects = ( host ) => new Promise( ( resolve ) => { const socket = net.connect( { host, port, timeout: 3000 } ).on( 'connect', () => resolve( true ) ).on( 'error', () => resolve( false ) ).on( 'timeout', () => resolve( false ) ); socket.unref(); } );
		assert.equal( await connects( '127.0.0.1' ), true );
		for ( const { address: other, internal, family } of Object.values( os.networkInterfaces() ).flat() ) if ( internal === false && family === 'IPv4' ) assert.equal( await connects( other ), false, other );

		// No web page: browsers always send the header `Origin`. And no address that only pretends to be this computer.

		const accepts = ( headers ) => new Promise( ( resolve ) => http.get( { host: '127.0.0.1', port, path: '/session', timeout: 2000, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13, 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } } )
			.on( 'upgrade', ( r, socket ) => { socket.destroy(); resolve( true ); } ).on( 'response', ( r ) => { r.resume(); resolve( false ); } ).on( 'timeout', function () { this.destroy(); resolve( false ); } ).on( 'error', () => resolve( false ) ) );
		assert.equal( await accepts( {} ), true );
		assert.equal( await accepts( { origin: 'http://localhost:1' } ), false );
		assert.equal( await accepts( { host: `evil.example:${ port }` } ), false );

		// No second session

		const second = new WebSocket( address ), answer = new Promise( ( resolve ) => second.addEventListener( 'message', ( { data } ) => resolve( JSON.parse( data ) ) ) );
		await new Promise( ( resolve ) => second.addEventListener( 'open', resolve ) );
		second.send( JSON.stringify( { id: 1, method: 'session.new', params: { capabilities: {} } } ) );
		const { error, message } = await answer;
		assert.equal( error, 'session not created', message );
		second.close();

		// Our own session goes on

		await firefox.go( page );
		assert.deepEqual( await firefox.ask( 'location.pathname' ), [ '/game' ] );

	} finally { await firefox.close(); }

} );

test( 'no screen', { skip: ( [ 'win32', 'darwin' ].includes( process.platform ) && 'this can only be seen on Linux' ) || names.every( ( x ) => missing( x ) ) && 'no browser' }, () => {

	const { status, stderr, stdout } = spawnSync( process.execPath, [ tool, server.at ], { encoding: 'utf8', env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } } );
	assert.equal( status, 2, stderr );
	assert.match( stderr, /^There is no screen here.*--headless.*\n$/ );
	assert.equal( stdout, '' );

} );
