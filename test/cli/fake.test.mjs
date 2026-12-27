// The whole command with an invented browser that makes mistakes. Needs no real browser and no screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { refuseUpdate } from '../../src/cli/firefox.js';

const here = import.meta.dirname, windows = process.platform === 'win32', skip = windows && 'on Windows a script cannot stand in for a program';

// The command only starts what looks like a browser

const made = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ), chrome = path.join( made, 'chrome' );
if ( windows === false ) fs.symlinkSync( path.join( here, 'fake-browser.mjs' ), chrome );
test.after( () => fs.rmSync( made, { recursive: true } ) );

const run = ( mode, { program = chrome, args = [ '--seconds', '3' ], env = {} } = {} ) => {

	const folder = fs.mkdtempSync( path.join( os.tmpdir(), 'st-' ) ); // everything of this run lands here
	const { status, stdout, stderr } = spawnSync( process.execPath, [ path.join( here, '../../bin/stutterscope.mjs' ), 'localhost:1234', '--headless', '--browser', program, ...args ], { encoding: 'utf8', env: { ...process.env, FAKE: mode, TMPDIR: folder, ...env } } );
	assert.deepEqual( fs.readdirSync( folder ), [], 'a folder was left' );
	fs.rmdirSync( folder );
	return { status, stdout, stderr, last: stderr.trim().split( '\n' ).pop() };

};

test( 'a browser that does everything right', { skip }, () => {

	for ( const mode of [ '', 'slices' ] ) { // the second one sends every byte on its own

		const x = run( mode, { args: [ '--seconds', '1' ] } );
		assert.equal( x.status, 0, x.last );
		assert.match( x.stdout, /the answer ☃/ );
		assert.equal( JSON.parse( run( mode, { args: [ '--seconds', '1', '--json' ] } ).stdout )[ 0 ].browser, 'Fäke/1 – ☃' );

	}

} );

test( 'a page that crashes and a window that closes still give the answer up to then', { skip }, () => {

	const crash = run( 'crash' ), closed = run( 'closed' );
	assert.match( crash.stdout, /The page crashed after [12] seconds?\.[^]*the answer/ );
	assert.match( closed.stdout, /The window was closed after [12] seconds?\.[^]*the answer/ );
	assert.deepEqual( [ crash.status, closed.status ], [ 0, 0 ] );

} );

test( 'the GPU is tested where that helps', { skip }, () => {

	const test = { text: 'GPU test: 5 ms.', main: null, unclear: true }, args = [ '--seconds', '1' ];
	const play = ( report, more, json = [] ) => run( JSON.stringify( { report, test, ...more } ), { args: [ ...args, ...json ] } );

	for ( const x of [ play( { main: 'gpu' } ), play( { main: 'script', drawCalls: 3000 } ), play( { main: 'idle' }, { text: 'the answer: testGpu() finds out.' } ) ] ) {

		assert.match( x.stderr, /Testing the GPU/ );
		assert.match( x.stdout, /the answer[^]*\nGPU test: 5 ms\.\n/ );
		assert.equal( x.status, 0 );

	}

	assert.doesNotMatch( play( { main: 'script', drawCalls: 2999 } ).stderr, /Testing/ );
	assert.deepEqual( JSON.parse( play( { main: 'gpu' }, {}, [ '--json' ] ).stdout )[ 0 ].gpuTest, test );

	const failed = play( { main: 'gpu' }, { test: { problem: 'not today.' } } );
	assert.match( failed.stdout, /The GPU test did not work: not today\.\n[^]*the answer/ );
	assert.equal( failed.status, 0 );

} );

test( 'the recorder in the page has made a mistake', { skip }, () => {

	const error = 'TypeError: x is not a function\n    at next (stutterscope:5:3)', args = [ '--seconds', '1' ], asks = /mistake.* Please report it: https:\/\/github\.com\//;
	const later = run( JSON.stringify( { report: { main: 'gpu', error } } ), { args } ), json = run( JSON.stringify( { report: { error } } ), { args: [ ...args, '--json' ] } ), atOnce = run( JSON.stringify( { report: { drawnFrames: 0, error } } ), { args } );

	assert.match( later.stdout, /the answer/, 'the numbers up to then are right' );
	assert.doesNotMatch( later.stderr, /Testing/, 'a recorder that has stopped cannot test' );
	assert.equal( JSON.parse( json.stdout )[ 0 ].error, error );
	assert.match( atOnce.last, /TypeError: x is not a function\. Please/ );
	for ( const x of [ later, json, atOnce ] ) { assert.equal( x.status, 1 ); assert.match( x.last, asks ); }

} );

test( 'a browser that makes mistakes', { skip }, () => {

	const fails = ( x, words ) => { assert.match( x.last, words ); assert.equal( x.stdout, '' ); assert.equal( x.status, 1 ); };
	fails( run( 'garbage' ), /sent something that cannot be understood/ );
	fails( run( 'refuses' ), /Not today/ );
	fails( run( 'half' ), /closed/ );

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
		for ( const x of [ '"app.update.disabledForTesting", true', '"browser.shell.checkDefaultBrowser", false', '"security.fileuri.strict_origin_policy", true' ] ) assert.ok( seen.settings.includes( x ), x );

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
