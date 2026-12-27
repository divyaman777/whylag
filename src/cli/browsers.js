/**
 * Finds an installed browser. Nothing is started here.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Problem } from './options.js';

// Where the installers put them. The first program that exists is taken. On Linux, Chrome's start script writes into the user's list of
// programs. So the program behind it comes first.

const BROWSERS = {
	chrome: { name: 'Chrome', win32: 'Google/Chrome/Application/chrome.exe', darwin: 'Google Chrome.app', linux: [ '/opt/google/chrome/chrome', 'google-chrome', 'google-chrome-stable' ] },
	edge: { name: 'Edge', win32: 'Microsoft/Edge/Application/msedge.exe', darwin: 'Microsoft Edge.app', linux: [ '/opt/microsoft/msedge/msedge', 'microsoft-edge', 'microsoft-edge-stable' ] },
	chromium: { name: 'Chromium', win32: 'Chromium/Application/chrome.exe', darwin: 'Chromium.app', linux: [ 'chromium', 'chromium-browser' ] },
	firefox: { name: 'Firefox', win32: 'Mozilla Firefox/firefox.exe', darwin: 'Firefox.app', linux: [ 'firefox', 'firefox-esr' ] }
};

const isProgram = ( file ) => { try { fs.accessSync( file, fs.constants.X_OK ); return fs.statSync( file ).isFile(); } catch { return false; } };
const real = ( file ) => { try { return fs.realpathSync( file ); } catch { return file; } };
const list = ( folder ) => { try { return fs.readdirSync( folder ); } catch { return []; } };
const beginning = ( file ) => { const bytes = Buffer.alloc( 4096 ), f = fs.openSync( file ); try { return bytes.toString( 'latin1', 0, fs.readSync( f, bytes ) ); } finally { fs.closeSync( f ); } };

// Names that only relatives of these two have

const CHROME = /^(google[ -]chrome|chrome|chromium|(microsoft[ -]|ms)edge|brave|opera|vivaldi)/i, FIREFOX = /^(firefox|librewolf|waterfox)/i;

/**
 * @param {string} [wanted] - A name or a path. Without it, the first browser that is found.
 * @return {Object} `name`, `program` (path) and `isFirefox`. Throws a Problem if there is none.
 */
export function findBrowser( wanted, computer = {} ) {

	const { platform, env, home, isProgram: exists, beginning: read, real: follow, list: files } = { platform: process.platform, env: process.env, home: os.homedir(), isProgram, beginning, real, list, ...computer };
	const { join, basename, dirname } = platform === 'win32' ? path.win32 : path.posix;
	const set = ( name ) => Object.entries( env ).find( ( [ x ] ) => x.toLowerCase() === name )?.[ 1 ]; // Windows does not care about upper and lower case here

	const inPath = ( name ) => ( set( 'path' ) ?? '' ).split( platform === 'win32' ? ';' : ':' ).filter( Boolean ).map( ( folder ) => join( folder, platform === 'win32' ? name + '.exe' : name ) ).find( exists );

	// On macOS a program is a folder with the real program inside

	const inApp = ( app ) => [ basename( app, '.app' ), 'firefox' ].map( ( name ) => join( app, 'Contents/MacOS', name ) ).find( exists );

	const find = ( key ) => {

		const place = BROWSERS[ key ][ platform ] ?? BROWSERS[ key ].linux;
		if ( platform === 'win32' ) return [ 'programfiles', 'programfiles(x86)', 'programw6432', 'localappdata' ].map( set ).filter( Boolean ).map( ( folder ) => join( folder, place ) ).find( exists );
		if ( platform === 'darwin' ) return [ '/Applications', join( home, 'Applications' ) ].map( ( folder ) => inApp( join( folder, place ) ) ).find( Boolean );
		return place.map( ( x ) => x.startsWith( '/' ) ? [ x ].find( exists ) : inPath( x ) ).find( Boolean );

	};

	// Whose relative is it? Zen and Floorp are relatives of Firefox, and Firefox does not know the switches of Chrome: it would open the user's own
	// profile. So nothing is started on suspicion. The files beside the program are the proof: on Windows, Chrome has them in a folder with the
	// number of the version, on macOS in a framework. Many start scripts of Linux have no such files beside them, but a clear name.

	const isFirefox = ( program ) => {

		const folder = dirname( follow( program ) ), app = dirname( folder ), inside = files( folder );
		if ( inside.includes( 'application.ini' ) || files( join( app, 'Resources' ) ).includes( 'application.ini' ) ) return true;

		const places = [ folder, ...inside.filter( ( x ) => /^\d+\./.test( x ) ).map( ( x ) => join( folder, x ) ), ...files( join( app, 'Frameworks' ) ).map( ( x ) => join( app, 'Frameworks', x, 'Resources' ) ) ];
		if ( places.some( ( x ) => files( x ).includes( 'icudtl.dat' ) ) || CHROME.test( basename( program ) ) ) return false;
		if ( FIREFOX.test( basename( program ) ) ) return true;
		throw new Problem( `"${ program }" is neither a relative of Chrome nor of Firefox, as far as this tool can see. Give the path of the browser itself, not of a script that starts it.`, 2 );

	};

	// On Ubuntu, /usr/bin/firefox is only a script that starts the snap version. Before that it changes the default browser.

	const found = ( name, program ) => {

		const snap = platform === 'linux' && read( program ).match( /^#!.*?(\/snap\/bin\/[\w.-]+)/s )?.[ 1 ];
		return { name, program: snap && exists( snap ) ? snap : program, isFirefox: isFirefox( program ) };

	};

	const own = wanted === undefined && set( 'chrome_path' ) ? set( 'chrome_path' ) : wanted;

	if ( own === undefined ) {

		for ( const key of Object.keys( BROWSERS ) ) { const program = find( key ); if ( program ) return found( BROWSERS[ key ].name, program ); }
		throw new Problem( 'No Chrome, Edge, Chromium or Firefox was found. Install one of them, or give the path of the program with --browser.', 2 );

	}

	const known = BROWSERS[ own.toLowerCase() ];

	if ( known !== undefined ) {

		const program = find( own.toLowerCase() );
		if ( program ) return found( known.name, program );
		throw new Problem( `${ known.name } was not found on this computer. Give the path of the program with --browser.`, 2 );

	}

	const name = basename( basename( own, '.app' ), '.exe' );
	if ( /^safari$/i.test( name ) ) throw new Problem( 'Safari cannot be started by this tool. Open the game in Safari and paste the console version of stutterscope there.', 2 );

	const program = /[\\/]/.test( own ) ? ( /\.app[\\/]*$/.test( own ) ? inApp( own ) : [ own ].find( exists ) ) : inPath( own );

	if ( program === undefined ) throw new Problem( /[\\/]/.test( own ) ? `There is no program "${ own }"${ own === wanted ? '' : '. The variable CHROME_PATH names it' }.`
		: `--browser needs chrome, edge, chromium or firefox, or the path of a program. "${ own }" was not found.`, 2 );

	return found( name, program );

}
