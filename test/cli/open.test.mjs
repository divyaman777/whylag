// Which address is taken, and how long a page with an error may take to become the game. The browser is invented, and so is the time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { didNotOpen } from '../../src/cli/address.js';
import { open } from '../../src/cli/main.js';
import { WRONG_PAGE } from '../../src/cli/recorder.js';

/** `pages`: address -> what is wrong there (nothing, words of the browser, or an object from WRONG_PAGE), `fineAfter`: seconds until the game is there, `leftAfter`: until the person goes back to the empty page. */
const opening = async ( t, pages, { fineAfter = Infinity, leftAfter = Infinity, ...how } = {} ) => {

	t.mock.timers.enable( { apis: [ 'setTimeout', 'Date' ] } );

	const seen = [], browser = {
		go: async ( address ) => { seen.push( address ); if ( typeof pages[ address ] === 'string' ) throw didNotOpen( address, pages[ address ], { headless: how.hasWindow !== true } ); },
		ask: async ( question ) => question === WRONG_PAGE ? [ pages[ seen.at( - 1 ) ] ].filter( Boolean ) : Date.now() >= 1000 * leftAfter ? [ false ] : Date.now() >= 1000 * fineAfter ? [ true ] : []
	};

	let over = false, problem = null;
	open( browser, Object.keys( pages ), how ).catch( ( error ) => { problem = error; } ).finally( () => { over = true; } );
	while ( over === false ) { await new Promise( setImmediate ); if ( over === false ) t.mock.timers.tick( 100 ); }
	const seconds = Date.now() / 1000;
	t.mock.timers.reset();
	return { seen, problem: problem && problem.message.replace( /^.* did not open: /, '' ), seconds };

};

const http = 'http://a:1/', https = 'https://a:1/';

test( 'the first address that works is taken', async ( t ) => {

	assert.deepEqual( await opening( t, { [ http ]: undefined, [ https ]: undefined } ), { seen: [ http ], problem: null, seconds: 0 } );
	assert.deepEqual( await opening( t, { [ http ]: 'net::ERR_EMPTY_RESPONSE', [ https ]: undefined } ), { seen: [ http, https ], problem: null, seconds: 0 } );
	assert.deepEqual( await opening( t, { [ http ]: { why: 400 }, [ https ]: undefined } ), { seen: [ http, https ], problem: null, seconds: 0 }, 'servers say 400 to http where they expect https' );

} );

test( 'a page without code cannot become a game', async ( t ) => {

	assert.deepEqual( await opening( t, { [ http ]: { why: 404, hasCode: false }, [ https ]: undefined } ), { seen: [ http ], problem: 'the server answered 404 (not found).', seconds: 0 }, 'at once, and this was the right server' );

} );

test( 'a page with code gets ten seconds', async ( t ) => {

	const late = await opening( t, { [ http ]: { why: 404, hasCode: true } }, { fineAfter: 9 } ), never = await opening( t, { [ http ]: { why: 404, hasCode: true } } );
	assert.equal( late.problem, null );
	assert.ok( late.seconds >= 9 && late.seconds < 10, `${ late.seconds }` );
	assert.match( never.problem, /404/ );
	assert.ok( never.seconds >= 10 && never.seconds < 11, `${ never.seconds }` );

} );

test( 'a person gets two minutes to log in, if there is a window', async ( t ) => {

	for ( const why of [ 401, 403, 429, 503 ] ) {

		const pages = { [ http ]: { why, hasCode: false } }, hidden = await opening( t, pages, { hasWindow: false, fineAfter: 110 } );
		assert.equal( ( await opening( t, pages, { hasWindow: true, fineAfter: 110 } ) ).problem, null );
		assert.match( hidden.problem, new RegExp( why ) );
		assert.equal( hidden.seconds, 0 );

	}

	const never = await opening( t, { [ http ]: { why: 403, hasCode: false } }, { hasWindow: true } );
	assert.ok( never.seconds >= 120 && never.seconds < 121, `${ never.seconds }` );

} );

test( 'the browser asks before it opens a public page without https', async ( t ) => {

	const blocked = 'net::ERR_BLOCKED_BY_CLIENT', pages = { 'https://game.example.com/': 'net::ERR_CONNECTION_REFUSED', 'http://game.example.com/': blocked }, hidden = await opening( t, pages );
	assert.match( hidden.problem, /asks first whether to open it.*without --headless/, 'this is the problem to solve, not the first one' );
	assert.equal( hidden.seconds, 0 );
	assert.equal( ( await opening( t, pages, { hasWindow: true, fineAfter: 110 } ) ).problem, null );
	assert.equal( ( await opening( t, { 'http://93.184.216.34/': blocked }, { hasWindow: true, fineAfter: 110 } ) ).problem, null );

	const back = await opening( t, pages, { hasWindow: true, leftAfter: 5 } );
	assert.match( back.problem, /asked first.*nobody opened it in the window/ );
	assert.ok( back.seconds < 6, `${ back.seconds }` );

	// A login may open an empty window for a moment

	assert.equal( ( await opening( t, { [ http ]: { why: 401, hasCode: false } }, { hasWindow: true, leftAfter: 5 } ) ).seconds, 120 );

	// Chrome uses the same word for its warnings of dangerous pages. Nobody should be asked to open those.

	for ( const address of [ 'https://game.example.com/', 'http://game.example.com:8080/' ] ) {

		const x = await opening( t, { [ address ]: blocked }, { hasWindow: true, fineAfter: 110 } );
		assert.equal( x.problem, 'this browser warns of this page, so it was not opened.' );
		assert.equal( x.seconds, 0 );

	}

} );
