/**
 * Runs the game in Firefox, through WebDriver BiDi.
 *
 * Firefox can only be controlled through a port, not through a pipe like Chrome. The port is open while the game runs, and whoever has the
 * session can open pages and files as this user. It is acceptable, because (tested in test/cli/real.test.mjs):
 * - Firefox listens on 127.0.0.1 only, on a port that is chosen anew each time. No other computer can reach it.
 * - It refuses everybody who sends an `Origin`. Browsers always send one, so no web page can use it.
 * - It has one session, and that is ours. A second one is refused.
 * What remains: the port opens about a tenth of a second before our session begins (measured: 43 to 166 ms). A program on this computer that is
 * faster gets the session. This tool then says so and ends this Firefox at once, while it is still starting (measured: after 165 ms).
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { didNotOpen, isThisComputer } from './address.js';
import { launch, noPage } from './launch.js';
import { Problem } from './options.js';
import { fromFirefox } from './profile.js';
import { RECORDER } from './recorder.js';
import { talk } from './talk.js';

const settings = ( profile ) => ( {

	// No first page, no first questions

	'browser.startup.homepage_override.mstone': 'ignore', 'browser.aboutwelcome.enabled': false, 'browser.preonboarding.enabled': false, 'termsofuse.bypassNotification': true, 'datareporting.policy.dataSubmissionEnabled': false,
	'toolkit.telemetry.reportingpolicy.firstRun': false, 'browser.shell.checkDefaultBrowser': false,

	// Nothing outside this profile may change: no updates of the installed Firefox, no entries in the start menu and the taskbar of Windows, no
	// look at old crash reports, no files in the user's downloads. Never set "app.update.auto" here: on Windows, Firefox copies it from the profile
	// into the installation, and the user would get no updates any more (UpdateUtils.sys.mjs, makeMigrationUpdateConfig).

	'app.update.disabledForTesting': true, 'app.update.lastUpdateTime.background-update-timer': Math.floor( Date.now() / 1000 ), 'browser.privacySegmentation.createdShortcut': true, 'browser.taskbar.lists.enabled': false,
	'browser.crashReports.unsubmittedCheck.enabled': false, 'browser.crashReports.cleanupCheck.enabled': false, 'browser.download.folderList': 2, 'browser.download.dir': profile,

	// Remote control switches some protections off, because they are in the way of tests (RecommendedPreferences.sys.mjs). Here they are as usual: a page
	// from a file cannot read all other files, bad pages and downloads are announced, a button cannot be clicked in the moment in which it appears, and
	// a page cannot open tabs, ask questions or go to other pages without an end.

	'security.fileuri.strict_origin_policy': true, 'browser.safebrowsing.malware.enabled': true, 'browser.safebrowsing.phishing.enabled': true, 'browser.safebrowsing.downloads.enabled': true, 'browser.safebrowsing.blockedURIs.enabled': true,
	'security.notification_enable_delay': 500, 'dom.input_events.security.minNumTicks': 3, 'dom.input_events.security.minTimeElapsedInMS': 100,
	'dom.disable_open_during_load': true, 'dom.successive_dialog_time_limit': 3, 'dom.navigation.navigationRateLimit.count': 200

} );

const ENVIRONMENT = {

	// A start of Firefox installs an update that waits, also with another profile, and the Firefox that is running can be forced to restart
	// (seen on a Mac). This variable stops that (toolkit/xre/nsAppRunner.cpp, ShouldNotProcessUpdates). Firefox knows it since version 154.

	MOZ_DISABLE_UPDATE_PROCESSING: '1',

	// No crash reports into the folder of the user's own Firefox. The first one is for versions up to 153, the second one for newer ones.

	MOZ_CRASHREPORTER_DISABLE: '1', MOZ_CRASHREPORTER_NO_REPORT: '1',

	// These name the program that has started us, if that comes from the snap store of Linux. Firefox would take them for its own.

	SNAP_NAME: undefined, SNAP_INSTANCE_NAME: undefined

};

/** The same for Firefox before version 154, which does not know the variable: it is not started while an update waits. */
export function refuseUpdate( program, { platform = process.platform, env = process.env, home = os.homedir() } = {} ) {

	const read = ( ...parts ) => { try { return fs.readFileSync( path.join( ...parts ), 'latin1' ); } catch { return ''; } };
	const list = ( folder ) => { try { return fs.readdirSync( folder ).map( ( x ) => path.join( folder, x ) ); } catch { return []; } };

	let folder;
	try { folder = path.dirname( fs.realpathSync( program ) ); } catch { return; }

	const version = parseInt( read( folder, 'application.ini' ).match( /^Version=(\d+)/m )?.[ 1 ] ?? read( folder, '../Resources/application.ini' ).match( /^Version=(\d+)/m )?.[ 1 ] );
	if ( ! ( version < 154 ) ) return;

	const app = folder.replace( /\.app\/Contents\/MacOS$/, '' );
	const places = platform === 'darwin' ? [ path.join( home, 'Library/Caches/Mozilla/updates', app ) ] : platform === 'win32' ? list( path.join( env.ProgramData ?? 'C:\\ProgramData', 'Mozilla-1de4eec8-1241-4177-a864-e594e8d1fb38/updates' ) ) : [ folder ];
	if ( places.some( ( place ) => /^(pending|applied)/.test( read( place, 'updates/0/update.status' ) ) ) )
		throw new Problem( `An update of Firefox ${ version } is waiting. Starting it now would install the update and could end the Firefox that you have open. Open Firefox, let it finish the update, and try again.`, 2 );

}

/**
 * A server on this computer may have a certificate that nobody has signed, because nobody else can answer there. All others may not: somebody in the
 * same Wi-Fi could replace what the game loads from them. Firefox can only be told to accept all, or exactly one, with a line in its profile.
 * @return {Promise<string>} This line, or nothing if no certificate is there.
 */
const exceptionFor = ( address, timeout ) => new Promise( ( resolve ) => {

	const { hostname, port } = new URL( address ), host = hostname.replace( /^\[|\]$/g, '' );
	const socket = tls.connect( { host: host.endsWith( 'localhost' ) ? 'localhost' : host, port: port || 443, ...( net.isIP( host ) ? {} : { servername: host } ), rejectUnauthorized: false, timeout }, () => {

		resolve( `${ hostname }:${ port || 443 }:\tOID.2.16.840.1.101.3.4.2.1\t${ socket.getPeerCertificate().fingerprint256 }\t\n` ); // nsCertOverrideService.cpp
		socket.destroy();

	} );
	for ( const end of [ 'error', 'timeout', 'close' ] ) socket.on( end, () => { resolve( '' ); socket.destroy(); } );

} );

/** Firefox describes every value with its type. JSON.stringify() in the page would be shorter, but some old libraries change what it does. */
const valueOf = ( { type, value } ) => type === 'array' ? value.map( valueOf ) : type === 'object' ? Object.fromEntries( value.map( ( [ name, x ] ) => [ name, valueOf( x ) ] ) ) : type === 'number' ? Number( value ) : type === 'null' ? null : value;

/** For "http://a.game.com/x" it is "game.com". Empty pages and the like have none. */
const siteOf = ( url ) => { try { return new URL( new URL( url ).origin ).hostname.split( '.' ).slice( - 2 ).join( '.' ); } catch { return ''; } };

/**
 * Starts Firefox again if its first tab does not work. On a very busy computer with Windows, that tab was sometimes not connected to its window: it had the
 * id null, and no page could be opened in it. It was still like that after 20 seconds. Or Firefox stopped answering during the start. Measured with Firefox
 * 162, always three at a time: 6 of 68 starts. The next start worked in all four cases in which there was one.
 */
export async function untilItWorks( start, times = 3 ) {

	for ( let i = 0; i < times; i ++ ) {

		let browser, works = false;

		try {

			browser = await start();
			works = await browser.hasTab();
			if ( works ) return browser;

		} catch ( problem ) { if ( problem.late !== true ) throw problem; } finally { if ( works === false ) await browser?.close(); }

	}

	throw new Problem( `Firefox was started ${ times } times, but its window never got a page. This computer may be too busy. Try it again later, or another browser with --browser.` );

}

/** @return {Object} The same as openChrome(). */
export const openFirefox = ( browser, options ) => untilItWorks( () => startFirefox( browser, options ) );

async function startFirefox( browser, { headless, flags, list, each } ) {

	refuseUpdate( browser.program );

	// Without a scheme, https is only a guess. Some servers for http say nothing at all when they are asked for a certificate, Python's for example.

	const exceptions = await Promise.all( list.filter( ( x ) => x.startsWith( 'https:' ) && isThisComputer( x ) ).map( ( x ) => exceptionFor( x, list.length > 1 ? 1000 : 5000 ) ) );

	const { child, ended, clean } = launch( browser, {
		args: ( profile ) => {

			fs.writeFileSync( path.join( profile, 'cert_override.txt' ), exceptions.join( '' ) );
			fs.writeFileSync( path.join( profile, 'user.js' ), Object.entries( settings( profile ) ).map( ( [ name, value ] ) => `user_pref(${ JSON.stringify( name ) }, ${ JSON.stringify( value ) });\n` ).join( '' ) );
			return [ '--remote-debugging-port=0', '--no-remote', '--new-instance', '--profile', profile, ...( headless ? [ '--headless' ] : [] ), ...( { win32: [ '--wait-for-browser' ], darwin: [ '--foreground' ] }[ process.platform ] ?? [] ), ...flags, 'about:blank#0' ]; // with an empty page, Firefox puts the keyboard into the address bar, and it stays there (browser-init.js, _setInitialFocus)

		},

		// Its lock for the start lies in the temporary folder and stays there if it is stopped too early (nsRemoteService.cpp, LockStartup).

		env: ( profile ) => ( { ...ENVIRONMENT, TMPDIR: profile, TMP: profile, TEMP: profile, ...( headless ? { MOZ_HEADLESS_WIDTH: '1920', MOZ_HEADLESS_HEIGHT: '1080' } : {} ) } )

	} );

	let isOver;
	const over = new Promise( ( resolve ) => { isOver = resolve; } ), dialogs = new Set(), crashed = new Set(); // pages that ask a question, and pages that are dead
	ended.then( () => isOver( 'The browser was closed' ) );

	const gone = async ( why ) => { if ( ( await pages().catch( () => [ {} ] ) ).every( ( x ) => crashed.has( x.context ) ) ) isOver( why ); };

	const events = {

		// Without a window, nobody is there to answer a question of the page

		'browsingContext.userPromptOpened': ( { context } ) => { dialogs.add( context ); if ( headless ) answerDialog( context ); },
		'browsingContext.userPromptClosed': ( { context } ) => dialogs.delete( context ),
		'browsingContext.navigationCommitted': ( { context, url } ) => { if ( url.startsWith( 'about:tabcrashed' ) ) { crashed.add( context ); gone( 'The page crashed' ); } else crashed.delete( context ); },
		'browsingContext.contextDestroyed': ( { parent } ) => { if ( parent === null ) gone( 'The window was closed' ); }

	};

	const { ask: send, hear, end } = talk( ( text ) => socket.send( text ), ( { method, params } ) => events[ method ]?.( params ) );
	ended.then( end );

	const pages = async ( limit = 3 ) => ( await send( 'browsingContext.getTree', {}, { limit } ) ).contexts;
	const answerDialog = ( context ) => send( 'browsingContext.handleUserPrompt', { context, accept: true } ).catch( () => {} );

	const evaluate = async ( context, expression, limit ) => {

		const { type, result } = await send( 'script.evaluate', { expression, target: { context }, awaitPromise: true }, { limit } );
		return type === 'success' ? valueOf( result ) : undefined;

	};

	const ask = async ( expression, { limit = 3, force = false, silent } = {} ) => {

		const all = [], collect = ( list ) => { for ( const x of list ) { all.push( x.context ); collect( x.children ?? [] ); } };
		collect( await pages().catch( () => [] ) );

		const answers = await Promise.all( all.map( async ( context ) => {

			if ( dialogs.has( context ) ) { if ( force === false ) return; await answerDialog( context ); }
			return evaluate( context, expression, limit ).catch( ( problem ) => { if ( problem.late ) silent?.(); } ); // Firefox cannot stop an endless loop

		} ) );

		return answers.filter( ( x ) => x !== undefined );

	};

	/**
	 * The same as in chrome.js. The mouse reaches a frame of another site only directly. If a frame of the same site is scaled, it only gets there through the
	 * page around it (tested). Firefox does not say which is which, and the name is not always right. So here every view has a mouse.
	 */
	const views = async () => {

		const all = [], inWorld = async ( context, expression ) => {

			const { type, result } = await send( 'script.evaluate', { expression, target: { context, sandbox: 'whylag' }, awaitPromise: true }, { limit: 3 } );
			return type === 'success' ? valueOf( result ) : undefined;

		};

		const collect = ( { context, url, children }, parent ) => {

			const site = siteOf( url ) || parent?.site, move = ( ...actions ) => send( 'input.performActions', { context, actions: [ { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions } ] }, { limit: 3 } );

			const view = { id: context, parent, site, isPart: parent !== null && site === parent.site, ask: ( expression ) => inWorld( context, expression ),
				mouse: { down: ( x, y ) => move( { type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 } ), up: () => move( { type: 'pointerUp', button: 0 } ) },

				// Only Firefox knows which <iframe> of the page around it shows this frame.

				inParent: async ( work, ...values ) => {

					const windows = await inWorld( parent.id, `( () => { const all = globalThis.whylagFrames = [], look = ( root ) => { for ( const x of root.querySelectorAll( '*' ) ) { if ( x.contentWindow ) all.push( x ); if ( x.shadowRoot ) look( x.shadowRoot ); } }; look( document ); return all.map( ( x ) => x.contentWindow ); } )()` );
					return inWorld( parent.id, `( ${ work } ).call( whylagFrames[ ${ windows.findIndex( ( x ) => x.context === context ) } ], ${ values.join() } )` );

				} };

			if ( dialogs.has( context ) === false ) all.push( view );
			for ( const x of children ?? [] ) collect( x, view );

		};

		for ( const x of await pages() ) collect( x, null );
		return all;

	};

	/** Which functions were running, see profile.js. Null if this version cannot tell. */
	const profiles = async () => {

		if ( canProfile === false ) return null;
		const { path: file } = await send( 'moz:profiler.stop' );
		return [ fromFirefox( JSON.parse( fs.readFileSync( file, 'utf8' ) ) ) ];

	};

	let tab = null; // the first one. It keeps its id, whatever page it shows

	/** See untilItWorks(). In all starts that went well, the tab had its id at the first look. */
	const hasTab = async () => {

		for ( const end = Date.now() + 2000; tab === null && Date.now() < end; ) {

			tab = ( await pages( 15 ) ).find( ( x ) => x.context !== null )?.context ?? null;
			if ( tab === null ) await new Promise( ( resolve ) => setTimeout( resolve, 100 ) );

		}

		return tab !== null;

	};

	const go = async ( address ) => {

		const open = ( url, wait ) => send( 'browsingContext.navigate', { context: tab, url, wait }, { limit: 60 } );
		await open( 'about:blank', 'complete' ); // if the server sends a file to save, the page before stays, and WRONG_PAGE has to notice it
		try { await open( address, 'none' ); } catch ( problem ) { throw didNotOpen( address, problem.message ); }

	};

	const close = async () => {

		send( 'browser.close' ).catch( () => {} );
		await Promise.race( [ ended, new Promise( ( resolve ) => setTimeout( resolve, 5000 ) ) ] );
		clean();

	};

	let socket, canProfile;

	try {

		const address = await new Promise( ( resolve, reject ) => {

			let output = '';
			const read = ( text ) => { output += text; const x = output.match( /listening on (ws:\/\/\S+)/ ); if ( x !== null ) { child.stderr.off( 'data', read ); resolve( x[ 1 ] ); } };
			child.stderr.on( 'data', read );
			ended.then( reject );
			setTimeout( () => reject( new Problem( noPage( browser.name ) ) ), 60000 ).unref();

		} );

		process.env.no_proxy = '127.0.0.1'; // with NODE_USE_ENV_PROXY, Node asks the proxy of the company for this address too. The browser has its own copy of the environment already.
		socket = new WebSocket( address + '/session' );
		socket.addEventListener( 'message', ( { data } ) => hear( data ) );
		await new Promise( ( resolve, reject ) => { socket.addEventListener( 'open', resolve ); socket.addEventListener( 'error', () => reject( new Problem( 'Firefox does not let itself be controlled.' ) ) ); } );
		socket.addEventListener( 'close', () => end( new Problem( 'The browser was closed.' ) ) );

		// The page's questions stay open for the user

		const { capabilities } = await send( 'session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } }, { limit: 60 } )
			.catch( ( { message } ) => { throw new Problem( `Firefox does not let itself be controlled: ${ message.replace( /\.$/, '' ) }.` ); } );
		for ( const name of Object.keys( events ) ) await send( 'session.subscribe', { events: [ name ] } ).catch( () => {} ); // older versions do not know all of them
		await send( 'script.addPreloadScript', { functionDeclaration: `() => {\n${ RECORDER }\n}` } );
		canProfile = await send( 'moz:profiler.start', { entries: 2 ** 23, interval: each, features: [ 'js' ], threads: [ 'GeckoMain' ] } ).then( () => true, () => false ); // since version 154
		await maximize( send );
		return { version: `Firefox/${ capabilities.browserVersion }`, go, ask, views, profiles, over, close, hasTab };

	} catch ( error ) { clean(); throw error; }

}

/** Like the window that Chrome opens, also when nobody sees it. Not every version can do this, and it does not matter much. */
async function maximize( send ) {

	try {

		const { clientWindows } = await send( 'browser.getClientWindows' );
		await send( 'browser.setClientWindowState', { clientWindow: clientWindows[ 0 ].clientWindow, state: 'maximized' } );

	} catch { /* the window stays as it is */ }

}
