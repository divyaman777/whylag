// The command itself, with the real browsers of this computer and without a window. All in one file, because node runs files side by side.
//   WHYLAG_CHROME_FLAGS  switches for Chrome and its relatives, separated by spaces
//   WHYLAG_BROWSERS      only these, for example "chrome,firefox". One that is missing is a mistake then. Without it, it is skipped.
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
import { nobodyPlayed, pressAll } from '../../src/cli/click.js';
import { openFirefox } from '../../src/cli/firefox.js';
import { open } from '../../src/cli/main.js';
import { serve } from './pages.mjs';

const tool = path.join( import.meta.dirname, '../../bin/whylag.mjs' ), windows = process.platform === 'win32';
const asked = process.env.WHYLAG_BROWSERS, names = ( asked ?? 'chrome,edge,chromium,firefox' ).split( ',' );
const chromeFlags = ( process.env.WHYLAG_CHROME_FLAGS ?? '' ).split( ' ' ).filter( Boolean );
const noScreen = [ 'win32', 'darwin' ].includes( process.platform ) === false && ! process.env.DISPLAY && ! process.env.WAYLAND_DISPLAY;

/** The reason to leave the tests of a browser out, or false. */
const missing = ( name ) => {

	if ( names.includes( name ) === false ) return `${ name } was not asked for`;
	let reason = false;
	try { findBrowser( name ); } catch { reason = `${ name } is not installed`; }
	if ( name === 'firefox' && noScreen ) reason ||= 'without a screen, Firefox has no WebGL on Linux (use xvfb-run)';
	if ( reason && asked !== undefined ) throw new Error( `WHYLAG_BROWSERS names ${ name }, but ${ reason }` );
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

// Sometimes a whole computer stands still for seconds. A test that fails in such a time says nothing, so it is made again.

let stood = 0, tick = Date.now();
setInterval( () => { stood = Math.max( stood, Date.now() - tick ); tick = Date.now(); }, 100 ).unref();

const patient = ( work ) => async ( t ) => {

	for ( let i = 0; ; i ++ ) {

		stood = 0;
		try { return await work( t ); } catch ( error ) { if ( stood < 1000 || i === 4 ) throw error; t.diagnostic( `once more, the computer stood still for ${ stood } ms: ${ error.message.split( '\n' )[ 0 ] }` ); }

	}

};

/** For a test with parts: each of them is patient. */
const inParts = ( work ) => ( t ) => work( { test: ( title, ...more ) => t.test( title, ...more.slice( 0, - 1 ), patient( more.at( - 1 ) ) ) } );

/** Runs the command and checks that no folder and no program of it is left. `during` gets the running command. */
async function run( name, args, { during, flags = [], headless = true, env = {} } = {} ) {

	const folder = fs.mkdtempSync( path.join( windows ? os.tmpdir() : '/tmp', 'st-' ) ); // short, because Chrome puts a socket there, and their names have a limit
	const all = [ tool, ...args, '--browser', name, ...( headless ? [ '--headless' ] : [] ), ...[ ...( name === 'firefox' ? [] : chromeFlags ), ...flags ].map( ( x ) => `--browser-flag=${ x }` ) ];
	const begun = Date.now(), child = spawn( process.execPath, all, { env: { ...process.env, TMPDIR: folder, TMP: folder, TEMP: folder, ...env }, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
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

			const profile = /(?:--profile |--user-data-dir=)(\S*whylag-\S+)/, line = ps().find( ( x ) => x.trim().split( /\s+/ )[ 1 ] === String( child.pid ) && profile.test( x ) );
			if ( line ) { result.profile = line.match( profile )[ 1 ]; return parseInt( line ); }
			await sleep( 50 );

		}

	};

	if ( windows === false && ( during || name === 'firefox' ) ) result.pid = await browser();
	const work = during?.( { child, says, pid: result.pid } );
	work?.catch( () => {} ); // if it fails, that is told below
	result.code = await end;
	result.seconds = ( Date.now() - begun ) / 1000;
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

	test( `${ name }: a game`, { skip }, inParts( async ( t ) => {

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
			assert.equal( /the processor did the work of the graphics chip/.test( x.out ), /^Graphics: .*(SwiftShader|llvmpipe|Basic Render)/mi.test( x.out ) );
			assert.doesNotMatch( x.out, /hardware acceleration/, 'nobody has to check a driver because this command opens no window' );
			assert.match( x.out, /frames per second over/ );

		} );

		await t.test( 'WebGPU', async ( t ) => {

			const x = await record( '/webgpu', { seconds: 3 } ); // drawn by the processor, it needs a moment
			if ( x.code === 1 && /No game was seen/.test( x.err ) && ( name === 'firefox' || process.platform !== 'linux' ) ) return t.skip( 'this browser has no adapter for WebGPU here' );
			plays( x, /webgpu$/ );
			const { drawnFrames, frames } = x.pages[ 0 ];
			assert.ok( drawnFrames > 0.5 * frames, `the graphics device was lost: only ${ drawnFrames } of ${ frames } frames drew something` );
			assert.deepEqual( x.pages[ 0 ].canvas, [ 300, 150 ] );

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

	} ) );

	if ( name !== 'chrome' && name !== 'firefox' ) continue; // the relatives of Chrome are driven in the same way

	test( `${ name }: what happens over time`, { skip }, inParts( async ( t ) => {

		await t.test( 'a game that is slow at first and makes its picture smaller then', async () => {

			const { code, out, err } = await run( name, [ `${ server.at }/warms-up`, '--seconds', '8' ] );
			assert.equal( code, 0, err );
			assert.match( out, /\nSlowest: second [12] to [456], (\d|1\d|2[0-5]) frames per second\.\n/ ); // it is slow for four seconds, and a busy computer needs a moment before
			assert.match( out, /\nThe picture changed its size in second [456], from 300 x 150 to 150 x 150\.\n/ );
			assert.match( out, /, picture 150 x 150\n/ );

		} );

		await t.test( 'a frame that is scrolled out of sight', async () => {

			for ( const page of name === 'chrome' ? [ '/other-scrolled' ] : [ '/scrolled', '/other-scrolled' ] ) { // Chrome goes on with a frame of the same site

				const x = await record( page, { seconds: 9 } ), [ { timeline, longestFrameMs } ] = x.pages, missing = x.pages[ 0 ].missing.filter( ( m ) => m.why !== 'start' );
				const seen = JSON.stringify( { missing: x.pages[ 0 ].missing, longestFrameMs, timeline } );
				plays( x, /\/game$/ );
				assert.deepEqual( missing.map( ( m ) => m.why ), [ name === 'firefox' && page === '/other-scrolled' ? 'away' : 'unseen' ], seen );
				assert.ok( missing[ 0 ].seconds > 3 && missing[ 0 ].seconds < 5 && longestFrameMs < 1000, seen );
				assert.ok( timeline.length > 6 && timeline.filter( ( s ) => s.frames === 0 ).length >= 2, seen );

			}

		} );

	} ) );

	test( `${ name }: difficult pages`, { skip }, inParts( async ( t ) => {

		await t.test( 'another address follows', async () => plays( await record( '/redirect' ), /\/game$/ ) );
		await t.test( 'the page goes to another one', async () => plays( await record( '/away', { seconds: 2 } ), /\/game$/ ) );
		await t.test( 'the page loads itself again', async () => {

			const x = await record( '/reload', { seconds: 5.5 } );
			plays( x, /\/reload$/ );
			assert.equal( x.pages.length, 2, 'what was recorded before stays' );
			assert.match( x.pages[ 0 ].notes[ 0 ], /^\d\.\d of 5\.5 s are missing, because the page was loaded again after \d\.\d s\. That starts a new recording\.$/ );

		} );
		await t.test( 'the page asks a question', async () => plays( await record( '/alert' ), /\/alert$/ ) );
		await t.test( 'the page does not want to be left', async () => plays( await record( '/leave' ), /\/leave$/ ) );
		await t.test( 'a frame of the same site', async () => plays( await record( '/frame' ), /127\.0\.0\.1:\d+\/game$/ ) );
		await t.test( 'a frame of another site', async () => plays( await record( '/other-frame' ), /localhost:\d+\/game$/ ) );
		await t.test( 'two games in one page', async () => { const x = await record( '/two' ); plays( x, /\/game\?/ ); assert.deepEqual( x.pages.map( ( p ) => p.address.split( '?' )[ 1 ] ).sort(), [ 'first', 'second' ] ); } );
		await t.test( 'the game uses our names itself', async () => plays( await record( '/own' ), /\/own$/ ) );
		await t.test( 'an error page that shows the game all the same', async () => plays( await record( '/game-with-404' ), /404$/ ) );
		await t.test( 'an error page that shows the game later', async () => plays( await record( '/late-404' ), /404$/ ) );
		await t.test( 'a page that checks the browser first', async () => plays( await record( '/check' ), /check$/ ) );
		await t.test( 'the keyboard is in the game', async () => plays( await record( '/keyboard' ), /keyboard\?true$/ ) );
		await t.test( 'an old library changes how values become text', async () => plays( await record( '/old-library' ), /old-library$/ ) );
		await t.test( 'a file from the page does not stay', async () => {

			const home = fs.mkdtempSync( path.join( os.tmpdir(), 'whylag-test-' ) ), file = `whylag-test-${ Math.random() }.zip`, isLinux = process.platform === 'linux'; // the others do not ask HOME where the downloads are
			folders.add( home );
			plays( await record( `/saves?${ file }`, { seconds: 2, env: isLinux && name !== 'firefox' ? { HOME: home } : {} } ), /saves/ );
			const found = fs.readdirSync( home, { recursive: true } ).filter( ( x ) => x.includes( file ) );
			for ( const x of [ os.homedir(), path.join( os.homedir(), 'Downloads' ) ] ) if ( fs.existsSync( path.join( x, file ) ) ) found.push( x ); // the real folders of this person are nobody's business, so only this one name is looked for
			fs.rmSync( home, { recursive: true } );
			assert.deepEqual( found, [] );

		} );
		await t.test( 'a proxy that knows nothing of this computer', async () => {

			const proxy = 'http://127.0.0.1:9';
			plays( await record( '/game', { env: { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: '' } } ), /game$/ );

		} );
		await t.test( 'a name and a password in the address', async () => {

			const x = await run( name, [ `http://ann:secret@${ server.at }/private`, '--seconds', '1', '--json' ] );
			plays( x, /private$/ );
			assert.doesNotMatch( x.out + x.err, /secret/ );

		} );
		await t.test( 'a file', async () => {

			const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'whylag test ' ) ), file = path.join( folder, 'my game.html' ); // with spaces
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
		await t.test( 'a page cannot put sentences into the answer', async () => {

			const text = await run( name, [ `${ server.at }/forged`, '--seconds', '1' ] ), json = await record( '/forged' );
			assert.equal( text.code, 0, text.err );
			assert.match( text.out, /The page's own JavaScript[^]*These functions took the most time/ );
			assert.match( text.out + text.err, /evil/ );
			for ( const line of ( text.out + text.err ).split( '\n' ) ) assert.doesNotMatch( line.replace( /"[^"]*"/g, '' ), /evil|Update|All is well/, 'only in quotes' );

			const look = ( x, key ) => { if ( typeof x === 'string' ) assert.ok( x.includes( 'evil' ) === false || [ 'gpu', 'name' ].includes( key ), `${ key }: ${ x }` ); else for ( const [ name, y ] of Object.entries( x ?? {} ) ) { assert.doesNotMatch( name, /evil/ ); look( y, name ); } };
			look( json.pages );

		} );
		await t.test( 'a page has broken the recorder', async () => fails( await record( '/broken-recorder' ), /Something in this page has changed the recorder.* So there is no answer\./ ) );
		await t.test( 'a slow server', async () => plays( await record( '/slow' ), /\/slow$/ ) );
		await t.test( 'the threads of the game never answer', async () => {

			const x = await record( '/threads' ), y = await record( '/threads-script' );
			plays( x, /threads$/ );
			assert.match( x.pages[ 0 ].gpuTest?.text ?? x.pages[ 0 ].notes.join( ' ' ), /^GPU test: /, 'the game still runs after the recording' );
			assert.equal( y.pages[ 0 ].functions?.[ 0 ].name, 'findPaths', y.err );

			// If the command waited for a thread, it would take 30 seconds more. On GitHub's Windows computers, Firefox needs up to 24 seconds for this game.

			for ( const { seconds } of [ x, y ] ) assert.ok( seconds < ( windows ? 45 : 25 ), `${ seconds } seconds` );

		} );
		await t.test( 'the game stands still when the recording ends', async () => {

			const x = await record( '/freeze', { seconds: 2 } );
			plays( x, /\/freeze$/ );
			assert.ok( x.pages[ 0 ].longestFrameMs > 6500, `${ x.pages[ 0 ].longestFrameMs } ms` );

		} );
		await t.test( 'an endless loop', async () => {

			// Only Chrome can stop it. In Firefox, the command waits until somebody presses Ctrl+C, or for 30 seconds.

			if ( name === 'firefox' && windows ) return fails( await record( '/loop' ), /The page has not answered for 30 seconds.*endless loop/ );
			if ( name === 'firefox' ) return fails( await record( '/loop', { during: async ( { child, says } ) => { await says( /does not answer at the moment.*Ctrl\+C/ ); child.kill( 'SIGINT' ); } } ), /Stopped after \d+ seconds\. The page has not answered for 3 seconds.*endless loop/, 130 );
			const x = await record( '/loop' );
			plays( x, /\/loop$/ );
			assert.ok( x.pages[ 0 ].longestFrameMs > 1000, `${ x.pages[ 0 ].longestFrameMs } ms` );

		} );

	} ) );

	test( `${ name }: the functions that take the time`, { skip }, inParts( async ( t ) => {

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

	} ) );

	test( `${ name }: the GPU is tested at the end if the recorder recommends it`, { skip }, inParts( async ( t ) => {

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
			assert.ok( x.pages[ 0 ].notes.includes( 'The GPU test did not work: "WhyLag: not today."' ), x.pages[ 0 ].notes.join( ' ' ) );

		} );
		await t.test( 'Ctrl+C during the test', { skip: windows && 'a program cannot send Ctrl+C on Windows' }, async () => {

			const x = await record( '/gpu-hangs', { during: async ( { child, says } ) => { await says( /Testing the GPU/ ); child.kill( 'SIGINT' ); } } );
			tests( x, /hangs$/ );
			assert.equal( x.pages[ 0 ].gpuTest, null );
			assert.doesNotMatch( x.pages[ 0 ].notes.join( ' ' ), /Stopped after/, 'the recording itself was not stopped early' );

		} );
		await t.test( 'Ctrl+C while it waits for a slow moment', { skip: windows && 'a program cannot send Ctrl+C on Windows' }, async () => {

			const x = await record( '/gpu-waits', { during: async ( { child, says } ) => { await says( /Waiting up to 20 seconds for a slow moment/ ); child.kill( 'SIGINT' ); } } );
			plays( x, /waits$/ );
			assert.doesNotMatch( x.err, /Testing the GPU/ );
			assert.equal( x.pages[ 0 ].gpuTest, null );
			assert.doesNotMatch( x.pages[ 0 ].notes.join( ' ' ), /Stopped after/, 'the recording itself was not stopped early' );

		} );

	} ) );

	test( `${ name }: no answer, but the reason`, { skip }, inParts( async ( t ) => {

		await t.test( 'nothing is drawn', async () => fails( await record( '/nothing' ), /No game was seen.*still loading.*--skip/ ) );
		if ( name === 'firefox' ) await t.test( 'a worker', async () => fails( await record( '/worker' ), /Firefox does not let this tool into workers/ ) );
		await t.test( 'no WebGL and no WebGPU', async () => fails( await record( '/no-webgl' ), /neither WebGL nor WebGPU/ ) );
		if ( name !== 'firefox' ) await t.test( 'a name and a password are missing', async () => fails( await record( '/private' ), /asks for a name and a password/ ) ); // Firefox waits a minute for them
		await t.test( 'not found', async () => fails( await record( '/missing' ), /did not open: the server answered 404/ ) );

	} ) );

	test( `${ name }: a game that waits for a button`, { skip }, inParts( async ( t ) => {

		const waits = /^Nobody clicked or pressed a key\. If the game waits for a start button, this is its waiting screen\./, says = ( x ) => x.pages[ 0 ].notes.filter( ( note ) => waits.test( note ) );
		const click = ( page, ...texts ) => run( name, [ `${ server.at }${ page }`, '--seconds', '2', '--json', ...texts.flatMap( ( text ) => [ '--click', text ] ) ] );

		// The address ends with "true" if the browser takes it for the click of a person. Only then may a page play sound.

		const starts = ( x, address = /\/start\?true$/ ) => {

			plays( x, address );
			assert.equal( x.pages[ 0 ].main, 'script' );
			assert.equal( x.pages[ 0 ].functions?.[ 0 ].name, 'playLevel', JSON.stringify( x.pages[ 0 ].functions ) );
			assert.deepEqual( says( x ), [] );

		};

		await t.test( 'nobody presses it', async () => {

			const x = await click( '/start' );
			plays( x, /\/start$/ );
			assert.deepEqual( says( x ).map( ( note ) => note.replace( waits, '' ) ), [ ' The option --click can press a button. These can be seen: "Start the ride".' ] );
			assert.notEqual( x.pages[ 0 ].functions?.[ 0 ].name, 'playLevel' );

		} );
		await t.test( '--click presses it', async () => { const x = await click( '/start', 'start the RIDE' ); starts( x ); assert.match( x.err, /^Waiting for "start the RIDE"\.\nClicked "Start the ride"\.\nRecording for 2 seconds/ ); } );
		await t.test( 'it comes late, and only what follows is recorded', async () => { const x = await click( '/start-late', 'Start the ride' ); starts( x, /\/start-late\?true$/ ); assert.ok( x.pages[ 0 ].seconds < 3.5, `${ x.pages[ 0 ].seconds } s` ); } );
		await t.test( 'two buttons', async () => starts( await click( '/menu', 'Play', 'Level 1' ), /\/menu\?true$/ ) );
		await t.test( 'in a frame of another site', async () => starts( await click( '/other-frame?start', 'Start the ride' ), /localhost:\d+\/start\?true$/ ) );
		await t.test( 'it leads to another page', async () => { const x = await click( '/link', 'Play now' ); plays( x, /\/game$/ ); assert.deepEqual( says( x ), [], 'this page has never been touched, but somebody has clicked' ); } );
		await t.test( 'names from the page stay in quotes', async () => {

			const x = await run( name, [ `${ server.at }/evil-button`, '--seconds', '1' ] );
			assert.match( x.out, /These can be seen: "Options '2'"\.\n/ );
			assert.doesNotMatch( x.out + x.err, /evil|reboot/ );

		} );
		await t.test( 'Ctrl+C meanwhile', { skip: windows && 'a program cannot send Ctrl+C on Windows' }, async () => fails( await run( name, [ `${ server.at }/game`, '--click', 'Start' ], { during: async ( { child, says } ) => { await says( /Waiting for "Start"/ ); child.kill( 'SIGINT' ); } } ), /Stopped before there was an answer/, 130 ) );

	} ) );

	// The next tests use the functions of the command. The command itself would start a browser for each of these pages, and wait a minute for a button that never comes.

	const inBrowser = ( work ) => inParts( async ( t ) => {

		const browser = await ( name === 'firefox' ? openFirefox( findBrowser( name ), { headless: true, flags: [], list: [], each: 1 } ) : openChrome( findBrowser( name ), { headless: true, sandbox: true, flags: chromeFlags, each: 1 } ) );

		const visit = async ( html, text, { patience = 6, host = '127.0.0.1' } = {} ) => {

			const steps = [];
			await open( browser, [ `http://${ host }:${ server.port }/any?${ encodeURIComponent( html ) }` ] );
			const problem = await pressAll( browser, [ text ], { patience, doubt: 0.5, say: ( x ) => steps.push( x ) } ).then( () => null, ( { message } ) => message.replace( /^.* could not be pressed within \d+ seconds: /, '' ) );
			await sleep( 100 );
			return { problem, steps, clicked: ( await browser.ask( 'globalThis.clicked' ) )[ 0 ] };

		};

		try { await work( t, browser, visit ); } finally { await browser.close(); }

	} );

	test( `${ name }: which element is pressed`, { skip }, inBrowser( async ( t, browser, visit ) => {

		for ( const [ title, html, text = 'Start' ] of [
			[ 'a button', '<button id="yes">Start</button>' ],
			[ 'letters, spaces and signs do not matter', '<button id="yes"> \u25B6\u00a0START   the\n<b>ride</b> \u2192</button>', 'start the ride' ],
			[ 'not another word', '<button id="no">Restart</button><button id="no2">Starting guide</button><button id="yes">Start now</button>', 'start' ],
			[ 'the same text before a longer one', '<button id="no">Start the tutorial</button><button id="yes">Start</button>' ],
			[ 'the shortest one', '<button id="no">Start the long tutorial</button><button id="yes">Start game</button>' ],
			[ 'a button before a headline', '<h1 id="no">Start</h1><button id="yes">Start</button>' ],
			[ 'a link', '<a href="#x" id="yes">Start</a>' ],
			[ 'a link over two lines', '<p style="width: 300px; font: 20px monospace">Here is some text before it <a href="#x" id="yes">Start the whole ride right now</a></p>', 'Start the whole ride right now' ],
			[ 'the value of an input', '<input type="submit" id="yes" value="Start">' ],
			[ 'aria-label', '<button id="yes" aria-label="Start"><svg width="20" height="20"><path d="M0 0h20v20z"/></svg></button>' ],
			[ 'title', '<div id="yes" title="Start" style="width: 50px; height: 50px; background: red"></div>' ],
			[ 'the text of a picture', '<button id="yes"><img alt="Start" width="50" height="50" src="data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>"></button>' ],
			[ 'a <div> that looks like a button', '<div style="cursor: pointer" id="yes"><span>Start</span></div><p id="no">Start</p>' ],
			[ 'one with the same text is hidden', '<button id="no" style="display: none">Start</button><button id="no2" style="visibility: hidden">Start</button><button id="no3" style="opacity: 0">Start</button><button id="yes">Start</button>' ],
			[ 'one with the same text is covered by a dialog', '<button id="no">Start</button><div style="position: fixed; inset: 0; background: red"><p id="no2">Ready?</p><button id="yes">Start</button></div>' ],
			[ 'one with the same text is disabled', '<button id="no" disabled>Start</button><button id="yes">Start</button>' ],
			[ 'only for screen readers', '<a href="#x" id="no" style="position: absolute; left: -9999px">Start</a><button id="yes">Start</button>' ],
			[ 'far down in the page, which scrolls slowly', '<style>html { scroll-behavior: smooth }</style><p style="height: 5000px">x</p><button id="yes">Start</button>' ],
			[ 'the middle is covered', '<button id="yes" style="position: absolute; left: 0; top: 0; width: 200px; height: 50px">Start</button><div id="no" style="position: absolute; left: 80px; top: 0; width: 40px; height: 50px; background: red"></div>' ],
			[ 'in a web component', '<div id="yes"></div><script>document.getElementById( "yes" ).attachShadow( { mode: "open" } ).innerHTML = "<button><slot></slot>Start</button>";</script>' ],
			[ 'a text inside a web component', '<div id="yes">Start</div><script>document.getElementById( "yes" ).attachShadow( { mode: "open" } ).innerHTML = "<button><slot></slot></button>";</script>' ],
			[ 'a language without spaces', '<button id="yes">\u30b2\u30fc\u30e0\u30b9\u30bf\u30fc\u30c8</button>', '\u30b9\u30bf\u30fc\u30c8' ],
			[ 'a text that lets the mouse through', '<canvas id="yes" style="position: fixed; inset: 0; width: 100%; height: 100%"></canvas><div id="no" style="position: fixed; inset: 0; pointer-events: none; text-transform: uppercase"><p>Click to start</p></div>', 'click to start' ],
			[ 'only a sign', '<button id="no">x</button><button id="yes">\u25B6</button>', '\u25B6' ],
			[ 'it moves up and down without an end', '<style>@keyframes a { to { transform: translateY( 9px ) scale( 1.1 ) } }</style><button id="yes" style="animation: a 0.5s infinite alternate">Start</button>' ],
			[ 'the page has broken functions of the browser', '<button id="yes">Start</button><script>Element.prototype.matches = Element.prototype.closest = Array.prototype.map = String.prototype.normalize = document.elementFromPoint = () => { throw new Error( "broken" ); };</script>' ],
			[ 'the page swallows the events', '<button id="yes">Start</button><script>for ( const type of [ "pointerdown", "mousedown" ] ) addEventListener( type, ( e ) => e.stopImmediatePropagation(), true );</script>' ],
			[ 'it is ready after a while', '<button id="yes" disabled>Start</button><div id="no" style="position: fixed; inset: 0; background: red"></div><script>setTimeout( () => { document.getElementById( "yes" ).disabled = false; }, 400 ); setTimeout( () => document.getElementById( "no" ).remove(), 900 );</script>' ]
		] ) await t.test( title, async () => { const x = await visit( html, text ); assert.deepEqual( [ x.problem, x.clicked ], [ null, [ 'yes', true ] ], x.steps.join( ' ' ) ); } );

	} ) );

	test( `${ name }: why a button cannot be pressed`, { skip }, inBrowser( async ( t, browser, visit ) => {

		for ( const [ title, html, words ] of [
			[ 'missing', '<p>Welcome</p>', /^there is nothing with this text\. No button can be seen\. If it is drawn inside the picture/ ],
			[ 'missing, but there are others', '<a href="#x">About us</a><button>Play</button><button>Play</button><div style="cursor: pointer"><b>Options</b></div><button hidden>No</button><input type="password" value="secret">', /^there is nothing with this text\. These buttons can be seen: "Play", "Options", "About us"\.$/ ],
			[ 'a better one is disabled', '<button disabled>Start game</button><button>Start the tutorial</button><a href="#x" style="position: absolute; left: -9999px">Skip</a>', /^it is disabled\. These buttons can be seen: "Start the tutorial"\.$/ ],
			[ 'only in a script', '<script>const x = "Start";</script>', /^there is nothing with this text/ ],
			[ 'disabled', '<fieldset disabled><button>Start</button></fieldset>', /^it is disabled\.$/ ],
			[ 'disabled by its style', '<button style="pointer-events: none">Start</button>', /^it is disabled\.$/ ],
			[ 'covered', '<button>Start</button><div id="loading" class="dark" style="position: fixed; inset: 0; background: red"></div>', /^it is covered by div#loading\.dark\.$/ ],
			[ 'invisible', '<button style="opacity: 0">Start</button>', /^it is invisible\.$/ ]
		] ) await t.test( title, async () => { const x = await visit( html, 'Start', { patience: 1 } ); assert.match( x.problem ?? '', words ); assert.equal( x.clicked, undefined, 'nothing else may be pressed' ); } );

	} ) );

	test( `${ name }: a button in a frame`, { skip }, inBrowser( async ( t, browser, visit ) => {

		// The page around it can scale the frame, and something can lie on top of it. The frame itself cannot know that.

		for ( const [ title, host, inside ] of [ [ 'of the same origin', 'a.localhost', 'a.localhost' ], [ 'of the same site', 'a.localhost', 'x.a.localhost' ], [ 'of another site', '127.0.0.1', 'localhost' ] ] ) await t.test( title, async () => {

			const inner = `http://${ inside }:${ server.port }/any?${ encodeURIComponent( '<p style="height: 900px">x</p><button id="yes" style="margin-left: 60px">Start</button><button id="no">Stop</button>' ) }`;
			const outer = ( more ) => `<p style="height: 1200px">x</p><iframe id="frame" src="${ inner }" style="border: 9px solid; padding: 13px; transform: scale( 0.7 ); width: 400px; height: 300px"></iframe>${ more }`;
			const free = await visit( outer( '' ), 'Start', { host } ), covered = await visit( outer( '<div id="cookies" style="position: fixed; inset: 0; background: red"></div>' ), 'Start', { host, patience: 1 } );
			assert.deepEqual( [ free.problem, free.clicked ], [ null, [ 'yes', true ] ], free.steps.join( ' ' ) );
			assert.match( covered.problem ?? '', /^it is covered by div#cookies\./ );
			assert.equal( covered.clicked, undefined );

		} );

	} ) );

	test( `${ name }: has anybody touched the page?`, { skip }, inBrowser( async ( t, browser ) => {

		const isPage = ( view ) => view.parent === null, press = async ( which ) => { const { mouse } = ( await browser.views() ).find( which ); await mouse.down( 30, 30 ); await mouse.up( 30, 30 ); };

		for ( const [ i, [ title, page, isUntouched, touch ] ] of [
			[ 'nobody, and there is a frame of another site', '/other-frame', true ],
			[ 'somebody, and the game is in a worker', '/worker', false, () => press( isPage ) ],
			[ 'somebody in a frame of another site', '/other-frame', false, () => press( ( view ) => isPage( view ) === false ) ],
			[ 'a click has led to a page of another site', '/other-link', false, () => pressAll( browser, [ 'Play now' ] ) ],
			[ 'the page is a new one now, and nobody knows why', '/reload', false, async () => { for ( let i = 0; i < 100 && ( await browser.ask( 'sessionStorage.again' ) ).includes( '1' ) === false; i ++ ) await sleep( 100 ); } ]
		].entries() ) await t.test( title, async () => {

			await open( browser, [ `http://site${ i }.localhost:${ server.port }${ page }` ] ); // always another site, because browsers remember a click for the next page of the same one
			const opened = Date.now();
			await sleep( 500 );
			await touch?.();
			await sleep( 500 );
			assert.equal( ( await nobodyPlayed( browser, opened ) ).startsWith( 'Nobody clicked' ), isUntouched );

		} );

	} ) );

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

	test( `${ name }: interruptions`, { skip }, inParts( async ( t ) => {

		const posix = { skip: windows && 'a program cannot send Ctrl+C on Windows' };

		await t.test( 'Ctrl+C prints the answer', posix, async () => {

			const x = await record( '/game', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 1200 ); child.kill( 'SIGINT' ); child.kill( 'SIGINT' ); } } ); // npm passes it on a second time at once
			plays( x, /game/ );
			assert.match( x.pages[ 0 ].notes.join(), /Stopped after \d seconds?\./ );

		} );
		await t.test( 'Ctrl+C while the game hangs', posix, async () => {

			const x = await record( '/hangs-later', { seconds: 60, during: async ( { child, says } ) => { await says( /Recording/ ); await sleep( 5000 ); child.kill( 'SIGINT' ); } } );
			plays( x, /hangs-later$/ );
			assert.ok( x.seconds < 25, `${ x.seconds } s` );
			if ( name === 'firefox' ) assert.match( x.pages[ 0 ].notes[ 0 ], /^Stopped after \d seconds\. The page has not answered for 3 seconds.*endless loop/ );
			else assert.ok( x.pages[ 0 ].longestFrameMs > 2000, `${ x.pages[ 0 ].longestFrameMs } ms` );

		} );
		await t.test( 'Ctrl+C twice quits', posix, async () => {

			// After the first one, the command waits for the last look at a page that hangs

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

	} ) );

}

test( 'chrome: new tabs and workers', { skip: missing( 'chrome' ) }, inParts( async ( t ) => {

	const record = ( page, seconds = 2 ) => run( 'chrome', [ `${ server.at }${ page }`, '--seconds', String( seconds ), '--json' ], { flags: [ '--disable-popup-blocking' ] } );
	const plays = ( x, address ) => { assert.equal( x.code, 0, x.err ); assert.match( x.pages[ 0 ].address, address ); assert.ok( x.pages[ 0 ].drawnFrames > 1 ); };

	await t.test( 'a new tab', async () => plays( await record( '/popup' ), /\/game$/ ) );
	await t.test( 'a new tab that covers the game for some seconds', async () => {

		const x = await record( '/covered', 7 ), [ { missing, timeline } ] = x.pages, { why, seconds } = missing.find( ( m ) => m.why !== 'start' ) ?? {};
		plays( x, /\/covered$/ );
		assert.deepEqual( [ why, seconds > 2 && seconds < 5 ], [ 'hidden', true ], `${ seconds } seconds` );
		// The last second can be a rest of some milliseconds without a picture
		const missed = timeline.filter( ( s ) => s.recordedMs === 0 ), later = timeline.slice( timeline.indexOf( missed[ 0 ] ) );
		assert.ok( missed.length >= 2 && later.some( ( s ) => s.frames > 0 ), JSON.stringify( timeline ) );

	} );
	await t.test( 'a new tab that the page writes itself', async () => plays( await record( '/written' ), /\/written$/ ) );
	await t.test( 'a worker', async () => {

		const x = await record( '/worker' );
		plays( x, /\/worker\.js$/ );
		assert.equal( x.pages[ 0 ].main, 'script' );
		assert.equal( x.pages[ 0 ].functions?.[ 0 ]?.name, 'findPaths', JSON.stringify( x.pages[ 0 ].functions ) );

	} );

} ) );

test( 'chrome: pages that the browser does not simply open', { skip: missing( 'chrome' ) }, patient( async ( t ) => {

	// This name leads to our server, but not with https, and all others lead nowhere

	const gone = await serve(), dangerous = 'http://game.example.com:8080/game';
	gone.close();
	const visit = ( address, ...flags ) => run( 'chrome', [ address, '--seconds', '1', `--browser-flag=--host-resolver-rules=MAP game.example.com:80 ${ server.at }, MAP game.example.com:8080 ${ server.at }, MAP game.example.com:443 ${ gone.at }, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, ...flags ] );

	for ( const [ address, words, ...flags ] of [
		[ dangerous, /^http:\/\/game\.example\.com:8080\/game did not open: this browser warns of this page, so it was not opened\.$/m, `--browser-flag=--mark_as_phishing=${ dangerous }` ], // Chrome's own switch for tests
		[ 'game.example.com/game', /^http:\/\/game\.example\.com\/game did not open: this browser asks first whether to open it, probably because it has no https\./m ]
	] ) {

		const x = await visit( address, ...flags );
		if ( x.code === 0 ) { t.diagnostic( `this version of Chrome opens ${ address } at once` ); continue; }
		assert.match( x.err, words );
		assert.equal( x.code, 1 );

	}

} ) );

test( 'a certificate that nobody has signed', inParts( async ( t ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'whylag-test-' ) ), [ key, cert ] = [ 'key', 'cert' ].map( ( x ) => path.join( folder, x ) );
	const made = spawnSync( 'openssl', [ 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost' ] ).status === 0;
	const secure = made ? await serve( { create: ( handler ) => https.createServer( { key: fs.readFileSync( key ), cert: fs.readFileSync( cert ) }, handler ) } ) : null;
	fs.rmSync( folder, { recursive: true } );

	for ( const name of [ 'chrome', 'firefox' ] ) await t.test( name, { skip: made ? missing( name ) : 'openssl is missing' }, async () => {

		const x = await run( name, [ `localhost:${ secure.port }/game`, '--seconds', '1', '--json' ] );
		assert.equal( x.code, 0, x.err );
		assert.match( x.pages[ 0 ].address, /^https:/ );

		// Only the game itself may have one. Else somebody in the same Wi-Fi could replace a script that the game loads from the internet. The address of
		// the other server leads to this computer too, but the command does not know that.

		for ( const address of [ `localhost:${ secure.port }/foreign?${ secure.port }`, `http://${ server.at }/foreign?${ secure.port }` ] ) {

			const y = await run( name, [ address, '--seconds', '1', '--json' ] );
			assert.equal( y.code, 0, y.err );
			assert.match( y.pages[ 0 ].address, /foreign\?refused$/ );

		}

		// Development servers often lead from http to https on another port. Firefox can only make an exception for an address that is known before.

		const moved = await run( name, [ `${ server.at }/to?https://localhost:${ secure.port }/game`, '--seconds', '1', '--json' ] );
		if ( name === 'firefox' ) assert.match( moved.err, /leads to a page whose certificate is not valid.* So give the https address itself\.\n$/ );
		assert.equal( moved.code, name === 'firefox' ? 1 : 0, moved.err );

		if ( windows ) return; // it does not reach this computer with such an address
		const z = await run( name, [ `https://[::ffff:127.0.0.1]:${ secure.port }/game`, '--seconds', '1' ] );
		assert.match( z.err, /its certificate is not valid\. That is only accepted for addresses on this computer\.\n$/ );
		assert.equal( z.code, 1 );

	} );

	secure?.close();

} ) );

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

// Chrome puts a socket there, and their names have a limit. The folder must be free of its leftovers too.

test( 'chrome: a temporary folder with a long name', { skip: windows ? 'Windows has no such sockets' : missing( 'chrome' ) }, patient( async () => {

	const folder = fs.mkdtempSync( path.join( '/tmp', 'st-' ) ), long = path.join( folder, 'x'.repeat( 80 ) );
	folders.add( folder );
	fs.mkdirSync( long );
	const x = await run( 'chrome', [ `${ server.at }/game`, '--seconds', '1', '--json' ], { env: { TMPDIR: long } } );
	assert.equal( x.code, 0, x.err );
	assert.deepEqual( fs.readdirSync( long ), [] );
	fs.rmSync( folder, { recursive: true } );

} ) );

test( 'no screen', { skip: ( [ 'win32', 'darwin' ].includes( process.platform ) && 'this can only be seen on Linux' ) || names.every( ( x ) => missing( x ) ) && 'no browser' }, () => {

	const { status, stderr, stdout } = spawnSync( process.execPath, [ tool, server.at ], { encoding: 'utf8', env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } } );
	assert.equal( status, 2, stderr );
	assert.match( stderr, /^There is no screen here.*--headless.*\n$/ );
	assert.equal( stdout, '' );

} );
