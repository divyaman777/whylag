/**
 * The command: opens the game, records it, prints why it stutters.
 */

import fs from 'node:fs';
import { addresses, answer, didNotOpen, isQuestion } from './address.js';
import { framesOf, gpuTestOf, inPlainWords, NO_USE, pageOf, quoted, wayThere, whyNot, wrongOf } from './answers.js';
import { findBrowser } from './browsers.js';
import { openChrome } from './chrome.js';
import { nobodyPlayed, pressAll } from './click.js';
import { compare, describeChange, describeRuns, expand, readRuns, setsOf, summaryOf } from './compare.js';
import { openFirefox } from './firefox.js';
import { NO_SCREEN } from './launch.js';
import { watchLives } from './lives.js';
import { HELP, parse, Problem } from './options.js';
import { busiest, FRAMES, inWords } from './profile.js';
import { ABILITIES, gpuTestBegins, gpuTestEnds, isFine, RESET, SNAPSHOT, startGpuTest, WRONG_PAGE } from './recorder.js';

const VERSION = JSON.parse( fs.readFileSync( new URL( '../../package.json', import.meta.url ), 'utf8' ) ).version;
const REPORT = 'Please report it: https://github.com/divyaman777/whylag/issues';
const SLOW = 50; // milliseconds, from here on the recorder calls a frame slow
const PATIENCE = 30; // seconds for a page that stands still when the recording ends
const LULL = 20; // seconds that the test of the GPU may wait for a slow moment

const sleep = ( seconds ) => new Promise( ( resolve ) => setTimeout( resolve, 1000 * seconds ) );
const spell = ( seconds ) => `${ seconds } second${ seconds === 1 ? '' : 's' }`;

// Pages choose some of these words themselves. They must not be able to send commands to the terminal.

const plain = ( text ) => String( text ).replace( /[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '' );
const write = ( stream, text ) => new Promise( ( resolve ) => stream.write( text + '\n', resolve ) ); // gives the error, if there is one
const say = ( text ) => write( process.stderr, plain( text ) );
const later = ( seconds, text ) => setTimeout( () => say( text ), 1000 * seconds );

/** @return {Promise<number>} The exit code. The help explains it. */
export async function main( args ) {

	for ( const stream of [ process.stdout, process.stderr ] ) stream.on( 'error', () => {} ); // `whylag ... | head` closes it early

	try {

		const options = parse( args );
		if ( options.help || options.version ) { await write( process.stdout, options.help ? HELP : VERSION ); return 0; }

		const answer = async ( text ) => { const error = await write( process.stdout, text ); if ( error && error.code !== 'EPIPE' ) throw new Problem( `The answer could not be written: ${ error.message }.` ); };

		if ( options.files ) {

			const [ before, after ] = setsOf( expand( options.files ) ).map( ( set ) => set.flatMap( readRuns ) ), change = compare( before, after );
			await answer( options.json ? JSON.stringify( change, null, 2 ) : plain( describeChange( change ) ) );
			return 0;

		}

		const { results, problem } = await playAll( options );
		await answer( print( results, options ) );
		if ( problem !== null ) throw problem;
		if ( results.some( ( { pages } ) => pages.some( ( x ) => x.report.error ) ) ) throw new Problem( `The recording ended early because of a mistake in this tool. The numbers up to then are right. ${ REPORT }` );
		return 0;

	} catch ( error ) {

		await say( error instanceof Problem ? error.message : `WhyLag itself has made a mistake: ${ error.message }. ${ REPORT }` );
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

/** Plays as often as `--runs` says. If one does not work, or somebody ends it, the answers of the others are not lost. */
async function playAll( options ) {

	const results = [], { runs } = options;
	let stop = null, isStopped = false, problem = null;
	const stopOnce = () => stop ??= waitForStop().then( ( why ) => { isStopped = true; return why; } );

	for ( let run = 1; run <= runs && problem === null && isStopped === false; run ++ ) {

		if ( runs > 1 ) say( `Run ${ run } of ${ runs }.` );
		try { results.push( { run, ...await play( options, stopOnce ) } ); } catch ( error ) { problem = error; }

	}

	// A run that somebody has ended early cannot be compared with the others

	if ( isStopped && results.length > ( problem === null ? 1 : 0 ) ) { if ( problem === null ) results.pop(); problem = null; say( `Stopped. The run that was not complete is left out.` ); }
	if ( results.length === 0 ) throw problem;
	return { results, problem };

}

async function play( { address, seconds, skip, clicks, browser: wanted, flags, headless, sandbox }, waitForStop ) {

	const list = addresses( address ), found = findBrowser( wanted );
	if ( hasNoScreen() && headless === false ) throw new Problem( NO_SCREEN, 2 );

	const stop = waitForStop(), stopped = stop.then( () => { throw new Problem( 'Stopped before there was an answer.', 130 ); } );
	stopped.catch( () => {} );
	const browser = await Promise.race( [ ( found.isFirefox ? openFirefox : openChrome )( found, { headless, sandbox, flags, list, each: Math.max( 1, ( skip + seconds ) / 60 ) } ), stopped ] );

	try {

		const over = browser.over.then( ( why ) => { throw new Problem( `${ why } before there was an answer.` ); } );
		over.catch( () => {} );
		const opened = await Promise.race( [ open( browser, list, { hasWindow: headless === false } ), stopped, over ] ) ? Date.now() : 0; // else a person may have clicked already
		if ( clicks.length > 0 ) await Promise.race( [ pressAll( browser, clicks, { say } ), stopped, over ] );
		say( `Recording for ${ spell( skip + seconds ) } in ${ found.name }.${ headless ? '' : ' Play the game in the new window and keep it visible.' }` );
		const result = await record( browser, { seconds, skip, stop, hasClicked: clicks.length > 0, isFirefox: found.isFirefox, headless } );
		result.notes.push( await nobodyPlayed( browser, opened ) );
		return { ...result, browser: browser.version };

	} finally { await browser.close(); }

}

/** Opens the first of these addresses that works. Gives true if it opened at once, and false if it took time or a person. */
export async function open( browser, list, { hasWindow = false } = {} ) {

	const problems = [];

	for ( const address of list ) {

		let wrong, problem;

		try {

			await browser.go( address );
			for ( let i = 0; i < 4 && ( i === 0 || wrong?.why === 'ERR_ABORTED' ); i ++ ) { if ( i > 0 ) await sleep( 0.5 ); wrong = wrongOf( ( await browser.ask( WRONG_PAGE ) )[ 0 ] ); }
			if ( wrong === undefined ) return true;
			problem = didNotOpen( address, wrong.why );

		} catch ( error ) { problem = error; }

		if ( await getsBetter( browser, address, problem.why, { hasWindow, hasCode: wrong?.hasCode } ) ) return false;
		problems.push( problem );
		if ( problem.why > 400 ) break; // this is the right server. Many say 400 to http where they expect https.

	}

	throw problems.find( ( x ) => x.answered ) ?? problems[ 0 ];

}

/** Some hosts answer 404 and send the game all the same. Others want a login first, or check the browser. So such a page gets time to become the game. */
async function getsBetter( browser, address, why, { hasWindow, hasCode } ) {

	const asks = isQuestion( address, why ), person = hasWindow && ( asks || [ 401, 403, 429, 503 ].includes( why ) ), end = Date.now() + 1000 * ( person ? 120 : hasCode ? 10 : 0 );
	if ( person ) say( `Attention: ${ asks ? 'the browser asks first whether to open this page, probably because it has no https. Read it in the window and decide there. If you open the page, the recording starts.'
		: `${ answer( why ) } If the page wants you to log in, or checks your browser, do that in the window. The recording starts after that.` }` );
	else if ( hasCode ) say( `Attention: ${ answer( why ) } The page has 10 seconds to show a game all the same.` );

	while ( Date.now() < end ) {

		await sleep( 0.5 );
		const answers = await browser.ask( isFine( new URL( address ).host ) );
		if ( answers.includes( true ) ) return true;
		if ( asks && answers.includes( false ) ) return false;

	}

	return false;

}

async function record( browser, { seconds, skip, stop, hasClicked, isFirefox, headless } ) {

	const pages = new Map(), lives = watchLives(); // every page keeps its last state, also when it is gone
	let note = '', cost = 0, isChanged = false, start = 0; // start: after --skip

	const look = async ( how ) => {

		const asked = past() - start, answers = ( await browser.ask( SNAPSHOT, how ) ).map( pageOf );
		lives.saw( answers.filter( Boolean ), asked, past() - start );

		for ( const x of answers ) {

			if ( x === null ) { isChanged = true; continue; }
			cost = pages.has( x.id ) ? x.ms : 0; // the first time is always slow
			pages.set( x.id, x );

		}

	};

	const noAnswer = () => note.startsWith( 'Stopped' ) ? 130 : 1;
	const begun = Date.now(), past = () => ( Date.now() - begun ) / 1000;
	const ended = Promise.race( [ stop, browser.over ] ).then( ( why ) => { note = `${ why } after ${ spell( Math.round( past() ) ) }.`; return true; } );

	// The page can go away at any time, so the tool looks at the recording again and again: often at the start, later every 5 seconds. The sum
	// of a long recording takes some milliseconds. The game must not feel that, so it may use a thousandth of the time at most.

	const wait = async ( time, each ) => {

		const until = Date.now() + 1000 * time, left = () => ( until - Date.now() ) / 1000;
		while ( left() > 0 && await Promise.race( [ ended, sleep( Math.min( left(), Math.max( 1, cost, Math.min( 5, past() / 2 ) ) ) ) ] ) === undefined ) if ( left() > 0 ) await each?.();

	};

	await wait( skip );
	if ( note !== '' ) throw new Problem( `${ note } The first ${ spell( skip ) } are left out (--skip), so there is no answer.`, noAnswer() );
	if ( skip > 0 || hasClicked ) { await browser.ask( RESET ); start = past(); }
	await wait( seconds, look );

	// If the game stands still just now, that belongs into the answer. It is only known when it goes on. After Ctrl+C nobody wants to wait for long.

	const last = async ( limit ) => {

		let isSilent = false;
		await look( { force: true, limit, silent: () => { isSilent = true; } } );
		return isSilent ? `The page has not answered for ${ spell( limit ) }, so the end is missing here. Its code may be stuck in an endless loop.` : '';

	};

	let hint = note === '' ? later( 3, `The page does not answer at the moment. It has ${ spell( PATIENCE ) } to go on. Ctrl+C ends that.` ) : null;
	const silence = await ( note === '' ? Promise.race( [ last( PATIENCE ), ended.then( () => last( 3 ) ) ] ) : last( 3 ) );
	clearTimeout( hint );
	note = [ note, silence ].filter( Boolean ).join( ' ' );

	const drawn = [ ...pages.values() ].filter( ( x ) => x.report.drawnFrames > 0 ).sort( ( a, b ) => b.report.drawnFrames - a.report.drawnFrames );
	const broken = [ ...pages.values() ].find( ( x ) => x.report.error );
	if ( drawn.length === 0 && broken ) throw new Error( quoted( broken.report.error, 200 ) );
	if ( drawn.length === 0 && isChanged ) throw new Problem( NO_USE );
	if ( drawn.length === 0 ) throw new Problem( note !== '' ? `${ note } Nothing had been drawn until then.` : await whyNothing( browser, [ ...pages.values() ], isFirefox ), noAnswer() );

	const [ { id, report } ] = drawn, result = { pages: drawn, notes: [ note, lives.whatIsLost( id, note !== '' ) ] };

	// The next question: which functions are it?

	if ( [ 'gpu', 'building', 'idle', null ].includes( report.main ) === false ) drawn[ 0 ].functions = await functionsOf( browser, drawn[ 0 ] );

	// Or what keeps the GPU busy? The recorder has a test for that. In Chrome, a slow GPU can hide completely behind thousands of draw calls, so it is
	// tested then too. And wherever else the recorder recommends the test, because nobody can start it from outside.

	const mayBeGpu = report.main === 'gpu' || ( report.main === 'script' && report.drawCalls >= 3000 ) || inPlainWords( report ).includes( 'testGpu()' );

	if ( mayBeGpu && note === '' && ! report.error ) result.notes.push( await askTheGpu( browser, drawn[ 0 ], { ended, headless } ) );

	return result;

}

/**
 * Tests what keeps the GPU busy, and puts the result into the report. This only helps where the game is slow, so the test may have to wait.
 * @return {Promise<string>} Why there is no result, or nothing.
 */
async function askTheGpu( browser, { id, report }, { ended, headless } ) {

	const ask = ( question, limit ) => Promise.race( [ browser.ask( question, { limit } ).then( ( [ answer ] ) => answer ), ended.then( () => null ) ] );

	if ( await ask( startGpuTest( id, LULL ), 10 ) === true ) {

		say( `The game runs faster now than in the slow part of the recording. Waiting up to ${ LULL } seconds for a slow moment, to test the GPU there.${ headless ? '' : ' If you can, go back to where it was slow.' }` );
		if ( await ask( gpuTestBegins( id ), LULL + 10 ) === null ) return '';

	}

	say( 'Testing the GPU for a few seconds. The picture is wrong meanwhile.' );
	const hint = later( 20, 'The game is very slow, so the test takes longer.' ), test = await ask( gpuTestEnds( id ), 120 ); // six steps of 13 seconds at most, see gpu-test.js
	clearTimeout( hint );
	if ( test === null ) return '';
	report.gpuTest = test ? gpuTestOf( test, report ) : null;
	if ( report.gpuTest === null ) return `The GPU test did not work: ${ test === undefined ? 'it took too long.' : whyNot( test ) }`;
	report.gpuTest.text += wayThere( report );
	return '';

}

/** Is `report.main` the answer for the slow frames, or for all others? */
const isAboutSlow = ( { steady, slowFrames } ) => steady === false && slowFrames > 0;

/** The functions that took the time in these frames. Null if nobody knows. */
async function functionsOf( browser, { id, report } ) {

	const known = framesOf( ( await browser.ask( FRAMES( id ) ) )[ 0 ] );
	if ( known === null ) return null; // the page is gone

	const frames = known.frames.filter( ( [ , ms ] ) => ( ms > SLOW ) === isAboutSlow( report ) );
	for ( const profile of await browser.profiles().catch( () => null ) ?? [] ) { const list = busiest( profile, known.clock, frames ); if ( list !== null ) return list; }
	return null;

}

async function whyNothing( browser, pages, isFirefox ) {

	const [ able ] = await browser.ask( ABILITIES );
	if ( isFirefox && able?.webgl === false && hasNoScreen() ) return 'On Linux, Firefox has no WebGL without a screen, not even with --headless. Start this command with xvfb-run, or use --browser chrome.';
	if ( able?.webgl === false && able.webgpu === false ) return 'This browser has neither WebGL nor WebGPU here, so no game can draw. Usually there is no graphics chip, or hardware acceleration is switched off in the browser.';
	if ( pages.length > 0 && pages.every( ( x ) => x.hidden ) ) return 'The window was hidden, and browsers stop hidden pages. Keep it visible while it records.';

	return [ 'No game was seen: nothing was drawn with WebGL or WebGPU. If it was still loading, give it more time with --skip.',
		able?.secure === false && able.webgpu === false ? 'WebGPU only works with https or localhost.' : '',
		isFirefox ? 'If the game draws in a worker, use Chrome, Edge or Chromium: Firefox does not let this tool into workers.' : '',
		pages.some( ( x ) => x.address.startsWith( 'file:' ) ) ? 'Many games do not run from a file: start a web server for it.' : '' ].filter( Boolean ).join( ' ' );

}

function print( results, options ) {

	if ( options.json ) return JSON.stringify( results.flatMap( ( { run, ...result } ) => inNumbers( result, options ).map( ( { address, ...x } ) => ( { address, run, ...x } ) ) ), null, 2 ).replace( /[\x7f-\x9f]/g, ( x ) => '\\u00' + x.charCodeAt( 0 ).toString( 16 ) ); // \x9b and its neighbours are commands for some terminals. JSON leaves them as they are
	if ( results.length === 1 ) return inText( results[ 0 ], options );

	const fps = ( { pages } ) => pages[ 0 ].report.fps, usual = [ ...results ].sort( ( a, b ) => fps( a ) - fps( b ) )[ Math.floor( ( results.length - 1 ) / 2 ) ];
	const all = results.map( ( result ) => inNumbers( result, options )[ 0 ] );
	return plain( [ describeRuns( summaryOf( all ) ), `Run ${ usual.run }, the one in the middle:\n${ inText( usual, options ) }` ].join( '\n\n' ) );

}

const notesOf = ( { pages, notes }, { headless } ) => {

	// The recorder knows the names of these "chips". Its text then says more than without a name.

	const isDrawnByProcessor = pages.some( ( { report } ) => inPlainWords( report ) !== inPlainWords( report, { headless: true } ) );
	return [ ...notes, headless ? `Recorded without a window${ isDrawnByProcessor ? ', and the processor did the work of the graphics chip' : '' }, so these numbers do not stand for real players.` : '' ].filter( Boolean );

};

const inNumbers = ( result, { headless } ) => { const notes = notesOf( result, { headless } ); return result.pages.map( ( { address, report, functions } ) => ( { address, browser: result.browser, headless, notes, ...report, functions: functions?.slice( 0, 20 ) ?? null } ) ); };

function inText( result, { headless } ) {

	const { pages } = result;

	return plain( [ ...notesOf( result, { headless } ), ...pages.map( ( { address, report, functions } ) => [ pages.length > 1 ? address : '',
		report.gpu ? `Graphics: ${ quoted( report.gpu, 200 ) }${ report.canvas ? `, picture ${ report.canvas.join( ' x ' ) }` : '' }` : '', inPlainWords( report, { headless } ), inWords( functions ?? null, `the ${ isAboutSlow( report ) ? 'slow' : 'usual' } frames` ) ].filter( Boolean ).join( '\n' ) ) ].join( '\n\n' ) );

}
