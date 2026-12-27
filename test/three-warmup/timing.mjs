// Measures how long the loading screen takes and how smooth the first seconds of play are, with and without warmUp(). Opens visible windows,
// so leave the computer alone meanwhile. Every run has an empty browser profile, on Linux with Mesa also an empty shader cache of the driver.
//
//   node test/three-warmup/timing.mjs [chrome|firefox] [webgl|r128|webgl2|webgpu] [rounds] [modes]
//   node test/three-warmup/timing.mjs firefox webgl 3 none,three,warm
//   node test/three-warmup/timing.mjs chrome webgpu 3 warm '{"inFlight":2}'      with other options for warmUp()

import { openPage } from './browser.mjs';

const [ browser = 'chrome', kind = 'webgl', rounds = '3', modes = 'none,warm', options = '{}' ] = process.argv.slice( 2 ), runs = [];

for ( let round = 0; round < Number( rounds ); round ++ ) for ( const mode of modes.split( ',' ) ) {

	await openPage( browser, `page.html?kind=${ kind }&run=timing&mode=${ mode }&options=${ encodeURIComponent( options ) }`, ( line ) => {

		if ( line.mode === undefined ) { console.log( line.error || line.skip ); process.exitCode = 1; return; }
		runs.push( line );
		console.log( JSON.stringify( { browser, options, ...line } ) );

	}, { visible: true } );

}

const middle = ( list ) => list.sort( ( a, b ) => a - b )[ list.length >> 1 ];
const names = { loading: 'loading, ms', loadingLongest: 'longest freeze while loading, ms', loadingShaders: 'shaders built while loading', longest: 'longest frame in play, ms', over50: 'frames over 50 ms', fps: 'frames per second', playShaders: 'shaders built in play' };
console.log( `\nMiddle of ${ rounds } runs, ${ kind } in ${ browser }, ${ runs[ 0 ]?.gpu }` );
console.table( Object.fromEntries( modes.split( ',' ).map( ( mode ) => [ mode, Object.fromEntries( Object.entries( names ).map( ( [ name, title ] ) => [ title, middle( runs.filter( ( run ) => run.mode === mode ).map( ( run ) => run[ name ] ) ) ] ) ) ] ) ) );
