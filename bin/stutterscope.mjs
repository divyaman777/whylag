#!/usr/bin/env node
// Old versions of Node cannot even read the real program. They get a plain sentence here.
if ( Number( process.versions.node.split( '.' )[ 0 ] ) < 22 ) {

	console.error( `stutterscope needs Node.js 22 or newer, this is ${ process.version }.` );
	process.exit( 2 );

}

import( '../src/cli/main.js' ).then( ( { main } ) => main( process.argv.slice( 2 ) ) ).then( ( code ) => process.exit( code ) );
