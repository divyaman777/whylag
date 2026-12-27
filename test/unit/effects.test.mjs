import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeBrowser } from './fake-browser.mjs';
import { findEffects, nameEffects, switchOff } from '../../src/effects.js';

const blur = { backdropFilter: 'blur( 10px )' };

const inBrowser = ( options, check ) => { const browser = fakeBrowser( options ); try { check( browser ); } finally { browser.close(); } };

test( 'finds all HTML effects that can be seen, the largest first', () => inBrowser( {}, ( browser ) => {

	const inside = [ browser.addElement( { names: 'inside', style: blur, box: [ 0, 0, 50, 50 ] } ) ];
	browser.elements.pop();
	browser.addElement( { tag: 'main', id: 'game' } );
	browser.addElement( { id: 'menu', names: 'p-4 fixed backdrop-blur-[2px]', style: { ...blur, filter: 'contrast( 1.1 )' }, box: [ 10, 10, 300, 200 ] } );
	browser.addElement( { tag: 'canvas', style: { mixBlendMode: 'multiply' } } );
	browser.addElement( { names: 'gone', style: blur, isVisible: false } );
	browser.addElement( { names: 'outside', style: blur, box: [ 2000, 0, 100, 100 ] } );
	browser.addElement( { names: 'cut', style: blur, box: [ 1270, 710, 5000, 5000 ] } ); // 10 x 10 of it can be seen
	browser.addElement( { names: 'card', pseudo: { '::before': { ...blur, content: '""' }, '::after': { ...blur, content: 'none' } }, box: [ 0, 0, 100, 100 ] } );
	browser.addElement( { tag: 'my-part', inside } );

	assert.deepEqual( findEffects().map( ( e ) => e.name ), [ 'canvas (mix-blend-mode)', 'div#menu.backdrop-blur-[2px] (backdrop-filter, filter)', 'div.card::before (backdrop-filter)', 'div.inside (backdrop-filter)', 'div.cut (backdrop-filter)' ] );

} ) );

test( 'switches them off and on again without changing a style', () => inBrowser( {}, ( browser ) => {

	const both = [ browser.addElement( { style: blur } ), browser.addElement( { pseudo: { '::after': { ...blur, content: '""' } } } ) ];
	const restore = switchOff( findEffects() );
	assert.deepEqual( both.map( ( e ) => e.hasEffect() ), [ false, false ] );
	assert.deepEqual( [ both[ 0 ].style, both[ 1 ].pseudo[ '::after' ].backdropFilter ], [ blur, blur.backdropFilter ] );
	restore();
	assert.deepEqual( both.map( ( e ) => e.hasEffect() ), [ true, true ] );
	assert.deepEqual( both.map( ( e ) => e.animations.length ), [ 0, 0 ] );

} ) );

test( 'names the three largest kinds, with nothing in the names that a class cannot contain', () => inBrowser( {}, ( browser ) => {

	assert.equal( nameEffects( [] ), '' );
	for ( let i = 0; i < 32; i ++ ) browser.addElement( { names: 'layer', style: blur } );
	browser.addElement( { names: 'one\u001b[31m<b>', style: blur, box: [ 0, 0, 500, 500 ] } );
	assert.equal( nameEffects( findEffects() ), '32 × div.layer (backdrop-filter), div.one[31mb (backdrop-filter)' );
	browser.addElement( { names: 'x'.repeat( 100 ), style: blur, box: [ 0, 0, 400, 400 ] } );
	browser.addElement( { tag: 'my-\u{1F600}part', id: 'hud<i>', style: blur, box: [ 0, 0, 600, 600 ] } );
	assert.match( nameEffects( findEffects() ), /^32 × div\.layer \(backdrop-filter\), my-part#hudi \(backdrop-filter\), / );
	browser.elements.pop();
	for ( const name of [ 'a', 'b' ] ) browser.addElement( { names: name, style: blur, box: [ 0, 0, 30, 30 ] } );
	assert.equal( nameEffects( findEffects() ), `32 × div.layer (backdrop-filter), div.one[31mb (backdrop-filter), div.${ 'x'.repeat( 40 ) } (backdrop-filter) and 2 more kinds` );

} ) );

test( 'older Safari has only the name with the prefix, and a worker has no elements', () => {

	inBrowser( {}, ( browser ) => {

		browser.addElement( { names: 'old', style: { backdropFilter: undefined, webkitBackdropFilter: 'blur( 10px )' } } );
		assert.equal( nameEffects( findEffects() ), 'div.old (backdrop-filter)' );

	} );
	inBrowser( { worker: true }, () => assert.deepEqual( findEffects(), [] ) );

} );
