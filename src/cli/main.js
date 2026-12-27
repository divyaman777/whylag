/**
 * The command: opens the game, records it, prints why it stutters.
 */

import fs from 'node:fs';
import { addresses, didNotOpen } from './address.js';
import { findBrowser } from './browsers.js';
import { openChrome } from './chrome.js';
import { openFirefox } from './firefox.js';
import { NO_SCREEN } from './launch.js';
import { HELP, parse, Problem } from './options.js';
import { busiest, FRAMES, inWords } from './profile.js';
import { ABILITIES, RESET, SNAPSHOT, testGpu, WRONG_PAGE } from './recorder.js';

const VERSION = JSON.parse( fs.readFileSync( new URL( '../../package.json', import.meta.url ), 'utf8' ) ).version;
const HIDDEN = 'Recorded without a window, so these numbers do not stand for real players.';
const REPORT = 'Please report it: https://github.com/divyaman777/stutterscope/issues';
const SLOW = 50; // milliseconds, from here on the recorder calls a frame slow

const sleep = ( seconds ) => new Promise( ( resolve ) => setTimeout( resolve, 1000 * seconds ) );
const spell = ( seconds ) => `${ seconds } second${ seconds === 1 ? '' : 's' }`;

// Pages choose some of these words themselves. They must not be able to send commands to the terminal.

const plain = ( text ) => String( text ).replace( /[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '' );
const write = ( stream, text ) => new Promise( ( resolve ) => stream.write( text + '\n', resolve ) );
const say = ( text ) => write( process.stderr, plain( text ) );

/** @return {Promise<number>} The exit code. The help explains it. */
export async function main( args ) {

	for ( const stream of [ process.stdout, process.stderr ] ) stream.on( 'error', () => {} ); // `stutterscope ... | head` closes it early

	try {

		const options = parse( args );
		if ( options.help || options.version ) { await write( process.stdout, options.help ? HELP : VERSION ); return 0; }

		const result = await play( options );
		await write( process.stdout, print( result, options ) );
		if ( result.pages.some( ( x ) => x.report.error ) ) throw new Problem( `The recording ended early because of a mistake in this tool. The numbers up to then are right. ${ REPORT }` );
		return 0;

	} catch ( error ) {

		await say( error instanceof Problem ? error.message : `stutterscope itself has made a mistake: ${ error.message }. ${ REPORT }` );
		return error instanceof Problem ? error.code : 1;

	}

}

/** The first Ctrl+C ends the recording, the second one everything. npm passes on a signal that has arrived already, so two at once are one. */
function waitForStop() {

	let first = 0;

	return new Promise( ( resolve ) => {

		for ( const signal of [ 'SIGINT', 'SIGTERM', 'SIGHUP' ] ) process.on( signal, () => {

			if ( first === 0 ) { first = Date.now(); resolve( 'Stopped' ); } else if ( Date.now() - first > 200 ) process.exit( 130 );

		} );

	} );

}

const hasNoScreen = () => [ 'win32', 'darwin' ].includes( process.platform ) === false && ! process.env.DISPLAY && ! process.env.WAYLAND_DISPLAY;

async function play( { address, seconds, skip, browser: wanted, flags, headless, sandbox } ) {

	const list = addresses( address ), found = findBrowser( wanted );
	if ( hasNoScreen() && headless === false ) throw new Problem( NO_SCREEN, 2 );

	const stop = waitForStop(), stopped = stop.then( () => { throw new Problem( 'Stopped before there was an answer.', 130 ); } );
	stopped.catch( () => {} );
	const browser = await Promise.race( [ ( found.isFirefox ? openFirefox : openChrome )( found, { headless, sandbox, flags, list, each: Math.max( 1, ( skip + seconds ) / 60 ) } ), stopped ] );

	try {

		const over = browser.over.then( ( why ) => { throw new Problem( `${ why } before there was an answer.` ); } );
		over.catch( () => {} );
		await Promise.race( [ open( browser, list ), stopped, over ] );
		say( `Recording for ${ spell( skip + seconds ) } in ${ found.name }.${ headless ? '' : ' Play the game in the new window and keep it visible.' }` );
		return { ...await record( browser, { seconds, skip, stop, isFirefox: found.isFirefox } ), browser: browser.version };

	} finally { await browser.close(); }

}

/** Opens the first of these addresses that works. */
export async function open( browser, list ) {

	const problems = [];

	for ( const address of list ) {

		try {

			await browser.go( address );

			// Some hosts answer 404 and send the game all the same. So the page gets a moment to show a canvas.

			let wrong;
			for ( let i = 0; i < 4 && ( i === 0 || wrong !== undefined ); i ++ ) { if ( i > 0 ) await sleep( 0.5 ); [ wrong ] = await browser.ask( WRONG_PAGE ); }
			if ( wrong === undefined ) return;
			problems.push( didNotOpen( address, wrong ) );

		} catch ( problem ) { problems.push( problem ); }

	}

	throw problems.find( ( x ) => x.answered ) ?? problems[ 0 ];

}

async function record( browser, { seconds, skip, stop, isFirefox } ) {

	const pages = new Map(); // every page keeps its last state, also when it is gone
	let note = '', cost = 0;

	const look = async ( how ) => { for ( const x of await browser.ask( SNAPSHOT, how ) ) { cost = pages.has( x.id ) ? x.ms : 0; pages.set( x.id, x ); } }; // the first time is always slow

	const begun = Date.now(), past = () => ( Date.now() - begun ) / 1000;
	const ended = Promise.race( [ stop, browser.over ] ).then( ( why ) => { note = `${ why } after ${ spell( Math.round( past() ) ) }.`; return true; } );

	// The page can go away at any time, so the tool looks at the recording again and again: often at the start, later every 5 seconds. The sum
	// of a long recording takes some milliseconds. The game must not feel that, so it may use a thousandth of the time at most.

	const wait = async ( time, each ) => {

		const until = Date.now() + 1000 * time, left = () => ( until - Date.now() ) / 1000;
		while ( left() > 0 && await Promise.race( [ ended, sleep( Math.min( left(), Math.max( 1, cost, Math.min( 5, past() / 2 ) ) ) ) ] ) === undefined ) if ( left() > 0 ) await each?.();

	};

	await wait( skip );
	if ( skip > 0 ) await browser.ask( RESET );
	await wait( seconds, look );
	await look( { force: true, silent: () => { note ||= 'The page does not answer any more. Its code may be stuck in an endless loop.'; } } );

	const drawn = [ ...pages.values() ].filter( ( x ) => x.report.drawnFrames > 0 ).sort( ( a, b ) => b.report.drawnFrames - a.report.drawnFrames );
	const broken = [ ...pages.values() ].find( ( x ) => x.report.error );
	if ( drawn.length === 0 && broken ) throw new Error( broken.report.error.split( '\n' )[ 0 ] );
	if ( drawn.length === 0 ) throw new Problem( note !== '' ? `${ note } Nothing had been drawn until then.` : await whyNothing( browser, [ ...pages.values() ], isFirefox ), note.startsWith( 'Stopped' ) ? 130 : 1 );

	const result = { pages: drawn, notes: [ note ] }, [ { id, report, text } ] = drawn;

	// The next question: which functions are it?

	if ( [ 'gpu', 'building', 'idle', null ].includes( report.main ) === false ) drawn[ 0 ].functions = await functionsOf( browser, drawn[ 0 ] );

	// Or what keeps the GPU busy? The recorder has a test for that. In Chrome, a slow GPU can hide completely behind thousands of draw calls, so it is
	// tested then too. And wherever else the recorder recommends the test, because nobody can start it from outside.

	const mayBeGpu = report.main === 'gpu' || ( report.main === 'script' && report.drawCalls >= 3000 ) || text.includes( 'testGpu()' );

	if ( mayBeGpu && note === '' && ! report.error ) {

		say( 'Testing the GPU for a few seconds. The picture is wrong meanwhile.' );
		const [ test = { problem: 'it took too long.' } ] = await Promise.race( [ browser.ask( testGpu( id ), { limit: 70 } ), ended.then( () => [ null ] ) ] );
		if ( test?.problem ) result.notes.push( `The GPU test did not work: ${ test.problem }` );
		else if ( test ) { report.gpuTest = test; drawn[ 0 ].text += '\n' + test.text; }

	}

	return result;

}

/** Is `report.main` the answer for the slow frames, or for all others? */
const isAboutSlow = ( { steady, slowFrames } ) => steady === false && slowFrames > 0;

/** The functions that took the time in these frames. Null if nobody knows. */
async function functionsOf( browser, { id, report } ) {

	const [ known ] = await browser.ask( FRAMES( id ) );
	if ( known === undefined ) return null; // the page is gone

	const frames = known.frames.filter( ( [ , ms ] ) => ( ms > SLOW ) === isAboutSlow( report ) );
	for ( const profile of await browser.profiles().catch( () => null ) ?? [] ) { const list = busiest( profile, known.clock, frames ); if ( list !== null ) return list; }
	return null;

}

async function whyNothing( browser, pages, isFirefox ) {

	const [ able ] = await browser.ask( ABILITIES );
	if ( isFirefox && able?.webgl === false && hasNoScreen() ) return 'On Linux, Firefox has no WebGL without a screen, not even with --headless. Start this command with xvfb-run, or use --browser chrome.';
	if ( able?.webgl === false && able.webgpu === false ) return 'This browser has neither WebGL nor WebGPU here, so no game can draw. Usually there is no graphics chip, or hardware acceleration is switched off in the browser.';
	if ( pages.length > 0 && pages.every( ( x ) => x.hidden ) ) return 'The window was hidden, and browsers stop hidden pages. Keep it visible while it records.';

	return [ 'No game was seen: nothing was drawn with WebGL or WebGPU.',
		able?.secure === false && able.webgpu === false ? 'WebGPU only works with https or localhost.' : '',
		isFirefox ? 'If the game draws in a worker, use Chrome, Edge or Chromium: Firefox does not let this tool into workers.' : '',
		pages.some( ( x ) => x.address.startsWith( 'file:' ) ) ? 'Many games do not run from a file: start a web server for it.' : '' ].filter( Boolean ).join( ' ' );

}

function print( { pages, notes, browser }, { json, headless } ) {

	notes = [ ...notes, headless ? HIDDEN : '' ].filter( Boolean );

	// \x9b and its neighbours are commands for some terminals. JSON leaves them as they are.

	if ( json ) return JSON.stringify( pages.map( ( { address, report, functions } ) => ( { address, browser, headless, notes, ...report, functions: functions?.slice( 0, 20 ) ?? null } ) ), null, 2 ).replace( /[\x7f-\x9f]/g, ( x ) => '\\u00' + x.charCodeAt( 0 ).toString( 16 ) );

	return plain( [ ...notes, ...pages.map( ( { address, report, text, functions } ) => [ pages.length > 1 ? address : '',
		report.gpu ? `Graphics: ${ report.gpu }${ report.canvas ? `, picture ${ report.canvas.join( ' x ' ) }` : '' }` : '', text, inWords( functions ?? null, `the ${ isAboutSlow( report ) ? 'slow' : 'usual' } frames` ) ].filter( Boolean ).join( '\n' ) ) ].join( '\n\n' ) );

}
