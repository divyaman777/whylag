// node test/run.mjs [chrome|firefox|path] [page] - opens a test page in a visible window with an empty profile and checks every answer.
// Leave the computer alone meanwhile (about 40 seconds): the test measures time.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
const [ which = 'chrome', page = 'ground-truth.html' ] = process.argv.slice( 2 ), here = import.meta.dirname, port = 8967;
const program = { chrome: process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome', firefox: process.platform === 'darwin' ? '/Applications/Firefox.app/Contents/MacOS/firefox' : 'firefox' }[ which ] || which;
const isFirefox = /firefox/i.test( program ), snap = path.join( os.homedir(), 'snap/firefox/common' ); // the snap version of Firefox cannot open a profile in /tmp
const profile = fs.mkdtempSync( path.join( isFirefox && fs.existsSync( snap ) ? snap : os.tmpdir(), 'stutterscope-test-' ) ), result = path.join( profile, 'result.jsonl' );
const server = spawn( process.execPath, [ path.join( here, 'serve.mjs' ), String( port ), result ], { stdio: 'inherit' } );
const url = `http://127.0.0.1:${ port }/test/${ page }${ page.includes( '?' ) ? '&' : '?' }tag=test`;
const args = isFirefox ? [ '--no-remote', '--new-instance', '--profile', profile, url ] : [ `--user-data-dir=${ profile }`, '--no-first-run', '--no-default-browser-check', '--start-maximized', url ];
if ( isFirefox ) fs.writeFileSync( path.join( profile, 'user.js' ), [ 'browser.shell.checkDefaultBrowser', 'datareporting.policy.dataSubmissionEnabled', 'browser.aboutwelcome.enabled' ].map( ( x ) => `user_pref("${ x }", false);\n` ).join( '' ) );
const browser = spawn( program, args, { stdio: 'ignore', detached: process.platform !== 'win32' } );
browser.on( 'error', ( error ) => { console.error( `Could not start ${ program }: ${ error.message }` ); server.kill(); process.exit( 1 ); } );
for ( let i = 0; i < 240 && fs.existsSync( result ) === false; i ++ ) await new Promise( ( r ) => setTimeout( r, 500 ) );
const answer = fs.existsSync( result ) ? JSON.parse( fs.readFileSync( result, 'utf8' ) ) : null;
try { process.kill( process.platform === 'win32' ? browser.pid : - browser.pid ); } catch { browser.kill(); }
server.kill();
await new Promise( ( r ) => setTimeout( r, 1500 ) );
fs.rmSync( profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 } );
if ( answer === null || answer.error || answer.lost ) { console.error( answer?.error || answer?.lost || 'No result after two minutes' ); process.exit( 1 ); }
for ( const o of answer.out ) console.log( `${ o.ok ? 'ok  ' : 'FAIL' } ${ o.name.padEnd( 10 ) } ${ o.top === null ? 'no cause reported' : `${ o.top } ${ Math.round( 100 * o.share ) }%` }${ o.ok || o.fps === undefined ? '' : `   (${ o.fps } frames per second, load ${ answer.heavy })\n${ o.text }` }` );
process.exit( answer.out.every( ( o ) => o.ok ) ? 0 : 1 );
