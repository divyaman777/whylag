/**
 * Which functions took the time? A browser can look a thousand times per second which function is running. Here the looks that fell into
 * the slow frames are counted.
 *
 * The browser looks from the start, because many stalls come only once. What that costs, measured in turns with and without it, in visible
 * windows: a page that is limited by its JavaScript loses 1.3% of its frame rate in Chrome 159 and nothing measurable in Firefox 161, one that is
 * limited by the GPU 0.5% and 0.9%. The worst case is a stall in which 1500 new functions run for the first time: it takes 54 instead of 45 ms in
 * Chrome, and 102 instead of 63 ms in Firefox.
 *
 * Every browser has its own way of writing this down. fromChrome() and fromFirefox() bring it into this form:
 *   calls: [ { name, file, line, column, parent, kind } ], `parent` is the place of the calling one in this list and always comes earlier, or -1
 *   looks: [ [ milliseconds, call ] ]
 * Kinds: `page` a function of the page, `browser` one that is built in, `ours` one of this tool, `gc`, `idle`, `other` the browser's own work.
 */

import { nameOf, quoted } from './answers.js';

export const OURS = 'stutterscope'; // Chrome calls all code of this tool so
const GC = 'garbage collection', BROWSER = 'the browser itself', NAMELESS = 'a function without a name';
const CLOCK = 'stutterscopeClock';

/** What the page with this recorder answers for the comparison of the clocks, and the start and length of its frames. */
export const FRAMES = ( id ) => `( () => {
	if ( globalThis.__stutterscope?.id !== ${ id } ) return;
	const frames = __stutterscope.scope.frames().map( ( f ) => [ f.start, f.ms ] );
	const clock = ( function ${ CLOCK }() { const from = performance.now(); let to = from; while ( to < from + 20 ) to = performance.now(); return [ from, to ]; } )();
	return { clock, frames };
} )()`;

/** https://chromedevtools.github.io/devtools-protocol/tot/Profiler/#type-Profile */
export function fromChrome( { nodes, samples, timeDeltas, startTime } ) {

	const place = new Map( nodes.map( ( node, i ) => [ node.id, i ] ) );
	const kinds = { '(garbage collector)': 'gc', '(idle)': 'idle', '(program)': 'other', '(root)': 'other' };
	const ours = new Set( nodes.filter( ( { callFrame } ) => callFrame.url === OURS ).map( ( { callFrame } ) => callFrame.scriptId ) ); // V8 leaves the name out when it has built a function into its caller

	const calls = nodes.map( ( { callFrame: { functionName: name, scriptId, url: file, lineNumber, columnNumber } } ) =>
		( { name, file, line: lineNumber + 1, column: columnNumber + 1, parent: - 1, kind: scriptId === '0' ? kinds[ name ] ?? 'browser' : ours.has( scriptId ) ? 'ours' : 'page' } ) );
	nodes.forEach( ( { children = [] }, i ) => { for ( const id of children ) calls[ place.get( id ) ].parent = i; } );

	let time = startTime;
	return { calls, looks: samples.map( ( id, i ) => [ ( time += timeDeltas[ i ] ) / 1000, place.get( id ) ] ) };

}

/** https://github.com/firefox-devtools/profiler/blob/main/docs-developer/gecko-profile-format.md. All programs of Firefox are in it, only one thread ran the clock. */
export function fromFirefox( { meta, processes } ) {

	const thread = processes.flatMap( ( x ) => x.threads ).find( ( x ) => x.stringTable.some( ( text ) => text.startsWith( CLOCK ) ) );
	if ( thread === undefined ) return { calls: [], looks: [] };

	const { stackTable, frameTable, stringTable, samples } = thread, stack = stackTable.schema, frame = frameTable.schema;
	const gc = meta.categories.findIndex( ( x ) => x.name.startsWith( 'GC' ) ), idle = meta.categories.findIndex( ( x ) => x.name === 'Idle' );

	// Code of this tool has the address of the page, like a script that stands in it. But every script has a number, and the clock tells ours.

	const ours = stringTable.find( ( text ) => text.startsWith( CLOCK ) ).match( /\[\d+\]$/ )?.[ 0 ] ?? 'unknown';

	const calls = stackTable.data.map( ( entry ) => {

		const f = frameTable.data[ entry[ stack.frame ] ], text = stringTable[ f[ frame.location ] ], category = f[ frame.category ], parent = entry[ stack.prefix ] ?? - 1;
		const [ , name = '', file, line, column ] = text.match( /^(?:(.*) \()?(.+?):(\d+):(\d+)\)?(?:\[\d+\])?$/s ) ?? [];

		// In WebAssembly there is only one number, the place in the file. Chrome calls it a column in line 1, and counts from 1.

		const wasm = text.match( /^(.*) \((\w+:\/\/.+):(\d+)\)$/s );
		if ( file === undefined && wasm !== null ) return { name: wasm[ 1 ], file: wasm[ 2 ], line: 1, column: 1 + Number( wasm[ 3 ] ), parent, kind: 'page' };

		if ( file === undefined || file === 'self-hosted' ) return { name: name || text, file: '', line: 0, column: 0, parent, kind: text.startsWith( '0x' ) ? 'address' : category === gc ? 'gc' : category === idle ? 'idle' : 'browser' };
		return { name, file, line: + line, column: + column, parent, kind: text.endsWith( ours ) || /^(chrome|resource|moz-src):/.test( file ) ? 'ours' : 'page' };

	} );

	// Addresses of machine code tell nothing. The function around them counts.

	calls.forEach( ( call, i ) => { if ( call.kind === 'address' && call.parent >= 0 ) calls[ i ] = calls[ call.parent ]; } );
	return { calls, looks: samples.data.filter( ( x ) => x[ samples.schema.stack ] !== null ).map( ( x ) => [ x[ samples.schema.time ], x[ samples.schema.stack ] ] ) };

}

/**
 * @param {Object} profile - `calls` and `looks`, see above.
 * @param {number[]} clock - From when to when the page has run the function CLOCK, in its own time.
 * @param {number[][]} frames - Start and length of the frames that count, in the page's time.
 * @return {Object[]|null} `name`, `file`, `line`, `column`, `ms`, `share` of these frames, and `mostly`: the built-in function in which most
 *   of this time went by. The longest first. Null if this is the profile of another page, or if it does not cover most of these frames.
 */
export function busiest( { calls, looks }, clock, frames ) {

	// A profile has a clock of its own. The page ran a function with a special name and noted when. The looks that saw it tell the difference.

	const seen = [];
	calls.forEach( ( { name, parent }, i ) => { seen[ i ] = name === CLOCK || seen[ parent ] === true; } );
	looks = looks.toSorted( ( a, b ) => a[ 0 ] - b[ 0 ] );
	const then = looks.filter( ( [ , call ] ) => seen[ call ] );
	if ( then.length === 0 ) return null;
	const ahead = ( then[ 0 ][ 0 ] + then.at( - 1 )[ 0 ] - clock[ 0 ] - clock[ 1 ] ) / 2;

	const found = new Map(), total = frames.reduce( ( sum, [ , ms ] ) => sum + ms, 0 );
	let next = 0, covered = 0;

	for ( let i = 0; i < looks.length - 1; i ++ ) {

		const [ at, call ] = looks[ i ], t = at - ahead;
		while ( next < frames.length && frames[ next ][ 0 ] + frames[ next ][ 1 ] <= t ) next ++;
		if ( next === frames.length ) break;
		if ( t < frames[ next ][ 0 ] ) continue;

		// Time in a built-in function belongs to the function of the page that has called it. That is the place where something can be changed. The
		// recorder stands in for some built-in functions. Its own work, which nothing in the page has called, is left out.

		const { kind, name } = calls[ call ], ms = looks[ i + 1 ][ 0 ] - at;
		let owner = call, isOurs = false;
		covered += ms;
		if ( kind === 'browser' || kind === 'ours' ) while ( owner >= 0 && calls[ owner ].kind !== 'page' ) { if ( calls[ owner ].kind === 'ours' ) isOurs = true; owner = calls[ owner ].parent; }
		if ( kind === 'idle' || ( isOurs && owner < 0 ) ) continue;

		const what = kind === 'gc' ? GC : kind === 'other' || owner < 0 ? BROWSER : null;
		const place = what === null ? calls[ owner ] : { name: what, file: '', line: 0, column: 0 }, key = [ place.name, place.file, place.line, place.column ].join( '\n' );
		if ( found.has( key ) === false ) found.set( key, { name: nameOf( place.name ) || NAMELESS, file: nameOf( place.file, 300 ), line: place.line, column: place.column, ms: 0, inside: new Map() } );

		const x = found.get( key );
		x.ms += ms;
		if ( what === null && kind === 'browser' ) x.inside.set( name, ( x.inside.get( name ) ?? 0 ) + ms );

	}

	if ( covered <= total / 2 ) return null;

	return [ ...found.values() ].sort( ( a, b ) => b.ms - a.ms ).map( ( { inside, ms, ...x } ) => {

		const [ [ most, time ] = [ null, 0 ] ] = [ ...inside ].sort( ( a, b ) => b[ 1 ] - a[ 1 ] );
		return { ...x, ms, share: ms / total, mostly: time > ms / 2 ? nameOf( most ) : null };

	} );

}

/** The same for people. `which`: these frames, in words. */
export function inWords( list, which ) {

	if ( list === null ) return '';
	if ( list.reduce( ( sum, x ) => sum + x.share, 0 ) < 0.2 ) return `The page itself did almost nothing in ${ which }. It waited for another part of the browser, or for another program.`;

	const short = ( file ) => /^data:/.test( file ) ? 'data:' : quoted( file.replace( /[?#].*/s, '' ).split( '/' ).pop() || file, 60 ); // three.module.js
	const lines = list.filter( ( x ) => x.share >= Math.min( 0.03, list[ 0 ].share / 2 ) ).slice( 0, 8 ).map( ( { name, file, line, column, share, mostly } ) =>
		`${ String( Math.round( 100 * share ) ).padStart( 3 ) }%  ${ [ GC, BROWSER, NAMELESS ].includes( name ) ? name : quoted( name, 80 ) }${ file === '' ? '' : `  ${ short( file ) }:${ line }:${ column }` }${ mostly === null ? '' : `, mostly in ${ quoted( mostly, 80 ) }` }` );
	if ( list[ 0 ].column > 500 ) lines.push( 'If these names tell you nothing, the game was built without them. A development version shows the real ones.' ); // minified, or WebAssembly
	return [ `These functions took the most time in ${ which }:`, ...lines ].join( '\n' );

}
