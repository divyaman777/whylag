/**
 * HTML effects such as `backdrop-filter: blur( 10px )`. If they lie over a game, the browser has to draw them again for every new picture. That is
 * the browser's own work, so a game cannot see how long it takes. testGpu() switches the effects off for a moment and measures the difference.
 */

const NAMES = { 'backdrop-filter': [ 'backdropFilter', 'webkitBackdropFilter' ], filter: [ 'filter' ], 'mix-blend-mode': [ 'mixBlendMode' ] };
const OFF = { backdropFilter: 'none', webkitBackdropFilter: 'none', filter: 'none', mixBlendMode: 'normal' };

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

/** Switches them off, and returns a function that switches them on again. Those that the page has marked as `!important` stay on. */
export function switchOff( effects ) {

	// An animation that stands still wins over the styles of the page and changes none of them. So no transition starts, and no script notices.

	const animations = effects.map( ( { element, pseudoElement } ) => element.animate( [ OFF, OFF ], { duration: 1e9, pseudoElement } ) );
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
