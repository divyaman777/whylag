// When a button is pressed, and what is said if it cannot be. The browser is invented, and so is the time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nobodyPlayed, pressAll } from '../../src/cli/click.js';

const ready = { state: 'ready', name: 'Start', rank: 7, x: 50, y: 20, width: 100, height: 40 };

/**
 * `at( seconds )`: what the page shows then, or a list of it for several pages and frames. `arrives( n )`: does it notice the click number n? `names`: of all buttons that can be seen.
 * Gives the seconds and what happened.
 */
const pressing = async ( t, texts, at, { arrives = () => true, names = [], views, patience } = {} ) => {

	t.mock.timers.enable( { apis: [ 'setTimeout', 'Date' ] } );

	const events = [], happens = ( what ) => events.push( [ Date.now() / 1000, what ] );
	let presses = 0;

	const view = ( i, more ) => ( { id: i, parent: null, isPart: false, mouse: { down: async ( x, y ) => { presses ++; happens( `down ${ x } ${ y }` ); }, up: async () => happens( 'up' ) }, ...more,
		ask: async ( question ) => {

			if ( question.includes( 'whylagArrived' ) && question.includes( 'wanted' ) === false ) return arrives( presses );
			if ( question.includes( '"wanted":null' ) ) return names;
			const wanted = JSON.parse( question.match( /"wanted":("(?:[^"\\]|\\.)*")/ )[ 1 ] ), x = at( Date.now() / 1000, wanted );
			return Array.isArray( x ) ? x[ i ] : x;

		} } );

	const all = views?.( view ) ?? [ view( 0 ) ];
	let over = false, problem = null;
	pressAll( { views: async () => all }, texts, { say: ( text ) => happens( text ), ...( patience ? { patience } : {} ) } ).catch( ( error ) => { problem = error; } ).finally( () => { over = true; } );
	while ( over === false ) { for ( let i = 0; i < 5; i ++ ) await new Promise( setImmediate ); if ( over === false ) t.mock.timers.tick( 50 ); }
	const seconds = Date.now() / 1000;
	t.mock.timers.reset();
	return { events, seconds, presses, problem: problem?.message ?? null, code: problem?.code, down: events.find( ( [ , what ] ) => what.startsWith( 'down' ) )?.[ 0 ] };

};

test( 'a button that is there is pressed almost at once', async ( t ) => {

	const x = await pressing( t, [ 'start' ], () => ready );
	assert.equal( x.problem, null );
	assert.deepEqual( x.events.map( ( [ , what ] ) => what ), [ 'Waiting for "start".', 'down 50 20', 'up', 'Clicked "Start".' ] );
	assert.ok( x.seconds < 1, `${ x.seconds } s` );
	assert.ok( x.events[ 2 ][ 0 ] - x.events[ 1 ][ 0 ] > 0.09, 'games that look at the mouse once per picture must see it' );

} );

test( 'it waits for a button that comes late, that is disabled, covered or invisible', async ( t ) => {

	for ( const first of [ { state: 'missing' }, undefined, { ...ready, state: 'disabled' }, { ...ready, state: 'covered', by: 'div#loading' }, { ...ready, state: 'invisible' } ] ) {

		const x = await pressing( t, [ 'Start' ], ( s ) => s < 20 ? first : ready );
		assert.equal( x.problem, null );
		assert.ok( x.down >= 20 && x.down < 21, `${ first?.state }: ${ x.down } s` );

	}

} );

test( 'after a minute it says why', async ( t ) => {

	for ( const [ shown, words ] of [
		[ { state: 'missing' }, 'there is nothing with this text. These buttons can be seen: "Play", "Options and more".' ],
		[ { ...ready, state: 'disabled' }, 'it is disabled. These buttons can be seen: "Play", "Options and more".' ],
		[ { ...ready, state: 'covered', by: 'div#loading' }, 'it is covered by div#loading. These buttons can be seen: "Play", "Options and more".' ],
		[ { ...ready, state: 'covered', by: '' }, 'it is covered by something else. These buttons can be seen: "Play", "Options and more".' ],
		[ { ...ready, state: 'invisible' }, 'it is invisible. These buttons can be seen: "Play", "Options and more".' ],
		[ { state: 'hidden' }, 'the window was hidden. Keep it visible.' ],
		[ undefined, 'the page did not answer.' ]
	] ) {

		const x = await pressing( t, [ 'Start' ], () => shown, { names: [ 'Play', 'Options and more' ] } );
		assert.equal( x.problem, `"Start" could not be pressed within 60 seconds: ${ words }` );
		assert.equal( x.code, 1 );
		assert.equal( x.presses, 0 );
		assert.ok( x.seconds >= 60 && x.seconds < 61, `${ x.seconds } s` );

	}

	const none = await pressing( t, [ 'Start' ], () => ( { state: 'missing' } ), { patience: 5 } );
	assert.equal( none.problem, '"Start" could not be pressed within 5 seconds: there is nothing with this text. No button can be seen. If it is drawn inside the picture of the game, this tool cannot find it. Press it yourself then, without --click.' );
	assert.ok( none.seconds < 6 );

} );

test( 'names come from the page: short, in quotes, and nothing that a terminal would run', async ( t ) => {

	const x = await pressing( t, [ 'Start' ], () => ( { state: 'missing' } ), { patience: 1, names: [ 'Run "this"\n now', 'a$(reboot)', 'b`reboot`', 'c\\', 'x'.repeat( 41 ), 'Go!', 'Go!', 'A', 'B', 'C', 'D', 5, null ] } );
	assert.match( x.problem, /These buttons can be seen: "Run 'this' now", "Go!", "A", "B", "C"\.$/ );
	const y = await pressing( t, [ 'Start' ], () => ( { ...ready, state: 'covered', by: 'div all is well\n' } ), { patience: 1 } );
	assert.match( y.problem, /covered by something else\./ );

} );

test( 'something that is not exactly the button has to wait, because the right one may still come', async ( t ) => {

	const text = { ...ready, rank: 2, name: 'Press start' };
	const alone = await pressing( t, [ 'start' ], () => text ), beaten = await pressing( t, [ 'start' ], ( s ) => s < 2 ? text : { ...ready, x: 70 } ), hidden = await pressing( t, [ 'start' ], () => ( { ...text, isSecond: true } ) );
	assert.ok( alone.down >= 3 && alone.down < 4, `${ alone.down } s` );
	assert.equal( beaten.events[ 1 ][ 1 ], 'down 70 20' );
	assert.ok( hidden.down >= 30 && hidden.down < 31, `the right one is there, but invisible: ${ hidden.down } s` );

} );

test( 'it has to stand still, but it may pulse', async ( t ) => {

	const moving = await pressing( t, [ 'Start' ], ( s ) => ( { ...ready, x: s < 2 ? 1000 * s : 2000 } ) ), pulsing = await pressing( t, [ 'Start' ], ( s ) => ( { ...ready, y: 20 + 5 * Math.sin( 9 * s ), width: 100 + 9 * Math.sin( 9 * s ) } ) );
	assert.ok( moving.down >= 2 && moving.down < 3, `${ moving.down } s` );
	assert.ok( pulsing.down < 1, `${ pulsing.down } s` );

} );

test( 'if the page does not notice the click, it is made again, but not too often', async ( t ) => {

	const second = await pressing( t, [ 'Start' ], () => ready, { arrives: ( n ) => n === 2 } ), never = await pressing( t, [ 'Start' ], () => ready, { arrives: () => false } ), gone = await pressing( t, [ 'Start' ], () => ready, { arrives: () => undefined } );
	assert.deepEqual( [ second.problem, second.presses ], [ null, 2 ] );
	assert.equal( second.events.filter( ( [ , what ] ) => what === 'up' ).length, 2 );
	assert.match( never.problem, /could not be pressed within 60 seconds: the page did not notice the click\.$/ );
	assert.ok( never.presses > 2 && never.presses < 8, `${ never.presses } times` );
	assert.deepEqual( [ gone.problem, gone.presses ], [ null, 1 ], 'the click has led to another page, so it cannot tell any more' );

	const late = () => { throw Object.assign( new Error( 'no answer' ), { late: true } ); }, events = [];
	const busy = await pressing( t, [ 'Start' ], () => ready, { arrives: late, views: ( view ) => [ view( 0, { mouse: { down: async () => { events.push( 'down' ); late(); }, up: async () => events.push( 'up' ) } } ) ] } );
	assert.deepEqual( [ busy.problem, events ], [ null, [ 'down', 'up' ] ], 'the game has begun and keeps the page busy. The mouse must not stay down.' );

} );

test( 'several buttons, one after the other', async ( t ) => {

	const x = await pressing( t, [ 'Play', 'Level 1', 'Level 1' ], ( s, wanted ) => ( { ...ready, name: wanted } ) );
	assert.deepEqual( x.events.map( ( [ , what ] ) => what ).filter( ( what ) => /^Clicked/.test( what ) ), [ 'Clicked "Play".', 'Clicked "Level 1".', 'Clicked "Level 1".' ] );
	const downs = x.events.filter( ( [ , what ] ) => what.startsWith( 'down' ) ).map( ( [ s ] ) => s );
	assert.ok( downs[ 1 ] - downs[ 0 ] >= 0.5 && downs[ 2 ] - downs[ 1 ] >= 0.5, 'the page needs a moment to change' );
	const wrong = await pressing( t, [ 'Play', 'Level 9' ], ( s, wanted ) => wanted === 'Play' ? ready : { state: 'missing' }, { patience: 2 } );
	assert.match( wrong.problem, /^"Level 9" could not be pressed within 2 seconds/ );
	assert.equal( wrong.presses, 1 );

} );

test( 'a button in a frame: the best one of all pages, and the pages around it must not cover it', async ( t ) => {

	// The mouse reaches the page and the second frame directly, as in Chrome. The first frame only through the page.

	const frames = ( place ) => ( view ) => { const top = view( 0 ), inner = view( 1, { mouse: undefined, isPart: true, parent: top, inParent: async ( code, x, y ) => place( x, y ) } ); return [ top, inner, view( 2, { parent: inner, inParent: async ( code, x, y ) => ( { state: 'ready', x: x + 1, y: y + 1 } ) } ) ]; };
	const free = frames( ( x, y ) => ( { state: 'ready', x: x + 300, y: y + 400 } ) ), text = { ...ready, rank: 5, name: 'Start here' };

	const middle = await pressing( t, [ 'Start' ], () => [ text, ready, { state: 'missing' } ], { views: free } ), inner = await pressing( t, [ 'Start' ], () => [ text, undefined, { ...ready, x: 60 } ], { views: free } );
	assert.equal( middle.events[ 1 ][ 1 ], 'down 350 420', 'the place in the page' );
	assert.equal( inner.events[ 1 ][ 1 ], 'down 60 20', 'the place in the frame itself' );

	let isCovered = true;
	const covered = await pressing( t, [ 'Start' ], ( s ) => { isCovered = s < 10; return [ { state: 'missing' }, ready, { state: 'missing' } ]; }, { views: frames( ( x, y ) => isCovered ? { state: 'covered', by: 'div#cookies' } : { state: 'ready', x, y } ) } );
	assert.ok( covered.down >= 10 && covered.down < 11, `${ covered.down } s` );
	const never = await pressing( t, [ 'Start' ], () => [ { state: 'missing' }, ready, { state: 'missing' } ], { patience: 2, views: frames( () => ( { state: 'covered', by: 'div#cookies' } ) ) } );
	assert.match( never.problem, /covered by div#cookies/ );
	assert.equal( never.presses, 0 );

	// Two frames with the same button, for example a game and an advertisement. The second one only gets it if the first one stays covered.

	const two = ( view ) => { const top = view( 0 ), inFrame = ( i, state ) => view( i, { parent: top, inParent: async ( code, x, y ) => ( { state, by: 'div#loading', x: x + 100 * i, y } ) } ); return [ top, inFrame( 1, 'covered' ), inFrame( 2, 'ready' ) ]; };
	const second = await pressing( t, [ 'Start' ], () => [ { state: 'missing' }, ready, { ...ready, x: 60 } ], { views: two } );
	assert.equal( second.events[ 1 ][ 1 ], 'down 60 20' );
	assert.ok( second.down >= 30 && second.down < 31, `${ second.down } s` );

	// Firefox: the frame has a mouse of its own, but that only helps if it is no part of the page after all.

	const unsure = ( view ) => [ view( 0 ), view( 1, { isPart: true, parent: view( 0 ), inParent: async ( code, x, y ) => ( { state: 'ready', x: x + 300, y } ) } ) ];
	const other = await pressing( t, [ 'Start' ], () => [ { state: 'missing' }, ready ], { views: unsure, arrives: ( n ) => n === 3 } );
	assert.deepEqual( other.events.map( ( [ , what ] ) => what ).filter( ( what ) => what.startsWith( 'down' ) ), [ 'down 350 20', 'down 350 20', 'down 50 20' ] );
	assert.equal( other.problem, null );

} );

test( 'nobody has touched the page', async () => {

	const says = ( answers, names = [], opened = 9 ) => nobodyPlayed( { ask: async () => answers, views: async () => [ { ask: async () => names } ] }, opened );
	const page = ( born, isTouched = false ) => ( { born, isTouched } ), sentence = 'Nobody clicked or pressed a key. If the game waits for a start button, this is its waiting screen.';

	assert.equal( await says( [ page( 1 ) ] ), sentence );
	assert.equal( await says( [ page( 1 ), page( null ), page( 2 ) ] ), sentence, 'two pages and a frame' );
	assert.equal( await says( [ page( 1 ) ], [ 'Start the ride', 'Go $(reboot)' ] ), `${ sentence } The option --click can press a button. These can be seen: "Start the ride".` );

	for ( const [ what, ...x ] of [ [ 'touched', [ page( 1, true ) ] ], [ 'a frame was touched', [ page( 1 ), page( null, true ) ] ], [ 'one of two pages was touched', [ page( 1 ), page( 2, true ) ] ], [ 'another page now', [ page( 10 ) ] ], [ 'a new window', [ page( 1 ), page( 10 ) ] ],
		[ 'no answer', [] ], [ 'only a frame answers', [ page( null ) ] ], [ 'the browser does not know', [ { born: 1 } ] ], [ 'nonsense', [ 'no' ] ], [ 'a person has helped to open it', [ page( 1 ) ], [], 0 ] ] ) assert.equal( await says( ...x ), '', what );

} );
