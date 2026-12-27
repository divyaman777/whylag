// Opens a test page in a browser with an empty profile and hands over every line the page sends. Needs nothing but Node.js.
//
// CHROME, FIREFOX: path of the browser. SAFARI: path of the program that is built from ../mac/webview.swift and shows a page in the WebKit
// of a Mac. BROWSER_FLAGS: more flags for Chrome, for example to choose a graphics driver.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve( import.meta.dirname, '../..' ), { env, platform } = process;
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };

// On Linux the usual commands are scripts that can change settings of the user, for example the default browser. So the real programs come first.

const places = {
	chrome: [ env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', `${ env.PROGRAMFILES }\\Google\\Chrome\\Application\\chrome.exe`, '/opt/google/chrome/chrome', 'chromium', 'chromium-browser' ],
	firefox: [ env.FIREFOX, '/Applications/Firefox.app/Contents/MacOS/firefox', `${ env.PROGRAMFILES }\\Mozilla Firefox\\firefox.exe`, '/snap/bin/firefox', 'firefox', 'firefox-esr' ],
	safari: [ env.SAFARI ]
};

/** Where a browser is installed, or undefined */
export function findBrowser( name ) {

	const folders = ( env.PATH || '' ).split( path.delimiter );
	return places[ name ].filter( Boolean ).flatMap( ( place ) => path.isAbsolute( place ) ? [ place ] : folders.map( ( folder ) => path.join( folder, place ) ) ).find( ( file ) => fs.existsSync( file ) );

}

const wait = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

/**
 * Opens a page and calls `onLine` with every line it sends, until it sends `{ end: true }`.
 * There is no limit for the whole run, slow computers take as long as they need. Only five minutes without any line are an error.
 *
 * visible: opens a real window, for measuring time, and gives the driver of Linux (Mesa) an empty folder for its shaders.
 */
export async function openPage( name, page, onLine, { visible = false, silence = 300000 } = {} ) {

	const program = findBrowser( name ), snap = path.join( os.homedir(), 'snap/firefox/common' ); // the snap version of Firefox cannot open a profile in /tmp
	const profile = fs.mkdtempSync( path.join( name === 'firefox' && fs.existsSync( snap ) ? snap : os.tmpdir(), 'bench-three-warmup-' ) );
	let last = Date.now(), ended = false, gone = null;

	const server = http.createServer( async ( request, response ) => {

		if ( request.method === 'POST' ) {

			let body = '';
			for await ( const part of request ) body += part;
			response.end();
			last = Date.now();
			const line = JSON.parse( body );
			if ( line.end ) ended = true; else onLine( line );
			return;

		}

		const file = path.join( root, path.normalize( decodeURIComponent( new URL( request.url, 'http://localhost' ).pathname ) ) );
		if ( file.startsWith( root + path.sep ) === false || fs.existsSync( file ) === false || fs.statSync( file ).isFile() === false ) { response.writeHead( 404 ); response.end(); return; }
		response.writeHead( 200, { 'content-type': types[ path.extname( file ) ] || 'application/octet-stream', 'cache-control': 'no-store' } );
		fs.createReadStream( file ).pipe( response );

	} );

	await new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', resolve ) );

	const url = `http://127.0.0.1:${ server.address().port }/test/three-warmup/${ page }`;
	const linux = platform === 'linux', webgpu = page.includes( 'webgpu' );

	const args = {

		chrome: [ `--user-data-dir=${ profile }`, '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--use-mock-keychain', '--disable-component-update', '--disable-updater-scheduler', '--disable-default-apps',
			'--disable-features=MacAppCodeSignClone', '--disable-backgrounding-occluded-windows', '--mute-audio', '--ignore-gpu-blocklist',
			'--enable-unsafe-swiftshader', ...( visible ? [ '--window-position=0,0', '--window-size=1920,1080' ] : [ '--headless=new', ...( linux ? [ '--use-angle=gl-egl' ] : [] ) ] ),
			...( webgpu ? [ '--enable-unsafe-webgpu', ...( linux ? [ '--enable-features=Vulkan', ...( visible ? [] : [ '--disable-vulkan-surface' ] ) ] : [] ) ] : [] ), ...( env.BROWSER_FLAGS || '' ).split( ' ' ).filter( Boolean ), url ],
		firefox: [ '--no-remote', '--new-instance', '--profile', profile, ...( visible ? [ '--width', '1920', '--height', '1080' ] : [ '--headless' ] ), url ],
		safari: [ url, ...( visible ? [] : [ '--hidden' ] ) ]

	}[ name ];

	const preferences = { 'browser.shell.checkDefaultBrowser': false, 'browser.aboutwelcome.enabled': false, 'browser.preonboarding.enabled': false, 'termsofuse.bypassNotification': true, 'browser.startup.homepage_override.mstone': 'ignore', 'datareporting.policy.dataSubmissionEnabled': false,
		'app.update.lastUpdateTime.background-update-timer': Math.floor( Date.now() / 1000 ), // or it looks for updates of the installed Firefox after two minutes
		...( webgpu ? { 'dom.webgpu.enabled': true, 'gfx.webgpu.ignore-blocklist': true } : {} ) }; // off by default on Linux
	if ( name === 'firefox' ) fs.writeFileSync( path.join( profile, 'user.js' ), Object.entries( preferences ).map( ( [ key, value ] ) => `user_pref( "${ key }", ${ JSON.stringify( value ) } );\n` ).join( '' ) );

	// Chrome uses the user's folder for crash reports with every profile, if it is not told otherwise.

	const driverCache = path.join( profile, 'driver' ), settings = { ...env, MOZ_DISABLE_UPDATE_PROCESSING: '1', BREAKPAD_DUMP_LOCATION: path.join( profile, 'crashes' ), ...( visible ? { MESA_SHADER_CACHE_DIR: driverCache } : {} ) };
	fs.mkdirSync( driverCache );

	// The browser consists of many processes. As a group of its own they can all be stopped together, but then nobody else does it.

	const browser = spawn( program, args, { stdio: 'ignore', detached: platform !== 'win32', env: settings } );
	browser.on( 'error', ( error ) => { gone = error.message; } );
	browser.on( 'exit', () => { gone ??= 'The browser closed itself'; } );

	const close = async () => {

		for ( const signal of signals ) process.off( signal, stopped );

		// Chrome keeps its lock in a second folder, in the system's temporary folder, and leaves it there when it is stopped. A link leads there.

		let lock = null;
		try { lock = path.dirname( fs.readlinkSync( path.join( profile, 'SingletonSocket' ) ) ); } catch { /* Windows and other browsers have none */ }

		try { if ( platform === 'win32' ) browser.kill(); else process.kill( - browser.pid ); } catch { /* it is closed already */ }
		server.closeAllConnections();
		server.close();
		await wait( 1000 );
		fs.rmSync( profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 } );
		if ( lock !== null && fs.existsSync( lock ) && fs.readdirSync( lock ).every( ( file ) => file.startsWith( 'Singleton' ) ) ) fs.rmSync( lock, { recursive: true } );

	};

	const signals = [ 'SIGINT', 'SIGTERM', 'SIGHUP' ], stopped = () => close().finally( () => process.exit( 1 ) );
	for ( const signal of signals ) process.on( signal, stopped );

	try {

		while ( ended === false ) {

			if ( gone !== null ) throw new Error( gone );
			if ( Date.now() - last > silence ) throw new Error( `Nothing heard from the page for ${ silence / 1000 } seconds` );
			await wait( 100 );

		}

	} finally { await close(); }

}
