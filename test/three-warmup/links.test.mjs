// In which order nonBlockingLinks() hands shaders to the browser, and that it never makes the page wait. The browser and the clock are
// invented here, so this also shows what happens in browsers and on computers that nobody has at hand.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nonBlockingLinks } from '../../src/three-warmup.js';

const COMPLETION_STATUS_KHR = 0x91B1;

/**
 * A context that needs `ms` for every program, or `ms( name )`.
 *
 * extension: it can tell when a program is ready. sideBySide: the driver builds many programs at the same time.
 */
function invent( { extension, sideBySide = false, ms } ) {

	const native = { setTimeout, clearTimeout, now: performance.now }, timers = [];
	const state = { clock: 1, blocked: 0, longestGroup: 0, order: [] };
	let free = 0; // when the driver has nothing to do any more

	const waitFor = ( time ) => { state.blocked += Math.max( 0, time - state.clock ); state.clock = Math.max( state.clock, time ); };

	const gl = {

		LINK_STATUS: 1, SYNC_STATUS: 2, SIGNALED: 3, SYNC_GPU_COMMANDS_COMPLETE: 4,
		getExtension: ( name ) => name === 'KHR_parallel_shader_compile' && extension ? {} : null,
		isContextLost: () => false, flush() {}, deleteProgram() {}, deleteSync() {}, useProgram: ( p ) => waitFor( p.readyAt ),
		getUniformLocation: ( p ) => { waitFor( p.readyAt ); return null; }, getUniformBlockIndex: ( p ) => { waitFor( p.readyAt ); return 0; },
		fenceSync: () => ( { at: Math.max( free, state.clock ) } ), getSyncParameter: ( { at } ) => state.clock >= at ? gl.SIGNALED : 0,

		linkProgram( p ) {

			const time = typeof ms === 'function' ? ms( p.name ) : ms;
			p.readyAt = sideBySide ? state.clock + time : Math.max( free, state.clock ) + time;
			free = Math.max( free, p.readyAt );
			state.order.push( p.name );
			state.longestGroup = Math.max( state.longestGroup, free - state.clock );

		},

		getProgramParameter( p, name ) {

			if ( name === COMPLETION_STATUS_KHR ) return state.clock >= p.readyAt;
			waitFor( p.readyAt );
			return true;

		}

	};

	globalThis.setTimeout = ( callback, delay ) => { timers.push( { callback, at: state.clock + delay } ); return timers[ timers.length - 1 ]; };
	globalThis.clearTimeout = ( timer ) => { const i = timers.indexOf( timer ); if ( i !== - 1 ) timers.splice( i, 1 ); };
	performance.now = () => state.clock;

	return {

		gl, state,

		/** Lets the time pass until `isDone()`. */
		run( isDone ) {

			while ( isDone() === false ) {

				state.clock ++;
				assert( state.clock < 1e5, 'it never ends' );
				for ( const timer of timers.filter( ( { at } ) => at <= state.clock ) ) { timers.splice( timers.indexOf( timer ), 1 ); timer.callback(); }

			}

		},

		end() { Object.assign( globalThis, { setTimeout: native.setTimeout, clearTimeout: native.clearTimeout } ); performance.now = native.now; }

	};

}

/** Builds `count` programs the way three.js does: ask whether it is ready, and use it only then. */
function build( options, count ) {

	const { gl, state, run, end } = invent( options );

	try {

		assert.equal( nonBlockingLinks( gl ), true );
		assert( gl.getExtension( 'KHR_parallel_shader_compile' ), 'three.js would wait without this' );
		const programs = Array.from( { length: count }, ( _, name ) => ( { name } ) );
		for ( const program of programs ) gl.linkProgram( program );
		run( () => programs.every( ( program ) => gl.getProgramParameter( program, COMPLETION_STATUS_KHR ) ) );
		for ( const program of programs ) { assert.equal( gl.getProgramParameter( program, gl.LINK_STATUS ), true ); gl.useProgram( program ); }
		assert.deepEqual( state.order, programs.map( ( { name } ) => name ), 'every program once, in the same order' );
		return state;

	} finally { end(); }

}

for ( const extension of [ true, false ] ) {

	const name = extension ? 'with KHR_parallel_shader_compile' : 'without KHR_parallel_shader_compile';

	test( `the page never waits, ${ name }`, () => {

		for ( const ms of [ 2, 30, 70, 400 ] ) for ( const sideBySide of [ true, false ] ) {

			const { blocked, longestGroup } = build( { extension, sideBySide, ms }, 40 );
			assert.equal( blocked, 0, `${ ms } ms for a program` );
			assert( longestGroup <= Math.max( 200, ms ), `the browser stood still for ${ longestGroup } ms, ${ ms } ms for a program` );

		}

	} );

	test( `drivers that build side by side can do so, ${ name }`, () => {

		const { clock } = build( { extension, sideBySide: true, ms: 70 }, 40 );
		assert( clock < 40 * 70 / 4, `40 programs took ${ clock } ms` );

	} );

}

test( 'one quick program does not make the next group a big one', () => {

	for ( const extension of [ true, false ] ) {

		const { longestGroup } = build( { extension, ms: ( name ) => name % 5 === 4 ? 2 : 90 }, 40 );
		assert( longestGroup <= 2 * 90, `the browser stood still for ${ longestGroup } ms` );

	}

} );

test( 'shaders that are deleted at once do not make the next group a big one', () => {

	const { gl, state, run, end } = invent( { extension: true, ms: 90 } );

	try {

		nonBlockingLinks( gl );
		const deleted = { name: 'deleted' }, programs = Array.from( { length: 20 }, ( _, name ) => ( { name } ) );
		gl.linkProgram( deleted );
		run( () => state.order.length === 1 );
		gl.deleteProgram( deleted );
		const { now } = performance, { clock } = state;
		performance.now = () => clock; // some browsers round the time to 100 ms
		for ( const program of programs ) gl.linkProgram( program );
		run( () => state.order.length > 1 );
		performance.now = now;
		assert.deepEqual( state.order, [ 'deleted', 0 ] );

	} finally { end(); }

} );

test( 'a question that cannot wait gets the right answer', () => {

	const { gl, state, run, end } = invent( { extension: false, ms: 50 } );

	try {

		nonBlockingLinks( gl );
		const first = { name: 'first' }, second = { name: 'second' }, deleted = { name: 'deleted' };
		for ( const program of [ first, second, deleted ] ) gl.linkProgram( program );
		gl.deleteProgram( deleted );
		gl.useProgram( second ); // is not built yet
		assert.deepEqual( state.order, [ 'second' ] );
		assert.equal( state.blocked, 50 );
		run( () => gl.getProgramParameter( first, COMPLETION_STATUS_KHR ) );
		assert.equal( gl.getProgramParameter( second, COMPLETION_STATUS_KHR ), true );
		assert.equal( gl.getProgramParameter( deleted, COMPLETION_STATUS_KHR ), false );
		assert.deepEqual( state.order, [ 'second', 'first' ] );

	} finally { end(); }

} );

test( 'works without the functions that Safari has only since 2022', () => {

	const newer = [ [ Object, 'hasOwn' ], [ Array.prototype, 'at' ], [ Array.prototype, 'findLast' ], [ globalThis, 'structuredClone' ] ]
		.map( ( [ owner, name ] ) => [ owner, name, Object.getOwnPropertyDescriptor( owner, name ) ] );
	const { gl, state, run, end } = invent( { extension: true, ms: 10 } ), program = { name: 'a' };

	try {

		for ( const [ owner, name ] of newer ) delete owner[ name ];
		nonBlockingLinks( gl );
		gl.linkProgram( program );
		run( () => gl.getProgramParameter( program, COMPLETION_STATUS_KHR ) );

	} finally {

		for ( const [ owner, name, descriptor ] of newer ) Object.defineProperty( owner, name, descriptor );
		end();

	}

	assert.deepEqual( state.order, [ 'a' ] );

} );

test( 'WebGL 1 without the extension: nothing is changed', () => {

	const { gl, end } = invent( { extension: false, ms: 50 } );

	try {

		delete gl.fenceSync;
		const before = { ...gl };
		assert.equal( nonBlockingLinks( gl ), false );
		assert.deepEqual( gl, before );

	} finally { end(); }

} );
