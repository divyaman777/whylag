/**
 * The command: opens the game, records it, prints why it stutters.
 */

import fs from 'node:fs';
import { addresses, didNotOpen } from './address.js';
import { findBrowser } from './browsers.js';
import { openChrome } from './chrome.js';
import { NO_SCREEN } from './launch.js';
import { HELP, parse, Problem } from './options.js';
import { ABILITIES, ERROR_PAGE, RESET, SNAPSHOT } from './recorder.js';

const VERSION = JSON.parse( fs.readFileSync( new URL( '../../package.json', import.meta.url ), 'utf8' ) ).version;
const HIDDEN = 'Recorded without a window, so these numbers do not stand for real players.';

const sleep = ( seconds ) => new Promise( ( resolve ) => setTimeout( resolve, 1000 * seconds ) );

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

		const answer = await play( options );
		await write( process.stdout, answer );
		return 0;

	} catch ( error ) {

		await say( error instanceof Problem ? error.message : `stutterscope itself has made a mistake: ${ error.message }. Please report it: https://github.com/divyaman777/stutterscope/issues` );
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

async function play( { address, seconds, skip, browser: wanted, flags, json, headless, sandbox } ) {

	const list = addresses( address ), found = findBrowser( wanted );
	const noScreen = [ 'win32', 'darwin' ].includes( process.platform ) === false && ! process.env.DISPLAY && ! process.env.WAYLAND_DISPLAY;
	if ( noScreen && headless === false ) throw new Problem( NO_SCREEN, 2 );

	const stop = waitForStop(), stopped = stop.then( () => { throw new Problem( 'Stopped before there was an answer.', 130 ); } );
	stopped.catch( () => {} );
	const browser = await Promise.race( [ openChrome( found, { headless, sandbox, flags } ), stopped ] );

	try {

		const over = browser.over.then( ( why ) => { throw new Problem( `${ why } before there was an answer.` ); } );
		over.catch( () => {} );
		await Promise.race( [ open( browser, list ), stopped, over ] );
		say( `Recording for ${ skip + seconds } seconds in ${ found.name }.${ headless ? '' : ' Play the game in the new window and keep it visible.' }` );
		return print( await record( browser, { seconds, skip, stop } ), { json, headless, browser: browser.version } );

	} finally { await browser.close(); }

}

/** Opens the first of these addresses that works. */
async function open( browser, list ) {

	const problems = [];

	for ( const address of list ) {

		try {

			await browser.go( address );

			// Some hosts answer 404 and send the game all the same. So the page gets a moment to show a canvas.

			let status;
			for ( let i = 0; i < 4 && ( i === 0 || status !== undefined ); i ++ ) { if ( i > 0 ) await sleep( 0.5 ); [ status ] = await browser.ask( ERROR_PAGE ); }
			if ( status === undefined ) return;
			problems.push( didNotOpen( address, status ) );

		} catch ( problem ) { problems.push( problem ); }

	}

	throw problems.find( ( x ) => x.answered ) ?? problems[ 0 ];

}

async function record( browser, { seconds, skip, stop } ) {

	const pages = new Map(); // every page keeps its last state, also when it is gone
	let note = '', cost = 0;

	const look = async ( how ) => { for ( const x of await browser.ask( SNAPSHOT, how ) ) { pages.set( x.id, x ); cost = x.ms; } };

	const begun = Date.now(), past = () => ( Date.now() - begun ) / 1000;
	const ended = Promise.race( [ stop, browser.over ] ).then( ( why ) => { note = `${ why } after ${ Math.round( past() ) } seconds.`; return true; } );

	// The page can go away at any time, so the tool looks at the recording again and again: often at the start, later every 5 seconds. The sum
	// of a long recording takes some milliseconds. The game must not feel that, so it may use a thousandth of the time at most.

	const wait = async ( time, each ) => {

		const until = Date.now() + 1000 * time, left = () => ( until - Date.now() ) / 1000;
		while ( left() > 0 && await Promise.race( [ ended, sleep( Math.min( left(), Math.max( 1, cost, Math.min( 5, past() / 2 ) ) ) ) ] ) === undefined ) if ( left() > 0 ) await each?.();

	};

	await wait( skip );
	if ( skip > 0 ) await browser.ask( RESET );
	await wait( seconds, look );
	await look( { force: true } );

	const drawn = [ ...pages.values() ].filter( ( x ) => x.report.drawnFrames > 0 ).sort( ( a, b ) => b.report.drawnFrames - a.report.drawnFrames );
	if ( drawn.length > 0 ) return { pages: drawn, note };
	throw new Problem( note !== '' ? `${ note } Nothing had been drawn until then.` : await whyNothing( browser, [ ...pages.values() ] ), note.startsWith( 'Stopped' ) ? 130 : 1 );

}

async function whyNothing( browser, pages ) {

	const [ able ] = await browser.ask( ABILITIES );
	if ( able?.webgl === false && able.webgpu === false ) return 'This browser has neither WebGL nor WebGPU here, so no game can draw. Usually there is no graphics chip, or hardware acceleration is switched off in the browser.';
	if ( pages.length > 0 && pages.every( ( x ) => x.hidden ) ) return 'The window was hidden, and browsers stop hidden pages. Keep it visible while it records.';

	return [ 'No game was seen: nothing was drawn with WebGL or WebGPU.',
		able?.secure === false && able.webgpu === false ? 'WebGPU only works with https or localhost.' : '',
		pages.some( ( x ) => x.address.startsWith( 'file:' ) ) ? 'Many games do not run from a file: start a web server for it.' : '' ].filter( Boolean ).join( ' ' );

}

function print( { pages, note }, { json, headless, browser } ) {

	const notes = [ note, headless ? HIDDEN : '' ].filter( Boolean );

	// \x9b and its neighbours are commands for some terminals. JSON leaves them as they are.

	if ( json ) return JSON.stringify( pages.map( ( { address, report } ) => ( { address, browser, headless, notes, ...report } ) ), null, 2 ).replace( /[\x7f-\x9f]/g, ( x ) => '\\u00' + x.charCodeAt( 0 ).toString( 16 ) );

	return plain( [ ...notes, ...pages.map( ( { address, report, text } ) => [ pages.length > 1 ? address : '',
		report.gpu ? `Graphics: ${ report.gpu }${ report.canvas ? `, picture ${ report.canvas.join( ' x ' ) }` : '' }` : '', text ].filter( Boolean ).join( '\n' ) ) ].join( '\n\n' ) );

}
