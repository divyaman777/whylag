// The types accept every right use in types.ts and refuse every wrong one.

import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const compiler = path.resolve( import.meta.dirname, '../../node_modules/typescript/bin/tsc' ), file = path.join( import.meta.dirname, 'types.ts' );
const strict = [ '--noEmit', '--pretty', 'false', '--types', '', '--strict', '--noUncheckedIndexedAccess', '--exactOptionalPropertyTypes', '--target', 'es2022', '--lib', 'es2022,dom' ];

for ( const [ name, ...options ] of [ [ 'in Node.js', '--module', 'node16' ], [ 'with a bundler', '--module', 'esnext', '--moduleResolution', 'bundler' ] ] ) test( `the types, ${ name }`, () => {

	const { status, stdout, stderr } = spawnSync( process.execPath, [ compiler, ...strict, ...options, file ], { encoding: 'utf8' } );
	assert.equal( status, 0, stdout + stderr );

} );
