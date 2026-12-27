// Puts everything into one plain script for the browser console: dist/stutterscope.js. No dependencies.
import fs from 'node:fs';
const root = new URL( '../', import.meta.url );
const read = ( name ) => fs.readFileSync( new URL( `src/${ name }.js`, root ), 'utf8' ).replace( /^import .*\n/gm, '' ).replace( /^export (?=function)/gm, '' ).trim();
const code = `// stutterscope: paste this into the console of a running web game. It adds a small panel that says why the game stutters.
// Nothing leaves your computer.
( () => {

window.stutterscope?.close?.();

const { diagnose, showPanel, paceFrames } = ( () => {

${ [ 'diagnose', 'panel', 'pace' ].map( read ).join( '\n\n' ) }

return { diagnose, showPanel, paceFrames };

} )();

const auto = window.stutterscopeOptions || {};
window.stutterscope = { diagnose, showPanel, paceFrames, ...( auto.panel === false ? { scope: diagnose( auto ) } : showPanel( auto ) ) };

} )();
`;
fs.mkdirSync( new URL( 'dist/', root ), { recursive: true } );
fs.writeFileSync( new URL( 'dist/stutterscope.js', root ), code );
console.log( `dist/stutterscope.js, ${ ( code.length / 1024 ).toFixed( 1 ) } KiB` );
