// What Angular's zone.js does with a page, as far as it matters here: it replaces these functions, remembers in which zone a task was ordered, and runs
// it there. After every task in Angular's zone, Angular checks the whole page. Checked with zone.js 0.16.4: it calls the same functions as this one.

export function useZone() {

	const names = [ 'requestAnimationFrame', 'setTimeout', 'queueMicrotask' ], root = { run: ( callback, self, args ) => callback.apply( self, args ) }, angular = { tasks: 0 };

	angular.run = ( callback, self, args ) => {

		const before = Zone.current;
		Zone.current = angular;
		try { return callback.apply( self, args ); } finally { Zone.current = before; angular.tasks ++; }

	};

	const Zone = globalThis.Zone = { current: root, __symbol__: ( name ) => `__zone_symbol__${ name }` };

	for ( const name of names ) {

		const original = globalThis[ Zone.__symbol__( name ) ] = globalThis[ name ];
		globalThis[ name ] = function ( callback, ...more ) { const zone = Zone.current; return original.call( this, ( ...args ) => zone.run( callback, undefined, args ), ...more ); };

	}

	angular.close = () => { delete globalThis.Zone; for ( const name of names ) delete globalThis[ `__zone_symbol__${ name }` ]; };
	return angular;

}
