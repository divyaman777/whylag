import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { bundle } from '../../bin/build.mjs';
import { fakeBrowser } from './fake-browser.mjs';

test( 'dist/whylag.js belongs to this source code (if not: npm run dist)', () => {

	assert.equal( fs.readFileSync( new URL( '../../dist/whylag.js', import.meta.url ), 'utf8' ).replaceAll( '\r\n', '\n' ), bundle() );

} );

test( 'the console version records in a worker, and a second one replaces the first', async () => {

	const browser = fakeBrowser( { worker: true } );

	try {

		vm.runInThisContext( bundle() );
		const first = globalThis.whylag;
		browser.play( ( i, gl ) => { gl.drawArrays( 4, 0, 3 ); browser.busy( 60 ); } );
		await browser.run( 1000 );
		assert.equal( first.scope.report().main, 'script' );
		first.scope.stop();
		vm.runInThisContext( bundle() );
		assert.notEqual( globalThis.whylag.scope, first.scope );
		globalThis.whylag.scope.stop();

	} finally {

		delete globalThis.whylag;
		browser.close();

	}

} );
