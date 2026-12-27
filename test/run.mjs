// node test/run.mjs [chrome|edge|firefox|safari|path of a browser] [page ...|all] [--hidden] [--repeat 3] [--raw file]
//
// Opens test pages in an installed browser with an empty profile, prints every answer, and ends with exit code 0 if all of them are right.
// A page can have options: "webgpu.html?only=gpu". --raw adds everything the pages report to a file, one line per page.
//
// Nearly all pages measure time. They need a visible window and a computer that does nothing else meanwhile. Only details.html and unnoticed.html
// do not: they also work with --hidden, and without a graphics chip.
//
// `safari` shows the pages in the WebKit of this Mac, which is the engine of Safari. See mac/webview.swift.
// STUTTERSCOPE_CHROME_FLAGS: more flags for Chrome and Edge, separated by spaces.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { serve } from './serve.mjs';

const TIME_LIMIT = 300; // seconds for one page
const { platform, env } = process, here = import.meta.dirname, onWindows = platform === 'win32';
const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

let folder = null, browser = null; // everything this program creates lies in this folder

class Problem extends Error {} // something the person who started this can solve

// Finding and starting a browser. On Linux the usual commands are scripts that change settings of the user: Chrome's makes an empty list of
// programs, Ubuntu's for Firefox changes the default browser and the favourites. So the programs behind them come first.

const FILES = {
	darwin: { chrome: [ 'Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium' ], edge: [ 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge' ], firefox: [ 'Firefox.app/Contents/MacOS/firefox' ] },
	win32: { chrome: [ 'Google/Chrome/Application/chrome.exe' ], edge: [ 'Microsoft/Edge/Application/msedge.exe' ], firefox: [ 'Mozilla Firefox/firefox.exe' ] },
	linux: { chrome: [ '/opt/google/chrome/chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser' ], edge: [ '/opt/microsoft/msedge/msedge', 'microsoft-edge', 'microsoft-edge-stable' ], firefox: [ '/snap/bin/firefox', 'firefox', 'firefox-esr' ] }
};

const findProgram = ( name ) => {

	const files = ( FILES[ platform ] || FILES.linux )[ name ];
	if ( files === undefined && fs.existsSync( name ) ) return path.resolve( name );
	if ( files === undefined ) throw new Problem( `There is no browser "${ name }". Use chrome, edge, firefox, safari, or the path of a browser.` );

	const folders = platform === 'darwin' ? [ '/Applications', path.join( os.homedir(), 'Applications' ) ] : onWindows ? [ env.PROGRAMFILES, env[ 'PROGRAMFILES(X86)' ], env.LOCALAPPDATA ] : ( env.PATH || '' ).split( ':' );
	const found = files.flatMap( ( file ) => folders.filter( Boolean ).map( ( place ) => path.resolve( place, file ) ) ).find( ( file ) => fs.existsSync( file ) );
	if ( found === undefined ) throw new Problem( `${ name } is not installed in the usual place. Give the path of the program instead of the name.` );
	return found;

};

const buildWebView = () => {

	if ( platform !== 'darwin' ) throw new Problem( 'Safari can only be tested on a Mac.' );
	if ( spawnSync( 'xcode-select', [ '-p' ] ).status !== 0 ) throw new Problem( 'Testing the engine of Safari needs Apple\'s command line tools. Install them with: xcode-select --install' );

	const program = path.join( folder, 'stutterscope-webview' );
	const { status, stderr } = spawnSync( 'swiftc', [ '-O', path.join( here, 'mac', 'webview.swift' ), '-o', program ], { encoding: 'utf8', env: { ...env, TMPDIR: folder } } );
	if ( status !== 0 ) throw new Problem( `The program that shows the page could not be built:\n${ stderr }` );
	return program;

};

// Starting an installed browser must not change anything for the person who uses it: no updates, no questions, no shortcuts, no keychain.

const CHROME = [ '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-updater-scheduler', '--disable-component-update', '--disable-default-apps', '--disable-features=MacAppCodeSignClone',
	'--mute-audio', '--start-maximized', '--disable-backgrounding-occluded-windows' ];
const HIDDEN_CHROME = [ '--headless=new', '--window-size=1920,1080', '--enable-unsafe-swiftshader' ]; // the last one: draw without a graphics chip if there is none

// The last one: no search for updates in the next hours. Not app.update.auto, because on Windows that changes the installed Firefox.

const FIREFOX = { 'browser.shell.checkDefaultBrowser': false, 'browser.aboutwelcome.enabled': false, 'browser.preonboarding.enabled': false, 'termsofuse.bypassNotification': true, 'browser.startup.homepage_override.mstone': 'ignore',
	'datareporting.policy.dataSubmissionEnabled': false, 'app.update.lastUpdateTime.background-update-timer': Math.floor( Date.now() / 1000 ) };

const start = ( program, address, hidden ) => {

	const profile = fs.mkdtempSync( path.join( folder, 'profile-' ) ), log = path.join( folder, 'browser.log' ), output = fs.openSync( log, 'w' );
	let args;

	if ( program.endsWith( 'stutterscope-webview' ) ) {

		args = [ address, ...( hidden ? [ '--hidden' ] : [] ) ];

	} else if ( isFirefox( program ) ) {

		const preferences = { ...FIREFOX, 'webgl.force-enabled': hidden }; // draw without a graphics chip if there is none
		fs.writeFileSync( path.join( profile, 'user.js' ), Object.entries( preferences ).map( ( [ name, value ] ) => `user_pref( ${ JSON.stringify( name ) }, ${ JSON.stringify( value ) } );\n` ).join( '' ) );
		args = [ '--no-remote', '--new-instance', ...( onWindows ? [ '--wait-for-browser' ] : [] ), ...( hidden ? [ '--headless' ] : [] ), '--profile', profile, address ];

	} else {

		args = [ `--user-data-dir=${ profile }`, ...CHROME, ...( hidden ? HIDDEN_CHROME : [] ), ...( process.getuid?.() === 0 ? [ '--no-sandbox' ] : [] ), ...( env.STUTTERSCOPE_CHROME_FLAGS || '' ).split( ' ' ).filter( Boolean ), address ];

	}

	const settings = { ...env, MOZ_DISABLE_UPDATE_PROCESSING: '1', BREAKPAD_DUMP_LOCATION: path.join( profile, 'crashes' ) }; // the second one: Chrome uses its normal folder for crash reports with every profile
	if ( hidden && platform === 'linux' && ! env.DISPLAY ) settings.MOZ_WEBGL_FORCE_EGL = '1'; // without a screen, Firefox can only draw like this

	// Temporary files of the browser belong in our folder too. Chrome on Linux makes a socket there, whose path has to be short.

	if ( platform !== 'linux' || folder.length <= 60 ) Object.assign( settings, { TMPDIR: folder, TMP: folder, TEMP: folder } );

	const child = spawn( program, args, { stdio: [ 'ignore', output, output ], detached: onWindows === false, env: settings } );
	fs.closeSync( output );
	const ended = new Promise( ( resolve ) => { child.on( 'exit', resolve ); child.on( 'error', ( error ) => { fs.appendFileSync( log, error.message ); resolve(); } ); } );
	browser = { child, profile, log, ended };

};

const isFirefox = ( program ) => /firefox/i.test( path.basename( program ) );

// Ending it. Browsers tidy up after themselves if they are asked to end, so force comes second.

const signal = ( id, name ) => { try { process.kill( id, name ); } catch { /* it has ended */ } };
const remove = ( name ) => { try { fs.rmSync( name, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 } ); } catch ( error ) { console.error( `Could not remove ${ name }: ${ error.message }` ); } };

// Firefox can replace itself with a new process that has nothing to do with the old one, except for the folder of the profile.

const others = () => onWindows ? [] : ( spawnSync( 'pgrep', [ '-f', '--', folder ], { encoding: 'utf8' } ).stdout || '' ).split( '\n' ).filter( Boolean ).map( Number );

const end = async () => {

	if ( browser === null ) return;
	const { child, profile, ended } = browser;
	browser = null;

	// On a Mac, Chrome keeps its socket outside our folder and leaves it there when it is stopped by a signal.

	let socket = '';
	try { socket = path.dirname( fs.readlinkSync( path.join( profile, 'SingletonSocket' ) ) ); } catch { /* another browser, or Windows */ }

	if ( child.pid !== undefined ) {

		if ( onWindows ) spawnSync( 'taskkill', [ '/pid', String( child.pid ), '/T', '/F' ] ); else signal( child.pid, 'SIGTERM' );
		await Promise.race( [ ended, wait( 5000 ) ] );
		if ( onWindows === false ) signal( - child.pid, 'SIGKILL' );
		for ( const id of others() ) signal( id, 'SIGTERM' );
		for ( let i = 0; i < 20 && others().length > 0; i ++ ) await wait( 250 );
		for ( const id of others() ) signal( id, 'SIGKILL' );

	}

	if ( /^\.?(com|org)\.[\w.]+\.\w{6}$/.test( path.basename( socket ) ) ) remove( socket );
	remove( profile );

};

let ending = Promise.resolve(), cleaning = null;
const stop = () => ending = ending.then( end ); // one after the other: Ctrl+C has to wait for a browser that is just being closed
const cleanUp = () => cleaning ??= stop().then( () => { if ( folder !== null ) remove( folder ); } ); // once, also when Ctrl+C is pressed twice

// Showing an answer

/** Prints what a page has reported and gives the names of the checks that were wrong. `ok` is null if the library says itself that it cannot know. */
const show = ( page, answer, hidden ) => {

	console.log( `\n${ page } in ${ answer.ua }${ hidden ? ', hidden' : '' }` );
	if ( answer.error ) { console.log( `FAIL ${ answer.error }` ); return [ 'an error in the page' ]; }
	if ( hidden === false && answer.visible !== 'visible' ) console.log( 'The window was not visible. Browsers slow down such pages, so the times mean nothing.' );
	const { out = [] } = answer;
	if ( out.length === 0 ) { console.log( 'FAIL Nothing was checked.' ); return [ 'nothing was checked' ]; }

	for ( const { name, ok, top, share, text, skipped, ...rest } of out ) {

		if ( skipped ) { console.log( `skip ${ name }: ${ skipped }` ); continue; }
		console.log( `${ ok === null ? 'open' : ok ? 'ok  ' : 'FAIL' } ${ name.padEnd( 14 ) } ${ top ?? 'nothing' }${ share > 0 ? ` ${ Math.round( 100 * share ) }%` : '' }${ ok === null ? ', cannot be told apart' : '' }` );
		if ( ! ok && Object.keys( rest ).length > 0 ) console.log( `     ${ JSON.stringify( rest ) }` );
		if ( ok === false && text ) console.log( text.replace( /^/gm, '     ' ) );

	}

	return out.filter( ( o ) => o.ok === false ).map( ( o ) => o.name );

};

// The run

const run = async () => {

	let options;
	try { options = parseArgs( { allowPositionals: true, options: { hidden: { type: 'boolean', default: false }, repeat: { type: 'string', default: '1' }, raw: { type: 'string' } } } ); } catch ( error ) { throw new Problem( error.message ); }

	const { values: { hidden, repeat, raw }, positionals: [ name = 'chrome', ...names ] } = options, all = fs.readdirSync( here ).filter( ( file ) => file.endsWith( '.html' ) );
	const pages = names.length === 0 ? ( hidden ? [ 'details.html', 'unnoticed.html' ] : [ 'ground-truth.html' ] ) : names.flatMap( ( page ) => page === 'all' ? all : [ page.replace( /^(\.\/)?test\//, '' ) ] );
	for ( const page of pages ) if ( all.includes( page.split( '?' )[ 0 ] ) === false ) throw new Problem( `There is no test page "${ page }". There are: ${ all.join( ', ' ) }` );
	if ( /^[1-9]\d*$/.test( repeat ) === false ) throw new Problem( '--repeat needs a number.' );

	// Browsers from the snap store cannot open a profile in the temporary folder.

	let program = name === 'safari' ? null : findProgram( name );
	const snap = program !== null && platform === 'linux' && path.join( os.homedir(), 'snap', isFirefox( program ) ? 'firefox' : path.basename( program ).split( '-' )[ 0 ], 'common' );
	folder = fs.mkdtempSync( path.join( snap && fs.existsSync( snap ) ? snap : os.tmpdir(), 'stutterscope-test-' ) );
	program ??= buildWebView();

	// One window goes through all pages: the server answers a result with the address of the next page.

	const jobs = Array.from( { length: Number( repeat ) }, () => pages ).flat(), wrong = new Map(); // what was wrong -> how often
	const address = ( i ) => i < jobs.length ? `/test/${ jobs[ i ] }${ jobs[ i ].includes( '?' ) ? '&' : '?' }tag=${ i + 1 }` : '';
	const opened = new Set();
	let current = 0, answered = null, skipped = 0, open = 0, untested = 0; // pages, rows, rows

	// The tag of a page is its number, counted from 1. An answer of an earlier page can still arrive when the next one is running.

	const onResult = ( text ) => { const result = JSON.parse( text ), number = Number( result.tag ); if ( number === current + 1 ) answered( result ); return address( number ); };
	const server = await serve( 0, onResult, ( url ) => opened.add( url ) );
	if ( hidden === false ) console.log( 'Keep the new window visible and leave the computer alone until this is over.' );

	try {

		for ( ; current < jobs.length; current ++ ) {

			const answer = new Promise( ( resolve ) => { answered = resolve; } );
			for ( let i = 0; i < 30 && browser !== null && opened.has( address( current ) ) === false; i ++ ) await wait( 100 );
			if ( browser !== null && opened.has( address( current ) ) === false ) await stop(); // the page did not go on by itself
			if ( cleaning !== null ) return 1; // somebody has pressed Ctrl+C meanwhile
			if ( browser === null ) start( program, `http://127.0.0.1:${ server.address().port }${ address( current ) }`, hidden );

			let timer;
			const page = jobs[ current ], late = new Promise( ( resolve ) => { timer = setTimeout( resolve, 1000 * TIME_LIMIT, 'too late' ); } );
			const result = await Promise.race( [ answer, browser.ended, late ] );
			clearTimeout( timer );
			if ( cleaning !== null ) return 1;

			if ( raw && result?.ua ) fs.appendFileSync( raw, JSON.stringify( { ...result, page, browser: name, at: new Date().toISOString() } ) + '\n' );
			if ( result?.skipped ) { console.log( `\nskip ${ page }: ${ result.skipped }` ); skipped ++; continue; }

			let problems = [ 'no result' ];

			if ( result?.ua ) {

				problems = show( page, result, hidden );
				open += ( result.out ?? [] ).filter( ( o ) => o.ok === null ).length;
				untested += ( result.out ?? [] ).filter( ( o ) => o.skipped ).length;

			} else {

				const reason = result !== 'too late' ? 'The browser ended too early.' : opened.has( address( current ) ) ? `No result after ${ TIME_LIMIT } seconds.` : 'The browser did not open the page.';
				console.log( `\nFAIL ${ page }: ${ reason }\nThe last words of the browser:\n${ fs.readFileSync( browser.log, 'utf8' ).trim().split( '\n' ).slice( - 5 ).join( '\n' ) }` );

			}

			for ( const problem of problems ) wrong.set( `${ page }: ${ problem }`, ( wrong.get( `${ page }: ${ problem }` ) || 0 ) + 1 );
			if ( result?.out === undefined ) await stop(); // something is broken, so the next page gets a new browser

		}

	} finally { server.close(); server.closeAllConnections(); }

	console.log( wrong.size > 0 ? '\nNot right:' : skipped === jobs.length ? '\nNothing was tested.' : open + untested > 0 ? '\nNothing is wrong.' : '\nEverything is right.' );
	for ( const [ what, times ] of wrong ) console.log( `  ${ what }${ repeat > 1 ? ` (${ times } of ${ repeat })` : '' }` );
	if ( open > 0 ) console.log( `Cannot be told apart, and the library says so: ${ open }` );
	if ( untested > 0 ) console.log( `Could not be tested here: ${ untested }` );
	return wrong.size > 0 ? 1 : 0;

};

for ( const name of [ 'SIGINT', 'SIGTERM', 'SIGHUP' ] ) process.on( name, async () => { await cleanUp(); process.exit( 128 + os.constants.signals[ name ] ); } );
process.on( 'uncaughtException', async ( error ) => { console.error( error ); await cleanUp(); process.exit( 1 ); } );

try { process.exitCode = await run(); } catch ( error ) {

	console.error( error instanceof Problem ? error.message : error );
	process.exitCode = error instanceof Problem ? 2 : 1;

}

await cleanUp();
