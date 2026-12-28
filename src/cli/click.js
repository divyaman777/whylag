/**
 * Presses buttons before the recording, as a person would: waits until one can be pressed, and uses the real mouse of the browser, so that the page may
 * play sound afterwards. And tells if nobody has touched the page, because many games wait for that.
 */

import { nameOf } from './answers.js';
import { Problem } from './options.js';

const PATIENCE = 60; // seconds for one button
const LOOK = 0.25; // seconds between two looks
const DOUBT = 3; // seconds. Something that is not exactly the button has to wait for so long, because the right one may still come
const CERTAIN = 6; // from this rank on, it is exactly the button, see inPage()
const BETWEEN = 0.5, HELD = 0.1; // seconds between two buttons, and between pressing and letting go: some games look at the mouse only once per picture
const LETTERS = 40, NAMES = 5; // of a name, and how many names are shown

const sleep = ( seconds ) => new Promise( ( resolve ) => setTimeout( resolve, 1000 * seconds ) );

/**
 * This function runs in the pages, but in a world of its own. So it does not matter what a page has done to the functions of the browser.
 *
 * With a text (`wanted`): the best element that has it. `state`: ready, disabled, covered `by` something, invisible or missing. `rank`: 4 if it is something to
 * press, 2 more if the text is the same and not only a part, 1 more for a real button or link. `x`, `y`: where to press. `isSecond`: a better one is there, but
 * invisible. With a `frame`: where the place `x`, `y` of this <iframe> is in the page around it, and whether it is free there. Without both: the names of
 * all buttons that can be seen.
 */
const inPage = ( { wanted, frame, x, y } ) => {

	const REAL = 'button, a[href], summary, input[type=button], input[type=submit], input[type=reset], input[type=image], [role=button], [role=link], [role=menuitem], [role=tab]';
	const isReal = ( e ) => e.matches( REAL ), isPressable = ( e ) => isReal( e ) || e.hasAttribute( 'onclick' ) || getComputedStyle( e ).cursor === 'pointer';
	const isInside = ( p ) => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight, toMiddle = { block: 'center', inline: 'center', behavior: 'instant' };
	const label = ( e ) => e === null ? '' : `${ e.localName }${ e.id ? `#${ e.id }` : '' }${ e.classList.length > 0 ? `.${ e.classList[ 0 ] }` : '' }`.replace( /[^\w:.#-]/g, '' ); // for example div#loading.dark

	// What lies on top there, also inside of web components

	const topmost = ( p ) => { let hit = null, next = document.elementFromPoint( p.x, p.y ); while ( next && next !== hit ) { hit = next; next = hit.shadowRoot?.elementFromPoint( p.x, p.y ); } return hit; };
	const isIn = ( hit, e ) => { for ( let a = hit; a; a = a.assignedSlot ?? a.parentNode ?? a.host ) if ( a === e ) return true; return false; };

	if ( frame !== undefined ) {

		const place = () => { const box = frame.getBoundingClientRect(), style = getComputedStyle( frame ), scale = ( box, own ) => own > 0 ? box / own : 0;
			return { x: box.left + ( frame.clientLeft + parseFloat( style.paddingLeft ) + x ) * scale( box.width, frame.offsetWidth ), y: box.top + ( frame.clientTop + parseFloat( style.paddingTop ) + y ) * scale( box.height, frame.offsetHeight ) }; };

		if ( isInside( place() ) === false ) frame.scrollIntoView( toMiddle );
		if ( isInside( place() ) === false ) scrollBy( { left: place().x - innerWidth / 2, top: place().y - innerHeight / 2, behavior: 'instant' } );
		const p = place(), hit = isInside( p ) ? topmost( p ) : null;
		return { ...p, state: hit === frame ? 'ready' : hit === null ? 'invisible' : 'covered', by: label( hit ) };

	}

	if ( document.visibilityState === 'hidden' ) return wanted === null ? [] : { state: 'hidden' };

	const all = [], roots = [ document ];
	for ( const root of roots ) for ( const e of root.querySelectorAll( '*' ) ) { all.push( e ); if ( e.shadowRoot ) roots.push( e.shadowRoot ); }

	// Upper and lower case, spaces and signs do not matter: "▶ Start" is "start".

	const plain = ( text ) => ( text ?? '' ).normalize( 'NFKC' ).replace( /\s+/g, ' ' ).trim(), low = ( text ) => plain( text ).toLowerCase();
	const words = ( text ) => low( text ).replace( /[^\p{L}\p{N}]+/gu, ' ' ).trim(), bare = ( text ) => ( words( text ) || low( text ) ).replaceAll( ' ', '' );
	const namesOf = ( e ) => [ e.innerText ?? e.textContent, ...[ 'aria-label', 'title', 'alt' ].map( ( name ) => e.getAttribute( name ) ), e.querySelector( 'img[alt]' )?.alt, e.localName === 'input' && isReal( e ) ? e.value : '' ].map( plain ).filter( Boolean );

	const stateOf = ( e, mayScroll ) => {

		const style = getComputedStyle( e ), boxes = () => [ ...e.getClientRects() ].filter( ( b ) => b.width >= 2 && b.height >= 2 ).sort( ( a, b ) => b.width * b.height - a.width * a.height ); // a link can go over two lines
		if ( boxes().length === 0 || style.visibility !== 'visible' || e.checkVisibility?.( { opacityProperty: true, checkOpacity: true } ) === false ) return { state: 'invisible' };
		if ( e.closest( ':disabled, [aria-disabled=true], [inert]' ) !== null || ( isReal( e ) && style.pointerEvents === 'none' ) ) return { state: 'disabled' };

		const points = () => boxes().slice( 0, 1 ).flatMap( ( b ) => [ [ 0.5, 0.5 ], [ 0.25, 0.5 ], [ 0.75, 0.5 ], [ 0.5, 0.25 ], [ 0.5, 0.75 ] ].map( ( [ u, v ] ) => ( { x: Math.round( b.left + u * b.width ), y: Math.round( b.top + v * b.height ), width: b.width, height: b.height } ) ) );
		if ( points().some( isInside ) === false && mayScroll === false ) return { state: boxes().some( ( b ) => b.right + scrollX > 0 && b.bottom + scrollY > 0 ) ? 'ready' : 'invisible' }; // left of the page are texts for screen readers
		if ( isInside( points()[ 0 ] ) === false && mayScroll ) e.scrollIntoView( toMiddle );
		const free = points().filter( isInside ), hits = free.map( topmost );
		if ( free.length === 0 ) return { state: 'invisible' };

		// Many games write "Click to start" over the picture and let the mouse through.

		const lets = isReal( e ) === false && style.pointerEvents === 'none', i = hits.findIndex( ( hit ) => lets || isIn( hit, e ) );
		return i < 0 ? { state: 'covered', by: label( hits[ 0 ] ) } : { state: 'ready', lets, ...free[ i ] };

	};

	if ( wanted === null ) {

		const outer = all.filter( ( e ) => isReal( e ) || ( isPressable( e ) && ( e.parentElement === null || isPressable( e.parentElement ) === false ) ) ), isLink = ( e ) => e.matches( 'a, [role=link]' );
		return outer.filter( ( e ) => stateOf( e, false ).state === 'ready' ).sort( ( a, b ) => isLink( a ) - isLink( b ) ).map( ( e ) => namesOf( e )[ 0 ] ).filter( ( name ) => name?.length <= 100 ).slice( 0, 100 );

	}

	// Some languages write without spaces between the words. In all others, "play" is no part of "display".

	const hasSpaces = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test( wanted ) === false && words( wanted ) !== '';
	const fit = ( name ) => low( name ) === low( wanted ) || ( words( name ) !== '' && words( name ) === words( wanted ) ) ? 2 : ( hasSpaces ? ` ${ words( name ) } `.includes( ` ${ words( wanted ) } ` ) : bare( name ).includes( bare( wanted ) ) ) ? 1 : 0;

	// The innermost elements with this text, because in many games a button is only a <div>

	const has = ( e ) => /^(script|style|noscript|template)$/.test( e.localName ) === false && bare( e.textContent ).includes( bare( wanted ) );
	const innermost = ( e ) => { const inner = [ ...e.children ].filter( has ); return inner.length > 0 ? inner.flatMap( innermost ) : [ e ]; };
	const texts = roots.flatMap( ( root ) => root === document ? [ document.body ?? [] ].flat() : [ ...root.children ] ).filter( has ).flatMap( innermost );
	const found = [ ...new Set( [ ...all.filter( ( e ) => isReal( e ) || [ 'aria-label', 'title', 'alt' ].some( ( name ) => e.hasAttribute( name ) ) ), ...texts ] ) ].map( ( e ) => {

		const [ name ] = namesOf( e ).sort( ( a, b ) => fit( b ) - fit( a ) || a.length - b.length );
		return name === undefined || fit( name ) === 0 ? null : { e, name, rank: 4 * isPressable( e ) + 2 * ( fit( name ) === 2 ) + isReal( e ) };

	} ).filter( Boolean ).sort( ( a, b ) => b.rank - a.rank || a.name.length - b.name.length );

	let best = { state: 'missing' };

	for ( const { e, name, rank } of found ) {

		// One that is disabled or covered will come. Only one with the same name may take its place, for example in a dialog on top of it.

		if ( [ 'disabled', 'covered' ].includes( best.state ) && ( rank !== best.rank || name !== best.name ) ) break;
		const x = { ...stateOf( e, true ), name, rank, isSecond: best.rank >= 6 && rank < 6 };
		if ( best.state === 'missing' || x.state === 'ready' || ( best.state === 'invisible' && x.state !== 'invisible' ) ) best = x;
		if ( x.state !== 'ready' ) continue;

		// From now on, notice where the next click arrives. If the page has swallowed it, only the browser still knows about it. But in a frame of the same
		// origin, it also counts the clicks in the page around it (tested).

		const { userActivation } = navigator, isNew = userActivation?.hasBeenActive === false && window.frameElement === null;
		globalThis.whylagWatch?.abort();
		const watch = globalThis.whylagWatch = new AbortController();

		const arrived = new Promise( ( resolve ) => {

			const hear = ( event ) => { if ( event.isTrusted ) { watch.abort(); resolve( x.lets || event.composedPath().includes( e ) ); } };
			for ( const type of [ 'pointerdown', 'mousedown', 'click' ] ) window.addEventListener( type, hear, { capture: true, passive: true, signal: watch.signal } );

		} );

		globalThis.whylagArrived = () => Promise.race( [ arrived, new Promise( ( resolve ) => setTimeout( () => resolve( isNew && userActivation.hasBeenActive ), 1000 ) ) ] );
		break;

	}

	return { ...best, name: best.name?.slice( 0, 100 ) };

};

const code = ( question ) => `( ${ inPage } )( ${ JSON.stringify( question ) } )`, ARRIVED = 'globalThis.whylagArrived?.()';
const IN_PARENT = `function ( x, y ) { return ( ${ inPage } )( { frame: this, x, y } ); }`;

/**
 * Presses these buttons, one after the other.
 * @param {Object} browser - From openChrome() or openFirefox().
 * @param {string[]} texts - What stands on them.
 * @param {Object} [options] - `say`: gets a sentence for every step. `patience`: seconds for each button. `doubt`: see DOUBT.
 */
export async function pressAll( browser, texts, { say = () => {}, patience = PATIENCE, doubt = DOUBT } = {} ) {

	for ( const [ i, text ] of texts.entries() ) {

		if ( i > 0 ) await sleep( BETWEEN ); // the page needs a moment to change, and people do as well
		say( `Waiting for "${ text }".` );
		say( `Clicked ${ inQuotes( await press( browser, text, { patience, doubt } ) ) }.` );

	}

}

/** @return {Promise<string>} What really stands on the button. */
async function press( browser, text, { patience, doubt } ) {

	const end = Date.now() + 1000 * patience;
	let last = null, since = 0, tries = 0, next = 0, why;

	for ( ; ; ) {

		const found = await find( browser, text ), now = Date.now(), isReady = found.state === 'ready';
		const isSame = isReady && last?.state === 'ready' && last.view.id === found.view.id && last.name === found.name;
		if ( isSame === false ) since = now;

		// Something that moves could be missed. The size may change, because many buttons pulse.

		const isCalm = isSame && Math.abs( found.x - last.x ) <= found.width / 4 && Math.abs( found.y - last.y ) <= found.height / 4;
		const isSure = now - since >= 1000 * ( found.isSecond ? Math.max( doubt, patience / 2 ) : found.rank >= CERTAIN ? 0 : doubt );
		last = found;
		why = isReady && isCalm === false ? { state: 'moving' } : found;

		if ( isCalm && isSure && now >= next ) {

			if ( await click( found, tries ) ) return found.name;
			next = Date.now() + 1000 * 2 ** tries ++; // else it could press again and again
			last = null;

		}

		if ( tries > 0 && isReady ) why = { state: 'unnoticed' };
		if ( Date.now() >= end ) throw new Problem( `"${ text }" could not be pressed within ${ patience } seconds: ${ await reason( browser, why ) }` );
		await sleep( LOOK );

	}

}

/** The best element in all pages and frames. */
async function find( browser, text ) {

	const views = await browser.views().catch( () => [] );
	const all = ( await Promise.all( views.map( async ( view ) => ( { ...await view.ask( code( { wanted: text } ) ).catch( () => undefined ), view } ) ) ) ).filter( ( x ) => x.state !== undefined );
	const order = ( x ) => [ 'hidden', 'missing', 'invisible' ].indexOf( x.state ) < 0 ? 100 + x.rank : [ 'hidden', 'missing', 'invisible' ].indexOf( x.state );
	const [ best ] = all.sort( ( a, b ) => order( b ) - order( a ) || a.name?.length - b.name?.length );
	let first = { state: 'silent' };

	// If another frame has the same button, that can be the game, but also an advertisement.

	for ( const found of all.filter( ( x ) => x.rank === best.rank && x.name === best.name ) ) {

		const x = found.state === 'ready' ? await reach( found ) : found;
		if ( x.state === 'ready' ) return first.state === 'silent' ? x : { ...x, isSecond: true };
		if ( first.state === 'silent' ) first = x;

	}

	return first;

}

/** Is it free in the pages around its frame as well? `ways`: which mouse can press it, and where. The best one comes first. */
async function reach( found ) {

	const ways = [];
	let { view, x, y } = found, isPart = true;

	for ( ; ; ) {

		if ( isPart && view.mouse !== undefined ) ways.unshift( { ...view.mouse, x: Math.round( x ), y: Math.round( y ) } );
		isPart &&= view.isPart;
		if ( view.parent === null ) return { ...found, ways };
		const place = await view.inParent( IN_PARENT, x, y ).catch( () => undefined );
		if ( place?.state !== 'ready' ) return { ...found, state: place?.state ?? 'silent', by: place?.by };
		( { x, y } = place );
		view = view.parent;

	}

}

/** Has it arrived? If the page cannot tell any more, the click has led to another one, or the game has begun and keeps it busy. */
async function click( { view, ways }, tries ) {

	const { down, up, x, y } = ways[ Math.floor( tries / 2 ) % ways.length ]; // Firefox drops clicks that come very early, so each way is tried twice
	await down( x, y ).catch( () => {} );
	const hasArrived = await view.ask( ARRIVED ).catch( () => undefined );
	await sleep( HELD );
	await up( x, y ).catch( () => {} );
	return hasArrived !== false;

}

async function reason( browser, { state, by } ) {

	const why = { silent: 'the page did not answer.', hidden: 'the window was hidden. Keep it visible.', unnoticed: 'the page did not notice the click.', moving: 'it did not stand still.', missing: 'there is nothing with this text.',
		disabled: 'it is disabled.', invisible: 'it is invisible.', covered: `it is covered by ${ /^[\w:.#-]{1,80}$/.test( by ) ? by : 'something else' }.` }[ state ];
	if ( [ 'missing', 'disabled', 'invisible', 'covered' ].includes( state ) === false ) return why;
	const names = await visibleButtons( browser );
	return names.length > 0 ? `${ why } These buttons can be seen: ${ names.join( ', ' ) }.` : state === 'missing' ? `${ why } No button can be seen. If it is drawn inside the picture of the game, this tool cannot find it. Press it yourself then, without --click.` : why;

}

// Names come from the page. In quotes, nobody takes them for sentences of this tool. And because people copy them into a terminal, names with signs
// that a terminal would run are left out.

const inQuotes = ( name ) => `"${ nameOf( name, LETTERS ).replaceAll( '"', "'" ) }"`;

async function visibleButtons( browser ) {

	const lists = await Promise.all( ( await browser.views().catch( () => [] ) ).map( ( view ) => view.ask( code( { wanted: null } ) ).catch( () => [] ) ) );
	const names = lists.flat().map( ( name ) => nameOf( name, LETTERS + 1 ) ).filter( ( name ) => name !== '' && name.length <= LETTERS && /[$`\\]/.test( name ) === false );
	return [ ...new Set( names ) ].slice( 0, NAMES ).map( inQuotes );

}

// Since when is this page there, and has anybody clicked in it or pressed a key? `hasBeenActive` also knows about its frames, even if they are gone, but not
// about every key: Shift and Escape do not count (tested).

const TOUCHED = `globalThis.window === globalThis ? { born: top === window ? performance.timeOrigin : null, isTouched: navigator.userActivation.hasBeenActive || [ 'keydown', 'pointerdown', 'mousedown', 'touchstart' ].some( ( type ) => performance.eventCounts.get( type ) > 0 ) } : undefined`;

/**
 * The sentence for a recording that nobody has touched, or nothing if that is not certain.
 * @param {number} opened - When the game had opened. A page that came later may have come from a click.
 */
export async function nobodyPlayed( browser, opened ) {

	const all = await browser.ask( TOUCHED ), pages = all.filter( ( x ) => x?.born !== null );
	if ( pages.length === 0 || pages.some( ( x ) => ! ( x?.born <= opened ) ) || all.some( ( x ) => x?.isTouched !== false ) ) return '';
	const names = await visibleButtons( browser );
	return `Nobody clicked or pressed a key. If the game waits for a start button, this is its waiting screen.${ names.length > 0 ? ` The option --click can press a button. These can be seen: ${ names.join( ', ' ) }.` : '' }`;

}
