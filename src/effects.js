/**
 * HTML effects such as `backdrop-filter: blur( 10px )`. If they lie over a game, the browser has to draw them again for every new picture. That is
 * the browser's own work, so a game cannot see how long it takes. testGpu() switches the effects off for a moment and measures the difference.
 */

import { originalOf } from './patches.js';

const NAMES = { 'backdrop-filter': [ 'backdropFilter', 'webkitBackdropFilter' ], filter: [ 'filter' ], 'mix-blend-mode': [ 'mixBlendMode' ] };
const OFF = { backdropFilter: 'none', webkitBackdropFilter: 'none', filter: 'none', mixBlendMode: 'normal' };
const PLACES = [ 0, 0.25, 0.5, 0.75, 1 ]; // in what can be seen of an element, from one edge to the other
const PATIENCE = 100; // milliseconds for all of them, see findCovered()
const PICTURES = [ 'canvas', 'video', 'img' ], FRAMES = [ 'iframe', 'object', 'embed' ]; // nobody can look into the frames
const MOST_PICTURES = 4, GRID = 32; // places in a row and in a column, see lookThrough()

/** The elements with such effects that can be seen at the moment, the largest first. A worker has none. */
export function findEffects() {

	const found = [], look = ( owner ) => {

		for ( const element of owner.querySelectorAll( '*' ) ) {

			if ( element.shadowRoot ) look( element.shadowRoot );

			for ( const pseudoElement of [ null, '::before', '::after' ] ) {

				const style = getComputedStyle( element, pseudoElement ), effects = Object.keys( NAMES ).filter( ( name ) => NAMES[ name ].some( ( key ) => /^(none|normal)?$/.test( style[ key ] ?? '' ) === false ) );
				if ( effects.length === 0 || ( pseudoElement !== null && /^(none|normal)$/.test( style.content ) ) ) continue;
				if ( element.checkVisibility?.( { opacityProperty: true, visibilityProperty: true } ) === false ) continue;
				const box = element.getBoundingClientRect(), size = ( from, to, all ) => Math.max( 0, Math.min( to, all ) - Math.max( from, 0 ) );
				const area = size( box.left, box.right, innerWidth ) * size( box.top, box.bottom, innerHeight );
				if ( area > 0 ) found.push( { element, pseudoElement, area, name: `${ nameOf( element ) }${ pseudoElement ?? '' } (${ effects.join( ', ' ) })` } );

			}

		}

	};

	if ( globalThis.document?.querySelectorAll ) look( document );
	return found.sort( ( a, b ) => b.area - a.area );

}

/**
 * Those of the effects that lie under something else, so that nobody sees them. Browsers draw them all the same: Firefox always, Chrome if a page could
 * see through the cover, as through most canvases. Measured three times with a canvas on top: 24 blurred layers cost at least 24 ms per picture in
 * Chrome, 5 cost at least 20 ms in Firefox. With `visibility: hidden`, the page was as fast as without them.
 *
 * `isCertain`: one plain element covers all of it. Otherwise it is only likely, because the cover is a picture or has an unusual shape, or because the
 * effect can be larger than its element. The page stands still meanwhile. So if there are very many, the smallest ones are not looked at.
 *
 * It has to be called in a frame, after the game has drawn. Later, a WebGL canvas is empty, and it looks as if one could see through it.
 */
export function findCovered( effects ) {

	const page = globalThis.document, found = [], boxOf = ( element ) => element.getBoundingClientRect();
	if ( effects.length === 0 || page?.elementsFromPoint === undefined ) return found;
	let end = performance.now() + PATIENCE;

	const outer = ( element ) => { let e = element; for ( let root = e.getRootNode(); root !== page && root?.host; root = e.getRootNode() ) e = root.host; return e; }; // the browser only names what lies outside of a shadow root
	const boxes = effects.map( ( { element } ) => boxOf( element ) ), looks = new Map(), pictures = new Map(), stacks = new Map(); // what is known about an element, about its picture, and about a point
	const know = ( map, key, ask ) => { if ( map.has( key ) === false ) map.set( key, ask() ); return map.get( key ); };
	const lookOf = ( element ) => know( looks, element, () => describeCover( element ) ), at = ( x, y ) => know( stacks, `${ x } ${ y }`, () => page.elementsFromPoint( x, y ) );

	// The first look waits until the GPU has finished all pictures that are still in its queue. This time does not count.

	const lookInto = ( element ) => { const start = performance.now(), isClear = pictures.size < MOST_PICTURES ? lookThrough( element ) : () => true; end += performance.now() - start; return isClear; };

	/** Does this element hide what lies below it at this point? True: certainly, false: probably, null: no. */
	const hides = ( cover, below, x, y ) => {

		let { isSure } = lookOf( cover );
		if ( isSure === false && PICTURES.includes( cover.localName ) && know( pictures, cover, () => lookInto( cover ) )?.( x, y ) ) return null;
		for ( let e = cover; e && isSure !== null && e.contains( below ) === false; e = e.parentElement ) { const { isFaint, isShaped } = lookOf( e ); isSure = isFaint ? null : isSure && isShaped === false; } // what contains both changes both
		return isSure;

	};

	// The browser tells what lies at a point, but leaves out what ignores the mouse. An animation that stands still changes that for this moment, see
	// switchOff(). Nobody sees it, because nothing is drawn meanwhile.

	const isNear = ( a ) => boxes.some( ( b ) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom );
	const ignored = [ ...page.querySelectorAll( '*' ) ].filter( ( element ) => lookOf( element ).isIgnored && isNear( boxOf( element ) ) );
	const animations = ignored.map( ( element ) => element.animate( [ { pointerEvents: 'auto' }, { pointerEvents: 'auto' } ], { duration: 1e9 } ) );
	for ( const animation of animations ) animation.pause();

	try {

		effects.forEach( ( effect, i ) => {

			if ( performance.now() > end ) return;
			const element = outer( effect.element ), { left, top, right, bottom } = boxes[ i ], place = ( from, to, all, part ) => { const a = Math.max( from, 0 ) + 1, b = Math.min( to, all ) - 1; return a + part * ( b - a ); };
			const points = PLACES.flatMap( ( h ) => PLACES.map( ( v ) => { const x = place( left, right, innerWidth, h ), y = place( top, bottom, innerHeight, v ); return { x, y, list: at( x, y ) }; } ) ).filter( ( { list } ) => list.includes( element ) );
			if ( points.length < PLACES.length ** 2 / 2 ) return; // round corners do not belong to it. But if it is hardly there at all, something else is going on, such as an open dialog

			const covers = points.map( ( { x, y, list } ) => list.slice( 0, list.indexOf( element ) ).filter( ( cover ) => element.contains( cover ) === false ).map( ( cover ) => [ cover, hides( cover, element, x, y ) ] ).filter( ( [ , how ] ) => how !== null ) );
			if ( covers.some( ( list ) => list.length === 0 ) ) return;

			const isWhole = covers[ 0 ].some( ( [ cover, isSure ] ) => isSure && covers.every( ( list ) => list.some( ( [ other ] ) => other === cover ) ) ); // several together can leave a gap
			found.push( { ...effect, isCertain: isWhole && effect.pseudoElement === null && / \(backdrop-filter\)$/.test( effect.name ) } );

		} );

	} finally { for ( const animation of animations ) animation.cancel(); }

	return found;

}

/**
 * What matters of an element that could hide others. `isSure`: it hides what is below it, true: certainly, false: probably, null: no. `isFaint`: it and its
 * content let light through. `isShaped`: it can have holes. `isIgnored`: by the mouse.
 */
function describeCover( element ) {

	const style = getComputedStyle( element ), isSet = ( value ) => /^(none)?$/.test( value ?? '' ) === false;
	const hasColour = /^$|^transparent$|^rgba|\//.test( style.backgroundColor ) === false && /^(border|padding|content)-box$/.test( style.backgroundClip );
	return {
		isSure: hasColour ? true : isSet( style.backgroundImage ) || PICTURES.includes( element.localName ) || FRAMES.includes( element.localName ) ? false : null, isFaint: Number( style.opacity ) < 1 || style.mixBlendMode !== 'normal',
		isShaped: isSet( style.filter ) || isSet( style.clipPath ) || isSet( style.maskImage ?? style.webkitMaskImage ), isIgnored: style.pointerEvents === 'none'
	};

}

/**
 * Looks at a small copy of a picture. The result tells for a point of the window whether one can see through the picture there. Null: nobody may look,
 * because the picture comes from another site.
 */
function lookThrough( element ) {

	const width = element.naturalWidth ?? element.videoWidth ?? element.width, height = element.naturalHeight ?? element.videoHeight ?? element.height;
	if ( ( width > 0 && height > 0 ) === false ) return () => true; // there is no picture yet

	try {

		const context = Object.assign( document.createElement( 'canvas' ), { width: GRID, height: GRID } ).getContext( '2d' ), prototype = Object.getPrototypeOf( context );
		originalOf( prototype, 'drawImage' ).call( context, element, 0, 0, GRID, GRID );
		const { data } = originalOf( prototype, 'getImageData' ).call( context, 0, 0, GRID, GRID );

		// A video usually keeps its shape and leaves the rest of its box free

		const { objectFit, objectPosition } = getComputedStyle( element ), box = element.getBoundingClientRect(), space = [ box.right - box.left, box.bottom - box.top ], ratios = [ space[ 0 ] / width, space[ 1 ] / height ];
		const scale = { contain: Math.min( ...ratios ), 'scale-down': Math.min( 1, ...ratios ), cover: Math.max( ...ratios ), none: 1 }[ objectFit ];
		const size = scale === undefined ? space : [ scale * width, scale * height ], position = ( objectPosition ?? '' ).split( ' ' ).map( ( part ) => /%$/.test( part ) ? parseFloat( part ) / 100 : 0.5 );
		const cell = ( at, from, i ) => Math.floor( GRID * ( at - from - ( space[ i ] - size[ i ] ) * ( position[ i ] ?? 0.5 ) ) / size[ i ] ), isInside = ( n ) => n >= 0 && n < GRID;
		return ( x, y ) => { const column = cell( x, box.left, 0 ), row = cell( y, box.top, 1 ); return ( isInside( column ) && isInside( row ) && data[ 4 * ( row * GRID + column ) + 3 ] > 250 ) === false; };

	} catch { return null; }

}

/**
 * Switches them off, and returns a function that switches them on again. Those that the page has marked as `!important` stay on. The `covered` ones are
 * hidden completely, because that is what helps the most: without its blur, a panel still has to be drawn. But not if the keyboard is in there. It would
 * not come back.
 */
export function switchOff( effects, covered = [] ) {

	// An animation that stands still wins over the styles of the page and changes none of them. So no transition starts, and no script notices.

	const isHidden = ( element, pseudoElement ) => pseudoElement === null && covered.some( ( x ) => x.element === element && x.pseudoElement === null ) && element.contains( document.activeElement ) === false;
	const animations = effects.map( ( { element, pseudoElement } ) => { const off = isHidden( element, pseudoElement ) ? { ...OFF, visibility: 'hidden' } : OFF; return element.animate( [ off, off ], { duration: 1e9, pseudoElement } ); } );
	for ( const animation of animations ) animation.pause();
	return () => { for ( const animation of animations ) animation.cancel(); };

}

/** The three largest, for example "32 × div.glass (backdrop-filter), canvas#game (filter)". */
export function nameEffects( effects ) {

	const times = new Map();
	for ( const { name } of effects ) times.set( name, ( times.get( name ) ?? 0 ) + 1 );
	return [ ...times ].slice( 0, 3 ).map( ( [ name, count ] ) => count > 1 ? `${ count } × ${ name }` : name ).join( ', ' ) + ( times.size > 3 ? ` and ${ times.size - 3 } more kinds` : '' );

}

// The class that sounds like an effect, if there are several.

function nameOf( element ) {

	const clean = ( name ) => name.replace( /[^\w:./[\]-]/g, '' ).slice( 0, 40 ), names = ( element.getAttribute( 'class' ) ?? '' ).split( /\s+/ ).filter( Boolean ), name = names.find( ( x ) => /blur|glass|filter|backdrop|blend/i.test( x ) ) ?? names[ 0 ];
	return `${ clean( element.localName ) }${ element.id ? `#${ clean( element.id ) }` : '' }${ name ? `.${ clean( name ) }` : '' }`;

}
