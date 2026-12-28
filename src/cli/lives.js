/**
 * Every page has a recorder of its own, and that only knows its own time. If a page is loaded again, the new recorder does not know that there was
 * something before. So the command compares the time of each page with the time of the whole recording. All times here are seconds.
 */

const WORTH = 1, PART = 0.05; // what is less than this, or than this part of the recording, is not worth a word

/** How long the recorder of a page has been running. */
const ageOf = ( { report: { timeline } } ) => { const last = timeline[ timeline.length - 1 ]; return last === undefined ? 0 : last.second - 1 + last.recordedMs / 1000; };

export function watchLives() {

	const lives = new Map(); // of the pages, `first` and `last`: when the command has asked them
	let end = 0;

	/** These pages have answered. The question went out at `asked`, and the last answer came at `answered`, counted from the start of the recording. */
	const saw = ( pages, asked, answered ) => {

		end = asked;

		for ( const page of pages ) {

			// A page starts between `least` and `most`. The true time is close to the first one, unless the computer has slept meanwhile.

			const age = ageOf( page ), { first = asked, least = 0, most = Infinity } = lives.get( page.id ) ?? {};
			lives.set( page.id, { page, first, last: asked, least: Math.max( least, asked - age ), most: Math.min( most, answered - age ) } );

		}

	};

	const startOf = ( { least, most } ) => Math.max( 0, Math.min( least, most ) );
	const placeOf = ( { page } ) => page.address.split( '#' )[ 0 ];

	/**
	 * How much of the recording is missing in this page and why, or '' if there is nothing to say. What the recorder says itself is left out here.
	 * `isEndKnown`: the command has said already why the end is missing.
	 */
	const whatIsLost = ( id, isEndKnown ) => {

		const life = lives.get( id ), { seconds, missing } = life.page.report, others = [ ...lives.values() ], start = startOf( life );
		const tell = ( lost, why ) => lost > Math.max( WORTH, PART * end ) ? `${ lost.toFixed( 1 ) } of ${ Number( end.toFixed( 1 ) ) } s are missing, ${ why }` : '';

		const before = others.filter( ( x ) => x.last < life.first ), after = others.filter( ( x ) => x.first > life.last );
		const stop = isEndKnown || life.last === end ? end : after.length > 0 ? Math.max( life.last, Math.min( ...after.map( startOf ) ) ) : life.last;
		const isLate = start >= end - stop, [ time, rest ] = isLate ? [ start, before ] : [ stop, after ];

		const away = tell( start + end - stop, rest.some( ( x ) => placeOf( x ) === placeOf( life ) ) ? `because the page was loaded again after ${ time.toFixed( 1 ) } s. That starts a new recording.`
			: rest.length > 0 ? `because another page was opened after ${ time.toFixed( 1 ) } s. That starts a new recording.`
				: isLate ? `because the frame, window or worker that draws was only started after ${ time.toFixed( 1 ) } s.`
					: `because the frame, window or worker that draws was gone after about ${ time.toFixed( 0 ) } s.` );

		return away || tell( life.last - start - seconds - missing.reduce( ( sum, x ) => sum + x.seconds, 0 ), 'and the reason is not known.' );

	};

	return { saw, whatIsLost };

}
