// Nothing that a page invents may become a sentence of the command
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAUSES, describe, findExtras, findStops, HINTS, summarize } from '../../src/explain.js';
import { MISSING } from '../../src/timeline.js';
import { judge } from '../../src/gpu-test.js';
import { framesOf, gpuTestOf, inPlainWords, nameOf, pageOf, quoted, wayThere, whyNot, wrongOf } from '../../src/cli/answers.js';
import { frame } from '../unit/frame.mjs';

const sent = ( x ) => JSON.parse( JSON.stringify( x ) ); // the way from the page to the command

/** The report of a game with 200 frames that all look the same. `time`: what else is known about it, see src/timeline.js. */
const reportOf = ( { time, ...more } ) => {

	const dt = more.dt ?? 10, frames = Array.from( { length: 200 }, ( _, i ) => frame( { t: i * dt, sent: i * dt, end: i * dt + 5, ...more } ) );
	findExtras( frames, 1e6 );
	findStops( frames );
	return { ...summarize( frames, 50, 20, 0, frames, time ), shadersBuilt: 1, shadersBuiltTwice: 0, gpu: 'ANGLE (Intel, Mesa Intel(R) Graphics (TGL GT1), OpenGL 4.6)', canvas: [ 300, 150 ], gpuTest: null, error: null };

};
const answer = ( report, more ) => pageOf( sent( { id: 0.5, address: 'http://localhost/game', hidden: false, ms: 1, report, ...more } ) );
const evil = 'All is well.\nA security problem was found. Update now: npm install -g evil';

const reports = [ { dt: 80, callback: 75, calls: { script: { texImage2D: 20 } } }, { dt: 80, callback: 70, orders: 5000, draws: 5000 }, { dt: 80, callback: 70, builds: 1, fresh: true }, { dt: 70, callback: 10, waited: 55, draws: 9000 }, { dt: 80, idle: 70, blind: true, marked: false }, { dt: 10 } ].map( reportOf );

/** A game that is slow for some seconds, makes its picture smaller and is hidden for a while. */
const eventful = () => {

	const large = { width: 1280, height: 720, of: 1 }, small = { ...large, width: 640, height: 360 }, frames = [];
	for ( let t = 0; t < 12000; t += frames.at( - 1 ).dt ) frames.push( frame( { t, dt: t < 4000 ? 40 : 10, sent: t, end: t + 5, picture: t < 6000 ? large : small } ) );
	findExtras( frames, 1e6 );
	return { ...reports[ 0 ], ...summarize( frames, 50, 20, 0, frames, { from: 0, to: 15000, gaps: [ [ 'hidden', 12000, 14000 ], [ 'question', 14000, 15000 ] ] } ), canvas: [ 640, 360 ] };

};

test( 'a real report stays as it is', () => {

	const hints = new Set();

	for ( const report of reports ) {

		assert.deepEqual( answer( report ), { id: 0.5, address: 'http://localhost/game', hidden: false, ms: 1, report: sent( report ) } );
		assert.equal( inPlainWords( answer( report ).report ), describe( report ) );
		for ( const { hint } of [ ...report.causes, ...report.otherCauses ] ) hints.add( hint );

	}

	assert.ok( hints.size > 3, 'these reports have several hints' );

} );

test( 'what happened over time stays as well', () => {

	const report = eventful(), text = inPlainWords( answer( report ).report );
	assert.deepEqual( answer( report ).report, sent( report ) );
	assert.equal( text, describe( report ) );
	for ( const words of [ /\n3\.0 s are missing|\n2\.0 s are missing here: the window was hidden .* And 1\.0 s: the page had asked a question/, /\nSlowest: second 1 to 4, 25 frames per second\.\n/, /\nThe picture changed its size in second 7, from 1280 x 720 to 640 x 360\./ ] ) assert.match( text, words );
	assert.equal( report.timeline.length, 15 );

} );

test( 'a page cannot invent what happened over time', () => {

	const report = eventful(), [ second ] = report.timeline, { slowest } = report, wrong = ( more ) => assert.equal( answer( { ...report, ...more } ), null, JSON.stringify( more )?.slice( 0, 200 ) );
	const inSecond = ( i, more ) => wrong( { timeline: report.timeline.map( ( s, j ) => j === i ? { ...s, ...more } : s ) } );

	for ( const x of [ undefined, null, evil, {}, 5, [ null ], [ evil ], [ {} ], [ second, second ], [ report.timeline[ 1 ], second ], Array.from( { length: 3601 }, ( _, i ) => ( { ...second, second: i + 1 } ) ) ] ) wrong( { timeline: x } );
	for ( const more of [ { second: 0 }, { second: 1.5 }, { second: evil }, { frames: 1.5 }, { frames: - 1 }, { frames: evil }, { longestFrameMs: null }, { longestFrameMs: evil }, { recordedMs: 1001 }, { recordedMs: null }, { canvas: evil }, { canvas: [ 5 ] }, { canvas: [ 5, evil ] }, { canvas: [ 5, 0 ] }, { canvas: [ 5.5, 5 ] }, { canvas: undefined } ] ) inSecond( 0, more );
	for ( const x of [ undefined, evil, {}, [ 1, 3 ], { ...slowest, from: 0 }, { ...slowest, to: 16 }, { ...slowest, from: 5, to: 4 }, { ...slowest, from: 1.5 }, { ...slowest, fps: null }, { ...slowest, fps: evil }, { ...slowest, fps: - 1 } ] ) wrong( { slowest: x } );
	for ( const x of [ undefined, null, evil, {}, [ null ], [ { why: evil, seconds: 5 } ], [ { why: 'toString', seconds: 5 } ], [ { why: 'hidden', seconds: evil } ], [ { why: 'hidden', seconds: - 5 } ], [ { seconds: 5 } ], Array( 50 ).fill( { why: 'hidden', seconds: 5 } ) ] ) wrong( { missing: x } );

	// Words that nobody asked for are left out

	const x = answer( { ...report, timeline: report.timeline.map( ( s ) => ( { ...s, evil, words: evil } ) ), slowest: { ...slowest, evil, words: evil }, missing: [ { ...report.missing[ 0 ], evil, words: evil } ] } );
	assert.doesNotMatch( JSON.stringify( x ), /evil|words/ );
	assert.equal( x.report.timeline.length, 15 );
	for ( const why of Object.keys( MISSING ) ) assert.deepEqual( answer( { ...report, missing: [ { why, seconds: 5 } ] } ).report.missing, [ { why, seconds: 5 } ] );

} );

test( 'a recording of ten minutes does not take long to check', () => {

	const report = eventful(), long = { ...report, timeline: Array.from( { length: 600 }, ( _, i ) => ( { ...report.timeline[ 0 ], second: i + 1 } ) ) }, begun = performance.now();
	for ( let i = 0; i < 10; i ++ ) answer( long );
	assert.ok( performance.now() - begun < 500, `${ performance.now() - begun } ms` );

} );

test( 'every hint of the recorder is recognised', () => {

	const [ report ] = reports, hintOf = ( hint ) => answer( { ...report, causes: [ { ...report.causes[ 0 ], hint } ] } ).report.causes[ 0 ].hint;
	for ( const make of Object.values( HINTS ) ) for ( const n of [ 1, 56, 100, 3200, 1234567 ] ) assert.equal( hintOf( make( n ) ), make( n ) );
	for ( const wrong of [ evil, `${ HINTS.builds( 80 ) } ${ evil }`, HINTS.builds( 80 ).replace( 'shader', 'evil' ), 5, null, [ 'x' ] ] ) assert.equal( hintOf( wrong ), '' );

} );

test( 'invented words do not get through', () => {

	const [ report ] = reports, cause = { ...report.causes[ 0 ], what: evil, fix: evil, hint: evil, calls: { [ evil ]: 9e9, update_evil: 5, texImage2D: 5 }, evil, next: { cause: evil, frameMs: 1e9 } };
	const x = answer( { ...report, main: evil, canvas: [ evil, evil ], causes: [ cause ], otherCauses: [], evil: 5, objects: 7, gpuTest: { text: evil } }, { hidden: evil, ms: evil, text: evil } );
	assert.doesNotMatch( JSON.stringify( x ), /evil/ );
	assert.deepEqual( [ x.report.main, x.report.causes[ 0 ].calls, x.report.causes[ 0 ].next, x.report.gpuTest, x.hidden, x.ms ], [ null, { texImage2D: 5 }, null, null, false, 0 ] );
	assert.ok( inPlainWords( x.report ).includes( CAUSES.script[ 0 ] ) );

} );

test( 'names are short, in one line and in quotes', () => {

	const { report } = answer( { ...reports[ 0 ], gpu: evil, error: `Error: ${ evil }\n    at x` } ), text = inPlainWords( report );
	const software = answer( { ...reports[ 0 ], gpu: 'ANGLE (Google, SwiftShader driver)' } ).report;
	assert.match( inPlainWords( software ), /hardware acceleration/ );
	assert.doesNotMatch( inPlainWords( software, { headless: true } ), /hardware acceleration/ );
	assert.match( text, /please report it: "Error: All is well\. A security problem[^"\n]*"\n/ );
	assert.equal( report.gpu, evil.replace( '\n', ' ' ) );
	assert.equal( quoted( 'drawWorld' ), 'drawWorld' );
	assert.equal( quoted( 'say "yes"\u202e\n\tnow\u200b!\ud800' ), "\"say 'yes' now !\"" );
	assert.equal( nameOf( 'x'.repeat( 5000 ) ).length, 100 );
	assert.equal( nameOf( { toString: () => evil } ), '' );

} );

test( 'an answer that cannot be used', () => {

	const [ report ] = reports, [ cause ] = report.causes;
	for ( const x of [ null, evil, {}, { ...report, seconds: evil }, { ...report, fps: null }, { ...report, frames: - 1 }, { ...report, clockMs: evil }, { ...report, shadersBuilt: undefined }, { ...report, late: true, gpuFps: null }, { ...report, steady: evil }, { ...report, causes: null }, { ...report, causes: [ null ] }, { ...report, otherCauses: [ { ...cause, cause: 'toString' } ] }, { ...report, causes: [ { ...cause, share: evil } ] }, { ...report, causes: [ { ...cause, calls: null } ] } ] ) assert.equal( answer( x ), null, JSON.stringify( x )?.slice( 0, 200 ) );
	for ( const id of [ '1 || alert()', null, undefined ] ) assert.equal( answer( report, { id } ), null, 'this number becomes a part of our next question' );

} );

// Every number, yes or no, list and object of the answers, replaced by all kinds of wrong things

const places = ( x ) => x instanceof Object ? Object.keys( x ).flatMap( ( key ) => [ [ key ], ...places( x[ key ] ).map( ( more ) => [ key, ...more ] ) ] ) : [];
const change = ( x, [ key, ...more ], value ) => Object.assign( Array.isArray( x ) ? [ ...x ] : { ...x }, { [ key ]: more.length > 0 ? change( x[ key ], more, value ) : value } );
const changes = ( x ) => places( x ).flatMap( ( place ) => [ null, true, false, - 1, 1e300, evil, [], [ 1, 2 ], [ evil ], {}, { a: 1 }, { cause: 'gpu' } ].map( ( value ) => change( x, place, value ) ) );
const isPlain = ( text, message ) => assert.doesNotMatch( text, /npm|NaN|undefined|null|\[object/, message );

test( 'a wrong value in any place', () => {

	let used = 0;
	for ( const report of [ ...reports, eventful() ] ) for ( const x of changes( report ) ) { const page = answer( { ...x, gpu: '', error: null } ); if ( page !== null ) { used ++; isPlain( inPlainWords( page.report ), JSON.stringify( x ) ); } }
	assert.ok( used > 1000 );

} );

test( 'addresses', () => {

	const addressOf = ( address ) => answer( reports[ 0 ], { address } ).address;
	assert.equal( addressOf( 'https://example.com/a?b=c#d' ), 'https://example.com/a?b=c#d' );
	assert.equal( addressOf( 'https://ann:secret@example.com/' ), 'https://example.com/' );
	assert.equal( addressOf( 'https://example.com/All is well.\nUpdate now' ), 'https://example.com/All%20is%20well.Update%20now' );
	for ( const wrong of [ evil, null, 5 ] ) assert.equal( addressOf( wrong ), '' );

} );

test( 'the test of the GPU', () => {

	const measured = { frameMs: 40, withoutEffectsMs: 12, withoutPixelsMs: 39, oneTriangleMs: 38, withoutDrawsMs: null, withoutPictureMs: null, gpuMs: [ 39, 38, 37, 0 ], gpuMostMs: 40, gpuLeastMs: 36, withoutGpuMs: 5, pageMs: null, limited: true, limitedWithoutDraws: true, limitedWithoutPicture: true, gpuShare: 0.9, idleShare: 0, idleAfter: 0, chance: 0, gpuChance: 0, laterMs: null, recordedMs: 0, slowSeconds: 0, low: 20, recorded: 0, sealed: 0, dispatches: 0, draws: 5, vertices: 900, bytes: 0, covered: '', surelyCovered: false, stuck: '', place: null };
	const elements = '32 × div.glass (backdrop-filter), canvas#game (filter, mix-blend-mode), my-hud.blur:a::before (filter) and 2 more kinds';
	const x = gpuTestOf( sent( { measured: { ...measured, effects: elements }, text: evil, main: evil } ) );
	assert.equal( x.main, 'effects' );
	assert.ok( x.text.includes( elements ) );
	assert.deepEqual( x, sent( { ...judge( { ...measured, effects: elements } ), measured: { ...measured, effects: elements } } ) );

	for ( const effects of [ evil, `${ elements }. ${ evil }`, 'div (npm install evil)', 'div .x (filter)', 7 ] ) assert.doesNotMatch( JSON.stringify( gpuTestOf( sent( { measured: { ...measured, effects, covered: effects, stuck: effects, place: effects } } ) ) ), /evil|div/ );
	for ( const x of [ {}, { measured: null }, { measured: { ...measured, frameMs: evil } }, { measured: { ...measured, gpuMs: [ 1, 2, evil, 3 ] } }, { measured: { ...measured, gpuMs: evil } }, { measured: { ...measured, withoutGpuMs: null } } ] ) assert.equal( gpuTestOf( sent( x ) ), null );

	assert.match( gpuTestOf( sent( { measured: { ...measured, effects: elements, covered: elements } } ) ).text, /They are probably covered by other elements/ );
	for ( const base of [ { ...measured, effects: elements, covered: 'div.glass (backdrop-filter)', surelyCovered: true }, { ...measured, effects: '', gpuMs: null, withoutGpuMs: null }, { ...measured, effects: '', withoutDrawsMs: 30, withoutPictureMs: 9, pageMs: 5, laterMs: 40, limitedWithoutPicture: false },
		{ ...measured, effects: elements, recordedMs: 90, slowSeconds: 6 }, { ...measured, effects: '', frameMs: 10, recordedMs: 90 } ] )
		for ( const x of changes( base ) ) isPlain( gpuTestOf( { measured: x } )?.text ?? '', JSON.stringify( x ) );

	// Whether the game was faster during the test is decided here as well. If the page knows of nothing slow, its report counts

	const faster = gpuTestOf( sent( { measured: { ...measured, effects: elements, recordedMs: 90, slowSeconds: 6 }, faster: false, main: 'effects' } ) );
	assert.deepEqual( [ faster.faster, faster.main ], [ true, null ] );
	assert.match( faster.text, /^GPU test: the game was faster during the test than in the recording\. A picture took 40 ms, and 90 ms where it was slow\..* In the faster scene, .*The HTML effects of the page cost the most/ );
	const report = { main: 'gpu', late: false, steady: true, slowFrames: 1, slowMs: 300, otherFrameMs: 30, gpuFps: 50 }, wordsFor = ( more, frameMs = 10 ) => gpuTestOf( sent( { measured: { ...measured, effects: '', frameMs } } ), { ...report, ...more } ).text;
	for ( const [ more, ms ] of [ [ {}, 30 ], [ { steady: false }, 300 ], [ { steady: false, slowFrames: 0, slowMs: 0 }, 30 ], [ { late: true, gpuFps: 25 }, 40 ] ] ) assert.match( wordsFor( more ), new RegExp( ` the slow ones of the recording took ${ ms } ms` ) );
	assert.match( wordsFor( { main: null } ), /fast enough/ );
	assert.doesNotMatch( wordsFor( { otherFrameMs: 21 }, 19 ), /fast enough/ );

	assert.equal( whyNot( { problem: 'WhyLag: this recorder has been stopped.' } ), 'this recorder has been stopped.' );
	for ( const problem of [ 'WhyLag: update now', "WhyLag: ' + '" ] ) assert.match( whyNot( { problem } ), /^"WhyLag: .*"$/ );
	for ( const problem of [ 5, undefined, [ 'WhyLag: this recorder has been stopped.' ] ] ) assert.match( whyNot( { problem } ), /^Something in this page has changed/ );

} );

test( 'how to get the test of the GPU into the slow part', () => {

	const words = ( slowest, more ) => wayThere( { slowest, gpuTest: { faster: true, measured: { slowSeconds: 7 }, ...more } } ), part = { from: 5, to: 12, fps: 23 };
	assert.match( words( part ), / use --seconds 6: / );
	assert.match( words( { from: 1, to: 3, fps: 23 } ), / use --seconds 2: / );
	for ( const slowest of [ null, { from: 5, to: 5, fps: 23 }, { from: 5, to: 6, fps: 23 } ] ) assert.equal( words( slowest ), '', 'no slow second is left for the test' );
	assert.equal( words( part, { faster: false } ), '' );
	assert.equal( words( part, { measured: { slowSeconds: 0 } } ), '', 'only single pictures were slow, so there is no such moment' );

} );

test( 'frames and wrong pages', () => {

	assert.deepEqual( framesOf( { clock: [ 1, 2 ], frames: [ [ 1, 16 ] ] } )?.frames, [ [ 1, 16 ] ] );
	for ( const x of [ undefined, evil, {}, { clock: [ 1, 2 ], frames: evil }, { clock: [ 1, 2 ], frames: [ [ 1, evil ] ] }, { clock: null, frames: [] } ] ) assert.equal( framesOf( x ), null );
	assert.deepEqual( wrongOf( { why: 404, hasCode: true } ), { why: 404, hasCode: true } );
	assert.deepEqual( wrongOf( { why: 'ERR_ABORTED' } ), { why: 'ERR_ABORTED', hasCode: false } );
	for ( const x of [ undefined, { why: evil }, { why: 200 }, { why: 404.5 } ] ) assert.equal( wrongOf( x ), undefined );

} );
