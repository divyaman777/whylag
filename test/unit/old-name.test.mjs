import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test( 'the name from before 1.0.0 is nowhere but in the changelog', () => {

	const root = path.join( import.meta.dirname, '../..' ), old = [ 'stutter', 'scope' ].join( '' );
	const notOurs = /^(node_modules|\.git)(\/|$)|^\.(?!github\/)[^/]+\//; // the hidden folders of Git and of editors
	const files = fs.readdirSync( root, { recursive: true } ).map( ( name ) => name.replaceAll( '\\', '/' ) ).filter( ( name ) => notOurs.test( name ) === false );
	const text = ( file ) => fs.statSync( file ).isFile() ? fs.readFileSync( file, 'latin1' ) : '';
	assert.deepEqual( files.filter( ( name ) => ( name + text( path.join( root, name ) ) ).toLowerCase().includes( old ) ), [ 'CHANGELOG.md' ] );

} );
