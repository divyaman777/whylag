// Starting a program and leaving nothing behind. Small Node programs stand in for the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from '../../src/cli/launch.js';
import { talk } from '../../src/cli/talk.js';

const node = { name: 'Test browser', program: process.execPath }, windows = process.platform === 'win32';
const lives = ( pid ) => { try { process.kill( pid, 0 ); return true; } catch { return false; } };
const soon = async ( check ) => { for ( let i = 0; i < 400; i ++ ) { if ( check() ) return true; await sleep( 50 ); } return false; };
const run = ( code, more = {} ) => launch( node, { args: ( profile ) => [ '-e', code, profile ], ...more } );

test( 'the profile is new and empty, and both are gone afterwards', async () => {

	const x = run( "require( 'fs' ).writeFileSync( process.argv[ 1 ] + '/started', process.env.EXTRA ); setInterval( () => {}, 1000 );", { env: ( profile ) => ( { EXTRA: 'for ' + profile } ) } );
	assert.deepEqual( fs.readdirSync( x.profile ), [] );
	assert.ok( await soon( () => fs.existsSync( path.join( x.profile, 'started' ) ) ) );
	await soon( () => fs.readFileSync( path.join( x.profile, 'started' ), 'utf8' ) !== '' );
	assert.equal( fs.readFileSync( path.join( x.profile, 'started' ), 'utf8' ), 'for ' + x.profile );
	x.clean();
	assert.equal( fs.existsSync( x.profile ), false );
	assert.ok( await soon( () => lives( x.child.pid ) === false ) );
	x.clean(); // twice does no harm

} );

test( 'helpers that hide in a group of their own are found by the profile in their command line', { skip: windows && 'Windows ends the whole tree itself' }, async () => {

	const helper = "require( 'fs' ).writeFileSync( process.argv[ 1 ] + '/helper', String( process.pid ) ); setInterval( () => {}, 1000 );";
	const x = run( `require( 'child_process' ).spawn( process.execPath, [ '-e', ${ JSON.stringify( helper ) }, process.argv[ 1 ] ], { detached: true, stdio: 'ignore' } ).unref();` );
	const file = path.join( x.profile, 'helper' );
	assert.ok( await soon( () => fs.existsSync( file ) && fs.readFileSync( file, 'utf8' ) !== '' ) );
	const pid = Number( fs.readFileSync( file, 'utf8' ) );
	assert.equal( lives( pid ), true );
	x.clean();
	assert.ok( await soon( () => lives( pid ) === false ), 'the helper still runs' );
	assert.equal( fs.existsSync( x.profile ), false );

} );

test( "Chrome's folder beside the profile goes too, but never anything else", { skip: windows && 'only Linux and macOS have it' }, () => {

	for ( const [ name, gone, early ] of [ [ 'SingletonSocket', true, false ], [ 'SingletonSocket', true, true ], [ 'holiday.jpg', false, false ], [ 'holiday.jpg', false, true ] ] ) {

		const x = run( 'setInterval( () => {}, 1000 );' ), beside = fs.mkdtempSync( path.join( path.dirname( x.profile ), 'com.google.Chrome.' ) );
		fs.writeFileSync( path.join( beside, name ), '' );
		fs.symlinkSync( path.join( beside, 'SingletonSocket' ), path.join( x.profile, 'SingletonSocket' ) );
		if ( early ) { x.running(); fs.unlinkSync( path.join( x.profile, 'SingletonSocket' ) ); } // killed while it closes: the link is gone already
		x.clean();
		assert.equal( fs.existsSync( x.profile ), false );
		assert.equal( fs.existsSync( beside ), gone === false, name );
		fs.rmSync( beside, { recursive: true, force: true } );

	}

} );

test( 'a program that ends too early or cannot start gives the reason', async () => {

	const reason = async ( code ) => { const x = run( code ), problem = await x.ended; x.clean(); assert.doesNotMatch( problem.message, /\n/ ); return problem.message; };
	assert.match( await reason( "console.error( 'one' ); console.error( 'the last words' ); process.exit( 3 );" ), /^Test browser closed.*the last words/ );
	assert.match( await reason( '' ), /^Test browser closed/ );
	assert.match( await reason( "console.error( '[1:1:ERROR:x.cc(1)] Running as root without --no-sandbox is not supported.' );" ), /--no-sandbox/ );
	assert.match( await reason( "console.error( '[1:1:FATAL:x.cc(1)] No usable sandbox! If you are running on Ubuntu 23.10+' );" ), /--no-sandbox/ );
	assert.match( await reason( "console.error( '[1:1:FATAL:x.cc(1)] Zygote process exited prematurely with exit code 82 (setuid sandbox: failed to move to new namespaces)' );" ), /--no-sandbox/ );
	assert.match( await reason( "console.error( 'Failed to move to new namespace: PID namespaces supported, but failed: errno = Operation not permitted' );" ), /--no-sandbox/ );
	assert.match( await reason( "console.error( '[1:1:ERROR:x.cc(1)] Missing X server or $DISPLAY' );" ), /no screen.*--headless/i );
	assert.match( await reason( "console.error( 'Error: no DISPLAY environment variable specified' );" ), /no screen.*--headless/i );

	assert.match( await reason( "console.error( 'DevTools remote debugging is disallowed by the system admin.' ); setInterval( () => {}, 1000 );" ), /shows no page.*chrome:\/\/policy/ ); // it does not end
	assert.match( await reason( "console.error( '1798398385946 RemoteAgent WARN Remote Agent is disabled by enterprise policy' ); setInterval( () => {}, 1000 );" ), /shows no page.*about:policies/ );

	const x = launch( { name: 'Test browser', program: import.meta.dirname }, { args: () => [] } ), problem = await x.ended; // a folder
	x.clean();
	assert.match( problem.message, /^Test browser could not be started/ );
	assert.equal( problem.code, 2 );
	assert.equal( fs.existsSync( x.profile ), false );

} );

test( 'no place for the profile', () => {

	const names = [ 'TMPDIR', 'TMP', 'TEMP' ], before = { ...process.env };
	for ( const name of names ) process.env[ name ] = path.join( import.meta.filename, 'folder' ); // this is a file, so nothing can be in it
	try { assert.throws( () => run( '' ), { code: 2, message: /^There is no place for an empty profile: ./ } ); }
	finally { for ( const name of names ) if ( before[ name ] === undefined ) delete process.env[ name ]; else process.env[ name ] = before[ name ]; }

	// Firefox gets its settings as files. A full disk has a place for the folder, but not for them.

	let folder;
	assert.throws( () => run( '', { args: ( profile ) => { folder = profile; throw new Error( 'ENOSPC: no space left on device, write' ); } } ), { code: 2, message: 'There is no place for an empty profile: the disk is full.' } );
	assert.equal( fs.existsSync( folder ), false );

} );

test( 'whatever ends this program, the browser ends with it', async () => {

	const ways = { 'an error': 'throw new Error( "x" );', 'the normal end': 'setTimeout( () => process.exit( 0 ), 50 );', 'a kill': 'process.kill( process.pid, "SIGKILL" );' };

	for ( const [ way, code ] of Object.entries( ways ) ) {

		const lines = `import { launch } from ${ JSON.stringify( new URL( '../../src/cli/launch.js', import.meta.url ).href ) };
			const x = launch( { name: 'x', program: process.execPath }, { args: ( profile ) => [ '-e', 'setInterval( () => {}, 1000 )', profile ] } );
			console.log( JSON.stringify( [ x.child.pid, x.profile ] ) ); ${ code }`;
		const { stdout } = spawnSync( process.execPath, [ '--input-type=module', '-e', lines ], { encoding: 'utf8' } );
		const [ pid, profile ] = JSON.parse( stdout );
		const killed = way === 'a kill'; // then others clean up, and that takes a moment. On Windows, nobody deletes the folder
		if ( killed === false ) assert.equal( fs.existsSync( profile ), false, way );
		assert.ok( await soon( () => lives( pid ) === false ), `${ way }: the browser goes on` );
		if ( killed && windows ) fs.rmSync( profile, { recursive: true, maxRetries: 10 } );
		assert.ok( await soon( () => fs.existsSync( profile ) === false ), `${ way }: the folder stays` );

	}

} );

test( 'questions and answers', async () => {

	const sent = [], events = [], line = talk( ( text ) => sent.push( JSON.parse( text ) ), ( event ) => events.push( event ) );
	const a = line.ask( 'A.a', { x: 1 }, { sessionId: 's' } ), b = line.ask( 'B.b' ), late = line.ask( 'C.c', {}, { limit: 0.05 } );

	assert.deepEqual( sent[ 0 ], { id: 1, method: 'A.a', params: { x: 1 }, sessionId: 's' } );
	line.hear( JSON.stringify( { id: 2, result: { ok: 2 } } ) );
	line.hear( JSON.stringify( { method: 'E.e', params: {} } ) );
	line.hear( JSON.stringify( { id: 1, error: { code: 1, message: 'chrome says no' } } ) );
	line.hear( JSON.stringify( { id: 99, result: {} } ) ); // nobody asked
	assert.deepEqual( await b, { ok: 2 } );
	await assert.rejects( a, /chrome says no/ );
	await assert.rejects( late, /did not answer within 0\.05 seconds/ );
	assert.equal( events.length, 1 );
	line.hear( JSON.stringify( { id: 3, result: {} } ) ); // too late

	const c = line.ask( 'D.d' );
	line.hear( JSON.stringify( { type: 'error', id: 4, error: 'unknown command', message: 'firefox says no', stacktrace: '' } ) );
	await assert.rejects( c, /firefox says no/ );

	const open = line.ask( 'E.e' );
	line.end( new Error( 'the end' ) );
	await assert.rejects( open, /the end/ );
	await assert.rejects( line.ask( 'F.f' ), /the end/ );

	const other = talk( () => {}, () => {} ), waiting = other.ask( 'A.a' );
	other.hear( 'this is no message' );
	await assert.rejects( waiting, /cannot be understood/ );

} );
