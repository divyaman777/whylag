// The command itself, with the real browsers of this computer and without a window. All in one file, because node runs files side by side.
//   STUTTERSCOPE_CHROME_FLAGS  switches for Chrome and its relatives, separated by spaces
//   STUTTERSCOPE_BROWSERS      only these, for example "chrome,firefox"
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { findBrowser } from '../../src/cli/browsers.js';
import { serve } from './pages.mjs';

const tool = path.join( import.meta.dirname, '../../bin/stutterscope.mjs' ), windows = process.platform === 'win32';
const names = ( process.env.STUTTERSCOPE_BROWSERS ?? 'chrome,edge,chromium,firefox' ).split( ',' );
const chromeFlags = ( process.env.STUTTERSCOPE_CHROME_FLAGS ?? '' ).split( ' ' ).filter( Boolean );
const installed = ( name ) => { try { return findBrowser( name ); } catch { return null; } };
const ps = () => windows ? [] : spawnSync( 'ps', [ '-A', '-ww', '-o', 'pid=,ppid=,args=' ], { encoding: 'utf8', maxBuffer: 1e8 } ).stdout.split( '\n' );

const server = await serve();
test.after( () => server.close() );

/** Runs the command and checks that no folder and no program of it is left. `during` gets the running command. */
async function run( name, args, { during, flags = [], headless = true, env = {} } = {} ) {

	const folder = fs.mkdtempSync( path.join( windows ? os.tmpdir() : '/tmp', 'st-' ) ); // short, because Chrome puts a socket there, and their names have a limit
	const all = [ tool, ...args, '--browser', name, ...( headless ? [ '--headless' ] : [] ), ...[ ...( name === 'firefox' ? [] : chromeFlags ), ...flags ].map( ( x ) => `--browser-flag=${ x }` ) ];
	const child = spawn( process.execPath, all, { env: { ...process.env, TMPDIR: folder, TMP: folder, TEMP: folder, ...env }, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	const result = { out: '', err: '', profile: null };
	child.stdout.setEncoding( 'utf8' ).on( 'data', ( text ) => { result.out += text; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', ( text ) => { result.err += text; } );
	const end = new Promise( ( resolve ) => child.on( 'close', ( code ) => resolve( code ) ) );

	const says = async ( words ) => { for ( let i = 0; i < 1200 && words.test( result.err ) === false; i ++ ) await sleep( 50 ); assert.match( result.err, words ); };
	const browser = async () => { // the browser this command has started

		for ( let i = 0; i < 200; i ++ ) {

			const line = ps().find( ( x ) => x.trim().split( /\s+/ )[ 1 ] === String( child.pid ) && /stutterscope-/.test( x ) );
			if ( line ) { result.profile = line.match( /(?:--profile |--user-data-dir=)(\S+)/ )[ 1 ]; return parseInt( line ); }
			await sleep( 50 );

		}

	};

	if ( windows === false && ( during || name === 'firefox' ) ) result.pid = await browser();
	const work = during?.( { child, says, pid: result.pid } );
	result.code = await end;
	await work;

	assert.deepEqual( fs.readdirSync( folder ), [], 'a folder was left' );
	fs.rmSync( folder, { recursive: true } );
	if ( result.profile ) assert.equal( fs.existsSync( result.profile ), false, 'the profile was left' );
	assert.deepEqual( ps().filter( ( x ) => x.includes( result.profile ?? folder ) ), [], 'a program was left' );
	assert.doesNotMatch( result.err, /\n\s+at |UnhandledPromise/, 'no stack traces' );
	if ( args.includes( '--json' ) && result.code === 0 ) result.pages = JSON.parse( result.out );
	return result;

}

for ( const name of names ) {

	const found = installed( name ), skip = found === null && `${ name } is not installed`;
	const record = ( page, more = {} ) => run( name, [ `${ server.at }${ page }`, '--seconds', String( more.seconds ?? 2 ), '--json' ], more );
	const plays = ( result, address, frames = 5 ) => {

		assert.equal( result.code, 0, result.err );
		assert.match( result.pages[ 0 ].address, address );
		assert.ok( result.pages[ 0 ].drawnFrames >= frames, `${ result.pages[ 0 ].drawnFrames } frames` );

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
			assert.match( x.err, /Recording for 2 seconds/ );

		} );

		await t.test( 'text', async () => {

			const x = await run( name, [ `${ server.at }/game`, '--seconds', '1' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.out, /do not stand for real players/ );
			assert.match( x.out, /^Graphics: ./m );
			assert.match( x.out, /frames per second over/ );

		} );

		await t.test( '--skip leaves the start out', async () => {

			const x = await run( name, [ `${ server.at }/game`, '--seconds', '1', '--skip', '1.5', '--json' ] );
			plays( x, /game/ );
			assert.ok( x.pages[ 0 ].seconds < 2, `${ x.pages[ 0 ].seconds } seconds` );

		} );

	} );

	if ( name !== 'chrome' && name !== 'firefox' ) continue; // the relatives of Chrome are driven in the same way

	test( `${ name }: difficult pages`, { skip }, async ( t ) => {

		await t.test( 'another address follows', async () => plays( await record( '/redirect' ), /\/game$/ ) );
		await t.test( 'the page goes to another one', async () => plays( await record( '/away' ), /\/game$/ ) );
		await t.test( 'the page loads itself again', async () => plays( await record( '/reload' ), /\/reload$/ ) );
		await t.test( 'the page asks a question', async () => plays( await record( '/alert' ), /\/alert$/ ) );
		await t.test( 'the page does not want to be left', async () => plays( await record( '/leave' ), /\/leave$/ ) );
		await t.test( 'a frame of the same site', async () => plays( await record( '/frame' ), /127\.0\.0\.1:\d+\/game$/ ) );
		await t.test( 'a frame of another site', async () => plays( await record( '/other-frame' ), /localhost:\d+\/game$/ ) );
		await t.test( 'two games in one page', async () => { const x = await record( '/two' ); plays( x, /\/game\?/ ); assert.deepEqual( x.pages.map( ( p ) => p.address.split( '?' )[ 1 ] ).sort(), [ 'first', 'second' ] ); } );
		await t.test( 'the game uses our names itself', async () => plays( await record( '/own' ), /\/own$/ ) );
		await t.test( 'an error page that shows the game all the same', async () => plays( await record( '/game-with-404' ), /404$/ ) );
		await t.test( 'words from the page cannot command the terminal', async () => {

			const x = await run( name, [ `${ server.at }/evil`, '--seconds', '1' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.out, /evil/ );
			assert.doesNotMatch( x.out, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/ );

		} );
		await t.test( 'an endless loop', async () => {

			const begun = Date.now(), x = await record( '/loop' );
			assert.equal( x.code, 0, x.err );
			assert.ok( Date.now() - begun < 25000, 'it must not wait forever' );

		} );

	} );

	test( `${ name }: no answer, but the reason`, { skip }, async ( t ) => {

		await t.test( 'nothing is drawn', async () => fails( await record( '/nothing' ), /No game was seen/ ) );
		await t.test( 'no WebGL and no WebGPU', async () => fails( await record( '/no-webgl' ), /neither WebGL nor WebGPU/ ) );
		await t.test( 'not found', async () => fails( await record( '/missing' ), /did not open: the server answered 404/ ) );
		await t.test( 'a file to save', async () => fails( await record( '/file-to-save' ), /did not open/ ) );
		await t.test( 'the server hangs up', async () => fails( await record( '/hang-up' ), /did not open: the server closed the connection/ ) );
		await t.test( 'no server', async () => {

			const gone = await serve();
			gone.close();
			fails( await run( name, [ gone.at ] ), /did not open: nothing answers there/ );

		} );

	} );

	test( `${ name }: interruptions`, { skip }, async ( t ) => {

		const posix = { skip: windows && 'a program cannot send Ctrl+C on Windows' };

		await t.test( 'Ctrl+C prints the answer', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 1500 ); child.kill( 'SIGINT' ); child.kill( 'SIGINT' ); } } ); // npm passes it on a second time at once
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /Stopped after \d seconds/ );

		} );
		await t.test( 'Ctrl+C twice quits', posix, async () => fails( await record( '/game', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); child.kill( 'SIGINT' ); await sleep( 250 ); child.kill( 'SIGINT' ); await sleep( 250 ); child.kill( 'SIGINT' ); } } ), /./, 130 ) );
		await t.test( 'Ctrl+C before the page is open', posix, async () => fails( await run( name, [ `${ server.at }/never` ], { during: async ( { child } ) => { await sleep( 300 ); child.kill( 'SIGINT' ); } } ), /Stopped before there was an answer/, 130 ) );
		await t.test( 'the browser is killed', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { says, pid } ) => { await says( /Recording/ ); await sleep( 2500 ); process.kill( pid, 'SIGKILL' ); } } );
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /The browser was closed after \d seconds/ );

		} );

	} );

}

test( 'chrome: new tabs and workers', { skip: installed( 'chrome' ) === null && 'chrome is not installed' }, async ( t ) => {

	const record = ( page ) => run( 'chrome', [ `${ server.at }${ page }`, '--seconds', '3', '--json' ], { flags: [ '--disable-popup-blocking' ] } );
	const plays = ( x, address ) => { assert.equal( x.code, 0, x.err ); assert.match( x.pages[ 0 ].address, address ); assert.ok( x.pages[ 0 ].drawnFrames >= 5 ); };

	await t.test( 'a new tab', async () => plays( await record( '/popup' ), /\/game$/ ) );
	await t.test( 'a new tab that the page writes itself', async () => plays( await record( '/written' ), /\/written$/ ) );
	await t.test( 'a worker', async () => plays( await record( '/worker' ), /\/worker\.js$/ ) );

} );

test( 'a certificate that nobody has signed', async ( t ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'stutterscope-test-' ) ), [ key, cert ] = [ 'key', 'cert' ].map( ( x ) => path.join( folder, x ) );
	const made = spawnSync( 'openssl', [ 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost' ] ).status === 0;
	const secure = made ? await serve( { create: ( handler ) => https.createServer( { key: fs.readFileSync( key ), cert: fs.readFileSync( cert ) }, handler ) } ) : null;
	fs.rmSync( folder, { recursive: true } );

	for ( const name of [ 'chrome', 'firefox' ] ) await t.test( name, { skip: made === false ? 'openssl is missing' : names.includes( name ) === false || installed( name ) === null ? `${ name } is not installed` : false }, async () => {

		for ( const address of [ `localhost:${ secure.port }/game`, `https://127.0.0.1:${ secure.port }/game` ] ) {

			const x = await run( name, [ address, '--seconds', '1', '--json' ] );
			assert.equal( x.code, 0, x.err );
			assert.match( x.pages[ 0 ].address, /^https:/ );

		}

	} );

	secure?.close();

} );

test( 'no screen', { skip: [ 'win32', 'darwin' ].includes( process.platform ) && 'this can only be seen on Linux' }, async () => {

	const browser = installed( 'chrome' ) ?? installed( 'firefox' );
	if ( browser === null ) return;
	const { status, stderr, stdout } = spawnSync( process.execPath, [ tool, server.at ], { encoding: 'utf8', env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } } );
	assert.equal( status, 2 );
	assert.match( stderr, /^There is no screen here.*--headless.*\n$/ );
	assert.equal( stdout, '' );

} );
