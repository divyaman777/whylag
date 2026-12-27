/**
 * Numbered questions to a browser and their answers. The Chrome DevTools protocol and WebDriver BiDi both work like this.
 */

import { Problem } from './options.js';

/**
 * @param {Function} write - Sends one message.
 * @param {Function} onEvent - Gets every message that is no answer.
 */
export function talk( write, onEvent ) {

	const waiting = new Map();
	let last = 0, ended = null;

	const end = ( problem ) => {

		ended ??= problem;
		for ( const { reject } of waiting.values() ) reject( ended );
		waiting.clear();

	};

	/** A browser can hang. So no question waits forever: `limit` is in seconds. */
	const ask = ( method, params = {}, { limit = 30, ...more } = {} ) => new Promise( ( resolve, reject ) => {

		if ( ended !== null ) return reject( ended );

		const id = ++ last;
		const timer = setTimeout( () => { waiting.delete( id ); reject( Object.assign( new Problem( `The browser did not answer within ${ limit } seconds (${ method }).` ), { late: true } ) ); }, 1000 * limit );
		waiting.set( id, { resolve: ( x ) => { clearTimeout( timer ); resolve( x ); }, reject: ( x ) => { clearTimeout( timer ); reject( x ); } } );
		write( JSON.stringify( { id, method, params, ...more } ) );

	} );

	const hear = ( text ) => {

		let message;
		try { message = JSON.parse( text ); } catch { return end( new Problem( 'The browser sent something that cannot be understood.' ) ); }

		const question = waiting.get( message.id );
		if ( question === undefined ) { if ( message.method !== undefined ) onEvent( message ); return; }

		waiting.delete( message.id );
		if ( message.error ) question.reject( new Problem( message.error.message ?? message.message ) ); else question.resolve( message.result );

	};

	return { ask, hear, end };

}
