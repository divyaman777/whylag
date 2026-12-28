/**
 * What the command line says. Nothing is started here.
 */

import { parseArgs } from 'node:util';

/** An error with a message for people. The number becomes the exit code: 1 no answer, 2 wrong use or no browser. */
export class Problem extends Error {

	constructor( message, code = 1 ) { super( message ); this.code = code; }

}

export const HELP = `WhyLag says why a WebGL or WebGPU game stutters.

  whylag <address or file> [options]
  whylag compare <files from before> <files from after>

It opens the game in a new window of a browser on this computer, with an empty
profile. Play the game, then read the answer here. If the GPU may be the limit, a
test of a few seconds at the end finds out what keeps it busy.

  --seconds <number>  how long to record, 30 if not given
  --skip <number>     seconds to leave out at the start, for example a loading screen
  --click <text>      first press the button or link with this text. Repeat it for menus:
                      --click Play --click "Level 1". --skip counts from the last click.
  --runs <number>     repeat all of this so many times, each time with an empty profile
  --browser <name>    chrome, edge, chromium, firefox, or the path of a program
  --browser-flag=<x>  a switch for the browser itself, like --mute-audio. Can be repeated.
  --json              print all numbers as JSON
  --headless          without a window, for computers that have no screen. Open only
                      pages you trust. The numbers do not stand for real players.
  --no-sandbox        needed for Chrome as root in a container. Open only pages you trust.
  --help, --version

Examples
  whylag localhost:5173
  whylag https://example.com/game --skip 10 --browser firefox
  whylag localhost:5173 --click "Start game" --skip 5
  whylag localhost:5173 --runs 3 --json > before.json    (then the same for after.json)
  whylag compare before.json after.json

Ctrl+C ends the recording early and prints the answer. A second Ctrl+C quits.

Exit codes
  0    an answer was printed
  1    no answer: the page did not open, crashed, or drew nothing, or the button for
       --click did not come. Or a mistake in this tool, then the answer can be incomplete
  2    wrong options, or no browser found
  130  stopped with Ctrl+C before there was an answer`;

const text = { type: 'string' }, yes = { type: 'boolean' };
const OPTIONS = { seconds: text, skip: text, runs: text, browser: text, json: yes, headless: yes, 'no-sandbox': yes, help: { ...yes, short: 'h' }, version: { ...yes, short: 'v' },
	click: { ...text, multiple: true }, 'browser-flag': { ...text, multiple: true } };
const NEEDS = { seconds: 'a number from 1 to 600', skip: 'a number from 0 to 600', runs: 'a whole number from 1 to 20', click: 'the text of a button', browser: 'a name or a path', 'browser-flag': 'a value' };

/** @return {Object} The options. Throws a Problem if one is wrong. */
export function parse( args ) {

	const { values, positionals, tokens } = parseArgs( { args, options: OPTIONS, allowPositionals: true, strict: false, tokens: true } );
	const wrong = ( message ) => { throw new Problem( `${ message } See whylag --help.`, 2 ); };
	const asks = ( ...spellings ) => tokens.some( ( { kind, index } ) => kind === 'option' && spellings.includes( args[ index ] ) );
	const options = { address: positionals[ 0 ], seconds: 30, skip: 0, runs: 1, clicks: values.click ?? [], browser: undefined, flags: values[ 'browser-flag' ] ?? [], json: values.json === true, headless: values.headless === true,
		sandbox: values[ 'no-sandbox' ] === undefined, help: asks( '-h', '--help' ), version: asks( '-v', '--version' ) };

	if ( options.help || options.version ) return options;

	for ( const { kind, index, name, rawName, value, inlineValue } of tokens ) {

		if ( kind !== 'option' ) continue;

		// Browsers write "-headless". For parseArgs that is the same as -h -e -a -d and so on.

		const typed = args[ index ].replace( /=.*/s, '' );

		if ( Object.hasOwn( OPTIONS, name ) === false || typed !== rawName ) {

			const word = typed.replace( /^-+/, '' ), near = Object.keys( OPTIONS ).find( ( x ) => x.startsWith( word ) || word.startsWith( x ) );
			wrong( `There is no option ${ args[ index ] }.${ near ? ` Did you mean --${ near }?` : '' }` );

		}

		if ( OPTIONS[ name ].type === 'boolean' ) { if ( value !== undefined ) wrong( `${ rawName } takes no value.` ); continue; }

		// "--seconds --json" means that the number was forgotten

		if ( value === undefined || value.trim() === '' || ( inlineValue === false && value.startsWith( '-' ) ) ) wrong( `${ rawName } needs ${ NEEDS[ name ] }.` );

		if ( name === 'browser' ) options.browser = value;

		if ( name === 'runs' ) {

			options.runs = Number( value );
			if ( ! ( Number.isInteger( options.runs ) && options.runs >= 1 && options.runs <= 20 ) ) wrong( `${ rawName } needs ${ NEEDS.runs }, not "${ value }".` );

		}

		if ( name === 'seconds' || name === 'skip' ) {

			options[ name ] = Number( value );
			if ( ! ( options[ name ] >= ( name === 'skip' ? 0 : 1 ) && options[ name ] <= 600 ) ) wrong( `${ rawName } needs ${ NEEDS[ name ] }, not "${ value }".` );

		}

	}

	if ( positionals[ 0 ] === 'compare' ) {

		const other = tokens.find( ( { kind, name } ) => kind === 'option' && name !== 'json' );
		if ( other ) wrong( `compare has no option ${ other.rawName }.` );
		if ( positionals.length < 3 ) wrong( 'compare needs two sets of files, for example: whylag compare before.json after.json.' );
		return { files: positionals.slice( 1 ), json: options.json };

	}

	if ( positionals.length === 0 ) wrong( 'Which game? Give its address, for example: whylag localhost:5173.' );
	if ( positionals.length > 1 ) wrong( `Only one address, please. "${ positionals[ 0 ] }" and "${ positionals[ 1 ] }" were given. A path with spaces needs quotes.` );
	return options;

}
