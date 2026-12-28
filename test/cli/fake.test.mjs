// The whole command with an invented browser that makes mistakes. Needs no real browser and no screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { refuseUpdate, untilItWorks } from '../../src/cli/firefox.js';
import { Problem } from '../../src/cli/options.js';
import { HINTS } from '../../src/explain.js';

const here = import.meta.dirname, windows = process.platform === 'win32', skip = windows && 'on Windows a script cannot stand in for a program';

// The command only starts what looks like a browser

const made = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ), chrome = path.join( made, 'chrome' );
if ( windows === false ) fs.symlinkSync( path.join( here, 'fake-browser.mjs' ), chrome );
test.after( () => fs.rmSync( made, { recursive: true } ) );

const run = ( mode, { program = chrome, out = 'pipe', args = [ '--seconds', '3' ], env = {}, hasWindow = false } = {} ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ); // everything of this run lands here
	const { status, stdout, stderr } = spawnSync( process.execPath, [ path.join( here, '../../bin/whylag.mjs' ), 'localhost:1234', ...( hasWindow ? [] : [ '--headless' ] ), '--browser', program, ...args ], { encoding: 'utf8', stdio: [ 'ignore', out, 'pipe' ], env: { ...process.env, FAKE: mode, TMPDIR: folder, ...env } } );
	assert.deepEqual( fs.readdirSync( folder ), [], 'a folder was left' );
	fs.rmdirSync( folder );
	return { status, stdout, stderr, last: stderr.trim().split( '\n' ).pop() };

};

test( 'a browser that does everything right', { skip }, () => {

	for ( const mode of [ '', 'slices' ] ) { // the second one sends every byte on its own

		const x = run( mode, { args: [ '--seconds', '1' ] } );
		assert.equal( x.status, 0, x.last );
		assert.match( x.stdout, /\nGraphics: "the chip ☃"\n.* frames per second over / );
		assert.equal( JSON.parse( run( mode, { args: [ '--seconds', '1', '--json' ] } ).stdout )[ 0 ].browser, 'Fäke/1 – ☃' );

	}

} );

test( 'several runs, each in a new browser', { skip }, () => {

	const args = [ '--seconds', '1', '--runs', '2' ], text = run( '', { args } ), json = run( '', { args: [ ...args, '--json' ] } );
	assert.deepEqual( [ text.status, json.status ], [ 0, 0 ], text.stderr );
	assert.match( text.stderr, /^Run 1 of 2\.\nRecording for 1 second[^]*\nRun 2 of 2\.\nRecording for 1 second/ );
	assert.match( text.stdout, /^2 runs: the middle value, and the lowest and the highest\.\nFrames per second +0\.0\n[^]*\nMain cause: nothing was too slow \(2 of 2 runs\)\n\nRun 1, the one in the middle:\n[^]*\nGraphics: "the chip ☃"\n/ );
	assert.deepEqual( JSON.parse( json.stdout ).map( ( x ) => [ x.run, x.address ] ), [ [ 1, 'http://game/' ], [ 2, 'http://game/' ] ] );
	assert.deepEqual( JSON.parse( run( '', { args: [ '--seconds', '1', '--json' ] } ).stdout ).map( ( x ) => x.run ), [ 1 ] );
	assert.doesNotMatch( run( '', { args: [ '--seconds', '1' ] } ).stderr, /Run/ );

} );

test( 'one of several runs does not work', { skip }, () => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) );

	try {

		const x = run( 'once', { args: [ '--seconds', '1', '--runs', '3', '--json' ], env: { FAKE_OUT: path.join( folder, 'started' ) } } );
		assert.deepEqual( JSON.parse( x.stdout ).map( ( x ) => x.run ), [ 1 ], 'the answer of the first one is not lost' );
		assert.match( x.last, /closed/ );
		assert.doesNotMatch( x.stderr, /Run 3/ );
		assert.equal( x.status, 1 );

	} finally { fs.rmSync( folder, { recursive: true } ); }

} );

test( 'Ctrl+C in the second of three runs', { skip }, async () => {

	const child = spawn( process.execPath, [ path.join( here, '../../bin/whylag.mjs' ), 'localhost:1234', '--headless', '--browser', chrome, '--seconds', '2', '--runs', '3', '--json' ], { env: { ...process.env, FAKE: '' }, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	let out = '', err = '', isAsked = false;
	child.stdout.setEncoding( 'utf8' ).on( 'data', ( text ) => { out += text; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', ( text ) => { err += text; if ( isAsked === false && /Run 2[^]*Recording/.test( err ) ) { isAsked = true; setTimeout( () => child.kill( 'SIGINT' ), 300 ); } } );
	const code = await new Promise( ( resolve ) => child.on( 'close', resolve ) );
	assert.deepEqual( JSON.parse( out ).map( ( x ) => x.run ), [ 1 ] );
	assert.match( err, /Run 2 of 3\.[^]*The run that was not complete is left out/ );
	assert.doesNotMatch( err, /Run 3/ );
	assert.equal( code, 0 );

} );

test( 'without a window, the processor often draws, and nobody has to check a driver then', { skip }, () => {

	for ( const [ gpu, isProcessor ] of [ [ 'Microsoft Basic Render Driver', true ], [ 'llvmpipe, or similar', true ], [ 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)', true ], [ 'NVIDIA GeForce RTX 3060', false ] ] ) {

		const { stdout } = run( JSON.stringify( { report: { gpu } } ), { args: [ '--seconds', '1' ] } );
		assert.equal( stdout.includes( 'the processor did the work of the graphics chip' ), isProcessor, gpu );
		assert.doesNotMatch( stdout, /hardware acceleration/ );

	}

} );

test( 'a page that crashes and a window that closes still give the answer up to then', { skip }, () => {

	const crash = run( 'crash' ), closed = run( 'closed' );
	assert.match( crash.stdout, /The page crashed after [12] seconds?\.[^]*frames per second/ );
	assert.match( closed.stdout, /The window was closed after [12] seconds?\.[^]*frames per second/ );
	assert.deepEqual( [ crash.status, closed.status ], [ 0, 0 ] );

} );

test( 'much less was counted than asked for', { skip }, () => {

	const notes = ( told, seconds ) => { const x = run( JSON.stringify( told ), { args: [ '--seconds', String( seconds ), '--json' ] } ); assert.equal( x.status, 0, x.last ); return JSON.parse( x.stdout ).map( ( p ) => p.notes.filter( ( note ) => /missing/.test( note ) ).join() ); };
	const again = notes( { again: 2.5 }, 5 );
	assert.equal( again.length, 2, 'both recordings' );
	for ( const note of again ) assert.match( note, /^2\.\d of 5 s are missing, because the page was loaded again after 2\.\d s\. That starts a new recording\.$/ );
	assert.match( notes( { lost: 2 }, 4 )[ 0 ], /^(1\.9|2\.0) of 4 s are missing, and the reason is not known\.$/ );
	assert.match( run( JSON.stringify( { lost: 2 } ), { args: [ '--seconds', '3' ] } ).stdout, /^(1\.9|2\.0) of 3 s are missing, and the reason is not known\.\n\nRecorded without a window/, 'also without --json, before the numbers' );
	assert.deepEqual( notes( {}, 3 ), [ '' ] );

} );

test( 'an end before --skip is over', { skip }, () => {

	const x = run( 'crash', { args: [ '--skip', '5', '--seconds', '1' ] } );
	assert.match( x.last, /^The page crashed after [12] seconds?\. The first 5 seconds are left out \(--skip\), so there is no answer\.$/ );
	assert.equal( x.stdout, '' );
	assert.equal( x.status, 1 );

} );

test( 'an answer that cannot be written is no answer', { skip: skip || ( fs.existsSync( '/dev/full' ) === false && 'no disk that is always full here' ) }, () => {

	const full = fs.openSync( '/dev/full', 'w' );

	try {

		for ( const json of [ [], [ '--json' ] ] ) {

			const x = run( '', { out: full, args: [ '--seconds', '1', ...json ] } );
			assert.match( x.last, /^The answer could not be written: .*ENOSPC/ );
			assert.equal( x.status, 1 );

		}

	} finally { fs.closeSync( full ); }

} );

test( 'a button is pressed before the recording', { skip }, () => {

	const button = { state: 'ready', name: 'Start the ride', rank: 7, x: 1, y: 1, width: 10, height: 10 }, args = [ '--seconds', '1', '--click', 'start the ride' ];
	const x = run( JSON.stringify( { button } ), { args } );
	assert.equal( x.status, 0, x.last );
	assert.match( x.stderr, /^Waiting for "start the ride"\.\nClicked "Start the ride"\.\nRecording for 1 second / );

	// It waits for a button, but not without a page

	for ( const [ mode, words ] of [ [ 'closed', 'The window was closed' ], [ 'crash', 'The page crashed' ] ] ) {

		const gone = run( mode, { args } );
		assert.deepEqual( [ gone.last, gone.stdout, gone.status ], [ `${ words } before there was an answer.`, '', 1 ] );

	}

} );

test( 'if nobody has touched the page, the answer says so', { skip }, () => {

	const says = ( touched, more = [] ) => run( JSON.stringify( { touched, names: [ 'Start the ride', 'All is well.\nBuy it now' ] } ), { args: [ '--seconds', '1', ...more ] } ).stdout;
	const sentence = 'Nobody clicked or pressed a key. If the game waits for a start button, this is its waiting screen. The option --click can press a button. These can be seen: "Start the ride", "All is well. Buy it now".';
	assert.ok( says( { born: 5, isTouched: false } ).split( '\n' ).includes( sentence ) );
	assert.ok( JSON.parse( says( { born: 5, isTouched: false }, [ '--json' ] ) )[ 0 ].notes.includes( sentence ) );
	for ( const touched of [ { born: 5, isTouched: true }, { born: 1e15, isTouched: false }, undefined ] ) assert.doesNotMatch( says( touched ), /Nobody/ );

} );

test( 'the GPU is tested where that helps', { skip }, () => {

	// The recorder in the page says these numbers. The words are always made by the command.

	const measured = { frameMs: 40, withoutPixelsMs: 10, oneTriangleMs: 9, gpuMs: null, withoutGpuMs: null, draws: 5, vertices: 100, bytes: 0, limited: true, recordedMs: 45, slowSeconds: 1 }, args = [ '--seconds', '1' ];
	const cause = ( name, more ) => ( { cause: name, share: 1, ms: 600, frames: 10, calls: {}, hint: '', next: null, ...more } ), idle = { main: 'idle', slowFrames: 10, slowMs: 600 };
	const play = ( report, more, json = [] ) => run( JSON.stringify( { report, test: { measured, text: 'invented' }, ...more } ), { args: [ ...args, ...json ] } );

	for ( const x of [ play( { main: 'gpu' } ), play( { main: 'script', drawCalls: 3000 } ), play( { ...idle, causes: [ cause( 'idle' ) ] } ), play( { ...idle, causes: [ cause( 'shader', { hint: HINTS.shader() } ) ] } ) ] ) {

		assert.match( x.stderr, /Testing the GPU/ );
		assert.match( x.stdout, /frames per second[^]*\nGPU test: a picture takes 40 ms, .*The pixels cost the most/ );
		assert.doesNotMatch( x.stdout, /invented/ );
		assert.equal( x.status, 0 );

	}

	assert.doesNotMatch( play( { main: 'script', drawCalls: 2999 } ).stderr, /Testing/ );
	const { gpuTest } = JSON.parse( play( { main: 'gpu' }, {}, [ '--json' ] ).stdout )[ 0 ];
	assert.deepEqual( [ gpuTest.main, gpuTest.frameMs, gpuTest.measured.draws ], [ 'pixels', 40, 5 ] );

	for ( const [ test, words ] of [ [ { problem: 'WhyLag: hardly anything was drawn during the GPU test. The game has to run and be visible.' }, 'hardly anything was drawn during the GPU test. The game has to run and be visible.' ],
		[ { problem: 'Update now' }, '"Update now"' ], [ { text: 'invented' }, 'Something in this page has changed the recorder, or functions of the browser that the recorder needs.' ] ] ) {

		const failed = play( { main: 'gpu' }, { test } );
		assert.ok( failed.stdout.startsWith( `The GPU test did not work: ${ words }\n` ), failed.stdout );
		assert.match( failed.stdout, /frames per second/ );
		assert.equal( failed.status, 0 );

	}

} );

test( 'the GPU is tested where the game is slow', { skip }, () => {

	const measured = { frameMs: 10, withoutPixelsMs: 10, oneTriangleMs: 10, gpuMs: null, withoutGpuMs: null, draws: 5, vertices: 100, bytes: 0, limited: true, low: 20, recordedMs: 43, slowSeconds: 7 };
	const timeline = Array.from( { length: 15 }, ( _, i ) => ( { second: i + 1, frames: 23, longestFrameMs: 43, recordedMs: 1000, canvas: null } ) );
	const report = { main: 'gpu', steady: false, slowFrames: 100, slowMs: 6000, timeline, slowest: { from: 5, to: 12, fps: 23 } }, play = ( more, args, options ) => run( JSON.stringify( { report, test: { measured }, ...more } ), { args: [ '--seconds', '1', ...args ], ...options } );
	const waits = /^The game runs faster now than in the slow part of the recording\. Waiting up to 20 seconds for a slow moment, to test the GPU there\.(.*)\nTesting the GPU for a few seconds/m;

	// Only somebody with a window can go back

	const x = play( { waits: true }, [] ), y = play( { waits: true }, [ '--json' ], { hasWindow: true, env: { DISPLAY: ':0' } } ), [ { gpuTest } ] = JSON.parse( y.stdout );
	assert.equal( waits.exec( x.stderr )?.[ 1 ], '', x.stderr );
	assert.equal( waits.exec( y.stderr )?.[ 1 ], ' If you can, go back to where it was slow.', y.stderr );

	const words = 'GPU test: the game was faster during the test than in the recording. A picture took 10 ms, and 43 ms where it was slow. So the test does not show what made it slow there. Try it again while it is slow. To test the GPU where the game is slow, use --seconds 6: then the recording ends there, if the game does the same again.';
	assert.ok( x.stdout.includes( `\n${ words }\n` ), x.stdout );
	assert.deepEqual( [ gpuTest.main, gpuTest.faster, gpuTest.text, gpuTest.measured.recordedMs ], [ null, true, words, 43 ] );

	// It does not have to wait. And a page that says something else than its own report

	const z = play( { test: { measured: { ...measured, recordedMs: 0, slowSeconds: 0 } } }, [] );
	assert.doesNotMatch( z.stderr, /Waiting/ );
	assert.match( z.stdout, /\nGPU test: a picture took 10 ms, and the slow ones of the recording took 60 ms\./ );
	assert.doesNotMatch( z.stdout, /fast enough/ );

} );

test( 'the recorder in the page has made a mistake', { skip }, () => {

	const error = 'TypeError: x is not a function\n    at next (whylag:5:3)', args = [ '--seconds', '1' ], asks = /mistake.* Please report it: https:\/\/github\.com\//;
	const later = run( JSON.stringify( { report: { main: 'gpu', error } } ), { args } ), json = run( JSON.stringify( { report: { error } } ), { args: [ ...args, '--json' ] } ), atOnce = run( JSON.stringify( { report: { drawnFrames: 0, error } } ), { args } );

	assert.match( later.stdout, /frames per second/, 'the numbers up to then are right' );
	assert.doesNotMatch( later.stderr, /Testing/, 'a recorder that has stopped cannot test' );
	assert.equal( JSON.parse( json.stdout )[ 0 ].error, 'TypeError: x is not a function at next (whylag:5:3)' );
	assert.match( atOnce.last, /"TypeError: x is not a function at next \(whylag:5:3\)"\. Please/ );
	for ( const x of [ later, json, atOnce ] ) { assert.equal( x.status, 1 ); assert.match( x.last, asks ); }

} );

test( 'a browser that makes mistakes', { skip }, () => {

	const fails = ( x, words ) => { assert.match( x.last, words ); assert.equal( x.stdout, '' ); assert.equal( x.status, 1 ); };
	fails( run( 'garbage' ), /sent something that cannot be understood/ );
	fails( run( 'refuses' ), /Not today/ );
	fails( run( 'half' ), /closed/ );
	fails( run( 'no page' ), /shows no page to this tool.*chrome:\/\/policy/ ); // a rule of a company

} );

test( 'Firefox gets the settings that protect the Firefox of the user', { skip }, () => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ), file = path.join( folder, 'seen' ), program = path.join( folder, 'firefox' );

	try {

		fs.copyFileSync( path.join( here, 'fake-browser.mjs' ), program + '.mjs' );
		fs.writeFileSync( program, `#!/bin/sh\nexec "${ process.execPath }" "${ program }.mjs" "$@"\n`, { mode: 0o755 } );
		const x = run( 'firefox', { program, env: { FAKE_OUT: file, SNAP_NAME: 'code', SNAP_INSTANCE_NAME: 'code' } } ), seen = JSON.parse( fs.readFileSync( file, 'utf8' ) );

		assert.match( x.last, /closed before there was an answer.*this is all/ );
		assert.equal( x.status, 1 );
		assert.equal( seen.env.MOZ_DISABLE_UPDATE_PROCESSING, '1', 'without it, a start can install an update into the Firefox of the user and end it' );
		assert.equal( seen.env.MOZ_CRASHREPORTER_DISABLE, '1' );
		assert.equal( seen.env.MOZ_CRASHREPORTER_NO_REPORT, '1' );
		for ( const x of [ 'TMPDIR', 'TMP', 'TEMP' ] ) assert.equal( seen.env[ x ], seen.args[ seen.args.indexOf( '--profile' ) + 1 ], 'its lock for the start would stay in the temporary folder' );
		assert.equal( 'SNAP_NAME' in seen.env || 'SNAP_INSTANCE_NAME' in seen.env, false );
		for ( const x of [ '--remote-debugging-port=0', '--no-remote', '--new-instance', '--headless' ] ) assert.ok( seen.args.includes( x ), x );
		assert.doesNotMatch( seen.settings, /app\.update\.auto/, 'on Windows, Firefox would copy it into the installation of the user' );
		for ( const x of [ '"app.update.disabledForTesting", true', '"browser.shell.checkDefaultBrowser", false', '"security.fileuri.strict_origin_policy", true', '"browser.safebrowsing.phishing.enabled", true', '"dom.disable_open_during_load", true' ] ) assert.ok( seen.settings.includes( x ), x );

	} finally { fs.rmSync( folder, { recursive: true } ); }

} );

test( 'an old Firefox is not started while an update waits', { skip }, () => {

	const root = fs.realpathSync( fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ) ), put = ( file, text ) => { fs.mkdirSync( path.dirname( path.join( root, file ) ), { recursive: true } ); fs.writeFileSync( path.join( root, file ), text ); return path.join( root, file ); };

	try {

		const linux = put( 'firefox/firefox', '' ), mac = put( 'Applications/Firefox.app/Contents/MacOS/firefox', '' ), pc = put( 'pc/firefox.exe', '' );
		const caches = path.join( 'Library/Caches/Mozilla/updates', root, 'Applications/Firefox/updates/0/update.status' ), shared = 'Data/Mozilla-1de4eec8-1241-4177-a864-e594e8d1fb38/updates/308046B0AF4A39CB/updates/0/update.status';

		for ( const [ platform, program, ini, status ] of [ [ 'linux', linux, 'firefox/application.ini', 'firefox/updates/0/update.status' ], [ 'darwin', mac, 'Applications/Firefox.app/Contents/Resources/application.ini', caches ], [ 'win32', pc, 'pc/application.ini', shared ] ] ) {

			const check = () => refuseUpdate( program, { platform, home: root, env: { ProgramData: path.join( root, 'Data' ) } } );
			put( ini, '[App]\nVendor=Mozilla\nVersion=153.2.0\n' );
			check(); // nothing waits
			for ( const word of [ 'pending', 'pending-service', 'applied' ] ) { put( status, word + '\n' ); assert.throws( check, /An update of Firefox 153 is waiting/, `${ platform } ${ word }` ); }
			for ( const word of [ 'downloading', 'succeeded', 'failed: 6' ] ) { put( status, word ); check(); }
			put( status, 'pending' );
			put( ini, '[App]\nVersion=154.0\n' );
			check(); // from here on the variable does it

		}

		refuseUpdate( path.join( root, 'nothing' ), {} );

	} finally { fs.rmSync( root, { recursive: true } ); }

} );

test( 'Firefox starts again if its first tab does not work', async () => {

	const fine = () => true, broken = () => false, closed = () => { throw new Problem( 'The browser was closed.' ); };
	const silent = () => { throw Object.assign( new Problem( 'The browser did not answer within 30 seconds.' ), { late: true } ); }, stuck = () => silent(); // already while it starts

	for ( const [ tabs, log, problem ] of [
		[ [ fine ], 'start' ],
		[ [ broken, fine ], 'start close start' ],
		[ [ silent, fine ], 'start close start' ],
		[ [ stuck, fine ], 'start start' ],
		[ [ stuck, broken, fine ], 'start start close start' ],
		[ [ broken, broken, broken, fine ], 'start close start close start close', /^Problem: Firefox was started 3 times, but its window never got a page\. This computer may be too busy/ ],
		[ [ stuck, stuck, stuck, fine ], 'start start start', /^Problem: Firefox was started 3 times/ ],
		[ [ closed, fine ], 'start close', /The browser was closed/ ] // by a person, so it stays closed
	] ) {

		const steps = [], start = async () => {

			const tab = tabs.shift();
			steps.push( 'start' );
			if ( tab === stuck ) tab();
			return { hasTab: async () => tab(), close: async () => { steps.push( 'close' ); } };

		};

		if ( problem === undefined ) assert.equal( typeof ( await untilItWorks( start ) ).close, 'function' ); else await assert.rejects( untilItWorks( start ), ( error ) => problem.test( `${ error.constructor.name }: ${ error.message }` ) );
		assert.equal( steps.join( ' ' ), log );

	}

} );
