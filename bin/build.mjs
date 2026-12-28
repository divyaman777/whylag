// Puts everything into one plain script for the browser console: dist/whylag.js. No dependencies.
// Every file stays in a function of its own, so equal names in two files do no harm. Only `import { a, b } from './file.js'` and
// `export function` / `export async function` / `export const` are understood. Anything else stops the build.
import fs from 'node:fs';

const root = new URL( '../', import.meta.url ), done = new Map();

const pack = ( file ) => {

	if ( done.has( file ) ) return '';
	done.set( file, true );

	let before = '';
	const names = [];
	const code = fs.readFileSync( new URL( `src/${ file }`, root ), 'utf8' ).replaceAll( '\r\n', '\n' )
		.replace( /^import \{ [\w, ]+ \} from '\.\/([\w-]+\.js)';\n/gm, ( line, other ) => { before += pack( other ); return ''; } )
		.replace( /^export (?=(?:async )?(?:function|const) (\w+))/gm, ( word, name ) => { names.push( name ); return ''; } ).trim();

	const rest = code.match( /^(import|export)\b.*/m );
	if ( rest !== null ) throw new Error( `${ file }: the build does not understand "${ rest[ 0 ] }"` );
	return `${ before }const { ${ names.join( ', ' ) } } = ( () => {\n\n${ code }\n\nreturn { ${ names.join( ', ' ) } };\n\n} )();\n\n`;

};

export const bundle = () => {

	done.clear();
	const { version } = JSON.parse( fs.readFileSync( new URL( 'package.json', root ), 'utf8' ) );
	return `// WhyLag ${ version } | MIT License | https://github.com/divyaman777/whylag
// Paste this into the console of a running web game. It adds a small panel that says why the game stutters.
// Nothing leaves your computer.
( () => {

globalThis.whylag?.close?.();

${ [ 'diagnose.js', 'panel.js', 'pace.js' ].map( pack ).join( '' ) }const auto = globalThis.whylagOptions || {};
globalThis.whylag = { diagnose, showPanel, paceFrames, ...( auto.panel === false || ! globalThis.document ? { scope: diagnose( auto ) } : showPanel( auto ) ) };

} )();
`;

};

if ( process.argv[ 1 ] === import.meta.filename ) {

	const code = bundle();
	fs.mkdirSync( new URL( 'dist/', root ), { recursive: true } );
	fs.writeFileSync( new URL( 'dist/whylag.js', root ), code );
	console.log( `dist/whylag.js, ${ ( code.length / 1024 ).toFixed( 1 ) } KiB` );

}
