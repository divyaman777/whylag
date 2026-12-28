// Which part of the recording a page has missed, because it was not there all the time
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchLives } from '../../src/cli/lives.js';

const GAME = 'http://localhost/game';

/** What the recorder in a page says: it runs since `ms`, and has not counted `lost` of them. `missing`: how much of this it can explain. */
const pageOf = ( id, ms, { address = GAME, lost = 0, missing = 0 } = {} ) => {

	const timeline = Array.from( { length: Math.ceil( ms / 1000 ) }, ( _, i ) => ( { second: i + 1, recordedMs: Math.min( 1000, ms - 1000 * i ) } ) );
	return { id, address, report: { seconds: ( ms - lost ) / 1000, timeline, missing: missing > 0 ? [ { why: 'hidden', seconds: missing / 1000 } ] : [] } };

};

/** The command has asked at these times. `states` gives the pages that were there then. */
const notes = ( id, times, states, { isEndKnown = false, delay = 0 } = {} ) => {

	const lives = watchLives();
	for ( const t of times ) { const pages = states( 1000 * t ); lives.saw( pages, t, t + delay ); }
	return lives.whatIsLost( id, isEndKnown );

};

const looks = [ 1, 2, 3, 4.5, 6.8, 10, 15, 20, 25, 30 ];
const change = 12300; // the page changes after 12.3 s

test( 'a page that was there all the time', () => {

	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t + 400 ) ] ), '' ); // it was there before the recording began
	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t - 900 ) ] ), '', 'less than a second is not worth a word' );
	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t, { lost: Math.min( t, 8000 ), missing: Math.min( t, 8000 ) } ) ] ), '', 'the recorder says itself why something is missing' );
	assert.equal( notes( 1, [ 1 ], () => [ pageOf( 1, 1000 ) ] ), '' );

} );

test( 'a page that was loaded again', () => {

	const states = ( again ) => ( t ) => [ t < change ? pageOf( 1, t ) : pageOf( 2, t - change, { address: again } ) ];
	assert.equal( notes( 2, looks, states( GAME ) ), '12.3 of 30 s are missing, because the page was loaded again after 12.3 s. That starts a new recording.' );
	assert.equal( notes( 1, looks, states( GAME ) ), '17.7 of 30 s are missing, because the page was loaded again after 12.3 s. That starts a new recording.' );
	assert.equal( notes( 2, looks, states( GAME + '#level-2' ) ), notes( 2, looks, states( GAME ) ), 'the same page' );
	assert.equal( notes( 2, looks, states( 'http://localhost/level?2' ) ), '12.3 of 30 s are missing, because another page was opened after 12.3 s. That starts a new recording.' );
	assert.equal( notes( 2, looks, states( GAME ), { delay: 2 } ), notes( 2, looks, states( GAME ) ), 'also if other pages take long to answer' );

} );

test( 'a page that was loaded again and again', () => {

	assert.equal( notes( 2, looks, ( t ) => [ pageOf( Math.floor( t / 6000 ), t % 6000 ) ] ), '24.0 of 30 s are missing, because the page was loaded again after 12.0 s. That starts a new recording.' );

} );

test( 'a frame, a window or a worker that comes later or goes', () => {

	assert.equal( notes( 2, looks, ( t ) => [ pageOf( 1, t ), ...( t < change ? [] : [ pageOf( 2, t - change ) ] ) ] ), '12.3 of 30 s are missing, because the frame, window or worker that draws was only started after 12.3 s.' );
	assert.equal( notes( 2, looks, ( t ) => [ pageOf( 1, t ), ...( t < change ? [ pageOf( 2, t ) ] : [] ) ] ), '20.0 of 30 s are missing, because the frame, window or worker that draws was gone after about 10 s.' );

} );

test( 'nobody knows why', () => {

	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t, { lost: Math.min( t, 11900 ) } ) ] ), '11.9 of 30 s are missing, and the reason is not known.' );
	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t, { lost: 4000, missing: 1000 } ) ] ), '3.0 of 30 s are missing, and the reason is not known.' );
	assert.equal( notes( 1, looks, ( t ) => [ pageOf( 1, t < 20000 ? t : t - 11900 ) ] ), '11.9 of 30 s are missing, and the reason is not known.', 'a computer that has slept' );

} );

test( 'a page that does not answer at the end', () => {

	const states = ( t ) => t < 28000 ? [ pageOf( 1, t ) ] : [];
	assert.equal( notes( 1, looks, states, { isEndKnown: true } ), '', 'the command says that already' );
	assert.equal( notes( 1, looks, ( t ) => t < 5000 ? [] : t < 28000 ? [ pageOf( 1, t - 5000 ) ] : [], { isEndKnown: true } ), '5.0 of 30 s are missing, because the frame, window or worker that draws was only started after 5.0 s.' );

} );
