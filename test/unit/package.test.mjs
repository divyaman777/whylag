// Checks what users get: packs the library the way npm does, installs that file into an empty project and uses it there. Needs no network.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { fakeBrowser } from './fake-browser.mjs';

const root = path.join( import.meta.dirname, '../..' ), temp = fs.mkdtempSync( path.join( fs.realpathSync.native( os.tmpdir() ), 'whylag-package-' ) );
const project = path.join( temp, 'project' ), installed = path.join( project, 'node_modules/whylag' );
const read = ( name ) => fs.readFileSync( path.join( installed, name ), 'utf8' );

// npm passes its options on to everything it starts. "npm publish --dry-run" runs these tests too, and then nothing would be packed.

const env = Object.fromEntries( Object.entries( process.env ).filter( ( [ name ] ) => /^npm_config_/i.test( name ) === false ) );

const run = ( args, cwd = project ) => {

	const { status, stdout, stderr } = spawnSync( process.execPath, args, { cwd, encoding: 'utf8', env } );
	return { status, stdout, all: stdout + stderr };

};

const succeed = ( args, cwd ) => {

	const { status, stdout, all } = run( args, cwd );
	assert.equal( status, 0, `node ${ args.join( ' ' ) }\n${ all }` );
	return stdout;

};

const npm = process.env.npm_execpath; // set by npm. On Windows, "npm" is a batch file that Node.js cannot start directly.
const tsc = [ path.join( root, 'node_modules/typescript/bin/tsc' ), '--noEmit', '--pretty', 'false', '--types', '' ];

before( () => {

	assert( npm, 'Start this with "npm test"' );
	fs.mkdirSync( project );
	fs.writeFileSync( path.join( project, 'package.json' ), '{ "private": true, "type": "module" }' );
	succeed( [ npm, 'pack', '--ignore-scripts', '--pack-destination', temp ], root );
	succeed( [ npm, 'install', '--offline', '--no-audit', '--no-fund', path.join( temp, fs.readdirSync( temp ).find( ( name ) => name.endsWith( '.tgz' ) ) ) ] );

} );

after( () => fs.rmSync( temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } ) );

test( 'only files that users need are packed, and nothing private', () => {

	const files = fs.readdirSync( installed, { recursive: true } ).map( ( name ) => name.replaceAll( '\\', '/' ) ).filter( ( name ) => fs.statSync( path.join( installed, name ) ).isFile() );
	const expected = /^(package\.json|README\.md|LICENSE|AI-GUIDE\.md|src\/(cli\/)?[\w-]+\.js|types\/[\w-]+\.d\.ts|dist\/whylag\.js|bin\/whylag\.mjs)$/;
	assert.deepEqual( files.filter( ( name ) => expected.test( name ) === false ), [] );
	const kib = files.reduce( ( sum, name ) => sum + read( name ).length, 0 ) / 1024;
	assert.ok( kib < 600, `${ kib.toFixed( 0 ) } KiB: is there a file that does not belong here?` );
	for ( const name of files ) assert.doesNotMatch( read( name ), /\/(home|Users)\/\w|[A-Z]:\\Users\\|[\w.+-]+@(?!example\.com\b)[\w-]+\.[a-z]{2}/, `${ name } contains a home folder or a mail address` );

} );

test( 'everything named in package.json is there, the code and its types', () => {

	const { exports, bin, main, types } = JSON.parse( read( 'package.json' ) );
	const named = [ exports, bin, main, types ].flatMap( function flat( x ) { return typeof x === 'object' ? Object.values( x ).flatMap( flat ) : x; } );
	assert.deepEqual( named.filter( ( name ) => fs.existsSync( path.join( installed, name ) ) === false ), [] );

} );

test( 'npx can take it from GitHub without the development dependencies', () => {

	// With one of these scripts, npm would install them all first (84 MB), only to pack a few files. So dist/ is committed, and build.test.mjs
	// makes sure that it is up to date.

	const { scripts } = JSON.parse( read( 'package.json' ) );
	assert.deepEqual( [ 'preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'build' ].filter( ( name ) => name in scripts ), [] );

} );

test( 'bundlers do not leave out the console version', () => {

	const { exports, sideEffects } = JSON.parse( read( 'package.json' ) );
	assert.deepEqual( sideEffects, [ exports[ './console' ].default ] ); // everything else can be left out if it is not used

} );

test( 'can be imported without a browser, as in server-side rendering', () => {

	const code = 'import * as a from "whylag"; import * as b from "whylag/three-warmup"; console.log( Object.keys( a ).join(), Object.keys( b ).join() );';
	assert.equal( succeed( [ '--input-type=module', '-e', code ] ).trim(), 'diagnose,paceFrames,showPanel nonBlockingLinks,warmUp' );

} );

test( 'nothing is sent or stored, as promised in SECURITY.md', () => {

	const files = ( folder ) => fs.readdirSync( path.join( installed, folder ) ).filter( ( name ) => name.endsWith( '.js' ) ).map( ( name ) => `${ folder }/${ name }` );
	const code = ( name ) => read( name ).replace( /\/\*[^]*?\*\/|(?<!:)\/\/.*/g, '' ); // without the comments

	// The library uses no function that could

	const risky = /\b(fetch|sendBeacon|importScripts|import|eval)\s*\(|\b(XMLHttpRequest|WebSocket\w*|WebTransport|EventSource|RTCPeerConnection|Worker|Image|localStorage|sessionStorage|indexedDB|caches|cookie\w*|innerHTML|src|href)\b/;
	for ( const name of [ ...files( 'src' ), ...files( 'dist' ) ] ) assert.doesNotMatch( code( name ), risky, name );

	// The command opens two connections, both on this computer: to a game with https, to see its certificate, and to the Firefox that it has started

	const connections = /\bfetch\b|\bnew \w*Socket\b|\b(net|tls)\.(?!isIP\b)\w+|['"](node:)?(dgram|dns|https?|http2|tls)(\/promises)?['"]/g;
	assert.deepEqual( files( 'src/cli' ).flatMap( ( name ) => code( name ).match( connections ) ?? [] ), [ '\'node:tls\'', 'tls.connect', 'new WebSocket' ] );

} );

test( 'the command starts', () => {

	assert.equal( succeed( [ npm, 'exec', '--offline', '--', 'whylag', '--version' ] ).trim(), JSON.parse( read( 'package.json' ) ).version );

} );

// Most of what TypeScript says about plain JavaScript is no mistake, it only cannot find out the types. These messages are nearly always right:
// 2304 and 2552 (unknown name), 2551 (nearly the name of a function that exists), 6053 (file not found), 6133 (never used).

test( 'src has no unknown names and nothing unused', () => {

	fs.writeFileSync( path.join( project, 'planted.js' ), 'plantedMistake();' ); // shows that the check works
	const files = [ 'src/index.js', 'src/cli/main.js' ].map( ( name ) => path.join( root, name ) );
	const { all } = run( [ ...tsc, '--allowJs', '--checkJs', '--strict', 'false', '--noUnusedLocals', '--target', 'es2024', '--lib', 'es2024,dom,dom.iterable', '--module', 'node16', 'planted.js', ...files ] );
	assert.deepEqual( all.split( /\r?\n/ ).filter( ( line ) => /error TS(2304|2551|2552|6053|6133):/.test( line ) ), [ "planted.js(1,1): error TS2304: Cannot find name 'plantedMistake'." ] );

} );

test( 'every default in the types is the one in the source', () => {

	const declared = {}, types = fs.readdirSync( path.join( installed, 'types' ) ).map( ( name ) => read( `types/${ name }` ) ).join( '\n' );
	const add = ( name, option, value ) => { declared[ name ] = { ...declared[ name ], [ option ]: value }; };
	for ( const [ , name, body ] of types.matchAll( /^export interface (\w+).*\{\n([^]*?)^\}/gm ) ) for ( const [ , value, option ] of body.matchAll( /Default: (\S+)\s*\*\/\s*(\w+)\?/g ) ) add( name, option, value );
	for ( const [ , option, value, name ] of types.matchAll( /@param (\w+) .*Default: (\S+)\n[^]*?export function (\w+)/g ) ) add( name, option, value );
	assert.equal( Object.values( declared ).flatMap( Object.keys ).length, types.match( /Default:/g ).length ); // none was overlooked

	const defaults = ( file, start ) => { // `name = value` between the brackets of a function

		const code = read( `src/${ file }.js` ), from = code.indexOf( start );
		return Object.fromEntries( [ ...code.slice( from, code.indexOf( ') {', from ) ).matchAll( /(\w+) = ([\d.]+|true|false)\b/g ) ].map( ( [ , option, value ] ) => [ option, value ] ) );

	};

	assert.deepEqual( declared, {
		DiagnoseOptions: defaults( 'diagnose', 'export function diagnose(' ), GpuTestOptions: { ...defaults( 'gpu-test', 'export async function testGpu(' ), ...defaults( 'diagnose', 'const test = async (' ) },
		PanelOptions: defaults( 'panel', 'export function showPanel(' ), PacingOptions: defaults( 'pace', 'export function paceFrames(' ),
		WarmUpOptions: defaults( 'three-warmup', 'async function run(' ), nonBlockingLinks: defaults( 'three-warmup', 'export function nonBlockingLinks(' )
	} );

} );

// What the library really returns, as TypeScript. The compiler then compares it with the declared types: a field that exists only on one side
// is an error, and so is a value of the wrong kind.

const realObjects = async () => {

	const { diagnose, showPanel, paceFrames } = await import( pathToFileURL( path.join( installed, 'src/index.js' ) ) ), objects = {};
	let scope;

	const strange = fakeBrowser( { clock: 100 } ); // it hides the exact time, and the recorder itself fails

	try {

		scope = diagnose();
		strange.play( ( i, gl ) => { gl.getSyncParameter = () => { throw new Error( 'planted' ); }; gl.drawArrays( 4, 0, 3 ); } );
		await strange.run( 1000 );
		objects.strange = [ 'Report', scope.report() ];

	} finally { scope?.stop(); strange.close(); }

	const browser = fakeBrowser();
	const kinds = ( object ) => Object.fromEntries( Object.entries( object ).map( ( [ name, value ] ) => [ name, typeof value ] ) );
	const element = () => new Proxy( () => {}, { apply: element, get: ( target, name ) => name in target ? target[ name ] : element() } ); // every call on it works and gives another one
	Object.assign( document, { createElement: element, body: element() } );

	try {

		scope = diagnose( { slow: 40, low: 1 } );
		objects.nothing = [ 'Report', scope.report() ];
		const data = new Uint8Array( 4 * 1048576 );
		Object.assign( browser.cost, { mibGpu: 8, page: 25 } );
		browser.addElement( { names: 'menu', style: { backdropFilter: 'blur( 10px )' }, ms: 10 } );
		let isOver = false;
		browser.play( ( i, gl ) => { // everything runs well, then the GPU gets slow and much data comes, the page asks it now and then, and one frame is long. In the end all is well again. An HTML effect lies over it

			const isSlow = i >= 10 && isOver === false;
			browser.cost.pixels = isSlow ? 30 : 3;
			if ( isSlow ) gl.bufferSubData( 34962, 0, data );
			gl.drawArrays( 4, 0, 3 );
			if ( i % 10 === 5 ) gl.readPixels();
			browser.busy( i === 15 ? 60 : 1 );

		} );
		await browser.run( 1000 );
		const test = scope.testGpu();
		await browser.run( 30000 );
		await test;
		isOver = true;
		await browser.run( 4000 );

		// An empty value says nothing about its type, so everything has to be there at least once.

		const report = scope.report(), frame = scope.frames()[ 0 ], causes = [ ...report.causes, ...report.otherCauses ];
		const filled = ( x ) => x !== null && ( typeof x !== 'object' || Object.keys( x ).length > 0 );
		for ( const list of [ [ report, objects.strange[ 1 ] ], [ report.gpuTest ], [ report.gpuTest.shares ], [ frame ], causes ] ) assert.deepEqual( Object.keys( list[ 0 ] ).filter( ( name ) => list.some( ( x ) => filled( x[ name ] ) ) === false ), [] );
		Object.assign( objects, { report: [ 'Report', report ], frame: [ 'Frame', frame ], functions: [ 'Record<keyof Scope, "function">', kinds( scope ) ] } );
		scope.stop();

		const panel = showPanel(), pacing = paceFrames();
		objects.panel = [ '{ scope: "object"; close: "function" } & Record<keyof Panel, string>', kinds( panel ) ];
		objects.pacing = [ '{ skipped: "number"; stop: "function" } & Record<keyof Pacing, string>', kinds( pacing ) ];
		pacing.stop();
		panel.close();

		objects.gaps = [ 'Record<Gap, string>', ( await import( pathToFileURL( path.join( installed, 'src/timeline.js' ) ) ) ).MISSING ];

		const names = '{ diagnose: "function"; showPanel: "function"; paceFrames: "function"; scope: "object" }';
		vm.runInThisContext( read( 'dist/whylag.js' ) );
		objects.consoleVersion = [ `${ names } & Record<keyof typeof whylag, string>`, kinds( globalThis.whylag ) ];
		globalThis.whylag.close();
		globalThis.whylagOptions = { panel: false };
		vm.runInThisContext( read( 'dist/whylag.js' ) );
		objects.withoutPanel = [ names, kinds( globalThis.whylag ) ];
		globalThis.whylag.scope.stop();

	} finally {

		for ( const recorder of [ scope, globalThis.whylag?.scope ] ) recorder?.stop(); // a running one would keep Node.js alive, also after an error
		delete globalThis.whylag;
		delete globalThis.whylagOptions;
		browser.close();

	}

	return `import type { Frame, Gap, Pacing, Panel, Report, Scope } from 'whylag';\nimport type {} from 'whylag/console';\n\n`
		+ Object.entries( objects ).map( ( [ name, [ type, value ] ] ) => `export const ${ name }: ${ type } = ${ JSON.stringify( value, null, '\t' ) };\n` ).join( '\n' );

};

test( 'the types fit the real objects, and find mistakes', async ( t ) => {

	fs.cpSync( path.join( root, 'test/types' ), project, { recursive: true } );
	fs.writeFileSync( path.join( project, 'real-objects.ts' ), await realObjects() );

	const files = fs.readdirSync( project ).filter( ( name ) => name.endsWith( '.ts' ) );
	const strict = [ '--strict', '--noUncheckedIndexedAccess', '--exactOptionalPropertyTypes', '--target', 'es2022', '--lib', 'es2022,dom' ];
	await t.test( 'in Node.js', () => { succeed( [ ...tsc, ...strict, '--module', 'node16', ...files ] ); } );
	await t.test( 'with a bundler', () => { succeed( [ ...tsc, ...strict, '--module', 'esnext', '--moduleResolution', 'bundler', ...files ] ); } );

} );
