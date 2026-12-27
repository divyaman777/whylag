// Checks what users get: packs the library the way npm does, installs that file into an empty project and uses it there. Needs no network.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join( import.meta.dirname, '../..' ), temp = fs.mkdtempSync( path.join( fs.realpathSync.native( os.tmpdir() ), 'stutterscope-package-' ) );
const project = path.join( temp, 'project' ), installed = path.join( project, 'node_modules/stutterscope' );
const read = ( ...parts ) => fs.readFileSync( path.join( ...parts ), 'utf8' );

const run = ( args, cwd = project ) => {

	const { status, stdout, stderr } = spawnSync( process.execPath, args, { cwd, encoding: 'utf8' } );
	return { status, stdout, all: stdout + stderr };

};

const succeed = ( args, cwd ) => {

	const { status, stdout, all } = run( args, cwd );
	assert.equal( status, 0, `node ${ args.join( ' ' ) }\n${ all }` );
	return stdout;

};

const npm = process.env.npm_execpath; // npm sets this. On Windows, npm itself is a batch file that Node.js cannot start directly.

before( () => {

	assert( npm, 'Start this with "npm test"' );
	fs.mkdirSync( project );
	fs.writeFileSync( path.join( project, 'package.json' ), '{ "private": true, "type": "module" }' );
	succeed( [ npm, 'pack', '--ignore-scripts', '--pack-destination', temp ], root );
	succeed( [ npm, 'install', '--offline', '--no-audit', '--no-fund', path.join( temp, fs.readdirSync( temp ).find( ( name ) => name.endsWith( '.tgz' ) ) ) ] );

} );

after( () => fs.rmSync( temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } ) );

test( 'dist/stutterscope.js belongs to src', () => {

	const copy = path.join( temp, 'copy' );
	for ( const name of [ 'package.json', 'bin', 'src' ] ) fs.cpSync( path.join( root, name ), path.join( copy, name ), { recursive: true } );
	succeed( [ 'bin/build.mjs' ], copy );
	assert( read( copy, 'dist/stutterscope.js' ) === read( root, 'dist/stutterscope.js' ), 'The file is out of date. Run "npm run build" and commit it together with src.' );

} );

test( 'only files that users need are packed, and nothing private', () => {

	const files = fs.readdirSync( installed, { recursive: true, withFileTypes: true } ).filter( ( x ) => x.isFile() ).map( ( x ) => path.relative( installed, path.join( x.parentPath, x.name ) ).replaceAll( '\\', '/' ) );
	assert.deepEqual( files.filter( ( name ) => ! /^(package\.json|README\.md|LICENSE|AI-GUIDE\.md|src\/[\w-]+\.js|types\/[\w-]+\.d\.ts|dist\/stutterscope\.js|bin\/stutterscope\.mjs)$/.test( name ) ), [] );
	assert( files.reduce( ( sum, name ) => sum + fs.statSync( path.join( installed, name ) ).size, 0 ) < 300 * 1024 );

	for ( const name of files ) assert.doesNotMatch( read( installed, name ), /\/(home|Users)\/\w|[A-Z]:\\Users\\|[\w.+-]+@[\w-]+\.[a-z]{2}/, `${ name } contains a home folder or a mail address` );

} );

test( 'everything named in package.json is there, for the code and for the types', () => {

	const { exports, bin, main, types } = JSON.parse( read( installed, 'package.json' ) );
	const named = [ exports, bin, main, types ].flatMap( function flat( x ) { return typeof x === 'object' ? Object.values( x ).flatMap( flat ) : x; } );
	assert.deepEqual( named.filter( ( name ) => ! fs.existsSync( path.join( installed, name ) ) ), [] );

} );

test( 'can be imported without a browser, as in server-side rendering', () => {

	const code = `import * as main from 'stutterscope'; import * as warmup from 'stutterscope/three-warmup'; console.log( Object.keys( main ).join(), Object.keys( warmup ).join() );`;
	assert.equal( succeed( [ '--input-type=module', '-e', code ] ).trim(), 'diagnose,paceFrames,showPanel nonBlockingLinks,warmUp' );

} );

test( 'the command starts', () => {

	assert.match( run( [ npm, 'exec', '--offline', '--', 'stutterscope' ] ).all, /usage/i );

} );

test( 'the types fit the real objects, and mistakes are found', async ( t ) => {

	fs.cpSync( path.join( root, 'test/types' ), project, { recursive: true } );
	fs.writeFileSync( path.join( project, 'real-objects.ts' ), succeed( [ 'real-objects.mjs' ] ) );

	const files = fs.readdirSync( project ).filter( ( name ) => name.endsWith( '.ts' ) );
	const strict = [ '--noEmit', '--strict', '--noUncheckedIndexedAccess', '--exactOptionalPropertyTypes', '--target', 'es2022', '--lib', 'es2022,dom', '--types', '', '--pretty', 'false' ];

	for ( const [ who, options ] of Object.entries( { bundlers: [ '--module', 'esnext', '--moduleResolution', 'bundler' ], 'Node.js': [ '--module', 'node16' ] } ) )
		await t.test( `the way ${ who } find them`, () => { succeed( [ path.join( root, 'node_modules/typescript/bin/tsc' ), ...strict, ...options, ...files ] ); } );

} );
