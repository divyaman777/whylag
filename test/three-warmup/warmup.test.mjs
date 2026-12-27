// Opens page.html in the browsers that are installed (see browser.mjs), hidden. Every line the page sends becomes a test.
//
//   node --test test/three-warmup/warmup.test.mjs                    everything, one browser after the other
//   BROWSERS=firefox KINDS=webgl,r128 node --test ...                only a part
//
// It counts what the browser builds and compares pictures. It measures no time, so it may run on a slow or busy computer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBrowser, openPage } from './browser.mjs';

const { BROWSERS = 'chrome,firefox', KINDS = 'webgl,r128,webgl2,webgpu' } = process.env;
const names = { webgl: 'WebGLRenderer', r128: 'WebGLRenderer of r128', webgl2: 'WebGPURenderer with WebGL 2', webgpu: 'WebGPURenderer with WebGPU' };

for ( const browser of BROWSERS.split( ',' ) ) for ( const kind of KINDS.split( ',' ) ) {

	test( `${ names[ kind ] } in ${ browser }`, { skip: findBrowser( browser ) === undefined && 'This browser is not installed' }, async ( t ) => {

		const results = [];
		let count = 0;

		await openPage( browser, `page.html?kind=${ kind }`, ( { gpu, skip, name, error, note, stack } ) => {

			if ( gpu ) t.diagnostic( gpu );
			if ( skip ) { t.skip( skip ); count ++; }
			if ( name === undefined ) return;
			count ++;
			results.push( t.test( name, ( t ) => { if ( note ) t.diagnostic( note ); assert.equal( error, undefined, stack ); } ) );

		} );

		await Promise.all( results );
		assert( count > 0, 'The page did not run a single test' );

	} );

}
