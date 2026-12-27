// Random games in a simulated browser. A cause is right only if taking it away gains the most, so each game is played again without each of its
// parts. MIXES=100 SEED=5 node --test test/unit/mixes.test.mjs plays others.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeBrowser } from './fake-browser.mjs';
import { diagnose } from '../../src/diagnose.js';

for ( const start of process.env.SEED ? [ Number( process.env.SEED ) ] : [ 11, 12 ] ) test( `the main cause is the one that gains the most when it is taken away, and the gain is as large as reported (${ start })`, async () => {

	let seed = start;
	const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647, some = ( chance, most ) => random() < chance ? most * random() : 0; // the same numbers in every run
	const data = new Uint8Array( 64 << 20 );

	// What a frame of the game does, in milliseconds: script before and after drawing, work of the GPU, work outside the frame function. Data in
	// MiB, a question in the middle or at the end.

	const play = async ( mix, options, seconds ) => {

		const browser = fakeBrowser( options ), scope = diagnose( { slow: 35 } );
		Object.assign( browser.cost, { vertex: 0.001, mib: 0.4, mibGpu: 0.4 * options.copy, again: options.twice, trip: 0.3 } );

		if ( options.webgpu ) Object.assign( browser.cost, { pixels: mix.gpu, mib: options.speed, mibGpu: options.speed * options.copy, mibAgain: options.again * options.speed } );

		const programs = []; // [ frame in which it is used, program ]
		browser.cost.build = mix.build;

		browser.play( ( i, gl ) => {

			browser.busy( mix.before );
			if ( mix.build > 0 && i % mix.every === 0 ) { if ( options.webgpu ) browser.device.createRenderPipeline(); else { const program = gl.createProgram(); gl.linkProgram( program ); programs.push( [ i + mix.later, program ] ); } }
			if ( programs[ 0 ]?.[ 0 ] <= i ) gl.useProgram( programs.shift()[ 1 ] );

			if ( options.webgpu ) {

				const { device } = browser;
				device.createCommandEncoder();
				if ( mix.upload > 0 ) device.queue.writeBuffer( null, 0, data, 0, Math.ceil( mix.upload * 1048576 ) );
				device.queue.submit( [ {} ] );
				browser.busy( mix.after );
				if ( mix.outside > 0 ) setTimeout( () => browser.busy( mix.outside ), 0 );
				return;

			}

			if ( mix.upload > 0 ) gl.bufferSubData( 0, 0, data, 0, Math.ceil( mix.upload * 1048576 ) );
			if ( mix.ask === 1 ) gl.getError();
			for ( let k = 0; k < mix.draws; k ++ ) gl.drawArrays( 4, 0, 1000 * mix.gpu / mix.draws );
			if ( mix.ask === 2 ) gl.getError();
			browser.busy( mix.after );
			if ( mix.outside > 0 ) setTimeout( () => browser.busy( mix.outside ), 0 );

		} );

		await browser.run( 1000 );
		scope.reset();
		await browser.run( 1000 * seconds );
		const list = scope.frames(), r = scope.report(), ms = list.reduce( ( sum, f ) => sum + f.ms, 0 ) / list.length;
		scope.stop();
		browser.close();
		return { ms, r };

	};

	const together = { shader: 'building', pipeline: 'building' }, nameOf = ( cause ) => together[ cause ] || cause; // the same shaders, seen at different places
	const without = { building: { build: 0 }, script: { before: 0, after: 0 }, gpu: { gpu: 0 }, upload: { upload: 0 }, read: { ask: 0 }, outside: { outside: 0 } };
	const failures = [];
	let slow = 0;

	for ( let round = 0; round < ( Number( process.env.MIXES ) || 100 ); round ++ ) {

		const options = { refresh: 5 + 12 * random(), ahead: 1 + Math.floor( 3 * random() ), like: [ 'chrome', 'firefox', 'safari' ][ Math.floor( 3 * random() ) ], first: [ 'order', 'timer', 'message' ][ Math.floor( 3 * random() ) ], commands: random() < 0.5 ? Infinity : 100, eager: random() < 0.5, webgpu: random() < 0.4, speed: 0.05 + 0.3 * random(), twice: 0.8 + 0.5 * random() };
		Object.assign( options, options.webgpu ? { chrome: { again: 2.9 + random(), copy: 1 + random() }, firefox: { again: 2.5 + random(), copy: 0.3 + 0.6 * random() }, safari: { again: 0.7 + 0.8 * random(), copy: 0.3 + 0.6 * random() } }[ options.like ] : { copy: 0.1 + 0.4 * random() } ); // as measured
		const mix = { before: some( 0.6, 50 ), after: some( 0.3, 40 ), gpu: some( 0.9, 70 ), upload: some( 0.3, 60 ), outside: some( 0.2, 40 ), ask: Math.floor( some( 0.3, 3 ) ), draws: random() < 0.5 ? 1 : 200, build: some( 0.3, 80 ), every: 3 + Math.floor( 20 * random() ), later: Math.floor( 4 * random() ) };
		if ( options.webgpu ) mix.ask = 0;
		if ( options.webgpu && options.like === 'chrome' && options.first === 'message' ) options.first = 'order'; // then a message would overtake the news

		// The recorder does not look at the clock for every draw call. So it cannot know how long the GPU has been busy since the last one if the
		// page goes on working after it.

		if ( mix.ask === 1 && mix.draws > 1 ) mix.after = 0;

		const { ms, r } = await play( mix, options, 3 ), causes = [ ...r.causes, ...r.otherCauses ];
		if ( ms < 30 ) continue;
		slow ++;

		const side = ( { gpu, upload, build, every } ) => Math.max( gpu + options.copy * ( options.webgpu ? options.speed : 0.4 ) * upload, build / every + ( options.webgpu ? options.again * options.speed : options.like === 'chrome' ? 0 : 0.4 * options.twice ) * upload ); // how long the GPU and the graphics process need
		const share = ( cause ) => [ [ r.causes, r.slowMs ], [ r.otherCauses, 1000 * r.seconds - r.slowMs ] ].reduce( ( sum, [ list, whole ] ) => sum + whole * list.filter( ( c ) => nameOf( c.cause ) === cause ).reduce( ( all, c ) => all + c.share, 0 ), 0 ) / ( 1000 * r.seconds );
		const real = {}, said = {}, limit = Math.max( options.refresh, 0.1 * ms );

		for ( const [ cause, change ] of Object.entries( without ) ) {

			if ( Object.keys( change ).every( ( key ) => mix[ key ] === 0 ) ) continue;
			const rest = { ...mix, ...change };
			real[ cause ] = ms - ( await play( rest, options, 1.5 ) ).ms;

			// What the page cannot see while it works itself: how long the GPU would need alone

			const hidden = Math.max( options.refresh, side( rest ) );
			said[ cause ] = Math.min( ms * share( cause ), Math.max( 0, ms - hidden ) );

		}

		// If another cause gains more, the report has to show the two as nearly equal, or the reason is a load of the GPU that the page cannot see.

		const best = Object.keys( real ).reduce( ( a, b ) => real[ b ] > real[ a ] ? b : a ), wrong = [], main = nameOf( r.main ), rest = main === 'gpu' ? 0 : ms - side( { ...mix, ...without[ main ] } );
		if ( ( real[ main ] ?? 0 ) < real[ best ] - limit && share( best ) < share( main ) - 0.1 && ( main === 'gpu' || real[ main ] < rest - limit ) ) wrong.push( `main is ${ r.main }` );
		for ( const cause of Object.keys( real ) ) if ( Math.abs( real[ cause ] - said[ cause ] ) > limit ) wrong.push( `${ cause } gains ${ real[ cause ].toFixed( 1 ) }, said ${ said[ cause ].toFixed( 1 ) }` );
		if ( wrong.length > 0 ) failures.push( `${ ms.toFixed( 1 ) } ms, ${ wrong.join( '; ' ) } | ${ JSON.stringify( { ...mix, ...options }, ( key, value ) => typeof value === 'number' ? + value.toFixed( 1 ) : value ) }` );

	}

	assert.deepEqual( failures, [], `${ failures.length } of ${ slow } mixes` );

} );
