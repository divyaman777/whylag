import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeBrowser } from './fake-browser.mjs';
import { findCovered, findEffects, nameEffects, switchOff } from '../../src/effects.js';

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
	assert.deepEqual( both.map( ( e ) => e.look().visibility ), [ 'visible', 'visible' ] );
	restore();
	assert.deepEqual( both.map( ( e ) => e.hasEffect() ), [ true, true ] );
	assert.deepEqual( both.map( ( e ) => e.animations.length ), [ 0, 0 ] );

} ) );

test( 'hides those that nobody sees, but not the one that has the keyboard', () => inBrowser( {}, ( browser ) => {

	const [ panel, menu ] = [ 'panel', 'menu' ].map( ( names ) => browser.addElement( { names, style: blur } ) ), field = browser.addElement( { tag: 'input', parent: menu } );
	browser.addElement( { tag: 'canvas' } );
	document.activeElement = field;
	const effects = findEffects(), restore = switchOff( effects, findCovered( effects ) );
	assert.deepEqual( [ panel, menu ].map( ( e ) => [ e.look().visibility, e.hasEffect() ] ), [ [ 'hidden', false ], [ 'visible', false ] ] );
	restore();
	assert.deepEqual( [ panel, menu ].map( ( e ) => [ e.look().visibility, e.hasEffect() ] ), [ [ 'visible', true ], [ 'visible', true ] ] );

} ) );

test( 'finds the effects that are under something else', () => {

	const panel = { names: 'panel', style: blur, box: [ 100, 100, 300, 200 ] }, colour = { backgroundColor: 'rgb(17, 34, 51)' };

	/** What it says about the panel, with these elements above it: true (covered for certain), false (probably), or null (no). */
	const covered = ( above, change = {} ) => {

		let answer;
		inBrowser( {}, ( browser ) => {

			const element = browser.addElement( { ...panel, ...change } );
			for ( const x of above ) browser.addElement( typeof x === 'function' ? x( element ) : x );
			const found = findCovered( findEffects().filter( ( e ) => e.element === element ) );
			assert.ok( browser.elements.every( ( e ) => e.animations.length === 0 ), 'nothing of the page stays changed' );
			answer = found.length === 0 ? null : found[ 0 ].isCertain;

		} );
		return answer;

	};

	assert.equal( covered( [] ), null );
	assert.equal( covered( [ { style: colour } ] ), true );
	for ( const tag of [ 'canvas', 'video', 'img', 'iframe' ] ) assert.equal( covered( [ { tag } ] ), false, `${ tag }: nobody knows it for every place` );

	// If a picture lets light through at the places in question, the panel can be seen

	for ( const tag of [ 'canvas', 'video', 'img' ] ) {

		assert.equal( covered( [ { tag, alpha: 0 } ] ), null, `${ tag }, transparent` );
		assert.equal( covered( [ { tag, alpha: 200 } ] ), null, `${ tag }, a little transparent` );
		assert.equal( covered( [ { tag, alpha: ( x, y ) => y < 0.5 ? 255 : 0 } ] ), false, `${ tag }, the panel is under the upper half` );
		assert.equal( covered( [ { tag, alpha: ( x, y ) => y < 0.5 ? 0 : 255 } ] ), null, `${ tag }, the lower half does not matter` );
		assert.equal( covered( [ { tag, alpha: null } ] ), false, `${ tag }, from another site` );
		assert.equal( covered( [ { tag, size: [ 0, 0 ] } ] ), null, `${ tag }, not there yet` );
		assert.equal( covered( [ { tag, alpha: 0, style: colour } ] ), true, `${ tag }, with a colour behind it` );

	}

	// A video keeps its shape, and one can see past it

	const video = ( objectFit, objectPosition = '50% 50%' ) => ( { tag: 'video', size: [ 100, 100 ], style: { objectFit, objectPosition } } ); // 720 of the 1280 pixels, in the middle

	assert.equal( covered( [ video( 'contain' ) ] ), null );
	assert.equal( covered( [ video( 'contain' ) ], { box: [ 300, 100, 300, 200 ] } ), false );
	assert.equal( covered( [ video( 'contain', '0% 0%' ) ] ), false );
	assert.equal( covered( [ video( 'scale-down' ) ], { box: [ 300, 100, 300, 200 ] } ), null );
	assert.equal( covered( [ video( 'none' ) ], { box: [ 600, 320, 80, 80 ] } ), false );
	assert.equal( covered( [ video( 'cover' ) ] ), false );
	assert.equal( covered( [ { style: { backgroundImage: 'url("a.png")' } } ] ), false );
	assert.equal( covered( [ { style: { backgroundColor: 'oklch(0.6 0.2 30)' } } ] ), true );

	// Nothing of these hides the panel

	for ( const style of [ {}, { backgroundColor: 'rgba(17, 34, 51, 0.9)' }, { backgroundColor: 'oklch(0.6 0.2 30 / 0.4)' }, { ...colour, opacity: '0.5' }, { ...colour, mixBlendMode: 'multiply' }, { ...colour, backgroundClip: 'text' } ] ) assert.equal( covered( [ { style } ] ), null, JSON.stringify( style ) );
	assert.equal( covered( [ { tag: 'canvas', style: { opacity: '0' } } ] ), null );
	assert.equal( covered( [ { style: colour, isVisible: false } ] ), null );
	assert.equal( covered( [ ( element ) => ( { style: colour, parent: element, box: panel.box } ) ] ), null, 'its own content' );

	// A mask, a filter or another shape can leave holes. And an element that contains both cannot come between them.

	for ( const style of [ { maskImage: 'url("a.png")' }, { filter: 'blur( 2px )' }, { clipPath: 'circle( 40% )' } ] ) assert.equal( covered( [ { style: { ...colour, ...style } } ] ), false, JSON.stringify( style ) );
	assert.equal( covered( [ { style: colour, parent: { contains: () => false, parentElement: null, look: () => ( { opacity: '0.5' } ) } } ] ), null );

	// Not all of it, or only by several together

	assert.equal( covered( [ { style: colour, box: [ 0, 0, 390, 720 ] } ] ), null, 'the right edge can be seen' );
	assert.equal( covered( [ { style: colour, box: [ 0, 0, 250, 720 ] }, { style: colour, box: [ 250, 0, 1030, 720 ] } ] ), false, 'there can be a gap between them' );
	assert.equal( covered( [ { style: colour, box: [ 0, 0, 1280, 720 ] } ], { box: [ 1000, 600, 5000, 5000 ] } ), true, 'the rest of it is outside of the window' );

	// What ignores the mouse is not in the browser's list, and neither is anything under a dialog

	assert.equal( covered( [ { style: { ...colour, pointerEvents: 'none' } } ] ), true );
	assert.equal( covered( [ { style: colour } ], { style: { ...blur, pointerEvents: 'none' } } ), true );
	assert.equal( covered( [ { style: colour } ], { isInert: true } ), null, 'nobody knows' );

	// A filter also changes what sticks out of the element

	assert.equal( covered( [ { style: colour } ], { style: { filter: 'drop-shadow( 0 0 9px red )' } } ), false );
	assert.equal( covered( [ { style: colour } ], { style: {}, pseudo: { '::before': { ...blur, content: '""' } } } ), false, 'it can lie elsewhere' );

	inBrowser( {}, ( browser ) => {

		const inside = [ browser.addElement( { names: 'inside', style: blur } ) ];
		browser.elements.pop();
		browser.addElement( { tag: 'my-part', inside } );
		browser.addElement( { style: colour } );
		browser.addElement( { names: 'top', style: blur } );
		assert.deepEqual( findCovered( findEffects() ).map( ( e ) => e.name ), [ 'div.inside (backdrop-filter)' ] );

	} );
	inBrowser( { worker: true }, () => assert.deepEqual( findCovered( findEffects() ), [] ) );

} );

test( 'very many effects do not stop the page', () => inBrowser( {}, ( browser ) => {

	for ( let i = 0; i < 100; i ++ ) browser.addElement( { names: 'layer', style: blur, box: [ i, i, 600, 400 ] } );
	for ( let i = 0; i < 100; i ++ ) browser.addElement( { style: { pointerEvents: 'none' } } );
	browser.addElement( { tag: 'canvas' } );
	const effects = findEffects(), { getComputedStyle, performance } = globalThis;
	let questions = 0;
	globalThis.getComputedStyle = ( ...args ) => { questions ++; return getComputedStyle( ...args ); };

	try {

		assert.equal( findCovered( effects ).length, 100 );
		assert.ok( questions <= 2 * browser.elements.length, `${ questions } questions about ${ browser.elements.length } elements` );

		// Each look at a point takes 10 ms here. It ends after a tenth of a second, and the largest ones come first.

		let time = 0;
		const { elementsFromPoint } = document;
		globalThis.performance = { now: () => time };
		document.elementsFromPoint = ( x, y ) => { time += 10; return elementsFromPoint( x, y ); };
		const found = findCovered( effects );
		assert.ok( time <= 500 && found.length > 0 && found.length < 10, `${ found.length } after ${ time } ms` );
		assert.equal( found[ 0 ].element, effects[ 0 ].element );

	} finally { Object.assign( globalThis, { getComputedStyle, performance } ); }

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
