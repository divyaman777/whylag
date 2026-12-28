/**
 * Runs the game in Chrome, Edge, Chromium or a relative of them, through the Chrome DevTools protocol.
 */

import fs from 'node:fs';
import path from 'node:path';
import { didNotOpen, isThisComputer } from './address.js';
import { launch, noPage } from './launch.js';
import { Problem } from './options.js';
import { fromChrome, OURS } from './profile.js';
import { RECORDER, STARTED } from './recorder.js';
import { talk } from './talk.js';

// The browser is controlled through a pipe, so no port is opened. The other switches only keep it from doing things that nobody asked for:
// first questions, access to the user's passwords (keychain, keyring), and updates of itself. No switch here changes how games are drawn.

const SWITCHES = [ '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen', '--disable-default-apps', '--use-mock-keychain', '--password-store=basic',
	'--disable-updater-scheduler', '--disable-component-update', '--disable-background-networking', '--disable-sync', '--disable-breakpad', '--edge-skip-compat-layer-relaunch',
	'--do-not-de-elevate', // Windows, started by an administrator: Chrome would start itself again, without the pipe
	'--disable-features=MacAppCodeSignClone,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion' ]; // a copy of Chrome in the temporary folder; Edge's questions

// Without a window there is often no graphics chip either. Chrome then draws with the processor if a switch allows it. Its documentation
// (docs/gpu/swiftshader.md) recommends this for tests, but not for pages that nobody trusts. On Linux it does not use the chip by itself without a
// window. There the whole page is drawn with the processor: if only the game is, Chrome copies every picture back on the thread of the page, and a
// game that is too much for the GPU looks as if its timers were slow (measured: 900 of 1000 ms). The two switches for Vulkan are for WebGPU. Without
// them a game loses its graphics device after the first picture (measured: 2 of 140 frames were drawn).

const SOFTWARE = [ '--use-angle=swiftshader', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader' ];
const HEADLESS = [ '--headless', '--window-size=1920,1080', '--enable-unsafe-swiftshader', ...( process.platform === 'linux' ? SOFTWARE : [] ) ];

/** A container often has only 64 MiB of shared memory. Pages crash there, unless the browser uses files instead. */
const littleSharedMemory = () => { try { const { bavail, bsize } = fs.statfsSync( '/dev/shm' ); return bavail * bsize < 256 * 1048576; } catch { return false; } };

/**
 * @param {Object} browser - From findBrowser().
 * @param {Object} options - The user's `headless` and `sandbox`, more `flags` for the browser, and `each`: milliseconds between two looks at the
 *   running function, see profile.js.
 * @return {Object} `version`, `go( address )`, `ask( expression )`, `views()`, `profiles()`, `over` (resolves when no page is left, with the reason) and `close()`.
 */
export async function openChrome( browser, { headless, sandbox, flags, each } ) {

	const { child, ended, running, clean } = launch( browser, {
		pipes: [ 'pipe', 'pipe' ],
		args: ( profile ) => [ `--user-data-dir=${ profile }`, ...SWITCHES, ...( headless ? HEADLESS : [ '--start-maximized' ] ), ...( sandbox ? [] : [ '--no-sandbox' ] ),
			...( littleSharedMemory() ? [ '--disable-dev-shm-usage' ] : [] ), ...flags, 'about:blank' ],
		env: ( profile ) => ( {
			BREAKPAD_DUMP_LOCATION: path.join( profile, 'crashes' ), // else Chrome writes into the crash folder of the user's own Chrome
			...( process.platform === 'win32' ? { TMP: profile, TEMP: profile } // Edge leaves a file there (cv_debug.log). Like this it goes away with the profile
				: profile.length > 80 ? { TMPDIR: '/tmp' } : {} ) // it puts a socket there, and their names have a limit: 108 letters on Linux, 104 on macOS
		} )
	} );

	const targets = new Map(); // session -> page, frame or worker. `records`: the recorder is in it
	let isOver, isReady, page = null, refused = null, rest = '';
	const over = new Promise( ( resolve ) => { isOver = resolve; } ), ready = new Promise( ( resolve ) => { isReady = resolve; } );
	const { ask: send, hear, end } = talk( ( text ) => child.stdio[ 3 ].write( text + '\0' ), ( event ) => events[ event.method ]?.( event.params, event.sessionId ) );

	ended.then( ( problem ) => { end( problem ); isOver( 'The browser was closed' ); } );
	child.stdio[ 3 ]?.on( 'error', () => {} ); // it has ended, `ended` tells why
	child.stdio[ 4 ]?.on( 'error', () => {} ).setEncoding( 'utf8' ).on( 'data', ( text ) => { const parts = text.split( '\0' ); parts[ 0 ] = rest + parts[ 0 ]; rest = parts.pop(); parts.forEach( hear ); } );

	// Everything new waits at its start until the recorder is in it. `Runtime` stays off: while it is on, every console message of the game
	// costs eight times as much (measured).

	const follow = ( ...types ) => ( { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: types.map( ( type ) => ( { type } ) ) } );

	const profile = ( sessionId ) => [ [ 'Profiler.enable' ], [ 'Profiler.setSamplingInterval', { interval: 1000 * each } ], [ 'Profiler.start' ] ].map( ( [ method, params ] ) => send( method, params, { sessionId } ) );

	const prepare = async ( sessionId, type ) => {

		const tell = ( method, params ) => send( method, params, { sessionId } ), steps = [];

		if ( type === 'worker' ) steps.push( tell( 'Runtime.addBinding', { name: STARTED } ), tell( 'Runtime.evaluate', { expression: RECORDER } ) ); // workers inside it do not matter, they have no requestAnimationFrame
		else steps.push( ...profile( sessionId ), tell( 'Page.enable' ), tell( 'Inspector.enable' ), tell( 'Page.addScriptToEvaluateOnNewDocument', { source: RECORDER } ), tell( 'Target.setAutoAttach', follow( 'iframe', 'worker' ) ) );

		steps.push( tell( 'Runtime.runIfWaitingForDebugger' ) );
		await Promise.allSettled( steps ); // a page can be gone again already

	};

	const left = () => [ ...targets.values() ].some( ( t ) => t.type === 'page' && t.crashed === false );

	const events = {

		'Target.attachedToTarget': async ( { sessionId, targetInfo: { type } } ) => {

			targets.set( sessionId, { type, records: type !== 'worker', crashed: false, dialog: false, contexts: [] } );
			await prepare( sessionId, type );
			if ( type === 'page' && page === null ) { page = sessionId; isReady(); }

		},

		'Target.detachedFromTarget': ( { sessionId } ) => { targets.delete( sessionId ); if ( page !== null && left() === false ) isOver( 'The window was closed' ); },
		'Inspector.targetCrashed': ( params, session ) => { targets.get( session ).crashed = true; if ( left() === false ) isOver( 'The page crashed' ); },

		// Most workers do not draw. The threads of Unity and Godot wait in a loop and never answer, and the game stands still if one of them ends. So
		// a worker is left alone until it asks for a canvas.

		'Runtime.bindingCalled': ( params, session ) => { targets.get( session ).records = true; Promise.allSettled( profile( session ) ); },

		// A server on this computer may have a certificate that nobody has signed, because nobody else can answer there. All others may not: somebody in
		// the same Wi-Fi could replace what the game loads from them.

		'Security.certificateError': ( { eventId, errorType, requestURL } ) => {

			if ( isThisComputer( requestURL ) === false ) refused = errorType;
			send( 'Security.handleCertificateError', { eventId, action: isThisComputer( requestURL ) ? 'continue' : 'cancel' } ).catch( () => {} );

		},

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
		const answers = await Promise.all( list.map( ( place ) => send( 'Runtime.evaluate', { expression: `${ expression }\n//# sourceURL=${ OURS }`, ...place, returnByValue: true, awaitPromise: true }, { sessionId, limit } ) ) );
		return answers.map( ( x ) => x.result.value ).filter( ( x ) => x !== undefined );

	};

	/**
	 * Runs an expression in every page, frame and worker. Gives the answers that are not undefined.
	 * `force`: at the end of the recording, open questions of the page are closed and endless loops are stopped, so that every page can answer.
	 * `silent` is called for a page that does not answer all the same.
	 */
	const ask = async ( expression, { limit = 3, force = false, silent } = {} ) => {

		const answers = await Promise.all( [ ...targets ].map( async ( [ sessionId, target ] ) => {

			if ( target.records === false || target.crashed || ( target.dialog && force === false ) ) return [];
			if ( target.dialog ) await answerDialog( sessionId );

			try { return await evaluate( sessionId, target, expression, limit ); } catch { /* gone, or stuck */ }

			if ( force === false || targets.has( sessionId ) === false ) return [];
			await send( 'Runtime.terminateExecution', {}, { sessionId, limit: 3 } ).catch( () => {} );
			return evaluate( sessionId, target, expression, 3 ).catch( ( problem ) => { if ( problem.late ) silent?.(); return []; } );

		} ) );

		return answers.flat();

	};

	/**
	 * Every page and frame, for click.js. The expressions run in a world of their own, so the page cannot change what they say.
	 * - `id`, and `parent`: the view around it, or null.
	 * - `ask( expression )`, and `inParent( work, ...values )`: runs a function in the view around it, for the <iframe> that shows this one.
	 * - `mouse`: the left button goes `down( x, y )` and `up( x, y )`. Every view counts from its own corner.
	 * - `isPart`: the browser draws it as a part of the view around it, so the mouse should go there. In Chrome it has none of its own then (tested).
	 */
	const views = async () => {

		const settled = async ( list ) => ( await Promise.allSettled( list ) ).flatMap( ( x ) => x.value ?? [] ); // without what is gone or stuck
		const listed = ( { frame, childFrames = [] } ) => [ frame, ...childFrames.flatMap( listed ) ], open = [ ...targets ].filter( ( [ , x ] ) => x.type !== 'worker' && x.crashed === false && x.dialog === false );

		const all = await settled( open.map( async ( [ sessionId ] ) => {

			const tell = ( method, params ) => send( method, params, { sessionId, limit: 3 } );
			const move = ( type, x, y, more ) => tell( 'Input.dispatchMouseEvent', { type, x, y, ...more } ), left = { button: 'left', clickCount: 1 };
			const mouse = { down: async ( x, y ) => { await move( 'mouseMoved', x, y ); await move( 'mousePressed', x, y, left ); }, up: ( x, y ) => move( 'mouseReleased', x, y, left ) };

			return settled( listed( ( await tell( 'Page.getFrameTree' ) ).frameTree ).map( async ( { id, parentId }, i ) => {

				const { executionContextId } = await tell( 'Page.createIsolatedWorld', { frameId: id, worldName: 'whylag' } );
				const ask = async ( expression ) => ( await tell( 'Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true } ) ).result.value;
				return { id, parentId, tell, executionContextId, ask, isPart: i > 0, mouse: i > 0 ? undefined : mouse };

			} ) );

		} ) );

		for ( const view of all ) {

			view.parent = view.parentId === undefined ? null : all.find( ( x ) => x.id === view.parentId );

			view.inParent = async ( work, ...values ) => {

				const { tell, executionContextId } = view.parent, { backendNodeId } = await tell( 'DOM.getFrameOwner', { frameId: view.id } ), { object: { objectId } } = await tell( 'DOM.resolveNode', { backendNodeId, executionContextId } );
				return ( await tell( 'Runtime.callFunctionOn', { objectId, functionDeclaration: work, arguments: values.map( ( value ) => ( { value } ) ), returnByValue: true } ) ).result.value;

			};

		}

		return all.filter( ( x ) => x.parent !== undefined );

	};

	/** Which functions were running: one record for every page, frame and worker, see profile.js. */
	const profiles = async () => ( await Promise.all( [ ...targets ].filter( ( [ , target ] ) => target.records ).map( ( [ sessionId ] ) => send( 'Profiler.stop', {}, { sessionId } ).then( ( { profile } ) => [ fromChrome( profile ) ], () => [] ) ) ) ).flat();

	const go = async ( address ) => {

		refused = null;
		const { errorText } = await send( 'Page.navigate', { url: address }, { sessionId: page, limit: 60 } );
		if ( errorText ) throw didNotOpen( address, refused ?? errorText, { headless } ); // for Chrome, a refusal is only an interruption

		// Else the keyboard stays in the address bar. If the page has opened a new tab meanwhile, that one stays in front: in a hidden tab, a game does
		// not draw. It can also come while the browser is told, so that is looked at again.

		const newest = () => [ ...targets.keys() ].findLast( ( id ) => targets.get( id ).type === 'page' );
		for ( let i = 0, front; i < 5 && front !== newest(); i ++ ) { front = newest(); await send( 'Page.bringToFront', {}, { sessionId: front } ).catch( () => {} ); }

	};

	const close = async () => {

		send( 'Browser.close' ).catch( () => {} );
		await Promise.race( [ ended, new Promise( ( resolve ) => setTimeout( resolve, 5000 ) ) ] );
		clean();

	};

	try {

		const { product } = await send( 'Browser.getVersion', {}, { limit: 60 } );
		running();
		await Promise.allSettled( [ send( 'Security.enable' ), send( 'Security.setOverrideCertificateErrors', { override: true } ) ] );
		await send( 'Browser.setDownloadBehavior', { behavior: 'deny' } ).catch( () => {} ); // else a file that the page sends would stay in the user's downloads
		await send( 'Target.setAutoAttach', follow( 'page' ) );
		await Promise.race( [ ready, over.then( () => { throw new Problem( 'The browser was closed' ); } ), new Promise( ( resolve, reject ) => setTimeout( () => reject( new Problem( noPage( browser.name ) ) ), 20000 ).unref() ) ] );
		return { version: product, go, ask, views, profiles, over, close };

	} catch ( error ) { clean(); throw error; }

}
