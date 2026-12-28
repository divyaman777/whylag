#!/usr/bin/env node
// Stands in for a browser that makes mistakes. The variable FAKE says which one, or in JSON what the recorder in its page answers: `report`,
// `test` for the test of the GPU, and `waits` if that has to wait for a slow moment first. `again`: after so many seconds, the page is loaded again.
// `lost`: so many seconds are missing, and the recorder does not say why. Also what click.js finds in the page: a `button`, the `names` of all, and
// whether somebody has `touched` it. It understands just enough of the Chrome DevTools protocol.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const mode = process.env.FAKE, profile = process.argv[ process.argv.indexOf( '--profile' ) + 1 ];

if ( mode === 'firefox' ) {

	const { env } = process;
	fs.writeFileSync( process.env.FAKE_OUT, JSON.stringify( { args: process.argv.slice( 2 ), env, settings: fs.readFileSync( path.join( profile, 'user.js' ), 'utf8' ) } ) );
	console.error( 'this is all' );
	process.exit( 1 );

}

if ( mode === 'once' ) { if ( fs.existsSync( process.env.FAKE_OUT ) ) process.exit( 1 ); fs.writeFileSync( process.env.FAKE_OUT, '' ); } // does not start a second time

const { summarize } = await import( '../../src/explain.js' ); // not earlier: for Firefox, this file is copied to another folder
const input = new net.Socket( { fd: 3 } ), output = new net.Socket( { fd: 4 } );
const { again = Infinity, lost = 0, ...told } = mode?.startsWith( '{' ) ? JSON.parse( mode ) : {}, opened = Date.now();

/** What the recorder says that runs in the page now. */
const state = () => {

	const past = ( Date.now() - opened ) / 1000, id = past < again ? 1 : 2, age = past - ( id === 1 ? 0 : again ), counted = Math.max( 0, age - lost );
	const timeline = Array.from( { length: Math.ceil( age ) }, ( _, i ) => ( { second: i + 1, frames: 0, longestFrameMs: 0, recordedMs: Math.floor( 1000 * Math.min( 1, age - i ) ), canvas: null } ) );
	return { id, address: 'http://game/', hidden: false, ms: 1, ...told, report: { ...summarize( [], 50, 20 ), seconds: counted, timeline, frames: 10, drawnFrames: 10, gpu: 'the chip ☃', canvas: null, shadersBuilt: 0, shadersBuiltTwice: 0, error: null, gpuTest: null, ...told.report } };

};
const send = ( message ) => {

	const bytes = Buffer.from( JSON.stringify( message ) + '\0' );
	if ( mode === 'slices' ) for ( const byte of bytes ) output.write( Buffer.from( [ byte ] ) ); else output.write( bytes );

};

const answerTo = ( question ) => {

	if ( question.includes( 'scope.report()' ) ) return state();
	if ( question.includes( 'scope.testGpu(' ) ) return told.waits === true;
	if ( question.includes( 'gpuTest.begins' ) ) return true;
	if ( question.includes( 'gpuTest.ends' ) ) return told.test;
	if ( question.includes( 'eventCounts' ) ) return told.touched;
	if ( question.includes( '"wanted":null' ) ) return told.names ?? [];
	if ( question.includes( '"wanted":' ) ) return told.button ?? { state: 'missing' };
	if ( question.includes( 'whylagArrived' ) ) return true;

};

const answers = {
	'Browser.getVersion': () => ( { product: 'Fäke/1 – ☃' } ),
	'Page.getFrameTree': () => ( { frameTree: { frame: { id: 'the page' } } } ),
	'Page.createIsolatedWorld': () => ( { executionContextId: 1 } ),
	'Runtime.evaluate': ( { expression } ) => ( { result: { value: answerTo( expression ) } } )
};

let rest = '';

input.setEncoding( 'utf8' ).on( 'end', () => process.exit( 0 ) ).on( 'data', ( text ) => {

	const parts = ( rest + text ).split( '\0' );
	rest = parts.pop();

	for ( const { id, method, params, sessionId } of parts.map( ( x ) => JSON.parse( x ) ) ) {

		if ( mode === 'garbage' ) { output.write( 'Hello!\0' ); continue; }
		if ( mode === 'refuses' ) { send( { id, error: { code: - 32000, message: 'Not today' } } ); continue; }
		if ( mode === 'half' && method === 'Page.navigate' ) { output.write( `{"id":${ id },"res`, () => process.exit( 0 ) ); continue; }

		send( { id, sessionId, result: answers[ method ]?.( params ) ?? {} } );

		if ( method === 'Target.setAutoAttach' && sessionId === undefined && mode !== 'no page' ) send( { method: 'Target.attachedToTarget', params: { sessionId: 'page', targetInfo: { type: 'page' } } } );
		if ( method === 'Page.navigate' ) setTimeout( () => {

			if ( mode === 'crash' ) send( { method: 'Inspector.targetCrashed', params: {}, sessionId: 'page' } );
			if ( mode === 'closed' ) send( { method: 'Target.detachedFromTarget', params: { sessionId: 'page' } } );

		}, 1500 );
		if ( method === 'Browser.close' ) process.exit( 0 );

	}

} );
