// Finding the browser on all three systems. The computers here are invented, no browser is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser } from '../../src/cli/browsers.js';

// `files` are all files of the computer, `scripts` the beginning of those that are scripts, `links` where a link leads to

const computer = ( platform, files, env = {}, scripts = {}, links = {} ) => ( { platform, env, home: platform === 'win32' ? 'C:\\Users\\Ann B' : '/home/ann b', isProgram: ( file ) => files.includes( file ), beginning: ( file ) => scripts[ file ] ?? '\x7fELF',
	real: ( file ) => links[ file ] ?? file, list: ( folder ) => files.filter( ( file ) => file.startsWith( folder + ( platform === 'win32' ? '\\' : '/' ) ) ).map( ( file ) => file.slice( folder.length + 1 ).split( /[\\/]/ )[ 0 ] ) } );
const refuses = ( run, words ) => assert.throws( run, ( error ) => { assert.equal( error.code, 2, error.stack ); assert.match( error.message, words ); return true; } );

test( 'Windows', () => {

	const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\Ann B\\AppData\\Local', Path: 'C:\\Tools;D:\\Other Tools' };
	const chrome = 'C:\\Users\\Ann B\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', firefox = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe';
	const all = computer( 'win32', [ edge, firefox, chrome, 'D:\\Other Tools\\thorium.exe', 'D:\\Other Tools\\138.0.7204.300\\icudtl.dat', 'D:\\Zen\\zen.exe', 'D:\\Zen\\application.ini' ], env );

	assert.deepEqual( findBrowser( undefined, all ), { name: 'Chrome', program: chrome, isFirefox: false } );
	assert.deepEqual( findBrowser( 'edge', all ), { name: 'Edge', program: edge, isFirefox: false } );
	assert.deepEqual( findBrowser( 'Firefox', all ), { name: 'Firefox', program: firefox, isFirefox: true } );
	assert.deepEqual( findBrowser( 'thorium', all ), { name: 'thorium', program: 'D:\\Other Tools\\thorium.exe', isFirefox: false } );
	assert.deepEqual( findBrowser( 'D:\\Zen\\zen.exe', all ), { name: 'zen', program: 'D:\\Zen\\zen.exe', isFirefox: true } );
	assert.deepEqual( findBrowser( edge, all ), { name: 'msedge', program: edge, isFirefox: false } );
	assert.deepEqual( findBrowser( undefined, computer( 'win32', [ firefox ], env ) ).name, 'Firefox' );

} );

test( 'macOS', () => {

	const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', firefox = '/home/ann b/Applications/Firefox.app/Contents/MacOS/firefox', canary = '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary', nightly = '/Applications/Firefox Nightly.app/Contents/MacOS/firefox';
	const arc = '/Applications/Arc.app/Contents/MacOS/Arc', floorp = '/Applications/Floorp.app/Contents/MacOS/Floorp';
	const all = computer( 'darwin', [ chrome, firefox, canary, nightly, arc, '/Applications/Arc.app/Contents/Frameworks/ArcCore.framework/Resources/icudtl.dat', floorp, '/Applications/Floorp.app/Contents/Resources/application.ini' ] );

	assert.deepEqual( findBrowser( undefined, all ), { name: 'Chrome', program: chrome, isFirefox: false } );
	assert.deepEqual( findBrowser( 'firefox', all ), { name: 'Firefox', program: firefox, isFirefox: true } );

	// What Finder calls a program is a folder

	assert.deepEqual( findBrowser( '/Applications/Google Chrome Canary.app', all ), { name: 'Google Chrome Canary', program: canary, isFirefox: false } );
	assert.deepEqual( findBrowser( '/Applications/Firefox Nightly.app/', all ), { name: 'Firefox Nightly', program: nightly, isFirefox: true } );
	assert.deepEqual( findBrowser( '/Applications/Arc.app', all ), { name: 'Arc', program: arc, isFirefox: false } );
	assert.deepEqual( findBrowser( '/Applications/Floorp.app', all ), { name: 'Floorp', program: floorp, isFirefox: true } );

} );

test( 'Linux', () => {

	const env = { PATH: '/usr/local/bin::/usr/bin:/snap/bin' };
	const script = ( program ) => `#!/bin/sh\nif ! [ -x ${ program } ]; then exit 1; fi\nexec ${ program } "$@"\n`;
	const all = computer( 'linux', [ '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/bin/firefox', '/snap/bin/firefox', '/usr/bin/microsoft-edge-stable', '/usr/local/bin/chromium' ], env,
		{ '/usr/bin/firefox': script( '/snap/bin/firefox' ) } );

	// The start scripts in /usr/bin change settings of the user, so the program behind them is taken

	assert.deepEqual( findBrowser( undefined, all ), { name: 'Chrome', program: '/opt/google/chrome/chrome', isFirefox: false } );
	assert.deepEqual( findBrowser( 'firefox', all ), { name: 'Firefox', program: '/snap/bin/firefox', isFirefox: true } );
	assert.deepEqual( findBrowser( '/usr/bin/firefox', all ), { name: 'firefox', program: '/snap/bin/firefox', isFirefox: true } );
	assert.equal( findBrowser( 'firefox', computer( 'linux', [ '/usr/bin/firefox', '/snap/bin/firefox' ], env ) ).program, '/usr/bin/firefox', 'a real Firefox beside the snap' );
	assert.equal( findBrowser( 'firefox', computer( 'linux', [ '/snap/bin/firefox' ], env ) ).program, '/snap/bin/firefox' );
	assert.equal( findBrowser( 'chromium', computer( 'linux', [ '/usr/bin/chromium-browser', '/snap/bin/chromium' ], { PATH: '/usr/bin' }, { '/usr/bin/chromium-browser': script( '/snap/bin/chromium' ) } ) ).program, '/snap/bin/chromium' );
	assert.deepEqual( findBrowser( 'edge', all ), { name: 'Edge', program: '/usr/bin/microsoft-edge-stable', isFirefox: false } );
	assert.deepEqual( findBrowser( 'chromium', all ), { name: 'Chromium', program: '/usr/local/bin/chromium', isFirefox: false } );
	assert.deepEqual( findBrowser( 'chrome', computer( 'linux', [ '/usr/bin/google-chrome' ], env ) ).program, '/usr/bin/google-chrome' );
	assert.deepEqual( findBrowser( 'firefox', computer( 'linux', [ '/usr/bin/firefox-esr' ], env ) ).program, '/usr/bin/firefox-esr' );

} );

// A Firefox that gets the switches of Chrome ignores them and opens the profile of the user. So nothing is started on suspicion.

test( 'a program has to prove whose relative it is', () => {

	const files = [ '/opt/zen/zen', '/opt/zen/application.ini', '/opt/vivaldi/vivaldi', '/opt/vivaldi/icudtl.dat', '/usr/bin/zen', '/usr/bin/vivaldi', '/usr/bin/x-www-browser', '/usr/bin/start-my-browser', '/var/lib/flatpak/exports/bin/org.mozilla.firefox', '/home/ann b/chrome' ];
	const links = { '/usr/bin/zen': '/opt/zen/zen', '/usr/bin/vivaldi': '/opt/vivaldi/vivaldi', '/usr/bin/x-www-browser': '/opt/zen/zen', '/home/ann b/chrome': '/opt/zen/zen' }, here = computer( 'linux', files, { PATH: '/usr/bin' }, {}, links );

	assert.deepEqual( findBrowser( 'zen', here ), { name: 'zen', program: '/usr/bin/zen', isFirefox: true } );
	assert.deepEqual( findBrowser( 'vivaldi', here ), { name: 'vivaldi', program: '/usr/bin/vivaldi', isFirefox: false } );
	assert.equal( findBrowser( '/usr/bin/x-www-browser', here ).isFirefox, true );
	assert.equal( findBrowser( '/home/ann b/chrome', here ).isFirefox, true, 'the files count more than the name' );
	for ( const x of [ 'start-my-browser', '/usr/bin/start-my-browser', '/var/lib/flatpak/exports/bin/org.mozilla.firefox' ] ) refuses( () => findBrowser( x, here ), /neither a relative of Chrome nor of Firefox/ );
	refuses( () => findBrowser( undefined, { ...here, env: { CHROME_PATH: '/usr/bin/start-my-browser' } } ), /neither a relative of Chrome nor of Firefox/ );

} );

test( 'CHROME_PATH, which other tools use too', () => {

	const here = computer( 'linux', [ '/opt/x/chrome', '/usr/bin/firefox' ], { PATH: '/usr/bin', CHROME_PATH: '/opt/x/chrome' } );
	assert.equal( findBrowser( undefined, here ).program, '/opt/x/chrome' );
	assert.equal( findBrowser( 'firefox', here ).program, '/usr/bin/firefox', '--browser is stronger' );
	refuses( () => findBrowser( undefined, { ...here, env: { CHROME_PATH: '/gone' } } ), /no program "\/gone".*CHROME_PATH/ );

} );

test( 'no browser, or a wrong one', () => {

	for ( const platform of [ 'win32', 'darwin', 'linux' ] ) {

		const empty = computer( platform, [], {} );
		refuses( () => findBrowser( undefined, empty ), /No Chrome, Edge, Chromium or Firefox was found/ );
		refuses( () => findBrowser( 'edge', empty ), /Edge was not found/ );
		refuses( () => findBrowser( 'netscape', empty ), /chrome, edge, chromium or firefox/ );
		refuses( () => findBrowser( '/wrong/chrome', empty ), /There is no program "\/wrong\/chrome"/ );
		refuses( () => findBrowser( 'Safari', empty ), /Safari cannot be started/ );
		refuses( () => findBrowser( '/Applications/Safari.app', empty ), /Safari cannot be started/ );

	}

} );
