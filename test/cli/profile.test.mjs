import test from 'node:test';
import assert from 'node:assert/strict';
import { busiest, fromChrome, fromFirefox, inWords } from '../../src/cli/profile.js';

// A small program: frame() calls update() and draw(). draw() calls the built-in drawArrays() through a function of the recorder, which stands in for it.
// The browsers look every millisecond. The clock of the profile is 5000 ahead of the page's clock. The program stands in the page itself. In
// Firefox the recorder seems to do so as well, only its number at the end is another one.

const main = 'http://game/', clock = [ 300, 320 ];
const program = ( ...parts ) => [ ...parts, [ 'idle', 300 - parts.reduce( ( sum, x ) => sum + x[ 1 ], 0 ) ], [ 'clock', 5 ], [ 'now', 15 ], [ 'idle', 1 ] ];

/** The same program in the words of both browsers. */
const inChrome = ( ...parts ) => {

	// Script 7 is the game, 8 the recorder. Chrome does not name the file of a function that it has built into its caller, as with number 14.

	const files = { 7: main, 8: 'stutterscope' };
	const node = ( id, functionName, children, line = - 1, scriptId = line < 0 ? '0' : '7', url = files[ scriptId ] ?? '' ) => ( { id, callFrame: { functionName, scriptId, url, lineNumber: line, columnNumber: line < 0 ? - 1 : 4 }, children } );
	const nodes = [ node( 1, '(root)', [ 2, 7, 8, 9, 10, 12 ] ), node( 2, 'frame', [ 3, 4 ], 0 ), node( 3, 'update', undefined, 9 ), node( 4, 'draw', [ 5, 14 ], 19 ), node( 5, '', [ 6 ], 99, '8' ), node( 6, 'drawArrays' ),
		node( 7, '(garbage collector)' ), node( 8, '(idle)' ), node( 9, '(program)' ), node( 10, 'stutterscopeClock', [ 11 ], 3, '8' ), node( 11, 'now' ), node( 12, 'onmessage', [ 13 ], 99, '8' ), node( 13, 'getSyncParameter' ), node( 14, '', undefined, 99, '8', '' ) ];
	const ids = { frame: 2, update: 3, draw: 4, recorder: 5, native: 6, gc: 7, idle: 8, browser: 9, clock: 10, now: 11, check: 13, inside: 14 };
	const samples = program( ...parts ).flatMap( ( [ name, ms ] ) => Array( ms ).fill( ids[ name ] ) );
	return fromChrome( { nodes, startTime: 5e6 - 1000, samples, timeDeltas: samples.map( () => 1000 ) } );

};

const inFirefox = ( ...parts ) => {

	const stringTable = [ '(root)', `frame (${ main }:1:5)[9]`, `update (${ main }:10:5)[9]`, `draw (${ main }:20:5)[9]`, `apply (${ main }:100:5)[8]`, 'WebGL2RenderingContext.drawArrays', 'Minor GC', 'PollWrapper', 'RefreshDriver tick', `stutterscopeClock (${ main }:4:5)[8]`,
		'Performance.now', `${ main }:200:1[8]`, 'WebGL2RenderingContext.getSyncParameter', '0x7013837bb79d' ];
	const category = [ 1, 2, 2, 2, 2, 3, 4, 0, 1, 2, 3, 2, 3, null ];
	const stacks = [ [ null, 0 ], [ 0, 1 ], [ 1, 2 ], [ 1, 3 ], [ 3, 4 ], [ 4, 5 ], [ 2, 6 ], [ 0, 7 ], [ 0, 8 ], [ 0, 9 ], [ 9, 10 ], [ 0, 11 ], [ 11, 12 ], [ 2, 13 ], [ 7, 13 ] ];
	const ids = { frame: 1, update: 13, draw: 3, recorder: 4, native: 5, gc: 6, idle: 14, browser: 8, clock: 9, now: 10, check: 12, inside: 4 }; // machine code inside update() and in the idle time
	const thread = { stringTable, stackTable: { schema: { prefix: 0, frame: 1 }, data: stacks }, frameTable: { schema: { location: 0, category: 6 }, data: stringTable.map( ( x, i ) => [ i, false, 0, null, null, null, category[ i ] ] ) },
		samples: { schema: { stack: 0, time: 1 }, data: program( ...parts ).flatMap( ( [ name, ms ] ) => Array( ms ).fill( ids[ name ] ) ).map( ( id, i ) => [ id, 5000 + i ] ) } };
	thread.samples.data.push( [ null, 9999 ] );
	return fromFirefox( { meta: { categories: [ 'Idle', 'Other', 'JavaScript', 'DOM', 'GC / CC' ].map( ( name ) => ( { name } ) ) }, processes: [ { threads: [ { stringTable: [ 'something else' ] } ] }, { threads: [ thread ] } ] } );

};

const near = ( a, b ) => assert.ok( Math.abs( a - b ) < 0.03, `${ a } instead of ${ b }` );

for ( const [ browser, record, native ] of [ [ 'Chrome', inChrome, 'drawArrays' ], [ 'Firefox', inFirefox, 'WebGL2RenderingContext.drawArrays' ] ] ) {

	test( `${ browser }: the functions of the slow frames, the longest first`, () => {

		// The first frame lasts from 0 to 60, the second one from 60 to 100

		const profile = record( [ 'update', 30 ], [ 'draw', 2 ], [ 'native', 8 ], [ 'recorder', 1 ], [ 'inside', 3 ], [ 'gc', 8 ], [ 'check', 2 ], [ 'idle', 6 ], [ 'frame', 40 ] );
		const list = busiest( profile, clock, [ [ 0, 60 ] ] );

		assert.deepEqual( list.map( ( x ) => x.name ), [ 'update', 'draw', 'garbage collection' ], 'neither what is idle, nor the checks of this tool, nor the next frame' );
		near( list[ 0 ].share, 30 / 60 );
		near( list[ 1 ].share, 14 / 60 );
		near( list[ 2 ].share, 8 / 60 );
		assert.deepEqual( list.map( ( x ) => x.mostly ), [ null, native, null ] );
		assert.deepEqual( list.map( ( x ) => [ x.file, x.line, x.column ] ), [ [ main, 10, 5 ], [ main, 20, 5 ], [ '', 0, 0 ] ] );
		near( busiest( profile, clock, [ [ 60, 40 ] ] )[ 0 ].share, 1 );

	} );

	test( `${ browser }: frames with gaps between them, looks in a wrong order, and the browser itself`, () => {

		const profile = record( [ 'update', 20 ], [ 'draw', 20 ], [ 'browser', 60 ] );
		[ profile.looks[ 3 ], profile.looks[ 90 ] ] = [ profile.looks[ 90 ], profile.looks[ 3 ] ];
		const list = busiest( profile, clock, [ [ 0, 10 ], [ 30, 20 ] ] );
		assert.deepEqual( list.map( ( x ) => x.name ).sort(), [ 'draw', 'the browser itself', 'update' ] );
		for ( const x of list ) assert.ok( Math.abs( x.ms - 10 ) <= 1, `${ x.name }: ${ x.ms } ms` );

	} );

}

test( 'the profile of another page', () => {

	const { calls, looks } = inChrome( [ 'update', 100 ] );
	assert.equal( busiest( { calls: calls.map( ( x ) => ( { ...x, name: 'other' } ) ), looks }, clock, [ [ 0, 60 ] ] ), null );
	assert.equal( busiest( fromFirefox( { meta: { categories: [] }, processes: [ { threads: [ { stringTable: [] } ] } ] } ), clock, [ [ 0, 60 ] ] ), null );

} );

test( 'nobody looked during these frames', () => {

	const profile = inChrome( [ 'update', 100 ] );
	for ( const frames of [ [ [ - 500, 400 ] ], [ [ - 60, 100 ] ], [] ] ) assert.equal( busiest( profile, clock, frames ), null );
	assert.equal( busiest( profile, clock, [ [ - 40, 100 ] ] )[ 0 ].name, 'update', 'more than half of the time is known' );
	assert.deepEqual( busiest( inChrome( [ 'idle', 100 ] ), clock, [ [ 0, 60 ] ] ), [], 'the page did nothing, and that is known' );

} );

test( 'the list in words', () => {

	const call = ( name, share, place = {} ) => ( { name, file: 'http://game/js/main.js?v=1', line: 10, column: 5, mostly: null, share, ...place } ), words = ( ...list ) => inWords( list, 'the slow frames' );

	assert.equal( words( call( 'update', 0.5 ), call( 'draw', 0.031, { mostly: 'drawArrays' } ), call( 'garbage collection', 0.03, { file: '' } ), call( 'small', 0.02 ) ),
		'These functions took the most time in the slow frames:\n 50%  update  main.js:10:5\n  3%  draw  main.js:10:5, mostly in drawArrays\n  3%  garbage collection' );
	assert.equal( words( ...Array( 30 ).fill( call( 'one of many', 0.02 ) ) ).split( '\n' ).length, 9, 'many small ones: the first eight' );
	assert.match( words( call( 'inline', 1, { file: 'http://game/' } ) ), /100%  inline  http:\/\/game\/:10:5$/ );
	assert.match( words( call( 'a', 1, { line: 1, column: 7000 } ) ), /\nIf these names tell you nothing/ );
	assert.match( words(), /^The page itself did almost nothing in the slow frames/ );
	assert.match( words( call( 'the browser itself', 0.004, { file: '' } ) ), /^The page itself did almost nothing in the slow frames/ );
	assert.equal( inWords( null, 'the slow frames' ), '' );

} );

test( 'a function in WebAssembly has the same name and place in both browsers', () => {

	const [ chrome ] = fromChrome( { nodes: [ { id: 1, callFrame: { functionName: 'Physics::FindPaths(int)', scriptId: '9', url: 'http://game/game.wasm', lineNumber: 0, columnNumber: 36 } } ], startTime: 0, samples: [], timeDeltas: [] } ).calls;
	const [ firefox ] = fromFirefox( { meta: { categories: [] }, processes: [ { threads: [ { stringTable: [ 'Physics::FindPaths(int) (http://game/game.wasm:36)', 'stutterscopeClock' ], stackTable: { schema: { prefix: 0, frame: 1 }, data: [ [ null, 0 ] ] },
		frameTable: { schema: { location: 0, category: 1 }, data: [ [ 0, 0 ] ] }, samples: { schema: { stack: 0, time: 1 }, data: [] } } ] } ] } ).calls;
	assert.deepEqual( firefox, { name: 'Physics::FindPaths(int)', file: 'http://game/game.wasm', line: 1, column: 37, parent: - 1, kind: 'page' } );
	assert.deepEqual( chrome, firefox );

} );
