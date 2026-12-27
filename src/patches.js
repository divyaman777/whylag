/**
 * Replaces browser functions and puts them back. All parts of the library share one list, so they can be started and stopped in any order.
 */

const owners = new WeakMap(); // object -> Map( name -> { original, own, layers, current } )

/** The browser's own function, also while it is replaced. */
export const originalOf = ( owner, name ) => { const entry = owners.get( owner )?.get( name ); return entry?.layers.length > 0 ? entry.original : owner?.[ name ]; };

/**
 * A browser function for this library's own tasks. In an Angular page, zone.js has replaced some of them, and Angular checks the whole page after
 * every task. That must not happen for these.
 */
export const nativeOf = ( name ) => globalThis[ globalThis.Zone?.__symbol__?.( name ) ] ?? originalOf( globalThis, name );

export function createPatches() {

	const mine = [];

	// `make` gets the function to call and returns the replacement. The later one gets the call first, except with `inside`.

	const replace = ( owner, name, make, inside = false ) => {

		if ( ! owner || typeof owner[ name ] !== 'function' ) return;

		if ( owners.has( owner ) === false ) owners.set( owner, new Map() );

		const names = owners.get( owner );
		let entry = names.get( name );

		// Other code may have put its own function on top meanwhile. Then that one is the original from now on.

		if ( entry === undefined || entry.current !== owner[ name ] ) {

			entry = { original: owner[ name ], own: Object.prototype.hasOwnProperty.call( owner, name ), layers: [], current: owner[ name ] };
			names.set( name, entry );

		}

		if ( inside ) entry.layers.unshift( make ); else entry.layers.push( make );
		mine.push( { owner, name, entry, make } );
		apply( owner, name, entry );

	};

	const restore = () => {

		while ( mine.length > 0 ) {

			const { owner, name, entry, make } = mine.pop();
			entry.layers.splice( entry.layers.indexOf( make ), 1 );
			if ( owner[ name ] === entry.current ) apply( owner, name, entry );

		}

	};

	return { replace, restore };

}

function apply( owner, name, entry ) {

	const { original, own, layers } = entry;
	let current = original;

	for ( const make of layers ) {

		current = make( current );

		// Some code looks at these two.

		Object.defineProperties( current, { name: { value: name, configurable: true }, length: { value: original.length, configurable: true } } );

	}

	try {

		if ( layers.length === 0 && own === false ) delete owner[ name ]; else owner[ name ] = current;

	} catch { /* a frozen object: it stays as it is */ }

	entry.current = owner[ name ];

}
