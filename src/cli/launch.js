/**
 * Starts a browser with an empty profile and leaves nothing behind, no program and no folder, however this tool ends.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Problem } from './options.js';

const WINDOWS = process.platform === 'win32';
export const NO_SCREEN = 'There is no screen here, so no window can open. Add --headless to test without a window. Such numbers do not stand for real players.';

const FORBIDDEN = /remote debugging is disallowed|remote agent is disabled by enterprise policy/i; // the words of Chrome and Firefox
export const noPage = ( name ) => `${ name } shows no page to this tool. The rules of a company or a school can cause that, the page chrome://policy or about:policies lists them. Try another browser with --browser.`;

// The normal end, an error, the second Ctrl+C: all of them come by here. Only a kill does not.

const open = new Set();
process.on( 'exit', () => { for ( const clean of open ) clean(); } );

/**
 * @param {Object} browser - `name` and `program`.
 * @param {Object} how - `args` and `env` are functions that get the folder of the profile; `pipes` are extra connections to the program.
 * @return {Object} `child`, `profile`, `ended` (resolves with the reason when the program ends), `clean()`, and `running()`, to be called once
 *   the browser runs.
 */
export function launch( { name, program }, { args, env = () => ( {} ), pipes = [] } ) {

	let profile, all;

	try {

		profile = fs.mkdtempSync( path.join( home( program ), 'stutterscope-' ) );
		all = args( profile ); // Firefox gets its settings as files

	} catch ( { message } ) {

		if ( profile !== undefined ) fs.rmSync( profile, { recursive: true, force: true } );
		throw new Problem( `There is no place for an empty profile: ${ /ENOSPC|EDQUOT/.test( message ) ? 'the disk is full' : message }.`, 2 );

	}

	const child = spawn( program, all, { stdio: [ 'ignore', 'ignore', 'pipe', ...pipes ], env: { ...process.env, ...env( profile ) }, detached: WINDOWS === false } ); // a group of its own: Ctrl+C must not reach the browser

	// If this tool itself is killed, by somebody's time limit for example, it cannot clean up any more. Chrome notices that and ends. Firefox would
	// go on forever, and without a window nobody would see it. So a small shell waits for the end of this tool. On Windows, a program ends with
	// the one that has started it (libuv, src/win/process.c, and Firefox, LauncherProcessWin.cpp). There only the folder stays.

	const guard = WINDOWS || child.pid === undefined ? null
		: spawn( 'sh', [ '-c', 'read -r x; sleep 3; kill -9 "-$1"; rm -rf "$2"', 'sh', child.pid, profile ], { stdio: [ 'pipe', 'ignore', 'ignore' ], detached: true } ).on( 'error', () => {} );

	let output = '';
	child.stderr?.setEncoding( 'utf8' ).on( 'data', ( text ) => { output = ( output + text ).slice( - 4096 ); } );

	const ended = new Promise( ( resolve ) => {

		child.on( 'error', ( error ) => resolve( new Problem( `${ name } could not be started (${ error.code }): ${ program }`, 2 ) ) );
		child.on( 'exit', () => setTimeout( () => resolve( new Problem( reason( name, output ) ) ), 100 ) ); // the last words come a moment later
		child.stderr?.on( 'data', () => { if ( FORBIDDEN.test( output ) ) resolve( new Problem( noPage( name ) ) ); } ); // it stays open, but never answers

	} );

	const kill = () => {

		if ( child.pid === undefined ) return;
		if ( WINDOWS ) { spawnSync( 'taskkill', [ '/pid', child.pid, '/T', '/F' ] ); return; }
		guard.kill( 'SIGKILL' );
		try { process.kill( - child.pid, 'SIGKILL' ); } catch { /* it has ended already */ }

		// Some helpers leave the group. They still have the profile in their command line.

		for ( const line of ( spawnSync( 'ps', [ '-A', '-ww', '-o', 'pid=,args=' ], { encoding: 'utf8', maxBuffer: 1e8 } ).stdout ?? '' ).split( '\n' ) ) {

			if ( line.includes( profile ) ) try { process.kill( parseInt( line ), 'SIGKILL' ); } catch { /* it was faster */ }

		}

	};

	// Chrome keeps its lock in a second folder, in the system's temporary folder, and forgets it when it is killed. Only a link in the profile
	// leads there. A Chrome that is killed while it closes has removed the link already, so it is read early.

	const folders = [ profile ];
	const running = () => {

		try {

			const folder = path.dirname( fs.readlinkSync( path.join( profile, 'SingletonSocket' ) ) );
			if ( fs.readdirSync( folder ).every( ( file ) => file.startsWith( 'Singleton' ) ) ) folders.push( folder );

		} catch { /* Windows and Firefox have no such folder */ }

	};

	const clean = () => {

		if ( open.delete( clean ) === false ) return;
		if ( folders.length === 1 ) running();
		kill();

		// A program that was just stopped can still hold its files for a moment, above all on Windows.

		for ( let i = 0; i < 50; i ++ ) {

			try { for ( const folder of folders ) fs.rmSync( folder, { recursive: true, force: true } ); return; } catch { Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, 100 ); }

		}

		process.stderr.write( `This folder could not be removed, please delete it: ${ profile }\n` );

	};

	open.add( clean );
	return { child, profile, ended, running, clean };

}

/** A program from the snap store of Linux sees another, empty /tmp. Its own folder is the one place that both can use. */
function home( program ) {

	let folder = os.tmpdir();
	try { if ( path.basename( fs.realpathSync( program ) ) === 'snap' ) folder = path.join( os.homedir(), 'snap', path.basename( program ), 'common' ); } catch { /* launch() will say that it does not exist */ }
	fs.mkdirSync( folder, { recursive: true } );
	return folder;

}

function reason( name, output ) {

	if ( /without --no-sandbox|(usable|suid|setuid) sandbox|move to new namespace/i.test( output ) ) return `${ name } does not start here with its protection against bad pages, usually because this is a container or the user is root. Add --no-sandbox if you trust the page.`;
	if ( /DISPLAY|x server|wayland/i.test( output ) ) return NO_SCREEN;
	const last = output.trim().split( '\n' ).pop().trim();
	return `${ name } closed before there was an answer.${ last === '' ? '' : ` Its last words: ${ last.slice( 0, 300 ) }` }`;

}
