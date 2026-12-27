import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { bundle } from '../../bin/build.mjs';
import { fakeBrowser } from './fake-browser.mjs';

test( 'dist/stutterscope.js belongs to this source code (if not: npm run build)', () => {

	assert.equal( fs.readFileSync( new URL( '../../dist/stutterscope.js', import.meta.url ), 'utf8' ).replaceAll( '\r\n', '\n' ), bundle() );

} );

test( 'the console version records in a worker, and a second one replaces the first', async () => {

	const browser = fakeBrowser( { worker: true } );

	try {

		vm.runInThisContext( bundle() );
		const first = globalThis.stutterscope;
		browser.play( ( i, gl ) => { gl.drawArrays( 4, 0, 3 ); browser.busy( 60 ); } );
		await browser.run( 1000 );
		assert.equal( first.scope.report().main, 'script' );
		first.scope.stop();
		vm.runInThisContext( bundle() );
		assert.notEqual( globalThis.stutterscope.scope, first.scope );
		globalThis.stutterscope.scope.stop();

	} finally {

		delete globalThis.stutterscope;
		browser.close();

	}

} );
