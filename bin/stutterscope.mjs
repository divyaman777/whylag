#!/usr/bin/env node
// stutterscope <address> [--seconds 30] [--skip 0] [--json] [--browser <path>]
// Opens the page in a fresh window of the installed Chrome (or Edge, Chromium), records it, and prints why it stutters.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice( 2 ), option = ( name, usual ) => { const i = args.indexOf( '--' + name ); return i < 0 ? usual : args.splice( i, 2 )[ 1 ]; };
const seconds = Number( option( 'seconds', 30 ) ), skip = Number( option( 'skip', 0 ) ), given = option( 'browser', process.env.CHROME_PATH );
const json = args.includes( '--json' ), address = args.find( ( x ) => x.startsWith( '--' ) === false );
const say = ( text ) => process.stderr.write( text + '\n' ), sleep = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) );

if ( address === undefined || ! ( seconds > 0 ) || ! ( skip >= 0 ) ) {

	say( 'Usage: stutterscope <address> [--seconds 30] [--skip 0] [--json] [--browser <path>]\n  --seconds  how long to record\n  --skip     seconds to leave out at the start, for example the loading screen\n  --json     print all numbers' );
	process.exit( 2 );

}

const findBrowser = () => {

	if ( given ) return given;
	const windows = [ process.env.PROGRAMFILES, process.env[ 'PROGRAMFILES(X86)' ], process.env.LOCALAPPDATA ].filter( Boolean ).flatMap( ( d ) => [ path.join( d, 'Google/Chrome/Application/chrome.exe' ), path.join( d, 'Microsoft/Edge/Application/msedge.exe' ) ] );
	const files = process.platform === 'win32' ? windows : process.platform === 'darwin' ? [ '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium' ] : [];
	return files.find( ( f ) => fs.existsSync( f ) ) || ( process.platform === 'win32' ? undefined : [ 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge' ].find( ( name ) => spawnSync( 'which', [ name ] ).status === 0 ) );

};

const browser = findBrowser();
if ( browser === undefined ) { say( 'No Chrome, Edge or Chromium found. Give its path with --browser.' ); process.exit( 2 ); }

// The browser is controlled through a pipe, so no port is opened. The temporary profile keeps your own browser data out of it.

const profile = fs.mkdtempSync( path.join( os.tmpdir(), 'stutterscope-' ) );
const child = spawn( browser, [ '--remote-debugging-pipe', `--user-data-dir=${ profile }`, '--no-first-run', '--no-default-browser-check', '--start-maximized', 'about:blank' ], { stdio: [ 'ignore', 'ignore', 'ignore', 'pipe', 'pipe' ] } );
const waiting = new Map(), contexts = new Map();
let next = 0, buffer = '', closed = false, page = null;

const send = ( method, params = {}, sessionId ) => new Promise( ( resolve, reject ) => {

	if ( closed ) return reject( new Error( 'The browser was closed' ) );
	const id = ++ next;
	waiting.set( id, { resolve, reject } );
	child.stdio[ 3 ].write( JSON.stringify( { id, method, params, sessionId } ) + '\0' );

} );

const end = () => { closed = true; for ( const { reject } of waiting.values() ) reject( new Error( 'The browser was closed' ) ); waiting.clear(); };
child.on( 'exit', end );
child.on( 'error', ( error ) => { say( `Could not start ${ browser }: ${ error.message }` ); end(); } );
child.stdio[ 3 ].on( 'error', end );

// The recorder gets a private name, because the game may use this library itself.

const script = 'window.stutterscopeOptions = { panel: false };\n' + fs.readFileSync( new URL( '../dist/stutterscope.js', import.meta.url ), 'utf8' ) + "\nObject.defineProperty( window, '__stutterscope', { value: stutterscope.scope } );\ndelete window.stutterscope;\ndelete window.stutterscopeOptions;";

// Every page and every frame inside it gets the script before its own code runs.

const prepare = async ( { sessionId, targetInfo } ) => {

	if ( targetInfo.type === 'page' && page === null ) page = sessionId;

	if ( targetInfo.type === 'page' || targetInfo.type === 'iframe' ) {

		await Promise.all( [ send( 'Runtime.enable', {}, sessionId ), send( 'Page.enable', {}, sessionId ), send( 'Page.addScriptToEvaluateOnNewDocument', { source: script }, sessionId ),
			send( 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId ) ] );

	}

	await send( 'Runtime.runIfWaitingForDebugger', {}, sessionId );

};

const events = {
	'Target.attachedToTarget': ( p ) => prepare( p ).catch( () => {} ),
	'Runtime.executionContextCreated': ( { context }, session ) => { if ( context.auxData?.isDefault ) contexts.set( `${ session } ${ context.id }`, { session, id: context.id } ); },
	'Runtime.executionContextDestroyed': ( { executionContextId }, session ) => contexts.delete( `${ session } ${ executionContextId }` ),
	'Runtime.executionContextsCleared': ( p, session ) => { for ( const [ key, c ] of contexts ) if ( c.session === session ) contexts.delete( key ); }
};

child.stdio[ 4 ].setEncoding( 'utf8' ).on( 'data', ( chunk ) => {

	const parts = ( buffer + chunk ).split( '\0' );
	buffer = parts.pop();

	for ( const part of parts ) {

		const message = JSON.parse( part ), call = waiting.get( message.id );
		if ( call === undefined ) { events[ message.method ]?.( message.params, message.sessionId ); continue; }
		waiting.delete( message.id );
		if ( message.error ) call.reject( new Error( message.error.message ) ); else call.resolve( message.result );

	}

} );

const ask = async ( expression ) => ( await Promise.all( [ ...contexts.values() ].map( ( c ) => send( 'Runtime.evaluate', { expression, contextId: c.id, returnByValue: true }, c.session ).then( ( x ) => { if ( x.exceptionDetails ) problem = x.exceptionDetails.exception?.description || x.exceptionDetails.text; return x.result.value; }, () => undefined ) ) ) ).filter( ( x ) => x !== undefined );
let answers = [], failed = 0, problem = '';
const collect = async () => { const now = await ask( 'window.__stutterscope && { address: location.href, text: __stutterscope.text(), report: __stutterscope.report() }' ); if ( now.length > 0 ) answers = now; };
let stop = false;
process.on( 'SIGINT', () => { stop = true; } );
const wait = async ( s, each ) => { const until = Date.now() + 1000 * s; while ( Date.now() < until && stop === false && closed === false ) { await sleep( Math.min( 5000, Math.max( 0, until - Date.now() ) ) ); await each?.(); } };

try {

	await send( 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } );
	for ( let i = 0; i < 100 && page === null; i ++ ) await sleep( 50 );
	const { errorText } = await send( 'Page.navigate', { url: /^[a-z]+:/i.test( address ) ? address : 'http://' + address }, page );
	if ( errorText ) throw new Error( `The page did not open: ${ errorText }` );
	say( `Recording for ${ skip + seconds } seconds. Play the game in the new window and keep it visible.` );
	await wait( skip );
	if ( skip > 0 ) await ask( 'window.__stutterscope && __stutterscope.reset()' );
	await wait( seconds, collect );
	if ( closed === false ) await collect();

} catch ( error ) { if ( answers.length === 0 ) { say( error.message ); failed = 1; } }

if ( closed === false ) { const exit = new Promise( ( resolve ) => child.on( 'exit', resolve ) ); send( 'Browser.close' ).catch( () => {} ); await Promise.race( [ exit, sleep( 5000 ) ] ); if ( closed === false ) child.kill(); }
try { fs.rmSync( profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } ); } catch { say( `Could not remove ${ profile }` ); }

// Frames without any drawing are left out, unless nothing was drawn at all.

const drawn = answers.filter( ( a ) => a.report.drawnFrames > 0 ), shown = drawn.length > 0 ? drawn : answers.slice( 0, 1 );
if ( json ) console.log( JSON.stringify( shown.map( ( { address, report } ) => ( { address, ...report } ) ), null, 2 ) );
else for ( const a of shown ) console.log( `${ shown.length > 1 ? a.address + '\n' : '' }${ a.report.gpu ? `Graphics: ${ a.report.gpu }${ a.report.canvas ? `, picture ${ a.report.canvas.join( ' x ' ) }` : '' }\n` : '' }${ a.text }` );
if ( failed === 0 && shown.length === 0 ) { say( `Nothing was recorded. ${ problem }` ); failed = 1; }
process.exit( failed );
