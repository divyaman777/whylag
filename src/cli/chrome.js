/**
 * Runs the game in Chrome, Edge, Chromium or a relative of them, through the Chrome DevTools protocol.
 */

import fs from 'node:fs';
import path from 'node:path';
import { didNotOpen, isThisComputer } from './address.js';
import { launch } from './launch.js';
import { Problem } from './options.js';
import { RECORDER } from './recorder.js';
import { talk } from './talk.js';

// The browser is controlled through a pipe, so no port is opened. The other switches only keep it from doing things that nobody asked for:
// first questions, access to the user's passwords (keychain, keyring), and updates of itself. No switch here changes how games are drawn.

const SWITCHES = [ '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen', '--disable-default-apps', '--use-mock-keychain', '--password-store=basic',
	'--disable-updater-scheduler', '--disable-component-update', '--disable-background-networking', '--disable-sync', '--disable-breakpad', '--edge-skip-compat-layer-relaunch',
	'--do-not-de-elevate', // Windows, started by an administrator: Chrome would start itself again, without the pipe
	'--disable-features=MacAppCodeSignClone,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion' ]; // a copy of Chrome in the temporary folder; Edge's questions

// Without a window there is often no graphics chip either. Chrome then needs this switch to draw at all. Its documentation (docs/gpu/swiftshader.md)
// recommends it for tests, but not for pages that nobody trusts.

const HEADLESS = [ '--headless', '--window-size=1920,1080', '--enable-unsafe-swiftshader' ];

/** A container often has only 64 MiB of shared memory. Pages crash there, unless the browser uses files instead. */
const littleSharedMemory = () => { try { const { bavail, bsize } = fs.statfsSync( '/dev/shm' ); return bavail * bsize < 256 * 1048576; } catch { return false; } };

/**
 * @return {Object} `version`, `go( address )`, `ask( expression )`, `over` (resolves when no page is left, with the reason) and `close()`.
 */
export async function openChrome( browser, { headless, sandbox, flags } ) {

	const { child, ended, running, clean } = launch( browser, {
		pipes: [ 'pipe', 'pipe' ],
		args: ( profile ) => [ `--user-data-dir=${ profile }`, ...SWITCHES, ...( headless ? HEADLESS : [ '--start-maximized' ] ), ...( sandbox ? [] : [ '--no-sandbox' ] ),
			...( littleSharedMemory() ? [ '--disable-dev-shm-usage' ] : [] ), ...flags, 'about:blank' ],
		env: ( profile ) => ( { BREAKPAD_DUMP_LOCATION: path.join( profile, 'crashes' ) } ) // else Chrome writes into the crash folder of the user's own Chrome
	} );

	const targets = new Map(); // session -> page, frame or worker
	let isOver, isReady, page = null, rest = '';
	const over = new Promise( ( resolve ) => { isOver = resolve; } ), ready = new Promise( ( resolve ) => { isReady = resolve; } );
	const { ask: send, hear, end } = talk( ( text ) => child.stdio[ 3 ].write( text + '\0' ), ( event ) => events[ event.method ]?.( event.params, event.sessionId ) );

	ended.then( ( problem ) => { end( problem ); isOver( 'The browser was closed' ); } );
	child.stdio[ 3 ]?.on( 'error', () => {} ); // it has ended, `ended` tells why
	child.stdio[ 4 ]?.on( 'error', () => {} ).setEncoding( 'utf8' ).on( 'data', ( text ) => { const parts = ( rest + text ).split( '\0' ); rest = parts.pop(); parts.forEach( hear ); } );

	// Everything new waits at its start until the recorder is in it. `Runtime` stays off: while it is on, every console message of the game
	// costs eight times as much (measured).

	const follow = ( ...types ) => ( { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: types.map( ( type ) => ( { type } ) ) } );

	const prepare = async ( sessionId, type ) => {

		const tell = ( method, params ) => send( method, params, { sessionId } );
		const steps = [];

		if ( type === 'worker' ) steps.push( tell( 'Runtime.evaluate', { expression: RECORDER } ) ); // workers inside it do not matter, they have no requestAnimationFrame
		if ( type === 'page' || type === 'iframe' ) steps.push( tell( 'Page.enable' ), tell( 'Inspector.enable' ), tell( 'Page.addScriptToEvaluateOnNewDocument', { source: RECORDER } ), tell( 'Target.setAutoAttach', follow( 'iframe', 'worker' ) ) );

		steps.push( tell( 'Runtime.runIfWaitingForDebugger' ) );
		await Promise.allSettled( steps ); // a page can be gone again already

	};

	const left = () => [ ...targets.values() ].some( ( t ) => t.type === 'page' && t.crashed === false );

	const events = {

		'Target.attachedToTarget': async ( { sessionId, targetInfo: { type } } ) => {

			targets.set( sessionId, { type, crashed: false, dialog: false, contexts: [] } );
			await prepare( sessionId, type );
			if ( type === 'page' && page === null ) { page = sessionId; isReady(); }

		},

		'Target.detachedFromTarget': ( { sessionId } ) => { targets.delete( sessionId ); if ( page !== null && left() === false ) isOver( 'The window was closed' ); },
		'Inspector.targetCrashed': ( params, session ) => { targets.get( session ).crashed = true; if ( left() === false ) isOver( 'The page crashed' ); },

		// Without a window, nobody is there to answer a question of the page

		'Page.javascriptDialogOpening': ( params, session ) => { targets.get( session ).dialog = true; if ( headless ) answerDialog( session ); },
		'Page.javascriptDialogClosed': ( params, session ) => { targets.get( session ).dialog = false; },
		'Runtime.executionContextCreated': ( { context }, session ) => { if ( context.auxData?.isDefault ) targets.get( session ).contexts.push( { contextId: context.id } ); }

	};

	const answerDialog = ( sessionId ) => send( 'Page.handleJavaScriptDialog', { accept: true }, { sessionId } ).catch( () => {} );

	/** The places in one page where an expression can run: the page itself and the frames in it. */
	const places = async ( sessionId, target, limit ) => {

		if ( target.type === 'worker' ) return [ {} ];
		const { frameTree } = await send( 'Page.getFrameTree', {}, { sessionId, limit } );
		if ( frameTree.childFrames === undefined ) return [ {} ];

		target.contexts = [];
		await send( 'Runtime.enable', {}, { sessionId, limit } ); // this lists them all
		await send( 'Runtime.disable', {}, { sessionId, limit } );
		return target.contexts;

	};

	const evaluate = async ( sessionId, target, expression, limit ) => {

		const list = await places( sessionId, target, limit );
		const answers = await Promise.all( list.map( ( place ) => send( 'Runtime.evaluate', { expression, ...place, returnByValue: true, awaitPromise: true }, { sessionId, limit } ) ) );
		return answers.map( ( x ) => x.result.value ).filter( ( x ) => x !== undefined );

	};

	/**
	 * Runs an expression in every page, frame and worker. Gives the answers that are not undefined.
	 * `force`: at the end of the recording, open questions of the page are closed and endless loops are stopped, so that every page can answer.
	 */
	const ask = async ( expression, { limit = 3, force = false } = {} ) => {

		const answers = await Promise.all( [ ...targets ].map( async ( [ sessionId, target ] ) => {

			if ( target.crashed || ( target.dialog && force === false ) ) return [];
			if ( target.dialog ) await answerDialog( sessionId );

			try { return await evaluate( sessionId, target, expression, limit ); } catch { /* gone, or stuck */ }

			if ( force === false || targets.has( sessionId ) === false ) return [];
			await send( 'Runtime.terminateExecution', {}, { sessionId } ).catch( () => {} );
			return evaluate( sessionId, target, expression, limit ).catch( () => [] );

		} ) );

		return answers.flat();

	};

	const go = async ( address ) => {

		const open = async () => ( await send( 'Page.navigate', { url: address }, { sessionId: page, limit: 60 } ) ).errorText;
		let problem = await open();

		if ( /ERR_CERT/.test( problem ) && isThisComputer( address ) ) {

			await send( 'Security.setIgnoreCertificateErrors', { ignore: true }, { sessionId: page } );
			problem = await open();

		}

		if ( problem ) throw didNotOpen( address, problem );

	};

	const close = async () => {

		send( 'Browser.close' ).catch( () => {} );
		await Promise.race( [ ended, new Promise( ( resolve ) => setTimeout( resolve, 5000 ) ) ] );
		clean();

	};

	try {

		const { product } = await send( 'Browser.getVersion', {}, { limit: 60 } );
		running();
		await send( 'Target.setAutoAttach', follow( 'page' ) );
		await Promise.race( [ ready, over.then( () => { throw new Problem( 'The browser was closed' ); } ) ] );
		return { version: product, go, ask, over, close };

	} catch ( error ) { clean(); throw error; }

}
